import { kalshiPortfolioPage } from "../../../../lib/portfolio-data";
import { portfolioCursor } from "../../../../lib/portfolio";
import { isKalshiKeyId, isKalshiKeyView, kalshiKeyPaths, kalshiKeyScope } from "../../../../lib/venue-connection";

const headers = { "Cache-Control": "private, no-store" };
const error = (message: string, status: number) => Response.json({ error: message }, { status, headers });

export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return error("Use this connection from Odds.", 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return error("Invalid connection request.", 415);
  let value;
  try {
    const body = await request.text();
    if (body.length > 7200) return error("Invalid connection request.", 400);
    value = JSON.parse(body);
  } catch { return error("Invalid connection request.", 400); }
  const { id, network, signature, timestamp, view, cursor = null } = value ?? {};
  if (!isKalshiKeyId(id) || !isKalshiKeyView(view) || (network !== "live" && network !== "demo") ||
      typeof signature !== "string" || !/^[A-Za-z0-9+/]{80,510}={0,2}$/.test(signature) ||
      typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 25_000 ||
      (cursor !== null && (typeof cursor !== "string" || !portfolioCursor(cursor)))) return error("Invalid or expired Kalshi request.", 400);

  const origin = network === "demo" ? "https://external-api.demo.kalshi.co" : "https://external-api.kalshi.com";
  const url = new URL(kalshiKeyPaths[view], origin);
  if (view !== "verify") {
    url.searchParams.set("limit", "20");
    if (cursor) url.searchParams.set("cursor", cursor);
  }
  try {
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000), headers: {
      Accept: "application/json", "KALSHI-ACCESS-KEY": id, "KALSHI-ACCESS-SIGNATURE": signature, "KALSHI-ACCESS-TIMESTAMP": timestamp,
    } });
    if (response.status === 401 || response.status === 403) return error("Kalshi rejected this key. Check the account, network, and permissions.", 401);
    if (!response.ok) return error("Kalshi account data is temporarily unavailable.", 502);
    const data = await response.json();
    if (view !== "verify") return Response.json(kalshiPortfolioPage(data, view), { headers });
    const selected = Array.isArray(data.api_keys) && data.api_keys.find((item: { api_key_id?: string }) => item?.api_key_id === id);
    const scope = kalshiKeyScope(selected?.scopes);
    if (!scope) return error("Use a dedicated Kalshi key with read, or read and write::trade permissions.", 422);
    return Response.json(scope, { headers });
  } catch { return error("Kalshi account data is temporarily unavailable.", 502); }
}
