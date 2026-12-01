import test from "node:test";
import assert from "node:assert/strict";
import { reviewDepth, findVolumeRush, previewMargin } from "../web/lib/review.ts";

const now = Date.parse("2026-12-01T14:00:00Z");
const book = {
  fetchedAt: new Date(now - 8_000).toISOString(),
  publishedAt: null,
  bids: [{ price: 0.42, size: 45 }],
  asks: [{ price: 0.44, size: 10 }, { price: 0.47, size: 20 }],
};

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

test("margin preview prices the stress mark and reserves the worst-case loss plus costs", () => {
  const long = reviewDepth(book, "up", 20, now);
  const short = reviewDepth(book, "down", 20, now);
  assert.deepEqual(previewMargin(long, "up", 20, 0.6, 5, 0.4), {
    pnl: 2.9, maxLoss: 9.1, marginNeeded: 9.5, shortfall: 4.5,
  });
  assert.deepEqual(previewMargin(short, "down", 20, 1, 12, 0.4), {
    pnl: -11.6, maxLoss: 11.6, marginNeeded: 12, shortfall: 0,
  });
  assert.equal(previewMargin(long, "up", 20, 0, -1, 0), null);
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
