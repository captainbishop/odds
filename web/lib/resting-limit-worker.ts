import { createHash } from "node:crypto";
import { appendTransactionMessageInstruction, assertIsFullySignedTransaction, compileTransaction, createTransactionMessage,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, partiallySignTransaction, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash } from "@solana/kit";
import type { Address, Base64EncodedWireTransaction, KeyPairSigner, Signature } from "@solana/kit";
import { crossesLiquidation, PERP_POSITION, QUOTE_WINDOW } from "./position-protocol.ts";
import type { PositionTerms } from "./position-protocol.ts";
import { verifyPositionVault } from "./position-vault.ts";
import { fillLimitInstruction, releaseLimitInstruction, verifyRestingLimit } from "./resting-limit.ts";
import type { LimitFill, LimitTerms } from "./resting-limit.ts";
import type { RestingLimitRegistry } from "./resting-limit-registry.ts";
import { referenceMark, reviewDepth, satisfiesEntryLimit } from "./review.ts";
import { readPositionMarket } from "./scenario-market.ts";
import { readServerSignatureStatuses, serverBroadcastTransfer as broadcast, serverWalletRpc as rpc, verifiedServerGenesis as verifyGenesis } from "./server-wallet-chain.ts";
import type { SettlementRegistry } from "./settlement-registry.ts";
import type { MarketDetail } from "./types.ts";
import { rpcOptions } from "./wallet-chain.ts";

const commitment = "confirmed" as const;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const referenceAge = QUOTE_WINDOW - 8;

export function eligibleLimitQuote(terms: LimitTerms, placed: number, detail: MarketDetail | null, chainTime: number, wallTime: number) {
  if (!detail?.book || detail.marketClosed || detail.market.id !== terms.id || detail.market.venue !== terms.venue ||
      detail.market.outcome !== terms.outcome || digest(detail.rules) !== terms.rulesVersion || chainTime >= terms.expires) return null;
  const mark = referenceMark(detail.book, wallTime);
  if (mark === null) return null;
  const { book } = detail;
  const sourceTime = Math.min(Date.parse(book.fetchedAt), Date.parse(book.publishedAt ?? book.fetchedAt));
  const sourceAge = Math.ceil((wallTime - sourceTime) / 1000);
  const observed = chainTime - sourceAge;
  if (!Number.isFinite(sourceTime) || sourceTime > wallTime || sourceAge > referenceAge || observed <= placed) return null;
  const depth = reviewDepth(book, terms.side, terms.contracts, wallTime);
  if (depth.status !== "ready") return null;
  // A fractional venue tick must never round through the signed price limit.
  const worstTicks = Number((depth.limit * 10_000).toFixed(8));
  const worstFill = terms.side === "up" ? Math.ceil(worstTicks) : Math.floor(worstTicks);
  const entry = Math.round(depth.average * 10_000);
  if (!satisfiesEntryLimit(terms.side, worstFill, terms.limit) || !satisfiesEntryLimit(terms.side, entry, terms.limit)) return null;
  const perp = terms.positionTerm === PERP_POSITION;
  if (perp && crossesLiquidation({ ...terms, entry, leverage: 2 }, Math.round(mark * 10_000))) return null;
  const remaining = detail.market.closeAt ? Math.floor((Date.parse(detail.market.closeAt) - wallTime) / 1000) : Infinity;
  const term = Math.min(terms.positionTerm, remaining);
  if (remaining < 55 || !Number.isSafeInteger(term) || (!perp && term < 55)) return null;
  const positionExpires = perp ? PERP_POSITION : chainTime + term;
  const quoteDigest = digest(JSON.stringify(["odds-limit-book-v1", terms.venue, terms.id, terms.outcome, terms.rulesVersion, terms.side,
    terms.contracts, book.fetchedAt, book.publishedAt, book.bids.map(({ price, size }) => [price, size]),
    book.asks.map(({ price, size }) => [price, size]), entry, worstFill, observed, positionExpires]));
  return { entry, worstFill, observed, quoteDigest, positionExpires };
}

