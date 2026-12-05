import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { setTimeout } from "node:timers/promises";
import { runCommunityRefunds } from "../web/lib/community-refunds.ts";
import { localPositionConfig, readPositionSigners } from "../web/lib/local-position-config.ts";
import { serverWalletRpc, verifiedServerGenesis } from "../web/lib/server-wallet-chain.ts";
import { walletScope } from "../web/lib/wallet-chain.ts";

const { isAddress } = createRequire(new URL("../web/package.json", import.meta.url))("@solana/kit");
const { values: { once, market } } = parseArgs({ options: { once: { type: "boolean" }, market: { type: "string" } } });
if (market !== undefined && (!once || !isAddress(market))) throw new Error("Use --once --market with a valid market address.");
const config = localPositionConfig();
if (!config) throw new Error("Configure the position signers for the community refund fee payer.");
const [[payer], genesis] = await Promise.all([readPositionSigners(config.signers, ["oracle"]), verifiedServerGenesis()]);
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => shutdown.abort());
const incomplete = new Set(["refund-fee-budget", "refund-failed", "refund-expired", "market-not-found", "waiting-for-solana"]);
const log = event => {
  console.log(JSON.stringify(event));
  if (once && incomplete.has(event.status)) process.exitCode = 1;
};
log({ status: "ready", network: walletScope, genesis, feePayer: payer.address });
let pending;
do {
  try {
    pending = await runCommunityRefunds(serverWalletRpc, payer, log, pending, market);
    if (once) {
      const until = Date.now() + 120_000;
      while (pending && !shutdown.signal.aborted && Date.now() < until) {
        await setTimeout(2_000, undefined, { signal: shutdown.signal });
        pending = await runCommunityRefunds(serverWalletRpc, payer, log, pending, market);
      }
      if (pending) { log({ status: "refund-pending", market: pending.market, signature: pending.signature }); process.exitCode = 1; }
      break;
    }
  } catch {
    if (shutdown.signal.aborted) break;
    log({ status: "waiting-for-solana" });
    if (once) { process.exitCode = 1; break; }
  }
  await setTimeout(60_000, undefined, { signal: shutdown.signal }).catch(() => {});
} while (!shutdown.signal.aborted);
