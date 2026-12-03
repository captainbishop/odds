import { marketHeadlines } from "../../../lib/market-headlines";
import { readNews } from "../../../lib/news";
import { readPositionMarket } from "../../../lib/scenario-market";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const venue = query.get("venue");
  const id = query.get("id");
  if (!id || !/^[a-z0-9][a-z0-9.:_-]{0,179}$/i.test(id) || (venue !== "Kalshi" && venue !== "Polymarket")) {
    return Response.json({ error: "Choose an exact venue and market." }, { status: 400 });
  }
  try {
    const [detail, publishers] = await Promise.all([readPositionMarket(venue, id), readNews()]);
    if (!detail) return Response.json({ error: "Market not found." }, { status: 404 });
    if (publishers.every(({ state }) => state === "unavailable")) {
      return Response.json({ error: "Publisher feeds are temporarily unavailable." }, { status: 502 });
    }
    const data = marketHeadlines(detail.market, publishers.flatMap(({ items }) => items));
    return Response.json(data, { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" } });
  } catch {
    return Response.json({ error: "Market headlines are temporarily unavailable." }, { status: 502 });
  }
}
