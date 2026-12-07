import type { ScenarioWindow } from "./scenario.ts";

export type Venue = "Kalshi" | "Polymarket";

export type Market = {
  venue: Venue;
  id: string;
  eventId: string;
  title: string;
  category: string;
  outcome: string;
  price: number | null;
  volume24h: number;
  volumeUnit: "contracts" | "USD";
  closeAt: string | null;
  createdAt?: string | null;
  url: string;
};

export type StoryVideo = ({ kind: "file"; url: string } | { kind: "youtube"; id: string }) & { poster?: string };

export type Story = {
  url: string;
  title: string;
  source: string;
  category: string;
  publishedAt: string;
  excerpt?: string;
  imageUrl?: string;
  video?: StoryVideo;
  fullTextAvailable?: true;
};

export type StoryText = string | { tag: string; children: StoryText[]; href?: string };

export type Feed = {
  asOf?: number;
  markets: Market[];
  marketCards?: Record<string, MarketCardDetails>;
  stories: Story[];
  sources: { name: string; state: "current" | "delayed" | "unavailable" }[];
};

export type MarketCardDetails = {
  title: string;
  imageUrl: string | null;
  volume24h: number | null;
  options: { label: string; market: Market }[];
};

export const catalogSources = { Kalshi: "kalshi", Polymarket: "polymarket", "Kalshi combos": "kalshiCombos" } as const;
export type CatalogSource = keyof typeof catalogSources;

export type MarketCatalogPage = {
  markets: Market[];
  cards: Record<string, MarketCardDetails>;
  venues: { name: CatalogSource; state: Feed["sources"][number]["state"]; next: string | null }[];
};

export type VolumeSignal = { id: string; latest: number; baseline: number; ratio: number; end: number; priceChange?: number };

export type SignalKind = "rush" | "unusual" | "trending" | "new" | "wallet";
export const signalLabels: Record<SignalKind, string> = {
  rush: "Volume rush", unusual: "Unusual flow", trending: "Trending", new: "New market", wallet: "Ranked wallet trade",
};
export type MarketBrief = {
  id: string;
  kind: SignalKind;
  market: Market;
  observation: string;
  check: string;
  source: { label: string; url: string };
  profile?: string;
};

export function diverseBriefs(items: MarketBrief[]) {
  const firstByKind = new Map<SignalKind, MarketBrief>();
  for (const item of items) if (!firstByKind.has(item.kind)) firstByKind.set(item.kind, item);
  return [...firstByKind.values(), ...items.filter((item) => item !== firstByKind.get(item.kind))];
}

export type Level = { price: number; size: number };
export type Point = { time: number; price: number | null; volume?: number };
export type ScenarioResult = readonly [noEarly: 0 | 1, yesLate: 0 | 1];
export type MarketDetail = {
  market: Market;
  rules: string;
  rulesVersion?: string;
  resolutionSources: { name: string; url: string }[];
  book: { bids: Level[]; asks: Level[]; fetchedAt: string; publishedAt: string | null } | null;
  venueOutcomes?: { yes: { token: string; position?: string }; no: { token: string; position?: string } };
  history: Point[];
  marketClosed?: boolean;
  venueResult?: 0 | 1;
  venueSettlementMark?: number;
  scenarioResult?: ScenarioResult;
  scenario?: ScenarioWindow;
};

export const marketKey = ({ venue, id }: Pick<Market, "venue" | "id">) => venue + ":" + id;
export const marketEventKey = ({ venue, eventId, id }: Market) => venue + ":" + (eventId || id);
