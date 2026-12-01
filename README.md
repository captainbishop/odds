<p align="center">
  <img src="docs/banner.svg" alt="Odds. Prediction markets and odds perps on Solana." width="100%">
</p>

<p align="center">
  <a href="#first-build">First build</a> ·
  <a href="#repository-layout">Repository layout</a> ·
  <a href="#integrations">Integrations</a> ·
  <a href="https://hackathons.solana.com/hackathons/perps-and-prediction-markets">Hackathon</a>
</p>

# Odds

Odds brings live events, prediction-market data and trading into one app. The first build follows one event through a sourced market update, a wallet-approved odds-perp trade and a verifiable settlement on Solana devnet.

This repository starts with the project layout. The first execution target is Solana devnet.

## First build

1. Link a sourced event update to the exact market and its resolution rules.
2. Present an order for wallet approval with the quote, cost limits and terms of any funded protection.
3. Verify that the Solana program counts the funded claim in its margin check and that the closing receipt reconciles collateral and costs.

## Repository layout

| Path | Purpose |
| --- | --- |
| [`web/`](web/) | Odds interface, market views and order review |
| [`contracts/`](contracts/) | Solana programs for positions, margin and settlement |
| [`test/`](test/) | Integration tests for market identity, order approval and settlement |
| [`scripts/`](scripts/) | Reproducible development, deployment and verification tooling |
| [`integrations/`](integrations/) | Market data, event sources and venue adapters |
| [`docs/`](docs/) | Architecture, integration references and demo evidence |

## Integrations

| Integration | Planned role |
| --- | --- |
| [Solana devnet](https://solana.com/docs) | Verify wallet-approved trades, margin state and settlement |
| [Kalshi](https://docs.kalshi.com/) and [Polymarket](https://docs.polymarket.com/) | Reference markets, rules and market data |
| Official event sources | Establish what happened and when |

The repository layout follows the conventions in [Cowrie](https://github.com/captainbishop/cowrie).
