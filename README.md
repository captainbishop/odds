<p align="center">
  <img src="docs/banner.svg" alt="Odds, agentic prediction trading with protected positions on Solana" width="100%">
</p>

<p align="center">
  <a href="https://tryodds.vercel.app"><img src="https://img.shields.io/badge/Solana-Devnet-593d8c?style=flat-square&amp;logo=solana" alt="Odds on Solana Devnet"></a>
  <a href="#odds-agent-and-protected-trading"><img src="https://img.shields.io/badge/Odds%20Agent-Qwen-394149?style=flat-square" alt="Odds Agent with Qwen"></a>
  <a href="docs/x-interface.md#agent-protected-positions"><img src="https://img.shields.io/badge/Protection-funded%20reserve%20%2B%20thesis%20exit-246047?style=flat-square" alt="Funded reserve and optional thesis exits"></a>
  <a href="#what-each-integration-does"><img src="https://img.shields.io/badge/Live%20markets-Kalshi%20%2B%20Polymarket-394149?style=flat-square" alt="Live Kalshi and Polymarket markets"></a>
  <a href="docs/x-interface.md#copy-a-verified-odds-fill"><img src="https://img.shields.io/badge/Copy%20trading-verified%20Odds%20fills-246047?style=flat-square" alt="Copy verified Odds fills"></a>
  <a href="integrations/README.md#orbitflare-devnet-rpc"><img src="https://img.shields.io/badge/RPC-OrbitFlare-593d8c?style=flat-square" alt="OrbitFlare Devnet RPC"></a>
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

When news breaks, prediction-market traders have to find the contract it affects, read what counts under its rules, and find out what price their size can actually get. After opening, they have to keep watching the evidence behind the trade, even when the price alone says little about whether the thesis still holds.

Odds is an **agentic prediction trading desk with agent-protected positions**. Tag **@Odds** under a headline or ask privately. The Agent can find the relevant market, cite the rules and draft a trade you can review and sign. An open position can also watch the premise you traded on. If you grant a revocable approval at entry, the Odds worker can close that specific position when qualifying new reporting contradicts the approved thesis or confirms its explicit exit condition.

**Odds positions use test SOL on Solana Devnet.** On a Kalshi or Polymarket contract, the same ticket can route a limit order using a connected account's balance. The venue reports orders and fills.

## Try the demo

