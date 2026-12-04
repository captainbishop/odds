export const chartRanges = {
  "1H": { seconds: 3600, kalshi: 1, poly: 1 },
  "6H": { seconds: 21600, kalshi: 1, poly: 2 },
  "1D": { seconds: 86400, kalshi: 1, poly: 5 },
  "1W": { seconds: 604800, kalshi: 60, poly: 30 },
  "1M": { seconds: 2592000, kalshi: 1440, poly: 120 },
} as const;

export type ChartRange = keyof typeof chartRanges;
export type ChartPoint = { time: number; price: number };
export type ChartLine = {
  id: string;
  index: number;
  label: string;
  latest: number | null;
  points: ChartPoint[];
  basis: "observed" | "implied";
};
export type MarketHistory = { lines: ChartLine[]; unavailable: string[]; start: number; end: number; cadence: number };

export function isChartRange(value: unknown): value is ChartRange {
  return typeof value === "string" && Object.hasOwn(chartRanges, value);
}

export function pointAtOrBefore(points: ChartPoint[], time: number, tolerance: number) {
  let low = 0, high = points.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (points[middle].time <= time) low = middle + 1; else high = middle;
  }
  const point = points[low - 1];
  return point && time - point.time <= tolerance ? point : null;
}
