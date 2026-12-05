# Community markets on Devnet

## Community exchange

Use **Markets → Community markets → Create market** to publish a binary question, a clear Yes rule, a source and a trading cutoff. Enter three Solana resolver addresses controlled by separate people or organizations. The program verifies the addresses are distinct. Traders can check who can resolve the market before signing.

An outcome share pays 0.00001 test SOL if it wins. Traders can take the available price, leave a limit order on the book, or trade against the liquidity pool. The order book needs complementary Yes and No bids, while the pool needs funded liquidity. Ask Odds to prepare a trade against the available book, then review the size and price cap before signing.

After close, two matching resolver votes finalize the outcome. A resolver can vote once. If none of the outcomes has two votes after seven days, anyone can mark the market void. Each Yes and No share then pays 0.000005 test SOL, which can differ from what a trader paid. Canceling an unmatched order returns its remaining deposit.

## Fixed-stake markets

Existing fixed-stake markets remain accessible from **Markets → Community markets**. Their signed terms specify a binary question, the rule for Yes to win, a resolution source, a closing time, one resolver and the stake on each side.

A second wallet can accept the other side at the stated stake before close. For example, a 0.002 test SOL Yes stake and a 0.003 test SOL No stake fund a 0.005 test SOL payout. The matched market pays the whole pot to the winner. Market pages hold these receipts separately from the leveraged positions in Portfolio.

Choose **Ask Odds** on a community market, or paste its link into private Agent chat. Ask in your own words to take the offer. Odds checks the on-chain terms and prepares **Review trade** for the exact available side and stake. If your requested terms differ, Odds shows the fixed offer. Review rereads the program account before the wallet can sign.

Polymarket and Kalshi run order books where many traders can trade the same listed market. Polymarket prediction markets generally use UMA’s optimistic oracle. Kalshi publishes market-specific rules and a settlement timeline. Each Odds fixed-stake market accepts one match and uses the resolver wallet named in its signed terms. [Polymarket order book](https://docs.polymarket.com/concepts/prices-orderbook) · [Polymarket resolution](https://docs.polymarket.com/concepts/resolution) · [Kalshi order book](https://docs.kalshi.com/getting_started/orderbook_responses) · [Kalshi settlement](https://help.kalshi.com/en/articles/13823825-timeline-and-payout)

## Contract authority

| Action | Authorization and effect |
| --- | --- |
| Publish | The creator signs the immutable terms and deposits its stake. The market address is derived from the creator, a nonce and the program. |
| Match | A wallet other than the creator and resolver signs and deposits the exact counter-stake before close. Each market accepts one match. |
| Cancel an unmatched offer | Before close, only the creator can cancel. After close, anyone can submit the cancellation, which returns the stake to the creator's original wallet. |
| Resolve | For seven days after close, the designated resolver can sign Yes, No, or Void. Yes and No pay the winning wallet. Void returns each contribution. Participants trust the resolver to apply the published rule. |
| Refund an unresolved match | After the seven-day window, anyone can submit the refund. The original wallets receive their own stakes. |

The program holds the receipt rent in the market account after payout or cancellation. The market's two stakes are fully funded before a match resolves. The settlement instruction records the terminal state and disburses funds atomically. The browser signs these transactions directly against Solana. The venue-based position service remains separate. [Program source](../contracts/odds-community-market/src/lib.rs) · [Devnet program](https://explorer.solana.com/address/BQUEvcyaXFCr6WHDW2k3rNtCwUnysTmg7npEHj42C8ka?cluster=devnet)

## Recover an unresolved match

The market page shows the refund deadline after trading closes. If the resolver window ends with the match unresolved, `Refund both sides` shows the exact amount returned to each wallet and the network fee. Submitting the refund sends both stakes to the wallets that originally funded them.

The hosted Devnet worker can also submit eligible refunds. Set `ODDS_COMMUNITY_REFUND_KEEPER=1` on the position service. The worker checks Solana time and uses the existing service fee payer to submit up to one expired refund per minute. The named resolver remains responsible for reporting outcomes during the seven-day window.

To check a single market or submit its refund when eligible, run this from the repository root with the position signer and Devnet RPC configuration loaded.

```sh
node --disable-warning=ExperimentalWarning scripts/refund-community-markets.mjs --once --market MARKET_ADDRESS
```

## Devnet proof

Three wallets created, matched and settled a real Solana Devnet block-height question. The target was block height 516845123. Devnet reached height 516845147 before the cutoff. The resolver submitted Yes, the winning wallet received 0.0001 test SOL, and the market retained its receipt rent. A separate unmatched offer returned its creator's stake on cancellation. [Market account](https://explorer.solana.com/address/A8poPYa8FY7bhoxw3jojrivUQUv2GxfVLdr1z3KfAFi4?cluster=devnet) · [Create](https://explorer.solana.com/tx/5FoPCaTgogMjrw6KZfbmuK3WtdzbyUqKnXTtLdCUJymySUCtxkMCpzP7VAV7cYbj9sht3hSGuof9bPY3NpAt5JqT?cluster=devnet) · [Match](https://explorer.solana.com/tx/s7X7tAn5VFK3HysG66cerhVJjXmFmoCATC87asxvvFtDm1zGrgvkvL1CsruVA5oEmCoezSgRYyfpcK9vQvqvR5M?cluster=devnet) · [Settle](https://explorer.solana.com/tx/3DqNYMw5kw46tTycHGv75sTYaDqK9r7Gaqmo5GaTuLRgJaAjWKturo5fxTHCUDivEzvpy15uTXaSR9Y7mCjS8gkg?cluster=devnet) · [Cancel](https://explorer.solana.com/tx/3wRnN4XwCF48GLA8gXV2zkQZYu7caPoJvoLYsRB3B1sQdZj34qttZTmqwTBVw2Wuifotb8KREiwx216Ucr1jjH4f?cluster=devnet)

A second run used **Ask Odds** in a mobile browser and asked Qwen to prepare the other side in plain language. The trader reviewed and signed the offer. Devnet reached confirmed block height 516866053 before the cutoff, above the market's target of 516865935. The resolver submitted Yes and the winning wallet received exactly 0.0001 test SOL. [Market account](https://explorer.solana.com/address/6JJ9sSem79bisw563WHhrKFdYZFFGJhUwKG1RhmZki6g?cluster=devnet) · [Agent-prepared match](https://explorer.solana.com/tx/3DRZroFTUx129gVgUqp32tD8N5GWK54AZpZZ8qzYmPqAw2oUHQgtuDf111uT4pvPRhBaytDDn98UwPe4qfbyJnbV?cluster=devnet) · [Payout](https://explorer.solana.com/tx/3Vum8vRdRuUAP2cmmrBeN2S9hJNcShTDwSDHCy4Pp3M3d3SuAzeMqi1hdPwuQSGgJVNmghteuNATfaBGWeR36xf2?cluster=devnet)

From the repository root, run the payout and market-creation tests and compile the program using Cargo and the Anza SBF toolchain.

```sh
cargo test --locked --manifest-path contracts/odds-community-market/Cargo.toml
cargo build-sbf --manifest-path contracts/odds-community-market/Cargo.toml
```
