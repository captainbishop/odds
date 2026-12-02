import { isPolyWallet, isPortfolioView, portfolioCursor } from "../../../../lib/portfolio";
import { readPolyPortfolio } from "../../../../lib/portfolio-data";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const wallet = params.get("wallet");
  const view = params.get("view");
  const cursor = params.get("cursor");
  if (!isPolyWallet(wallet) || !isPortfolioView(view) || !portfolioCursor(cursor)) {
    return Response.json({ error: "Enter a valid Polymarket wallet address and portfolio view." }, { status: 400, headers });
  }
  try {
    return Response.json(await readPolyPortfolio(wallet, view, cursor), { headers });
  } catch {
    return Response.json({ error: "Polymarket portfolio is temporarily unavailable." }, { status: 502, headers });
  }
}
