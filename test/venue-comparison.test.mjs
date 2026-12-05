import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "../web/app/api/venue-comparison/route.ts";

const condition = "0x" + "1".repeat(64);
const kalshi = "KXTEST-26-X";
const yesToken = "123";
const noToken = "456";
const close = new Date(Date.now() + 86_400_000).toISOString();
const source = "https://example.org/official";
const title = "Will the official total reach 100 by the deadline?";
const rules = 'Resolves Yes when the official result in the named report is at least 100 by the listed deadline. Otherwise resolves No.';
const query = (changes = {}) => new Request("http://localhost/api/venue-comparison?" + new URLSearchParams({
  kalshi, polymarket: condition, outcome: "yes", contracts: "10", ...changes,
}));

function mockBooks(ctx) {
  const fixture = { kalshiRules: rules, polyRules: rules, polyTitle: title, polyClose: close, polySource: source, polyLabel: "", kalshiLabel: "",
    kalshiDepth: "15.00", polyDepth: "20", polyFee: 0.07, polyAge: "0", polyAsk: "0.41", polyMinimum: 5,
    overrides: [], overrideCursor: "" };
  const reads = ctx.mock.method(globalThis, "fetch", async (value, init) => {
    const url = new URL(value);
    assert.equal(init?.method ?? "GET", "GET");
    const mock = (data, headers) => Response.json(data, { headers });
    const date = new Date().toUTCString();
    if (url.hostname === "gamma-api.polymarket.com") {
      return mock([{ id: "101", conditionId: condition, slug: "official-total", question: fixture.polyTitle,
        outcomes: '["Yes","No"]', outcomePrices: '["0.40","0.60"]', clobTokenIds: '["123","456"]',
        endDate: fixture.polyClose, resolutionSource: fixture.polySource, groupItemTitle: fixture.polyLabel, description: fixture.polyRules, acceptingOrders: true, active: true, closed: false }]);
    }
    if (url.pathname.endsWith("/markets/" + kalshi)) {
      return mock({ market: { ticker: kalshi, event_ticker: "KXTEST-26", title, market_type: "binary", notional_value_dollars: "1.0000",
        status: "active", close_time: close, last_price_dollars: "0.40", rules_primary: fixture.kalshiRules, yes_sub_title: fixture.kalshiLabel,
        price_ranges: [{ start: "0.01", end: "0.99", step: "0.01" }] } });
    }
    if (url.pathname.endsWith("/orderbook")) {
      return mock({ orderbook_fp: { yes_dollars: [["0.38", fixture.kalshiDepth]], no_dollars: [["0.60","5.00"],["0.57",fixture.kalshiDepth]] } }, { date });
    }
    if (url.pathname.endsWith("/events/fee_changes")) return mock({ cursor: fixture.overrideCursor, event_fee_changes: fixture.overrides });
    if (url.pathname.endsWith("/series/KXTEST")) return mock({ series: { ticker: "KXTEST", fee_type: "quadratic", fee_multiplier: 1,
      settlement_sources: [{ name: "Report", url: source }] } });
    if (url.pathname.startsWith("/clob-markets/")) return mock({ c: condition, t: [{ o: "Yes", t: yesToken }, { o: "No", t: noToken }],
      ao: true, mos: fixture.polyMinimum, mts: 0.01, fd: { r: fixture.polyFee, e: 1, to: true } });
    if (url.pathname === "/book") {
      const token = url.searchParams.get("token_id");
      return mock({ market: condition, asset_id: token, timestamp: Date.now().toString(),
        bids: [{ price: token === yesToken ? "0.37" : "0.55", size: "10" }],
        asks: [{ price: token === yesToken ? fixture.polyAsk : "0.59", size: fixture.polyDepth }] }, { date, age: fixture.polyAge });
    }
    if (url.pathname.endsWith("/candlesticks")) return mock({ candlesticks: [] });
    if (url.pathname === "/prices-history") return mock({ history: [] });
    throw new Error("Unexpected public upstream path " + url.pathname);
  });
  return { fixture, reads };
}

