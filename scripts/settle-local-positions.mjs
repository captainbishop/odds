import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import { localPositionConfig, readPositionOracles } from "../web/lib/local-position-config.ts";
import { settleLocalPositions } from "../web/lib/position-settlement.ts";
import { settlementRegistry } from "../web/lib/settlement-registry.ts";
import { thesisRegistry } from "../web/lib/thesis-registry.ts";
import { walletScope } from "../web/lib/wallet-chain.ts";
import { verifiedServerGenesis as verifiedGenesis } from "../web/lib/server-wallet-chain.ts";

const config = localPositionConfig();
if (!config?.settlementDb || !isAbsolute(config.settlementDb)) {
  throw new Error("Set the test position program, signer file, and an absolute path for ODDS_LOCAL_SETTLEMENT_DB.");
}
const [oracles, genesis] = await Promise.all([readPositionOracles(config.signers), verifiedGenesis()]);
const registry = settlementRegistry(config.settlementDb);
const theses = config.thesisExits ? thesisRegistry(config.settlementDb) : undefined;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });
const log = event => console.log(JSON.stringify(event));
log({ status: "ready", network: walletScope, program: config.program, genesis, oracles: oracles.map(({ address }) => address) });
try {
  while (!stopping) {
    try { await settleLocalPositions(registry, config, oracles, log, theses); }
    catch { log({ status: "waiting-for-solana" }); }
    if (!stopping) await setTimeout(2_500);
  }
} finally {
  theses?.close();
  registry.close();
}
