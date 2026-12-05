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

mod book;
mod pool;

use book::{Order, ORDER_CAPACITY};
const MARKET_SEED: &[u8] = b"exchange-market";
const OWNER_SEED: &[u8] = b"exchange-owner";
const MARKET_MARKER: [u8; 8] = *b"ODDSEX01";
const OWNER_MARKER: [u8; 8] = *b"ODDSOW01";
const PAR: u64 = 10_000;
const MAX_TERM: i64 = 90 * 86_400;
const RESOLUTION_WINDOW: i64 = 7 * 86_400;
const BAD_TERMS: ProgramError = ProgramError::InvalidInstructionData;
const BAD_ACCOUNT: ProgramError = ProgramError::InvalidAccountData;
const MATH: ProgramError = ProgramError::ArithmeticOverflow;
const FUNDS: ProgramError = ProgramError::InsufficientFunds;

entrypoint!(process_instruction);

#[derive(BorshDeserialize)]
enum Action {
    Create {
        nonce: u64,
        closes: i64,
        question: String,
        rule: String,
        source: String,
    },
    Place {
        yes: bool,
        limit: u16,
        units: u64,
        immediate: bool,
    },
    Collect {
        id: u64,
        cancel: bool,
    },
    Add {
        sets: u64,
        min_shares: u64,
    },
    Remove {
        shares: u64,
        min_yes: u64,
        min_no: u64,
    },
    Buy {
        yes: bool,
        sets: u64,
        min_units: u64,
    },
    Sell {
        yes: bool,
        sets: u64,
        max_units: u64,
    },
    Resolve {
        result: u8,
    },
    Claim,
    Merge {
        units: u64,
    },
    Crank {
        id: u64,
    },
}

#[derive(BorshDeserialize, BorshSerialize)]
struct Market {
    marker: [u8; 8],
    resolver: [u8; 32],
    creator: [u8; 32],
    closes: i64,
    nonce: u64,
    result: u8,
    next_order: u64,
    locked: u64,
    pool_yes: u64,
    pool_no: u64,
    lp_supply: u64,
    orders: [Order; ORDER_CAPACITY],
    question: String,
    rule: String,
    source: String,
    alternate_resolvers: [[u8; 32]; 2],
    votes: [u8; 3],
}

impl Market {
    fn resolvers(&self) -> [[u8; 32]; 3] {
        [
            self.resolver,
            self.alternate_resolvers[0],
            self.alternate_resolvers[1],
        ]
    }
}

#[derive(BorshDeserialize, BorshSerialize)]
struct Holding {
    marker: [u8; 8],
    owner: [u8; 32],
    market: [u8; 32],
    yes: u64,
    no: u64,
    lp: u64,
}

impl Holding {
    fn shares(&mut self, yes: bool) -> &mut u64 {
        if yes {
            &mut self.yes
        } else {
            &mut self.no
        }
    }
}

fn pay(amount: u64, market: &AccountInfo, actor: &AccountInfo) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    let remaining = market.lamports().checked_sub(amount).ok_or(FUNDS)?;
    let received = actor.lamports().checked_add(amount).ok_or(MATH)?;
    **market.try_borrow_mut_lamports()? = remaining;
    **actor.try_borrow_mut_lamports()? = received;
    Ok(())
}

fn deposit<'a>(
    amount: u64,
    payer: &AccountInfo<'a>,
    to: &AccountInfo<'a>,
    system_account: &AccountInfo<'a>,
) -> ProgramResult {
    if system_account.key != &SYSTEM_ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if amount == 0 {
        return Ok(());
    }
    invoke(
        &system::transfer(payer.key, to.key, amount),
        &[payer.clone(), to.clone(), system_account.clone()],
    )
}

fn allocate<'a>(
    program: &Pubkey,
    account: &AccountInfo<'a>,
    payer: &AccountInfo<'a>,
    system_account: &AccountInfo<'a>,
    size: usize,
    seeds: &[&[u8]],
) -> ProgramResult {
    if account.owner != &SYSTEM_ID || !account.data_is_empty() || system_account.key != &SYSTEM_ID {
        return Err(BAD_ACCOUNT);
    }
    let rent = Rent::get()?.minimum_balance(size);
    deposit(
        rent.saturating_sub(account.lamports()),
        payer,
        account,
        system_account,
    )?;
    let accounts = [account.clone(), system_account.clone()];
    invoke_signed(
        &system::allocate(account.key, size as u64),
        &accounts,
        &[seeds],
    )?;
    invoke_signed(&system::assign(account.key, program), &accounts, &[seeds])
}

fn write<T: BorshSerialize>(value: &T, account: &AccountInfo) -> ProgramResult {
    value
        .serialize(&mut &mut account.try_borrow_mut_data()?[..])
        .map_err(|_| BAD_ACCOUNT)
}

