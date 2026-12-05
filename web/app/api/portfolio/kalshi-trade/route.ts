import { portfolioCursor } from "../../../../lib/portfolio.ts";
import { createHash } from "node:crypto";
import { isKalshiKeyId, kalshiBalancePath, kalshiMarketPath, kalshiOrderListPath, kalshiOrderPath, kalshiOrigin } from "../../../../lib/venue-connection.ts";
import { kalshiOrderBody, kalshiPriceAllowed, kalshiTicker, venueOrderId, venueOrderInput, venueQuantity } from "../../../../lib/venue-orders.ts";

const headers = { "Cache-Control": "private, no-store" };
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers });
const error = (error: string, status: number, uncertain = false) => reply({ error, uncertain }, status);
const version = (market: { rules_primary?: string; rules_secondary?: string }) =>
  createHash("sha256").update([market.rules_primary, market.rules_secondary].filter(Boolean).join("\n\n")).digest("hex");

async function marketAt(origin: string, ticker: string) {
  const response = await fetch(origin + kalshiMarketPath + ticker, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error();
  const { market } = await response.json();
  if (market?.ticker !== ticker || typeof market.title !== "string") return null;
  return market;
}

export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return error("Open this ticket in Odds.", 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return error("Invalid order request.", 415);
  let value;
  try {
    const body = await request.text();
    if (body.length > 6400) return error("Invalid order request.", 400);
    value = JSON.parse(body);
  } catch { return error("Invalid order request.", 400); }

  const { operation, network, ticker, id, signature, timestamp, input, clientId, orderId, cursor, title, rulesVersion } = value ?? {};
  if ((network !== "demo" && network !== "live") || ticker !== undefined && !kalshiTicker(ticker)) return error("Choose a Kalshi market and account.", 400);
  const origin = kalshiOrigin(network);
  if (operation === "market" && kalshiTicker(ticker)) {
    try {
      const market = await marketAt(origin, ticker);
      if (!market) return error("This market is unavailable in the selected Kalshi account.", 404);
      if (market.status !== "active") return error("This market is closed for Kalshi orders.", 409);
      return reply({ title: market.title, rulesVersion: version(market), ranges: market.price_ranges });
    } catch { return error("Kalshi market data is unavailable.", 502); }
  }
  if (!isKalshiKeyId(id) || typeof signature !== "string" || !/^[A-Za-z0-9+/]{80,900}={0,2}$/.test(signature)
      || typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 25_000
      || cursor !== undefined && (typeof cursor !== "string" || !portfolioCursor(cursor))) return error("Invalid or expired Kalshi authorization.", 400);

  let path: string, method = "GET", body: string | undefined;
  const query = new URLSearchParams({ subaccount: "0" });
  if (operation === "balance") {
    path = kalshiBalancePath;
    query.set("exchange_index", "0");
  } else if (operation === "orders") {
    path = kalshiOrderListPath;
    query.set("limit", "20");
    query.set("exchange_index", "0");
    if (ticker) query.set("ticker", ticker);
    if (cursor) query.set("cursor", cursor);
  } else if (operation === "place" && kalshiTicker(ticker) && venueOrderInput(input)
      && (input.timeInForce !== "fill_or_kill" || network === "live")
      && typeof clientId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(clientId)
      && typeof title === "string" && typeof rulesVersion === "string" && /^[a-f0-9]{64}$/.test(rulesVersion)) {
    path = kalshiOrderPath;
    method = "POST";
    const payload = kalshiOrderBody(ticker, clientId, input);
    try {
      const market = await marketAt(origin, ticker);
      if (!market || market.status !== "active" || market.title !== title || version(market) !== rulesVersion) {
        return error("The Kalshi contract changed. Review the market again.", 409);
      }
      if (!kalshiPriceAllowed(market.price_ranges, Math.round(Number(payload.price) * 10_000))) {
        return error("This limit does not match the Kalshi market’s tick size.", 422);
      }
    } catch { return error("Kalshi market data is unavailable.", 502); }
    body = JSON.stringify({ ...payload, subaccount: 0, exchange_index: 0 });
  } else if (operation === "cancel" && venueOrderId("Kalshi", orderId)) {
    path = kalshiOrderPath + "/" + orderId;
    method = "DELETE";
    query.set("exchange_index", "0");
    if (ticker) query.set("market_ticker", ticker);
  } else return error("Invalid Kalshi order request.", 400);

  const url = new URL(path, origin);
  if (method !== "POST") url.search = query.toString();
  const mutation = method !== "GET";
  try {
    const response = await fetch(url, { method, body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8_000), headers: {
      Accept: "application/json", ...(body && { "Content-Type": "application/json" }),
      "KALSHI-ACCESS-KEY": id, "KALSHI-ACCESS-SIGNATURE": signature, "KALSHI-ACCESS-TIMESTAMP": timestamp,
    } });
    if (response.status === 401) return error("Kalshi rejected this key. Check the account, network and permissions.", 401);
    if (response.status === 403) return error("Kalshi denied this request for the account or region.", 403);
    if (!response.ok) {
      if (response.status >= 500) return error("Kalshi did not confirm the request. Check orders and fills before trying again.", 502, mutation);
      if (response.status === 409 && mutation) return error("Check Kalshi orders and fills for the previous request.", 409, true);
      return error(operation === "cancel" ? "Kalshi couldn’t cancel this order. Refresh to check for fills."
        : mutation ? "Kalshi rejected the order. Check the limit, balance and holdings." : "Kalshi account data is unavailable.", 422);
    }
    const data = await response.json();
    if (operation === "balance") {
      const balance = venueQuantity(data.balance_dollars);
      return balance === null ? error("Kalshi did not return a balance.", 502) : reply({ balance });
    }
    return reply(data);
  } catch { return error("Kalshi did not confirm the request. Check orders and fills before trying again.", 502, mutation); }
}
