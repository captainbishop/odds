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

const SEED: &[u8] = b"community-market";
const DISCRIMINATOR: [u8; 8] = *b"ODDSCM01";
const MAX_TERM: i64 = 90 * 86_400;
const RESOLUTION_WINDOW: i64 = 7 * 86_400;
const OPEN: u8 = 0;
const MATCHED: u8 = 1;
const YES: u8 = 2;
const NO: u8 = 3;
const VOID: u8 = 4;
const CANCELED: u8 = 5;

entrypoint!(process_instruction);

#[derive(BorshDeserialize)]
enum Action {
    Create {
        nonce: u64,
        closes: i64,
        creator_yes: bool,
        creator_stake: u64,
        taker_stake: u64,
        question: String,
        rule: String,
        source: String,
    },
    Take,
    Cancel,
    Resolve { outcome: u8 },
    Refund,
}

#[derive(BorshDeserialize, BorshSerialize)]
struct Market {
    discriminator: [u8; 8],
    status: u8,
    creator_yes: bool,
    nonce: u64,
    closes: i64,
    creator_stake: u64,
    taker_stake: u64,
    creator: [u8; 32],
    resolver: [u8; 32],
    taker: [u8; 32],
    question: String,
    rule: String,
    source: String,
}

impl Market {
    fn validate(&self, now: i64) -> ProgramResult {
        let text = |value: &str, min, max| {
            value.len() >= min && value.len() <= max && value == value.trim()
                && !value.chars().any(char::is_control)
        };
        if self.closes <= now || self.closes > now.saturating_add(MAX_TERM)
            || self.creator == self.resolver || self.resolver == [0; 32]
            || self.creator_stake == 0 || self.taker_stake == 0
            || !text(&self.question, 8, 120) || !text(&self.rule, 16, 280)
            || !text(&self.source, 9, 160) || !self.source.starts_with("https://")
            || self.source.chars().any(char::is_whitespace)
        {
            return Err(ProgramError::InvalidInstructionData);
        }
        self.pot()?;
        Ok(())
    }

    fn pot(&self) -> Result<u64, ProgramError> {
        self.creator_stake.checked_add(self.taker_stake).ok_or(ProgramError::ArithmeticOverflow)
    }

    fn deadline(&self) -> i64 {
        self.closes.saturating_add(RESOLUTION_WINDOW)
    }

    fn result(&self, outcome: u8) -> Result<(u64, u64), ProgramError> {
        match outcome {
            VOID => Ok((self.creator_stake, self.taker_stake)),
            YES | NO if (outcome == YES) == self.creator_yes => Ok((self.pot()?, 0)),
            YES | NO => Ok((0, self.pot()?)),
            _ => Err(ProgramError::InvalidInstructionData),
        }
    }

    fn write(&self, account: &AccountInfo) -> ProgramResult {
        self.serialize(&mut &mut account.try_borrow_mut_data()?[..])
            .map_err(|_| ProgramError::InvalidAccountData)
    }
}

fn read_market(program_id: &Pubkey, account: &AccountInfo) -> Result<Market, ProgramError> {
    if account.owner != program_id || !account.is_writable {
        return Err(ProgramError::IncorrectProgramId);
    }
    let market = Market::try_from_slice(&account.try_borrow_data()?)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    let (expected, _) = Pubkey::find_program_address(
        &[SEED, &market.creator, &market.nonce.to_le_bytes()], program_id,
    );
    if market.discriminator != DISCRIMINATOR || expected != *account.key {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(market)
}

fn deposit<'a>(payer: &AccountInfo<'a>, market: &AccountInfo<'a>, system_account: &AccountInfo<'a>, amount: u64) -> ProgramResult {
    if !payer.is_signer || system_account.key != &SYSTEM_ID {
        return Err(ProgramError::MissingRequiredSignature);
    }
    invoke(&system::transfer(payer.key, market.key, amount), &[payer.clone(), market.clone(), system_account.clone()])
}

fn pay(market: &AccountInfo, to: &AccountInfo, expected: [u8; 32], amount: u64) -> ProgramResult {
    if to.key.to_bytes() != expected || !to.is_writable || to.key == market.key {
        return Err(ProgramError::InvalidArgument);
    }
    if amount == 0 {
        return Ok(());
    }
    let remaining = market.lamports().checked_sub(amount).ok_or(ProgramError::InsufficientFunds)?;
    let received = to.lamports().checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
    **market.try_borrow_mut_lamports()? = remaining;
    **to.try_borrow_mut_lamports()? = received;
    Ok(())
}

