use super::{
    cash, fresh, require, save, transfer, Position, MAX_TERM, PERP_EXPIRY, POSITION_LEN,
    POSITION_OPEN, SCALE, SEED,
};
use borsh::{BorshDeserialize, BorshSerialize};
use solana_program::{
    account_info::{next_account_info, AccountInfo},
    entrypoint::ProgramResult,
    program::invoke_signed,
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};
use solana_system_interface::{instruction as system, program::ID as SYSTEM_ID};

const LIMIT_SEED: &[u8] = b"limit";
const LIMIT_LEN: usize = 207;
const MIN_POSITION_TERM: i64 = 45;
const MAX_SIZE: u64 = 100_000;
const CLOSE_FEE: u64 = 5_000;

#[derive(BorshDeserialize, BorshSerialize)]
pub(super) struct LimitTerms {
    nonce: u64,
    market: [u8; 32],
    short: bool,
    limit: u16,
    lamports_per_tick: u64,
    close_fee: u64,
    expires: i64,
    position_term: u32,
}

#[derive(BorshDeserialize, BorshSerialize)]
pub(super) struct LimitFill {
    entry: u16,
    worst_fill: u16,
    observed: i64,
    quote_digest: [u8; 32],
    position_expires: i64,
}

#[derive(BorshDeserialize, BorshSerialize)]
struct RestingLimit {
    parties: [[u8; 32]; 4],
    terms: LimitTerms,
    placed: i64,
}

impl LimitTerms {
    fn collateral(&self, entry: u16) -> Result<[u64; 3], ProgramError> {
        let adverse = if self.short { SCALE - entry } else { entry };
        let loss = cash(adverse, self.lamports_per_tick)?;
        let price_margin = loss / 2;
        Ok([
            price_margin + self.close_fee,
            cash(SCALE - adverse, self.lamports_per_tick)?,
            loss - price_margin,
        ])
    }
}

impl RestingLimit {
    fn position(&self, fill: LimitFill, now: i64) -> Result<Position, ProgramError> {
        let terms = &self.terms;
        let valid_position_expiry = if terms.position_term == 0 {
            fill.position_expires == PERP_EXPIRY
        } else {
            fill.position_expires != PERP_EXPIRY
                && (now.saturating_add(MIN_POSITION_TERM)
                    ..=now.saturating_add(i64::from(terms.position_term)))
                    .contains(&fill.position_expires)
        };
        require(
            now < terms.expires
                && fill.observed > self.placed
                && fresh(fill.observed, now)
                && fill.quote_digest != [0; 32]
                && valid_position_expiry
                && (1..SCALE).contains(&fill.entry)
                && (1..SCALE).contains(&fill.worst_fill)
                && if terms.short {
                    terms.limit <= fill.worst_fill && fill.worst_fill <= fill.entry
                } else {
                    fill.entry <= fill.worst_fill && fill.worst_fill <= terms.limit
                },
            ProgramError::InvalidArgument,
        )?;
        let [trader, maker, protector, oracle] = self.parties;
        let [trader_margin, maker_margin, protected_margin] = terms.collateral(fill.entry)?;
        Ok(Position {
            status: POSITION_OPEN,
            trader,
            maker,
            protector,
            oracle,
            nonce: terms.nonce,
            market: terms.market,
            short: terms.short,
            entry: fill.entry,
            lamports_per_tick: terms.lamports_per_tick,
            trader_margin,
            close_fee: terms.close_fee,
            maker_margin,
            protected_margin,
            expires: fill.position_expires,
            close_mark: 0,
            payouts: [0; 3],
        })
    }
}

