import { findVolumeRush, reviewDepth, satisfiesEntryLimit } from "./review.ts";
import type { MarketBrief, MarketDetail, Story } from "./types.ts";
import type { DiscoveryResult, MarketMatch } from "./market-discovery.ts";
import type { QwenProvider } from "./agent-model.ts";
import type { AgentTradeIntent, MarketFocus } from "./agent-trade-intent.ts";
import { openingCollateral, positionProtection } from "./position-protocol.ts";
import type { PositionLeverage } from "./position-protocol.ts";
import { isScenarioMarket } from "./scenario.ts";
import { formatSol, parseSol } from "./wallet-chain.ts";

export type TradeContext = { side: "up" | "down" | null; contracts: number | null; marginBudget?: string; entryLimit?: number; leverage?: PositionLeverage };

export type AgentEngine = "qwen" | "gemini";
export type AgentReply = {
  communityTrade?: import("./community-market.ts").CommunityTradeDraft;
  exchangeTrade?: import("./exchange-market.ts").ExchangeTradeDraft;
  title: string;
  points: string[];
  answer?: string;
  evidence: { label: string; url: string }[];
  markets?: MarketMatch[];
  marketLookup?: { query: string; interpretedBy?: AgentEngine };
  briefs?: MarketBrief[];
  explanationEngine?: AgentEngine;
  routingEngine?: AgentEngine;
  storyAnalysis?: "qwen" | "unavailable" | "insufficient";
  storyAnalysisProvider?: QwenProvider;
  tradeIntent?: AgentTradeIntent;
  communityCreate?: true;
  clientAction?: "portfolio" | "scenario";
};
export const mentionsOdds = (text: string) => /(?:^|[^\w@])@odds(?:agent)?\b/i.test(text);

const price = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const cents = (value: number) => price.format(value * 100) + "¢";
const dollar = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });
const utc = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export function answerMarketLookup(result: DiscoveryResult, story: Story | null): AgentReply {
  const { query, matches, checked, unavailable, related } = result;
  const points = [];
  if (matches.length && related) points.push("These open contracts mention the story’s subject. Check each settlement rule to see whether it covers the event reported here.");
  if (checked.length) points.push("Searched " + checked.map((venue) => venue === "Kalshi" ? "Kalshi’s series index" : venue).join(" and ") + " for “" + query + "”.");
  if (unavailable.length) points.push("Search was unavailable on " + unavailable.join(" and ") + ".");
  return {
    title: matches.length ? "Open markets for “" + query + "”" : checked.length ? "No matching open markets found" : "Market lookup unavailable",
    points, markets: matches, marketLookup: { query },
    evidence: story ? [{ label: story.source + " · Original story", url: story.url }] : [],
  };
}

