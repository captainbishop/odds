use borsh::{BorshDeserialize, BorshSerialize};
use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint,
    entrypoint::ProgramResult,
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};
use solana_system_interface::{instruction as system, program::ID as SYSTEM_ID};

mod resting_limit;
mod thesis_exit;

#[cfg(test)]
mod lifecycle_tests;

const SCALE: u16 = 10_000;
const MAX_MARK_AGE: i64 = 30;
const MAX_TERM: i64 = 7 * 86_400;
const MAX_SCENARIO_TERM: i64 = 370 * 86_400;
const PERP_EXPIRY: i64 = 0;
const POSITION_OPEN: u8 = 1;
const SCENARIO_OPEN: u8 = 4;
const SCENARIO_RESOLVED_BASE: u8 = 5;
const PERP_VOIDED: u8 = 9;
const PERP_LIQUIDATED: u8 = 10;
const PERP_RESOLVED: u8 = 11;
const MAINTENANCE_DIVISOR: u64 = 20;
const REFUND_DELAY: i64 = 60;
const POSITION_LEN: usize = 246;
const ROTATED_POSITION_LEN: usize = POSITION_LEN + 40;
const ORACLE_ROTATION_WINDOW: i64 = 300;
const SEED: &[u8] = b"position";
const TRIGGER_SEED: &[u8] = b"triggers";
const TRIGGER_LEN: usize = 21;
const OFF: u16 = SCALE + 1;

entrypoint!(process_instruction);

#[derive(BorshDeserialize)]
enum Order {
    Open(OpenPosition),
    Close {
        mark: u16,
        observed: i64,
    },
    Refund,
    SetTriggers {
        revision: u64,
        take_profit: u16,
        stop_loss: u16,
    },
    TriggerClose {
        revision: u64,
        mark: u16,
        observed: i64,
    },
    SetThesisExit {
        commitment: [u8; 32],
    },
    ThesisClose {
        mark: u16,
        observed: i64,
        commitment: [u8; 32],
        evidence: [u8; 32],
    },
    OpenScenario(OpenPosition),
    ResolveScenario {
        no_early: bool,
        yes_late: bool,
        observed: i64,
    },
    PlaceLimit(resting_limit::LimitTerms),
    FillLimit(resting_limit::LimitFill),
    CancelLimit,
    RefundExpiredLimit,
    OpenPerp(OpenPosition),
    Liquidate {
        mark: u16,
        observed: i64,
    },
    ResolvePerp {
        mark: u16,
        observed: i64,
    },
    VoidPerp {
        observed: i64,
    },
    RotateOracle {
        revision: u64,
        valid_after: i64,
        valid_until: i64,
    },
}

#[derive(BorshDeserialize)]
struct OpenPosition {
    nonce: u64,
    market: [u8; 32],
    short: bool,
    entry: u16,
    lamports_per_tick: u64,
    trader_margin: u64,
    close_fee: u64,
    observed: i64,
    expires: i64,
}

#[derive(BorshDeserialize, BorshSerialize)]
struct Position {
    status: u8,
    trader: [u8; 32],
    maker: [u8; 32],
    protector: [u8; 32],
    oracle: [u8; 32],
    nonce: u64,
    market: [u8; 32],
    short: bool,
    entry: u16,
    lamports_per_tick: u64,
    trader_margin: u64,
    close_fee: u64,
    maker_margin: u64,
    protected_margin: u64,
    expires: i64,
    close_mark: u16,
    payouts: [u64; 3],
}

#[derive(BorshDeserialize, BorshSerialize)]
struct OracleRotation {
    oracle: [u8; 32],
    revision: u64,
}

#[derive(BorshDeserialize, BorshSerialize)]
struct Triggers {
    revision: u64,
    armed: i64,
    take_profit: u16,
    stop_loss: u16,
    fired: u8,
}

impl Triggers {
    fn crossing(&self, short: bool, mark: u16) -> u8 {
        if self.take_profit != OFF
            && if short {
                mark <= self.take_profit
            } else {
                mark >= self.take_profit
            }
        {
            1
        } else if self.stop_loss != OFF
            && if short {
                mark >= self.stop_loss
            } else {
                mark <= self.stop_loss
            }
        {
            2
        } else {
            0
        }
    }
}

