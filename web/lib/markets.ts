import { marketKey } from "./types.ts";
import type { CatalogSource, Level, Market, MarketCardDetails, MarketCatalogPage, MarketDetail, Point, Venue, VolumeSignal } from "./types.ts";
import { discoveryCloseWindow, rankMarkets } from "./market-discovery.ts";
import type { DiscoveryResult } from "./market-discovery.ts";
import { findVolumeRush } from "./review.ts";
import { chartRanges } from "./market-history.ts";
import type { ChartLine, ChartPoint, ChartRange, MarketHistory } from "./market-history.ts";
import { httpsLink, isoTime, jsonSource, listingFallback, listingTtl, numeric, probability, readSource } from "./upstream.ts";

const kalshi = "https://api.elections.kalshi.com/trade-api/v2";
const gamma = "https://gamma-api.polymarket.com";
const clob = "https://clob.polymarket.com";
const kalshiId = /^[A-Z0-9][A-Z0-9.-]{0,159}$/;
const slugPattern = /^[a-z0-9][a-z0-9-]{0,255}$/;
const conditionPattern = /^0x[a-fA-F0-9]{64}$/;
const bookTtl = 6_000;
const historyTtl = 60_000;

type KalshiMarket = {
  ticker: string;
  title: string;
  event_ticker: string;
  status: string;
  result?: string;
  settlement_value_dollars?: string | null;
  yes_sub_title?: string;
  last_price_dollars?: string;
  volume_24h_fp?: string;
  close_time?: string;
  created_time?: string;
  rules_primary?: string;
  rules_secondary?: string;
};

type PolyMarket = {
  id: string;
  conditionId: string;
  question: string;
  slug: string;
  outcomes: string;
  outcomePrices: string;
  clobTokenIds: string;
  positionIds?: string;
  groupItemTitle?: string;
  volume24hr?: number;
  endDate?: string;
  createdAt?: string;
  resolutionSource?: string;
  description?: string;
  events?: { slug: string; tags?: { slug: string }[] }[];
  active: boolean;
  closed: boolean;
  acceptingOrders?: boolean;
  umaResolutionStatus?: string;
};

type PolyBook = {
  market: string;
  asset_id: string;
  timestamp?: string;
  bids: { price: string; size: string }[];
  asks: { price: string; size: string }[];
};

type PolyEvent = { slug: string; title?: string; icon?: string; image?: string; closed?: boolean; volume24hr?: number; tags?: { slug: string }[]; markets?: PolyMarket[] };
type KalshiEvent = { title?: string; category?: string; markets?: KalshiMarket[] };
type ListingBatch = { delayed: boolean; items: Market[]; cards?: Record<string, MarketCardDetails> };
type Choice = MarketCardDetails["options"][number];
type DiscoveryCandidate = { market: Market; rule?: string };
const polyImageHosts = new Set(["polymarket-upload.s3.us-east-2.amazonaws.com", "polymarket-upload.s3.amazonaws.com"]);

function polyArtwork(...values: unknown[]) {
  for (const value of values) {
    const link = httpsLink(value);
    if (!link) continue;
    const url = new URL(link);
    if (!url.port && polyImageHosts.has(url.hostname)) return link;
  }
  return null;
}

const series = [
  ["KXFEDDECISION", "Economics"],
  ["KXBTCMAX", "Crypto"],
  ["KXNBAGAME", "Sports"],
  ["KXNEXTNATOSECGEN", "Politics"],
  ["KXWARMING", "Weather"],
] as const;

const tags = [
  ["crypto", "Crypto"],
  ["economy", "Economics"],
  ["politics", "Politics"],
  ["nba", "Sports"],
  ["weather", "Weather"],
  ["science", "Science"],
  ["pop-culture", "Culture"],
] as const;

const catalogTags = [...tags, ["esports", "Esports"], ["sports", "Sports"], ["business", "Business"],
  ["tech", "Technology"], ["geopolitics", "World"], ["world", "World"]] as const;
const kalshiCategories: Record<string, string> = {
  Elections: "Politics", "Climate and Weather": "Weather", "Science and Technology": "Science",
};

