import type { Market, Venue, VolumeSignal } from "./types.ts";

export function rankTrendingMarkets(markets: Market[], signals: ReadonlyMap<string, VolumeSignal>) {
  const venueVolume = new Map<Venue, number>();
  for (const { venue, volume24h } of markets) venueVolume.set(venue, (venueVolume.get(venue) ?? 0) + volume24h);
  // Venue volume uses different units. Compare each market with the activity tracked on its own venue.
  const share = (market: Market) => market.volume24h / (venueVolume.get(market.venue) || 1);
  const rush = (market: Market) => market.venue === "Kalshi" ? signals.get(market.id)?.ratio ?? 0 : 0;
  return [...markets].sort((a, b) => rush(b) - rush(a) || share(b) - share(a));
}

const mention = /(?:^|[^\w@])@odds(?:agent)?\b/gi;
const request = /\b(?:is there|are there|which|what|find|search(?: for)?|show me|look up)\s+(?:(?:me|a|an|any|all|the|some|open|active|live|current|listed|tradable|related|prediction)\s+)*markets?\b/i;
const storyReference = /^(?:(?:this|that|the)\s+)?(?:headline|story|article|report|news)$/i;
const ignore = new Set("a an the will would who for on to in and of or this that it about how any market markets open related is are question find me today story headline".split(" "));
const number = /^\d+$/;

export const wantsMarketLookup = (prompt: string) => request.test(prompt.replace(mention, " "));

export function marketLookupPrompt(prompt: string, previous?: string) {
  if (wantsMarketLookup(prompt)) return prompt;
  const followUp = /^(?:but\s+)?(?:(?:is|are) there(?:\s+(?:any|one|anything))?|which ones?|(?:can you |did you )?(?:find|check|search)(?: again)?|try again|look again)[?!.]*$/i;
  return previous && wantsMarketLookup(previous) && followUp.test(prompt.trim()) ? previous : null;
}

export function marketWords(text: string) {
  return (text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\bgta\s+vi\b/g, "gta 6")
    .match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => !ignore.has(word) && (word.length > 1 || number.test(word)))
    .map((word) => /^(?:die[ds]?|dying|dead|deaths?|pass(?:ed|es|ings?))$/.test(word) ? "death" : word);
}

export function marketLookupQuery(prompt: string, headline?: string): string | null {
  if (!wantsMarketLookup(prompt)) return null;
  const named = (prompt.match(/[“"]([^”"]+)[”"]/)?.[1] ??
    prompt.match(/\bmarkets?\s+(?:for this story about|for|on|about|related to|covering)\s+(.+)$/i)?.[1])?.trim().replace(/[?!.,]+$/, "");
  if (named && !storyReference.test(named) && marketWords(named).length) return named.slice(0, 120);
  if (!headline) return null;
  const leadingTitle = headline.match(/^\s*[“"'‘](.{2,120}?)[”"'’](?=$|[\s,:.!?])/u)?.[1];
  if (leadingTitle && marketWords(leadingTitle).length) return leadingTitle;
  const numberedTitle = headline.match(/\b(?:GTA\s+VI|[A-Z]{2,}\s+\d{1,2}|\p{Lu}\p{Ll}+\s+20\d{2})\b/u)?.[0];
  if (numberedTitle) return numberedTitle;
  const proper = headline.match(/\b[\p{Lu}][\p{Ll}’'-]+(?:\s+[\p{Lu}][\p{Ll}’'-]+){1,2}\b/gu);
  if (proper?.length) return proper.at(-1)!;
  return marketWords(headline).slice(0, 5).join(" ") || null;
}

export type MarketMatch = Pick<Market, "venue" | "id" | "title" | "outcome" | "url"> & { rule?: string };
export type DiscoveryResult = { query: string; matches: MarketMatch[]; checked: Venue[]; unavailable: Venue[]; related: boolean };

export function rankMarkets<T>(candidates: T[], query: string, context: string, text: (item: T) => string) {
  const terms = [...new Set(marketWords(query))];
  const requiredNumbers = terms.filter((term) => number.test(term));
  const contextTerms = [...new Set(marketWords(context))].filter((word) => !terms.includes(word));
  const minimum = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 2 / 3);
  if (!minimum) return [];
  return candidates.flatMap((item) => {
    const keywords = new Set(marketWords(text(item)));
    if (requiredNumbers.some((term) => !keywords.has(term))) return [];
    const hits = terms.filter((word) => keywords.has(word)).length;
    if (hits < minimum) return [];
    const contextHits = contextTerms.filter((word) => keywords.has(word)).length;
    return [{ item, score: hits * 10 + contextHits, contextHits }];
  }).sort((a, b) => b.score - a.score);
}
