import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import { localPositionConfig, readPositionSigners } from "../web/lib/local-position-config.ts";
import { restingLimitsEnabled } from "../web/lib/position-network.ts";
import { restingLimitRegistry } from "../web/lib/resting-limit-registry.ts";
import { runRestingLimits } from "../web/lib/resting-limit-worker.ts";
import { settlementRegistry } from "../web/lib/settlement-registry.ts";
import { verifiedServerGenesis } from "../web/lib/server-wallet-chain.ts";
import { walletScope } from "../web/lib/wallet-chain.ts";

const config = localPositionConfig();
if (!restingLimitsEnabled || !config?.settlementDb || !isAbsolute(config.settlementDb)) {
  throw new Error("Enable resting limits and configure the program, signer file and absolute database path.");
}
const [signers, genesis] = await Promise.all([readPositionSigners(config.signers, ["maker", "protector", "oracle"]), verifiedServerGenesis()]);
const registry = restingLimitRegistry(config.settlementDb);
const settlements = settlementRegistry(config.settlementDb);
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });
const log = (event) => console.log(JSON.stringify(event));
log({ status: "ready", network: walletScope, program: config.program, genesis });
try {
  while (!stopping) {
    try { await runRestingLimits(registry, settlements, config.program, signers, log); }
    catch { log({ status: "waiting-for-solana" }); }
    if (!stopping) await setTimeout(2_500);
  }
} finally {
  settlements.close();
  registry.close();
}
