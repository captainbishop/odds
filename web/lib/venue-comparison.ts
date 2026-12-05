import { createHash } from "node:crypto";
import { reviewDepth } from "./review.ts";
import type { MarketDetail } from "./types.ts";
import { httpsLink, isoTime, numeric } from "./upstream.ts";
import { kalshiPriceAllowed, kalshiTicker, polyCondition, venueQuantity } from "./venue-orders.ts";

const kalshi = "https://api.elections.kalshi.com/trade-api/v2";
const gamma = "https://gamma-api.polymarket.com";
const poly = "https://clob.polymarket.com";
const quoteLifetime = 20_000;
type Book = NonNullable<MarketDetail["book"]>;
type Rules = { title: string; rules: string; sources: string[]; closeAt: string | null; label: string };
type Source = Rules & { id: string; event: string; open: boolean };
type Raw = Record<string, unknown>;

export type CompareRequest = { kalshi: string; polymarket: string; outcome: "yes" | "no"; contracts: number };
export type VenueQuote = { detail: MarketDetail; limit: number; subtotal: number; fee: number; total: number; maxEstimate: number };
export type VenueComparison = CompareRequest & { status: "ready" | "different" | "unavailable"; markets: [Rules, Rules];
  quotes: VenueQuote[]; expiresAt: number };

export function comparisonRequest(params: URLSearchParams): CompareRequest | null {
  const kalshi = params.get("kalshi"), polymarket = params.get("polymarket"), outcome = params.get("outcome");
  const contracts = params.get("contracts") ?? "";
  return kalshiTicker(kalshi) && polyCondition(polymarket) && (outcome === "yes" || outcome === "no") &&
    /^\d{1,6}$/.test(contracts) && Number(contracts) > 0 && Number(contracts) <= 100_000
    ? { kalshi, polymarket: polymarket.toLowerCase(), outcome, contracts: Number(contracts) } : null;
}

function sources(values: unknown[]) {
  return [...new Set(values.flatMap((value) => {
    const link = httpsLink(value);
    return link ? [link] : [];
  }))].sort();
}

function strings(value: unknown): string[] {
  try {
    const result: unknown = typeof value === "string" ? JSON.parse(value) : null;
    return Array.isArray(result) && result.every((item) => typeof item === "string") ? result : [];
  } catch { return []; }
}

async function publicData(url: string) {
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6500) });
  if (!response.ok) throw new Error("Venue data unavailable");
  return { data: await response.json(), date: Date.parse(response.headers.get("date") ?? ""),
    age: numeric(response.headers.get("age") ?? "0"), received: Date.now() };
}

function atBook({ date, age, received }: Awaited<ReturnType<typeof publicData>>) {
  if (!Number.isFinite(date) || date > received + 5000 || age === null || !Number.isInteger(age) || age < 0) return null;
  return Math.min(date, received - age * 1000);
}

async function kalshiRules(id: string) {
  const { data: { market } } = await publicData(kalshi + "/markets/" + id);
  if (market?.ticker !== id || typeof market.title !== "string" || !kalshiTicker(market.event_ticker)) throw new Error("Market mismatch");
  const series = market.event_ticker.split("-")[0];
  const { data } = await publicData(kalshi + "/series/" + series);
  if (data.series?.ticker !== series) throw new Error("Series mismatch");
  return { id, event: market.event_ticker as string, open: market.status === "active", title: market.title as string,
    rules: [market.rules_primary, market.rules_secondary].filter((value) => typeof value === "string" && value).join("\n\n"),
    label: typeof market.yes_sub_title === "string" ? market.yes_sub_title : "",
    closeAt: isoTime(market.close_time), sources: sources((data.series.settlement_sources ?? []).map((source: Raw) => source.url)),
    binary: market.market_type === "binary" && venueQuantity(market.notional_value_dollars) === 1,
    ranges: market.price_ranges as unknown, series, feeType: data.series.fee_type as unknown, multiplier: data.series.fee_multiplier as unknown };
}

async function polyRules(id: string) {
  const { data } = await publicData(gamma + "/markets?condition_ids=" + id + "&limit=1");
  const raw = data?.[0];
  if (raw?.conditionId !== id || typeof raw.question !== "string") throw new Error("Market mismatch");
  const outcomes = strings(raw.outcomes), tokens = strings(raw.clobTokenIds), positions = strings(raw.positionIds);
  const asset = (outcome: string) => {
    const index = outcomes.indexOf(outcome), token = tokens[index], position = positions[index];
    return /^\d{1,80}$/.test(token) ? { token, ...(/^\d{1,80}$/.test(position) && { position }) } : null;
  };
  const yes = asset("Yes"), no = asset("No");
  const assets = outcomes.length === 2 && yes && no && yes.token !== no.token ? { yes, no } : undefined;
  return { id, event: raw.events?.[0]?.slug ?? raw.slug ?? id, open: raw.active === true && raw.closed === false && raw.acceptingOrders === true,
    title: raw.question as string, rules: typeof raw.description === "string" ? raw.description : "",
    label: typeof raw.groupItemTitle === "string" ? raw.groupItemTitle : "",
    closeAt: isoTime(raw.endDate), sources: sources([raw.resolutionSource]), assets };
}