fn require(condition: bool, error: ProgramError) -> ProgramResult {
    if condition {
        Ok(())
    } else {
        Err(error)
    }
}

fn cash(ticks: u16, lamports_per_tick: u64) -> Result<u64, ProgramError> {
    lamports_per_tick
        .checked_mul(u64::from(ticks))
        .ok_or(ProgramError::ArithmeticOverflow)
}

fn fresh(observed: i64, now: i64) -> bool {
    (now.saturating_sub(MAX_MARK_AGE)..=now).contains(&observed)
}

impl Position {
    fn is_perp(&self) -> bool {
        self.status == POSITION_OPEN && self.expires == PERP_EXPIRY
    }

    fn allows_early_exit(&self, now: i64) -> bool {
        self.is_perp() || now < self.expires
    }

    fn validate_perp_event(&self, oracle_signer: bool, observed: i64, now: i64) -> ProgramResult {
        require(oracle_signer, ProgramError::MissingRequiredSignature)?;
        require(
            self.is_perp() && fresh(observed, now),
            ProgramError::InvalidArgument,
        )
    }

    fn deposits(&self) -> [u64; 3] {
        [self.trader_margin, self.maker_margin, self.protected_margin]
    }

    fn below_maintenance(&self, mark: u16) -> Result<bool, ProgramError> {
        require(mark <= SCALE, ProgramError::InvalidArgument)?;
        if self.protected_margin == 0 {
            return Ok(false);
        }
        let collateral = self
            .trader_margin
            .checked_sub(self.close_fee)
            .and_then(|margin| margin.checked_add(self.protected_margin))
            .ok_or(ProgramError::ArithmeticOverflow)?;
        let adverse_ticks = if self.short {
            mark.saturating_sub(self.entry)
        } else {
            self.entry.saturating_sub(mark)
        };
        let adverse_move = cash(adverse_ticks, self.lamports_per_tick)?;
        Ok(collateral.saturating_sub(adverse_move) < collateral.div_ceil(MAINTENANCE_DIVISOR))
    }

    fn settle(&self, mark: u16) -> Result<[u64; 3], ProgramError> {
        require(mark <= SCALE, ProgramError::InvalidArgument)?;
        let gain = if self.short {
            self.entry >= mark
        } else {
            mark >= self.entry
        };
        let change = cash(self.entry.abs_diff(mark), self.lamports_per_tick)?;
        let trader_available = self.trader_margin - self.close_fee;
        let maker_available = self.maker_margin + self.close_fee;
        if gain {
            require(
                change <= self.maker_margin,
                ProgramError::InvalidAccountData,
            )?;
            Ok([
                trader_available + change,
                maker_available - change,
                self.protected_margin,
            ])
        } else {
            let trader_used = trader_available.min(change);
            let reserve_used = change - trader_used;
            require(
                reserve_used <= self.protected_margin,
                ProgramError::InvalidAccountData,
            )?;
            Ok([
                trader_available - trader_used,
                maker_available + change,
                self.protected_margin - reserve_used,
            ])
        }
    }
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    let order = Order::try_from_slice(data).map_err(|_| ProgramError::InvalidInstructionData)?;
    let now = Clock::get()?.unix_timestamp;
    if let Order::SetTriggers {
        revision,
        take_profit,
        stop_loss,
    } = order
    {
        return set_triggers(program_id, accounts, now, revision, take_profit, stop_loss);
    }
    if let Order::SetThesisExit { commitment } = order {
        return thesis_exit::update(program_id, accounts, now, commitment);
    }
    match order {
        Order::PlaceLimit(terms) => return resting_limit::place(program_id, accounts, now, terms),
        Order::FillLimit(fill) => return resting_limit::fill(program_id, accounts, now, fill),
        Order::CancelLimit | Order::RefundExpiredLimit => {
            return resting_limit::release(
                program_id,
                accounts,
                now,
                matches!(order, Order::RefundExpiredLimit),
            );
        }
        Order::RotateOracle { revision, valid_after, valid_until } => {
            return rotate_oracle(program_id, accounts, now, revision, valid_after, valid_until);
        }
        _ => {}
    }
    let mut accounts = accounts.iter();
    let trader = next_account_info(&mut accounts)?;
    let maker = next_account_info(&mut accounts)?;
    let protector = next_account_info(&mut accounts)?;
    let oracle = next_account_info(&mut accounts)?;
    let vault = next_account_info(&mut accounts)?;
    require(
        [trader, maker, protector, vault]
            .iter()
            .all(|account| account.is_writable),
        ProgramError::InvalidAccountData,
    )?;