function asStrings(value: string) {
  try {
    const array: unknown = JSON.parse(value);
    return Array.isArray(array) && array.every((item) => typeof item === "string") ? array as string[] : [];
  } catch {
    return [];
  }
}

function kalshiMarket(raw: KalshiMarket, category: string): Market | null {
  if (!kalshiId.test(raw.ticker) || !kalshiId.test(raw.event_ticker) || typeof raw.title !== "string") return null;
  return {
    venue: "Kalshi",
    id: raw.ticker,
    eventId: raw.event_ticker,
    title: raw.title,
    category,
    outcome: "Yes",
    price: probability(raw.last_price_dollars),
    volume24h: Math.max(0, numeric(raw.volume_24h_fp) ?? 0),
    volumeUnit: "contracts",
    closeAt: isoTime(raw.close_time),
    createdAt: isoTime(raw.created_time),
    url: "https://kalshi.com/markets/" + raw.event_ticker.split("-")[0].toLowerCase() + "/" + raw.event_ticker.toLowerCase(),
  };
}

function polyMarket(raw: PolyMarket, eventSlug: string, category: string): Market | null {
  const outcomes = asStrings(raw.outcomes);
  if (!conditionPattern.test(raw.conditionId) || !slugPattern.test(eventSlug) || typeof raw.question !== "string" || outcomes.length !== 2) return null;
  return {
    venue: "Polymarket",
    id: raw.conditionId,
    eventId: eventSlug,
    title: raw.question,
    category,
    outcome: outcomes[0],
    price: probability(asStrings(raw.outcomePrices)[0]),
    volume24h: Math.max(0, numeric(raw.volume24hr) ?? 0),
    volumeUnit: "USD",
    closeAt: isoTime(raw.endDate),
    createdAt: isoTime(raw.createdAt),
    url: "https://polymarket.com/event/" + eventSlug,
  };
}

const active = (market: Market) => market.closeAt === null || Date.parse(market.closeAt) > Date.now();

async function listKalshi() {
  const batches = await Promise.allSettled(series.map(async ([ticker, category]) => {
    const { value, delayed } = await jsonSource<{ markets: KalshiMarket[] }>(
      kalshi + "/markets?status=open&limit=90&series_ticker=" + ticker, listingTtl, listingFallback,
    );
    const byVolume = value.markets
      .filter((raw) => raw.status === "active")
      .map((raw) => kalshiMarket(raw, category))
      .filter((market): market is Market => market !== null && active(market) && market.volume24h > 0)
      .sort((a, b) => b.volume24h - a.volume24h);
    const events = new Set<string>();
    return { delayed, items: byVolume.filter((market) => {
      if (events.has(market.eventId)) return false;
      events.add(market.eventId);
      return true;
    }).slice(0, 3) };
  }));
  return summarizeListing("Kalshi", batches);
}

async function listPoly() {
  const batches = await Promise.allSettled(tags.map(async ([tag, category]) => {
    const { value, delayed } = await jsonSource<PolyEvent[]>(
      gamma + "/events?active=true&closed=false&limit=7&order=volume24hr&ascending=false&tag_slug=" + tag,
      listingTtl, listingFallback,
    );
    const items: Market[] = [];
    const cards: Record<string, MarketCardDetails> = {};
    for (const event of value) {
      const choices = polyChoices(event, category).filter(({ market }) => market.volume24h > 0);
      addEvent(items, cards, choices, event.title, polyArtwork(event.icon, event.image), numeric(event.volume24hr), 2);
      if (items.length === 3) break;
    }
    return { delayed, items, cards };
  }));
  return summarizeListing("Polymarket", batches);
}

function summarizeListing(name: string, batches: PromiseSettledResult<ListingBatch>[]) {
  const results = batches.flatMap((batch) => batch.status === "fulfilled" ? [batch.value] : []);
  const items = new Map<string, Market>();
  const cards: Record<string, MarketCardDetails> = {};
  for (const result of results) for (const market of result.items) {
    if (items.has(market.id)) continue;
    items.set(market.id, market);
    const key = marketKey(market);
    const card = result.cards?.[key];
    if (card) cards[key] = card;
  }
  return {
    name,
    state: results.length === 0 ? "unavailable" as const
      : results.length !== batches.length || results.some((result) => result.delayed) ? "delayed" as const : "current" as const,
    items: [...items.values()].sort((a, b) => b.volume24h - a.volume24h),
    cards,
  };
}