function equivalent(left: Awaited<ReturnType<typeof kalshiRules>>, right: Awaited<ReturnType<typeof polyRules>>) {
  const space = (value: string) => value.trim().replace(/\s+/g, " ");
  // Some venue descriptions say only “the listed outcome”. Both the title and full rules must match.
  return left.binary && right.assets && left.closeAt && left.closeAt === right.closeAt
    && left.sources.length > 0 && left.sources.join("\n") === right.sources.join("\n")
    && space(left.title) === space(right.title) && space(left.label) === space(right.label) && space(left.rules).length >= 32 && space(left.rules) === space(right.rules);
}

function levels(values: unknown, invert = false, descending = false) {
  if (!Array.isArray(values)) throw new Error("Malformed order book");
  return values.map((value) => {
    const [rawPrice, rawSize] = Array.isArray(value) ? value : [value?.price, value?.size];
    const price = venueQuantity(rawPrice), size = venueQuantity(rawSize);
    if (price === null || price < 0 || price > 1 || size === null || size < 0) throw new Error("Malformed book level");
    return { price: invert ? (10_000 - Math.round(price * 10_000)) / 10_000 : price, size };
  }).filter(({ price, size }) => price > 0 && price < 1 && size > 0)
    .sort((a, b) => descending ? b.price - a.price : a.price - b.price);
}

function snapshot(response: Awaited<ReturnType<typeof publicData>>, bids: Book["bids"], asks: Book["asks"]): Book {
  const observedAt = atBook(response);
  if (!observedAt) throw new Error("No observation time");
  return { bids, asks, fetchedAt: new Date(response.received).toISOString(), publishedAt: new Date(observedAt).toISOString() };
}

async function kalshiFee(market: Awaited<ReturnType<typeof kalshiRules>>, now: number) {
  const { data } = await publicData(kalshi + "/events/fee_changes?event_ticker=" + market.event + "&limit=100");
  if (data.cursor !== "" || !Array.isArray(data.event_fee_changes)) throw new Error("Fee overrides unavailable");
  const effective = data.event_fee_changes.map((row: Raw) => {
    const at = Date.parse(typeof row.scheduled_ts === "string" ? row.scheduled_ts : "");
    if (row.event_ticker !== market.event || row.series_ticker !== market.series || !Number.isFinite(at)) throw new Error("Fee schedule mismatch");
    return { row, at };
  }).sort((a: { at: number }, b: { at: number }) => b.at - a.at);
  if (effective.some(({ at }: { at: number }) => at > now && at <= now + quoteLifetime)) throw new Error("Fee schedule is changing");
  const override: Raw | undefined = effective.find(({ at }: { at: number }) => at <= now)?.row;
  const type = override?.fee_type_override ?? market.feeType;
  const multiplier = venueQuantity(override?.fee_multiplier_override ?? market.multiplier);
  if (!["quadratic", "quadratic_with_maker_fees", "quadratic_with_combo_maker_fees"].includes(String(type)) ||
      multiplier === null || multiplier > 10) throw new Error("Unsupported fee schedule");
  return { rate: 0.07 * multiplier, exponent: 1, precision: 1_000_000 };
}

async function quoteKalshi(market: Awaited<ReturnType<typeof kalshiRules>>, input: CompareRequest, now: number) {
  const [response, curve] = await Promise.all([
    publicData(kalshi + "/markets/" + market.id + "/orderbook?depth=20"),
    kalshiFee(market, now),
  ]);
  const { yes_dollars, no_dollars } = response.data.orderbook_fp;
  const yes = input.outcome === "yes";
  const book = snapshot(response, levels(yes ? yes_dollars : no_dollars, false, true), levels(yes ? no_dollars : yes_dollars, true));
  const quote = priceQuote(market, "Kalshi", input, book, curve);
  if (!kalshiPriceAllowed(market.ranges, yes ? quote.limit : 10_000 - quote.limit)) throw new Error("Kalshi tick mismatch");
  return quote;
}

