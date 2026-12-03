import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { selectClosingMark } from "../web/lib/position-settlement.ts";
import { settlementRegistry } from "../web/lib/settlement-registry.ts";

const rules = "The test market resolves Yes if the specified result occurs.";
const terms = { venue: "Kalshi", id: "KXTEST", outcome: "Yes", expires: 150,
  rulesVersion: createHash("sha256").update(rules).digest("hex") };
const wall = Date.parse("2026-12-03T12:00:00Z");
const signaled = { rules, market: { venue: terms.venue, id: terms.id, outcome: terms.outcome }, book: {
  fetchedAt: new Date(wall - 3_000).toISOString(), publishedAt: new Date(wall - 4_000).toISOString(),
  bids: [{ price: .09, size: 100 }], asks: [{ price: .11, size: 100 }],
} };

test("a close mark uses the matching book observation near the position term", () => {
  assert.deepEqual(selectClosingMark(terms, signaled, 151, wall), { mark: 1000, observed: 147, sourceTime: wall - 4_000 });
  assert.equal(selectClosingMark(terms, signaled, 130, wall), null);
  assert.equal(selectClosingMark(terms, signaled, 170, wall), null);
});

test("changed rules, final outcomes, and stale or one-sided books do not produce a close mark", () => {
  assert.equal(selectClosingMark(terms, { ...signaled, rules: "Changed" }, 150, wall), "changed");
  assert.equal(selectClosingMark(terms, { ...signaled, market: { ...signaled.market, outcome: "No" } }, 150, wall), "changed");
  assert.equal(selectClosingMark(terms, { ...signaled, venueResult: 0 }, 150, wall), null);
  assert.equal(selectClosingMark(terms, signaled, 154, wall + 35_000), null);
  assert.equal(selectClosingMark(terms, { ...signaled, book: { ...signaled.book, bids: [] } }, 150, wall), null);
  assert.equal(selectClosingMark(terms, { ...signaled, book: { ...signaled.book, bids: [{ price: .12, size: 100 }] } }, 150, wall), null);
  assert.equal(selectClosingMark(terms, { ...signaled, book: { ...signaled.book, fetchedAt: new Date(wall + 5_100).toISOString() } }, 150, wall), null);
});

test("a pre-maturity sample and one signed attempt survive restarts and competing workers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "odds-settlement-"));
  const path = join(dir, "settlements.sqlite");
  let first = settlementRegistry(path);
  const second = settlementRegistry(path);
  const vault = "11111111111111111111111111111111";
  const sample = { mark: 1000, observed: 149, sourceTime: wall };
  const attempt = { ...sample, signature: "settlement-signature", wire: "signed-wire", lastValidBlockHeight: "270" };
  try {
    first.add({ vault, genesis: "local", terms });
    assert.deepEqual(second.due("wrong-network", 150), []);
    assert.deepEqual(second.due("local", 149), []);
    first.remember(vault, sample);
    first.close();
    first = settlementRegistry(path);
    assert.deepEqual(first.due("local", 150)[0].sample, sample);
    assert.equal(first.reserve(vault, attempt), true);
    assert.equal(second.reserve(vault, { ...attempt, signature: "another-signature" }), false);
    second.release(vault, { ...attempt, signature: "another-signature" });
    assert.deepEqual(second.due("local", 155)[0].attempt, attempt);
    assert.equal(first.finish(vault), true);
    assert.deepEqual(second.due("local", 200), []);
  } finally {
    first.close();
    second.close();
    await unlink(path);
    await rmdir(dir);
  }
});
