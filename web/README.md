# Web

Odds reads public prediction market data from Kalshi and Polymarket. The timeline links to publishers across world news, politics, sports, economics, business, culture, science and crypto. Open a publisher profile from the feed, follow the publisher and open a story to reply. Use Post to write a take, forecast a market or share a self-reported bet. Forecast and bet attachments record their market, outcome and a hash of the venue rules at posting. Profiles, posts, likes, follows and bookmarks are stored on this device.

## Run locally

Use Node.js 22.18 or newer.

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). The feed polls public sources about every 45 seconds. Market screens refresh independently. Unavailable providers, missing history and stale order books have visible states.

Tag **@Odds** in a post or reply for a rules-based answer using the attached reference market or headline. Open **Agent** to chat privately with market context, sourced replies and position drafts. Chat history stays in this browser. The desk checks watched markets under **Markets → Watching** while it is open.

The market screen pairs the venue chart, order book and resolution rules with the trade preview. Pick **Long** to gain when the tracked outcome price rises or **Short** to gain when it falls. Enter contracts, move the scenario mark and enter proposed margin and a fee and funding reserve. The ticket shows the estimated reference entry and the collateral required to cover the adverse boundary. The gap shows how much additional funded protection would be needed. Odds-position signing is pending.

## In-app wallet

Open **Wallet** from navigation or **Open wallet** in the trade ticket. The wallet shows the balance and network activity, lets you copy the receive address, and asks you to review the recipient, amount and estimated fee before signing a transfer. The default network is Solana Devnet.

The browser generates and keeps the signing key in its own storage. Access is tied to the current browser and origin. Clearing site data removes access. Use test SOL with this wallet. Account login, recovery and odds-position signing are pending.

For a local run, start a Solana test validator at `127.0.0.1:8896` using `solana-test-validator --bind-address 127.0.0.1 --rpc-port 8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` before starting or building the web app, then request test SOL from **Receive**. Localnet and Devnet wallets are stored separately.

## Checks

```sh
npm test
npm run check:references
npm run build
```
