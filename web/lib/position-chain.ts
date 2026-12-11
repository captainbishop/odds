import {
  appendTransactionMessageInstruction, compileTransaction, createTransactionMessage,
  assertIsFullySignedTransaction, getBase64Decoder, getBase64EncodedWireTransaction,
  getBase64Encoder, getSignatureFromTransaction, getTransactionDecoder, isAddress,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import type { ReadOddsWallet } from "./odds-wallet";
import { crossedTrigger, openingTransaction, positionCloseAmounts, positionCollateral, positionPhase, positionTriggerAddress,
  refundInstruction, setThesisExitInstruction, setTriggersInstruction, thesisExitAddress, traderCloseTransaction,
  PERP_POSITION, POSITION_SIZE, QUOTE_WINDOW, THESIS_EXIT_SIZE, TRIGGER_SIZE } from "./position-protocol";
import { verifyPositionTriggers, verifyPositionVault, verifyThesisExitApproval } from "./position-vault";
import { isScenarioMarket, scenarioFallback, scenarioIdentity } from "./scenario";
import type { CloseQuote, PositionQuote, PositionQuoteRequest, TriggerLevels } from "./position-protocol";
import { satisfiesEntryLimit } from "./review";
import { thesisExitCommitment, thesisLimit, thesisTokenId } from "./position-thesis";
import { positionStatusLimit } from "./position-status";
import type { PositionStatusAccount, PositionStatusSnapshot } from "./position-status";
import type { VaultAccount } from "./position-vault";
import { broadcastTransfer, DEVNET_GENESIS, localWallet, rpcOptions, transferStatus, verifiedGenesis, walletRpc as rpc, walletScope } from "./wallet-chain";
import { positionProgram as program, positionScenariosEnabled, positionThesisExitsEnabled, positionTriggersEnabled } from "./position-network";
import { recordPositionState, releasePositionExit, reservePositionExit } from "./wallet-store";
import type { LocalPosition, PositionExit, PositionStatus } from "./wallet-store";

const legacyProgram = walletScope === "localnet" ? process.env.NEXT_PUBLIC_ODDS_LOCAL_LEGACY_POSITION_PROGRAM : undefined;
export const localPositionsEnabled = Boolean(program);
export const localScenariosEnabled = positionScenariosEnabled;
export const localThesisExitsEnabled = positionThesisExitsEnabled;

export function positionSupportsTriggers(position: LocalPosition) {
  return positionTriggersEnabled && position.terms.program === program;
}

function equal(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}
const keysOfRequest = ["venue", "id", "outcome", "rulesVersion", "trader", "side", "leverage"] as const;

async function requestPositionStatus(vaults: readonly Address[]) {
  const ordered = [...new Set(vaults)];
  const response = await fetch("/api/local-position/status", { method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vaults: ordered }), signal: AbortSignal.timeout(16_000) });
  const snapshot = await response.json().catch(() => null) as PositionStatusSnapshot | null;
  if (!response.ok || snapshot?.genesis !== DEVNET_GENESIS || !Array.isArray(snapshot.positions) || snapshot.positions.length !== ordered.length ||
      snapshot.positions.some((row, index) => row?.vault !== ordered[index]) ||
      (snapshot.chainTime !== null && (!Number.isSafeInteger(snapshot.chainTime) || snapshot.chainTime <= 0))) {
    throw new Error("Couldn’t verify positions on Solana. Try again.");
  }
  return snapshot;
}

function decodePositionAccount(account: PositionStatusAccount | null): VaultAccount | null {
  if (!account) return null;
  if (typeof account.lamports !== "string" || !/^\d{1,20}$/.test(account.lamports) || !Array.isArray(account.data) ||
      typeof account.data[0] !== "string" || account.data[1] !== "base64") throw new Error("The position account could not be verified.");
  return { ...account, lamports: BigInt(account.lamports) };
}

export async function localTrader(read: ReadOddsWallet) {
  if (!localPositionsEnabled) throw new Error("Position signing is unavailable on this network.");
  return read();
}