    let scenario = matches!(order, Order::OpenScenario(_));
    let perp = matches!(order, Order::OpenPerp(_));
    if let Order::Open(opening) | Order::OpenScenario(opening) | Order::OpenPerp(opening) = order {
        let OpenPosition {
            nonce,
            market,
            short,
            entry,
            lamports_per_tick,
            trader_margin,
            close_fee,
            observed,
            expires,
        } = opening;
        let system_program = next_account_info(&mut accounts)?;
        require(
            system_program.key == &SYSTEM_ID,
            ProgramError::IncorrectProgramId,
        )?;
        let parties = [trader, maker, protector, oracle];
        for (index, account) in parties.iter().enumerate() {
            require(account.is_signer, ProgramError::MissingRequiredSignature)?;
            require(
                parties[..index]
                    .iter()
                    .all(|prior| prior.key != account.key),
                ProgramError::InvalidArgument,
            )?;
        }
        require(
            market != [0; 32] && lamports_per_tick > 0 && entry > 0 && entry < SCALE,
            ProgramError::InvalidArgument,
        )?;
        require(
            fresh(observed, now)
                && if perp {
                    expires == PERP_EXPIRY
                } else {
                    (scenario || expires != PERP_EXPIRY)
                        && expires > now
                        && expires
                            <= now.saturating_add(if scenario {
                                MAX_SCENARIO_TERM
                            } else {
                                MAX_TERM
                            })
                },
            ProgramError::InvalidArgument,
        )?;
        let nonce_bytes = nonce.to_le_bytes();
        let seeds = [SEED, trader.key.as_ref(), nonce_bytes.as_slice()];
        let (pda, bump) = Pubkey::find_program_address(&seeds, program_id);
        require(vault.key == &pda, ProgramError::InvalidSeeds)?;
        require(
            vault.owner == &SYSTEM_ID && vault.data_is_empty(),
            ProgramError::AccountAlreadyInitialized,
        )?;

        let trader_loss = cash(if short { SCALE - entry } else { entry }, lamports_per_tick)?;
        let maker_margin = cash(if short { entry } else { SCALE - entry }, lamports_per_tick)?;
        let price_margin = trader_margin
            .checked_sub(close_fee)
            .ok_or(ProgramError::InsufficientFunds)?;
        let protected_margin = trader_loss
            .checked_sub(price_margin)
            .ok_or(ProgramError::InvalidArgument)?;

        require(
            !scenario || (!short && protected_margin == 0),
            ProgramError::InvalidArgument,
        )?;
        let minimum = Rent::get()?.minimum_balance(POSITION_LEN);
        let rent_top_up = minimum.saturating_sub(vault.lamports());
        vault
            .lamports()
            .checked_add(rent_top_up)
            .and_then(|value| value.checked_add(trader_margin))
            .and_then(|value| value.checked_add(maker_margin))
            .and_then(|value| value.checked_add(protected_margin))
            .ok_or(ProgramError::ArithmeticOverflow)?;
        if rent_top_up > 0 {
            transfer(trader, vault, system_program, rent_top_up)?;
        }
        let bump_seed = [bump];
        let signer: &[&[u8]] = &[seeds[0], seeds[1], seeds[2], &bump_seed];
        invoke_signed(
            &system::allocate(vault.key, POSITION_LEN as u64),
            &[vault.clone(), system_program.clone()],
            &[signer],
        )?;
        invoke_signed(
            &system::assign(vault.key, program_id),
            &[vault.clone(), system_program.clone()],
            &[signer],
        )?;
        transfer(trader, vault, system_program, trader_margin)?;
        transfer(maker, vault, system_program, maker_margin)?;
        transfer(protector, vault, system_program, protected_margin)?;

        let position = Position {
            status: if scenario {
                SCENARIO_OPEN
            } else {
                POSITION_OPEN
            },
            trader: trader.key.to_bytes(),
            maker: maker.key.to_bytes(),
            protector: protector.key.to_bytes(),
            oracle: oracle.key.to_bytes(),
            nonce,
            market,
            short,
            entry,
            lamports_per_tick,
            trader_margin,
            close_fee,
            maker_margin,
            protected_margin,
            expires,
            close_mark: 0,
            payouts: [0; 3],
        };
        return save(vault, &position);
    }

