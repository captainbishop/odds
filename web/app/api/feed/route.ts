import { readMarkets } from "../../../lib/markets";
import { readNews } from "../../../lib/news";
import type { Feed } from "../../../lib/types";

export async function GET(request: Request) {
  const asOf = Date.now();
  const section = new URL(request.url).searchParams.get("section");
  const [venues, publishers] = await Promise.all([
    section === "headlines" ? [] : readMarkets(),
    section === "markets" ? [] : readNews(),
  ]);
  if (section === "headlines" && publishers.every(({ state }) => state === "unavailable")) {
    return Response.json({ error: "Headlines are temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const seen = new Set<string>();
  const stories = publishers.flatMap((source) => source.items)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .filter((story) => {
      if (seen.has(story.url)) return false;
      seen.add(story.url);
      return true;
    });
  const feed: Feed = {
    asOf,
    markets: venues.flatMap((venue) => venue.items),
    marketCards: Object.assign({}, ...venues.map((venue) => venue.cards)),
    stories,
    sources: [...venues, ...publishers].map(({ name, state }) => ({ name, state })),
  };
  return Response.json(feed, { headers: { "Cache-Control": "no-store" } });
}
