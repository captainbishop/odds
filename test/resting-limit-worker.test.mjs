import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { restingLimitRegistry } from "../web/lib/resting-limit-registry.ts";
import { eligibleLimitQuote } from "../web/lib/resting-limit-worker.ts";

const rules = "Settles Yes if the stated outcome occurs.";
const terms = {
  venue: "Kalshi", id: "LIMIT-TEST", outcome: "Yes", side: "up", contracts: 10, limit: 5_200, expires: 1300,
  positionTerm: 900, rulesVersion: createHash("sha256").update(rules).digest("hex"),
};
const wall = Date.parse("2026-12-04T14:00:00Z");
const at = (offset) => new Date(wall + offset).toISOString();
const levels = (...values) => values.map(([price, size]) => ({ price, size }));
function market(overrides = {}) {
  return { rules, marketClosed: false, market: { venue: terms.venue, id: terms.id, outcome: terms.outcome, closeAt: at(120_000) },
    book: { fetchedAt: at(-2_000), publishedAt: at(-2_000), asks: levels([0.5, 5], [0.52, 5]), bids: levels([0.48, 10]) }, ...overrides };
}

test("resting fills meet the signed price on every consumed level in both directions", () => {
  const quote = eligibleLimitQuote(terms, 970, market(), 1000, wall);
  assert.deepEqual({ ...quote, quoteDigest: quote.quoteDigest.length }, {
    entry: 5100, worstFill: 5200, observed: 998, positionExpires: 1120, quoteDigest: 64,
  });
  for (const asks of [levels([0.5, 5], [0.520001, 5]), levels([0.5, 9])]) {
    const detail = market();
    detail.book.asks = asks;
    assert.equal(eligibleLimitQuote(terms, 970, detail, 1000, wall), null);
  }
  const short = { ...terms, side: "down", limit: 4_500 };
  const detail = market();
  detail.book.bids = levels([0.48, 5], [0.45, 5]);
  assert.equal(eligibleLimitQuote(short, 970, detail, 1000, wall).worstFill, 4500);
  detail.book.bids = levels([0.48, 5], [0.449999, 5]);
  assert.equal(eligibleLimitQuote(short, 970, detail, 1000, wall), null);
});

test("resting orders wait for post-deposit, fresh, two-sided depth and unchanged open-market rules", () => {
  assert.equal(eligibleLimitQuote(terms, 998, market(), 1000, wall), null);
  assert.equal(eligibleLimitQuote(terms, 970, market(), 1300, wall), null);
  assert.equal(eligibleLimitQuote(terms, 970, market({ rules: rules + " Changed." }), 1000, wall), null);
  assert.equal(eligibleLimitQuote(terms, 970, market({ marketClosed: true }), 1000, wall), null);
  for (const getBook of [
    (book) => ({ ...book, publishedAt: at(-23_000) }),
    (book) => ({ ...book, publishedAt: at(100), fetchedAt: at(100) }),
    (book) => ({ ...book, bids: [] }),
  ]) {
    const detail = market();
    detail.book = getBook(detail.book);
    assert.equal(eligibleLimitQuote(terms, 970, detail, 1000, wall), null);
  }
});

test("an expiring resting order can create a position that stays open until resolution", () => {
  const perp = { ...terms, positionTerm: 0 };
  const quote = eligibleLimitQuote(perp, 970, market(), 1000, wall);
  assert.equal(quote.positionExpires, 0);
  assert.equal(quote.worstFill, 5200);
  assert.equal(eligibleLimitQuote(perp, 970, market(), 1300, wall), null);
});

test("resting orders retain the signed job across restart and claim a single execution attempt", () => {
  const directory = mkdtempSync(join(tmpdir(), "odds-limits-"));
  const path = join(directory, "orders.sqlite");
  const first = restingLimitRegistry(path);
  const second = restingLimitRegistry(path);
  const record = { order: "order", vault: "vault", genesis: "genesis", authorizationHash: "hash", terms,
    placement: { signature: "placement-signature", wire: "placement-wire" } };
  const attempt = { kind: "refund", signature: "refund-signature", wire: "refund-wire", lastValidBlockHeight: "1000" };
  try {
    first.add(record);
    second.add({ ...record, authorizationHash: "other" });
    assert.equal(second.find(record.order).authorizationHash, "hash");
    assert.equal(first.reserve(record.order, attempt), false);
    first.markResting(record.order);
    assert.equal(first.reserve(record.order, attempt), true);
    assert.equal(second.reserve(record.order, { ...attempt, signature: "duplicate" }), false);
    assert.deepEqual(second.watch(record.genesis)[0].attempt, attempt);
    first.clear(record.order, { ...attempt, signature: "stale-attempt" });
    assert.deepEqual(second.find(record.order).attempt, attempt);
    second.finish(record.order, { state: "released" });
    assert.deepEqual(first.watch(record.genesis), []);
    assert.deepEqual(first.find(record.order).status, { state: "released" });
  } finally {
    first.close();
    second.close();
    rmSync(directory, { force: true, recursive: true });
  }
});
