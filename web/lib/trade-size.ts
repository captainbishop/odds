import { openingCollateral } from "./position-protocol.ts";
import type { PositionLeverage, PositionRequest } from "./position-protocol.ts";
import { reviewDepth, satisfiesEntryLimit } from "./review.ts";
import type { MarketDetail } from "./types.ts";

export function sizeForMargin(book: MarketDetail["book"], side: PositionRequest["side"], now: number, margin: bigint, scenario: boolean, limit?: number, leverage?: PositionLeverage) {
  let low = 1, high = 100_000, size = 0;
  while (low <= high) {
    const candidate = Math.floor((low + high) / 2);
    const depth = reviewDepth(book, side, candidate, now);
    const entry = depth.status === "ready" ? Math.round(depth.average * 10_000) : 0;
    if (depth.status === "ready" && entry > 0 && entry < 10_000 &&
        (limit === undefined || satisfiesEntryLimit(side, Math.round(depth.limit * 10_000), limit)) &&
        openingCollateral(entry, side, candidate, scenario, leverage).trader <= margin) {
      size = candidate;
      low = candidate + 1;
    } else high = candidate - 1;
  }
  return size;
}

export function sizeForDollars(amount: string, limit: number | null) {
  if (!limit || !/^\d{1,8}(?:\.\d{1,2})?$/.test(amount)) return 0;
  const [whole, fraction = ""] = amount.split(".");
  const budget = BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, "0"));
  return Math.min(100_000, Number(budget / BigInt(limit)));
}