    let mut position = open_vault(program_id, vault, trader.key)?;
    let active_oracle = oracle_rotation(vault)?.map_or(position.oracle, |rotation| rotation.oracle);
    require(
        [
            trader.key.to_bytes(),
            maker.key.to_bytes(),
            protector.key.to_bytes(),
            oracle.key.to_bytes(),
        ] == [
            position.trader,
            position.maker,
            position.protector,
            active_oracle,
        ],
        ProgramError::InvalidArgument,
    )?;
    let refund_at = position.expires.saturating_add(REFUND_DELAY);
    let (status, mark, amounts) = match order {
        Order::Close { mark, observed } => {
            require(
                oracle.is_signer
                    && if position.is_perp() {
                        trader.is_signer
                    } else if position.status == SCENARIO_OPEN {
                        trader.is_signer && now < position.expires
                    } else {
                        trader.is_signer || now >= position.expires
                    },
                ProgramError::MissingRequiredSignature,
            )?;
            require(
                (position.is_perp() || now < refund_at) && fresh(observed, now),
                ProgramError::InvalidArgument,
            )?;
            (2, mark, position.settle(mark)?)
        }
        Order::ResolveScenario {
            no_early,
            yes_late,
            observed,
        } => {
            require(oracle.is_signer, ProgramError::MissingRequiredSignature)?;
            require(
                position.status == SCENARIO_OPEN
                    && (no_early || yes_late)
                    && now < refund_at
                    && fresh(observed, now),
                ProgramError::InvalidArgument,
            )?;
            let mark = if no_early && yes_late { SCALE } else { 0 };
            let status = SCENARIO_RESOLVED_BASE + 2 * u8::from(no_early) + u8::from(yes_late);
            (status, mark, position.settle(mark)?)
        }
        Order::Refund => {
            require(
                !position.is_perp() && now >= refund_at,
                ProgramError::InvalidArgument,
            )?;
            (3, position.entry, position.deposits())
        }
        Order::Liquidate { mark, observed } => {
            position.validate_perp_event(oracle.is_signer, observed, now)?;
            require(
                position.below_maintenance(mark)?,
                ProgramError::InvalidArgument,
            )?;
            (PERP_LIQUIDATED, mark, position.settle(mark)?)
        }
        Order::ResolvePerp { mark, observed } => {
            position.validate_perp_event(oracle.is_signer, observed, now)?;
            (PERP_RESOLVED, mark, position.settle(mark)?)
        }
        Order::VoidPerp { observed } => {
            position.validate_perp_event(oracle.is_signer, observed, now)?;
            (PERP_VOIDED, position.entry, position.deposits())
        }
        Order::TriggerClose {
            revision,
            mark,
            observed,
        } => {
            require(oracle.is_signer, ProgramError::MissingRequiredSignature)?;
            let trigger = next_account_info(&mut accounts)?;
            require(trigger.is_writable, ProgramError::InvalidAccountData)?;
            require(
                trigger.key == &trigger_address(program_id, vault.key).0,
                ProgramError::InvalidSeeds,
            )?;
            let mut triggers = load_triggers(program_id, trigger)?;
            require(
                triggers.revision == revision
                    && triggers.fired == 0
                    && position.allows_early_exit(now)
                    && observed > triggers.armed
                    && fresh(observed, now),
                ProgramError::InvalidArgument,
            )?;
            triggers.fired = triggers.crossing(position.short, mark);
            require(triggers.fired != 0, ProgramError::InvalidArgument)?;
            let amounts = position.settle(mark)?;
            save_triggers(trigger, &triggers)?;
            (2, mark, amounts)
        }
        Order::ThesisClose {
            mark,
            observed,
            commitment,
            evidence,
        } => {
            require(oracle.is_signer, ProgramError::MissingRequiredSignature)?;
            let approval = next_account_info(&mut accounts)?;
            thesis_exit::record_close(
                program_id, vault, approval, &position, now, observed, commitment, evidence,
            )?;
            (2, mark, position.settle(mark)?)
        }
        Order::Open(_)
        | Order::OpenScenario(_)
        | Order::OpenPerp(_)
        | Order::SetTriggers { .. }
        | Order::SetThesisExit { .. }
        | Order::PlaceLimit(_)
        | Order::FillLimit(_)
        | Order::CancelLimit
        | Order::RefundExpiredLimit
        | Order::RotateOracle { .. } => return Err(ProgramError::InvalidInstructionData),
    };
    let total = amounts
        .iter()
        .try_fold(0u64, |sum, amount| sum.checked_add(*amount))
        .ok_or(ProgramError::ArithmeticOverflow)?;
    let remaining = vault
        .lamports()
        .checked_sub(total)
        .ok_or(ProgramError::InsufficientFunds)?;
    require(
        remaining >= Rent::get()?.minimum_balance(vault.data_len()),
        ProgramError::InsufficientFunds,
    )?;

