import { localPositionConfig, localPositionRequest, PositionQuoteError, quoteLocalPosition } from "../../../lib/position-server";

export async function POST(request: Request) {
  const config = localPositionConfig();
  const host = request.headers.get("host");
  if (!config || !host || !/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(host)) return new Response(null, { status: 404 });
  const origin = request.headers.get("origin");
  if (origin && origin !== "http://" + host.toLowerCase()) return new Response(null, { status: 403 });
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
    return Response.json({ error: "Localnet quoting is unavailable. Check the validator and funded signer configuration." }, { status: 503 });
  }
}
