import { isChartRange } from "../../../lib/market-history";
import { readChartHistory } from "../../../lib/markets";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const venue = query.get("venue");
  const range = query.get("range");
  const ids = [...new Set(query.getAll("id"))];
  const binary = query.get("binary") === "1";
  if (request.url.length > 1400 || (venue !== "Kalshi" && venue !== "Polymarket") || !isChartRange(range) ||
      !ids.length || ids.length > 4 || (binary && ids.length !== 1) ||
      ids.some((id) => !(venue === "Kalshi" ? /^[A-Z0-9][A-Z0-9.-]{0,159}$/ : /^0x[a-fA-F0-9]{64}$/).test(id))) {
    return Response.json({ error: "Choose up to four outcomes and an available range." }, { status: 400 });
  }
  const history = await readChartHistory(venue, ids, range, binary);
  return Response.json(history, { headers: { "Cache-Control": "public, max-age=15, s-maxage=30" } });
}
