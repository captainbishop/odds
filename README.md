<p align="center">
  <img src="docs/banner.svg" alt="Odds, the live desk for prediction markets" width="100%">
</p>

<p align="center">
  <a href="web/"><img src="https://img.shields.io/badge/Next.js-16-0f1419?style=flat-square&amp;logo=next.js" alt="Next.js 16"></a>
  <a href="#integrations"><img src="https://img.shields.io/badge/Market%20data-Kalshi%20%2B%20Polymarket-0b79b8?style=flat-square" alt="Live Kalshi and Polymarket data"></a>
  <a href="docs/x-interface.md#market-and-agent"><img src="https://img.shields.io/badge/Odds%20Agent-mentions%20%2B%20private%20chat-0b79b8?style=flat-square" alt="Odds Agent mentions and private chat"></a>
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

Odds puts live headlines, prediction-market activity and order review in one timeline. Follow a story to its source or open a market to see the exact contract, venue evidence and exposure to a price jump.

## What works today

- Open publisher profiles, follow their updates and discuss stories. Post a take, record a forecast or share a self-reported bet. Posts, follows, likes and bookmarks are stored in the current browser.
- Tag @Odds for sourced analysis or ask in private chat. Ask from a Home market card or in chat to bring its contract into a private long or short review. Track watched markets under Markets. A Kalshi rush requires at least 100 contracts in a completed hour and three times the median of the previous 12 hours.
- Open a market beside its long and short ticket. The ticket walks visible reference depth, shows the estimated entry and stress-tests a price jump against your proposed margin and cost reserve.
- Create a test wallet inside Odds. Copy its address, receive test SOL, review and sign a transfer, and see confirmed network activity. The key is stored in the current browser.

The web app reads public data and previews exposure. The [Solana program](contracts/README.md) locks funded protection and reconciles collateral in a closing receipt. Funded boundary settlements have been verified on a local validator. Public settlement deployment and browser signing for odds positions are pending.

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
