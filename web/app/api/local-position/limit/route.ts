import { forwardPositionRequest, positionAccess } from "../../../../lib/position-access";
import { restingLimitsEnabled } from "../../../../lib/position-network";
import { localPositionConfig, PositionQuoteError } from "../../../../lib/position-server";
import { prepareRestingLimit, readLimitStatus, submitRestingLimit } from "../../../../lib/resting-limit-server";

const path = "/api/local-position/limit";
const maxBody = 4_096;
const headers = { "Cache-Control": "private, no-store" };
const reply = (error: string, status: number) => Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  const forwarded = await forwardPositionRequest(request, path, maxBody);
  if (forwarded) return forwarded;
  const access = positionAccess(request);
  if (access) return new Response(null, { status: access, headers });
  const config = localPositionConfig();
  if (!restingLimitsEnabled || !config?.settlementDb) return reply("Resting limit orders are unavailable on this deployment.", 404);
  const configured = { ...config, settlementDb: config.settlementDb };
  const type = request.headers.get("content-type")?.split(";")[0];
  if (type !== "application/json") return reply("Send a limit order request.", 415);
  if (Number(request.headers.get("content-length")) > maxBody) return reply("The request is too large.", 413);
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw) > maxBody) return reply("The request is too large.", 413);
    body = JSON.parse(raw);
  } catch { return reply("Send a limit order request.", 400); }
  try {
    if (body?.action === "prepare") return Response.json(await prepareRestingLimit(body, configured), { headers });
    if (body?.action === "submit") return Response.json(await submitRestingLimit(body, configured), { headers });
    if (body?.action === "status") {
      const status = readLimitStatus(body, configured);
      return status ? Response.json(status, { headers }) : reply("The registered order could not be found.", 404);
    }
    return reply("Choose a limit order action.", 400);
  } catch (error) {
    return error instanceof PositionQuoteError ? reply(error.message, 409)
      : reply("The resting order service is temporarily unavailable.", 503);
  }
}
