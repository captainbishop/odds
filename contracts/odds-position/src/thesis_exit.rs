use super::{fresh, open_vault, require, transfer, Position};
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

const SEED: &[u8] = b"thesis-exit";
const LEN: usize = 73;
const ARMED: u8 = 1;
const REVOKED: u8 = 2;
const FIRED: u8 = 3;
const EMPTY: [u8; 32] = [0; 32];

#[derive(BorshDeserialize, BorshSerialize)]
struct Approval {
    state: u8,
    armed: i64,
    commitment: [u8; 32],
    evidence: [u8; 32],
}

fn load(program: &Pubkey, account: &AccountInfo) -> Result<Approval, ProgramError> {
    require(
        account.owner == program && account.data_len() == LEN,
        ProgramError::InvalidAccountData,
    )?;
    Approval::try_from_slice(&account.try_borrow_data()?)
        .map_err(|_| ProgramError::InvalidAccountData)
}

fn save(account: &AccountInfo, approval: &Approval) -> ProgramResult {
    approval
        .serialize(&mut &mut account.try_borrow_mut_data()?[..])
        .map_err(|_| ProgramError::InvalidAccountData)
}

pub(super) fn update(
    program: &Pubkey,
    accounts: &[AccountInfo],
    now: i64,
    commitment: [u8; 32],
) -> ProgramResult {
    let mut accounts = accounts.iter();
    let trader = next_account_info(&mut accounts)?;
    let vault = next_account_info(&mut accounts)?;
    let approval = next_account_info(&mut accounts)?;
    let system_program = next_account_info(&mut accounts)?;
    require(trader.is_signer, ProgramError::MissingRequiredSignature)?;
    require(
        trader.is_writable && approval.is_writable,
        ProgramError::InvalidAccountData,
    )?;
    require(
        system_program.key == &SYSTEM_ID,
        ProgramError::IncorrectProgramId,
    )?;
    let position = open_vault(program, vault, trader.key)?;
    let (address, bump) = Pubkey::find_program_address(&[SEED, vault.key.as_ref()], program);
    require(approval.key == &address, ProgramError::InvalidSeeds)?;
    require(
        position.allows_early_exit(now),
        ProgramError::InvalidArgument,
    )?;

    if commitment == EMPTY {
        let mut prior = load(program, approval)?;
        require(prior.state == ARMED, ProgramError::InvalidAccountData)?;
        prior.state = REVOKED;
        return save(approval, &prior);
    }
    require(
        approval.owner == &SYSTEM_ID && approval.data_is_empty(),
        ProgramError::AccountAlreadyInitialized,
    )?;
    let rent = Rent::get()?
        .minimum_balance(LEN)
        .saturating_sub(approval.lamports());
    transfer(trader, approval, system_program, rent)?;
    let seeds: &[&[u8]] = &[SEED, vault.key.as_ref(), &[bump]];
    invoke_signed(
        &system::allocate(approval.key, LEN as u64),
        &[approval.clone(), system_program.clone()],
        &[seeds],
    )?;
    invoke_signed(
        &system::assign(approval.key, program),
        &[approval.clone(), system_program.clone()],
        &[seeds],
    )?;
    save(
        approval,
        &Approval {
            state: ARMED,
            armed: now,
            commitment,
            evidence: EMPTY,
        },
    )
}

pub(super) fn record_close(
    program: &Pubkey,
    vault: &AccountInfo,
    approval: &AccountInfo,
    position: &Position,
    now: i64,
    observed: i64,
    commitment: [u8; 32],
    evidence: [u8; 32],
) -> ProgramResult {
    let (address, _) = Pubkey::find_program_address(&[SEED, vault.key.as_ref()], program);
    require(
        approval.key == &address && approval.is_writable,
        ProgramError::InvalidSeeds,
    )?;
    let mut grant = load(program, approval)?;
    check(&grant, position, now, observed, commitment, evidence)?;
    grant.state = FIRED;
    grant.evidence = evidence;
    save(approval, &grant)
}

fn check(
    grant: &Approval,
    position: &Position,
    now: i64,
    observed: i64,
    commitment: [u8; 32],
    evidence: [u8; 32],
) -> ProgramResult {
    require(
        grant.state == ARMED
            && grant.commitment == commitment
            && evidence != EMPTY
            && position.allows_early_exit(now)
            && observed > grant.armed
            && fresh(observed, now),
        ProgramError::InvalidArgument,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::example;

    #[test]
    fn settlement_requires_the_reviewed_thesis_and_a_new_mark_before_maturity() {
        let mut grant = Approval {
            state: ARMED,
            armed: 100,
            commitment: [1; 32],
            evidence: EMPTY,
        };
        let mut position = Position {
            expires: 180,
            ..example(false)
        };
        assert_eq!(borsh::to_vec(&grant).unwrap().len(), LEN);
        assert!(check(&grant, &position, 120, 119, [1; 32], [2; 32]).is_ok());
        assert!(check(&grant, &position, 120, 100, [1; 32], [2; 32]).is_err());
        assert!(check(&grant, &position, 150, 110, [1; 32], [2; 32]).is_err());
        assert!(check(&grant, &position, 180, 179, [1; 32], [2; 32]).is_err());
        assert!(check(&grant, &position, 120, 119, [3; 32], [2; 32]).is_err());
        assert!(check(&grant, &position, 120, 119, [1; 32], EMPTY).is_err());
        position.expires = crate::PERP_EXPIRY;
        assert!(check(&grant, &position, 180, 179, [1; 32], [2; 32]).is_ok());
        grant.state = REVOKED;
        assert!(check(&grant, &position, 180, 179, [1; 32], [2; 32]).is_err());
    }
}