pub(super) fn place(
    program: &Pubkey,
    accounts: &[AccountInfo],
    now: i64,
    terms: LimitTerms,
) -> ProgramResult {
    let mut accounts = accounts.iter();
    let trader = next_account_info(&mut accounts)?;
    let maker = next_account_info(&mut accounts)?;
    let protector = next_account_info(&mut accounts)?;
    let oracle = next_account_info(&mut accounts)?;
    let limit = next_account_info(&mut accounts)?;
    let vault = next_account_info(&mut accounts)?;
    let system_program = next_account_info(&mut accounts)?;
    require(trader.is_signer, ProgramError::MissingRequiredSignature)?;
    require(
        trader.is_writable && limit.is_writable,
        ProgramError::InvalidAccountData,
    )?;
    require(
        system_program.key == &SYSTEM_ID,
        ProgramError::IncorrectProgramId,
    )?;
    let parties = [trader, maker, protector, oracle].map(|account| account.key.to_bytes());
    require(
        parties
            .iter()
            .enumerate()
            .all(|(index, party)| !parties[..index].contains(party))
            && parties
                .iter()
                .all(|party| *party != limit.key.to_bytes() && *party != vault.key.to_bytes())
            && terms.market != [0; 32]
            && (1..SCALE).contains(&terms.limit)
            && (1..=MAX_SIZE).contains(&terms.lamports_per_tick)
            && terms.close_fee == CLOSE_FEE
            && (terms.position_term == 0
                || (MIN_POSITION_TERM..=MAX_TERM).contains(&i64::from(terms.position_term)))
            && now < terms.expires
            && terms.expires <= now.saturating_add(MAX_TERM),
        ProgramError::InvalidArgument,
    )?;

    let nonce = terms.nonce.to_le_bytes();
    let limit_seeds = [LIMIT_SEED, trader.key.as_ref(), nonce.as_slice()];
    let vault_seeds = [SEED, trader.key.as_ref(), nonce.as_slice()];
    let (expected, bump) = Pubkey::find_program_address(&limit_seeds, program);
    require(limit.key == &expected, ProgramError::InvalidSeeds)?;
    require(
        vault.key == &Pubkey::find_program_address(&vault_seeds, program).0,
        ProgramError::InvalidSeeds,
    )?;
    require(
        [limit, vault]
            .iter()
            .all(|account| account.owner == &SYSTEM_ID && account.data_is_empty()),
        ProgramError::AccountAlreadyInitialized,
    )?;

    let rent = Rent::get()?;
    let [margin, _, _] = terms.collateral(terms.limit)?;
    let escrow = margin
        .checked_add(rent.minimum_balance(POSITION_LEN))
        .and_then(|value| value.checked_add(rent.minimum_balance(LIMIT_LEN)))
        .ok_or(ProgramError::ArithmeticOverflow)?;
    transfer(trader, limit, system_program, escrow)?;
    let signer = [limit_seeds[0], limit_seeds[1], limit_seeds[2], &[bump]];
    allocate(program, limit, system_program, &signer, LIMIT_LEN)?;
    RestingLimit {
        parties,
        terms,
        placed: now,
    }
    .serialize(&mut &mut limit.try_borrow_mut_data()?[..])
    .map_err(|_| ProgramError::InvalidAccountData)
}

pub(super) fn fill(
    program: &Pubkey,
    accounts: &[AccountInfo],
    now: i64,
    fill: LimitFill,
) -> ProgramResult {
    let mut accounts = accounts.iter();
    let trader = next_account_info(&mut accounts)?;
    let maker = next_account_info(&mut accounts)?;
    let protector = next_account_info(&mut accounts)?;
    let oracle = next_account_info(&mut accounts)?;
    let limit = next_account_info(&mut accounts)?;
    let vault = next_account_info(&mut accounts)?;
    let system_program = next_account_info(&mut accounts)?;
    require(
        [maker, protector, oracle]
            .iter()
            .all(|account| account.is_signer),
        ProgramError::MissingRequiredSignature,
    )?;
    require(
        [trader, maker, protector, limit, vault]
            .iter()
            .all(|account| account.is_writable),
        ProgramError::InvalidAccountData,
    )?;
    require(
        system_program.key == &SYSTEM_ID,
        ProgramError::IncorrectProgramId,
    )?;
    let resting = load(program, trader, limit)?;
    require(
        resting.parties == [trader, maker, protector, oracle].map(|account| account.key.to_bytes()),
        ProgramError::InvalidArgument,
    )?;
    let position = resting.position(fill, now)?;
    let nonce = position.nonce.to_le_bytes();
    let seeds = [SEED, trader.key.as_ref(), nonce.as_slice()];
    let (expected, bump) = Pubkey::find_program_address(&seeds, program);
    require(vault.key == &expected, ProgramError::InvalidSeeds)?;
    require(
        vault.owner == &SYSTEM_ID && vault.data_is_empty(),
        ProgramError::AccountAlreadyInitialized,
    )?;

    let rent_top_up = Rent::get()?
        .minimum_balance(POSITION_LEN)
        .saturating_sub(vault.lamports());
    let contribution = rent_top_up
        .checked_add(position.trader_margin)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    let signer = [seeds[0], seeds[1], seeds[2], &[bump]];
    allocate(program, vault, system_program, &signer, POSITION_LEN)?;
    transfer(maker, vault, system_program, position.maker_margin)?;
    transfer(protector, vault, system_program, position.protected_margin)?;
    pay(limit, vault, contribution)?;
    drain(trader, limit)?;
    save(vault, &position)
}

