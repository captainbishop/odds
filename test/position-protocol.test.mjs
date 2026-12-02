import assert from "node:assert/strict";
import test from "node:test";
import { marketDigest, openingCollateral } from "../web/lib/position-protocol.ts";

test("long and short deposits fund the adverse boundary and reserve the close fee", () => {
  assert.deepEqual(openingCollateral(4000, "up", 10), { trader: 25000n, protection: 20000n, maker: 60000n, closeFee: 5000n });
  assert.deepEqual(openingCollateral(4000, "down", 10), { trader: 35000n, protection: 30000n, maker: 40000n, closeFee: 5000n });
  assert.deepEqual(openingCollateral(1, "up", 1), { trader: 5000n, protection: 1n, maker: 9999n, closeFee: 5000n });
  assert.throws(() => openingCollateral(10000, "up", 10));
});

test("a vault market digest commits to the venue, identifier, outcome and rules", async () => {
  const market = { venue: "Kalshi", id: "KXFEDDECISION", outcome: "Yes", rulesVersion: "a".repeat(64) };
  const key = await marketDigest(market);
  assert.equal(key.length, 32);
  for (const change of [{ venue: "Polymarket" }, { id: "KXFEDDECISION-FEB" }, { outcome: "No" }, { rulesVersion: "b".repeat(64) }]) {
    assert.notDeepEqual(key, await marketDigest({ ...market, ...change }));
  }
});
