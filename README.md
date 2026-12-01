<p align="center">
  <img src="docs/banner.svg" alt="Odds, the live desk for prediction markets" width="100%">
</p>

<p align="center">
  <a href="#what-works-today">What works today</a> ·
  <a href="web/README.md#run-locally">Run locally</a> ·
  <a href="#repository-layout">Repository layout</a> ·
  <a href="#integrations">Integrations</a> ·
  <a href="https://hackathons.solana.com/hackathons/perps-and-prediction-markets">Hackathon</a>
</p>

# Odds

Odds puts live headlines, prediction-market activity and order review in one timeline. Follow a story to its source or open a market to see the exact contract, venue evidence and exposure to a price jump.

## What works today

- Browse publisher headlines and active Kalshi and Polymarket contracts. Follow publishers and save headlines in the current browser.
- See a Kalshi volume rush when a completed hour trades at least 100 contracts and at least three times the median of the previous 12 hours.
- Inspect venue price history, the reference order book and resolution rules. Review hypothetical upside or downside exposure, including loss if the tracked outcome price jumps to zero or one dollar. The review uses visible reference depth and excludes fees and funding.

The current app reads public data and previews exposure. The first execution milestone is a wallet-approved odds position on Solana devnet, with funded protection enforced by the program and a closing receipt that reconciles collateral and costs.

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
