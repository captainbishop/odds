import assert from "node:assert/strict";
import test from "node:test";
import { forwardPositionRequest, positionAccess } from "../web/lib/position-access.ts";

const site = "https://odds-preview.example";
const service = "https://odds-workers.example";
const token = "only-a-virtual-key-used-in-this-test";

function configured(context, values) {
  const original = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  context.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function request({ origin = site, host = "odds-preview.example", authorization, body = '{"side":"up"}', extra = {} } = {}) {
  return new Request(site + "/api/local-position", { method: "POST", body, headers: {
    "Content-Type": "application/json", Host: host, Origin: origin, ...(authorization && { Authorization: authorization }), ...extra,
  } });
}

test("Devnet execution service checks the site origin and private service credentials", (context) => {
  configured(context, { ODDS_POSITION_ORIGIN: site, ODDS_POSITION_SERVER_TOKEN: token, ODDS_POSITION_SERVER_URL: "" });
  assert.equal(positionAccess(request()), 403);
  assert.equal(positionAccess(request({ authorization: "Bearer " + token })), null);
  assert.equal(positionAccess(request({ authorization: "Bearer " + token, origin: "https://other.example" })), 403);
  assert.equal(positionAccess(request({ authorization: "Bearer " + token, extra: { "Sec-Fetch-Site": "cross-site" } })), 403);
});

test("Vercel relays only a bounded, same-origin request and keeps service credentials out of the reply", async (context) => {
  configured(context, { ODDS_POSITION_ORIGIN: site, ODDS_POSITION_SERVER_TOKEN: token, ODDS_POSITION_SERVER_URL: service });
  const upstream = context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, service + "/api/local-position");
    assert.equal(options.method, "POST");
    assert.equal(options.body, '{"side":"up"}');
    assert.equal(options.headers.get("authorization"), "Bearer " + token);
    assert.equal(options.headers.get("origin"), site);
    assert.equal(options.headers.get("cookie"), null);
    return Response.json({ error: "Market is unavailable." }, { status: 409, headers: { "Set-Cookie": "test=secret" } });
  });
  for (const value of [request({ origin: "https://other.example" }), request({ host: "other.example" }),
    request({ extra: { "Sec-Fetch-Site": "cross-site" } })]) {
    assert.equal((await forwardPositionRequest(value, "/api/local-position", 2048)).status, 403);
  }
  assert.equal((await forwardPositionRequest(request({ body: "x".repeat(2049) }), "/api/local-position", 2048)).status, 413);
  assert.equal(upstream.mock.calls.length, 0);
  const response = await forwardPositionRequest(request({ authorization: "Bearer user-supplied", extra: { Cookie: "session=sample" } }), "/api/local-position", 2048);
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { error: "Market is unavailable." });
  assert.equal(upstream.mock.calls.length, 1);
});
