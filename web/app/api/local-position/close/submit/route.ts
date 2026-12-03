import { localCloseRelayRequest, relayThesisClose } from "../../../../../lib/position-close-relay";
import { localPositionConfig, PositionQuoteError } from "../../../../../lib/position-server";

const headers = { "Cache-Control": "no-store" };
const reply = (error: string, status: number) => Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  const config = localPositionConfig();
  const host = request.headers.get("host");
  if (!config?.settlementDb || !host || !/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(host)) return new Response(null, { status: 404 });
  const origin = request.headers.get("origin");
  if (origin && origin !== "http://" + host.toLowerCase()) return new Response(null, { status: 403 });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > 8192) return new Response(null, { status: 413 });
  let input;
  try {
    const body = await request.text();
    input = body.length <= 8192 ? localCloseRelayRequest(JSON.parse(body)) : null;
  } catch { input = null; }
  if (!input) return reply("Approve an exit from a thesis alert first.", 400);
  try {
    return Response.json(await relayThesisClose(input, { ...config, settlementDb: config.settlementDb }), { headers });
  } catch (error) {
    if (error instanceof PositionQuoteError) return reply(error.message, 409);
    return reply("Odds couldn’t confirm submission. Check the position before retrying.", 503);
  }
}
