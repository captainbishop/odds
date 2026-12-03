import { forwardPositionRequest, positionAccess } from "../../../lib/position-access";
import { localPositionConfig, localPositionRequest, PositionQuoteError, quoteLocalPosition } from "../../../lib/position-server";

export async function POST(request: Request) {
  const forwarded = await forwardPositionRequest(request, "/api/local-position", 2048);
  if (forwarded) return forwarded;
  const access = positionAccess(request);
  if (access) return new Response(null, { status: access });
  const config = localPositionConfig();
  if (!config) return new Response(null, { status: 404 });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > 2048) return new Response(null, { status: 413 });

  let input;
  try {
    const body = await request.text();
    input = body.length <= 2048 ? localPositionRequest(JSON.parse(body)) : null;
  } catch { input = null; }
  if (!input) return Response.json({ error: "Select an exact market, direction, and contract size." }, { status: 400 });
  try {
    return Response.json(await quoteLocalPosition(input, config), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PositionQuoteError) return Response.json({ error: error.message }, { status: 409 });
    return Response.json({ error: "The test position quote is unavailable." }, { status: 503 });
  }
}
