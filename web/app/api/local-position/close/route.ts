import { localCloseRequest, localPositionConfig, PositionQuoteError, quoteLocalClose } from "../../../../lib/position-server";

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
    input = body.length <= 2048 ? localCloseRequest(JSON.parse(body)) : null;
  } catch { input = null; }
  if (!input) return Response.json({ error: "Select the position you want to close." }, { status: 400 });
  try {
    return Response.json(await quoteLocalClose(input, config), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PositionQuoteError) return Response.json({ error: error.message }, { status: 409 });
    return Response.json({ error: "Couldn’t get a closing quote. Refresh the position and try again." }, { status: 503 });
  }
}
