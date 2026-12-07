import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getBase64Decoder, getBase64EncodedWireTransaction, isAddress, partiallySignTransaction } from "@solana/kit";
import type { Address } from "@solana/kit";
import { readPositionMarket } from "./scenario-market";
import { entryPrice, entryRegistry } from "./scenario-entry";
import { gtaScenario, isScenarioMarket, scenarioFallback, scenarioThesis } from "./scenario";
import { crossesLiquidation, openingTransaction, positionAddress, positionCollateral, traderCloseTransaction, validLeverage, PERP_POSITION, POSITION_SIZE, QUOTE_WINDOW, THESIS_EXIT_SIZE } from "./position-protocol";
import type { CloseQuote, PositionQuote, PositionQuoteRequest, PositionRequest, PositionTerms } from "./position-protocol";
import { referenceMark, reviewDepth, satisfiesEntryLimit } from "./review";
import { sizeForMargin } from "./trade-size";
import { rpcOptions, walletNetwork } from "./wallet-chain";
import { serverWalletRpc as rpc, verifiedServerGenesis as verifiedGenesis } from "./server-wallet-chain";
import { localPositionConfig, readPositionOracles, readPositionSigners } from "./local-position-config";
import { settlementRegistry } from "./settlement-registry";
import { observePositionMark } from "./position-settlement";
import { hasThesisPlaceholder, thesisExitCommitment, thesisLimit, thesisTokenId } from "./position-thesis";
import { thesisRegistry } from "./thesis-registry";
import { verifyPositionVault } from "./position-vault";
import { copySize } from "./copy-fill";
import type { CopyLimits } from "./copy-fill";

export { localPositionConfig };

export class PositionQuoteError extends Error {}

export function localPositionRequest(value: unknown): PositionQuoteRequest | null {
  if (!value || typeof value !== "object") return null;
  const { venue, id, outcome, rulesVersion, trader, side, contracts, leverage, thesis, entryWatch, entryLimit, marginBudgetLamports } = value as Partial<PositionQuoteRequest>;
  if ((venue !== "Kalshi" && venue !== "Polymarket") || typeof id !== "string" || id.length > 160 || !id ||
      typeof outcome !== "string" || !outcome || outcome.length > 180 || typeof rulesVersion !== "string" || !/^[a-f0-9]{64}$/.test(rulesVersion) ||
      typeof trader !== "string" || !isAddress(trader) || (side !== "up" && side !== "down") ||
      typeof contracts !== "number" || !Number.isInteger(contracts) || contracts < 1 || contracts > 100_000) return null;
  if (thesis !== undefined && (typeof thesis !== "string" || !thesis.trim() || thesis.length > thesisLimit || hasThesisPlaceholder(thesis))) return null;
  if (entryWatch !== undefined && (!entryWatch || typeof entryWatch.token !== "string" || !/^[a-f0-9]{64}$/.test(entryWatch.token) ||
      typeof entryWatch.revision !== "string" || !/^[a-f0-9-]{36}$/.test(entryWatch.revision) ||
      !Number.isInteger(entryWatch.limit) || entryWatch.limit < 1 || entryWatch.limit >= 10_000)) return null;
  if (entryLimit !== undefined && (!Number.isInteger(entryLimit) || entryLimit < 1 || entryLimit >= 10_000)) return null;
  if (leverage !== undefined && (!validLeverage(leverage) || (isScenarioMarket({ venue, id }) && leverage !== 1))) return null;
  if (marginBudgetLamports !== undefined && (entryWatch || typeof marginBudgetLamports !== "string" ||
      !/^[1-9]\d{0,19}$/.test(marginBudgetLamports) || BigInt(marginBudgetLamports) > 0xffff_ffff_ffff_ffffn)) return null;
  return { venue, id, outcome, rulesVersion, trader, side, contracts, leverage, thesis: thesis?.trim(), entryWatch, entryLimit, marginBudgetLamports };
}

type CloseRequest = { vault: Address; genesis: string; terms: PositionTerms };

