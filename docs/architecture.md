# Odds architecture and technical flow

[System overview](architecture.svg) · [Protected trade flow](architecture-flow.svg) · [Interface walkthrough](x-interface.md)

## From a headline to an order

1. The news adapter polls publisher and official feeds. Odds links each story to its publisher and opens the article text or excerpt available from that source. [News adapter](../web/lib/news.ts)
2. Qwen interprets each public mention or private message, including recent turns for a private follow-up. Odds retrieves evidence for the requested action and returns an answer grounded in that evidence or a structured order review. [Agent route](../web/app/api/agent/route.ts) · [Model adapter](../web/lib/agent-model.ts)
3. A trade request creates a draft with the selected venue, outcome, side and quantity. The order review fetches the contract and walks visible depth at that quantity. A quote includes the resulting entry, required deposits, fixed close fee and estimated network costs. [Depth review](../web/lib/review.ts) · [Quote service](../web/lib/position-server.ts)

## Finding and pricing a window

The later contract is the anchor. Odds looks within the same Polymarket event for an earlier binary contract whose subject, cutoff convention, source and settlement language match. The matcher accepts compatible cumulative deadlines and rejects rules where the observation period can start at a different market creation time. The suggestion also requires fresh, two-sided depth for the requested size.

The order uses an equal quantity of earlier NO and later YES. Its reference price is the sum of the two shares minus 1. The same calculation applies to the two final payouts. If both shares lose, the outcomes are inconsistent and Odds withholds outcome settlement. The position identifier binds both contract IDs and the later cutoff. The vault’s market digest also binds the outcome and rules version. [Matcher](../web/lib/scenario-market.ts) · [Market digest](../web/lib/position-protocol.ts)

| Earlier NO | Later YES | Window payout per contract |
| --- | --- | --- |
| 0 | 1 | Zero. The event happened by the earlier cutoff. |
| 1 | 1 | Full payout. The event happened inside the window. |
| 1 | 0 | Zero. The event happened after the later cutoff or never happened. |
| 0 | 0 | Inconsistent outcomes. No outcome settlement. |

## What the wallet and Solana program verify

The quote service obtains maker, protector and oracle signatures over the same proposed opening. Before signing, the browser reconstructs the transaction and compares its message to the proposed wire format. It checks signer roles, network identity, expiration, fee, rent and the available test SOL. The trader’s signature authorizes a single position.

The Rust program derives a vault from the trader and nonce. A protected position escrows the trader’s price margin and close fee along with the maker deposit and the remaining cover funded by the protector. A window position escrows the two sides of its bounded payout from the trader and maker. The program binds the original recipient accounts and marks a vault settled or refunded after paying. [Wallet verification](../web/lib/position-chain.ts) · [Rust program](../contracts/odds-position/src/lib.rs)

## Watches and exits

| Path | What authorizes it | What the worker or program checks |
| --- | --- | --- |
| Watch this entry | The trader saves a size, price limit and deadline | A fresh book must fill the entire size within the limit. The trader still reviews and signs the opening. |
| Resting limit order | The trader signs a one-use entry and funds its escrow | The worker checks current rules and venue depth. The program checks price, expiry and the maker, protector and oracle signatures before opening the vault. |
| Thesis alert | The trader saves the condition they want monitored | The watch worker checks new reporting against the thesis and market rules. Alerts include the quoted report and venue rule. |
| Delegated thesis exit | The trader signs a revocable approval tied to a vault and thesis | The settlement worker matches the evidence and current approval. The program checks the original oracle, commitment and a fresh mark. |
| TP/SL | The trader signs the trigger | The program checks the trigger revision and price crossing against a fresh venue mark. |
| Event-position liquidation | The eligible venue mark breaches maintenance after funded reserve | The program recalculates equity using the signed deposits and mark. |
| Event-position settlement | The venue publishes a finalized payout | The worker verifies the market, original rules and outcome. The program pays the attested final mark. |
| Window outcome settlement | Both underlying results are final | The oracle reports the earlier NO and later YES results. Solana checks authority and calculates the bounded payout. |
| Timed position or refund | The original signed term or settlement window expires | A legacy vault settles at a fresh maturity mark or returns its original deposits after the settlement window. |

The SQLite registry lets the workers resume checks after restarting. Model responses are used for interpretation and evidence. Signing authority stays with the browser wallet and the configured program signers. The oracle is trusted to report real venue marks and final results. [Watch worker](../scripts/watch-local-theses.mjs) · [Settlement worker](../scripts/settle-local-positions.mjs) · [Approval checks](../contracts/odds-position/src/thesis_exit.rs)

## From payout to receipt

The confirmed vault supplies the settled mark and trader payout. Odds uses the original entry and quantity to compute price P&L, credits protection used, and deducts the fixed close fee if charged. It reads the opening, control and closing transactions to attribute Solana fees to the trader and identify rent left in the accounts.

Realized P&L after fees excludes rent held in the accounts. The wallet change includes it. If transaction history is unavailable, the receipt shows the verified trade result before network fees and marks the missing costs. [Vault verification](../web/lib/position-vault.ts) · [Receipt accounting](../web/lib/position-accounting.ts)

## Current deployment

Odds uses live public market data as its reference and test SOL for funded positions on Solana Devnet. A connected wallet keeps its own key and approves the reviewed transaction. The hosted service keeps signed order jobs, settlement records and Odds profiles on its persistent volume. The local validator is available for development. [Deployment setup](../web/README.md#public-devnet-preview-on-vercel)

The ticket also accepts a venue account. Polymarket wallet approval derives a browser session and signs the reviewed order before sending it directly to the CLOB. Kalshi requests are signed with a browser-held key and forwarded to the documented trade API. The relay checks the Kalshi ticker, market rules and price increments before submission. Orders draw on the connected account's funds. Each venue reports its orders and fills. [Polymarket client](../web/lib/polymarket-trade.ts) · [Kalshi relay](../web/app/api/portfolio/kalshi-trade/route.ts)
