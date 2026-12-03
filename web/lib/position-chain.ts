import {
  appendTransactionMessageInstruction, compileTransaction, createTransactionMessage,
  assertIsFullySignedTransaction, createSignerFromKeyPair, getBase64Decoder, getBase64EncodedWireTransaction,
  getBase64Encoder, getSignatureFromTransaction, getTransactionDecoder, isAddress, partiallySignTransaction,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import { openingCollateral, openingTransaction, positionPhase, refundInstruction, POSITION_SIZE, QUOTE_WINDOW } from "./position-protocol";
import { verifyPositionVault } from "./position-vault";
import type { PositionQuote, PositionRequest } from "./position-protocol";
import { broadcastTransfer, localWallet, rpcOptions, transferStatus, verifiedGenesis, walletRpc as rpc, walletScope } from "./wallet-chain";
import { readWallet, recordPositionState, releasePositionRefund, reservePositionRefund } from "./wallet-store";
import type { LocalPosition, PositionStatus } from "./wallet-store";

const program = process.env.NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM;
export const localPositionsEnabled = Boolean(localWallet && program && isAddress(program));
function equal(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}
const keysOfRequest = ["venue", "id", "outcome", "rulesVersion", "trader", "side", "contracts"] as const;

export async function localTrader() {
  if (!localPositionsEnabled) throw new Error("Position signing is available on the Localnet preview.");
  const keyPair = await readWallet(walletScope);
  return keyPair ? createSignerFromKeyPair(keyPair) : null;
}

export async function requestLocalQuote(request: PositionRequest) {
  const response = await fetch("/api/local-position", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request), signal: AbortSignal.timeout(16_000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.error ?? "The Localnet position service is unavailable.");
  const quote = payload as PositionQuote;
  if (!keysOfRequest.every((key) => quote.terms?.[key] === request[key])) throw new Error("The quote does not match your draft.");
  await verifiedOpening(quote);
  return quote;
}

async function verifiedOpening({ terms, vault, wire, reviewUntil, termSeconds }: PositionQuote) {
  if (!localPositionsEnabled || terms.program !== program || new Set([terms.trader, terms.maker, terms.protector, terms.oracle]).size !== 4) {
    throw new Error("Localnet returned unexpected position accounts.");
  }
  if (!Number.isSafeInteger(terms.observed) || !Number.isSafeInteger(terms.expires) || !Number.isSafeInteger(reviewUntil) ||
      reviewUntil > Date.now() + QUOTE_WINDOW * 1000 || !Number.isInteger(termSeconds) || termSeconds < 45 || termSeconds > 900 ||
      terms.expires - terms.observed < termSeconds || terms.expires - terms.observed > termSeconds + QUOTE_WINDOW) {
    throw new Error("Localnet returned invalid quote times.");
  }
  const expected = await openingTransaction(terms);
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  if (expected.vault !== vault || !equal(expected.transaction.messageBytes, transaction.messageBytes) || transaction.signatures[terms.trader] ||
      ![terms.maker, terms.protector, terms.oracle].every((address) => transaction.signatures[address])) {
    throw new Error("The signed transaction does not match the reviewed position.");
  }
  return transaction;
}

export async function signLocalPosition(quote: PositionQuote): Promise<LocalPosition> {
  const { terms } = quote;
  if (Date.now() >= quote.reviewUntil) throw new Error("The venue quote expired. Review a fresh quote.");
  const [signer, genesis, transaction] = await Promise.all([localTrader(), verifiedGenesis(), verifiedOpening(quote)]);
  if (!signer || signer.address !== terms.trader || genesis !== quote.genesis) throw new Error("The wallet or Localnet changed. Review again.");
  const lastValidBlockHeight = BigInt(terms.lastValidBlockHeight);
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const [height, balance, networkFee, rent, slot] = await Promise.all([
    rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(terms.trader, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(POSITION_SIZE).send(rpcOptions()),
    rpc.getSlot({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  const blockTime = await rpc.getBlockTime(slot).send(rpcOptions());
  if (height >= lastValidBlockHeight || lastValidBlockHeight - height > 180n || Date.now() >= quote.reviewUntil ||
      blockTime === null || Number(blockTime) >= terms.observed + QUOTE_WINDOW - 2 || Number(blockTime) >= terms.expires) {
    throw new Error("The venue quote expired. Review a fresh quote.");
  }
  if (networkFee.value === null || networkFee.value !== BigInt(quote.networkFee) || rent !== BigInt(quote.rent)) {
    throw new Error("The network costs changed. Review a fresh quote.");
  }
  if (balance.value < openingCollateral(terms.entry, terms.side, terms.contracts).trader + networkFee.value + rent) {
    throw new Error("Your test SOL balance changed. Review again.");
  }
  const signed = await partiallySignTransaction([signer.keyPair], transaction);
  assertIsFullySignedTransaction(signed);
  return { terms, vault: quote.vault, genesis, lastValidBlockHeight, reviewUntil: quote.reviewUntil, signature: getSignatureFromTransaction(signed),
    wire: getBase64EncodedWireTransaction(signed), state: "pending" };
}

async function verifyPositionRefund(position: LocalPosition) {
  if (position.terms.program !== program || position.state !== "open" || position.refund) {
    throw new Error("Refresh the position before reviewing a refund.");
  }
  const [signer, status] = await Promise.all([localTrader(), localPositionStatus(position)]);
  if (!signer || signer.address !== position.terms.trader) throw new Error("Use the wallet that opened this position.");
  if (status.state !== "open" || positionPhase(position.terms.expires, status.chainTime ?? null) !== "refundable") {
    throw new Error("This vault is no longer ready for a refund. Refresh its status.");
  }
  return signer;
}

export async function preparePositionRefund(position: LocalPosition) {
  const [signer, instruction, latest] = await Promise.all([
    verifyPositionRefund(position), refundInstruction(position.terms, position.vault),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(latest.value,
    setTransactionMessageFeePayerSigner(signer, createTransactionMessage({ version: 0 }))));
  const encoded = getBase64Decoder().decode(compileTransaction(message).messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const [{ value: fee }, { value: balance }] = await Promise.all([
    rpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(signer.address, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (fee === null) throw new Error("The network fee is unavailable. Review the refund again.");
  const { terms } = position;
  const amount = openingCollateral(terms.entry, terms.side, terms.contracts).trader;
  return { message, vault: position.vault, owner: signer.address, genesis: position.genesis,
    lastValidBlockHeight: latest.value.lastValidBlockHeight, amount, fee, canPayFee: balance >= fee };
}

export type PositionRefundReview = Awaited<ReturnType<typeof preparePositionRefund>>;

export async function submitPositionRefund(position: LocalPosition, review: PositionRefundReview) {
  if (position.vault !== review.vault || position.genesis !== review.genesis) throw new Error("Review the refund again.");
  const [signer, height, { value: balance }] = await Promise.all([
    verifyPositionRefund(position), rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(review.owner, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (signer.address !== review.owner || height >= review.lastValidBlockHeight) throw new Error("The refund review expired. Review it again.");
  if (balance < review.fee) throw new Error("Your wallet needs test SOL to pay the network fee.");
  const signed = await signTransactionMessageWithSigners(review.message);
  const attempt = { wire: getBase64EncodedWireTransaction(signed), signature: getSignatureFromTransaction(signed),
    genesis: review.genesis, lastValidBlockHeight: review.lastValidBlockHeight };
  if (!await reservePositionRefund(position, attempt)) throw new Error("The position changed or a refund was already submitted. Refresh its status.");
  return broadcastTransfer(attempt.wire, attempt.signature);
}

export async function resendPositionRefund(position: LocalPosition) {
  const attempt = position.refund;
  if (!attempt || await transferStatus(attempt) !== "pending") return;
  if ((await localPositionStatus(position)).state !== "open") return;
  return broadcastTransfer(attempt.wire, attempt.signature);
}

export async function refreshLocalPosition(position: LocalPosition) {
  const { chainTime, ...status } = await localPositionStatus(position);
  const attempt = position.refund;
  const outcome = attempt && await transferStatus(attempt).catch(() => null);
  if (status.state !== position.state || status.settlement) {
    await recordPositionState(position, status, status.state === "refunded" && outcome === "confirmed" ? attempt?.signature : undefined);
  } else if (attempt && (outcome === "failed" || outcome === "expired" || outcome === "old-network")) {
    await releasePositionRefund(position, attempt.signature);
  }
  return chainTime;
}

export async function localPositionStatus(position: LocalPosition): Promise<PositionStatus & { chainTime?: number | null }> {
  const { terms } = position;
  if (await verifiedGenesis() !== position.genesis) return { state: "old-network" };
  const { context, value } = await rpc.getAccountInfo(position.vault, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions());
  if (!value) {
    if (position.state !== "pending") throw new Error("The verified position vault is unavailable.");
    const status = await transferStatus(position);
    return { state: status === "confirmed" ? position.state : status };
  }
  const positionState = await verifyPositionVault(terms, value);
  if (positionState.state === "open") {
    const blockTime = await rpc.getBlockTime(context.slot).send(rpcOptions()).catch(() => null);
    return { state: "open", chainTime: blockTime === null ? null : Number(blockTime) };
  }
  return positionState;
}
