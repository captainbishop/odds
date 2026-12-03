import { forwardPositionRequest, positionAccess } from "../../../lib/position-access";
import { localPositionConfig } from "../../../lib/local-position-config";
import { entryRegistry, entryWatchInput } from "../../../lib/scenario-entry";
import { gtaScenario, scenarioIdentity } from "../../../lib/scenario";
import { scenarioDetail } from "../../../lib/scenario-market";
import { createHash } from "node:crypto";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const forwarded = await forwardPositionRequest(request, "/api/scenario-entry", 1024);
  if (forwarded) return forwarded;
  const access = positionAccess(request);
  if (access) return new Response(null, { status: access });
  const config = localPositionConfig();
  if (!config?.scenarios || !config.settlementDb) return new Response(null, { status: 404 });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > 1024) return new Response(null, { status: 413 });
  let input: { token?: unknown; action?: unknown; watch?: unknown; marketId?: unknown; rulesVersion?: unknown } | null;
  try {
    const body = await request.text();
    input = body.length <= 1024 ? JSON.parse(body) : null;
  } catch { input = null; }
  const { token, action } = input ?? {};
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 400 });
  const marketId = input?.marketId ?? gtaScenario.id;
  const rulesVersion = input?.rulesVersion ?? null;
  const identity = typeof marketId === "string" ? scenarioIdentity(marketId) : null;
  const watch = action === "save" && identity ? entryWatchInput(input?.watch, identity.cutoff) : null;
  if ((action === "save" && !watch) || !["save", "read", "stop"].includes(String(action))) {
    return Response.json({ error: "Enter a size and a price limit. The watch must end by the window cutoff." }, { status: 400, headers });
  }
  try {
    if (watch && typeof marketId === "string") {
      const detail = await scenarioDetail(marketId);
      if (!detail || detail.marketClosed || (rulesVersion === null ? marketId !== gtaScenario.id :
        typeof rulesVersion !== "string" || createHash("sha256").update(detail.rules).digest("hex") !== rulesVersion)) {
        return Response.json({ error: "Refresh the window before saving an entry watch." }, { status: 409, headers });
      }
    }
    const registry = entryRegistry(config.settlementDb);
    try {
      if (action === "stop") registry.stop(token);
      return Response.json({ watch: watch && typeof marketId === "string" ? registry.save(token, watch, marketId,
        typeof rulesVersion === "string" ? rulesVersion : null) : registry.read(token) }, { headers });
    } finally { registry.close(); }
  } catch {
    return Response.json({ error: "Entry watch is temporarily unavailable." }, { status: 503, headers });
  }
}
