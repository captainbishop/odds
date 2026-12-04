# Integrations

Venue and event adapters retain provider identifiers, source timestamps and outcome rules. Each price carries its venue and type, such as a reference mark, quote or completed fill.

## OrbitFlare Devnet RPC

Set `ODDS_DEVNET_RPC_URL` to the private OrbitFlare endpoint on the hosted position service. OrbitFlare handles position quotes, vault checks, settlement, thesis checks and the sponsored faucet. If the configured node reports that it has no transaction history, Odds looks up the public opening signature on Solana Devnet. Verify the Devnet genesis hash and deployed program before enabling the public ticket. [Vercel setup](../web/README.md#public-devnet-preview-on-vercel) · [OrbitFlare documentation](https://docs.orbitflare.com/)

## Qwen

Set `GROQ_API_KEY` on the server to use `qwen/qwen3.8-27b`. For local previews, `ODDS_GROQ_API_KEY_FILE` can point to a private file outside the repository. Without a Groq key, Odds uses the local endpoint if `ODDS_QWEN_URL` is set. [Groq model documentation](https://console.groq.com/docs/model/qwen/qwen3.8-27b)

Qwen reads each Agent request before Odds retrieves the relevant facts. Story answers cite the publisher, and funded-protection answers explain the rules of the funded vault. Odds checks market evidence and trade terms independently of the model.

## Gemini fallback

Set `GEMINI_API_KEY` on the web server to enable Gemini 3.5 Flash-Lite for Agent requests when an attempted Qwen call hits quota, times out or the upstream service fails. Odds labels Gemini replies and uses the same evidence and order-review checks. Automated thesis watches continue to use Qwen. [Gemini model documentation](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite)