fn load_market(program: &Pubkey, account: &AccountInfo) -> Result<Box<Market>, ProgramError> {
    if account.owner != program {
        return Err(ProgramError::IncorrectProgramId);
    }
    let value =
        Box::new(Market::try_from_slice(&account.try_borrow_data()?).map_err(|_| BAD_ACCOUNT)?);
    let (expected, _) = Pubkey::find_program_address(
        &[MARKET_SEED, &value.creator, &value.nonce.to_le_bytes()],
        program,
    );
    if expected != *account.key || value.marker != MARKET_MARKER {
        return Err(BAD_ACCOUNT);
    }
    Ok(value)
}

fn load_holding<'a>(
    program: &Pubkey,
    market: &Pubkey,
    owner: &Pubkey,
    account: &AccountInfo<'a>,
    payer: &AccountInfo<'a>,
    system_account: &AccountInfo<'a>,
) -> Result<Holding, ProgramError> {
    let seeds = [OWNER_SEED, market.as_ref(), owner.as_ref()];
    let (expected, bump) = Pubkey::find_program_address(&seeds, program);
    if expected != *account.key {
        return Err(ProgramError::InvalidSeeds);
    }
    if account.owner == program {
        let value =
            Holding::try_from_slice(&account.try_borrow_data()?).map_err(|_| BAD_ACCOUNT)?;
        if value.marker != OWNER_MARKER
            || value.market != market.to_bytes()
            || value.owner != owner.to_bytes()
        {
            return Err(BAD_ACCOUNT);
        }
        return Ok(value);
    }
    allocate(
        program,
        account,
        payer,
        system_account,
        96,
        &[seeds[0], seeds[1], seeds[2], &[bump]],
    )?;
    Ok(Holding {
        marker: OWNER_MARKER,
        owner: owner.to_bytes(),
        market: market.to_bytes(),
        yes: 0,
        no: 0,
        lp: 0,
    })
}

fn market_open(market: &Market, now: i64) -> ProgramResult {
    if now >= market.closes || market.result != 0 {
        return Err(BAD_TERMS);
    }
    Ok(())
}

fn verify_balance(market: &Market, account: &AccountInfo) -> ProgramResult {
    let rent = Rent::get()?.minimum_balance(account.data_len()) as u128;
    let order_reserves = market
        .orders
        .iter()
        .map(|order| order.cash as u128)
        .sum::<u128>();
    if (account.lamports() as u128) < rent + market.locked as u128 + order_reserves {
        return Err(FUNDS);
    }
    Ok(())
}

fn create_market<'a>(
    program: &Pubkey,
    account: &AccountInfo<'a>,
    actor: &AccountInfo<'a>,
    system_account: &AccountInfo<'a>,
    market: &Market,
    now: i64,
) -> ProgramResult {
    let text = |value: &str, min, max| {
        value.len() >= min
            && value.len() <= max
            && value == value.trim()
            && !value.chars().any(char::is_control)
    };
    let [first, second, third] = market.resolvers();
    if market.closes <= now
        || market.closes > now.saturating_add(MAX_TERM)
        || first == second
        || first == third
        || second == third
        || [first, second, third]
            .iter()
            .any(|key| key == &market.creator || key == SYSTEM_ID.as_ref())
        || !text(&market.question, 8, 120)
        || !text(&market.rule, 16, 280)
        || !text(&market.source, 9, 160)
        || !market.source.starts_with("https://")
        || market.source.chars().any(char::is_whitespace)
    {
        return Err(BAD_TERMS);
    }
    let nonce = market.nonce.to_le_bytes();
    let (expected, bump) =
        Pubkey::find_program_address(&[MARKET_SEED, actor.key.as_ref(), &nonce], program);
    if expected != *account.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let bytes = borsh::to_vec(market).map_err(|_| BAD_ACCOUNT)?;
    allocate(
        program,
        account,
        actor,
        system_account,
        bytes.len(),
        &[MARKET_SEED, actor.key.as_ref(), &nonce, &[bump]],
    )?;
    account.try_borrow_mut_data()?.copy_from_slice(&bytes);
    Ok(())
}

fn resolve(market: &mut Market, actor: &Pubkey, result: u8, now: i64) -> ProgramResult {
    if market.result != 0 || now < market.closes || !(1..=3).contains(&result) {
        return Err(BAD_TERMS);
    }
    if now >= market.closes.saturating_add(RESOLUTION_WINDOW) {
        if result != 3 {
            return Err(BAD_TERMS);
        }
        market.result = result;
        return Ok(());
    }
    let index = market
        .resolvers()
        .iter()
        .position(|key| key == actor.as_ref())
        .ok_or(ProgramError::MissingRequiredSignature)?;
    if market.votes[index] != 0 {
        return Err(BAD_TERMS);
    }
    market.votes[index] = result;
    if market.votes.iter().filter(|&&vote| vote == result).count() >= 2 {
        market.result = result;
    }
    Ok(())
}

