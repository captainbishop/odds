import type { Level, Market, MarketDetail, Point, VolumeSignal } from "./types";
import { findVolumeRush } from "./review";
import { httpsLink, isoTime, jsonSource, listingFallback, listingTtl, numeric, probability } from "./upstream";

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
  last_price_dollars?: string;
  volume_24h_fp?: string;
  close_time?: string;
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
  volume24hr?: number;
  endDate?: string;
  resolutionSource?: string;
  description?: string;
  events?: { slug: string; tags?: { slug: string }[] }[];
  active: boolean;
  closed: boolean;
  acceptingOrders?: boolean;
};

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
    const { value, delayed } = await jsonSource<{ slug: string; markets?: PolyMarket[] }[]>(
      gamma + "/events?active=true&closed=false&limit=7&order=volume24hr&ascending=false&tag_slug=" + tag,
      listingTtl, listingFallback,
    );
    const items = value.flatMap((event) => (event.markets ?? [])
      .filter((raw) => raw.active && !raw.closed && raw.acceptingOrders)
      .map((raw) => polyMarket(raw, event.slug, category))
      .filter((market): market is Market => market !== null && active(market) && market.volume24h > 0)
      .sort((a, b) => b.volume24h - a.volume24h).slice(0, 1));
    return { delayed, items: items.slice(0, 3) };
  }));
  return summarizeListing("Polymarket", batches);
}

function summarizeListing(name: string, batches: PromiseSettledResult<{ delayed: boolean; items: Market[] }>[]) {
  const results = batches.flatMap((batch) => batch.status === "fulfilled" ? [batch.value] : []);
  const items = new Map<string, Market>();
  for (const result of results) for (const market of result.items) if (!items.has(market.id)) items.set(market.id, market);
  return {
    name,
    state: results.length === 0 ? "unavailable" as const
      : results.length !== batches.length || results.some((result) => result.delayed) ? "delayed" as const : "current" as const,
    items: [...items.values()].sort((a, b) => b.volume24h - a.volume24h),
  };
}

export function readMarkets() {
  return Promise.all([listKalshi(), listPoly()]);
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
    return signal ? { id, ...signal } : null;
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
  return {
    market,
    rules: [raw.rules_primary, raw.rules_secondary].filter(Boolean).join("\n\n"),
    resolutionSources: valueOr(sources, []),
    book: valueOr(book, null),
    history: valueOr(history, []),
  };
}

export async function polyDetail(id: string): Promise<MarketDetail | null> {
  if (!conditionPattern.test(id)) return null;
  const { value } = await jsonSource<PolyMarket[]>(gamma + "/markets?condition_ids=" + id + "&limit=1", bookTtl);
  const raw = value[0];
  if (!raw || raw.conditionId !== id) return null;
  const event = raw.events?.[0];
  const category = tags.find(([tag]) => event?.tags?.some((item) => item.slug === tag))?.[1] ?? "Markets";
  const market = polyMarket(raw, event?.slug ?? raw.slug, category);
  const token = asStrings(raw.clobTokenIds)[0];
  if (!market || !/^\d{1,80}$/.test(token)) return null;
  const [book, history] = await Promise.allSettled([
    raw.active && !raw.closed && raw.acceptingOrders && active(market)
      ? jsonSource<{ market: string; asset_id: string; timestamp?: string; bids: { price: string; size: string }[]; asks: { price: string; size: string }[] }>(
        clob + "/book?token_id=" + token, bookTtl,
      ).then(({ value, received }) => {
        if (value.market !== id || value.asset_id !== token) return null;
        const timestamp = numeric(value.timestamp);
        if (timestamp === null || timestamp <= 0 || timestamp > received + 5_000) return null;
        return {
          bids: levels(value.bids.map(({ price, size }) => [price, size]), true),
          asks: levels(value.asks.map(({ price, size }) => [price, size]), false),
          fetchedAt: iso(received),
          publishedAt: iso(timestamp),
        };
      }) : Promise.resolve(null),
    jsonSource<{ history: { t: number; p: number }[] }>(
      clob + "/prices-history?interval=1d&fidelity=30&market=" + token, historyTtl,
    ).then(({ value }) => value.history.flatMap(({ t, p }) => point(t, p)).sort((a, b) => a.time - b.time)),
  ]);
  return {
    market,
    rules: raw.description ?? "",
    resolutionSources: normalizeSources([{ name: "Polymarket’s named source", url: raw.resolutionSource ?? "" }]),
    book: valueOr(book, null),
    history: valueOr(history, []),
  };
}
