<p align="center">
  <img src="docs/banner.svg" alt="Odds, the live desk for prediction markets" width="100%">
</p>

<p align="center">
  <a href="web/"><img src="https://img.shields.io/badge/Next.js-16-0f1419?style=flat-square&amp;logo=next.js" alt="Next.js 16"></a>
  <a href="#integrations"><img src="https://img.shields.io/badge/Market%20data-Kalshi%20%2B%20Polymarket-0b79b8?style=flat-square" alt="Live Kalshi and Polymarket data"></a>
  <a href="docs/x-interface.md#markets"><img src="https://img.shields.io/badge/Markets-cards%20%2B%20watchlist-0b79b8?style=flat-square" alt="Market cards and watchlist"></a>
  <a href="docs/x-interface.md#market-and-agent"><img src="https://img.shields.io/badge/Odds%20Agent-market%20lookup-0b79b8?style=flat-square" alt="Odds Agent market lookup"></a>
  <a href="docs/x-interface.md#scenario-trades"><img src="https://img.shields.io/badge/Scenario%20trades-Localnet-6247aa?style=flat-square" alt="Scenario trades on Localnet"></a>
  <a href="web/README.md#in-app-wallet"><img src="https://img.shields.io/badge/Wallet-in--app%20test%20SOL-0b79b8?style=flat-square" alt="In-app wallet for test SOL"></a>
  <a href="contracts/README.md#verify-locally"><img src="https://img.shields.io/badge/Solana%20settlement-local%20validator-6247aa?style=flat-square&amp;logo=solana" alt="Solana settlement verified on a local validator"></a>
</p>

<p align="center">
  <a href="#what-works-today">What works today</a> ·
  <a href="web/README.md#run-locally">Run locally</a> ·
  <a href="#repository-layout">Repository layout</a> ·
  <a href="docs/x-interface.md">Interface</a> ·
  <a href="#integrations">Integrations</a> ·
  <a href="https://hackathons.solana.com/hackathons/perps-and-prediction-markets">Hackathon</a>
</p>

# Odds

See a headline, ask **@Odds** whether there’s a market for it, and review what you’d gain or lose if its price moves. Odds brings together publisher feeds and public market data from Kalshi and Polymarket.

## What works today

1. Open a headline on **Home** and reply with `@Odds is there a market for this?` Odds searches for open contracts and links to the results. You can keep talking in **Agent** and attach a result to ask about its rules or order book.
2. Open **Markets** to browse events, see their outcomes and save individual contracts. Use **Load more markets** to fetch the next page from the venues.
3. Choose **Long** or **Short** to open the trading workspace. Enter a size to see the estimated entry, your margin for price loss, and the required protection deposit.
4. Open **Trade a scenario** to price a GTA VI Online release window from two Polymarket contracts. On Localnet, save an entry watch, test the thesis against example dates, or sign a funded test order. [Scenario trades](docs/x-interface.md#scenario-trades)

The app supports test SOL transfers and wallet-signed protected positions on Localnet. The Solana program has settled funded positions at both price boundaries on a local validator. Public deployment is pending. [Settlement program](contracts/README.md)

## Repository layout

| Path | Purpose |
| --- | --- |
| [`web/`](web/) | Timeline, market views, exposure review and test wallet |
| [`contracts/`](contracts/) | Solana programs for positions, margin and settlement |
| [`test/`](test/) | Tests for market review and settlement |
| [`scripts/`](scripts/) | Development, deployment and verification tooling |
| [`integrations/`](integrations/) | Market data, event sources and venue adapters |
| [`docs/`](docs/) | Architecture, integration references and demo evidence |

## Integrations

| Integration | Role |
| --- | --- |
| [Kalshi](https://docs.kalshi.com/) and [Polymarket](https://docs.polymarket.com/) | Reference markets, rules, charts and order books |
| Publisher and official-source feeds | Poll public headline feeds and link back to the publisher |
| [Solana devnet](https://solana.com/docs) | Test wallet network and target for public settlement deployment |
