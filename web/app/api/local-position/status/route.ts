import { isAddress } from "@solana/kit";
import { httpsOrigin, readBoundedText } from "../../../../lib/position-access.ts";
import { positionProgram } from "../../../../lib/position-network.ts";
import { ORACLE_ROTATION_SIZE, POSITION_SIZE, SYSTEM, THESIS_EXIT_SIZE, TRIGGER_SIZE, positionTriggerAddress, thesisExitAddress } from "../../../../lib/position-protocol.ts";
import { positionStatusLimit } from "../../../../lib/position-status.ts";
import type { PositionStatusAccount, PositionStatusSnapshot } from "../../../../lib/position-status.ts";
import { serverWalletRpc as rpc, verifiedServerGenesis } from "../../../../lib/server-wallet-chain.ts";
import { localWallet, rpcOptions } from "../../../../lib/wallet-chain.ts";

const headers = { "Cache-Control": "private, no-store" };
const vaultSize = POSITION_SIZE + ORACLE_ROTATION_SIZE;
const maxPendingBatches = 16;
let pendingBatches = 0;

type ChainAccount = { owner: string; lamports: bigint; data: readonly [string, string]; executable: boolean; space?: bigint };

function encodeAccount(account: ChainAccount | null, sizes: readonly bigint[], keepPrefunded = false): PositionStatusAccount | null {
  if (!account) return null;
  if (account.owner === SYSTEM && account.data[0] === "" && !account.executable) {
    if (!keepPrefunded) return null;
  } else {
    const size = BigInt(Buffer.from(account.data[0], "base64").length);
    if (account.owner !== positionProgram || account.executable || !sizes.includes(size) ||
        (account.space !== undefined && account.space !== size)) throw new Error("Unexpected position account.");
  }
  return { owner: account.owner, data: account.data, lamports: account.lamports.toString() };
}

export async function POST(request: Request) {
  const configuredOrigin = process.env.ODDS_POSITION_ORIGIN;
  const origin = configuredOrigin ? httpsOrigin(configuredOrigin)?.origin : new URL(request.url).origin;
  if (request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return new Response(null, { status: 403, headers });
  }
  if (localWallet || !positionProgram) return new Response(null, { status: 404, headers });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415, headers });

  let vaults: unknown;
  try {
    const body = await readBoundedText(request, 2048);
    if (body === null) return new Response(null, { status: 413, headers });
    vaults = JSON.parse(body)?.vaults;
  } catch { return new Response(null, { status: 400, headers }); }
  if (!Array.isArray(vaults) || vaults.length < 1 || vaults.length > positionStatusLimit ||
      vaults.some(vault => typeof vault !== "string" || !isAddress(vault)) || new Set(vaults).size !== vaults.length) {
    return new Response(null, { status: 400, headers });
  }

  if (pendingBatches >= maxPendingBatches) {
    return Response.json({ error: "Position checks are busy. Try again." }, { status: 429, headers: { ...headers, "Retry-After": "1" } });
  }
  pendingBatches++;
  const program = positionProgram;
  try {
    const addresses = (await Promise.all(vaults.map(async vault => [
      vault, ...await Promise.all([positionTriggerAddress(program, vault), thesisExitAddress(program, vault)]),
    ]))).flat();
    const [genesis, { context, value }] = await Promise.all([
      verifiedServerGenesis(),
      rpc.getMultipleAccounts(addresses, { commitment: "confirmed", encoding: "base64",
        dataSlice: { offset: 0, length: Number(vaultSize) } }).send(rpcOptions()),
    ]);
    if (value.length !== addresses.length) throw new Error("Incomplete position snapshot.");
    const time = await rpc.getBlockTime(context.slot).send(rpcOptions()).catch(() => null);
    const chainTime = time === null ? null : Number(time);
    const positions: PositionStatusSnapshot["positions"] = vaults.map((vault, index) => {
      const offset = index * 3;
      try {
        return { vault, accounts: [encodeAccount(value[offset], [POSITION_SIZE, vaultSize]),
          encodeAccount(value[offset + 1], [TRIGGER_SIZE], true), encodeAccount(value[offset + 2], [THESIS_EXIT_SIZE])] };
      } catch { return { vault, accounts: null }; }
    });
    return Response.json({ genesis, chainTime, positions } satisfies PositionStatusSnapshot, { headers });
  } catch {
    return Response.json({ error: "Couldn’t verify positions on Solana. Try again." }, { status: 503, headers });
  } finally { pendingBatches--; }
}