export function answerOdds(prompt: string, detail: MarketDetail | null, story: Story | null, now: number, trade?: TradeContext,
  interpreted?: { focus: MarketFocus; side: "up" | "down" | null; contracts: number | null }): AgentReply {
  const evidence = story ? [{ label: story.source + " · Original story", url: story.url }] : [];
  if (!detail) {
    return story ? { title: "What I can check", points: [
      "I have the headline and its source. Ask whether there’s a market for this story, or attach a contract to check its rules, price history or risk.",
    ], evidence } : { title: "Give me a market or story", points: [
      "Attach a market to ask about price moves, liquidity, trade risk or resolution. Reply under a headline to inspect the source.",
    ], evidence };
  }

  const { market, rules, history, book, resolutionSources } = detail;
  evidence.push({ label: "Market on Odds", url: "/?" + new URLSearchParams({ view: "markets", venue: market.venue, market: market.id }) },
    ...resolutionSources.filter(({ url }) => url !== market.url).map(({ name, url }) => ({ label: name, url })));
  const points: string[] = [];
  const decision = interpreted?.focus === "decision";
  if (interpreted?.focus === "assessment") {
    points.push(`This contract tracks “${market.title}” on ${market.venue}. Its referenced outcome is ${market.outcome}.`);
    points.push("Live reference prices and recent price movement show what is being priced. They do not establish the chance of an outcome independently or demonstrate an edge.");
  }
  if (decision) {
    points.push("Current venue prices and depth describe the cost of exposure. They do not establish an independent probability or an advantage for either side.");
    if (!trade && detail.marketClosed) points.push("This market is closed.");
    else if (!trade && market.price !== null) points.push(`${market.venue} lists ${market.outcome} at ${cents(market.price)}. This reference price is not a fill quote.`);
  }
  const query = prompt.replace(/@odds(?:agent)?\b/gi, "").trim();
  if (interpreted ? interpreted.focus === "entry" : /\b(?:market order|limit order|entry limit|order type|slippage)\b/i.test(query)) {
    points.push("Market takes a fresh quote from visible depth. Limit can rest in escrow until the full selected size fits at the signed price or better. Cancel it while it is resting.");
  }
  if (interpreted ? interpreted.focus === "exit" : /\b(?:stop[- ]loss|take[- ]profit|tp\/sl|stop market|stop limit|reduce[- ]only)\b/i.test(query)) {
    points.push("An Odds take-profit or stop-loss closes the existing position once its configured trigger is reached. It uses a fresh reference mark, which can differ from the trigger price. A close cannot open a new position in the opposite direction.");
  }
  if (interpreted ? interpreted.focus === "features" : /\b(?:post[- ]only|trailing stop|twap|scale orders?)\b/i.test(query)) {
    points.push("Odds offers Market and resting Limit orders, fixed take-profit and stop-loss, and optional evidence-based thesis exits. The trade ticket calls out which actions require your signature.");
  }
  const risk = interpreted ? interpreted.focus === "risk" : /\b(liquidat\w*|risk\w*|margin|protect\w*|long|short|slippage|depth|liquidity|order ?book)\b/i.test(query);
  const ruleQuery = interpreted ? ["resolution", "decision", "assessment", "overview"].includes(interpreted.focus)
    : /\b(resolv\w*|settle\w*|rules?|source|criteria)\b/i.test(query);
  if (!decision && (!risk || (!interpreted && /thesis|market|odds/i.test(query)))) {
    const rush = market.venue === "Kalshi" ? findVolumeRush(history, now) : null;
    const priced = history.filter((point) => point.price !== null);
    if (priced.length >= 2) {
      const open = priced[0];
      const last = priced.at(-1)!;
      const move = last.price! > open.price! ? "rose" : last.price! < open.price! ? "fell" : "held steady";
      points.push(market.outcome + " " + move + " from " + cents(open.price!) + " to " + cents(last.price!) +
        " between " + utc.format(open.time * 1000) + " and " + utc.format(last.time * 1000) + " UTC in venue history.");
    } else if (market.price !== null) {
      points.push(market.venue + " lists " + market.outcome + " at " + cents(market.price) + ". Price history is unavailable for a reliable comparison.");
    }
    if (rush) {
      points.push("The last qualifying hour traded " + price.format(rush.latest) + " contracts, " +
        price.format(rush.ratio) + "× the preceding 12-hour median. That measures attention. Direction and cause are unconfirmed.");
    }
  }
  if (trade) {
    const { side, contracts, marginBudget, entryLimit, leverage } = trade;
    const limitLabel = side === "up" ? "maximum" : "minimum";
    if (entryLimit !== undefined && side) points.push(`Your ${limitLabel} entry is ${cents(entryLimit / 10_000)}. The ticket keeps that price while you wait.`);
    if (detail.marketClosed) {
      points.push("This market is closed.");
    } else if (!side || !contracts) {
      if (leverage !== 1 && !isScenarioMarket(market) && (interpreted ? interpreted.focus === "risk" : /\bprotect\w*|\breserve\b/i.test(query))) {
        points.push("At settlement, the funded reserve covers losses beyond your price margin up to its funded amount. Your margin remains at risk.");
      }
      points.push(entryLimit !== undefined && side && marginBudget ? "The ticket has no eligible size at this price and budget." :
        "Choose a side and enter a test SOL amount for an exposure estimate.");
    } else {
      const order = reviewDepth(book, side, contracts, now);
      const entry = order.status === "ready" ? Math.round(order.average * 10_000) : 0;
      if (entryLimit !== undefined && order.status === "ready" &&
          !satisfiesEntryLimit(side, Math.round(order.limit * 10_000), entryLimit)) {
        points.push(`This size reaches ${cents(order.limit)} in visible depth. The order is outside your entry limit.`);
      } else if (entry > 0 && entry < 10_000 && rules && order.status === "ready") {
        const scenario = isScenarioMarket(market);
        const terms = openingCollateral(entry, side, contracts, scenario, leverage);
        const direction = side === "up" ? "Long" : "Short";
        const budget = marginBudget ? parseSol(marginBudget) : null;
        const risk = positionProtection({ ...market, entry, side, contracts, leverage });
        points.push(`${direction} ${market.outcome} would enter near ${cents(entry / 10_000)} with ${formatSol(terms.trader)} test SOL for margin and the close fee.`);
        if (!scenario) points.push(`Isolated ${leverage ?? 2}× leverage on the price exposure. Your margin at risk before fees is ${formatSol(risk.priceMargin)} test SOL.`);
        points.push(`The worst visible fill is ${cents(order.limit)} for this size.`);
        if (risk.reserve > 0n) points.push(`The reserve starts covering losses at ${side === "up" ? "≤" : "≥"} ${cents(risk.firstCoveredMark / 10_000)}.`);
        if (budget !== null && terms.trader > budget) points.push("Current depth puts this size above your margin budget. Review a fresh quote.");
      } else points.push("I couldn’t price this order from fresh venue depth and settlement rules.");
    }
  } else if (risk) {
    const side = interpreted ? interpreted.side : /\bshort\b/i.test(query) ? "down" : "up";
    const requested = interpreted ? interpreted.contracts : query.match(/\b(\d+)\s+(?:unit|contract)s?\b/i)?.[1];
    const size = requested ? Number(requested) : 0;
    const order = side && size ? reviewDepth(book, side, size, now) : null;
    if (order?.status === "ready" && rules) {
      points.push((side === "up" ? "Long" : "Short") + " " + size + " contracts would use about " + cents(order.average) +
        " per contract in visible reference depth. The loss at " + (side === "up" ? "0¢" : "100¢") +
        " is " + dollar.format(order.boundaryLoss) + " before fees and funding.");
    } else if (order) {
      points.push("An exposure estimate needs available rules, fresh depth and enough contracts at visible prices. The current request does not meet those conditions.");
    } else points.push("Choose a side and size to estimate exposure from the current book.");
  }
  if (ruleQuery && rules) {
    const first = rules.trim().split(/\n\s*\n/)[0];
    points.push("From the venue rules: “" + (first.length > 430 ? first.slice(0, 429).trimEnd() + "…" : first) + "”");
  }
  if (story) points.push("Compare the linked report with the venue rules and named resolution source before attributing a market move to it.");
  if (points.length === 0) points.push("The venue has not returned enough data to judge movement. Check the linked market and its resolution sources.");
  if (!risk && !ruleQuery) points.push("Check what would satisfy or rule out the outcome in the venue’s resolution rules.");
  return { title: decision ? "Trade decision" : trade ? "About your planned trade" : risk ? "Exposure check" : ruleQuery ? "Resolution check" : "Market thesis", points, evidence };
}