type LatestBlock = Awaited<ReturnType<ReturnType<typeof rpc.getLatestBlockhash>["send"]>>;
type Signed = { wire: Base64EncodedWireTransaction; signature: Signature; lastValidBlockHeight: string };
type LimitLog = (event: { status: string; order: Address; signature?: Signature }) => void;
type Signers = readonly [maker: KeyPairSigner, protector: KeyPairSigner, oracle: KeyPairSigner];

async function sign(instruction: ReturnType<typeof fillLimitInstruction>, lifetime: LatestBlock["value"], payer: KeyPairSigner,
  signers: readonly KeyPairSigner[]): Promise<Signed> {
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(lifetime,
    setTransactionMessageFeePayer(payer.address, createTransactionMessage({ version: 0 }))));
  const transaction = await partiallySignTransaction(signers.map(signer => signer.keyPair), compileTransaction(message));
  assertIsFullySignedTransaction(transaction);
  return { signature: getSignatureFromTransaction(transaction), wire: getBase64EncodedWireTransaction(transaction),
    lastValidBlockHeight: lifetime.lastValidBlockHeight.toString() };
}

async function chainTime(slot: bigint) {
  const time = await rpc.getBlockTime(slot).send(rpcOptions());
  if (time === null) throw new Error("Solana clock unavailable.");
  return Number(time);
}

