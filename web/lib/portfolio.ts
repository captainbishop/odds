import type { Venue } from "./types";
import { readKalshiWithKey } from "./kalshi-key-client.ts";
import { readKalshiKey } from "./wallet-store.ts";

export const portfolioViews = ["positions", "closed", "activity"] as const;
export type PortfolioView = typeof portfolioViews[number];

export type PortfolioRow = {
  key: string;
  venue: Venue;
  marketId: string | null;
  title: string;
  outcome: string | null;
  label: string;
  quantity: string | null;
  amount: string | null;
  amountLabel: string;
  currency: "USD" | "USDC";
  at: string | null;
};

export type PortfolioPage = { rows: PortfolioRow[]; cursor: string | null; partial: boolean; receivedAt: string };

export function isPortfolioView(value: string | null): value is PortfolioView {
  return portfolioViews.some((view) => view === value);
}

export function isPolyWallet(value: string | null): value is string {
  return typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value);
}

export function portfolioCursor(value: string | null) {
  return value === null || /^[a-zA-Z0-9_+=./-]{1,4096}$/.test(value);
}

export async function fetchPortfolio(venue: Venue, view: PortfolioView, wallet: string, cursor?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ view });
  if (venue === "Polymarket") query.set("wallet", wallet);
  if (cursor) query.set("cursor", cursor);
  const source = venue === "Polymarket" ? "polymarket" : "kalshi/data";
  const local = venue === "Kalshi" ? await localKalshiConnection() : undefined;
  const response = local ? await readKalshiWithKey(local, view, cursor, signal)
    : await fetch("/api/portfolio/" + source + "?" + query, { cache: "no-store", signal });
  const data = await response.json();
  return response.ok ? { page: data as PortfolioPage, error: null, status: response.status }
    : { page: null, error: typeof data.error === "string" ? data.error : "The portfolio is unavailable.", status: response.status };
}

export type KalshiConnection = "unavailable" | "connected" | "disconnected" | "key";

export async function localKalshiConnection() {
  return typeof indexedDB === "undefined" ? undefined : readKalshiKey().catch(() => undefined);
}

export async function fetchKalshiConnection(signal?: AbortSignal): Promise<KalshiConnection> {
  if (await localKalshiConnection()) return "key";
  const response = await fetch("/api/portfolio/kalshi/status", { cache: "no-store", signal });
  if (!response.ok) throw new Error("Kalshi connection status is unavailable.");
  const { state } = await response.json();
  if (state === "unavailable" || state === "connected" || state === "disconnected") return state;
  throw new Error("Kalshi connection status is unavailable.");
}
