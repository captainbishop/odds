import { ALL_ENTITIES, EntityDecoder } from "@nodable/entities";
import { XMLParser } from "fast-xml-parser";
import { httpsLink, isoTime, listingFallback, listingTtl, readSource } from "./upstream.ts";
import type { Story } from "./types";

const feeds = [
  ["The Guardian", "World", "https://www.theguardian.com/world/rss"],
  ["ESPN", "Sports", "https://www.espn.com/espn/rss/news"],
  ["The Block", "Crypto", "https://www.theblock.co/rss.xml"],
  ["Decrypt", "Crypto", "https://decrypt.co/feed"],
  ["Federal Reserve", "Economics", "https://www.federalreserve.gov/feeds/press_all.xml"],
  ["BBC Business", "Business", "https://feeds.bbci.co.uk/news/business/rss.xml"],
  ["BBC Culture", "Entertainment", "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml"],
  ["Variety", "Entertainment", "https://variety.com/feed/"],
  ["Deadline", "Entertainment", "https://deadline.com/feed/"],
  ["NASA", "Science", "https://www.nasa.gov/news-release/feed/"],
  ["BBC Politics", "Politics", "https://feeds.bbci.co.uk/news/politics/rss.xml"],
] as const;

const parser = new XMLParser({
  parseTagValue: false,
  processEntities: true,
  isArray: (_, path) => path === "rss.channel.item",
});

const entities = new EntityDecoder({ namedEntities: ALL_ENTITIES });

function publisherExcerpt(value: unknown) {
  if (typeof value !== "string") return undefined;
  const text = entities.decode(value
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6])\b[^>]*>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")).replace(/\s+/g, " ").trim();
  if (text.length <= 800) return text || undefined;
  return text.slice(0, 800).replace(/\s+\S*$/, "") + "…";
}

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
          const title = typeof item.title === "string" ? entities.decode(item.title).trim() : "";
          if (!link || !publishedAt || !title) return [];
          return [{ url: link, publishedAt, source: name, category, title, excerpt: publisherExcerpt(item.description) }];
        });
      }, listingFallback);
      return { name, items: result.value, state: result.delayed ? "delayed" as const : "current" as const };
    } catch {
      return { name, items: [], state: "unavailable" as const };
    }
  }));
}