export function readMarkets() {
  return Promise.all([listKalshi(), listPoly()]);
}

function polyChoices(event: PolyEvent, category: string): (Choice & DiscoveryCandidate)[] {
  return (event.markets ?? []).flatMap((raw) => {
    if (!raw.active || raw.closed || !raw.acceptingOrders) return [];
    const market = polyMarket(raw, event.slug, category);
    if (!market || !active(market)) return [];
    return [{ label: typeof raw.groupItemTitle === "string" ? raw.groupItemTitle.trim() : "", market, rule: raw.description }];
  });
}

export async function readNewMarkets(now: number) {
  const current = Math.floor(now / 300_000) * 300;
  const since = current - 86_400;
  const recentKalshi = (before: number) => jsonSource<{ markets: KalshiMarket[] }>(kalshi +
    `/markets?status=open&limit=100&mve_filter=exclude&min_created_ts=${since}&max_created_ts=${before}`, listingTtl)
    .then(({ value }) => value.markets.flatMap((raw) => {
      const market = raw.status === "active" ? kalshiMarket(raw, "Markets") : null;
      return market && active(market) ? [market] : [];
    }));
  const batches = await Promise.allSettled([
    recentKalshi(current), recentKalshi(current - 7200), recentKalshi(current - 28_800),
    jsonSource<{ events: PolyEvent[] }>(gamma + "/events/keyset?active=true&closed=false&order=createdAt&ascending=false&volume_min=500&limit=45", listingTtl)
      .then(({ value }) => value.events.flatMap((event) => polyChoices(event, catalogTags.find(([tag]) =>
        event.tags?.some(({ slug }) => slug === tag))?.[1] ?? "Markets").map(({ market }) => market))),
  ]);
  return batches.flatMap((batch) => batch.status === "fulfilled" ? batch.value : []);
}

export async function readOpenPolyMarkets(ids: string[]) {
  const query = new URLSearchParams({ active: "true", closed: "false", limit: String(ids.length) });
  for (const id of ids) if (conditionPattern.test(id)) query.append("condition_ids", id);
  if (!query.has("condition_ids")) return [];
  const { value } = await jsonSource<PolyMarket[]>(gamma + "/markets?" + query, listingTtl);
  const requested = new Set(ids);
  return value.flatMap((raw) => {
    if (!requested.has(raw.conditionId) || !raw.active || raw.closed || !raw.acceptingOrders) return [];
    const event = raw.events?.[0];
    const market = event && polyMarket(raw, event.slug, catalogTags.find(([tag]) => event.tags?.some(({ slug }) => slug === tag))?.[1] ?? "Markets");
    return market ? [market] : [];
  });
}

function addEvent(items: Market[], cards: Record<string, MarketCardDetails>, choices: Choice[], title?: string,
  imageUrl: string | null = null, volume: number | null = null, limit?: number) {
  const options = [...new Map(choices.map((choice) => [choice.market.id, choice])).values()]
    .sort((a, b) => b.market.volume24h - a.market.volume24h).slice(0, limit);
  const lead = options[0]?.market;
  if (!lead) return;
  const heading = typeof title === "string" ? title.trim() : "";
  const grouped = heading && options.length > 1;
  const counts = new Map<string, number>();
  for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);
  items.push(lead);
  cards[marketKey(lead)] = {
    title: grouped ? heading : lead.title,
    imageUrl,
    volume24h: grouped && volume !== null && volume >= 0 ? volume : null,
    options: grouped ? options.map(({ label, market }) => ({ label: label && counts.get(label) === 1 ? label : market.title, market })) : [],
  };
}

