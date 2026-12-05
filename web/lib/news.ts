import { ALL_ENTITIES, EntityDecoder } from "@nodable/entities";
import { XMLParser } from "fast-xml-parser";
import { parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { httpsLink, isoTime, listingFallback, listingTtl, readSource } from "./upstream.ts";
import type { Story, StoryText } from "./types";

const takeTwoFeed = ["Take-Two Interactive", "Entertainment", "https://ir.take2games.com/rss/news-releases.xml"] as const;
const nasaFeed = ["NASA", "Science", "https://www.nasa.gov/news-release/feed/"] as const;
const headlineTtl = 15_000;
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
  nasaFeed,
  ["BBC Politics", "Politics", "https://feeds.bbci.co.uk/news/politics/rss.xml"],
] as const;

const parser = new XMLParser({
  parseTagValue: false,
  processEntities: true,
  isArray: (_, path) => path === "rss.channel.item",
});

const entities = new EntityDecoder({ namedEntities: ALL_ENTITIES });
type NewsEntry = Story & { fullText?: StoryText[] };
const textTags = new Set("p h3 h4 h5 h6 blockquote ol ul li strong em b i s sup sub br hr table caption thead tbody tfoot tr th td".split(" "));
const ignoredTags = new Set("script style template noscript iframe object embed form button select textarea video audio nav footer".split(" "));
const nasaPageBlocks = new Set([
  "wp-block-nasa-blocks-secondary-navigation",
  "wp-block-nasa-blocks-hdsnav",
  "wp-block-nasa-blocks-article-intro",
  "wp-block-nasa-blocks-credits-and-details",
  "wp-block-nasa-blocks-related-articles",
  "wp-block-nasa-blocks-topic-cards",
]);

function hasArticleText(block: StoryText): boolean {
  return typeof block === "string" ? Boolean(block.trim()) : block.children.some(hasArticleText);
}

function articleText(node: DefaultTreeAdapterTypes.ChildNode, articleUrl: string, depth = 0): StoryText[] {
  if ("value" in node) return [node.value];
  if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml" || depth >= 100 || ignoredTags.has(node.tagName)) return [];
  if (node.attrs.some(({ name, value }) => name === "hidden" ||
    (name === "class" && value.split(/\s+/).some((token) => nasaPageBlocks.has(token))))) return [];
  const children = node.childNodes.flatMap((child) => articleText(child, articleUrl, depth + 1));
  const tag = node.tagName === "h1" || node.tagName === "h2" ? "h3" : node.tagName;
  if (tag === "a") {
    const first = children.findIndex(hasArticleText);
    if (first === -1) return [];
    let last = children.length - 1;
    while (!hasArticleText(children[last])) last--;
    const label = children.filter((child, index) => typeof child === "string" || child.tag !== "br" || (index > first && index < last));
    const destination = node.attrs.find(({ name }) => name === "href")?.value.trim();
    const href = destination && httpsLink(URL.parse(destination, articleUrl)?.href);
    return href ? [{ tag, href, children: label }] : label;
  }
  if (!textTags.has(tag)) return children;
  return tag === "br" || tag === "hr" || children.some(hasArticleText) ? [{ tag, children }] : [];
}

function publisherExcerpt(value: unknown) {
  if (typeof value !== "string") return undefined;
  const text = entities.decode(value
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6])\b[^>]*>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")).replace(/\s+/g, " ").trim();
  if (text.length <= 800) return text || undefined;
  return text.slice(0, 800).replace(/\s+\S*$/, "") + "…";
}

async function readNewsFeed([name, category, url]: typeof feeds[number] | typeof takeTwoFeed) {
    try {
      const result = await readSource(url, name === "Take-Two Interactive" ? listingTtl : headlineTtl, async (response) => {
        const xml = await response.text();
        if (xml.length > 1_000_000 || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error("Unsupported RSS document");
        const items = parser.parse(xml).rss?.channel?.item;
        if (!Array.isArray(items)) throw new Error("RSS items unavailable");
        return items.slice(0, 12).flatMap((item): NewsEntry[] => {
          const link = httpsLink(item.link);
          const publishedAt = isoTime(item.pubDate);
          const title = typeof item.title === "string" ? entities.decode(item.title).trim() : "";
          if (!link || !publishedAt || !title) return [];
          const content = item["content:encoded"];
          const body = name === "NASA" && typeof content === "string" && content.length < 150_000 && !/\bmore-link\b/i.test(content)
            ? parseFragment(content).childNodes.flatMap((node) => articleText(node, link)) : [];
          const fullText = body.some(hasArticleText) ? body : undefined;
          return [{ url: link, publishedAt, source: name, category, title, excerpt: publisherExcerpt(item.description),
            ...(fullText ? { fullText, fullTextAvailable: true } : {}) }];
        });
      }, listingFallback);
      return { name, items: result.value, state: result.delayed ? "delayed" as const : "current" as const };
    } catch {
      return { name, items: [], state: "unavailable" as const };
    }
}

export async function readNews() {
  const sources = await Promise.all(feeds.map(readNewsFeed));
  return sources.map(({ items, ...source }) => ({ ...source, items: items.map(({ fullText, ...story }) => story) }));
}

export function readScenarioNews() {
  return readNewsFeed(takeTwoFeed);
}

export async function readStoryText(url: string) {
  const { items } = await readNewsFeed(nasaFeed);
  return items.find((item) => item.url === url)?.fullText ?? null;
}
