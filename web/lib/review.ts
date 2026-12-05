import type { MarketDetail, Point } from "./types.ts";
import type { PositionTerms } from "./position-protocol.ts";

const round = (value: number) => Number(value.toFixed(6));

export function satisfiesEntryLimit(side: "up" | "down", worst: number, limit: number) {
  return Number.isInteger(worst) && worst > 0 && worst < 10_000 &&
    (side === "up" ? worst <= limit : worst >= limit);
}

function bookStatus(book: NonNullable<MarketDetail["book"]>, now: number) {
  if (book.bids[0] && book.asks[0] && book.bids[0].price >= book.asks[0].price) {
    return "crossed";
  }
  const updated = [book.fetchedAt, book.publishedAt].filter((time) => time !== null).map(Date.parse);
  if (updated.some((time) => !Number.isFinite(time) || now - time >= 30_000 || time - now > 5_000)) {
    return "stale";
  }
  return "ready";
}

export function referenceMark(book: MarketDetail["book"], now: number) {
  const bid = book?.bids[0]?.price;
  const ask = book?.asks[0]?.price;
  if (!book || bid === undefined || ask === undefined || !Number.isFinite(bid) || !Number.isFinite(ask) ||
      bid < 0 || ask > 1 || bookStatus(book, now) !== "ready") return null;
  return Math.round((bid + ask) * 5_000) / 10_000;
}

export type PositionReference =
  | { kind: "live"; price: number; at: string; url: string }
  | { kind: "resolved"; price: number; url: string }
  | { kind: "closed" | "unavailable" | "stale" | "one-sided" | "crossed" | "changed" };

export function positionReference(
  terms: Pick<PositionTerms, "venue" | "id" | "outcome" | "rulesVersion">, detail: MarketDetail | null, now: number,
): PositionReference {
  if (!detail) return { kind: "unavailable" };
  const { market, book } = detail;
  if (market.venue !== terms.venue || market.id !== terms.id || market.outcome !== terms.outcome || terms.rulesVersion !== detail.rulesVersion) {
    return { kind: "changed" };
  }
  if (detail.venueResult !== undefined) return { kind: "resolved", price: detail.venueResult, url: market.url };
  if (detail.marketClosed && detail.venueSettlementMark !== undefined) {
    return { kind: "resolved", price: detail.venueSettlementMark / 10_000, url: market.url };
  }
  if (detail.marketClosed) return { kind: "closed" };
  if (!book || !now) return { kind: "unavailable" };
  const quality = bookStatus(book, now);
  if (quality !== "ready") return { kind: quality };
  if (!book.bids.length || !book.asks.length) return { kind: "one-sided" };
  const price = referenceMark(book, now);
  return price === null ? { kind: "unavailable" } : { kind: "live", price, at: book.publishedAt ?? book.fetchedAt, url: market.url };
}

export function reviewDepth(book: MarketDetail["book"], side: "up" | "down", size: number, now: number) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 100_000) return { status: "size" } as const;
  if (!book) return { status: "unavailable" } as const;
  const status = bookStatus(book, now);
  if (status !== "ready") return { status } as const;

  let remaining = size;
  let total = 0;
  const levels = side === "up" ? book.asks : book.bids;
  for (const level of levels) {
    const taken = Math.min(remaining, level.size);
    remaining = round(remaining - taken);
    total += level.price * taken;
    if (remaining === 0) {
      return {
        status: "ready",
        average: round(total / size),
        limit: level.price,
        boundaryLoss: round(side === "up" ? total : size - total),
      } as const;
    }
  }
  return { status: "depth" } as const;
}

export function findVolumeRush(points: Point[], now: number) {
  const hour = 3600;
  const lastHour = Math.floor(now / 1000 / hour) * hour;
  const byEnd = new Map(points.map((point) => [point.time, point.volume]));
  const end = byEnd.has(lastHour) ? lastHour : lastHour - hour;
  const volumes = Array.from({ length: 13 }, (_, index) => byEnd.get(end - (12 - index) * hour));
  if (!volumes.every((volume): volume is number => typeof volume === "number" && Number.isFinite(volume) && volume >= 0)) return null;
  const latest = volumes[12];
  const prior = volumes.slice(0, 12).sort((a, b) => a - b);
  const baseline = (prior[5] + prior[6]) / 2;
  if (baseline === 0 || latest < 100 || latest < baseline * 3) return null;
  return { latest, baseline, ratio: latest / baseline, end };
}
