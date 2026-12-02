import { isPolyWallet } from "../../../../lib/portfolio";
import { isPolymarketReadKey } from "../../../../lib/venue-connection";

const headers = { "Cache-Control": "private, no-store" };
const json = (value: object, status = 200) => Response.json(value, { status, headers });
const safeWord = (value: unknown) => typeof value === "string" && value.length <= 160 ? value : null;

export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return json({ error: "Use this connection from Odds." }, 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Invalid connection request." }, 415);
  let value;
  try {
    const body = await request.text();
    if (body.length > 5700) return json({ error: "Invalid connection request." }, 400);
    value = JSON.parse(body);
  } catch { return json({ error: "Invalid connection request." }, 400); }
  const { signer, key } = value ?? {};
  if (typeof signer !== "string" || !isPolyWallet(signer) || !isPolymarketReadKey(key)) {
    return json({ error: "Enter a signer address and a Polymarket read-only API key." }, 400);
  }
  try {
    const response = await fetch("https://clob.polymarket.com/data/wallet-open-orders", { cache: "no-store", signal: AbortSignal.timeout(8000), redirect: "error",
      headers: { Accept: "application/json", POLY_ADDRESS: signer, POLY_READONLY_API_KEY: key } });
    if (response.status === 401 || response.status === 403) return json({ error: "Polymarket rejected this key or signer for Deposit Wallet orders." }, 401);
    if (response.status === 400) return json({ error: "Polymarket can’t resolve a single Deposit Wallet for this signer." }, 409);
    if (!response.ok) return json({ error: "Polymarket orders are temporarily unavailable." }, 502);
    const data = await response.json();
    if (!Array.isArray(data.data) || !data.data.every((row: unknown) => row && typeof row === "object")) {
      return json({ error: "Polymarket returned an unexpected order response." }, 502);
    }
    const orders = data.data.slice(0, 20).map((row: Record<string, unknown>) => ({ id: safeWord(row.id), maker: safeWord(row.maker_address),
      market: safeWord(row.market), outcome: safeWord(row.outcome), side: safeWord(row.side), size: safeWord(row.original_size), price: safeWord(row.price) }));
    return json({ orders, partial: data.data.length > orders.length || Boolean(data.next_cursor) });
  } catch { return json({ error: "Polymarket orders are temporarily unavailable." }, 502); }
}
