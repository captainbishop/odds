import type { AgentReply } from "./odds-agent";
import { agentClientTimeout } from "./agent-timing.ts";
import { fetchKalshiConnection, fetchPortfolio } from "./portfolio.ts";
import type { PortfolioPage, PortfolioRow } from "./portfolio";
import type { Story, Venue } from "./types";

type Headline = Pick<Story, "url" | "title" | "source">;
type Contract = { venue: Venue; id: string };

async function headlineAgent(story: Headline, prompt: string, signal: AbortSignal, market?: Contract): Promise<AgentReply> {
  const response = await fetch("/api/agent", { method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "private", prompt, market, story: story.url, headline: story.title }) });
  if (!response.ok) throw new Error("Market evidence is unavailable.");
  return response.json();
}

export function findHeadlineMarkets(story: Headline, signal: AbortSignal) {
  return headlineAgent(story, "Find markets for this headline", signal);
}

export function isHolding(row: PortfolioRow, contract: Contract) {
  return row.venue === contract.venue && row.marketId === contract.id;
}

export async function readOpenHoldings(wallet: string, signal: AbortSignal) {
  const venues = ["Polymarket", "Kalshi"] as const;
  const read = async (venue: Venue): Promise<PortfolioPage | null> => {
    if (venue === "Polymarket" && !wallet) return null;
    if (venue === "Kalshi") {
      const connection = await fetchKalshiConnection(signal);
      if (connection !== "connected" && connection !== "key") return null;
    }
    const { page, error } = await fetchPortfolio(venue, "positions", wallet, undefined, signal);
    if (!page) throw new Error(error ?? "Portfolio read failed.");
    return page;
  };
  const holdings = await Promise.allSettled(venues.map(read));
  const checked = holdings.flatMap((result, index) => result.status === "fulfilled" && result.value ? [venues[index]] : []);
  const unavailable = holdings.flatMap((result, index) => result.status === "rejected" ? [venues[index]] : []);
  const rows = holdings.flatMap((result) => result.status === "fulfilled" ? result.value?.rows ?? [] : []);
  return { rows, checked, unavailable };
}

export async function compareHeadlineToPortfolio(wallet: string, story?: Headline, requestSignal?: AbortSignal): Promise<AgentReply> {
  if (!story) return { title: "Choose a headline", points: ["Open a headline to compare it with your venue holdings."], evidence: [] };
  const deadline = AbortSignal.timeout(agentClientTimeout);
  const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
  const { rows, checked, unavailable } = await readOpenHoldings(wallet, signal);
  if (!checked.length) return { title: unavailable.length ? "Portfolio unavailable" : "Connect a venue first",
    points: unavailable.length ? ["Odds couldn’t refresh " + unavailable.join(" and ") + "."] : ["Add a venue in Portfolio, then ask again from the headline."], evidence: [] };

  const lookup = await findHeadlineMarkets(story, signal);
  const matched = (lookup.markets ?? []).filter((market) => rows.some((row) => isHolding(row, market)));
  const points = ["Compared market search results with the first page of positions from " + checked.join(" and ") + "."];
  const usedGemini = (reply: AgentReply) => reply.routingEngine === "gemini" || reply.explanationEngine === "gemini";
  if (unavailable.length) points.push("Portfolio data was unavailable from " + unavailable.join(" and ") + ".");
  if (!matched.length) return { title: lookup.title === "Market lookup unavailable" ? "Market evidence unavailable" : "No matching position found",
    points: [...points, ...(lookup.answer ? [lookup.answer] : lookup.points)], evidence: lookup.evidence,
    routingEngine: usedGemini(lookup) ? "gemini" : undefined };
  const markets = matched.slice(0, 2);
  const results = await Promise.allSettled(markets.map(({ venue, id }) =>
    headlineAgent(story, "Show the price movement and how this contract resolves", signal, { venue, id })));
  for (const [index, market] of markets.entries()) {
    const held = rows.filter((row) => isHolding(row, market));
    const outcomes = [...new Set(held.flatMap(({ outcome }) => outcome ? [outcome] : []))];
    points.push((market.venue === "Polymarket" ? "The tracked Polymarket" : "Your Kalshi") + " position matches “" + market.title + "”" + (outcomes.length ? " · " + outcomes.join(" and ") : "") + ".");
    const evidence = results[index];
    if (evidence.status === "fulfilled") points.push(...(evidence.value.answer ? [evidence.value.answer] : evidence.value.points.slice(0, 2)));
    else points.push("The venue evidence is temporarily unavailable for this contract.");
  }
  const links = new Map([...lookup.evidence, ...results.flatMap((result) => result.status === "fulfilled" ? result.value.evidence : [])]
    .map((link) => [link.url, link]));
  const fallback = usedGemini(lookup) || results.some((result) => result.status === "fulfilled" && usedGemini(result.value));
  return { title: "Positions tied to this headline", points, markets, evidence: [...links.values()],
    routingEngine: fallback ? "gemini" : undefined };
}
