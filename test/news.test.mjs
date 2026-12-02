import assert from "node:assert/strict";
import test from "node:test";
import { readNews } from "../web/lib/news.ts";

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
