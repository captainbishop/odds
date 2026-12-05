import assert from "node:assert/strict";
import test from "node:test";
import { readNews, readStoryText } from "../web/lib/news.ts";
import { marketHeadlines } from "../web/lib/market-headlines.ts";
import { feedSnapshot, reconcileFeed } from "../web/lib/timeline.ts";

test("feed refresh drops removed rows and queues fresh items that arrived late", () => {
  const post = (id, time) => ({ id, createdAt: new Date(time).toISOString() });
  const now = Date.parse("2026-12-05T12:00:00Z");
  const retained = post("kept", now - 3_600_000);
  const snapshot = feedSnapshot([retained, post("removed", now - 17_000)], now);
  const updated = { ...retained, author: "new_handle" };
  const delayed = post("late archive row", now - 86_400_000);
  const recovered = post("late publisher row", now - 30_000);
  const incoming = post("new", now + 2_000);
  assert.deepEqual(reconcileFeed(snapshot, [incoming, recovered, updated, delayed], post => post.id),
    { visible: [updated], incoming: [incoming, recovered] });
  assert.deepEqual(reconcileFeed(feedSnapshot([], now), [delayed, incoming], post => post.id),
    { visible: [], incoming: [incoming] });
});

test("market headlines prefer a named subject over newer stories from the same category", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const bitcoin = { url: "https://publisher.example/bitcoin", title: "BTC rebounds after a quiet session", source: "Publisher",
    category: "Crypto", publishedAt: "2026-12-03T10:00:00Z" };
  const ether = { ...bitcoin, url: "https://publisher.example/ether", title: "Ethereum jumps on new upgrades",
    publishedAt: "2026-12-03T11:00:00Z" };
  const stale = { ...bitcoin, url: "https://publisher.example/old", publishedAt: "2026-11-10T10:00:00Z" };
  const stories = [ether, bitcoin, bitcoin, stale];
  assert.deepEqual(marketHeadlines({ title: "Will Bitcoin reach a new high by December?", outcome: "Yes", category: "Crypto" }, stories, now),
    { kind: "related", category: "Crypto", stories: [bitcoin] });
  assert.deepEqual(marketHeadlines({ title: "Will Dogecoin reach a new high by December?", outcome: "Yes", category: "Crypto" }, stories, now),
    { kind: "category", category: "Crypto", stories: [ether, bitcoin] });
});

test("FedNow coverage stays in the economics fallback for a Fed rate market", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const market = { title: "Will the Federal Reserve hike rates at its December meeting?", outcome: "Yes", category: "Economics" };
  const payments = { url: "https://publisher.example/fednow", title: "Federal Reserve Board finalizes FedNow rule",
    source: "Federal Reserve", category: "Economics", publishedAt: "2026-12-03T10:00:00Z" };
  const rates = { ...payments, url: "https://publisher.example/fomc", title: "FOMC holds interest rates steady" };
  assert.deepEqual(marketHeadlines(market, [payments], now), { kind: "category", category: "Economics", stories: [payments] });
  assert.deepEqual(marketHeadlines(market, [payments, rates], now), { kind: "related", category: "Economics", stories: [rates] });
});

test("the entertainment feed retains publisher text and leaves missing excerpts unset", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url !== "https://variety.com/feed/") return new Response(null, { status: 503 });
    return new Response(`<rss><channel>
      <item><title>A director&amp;#39;s story</title><link>https://variety.com/story?a=1&amp;b=2</link>
        <pubDate>Wed, 02 Dec 2026 17:00:00 GMT</pubDate>
        <description><![CDATA[<p>Here&rsquo;s the publisher&#8217;s <strong>excerpt</strong>.</p><script>ignored()</script>]]></description></item>
      <item><title>A second story</title><link>https://variety.com/second-story</link>
        <pubDate>Wed, 02 Dec 2026 17:00:00 GMT</pubDate></item>
    </channel></rss>`);
  });
  const sources = await readNews();
  const { items } = sources.find(({ name }) => name === "Variety");
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { source: "Variety", category: "Entertainment", title: "A director's story",
    url: "https://variety.com/story?a=1&b=2", publishedAt: "2026-12-02T17:00:00.000Z",
    excerpt: "Here’s the publisher’s excerpt." });
  assert.equal(items[1].excerpt, undefined);
});

