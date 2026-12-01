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

const SCALE: u16 = 10_000;
const MAX_MARK_AGE: i64 = 30;
const MAX_TERM: i64 = 7 * 86_400;
const REFUND_DELAY: i64 = 60;
const POSITION_LEN: usize = 246;
const SEED: &[u8] = b"position";

entrypoint!(process_instruction);

#[derive(BorshDeserialize)]
enum Order {
    Open {
        nonce: u64,
        market: [u8; 32],
        short: bool,
        entry: u16,
        lamports_per_tick: u64,
        trader_margin: u64,
        close_fee: u64,
        observed: i64,
        expires: i64,
    },
    Close {
        mark: u16,
        observed: i64,
    },
    Refund,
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
    let now = Clock::get()?.unix_timestamp;

    if let Order::Open {
        nonce,
        market,
        short,
        entry,
        lamports_per_tick,
        trader_margin,
        close_fee,
        observed,
        expires,
    } = order
    {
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
            fresh(observed, now) && expires > now && expires <= now.saturating_add(MAX_TERM),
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
            status: 1,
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

    require(
        vault.owner == program_id && vault.data_len() == POSITION_LEN,
        ProgramError::IllegalOwner,
    )?;
    let mut position = Position::try_from_slice(&vault.try_borrow_data()?)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    require(position.status == 1, ProgramError::InvalidAccountData)?;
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
            position.oracle,
        ],
        ProgramError::InvalidArgument,
    )?;
    let (expected, _) = Pubkey::find_program_address(
        &[SEED, trader.key.as_ref(), &position.nonce.to_le_bytes()],
        program_id,
    );
    require(vault.key == &expected, ProgramError::InvalidSeeds)?;

    let refund_at = position.expires.saturating_add(REFUND_DELAY);
    let (status, mark, amounts) = match order {
        Order::Close { mark, observed } => {
            require(
                oracle.is_signer && (trader.is_signer || now >= position.expires),
                ProgramError::MissingRequiredSignature,
            )?;
            require(
                now < refund_at && fresh(observed, now),
                ProgramError::InvalidArgument,
            )?;
            (2, mark, position.settle(mark)?)
        }
        Order::Refund => {
            require(now >= refund_at, ProgramError::InvalidArgument)?;
            (
                3,
                position.entry,
                [
                    position.trader_margin,
                    position.maker_margin,
                    position.protected_margin,
                ],
            )
        }
        Order::Open { .. } => return Err(ProgramError::InvalidInstructionData),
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
        remaining >= Rent::get()?.minimum_balance(POSITION_LEN),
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
        .serialize(&mut &mut vault.try_borrow_mut_data()?[..])
        .map_err(|_| ProgramError::InvalidAccountData)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example(short: bool) -> Position {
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
