import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import { checkPositionTheses } from "../web/lib/position-thesis-worker.ts";
import { checkScenarioEntries, entryRegistry } from "../web/lib/scenario-entry.ts";
import { thesisRegistry } from "../web/lib/thesis-registry.ts";
import { walletNetwork } from "../web/lib/wallet-chain.ts";
import { positionProgram, positionScenariosEnabled } from "../web/lib/position-network.ts";
import { verifiedServerGenesis as verifiedGenesis } from "../web/lib/server-wallet-chain.ts";

const path = process.env.ODDS_LOCAL_SETTLEMENT_DB;
if (!positionProgram || !path || !isAbsolute(path)) throw new Error("Configure the test position thesis worker and settlement database.");
await verifiedGenesis();
const registry = thesisRegistry(path);
const entries = positionScenariosEnabled ? entryRegistry(path) : undefined;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });
console.log("Odds thesis worker ready on " + walletNetwork + ".");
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