const catalogLimit = 32;
async function readCatalogVenue(name: CatalogSource, cursor: string) {
  const markets: Market[] = [];
  const cards: MarketCatalogPage["cards"] = {};
  if (name === "Kalshi combos") {
    const query = new URLSearchParams({ status: "open", mve_filter: "only", limit: String(catalogLimit) });
    if (cursor) query.set("cursor", cursor);
    const { value, delayed } = await jsonSource<{ markets: KalshiMarket[]; cursor: string }>(kalshi + "/markets?" + query, listingTtl, listingFallback);
    for (const raw of value.markets) {
      const market = raw.status === "active" ? kalshiMarket(raw, "Combos") : null;
      if (market && active(market)) markets.push(market);
    }
    return { markets, cards, venue: { name, state: delayed ? "delayed" as const : "current" as const,
      next: value.cursor && value.cursor !== cursor ? value.cursor : null } };
  }
  if (name === "Kalshi") {
    const query = new URLSearchParams({ status: "open", with_nested_markets: "true", limit: String(catalogLimit) });
    if (cursor) query.set("cursor", cursor);
    const { value, delayed } = await jsonSource<{ events: KalshiEvent[]; cursor: string }>(kalshi + "/events?" + query, listingTtl, listingFallback);
    for (const event of value.events) {
      const sourceCategory = typeof event.category === "string" ? event.category.trim() : "";
      const category = (Object.hasOwn(kalshiCategories, sourceCategory) ? kalshiCategories[sourceCategory] : sourceCategory) || "Other";
      const choices = (event.markets ?? []).flatMap((raw) => {
        if (raw.status !== "active") return [];
        const market = kalshiMarket(raw, category);
        return market && active(market) ? [{ label: typeof raw.yes_sub_title === "string" ? raw.yes_sub_title.trim() : "", market }] : [];
      });
      addEvent(markets, cards, choices, event.title);
    }
    return { markets, cards, venue: { name, state: delayed ? "delayed" as const : "current" as const,
      next: value.cursor && value.cursor !== cursor ? value.cursor : null } };
  }

  const query = new URLSearchParams({ active: "true", closed: "false", limit: String(catalogLimit),
    order: "volume24hr", ascending: "false" });
  if (cursor) query.set("after_cursor", cursor);
  const { value, delayed } = await jsonSource<{ events: PolyEvent[]; next_cursor?: string }>(gamma + "/events/keyset?" + query, listingTtl, listingFallback);
  for (const event of value.events) {
    const category = catalogTags.find(([tag]) => event.tags?.some(({ slug }) => slug === tag))?.[1] ?? "Other";
    addEvent(markets, cards, polyChoices(event, category), event.title, polyArtwork(event.icon, event.image), numeric(event.volume24hr));
  }
  return { markets, cards, venue: { name, state: delayed ? "delayed" as const : "current" as const,
    next: value.next_cursor && value.next_cursor !== cursor ? value.next_cursor : null } };
}

export async function readMarketCatalog(cursors: [CatalogSource, string][]): Promise<MarketCatalogPage> {
  const results = await Promise.all(cursors.map(async ([name, cursor]) => {
    try {
      return await readCatalogVenue(name, cursor);
    } catch {
      return { markets: [], cards: {}, venue: { name, state: "unavailable" as const, next: cursor } };
    }
  }));
  return {
    markets: results.flatMap((result) => result.markets),
    cards: Object.assign({}, ...results.map((result) => result.cards)),
    venues: results.map((result) => result.venue),
  };
}

async function searchPolyMarkets(query: string): Promise<DiscoveryCandidate[]> {
  const params = new URLSearchParams({ q: query, limit_per_type: "12", search_profiles: "false", search_tags: "false" });
  const { value } = await jsonSource<{ events?: PolyEvent[] }>(gamma + "/public-search?" + params, listingTtl);
  return (value.events ?? []).filter((event) => !event.closed).flatMap((event) => polyChoices(event, "Markets"));
}

