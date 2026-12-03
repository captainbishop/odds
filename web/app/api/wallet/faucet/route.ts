import { forwardPositionRequest, positionAccess } from "../../../../lib/position-access";
import { localWallet } from "../../../../lib/wallet-chain";
import { isAddress } from "@solana/kit";
import { FaucetError, faucetClaimed, faucetConfigured, faucetOriginAllowed, grantTestSol } from "../../../../lib/wallet-faucet";

const pending = new Set<string>();
const headers = { "Cache-Control": "no-store" };
let nextAttempt = 0;

export async function GET(request: Request) {
  const forwarded = await forwardPositionRequest(request, "/api/wallet/faucet", 256);
  if (forwarded) return forwarded;
  if (!localWallet && process.env.ODDS_POSITION_ORIGIN && positionAccess(request)) return new Response(null, { status: 403 });
  const configured = faucetConfigured();
  const owner = new URL(request.url).searchParams.get("owner");
  if (!configured || owner === null) return Response.json({ configured }, { headers });
  if (!isAddress(owner)) return Response.json({ error: "Choose a valid Solana wallet." }, { status: 400, headers });
  const claimed = await faucetClaimed(owner).catch(() => null);
  return Response.json({ configured, claimed }, { headers });
}

export async function POST(request: Request) {
  const forwarded = await forwardPositionRequest(request, "/api/wallet/faucet", 256);
  if (forwarded) return forwarded;
  if (!localWallet && process.env.ODDS_POSITION_ORIGIN && positionAccess(request)) return new Response(null, { status: 403 });
  if (!faucetConfigured()) return Response.json({ error: "The Odds faucet is unavailable." }, { status: 503, headers });
  if (!faucetOriginAllowed(request)) return Response.json({ error: "Open the faucet from Odds." }, { status: 403, headers });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > 256) return new Response(null, { status: 413 });
  let owner: unknown;
  try {
    const body = await request.text();
    owner = body.length <= 256 ? JSON.parse(body)?.owner : null;
  } catch { owner = null; }
  if (typeof owner !== "string" || !isAddress(owner)) return Response.json({ error: "Choose a valid Solana wallet." }, { status: 400, headers });
  if (Date.now() < nextAttempt || pending.size >= 4 || pending.has(owner)) {
    return Response.json({ error: "The faucet is busy. Try again shortly." }, { status: 429, headers: { ...headers, "Retry-After": "1" } });
  }
  nextAttempt = Date.now() + 1000;
  pending.add(owner);
  try {
    return Response.json(await grantTestSol(owner), { headers });
  } catch (error) {
    return Response.json({ error: error instanceof FaucetError ? error.message : "Couldn’t confirm the faucet request. Check your balance before trying again." },
      { status: 503, headers });
  } finally { pending.delete(owner); }
}
