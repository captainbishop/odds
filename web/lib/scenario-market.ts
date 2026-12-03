import { createHash } from "node:crypto";
import { kalshiDetail, polyDetail, polyEventMarkets } from "./markets.ts";
import { referenceMark, reviewDepth } from "./review.ts";
import { gtaScenario, legacyScenarioWindow, isScenarioMarket, pairedBook, scenarioFallback, scenarioIdentity, scenarioOutcome, windowLabel } from "./scenario.ts";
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

type DeadlineSource = Pick<MarketDetail, "market" | "rules" | "resolutionSources">;
const months = "January February March April May June July August September October November December".split(" ");
const names = months.join("|");
const titleDeadline = new RegExp("^(.*?) by (" + names + ") (\\d{1,2})(?:, (\\d{4}))?\\?$", "i");
const ruleDeadline = new RegExp('This market will (?:immediately )?resolve to "Yes" if (.+?) by (the (?:listed|specified) date|(?:' +
  names + ') \\d{1,2}(?:, \\d{4})?), 11:59 PM ET\\. Otherwise, this market will resolve to "No"\\.', "i");
const eastern = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric",
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

function deadline(source: DeadlineSource) {
  const { market, rules } = source;
  const title = titleDeadline.exec(market.title);
  const instant = Date.parse(market.closeAt ?? "");
  if (market.venue !== "Polymarket" || !/^0x[a-f0-9]{64}$/.test(market.id) || !title ||
      !Number.isFinite(instant) || instant % 60_000 !== 0) return null;
  const date = Object.fromEntries(eastern.formatToParts(instant).map(({ type, value }) => [type, value]));
  const [, subject, month, day, year] = title;
  if (date.hour !== "23" || date.minute !== "59" || Number(date.day) !== Number(day) ||
      months[Number(date.month) - 1].toLowerCase() !== month.toLowerCase() || (year && year !== date.year)) return null;
  const normalized = rules.replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
  // A market-specific observation start, snapshot, or negative condition can break the payout relationship.
  if (/\b(?:market(?:'s|’s|s')? creation|creation of (?:this|the) market|market (?:opens|opening)|from (?:market|launch)|date (?:of|when) (?:this|the) market)\b/i.test(normalized)) return null;
  const clause = ruleDeadline.exec(normalized);
  if (!clause || /\b(?:not|no|never|without|fails?|remains?|still|as of|unless)\b|[.!?]\s/.test(clause[1].toLowerCase())) return null;
  const stated = clause[2].toLowerCase();
  const expected = (month + " " + Number(day)).toLowerCase();
  if (!stated.startsWith("the ") && stated !== expected && stated !== expected + ", " + date.year) return null;
  return { subject, date: date.year + "-" + date.month + "-" + date.day, instant,
    rules: normalized.replace(clause[0], clause[0].replace(" by " + clause[2] + ",", " by {deadline},")) };
}