    **vault.try_borrow_mut_lamports()? = remaining;
    for (account, amount) in [trader, maker, protector].into_iter().zip(amounts) {
        let balance = account
            .lamports()
            .checked_add(amount)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        **account.try_borrow_mut_lamports()? = balance;
    }
    position.status = status;
    position.close_mark = mark;
    position.payouts = amounts;
    save(vault, &position)
}

fn oracle_rotation(vault: &AccountInfo) -> Result<Option<OracleRotation>, ProgramError> {
    match vault.data_len() {
        POSITION_LEN => Ok(None),
        ROTATED_POSITION_LEN => {
            let data = vault.try_borrow_data()?;
            let rotation = OracleRotation::try_from_slice(&data[POSITION_LEN..])
                .map_err(|_| ProgramError::InvalidAccountData)?;
            require(rotation.revision != 0, ProgramError::InvalidAccountData)?;
            Ok(Some(rotation))
        }
        _ => Err(ProgramError::InvalidAccountData),
    }
}

fn rotate_oracle(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    now: i64,
    revision: u64,
    valid_after: i64,
    valid_until: i64,
) -> ProgramResult {
    let accounts = &mut accounts.iter();
    let trader = next_account_info(accounts)?;
    let maker = next_account_info(accounts)?;
    let protector = next_account_info(accounts)?;
    let oracle = next_account_info(accounts)?;
    let vault = next_account_info(accounts)?;
    let system = next_account_info(accounts)?;
    require([trader, maker, protector, oracle].iter().all(|account| account.is_signer), ProgramError::MissingRequiredSignature)?;
    require(trader.is_writable && vault.is_writable && system.key == &SYSTEM_ID, ProgramError::InvalidArgument)?;
    let position = open_vault(program_id, vault, trader.key)?;
    let parties = [position.trader, position.maker, position.protector];
    require(
        position.is_perp() && maker.key.to_bytes() == position.maker && protector.key.to_bytes() == position.protector
            && !parties.contains(&oracle.key.to_bytes()) && oracle.key != vault.key && oracle.key != &SYSTEM_ID
            && valid_after > 0 && valid_until > valid_after && valid_until - valid_after <= ORACLE_ROTATION_WINDOW
            && (valid_after..=valid_until).contains(&now),
        ProgramError::InvalidArgument,
    )?;
    let current = oracle_rotation(vault)?;
    require(
        revision == current.as_ref().map_or(0, |rotation| rotation.revision)
            && oracle.key.to_bytes() != current.as_ref().map_or(position.oracle, |rotation| rotation.oracle),
        ProgramError::InvalidArgument,
    )?;
    let next = revision.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;
    if current.is_none() {
        let collateral = position.deposits().into_iter().try_fold(0u64, u64::checked_add)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        let rent = Rent::get()?;
        let required = rent.minimum_balance(ROTATED_POSITION_LEN).checked_add(collateral)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        let top_up = required.saturating_sub(vault.lamports());
        require(top_up <= rent.minimum_balance(ROTATED_POSITION_LEN) - rent.minimum_balance(POSITION_LEN),
            ProgramError::InsufficientFunds)?;
        transfer(trader, vault, system, top_up)?;
        vault.resize(ROTATED_POSITION_LEN)?;
    }
    OracleRotation { oracle: oracle.key.to_bytes(), revision: next }
        .serialize(&mut &mut vault.try_borrow_mut_data()?[POSITION_LEN..])
        .map_err(|_| ProgramError::InvalidAccountData)
}