pub fn process_instruction(
    program: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    let action = Action::try_from_slice(data).map_err(|_| BAD_TERMS)?;
    let now = Clock::get()?.unix_timestamp;
    let mut iter = accounts.iter();
    let account = next_account_info(&mut iter)?;
    let actor = next_account_info(&mut iter)?;
    if !actor.is_signer || actor.key == account.key || !account.is_writable {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if let Action::Create {
        nonce,
        closes,
        question,
        rule,
        source,
    } = action
    {
        let resolver = next_account_info(&mut iter)?;
        let second = next_account_info(&mut iter)?;
        let third = next_account_info(&mut iter)?;
        let system_account = next_account_info(&mut iter)?;
        let market = Market {
            marker: MARKET_MARKER,
            resolver: resolver.key.to_bytes(),
            creator: actor.key.to_bytes(),
            closes,
            nonce,
            result: 0,
            next_order: 1,
            locked: 0,
            pool_yes: 0,
            pool_no: 0,
            lp_supply: 0,
            orders: [Order::default(); ORDER_CAPACITY],
            question,
            rule,
            source,
            alternate_resolvers: [second.key.to_bytes(), third.key.to_bytes()],
            votes: [0; 3],
        };
        return create_market(program, account, actor, system_account, &market, now);
    }
    let mut market = load_market(program, account)?;
    match action {
        Action::Resolve { result } => resolve(&mut market, actor.key, result, now)?,
        Action::Crank { id } => {
            let owner = next_account_info(&mut iter)?;
            let position = next_account_info(&mut iter)?;
            let system_account = next_account_info(&mut iter)?;
            if !actor.is_writable || !position.is_writable {
                return Err(BAD_ACCOUNT);
            }
            let mut balance = load_holding(
                program,
                account.key,
                owner.key,
                position,
                actor,
                system_account,
            )?;
            market.collect(&mut balance, id, false)?;
            write(&balance, position)?;
        }
        _ => {
            let position = next_account_info(&mut iter)?;
            let system_account = next_account_info(&mut iter)?;
            if !actor.is_writable || !position.is_writable || actor.key == position.key {
                return Err(BAD_ACCOUNT);
            }
            let mut balance = load_holding(
                program,
                account.key,
                actor.key,
                position,
                actor,
                system_account,
            )?;
            apply_holding_action(
                &mut market,
                &mut balance,
                action,
                now,
                account,
                actor,
                system_account,
            )?;
            write(&balance, position)?;
        }
    }
    verify_balance(&market, account)?;
    write(&*market, account)
}

fn apply_holding_action<'a>(
    market: &mut Market,
    balance: &mut Holding,
    action: Action,
    now: i64,
    account: &AccountInfo<'a>,
    actor: &AccountInfo<'a>,
    system_account: &AccountInfo<'a>,
) -> ProgramResult {
    match action {
        Action::Place {
            yes,
            limit,
            units,
            immediate,
        } => {
            market_open(market, now)?;
            if market.resolvers().contains(&balance.owner) {
                return Err(BAD_TERMS);
            }
            let paid = market.place(balance, yes, limit, units, immediate)?;
            deposit(paid, actor, account, system_account)
        }
        Action::Collect { id, cancel } => {
            let paid = market.collect(balance, id, cancel || now >= market.closes)?;
            pay(paid, account, actor)
        }
        Action::Remove {
            shares,
            min_yes,
            min_no,
        } => market.remove(balance, shares, min_yes, min_no),
        Action::Claim => {
            let paid = match market.result {
                1 => balance.yes.checked_mul(PAR).ok_or(MATH)?,
                2 => balance.no.checked_mul(PAR).ok_or(MATH)?,
                3 => balance
                    .yes
                    .checked_add(balance.no)
                    .and_then(|total| total.checked_mul(PAR / 2))
                    .ok_or(MATH)?,
                _ => return Err(BAD_TERMS),
            };
            if balance.yes == 0 && balance.no == 0 {
                return Err(BAD_TERMS);
            }
            market.locked = market.locked.checked_sub(paid).ok_or(FUNDS)?;
            balance.yes = 0;
            balance.no = 0;
            pay(paid, account, actor)
        }
        Action::Merge { units } => {
            if units == 0 {
                return Err(BAD_TERMS);
            }
            balance.yes = balance.yes.checked_sub(units).ok_or(FUNDS)?;
            balance.no = balance.no.checked_sub(units).ok_or(FUNDS)?;
            let paid = units.checked_mul(PAR).ok_or(MATH)?;
            market.locked = market.locked.checked_sub(paid).ok_or(FUNDS)?;
            pay(paid, account, actor)
        }
        Action::Add { sets, min_shares } => {
            market_open(market, now)?;
            if market.resolvers().contains(&balance.owner) {
                return Err(BAD_TERMS);
            }
            let cost = sets.checked_mul(PAR).ok_or(MATH)?;
            market.add(balance, sets, min_shares)?;
            market.locked = market.locked.checked_add(cost).ok_or(MATH)?;
            deposit(cost, actor, account, system_account)
        }
        Action::Buy {
            yes,
            sets,
            min_units,
        } => {
            market_open(market, now)?;
            if market.resolvers().contains(&balance.owner) {
                return Err(BAD_TERMS);
            }
            let cost = sets.checked_mul(PAR).ok_or(MATH)?;
            market.buy(balance, yes, sets, min_units)?;
            market.locked = market.locked.checked_add(cost).ok_or(MATH)?;
            deposit(cost, actor, account, system_account)
        }
        Action::Sell {
            yes,
            sets,
            max_units,
        } => {
            market_open(market, now)?;
            let paid = sets.checked_mul(PAR).ok_or(MATH)?;
            market.sell(balance, yes, sets, max_units)?;
            market.locked = market.locked.checked_sub(paid).ok_or(FUNDS)?;
            pay(paid, account, actor)
        }
        _ => Err(BAD_TERMS),
    }
}

