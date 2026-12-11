import assert from "node:assert/strict";
import test from "node:test";

const site = "https://odds.example";
const program = "CYCBVrs2bqmkUVdf3txkqLAVNmXJ1tPMa13F7KimtySH";
const genesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const vaults = ["HfCCn7uodaEtVHBe8pE8SWzrrPgr2HwkdSpoiwXYqHma", "DpiPWzaF1SDLM9qhcQ5es6bZkcAYa1mUs8L4Vn97ShNR"];
const data = [Buffer.alloc(246).toString("base64"), "base64"];

process.env.NEXT_PUBLIC_ODDS_WALLET_NETWORK = "devnet";
process.env.NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM = program;
process.env.ODDS_DEVNET_RPC_URL = "https://rpc.example/";
process.env.ODDS_POSITION_ORIGIN = site + "/";

const { POST } = await import("../web/app/api/local-position/status/route.ts");

function request(input, origin = site) {
  return new Request(site + "/api/local-position/status", { method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(input) });
}

test("one hosted clock serves a batch and a later exit check reads the chain again", async (t) => {
  let slot = 501;
  let time = 1_796_906_000;
  const chain = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(url).origin, "https://rpc.example");
    const { id, method, params } = JSON.parse(options.body);
    let result;
    if (method === "getGenesisHash") result = genesis;
    else if (method === "getMultipleAccounts") {
      assert.equal(params[1].commitment, "confirmed");
      result = { context: { slot }, value: params[0].map(address => vaults.includes(address)
        ? { data, executable: false, lamports: 2_000_000, owner: program, rentEpoch: 0, space: 246 }
        : null) };
    } else if (method === "getBlockTime") {
      assert.deepEqual(params, [slot]);
      result = time;
    } else assert.fail(method);
    return Response.json({ jsonrpc: "2.0", id, result });
  });

  const response = await POST(request({ vaults }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { genesis, chainTime: time, positions: vaults.map(vault => ({
    vault, accounts: [{ owner: program, data, lamports: "2000000" }, null, null],
  })) });
  assert.equal(chain.mock.calls.filter(({ arguments: [, options] }) => JSON.parse(options.body).method === "getBlockTime").length, 1);

  slot++;
  time = null;
  const next = await POST(request({ vaults: [vaults[0]] }));
  assert.equal(next.status, 200);
  assert.equal((await next.json()).chainTime, null);
  assert.equal(chain.mock.calls.filter(({ arguments: [, options] }) => JSON.parse(options.body).method === "getBlockTime").length, 2);
});

test("position status rejects foreign origins and invalid or oversized batches before reading Solana", async (t) => {
  const chain = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected chain request"));
  assert.equal((await POST(request({ vaults }, "https://other.example"))).status, 403);
  assert.equal((await POST(request({ vaults: ["not a Solana address"] }))).status, 400);
  assert.equal((await POST(request({ vaults: Array(33).fill(vaults[0]) }))).status, 400);
  assert.equal((await POST(request({ vaults: [vaults[0], vaults[0]] }))).status, 400);
  assert.equal((await POST(request({ vaults, oversized: "x".repeat(4096) }))).status, 413);
  assert.equal(chain.mock.calls.length, 0);
});

test("a batch with an unrelated account only returns the matching program vault", async (t) => {
  const system = "11111111111111111111111111111111";
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { id, method, params } = JSON.parse(options.body);
    let result;
    if (method === "getGenesisHash") result = genesis;
    else if (method === "getBlockTime") result = 1_796_906_000;
    else if (method === "getMultipleAccounts") {
      assert.equal(params[1].dataSlice.length, 286);
      result = { context: { slot: 501 }, value: params[0].map(address => vaults.includes(address)
        ? { data, executable: false, lamports: 1, owner: address === vaults[0] ? system : program, rentEpoch: 0, space: 246 }
        : null) };
    } else assert.fail(method);
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const response = await POST(request({ vaults }));
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.deepEqual(status.positions, [
    { vault: vaults[0], accounts: null },
    { vault: vaults[1], accounts: [{ owner: program, data, lamports: "1" }, null, null] },
  ]);
});

test("a prefunded trigger account keeps its existing rent balance in the snapshot", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { id, method } = JSON.parse(options.body);
    const system = "11111111111111111111111111111111";
    const accounts = [
      { data, executable: false, lamports: 2_000_000, owner: program, rentEpoch: 0, space: 246 },
      { data: ["", "base64"], executable: false, lamports: 120_000, owner: system, rentEpoch: 0, space: 0 },
      null,
    ];
    const result = method === "getGenesisHash" ? genesis : method === "getBlockTime" ? 1_796_906_000
      : { context: { slot: 501 }, value: accounts };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const response = await POST(request({ vaults: [vaults[0]] }));
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.deepEqual(status.positions[0].accounts[1], {
    owner: "11111111111111111111111111111111", data: ["", "base64"], lamports: "120000",
  });
});