export function localCloseRequest(value: unknown): CloseRequest | null {
  if (!value || typeof value !== "object") return null;
  const { vault, genesis, terms } = value as Partial<CloseRequest>;
  if (typeof vault !== "string" || !isAddress(vault) || typeof genesis !== "string" || !isAddress(genesis) ||
      !terms || !localPositionRequest(terms)) return null;
  if (![terms.program, terms.maker, terms.protector, terms.oracle].every(address => typeof address === "string" && isAddress(address)) ||
      typeof terms.nonce !== "string" || !/^\d{1,20}$/.test(terms.nonce) || BigInt(terms.nonce) > 0xffff_ffff_ffff_ffffn ||
      !Number.isInteger(terms.entry) || terms.entry < 1 || terms.entry >= 10_000 || !Number.isSafeInteger(terms.expires) || terms.expires < 0 ||
      (terms.expires === PERP_POSITION && isScenarioMarket(terms))) return null;
  return { vault, genesis, terms };
}

export async function quoteLocalClose({ vault, genesis, terms }: CloseRequest, config: NonNullable<ReturnType<typeof localPositionConfig>>): Promise<CloseQuote> {
  if ((terms.program !== config.program && terms.program !== config.legacyProgram) || await verifiedGenesis() !== genesis) {
    throw new PositionQuoteError("This position belongs to a different Solana deployment.");
  }
  const { value } = await rpc.getAccountInfo(vault, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions());
  const position = value && await verifyPositionVault(terms, value).catch(() => null);
  if (position?.state !== "open") {
    throw new PositionQuoteError("This vault has no open position matching your trade.");
  }
  const [detail, oracles] = await Promise.all([
    readPositionMarket(terms.venue, terms.id), readPositionOracles(config.signers),
  ]);
  const oracle = oracles.find(({ address }) => address === position.oracle);
  if (!oracle) throw new PositionQuoteError("The position’s active oracle is unavailable.");
  const { context, value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions());
  const blockTime = await rpc.getBlockTime(context.slot).send(rpcOptions());
  if (blockTime === null) throw new PositionQuoteError("Solana has not reported its clock yet.");
  const now = Number(blockTime);
  const wall = Date.now();
  const sample = observePositionMark(terms, detail, now, wall);
  if (!sample || sample === "changed") throw new PositionQuoteError("Closing requires a fresh two-sided mark for the original market.");
  const reviewUntil = Math.min(sample.sourceTime + (QUOTE_WINDOW - 3) * 1000,
    terms.expires === PERP_POSITION ? Infinity : wall + (terms.expires - now - 2) * 1000);
  if (reviewUntil - wall < 4_000) throw new PositionQuoteError("The mark is too old or the position is approaching maturity.");
  const quote = { vault, genesis, mark: sample.mark, observed: sample.observed, reviewUntil,
    blockhash: lifetime.blockhash, lastValidBlockHeight: lifetime.lastValidBlockHeight.toString() };
  const transaction = await traderCloseTransaction({ ...terms, oracle: position.oracle }, quote);
  const message = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const { value: fee } = await rpc.getFeeForMessage(message, { commitment: "confirmed" }).send(rpcOptions());
  if (fee === null) throw new PositionQuoteError("The closing quote expired. Review a fresh mark.");
  const signed = await partiallySignTransaction([oracle.keyPair], transaction);
  return { ...quote, networkFee: fee.toString(), wire: getBase64EncodedWireTransaction(signed) };
}

export async function registerLocalTriggers({ vault, genesis, terms }: CloseRequest, config: NonNullable<ReturnType<typeof localPositionConfig>>) {
  if (!config.triggers || !config.settlementDb || terms.program !== config.program || await verifiedGenesis() !== genesis ||
      await positionAddress(terms) !== vault) throw new PositionQuoteError("TP/SL is unavailable for this position.");
  const [{ value }, oracles] = await Promise.all([
    rpc.getAccountInfo(vault, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions()),
    readPositionOracles(config.signers),
  ]);
  const position = value && await verifyPositionVault(terms, value).catch(() => null);
  if (position?.state !== "open" || !oracles.some(({ address }) => address === position.oracle)) {
    throw new PositionQuoteError("This vault has no open position the worker can watch.");
  }
  const registry = settlementRegistry(config.settlementDb);
  try { registry.ensure({ vault, genesis, terms }); }
  finally { registry.close(); }
}

