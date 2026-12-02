import { isPolyWallet, portfolioCursor } from "./portfolio.ts";
import type { PortfolioPage, PortfolioRow, PortfolioView } from "./portfolio";

type RecordData = Record<string, unknown>;
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const decimal = (value: unknown) => (typeof value === "string" || typeof value === "number") &&
  /^-?\d+(?:\.\d+)?$/.test(String(value)) && Number.isFinite(Number(value)) ? String(value) : null;
function iso(value: unknown) {
  const date = typeof value === "number" && value > 0 ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(date) && !Number.isNaN(new Date(date).valueOf()) ? new Date(date).toISOString() : null;
}

function rows(value: unknown): RecordData[] {
  if (!Array.isArray(value) || value.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error("The venue returned an unexpected portfolio response.");
  }
  return value;
}

function page(items: PortfolioRow[], cursor: unknown, partial: boolean): PortfolioPage {
  return { rows: items, cursor: typeof cursor === "string" && portfolioCursor(cursor) ? cursor : null,
    partial, receivedAt: new Date().toISOString() };
}

function polyRow(raw: RecordData, view: PortfolioView, wallet: string): PortfolioRow {
  const owner = text(raw.proxy_wallet);
  const id = text(raw.condition_id);
  const marketId = id && /^0x[0-9a-f]{64}$/i.test(id) ? id : null;
  const title = text(raw.title) ?? text(raw.event_title);
  const token = text(raw.token_id);
  if (!owner || owner.toLowerCase() !== wallet.toLowerCase() || (view !== "activity" && (!marketId || !token || !title))) {
    throw new Error("Polymarket returned activity for an unexpected wallet or contract.");
  }
  const kind = text(raw.type)?.toLowerCase().replaceAll("_", " ");
  const side = text(raw.side)?.toLowerCase();
  const at = iso(view === "activity" ? raw.timestamp : raw.last_event_at);
  return {
    key: view === "activity" ? JSON.stringify([raw.transaction_hash, raw.type, token, side, at, raw.size, raw.price]) : token!,
    venue: "Polymarket", marketId, title: title ?? "Wallet activity", outcome: text(raw.outcome), at,
    label: view === "activity" ? (kind === "trade" && (side === "buy" || side === "sell") ? side : kind ?? "Activity")
      : view === "closed" ? "Closed" : "Open",
    quantity: decimal(view === "activity" ? raw.size : view === "closed" ? raw.total_size : raw.current_size),
    amount: decimal(view === "activity" ? raw.usdc_size : view === "closed" ? raw.realized_pnl : raw.current_value),
    amountLabel: view === "activity" ? "Value" : view === "closed" ? "Realized P&L" : "Current value",
    currency: "USDC",
  };
}

export async function readPolyPortfolio(wallet: string, view: PortfolioView, cursor: string | null) {
  if (!isPolyWallet(wallet)) throw new Error("Invalid Polymarket wallet.");
  const route = view === "activity" ? "activity" : "positions";
  const params = new URLSearchParams({ user: wallet.toLowerCase(), limit: "20" });
  if (view !== "activity") params.set("status", view === "closed" ? "CLOSED" : "OPEN");
  if (cursor) params.set("cursor", cursor);
  const response = await fetch("https://data-api.polymarket.com/v2/" + route + "?" + params, {
    cache: "no-store", signal: AbortSignal.timeout(7000), headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Polymarket portfolio is temporarily unavailable.");
  const payload = await response.json();
  return page(rows(payload.data).map((row) => polyRow(row, view, wallet)), payload.pagination?.next_cursor,
    Boolean(payload.pagination?.has_more && !payload.pagination?.next_cursor));
}

export function kalshiPortfolioPage(value: unknown, view: PortfolioView): PortfolioPage {
  if (!value || typeof value !== "object") throw new Error("Unexpected Kalshi portfolio response.");
  const data = value as RecordData;
  const set = view === "positions" ? rows(data.market_positions) : view === "closed" ? rows(data.settlements) : rows(data.fills);
  const normalized = set.flatMap((raw): PortfolioRow[] => {
    const marketId = text(raw.market_ticker) ?? text(raw.ticker);
    if (!marketId || !/^[a-z0-9.-]{1,160}$/i.test(marketId)) throw new Error("Kalshi returned an invalid market identifier.");
    const position = decimal(raw.position_fp);
    if (view === "positions" && position !== null && Number(position) === 0) return [];
    const quantity = view === "positions" && position !== null ? position.replace(/^-/, "") : decimal(raw.count_fp);
    const outcome = view === "positions" && position !== null ? (Number(position) < 0 ? "No" : "Yes")
      : text(raw.outcome_side) ?? text(raw.purchased_side) ?? text(raw.side) ?? text(raw.market_result);
    const at = iso(view === "closed" ? raw.settled_time : raw.created_time ?? raw.last_updated_ts);
    const revenue = decimal(raw.revenue);
    return [{ key: text(raw.fill_id) ?? JSON.stringify([marketId, raw.subaccount_number, at, outcome]),
      venue: "Kalshi", marketId, title: text(raw.market_title) ?? text(raw.title) ?? marketId, at,
      outcome, label: view === "closed" ? "Settled" : view === "activity" ? "Fill" : "Unsettled",
      quantity, amount: view === "positions" ? decimal(raw.market_exposure_dollars)
        : view === "closed" && revenue !== null ? (Number(revenue) / 100).toFixed(2) : decimal(raw.fee_cost),
      amountLabel: view === "positions" ? "Venue exposure" : view === "closed" ? "Payout" : "Fee", currency: "USD" }];
  });
  return page(normalized, data.next_cursor ?? data.cursor, data.truncated === true || data.partial === true);
}