fn open_vault(
    program_id: &Pubkey,
    vault: &AccountInfo,
    trader: &Pubkey,
) -> Result<Position, ProgramError> {
    require(
        vault.owner == program_id && matches!(vault.data_len(), POSITION_LEN | ROTATED_POSITION_LEN),
        ProgramError::IllegalOwner,
    )?;
    let position = Position::try_from_slice(&vault.try_borrow_data()?[..POSITION_LEN])
        .map_err(|_| ProgramError::InvalidAccountData)?;
    require(
        (position.status == POSITION_OPEN || position.status == SCENARIO_OPEN)
            && position.trader == trader.to_bytes()
            && (vault.data_len() == POSITION_LEN || position.is_perp()),
        ProgramError::InvalidAccountData,
    )?;
    let (expected, _) = Pubkey::find_program_address(
        &[SEED, trader.as_ref(), &position.nonce.to_le_bytes()],
        program_id,
    );
    require(vault.key == &expected, ProgramError::InvalidSeeds)?;
    Ok(position)
}

fn trigger_address(program_id: &Pubkey, vault: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[TRIGGER_SEED, vault.as_ref()], program_id)
}

fn load_triggers(program_id: &Pubkey, trigger: &AccountInfo) -> Result<Triggers, ProgramError> {
    require(
        trigger.owner == program_id && trigger.data_len() == TRIGGER_LEN,
        ProgramError::InvalidAccountData,
    )?;
    Triggers::try_from_slice(&trigger.try_borrow_data()?)
        .map_err(|_| ProgramError::InvalidAccountData)
}

fn save_triggers(trigger: &AccountInfo, triggers: &Triggers) -> ProgramResult {
    triggers
        .serialize(&mut &mut trigger.try_borrow_mut_data()?[..])
        .map_err(|_| ProgramError::InvalidAccountData)
}

fn set_triggers(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    now: i64,
    revision: u64,
    take_profit: u16,
    stop_loss: u16,
) -> ProgramResult {
    let mut accounts = accounts.iter();
    let trader = next_account_info(&mut accounts)?;
    let vault = next_account_info(&mut accounts)?;
    let trigger = next_account_info(&mut accounts)?;
    let system_program = next_account_info(&mut accounts)?;
    require(trader.is_signer, ProgramError::MissingRequiredSignature)?;
    require(
        trader.is_writable && trigger.is_writable,
        ProgramError::InvalidAccountData,
    )?;
    require(
        system_program.key == &SYSTEM_ID,
        ProgramError::IncorrectProgramId,
    )?;
    let position = open_vault(program_id, vault, trader.key)?;
    let (address, bump) = trigger_address(program_id, vault.key);
    require(trigger.key == &address, ProgramError::InvalidSeeds)?;
    require(
        position.allows_early_exit(now)
            && take_profit <= OFF
            && stop_loss <= OFF
            && (take_profit == OFF
                || stop_loss == OFF
                || if position.short {
                    take_profit < stop_loss
                } else {
                    take_profit > stop_loss
                }),
        ProgramError::InvalidArgument,
    )?;

    if trigger.owner == &SYSTEM_ID && trigger.data_is_empty() {
        require(
            revision == 0 && (take_profit != OFF || stop_loss != OFF),
            ProgramError::InvalidArgument,
        )?;
        let rent = Rent::get()?
            .minimum_balance(TRIGGER_LEN)
            .saturating_sub(trigger.lamports());
        transfer(trader, trigger, system_program, rent)?;
        let signer: &[&[u8]] = &[TRIGGER_SEED, vault.key.as_ref(), &[bump]];
        invoke_signed(
            &system::allocate(trigger.key, TRIGGER_LEN as u64),
            &[trigger.clone(), system_program.clone()],
            &[signer],
        )?;
        invoke_signed(
            &system::assign(trigger.key, program_id),
            &[trigger.clone(), system_program.clone()],
            &[signer],
        )?;
    } else {
        let former = load_triggers(program_id, trigger)?;
        require(
            former.revision == revision && former.fired == 0,
            ProgramError::InvalidArgument,
        )?;
    }

    save_triggers(
        trigger,
        &Triggers {
            revision: revision
                .checked_add(1)
                .ok_or(ProgramError::ArithmeticOverflow)?,
            armed: now,
            take_profit,
            stop_loss,
            fired: 0,
        },
    )
}

