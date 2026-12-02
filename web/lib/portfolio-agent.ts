import type { AgentReply } from "./odds-agent";
import { fetchKalshiConnection, fetchPortfolio } from "./portfolio.ts";
import type { PortfolioPage } from "./portfolio";
import type { Story, Venue } from "./types";

export const portfolioQuestion = /\b(?:my\s+(?:(?:open|current)\s+)?positions?|my\s+(?:holdings|portfolio|exposure)|what\s+i\s+hold)\b/i;

export async function compareHeadlineToPortfolio(wallet: string, story?: Pick<Story, "url" | "title" | "source">): Promise<AgentReply> {
  if (!story) return { title: "Choose a headline", points: ["Open a headline and choose Ask about my positions to compare it with your venue holdings."], evidence: [] };
  const signal = AbortSignal.timeout(20_000);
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
  if (!checked.length) return { title: unavailable.length ? "Portfolio unavailable" : "Connect a venue first",
    points: unavailable.length ? ["Odds couldn’t refresh " + unavailable.join(" and ") + "."] : ["Add a venue in Portfolio, then ask again from the headline."], evidence: [] };

  async function agent(prompt: string, market?: { venue: Venue; id: string }) {
    const response = await fetch("/api/agent", { method: "POST", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "private", prompt, market, story: story!.url, headline: story!.title }) });
    if (!response.ok) throw new Error("Market evidence is unavailable.");
    return await response.json() as AgentReply;
  }
  const lookup = await agent("Find markets for this headline");
  const rows = holdings.flatMap((result) => result.status === "fulfilled" ? result.value?.rows ?? [] : []);
  const matched = (lookup.markets ?? []).filter((market) => rows.some((row) => row.venue === market.venue && row.marketId === market.id));
  const points = ["Compared market search results with the first page of positions from " + checked.join(" and ") + "."];
  if (unavailable.length) points.push("Portfolio data was unavailable from " + unavailable.join(" and ") + ".");
  if (!matched.length) return { title: lookup.title === "Market lookup unavailable" ? "Market evidence unavailable" : "No matching position found",
    points: [...points, ...lookup.points], evidence: lookup.evidence };
  const markets = matched.slice(0, 2);
  const results = await Promise.allSettled(markets.map(({ venue, id }) => agent("Show the price movement and how this contract resolves", { venue, id })));
  for (const [index, market] of markets.entries()) {
    const held = rows.filter((row) => row.venue === market.venue && row.marketId === market.id);
    const outcomes = [...new Set(held.flatMap(({ outcome }) => outcome ? [outcome] : []))];
    points.push((market.venue === "Polymarket" ? "The tracked Polymarket" : "Your Kalshi") + " position matches “" + market.title + "”" + (outcomes.length ? " · " + outcomes.join(" and ") : "") + ".");
    const evidence = results[index];
    if (evidence.status === "fulfilled") points.push(...evidence.value.points.slice(0, 2));
    else points.push("The venue evidence is temporarily unavailable for this contract.");
  }
  const links = new Map([...lookup.evidence, ...results.flatMap((result) => result.status === "fulfilled" ? result.value.evidence : [])]
    .map((link) => [link.url, link]));
  return { title: "Positions tied to this headline", points, markets, evidence: [...links.values()] };
}