export async function requestLocalQuote(request: PositionQuoteRequest) {
  const response = await fetch("/api/local-position", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request), signal: AbortSignal.timeout(16_000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.error ?? "The test position service is unavailable.");
  const quote = payload as PositionQuote;
  if (!keysOfRequest.every((key) => quote.terms?.[key] === request[key])) throw new Error("The quote does not match your draft.");
  const { contracts } = quote.terms;
  const margin = request.marginBudgetLamports;
  if (!Number.isInteger(contracts) || contracts < 1 || (margin === undefined ? contracts !== request.contracts : contracts > request.contracts)) {
    throw new Error("The quote does not match your requested size.");
  }
  if (quote.thesisExit?.thesis !== request.thesis) throw new Error("The quote does not match your thesis exit preference.");
  if (request.entryWatch && (!Number.isInteger(quote.worstFill) || quote.worstFill! > request.entryWatch.limit)) {
    throw new Error("The watched entry moved beyond your price limit.");
  }
  if (request.entryLimit !== undefined && (quote.worstFill === undefined ||
      !satisfiesEntryLimit(request.side, quote.worstFill, request.entryLimit) ||
      !satisfiesEntryLimit(request.side, quote.terms.entry, request.entryLimit))) {
    throw new Error("The review does not match your entry limit.");
  }
  await verifiedOpening(quote);
  if (margin !== undefined && positionCollateral(quote.terms).trader > BigInt(margin)) {
    throw new Error("The price moved above your margin budget. Refresh the quote.");
  }
  return quote;
}

async function verifiedOpening({ terms, vault, wire, reviewUntil, termSeconds, thesisExit }: PositionQuote) {
  if (!localPositionsEnabled || terms.program !== program || new Set([terms.trader, terms.maker, terms.protector, terms.oracle]).size !== 4) {
    throw new Error("Solana returned unexpected position accounts.");
  }
  const scenario = isScenarioMarket(terms);
  const eventPerp = terms.expires === PERP_POSITION;
  const expectedDuration = Math.floor(((scenarioIdentity(terms.id)?.cutoff ?? 0) - Date.now()) / 1000) + scenarioFallback;
  if (scenario && (!localScenariosEnabled || terms.side !== "up" || Math.abs(expectedDuration - termSeconds) > QUOTE_WINDOW)) {
    throw new Error("The scenario quote does not match its resolution window.");
  }
  if (!Number.isSafeInteger(terms.observed) || !Number.isSafeInteger(terms.expires) || !Number.isSafeInteger(reviewUntil) ||
      terms.observed < 1 || reviewUntil > Date.now() + QUOTE_WINDOW * 1000 || !Number.isInteger(termSeconds) ||
      (eventPerp ? scenario || termSeconds !== PERP_POSITION : termSeconds < 45 || termSeconds > (scenario ? 370 * 86_400 : 900) ||
        terms.expires - terms.observed < termSeconds || terms.expires - terms.observed > termSeconds + QUOTE_WINDOW)) {
    throw new Error("Solana returned invalid quote times.");
  }
  if (thesisExit && (!localThesisExitsEnabled || typeof thesisExit.thesis !== "string" || !thesisExit.thesis.trim() || thesisExit.thesis.length > thesisLimit ||
      !/^[a-f0-9]{64}$/.test(thesisExit.token) || !/^[a-f0-9-]{36}$/.test(thesisExit.revision) || !/^\d{1,15}$/.test(thesisExit.rent))) {
    throw new Error("The thesis exit approval could not be verified.");
  }
  const commitment = thesisExit && await thesisExitCommitment(await thesisTokenId(thesisExit.token), thesisExit.revision, thesisExit.thesis);
  const expected = await openingTransaction(terms, commitment);
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  if (expected.vault !== vault || !equal(expected.transaction.messageBytes, transaction.messageBytes) || transaction.signatures[terms.trader] ||
      ![terms.maker, terms.protector, terms.oracle].every((address) => transaction.signatures[address])) {
    throw new Error("The signed transaction does not match the reviewed position.");
  }
  return transaction;
}

