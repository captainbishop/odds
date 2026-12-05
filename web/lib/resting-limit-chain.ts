import {
  appendTransactionMessageInstruction, assertIsFullySignedTransaction, compileTransaction, createTransactionMessage, getBase64Decoder,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, isAddress, isSignature,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import type { ReadOddsWallet } from "./odds-wallet";
import { positionProgram } from "./position-network";
import { localTrader } from "./position-chain";
import { PERP_POSITION, POSITION_SIZE } from "./position-protocol";
import type { PositionRequest } from "./position-protocol";
import {
  LIMIT_DURATION, LIMIT_POSITION_TERM, RESTING_LIMIT_SIZE, limitPlacement, maxLimitMargin, releaseLimitInstruction, verifyRestingLimit,
} from "./resting-limit";
import type { LimitReview, LimitStatus } from "./resting-limit";
import { satisfiesEntryLimit } from "./review";
import { broadcastTransfer, rpcOptions, transferStatus, verifiedGenesis, walletRpc as rpc } from "./wallet-chain";
import { readRestingLimits, rememberLimitFill, saveRestingLimit, updateRestingLimit } from "./wallet-store";
import type { SavedRestingLimit } from "./wallet-store";
import { verifyPositionVault } from "./position-vault";

const intentFields = ["venue", "id", "outcome", "rulesVersion", "trader", "side", "contracts"] as const;

class LimitRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function limitRequest<T>(input: object): Promise<T> {
  const response = await fetch("/api/local-position/limit", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input), signal: AbortSignal.timeout(16_000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new LimitRequestError(payload?.error ?? "Couldn’t reach the limit order service.", response.status);
  return payload as T;
}

export async function reviewRestingLimit(request: PositionRequest & { entryLimit: number }) {
  const review = await limitRequest<LimitReview>({ action: "prepare", ...request });
  const { terms } = review;
  if (!positionProgram || terms?.program !== positionProgram || intentFields.some((field) => terms[field] !== request[field]) ||
      terms.limit !== request.entryLimit || (terms.positionTerm !== LIMIT_POSITION_TERM && terms.positionTerm !== PERP_POSITION) ||
      ![terms.trader, terms.maker, terms.protector, terms.oracle].every(isAddress) ||
      new Set([terms.trader, terms.maker, terms.protector, terms.oracle]).size !== 4 ||
      !/^\d{1,20}$/.test(terms.nonce) || BigInt(terms.nonce) > 0xffff_ffff_ffff_ffffn ||
      ![review.networkFee, review.orderRent, review.vaultRent, terms.lastValidBlockHeight].every(value => /^\d{1,20}$/.test(value)) ||
      typeof review.authorization !== "string" || !review.authorization || !Number.isSafeInteger(terms.expires)) {
    throw new Error("The order review doesn’t match your limit.");
  }
  const { order, vault } = await limitPlacement(terms);
  if (review.order !== order || review.vault !== vault || review.genesis !== await verifiedGenesis()) throw new Error("The order network changed.");
  return review;
}

export async function signRestingLimit(review: LimitReview, title: string, read: ReadOddsWallet) {
  const { terms } = review;
  const [signer, genesis, { order, vault, transaction }] = await Promise.all([localTrader(read), verifiedGenesis(), limitPlacement(terms)]);
  if (!signer || signer.address !== terms.trader || genesis !== review.genesis || order !== review.order || vault !== review.vault) {
    throw new Error("Your wallet or Solana network changed. Review the order again.");
  }
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const [height, slot, fee, orderRent, vaultRent, balance] = await Promise.all([
    rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getSlot({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(RESTING_LIMIT_SIZE).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(POSITION_SIZE).send(rpcOptions()),
    rpc.getBalance(signer.address, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  const chainTime = await rpc.getBlockTime(slot).send(rpcOptions());
  const lastHeight = BigInt(terms.lastValidBlockHeight);
  if (chainTime === null || terms.expires <= Number(chainTime) || terms.expires > Number(chainTime) + LIMIT_DURATION ||
      lastHeight <= height || lastHeight - height > 180n || fee.value === null || fee.value !== BigInt(review.networkFee) ||
      orderRent !== BigInt(review.orderRent) || vaultRent !== BigInt(review.vaultRent)) {
    throw new Error("The order review expired or its fees changed. Review again.");
  }
  if (balance.value < maxLimitMargin(terms) + orderRent + vaultRent + fee.value) {
    throw new Error("Add test SOL to cover the margin, account rent, and network fee.");
  }
  const signed = await signer.sign(transaction);
  assertIsFullySignedTransaction(signed);
  const limit: SavedRestingLimit = {
    terms, title, order, vault, genesis, authorization: review.authorization,
    submission: getBase64EncodedWireTransaction(signed), signature: getSignatureFromTransaction(signed), status: "pending",
  };
  await saveRestingLimit(limit);
  return limit;
}

export async function submitRestingLimit(limit: SavedRestingLimit) {
  if (!limit.submission) return;
  const { terms, authorization, submission } = limit;
  await limitRequest<LimitStatus>({ action: "submit", terms, authorization, wire: submission });
  await updateRestingLimit(limit, (saved) => ({ ...saved, submission: undefined }));
}

export async function cancelRestingLimit(limit: SavedRestingLimit, read: ReadOddsWallet) {
  const [signer, genesis, { value: account }, { value: lifetime }] = await Promise.all([
    localTrader(read), verifiedGenesis(), rpc.getAccountInfo(limit.order, { encoding: "base64", commitment: "confirmed" }).send(rpcOptions()),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (!signer || signer.address !== limit.terms.trader || genesis !== limit.genesis) throw new Error("Use the wallet that placed this order.");
  if (!await verifyRestingLimit(limit.terms, account)) throw new Error("This order is no longer resting. Refresh its status.");
  const message = appendTransactionMessageInstruction(releaseLimitInstruction(limit.terms, limit.order),
    setTransactionMessageLifetimeUsingBlockhash(lifetime, setTransactionMessageFeePayer(signer.address, createTransactionMessage({ version: 0 }))));
  const signed = await signer.sign(compileTransaction(message));
  assertIsFullySignedTransaction(signed);
  const signature = getSignatureFromTransaction(signed);
  let reserved = false;
  await updateRestingLimit(limit, (saved) => {
    if (saved.status !== "resting" || saved.cancel) return saved;
    reserved = true;
    return { ...saved, cancel: { signature, genesis, lastValidBlockHeight: lifetime.lastValidBlockHeight } };
  });
  if (!reserved) return;
  await broadcastTransfer(getBase64EncodedWireTransaction(signed), signature);
}

async function syncLimit(limit: SavedRestingLimit, genesis: string) {
  if (limit.genesis !== genesis || !["pending", "resting"].includes(limit.status)) return;
  try {
    const status = await limitRequest<LimitStatus>({ action: "status", order: limit.order, authorization: limit.authorization });
    if (status.state === "filled") {
      const { terms, signature, worstFill, quoteDigest } = status.fill;
      const fixed = [...intentFields, "program", "nonce", "maker", "protector", "oracle"] as const;
      if (fixed.some((field) => terms[field] !== limit.terms[field]) || !isSignature(signature) || !/^[a-f0-9]{64}$/.test(quoteDigest) ||
          !satisfiesEntryLimit(terms.side, terms.entry, limit.terms.limit) || !satisfiesEntryLimit(terms.side, worstFill, limit.terms.limit)) {
        throw new Error("The fill could not be matched to your order.");
      }
      const { value } = await rpc.getAccountInfo(limit.vault, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions());
      if (!value) throw new Error("Waiting for the position vault.");
      const verified = await verifyPositionVault(terms, value);
      await rememberLimitFill({ ...verified, terms, title: limit.title, vault: limit.vault, genesis, signature,
        limitPlacementSignature: limit.signature, lastValidBlockHeight: BigInt(terms.lastValidBlockHeight), reviewUntil: 0 });
    }
    const cancel = limit.cancel;
    const cancelStatus = cancel && await transferStatus(cancel).catch(() => null);
    await updateRestingLimit(limit, (saved) => ["pending", "resting"].includes(saved.status) ? { ...saved, status: status.state, submission: undefined,
      cancel: (status.state === "pending" || status.state === "resting") && (saved.cancel?.signature !== cancel?.signature ||
        cancelStatus === "pending" || cancelStatus === "confirmed" || cancelStatus === null) ? saved.cancel : undefined } : saved);
  } catch (error) {
    if (!(error instanceof LimitRequestError) || error.status !== 404 || !limit.submission) throw error;
    const height = await rpc.getBlockHeight({ commitment: "finalized" }).send(rpcOptions());
    if (height > BigInt(limit.terms.lastValidBlockHeight)) {
      await updateRestingLimit(limit, (saved) => saved.submission ? { ...saved, submission: undefined, status: "failed" } : saved);
      return;
    }
    await submitRestingLimit(limit);
  }
}

const syncing = new Map<Address, Promise<{ orders: SavedRestingLimit[]; failed: boolean }>>();

export function syncRestingLimits(owner: Address) {
  const current = syncing.get(owner);
  if (current) return current;
  const refresh = (async () => {
    const saved = await readRestingLimits(owner);
    const live = saved.filter(({ status }) => status === "pending" || status === "resting");
    if (!saved.length) return { orders: saved, failed: false };
    const genesis = await verifiedGenesis();
    const results = await Promise.allSettled(live.map((order) => syncLimit(order, genesis)));
    return { orders: (await readRestingLimits(owner)).filter(order => order.genesis === genesis), failed: results.some(result => result.status === "rejected") };
  })().finally(() => syncing.delete(owner));
  syncing.set(owner, refresh);
  return refresh;
}
