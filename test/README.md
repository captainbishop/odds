# Tests

Run `npm --prefix web test` from the repository root. The tests cover book depth, snapshot freshness, the stress calculation, volume-rush evidence, typed forecasts and bets, Odds Agent replies to mentions, exact test SOL amount handling, and private position commands.

The position tests cover evidence expiry and corrections, model failover with source checks, replay of a fresh signed settlement, and loading multiple settlement oracles. Run the [locked Rust tests](../contracts/README.md#verify-locally) to exercise on-chain authority, revision, time-window and payout rules. The [Devnet receipts](../README.md#verify-on-devnet) show which journeys have public chain evidence.