async function quotePoly(market: Awaited<ReturnType<typeof polyRules>>, input: CompareRequest) {
  const asset = market.assets![input.outcome];
  const [response, { data: terms }] = await Promise.all([
    publicData(poly + "/book?token_id=" + asset.token),
    publicData(poly + "/clob-markets/" + market.id),
  ]);
  const { data } = response;
  const timestamp = numeric(data.timestamp);
  if (data.market !== market.id || data.asset_id !== asset.token || timestamp === null || timestamp <= 0 ||
      timestamp > response.received + 5_000 || terms.c !== market.id || terms.ao !== true ||
      !Array.isArray(terms.t) || !terms.t.some(({ o, t }: { o: string; t: string }) => o.toLowerCase() === input.outcome && t === asset.token)) {
    throw new Error("Polymarket book mismatch");
  }
  const minimum = venueQuantity(terms.mos), tick = venueQuantity(terms.mts);
  const rate = venueQuantity(terms.fd?.r), exponent = venueQuantity(terms.fd?.e);
  if (minimum === null || input.contracts < minimum || !tick || rate === null || rate > 1 ||
      exponent === null || exponent > 5 || terms.fd?.to !== true) throw new Error("Polymarket order specifications unavailable");
  const book = snapshot(response, levels(data.bids, false, true), levels(data.asks));
  const quote = priceQuote(market, "Polymarket", input, book, { rate, exponent, precision: 100_000 });
  const tickUnits = Math.round(tick * 10_000);
  if (!tickUnits || quote.limit % tickUnits !== 0) throw new Error("Polymarket tick mismatch");
  quote.detail.venueOutcomes = market.assets;
  return quote;
}

function priceQuote(source: Source, venue: MarketDetail["market"]["venue"], input: CompareRequest, book: Book,
  { rate, exponent, precision }: { rate: number; exponent: number; precision: number }): VenueQuote {
  const now = Date.now();
  const observed = Date.parse(book.publishedAt ?? "");
  if (now - observed >= quoteLifetime) throw new Error("Stale book");
  const depth = reviewDepth(book, "up", input.contracts, now);
  if (depth.status !== "ready") throw new Error("Insufficient current depth");
  const feeAt = (size: number, price: number) => size * rate * (price * (1 - price)) ** exponent;
  let remaining = input.contracts, base = 0, fees = 0;
  for (const { price, size } of book.asks) {
    const filled = Math.min(size, remaining);
    base += filled * price;
    const rawFee = feeAt(filled, price) * precision;
    fees += (venue === "Kalshi" ? Math.ceil(rawFee - 1e-8) : Math.round(rawFee)) / precision;
    remaining = Number((remaining - filled).toFixed(6));
    if (!remaining) break;
  }
  const money = (value: number) => Number(value.toFixed(6));
  const fee = money(venue === "Kalshi" ? Math.ceil((base + fees) * 10_000 - 1e-8) / 10_000 - base : fees);
  const limit = Math.round(depth.limit * 10_000);
  if (Math.abs(limit / 10_000 - depth.limit) > 1e-10 || limit <= 0 || limit >= 10_000) throw new Error("Price precision mismatch");
  const maxEstimate = Math.ceil((input.contracts * depth.limit + feeAt(input.contracts, Math.min(0.5, depth.limit))) * 100 - 1e-8) / 100;
  return { detail: { market: { id: source.id, eventId: source.event, venue, title: source.title, category: "Markets", outcome: input.outcome === "yes" ? "Yes" : "No",
    price: depth.average, volume24h: 0, volumeUnit: venue === "Kalshi" ? "contracts" : "USD", closeAt: source.closeAt, url: "" },
    rules: source.rules, rulesVersion: createHash("sha256").update(source.rules).digest("hex"),
    resolutionSources: source.sources.map((url) => ({ name: "Resolution source", url })),
    book: { bids: [], asks: [], fetchedAt: book.fetchedAt, publishedAt: book.publishedAt }, history: [] },
    limit, subtotal: money(base), fee, total: money(base + fee), maxEstimate };
}

export async function compareVenues(input: CompareRequest): Promise<VenueComparison> {
  const [left, right] = await Promise.all([kalshiRules(input.kalshi), polyRules(input.polymarket)]);
  const rules = ({ title, rules, sources, closeAt, label }: Rules) => ({ title, rules, sources, closeAt, label });
  const now = Date.now();
  const base: VenueComparison = { ...input, status: "unavailable", markets: [rules(left), rules(right)], expiresAt: now, quotes: [] };
  if (!equivalent(left, right)) return { ...base, status: "different" };
  if (!left.open || !right.open || Date.parse(left.closeAt!) <= now) return base;
  const result = await Promise.allSettled([quoteKalshi(left, input, now), quotePoly(right, input)]);
  if (result[0].status !== "fulfilled" || result[1].status !== "fulfilled") return base;
  const quotes = [result[0].value, result[1].value].sort((a, b) => a.total - b.total || a.limit - b.limit);
  const expiresAt = Math.min(Date.parse(left.closeAt!), ...quotes.map(({ detail }) => Date.parse(detail.book!.publishedAt!) + quoteLifetime));
  return expiresAt > Date.now() ? { ...base, status: "ready", quotes, expiresAt } : base;
}