export async function runRestingLimits(registry: RestingLimitRegistry, settlements: SettlementRegistry, program: Address,
  signers: Signers, log: LimitLog) {
  const genesis = await verifyGenesis();
  const jobs = registry.watch(genesis).filter(job => job.terms.program === program);
  if (!jobs.length) return;
  const [maker, protector, oracle] = signers;
  const signatures = jobs.flatMap(({ placement, attempt }) => [placement.signature, ...(attempt ? [attempt.signature] : [])]);
  const addresses = jobs.flatMap(({ order, vault }) => [order, vault]);
  const [{ context, value: accounts }, statuses, latest] = await Promise.all([
    rpc.getMultipleAccounts(addresses, { commitment, encoding: "base64" }).send(rpcOptions()),
    readServerSignatureStatuses(signatures),
    rpc.getLatestBlockhash({ commitment }).send(rpcOptions()),
  ]);
  const now = await chainTime(context.slot);
  const tracked = new Map(signatures.map((signature, index) => [signature, statuses[index]]));
  const markets = new Map<string, ReturnType<typeof readPositionMarket>>();
  function marketFor({ venue, id }: LimitTerms) {
    const key = JSON.stringify([venue, id]);
    const cached = markets.get(key);
    if (cached) return cached;
    const reading = readPositionMarket(venue, id).catch(() => null);
    markets.set(key, reading);
    return reading;
  }
  let finalHeight: ReturnType<ReturnType<typeof rpc.getBlockHeight>["send"]> | undefined;
  let finalTime: Promise<number> | undefined;
  const expired = async (height: string) => (await (finalHeight ??= rpc.getBlockHeight({ commitment: "finalized" }).send(rpcOptions()))) > BigInt(height);
  const expireAt = (seconds: number) => (finalTime ??= rpc.getSlot({ commitment: "finalized" }).send(rpcOptions()).then(chainTime))
    .then(time => time > seconds);

  await Promise.all(jobs.map(async (job, index) => {
    const { order, vault, terms, placement, attempt } = job;
    const placedStatus = tracked.get(placement.signature);
    const attemptStatus = attempt && tracked.get(attempt.signature);
    const limitAccount = accounts[index * 2];
    const vaultAccount = accounts[index * 2 + 1];
    try {
      if (attempt?.kind === "fill" && attemptStatus?.confirmationStatus === "finalized" && !attemptStatus.err) {
        if (!vaultAccount || context.slot < attemptStatus.slot) return;
        const verified = await verifyPositionVault(attempt.fill.terms, vaultAccount);
        if (verified.state === "open") settlements.ensure({ vault, genesis, terms: attempt.fill.terms });
        registry.finish(order, { state: "filled", fill: attempt.fill });
        log({ status: "filled", order, signature: attempt.signature });
        return;
      }

      const record = await verifyRestingLimit(terms, limitAccount);
      if (!record) {
        if (placedStatus?.confirmationStatus === "finalized" && !placedStatus.err) {
          if (vaultAccount?.owner === program || context.slot < placedStatus.slot) return;
          const final = await rpc.getMultipleAccounts([order, vault], { commitment: "finalized", minContextSlot: placedStatus.slot,
            encoding: "base64" }).send(rpcOptions());
          if (!await verifyRestingLimit(terms, final.value[0]) && final.value[1]?.owner !== program) {
            registry.finish(order, { state: "released" });
            log({ status: "released", order, signature: attempt?.kind === "refund" && attemptStatus?.confirmationStatus === "finalized"
              && !attemptStatus.err ? attempt.signature : undefined });
          }
        } else if ((placedStatus?.confirmationStatus === "finalized" && placedStatus.err) ||
            (!placedStatus && await expired(terms.lastValidBlockHeight))) {
          registry.finish(order, { state: "failed" });
          log({ status: "placement-failed", order, signature: placement.signature });
        } else if (!placedStatus && now < terms.expires && latest.value.lastValidBlockHeight >= BigInt(terms.lastValidBlockHeight)) {
          await broadcast(placement.wire, placement.signature);
        }
        return;
      }
      // Wait for the authorized deposit to be final before committing service funds.
      if (placedStatus?.confirmationStatus !== "finalized" || placedStatus.err) return;
      registry.markResting(order);
      if (attempt) {
        if ((attemptStatus?.confirmationStatus === "finalized" && attemptStatus.err) || (!attemptStatus &&
            (await expired(attempt.lastValidBlockHeight) || (attempt.kind === "fill" && await expireAt(attempt.fill.terms.observed + QUOTE_WINDOW))))) {
          registry.clear(order, attempt);
        } else if (!attemptStatus && attempt.kind === "refund") {
          await broadcast(attempt.wire, attempt.signature);
        } else if (!attemptStatus && attempt.kind === "fill" && now <= attempt.fill.terms.observed + referenceAge &&
            now < terms.expires && (attempt.fill.terms.expires === PERP_POSITION || attempt.fill.terms.expires - now >= 55)) {
          const detail = await marketFor(terms);
          const current = await rpc.getSlot({ commitment }).send(rpcOptions()).then(chainTime);
          const quote = eligibleLimitQuote(terms, record.placed, detail, current, Date.now());
          if (quote?.entry === attempt.fill.terms.entry && quote.worstFill === attempt.fill.worstFill &&
              current <= attempt.fill.terms.observed + referenceAge &&
              (quote.positionExpires === PERP_POSITION ? attempt.fill.terms.expires === PERP_POSITION :
                attempt.fill.terms.expires <= quote.positionExpires && attempt.fill.terms.expires - current >= 55)) {
            await broadcast(attempt.wire, attempt.signature);
          }
        }
        return;
      }

      if (now >= terms.expires) {
        const refund = await sign(releaseLimitInstruction(terms, order, true), latest.value, oracle, [oracle]);
        if (registry.reserve(order, { ...refund, kind: "refund" })) await broadcast(refund.wire, refund.signature);
        return;
      }
      if (terms.maker !== maker.address || terms.protector !== protector.address || terms.oracle !== oracle.address) return;
      const detail = await marketFor(terms);
      const freshBlock = await rpc.getLatestBlockhash({ commitment }).send(rpcOptions());
      const current = await chainTime(freshBlock.context.slot);
      const quote = eligibleLimitQuote(terms, record.placed, detail, current, Date.now());
      if (!quote) return;
      const { entry, worstFill, quoteDigest, observed, positionExpires } = quote;
      const fillTx = await sign(fillLimitInstruction(terms, order, vault, quote), freshBlock.value, oracle, signers);
      const position: PositionTerms = { venue: terms.venue, id: terms.id, outcome: terms.outcome, rulesVersion: terms.rulesVersion,
        trader: terms.trader, side: terms.side, contracts: terms.contracts, program, maker: terms.maker, protector: terms.protector, oracle: terms.oracle,
        nonce: terms.nonce, entry, observed, expires: positionExpires, blockhash: freshBlock.value.blockhash,
        lastValidBlockHeight: fillTx.lastValidBlockHeight };
      const fill: LimitFill = { terms: position, worstFill, quoteDigest, signature: fillTx.signature };
      if (registry.reserve(order, { ...fillTx, kind: "fill", fill })) await broadcast(fillTx.wire, fillTx.signature);
    } catch {
      log({ status: "retrying", order });
    }
  }));
}