async function searchKalshiMarkets(query: string, headline: string): Promise<DiscoveryCandidate[]> {
  const { value: index } = await readSource(kalshi + "/series", 3_600_000, async (response) => {
    const { series }: { series: { ticker: string; title: string; category: string }[] } = await response.json();
    return series.map(({ ticker, title, category }) => ({ ticker, title, category }));
  });
  const relevant = rankMarkets(index, query, headline, ({ title }) => title, true).slice(0, 3);
  const closeWindow = discoveryCloseWindow(query);
  const found = await Promise.all(relevant.map(async ({ item: { ticker, category } }) => {
    if (!kalshiId.test(ticker)) return [];
    const params = new URLSearchParams({ status: "open", limit: "50", series_ticker: ticker, ...closeWindow });
    const { value } = await jsonSource<{ markets: KalshiMarket[] }>(kalshi + "/markets?" + params, listingTtl);
    return value.markets.flatMap((raw) => {
      const market = raw.status === "active" ? kalshiMarket(raw, category) : null;
      return market && active(market) ? [{ market, rule: raw.rules_primary }] : [];
    });
  }));
  return found.flat();
}

export async function discoverMarkets(query: string, headline: string): Promise<DiscoveryResult> {
  const names = ["Kalshi", "Polymarket"] as const;
  const results = await Promise.allSettled([searchKalshiMarkets(query, headline), searchPolyMarkets(query)]);
  const unique = new Map(results.flatMap((result) => result.status === "fulfilled" ? result.value : [])
    .map((candidate) => [marketKey(candidate.market), candidate]));
  const ranked = rankMarkets([...unique.values()], query, headline, ({ market }) => market.title);
  const relevant = ranked.some(({ contextHits }) => contextHits > 0) ? ranked.filter(({ contextHits }) => contextHits > 0) : ranked;
  return { query, checked: names.filter((_, index) => results[index].status === "fulfilled"),
    unavailable: names.filter((_, index) => results[index].status === "rejected"), related: Boolean(headline),
    matches: relevant.slice(0, 3).map(({ item: { market: { venue, id, title, outcome, url }, rule } }) => {
      const paragraph = typeof rule === "string" ? rule.trim().split(/\n\s*\n/, 1)[0] : "";
      return { venue, id, title, outcome, url, rule: paragraph.length <= 230 ? paragraph : paragraph.slice(0, 229).trimEnd() + "…" };
    }) };
}

function levels(rows: [unknown, unknown][], descending: boolean): Level[] {
  return rows.flatMap(([rawPrice, rawSize]) => {
    const price = probability(rawPrice);
    const size = numeric(rawSize);
    return price === null || price <= 0 || price >= 1 || size === null || size <= 0 ? [] : [{ price, size }];
  }).sort((a, b) => descending ? b.price - a.price : a.price - b.price).slice(0, 20);
}

function point(time: unknown, value: unknown, volume?: unknown): Point[] {
  const timestamp = numeric(time);
  const price = probability(value);
  if (timestamp === null || timestamp <= 0 || price === null) return [];
  return [{ time: timestamp, price, volume: numeric(volume) ?? undefined }];
}

function completedKalshiPoints(rows: { end_period_ts: number; price?: { close_dollars?: string }; volume_fp?: string }[]) {
  return rows.flatMap((row) => {
    if (!Number.isInteger(row.end_period_ts) || row.end_period_ts * 1000 > Date.now()) return [];
    const volume = numeric(row.volume_fp);
    const price = probability(row.price?.close_dollars);
    if (volume === null || volume < 0) return point(row.end_period_ts, price);
    return [{ time: row.end_period_ts, price: price ?? null, volume }];
  }).sort((a, b) => a.time - b.time);
}

async function readKalshiHistory(id: string, seriesId: string) {
  if (!kalshiId.test(seriesId)) throw new Error("Invalid Kalshi series");
  const end = Math.floor(Date.now() / 3_600_000) * 3600;
  const { value } = await jsonSource<{
    candlesticks: { end_period_ts: number; price?: { close_dollars?: string }; volume_fp?: string }[];
  }>(kalshi + "/series/" + seriesId + "/markets/" + id + "/candlesticks?period_interval=60&start_ts=" +
    (end - 86400) + "&end_ts=" + (end + 3600), historyTtl);
  return completedKalshiPoints(value.candlesticks);
}

