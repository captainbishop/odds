import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { compareHeadlineToPortfolio } from "../web/lib/portfolio-agent.ts";
import { readKalshiWithKey } from "../web/lib/kalshi-key-client.ts";
import { kalshiKeyScope } from "../web/lib/venue-connection.ts";
import { kalshiPortfolioPage, readPolyPortfolio } from "../web/lib/portfolio-data.ts";
import {
  authorizeKalshi, exchangeKalshi, issuer, oauthCookie, openKalshi, readKalshiPortfolio, sealKalshi, sessionCookie,
} from "../web/lib/kalshi-portfolio.ts";

const wallet = "0x" + "a".repeat(40);
const condition = "0x" + "3".repeat(64);

test("the key import accepts only read access and the specific trade permission", () => {
  assert.deepEqual(kalshiKeyScope(["read"]), { canTrade: false });
  assert.deepEqual(kalshiKeyScope(["write::trade", "read"]), { canTrade: true });
  for (const scopes of [["read", "write"], ["read", "write::transfer"], ["write::trade"], [], null]) {
    assert.equal(kalshiKeyScope(scopes), null);
  }
});

test("Kalshi account reads send a path-bound signature and never send the signing key", async (t) => {
  const keys = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const seen = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/portfolio/kalshi-key");
    const body = JSON.parse(options.body);
    assert.deepEqual(Object.keys(body).sort(), ["cursor", "id", "network", "signature", "timestamp", "view"]);
    assert.equal(body.cursor, "page-2");
    assert.equal(body.network, "demo");
    const message = new TextEncoder().encode(body.timestamp + "GET/trade-api/v2/portfolio/fills");
    assert.equal(await crypto.subtle.verify("Ed25519", keys.publicKey, Buffer.from(body.signature, "base64"), message), true);
    return Response.json({ rows: [] });
  });
  await readKalshiWithKey({ signer: keys.privateKey, id: "kalshi-test-key", network: "demo", canTrade: true }, "activity", "page-2");
  assert.equal(seen.mock.callCount(), 1);
});

test("Polymarket follows the wallet and cursor and rejects rows for a different wallet", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    const request = new URL(url);
    assert.equal(request.origin, "https://data-api.polymarket.com");
    assert.equal(request.pathname, "/v2/positions");
    assert.equal(request.searchParams.get("user"), wallet);
    assert.equal(request.searchParams.get("status"), "CLOSED");
    assert.equal(request.searchParams.get("cursor"), "poly-cursor");
    return Response.json({ data: [{ proxy_wallet: "0x" + "b".repeat(40), token_id: "12", condition_id: condition, title: "Market" }], pagination: {} });
  });
  await assert.rejects(readPolyPortfolio(wallet, "closed", "poly-cursor"), /unexpected wallet/);
});

test("Kalshi reads signed position quantities, source amounts and settlement payouts distinctly", () => {
  const positions = kalshiPortfolioPage({ market_positions: [{ ticker: "KX-1", position_fp: "-2.50", market_exposure_dollars: "1.25" },
    { ticker: "KX-2", position_fp: "0.00" }], cursor: "kalshi-next" }, "positions");
  assert.equal(positions.cursor, "kalshi-next");
  assert.deepEqual(positions.rows.map(({ outcome, quantity, amount, currency }) => ({ outcome, quantity, amount, currency })),
    [{ outcome: "No", quantity: "2.50", amount: "1.25", currency: "USD" }]);
  const settlements = kalshiPortfolioPage({ settlements: [{ ticker: "KX-1", revenue: 250, market_result: "no" }] }, "closed");
  assert.equal(settlements.rows[0].label, "Settled");
  assert.equal(settlements.rows[0].amount, "2.50");
  assert.throws(() => kalshiPortfolioPage({ example: [] }, "positions"));
});

