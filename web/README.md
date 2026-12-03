# Odds web app

Odds brings headlines, prediction markets and position review into one app. A headline can lead you to a contract, its settlement rules and an estimate of what a price move would cost.

## Run locally

Use Node.js 22.18 or newer. Run these commands from the repository root.

```sh
cd web
npm ci
npm run dev
```

Open the app. The Home feed refreshes about every 45 seconds. Market detail and the trade ticket refresh separately. [Local Odds app](http://localhost:3000)

## Try it

- **Home.** Open a headline and reply `@Odds is there a market for this?` Follow a publisher to see it in your timeline. Post a take, a forecast or a self-reported bet.
- **Markets.** Browse open events from Kalshi and Polymarket. Search the events and outcomes already loaded, or use **Load more markets** to keep browsing. Bookmark a contract to find it under **Watching**.
- **Agent.** Tag `@Odds` under a story for analysis of the publisher’s report, or open **Agent** for private chat. Use a market result in chat to ask how it resolves or to draft a position.

Choose **Long** or **Short** to open trading with that side selected. Enter a contract size for an estimated entry from the venue’s order book. The ticket shows how trader margin and the protection deposit would cover the maximum price loss under the Localnet terms. It pauses the estimate when rules or fresh depth are unavailable.

Posts, forecasts, bets, follows, bookmarks and chat history stay in this browser. A forecast or bet records the contract, outcome and version of the rules at the time of posting.

Set `GROQ_API_KEY` on the server or point `ODDS_GROQ_API_KEY_FILE` to a private file outside the repository. Odds then calls Groq’s `qwen/qwen3.8-27b`. A local Qwen service can be configured with `ODDS_QWEN_URL` and `ODDS_QWEN_MODEL`.

## In-app wallet

Open **Wallet** from the navigation to send or receive test SOL and check confirmed activity. The transfer review shows the recipient, amount and estimated fee before you sign. Tap **+** next to the balance to request starter SOL. The sponsored faucet icon disappears when Odds finds the wallet’s grant receipt.

The wallet uses Solana Devnet by default. The sponsored faucet sends 0.01 test SOL inside Odds. The official faucet is available on Devnet when the sponsor faucet is disabled. The wallet signing key stays in this browser. Clearing site data removes access to the wallet. Wallet recovery and public Devnet position signing are pending.

Set `ODDS_FAUCET_KEYPAIR_FILE` to an external Solana keypair file for a dedicated, funded test wallet. On Devnet, set `ODDS_FAUCET_ORIGIN` to the app’s exact HTTPS origin, or its HTTP loopback origin for local development. `ODDS_DEVNET_RPC_URL` optionally supplies the server’s Devnet RPC, including OrbitFlare. The faucet grants 0.01 test SOL once per wallet at that sponsor address. Its spend is limited to the dedicated wallet balance.

For a local run, start a Solana test validator at `127.0.0.1:8896` using `solana-test-validator --bind-address 127.0.0.1 --rpc-port 8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` before starting or building the web app, then request test SOL from **Receive**. Localnet and Devnet wallets are stored separately.

## Automatic Localnet settlement

Run the [Localnet position setup](../docs/x-interface.md#protected-positions-on-localnet). Set `ODDS_LOCAL_SETTLEMENT_DB` to the same absolute SQLite path for the web app and worker. Use an existing directory outside the checkout, and fund the configured oracle with test SOL for transaction fees.

Run `npm run settle:local` from `web` alongside the app. The worker checks registered vaults near maturity and watches armed take-profit and stop-loss levels before maturity. It closes at a fresh midpoint from the position's Kalshi or Polymarket order book while the browser is closed. A missed settlement window leaves the position eligible for a manual refund.

Set `NEXT_PUBLIC_ODDS_LOCAL_TPSL=1` for the app and worker once the configured Position program supports TP/SL. When deploying to a new address on the same ledger, set `NEXT_PUBLIC_ODDS_LOCAL_LEGACY_POSITION_PROGRAM` to keep manual and automatic exits available for positions on the earlier program.

Run `npm run watch:local` alongside the web app to enable thesis checks while Localnet positions are open, including when the browser is closed. The watcher uses the same SQLite path and the configured Qwen provider. The database holds the saved thesis and its latest alert. The browser retains the key that can open or edit that watch.

Set `NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=1` for the web app and settlement worker after upgrading the Localnet Position program to support thesis approvals. Run both workers so Odds can evaluate reporting and submit eligible exits. Each opening signature fixes the market, position and thesis it authorizes.

Set `NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=1` after deploying scenario support. Run both Localnet workers for entry watches, delegated exits and automatic settlement of the two finalized source markets.

## Public Devnet preview on Vercel

The hackathon's Odds Position program is deployed on Devnet at `CYCBVrs2bqmkUVdf3txkqLAVNmXJ1tPMa13F7KimtySH`. Use three distinct, funded Devnet test accounts for the maker, protector and oracle. Keep their signing keys on the position service. The faucet uses a separate sponsor key. [Devnet program](https://explorer.solana.com/address/CYCBVrs2bqmkUVdf3txkqLAVNmXJ1tPMa13F7KimtySH?cluster=devnet)

1. Build the repository's Docker image for an always-on host. Pass `NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM` as a build argument. The container starts the position API and both workers. It checks the cluster, program and signer balances before serving.
2. Attach a writable persistent disk for `ODDS_LOCAL_SETTLEMENT_DB`, and mount the private JSON files for `ODDS_LOCAL_POSITION_SIGNERS_FILE` and, for the faucet, `ODDS_FAUCET_KEYPAIR_FILE`. Use absolute paths readable by the container's Node user. Run one instance of the service on that disk.
3. On the service, set `ODDS_DEVNET_RPC_URL` to the private OrbitFlare Devnet HTTPS endpoint, `ODDS_POSITION_ORIGIN` to the public Vercel HTTPS origin, and `ODDS_POSITION_SERVER_TOKEN` to a randomly generated secret of at least 32 characters. Set `ODDS_FAUCET_ORIGIN` to the same public origin if the sponsor faucet is enabled. Configure the model provider on the service if using thesis analysis.
4. Import the GitHub repository in Vercel with `web` as its project root. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=devnet` and the same `NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM` address. Set `NEXT_PUBLIC_ODDS_LOCAL_TPSL=1`, `NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=1` and `NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=1` to match the worker build. Use `ODDS_POSITION_SERVER_URL` for the service's HTTPS origin. Set the same `ODDS_POSITION_ORIGIN` and `ODDS_POSITION_SERVER_TOKEN` on Vercel.

Vercel forwards position and faucet requests to the service. The browser retains the trader's key and verifies and signs on Devnet. The service uses OrbitFlare for its RPC calls and keeps the SQLite state across restarts. Verify one wallet-signed open and close on Devnet, then confirm a timed settlement and receipt after restarting the service.

## Checks

```sh
npm test
npm run check:references
npm run build
```
