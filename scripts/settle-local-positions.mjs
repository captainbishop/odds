import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import { localPositionConfig, readPositionSigners } from "../web/lib/local-position-config.ts";
import { settleLocalPositions } from "../web/lib/position-settlement.ts";
import { settlementRegistry } from "../web/lib/settlement-registry.ts";
import { verifiedGenesis } from "../web/lib/wallet-chain.ts";

const config = localPositionConfig();
if (!config?.settlementDb || !isAbsolute(config.settlementDb)) {
  throw new Error("Set the Localnet program, signer file, and an absolute path for ODDS_LOCAL_SETTLEMENT_DB.");
}
const [[oracle], genesis] = await Promise.all([readPositionSigners(config.signers, ["oracle"]), verifiedGenesis()]);
const registry = settlementRegistry(config.settlementDb);
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });
const log = event => console.log(JSON.stringify(event));
log({ status: "ready", network: "localnet", program: config.program, genesis, oracle: oracle.address });
try {
  while (!stopping) {
    try { await settleLocalPositions(registry, config.program, oracle, log); }
    catch { log({ status: "waiting-for-localnet" }); }
    if (!stopping) await setTimeout(2_500);
  }
} finally {
  registry.close();
}