export async function quoteLocalPosition({ thesis, entryWatch, entryLimit, marginBudgetLamports, ...request }: PositionQuoteRequest,
  config: NonNullable<ReturnType<typeof localPositionConfig>>, copy?: CopyLimits): Promise<PositionQuote> {
  const { program, signers, settlementDb } = config;
  const scenario = isScenarioMarket(request);
  const eventPerp = config.eventPerps && !scenario && (!copy || copy.expires === PERP_POSITION);
  if ((eventPerp && !settlementDb) || (copy?.expires === PERP_POSITION && !eventPerp)) {
    throw new PositionQuoteError("The event position service is unavailable.");
  }
  if (scenario && (!config.scenarios || !settlementDb || request.side !== "up")) {
    throw new PositionQuoteError("The funded scenario is available as a long on the configured test network.");
  }
  if (request.id === gtaScenario.id && thesis && thesis !== scenarioThesis) throw new PositionQuoteError("Review the scenario’s exact release condition.");
  if (entryWatch && (!scenario || !settlementDb)) throw new PositionQuoteError("The entry watch is unavailable.");
  if (thesis && (!config.thesisExits || !settlementDb)) throw new PositionQuoteError("Thesis exits are unavailable on this preview.");
  const [genesis, detail, [maker, protector, oracle], deployment, latest, rent, slot, exitRent] = await Promise.all([
    verifiedGenesis(), readPositionMarket(request.venue, request.id),
    readPositionSigners(signers, ["maker", "protector", "oracle"]),
    rpc.getAccountInfo(program, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send(rpcOptions()),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(POSITION_SIZE).send(rpcOptions()),
    rpc.getSlot({ commitment: "confirmed" }).send(rpcOptions()),
    thesis ? rpc.getMinimumBalanceForRentExemption(THESIS_EXIT_SIZE).send(rpcOptions()) : 0n,
  ]);
  if (!deployment.value?.executable) throw new PositionQuoteError("The Odds program is unavailable on " + walletNetwork + ".");
  if (!detail?.rules || detail.market.id !== request.id || detail.market.venue !== request.venue || detail.market.outcome !== request.outcome ||
      createHash("sha256").update(detail.rules).digest("hex") !== request.rulesVersion) {
    throw new PositionQuoteError("The outcome or venue rules changed. Refresh the market before reviewing again.");
  }
  if (detail.marketClosed) throw new PositionQuoteError("This market is closed for new positions.");
  const chainTime = await rpc.getBlockTime(slot).send(rpcOptions());
  if (chainTime === null) throw new PositionQuoteError("Solana has not reported its clock yet.");
  const wallTime = Date.now();
  if (copy) {
    request.contracts = copySize(detail.book, request.side, wallTime, copy);
    if (!request.contracts) throw new PositionQuoteError("The live book can’t fill one contract within your budget and entry limit.");
  }
  if (marginBudgetLamports !== undefined) {
    const affordable = sizeForMargin(detail.book, request.side, wallTime, BigInt(marginBudgetLamports), scenario, entryLimit, request.leverage);
    if (!affordable) throw new PositionQuoteError("No fill fits your margin budget at the current price. Refresh the quote or adjust your budget.");
    request.contracts = Math.min(request.contracts, affordable);
  }
  const depth = reviewDepth(detail.book, request.side, request.contracts, wallTime);
  if (!detail.book || depth.status !== "ready" || (scenario && (!detail.book.bids.length ||
      detail.book.bids[0].price >= detail.book.asks[0].price))) throw new PositionQuoteError("The venue must return fresh depth for this size.");
  const worstFill = Math.round(depth.limit * 10_000);
  if (entryLimit !== undefined && !satisfiesEntryLimit(request.side, worstFill, entryLimit)) {
    throw new PositionQuoteError("The live book moved beyond your entry limit. Your limit price is still set.");
  }
  const now = Number(chainTime);
  const bookTime = Math.min(wallTime, Date.parse(detail.book.fetchedAt), Date.parse(detail.book.publishedAt ?? detail.book.fetchedAt));
  const age = Math.ceil((wallTime - bookTime) / 1000);
  // Localnet may resume a ledger whose clock is behind the live reference venue.
  const observed = now - age;
  const remaining = detail.market.closeAt ? Math.floor((Date.parse(detail.market.closeAt) - wallTime) / 1000) : Infinity;
  const termSeconds = eventPerp ? PERP_POSITION : scenario && remaining >= 45 ? remaining + scenarioFallback
    : Math.min(15 * 60, remaining, copy ? copy.expires - now : Infinity);
  const expires = eventPerp ? PERP_POSITION : now + termSeconds;
  let reviewUntil = bookTime + (QUOTE_WINDOW - 2) * 1000;
  if (entryWatch && settlementDb) {
    const registry = entryRegistry(settlementDb);
    try {
      const watch = registry.read(entryWatch.token);
      if (!watch || watch.marketId !== request.id || (watch.rulesVersion !== null && watch.rulesVersion !== request.rulesVersion) ||
          watch.revision !== entryWatch.revision || watch.size !== request.contracts || watch.limit !== entryWatch.limit ||
          watch.status !== "ready" || !watch.checkedAt || wallTime - watch.checkedAt > 40_000 ||
          entryPrice(watch, detail.book, wallTime).status !== "ready") {
        throw new PositionQuoteError("The watched entry no longer meets its evidence, price or size conditions.");
      }
      reviewUntil = Math.min(reviewUntil, watch.until);
    } finally { registry.close(); }
  }
  if (age > QUOTE_WINDOW - 8 || remaining < 45 || (!eventPerp && termSeconds < 45) || (scenario && termSeconds > 370 * 86_400)) {
    throw new PositionQuoteError("The quote is too old or the market is about to close. Try another quote or market.");
  }
  if (new Set([request.trader, maker.address, protector.address, oracle.address]).size !== 4) {
    throw new PositionQuoteError("Odds needs four distinct position signers.");
  }
  const terms: PositionTerms = { ...request, program, maker: maker.address, protector: protector.address, oracle: oracle.address,
    nonce: randomBytes(8).readBigUInt64LE().toString(), entry: Math.round(depth.average * 10_000), observed, expires,
    blockhash: latest.value.blockhash, lastValidBlockHeight: latest.value.lastValidBlockHeight.toString() };
  if (terms.entry <= 0 || terms.entry >= 10_000) throw new PositionQuoteError("The position needs an entry between 0¢ and 100¢.");
  if (eventPerp) {
    const mark = referenceMark(detail.book, wallTime);
    if (mark === null || crossesLiquidation(terms, Math.round(mark * 10_000))) {
      throw new PositionQuoteError("The current book cannot quote a position inside its maintenance margin.");
    }
  }
  const thesisExit = thesis ? { thesis, token: randomBytes(32).toString("hex"), revision: randomUUID(), rent: exitRent.toString() } : undefined;
  const commitment = thesisExit && await thesisExitCommitment(await thesisTokenId(thesisExit.token), thesisExit.revision, thesisExit.thesis);
  const { vault, transaction } = await openingTransaction(terms, commitment);
  const message = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const [fee, balances] = await Promise.all([
    rpc.getFeeForMessage(message, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMultipleAccounts([request.trader, terms.maker, terms.protector], {
      commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 },
    }).send(rpcOptions()),
  ]);
  if (fee.value === null) throw new PositionQuoteError("The quote expired before the network could price its fee.");
  const amounts = positionCollateral(terms);
  const [traderBalance, makerBalance, protectionBalance] = balances.value.map((account) => account?.lamports ?? 0n);
  if (traderBalance < amounts.trader + rent + exitRent + fee.value) throw new PositionQuoteError("Add test SOL to cover your deposit, vault rent, and network fee.");
  if (makerBalance < amounts.maker || protectionBalance < amounts.protection) throw new PositionQuoteError("The maker or protection account needs test SOL.");
  const signed = await partiallySignTransaction([maker.keyPair, protector.keyPair, oracle.keyPair], transaction);
  if (config.settlementDb) {
    const registry = settlementRegistry(config.settlementDb);
    try { registry.add({ genesis, terms, vault }); }
    finally { registry.close(); }
  }
  if (thesisExit && settlementDb) {
    const registry = thesisRegistry(settlementDb);
    try {
      if (!registry.save(thesisExit.token, { genesis, terms, vault }, thesisExit.thesis, null, thesisExit.revision)) {
        throw new PositionQuoteError("Couldn’t register this thesis. Review a fresh quote.");
      }
    } finally { registry.close(); }
  }
  return { terms, vault, genesis, thesisExit, worstFill: scenario || copy || entryLimit !== undefined ? worstFill : undefined, rent: rent.toString(), networkFee: fee.value.toString(), reviewUntil, termSeconds,
    wire: getBase64EncodedWireTransaction(signed) };
}
