import { createHash } from "node:crypto";
import { readPositionMarket } from "./scenario-market.ts";
import { checkScenarioDate, gtaScenario, scenarioThesis } from "./scenario.ts";
import { scenarioReleaseEvidence } from "./scenario-evidence.ts";
import { readNews, readScenarioNews } from "./news.ts";
import { assessPositionThesis } from "./position-thesis-agent.ts";
import { positionPhase } from "./position-protocol.ts";
import { verifyPositionVault } from "./position-vault.ts";
import type { ThesisRegistry } from "./thesis-registry.ts";
import { rpcOptions } from "./wallet-chain.ts";
import { serverWalletRpc as rpc, verifiedServerGenesis as verifiedGenesis } from "./server-wallet-chain.ts";

const commitment = "confirmed" as const;
const unavailable = { state: "unavailable" as const, alert: null, fingerprint: null };
const ended = { state: "ended" as const, alert: null, fingerprint: null };

export async function checkPositionTheses(registry: ThesisRegistry) {
  const now = Date.now();
  const genesis = await verifiedGenesis();
  registry.prune(now - 24 * 60 * 60_000);
  const watches = registry.due(genesis, now - 15_000);
  if (!watches.length) return;
  const accounts = await rpc.getMultipleAccounts(watches.map(({ position }) => position.vault), {
    commitment, encoding: "base64",
  }).send(rpcOptions());
  const chainTime = await rpc.getBlockTime(accounts.context.slot).send(rpcOptions());
  if (chainTime === null) throw new Error("The position clock is unavailable.");
  let scenarioNews: ReturnType<typeof readScenarioNews> | undefined;
  let news: ReturnType<typeof readNews> | undefined;

  await Promise.all(watches.map(async (watch, index) => {
    const { terms } = watch.position;
    const account = accounts.value[index];
    try {
      if (watch.state === "awaiting-open" && !account && now - watch.startedAt < 90_000) {
        registry.record(watch, now, null);
        return;
      }
      if (positionPhase(terms.expires, Number(chainTime)) !== "active" || !account || (await verifyPositionVault(terms, account)).state !== "open") {
        registry.record(watch, now, ended);
        return;
      }
      if (watch.state === "awaiting-open") {
        registry.activate(watch, now);
        return;
      }
      const [detail, sources] = await Promise.all([
        readPositionMarket(terms.venue, terms.id),
        terms.id === gtaScenario.id ? (scenarioNews ??= readScenarioNews()) : (news ??= readNews()),
      ]);
      if (!detail?.rules || detail.marketClosed || detail.market.venue !== terms.venue || detail.market.id !== terms.id ||
          detail.market.outcome !== terms.outcome || createHash("sha256").update(detail.rules).digest("hex") !== terms.rulesVersion) {
        registry.record(watch, now, unavailable);
        return;
      }
      if ("items" in sources) {
        if (watch.thesis !== scenarioThesis) { registry.record(watch, now, unavailable); return; }
        const evidence = sources.state === "current" ? await scenarioReleaseEvidence(sources.items, watch.startedAt) : "unavailable";
        if (evidence === "unavailable") { registry.record(watch, now, unavailable); return; }
        const outcome = evidence && checkScenarioDate(evidence.date, "public");
        const alert = evidence && outcome === "outside" ? {
          ...evidence, rule: detail.rules.split("\n\n")[0],
          reason: "The announced public release is outside April through June 2027.",
        } : null;
        registry.record(watch, now, { state: "watching", fingerprint: null, alert, clearAlert: !alert });
        return;
      }
      registry.record(watch, now, await assessPositionThesis(watch, detail, sources));
    } catch {
      registry.record(watch, now, unavailable);
    }
  }));
}
