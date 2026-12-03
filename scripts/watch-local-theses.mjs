import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import { checkPositionTheses } from "../web/lib/position-thesis-worker.ts";
import { checkScenarioEntries, entryRegistry } from "../web/lib/scenario-entry.ts";
import { thesisRegistry } from "../web/lib/thesis-registry.ts";
import { localWallet, verifiedGenesis } from "../web/lib/wallet-chain.ts";

const path = process.env.ODDS_LOCAL_SETTLEMENT_DB;
if (!localWallet || !path || !isAbsolute(path)) throw new Error("Configure the Localnet thesis worker and settlement database.");
await verifiedGenesis();
const registry = thesisRegistry(path);
const entries = process.env.NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS === "1" ? entryRegistry(path) : undefined;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });
console.log("Odds thesis worker ready on Localnet.");
try {
  while (!stopping) {
    const checks = await Promise.allSettled([checkPositionTheses(registry), entries && checkScenarioEntries(entries)]);
    if (checks.some(check => check.status === "rejected")) console.log("Odds could not complete a watch check.");
    if (!stopping) await setTimeout(5_000);
  }
} finally {
  entries?.close();
  registry.close();
}
