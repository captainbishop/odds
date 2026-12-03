import type { Level, Market, MarketDetail } from "./types.ts";

export const gtaScenario = {
  id: "gta-online-april-june-2027",
  title: "GTA VI Online launches April–June 2027",
  url: "https://polymarket.com/event/gta-vi-online-released-by",
  start: "2027-04-01",
  end: "2027-06-30",
  cutoff: "2027-07-01T03:59:00Z",
  fallback: 7 * 86_400,
  legs: [
    { id: "0xfd7580149e1086a0c79ea8b9596c062062c9283d1728dbed7732653fc52a5c95", outcome: "No", deadline: "2027-04-01T03:59:00Z" },
    { id: "0x1e33622e30370ce8378d5e87d6a50de57100c7c8420329fa54aefd521aa1f229", outcome: "Yes", deadline: "2027-07-01T03:59:00Z" },
  ],
  rulesHash: "cba4cddbb83297e2afb5640d79048fff0807add2082dbaf8f3d0a83d3c17b901",
} as const;

export function isScenarioMarket(market: Partial<Pick<Market, "venue" | "id">>) {
  return market.venue === "Polymarket" && market.id === gtaScenario.id;
}

export function supportsScenarioSuggestion(detail: Pick<MarketDetail, "market" | "marketClosed" | "rulesVersion">, side: "up" | "down" | null) {
  const { market, marketClosed, rulesVersion } = detail;
  const june = gtaScenario.legs[1];
  return side === "up" && !marketClosed && market.venue === "Polymarket" &&
    market.id === june.id && market.outcome === june.outcome &&
    Date.parse(market.closeAt ?? "") === Date.parse(june.deadline) && rulesVersion === gtaScenario.rulesHash;
}

export function scenarioMatches(text: string) {
  const query = text.toLowerCase().replaceAll("–", "-");
  return /\bgta\s+(?:vi|6)\s+online\b/.test(query) && /\b2027\b/.test(query) &&
    (/\bq2\b/.test(query) || (/\bapril(?:\s+1\b|\s*-)/.test(query) && /\bjune(?:\s+30\b|\s+2027\b)/.test(query))) &&
    !/\b(?:pc|unless|except|before april|after june)\b/.test(query);
}

export function scenarioOutcome(noEarly: 0 | 1, yesLate: 0 | 1): 0 | 1 | null {
  const result = noEarly + yesLate - 1;
  return result === 0 || result === 1 ? result : null;
}

function pairedDepth(left: Level[], right: Level[]): Level[] {
  const levels: Level[] = [];
  let i = 0, j = 0, leftRemaining = left[0]?.size ?? 0, rightRemaining = right[0]?.size ?? 0;
  while (i < left.length && j < right.length) {
    const size = Math.min(leftRemaining, rightRemaining);
    const price = Math.round((left[i].price + right[j].price - 1) * 10_000) / 10_000;
    if (price >= 0 && price <= 1 && size > 0) levels.push({ price, size });
    leftRemaining = Math.round((leftRemaining - size) * 1e6) / 1e6;
    rightRemaining = Math.round((rightRemaining - size) * 1e6) / 1e6;
    if (!leftRemaining) leftRemaining = left[++i]?.size ?? 0;
    if (!rightRemaining) rightRemaining = right[++j]?.size ?? 0;
  }
  return levels;
}

export function pairedBook(left: NonNullable<MarketDetail["book"]>, right: NonNullable<MarketDetail["book"]>) {
  const fetchedAt = new Date(Math.min(Date.parse(left.fetchedAt), Date.parse(right.fetchedAt))).toISOString();
  const publishedAt = new Date(Math.min(Date.parse(left.publishedAt ?? left.fetchedAt), Date.parse(right.publishedAt ?? right.fetchedAt))).toISOString();
  return { fetchedAt, publishedAt, asks: pairedDepth(left.asks, right.asks), bids: pairedDepth(left.bids, right.bids) };
}

export const scenarioThesis = "GTA VI Online first becomes publicly playable in the US between April 1 and June 30, 2027.";

export function checkScenarioDate(date: string, access: "public" | "closed") {
  const parsed = Date.parse(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) return null;
  if (access === "closed") return "excluded";
  return date >= gtaScenario.start && date <= gtaScenario.end ? "inside" : "outside";
}

export type EntryWatchReference = { token: string; revision: string; limit: number };
export type EntryWatchInput = { size: number; limit: number; until: number };
export type EntryWatch = EntryWatchInput & {
  revision: string; startedAt: number; checkedAt: number | null;
  status: "waiting" | "ready" | "price-moved" | "outside-window" | "unavailable" | "ended";
  entry: number | null; worst: number | null; evidence: ReleaseEvidence | null;
};

export type ReleaseEvidence = { date: string; quote: string; url: string; title: string; source: string; publishedAt: string };