function chartPoints(rows: Point[], start: number, end: number): ChartPoint[] {
  const valid = rows.flatMap(({ time, price }) => Number.isInteger(time) && time >= start && time <= end &&
    price !== null && probability(price) !== null ? [[time, { time, price }] as const] : []);
  return [...new Map(valid).values()].sort((a, b) => a.time - b.time).slice(-1600);
}

export async function readChartHistory(venue: Venue, ids: string[], range: ChartRange, binary: boolean): Promise<MarketHistory> {
  const rangeSpec = chartRanges[range];
  const cadence = (venue === "Kalshi" ? rangeSpec.kalshi : rangeSpec.poly) * 60;
  const now = Math.floor(Date.now() / 1000);
  const end = Math.floor(now / (venue === "Kalshi" ? cadence : 60)) * (venue === "Kalshi" ? cadence : 60);
  const start = end - rangeSpec.seconds;
  const results = await Promise.allSettled(ids.map(async (id): Promise<ChartLine[]> => {
    if (venue === "Kalshi") {
      if (!kalshiId.test(id)) throw new Error("Invalid market");
      const seriesId = id.split("-")[0];
      const query = new URLSearchParams({ period_interval: String(rangeSpec.kalshi), start_ts: String(start), end_ts: String(end) });
      const { value } = await jsonSource<{ candlesticks: Parameters<typeof completedKalshiPoints>[0] }>(
        `${kalshi}/series/${seriesId}/markets/${id}/candlesticks?${query}`, historyTtl);
      const points = chartPoints(completedKalshiPoints(value.candlesticks), start, end);
      const yes: ChartLine = { id, index: 0, label: "Yes", latest: null, points, basis: "observed" };
      return binary ? [yes, { ...yes, index: 1, label: "No (implied)", basis: "implied",
        points: points.map(({ time, price }) => ({ time, price: Number((1 - price).toFixed(4)) })) }] : [yes];
    }
    if (!conditionPattern.test(id)) throw new Error("Invalid market");
    const { value } = await jsonSource<PolyMarket[]>(gamma + "/markets?condition_ids=" + id + "&limit=1", bookTtl);
    const raw = value.find((market) => market.conditionId === id);
    if (!raw) throw new Error("Unknown market");
    const outcomes = asStrings(raw.outcomes);
    const prices = asStrings(raw.outcomePrices).map(probability);
    const tokens = asStrings(raw.clobTokenIds).slice(0, binary ? 2 : 1);
    return Promise.all(tokens.map(async (token, index): Promise<ChartLine> => {
      if (!/^\d{1,80}$/.test(token) || !outcomes[index]) throw new Error("Invalid outcome token");
      const query = new URLSearchParams({ market: token, startTs: String(start), endTs: String(end), fidelity: String(rangeSpec.poly) });
      const { value } = await jsonSource<{ history: { t: number; p: number }[] }>(clob + "/prices-history?" + query, historyTtl);
      return { id, index, label: outcomes[index], latest: prices[index] ?? null, basis: "observed",
        points: chartPoints(value.history.flatMap(({ t, p }) => point(t, p)), start, end) };
    }));
  }));
  return {
    start, end, cadence,
    lines: results.flatMap((result) => result.status === "fulfilled" ? result.value : []),
    unavailable: results.flatMap((result, index) => result.status === "rejected" ? [ids[index]] : []),
  };
}

export async function readVolumeSignals(watched: string[] = []): Promise<VolumeSignal[]> {
  const { items } = await listKalshi();
  const categories = new Set<string>();
  const candidates = items.filter((market) => {
    if (categories.has(market.category)) return false;
    categories.add(market.category);
    return true;
  }).slice(0, 5);
  const seriesById = new Map(candidates.map(({ id, eventId }) => [id, eventId.split("-")[0]]));
  for (const id of watched.slice(0, 10)) {
    if (kalshiId.test(id) && !seriesById.has(id)) seriesById.set(id, id.split("-")[0]);
  }
  const outcomes = await Promise.allSettled([...seriesById].map(async ([id, seriesId]) => {
    const points = await readKalshiHistory(id, seriesId);
    const signal = findVolumeRush(points, Date.now());
    if (!signal) return null;
    const first = points.find(({ time }) => time === signal.end - 3600)?.price;
    const last = points.find(({ time }) => time === signal.end)?.price;
    return { id, ...signal, priceChange: first != null && last != null ? last - first : undefined };
  }));
  return outcomes.flatMap((outcome) => outcome.status === "fulfilled" && outcome.value ? [outcome.value] : [])
    .sort((a, b) => b.ratio - a.ratio);
}

