use super::*;
use solana_program::program_stubs::{set_syscall_stubs, SyscallStubs};
use std::sync::Once;

const NOW: i64 = 1_000;

struct SettlementSysvars;

impl SyscallStubs for SettlementSysvars {
    fn sol_get_clock_sysvar(&self, address: *mut u8) -> u64 {
        let clock = Clock {
            unix_timestamp: NOW,
            ..Clock::default()
        };
        // Solana provides an aligned output pointer to a Clock.
        unsafe { address.cast::<Clock>().write(clock) };
        0
    }

    fn sol_get_rent_sysvar(&self, address: *mut u8) -> u64 {
        // Solana provides an aligned output pointer to a Rent.
        unsafe { address.cast::<Rent>().write(Rent::default()) };
        0
    }
}

struct Vault {
    program: Pubkey,
    keys: [Pubkey; 5],
    balances: [u64; 5],
    data: Vec<u8>,
}

#[repr(C)]
struct RuntimeVaultKey {
    original_len: u32,
    key: Pubkey,
}

#[repr(C)]
struct RuntimeVaultData {
    len: u64,
    bytes: [u8; ROTATED_POSITION_LEN],
}

impl Vault {
    fn new(position: Position) -> Self {
        static STUBS: Once = Once::new();
        STUBS.call_once(|| {
            set_syscall_stubs(Box::new(SettlementSysvars));
        });
        let program = Pubkey::new_unique();
        let trader = Pubkey::new_from_array(position.trader);
        let vault = Pubkey::find_program_address(
            &[SEED, trader.as_ref(), &position.nonce.to_le_bytes()],
            &program,
        )
        .0;
        Self {
            program,
            keys: [
                trader,
                Pubkey::new_from_array(position.maker),
                Pubkey::new_from_array(position.protector),
                Pubkey::new_from_array(position.oracle),
                vault,
            ],
            balances: [
                0,
                0,
                0,
                0,
                Rent::default().minimum_balance(POSITION_LEN)
                    + position.trader_margin
                    + position.maker_margin
                    + position.protected_margin,
            ],
            data: borsh::to_vec(&position).unwrap(),
        }
    }

    fn execute(&mut self, instruction: &[u8], signers: [bool; 4]) -> ProgramResult {
        self.execute_with_auxiliary(instruction, signers, None)
    }

    fn execute_with_auxiliary(
        &mut self,
        instruction: &[u8],
        signers: [bool; 4],
        auxiliary: Option<(&Pubkey, &mut [u8])>,
    ) -> ProgramResult {
        // AccountInfo::resize expects Solana's length prefixes and room for data growth.
        let len = self.data.len();
        let vault_key = RuntimeVaultKey { original_len: len as u32, key: self.keys[4] };
        let mut vault_data = RuntimeVaultData { len: len as u64, bytes: [0; ROTATED_POSITION_LEN] };
        vault_data.bytes[..len].copy_from_slice(&self.data);
        let mut party_data = [[], [], [], []];
        let [trader, maker, protector, oracle, vault] = &mut self.balances;
        let [trader_data, maker_data, protector_data, oracle_data] = &mut party_data;
        let mut auxiliary_lamports = 0;
        let auxiliary_account = match auxiliary {
            Some((key, data)) => AccountInfo::new(
                key,
                false,
                true,
                &mut auxiliary_lamports,
                data,
                &self.program,
                false,
                0,
            ),
            None => AccountInfo::new(
                &SYSTEM_ID,
                false,
                false,
                &mut auxiliary_lamports,
                &mut [],
                &SYSTEM_ID,
                true,
                0,
            ),
        };
        let accounts = [
            AccountInfo::new(
                &self.keys[0],
                signers[0],
                true,
                trader,
                trader_data,
                &SYSTEM_ID,
                false,
                0,
            ),
            AccountInfo::new(
                &self.keys[1],
                signers[1],
                true,
                maker,
                maker_data,
                &SYSTEM_ID,
                false,
                0,
            ),
            AccountInfo::new(
                &self.keys[2],
                signers[2],
                true,
                protector,
                protector_data,
                &SYSTEM_ID,
                false,
                0,
            ),
            AccountInfo::new(
                &self.keys[3],
                signers[3],
                false,
                oracle,
                oracle_data,
                &SYSTEM_ID,
                false,
                0,
            ),
            AccountInfo::new(
                &vault_key.key,
                false,
                true,
                vault,
                &mut vault_data.bytes[..len],
                &self.program,
                false,
                0,
            ),
            auxiliary_account,
        ];
        let result = process_instruction(&self.program, &accounts, instruction);
        let size = accounts[4].data_len();
        drop(accounts);
        self.data = vault_data.bytes[..size].to_vec();
        result
    }

