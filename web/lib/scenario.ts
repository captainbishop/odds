import type { Level, Market, MarketDetail } from "./types.ts";

export const scenarioFallback = 7 * 86_400;
const windowPattern = /^window:([a-f0-9]{64}):([a-f0-9]{64}):([1-9][0-9]{9})$/;

export function scenarioIdentity(id: string) {
  if (id === gtaScenario.id) return { earlyId: gtaScenario.legs[0].id, lateId: gtaScenario.legs[1].id, cutoff: Date.parse(gtaScenario.cutoff) };
  const match = windowPattern.exec(id);
  return match && match[1] !== match[2] ? { earlyId: "0x" + match[1], lateId: "0x" + match[2], cutoff: Number(match[3]) * 1000 } : null;
}

export const gtaScenario = {
  id: "gta-online-april-june-2027",
  title: "GTA VI Online launches April–June 2027",
  url: "https://polymarket.com/event/gta-vi-online-released-by",
  start: "2027-04-01",
  end: "2027-06-30",
  cutoff: "2027-07-01T03:59:00Z",
  fallback: scenarioFallback,
  legs: [
    { id: "0xfd7580149e1086a0c79ea8b9596c062062c9283d1728dbed7732653fc52a5c95", outcome: "No", deadline: "2027-04-01T03:59:00Z" },
    { id: "0x1e33622e30370ce8378d5e87d6a50de57100c7c8420329fa54aefd521aa1f229", outcome: "Yes", deadline: "2027-07-01T03:59:00Z" },
  ],
  rulesHash: "cba4cddbb83297e2afb5640d79048fff0807add2082dbaf8f3d0a83d3c17b901",
} as const;

export function isScenarioMarket(market: Partial<Pick<Market, "venue" | "id">>) {
  return market.venue === "Polymarket" && typeof market.id === "string" && scenarioIdentity(market.id) !== null;
}

export type ScenarioWindow = { start: string; end: string; early: string; cutoff: string; label: string; officialReleaseWatch?: true };

const dateLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
export function scenarioDateLabel(date: string) {
  return dateLabel.format(new Date(date + "T00:00:00Z"));
}

export function windowLabel(start: string, end: string) {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return scenarioDateLabel(start) + (sameYear ? "" : ", " + start.slice(0, 4)) + " – " +
    scenarioDateLabel(end) + ", " + end.slice(0, 4);
}

export const legacyScenarioWindow: ScenarioWindow = {
  start: gtaScenario.start, end: gtaScenario.end, early: "2027-03-31", cutoff: gtaScenario.cutoff,
  label: windowLabel(gtaScenario.start, gtaScenario.end), officialReleaseWatch: true,
};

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

export function checkScenarioDate(date: string, access: "public" | "closed", window: Pick<ScenarioWindow, "start" | "end"> = legacyScenarioWindow) {
  const parsed = Date.parse(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) return null;
  if (access === "closed") return "excluded";
  return date >= window.start && date <= window.end ? "inside" : "outside";
}

export type EntryWatchReference = { token: string; revision: string; limit: number };
export type EntryWatchInput = { size: number; limit: number; until: number };
export type EntryWatch = EntryWatchInput & {
  marketId: string; rulesVersion: string | null;
  revision: string; startedAt: number; checkedAt: number | null;
  status: "waiting" | "ready" | "price-moved" | "outside-window" | "unavailable" | "ended";
  entry: number | null; worst: number | null; evidence: ReleaseEvidence | null;
};

export type ReleaseEvidence = { date: string; quote: string; url: string; title: string; source: string; publishedAt: string };
