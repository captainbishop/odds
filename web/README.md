# Odds web app

Odds is a browser-based prediction trading desk. The Agent matches stories to contracts, answers questions about the rules and prepares orders for review. Traders can watch the thesis behind an open position and grant a revocable exit approval when they sign it.

## Run locally

Use Node.js 22.18 or newer. Run these commands from the repository root.

```sh
cd web
npm ci
npm run dev
```

Open the [local Odds app](http://localhost:3000). Home checks for new trader posts and headlines in the background. Tap the new-posts pill to bring them into view. Market detail and the trade ticket refresh separately.

## Try it

- **Home.** Follow traders and publishers, reply `@Odds is there a market for this?` under a headline, or write a post or forecast. Select **Bet** in the composer to open a trade ticket. Share the fill from your confirmed position receipt.
- **Markets.** Browse open events from Kalshi and Polymarket. Open a market for outcome charts, reference depth, the ticket and related headlines. Select a headline to read it in Odds. Bookmark a contract to find it under **Watching**.
- **Agent.** Tag `@Odds` under a story for analysis of the publisher’s report, or open **Agent** for private chat. Use a market result in chat to ask how it resolves or to draft a position.

Choose **Long** or **Short** and enter a margin budget in test SOL. **Market** uses a fresh quote from visible venue depth. With resting orders enabled, **Limit** locks enough test SOL for the worst price you signed and opens one Odds position when live depth covers your full size at that price or better. Review the wallet debit and expiry before signing. Cancel from the market ticket or Portfolio while the order is resting. If it expires, the worker returns the locked SOL. Deployments without the resting worker use a bounded quote the trader signs when the book fits.

The market ticket exposes 1×–3× isolated leverage. At 2× or 3×, the position’s funded reserve counts toward maintenance. Follow the open position on its market page or in **Portfolio → Positions**. Review the liquidation mark, configure take profit or stop loss, or sign a manual close. The closed receipt separates realized P&L, protection paid, fees and rent. [Position walkthrough](../docs/x-interface.md#agent-protected-positions)

**Ask Odds** uses the side, amount and limit you set to explain depth, slippage or exits. A connected venue ticket accepts USD on Kalshi or pUSD on Polymarket.

Odds tries Qwen first before looking up evidence or preparing a review. Private follow-ups include recent turns from the same conversation. Set `GROQ_API_KEY` on the server or point `ODDS_GROQ_API_KEY_FILE` to a private file outside the repository. Odds calls Groq’s `qwen/qwen3.8-27b`. For local development, set `ODDS_QWEN_URL` and `ODDS_QWEN_MODEL` to use a local Qwen service.

Set `GROQ_BACKUP_API_KEY` to use a separate Groq key when the active one hits its quota. Set the optional server-side `GEMINI_API_KEY` in Vercel for Agent chat and in Railway for background thesis checks. For a local run, use `web/.env.local`. Gemini 3.5 Flash-Lite can take over the same turn if Qwen still cannot answer. Both models use the same evidence checks. Private chat and public threads show a retry time when a provider reports one and the reply cannot be completed. [Gemini API key setup](https://ai.google.dev/gemini-api/docs/api-key)

## In-app wallet

Open **Wallet** from the navigation to send or receive test SOL and check confirmed activity. The transfer review shows the recipient, amount and estimated fee before you sign. Tap **+** next to the balance to request starter SOL. The sponsored faucet icon disappears when Odds finds the wallet’s grant receipt.

Email and Google sign-in create a Privy Solana wallet and restore it on repeat sign-ins. You can also use the wallet you signed in with or linked in **Accounts**. Approve trades and transfers on Devnet. The sponsored faucet sends 0.05 test SOL to an address that has yet to claim. The official faucet is available when the sponsor faucet is disabled. The optional demo wallet keeps its signing key in this browser. Clearing site data removes access to the demo wallet.

## Odds profiles

Browse markets, news and public trader profiles without an account. Posting, following, copying a fill or placing a trade opens sign-in over the current page. Sign in with email, Google, a passkey, Solflare or a compatible Solana wallet. New profiles choose a public handle. Returning sign-ins restore the existing profile through its linked credentials. Use **Accounts** to edit your handle, link a wallet or connect a venue. Use the camera on **Profile** to set a public photo. The composer accepts one photo or a video up to 3 MB and 30 seconds.

The **Followers** and **Following** counts open their respective lists. A notification avatar opens the trader’s profile. Its text opens the associated conversation or follow. [Account service and profile lists](../docs/architecture.md#profile-connections)

For Privy sign-in, enable Email and Google for the Odds app in Privy, allow the Odds origin and set `PRIVY_APP_ID` on the web app and account service. The service verifies tokens using the app’s public signing keys from Privy. Set `PRIVY_VERIFICATION_KEY` only for a deployment that pins a specific public key.

The Railway launcher stores profiles, linked credentials, public media and account activity in `accounts.sqlite` beside the settlement database on its persistent volume. Photos are resized and served as WebP. FFmpeg converts MP4, MOV and WebM video uploads to MP4 and extracts a preview image. Install FFmpeg and FFprobe on your PATH to upload video or run the video upload test locally. Passkeys are bound to the public Odds hostname. For a local account service, set `ODDS_ACCOUNT_DB` to an absolute SQLite path outside the repo and `ODDS_ACCOUNT_ORIGIN` to the app’s exact localhost origin, such as `http://localhost:3000`.

Set `ODDS_FAUCET_KEYPAIR_FILE` to an external Solana keypair file for a dedicated, funded test wallet. On Devnet, set `ODDS_FAUCET_ORIGIN` to the app’s exact HTTPS origin, or its HTTP loopback origin for local development. `ODDS_DEVNET_RPC_URL` optionally supplies the server’s Devnet RPC, including OrbitFlare. The faucet grants 0.05 test SOL once per wallet at that sponsor address. Earlier grants count toward this limit. The public sponsor pays for grants and their network fees. The trader’s wallet pays for its trades.

For a local run, start a Solana test validator at `127.0.0.1:8896` using `solana-test-validator --bind-address 127.0.0.1 --rpc-port 8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` before starting or building the web app, then request test SOL from **Receive**. Localnet and Devnet wallets are stored separately.

## Automatic Localnet settlement

Run the [Localnet position setup](../docs/x-interface.md#protected-positions-on-localnet). Set `ODDS_LOCAL_SETTLEMENT_DB` to the same absolute SQLite path for the web app and worker. Use an existing directory outside the checkout, and fund the configured oracle with test SOL for transaction fees.

Run `npm run settle:local` from `web` alongside the app. Set `ODDS_EVENT_PERPS=1` to test event positions with a compatible program. The worker monitors registered positions for armed take-profit and stop-loss levels, liquidation and final venue payouts. Older timed vaults keep their original settlement and refund rules.

Set `NEXT_PUBLIC_ODDS_LOCAL_TPSL=1` for the app and worker once the configured Position program supports TP/SL. When deploying to a new address on the same ledger, set `NEXT_PUBLIC_ODDS_LOCAL_LEGACY_POSITION_PROGRAM` to keep manual and automatic exits available for positions on the earlier program.

Run `npm run watch:local` alongside the web app to enable thesis checks while Localnet positions are open, including when the browser is closed. The watcher uses the same SQLite path and tries Qwen first. An alert is actionable for up to one minute after a qualifying assessment. Unchanged scans do not renew its eligibility, and a newer assessment can clear it. The browser retains the key that can open or edit that watch.

Set `NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=1` for the web app and settlement worker after upgrading the Localnet Position program to support thesis approvals. Run both workers so Odds can evaluate reporting and submit eligible exits. Each opening signature fixes the market, position and thesis it authorizes.

Set `NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=1` after deploying scenario support. Run both Localnet workers for entry watches, delegated exits and automatic settlement of the two finalized source markets.

For resting orders, deploy the program that supports limit escrow and set `NEXT_PUBLIC_ODDS_RESTING_LIMITS=1`. Run `node --env-file-if-exists=.env.local ../scripts/watch-resting-limits.mjs` from `web/` with the same program, signer file and settlement database used by the app.

## Public Devnet preview on Vercel

The hackathon's Odds Position program is deployed on Devnet at `CYCBVrs2bqmkUVdf3txkqLAVNmXJ1tPMa13F7KimtySH`. Use three distinct, funded Devnet test accounts for the maker, protector and oracle. Keep their signing keys on the position service. The faucet uses a separate sponsor key. [Devnet program](https://explorer.solana.com/address/CYCBVrs2bqmkUVdf3txkqLAVNmXJ1tPMa13F7KimtySH?cluster=devnet)

The private position signer configuration accepts an optional `settlementOracles` list of up to four additional Solana keypair byte arrays. The primary `oracle` signs openings. Quotes and the keeper select the active signer recorded on each existing vault. Fund each settlement oracle for transaction fees and coordinate rotation before removing a key still in use. [Oracle recovery](../scripts/README.md#replace-an-event-positions-oracle)

1. Deploy the repository root as a Docker service on Railway. Attach one persistent volume at `/data`, set `RAILWAY_RUN_UID=0`, and keep Serverless disabled. Startup creates `/data/odds` for SQLite and switches to the unprivileged Node user before launching the API and workers. The [Railway configuration](../railway.toml) checks `/healthz` on deploy and uses one replica.
2. Set `NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM` to the Devnet address above. Set `ODDS_POSITION_SIGNERS_JSON` to the private signer JSON. To enable the faucet, set `ODDS_FAUCET_KEYPAIR_JSON` to the sponsor JSON and `ODDS_FAUCET_ORIGIN` to the public Vercel HTTPS origin. The launcher writes the JSON to private temporary files outside the persistent volume. Other Docker hosts can mount the files directly and use `ODDS_LOCAL_POSITION_SIGNERS_FILE`, `ODDS_FAUCET_KEYPAIR_FILE` and an absolute `ODDS_LOCAL_SETTLEMENT_DB` path on a writable disk.
3. On Railway, set `ODDS_DEVNET_RPC_URL` to the private OrbitFlare Devnet HTTPS endpoint, `ODDS_POSITION_ORIGIN` to the public Vercel HTTPS origin, and `ODDS_POSITION_SERVER_TOKEN` to a randomly generated secret of at least 32 characters. Configure the model provider for thesis analysis and generate a Railway HTTPS domain.
4. Import the GitHub repository in Vercel with `web` as its project root and Node.js 24.x. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=devnet` and the same `NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM` address. Set `NEXT_PUBLIC_ODDS_LOCAL_TPSL=1`, `NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=1` and `NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=1` to match the worker build. Use `ODDS_POSITION_SERVER_URL` for the Railway HTTPS origin. Set the same `ODDS_POSITION_ORIGIN` and `ODDS_POSITION_SERVER_TOKEN` on Vercel. Configure `GROQ_API_KEY` on Vercel for Odds Agent chat.

Vercel forwards position quotes and faucet requests to Railway. Set the private `ODDS_DEVNET_RPC_URL` on Vercel as well so position refreshes can read a batch of vaults and one confirmed timestamp directly through OrbitFlare. Close and refund reviews recheck the vault and timestamp before signing. The trader’s wallet signs on Devnet. Railway uses OrbitFlare for its RPC calls and keeps its SQLite state across restarts. Once the configured program supports event positions, set `ODDS_EVENT_PERPS=1` on the position service. New quotes then use venue settlement and the worker monitors open positions for liquidation and finalized results.

After deploying limit escrow to Devnet, set `NEXT_PUBLIC_ODDS_RESTING_LIMITS=1` on Railway, then Vercel. Verify a fill against live depth and a cancellation on the public URL. The worker submits the fill and expiry refund transactions using the configured Devnet signers.

Set `NEXT_PUBLIC_ODDS_DEVNET_EXCHANGE_PROGRAM` on Vercel after deploying the community exchange program. This enables creation, ordering, pool trading and outcome votes on the community exchange. Set `ODDS_COMMUNITY_REFUND_KEEPER=1` on Railway to submit eligible refunds for the original fixed-stake markets.

## Checks

```sh
npm test
npm run check:references
npm run build
```
