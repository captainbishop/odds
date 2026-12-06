import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, unlink, rmdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { forwardPositionRequest, positionAccess } from "../web/lib/position-access.ts";

const site = "https://odds-preview.example";
const service = "https://odds-workers.example";
const token = "only-a-virtual-key-used-in-this-test";

test("the position service loads the opening oracle and distinct replacement settlement oracles", async () => {
  const { readPositionOracles, readPositionSigners } = await import("../web/lib/local-position-config.ts");
  const { getAddressDecoder } = createRequire(new URL("../web/package.json", import.meta.url))("@solana/kit");
  const key = () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    return [...privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32),
      ...publicKey.export({ format: "der", type: "spki" }).subarray(-32)];
  };
  const [oracle, replacement] = [key(), key()];
  const dir = await mkdtemp(join(tmpdir(), "odds-oracles-"));
  const path = join(dir, "signers.json");
  try {
    const save = input => writeFile(path, JSON.stringify(input), { mode: 0o600 });
    await save({ oracle });
    const [primary] = await readPositionSigners(path, ["oracle"]);
    assert.deepEqual((await readPositionOracles(path)).map(signer => signer.address), [primary.address]);
    await save({ oracle, settlementOracles: [replacement] });
    assert.deepEqual((await readPositionOracles(path)).map(signer => signer.address),
      [primary.address, getAddressDecoder().decode(Uint8Array.from(replacement.slice(32)))]);
    for (const settlementOracles of [[oracle], [replacement, replacement], [[42]], [key(), key(), key(), key(), key()]]) {
      await save({ oracle, settlementOracles });
      await assert.rejects(() => readPositionOracles(path), /Invalid test position signer configuration/);
    }
  } finally {
    await unlink(path).catch(() => {});
    await rmdir(dir);
  }
});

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

test("Devnet receipt lookup falls back only when the hosted RPC has no transaction history", async (context) => {
  configured(context, { ODDS_DEVNET_RPC_URL: "https://rpc.example/" });
  let failure = -32011;
  const upstream = context.mock.method(globalThis, "fetch", async (url, options) => {
    const { id, method, params } = JSON.parse(options.body);
    assert.equal(method, "getTransaction");
    assert.equal(params[1].commitment, "confirmed");
    return Response.json({ jsonrpc: "2.0", id, ...(new URL(url).hostname === "rpc.example"
      ? { error: { code: failure, message: "Unavailable" } } : { result: null }) });
  });
  const { readServerTransaction } = await import("../web/lib/server-wallet-chain.ts");
  const signature = "5pWyvy8ZoKKVB3NgS5aPuxdyanb3qzYUCkJ6GhEW6X58WQexNzzrUQQsmCqBfCpT1HCAK1tkQRHS8JiS5wXKBpwy";
  assert.equal(await readServerTransaction(signature), null);
  assert.deepEqual(upstream.mock.calls.map(({ arguments: [url] }) => new URL(url).hostname), ["rpc.example", "api.devnet.solana.com"]);
  failure = -32602;
  await assert.rejects(() => readServerTransaction(signature));
  assert.equal(upstream.mock.calls.length, 3);
});

test("Devnet workers keep recent confirmations and can recover missing confirmations from history", async (context) => {
  configured(context, { ODDS_DEVNET_RPC_URL: "https://rpc.example/" });
  const recent = "5pWyvy8ZoKKVB3NgS5aPuxdyanb3qzYUCkJ6GhEW6X58WQexNzzrUQQsmCqBfCpT1HCAK1tkQRHS8JiS5wXKBpwy";
  const older = "24PecJj5bVRAWLhfqnGmhPc6uQ7yAkNCsWt5cKQLQVz8dC4LNuceM5t5jSTzxpFYRXDSsFqGoi4PLsS3A79URNp2";
  const status = { confirmationStatus: "finalized", confirmations: null, err: null, slot: 12, status: { Ok: null } };
  const upstream = context.mock.method(globalThis, "fetch", async (url, options) => {
    const { id, method, params } = JSON.parse(options.body);
    assert.equal(method, "getSignatureStatuses");
    if (!params[1]?.searchTransactionHistory) {
      assert.equal(new URL(url).hostname, "rpc.example");
      assert.deepEqual(params[0], [recent, older]);
      return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 45 }, value: [status, null] } });
    }
    assert.deepEqual(params[0], [older]);
    return Response.json({ jsonrpc: "2.0", id, ...(new URL(url).hostname === "rpc.example"
      ? { error: { code: -32011, message: "Transaction history unavailable" } }
      : { result: { context: { slot: 45 }, value: [{ ...status, slot: 9 }] } }) });
  });
  const { readServerSignatureStatuses } = await import("../web/lib/server-wallet-chain.ts");
  assert.deepEqual((await readServerSignatureStatuses([recent, older])).map(result => result?.slot), [12n, 9n]);
  assert.equal(upstream.mock.calls.length, 3);
});
