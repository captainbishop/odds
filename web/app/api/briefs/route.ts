import { readMarketBriefs } from "../../../lib/market-briefs";

export async function GET() {
  return Response.json(await readMarketBriefs(), { headers: { "Cache-Control": "no-store" } });
}
