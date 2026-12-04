<p align="center">
  <img src="docs/banner.svg" alt="Odds, the live desk for prediction markets" width="100%">
</p>

<p align="center">
  <a href="web/"><img src="https://img.shields.io/badge/Next.js-16-0f1419?style=flat-square&amp;logo=next.js" alt="Next.js 16"></a>
  <a href="https://tryodds.vercel.app"><img src="https://img.shields.io/badge/Solana-Devnet%20demo-6247aa?style=flat-square&amp;logo=solana" alt="Odds demo on Solana Devnet"></a>
  <a href="web/app/"><img src="https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square" alt="TypeScript web app"></a>
  <a href="#what-each-integration-does"><img src="https://img.shields.io/badge/Market%20data-Kalshi%20%2B%20Polymarket-0b79b8?style=flat-square" alt="Live Kalshi and Polymarket data"></a>
  <a href="docs/x-interface.md#market-and-agent"><img src="https://img.shields.io/badge/Odds%20Agent-Qwen-0b79b8?style=flat-square" alt="Odds Agent with Qwen"></a>
  <a href="docs/x-interface.md#scenario-trades"><img src="https://img.shields.io/badge/Scenario%20trades-Localnet-6247aa?style=flat-square" alt="Scenario trades on Localnet"></a>
  <a href="web/README.md#in-app-wallet"><img src="https://img.shields.io/badge/Wallet-in--app%20test%20SOL-0b79b8?style=flat-square" alt="In-app wallet for test SOL"></a>
  <a href="#how-the-contract-works"><img src="https://img.shields.io/badge/Position%20receipts-P%26L%20%2B%20fees-0b79b8?style=flat-square" alt="Position receipts show P&amp;L and fees"></a>
</p>

<p align="center">
  <a href="#try-the-demo">Demo</a> ·
  <a href="#odds-agent-and-protected-trading">Odds Agent</a> ·
  <a href="#what-you-can-do-today">Capabilities</a> ·
  <a href="#why-solana">Why Solana</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#what-each-integration-does">Integrations</a> ·
  <a href="#run-the-web-app">Local setup</a> ·
  <a href="#how-the-contract-works">Contract</a> ·
  <a href="https://hackathons.solana.com/hackathons/perps-and-prediction-markets">Hackathon</a>
</p>

# Odds

When news breaks, prediction-market traders have to work out which contract it affects, what the rules count, and whether the visible price holds at their order size. Those checks are spread across news feeds, market pages and order books. A trader can be right about the story and still buy exposure to the wrong outcome or deadline.

Odds puts those decisions in the same desk. Open a story, ask **@Odds** to find a market or check its rules, then review a position using venue depth. Odds can surface a narrower trade when two deadline markets support it. After opening, a trader can watch their thesis, authorize a rule-bound exit, or use the position receipt to see what reached their wallet.

**Odds positions use test SOL on Solana Devnet.** On a Kalshi or Polymarket contract, the same ticket can route a limit order using a connected account's balance. The venue reports orders and fills.

## Try the demo

