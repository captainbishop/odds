# Solana programs

[Odds Position](odds-position/) is a bounded odds-settlement program. A trader, maker, protection provider and price signer approve the same opening terms. The program escrows the trader’s margin, the maker’s maximum price loss, and the protection needed to cover the trader’s remaining maximum price loss. Every position has its own vault.

The price runs from 0 to 10,000 ticks. A long at 4,000 loses 4,000 ticks if the mark jumps straight to zero. At two lamports per tick, that is 8,000 lamports. If the trader locks 3,000 with a fixed 1,000 close fee, 2,000 is available for price loss. The program requires the protection provider to lock the remaining 6,000.

An early close requires the trader and the price signer. After maturity, the designated price signer can submit a fresh mark during the 60-second settlement window. The [Localnet worker](../web/README.md#automatic-localnet-settlement) signs these closes for registered positions. After the window, anyone can trigger refunds of the original deposits. A settled or refunded account retains its rent and receipt so the position cannot be settled twice.

The program trusts the signer selected for that position to supply a valid mark. The market hash binds a position to agreed market terms. The program checks signature and timestamp, while the signer supplies the mark and market interpretation. The current version uses SOL for test collateral, a finite term and a fixed fee. The [web app](../docs/x-interface.md#protected-positions-on-localnet) supports wallet signing on Localnet. Continuous funding and rollover are pending.

## Verify locally

With Rust and the Anza CLI installed, run from the repository root.

```sh
cargo test --locked --manifest-path contracts/odds-position/Cargo.toml
cargo build-sbf --manifest-path contracts/odds-position/Cargo.toml
```

A local validator ran the compiled program through funded closes at 0 for a long and 10,000 for a short. In both cases, the stored receipt matched the recipients’ balance changes. The same run rejected stale opening marks, insufficient fee margin, and duplicate closes. Public devnet deployment is pending.