test("Kalshi exchanges a state-bound PKCE authorization and scopes sealed cookies to their purpose", async (t) => {
  const origin = "https://odds.example";
  const config = { origin, callback: origin + "/api/portfolio/kalshi/callback", clientId: origin + "/api/portfolio/kalshi/client", key: randomBytes(32) };
  const { authorize, challenge } = authorizeKalshi(config);
  assert.equal(authorize.searchParams.get("scope"), "read::mcp_portfolio");
  assert.equal(authorize.searchParams.get("resource"), issuer + "/mcp");
  assert.equal(authorize.searchParams.get("code_challenge"), createHash("sha256").update(challenge.verifier).digest("base64url"));
  const sealed = sealKalshi(challenge, oauthCookie, config);
  assert.equal(openKalshi(sealed, sessionCookie, config), null);
  const exchange = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, issuer + "/v1/oauth/token");
    assert.equal(options.body.get("code_verifier"), challenge.verifier);
    return Response.json({ access_token: "fixture", expires_in: 600, scope: "read::mcp_portfolio", token_type: "Bearer" });
  });
  await assert.rejects(exchangeKalshi(new URLSearchParams({ state: "x".repeat(43), code: "fixture" }), sealed, config), /Invalid Kalshi authorization/);
  assert.equal(exchange.mock.callCount(), 0);
  const session = await exchangeKalshi(new URLSearchParams({ state: challenge.state, code: "fixture", iss: issuer }), sealed, config);
  assert.equal(session.accessToken, "fixture");
  assert.equal(exchange.mock.callCount(), 1);
});

test("the Kalshi connection only calls the fixed read tool for the selected portfolio view", async (t) => {
  const methods = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const request = JSON.parse(options.body);
    methods.push(request.method);
    assert.equal(url, issuer + "/mcp");
    assert.equal(options.headers.get("authorization"), "Bearer fixture");
    if (request.method === "initialize") return Response.json({ id: request.id, result: { protocolVersion: "2025-06-18" } });
    assert.equal(options.headers.get("mcp-protocol-version"), "2025-06-18");
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    assert.deepEqual(request.params, { name: "get_fills", arguments: { limit: 20, cursor: "same-cursor" } });
    return Response.json({ id: request.id, result: { content: [{ type: "text", text: JSON.stringify({
      fills: [{ market_ticker: "KX-1", fill_id: "fill123", purchased_side: "no", count_fp: "2.50", fee_cost: "0.01" }], cursor: null,
    }) }] } });
  });
  const activity = await readKalshiPortfolio({ accessToken: "fixture", expiresAt: Date.now() + 60_000 }, "activity", "same-cursor");
  assert.deepEqual(methods, ["initialize", "notifications/initialized", "tools/call"]);
  assert.equal(activity.rows[0].key, "fill123");
  assert.equal(activity.rows[0].outcome, "no");
  assert.equal(activity.rows[0].amount, "0.01");
});

test("headline analysis only treats a matching venue and contract as held exposure", async (t) => {
  const relatedMarket = { venue: "Polymarket", id: condition, title: "Release date before March?", outcome: "Yes", url: "https://polymarket.com/event/example" };
  const otherVenue = { ...relatedMarket, venue: "Kalshi", id: "KX-2" };
  let detailCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.includes("kalshi/status")) return Response.json({ state: "connected" });
    if (url.includes("kalshi/data")) return Response.json({ rows: [{ venue: "Kalshi", marketId: "KX-1", outcome: "Yes", title: relatedMarket.title }] });
    if (url.includes("/polymarket")) return Response.json({ rows: [{ venue: "Polymarket", marketId: condition, outcome: "No" }] });
    const request = JSON.parse(options.body);
    if (!request.market) return Response.json({ markets: [relatedMarket, otherVenue], title: "Markets", evidence: [], points: [] });
    assert.equal(request.market.id, condition);
    assert.equal(request.market.venue, "Polymarket");
    assert.deepEqual(Object.keys(request).sort(), ["headline", "market", "mode", "prompt", "story"]);
    detailCalls++;
    return Response.json({ title: "Resolution check", points: ["The official date controls settlement."], evidence: [] });
  });
  const answer = await compareHeadlineToPortfolio(wallet, { url: "https://example.com/article", title: "Release date leaks", source: "Publisher" });
  assert.equal(answer.title, "Positions tied to this headline");
  assert.equal(detailCalls, 1);
  assert.equal(answer.markets.length, 1);
  assert.equal(answer.markets[0].venue, "Polymarket");
  assert.match(answer.points[1], /No/);
});
