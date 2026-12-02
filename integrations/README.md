# Integrations

Venue and event adapters retain provider identifiers, source timestamps and outcome rules. Each price carries its venue and type, such as a reference mark, quote or completed fill.

## OrbitFlare Devnet RPC

Switch to the OrbitFlare Devnet endpoint when the protected position program is deployed to Devnet. Keep the licensed endpoint in server configuration. Verify the Devnet genesis hash and the deployed program, then run one wallet-signed opening and check the vault and settlement receipt through the configured endpoint. [OrbitFlare documentation](https://docs.orbitflare.com/)

## Qwen evidence trial

Set `ODDS_QWEN_URL` to the server’s OpenAI-compatible chat completions endpoint. The default checkpoint label is `Qwen3-4B-Instruct-2507`. Set `ODDS_QWEN_MODEL` if the runtime uses an alias. `ODDS_QWEN_API_KEY` is optional and stays on the server.

Private headline and funded-protection explanations send a question category and verified public facts. Qwen orders those facts by ID. Odds renders the original evidence text and keeps trading decisions, account data and signing in the existing flows. The same evidence is available during model outages. [Qwen model card](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507)
