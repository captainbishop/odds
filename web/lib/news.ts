import { XMLParser } from "fast-xml-parser";
import { httpsLink, isoTime, listingFallback, listingTtl, readSource } from "./upstream";
import type { Story } from "./types";

const feeds = [
  ["The Guardian", "World", "https://www.theguardian.com/world/rss"],
  ["ESPN", "Sports", "https://www.espn.com/espn/rss/news"],
  ["The Block", "Crypto", "https://www.theblock.co/rss.xml"],
  ["Decrypt", "Crypto", "https://decrypt.co/feed"],
  ["Federal Reserve", "Economics", "https://www.federalreserve.gov/feeds/press_all.xml"],
  ["BBC Business", "Business", "https://feeds.bbci.co.uk/news/business/rss.xml"],
  ["BBC Culture", "Culture", "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml"],
  ["NASA", "Science", "https://www.nasa.gov/news-release/feed/"],
  ["BBC Politics", "Politics", "https://feeds.bbci.co.uk/news/politics/rss.xml"],
] as const;

const parser = new XMLParser({
  parseTagValue: false,
  processEntities: true,
  isArray: (_, path) => path === "rss.channel.item",
});

export async function readNews() {
  return Promise.all(feeds.map(async ([name, category, url]) => {
    try {
      const result = await readSource(url, listingTtl, async (response) => {
        const xml = await response.text();
        if (xml.length > 1_000_000 || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error("Unsupported RSS document");
        const items = parser.parse(xml).rss?.channel?.item;
        if (!Array.isArray(items)) throw new Error("RSS items unavailable");
        return items.slice(0, 12).flatMap((item): Story[] => {
          const link = httpsLink(item.link);
          const publishedAt = isoTime(item.pubDate);
          if (!link || !publishedAt || typeof item.title !== "string" || !item.title.trim()) return [];
          return [{ url: link, publishedAt, source: name, category, title: item.title.trim() }];
        });
      }, listingFallback);
      return { name, items: result.value, state: result.delayed ? "delayed" as const : "current" as const };
    } catch {
      return { name, items: [], state: "unavailable" as const };
    }
  }));
}
