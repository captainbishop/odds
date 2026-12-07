import { forwardPositionRequest, positionAccess } from "../../../../lib/position-access";
import { localCloseRequest, localPositionConfig } from "../../../../lib/position-server";
import { positionAddress, positionPhase } from "../../../../lib/position-protocol";
import { verifyPositionVault } from "../../../../lib/position-vault";
import { thesisLimit } from "../../../../lib/position-thesis";
import { gtaScenario, scenarioThesis } from "../../../../lib/scenario";
import { thesisRegistry } from "../../../../lib/thesis-registry";
import { rpcOptions } from "../../../../lib/wallet-chain";
import { serverWalletRpc as rpc, verifiedServerGenesis as verifiedGenesis } from "../../../../lib/server-wallet-chain";

const headers = { "Cache-Control": "no-store" };
const reply = (error: string, status: number) => Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  const forwarded = await forwardPositionRequest(request, "/api/local-position/thesis", 4096);
  if (forwarded) return forwarded;
  const access = positionAccess(request);
  if (access) return new Response(null, { status: access });
  const config = localPositionConfig();
  if (!config?.settlementDb) return new Response(null, { status: 404 });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > 4096) return new Response(null, { status: 413 });

  let input: { action?: unknown; token?: unknown; revision?: unknown; thesis?: unknown; position?: unknown; digest?: unknown } | null;
  try {
    const body = await request.text();
    input = body.length <= 4096 ? JSON.parse(body) : null;
  } catch { input = null; }
  const { action, token, revision, digest } = input ?? {};
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return reply("This watch could not be identified.", 400);
  const correctRevision = typeof revision === "string" && /^[a-f\d-]{36}$/.test(revision);
  try {
    const registry = thesisRegistry(config.settlementDb);
    try {
      if (action === "read") return Response.json({ watch: registry.read(token) }, { headers });
      if (action === "read-exit") {
        if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return reply("Choose a valid evidence digest.", 400);
        return Response.json({ alert: await registry.readExitEvidence(token, digest) }, { headers });
      }
      if (action === "stop" && correctRevision) {
        if (!registry.stop(token, revision)) return reply("The thesis changed. Open it again.", 409);
        return Response.json({ watch: null }, { headers });
      }
      if (action !== "save" || (revision !== null && !correctRevision)) return reply("Choose a thesis watch action.", 400);
      const thesis = typeof input?.thesis === "string" ? input.thesis.trim() : "";
      const position = localCloseRequest(input?.position);
      if (!thesis || thesis.length > thesisLimit || !position) return reply("Write a short thesis for an open position.", 400);
      const { terms, vault, genesis } = position;
      if (terms.id === gtaScenario.id && thesis !== scenarioThesis) return reply("Use this scenario’s release window as your thesis.", 400);
      if ((terms.program !== config.program && terms.program !== config.legacyProgram) ||
          genesis !== await verifiedGenesis() || vault !== await positionAddress(terms)) {
        return reply("This position belongs to a different Solana deployment.", 409);
      }
      const { value, context } = await rpc.getAccountInfo(vault, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions());
      const chainTime = await rpc.getBlockTime(context.slot).send(rpcOptions());
      if (positionPhase(terms.expires, chainTime === null ? null : Number(chainTime)) !== "active" || !value ||
          (await verifyPositionVault(terms, value).catch(() => null))?.state !== "open") {
        return reply("The position must be open and before maturity to watch it.", 409);
      }
      const watch = registry.save(token, position, thesis, revision as string | null);
      return watch ? Response.json({ watch }, { headers }) : reply("The thesis changed. Open it again.", 409);
    } finally {
      registry.close();
    }
  } catch {
    return reply("The thesis watch is temporarily unavailable.", 503);
  }
}
