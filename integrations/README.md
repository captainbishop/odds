# Integrations

Venue and event adapters retain provider identifiers, source timestamps and outcome rules. Each price carries its venue and type, such as a reference mark, quote or completed fill.

## Kalshi and Polymarket

Odds uses both venues for discovery, outcome charts, book depth and resolution rules. An Odds position uses the selected venue as a price and outcome reference and settles on Solana Devnet. A connected-account order uses the account’s venue balance and settles there.

Polymarket connects a supported Polygon signer and uses the CLOB. Kalshi trading uses a browser-held trading key and a scoped server relay. The optional Kalshi OAuth connection reads portfolio data. On the last public check its client metadata returned HTTP 503. Funded venue order execution has yet to be verified. [Connection and order flow](../docs/x-interface.md#trading-with-a-venue-account)

## Publishers and official sources

Odds polls publisher and official feeds and renders permitted article text or excerpts in the story reader. Agent answers and thesis checks use cited source passages alongside the referenced market's rules. [News adapter](../web/lib/news.ts)

## Privy, passkeys and Solflare

Privy handles email and Google login and provisions an embedded Solana wallet. Wallet Standard connects an existing wallet such as Solflare. Passkeys authenticate the Odds profile. A linked or embedded wallet signs Solana orders. [Profile and wallet setup](../web/README.md#odds-profiles)

## OrbitFlare Devnet RPC

Set `ODDS_DEVNET_RPC_URL` to the private OrbitFlare endpoint on the hosted position service. OrbitFlare handles position quotes, vault checks, settlement, thesis checks and the sponsored faucet. If the configured node reports that it has no transaction history, Odds looks up the public opening signature on Solana Devnet. Verify the Devnet genesis hash and deployed program before enabling the public ticket. [Vercel setup](../web/README.md#public-devnet-preview-on-vercel) · [OrbitFlare documentation](https://docs.orbitflare.com/)

## Qwen

Set `GROQ_API_KEY` on the server to use `qwen/qwen3.8-27b`. For local previews, `ODDS_GROQ_API_KEY_FILE` can point to a private file outside the repository. Without a Groq key, Odds uses the local endpoint if `ODDS_QWEN_URL` is set. [Groq model documentation](https://console.groq.com/docs/model/qwen/qwen3.8-27b)

Set the optional server secret `GROQ_BACKUP_API_KEY` to a key with its own Groq organization quota. If the active key hits its quota, Odds can use the reserve for the rest of that request. Both keys share the time budget for Qwen, and a Groq outage goes straight to Gemini. [Groq rate limits](https://console.groq.com/docs/rate-limits)

Odds tries Qwen first on each new Agent request. Story answers cite the publisher, and funded-protection answers explain the rules of the funded vault. Odds checks market evidence and trade terms independently of the model.

## Gemini fallback

Set `GEMINI_API_KEY` on Vercel for Agent replies and on the Railway position service for background watches. Gemini 3.5 Flash-Lite can take over when Qwen cannot finish the reply or its chat response fails validation. If all available options fail, Odds uses the earliest reported retry time. The worker withholds a delegated exit when it has no qualifying assessment. [Gemini model documentation](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite)