fn create<'a>(program_id: &Pubkey, account: &AccountInfo<'a>, creator: &AccountInfo<'a>, system_account: &AccountInfo<'a>,
    market: &Market, now: i64,
) -> ProgramResult {
    market.validate(now)?;
    if !creator.is_signer || account.owner != &SYSTEM_ID || system_account.key != &SYSTEM_ID || !account.data_is_empty() {
        return Err(ProgramError::InvalidArgument);
    }
    let nonce = market.nonce.to_le_bytes();
    let (expected, bump) = Pubkey::find_program_address(&[SEED, creator.key.as_ref(), &nonce], program_id);
    if expected != *account.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let bytes = borsh::to_vec(market).map_err(|_| ProgramError::InvalidAccountData)?;
    let rent = Rent::get()?.minimum_balance(bytes.len());
    let seed: &[&[u8]] = &[SEED, creator.key.as_ref(), &nonce, &[bump]];
    let accounts = [account.clone(), system_account.clone()];
    let shortfall = rent.saturating_sub(account.lamports());
    if shortfall > 0 {
        deposit(creator, account, system_account, shortfall)?;
    }
    invoke_signed(&system::allocate(account.key, bytes.len() as u64), &accounts, &[seed])?;
    invoke_signed(&system::assign(account.key, program_id), &accounts, &[seed])?;
    deposit(creator, account, system_account, market.creator_stake)?;
    account.try_borrow_mut_data()?.copy_from_slice(&bytes);
    Ok(())
}

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let action = Action::try_from_slice(data).map_err(|_| ProgramError::InvalidInstructionData)?;
    let now = Clock::get()?.unix_timestamp;
    let iter = &mut accounts.iter();
    let account = next_account_info(iter)?;
    if let Action::Create { nonce, closes, creator_yes, creator_stake, taker_stake, question, rule, source } = action {
        let creator = next_account_info(iter)?;
        let resolver = next_account_info(iter)?;
        let system_account = next_account_info(iter)?;
        let market = Market { discriminator: DISCRIMINATOR, status: OPEN, creator_yes, nonce, closes, creator_stake, taker_stake,
            creator: creator.key.to_bytes(), resolver: resolver.key.to_bytes(), taker: [0; 32], question, rule, source };
        return create(program_id, account, creator, system_account, &market, now);
    }

    let mut market = read_market(program_id, account)?;
    match action {
        Action::Take if market.status == OPEN && now < market.closes => {
            let taker = next_account_info(iter)?;
            let system_account = next_account_info(iter)?;
            if taker.key.to_bytes() == market.creator || taker.key.to_bytes() == market.resolver {
                return Err(ProgramError::InvalidArgument);
            }
            deposit(taker, account, system_account, market.taker_stake)?;
            market.taker = taker.key.to_bytes();
            market.status = MATCHED;
        }
        Action::Cancel if market.status == OPEN => {
            let creator = next_account_info(iter)?;
            if now < market.closes && !creator.is_signer {
                return Err(ProgramError::MissingRequiredSignature);
            }
            pay(account, creator, market.creator, market.creator_stake)?;
            market.status = CANCELED;
        }
        Action::Resolve { outcome } if market.status == MATCHED && now >= market.closes && now < market.deadline() => {
            let resolver = next_account_info(iter)?;
            if !resolver.is_signer || resolver.key.to_bytes() != market.resolver {
                return Err(ProgramError::MissingRequiredSignature);
            }
            let (creator, taker) = market.result(outcome)?;
            pay(account, next_account_info(iter)?, market.creator, creator)?;
            pay(account, next_account_info(iter)?, market.taker, taker)?;
            market.status = outcome;
        }
        Action::Refund if market.status == MATCHED && now >= market.deadline() => {
            pay(account, next_account_info(iter)?, market.creator, market.creator_stake)?;
            pay(account, next_account_info(iter)?, market.taker, market.taker_stake)?;
            market.status = VOID;
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    }
    market.write(account)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn market(creator_yes: bool) -> Market {
        Market { discriminator: DISCRIMINATOR, status: MATCHED, creator_yes, nonce: 3, closes: 1_000,
            creator_stake: 60, taker_stake: 40, creator: [1; 32], resolver: [2; 32], taker: [3; 32],
            question: "Will the event occur?".into(), rule: "Yes if the official source confirms the event.".into(),
            source: "https://example.com/event".into() }
    }

    #[test]
    fn winner_is_paid_the_exact_pot_and_void_refunds_each_side() {
        assert_eq!(market(true).result(YES), Ok((100, 0)));
        assert_eq!(market(true).result(NO), Ok((0, 100)));
        assert_eq!(market(false).result(YES), Ok((0, 100)));
        assert_eq!(market(false).result(NO), Ok((100, 0)));
        assert_eq!(market(false).result(VOID), Ok((60, 40)));
        assert!(market(true).result(MATCHED).is_err());
    }

    #[test]
    fn draft_requires_two_positive_stakes_and_an_independent_resolver() {
        let mut terms = market(true);
        assert!(terms.validate(999).is_ok());
        assert!(terms.validate(1_000).is_err());
        terms.resolver = terms.creator;
        assert!(terms.validate(999).is_err());
        terms.resolver = [2; 32];
        terms.taker_stake = 0;
        assert!(terms.validate(999).is_err());
        terms.taker_stake = u64::MAX;
        assert!(terms.validate(999).is_err());
    }
}
