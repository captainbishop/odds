# Integrations

Venue and event adapters retain provider identifiers, source timestamps and outcome rules. Each price carries its venue and type, such as a reference mark, quote or completed fill.

## OrbitFlare Devnet RPC

Set `ODDS_DEVNET_RPC_URL` to the private OrbitFlare endpoint on the hosted position service. OrbitFlare handles position quotes, vault checks, settlement, thesis checks and the sponsored faucet. If the configured node reports that it has no transaction history, Odds looks up the public opening signature on Solana Devnet. Verify the Devnet genesis hash and deployed program before enabling the public ticket. [Vercel setup](../web/README.md#public-devnet-preview-on-vercel) · [OrbitFlare documentation](https://docs.orbitflare.com/)

## Qwen

Set `GROQ_API_KEY` on the server to use `qwen/qwen3.8-27b`. For local previews, `ODDS_GROQ_API_KEY_FILE` can point to a private file outside the repository. Without a Groq key, Odds uses the local endpoint if `ODDS_QWEN_URL` is set. [Groq model documentation](https://console.groq.com/docs/model/qwen/qwen3.8-27b)

Story questions use the headline and publisher excerpt. Replies identify when Qwen generated the answer and link to the source. For funded-protection explanations, Qwen orders verified facts by relevance and Odds displays the original facts.
