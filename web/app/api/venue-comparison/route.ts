import { compareVenues, comparisonRequest } from "../../../lib/venue-comparison.ts";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const input = comparisonRequest(new URL(request.url).searchParams);
  if (!input) return Response.json({ error: "Choose both contracts, a side, and a whole size." }, { status: 400, headers });
  try {
    return Response.json(await compareVenues(input), { headers });
  } catch {
    return Response.json({ error: "Venue terms are temporarily unavailable." }, { status: 502, headers });
  }
}