type Sources = { name: string; url: string }[];
const normalizeSources = (rows: { name: string; url: string }[]): Sources => rows.flatMap(({ name, url }) => {
  const link = httpsLink(url);
  return link ? [{ name, url: link }] : [];
});
const iso = (received: number) => new Date(received).toISOString();
const valueOr = <T>(result: PromiseSettledResult<T>, fallback: T) => result.status === "fulfilled" ? result.value : fallback;

export async function kalshiDetail(id: string): Promise<MarketDetail | null> {
  if (!kalshiId.test(id)) return null;
  const endpoint = kalshi + "/markets/" + id;
  const { value: { market: raw } } = await jsonSource<{ market: KalshiMarket }>(endpoint, bookTtl);
  if (raw.ticker !== id) return null;
  const seriesId = raw.event_ticker.split("-")[0];
  const market = kalshiMarket(raw, series.find(([ticker]) => ticker === seriesId)?.[1] ?? "Markets");
  if (!market) return null;

  const [book, history, sources] = await Promise.allSettled([
    raw.status === "active" && active(market) ? jsonSource<{ orderbook_fp: { yes_dollars: [string, string][]; no_dollars: [string, string][] } }>(
      endpoint + "/orderbook?depth=20", bookTtl,
    ).then(({ value, received }) => ({
      bids: levels(value.orderbook_fp.yes_dollars ?? [], true),
      asks: levels((value.orderbook_fp.no_dollars ?? []).map(([price, size]) => [
        numeric(price) === null ? null : Number((1 - Number(price)).toFixed(4)), size,
      ]), false),
      fetchedAt: iso(received),
      publishedAt: null,
    })) : Promise.resolve(null),
    readKalshiHistory(id, seriesId),
    jsonSource<{ series: { settlement_sources?: Sources } }>(kalshi + "/series/" + seriesId, 600_000)
      .then(({ value }) => normalizeSources(value.series.settlement_sources ?? [])),
  ]);
  const result = raw.status === "finalized" ? raw.result === "yes" ? 1 : raw.result === "no" ? 0 : undefined : undefined;
  const settlement = raw.status === "finalized" && raw.result === "scalar" && typeof raw.settlement_value_dollars === "string" && raw.settlement_value_dollars.trim()
    ? probability(raw.settlement_value_dollars) : null;
  return {
    market,
    rules: [raw.rules_primary, raw.rules_secondary].filter(Boolean).join("\n\n"),
    resolutionSources: valueOr(sources, []),
    book: valueOr(book, null),
    history: valueOr(history, []),
    marketClosed: !active(market) || ["closed", "determined", "finalized", "settled"].includes(raw.status),
    venueResult: result,
    venueSettlementMark: result !== undefined ? result * 10_000 : settlement === null ? undefined : Math.round(settlement * 10_000),
  };
}