Browse markets and news on the [Odds preview](https://tryodds.vercel.app). **Log in / Sign up** opens over the landing page. New profiles choose a public handle. Email and Google sign-ins set up a Solana wallet. To try protected trades, open **Wallet** and tap **+** for 0.05 test SOL on Devnet.

1. Open **Home**, choose a headline and reply with `@Odds is there a market for this?`. Open a result to see the venue’s rules, chart and order book. Use **Agent** to ask about the market privately.
2. Open **Markets**, choose a contract and enter a size. **Review order** shows the entry, deposits, fees and term. Choose **Sign and open position** when the terms match your trade.
3. To try a window trade, review a long on a compatible later deadline. For example, try the June cutoff for US GPU compute futures. If the earlier market and paired depth qualify, **Open window ticket** carries your size across. Test a date in the new order review before signing. [Example source markets](https://polymarket.com/event/gpu-compute-futures-traded-in-the-us-by)
4. Track the position on its trading page or in **Portfolio → Positions**. Close it or let it settle, then open **Portfolio → Closed** for the payout, realized P&L and wallet costs. [Interface walkthrough](docs/x-interface.md)

## Odds Agent and protected trading

A trader can ask **@Odds** which contract a headline affects, then ask what would invalidate the trade. Odds brings the publisher’s evidence and the venue’s rule into the answer. In order review it uses the selected market and size to check an alternative window. For example, a deadline contract can count an event that happens in March, while a window trade can pay only for April through June. The trader reviews the window’s own price and terms before signing.

After opening, the trader can ask Odds to watch the reason they took the position. A thesis alert shows the source passage and rule that triggered it. If the trader granted permission when opening, Odds can close that specific position at a fresh mark when qualifying evidence contradicts the approved thesis. The trader can revoke that permission while the position is open. [Thesis controls](docs/x-interface.md#protected-positions-on-localnet)

The funded reserve covers the part of a protected position’s adverse price move beyond the trader’s own price margin. It is deposited in the Solana vault at opening. A closed receipt shows how much protection was used and what the position returned after fees. A trader can still lose their own price margin and pay applicable fees.

## What you can do today

| Area | Available in Odds |
| --- | --- |
| News and social | Follow traders and publishers, post forecasts, tag @Odds in threads, and share a confirmed Odds fill from its receipt. |
| Markets and discovery | Browse both venues and inspect charts, depth and resolution rules. Odds surfaces observed volume changes, trending markets, new listings and selected ranked-wallet fills. |
| Odds Agent | Tag `@Odds` in a reply or ask privately. Attach a story or contract for market lookup, analysis, a size-aware order draft or a window-trade check. |
| Verified fill copying | Share an open Odds position. Ask the Agent to follow it in your own words. Odds sizes the copy against live venue depth using your margin and price limits. [Copy a fill](docs/x-interface.md#copy-a-verified-odds-fill) |
| Protected positions | Open bounded long or short exposure to a market outcome on Localnet. Set TP/SL, close manually, track the funded reserve or claim a refund after a missed settlement window. |
| Window trades | Trade an event within a date range where matching Polymarket rules and fresh depth support the pair. Watch a price limit, test event dates, and review one funded Localnet order. |
| Thesis monitoring | Watch a position’s premise for new reporting. An opening signature can grant Odds permission to close that position on qualifying evidence. Revoke the grant while the position is open. |
| Wallet and portfolio | Trade with the Solana wallet you connected to Odds, request test SOL, and see Odds receipts alongside connected venue positions, orders and fills. |
| Venue orders | Connect a Polymarket signer or a Kalshi trading key. Review the outcome, size, limit and venue balance, then place an order or cancel its unfilled quantity. [Connection requirements](docs/x-interface.md#trading-with-a-venue-account) |

Odds stores public posts, replies and reactions on the account service. Private chat history stays in the current browser under your profile. Odds sends recent turns to Qwen, or to the configured Gemini fallback when Qwen is unavailable. Choose **Odds** in the ticket for protected positions and window trades.

## Architecture

[![From headline to execution. Publisher and market data reach the Odds Agent and order review. Orders branch to Solana Localnet or the connected venue.](docs/architecture.png)](docs/architecture.svg)

[Full-size SVG](docs/architecture.svg) · [Protected trade flow](docs/architecture-flow.svg) · [Technical documentation](docs/architecture.md) · [Mermaid source](docs/architecture.mmd) · [Flow source](docs/architecture-flow.mmd)

Server routes load source rules and book snapshots, price orders at the requested size, and build test transactions for review. The browser verifies the proposed transaction before signing. The watch worker checks reporting and saved entry limits. The settlement worker checks chain time, permissions and fresh price or final-outcome data before submitting a close. [API routes](web/app/api/) · [Position client](web/lib/position-chain.ts) · [Position server](web/lib/position-server.ts)

## Why Solana

Odds needs a settlement record that a trader can verify independently of the app. When you open a position, your wallet signs the same Solana transaction as the maker, protection provider and price signer. That transaction creates the position’s program-derived vault and deposits the agreed collateral. The full opening succeeds or fails together, and the market, outcome and rule version are bound to the position. [Opening transaction](web/lib/position-protocol.ts) · [Solana transactions](https://solana.com/docs/core/transactions) · [Program-derived addresses](https://solana.com/docs/core/pda)

The program enforces who can close the position and where funds go. To delegate a thesis-based exit, the trader signs an approval for that vault and thesis. The worker can submit a qualifying close under that approval, and the trader can revoke the grant while the position is open. Publisher analysis and market pricing run off-chain. The program trusts the position’s designated price signer to report the price or the two venue outcomes. [Solana position program](contracts/odds-position/src/lib.rs) · [Thesis exit approval](contracts/odds-position/src/thesis_exit.rs)

The vault records the closing mark and payouts. Odds reads the confirmed transaction fees and wallet balance changes to show the realized result alongside the SOL still held as rent. The wallet signs the trade and the ledger provides the evidence used in the receipt. [Position vault verification](web/lib/position-vault.ts) · [Receipt accounting](web/lib/position-accounting.ts) · [Solana accounts](https://solana.com/docs/core/accounts)

## Technology stack

| Layer | Technology | Location |
| --- | --- | --- |
| Web | Next.js 16, React, TypeScript and CSS | [web/app/](web/app/) |
| Wallet and settlement | Solana Kit, Rust position program and Anza local validator | [web/lib/wallet-chain.ts](web/lib/wallet-chain.ts) · [contracts/](contracts/) |
| Agent | Qwen through Groq or a local endpoint, with optional Gemini failover | [web/lib/agent-model.ts](web/lib/agent-model.ts) |
| Background work | Node.js and SQLite | [scripts/](scripts/) · [web/lib/settlement-registry.ts](web/lib/settlement-registry.ts) |

## What each integration does

| Integration | Role | Source |
| --- | --- | --- |
| Kalshi and Polymarket | Market data, portfolio reads and orders submitted from connected accounts. Polymarket also supplies the paired deadlines for window trades. | [Market adapter](web/lib/markets.ts) · [Venue ticket](web/app/venue-ticket.tsx) · [Window matching](web/lib/scenario-market.ts) |
| Publisher and official feeds | Headlines, article excerpts and source passages used by the agent | [News adapter](web/lib/news.ts) |
| Groq and Qwen | Interpret each Agent request, write answers from verified evidence, and assess reporting against watched theses | [Agent model](web/lib/agent-model.ts) · [Thesis assessment](web/lib/position-thesis-agent.ts) |
| Solana and OrbitFlare | Local validator for development. The Devnet position service can use an OrbitFlare endpoint for quotes, settlement and the faucet. | [Vercel setup](web/README.md#public-devnet-preview-on-vercel) · [Integration notes](integrations/) |

## How the contract works

For a protected position, the trader funds their maximum contribution to price loss and a fixed close fee. A maker funds the other side, and a protection provider escrows the balance needed to cover the adverse price boundary. The trader’s payout can reach zero. Normal positions have a finite term.

For a window trade, Odds verifies two cumulative markets with matching settlement rules. The earlier NO and later YES payouts sum to 2 when the event lands in the window, and to 1 when it lands earlier, later or never. The program subtracts 1 and pays the remaining amount from the trader and maker’s deposits. It requires consistent final results from both legs for outcome settlement. [Position program](contracts/odds-position/src/lib.rs)

In **Portfolio → Closed**, the receipt separates price gain or loss, funded protection paid, the close fee, and Solana fees confirmed in the transaction history. It also distinguishes trading P&L from the full wallet change after rent. The program retains vault rent to keep the settlement receipt on-chain. Optional TP/SL and thesis approval accounts also hold rent. [Contract details](contracts/README.md)

The price signer is trusted to submit venue marks and final outcomes. The contract checks authority, timing and payout bounds. The hosted demo settles on Devnet using live venue prices as references.

## Run the web app

Use Node.js 22.18 or newer.

```sh
git clone https://github.com/captainbishop/odds.git
cd odds/web
npm ci
npm run dev
```

Open the [local web app](http://localhost:3000). The default setup browses live data and uses a Devnet wallet. To use Qwen, set `GROQ_API_KEY` in `web/.env.local` or configure a local model endpoint. The [web setup](web/README.md#run-locally) lists the supported settings.

### Run the funded Localnet flow

1. Install Rust and the Anza CLI. Start `solana-test-validator --bind-address 127.0.0.1 --rpc-port 8896` and deploy the compiled program to that validator. Use the [contract build commands](contracts/README.md#verify-locally).
2. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` and `NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM` to the deployed program address. Set `ODDS_LOCAL_POSITION_SIGNERS_FILE` and `ODDS_LOCAL_SETTLEMENT_DB` to private absolute paths outside the checkout. The signer file contains the maker, protector and oracle test keypairs. Fund all three on the local validator. [Signer setup](docs/x-interface.md#protected-positions-on-localnet)
3. Enable `NEXT_PUBLIC_ODDS_LOCAL_TPSL=1`, `NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=1` and `NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=1` for the current program. From `web/`, run `npm run dev`, `npm run settle:local` and `npm run watch:local` in separate terminals. [Worker setup](web/README.md#automatic-localnet-settlement)
4. In Odds, create a test wallet and use the wallet funding control before reviewing an order. [Wallet setup](web/README.md#in-app-wallet)

## Compile and test

From the repository root:

```sh
npm --prefix web test
npm --prefix web run check:references
npm --prefix web run build
cargo test --locked --manifest-path contracts/odds-position/Cargo.toml
cargo build-sbf --manifest-path contracts/odds-position/Cargo.toml
```

The web suite covers order depth and freshness, window rule matching, agent grounding, wallet flows, and venue portfolio reads. The Rust suite covers escrow math, triggers and thesis exit constraints. [Test guide](test/)

## Where Odds is going

Public Odds settlement, shared social accounts and live event streams are future work. The current protected trade uses bounded, finite-term exposure. Perpetual funding and rollover are pending. Window discovery currently uses compatible deadlines within the same Polymarket event.

## Repo layout

| Path | Contents |
| --- | --- |
| [contracts/](contracts/) | Rust position program and local verification guide |
| [web/app/](web/app/) | Interface, API routes and CSS |
| [web/lib/](web/lib/) | Venue adapters, order logic, agent, wallet and settlement |
| [scripts/](scripts/) | Settlement and watch workers, reference checks |
| [test/](test/) | Web behavior and regression tests |
| [integrations/](integrations/) | Qwen and OrbitFlare setup |
| [docs/](docs/) | Architecture diagrams, technical flow and product walkthrough |

## Origins and development

Odds is being built for the [Solana Perps and Prediction Markets Hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets).
