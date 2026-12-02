import assert from "node:assert/strict";
import test from "node:test";
import { readNews, readStoryText } from "../web/lib/news.ts";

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