test("NASA stories keep article links and drop publisher navigation and related panels", async (t) => {
  const url = "https://science.nasa.gov/blog/curiosity/";
  const excerptUrl = "https://www.nasa.gov/news-release/excerpt/";
  t.mock.method(globalThis, "fetch", async (feed) => {
    if (feed !== "https://www.nasa.gov/news-release/feed/") return new Response(null, { status: 503 });
    return new Response(`<rss><channel><item><title>NASA example</title><link>${url}</link>
      <pubDate>Wed, 02 Dec 2026 17:00:00 GMT</pubDate><description>Short description</description>
      <content:encoded><![CDATA[<div class="hds-module wp-block-nasa-blocks-secondary-navigation"><button>Curiosity Home</button><nav>Mission menu</nav></div>
        <div class="wp-block-nasa-blocks-article-intro"><p>2 min read</p><h1>NASA example</h1></div>
        <h2>Details</h2><p>Last paragraph with <a href="/mission/msl-curiosity/science-updates/" target="_self" onclick="ignored()"><br><span>Visit Mission Updates<br></span><svg></svg><br></a>.</p>
        <p><a href="https://science.nasa.gov/mission/msl-curiosity/science-instruments/">Visit the Science Instruments page</a></p>
        <p><a href="http://example.com/">Insecure</a>, <a href="https://user@example.com/">credentials</a> and <a>missing href</a> remain visible.</p>
        <p hidden>Hidden content</p><script>ignored()</script><form><button>Submit</button></form>
        <h2></h2><p>&nbsp;<br></p><ul><li><br><a href="https://example.com/"><svg></svg></a></li></ul>
        <div class="wp-block-nasa-blocks-credits-and-details"><h2>Share</h2><p>Related Terms</p></div>
        <div class="wp-block-nasa-blocks-related-articles"><h2>Explore More</h2></div>
        <div class="wp-block-nasa-blocks-topic-cards">Keep Exploring</div>]]></content:encoded>
      </item><item><title>NASA excerpt</title><link>${excerptUrl}</link>
      <pubDate>Wed, 02 Dec 2026 17:00:00 GMT</pubDate><description>Publisher summary</description>
      <content:encoded><![CDATA[<div class="wp-block-nasa-blocks-credits-and-details"><p>Share</p></div><p><br></p>]]></content:encoded>
      </item></channel></rss>`);
  });
  const body = await readStoryText(url);
  assert.deepEqual(body.filter((entry) => typeof entry !== "string" || entry.trim()), [{ tag: "h3", children: ["Details"] },
    { tag: "p", children: ["Last paragraph with ", { tag: "a", href: "https://science.nasa.gov/mission/msl-curiosity/science-updates/", children: ["Visit Mission Updates"] }, "."] },
    { tag: "p", children: [{ tag: "a", href: "https://science.nasa.gov/mission/msl-curiosity/science-instruments/", children: ["Visit the Science Instruments page"] }] },
    { tag: "p", children: ["Insecure", ", ", "credentials", " and ", "missing href", " remain visible."] }]);
  const [story, excerpt] = (await readNews()).find(({ name }) => name === "NASA").items;
  assert.equal(story.fullTextAvailable, true);
  assert.equal("fullText" in story, false);
  assert.equal(excerpt.fullTextAvailable, undefined);
  assert.equal(excerpt.excerpt, "Publisher summary");
  assert.equal(excerpt.url, excerptUrl);
  assert.equal(await readStoryText(excerptUrl), null);
  assert.equal(await readStoryText("https://decrypt.co/384432/"), null);
});
