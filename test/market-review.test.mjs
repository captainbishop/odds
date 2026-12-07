import test from "node:test";
import assert from "node:assert/strict";
import { reviewDepth, findVolumeRush, referenceMark, positionReference } from "../web/lib/review.ts";
import { polyDetail, readChartHistory, readMarketCatalog } from "../web/lib/markets.ts";
import { pointAtOrBefore } from "../web/lib/market-history.ts";
import { rankTrendingMarkets } from "../web/lib/market-discovery.ts";
import { openingCollateral } from "../web/lib/position-protocol.ts";
import { sizeForDollars, sizeForMargin } from "../web/lib/trade-size.ts";

const now = Date.parse("2026-12-01T14:00:00Z");
const book = {
  fetchedAt: new Date(now - 8_000).toISOString(),
  publishedAt: null,
  bids: [{ price: 0.42, size: 45 }],
  asks: [{ price: 0.44, size: 10 }, { price: 0.47, size: 20 }],
};

test("trending order updates with venue activity and ranks a verified rush first", () => {
  const markets = [
    { venue: "Kalshi", id: "A", volume24h: 100_000 },
    { venue: "Kalshi", id: "B", volume24h: 120_000 },
    { venue: "Polymarket", id: "C", volume24h: 80 },
    { venue: "Polymarket", id: "D", volume24h: 20 },
  ];
  assert.deepEqual(rankTrendingMarkets(markets, new Map()).map(({ id }) => id), ["C", "B", "A", "D"]);
  assert.equal(rankTrendingMarkets(markets, new Map([["A", { ratio: 4 }]]))[0].id, "A");
  assert.equal(rankTrendingMarkets(markets.map((market) => market.id === "D" ? { ...market, volume24h: 500 } : market), new Map())[0].id, "D");
});

test("the Kalshi combo listing pages through active contracts and ignores finalized ones", async (t) => {
  const row = { ticker: "KXCOMBO-TEST-A", event_ticker: "KXCOMBO-TEST", title: "A and B both win",
    status: "active", last_price_dollars: "0.42", volume_24h_fp: "12", close_time: new Date(Date.now() + 86_400_000).toISOString() };
  const requested = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    assert.equal(url.hostname, "api.elections.kalshi.com");
    assert.ok(url.pathname.endsWith("/markets"));
    assert.equal(url.searchParams.get("mve_filter"), "only");
    assert.equal(url.searchParams.get("status"), "open");
    const cursor = url.searchParams.get("cursor");
    requested.push(cursor);
    return Response.json(cursor === "pageTwo"
      ? { markets: [{ ...row, ticker: "KXCOMBO-TEST-C" }], cursor: "pageTwo" }
      : { markets: [row, { ...row, ticker: "KXCOMBO-TEST-B", status: "finalized" }], cursor: "pageTwo" });
  });
  const first = await readMarketCatalog([["Kalshi combos", ""]]);
  assert.deepEqual(first.markets.map(({ venue, id, category }) => [venue, id, category]), [["Kalshi", row.ticker, "Combos"]]);
  const second = await readMarketCatalog([["Kalshi combos", first.venues[0].next]]);
  assert.deepEqual(second.markets.map(({ id }) => id), ["KXCOMBO-TEST-C"]);
  assert.equal(second.venues[0].next, null);
  assert.deepEqual(requested, [null, "pageTwo"]);
});

test("market chart aligns separate Kalshi histories on the same time range", async (t) => {
  const end = Math.floor(Date.now() / 60_000) * 60;
  const called = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    const id = url.pathname.split("/").at(-2);
    called.push(id);
    assert.equal(url.searchParams.get("period_interval"), "1");
    const values = id === "KXCHART-ONE" ? ["0.24", "0.28"] : ["0.65", "0.62"];
    return Response.json({ candlesticks: [
      { end_period_ts: end - 91300, price: { close_dollars: "0.19" } },
      { end_period_ts: end - 60, price: { close_dollars: values[1] } },
      { end_period_ts: end - 120, price: { close_dollars: values[0] } },
    ] });
  });
  const history = await readChartHistory("Kalshi", ["KXCHART-ONE", "KXCHART-TWO"], "1D", false);
  assert.deepEqual(called, ["KXCHART-ONE", "KXCHART-TWO"]);
  assert.equal(history.cadence, 60);
  assert.equal(history.end - history.start, 86400);
  assert.deepEqual(history.lines.map((line) => line.points.map(({ price }) => price)), [[0.24, 0.28], [0.65, 0.62]]);
  assert.equal(pointAtOrBefore(history.lines[1].points, end - 100, 60)?.price, 0.65);
  assert.equal(pointAtOrBefore(history.lines[1].points, end - 150, 60), null);

  const binary = await readChartHistory("Kalshi", ["KXCHART-ONE"], "1D", true);
  assert.equal(binary.lines[1].basis, "implied");
  assert.deepEqual(binary.lines[1].points.map(({ price }) => price), [0.76, 0.72]);
});