fn transfer<'a>(
    payer: &AccountInfo<'a>,
    vault: &AccountInfo<'a>,
    system_program: &AccountInfo<'a>,
    amount: u64,
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    invoke(
        &system::transfer(payer.key, vault.key, amount),
        &[payer.clone(), vault.clone(), system_program.clone()],
    )
}

fn save(vault: &AccountInfo, position: &Position) -> ProgramResult {
    position
        .serialize(&mut &mut vault.try_borrow_mut_data()?[..POSITION_LEN])
        .map_err(|_| ProgramError::InvalidAccountData)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn example(short: bool) -> Position {
        Position {
            status: 1,
            trader: [1; 32],
            maker: [2; 32],
            protector: [3; 32],
            oracle: [4; 32],
            nonce: 0,
            market: [5; 32],
            short,
            entry: 4000,
            lamports_per_tick: 2,
            trader_margin: 3000,
            close_fee: 1000,
            maker_margin: if short { 8000 } else { 12000 },
            protected_margin: if short { 10000 } else { 6000 },
            expires: 90,
            close_mark: 0,
            payouts: [0; 3],
        }
    }

    #[test]
    fn trigger_levels_close_the_full_position_only_on_a_crossing() {
        let triggers = Triggers {
            revision: 1,
            armed: 50,
            take_profit: 6000,
            stop_loss: 2000,
            fired: 0,
        };
        assert_eq!(triggers.crossing(false, 6000), 1);
        assert_eq!(triggers.crossing(false, 1999), 2);
        assert_eq!(triggers.crossing(false, 3999), 0);
        let triggers = Triggers {
            take_profit: 0,
            stop_loss: 10_000,
            ..triggers
        };
        assert_eq!(triggers.crossing(true, 0), 1);
        assert_eq!(triggers.crossing(true, 10_000), 2);
        assert_eq!(triggers.crossing(true, 9999), 0);
        let triggers = Triggers {
            take_profit: OFF,
            stop_loss: OFF,
            ..triggers
        };
        assert_eq!(triggers.crossing(true, 0), 0);
    }

    #[test]
    fn long_survives_a_jump_to_zero_using_the_sponsors_funded_margin() {
        assert_eq!(example(false).settle(0).unwrap(), [0, 21000, 0]);
    }

    #[test]
    fn short_survives_a_jump_to_one_using_the_sponsors_funded_margin() {
        assert_eq!(example(true).settle(SCALE).unwrap(), [0, 21000, 0]);
    }

    #[test]
    fn favorable_move_returns_all_protection_and_pays_profit() {
        assert_eq!(example(false).settle(6000).unwrap(), [6000, 9000, 6000]);
        assert!(example(false).settle(10001).is_err());
    }

    #[test]
    fn receipt_serialization_fits_the_allocated_account() {
        let bytes = borsh::to_vec(&example(false)).unwrap();
        assert_eq!(bytes.len(), POSITION_LEN);
    }
}