export async function signLocalPosition(quote: PositionQuote, read: ReadOddsWallet): Promise<LocalPosition> {
  const { terms } = quote;
  if (Date.now() >= quote.reviewUntil) throw new Error("The venue quote expired. Review a fresh quote.");
  const [signer, genesis, transaction] = await Promise.all([localTrader(read), verifiedGenesis(), verifiedOpening(quote)]);
  if (!signer || signer.address !== terms.trader || genesis !== quote.genesis) throw new Error("The wallet or Solana network changed. Review again.");
  const lastValidBlockHeight = BigInt(terms.lastValidBlockHeight);
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const clock = localWallet ? rpc.getSlot({ commitment: "confirmed" }).send(rpcOptions())
    .then(slot => rpc.getBlockTime(slot).send(rpcOptions())) : requestPositionStatus([quote.vault]).then(snapshot => snapshot.chainTime);
  const [height, balance, networkFee, rent, blockTime, exitRent] = await Promise.all([
    rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(terms.trader, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(POSITION_SIZE).send(rpcOptions()),
    clock,
    quote.thesisExit ? rpc.getMinimumBalanceForRentExemption(THESIS_EXIT_SIZE).send(rpcOptions()) : 0n,
  ]);
  if (height >= lastValidBlockHeight || lastValidBlockHeight - height > 180n || Date.now() >= quote.reviewUntil ||
      blockTime === null || Number(blockTime) >= terms.observed + QUOTE_WINDOW - 2 ||
      (terms.expires !== PERP_POSITION && Number(blockTime) >= terms.expires)) {
    throw new Error("The venue quote expired. Review a fresh quote.");
  }
  if (networkFee.value === null || networkFee.value !== BigInt(quote.networkFee) || rent !== BigInt(quote.rent) ||
      exitRent !== BigInt(quote.thesisExit?.rent ?? "0")) {
    throw new Error("The network costs changed. Review a fresh quote.");
  }
  if (balance.value < positionCollateral(terms).trader + networkFee.value + rent + exitRent) {
    throw new Error("Your test SOL balance changed. Review again.");
  }
  const signed = await signer.sign(transaction);
  assertIsFullySignedTransaction(signed);
  if (Date.now() >= quote.reviewUntil) throw new Error("The venue quote expired while you were signing. Review a fresh quote.");
  return { terms, vault: quote.vault, genesis, lastValidBlockHeight, reviewUntil: quote.reviewUntil, signature: getSignatureFromTransaction(signed),
    wire: getBase64EncodedWireTransaction(signed), state: "pending", thesisToken: quote.thesisExit?.token };
}

async function verifyPositionExit(position: LocalPosition, kind: PositionExit, read: ReadOddsWallet) {
  if ((position.terms.program !== program && position.terms.program !== legacyProgram) || position.state !== "open" || position.refund || position.close) {
    throw new Error("Refresh the position before reviewing an exit.");
  }
  const [signer, status] = await Promise.all([localTrader(read), localPositionStatus(position)]);
  if (!signer || signer.address !== position.terms.trader) throw new Error("Use the wallet that opened this position.");
  if (status.state === "open" && status.chainTime == null) throw new Error("Couldn’t check the current Solana time. Try again.");
  const phase = positionPhase(position.terms.expires, status.chainTime ?? null);
  if (status.state !== "open" || status.chainTime == null || phase !== (kind === "refund" ? "refundable" : "active")) {
    throw new Error(kind === "refund" ? "The vault is no longer ready for a refund." : "This position can no longer be closed early.");
  }
  return { signer, chainTime: status.chainTime, oracle: status.oracle ?? position.terms.oracle, thesisExit: status.thesisExit };
}

export async function preparePositionRefund(position: LocalPosition, read: ReadOddsWallet) {
  const [{ signer }, instruction, latest] = await Promise.all([
    verifyPositionExit(position, "refund", read), refundInstruction(position.terms, position.vault),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(latest.value,
    setTransactionMessageFeePayer(signer.address, createTransactionMessage({ version: 0 }))));
  const transaction = compileTransaction(message);
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const [{ value: fee }, { value: balance }] = await Promise.all([
    rpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(signer.address, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (fee === null) throw new Error("The network fee is unavailable. Review the refund again.");
  const { terms } = position;
  const amount = positionCollateral(terms).trader;
  return { transaction, vault: position.vault, owner: signer.address, genesis: position.genesis,
    lastValidBlockHeight: latest.value.lastValidBlockHeight, amount, fee, canPayFee: balance >= fee };
}

export type PositionRefundReview = Awaited<ReturnType<typeof preparePositionRefund>>;

export async function submitPositionRefund(position: LocalPosition, review: PositionRefundReview, read: ReadOddsWallet) {
  if (position.vault !== review.vault || position.genesis !== review.genesis) throw new Error("Review the refund again.");
  const [{ signer }, height, { value: balance }] = await Promise.all([
    verifyPositionExit(position, "refund", read), rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(review.owner, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (signer.address !== review.owner || height >= review.lastValidBlockHeight) throw new Error("The refund review expired. Review it again.");
  if (balance < review.fee) throw new Error("Your wallet needs test SOL to pay the network fee.");
  const signed = await signer.sign(review.transaction);
  assertIsFullySignedTransaction(signed);
  const attempt = { wire: getBase64EncodedWireTransaction(signed), signature: getSignatureFromTransaction(signed),
    genesis: review.genesis, lastValidBlockHeight: review.lastValidBlockHeight };
  if (!await reservePositionExit(position, "refund", attempt)) throw new Error("The position changed or an exit was already submitted. Refresh its status.");
  return broadcastTransfer(attempt.wire, attempt.signature);
}

async function verifiedClose(position: LocalPosition, quote: CloseQuote, oracle: Address) {
  if (quote.vault !== position.vault || quote.genesis !== position.genesis ||
      !Number.isSafeInteger(quote.observed) || !Number.isSafeInteger(quote.reviewUntil) ||
      quote.reviewUntil <= Date.now() || quote.reviewUntil > Date.now() + QUOTE_WINDOW * 1000 ||
      typeof quote.networkFee !== "string" || !/^\d{1,15}$/.test(quote.networkFee) ||
      typeof quote.lastValidBlockHeight !== "string" || !/^\d{1,20}$/.test(quote.lastValidBlockHeight)) {
    throw new Error("The close quote expired or doesn’t match your position. Review again.");
  }
  const expected = await traderCloseTransaction({ ...position.terms, oracle }, quote);
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(quote.wire));
  if (!equal(expected.messageBytes, transaction.messageBytes) || transaction.signatures[position.terms.trader] ||
      !transaction.signatures[oracle]) throw new Error("The signed close doesn’t match the reviewed position.");
  return transaction;
}

export async function preparePositionClose(position: LocalPosition, read: ReadOddsWallet) {
  const { signer, oracle } = await verifyPositionExit(position, "close", read);
  const response = await fetch("/api/local-position/close", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ vault: position.vault, genesis: position.genesis, terms: position.terms }), signal: AbortSignal.timeout(16_000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.error ?? "Couldn’t get a closing quote.");
  const quote = payload as CloseQuote;
  await verifiedClose(position, quote, oracle);
  const { value: balance } = await rpc.getBalance(signer.address, { commitment: "confirmed" }).send(rpcOptions());
  const fee = BigInt(quote.networkFee);
  return { quote, fee, canPayFee: balance >= fee, ...positionCloseAmounts(position.terms, quote.mark) };
}

export type PositionCloseReview = Awaited<ReturnType<typeof preparePositionClose>>;

export async function submitPositionClose(position: LocalPosition, review: PositionCloseReview, read: ReadOddsWallet) {
  const { quote } = review;
  const [{ signer, chainTime, oracle }, height, { value: balance }] = await Promise.all([
    verifyPositionExit(position, "close", read), rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(position.terms.trader, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  const transaction = await verifiedClose(position, quote, oracle);
  if (Date.now() >= quote.reviewUntil || height >= BigInt(quote.lastValidBlockHeight) || quote.observed > chainTime || chainTime - quote.observed >= QUOTE_WINDOW - 2) {
    throw new Error("The close quote expired. Review a fresh price.");
  }
  const message = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const { value: fee } = await rpc.getFeeForMessage(message, { commitment: "confirmed" }).send(rpcOptions());
  if (fee === null || fee !== review.fee) throw new Error("The network fee changed. Review a fresh quote.");
  if (balance < fee) throw new Error("Your wallet needs test SOL to pay the network fee.");
  if (Date.now() >= quote.reviewUntil) throw new Error("The close quote expired. Review a fresh price.");
  const signed = await signer.sign(transaction);
  assertIsFullySignedTransaction(signed);
  if (Date.now() >= quote.reviewUntil) throw new Error("The close quote expired while you were signing. Review a fresh price.");
  const attempt = { wire: getBase64EncodedWireTransaction(signed), signature: getSignatureFromTransaction(signed),
    genesis: quote.genesis, lastValidBlockHeight: BigInt(quote.lastValidBlockHeight), observed: quote.observed };
  if (!await reservePositionExit(position, "close", attempt)) throw new Error("Another exit was already submitted. Refresh the position.");
  return broadcastTransfer(attempt.wire, attempt.signature);
}

export async function resendPositionExit(position: LocalPosition, kind: PositionExit) {
  const attempt = position[kind];
  if (!attempt || await transferStatus(attempt) !== "pending") return;
  const status = await localPositionStatus(position);
  if (status.state !== "open" || (attempt.observed !== undefined && (status.chainTime == null ||
      positionPhase(position.terms.expires, status.chainTime) !== "active" ||
      status.chainTime - attempt.observed >= QUOTE_WINDOW - 2))) return;
  return broadcastTransfer(attempt.wire, attempt.signature);
}

async function activeTriggerPosition(position: LocalPosition, revision: string, read: ReadOddsWallet) {
  if (!positionSupportsTriggers(position) || position.state !== "open" || position.refund || position.close) {
    throw new Error("TP/SL is unavailable for this position.");
  }
  const [signer, status] = await Promise.all([localTrader(read), readLocalPositionStatus(position)]);
  if (!signer || signer.address !== position.terms.trader) throw new Error("Use the wallet that opened this position.");
  if (status.state !== "open" || positionPhase(position.terms.expires, status.chainTime ?? null) !== "active") {
    throw new Error("This position can no longer change its TP/SL.");
  }
  if ((status.triggers?.revision ?? "0") !== revision) throw new Error("TP/SL changed. Reopen the editor to get the latest levels.");
  return { signer, status };
}

export async function preparePositionTriggers(position: LocalPosition, revision: string, levels: TriggerLevels, read: ReadOddsWallet) {
  const [{ signer, status }, instruction, latest] = await Promise.all([
    activeTriggerPosition(position, revision, read), setTriggersInstruction(position.terms, position.vault, revision, levels),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (levels.takeProfit === (status.triggers?.takeProfit ?? null) && levels.stopLoss === (status.triggers?.stopLoss ?? null)) {
    throw new Error("Change a level before reviewing.");
  }
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(latest.value,
    setTransactionMessageFeePayer(signer.address, createTransactionMessage({ version: 0 }))));
  const transaction = compileTransaction(message);
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const [{ value: fee }, { value: balance }, minimum] = await Promise.all([
    rpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(signer.address, { commitment: "confirmed" }).send(rpcOptions()),
    status.triggers ? 0n : rpc.getMinimumBalanceForRentExemption(TRIGGER_SIZE).send(rpcOptions()),
  ]);
  if (fee === null) throw new Error("The network fee is unavailable. Review TP/SL again.");
  const rent = minimum > status.triggerLamports ? minimum - status.triggerLamports : 0n;
  return { transaction, levels, revision, vault: position.vault, genesis: position.genesis, owner: signer.address,
    lastValidBlockHeight: latest.value.lastValidBlockHeight, fee, rent, canPay: balance >= fee + rent };
}

export type PositionTriggerReview = Awaited<ReturnType<typeof preparePositionTriggers>>;

export async function submitPositionTriggers(position: LocalPosition, review: PositionTriggerReview, read: ReadOddsWallet) {
  if (review.vault !== position.vault || review.genesis !== position.genesis) throw new Error("Review TP/SL again.");
  const registering = review.levels.takeProfit !== null || review.levels.stopLoss !== null;
  if (registering) {
    const response = await fetch("/api/local-position/triggers", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vault: position.vault, genesis: position.genesis, terms: position.terms }), signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "The settlement worker is unavailable.");
  }
  const [{ signer, status }, height, { value: balance }] = await Promise.all([
    activeTriggerPosition(position, review.revision, read), rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(review.owner, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (signer.address !== review.owner || height >= review.lastValidBlockHeight) throw new Error("The TP/SL review expired. Review it again.");
  if (balance < review.fee + review.rent) throw new Error("Add test SOL to cover the network fee and any account rent.");
  if (!status.triggers) {
    const minimum = await rpc.getMinimumBalanceForRentExemption(TRIGGER_SIZE).send(rpcOptions());
    const rent = minimum > status.triggerLamports ? minimum - status.triggerLamports : 0n;
    if (rent > review.rent) throw new Error("The account rent changed. Review TP/SL again.");
  }
  const signed = await signer.sign(review.transaction);
  assertIsFullySignedTransaction(signed);
  const attempt = { signature: getSignatureFromTransaction(signed), genesis: review.genesis, lastValidBlockHeight: review.lastValidBlockHeight };
  const broadcast = await broadcastTransfer(getBase64EncodedWireTransaction(signed), attempt.signature).then(() => true, () => false);
  for (let check = 0; check < 8; check++) {
    const result = await transferStatus(attempt).catch(() => null);
    if (result === "confirmed") return;
    if (result === "failed" || result === "expired" || result === "old-network") {
      throw new Error("The change did not confirm. Check the latest position before trying again.");
    }
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
  throw new Error(broadcast ? "The change is awaiting confirmation. Check the latest levels before trying again."
    : "Couldn’t confirm the change. Check the latest levels before trying again.");
}

export async function revokePositionThesisExit(position: LocalPosition, read: ReadOddsWallet) {
  const [{ signer, thesisExit }, latest] = await Promise.all([
    verifyPositionExit(position, "close", read),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (thesisExit?.state !== "armed") throw new Error("There is no active thesis exit approval.");
  const instruction = await setThesisExitInstruction(position.terms.program, signer.address, position.vault, null);
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(latest.value,
    setTransactionMessageFeePayer(signer.address, createTransactionMessage({ version: 0 }))));
  const signed = await signer.sign(compileTransaction(message));
  assertIsFullySignedTransaction(signed);
  const signature = getSignatureFromTransaction(signed);
  await broadcastTransfer(getBase64EncodedWireTransaction(signed), signature);
  for (let check = 0; check < 8; check++) {
    const result = await transferStatus({ signature, genesis: position.genesis, lastValidBlockHeight: latest.value.lastValidBlockHeight });
    if (result === "confirmed") return;
    if (result !== "pending") break;
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  throw new Error("Revocation has not confirmed. Refresh your position.");
}

export async function refreshLocalPosition(position: LocalPosition, snapshot?: PositionStatusSnapshot) {
  const { chainTime, triggerLamports: _, ...status } = await readLocalPositionStatus(position, snapshot);
  const kind = position.close ? "close" : "refund";
  const attempt = position[kind];
  const outcome = attempt && await transferStatus(attempt).catch(() => null);
  if (status.state !== position.state || status.settlement || status.triggers?.revision !== position.triggers?.revision ||
      status.thesisExit?.state !== position.thesisExit?.state) {
    const matched = kind === "close" ? status.state === "settled" : status.state === "refunded";
    await recordPositionState(position, status, matched && outcome === "confirmed" ? attempt?.signature : undefined);
  } else if (attempt && (outcome === "failed" || outcome === "expired" || outcome === "old-network" ||
      (outcome === "pending" && attempt.observed !== undefined && chainTime != null && chainTime - attempt.observed > QUOTE_WINDOW))) {
    await releasePositionExit(position, kind, attempt.signature);
  }
  return chainTime;
}

export async function refreshLocalPositions(positions: LocalPosition[]) {
  const results: PromiseSettledResult<readonly [LocalPosition["signature"], number | null | undefined]>[] = [];
  for (let start = 0; start < positions.length; start += positionStatusLimit) {
    const batch = positions.slice(start, start + positionStatusLimit);
    const hostedVaults = localWallet ? [] : batch.filter(position => position.terms.program === program).map(position => position.vault);
    const snapshot = hostedVaults.length ? requestPositionStatus(hostedVaults) : undefined;
    results.push(...await Promise.allSettled(batch.map(async position =>
      [position.signature, await refreshLocalPosition(position,
        position.terms.program === program ? await snapshot : undefined)] as const)));
  }
  return results;
}

type LocalChainStatus = PositionStatus & { chainTime?: number | null; oracle?: Address; triggerLamports: bigint };

async function readLocalPositionStatus(position: LocalPosition, batch?: PositionStatusSnapshot): Promise<LocalChainStatus> {
  const { terms } = position;
  const snapshot = !localWallet && terms.program === program ? batch ?? await requestPositionStatus([position.vault]) : undefined;
  if ((snapshot?.genesis ?? await verifiedGenesis()) !== position.genesis) return { state: "old-network", triggerLamports: 0n };
  const triggerAddress = positionSupportsTriggers(position) ? await positionTriggerAddress(terms.program, position.vault) : null;
  const approvalAddress = localThesisExitsEnabled && position.thesisToken && terms.program === program
    ? await thesisExitAddress(terms.program, position.vault) : null;
  let value: VaultAccount | null, triggerAccount: VaultAccount | null, approvalAccount: VaultAccount | null;
  let slot: bigint | undefined;
  if (snapshot) {
    const accounts = snapshot.positions.find(row => row.vault === position.vault)?.accounts;
    if (!Array.isArray(accounts) || accounts.length !== 3) throw new Error("The position accounts could not be verified.");
    [value, triggerAccount, approvalAccount] = accounts.map(decodePositionAccount);
  } else {
    const { context, value: accounts } = await rpc.getMultipleAccounts(
      [position.vault, ...(triggerAddress ? [triggerAddress] : []), ...(approvalAddress ? [approvalAddress] : [])],
      { commitment: "confirmed", encoding: "base64" },
    ).send(rpcOptions());
    slot = context.slot;
    value = accounts[0];
    triggerAccount = triggerAddress ? accounts[1] : null;
    approvalAccount = approvalAddress ? accounts.at(-1) ?? null : null;
  }
  const thesisExit = approvalAddress ? verifyThesisExitApproval(terms.program, approvalAccount) : undefined;
  if (!value) {
    if (position.state !== "pending") throw new Error("The verified position vault is unavailable.");
    const status = await transferStatus(position);
    return { state: status === "confirmed" ? position.state : status, triggerLamports: 0n };
  }
  const positionState = await verifyPositionVault(terms, value);
  const triggers = triggerAddress ? verifyPositionTriggers(terms.program, triggerAccount, terms.side) : undefined;
  const triggerLamports = triggerAddress ? triggerAccount?.lamports ?? 0n : 0n;
  if (positionState.state === "open") {
    const blockTime = slot === undefined ? snapshot?.chainTime ?? null : await rpc.getBlockTime(slot).send(rpcOptions()).catch(() => null);
    return { state: "open", oracle: positionState.oracle, chainTime: blockTime === null ? null : Number(blockTime), triggers, thesisExit, triggerLamports };
  }
  if (triggers?.fired) {
    if (positionState.state !== "settled" || crossedTrigger(terms.side, triggers, positionState.settlement.mark) !== triggers.fired) {
      throw new Error("The closing mark does not match the TP/SL receipt.");
    }
    const mark = triggers[triggers.fired];
    if (mark === null || !triggerAddress) throw new Error("The trigger receipt could not be verified.");
    positionState.settlement.trigger = { kind: triggers.fired, mark, address: triggerAddress };
  }
  if (thesisExit?.state === "fired") {
    if (positionState.state !== "settled" || !approvalAddress) throw new Error("The thesis exit receipt could not be verified.");
    positionState.settlement.thesisExit = { evidence: thesisExit.evidence, address: approvalAddress };
  }
  return { ...positionState, triggers: null, thesisExit: null, triggerLamports };
}

export async function localPositionStatus(position: LocalPosition): Promise<Omit<LocalChainStatus, "triggerLamports">> {
  const { triggerLamports: _, ...status } = await readLocalPositionStatus(position);
  return status;
}
