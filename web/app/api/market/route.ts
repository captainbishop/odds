import { createHash } from "node:crypto";
import { kalshiDetail, polyDetail } from "../../../lib/markets";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const venue = query.get("venue");
  const id = query.get("id");
  if (!id || (venue !== "Kalshi" && venue !== "Polymarket")) {
    return Response.json({ error: "Choose an exact venue and market." }, { status: 400 });
  }
  try {
    const detail = await (venue === "Kalshi" ? kalshiDetail(id) : polyDetail(id));
    if (!detail) return Response.json({ error: "Market not found." }, { status: 404 });
    const rulesVersion = detail.rules ? createHash("sha256").update(detail.rules).digest("hex") : undefined;
    return Response.json({ ...detail, rulesVersion }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Market data is temporarily unavailable." }, { status: 502 });
  }
}
