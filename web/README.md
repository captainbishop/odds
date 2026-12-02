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
- **Agent.** Ask for a market by name, or choose **Continue privately** on a reply. Use a result in chat to ask how it resolves or to draft a position. Odds uses venue search, published rules and order-book data. It can report observed price and volume changes. General news research and trade execution are outside its current scope.

Choose **Long** when you want to see what happens if the tracked outcome price rises. Choose **Short** for exposure in the other direction. Enter the number of contracts, your proposed margin and your cost reserve. The ticket uses visible depth to estimate an entry, then shows the remaining margin gap at the worst price. It pauses the estimate when rules or fresh depth are unavailable.

Posts, forecasts, bets, follows, bookmarks and chat history stay in this browser. A forecast or bet records the contract, outcome and version of the rules at the time of posting.

## In-app wallet

Open **Wallet** from the navigation to send or receive test SOL and check confirmed activity. The transfer review shows the recipient, amount and estimated fee before you sign. **Get test SOL** in the trade ticket opens Receive directly and keeps the draft open underneath.

The wallet uses Solana Devnet by default. **Request 0.01 test SOL** funds the wallet inside Odds when the sponsor faucet is configured. The wallet checks the confirmed balance while the trade draft stays open. The official faucet is available on Devnet when the sponsor faucet is disabled. The wallet signing key stays in this browser. Clearing site data removes access to the wallet. Wallet recovery and public Devnet position signing are pending.

Set `ODDS_FAUCET_KEYPAIR_FILE` to an external Solana keypair file for a dedicated, funded test wallet. On Devnet, set `ODDS_FAUCET_ORIGIN` to the app’s exact HTTPS origin, or its HTTP loopback origin for local development. `ODDS_DEVNET_RPC_URL` optionally supplies the server’s Devnet RPC, including OrbitFlare. The faucet grants 0.01 test SOL once per wallet at that sponsor address. Its spend is limited to the dedicated wallet balance.

For a local run, start a Solana test validator at `127.0.0.1:8896` using `solana-test-validator --bind-address 127.0.0.1 --rpc-port 8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` before starting or building the web app, then request test SOL from **Receive**. Localnet and Devnet wallets are stored separately.

## Checks

```sh
npm test
npm run check:references
npm run build
```
