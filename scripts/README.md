# Tooling

Run `node scripts/check-references.mjs` from the repository root before pushing. It checks local Markdown links and heading references. Review changed product descriptions against what the app can do.

## Replace an event position’s oracle

Use the script with the configured Localnet or Devnet program after installing the web dependencies. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK` and the matching position-program variable. On Devnet, use the private `ODDS_DEVNET_RPC_URL` if available. The replacement should be funded for settlement fees and available to the position service. [Signer configuration](../web/README.md#public-devnet-preview-on-vercel)

```sh
node scripts/rotate-position-oracle.mjs prepare <vault> <replacement> <intent-file>
node scripts/rotate-position-oracle.mjs review <intent-file>
node scripts/rotate-position-oracle.mjs sign <intent-file> <keypair-file> <signed-file>
node scripts/rotate-position-oracle.mjs send <fully-signed-file> --confirm <vault>
```

The trader, maker, protector and replacement each review and sign the same transaction. Pass each signed output to the next signer and keep keypairs with their owners. Use fresh files if the blockhash expires. The trader pays the network fee and any first-rotation rent top-up. The receipt remains on the same vault.
