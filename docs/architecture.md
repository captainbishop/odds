# Odds architecture and technical flow

[System overview](architecture.svg) · [Protected trade flow](architecture-flow.svg) · [Interface walkthrough](x-interface.md)

![Odds system overview showing the desk, connected providers, Railway services, and Solana Devnet](architecture.svg)

## Desk and services

| Surface | Data and actions |
| --- | --- |
| Landing, Home and story reader | The landing page rotates trending markets. Home merges publisher stories with public trader activity in an X-style timeline. The reader preserves the supported article body and links. |
| Profiles and notifications | The account service reads follow relationships, profile activity, photos and notifications from SQLite. Avatars link to profiles, and notification text identifies the related conversation. |
| Markets and trade ticket | Kalshi and Polymarket supply rules, outcome history and depth. The same market view holds Odds positions, connected venue order entry and related stories. Venue comparison checks payout rules and ranks matching contracts by full-size quote and estimated fees. |
| Public and private Agent | A public @Odds reply stays in its thread. Private chat keeps conversation history in the browser and sends relevant turns for model context. Either can look up a market. Private chat can prepare a reviewed Odds order. |
| Wallet and Accounts | Privy handles email and Google with an embedded Solana wallet. An existing Solana wallet can connect through Wallet Standard, including Solflare. Passkeys sign the user into their Odds profile. Venue connections live in Accounts. |
| Portfolio | The app reads Odds vaults and receipts alongside separately connected venue orders, fills and positions. |
| Market chart embed | The public embed reuses the market data and outcome history routes. The trading link opens Odds in a new tab for account access and order review. [Embed walkthrough](x-interface.md#embed-a-market-chart) |
| Community markets | The browser signs directly against the Devnet community programs. The exchange stores a capped order book, pool reserves and resolution votes. Two of three listed resolvers can finalize it. The original fixed-stake markets retain their signed escrow terms. [Community market flow](community-markets.md) |

Vercel serves the Next.js app, reads Devnet market accounts through OrbitFlare, and forwards authorized account, position and faucet requests to Railway. Railway runs the thesis watcher and position settlement keeper. It can also run the resting limit and fixed-stake refund workers. SQLite on a persistent volume stores profiles, interactions, watches and settlement jobs. The browser keeps private chat history and connected venue signing material scoped to the relevant connection. [API routes](../web/app/api/) · [Railway launcher](../scripts/run-position-service.mjs) · [Integration setup](../integrations/)

## Profile connections

The profile counts and list pages read the same follow records. `GET /api/account?handle=<handle>&connections=followers` or the same route with `connections=following` returns up to 30 `items`. When the response includes a `next` cursor, pass it as `after` to get the next page. Trader identities carry a public handle and optional public avatar ID. The profile owner's **Following** response also includes publisher subscriptions. The account service verifies the session before returning these subscriptions and sends account responses with `Cache-Control: private, no-store`. [Account route](../web/app/api/account/route.ts) · [Relationship queries](../web/lib/account-store.ts)

## From a headline to an order

1. Odds sends each new request to Qwen with the attached story, market and recent turns. A Groq quota error can use a separate Groq key before Odds tries Gemini. If Groq is down, Odds goes straight to Gemini. Odds keeps using the working connection for the rest of the reply and checks both models’ responses against market and publisher evidence. Public answers stay in their thread, and the private ticket carries the selected market, direction and requested sizing. [Agent route](../web/app/api/agent/route.ts) · [Model adapter](../web/lib/agent-model.ts)
2. The quote service checks the exact outcome, rule version and fresh book depth for the requested size. The trader reviews the fees, deposits, entry and applicable liquidation mark. For a thesis exit, Odds Agent turns the instruction into an observable trigger or asks the trader to choose between specific interpretations. The review requests a fresh opening transaction bound to the rule it displays. [Intent check](../web/lib/position-thesis-intent.ts) · [Quote service](../web/lib/position-server.ts)
3. The browser validates the proposed transaction and passes it to the trader’s wallet for signature. Solana accepts the funded opening and later checks the relevant signer, approval, mark and payout before moving funds. Connected venue orders follow the venue’s own signing and matching path. [Wallet verification](../web/lib/position-chain.ts) · [Rust program](../contracts/odds-position/src/lib.rs)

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
| Delegated thesis exit | The trader signs a revocable approval tied to a vault and thesis | The worker checks the current qualifying assessment and approval just before submission. The program checks the active oracle, approved commitment and fresh mark. |
| TP/SL | The trader signs the trigger | The program checks the trigger revision and price crossing against a fresh venue mark. |
| Event-position liquidation | The eligible venue mark breaches maintenance after funded reserve | The program recalculates equity using the signed deposits and mark. |
| Event-position settlement | The venue publishes a finalized payout | The worker verifies the market, original rules and outcome. The program pays the attested final mark. |
| Window outcome settlement | Both underlying results are final | The oracle reports the earlier NO and later YES results. Solana checks authority and calculates the bounded payout. |
| Timed position or refund | The original signed term or settlement window expires | A legacy vault settles at a fresh maturity mark or returns its original deposits after the settlement window. |
| Oracle replacement | The trader, maker, protector and replacement all sign for the same open event vault | Solana checks the time window and current revision before changing the signer for that vault. [Operator procedure](../scripts/README.md#replace-an-event-positions-oracle) |

The watcher considers reports from current feeds that were published after the watch began. It checks that the model’s quoted evidence appears in the retrieved report and that the quoted rule appears in the selected contract’s rules. The model distinguishes a related development from evidence that meets the approved condition. The latter can support a delegated exit. Source interpretation takes place off-chain. The on-chain approval binds a commitment to the thesis and checks the designated signer, the fresh mark and the active approval. The close instruction carries an evidence digest. [Evidence validation](../web/lib/position-thesis-agent.ts) · [Approval checks](../contracts/odds-position/src/thesis_exit.rs)

The SQLite registry stores the last qualifying assessment separately from the last scan. The worker can use it for up to one minute, and a newer assessment can clear it immediately. Just before submitting a thesis close, the worker checks the assessment again and saves the exact report under its evidence digest. The position receipt uses its watch token to retrieve the report and verifies the digest against the chain. The report stays available after the watch ends. If an RPC submission is uncertain, the keeper can rebroadcast the same signed transaction while the mark, authority and approval still qualify. The active oracle is trusted to report real venue marks and final results. [Thesis registry](../web/lib/thesis-registry.ts) · [Settlement worker](../scripts/settle-local-positions.mjs)

![Position flow from source evidence and signed review to a funded vault, authorized exits, and a receipt](architecture-flow.svg)

## From payout to receipt

The confirmed vault supplies the settled mark and trader payout. Odds uses the original entry and quantity to compute price P&L, credits protection used, and deducts the fixed close fee if charged. It reads the opening, control and closing transactions to attribute Solana fees to the trader and identify rent left in the accounts.

Realized P&L after fees excludes rent held in the accounts. The wallet change includes it. If transaction history is unavailable, the receipt shows the verified trade result before network fees and marks the missing costs. [Vault verification](../web/lib/position-vault.ts) · [Receipt accounting](../web/lib/position-accounting.ts)

## Current deployment

Odds uses live public market data and settles funded positions in test SOL on Solana Devnet. Vercel uses OrbitFlare to read a batch of position vaults with one confirmed timestamp. The browser verifies each vault against the saved position. The position card can show the last P&L estimate with its timestamp while a refresh recovers. Closing or claiming a refund requires a new vault and clock check before signing. The browser uses the public Devnet RPC to submit trader-signed transactions. Railway uses OrbitFlare for worker submissions and the sponsored faucet. The local validator is available for development. [Deployment setup](../web/README.md#public-devnet-preview-on-vercel) · [Devnet program](https://explorer.solana.com/address/CYCBVrs2bqmkUVdf3txkqLAVNmXJ1tPMa13F7KimtySH?cluster=devnet)

The ticket also accepts a venue account. Polymarket wallet approval derives a browser session and signs the reviewed order before sending it directly to the CLOB. Kalshi requests are signed with a browser-held key and forwarded to the documented trade API. The relay checks the Kalshi ticker, market rules and price increments before submission. Orders draw on the connected account's funds. Each venue reports its orders and fills. [Polymarket client](../web/lib/polymarket-trade.ts) · [Kalshi relay](../web/app/api/portfolio/kalshi-trade/route.ts)
