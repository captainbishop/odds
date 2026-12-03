import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import { checkPositionTheses } from "../web/lib/position-thesis-worker.ts";
import { thesisRegistry } from "../web/lib/thesis-registry.ts";
import { localWallet, verifiedGenesis } from "../web/lib/wallet-chain.ts";

const path = process.env.ODDS_LOCAL_SETTLEMENT_DB;
if (!localWallet || !path || !isAbsolute(path)) throw new Error("Configure the Localnet thesis worker and settlement database.");
await verifiedGenesis();
const registry = thesisRegistry(path);
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });
console.log("Odds thesis worker ready on Localnet.");
try {
  while (!stopping) {
    try { await checkPositionTheses(registry); }
    catch { console.log("Odds thesis worker is waiting for Localnet."); }
    if (!stopping) await setTimeout(5_000);
  }
} finally {
  registry.close();
}
