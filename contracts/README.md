# Solana programs

[Odds Position](odds-position/) is a bounded odds-settlement program. A trader, maker, protection provider and price signer approve the same opening terms. The program escrows the trader’s margin, the maker’s maximum price loss, and the protection needed to cover the trader’s remaining maximum price loss. Every position has its own vault.

The price runs from 0 to 10,000 ticks. A long at 4,000 loses 4,000 ticks if the mark jumps straight to zero. At two lamports per tick, that is 8,000 lamports. If the trader locks 3,000 with a fixed 1,000 close fee, 2,000 is available for price loss. The program requires the protection provider to lock the remaining 6,000.

An early close requires the trader and the price signer. After maturity, the designated price signer can submit a fresh mark during the 60-second settlement window. The [Localnet worker](../web/README.md#automatic-localnet-settlement) signs these closes for registered positions. After the window, anyone can trigger refunds of the original deposits. A settled or refunded account retains its rent and receipt so the position cannot be settled twice.

The program trusts the signer selected for that position to supply a valid mark. The market hash binds a position to agreed market terms. The program checks signature and timestamp, while the signer supplies the mark and market interpretation. The current version uses SOL for test collateral, a finite term and a fixed fee. The [web app](../web/README.md#public-devnet-preview-on-vercel) supports wallet signing on Devnet.

## Resting limit orders

The trader signs one entry authorization with a market hash, side, size, price bound and expiry. The program holds the maximum margin and account rent in a separate order account. The maker, protection provider and oracle co-sign a fill after the worker checks live venue depth for the full order. Solana checks the signed worst price and freshness, then opens the ordinary funded vault, returning price improvement and order rent to the trader. The trader can cancel before fill, and anyone can release the escrow to the original trader after expiry.

## Window trades

The [window matcher](../web/lib/scenario-market.ts) requires two different deadlines with compatible Polymarket rules. The earlier NO and later YES legs give a full payout only when both resolve in the trader’s favor. The trader and maker fund this payout in the vault at opening. Final settlement records the two source outcomes and rejects the contradictory pair where both legs lose. A window can also close early by a fresh price, an armed TP/SL, or an optional thesis approval.

When a trade closes, the vault account retains rent and its settlement receipt. Any TP/SL or thesis approval accounts retain their rent too. The [closed position receipt](../docs/x-interface.md#protected-positions-on-localnet) shows these balances separately from trading P&L and network fees.

## Verify locally

With Rust and the Anza CLI installed, run from the repository root.

```sh
cargo test --locked --manifest-path contracts/odds-position/Cargo.toml
cargo build-sbf --manifest-path contracts/odds-position/Cargo.toml
```

A local validator ran the compiled program through funded closes at 0 for a long and 10,000 for a short. In both cases, the stored receipt matched the recipients’ balance changes. The same run rejected stale opening marks, insufficient fee margin, and duplicate closes.