    fn assert_receipt(&self, status: u8, mark: u16, amounts: [u64; 3]) {
        let receipt = Position::try_from_slice(&self.data).unwrap();
        assert_eq!(self.data[0], status);
        assert_eq!(self.data.len(), 246);
        assert_eq!(receipt.close_mark, mark);
        assert_eq!(receipt.payouts, amounts);
        assert_eq!(self.balances[..3], amounts);
        assert_eq!(
            self.balances[4],
            Rent::default().minimum_balance(POSITION_LEN)
        );
    }
}

const ORACLE: [bool; 4] = [false, false, false, true];
const TRADER_AND_ORACLE: [bool; 4] = [true, false, false, true];

fn perp(short: bool) -> Position {
    Position {
        expires: 0,
        ..tests::example(short)
    }
}

fn marked_order(opcode: u8, mark: u16, observed: i64) -> Vec<u8> {
    let mut data = vec![opcode];
    data.extend(mark.to_le_bytes());
    data.extend(observed.to_le_bytes());
    data
}

fn oracle_rotation(revision: u64, valid_after: i64, valid_until: i64) -> Vec<u8> {
    let mut data = vec![17];
    data.extend(revision.to_le_bytes());
    data.extend(valid_after.to_le_bytes());
    data.extend(valid_until.to_le_bytes());
    data
}

#[test]
fn oracle_recovery_requires_every_consent_and_a_current_window() {
    let mut vault = Vault::new(perp(false));
    vault.keys[3] = Pubkey::new_unique();
    let unchanged = (vault.data.clone(), vault.balances);
    for index in 0..4 {
        let mut signers = [true; 4];
        signers[index] = false;
        assert_eq!(
            vault.execute(&oracle_rotation(0, NOW - 1, NOW + 1), signers),
            Err(ProgramError::MissingRequiredSignature)
        );
    }
    for (start, end) in [(NOW + 1, NOW + 2), (NOW - 2, NOW - 1)] {
        assert_eq!(
            vault.execute(&oracle_rotation(0, start, end), [true; 4]),
            Err(ProgramError::InvalidArgument)
        );
    }
    assert_eq!((vault.data, vault.balances), unchanged);
}

#[test]
fn oracle_recovery_preserves_v1_terms_and_replaces_the_only_exit_signer() {
    let mut vault = Vault::new(perp(false));
    let original = vault.keys[3];
    let first = Pubkey::new_unique();
    let second = Pubkey::new_unique();
    let opening = vault.data.clone();
    // Prefund the rental increase in this host harness. The runtime handles CPI transfers.
    let rent = Rent::default();
    vault.balances[4] += rent.minimum_balance(ROTATED_POSITION_LEN) - rent.minimum_balance(POSITION_LEN);
    let balances = vault.balances;
    vault.keys[3] = first;
    vault.execute(&oracle_rotation(0, NOW - 1, NOW + 1), [true; 4]).unwrap();
    assert_eq!(&vault.data[..POSITION_LEN], opening.as_slice());
    assert_eq!(vault.balances, balances);
    vault.keys[3] = second;
    assert_eq!(vault.execute(&oracle_rotation(0, NOW - 1, NOW + 1), [true; 4]), Err(ProgramError::InvalidArgument));
    vault.execute(&oracle_rotation(1, NOW - 1, NOW + 1), [true; 4]).unwrap();

    let close = marked_order(15, 10_000, NOW);
    for former in [original, first] {
        vault.keys[3] = former;
        assert_eq!(vault.execute(&close, ORACLE), Err(ProgramError::InvalidArgument));
    }
    vault.keys[3] = second;
    vault.execute(&close, ORACLE).unwrap();
    assert_eq!(vault.balances, [14_000, 1_000, 6_000, 0, rent.minimum_balance(ROTATED_POSITION_LEN)]);
    assert_eq!(vault.data[0], PERP_RESOLVED);
    assert_eq!(&vault.data[1..220], &opening[1..220]);
    assert!(vault.execute(&oracle_rotation(2, NOW - 1, NOW + 1), [true; 4]).is_err());
}

