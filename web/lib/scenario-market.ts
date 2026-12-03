import { createHash } from "node:crypto";
import { kalshiDetail, polyDetail } from "./markets.ts";
import { gtaScenario, isScenarioMarket, pairedBook, scenarioOutcome } from "./scenario.ts";
import type { MarketDetail, Point, ScenarioResult, Venue } from "./types.ts";

function pairedHistory(early: Point[], late: Point[]) {
  const history: Point[] = [];
  let index = 0;
  for (const left of early) {
    while (index < late.length && late[index].time < left.time - 60) index++;
    const right = late[index];
    if (!right || right.time > left.time + 60) continue;
    index++;
    if (left.price === null || right.price === null) continue;
    const price = Math.round((left.price + right.price - 1) * 10_000) / 10_000;
    if (price >= 0 && price <= 1) history.push({ time: Math.max(left.time, right.time), price });
  }
  return history;
}

export async function scenarioDetail(): Promise<MarketDetail | null> {
  const results = await Promise.all(gtaScenario.legs.map(leg => polyDetail(leg.id, leg.outcome)));
  if (!results.every((leg, index) => leg && leg.market.id === gtaScenario.legs[index].id &&
    leg.market.outcome === gtaScenario.legs[index].outcome &&
    Date.parse(leg.market.closeAt ?? "") === Date.parse(gtaScenario.legs[index].deadline) &&
    createHash("sha256").update(leg.rules).digest("hex") === gtaScenario.rulesHash)) return null;
  const [early, late] = results as [MarketDetail, MarketDetail];
  const result: ScenarioResult | undefined = early.venueResult !== undefined && late.venueResult !== undefined
    ? [early.venueResult, late.venueResult] : undefined;
  const venueResult = result ? scenarioOutcome(...result) : null;
  const active = early.venueResult !== 0 && venueResult === null && late.venueResult === undefined &&
    !late.marketClosed && (!early.marketClosed || early.venueResult === 1);
  const book = active && late.book
    ? early.venueResult === 1 ? late.book : early.book ? pairedBook(early.book, late.book) : null : null;
  const spread = book?.asks[0] && book.bids[0] && book.asks[0].price > book.bids[0].price
    ? (book.asks[0].price + book.bids[0].price) / 2 : null;
  return {
    market: { venue: "Polymarket", id: gtaScenario.id, eventId: gtaScenario.id, title: gtaScenario.title,
      category: "Entertainment", outcome: "April–June release", price: venueResult ?? spread, volume24h: 0,
      volumeUnit: "contracts", closeAt: gtaScenario.cutoff, url: gtaScenario.url },
    rules: "Pays 1 if the first qualifying US release is after March 31 and by June 30, 2027, at 11:59 PM ET. Both Polymarket legs must be final. The two leg payouts less 1 determine the result.\n\n" +
      early.rules + "\n\nMarch cutoff: " + gtaScenario.legs[0].deadline + "\nJune cutoff: " + gtaScenario.legs[1].deadline,
    resolutionSources: [{ name: "Polymarket deadline markets", url: gtaScenario.url }, { name: "Rockstar Newswire", url: "https://www.rockstargames.com/newswire" }],
    book, history: pairedHistory(early.history, late.history), marketClosed: !active,
    venueResult: venueResult ?? undefined, scenarioResult: venueResult !== null ? result : undefined,
  };
}

export function readPositionMarket(venue: Venue, id: string) {
  if (isScenarioMarket({ venue, id })) return scenarioDetail();
  return venue === "Kalshi" ? kalshiDetail(id) : polyDetail(id);
}
