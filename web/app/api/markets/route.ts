import { readMarketCatalog } from "../../../lib/markets";
import type { Venue } from "../../../lib/types";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const kalshi = params.get("kalshi");
  const poly = params.get("polymarket");
  if ([kalshi, poly].some((cursor) => cursor && !/^[A-Za-z0-9_+=/-]{1,512}$/.test(cursor))) {
    return Response.json({ error: "Invalid market cursor." }, { status: 400 });
  }
  const cursors: [Venue, string][] = [];
  const initial = kalshi === null && poly === null;
  if (initial || kalshi !== null) cursors.push(["Kalshi", kalshi ?? ""]);
  if (initial || poly !== null) cursors.push(["Polymarket", poly ?? ""]);
  const page = await readMarketCatalog(cursors);
  return Response.json(page, { headers: { "Cache-Control": "no-store" } });
}
