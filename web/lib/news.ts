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

type NewsFeed = typeof feeds[number] | typeof takeTwoFeed;
type FeedElement = Record<string, unknown>;
const publisherImageHosts: Partial<Record<NewsFeed[0], string[]>> = {
  "The Guardian": ["theguardian.com", "i.guim.co.uk"],
  "The Block": ["theblock.co", "tbstat.com"],
  "Decrypt": ["decrypt.co"],
  "BBC Business": ["bbc.co.uk", "bbc.com", "ichef.bbci.co.uk"],
  "BBC Culture": ["bbc.co.uk", "bbc.com", "ichef.bbci.co.uk"],
  "BBC Politics": ["bbc.co.uk", "bbc.com", "ichef.bbci.co.uk"],
  "NASA": ["nasa.gov"],
};

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  processEntities: true,
  isArray: (_, path) => path === "rss.channel.item" || path === "feed.entry",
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

function skipPublisherElement(node: DefaultTreeAdapterTypes.Element) {
  return node.namespaceURI !== "http://www.w3.org/1999/xhtml" || ignoredTags.has(node.tagName) ||
    node.attrs.some(({ name, value }) => name === "hidden" ||
      (name === "class" && value.split(/\s+/).some((token) => nasaPageBlocks.has(token))));
}

function articleText(node: DefaultTreeAdapterTypes.ChildNode, articleUrl: string, depth = 0): StoryText[] {
  if ("value" in node) return [node.value];
  if (!("tagName" in node) || depth >= 100 || skipPublisherElement(node)) return [];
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

function isFeedElement(value: unknown): value is FeedElement {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function feedElements(value: unknown) {
  return (Array.isArray(value) ? value : [value]).filter(isFeedElement);
}

function elementText(value: unknown) {
  const text = isFeedElement(value) ? value["#text"] : value;
  return typeof text === "string" ? text : undefined;
}

function imageLink(value: unknown, articleUrl: string, hosts: readonly string[]) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const url = URL.parse(value, articleUrl);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
  return hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`)) ? url.href : undefined;
}

function mediaImage(items: FeedElement[], articleUrl: string, hosts: readonly string[]) {
  let imageUrl: string | undefined;
  let bestWidth = 0;
  for (const item of items) {
    const medium = item["@_medium"];
    const type = item["@_type"];
    if ((medium && medium !== "image") || (type && !isImageType(type))) continue;
    const width = Number(item["@_width"]) || 0;
    const height = Number(item["@_height"]) || 0;
    if (width === 1 || height === 1 || (imageUrl && width <= bestWidth)) continue;
    const href = imageLink(item["@_url"] ?? item["@_href"], articleUrl, hosts);
    if (href) {
      imageUrl = href;
      bestWidth = width;
    }
  }
  return imageUrl;
}

function isImageType(type: unknown) {
  return typeof type === "string" && type.toLowerCase().startsWith("image/");
}

function htmlImage(nodes: DefaultTreeAdapterTypes.ChildNode[], articleUrl: string, hosts: readonly string[], depth = 0): string | undefined {
  if (depth >= 100) return undefined;
  for (const node of nodes) {
    if (!("tagName" in node) || skipPublisherElement(node)) continue;
    if (node.tagName === "img") {
      const attribute = (name: string) => node.attrs.find((entry) => entry.name === name)?.value;
      if (Number(attribute("width")) === 1 || Number(attribute("height")) === 1) continue;
      const image = imageLink(attribute("src"), articleUrl, hosts);
      if (image) return image;
    }
    const image = htmlImage(node.childNodes, articleUrl, hosts, depth + 1);
    if (image) return image;
  }
  return undefined;
}

function feedImage(item: FeedElement, links: FeedElement[], articleUrl: string, hosts: readonly string[]) {
  const mediaGroups = feedElements(item["media:group"]);
  const content = [...feedElements(item["media:content"]), ...mediaGroups.flatMap((group) => feedElements(group["media:content"]))];
  const enclosures = [...feedElements(item.enclosure), ...links.filter((link) => link["@_rel"] === "enclosure")]
    .filter((link) => isImageType(link["@_type"]));
  const thumbnails = [...feedElements(item["media:thumbnail"]), ...mediaGroups.flatMap((group) => feedElements(group["media:thumbnail"]))];
  return mediaImage(content, articleUrl, hosts) ?? mediaImage(enclosures, articleUrl, hosts) ?? mediaImage(thumbnails, articleUrl, hosts);
}

function htmlNodes(content: string | undefined) {
  return content && content.length < 150_000 && /<img\s/i.test(content) ? parseFragment(content).childNodes : [];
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

async function readNewsFeed([name, category, url]: NewsFeed) {
    try {
      const result = await readSource(url, name === "Take-Two Interactive" ? listingTtl : headlineTtl, async (response) => {
        const xml = await response.text();
        if (xml.length > 1_000_000 || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error("Unsupported RSS document");
        const parsed = parser.parse(xml);
        const items = parsed.rss?.channel?.item ?? parsed.feed?.entry;
        if (!Array.isArray(items)) throw new Error("News items unavailable");
        const imageHosts = publisherImageHosts[name] ?? [new URL(url).hostname];
        return feedElements(items.slice(0, 12)).flatMap((item): NewsEntry[] => {
          const links = feedElements(item.link);
          const alternate = links.find((link) => !link["@_rel"] || link["@_rel"] === "alternate");
          const link = httpsLink(elementText(item.link) ?? alternate?.["@_href"]);
          const publishedAt = isoTime(elementText(item.pubDate ?? item.published ?? item.updated));
          const title = entities.decode(elementText(item.title) ?? "").trim();
          if (!link || !publishedAt || !title) return [];
          const description = elementText(item.description ?? item.summary);
          const content = elementText(item["content:encoded"] ?? item.content);
          const article = name === "NASA" && content && content.length < 150_000 && !/\bmore-link\b/i.test(content)
            ? parseFragment(content).childNodes : null;
          const body = article?.flatMap((node) => articleText(node, link)) ?? [];
          const fullText = body.some(hasArticleText) ? body : undefined;
          const imageUrl = feedImage(item, links, link, imageHosts) ?? htmlImage(article ?? htmlNodes(content), link, imageHosts) ??
            htmlImage(htmlNodes(description), link, imageHosts);
          return [{ url: link, publishedAt, source: name, category, title, excerpt: publisherExcerpt(description),
            ...(imageUrl ? { imageUrl } : {}),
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
