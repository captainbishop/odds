import type { PortfolioView } from "./portfolio";

export const kalshiKeyPaths = {
  verify: "/trade-api/v2/api_keys",
  positions: "/trade-api/v2/portfolio/positions",
  closed: "/trade-api/v2/portfolio/settlements",
  activity: "/trade-api/v2/portfolio/fills",
} as const;

export const kalshiOrderPath = "/trade-api/v2/portfolio/events/orders";
export const kalshiOrderListPath = "/trade-api/v2/portfolio/orders";
export const kalshiBalancePath = "/trade-api/v2/portfolio/balance";
export const kalshiMarketPath = "/trade-api/v2/markets/";
export const kalshiOrigin = (network: KalshiKeyNetwork) => network === "demo"
  ? "https://external-api.demo.kalshi.co" : "https://external-api.kalshi.com";

export type KalshiKeyView = PortfolioView | "verify";
export type KalshiKeyNetwork = "live" | "demo";
export type KalshiKeyConnection = {
  id: string;
  network: KalshiKeyNetwork;
  signer: CryptoKey;
  canTrade: boolean;
};

export const isKalshiKeyId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{12,128}$/.test(id);
export const isKalshiKeyView = (value: unknown): value is KalshiKeyView =>
  typeof value === "string" && Object.hasOwn(kalshiKeyPaths, value);

export function kalshiKeyScope(scopes: unknown) {
  if (!Array.isArray(scopes) || !scopes.includes("read") || scopes.some((scope) => scope !== "read" && scope !== "write::trade")) return null;
  return { canTrade: scopes.includes("write::trade") };
}

export function isPolymarketReadKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.~+\-/=]{12,250}$/.test(value);
}