export async function polyDetail(id: string, requestedOutcome?: "Yes" | "No"): Promise<MarketDetail | null> {
  if (!conditionPattern.test(id)) return null;
  const { value } = await jsonSource<PolyMarket[]>(gamma + "/markets?condition_ids=" + id + "&limit=1", bookTtl);
  const raw = value[0];
  if (!raw || raw.conditionId !== id) return null;
  const event = raw.events?.[0];
  const category = tags.find(([tag]) => event?.tags?.some((item) => item.slug === tag))?.[1] ?? "Markets";
  const market = polyMarket(raw, event?.slug ?? raw.slug, category);
  const outcomes = asStrings(raw.outcomes);
  if (requestedOutcome && !(outcomes.length === 2 && outcomes.includes("Yes") && outcomes.includes("No"))) return null;
  const index = requestedOutcome ? outcomes.indexOf(requestedOutcome) : 0;
  const token = asStrings(raw.clobTokenIds)[index];
  if (!market || !/^\d{1,80}$/.test(token)) return null;
  const [book, history] = await Promise.allSettled([
    raw.active && !raw.closed && raw.acceptingOrders && active(market)
      ? readSource(clob + "/book?token_id=" + token, bookTtl, async (response) => ({
        snapshot: await response.json() as PolyBook,
        servedAt: Date.parse(response.headers.get("date") ?? ""),
        age: numeric(response.headers.get("age") ?? 0),
      })).then(({ value: { snapshot, servedAt, age }, received }) => {
        if (snapshot.market !== id || snapshot.asset_id !== token) return null;
        const timestamp = numeric(snapshot.timestamp);
        if (timestamp === null || timestamp <= 0 || timestamp > received + 5_000 ||
            !Number.isFinite(servedAt) || servedAt > received + 5_000 || age === null || !Number.isSafeInteger(age) || age < 0) return null;
        // The book timestamp stays fixed while its levels are unchanged. HTTP Date and Age bound the most recent observation.
        const observed = Math.min(servedAt, received - age * 1000);
        if (observed <= 0) return null;
        return {
          bids: levels(snapshot.bids.map(({ price, size }) => [price, size]), true),
          asks: levels(snapshot.asks.map(({ price, size }) => [price, size]), false),
          fetchedAt: iso(received),
          publishedAt: iso(observed),
        };
      }) : Promise.resolve(null),
    jsonSource<{ history: { t: number; p: number }[] }>(
      clob + "/prices-history?interval=1d&fidelity=30&market=" + token, historyTtl,
    ).then(({ value }) => value.history.flatMap(({ t, p }) => point(t, p)).sort((a, b) => a.time - b.time)),
  ]);
  const prices = asStrings(raw.outcomePrices).map(probability);
  const primary = prices[index], complement = prices[1 - index];
  const tokens = asStrings(raw.clobTokenIds);
  const positions = asStrings(raw.positionIds ?? "");
  const outcomeAsset = (name: string) => {
    const option = outcomes.indexOf(name);
    const token = tokens[option], position = positions[option];
    return /^\d{1,80}$/.test(token) ? { token, ...(/^\d{1,80}$/.test(position) && { position }) } : null;
  };
  const yes = outcomeAsset("Yes"), no = outcomeAsset("No");
  const settled = raw.closed && raw.umaResolutionStatus === "resolved" && primary !== null && complement !== null &&
    primary !== undefined && complement !== undefined && Math.abs(primary + complement - 1) < 1e-8 ? primary : undefined;
  return {
    market: requestedOutcome ? { ...market, outcome: requestedOutcome, price: primary } : market,
    rules: raw.description ?? "",
    resolutionSources: normalizeSources([{ name: "Polymarket’s named source", url: raw.resolutionSource ?? "" }]),
    book: valueOr(book, null),
    history: valueOr(history, []),
    venueOutcomes: raw.active && !raw.closed && raw.acceptingOrders && active(market) && outcomes.length === 2 && yes && no && yes.token !== no.token
      ? { yes, no } : undefined,
    marketClosed: raw.closed || !active(market),
    venueResult: settled === 0 || settled === 1 ? settled : undefined,
    venueSettlementMark: settled === undefined ? undefined : Math.round(settled * 10_000),
  };
}

export async function polyEventMarkets(slug: string) {
  if (!slugPattern.test(slug)) return [];
  const { value } = await jsonSource<PolyEvent>(gamma + "/events/slug/" + slug, listingTtl);
  if (value.slug !== slug || !Array.isArray(value.markets)) return [];
  return value.markets.slice(0, 100).flatMap(raw => {
    const market = polyMarket(raw, slug, "Markets");
    const outcomes = asStrings(raw.outcomes);
    if (!market || outcomes.length !== 2 || !outcomes.includes("Yes") || !outcomes.includes("No")) return [];
    return [{ market, rules: raw.description ?? "", marketClosed: raw.closed || !raw.active || !raw.acceptingOrders || !active(market),
      resolutionSources: normalizeSources([{ name: "Polymarket’s named source", url: raw.resolutionSource ?? "" }]) }];
  });
}
