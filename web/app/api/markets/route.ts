import { readMarketCatalog } from "../../../lib/markets";
import { catalogSources } from "../../../lib/types";
import type { CatalogSource } from "../../../lib/types";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const cursors = (Object.keys(catalogSources) as CatalogSource[]).flatMap((source): [CatalogSource, string][] => {
    const cursor = params.get(catalogSources[source]);
    return cursor === null ? [] : [[source, cursor]];
  });
  if (cursors.some(([, cursor]) => cursor && !/^[A-Za-z0-9_+=/-]{1,512}$/.test(cursor))) {
    return Response.json({ error: "Invalid market cursor." }, { status: 400 });
  }
  const page = await readMarketCatalog(cursors.length ? cursors : [["Kalshi", ""], ["Polymarket", ""]]);
  return Response.json(page, { headers: { "Cache-Control": "no-store" } });
}