#[test]
fn perpetual_manual_close_requires_both_signatures_and_preserves_legacy_auto_close() {
    let mut vault = Vault::new(perp(false));
    let close = marked_order(1, 6_000, NOW);
    assert_eq!(
        vault.execute(&close, ORACLE),
        Err(ProgramError::MissingRequiredSignature)
    );
    assert_eq!(
        vault.execute(&[2], [false; 4]),
        Err(ProgramError::InvalidArgument)
    );
    assert_eq!(
        vault.execute(&marked_order(1, 6_000, NOW - 31), TRADER_AND_ORACLE),
        Err(ProgramError::InvalidArgument)
    );
    vault.execute(&close, TRADER_AND_ORACLE).unwrap();
    vault.assert_receipt(2, 6_000, [6_000, 9_000, 6_000]);

    let mut vault = Vault::new(Position {
        expires: NOW - 1,
        ..tests::example(false)
    });
    vault.execute(&close, ORACLE).unwrap();
    vault.assert_receipt(2, 6_000, [6_000, 9_000, 6_000]);

    let mut vault = Vault::new(Position {
        expires: NOW - 60,
        ..tests::example(false)
    });
    assert_eq!(
        vault.execute(&close, ORACLE),
        Err(ProgramError::InvalidArgument)
    );
    vault.execute(&[2], [false; 4]).unwrap();
    vault.assert_receipt(3, 4_000, [3_000, 12_000, 6_000]);
}

#[test]
fn liquidation_requires_fresh_oracle_authority_and_equity_strictly_below_maintenance() {
    for (short, favorable, at_maintenance, below) in
        [(false, 6_000, 200, 199), (true, 2_000, 9_700, 9_701)]
    {
        let mut vault = Vault::new(perp(short));
        for mark in [favorable, at_maintenance, 10_001] {
            assert_eq!(
                vault.execute(&marked_order(14, mark, NOW), ORACLE),
                Err(ProgramError::InvalidArgument)
            );
        }
        assert_eq!(
            vault.execute(&marked_order(14, below, NOW), [true, false, false, false]),
            Err(ProgramError::MissingRequiredSignature)
        );
        for observed in [NOW + 1, NOW - 31] {
            assert_eq!(
                vault.execute(&marked_order(14, below, observed), ORACLE),
                Err(ProgramError::InvalidArgument)
            );
        }
        let liquidate = marked_order(14, below, NOW - 30);
        vault.execute(&liquidate, ORACLE).unwrap();
        let amounts = if short {
            [0, 20_402, 598]
        } else {
            [0, 20_602, 398]
        };
        vault.assert_receipt(10, below, amounts);
        assert_eq!(
            vault.execute(&liquidate, ORACLE),
            Err(ProgramError::InvalidAccountData)
        );
    }

    let mut vault = Vault::new(Position {
        trader_margin: 9_000,
        protected_margin: 0,
        ..perp(false)
    });
    assert_eq!(
        vault.execute(&marked_order(14, 0, NOW), ORACLE),
        Err(ProgramError::InvalidArgument)
    );
    let mut vault = Vault::new(Position {
        expires: NOW + 100,
        ..perp(false)
    });
    assert_eq!(
        vault.execute(&marked_order(14, 0, NOW), ORACLE),
        Err(ProgramError::InvalidArgument)
    );
}

