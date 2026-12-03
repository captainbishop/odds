import { findVolumeRush, reviewDepth } from "./review.ts";
import type { MarketBrief, MarketDetail, Story } from "./types.ts";
import type { DiscoveryResult, MarketMatch } from "./market-discovery.ts";
import type { QwenProvider } from "./agent-model.ts";
import type { AgentTradeIntent } from "./agent-trade-intent.ts";

export type AgentReply = {
  title: string;
  points: string[];
  evidence: { label: string; url: string }[];
  markets?: MarketMatch[];
  marketLookup?: { query: string; interpretedBy?: "qwen" };
  briefs?: MarketBrief[];
  explanationEngine?: "qwen";
  storyAnalysis?: "qwen" | "unavailable" | "insufficient";
  storyAnalysisProvider?: QwenProvider;
  tradeIntent?: AgentTradeIntent;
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

export function answerOdds(prompt: string, detail: MarketDetail | null, story: Story | null, now: number): AgentReply {
  const evidence = story ? [{ label: story.source + " · Original story", url: story.url }] : [];
  if (!detail) {
    return story ? { title: "What I can check", points: [
      "I have the headline and its source. Ask whether there’s a market for this story, or attach a contract to check its rules, price history or risk.",
    ], evidence } : { title: "Give me a market or story", points: [
      "Attach a market to ask about price moves, liquidity, trade risk or resolution. Reply under a headline to inspect the source.",
    ], evidence };
  }

  const { market, rules, history, book, resolutionSources } = detail;
  evidence.push({ label: market.venue + " · Reference market", url: market.url }, ...resolutionSources.map(({ name, url }) => ({ label: name, url })));
  const points: string[] = [];
  const query = prompt.replace(/@odds(?:agent)?\b/gi, "").trim();
  const risk = /\b(liquidat\w*|risk\w*|margin|protect\w*|long|short|slippage|depth|liquidity|order ?book)\b/i.test(query);
  const ruleQuery = /\b(resolv\w*|settle\w*|rules?|source|criteria)\b/i.test(query);
  const rush = market.venue === "Kalshi" ? findVolumeRush(history, now) : null;
  const priced = history.filter((point) => point.price !== null);
  if (!risk || /thesis|market|odds/i.test(query)) {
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
  if (risk) {
    const side = /\bshort\b/i.test(query) ? "down" : "up";
    const requested = query.match(/\b(\d+)\s+(?:unit|contract)s?\b/i)?.[1];
    const size = requested ? Number(requested) : 100;
    const order = reviewDepth(book, side, size, now);
    if (order.status === "ready" && rules) {
      points.push((side === "up" ? "Long" : "Short") + " " + size + " contracts would use about " + cents(order.average) +
        " per contract in visible reference depth. The loss at " + (side === "up" ? "0¢" : "100¢") +
        " is " + dollar.format(order.boundaryLoss) + " before fees and funding.");
    } else {
      points.push("An exposure estimate needs available rules, fresh depth and enough contracts at visible prices. The current request does not meet those conditions.");
    }
  }
  if (ruleQuery && rules) {
    const first = rules.trim().split(/\n\s*\n/)[0];
    points.push("From the venue rules: “" + (first.length > 430 ? first.slice(0, 429).trimEnd() + "…" : first) + "”");
  }
  if (story) points.push("Compare the linked report with the venue rules and named resolution source before attributing a market move to it.");
  if (points.length === 0) points.push("The venue has not returned enough data to judge movement. Check the linked market and its resolution sources.");
  if (!risk && !ruleQuery) points.push("Check what would satisfy or rule out the outcome in the venue’s resolution rules.");
  return { title: risk ? "Exposure check" : ruleQuery ? "Resolution check" : "Market thesis", points, evidence };
}
