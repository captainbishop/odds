import type { MarketDetail, Point } from "./types.ts";

const round = (value: number) => Number(value.toFixed(6));

export function reviewDepth(book: MarketDetail["book"], side: "up" | "down", size: number, now: number) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 100_000) return { status: "size" } as const;
  if (!book) return { status: "unavailable" } as const;
  if (book.bids[0] && book.asks[0] && book.bids[0].price >= book.asks[0].price) {
    return { status: "crossed" } as const;
  }
  const updated = [book.fetchedAt, book.publishedAt].filter((time) => time !== null).map(Date.parse);
  if (updated.some((time) => !Number.isFinite(time) || now - time >= 30_000 || time - now > 5_000)) {
    return { status: "stale" } as const;
  }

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

type ReadyExposure = Extract<ReturnType<typeof reviewDepth>, { status: "ready" }>;

export function previewMargin(exposure: ReadyExposure, side: "up" | "down", size: number, mark: number, margin: number, reserve: number) {
  if (!Number.isFinite(mark) || mark < 0 || mark > 1 ||
      ![margin, reserve].every((amount) => Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000)) return null;
  const maxLoss = exposure.boundaryLoss;
  const marginNeeded = round(maxLoss + reserve);
  return {
    pnl: round(size * (side === "up" ? mark : 1 - mark) - maxLoss),
    maxLoss,
    marginNeeded,
    shortfall: round(Math.max(0, marginNeeded - margin)),
  };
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
