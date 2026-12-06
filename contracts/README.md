# Solana programs

[Odds Community Market](odds-community-market/) settles independent, fixed-stake binary markets in Devnet test SOL. The program records immutable terms, escrows each side's deposit, and enforces who can settle or refund the match. [Community market lifecycle and proof](../docs/community-markets.md)

[Odds Exchange](odds-exchange/) supports binary outcome shares funded with Devnet test SOL. Opposing orders match by price and time when their combined price covers the payout. An open market holds up to 12 resting orders. Immediate orders fill in full or fail. A separate constant-product pool accepts liquidity from users and honors their signed minimum output or maximum input.

The market creator names three resolver wallets that cannot trade in the market. After trading closes, each resolver can record one vote. Two matching votes settle the market. If seven days pass without agreement, any wallet can mark it void. A winning share pays 10,000 lamports. A void pays 5,000 lamports per share on both sides. Owners can also withdraw the remaining escrow on unmatched orders. [Market walkthrough](../docs/community-markets.md#community-exchange)

[Odds Position](odds-position/) is a bounded odds-settlement program. A trader, maker, protection provider and price signer approve the same opening terms. The program escrows the trader’s margin, the maker’s maximum price loss, and the protection needed to cover the trader’s remaining maximum price loss. Every position has its own vault.

The price runs from 0 to 10,000 ticks. A long at 4,000 loses 4,000 ticks if the mark jumps straight to zero. At two lamports per tick, that is 8,000 lamports. If the trader locks 3,000 with a fixed 1,000 close fee, 2,000 is available for price loss. The program requires the protection provider to lock the remaining 6,000.

An event position can close by trader signature and a fresh mark, an armed TP/SL, a signed thesis approval, liquidation, or a finalized venue payout. The independently funded reserve counts toward marked equity. A leveraged position liquidates when that equity falls below 5% of the original maximum directional price loss. At 1× the trader funds the entire maximum loss and the vault has no price liquidation. The contract uses whole ticks and includes neither the close fee nor account rent in equity.

The active oracle attests fresh venue marks or the finalized payout for the signed market and rules. The program checks authority, freshness, the liquidation boundary and conservation of vault funds. The oracle can return original deposits if it verifies a venue void with no payout. Older timed vaults allow refunds after a missed 60-second settlement window. A closed vault retains its rent and receipt. [Devnet preview](../web/README.md#public-devnet-preview-on-vercel)

## Oracle recovery for open event positions

The trader, maker and protector can replace a missing or compromised oracle if all three sign and the replacement proves possession of its key. The instruction requires the open vault, current revision and a chain-time validity window of at most five minutes. It moves no collateral. The first rotation stores the new signer and revision after the original 246-byte position record and tops up the vault rent from the trader. Later rotations update that record and increment the revision. The original deposit and receipt fields remain verifiable from the original terms. Loss of a required collateral owner’s signature can still prevent recovery. [Operator procedure](../scripts/README.md#replace-an-event-positions-oracle)

## Resting limit orders

The trader signs one entry authorization with a market hash, side, size, price bound and order expiry. The program holds maximum margin and account rent in a separate order account. The maker, protection provider and oracle co-sign a fill after the worker checks live venue depth for the full order. Solana checks the price and freshness, opens the signed position type and returns price improvement and order rent to the trader. The trader can cancel before fill, and anyone can release escrow to the original trader after order expiry.

## Window trades

The [window matcher](../web/lib/scenario-market.ts) requires two different deadlines with compatible Polymarket rules. The earlier NO and later YES legs give a full payout only when both resolve in the trader’s favor. The trader and maker fund this payout in the vault at opening. Final settlement records the two source outcomes and rejects the contradictory pair where both legs lose. A window can also close early by a fresh price, an armed TP/SL, or an optional thesis approval.

When a trade closes, the vault account retains rent and its settlement receipt. Any TP/SL or thesis approval accounts retain their rent too. The [closed position receipt](../docs/x-interface.md#agent-protected-positions) shows these balances separately from trading P&L and network fees.

## Verify locally

With Rust and the Anza CLI installed, run from the repository root.

```sh
cargo test --locked --manifest-path contracts/odds-position/Cargo.toml
cargo test --locked --manifest-path contracts/odds-community-market/Cargo.toml
cargo test --locked --manifest-path contracts/odds-exchange/Cargo.toml
cargo build-sbf --manifest-path contracts/odds-position/Cargo.toml -- --locked
cargo build-sbf --manifest-path contracts/odds-community-market/Cargo.toml -- --locked
cargo build-sbf --manifest-path contracts/odds-exchange/Cargo.toml -- --locked
```

A local validator ran the compiled program through funded closes at 0 for a long and 10,000 for a short. In both cases, the stored receipt matched the recipients’ balance changes. The same run rejected stale opening marks, insufficient fee margin, and duplicate closes.

In a separate validator run, a 246-byte event vault rotated to a replacement oracle and expanded to 286 bytes. The former oracle’s close was rejected. The replacement closed against a test mark, the trader received the calculated payout, and the vault retained the required rent.

## Match the Devnet binaries

All three programs built from the public source with `cargo-build-sbf 4.5.0` and platform-tools `v1.57` match the bytes deployed on Devnet.

| Program | SHA-256 of the executable |
| --- | --- |
| [Odds Position](https://explorer.solana.com/address/CYCBVrs2bqmkUVdf3txkqLAVNmXJ1tPMa13F7KimtySH?cluster=devnet) | `9f8d20d9f0a949baed287efca7f1e1ccf973a72578f34ded6a8178c97d9048e3` |
| [Odds Community Market](https://explorer.solana.com/address/BQUEvcyaXFCr6WHDW2k3rNtCwUnysTmg7npEHj42C8ka?cluster=devnet) | `2baf4a0b3ee57ac85cfe13887e4016260516416c8f9b7caeaa24fc75b52782a8` |
| [Odds Exchange](https://explorer.solana.com/address/5ptMwPAqFkFdE8BDtHNFL1jJgrhmPBFVhDGaM6htMu4P?cluster=devnet) | `fb3511cf20a92922c471ed40c9332f2047045b10dbd11d2a9ec556782943f45f` |

To compare Odds Exchange from the repository root, build into a temporary directory and download the finalized executable with the Solana CLI. The temporary CLI wallet needs no funds.

```sh
out="$(mktemp -d)"
cargo build-sbf --manifest-path contracts/odds-exchange/Cargo.toml --tools-version v1.57 --sbf-out-dir "$out" -- --locked
solana-keygen new --silent --no-bip39-passphrase --outfile "$out/reader.json"
solana --url devnet --commitment finalized --keypair "$out/reader.json" program dump \
  5ptMwPAqFkFdE8BDtHNFL1jJgrhmPBFVhDGaM6htMu4P "$out/deployed.so"
cmp "$out/odds_exchange.so" "$out/deployed.so"
```