Browse markets and news on the [Odds preview](https://tryodds.vercel.app). **Log in / Sign up** opens over the landing page. New profiles choose a public handle. Email and Google sign-ins set up a Solana wallet. To try protected trades, open **Wallet** and tap **+** for 0.05 test SOL on Devnet.

1. Open **Home**, choose a headline and reply with `@Odds is there a market for this?`. Open a result to see the venue’s rules, chart and order book. Use **Agent** to ask about the market privately.
2. Ask the Agent in private chat to draft a long or short. If you name a market, choose the exact contract from the results. The ticket carries your size, direction and leverage into review. Check the entry, fees, settlement rule and liquidation mark. To give Odds exit permission, write the trigger in your own words. If the Agent finds two plausible interpretations, choose the intended trigger or edit it before signing.
3. To try a window trade, review a long on a compatible later deadline. For example, try the June cutoff for US GPU compute futures. If the earlier market and paired depth qualify, **Open window ticket** carries your size across. Test a date in the new order review before signing. [Example source markets](https://polymarket.com/event/gpu-compute-futures-traded-in-the-us-by)
4. Track the position on the market page or in **Portfolio → Positions**. Check estimated P&L and distance to liquidation, set take profit or stop loss, or watch your thesis. Open **Portfolio → Closed** after the position closes to see the payout, realized P&L and wallet costs. [Interface walkthrough](docs/x-interface.md)

### Verify on Devnet

- A 3× Odds position opened and closed against live Kalshi reference prices. The position program records the collateral and the payout. [Open transaction](https://explorer.solana.com/tx/TzUJbYTxxChWyh48v34U8Ez71hazfDAouwFZrnJNxDnEZC9Wm9LFHVRueyv6PFN5Jqwuifth7Lbhm3qTisjgrgN?cluster=devnet) · [Close transaction](https://explorer.solana.com/tx/HwRrFdZjxyk6DzkDXGhbhD9Z9mWf5tp91i4f3PgQPu5kZRmAWhgAVG87ZWvh6UYWmqmYeMHG6JpXcXfRXjLgdNi?cluster=devnet)
- A 3× short against the live Polymarket Bitcoin December contract opened with a signed thesis approval. The watch is armed. A qualifying post-entry report and confirmed delegated close are still pending for this run. [Open transaction](https://explorer.solana.com/tx/3jhdS6RYaQAJpSVZJJyG33jRPzN6vFNfdcqGBMCGvEY97vaG3CngoCKo9mTqqxvtVZqX1LQU6mf74n5cq9iuTEwA?cluster=devnet) · [Approval account](https://explorer.solana.com/address/AiduMRPvfJws68LhKiNfSXoiLmJPkpNb4eicGmRhTDhN?cluster=devnet)
- A trader asked Odds to prepare a community trade, reviewed the offer and signed. The trade settled after its published Solana block-height condition was met. [Match transaction](https://explorer.solana.com/tx/3DRZroFTUx129gVgUqp32tD8N5GWK54AZpZZ8qzYmPqAw2oUHQgtuDf111uT4pvPRhBaytDDn98UwPe4qfbyJnbV?cluster=devnet) · [Payout transaction](https://explorer.solana.com/tx/3Vum8vRdRuUAP2cmmrBeN2S9hJNcShTDwSDHCy4Pp3M3d3SuAzeMqi1hdPwuQSGgJVNmghteuNATfaBGWeR36xf2?cluster=devnet)
- In the community exchange, the second and third resolver wallets recorded matching votes. The winning holder redeemed 0.00024 test SOL. [Market in Odds](https://tryodds.vercel.app/community-exchange?market=57Yd5H7shqHHt69wLH5ui9PdgosL6r22f96E4pBuZqx1) · [Second vote](https://explorer.solana.com/tx/5iPsUkt9krpNR7c4k9Dr7CZ94fHDXogeUFMAb3GgoZ77xCM1hWQQg7fngxNvjD2NrK5Rw1hTKSMUx1j1S9RGLdxV?cluster=devnet) · [Payout transaction](https://explorer.solana.com/tx/4fULGpzx13Qrjk9jmv9E71KFnPYoBF6hE4hVWrEfmK98ivnSc5iTJUJtVAN5QKznufbF7E4KHtugpLxYR2LH2AC4?cluster=devnet)

## Odds Agent and protected trading

A trader can ask **@Odds** which contract a headline affects, then ask what would invalidate the trade. Odds brings the publisher’s evidence and the venue’s rule into the answer. In order review it uses the selected market and size to check an alternative window. For example, a deadline contract can count an event that happens in March, while a window trade can pay only for April through June. The trader reviews the window’s own price and terms before signing.

Use **Watch thesis** for alerts on an open position. Odds shows the publisher passage, venue rule and how the report affects the signed thesis or the alert-only watch. A related report can be shown with the confirmation still needed. To permit execution, select **Let Odds close if my thesis changes** before signing the opening. The approval binds the exact thesis and position. The worker needs current qualifying evidence and a fresh venue mark. A newer assessment can clear an earlier alert. The trader can revoke permission while the position is open. [Thesis controls](docs/x-interface.md#agent-protected-positions)

The funded reserve is locked in the Solana vault at opening. It counts toward maintenance margin and covers losses beyond the trader’s own price margin. A closed receipt shows how much protection was used and what the position returned after fees. A trader can still lose all their price margin and pay applicable fees.

## What you can do today

| Area | Available in Odds |
| --- | --- |
| News and social | View publisher photos and videos in Odds. Follow traders and publishers, share photos, videos or forecasts, and see follows, likes and replies in Notifications. |
| Markets and discovery | Browse both venues and inspect charts, depth and resolution rules. Odds surfaces observed volume changes, trending markets, new listings and selected ranked-wallet fills. |
| Market chart embeds | Share an interactive outcome chart on a site that accepts iframes. The chart links back to the exact Odds market. [Embed a chart](docs/x-interface.md#embed-a-market-chart) |
| Odds Agent | Tag `@Odds` in a reply or ask privately. Attach a story or contract for market lookup, analysis, a size-aware order draft or a window-trade check. |
| Verified fill copying | Share an open Odds position. Ask the Agent to follow it in your own words. Odds sizes the copy against live venue depth using your margin and price limits. [Copy a fill](docs/x-interface.md#copy-a-verified-odds-fill) |
| Protected positions | Trade long or short on Devnet with isolated leverage, a funded reserve, a liquidation mark and optional take profit or stop loss. Market orders use fresh depth. Signed resting limits can fill once the whole size fits the price. |
| Window trades | Trade an event within a date range where matching Polymarket rules and fresh depth support the pair. Compare payouts by event date, watch an entry price or review a funded order. |
| Community markets | Publish a Yes/No market on Devnet, trade on its order book or pool, and settle with two matching votes from three specified resolver wallets. [Community market flow](docs/community-markets.md) |
| Thesis monitoring | Watch a position’s premise for new reporting. An opening signature can grant Odds permission to close that position on qualifying evidence. Revoke the grant while the position is open. |
| Wallet and portfolio | Use the Privy Solana wallet provisioned at email or Google sign-in, or connect an existing wallet such as Solflare. Request starter test SOL and see Odds receipts alongside connected venue positions, orders and fills. |
| Venue orders | Connect a Polymarket signer or a Kalshi trading key. Review the outcome, size, limit and venue balance, then place an order or cancel its unfilled quantity. [Connection requirements](docs/x-interface.md#trading-with-a-venue-account) |

Odds stores public posts, replies and reactions on the account service. Private chat history stays in the current browser under your profile. Odds sends recent turns to Qwen, or to the configured Gemini fallback when Qwen is unavailable. Choose **Odds** in the ticket for protected positions and window trades.

## Architecture

[![Odds architecture. The Vercel desk connects the feed, Agent, signed review and account views to publishers, models and live venue data. Railway workers manage authorized Odds positions on Solana Devnet through OrbitFlare. Connected venues process their own orders.](docs/architecture.png)](docs/architecture.svg)

[Full-size SVG](docs/architecture.svg) · [Protected trade flow](docs/architecture-flow.svg) · [Technical documentation](docs/architecture.md) · [Mermaid overview](docs/architecture.mmd) · [Mermaid position flow](docs/architecture-flow.mmd)

Vercel serves the desk and Agent. Railway runs the position and account service, the thesis watcher, the resting limit worker and the settlement keeper. The browser verifies a proposed Solana transaction before signing. Railway submits eligible actions through OrbitFlare, and the program verifies authority, marks and payouts. [API routes](web/app/api/) · [Position client](web/lib/position-chain.ts) · [Worker launcher](scripts/run-position-service.mjs)

## Why Solana

Odds needs a settlement record that a trader can verify independently of the app. When you open a position, your wallet signs the same Solana transaction as the maker, protection provider and price signer. That transaction creates the position’s program-derived vault and deposits the agreed collateral. The full opening succeeds or fails together, and the market, outcome and rule version are bound to the position. [Opening transaction](web/lib/position-protocol.ts) · [Solana transactions](https://solana.com/docs/core/transactions) · [Program-derived addresses](https://solana.com/docs/core/pda)

The program enforces who can close the position and where funds go. To delegate a thesis-based exit, the trader signs an approval for that vault and thesis. The worker can submit a qualifying close under that approval, and the trader can revoke the grant while the position is open. Publisher analysis and market pricing run off-chain. The program trusts the position’s designated price signer to report the price or the two venue outcomes. [Solana position program](contracts/odds-position/src/lib.rs) · [Thesis exit approval](contracts/odds-position/src/thesis_exit.rs)

The vault records the closing mark and payouts. Odds reads the confirmed transaction fees and wallet balance changes to show the realized result alongside the SOL still held as rent. The wallet signs the trade and the ledger provides the evidence used in the receipt. [Position vault verification](web/lib/position-vault.ts) · [Receipt accounting](web/lib/position-accounting.ts) · [Solana accounts](https://solana.com/docs/core/accounts)

## Technology stack

| Layer | Technology | Location |
| --- | --- | --- |
| Web | Next.js 16, React, TypeScript and CSS | [web/app/](web/app/) |
| Wallet and settlement | Solana Kit, Wallet Standard, Privy, Rust position program and OrbitFlare Devnet RPC | [web/lib/wallet-chain.ts](web/lib/wallet-chain.ts) · [contracts/](contracts/) |
| Agent | Qwen through Groq or a local endpoint, with optional Gemini failover | [web/lib/agent-model.ts](web/lib/agent-model.ts) |
| Hosting and background work | Vercel, Railway, Node.js and SQLite on a persistent volume | [scripts/](scripts/) · [web/lib/settlement-registry.ts](web/lib/settlement-registry.ts) |

## What each integration does

| Integration | Role | Source |
| --- | --- | --- |
| Kalshi and Polymarket | Market data, portfolio reads and orders submitted from connected accounts. Polymarket also supplies the paired deadlines for window trades. | [Market adapter](web/lib/markets.ts) · [Venue ticket](web/app/venue-ticket.tsx) · [Window matching](web/lib/scenario-market.ts) |
| Publisher and official feeds | Headlines, article excerpts and source passages used by the agent | [News adapter](web/lib/news.ts) |
| Groq and Qwen | Interpret each Agent request, write answers from verified evidence, and assess reporting against watched theses | [Agent model](web/lib/agent-model.ts) · [Thesis assessment](web/lib/position-thesis-agent.ts) |
| Gemini | Configured failover for eligible Qwen errors in Agent replies and thesis monitoring | [Integration notes](integrations/README.md#gemini-fallback) |
| Privy, Wallet Standard and Solflare | Email or Google with an embedded Solana wallet, plus an existing-wallet path. Odds also supports passkeys for account sign-in. | [Sign-in setup](web/README.md#odds-profiles) |
| Solana and OrbitFlare | Devnet escrow, position checks, sponsored test SOL and settlement through a hosted RPC | [Deployment setup](web/README.md#public-devnet-preview-on-vercel) |

## How the contract works

The trader funds price margin and a fixed close fee. A maker funds the other side, and a protector locks the remainder of the trader’s maximum price loss. Leveraged event positions remain open while marked equity including this reserve meets maintenance. The review shows the position’s liquidation mark and the signed settlement rule. At 1× the full directional price loss is trader-funded.

For a window trade, Odds verifies two cumulative markets with matching settlement rules. The earlier NO and later YES payouts sum to 2 when the event lands in the window, and to 1 when it lands earlier, later or never. The program subtracts 1 and pays the remaining amount from the trader and maker’s deposits. It requires consistent final results from both legs for outcome settlement. [Position program](contracts/odds-position/src/lib.rs)

In **Portfolio → Closed**, the receipt separates price gain or loss, funded protection paid, the close fee, and Solana fees confirmed in the transaction history. It also distinguishes trading P&L from the full wallet change after rent. The program retains vault rent to keep the settlement receipt on-chain. Optional TP/SL and thesis approval accounts also hold rent. [Contract details](contracts/README.md)

The active price signer is trusted to report venue marks and final outcomes. The contract checks authority, timing and payout bounds. If that signer becomes unavailable, the three collateral owners can authorize a replacement for an open event position. The hosted demo opened and manually closed a 3× position against live Kalshi reference data. Liquidation and final payout were exercised on the local validator. [Oracle recovery procedure](scripts/README.md#replace-an-event-positions-oracle)

## Run the web app

Use Node.js 22.18 or newer.

```sh
git clone https://github.com/captainbishop/odds.git
cd odds/web
npm ci
npm run dev
```

Open the [local web app](http://localhost:3000). You can browse live market data without credentials. The hosted preview includes the Agent, sign-in and funded Devnet trading. To run those services locally, use the [Agent and account settings](web/README.md#run-locally) and the funded Localnet steps below.

### Run the funded Localnet flow

1. Install Rust and the Anza CLI. Start `solana-test-validator --bind-address 127.0.0.1 --rpc-port 8896` and deploy the compiled program to that validator. Use the [contract build commands](contracts/README.md#verify-locally).
2. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` and `NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM` to the deployed program address. Set `ODDS_LOCAL_POSITION_SIGNERS_FILE` and `ODDS_LOCAL_SETTLEMENT_DB` to private absolute paths outside the checkout. The signer file contains the maker, protector and oracle test keypairs. Fund all three on the local validator. [Signer setup](docs/x-interface.md#protected-positions-on-localnet)
3. Set `ODDS_EVENT_PERPS=1` for event positions. Enable `NEXT_PUBLIC_ODDS_LOCAL_TPSL=1`, `NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=1` and `NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=1` for the current program. From `web/`, run `npm run dev`, `npm run settle:local` and `npm run watch:local` in separate terminals. [Worker and resting-limit setup](web/README.md#automatic-localnet-settlement)
4. In Odds, create a test wallet and use the wallet funding control before reviewing an order. [Wallet setup](web/README.md#in-app-wallet)

## Compile and test

From a fresh checkout, run these from the repository root with Node.js 22.18 or newer. The web build and tests run without deployment credentials.

```sh
npm ci --prefix web
npm --prefix web test
npm --prefix web run check:references
npm --prefix web run build
```

The web suite covers order depth and freshness, window rule matching, Agent grounding, wallet flows, and venue portfolio reads. The Rust tests cover escrow, settlement and trading rules across all three programs. You can also compare the binaries you build with the deployed executables from Devnet. [Test guide](test/) · [Rust build commands](contracts/README.md#verify-locally) · [Devnet binary verification](contracts/README.md#match-the-devnet-binaries)

## Preview scope

Odds event positions use bounded exposure and settle when the venue finalizes the event. The preview has no periodic funding payments. Window discovery uses compatible deadlines within the same Polymarket event. Connected venue order flows have fixture coverage. Funded live execution on those accounts remains unverified.

## Repo layout

| Path | Contents |
| --- | --- |
| [contracts/](contracts/) | Rust position and community-market programs with local verification steps |
| [web/app/](web/app/) | Interface, API routes and CSS |
| [web/lib/](web/lib/) | Venue adapters, order logic, agent, wallet and settlement |
| [scripts/](scripts/) | Settlement and watch workers, reference checks |
| [test/](test/) | Web behavior and regression tests |
| [integrations/](integrations/) | Venue, authentication, model and RPC integrations |
| [docs/](docs/) | Architecture, product walkthrough and hackathon evidence |

## Origins and development

Odds is being built for the [Solana Perps and Prediction Markets Hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets).