test("binary Polymarket chart requests real prices for both outcome tokens", async (t) => {
  const id = "0x" + "3".repeat(64);
  const end = Math.floor(Date.now() / 60_000) * 60;
  const observedTokens = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.hostname === "gamma-api.polymarket.com") {
      assert.equal(url.searchParams.get("condition_ids"), id);
      return Response.json([{ conditionId: id, outcomes: '["Yes","No"]', outcomePrices: '["0.56","0.44"]',
        clobTokenIds: '["987654321","123456789"]' }]);
    }
    const token = url.searchParams.get("market");
    observedTokens.push(token);
    return Response.json({ history: [{ t: end - 120, p: token === "987654321" ? .55 : .46 }] });
  });
  const history = await readChartHistory("Polymarket", [id], "6H", true);
  assert.deepEqual(observedTokens, ["987654321", "123456789"]);
  assert.deepEqual(history.lines.map(({ basis, points }) => [basis, points[0].price]), [["observed", .55], ["observed", .46]]);
});

test("an upward price-exposure review walks the correct side of the reference book", () => {
  const review = reviewDepth(book, "up", 20, now);
  assert.equal(review.status, "ready");
  assert.equal(review.average, 0.455);
  assert.equal(review.limit, 0.47);
  assert.equal(review.boundaryLoss, 9.1);
});

test("downward exposure measures loss if the tracked outcome jumps to one dollar", () => {
  assert.equal(reviewDepth(book, "down", 20, now).boundaryLoss, 11.6);
});

test("order review withholds terms when book depth or freshness is insufficient", () => {
  assert.equal(reviewDepth(book, "up", 31, now).status, "depth");
  assert.equal(reviewDepth(book, "up", 10, now + 30_000).status, "stale");
  assert.equal(reviewDepth({ ...book, publishedAt: new Date(now - 31_000).toISOString() }, "up", 1, now).status, "stale");
  assert.equal(reviewDepth(book, "up", 0, now).status, "size");
  const crossed = { ...book, bids: [{ price: 0.45, size: 45 }] };
  assert.equal(reviewDepth(crossed, "up", 10, now).status, "crossed");
});

test("weighted entry determines both sides of the protection estimate", () => {
  const long = openingCollateral(Math.round(reviewDepth(book, "up", 20, now).average * 10_000), "up", 20);
  const short = openingCollateral(Math.round(reviewDepth(book, "down", 20, now).average * 10_000), "down", 20);
  assert.deepEqual(long, { trader: 50_500n, protection: 45_500n, maker: 109_000n, closeFee: 5_000n });
  assert.deepEqual(short, { trader: 63_000n, protection: 58_000n, maker: 84_000n, closeFee: 5_000n });
});

test("the margin budget buys only as much size as live depth and collateral allow", () => {
  assert.equal(sizeForMargin(book, "up", now, 50_500n, false), 20);
  assert.equal(sizeForMargin(book, "up", now, 50_499n, false), 19);
  assert.equal(sizeForMargin(book, "down", now, 63_000n, false), 20);
  assert.equal(sizeForMargin(book, "up", now + 30_000, 50_500n, false), 0);
  assert.equal(sizeForMargin(book, "up", now, 100_000n, false), 30);
  assert.equal(sizeForMargin(book, "up", now, 100_000n, false, 4400), 10);
  assert.equal(sizeForMargin(book, "up", now, 100_000n, false, 4300), 0);
  assert.equal(sizeForMargin(book, "down", now, 63_000n, false, 4300), 0);
  assert.equal(sizeForMargin(book, "down", now, 63_000n, false, 4200), 20);
});

