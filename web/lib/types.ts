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
  url: string;
};

export type Story = {
  url: string;
  title: string;
  source: string;
  category: string;
  publishedAt: string;
  excerpt?: string;
  fullTextAvailable?: true;
};

export type StoryText = string | { tag: string; children: StoryText[] };

export type Feed = {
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

export type MarketCatalogPage = {
  markets: Market[];
  cards: Record<string, MarketCardDetails>;
  venues: { name: Venue; state: Feed["sources"][number]["state"]; next: string | null }[];
};

export type VolumeSignal = { id: string; latest: number; baseline: number; ratio: number; end: number };

export type Level = { price: number; size: number };
export type Point = { time: number; price: number | null; volume?: number };
export type MarketDetail = {
  market: Market;
  rules: string;
  rulesVersion?: string;
  resolutionSources: { name: string; url: string }[];
  book: { bids: Level[]; asks: Level[]; fetchedAt: string; publishedAt: string | null } | null;
  history: Point[];
};

export const marketKey = ({ venue, id }: Pick<Market, "venue" | "id">) => venue + ":" + id;