#[cfg(test)]
fn fixture_market() -> Market {
    Market {
        marker: MARKET_MARKER,
        resolver: [4; 32],
        creator: [3; 32],
        closes: 120,
        nonce: 1,
        result: 0,
        next_order: 1,
        locked: 0,
        pool_yes: 0,
        pool_no: 0,
        lp_supply: 0,
        orders: [Order::default(); ORDER_CAPACITY],
        question: "Will the event occur?".into(),
        rule: "Yes if the official source confirms it.".into(),
        source: "https://example.com/event".into(),
        alternate_resolvers: [[5; 32], [6; 32]],
        votes: [0; 3],
    }
}

#[cfg(test)]
fn fixture_holding(owner: u8) -> Holding {
    Holding {
        marker: OWNER_MARKER,
        owner: [owner; 32],
        market: [9; 32],
        yes: 0,
        no: 0,
        lp: 0,
    }
}

#[cfg(test)]
#[test]
fn two_distinct_resolvers_can_settle_without_the_primary_wallet() {
    let mut market = fixture_market();
    assert_eq!(
        resolve(&mut market, &Pubkey::new_from_array([4; 32]), 1, 119),
        Err(BAD_TERMS)
    );
    assert_eq!(
        resolve(&mut market, &Pubkey::new_from_array([3; 32]), 1, 120),
        Err(ProgramError::MissingRequiredSignature)
    );
    assert_eq!(
        resolve(&mut market, &Pubkey::new_from_array([5; 32]), 1, 121),
        Ok(())
    );
    assert_eq!(market.result, 0);
    assert_eq!(
        resolve(&mut market, &Pubkey::new_from_array([5; 32]), 2, 122),
        Err(BAD_TERMS)
    );
    assert_eq!(
        resolve(&mut market, &Pubkey::new_from_array([6; 32]), 1, 123),
        Ok(())
    );
    assert_eq!(market.result, 1);
    assert_eq!(
        resolve(&mut market, &Pubkey::new_from_array([4; 32]), 1, 124),
        Err(BAD_TERMS)
    );
}

#[cfg(test)]
#[test]
fn disagreement_reaches_the_public_void_path_at_the_deadline() {
    let mut expired = fixture_market();
    assert_eq!(
        resolve(&mut expired, &Pubkey::new_from_array([4; 32]), 1, 121),
        Ok(())
    );
    assert_eq!(
        resolve(&mut expired, &Pubkey::new_from_array([6; 32]), 2, 122),
        Ok(())
    );
    assert_eq!(expired.result, 0);
    assert_eq!(
        resolve(
            &mut expired,
            &Pubkey::new_from_array([7; 32]),
            3,
            119 + RESOLUTION_WINDOW
        ),
        Err(ProgramError::MissingRequiredSignature)
    );
    assert_eq!(
        resolve(
            &mut expired,
            &Pubkey::new_from_array([5; 32]),
            1,
            120 + RESOLUTION_WINDOW
        ),
        Err(BAD_TERMS)
    );
    assert_eq!(
        resolve(
            &mut expired,
            &Pubkey::new_from_array([7; 32]),
            3,
            120 + RESOLUTION_WINDOW
        ),
        Ok(())
    );
    assert_eq!(expired.result, 3);
}