pub(super) fn release(
    program: &Pubkey,
    accounts: &[AccountInfo],
    now: i64,
    expired: bool,
) -> ProgramResult {
    let mut accounts = accounts.iter();
    let trader = next_account_info(&mut accounts)?;
    let limit = next_account_info(&mut accounts)?;
    require(
        trader.is_writable && limit.is_writable,
        ProgramError::InvalidAccountData,
    )?;
    let resting = load(program, trader, limit)?;
    if expired {
        require(now >= resting.terms.expires, ProgramError::InvalidArgument)?;
    } else {
        require(trader.is_signer, ProgramError::MissingRequiredSignature)?;
    }
    drain(trader, limit)
}

fn load(
    program: &Pubkey,
    trader: &AccountInfo,
    limit: &AccountInfo,
) -> Result<RestingLimit, ProgramError> {
    require(
        limit.owner == program && limit.data_len() == LIMIT_LEN,
        ProgramError::InvalidAccountData,
    )?;
    let resting = RestingLimit::try_from_slice(&limit.try_borrow_data()?)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    let (expected, _) = Pubkey::find_program_address(
        &[
            LIMIT_SEED,
            trader.key.as_ref(),
            &resting.terms.nonce.to_le_bytes(),
        ],
        program,
    );
    require(
        limit.key == &expected && resting.parties[0] == trader.key.to_bytes(),
        ProgramError::InvalidSeeds,
    )?;
    Ok(resting)
}

fn allocate<'a>(
    program: &Pubkey,
    account: &AccountInfo<'a>,
    system_program: &AccountInfo<'a>,
    seeds: &[&[u8]],
    len: usize,
) -> ProgramResult {
    invoke_signed(
        &system::allocate(account.key, len as u64),
        &[account.clone(), system_program.clone()],
        &[seeds],
    )?;
    invoke_signed(
        &system::assign(account.key, program),
        &[account.clone(), system_program.clone()],
        &[seeds],
    )
}

fn pay(source: &AccountInfo, recipient: &AccountInfo, amount: u64) -> ProgramResult {
    let remaining = source
        .lamports()
        .checked_sub(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    let total = recipient
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    **source.try_borrow_mut_lamports()? = remaining;
    **recipient.try_borrow_mut_lamports()? = total;
    Ok(())
}

fn drain(trader: &AccountInfo, limit: &AccountInfo) -> ProgramResult {
    pay(limit, trader, limit.lamports())?;
    limit.resize(0)?;
    limit.assign(&SYSTEM_ID);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fill_preserves_the_position_type_the_trader_signed() {
        let mut order = RestingLimit {
            parties: [[1; 32], [2; 32], [3; 32], [4; 32]],
            terms: LimitTerms {
                nonce: 1,
                market: [5; 32],
                short: false,
                limit: 4_500,
                lamports_per_tick: 2,
                close_fee: CLOSE_FEE,
                expires: 130,
                position_term: 0,
            },
            placed: 99,
        };
        let fill = |position_expires, observed| LimitFill {
            entry: 4_000,
            worst_fill: 4_200,
            observed,
            quote_digest: [6; 32],
            position_expires,
        };

        let position = order.position(fill(0, 100), 100).unwrap();
        assert!(position.is_perp());
        assert!(order.position(fill(145, 100), 100).is_err());
        assert!(order.position(fill(0, 130), 130).is_err());

        order.terms.position_term = 60;
        assert!(order.position(fill(0, 100), 100).is_err());
        assert!(order.position(fill(144, 100), 100).is_err());
        for expires in [145, 160] {
            let position = order.position(fill(expires, 100), 100).unwrap();
            assert!(!position.is_perp());
            assert_eq!(position.expires, expires);
        }
        assert!(order.position(fill(161, 100), 100).is_err());

        order.placed = -51;
        assert!(order.position(fill(0, -50), -50).is_err());
        assert_eq!(order.position(fill(-1, -50), -50).unwrap().expires, -1);
    }
}
