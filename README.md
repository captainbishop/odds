<p align="center">
  <img src="docs/banner.svg" alt="Odds, the live desk for prediction markets" width="100%">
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
- Tag @Odds in a post for a sourced market thesis, resolution check or price-jump analysis. Watch markets in the Agent tab. A Kalshi rush requires at least 100 contracts in a completed hour and three times the median of the previous 12 hours.
- Open a market beside its long and short ticket. The ticket walks visible reference depth, shows the estimated entry and stress-tests a price jump against your proposed margin and cost reserve.

The web app reads public data and previews exposure. The [Solana program](contracts/README.md) locks funded protection and reconciles collateral in a closing receipt. Funded boundary settlements have been verified on a local validator. Public devnet deployment and browser wallet signing are pending.

## Repository layout

| Path | Purpose |
| --- | --- |
| [`web/`](web/) | Timeline, market views and exposure review |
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
| [Solana devnet](https://solana.com/docs) | Target for wallet-approved trading, margin and settlement |
