import assert from "node:assert/strict";
import test from "node:test";
import { readNews, readStoryText } from "../web/lib/news.ts";
import { marketHeadlines } from "../web/lib/market-headlines.ts";
import { feedSnapshot, reconcileFeed } from "../web/lib/timeline.ts";

test("feed refresh drops removed rows and only queues newly published items", () => {
  const post = (id, time) => ({ id, createdAt: new Date(time).toISOString() });
  const retained = post("kept", 2000);
  const snapshot = feedSnapshot([retained, post("removed", 1500)], 4000);
  const updated = { ...retained, author: "new_handle" };
  const delayed = post("late archive row", 3000);
  const incoming = post("new", 6000);
  assert.deepEqual(reconcileFeed(snapshot, [incoming, updated, delayed], post => post.id),
    { visible: [updated], incoming: [incoming] });
  assert.deepEqual(reconcileFeed(feedSnapshot([], 4000), [delayed, incoming], post => post.id),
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

test("full publisher text keeps article structure and drops active content and destinations", async (t) => {
  const url = "https://www.nasa.gov/news-release/example/";
  t.mock.method(globalThis, "fetch", async (feed) => {
    if (feed !== "https://www.nasa.gov/news-release/feed/") return new Response(null, { status: 503 });
    return new Response(`<rss><channel><item><title>NASA example</title><link>${url}</link>
      <pubDate>Wed, 02 Dec 2026 17:00:00 GMT</pubDate><description>Short description</description>
      <content:encoded><![CDATA[<h2>Schedule</h2><p>Last paragraph with <a href="https://example.com/">details</a>.</p><script>ignored()</script>]]></content:encoded>
      </item></channel></rss>`);
  });
  assert.deepEqual(await readStoryText(url), [{ tag: "h3", children: ["Schedule"] },
    { tag: "p", children: ["Last paragraph with ", "details", "."] }]);
  const story = (await readNews()).find(({ name }) => name === "NASA").items[0];
  assert.equal(story.fullTextAvailable, true);
  assert.equal("fullText" in story, false);
  assert.equal(await readStoryText("https://decrypt.co/384432/"), null);
});