export function verifiedScenarioWindow(early: DeadlineSource, late: DeadlineSource) {
  const first = deadline(early), last = deadline(late);
  if (!first || !last || early.market.id === late.market.id || early.market.eventId !== late.market.eventId ||
      first.instant >= last.instant || first.subject.toLowerCase() !== last.subject.toLowerCase() ||
      first.rules !== last.rules || early.resolutionSources.map(source => source.url).join("\n") !== late.resolutionSources.map(source => source.url).join("\n")) return null;
  const start = new Date(Date.parse(first.date + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10);
  const cutoff = new Date(last.instant).toISOString();
  const label = windowLabel(start, last.date);
  return {
    id: "window:" + early.market.id.slice(2) + ":" + late.market.id.slice(2) + ":" + last.instant / 1000,
    title: last.subject + " · " + label,
    window: { start, end: last.date, early: first.date, cutoff, label },
  };
}

export async function scenarioDetail(id: string = gtaScenario.id): Promise<MarketDetail | null> {
  const identity = scenarioIdentity(id);
  if (!identity) return null;
  const [early, late] = await Promise.all([polyDetail(identity.earlyId, "No"), polyDetail(identity.lateId, "Yes")]);
  if (!early || !late) return null;
  const legacy = id === gtaScenario.id;
  const verified = legacy ? null : verifiedScenarioWindow(early, late);
  if (legacy ? ![early, late].every((leg, i) => Date.parse(leg.market.closeAt ?? "") === Date.parse(gtaScenario.legs[i].deadline) &&
    digest(leg.rules) === gtaScenario.rulesHash) : verified?.id !== id) return null;
  const window = verified?.window ?? legacyScenarioWindow;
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
    market: { venue: "Polymarket", id, eventId: id, title: verified?.title ?? gtaScenario.title,
      category: legacy ? "Entertainment" : late.market.category, outcome: legacy ? "April–June release" : window.label, price: venueResult ?? spread, volume24h: 0,
      volumeUnit: "contracts", closeAt: window.cutoff, url: late.market.url },
    rules: legacy ? "Pays 1 if the first qualifying US release is after March 31 and by June 30, 2027, at 11:59 PM ET. Both Polymarket legs must be final. The two leg payouts less 1 determine the result.\n\n" +
      early.rules + "\n\nMarch cutoff: " + gtaScenario.legs[0].deadline + "\nJune cutoff: " + gtaScenario.legs[1].deadline
      : "Pays 1 if the earlier market resolves No and the later market resolves Yes. Both outcomes must be final.\n\n" +
        early.market.title + "\n" + early.market.closeAt + "\n" + early.rules + "\n\n" +
        late.market.title + "\n" + late.market.closeAt + "\n" + late.rules + "\n\n" +
        late.resolutionSources.map(({ url }) => url).join("\n"),
    resolutionSources: legacy
      ? [{ name: "Polymarket deadline markets", url: gtaScenario.url }, { name: "Rockstar Newswire", url: "https://www.rockstargames.com/newswire" }]
      : [{ name: "Polymarket deadline markets", url: late.market.url }, ...late.resolutionSources],
    book, history: pairedHistory(early.history, late.history), marketClosed: !active,
    venueResult: venueResult ?? undefined, scenarioResult: venueResult !== null ? result : undefined, scenario: window,
  };
}

export function readPositionMarket(venue: Venue, id: string) {
  if (isScenarioMarket({ venue, id })) return scenarioDetail(id);
  return venue === "Kalshi" ? kalshiDetail(id) : polyDetail(id);
}

export async function findScenarioSuggestion(id: string, contracts: number, rulesVersion?: string) {
  const selected = await polyDetail(id);
  if (!selected || selected.market.outcome !== "Yes" || selected.marketClosed || !deadline(selected) ||
      (rulesVersion && digest(selected.rules) !== rulesVersion)) return null;
  const now = Date.now();
  const remaining = Date.parse(selected.market.closeAt ?? "") - now;
  if (remaining < 45_000 || remaining > (370 * 86_400 - scenarioFallback) * 1000) return null;
  const candidates = (await polyEventMarkets(selected.market.eventId)).filter(leg => !leg.marketClosed)
    .flatMap(leg => {
      const verified = verifiedScenarioWindow(leg, selected);
      if (!verified) return [];
      const legacy = leg.market.id === gtaScenario.legs[0].id && id === gtaScenario.legs[1].id && digest(selected.rules) === gtaScenario.rulesHash;
      return [{ id: legacy ? gtaScenario.id : verified.id, date: verified.window.early }];
    }).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
  const windows = await Promise.all(candidates.map(candidate => scenarioDetail(candidate.id).catch(() => null)));
  for (const detail of windows) {
    const wall = Date.now();
    if (!detail?.scenario || detail.marketClosed || referenceMark(detail.book, wall) === null) continue;
    const depth = reviewDepth(detail.book, "up", contracts, wall);
    if (depth.status !== "ready") continue;
    const entry = Math.round(depth.average * 10_000) / 10_000;
    if (entry > 0 && entry < 1) return { id: detail.market.id, title: detail.market.title, window: detail.scenario, entry };
  }
  return null;
}