#[test]
fn liquidation_rounds_maintenance_up_to_whole_lamports() {
    let mut vault = Vault::new(Position {
        entry: 4_001,
        lamports_per_tick: 1,
        maker_margin: 5_999,
        protected_margin: 2_001,
        ..perp(false)
    });
    assert_eq!(
        vault.execute(&marked_order(14, 201, NOW), ORACLE),
        Err(ProgramError::InvalidArgument)
    );
    vault.execute(&marked_order(14, 200, NOW), ORACLE).unwrap();
    vault.assert_receipt(10, 200, [0, 10_800, 200]);
}

#[test]
fn delegated_trigger_requires_its_crossing_and_current_revision() {
    let mut vault = Vault::new(perp(false));
    let trigger_key = trigger_address(&vault.program, &vault.keys[4]).0;
    let mut trigger_data = borsh::to_vec(&Triggers {
        revision: 3,
        armed: NOW - 1,
        take_profit: 6_000,
        stop_loss: 2_000,
        fired: 0,
    })
    .unwrap();
    for (revision, mark, expected) in [
        (2u64, 6_000u16, Err(ProgramError::InvalidArgument)),
        (3, 5_999, Err(ProgramError::InvalidArgument)),
        (3, 6_000, Ok(())),
    ] {
        let mut data = vec![4];
        data.extend(revision.to_le_bytes());
        data.extend(mark.to_le_bytes());
        data.extend(NOW.to_le_bytes());
        assert_eq!(
            vault.execute_with_auxiliary(&data, ORACLE, Some((&trigger_key, &mut trigger_data))),
            expected
        );
    }
    vault.assert_receipt(2, 6_000, [6_000, 9_000, 6_000]);
    assert_eq!(Triggers::try_from_slice(&trigger_data).unwrap().fired, 1);
}

#[test]
fn venue_resolution_and_void_record_distinct_terminal_states() {
    for (mark, amounts) in [(0, [0, 21_000, 0]), (10_000, [14_000, 1_000, 6_000])] {
        let mut vault = Vault::new(perp(false));
        assert_eq!(
            vault.execute(&marked_order(15, 10_001, NOW), ORACLE),
            Err(ProgramError::InvalidArgument)
        );
        vault.execute(&marked_order(15, mark, NOW), ORACLE).unwrap();
        vault.assert_receipt(11, mark, amounts);
    }

    let mut void = vec![16];
    void.extend(NOW.to_le_bytes());
    let mut vault = Vault::new(perp(false));
    assert_eq!(
        vault.execute(&void, [false; 4]),
        Err(ProgramError::MissingRequiredSignature)
    );
    let genuine_oracle = vault.keys[3];
    vault.keys[3] = Pubkey::new_unique();
    assert_eq!(
        vault.execute(&void, ORACLE),
        Err(ProgramError::InvalidArgument)
    );
    vault.keys[3] = genuine_oracle;
    vault.execute(&void, ORACLE).unwrap();
    vault.assert_receipt(9, 4_000, [3_000, 12_000, 6_000]);
}

#[test]
fn open_wire_cannot_confuse_timed_and_perpetual_expiries() {
    let mut data = vec![0];
    data.extend(0u64.to_le_bytes());
    data.extend([5; 32]);
    data.push(0);
    data.extend(4_000u16.to_le_bytes());
    data.extend(2u64.to_le_bytes());
    data.extend(3_000u64.to_le_bytes());
    data.extend(1_000u64.to_le_bytes());
    data.extend(NOW.to_le_bytes());
    data.extend(0i64.to_le_bytes());
    let mut existing_vault = Vault::new(perp(false));
    let all_signers = [true; 4];
    assert_eq!(
        existing_vault.execute(&data, all_signers),
        Err(ProgramError::InvalidArgument)
    );
    data[0] = 13;
    assert_eq!(
        existing_vault.execute(&data, all_signers),
        Err(ProgramError::AccountAlreadyInitialized)
    );
    data.truncate(data.len() - 8);
    data.extend((NOW + 100).to_le_bytes());
    assert_eq!(
        existing_vault.execute(&data, all_signers),
        Err(ProgramError::InvalidArgument)
    );
    data[0] = 0;
    assert_eq!(
        existing_vault.execute(&data, all_signers),
        Err(ProgramError::AccountAlreadyInitialized)
    );
}
