import { localPositionConfig } from "../../../lib/local-position-config";
import { entryRegistry, entryWatchInput } from "../../../lib/scenario-entry";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const config = localPositionConfig();
  const host = request.headers.get("host");
  if (!config?.scenarios || !config.settlementDb || !host || !/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(host)) return new Response(null, { status: 404 });
  const origin = request.headers.get("origin");
  if (origin && origin !== "http://" + host.toLowerCase()) return new Response(null, { status: 403 });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > 1024) return new Response(null, { status: 413 });
  let input: { token?: unknown; action?: unknown; watch?: unknown } | null;
  try {
    const body = await request.text();
    input = body.length <= 1024 ? JSON.parse(body) : null;
  } catch { input = null; }
  const { token, action } = input ?? {};
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 400 });
  const watch = action === "save" ? entryWatchInput(input?.watch) : null;
  if ((action === "save" && !watch) || !["save", "read", "stop"].includes(String(action))) {
    return Response.json({ error: "Enter a size and a price limit. The watch must end by the June cutoff." }, { status: 400, headers });
  }
  try {
    const registry = entryRegistry(config.settlementDb);
    try {
      if (action === "stop") registry.stop(token);
      return Response.json({ watch: watch ? registry.save(token, watch) : registry.read(token) }, { headers });
    } finally { registry.close(); }
  } catch {
    return Response.json({ error: "Entry watch is temporarily unavailable." }, { status: 503, headers });
  }
}
