import { readMarketBriefs } from "../../../lib/market-briefs";

export async function GET() {
  return Response.json(await readMarketBriefs(), { headers: { "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=60" } });
}