test("venue comparison ranks whole-size, fee-inclusive prices at an exact pair", async ctx => {
  mockBooks(ctx);
  const response = await GET(query());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, "ready");
  assert.equal(data.quotes.length, 2);
  assert.equal(data.quotes[0].detail.market.venue, "Polymarket");
  assert.equal(data.quotes[0].limit, 4100);
  assert.equal(data.quotes[0].fee, 0.16933);
  assert.equal(data.quotes[1].limit, 4300);
  assert.equal(data.quotes[1].subtotal, 4.15);
  assert.equal(data.quotes[1].fee, 0.1698);
  assert.equal(data.contracts, 10);
  assert.ok(data.expiresAt > Date.now());
});

test("venue comparison with same headline withholds routing when settlement changes", async ctx => {
  const { fixture, reads } = mockBooks(ctx);
  fixture.polyRules += " Unofficial estimates also qualify.";
  const data = await (await GET(query())).json();
  assert.equal(data.status, "different");
  assert.deepEqual(data.quotes, []);
  assert.equal(data.markets[1].rules, fixture.polyRules);
  assert.equal(reads.mock.calls.some(({ arguments: [url] }) => new URL(url).pathname.includes("/fee_changes")), false);
});

test("different deadlines and sources invalidate matching rules", async ctx => {
  const { fixture } = mockBooks(ctx);
  fixture.polyClose = new Date(Date.parse(close) + 86_400_000).toISOString();
  assert.equal((await (await GET(query())).json()).status, "different");
  fixture.polyClose = close;
  fixture.polySource = "https://example.org/different-report";
  assert.equal((await (await GET(query())).json()).status, "different");
});

test("stale, undersized and fee-unknown quotes cannot be selected", async ctx => {
  const { fixture } = mockBooks(ctx);
  fixture.polyAge = "60";
  let data = await (await GET(query())).json();
  assert.equal(data.status, "unavailable");
  assert.deepEqual(data.quotes, []);
  fixture.polyAge = "0";
  fixture.polyDepth = "9";
  data = await (await GET(query())).json();
  assert.equal(data.status, "unavailable");
  fixture.polyDepth = "20";
  fixture.polyFee = null;
  data = await (await GET(query())).json();
  assert.equal(data.status, "unavailable");
  fixture.polyFee = 0.07;
  fixture.overrideCursor = "unexpected-more";
  data = await (await GET(query())).json();
  assert.equal(data.status, "unavailable");
});

test("No comparison addresses the negative token and complementary Kalshi price", async ctx => {
  const { reads } = mockBooks(ctx);
  const data = await (await GET(query({ outcome: "no" }))).json();
  assert.equal(data.status, "ready");
  assert.deepEqual(data.quotes.map(({ limit }) => limit).sort((a,b) => a-b), [5900, 6200]);
  assert.ok(reads.mock.calls.some(({ arguments: [url] }) => new URL(url).searchParams.get("token_id") === noToken));
});

test("an active Kalshi fee override can change the ranked route", async ctx => {
  const { fixture } = mockBooks(ctx);
  fixture.overrides = [{ id: "fee-change", event_ticker: "KXTEST-26", series_ticker: "KXTEST",
    fee_type_override: "quadratic", fee_multiplier_override: 0.25, scheduled_ts: new Date(Date.now() - 1000).toISOString() }];
  const data = await (await GET(query())).json();
  assert.equal(data.quotes[0].detail.market.venue, "Kalshi");
  assert.equal(data.quotes[0].fee, 0.0425);
  fixture.overrides[0].scheduled_ts = new Date(Date.now() + 1000).toISOString();
  assert.equal((await (await GET(query())).json()).status, "unavailable");
});

test("routing rejects malformed identifiers before reading public venues", async ctx => {
  const { reads } = mockBooks(ctx);
  assert.equal((await GET(query({ kalshi: "../balance" }))).status, 400);
  assert.equal((await GET(query({ outcome: "sell" }))).status, 400);
  assert.equal(reads.mock.calls.length, 0);
});

test("a different outcome label prevents routing when the question and rules are generic", async ctx => {
  const { fixture } = mockBooks(ctx);
  fixture.kalshiLabel = "Entity A";
  fixture.polyLabel = "Entity B";
  const data = await (await GET(query())).json();
  assert.equal(data.status, "different");
  assert.deepEqual(data.quotes, []);
});
