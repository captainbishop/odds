import { createHash } from "node:crypto";
import { getBase58Encoder, getBase64Encoder } from "@solana/kit";
import { marketRef } from "./community.ts";
import type { CopyFill, CopyReference } from "./copy-fill.ts";
import type { localPositionConfig } from "./local-position-config.ts";
import { marketDigest, openingCollateral, ORACLE_ROTATION_SIZE, PERP_POSITION, POSITION_SIZE, positionAddress, positionPhase, SYSTEM } from "./position-protocol.ts";
import type { PositionTerms } from "./position-protocol.ts";
import { PositionQuoteError } from "./position-server";
import { verifyPositionVault } from "./position-vault.ts";
import { limitAddress } from "./resting-limit.ts";
import { isScenarioMarket } from "./scenario.ts";
import { readPositionMarket } from "./scenario-market.ts";
import { readServerTransaction, serverWalletRpc as rpc, verifiedServerGenesis } from "./server-wallet-chain.ts";
import { rpcOptions, walletScope } from "./wallet-chain.ts";

export async function readCopyFill(reference: CopyReference, config: NonNullable<ReturnType<typeof localPositionConfig>>) {
  if (reference.network !== walletScope) throw new PositionQuoteError("This fill belongs to a different Solana network.");
  const [genesis, transaction, detail] = await Promise.all([
    verifiedServerGenesis(),
    readServerTransaction(reference.signature),
    readPositionMarket(reference.venue, reference.id),
  ]);
  const message = transaction?.transaction.message;
  const instruction = message?.instructions[0];
  if (!transaction || transaction.meta?.err !== null || transaction.transaction.signatures[0] !== reference.signature || !instruction ||
      !("data" in instruction) || instruction.programId !== config.program) {
    throw new PositionQuoteError("This link doesn’t match a confirmed Odds opening fill.");
  }
  const data = getBase58Encoder().encode(instruction.data);
  const resting = data[0] === 10;
  if (resting ? data.length !== 53 || instruction.accounts.length !== 7 || instruction.accounts[6] !== SYSTEM
    : (data[0] !== 0 && data[0] !== 13) || data.length !== 84 || instruction.accounts.length !== 6 || instruction.accounts[5] !== SYSTEM) {
    throw new PositionQuoteError("Only funded protection positions can be copied.");
  }
  if (!detail?.rules || detail.marketClosed || isScenarioMarket(detail.market) ||
      detail.market.venue !== reference.venue || detail.market.id !== reference.id) {
    throw new PositionQuoteError("The original market is closed or unavailable.");
  }

  const [trader, maker, protector, oracle] = instruction.accounts;
  const vault = instruction.accounts[resting ? 5 : 4];
  const payer = resting ? oracle : trader;
  if (!message?.accountKeys[0]?.signer || message.accountKeys[0].pubkey !== payer ||
      (resting && ![maker, protector].every((address) => message.accountKeys.some((key) => key.pubkey === address && key.signer)))) {
    throw new PositionQuoteError("The opening instruction couldn’t be verified.");
  }
  const { context, value: account } = await rpc.getAccountInfo(vault, { commitment: "confirmed", encoding: "base64", minContextSlot: transaction.slot }).send(rpcOptions());
  const stored = resting && account?.owner === config.program ? getBase64Encoder().encode(account.data[0]) : null;
  if (resting && stored?.length !== Number(POSITION_SIZE) && stored?.length !== Number(POSITION_SIZE + ORACLE_ROTATION_SIZE)) {
    throw new PositionQuoteError("The filled vault couldn’t be verified.");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const termsBytes = stored ?? data;
  const termsView = new DataView(termsBytes.buffer, termsBytes.byteOffset, termsBytes.byteLength);
  const direction = termsBytes[resting ? 169 : 41];
  const entry = view.getUint16(resting ? 1 : 42, true);
  const worst = resting ? view.getUint16(3, true) : entry;
  const contracts = Number(termsView.getBigUint64(resting ? 172 : 44, true));
  const expires = Number(view.getBigInt64(resting ? 45 : 76, true));
  const observed = Number(view.getBigInt64(resting ? 5 : 68, true));
  const nonce = termsView.getBigUint64(resting ? 129 : 1, true).toString();
  if (direction > 1 || entry < 1 || entry >= 10_000 || worst < 1 || worst >= 10_000 ||
      (direction === 1 ? entry < worst : entry > worst) ||
      contracts < 1 || contracts > 100_000 || !Number.isSafeInteger(expires) || expires < 0 || !Number.isSafeInteger(observed) ||
      (!resting && ((data[0] === 13) !== (expires === PERP_POSITION))) ||
      (resting && !data.subarray(13, 45).some(Boolean))) throw new PositionQuoteError("The opening instruction couldn’t be verified.");
  const side = direction === 1 ? "down" : "up";
  const deposit = termsView.getBigUint64(resting ? 180 : 52, true);
  const leverage = (resting ? [2] as const : [2, 1, 3] as const).find(ratio => openingCollateral(entry, side, contracts, false, ratio).trader === deposit);
  if (!leverage) throw new PositionQuoteError("The fill’s original margin couldn’t be verified.");
  const terms: PositionTerms = { venue: reference.venue, id: reference.id, outcome: detail.market.outcome,
    rulesVersion: createHash("sha256").update(detail.rules).digest("hex"),
    trader, maker, protector, oracle, program: config.program, nonce,
    entry, contracts, leverage, expires, observed, side, blockhash: message.recentBlockhash, lastValidBlockHeight: "0" };
  const digest = await marketDigest(terms);
  if (!digest.every((byte, index) => byte === termsBytes[(resting ? 137 : 9) + index]) || await positionAddress(terms) !== vault ||
      (resting && await limitAddress(terms) !== instruction.accounts[4])) {
    throw new PositionQuoteError("The fill’s original market or rules no longer match.");
  }
  const verified = account && await verifyPositionVault(terms, account).catch(() => null);
  const clock = await rpc.getBlockTime(context.slot).send(rpcOptions());
  if (verified?.state !== "open" || positionPhase(expires, clock === null ? null : Number(clock)) !== "active") {
    throw new PositionQuoteError("The original position is no longer open for copying.");
  }

  const fill: CopyFill = { market: marketRef(detail.market), side, leverage, entry, contracts, expires, signature: reference.signature, vault };
  return { fill, terms, genesis };
}
