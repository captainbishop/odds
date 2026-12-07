import { askAgentModel, askQwen } from "./agent-model.ts";
import type { AgentModelReply, AgentModelTurn } from "./agent-model.ts";
import { readMarkets, readNewMarkets, readOpenPolyMarkets, readVolumeSignals } from "./markets.ts";
import { isPolyWallet } from "./portfolio.ts";
import { marketKey } from "./types.ts";
import type { Market, MarketBrief, SignalKind } from "./types.ts";
import { jsonSource, numeric, probability } from "./upstream.ts";

const dataApi = "https://data-api.polymarket.com/v2/";
const minute = 60_000;
const hour = 60 * minute;
const number = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const volume = (market: Market) => market.volumeUnit === "USD" ? `$${number.format(market.volume24h)} in reported volume` : `${number.format(market.volume24h)} contracts traded`;
const source = (market: Market) => ({ label: market.venue, url: market.url });

export function signalFocus(prompt: string): SignalKind | "all" | null {
  if (/\b(?:insider\w*|suspicious|unusual|anomal\w*|whale\s+flow)\b/i.test(prompt)) return "unusual";
  if (/\b(?:wallets?|top (?:bettors?|traders?)|leaderboard|whales?)\b/i.test(prompt) && /\b(?:wallets?|bet\w*|trad\w*|follow|track|leaderboard)\b/i.test(prompt)) return "wallet";
  if (/\b(?:volume|bet|trading)\s+(?:rush\w*|spikes?|surges?)\b/i.test(prompt)) return "rush";
  if (/\b(?:new|recently listed|just opened|fresh)\s+(?:prediction )?markets?\b/i.test(prompt)) return "new";
  if (/\b(?:trending|what[’']?s hot|most traded|most active)\b/i.test(prompt)) return "trending";
  if (/\b(?:what[’']?s happening|market signals|market activity|market brief)\b/i.test(prompt)) return "all";
  return null;
}

async function rankedWalletBriefs(now: number): Promise<MarketBrief[]> {
  type Row = Record<string, unknown>;
  const board = await jsonSource<{ data: Row[] }>(dataApi + "leaderboard?time_period=MONTH&order_by=PNL&limit=8", 5 * minute);
  const ranked = board.value.data.flatMap((row) => {
    const rank = numeric(row.rank);
    if (typeof row.user_id !== "string" || !isPolyWallet(row.user_id) || rank === null || !Number.isInteger(rank) || rank < 1 || rank > 8) return [];
    const wallet = row.user_id.toLowerCase();
    const label = typeof row.user_name === "string" && row.user_name.trim() ? row.user_name.trim().slice(0, 40) : wallet.slice(0, 8) + "…";
    const linked = row.verified === true && typeof row.x_username === "string" && /^\w{1,15}$/.test(row.x_username) ? row.x_username : null;
    return [{ wallet, rank, label, linked }];
  });
  const batches = await Promise.allSettled(ranked.map(async (trader) => {
    const trades = await jsonSource<{ data: Row[] }>(dataApi + `trades?user=${trader.wallet}&limit=40`, minute);
    return trades.value.data.flatMap((row) => {
      const { condition_id: id, proxy_wallet: wallet, transaction_hash: hash, side, outcome } = row;
      const size = numeric(row.size), price = probability(row.price), timestamp = numeric(row.timestamp);
      if (typeof wallet !== "string" || !isPolyWallet(wallet) || wallet.toLowerCase() !== trader.wallet || typeof id !== "string" || !/^0x[0-9a-f]{64}$/i.test(id) ||
          typeof hash !== "string" || !/^0x[0-9a-f]{64}$/i.test(hash) || (side !== "BUY" && side !== "SELL") ||
          typeof outcome !== "string" || !outcome.trim() || size === null || price === null || timestamp === null ||
          timestamp * 1000 > now + minute || timestamp * 1000 < now - 6 * hour || size * price < 500) return [];
      return [{ trader, id, hash, amount: size * price, price, timestamp, outcome: outcome.slice(0, 55), side }];
    });
  }));
  const checked = new Set<string>();
  const trades = batches.flatMap((result) => result.status === "fulfilled" ? result.value : []).sort((a, b) => b.amount - a.amount).filter(({ trader, id }) => {
    const key = trader.wallet + ":" + id;
    if (checked.has(key)) return false;
    checked.add(key);
    return true;
  }).slice(0, 12);
  const markets = new Map((await readOpenPolyMarkets([...new Set(trades.map(({ id }) => id))])).map((market) => [market.id, market]));
  const featuredWallets = new Set<string>();
  return trades.flatMap(({ trader, id, hash, amount, price, timestamp, outcome, side }) => {
    const market = markets.get(id);
    if (!market || featuredWallets.has(trader.wallet)) return [];
    featuredWallets.add(trader.wallet);
    const at = new Date(timestamp * 1000).toISOString().slice(11, 16) + " UTC";
    return [{ id: `${marketKey(market)}:wallet:${trader.wallet}`, kind: "wallet" as const, market, profile: "https://polymarket.com/profile/" + trader.wallet,
      observation: `${trader.label} (#${trader.rank} by monthly Polymarket P&L) ${side === "BUY" ? "bought" : "sold"} ${outcome} at ${number.format(price * 100)}¢ for about ${number.format(amount)} USDC at ${at}.${trader.linked ? ` Polymarket links this profile to @${trader.linked}.` : ""}`,
      check: "Compare the fill price with the current quote. The public fill doesn’t show the wallet’s full exposure or why it traded.",
      source: { label: "Public fill on PolygonScan", url: "https://polygonscan.com/tx/" + hash } }];
  }).slice(0, 3);
}

async function collectBriefs(now: number): Promise<MarketBrief[]> {
  const [listings, signals, newMarkets, wallets] = await Promise.all([
    readMarkets(), readVolumeSignals(), readNewMarkets(now), rankedWalletBriefs(now).catch(() => []),
  ]);
  const candidates: MarketBrief[] = [];
  const add = (kind: SignalKind, market: Market, observation: string, check: string) => {
    candidates.push({ id: `${marketKey(market)}:${kind}`, kind, market, observation, check, source: source(market) });
  };
  const kalshi = listings.find(({ name }) => name === "Kalshi");
  for (const signal of signals.slice(0, 3)) {
    const market = kalshi?.items.find(({ id }) => signal.id === id);
    if (!market || signal.end * 1000 < now - 2 * hour) continue;
    const at = new Date(signal.end * 1000).toISOString().slice(11, 16) + " UTC";
    const observation = `${number.format(signal.latest)} contracts in the hour to ${at}, ${number.format(signal.ratio)}× its previous 12-hour median.`;
    add("rush", market, observation, "Look at the venue’s trades and book depth to see whether the spike is still moving prices.");
    if (Math.abs(signal.priceChange ?? 0) >= 0.08) {
      add("unusual", market, observation + ` The closing price moved ${number.format(signal.priceChange! * 100)}¢ over that hour.`,
        "A spike and a price move show unusual activity. Check the timing against public news, and use trade-level evidence before attributing the move to anyone.");
    }
  }
  for (const venue of listings) {
    if (venue.state === "unavailable") continue;
    const events = new Set<string>();
    for (const market of venue.items) {
      if (events.has(market.eventId) || market.volume24h <= 0) continue;
      events.add(market.eventId);
      add("trending", market, `${volume(market)} over 24 hours in the ${venue.name} markets tracked by Odds${venue.state === "delayed" ? " (partial or delayed coverage)" : ""}.`,
        "Check current depth and spread. Turnover alone doesn’t show which side has the better price.");
      if (events.size === 2) break;
    }
  }
  for (const venue of ["Kalshi", "Polymarket"]) {
    const market = newMarkets.filter((item) => {
      const age = now - Date.parse(item.createdAt ?? "");
      return item.venue === venue && age >= 0 && age <= 24 * hour && item.volume24h >= 500 && Date.parse(item.closeAt ?? "") > now + hour;
    }).sort((a, b) => b.volume24h - a.volume24h)[0];
    if (!market) continue;
    const hours = Math.max(1, Math.ceil((now - Date.parse(market.createdAt!)) / hour));
    add("new", market, `${market.venue} created this contract within the past ${hours === 1 ? "hour" : `${hours} hours`}. It’s open and has ${volume(market)} so far.`,
      "Read the settlement rule and check the spread before relying on a price from a newly listed market.");
  }
  return [...candidates, ...wallets];
}

const rankInstruction = "You edit an Odds prediction-market feed. Rank candidate cards for the request using only their evidence. Prefer stronger activity, a clear market and different signal kinds. For unusual activity, use the observed metrics and never infer insider information or identities. Output only a JSON array of up to six candidate numbers without duplicates, most relevant first.";

type Ranking = { items: MarketBrief[]; rankedByQwen: boolean };

async function rankBriefs(candidates: MarketBrief[], request: string, deadline: number, turn?: AgentModelTurn): Promise<Ranking> {
  if (!candidates.length) return { items: candidates, rankedByQwen: false };
  const cards = candidates.map(({ kind, market, observation }, index) => ({ n: index + 1, kind, market: market.title.slice(0, 95), observation: observation.slice(0, 160) }));
  const input = { request: request.slice(0, 250), cards };
  const remaining = Math.min(4500, deadline - Date.now());
  const select = ({ content, provider }: AgentModelReply) => {
    if (!Array.isArray(content) || !content.length || content.length > 6 || new Set(content).size !== content.length ||
        !content.every(n => Number.isInteger(n) && n >= 1 && n <= candidates.length)) return null;
    const ranked = content.map(n => candidates[n - 1]);
    return { items: [...ranked, ...candidates.filter(candidate => !ranked.includes(candidate))], rankedByQwen: provider !== "gemini" };
  };
  const ranking = turn
    ? await askAgentModel(rankInstruction, input, remaining, 72, false, { turn, select })
    : await askQwen(rankInstruction, input, remaining).then(reply => reply && select(reply));
  return ranking ?? { items: candidates, rankedByQwen: false };
}

function briefsForFocus(items: MarketBrief[], focus: SignalKind | "all") {
  return focus === "all" ? items : items.filter(({ kind }) => kind === focus || (focus === "rush" && kind === "unusual"));
}

let cached: { expires: number; candidates: Promise<MarketBrief[]>; desk?: Promise<Ranking> } | undefined;

export async function readMarketBriefs(focus: SignalKind | "all" = "all", prompt?: string, deadline = Date.now() + 16_000, turn?: AgentModelTurn) {
  if (!cached || cached.expires <= Date.now()) {
    const now = Date.now();
    cached = { expires: now + minute, candidates: collectBriefs(now) };
  }
  if (prompt) return rankBriefs(briefsForFocus(await cached.candidates, focus), prompt, deadline, turn ?? {});
  const desk = await (cached.desk ??= cached.candidates.then(candidates => rankBriefs(candidates, "What’s happening across prediction markets?", deadline)));
  return { items: briefsForFocus(desk.items, focus), rankedByQwen: desk.rankedByQwen };
}
