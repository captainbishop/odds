import { createHash } from "node:crypto";
import { getBase58Encoder } from "@solana/kit";
import { marketRef } from "./community.ts";
import type { CopyFill, CopyReference } from "./copy-fill.ts";
import type { localPositionConfig } from "./local-position-config.ts";
import { marketDigest, positionAddress, SYSTEM } from "./position-protocol.ts";
import type { PositionTerms } from "./position-protocol.ts";
import { PositionQuoteError } from "./position-server";
import { verifyPositionVault } from "./position-vault.ts";
import { isScenarioMarket } from "./scenario.ts";
import { readPositionMarket } from "./scenario-market.ts";
import { serverWalletRpc as rpc, verifiedServerGenesis } from "./server-wallet-chain.ts";
import { rpcOptions, walletScope } from "./wallet-chain.ts";

export async function readCopyFill(reference: CopyReference, config: NonNullable<ReturnType<typeof localPositionConfig>>) {
  if (reference.network !== walletScope) throw new PositionQuoteError("This fill belongs to a different Solana network.");
  const [genesis, transaction, detail] = await Promise.all([
    verifiedServerGenesis(),
    rpc.getTransaction(reference.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }).send(rpcOptions()),
    readPositionMarket(reference.venue, reference.id),
  ]);
  const message = transaction?.transaction.message;
  const instruction = message?.instructions[0];
  if (!transaction || transaction.meta?.err !== null || transaction.transaction.signatures[0] !== reference.signature || !instruction ||
      !("data" in instruction) || instruction.programId !== config.program || instruction.accounts.length !== 6 || instruction.accounts[5] !== SYSTEM) {
    throw new PositionQuoteError("This link doesn’t match a confirmed Odds opening fill.");
  }
  const data = getBase58Encoder().encode(instruction.data);
  if (data.length !== 84 || data[0] !== 0) throw new PositionQuoteError("Only funded protection positions can be copied.");
  if (!detail?.rules || detail.marketClosed || isScenarioMarket(detail.market) ||
      detail.market.venue !== reference.venue || detail.market.id !== reference.id) {
    throw new PositionQuoteError("The original market is closed or unavailable.");
  }

  const [trader, maker, protector, oracle, vault] = instruction.accounts;
  const view = new DataView(Uint8Array.from(data).buffer);
  const entry = view.getUint16(42, true), contracts = Number(view.getBigUint64(44, true));
  const expires = Number(view.getBigInt64(76, true)), observed = Number(view.getBigInt64(68, true));
  if (!message?.accountKeys[0]?.signer || message.accountKeys[0].pubkey !== trader || data[41] > 1 || entry < 1 || entry >= 10_000 ||
      contracts < 1 || contracts > 100_000 || !Number.isSafeInteger(expires) || !Number.isSafeInteger(observed)) {
    throw new PositionQuoteError("The opening instruction couldn’t be verified.");
  }
  const terms: PositionTerms = { venue: reference.venue, id: reference.id, outcome: detail.market.outcome,
    rulesVersion: createHash("sha256").update(detail.rules).digest("hex"),
    trader, maker, protector, oracle, program: config.program, nonce: view.getBigUint64(1, true).toString(),
    entry, contracts, expires, observed, side: data[41] === 1 ? "down" : "up", blockhash: message.recentBlockhash, lastValidBlockHeight: "0" };
  const digest = await marketDigest(terms);
  if (!digest.every((byte, index) => byte === data[9 + index]) || await positionAddress(terms) !== vault) {
    throw new PositionQuoteError("The fill’s original market or rules no longer match.");
  }
  const { context, value: account } = await rpc.getAccountInfo(vault, { commitment: "confirmed", encoding: "base64", minContextSlot: transaction.slot }).send(rpcOptions());
  const verified = account && await verifyPositionVault(terms, account).catch(() => null);
  const clock = await rpc.getBlockTime(context.slot).send(rpcOptions());
  if (verified?.state !== "open" || clock === null || Number(clock) >= expires) {
    throw new PositionQuoteError("The original position is no longer open for copying.");
  }

  const fill: CopyFill = { market: marketRef(detail.market), side: terms.side, entry, contracts, expires, signature: reference.signature, vault };
  return { fill, terms, genesis };
}
