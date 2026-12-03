import { isAddress } from "@solana/kit";
import { parseCopyToken } from "../../../../lib/copy-fill";
import { readCopyFill } from "../../../../lib/copy-fill-server";
import { localPositionConfig, PositionQuoteError, quoteLocalPosition } from "../../../../lib/position-server";
import { forwardPositionRequest, positionAccess } from "../../../../lib/position-access";
import { parseSol } from "../../../../lib/wallet-chain";

const path = "/api/local-position/copy";
const headers = { "Cache-Control": "private, no-store" };
const reply = (error: string, status: number) => Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  const forwarded = await forwardPositionRequest(request, path, 1200);
  if (forwarded) return forwarded;
  const access = positionAccess(request);
  if (access) return reply("Open this fill from the configured Odds app.", access);
  const config = localPositionConfig();
  if (!config) return reply("Odds copy trading is unavailable on this deployment.", 404);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return reply("Choose a verified Odds fill.", 415);
  if (Number(request.headers.get("content-length")) > 1200) return reply("The fill request is too large.", 413);
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 1200) return reply("The fill request is too large.", 413);
    body = JSON.parse(raw);
  } catch { return reply("Choose a verified Odds fill.", 400); }
  const { token, action, trader, budget, drift } = body ?? {};
  const proof = typeof token === "string" ? parseCopyToken(token) : null;
  if (!proof || proof.token !== token || (action !== "inspect" && action !== "review")) return reply("Choose a verified Odds fill.", 400);
  try {
    if (action === "inspect") {
      const { fill } = await readCopyFill(proof.reference, config);
      return Response.json({ fill }, { headers });
    }
    const amount = typeof budget === "string" ? parseSol(budget) : null;
    if (amount === null || typeof trader !== "string" || !isAddress(trader) ||
        typeof drift !== "number" || !Number.isInteger(drift) || drift < 0 || drift > 10_000) {
      return reply("Enter your margin budget and allowable entry difference.", 400);
    }
    const { fill, terms } = await readCopyFill(proof.reference, config);
    if (trader === terms.trader) return reply("Choose a fill opened by another wallet.", 409);
    const quote = await quoteLocalPosition({ venue: terms.venue, id: terms.id, outcome: terms.outcome, rulesVersion: terms.rulesVersion,
      trader, side: terms.side, contracts: terms.contracts }, config,
      { entry: fill.entry, maxContracts: fill.contracts, budget: amount, drift, expires: fill.expires });
    return Response.json({ fill, quote }, { headers });
  } catch (error) {
    return error instanceof PositionQuoteError ? reply(error.message, 409) : reply("Odds could not verify the fill and live order book. Try again.", 503);
  }
}