test("a venue amount is rounded down to whole shares at the entered limit", () => {
  assert.equal(sizeForDollars("47", 4700), 100);
  assert.equal(sizeForDollars("46.99", 4700), 99);
  assert.equal(sizeForDollars("10", null), 0);
});

test("on-market tracking uses the midpoint only while both sides of the book are fresh", () => {
  assert.equal(referenceMark(book, now), 0.43);
  assert.equal(referenceMark(book, now + 30_000), null);
  assert.equal(referenceMark({ ...book, bids: [] }, now), null);
  assert.equal(referenceMark({ ...book, bids: [{ price: 0.46, size: 20 }] }, now), null);
});

test("a rush uses a completed, contiguous hour and a twelve-hour venue baseline", () => {
  const hour = 3600;
  const end = now / 1000;
  const candles = Array.from({ length: 13 }, (_, i) => ({
    time: end - (12 - i) * hour, price: 0.42, volume: i === 12 ? 900 : 200,
  }));
  assert.deepEqual(findVolumeRush(candles, now), { latest: 900, baseline: 200, ratio: 4.5, end });
  assert.equal(findVolumeRush(candles.filter((_, i) => i !== 5), now), null);
  assert.equal(findVolumeRush(candles, now + 2 * hour * 1000), null);
});
test("the final venue result is distinct from an old trade and requires the original contract terms", () => {
  const terms = { venue: "Kalshi", id: "KXNBAGAME-26DEC02SACPHX-SAC", outcome: "Yes", rulesVersion: "original" };
  const market = { ...terms, url: "https://kalshi.com/markets/kxnbagame/kxnbagame-26dec02sacphx", price: .01 };
  const detail = { market, rulesVersion: "original", book: null, marketClosed: true };
  assert.deepEqual(positionReference(terms, detail, 1), { kind: "closed" });
  assert.deepEqual(positionReference(terms, { ...detail, venueResult: 0 }, 1), { kind: "resolved", price: 0, url: market.url });
  assert.deepEqual(positionReference(terms, { ...detail, venueResult: 0, rulesVersion: "changed" }, 1), { kind: "changed" });
});


test("Polymarket can serve an unchanged book fresh, while a cached response stays stale", async (t) => {
  const observed = Date.now();
  const quietMarket = "0x" + "a".repeat(64);
  const cachedMarket = "0x" + "b".repeat(64);
  const marketByToken = { "10001": quietMarket, "10002": cachedMarket };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.hostname === "gamma-api.polymarket.com" && url.pathname === "/markets") {
      const id = url.searchParams.get("condition_ids");
      return Response.json([{
        conditionId: id, slug: "dune-3-test", question: "Will Dune 3 win?", description: "Resolution rules.",
        outcomes: '["Dune 3","Avengers"]', outcomePrices: '["0.0145","0.9855"]',
        clobTokenIds: JSON.stringify([id === quietMarket ? "10001" : "10002", "2"]),
        active: true, acceptingOrders: true, closed: false,
      }]);
    }
    if (url.hostname === "clob.polymarket.com" && url.pathname === "/book") {
      const token = url.searchParams.get("token_id");
      const headers = { Date: new Date(observed).toUTCString() };
      if (token === "10002") headers.Age = "90";
      return Response.json({
        market: marketByToken[token], asset_id: token, timestamp: String(observed - 420_000),
        bids: [{ price: "0.005", size: "150" }], asks: [{ price: "0.024", size: "422" }],
      }, { headers });
    }
    if (url.pathname === "/prices-history") return Response.json({ history: [] });
    assert.fail("Unexpected source " + url);
  });

  const quiet = await polyDetail(quietMarket);
  const cached = await polyDetail(cachedMarket);
  assert.equal(reviewDepth(quiet.book, "up", 100, Date.now()).average, 0.024);
  assert.equal(referenceMark(quiet.book, Date.now()), 0.0145);
  assert.equal(reviewDepth(cached.book, "up", 100, Date.now()).status, "stale");
  assert.equal(referenceMark(cached.book, Date.now()), null);
});
