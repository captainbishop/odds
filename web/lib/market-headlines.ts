import { marketWords } from "./market-discovery.ts";
import type { Market, Story } from "./types.ts";

export type MarketHeadlines = { kind: "related" | "category" | "empty"; category: string; stories: Story[] };

const generic = new Set("above after before between below change date decision election end hit latest level minister month national new next official outcomes party president price primary prime release reach run season time week win winner year yes no january february march april may june july august september october november december".split(" "));
const aliases = [
  [/\b(?:federal reserve|fed|fomc)\b/g, "federalreserve"],
  [/\b(?:interest[- ]rates?|rate decision|monetary policy|policy rates?|rates)\b/g, "interestrate"],
  [/\b(?:bitcoin|btc)\b/g, "bitcoin"],
  [/\b(?:ethereum|ether|eth)\b/g, "ethereum"],
  [/\b(?:solana|\$sol)\b/g, "solana"],
  [/\b(?:artificial intelligence|ai)\b/g, "artificialintelligence"],
] as const;
const cryptoSubjects = new Set(["bitcoin", "ethereum", "solana"]);

function keywords(value: string) {
  const normalized = aliases.reduce((phrase, [pattern, replacement]) => phrase.replace(pattern, replacement), value.toLowerCase());
  return [...new Set(marketWords(normalized).filter((word) => word.length >= 3 && !/\d/.test(word) && !generic.has(word)))];
}

function categoryKey(category: string) {
  const key = category.toLowerCase();
  if (key === "culture" || key === "entertainment") return "entertainment";
  if (key === "technology" || key === "science and technology") return "science";
  if (key === "elections") return "politics";
  return key;
}

export function trendingHeadlines(stories: Story[], now: number, limit = 6) {
  const recent = stories.filter(({ publishedAt }) => {
    const age = now - Date.parse(publishedAt);
    return age >= -300_000 && age <= 86_400_000;
  }).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  const picked: Story[] = [];
  const urls = new Set<string>();
  const sources = new Set<string>();
  const categories = new Set<string>();
  // Give newer stories priority within each pass, before repeating topics or publishers.
  for (const distinct of [2, 1, 0]) {
    for (const story of recent) {
      if (picked.length >= limit) return picked;
      const category = categoryKey(story.category);
      if (urls.has(story.url) || (distinct > 0 && sources.has(story.source)) || (distinct > 1 && categories.has(category))) continue;
      picked.push(story);
      urls.add(story.url);
      sources.add(story.source);
      categories.add(category);
    }
  }
  return picked;
}

export function marketHeadlines(market: Pick<Market, "title" | "outcome" | "category">, stories: Story[], now = Date.now()): MarketHeadlines {
  const terms = keywords(market.title + " " + market.outcome);
  const seen = new Set<string>();
  const recent = [...stories].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).filter((story) => {
    const date = Date.parse(story.publishedAt);
    if (!Number.isFinite(date) || date > now + 300_000 || now - date > 7 * 86_400_000 || seen.has(story.url)) return false;
    seen.add(story.url);
    return true;
  });
  const category = market.category === "Markets" && terms.some((term) => cryptoSubjects.has(term)) ? "crypto"
    : market.category === "Markets" && terms.includes("federalreserve") ? "economics" : categoryKey(market.category);
  const ranked = recent.flatMap((story) => {
    const headline = new Set(keywords(story.title));
    const hits = terms.filter((term) => headline.has(term));
    const sameCategory = categoryKey(story.category) === category;
    if (hits.length < 2 && !(sameCategory && hits.some((term) => cryptoSubjects.has(term)))) return [];
    return [{ story, score: hits.length * 2 + Number(sameCategory) }];
  }).sort((a, b) => b.score - a.score).map(({ story }) => story);
  if (ranked.length) return { kind: "related", category: market.category, stories: ranked.slice(0, 6) };

  const fallback = recent.filter((story) => categoryKey(story.category) === category).slice(0, 6);
  return { kind: fallback.length ? "category" : "empty", category: fallback[0]?.category ?? market.category, stories: fallback };
}
