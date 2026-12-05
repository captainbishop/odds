import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getBase64Decoder, getPublicKeyFromAddress, getSignatureFromTransaction, getTransactionDecoder,
  isAddress, isBlockhash, verifySignature } from "@solana/kit";
import type { Address, Base64EncodedWireTransaction } from "@solana/kit";
import type { localPositionConfig } from "./local-position-config";
import { readPositionSigners } from "./local-position-config";
import { localPositionRequest, PositionQuoteError } from "./position-server";
import { PERP_POSITION, POSITION_SIZE } from "./position-protocol";
import type { PositionRequest } from "./position-protocol";
import { LIMIT_DURATION, LIMIT_POSITION_TERM, RESTING_LIMIT_SIZE, limitPlacement, maxLimitMargin } from "./resting-limit";
import type { LimitReview, LimitTerms } from "./resting-limit";
import { restingLimitRegistry } from "./resting-limit-registry";
import { isScenarioMarket } from "./scenario";
import { readPositionMarket } from "./scenario-market";
import { serverWalletRpc as rpc, verifiedServerGenesis as verifiedGenesis } from "./server-wallet-chain";
import { rpcOptions } from "./wallet-chain";

type Config = NonNullable<ReturnType<typeof localPositionConfig>> & { settlementDb: string };
const commitment = "confirmed" as const;
const localReviewKey = randomBytes(32);
const reviewWindow = 120;

function inputs(body: unknown): PositionRequest | null {
  const draft = localPositionRequest(body);
  if (!draft || draft.thesis || draft.entryWatch || isScenarioMarket(draft) ||
      (draft.leverage !== undefined && draft.leverage !== 2)) return null;
  const { venue, id, outcome, rulesVersion, trader, side, contracts } = draft;
  return { venue, id, outcome, rulesVersion, trader, side, contracts };
}

function validLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 10_000;
}

function validUint64(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= 0xffff_ffff_ffff_ffffn;
}

function address(value: unknown): value is Address {
  return typeof value === "string" && isAddress(value);
}

function readTerms(value: unknown): LimitTerms | null {
  const draft = inputs(value);
  if (!draft) return null;
  const { program, maker, protector, oracle, nonce, limit, expires, positionTerm, blockhash, lastValidBlockHeight } = value as Partial<LimitTerms>;
  if (!address(program) || !address(maker) || !address(protector) || !address(oracle) ||
      new Set([draft.trader, maker, protector, oracle]).size !== 4 || !validUint64(nonce) || !validLimit(limit) ||
      typeof expires !== "number" || !Number.isSafeInteger(expires) || expires <= 0 ||
      (positionTerm !== LIMIT_POSITION_TERM && positionTerm !== PERP_POSITION) ||
      typeof blockhash !== "string" || !isBlockhash(blockhash) || !validUint64(lastValidBlockHeight)) return null;
  return { ...draft, program, maker, protector, oracle, nonce, limit, expires, positionTerm, blockhash, lastValidBlockHeight };
}

function authorize(genesis: string, terms: LimitTerms, deadline: number) {
  const mac = createHmac("sha256", process.env.ODDS_POSITION_SERVER_TOKEN ?? localReviewKey)
    .update(JSON.stringify(["odds-limit-placement-v1", genesis, terms, deadline])).digest("hex");
  return deadline + "." + mac;
}

function equal(left: string, right: string) {
  return left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function prepareRestingLimit(body: Record<string, unknown>, config: Config): Promise<LimitReview> {
  const draft = inputs(body);
  if (!draft || !validLimit(body.entryLimit)) throw new PositionQuoteError("Choose a market, size and limit price.");
  const [genesis, detail, [maker, protector, oracle], latest, orderRent, vaultRent, balance, deployment] = await Promise.all([
    verifiedGenesis(),
    readPositionMarket(draft.venue, draft.id),
    readPositionSigners(config.signers, ["maker", "protector", "oracle"]),
    rpc.getLatestBlockhash({ commitment }).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(RESTING_LIMIT_SIZE).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(POSITION_SIZE).send(rpcOptions()),
    rpc.getBalance(draft.trader, { commitment }).send(rpcOptions()),
    rpc.getAccountInfo(config.program, { commitment, encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send(rpcOptions()),
  ]);
  if (!deployment.value?.executable) throw new PositionQuoteError("The Odds program is unavailable.");
  if (!detail?.rules || detail.market.venue !== draft.venue || detail.market.id !== draft.id ||
      detail.market.outcome !== draft.outcome || digest(detail.rules) !== draft.rulesVersion) {
    throw new PositionQuoteError("The outcome or venue rules changed. Refresh the market before reviewing again.");
  }
  if (detail.marketClosed) throw new PositionQuoteError("This market is closed for new positions.");
  if (new Set([draft.trader, maker.address, protector.address, oracle.address]).size !== 4) {
    throw new PositionQuoteError("Odds needs four distinct position signers.");
  }
  const blockTime = await rpc.getBlockTime(latest.context.slot).send(rpcOptions());
  if (blockTime === null) throw new PositionQuoteError("Solana has not reported its clock yet.");
  const wallTime = Math.floor(Date.now() / 1000);
  const remaining = detail.market.closeAt ? Math.floor(Date.parse(detail.market.closeAt) / 1000) - wallTime - 45 : LIMIT_DURATION;
  if (!Number.isSafeInteger(remaining) || remaining < 90) throw new PositionQuoteError("The market is too close to its trading deadline.");
  const terms: LimitTerms = { ...draft, program: config.program, maker: maker.address, protector: protector.address, oracle: oracle.address,
    nonce: randomBytes(8).readBigUInt64LE().toString(), limit: body.entryLimit, expires: Number(blockTime) + Math.min(LIMIT_DURATION, remaining),
    positionTerm: config.eventPerps ? PERP_POSITION : LIMIT_POSITION_TERM,
    blockhash: latest.value.blockhash, lastValidBlockHeight: latest.value.lastValidBlockHeight.toString() };
  const { order, vault, transaction } = await limitPlacement(terms);
  const message = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const { value: networkFee } = await rpc.getFeeForMessage(message, { commitment }).send(rpcOptions());
  if (networkFee === null) throw new PositionQuoteError("The network fee is unavailable. Review a fresh order.");
  if (balance.value < maxLimitMargin(terms) + orderRent + vaultRent + networkFee) {
    throw new PositionQuoteError("Add test SOL to cover the order deposit, account rent and network fee.");
  }
  return { terms, order, vault, genesis, networkFee: networkFee.toString(), orderRent: orderRent.toString(),
    vaultRent: vaultRent.toString(), authorization: authorize(genesis, terms, wallTime + reviewWindow) };
}

function authorizationDeadline(token: unknown) {
  if (typeof token !== "string" || !/^\d{10}\.[0-9a-f]{64}$/.test(token)) throw new PositionQuoteError("Review a fresh limit order.");
  return Number(token.slice(0, 10));
}

export async function submitRestingLimit(body: Record<string, unknown>, config: Config) {
  const terms = readTerms(body.terms);
  const { wire, authorization } = body;
  const deadline = authorizationDeadline(authorization);
  if (!terms || terms.program !== config.program || typeof wire !== "string" || wire.length > 1_644 || !/^[A-Za-z0-9+/]+=*$/.test(wire) ||
      typeof authorization !== "string") throw new PositionQuoteError("Submit a signed limit order.");
  const genesis = await verifiedGenesis();
  const { order, vault, transaction: expected } = await limitPlacement(terms);
  const authorizationHash = digest(authorization);
  const registry = restingLimitRegistry(config.settlementDb);
  try {
    let signed;
    try { signed = getTransactionDecoder().decode(Buffer.from(wire, "base64")); }
    catch { throw new PositionQuoteError("The signed order could not be decoded."); }
    const signatureBytes = signed.signatures[terms.trader];
    if (!Buffer.from(expected.messageBytes).equals(Buffer.from(signed.messageBytes)) || !signatureBytes ||
        !await verifySignature(await getPublicKeyFromAddress(terms.trader), signatureBytes, signed.messageBytes)) {
      throw new PositionQuoteError("The signed order differs from the reviewed terms.");
    }
    const signature = getSignatureFromTransaction(signed);
    const existing = registry.find(order);
    if (existing && existing.genesis === genesis && existing.placement.signature === signature &&
        existing.placement.wire === wire && equal(existing.authorizationHash, authorizationHash)) return { order, signature };
    if (existing || deadline <= Math.floor(Date.now() / 1000) || !equal(authorization, authorize(genesis, terms, deadline))) {
      throw new PositionQuoteError("Review a fresh limit order before signing.");
    }
    if (await rpc.getBlockHeight({ commitment }).send(rpcOptions()) >= BigInt(terms.lastValidBlockHeight)) {
      throw new PositionQuoteError("The order review expired. Review a fresh order.");
    }
    registry.add({ order, vault, terms, genesis, authorizationHash, placement: { signature, wire: wire as Base64EncodedWireTransaction } });
    const registered = registry.find(order);
    if (!registered || registered.placement.signature !== signature || !equal(registered.authorizationHash, authorizationHash)) {
      throw new PositionQuoteError("This order has already been submitted.");
    }
    return { order, signature };
  } finally { registry.close(); }
}

export function readLimitStatus(body: Record<string, unknown>, config: Config) {
  const { order, authorization } = body;
  if (!address(order) || typeof authorization !== "string" || authorization.length !== 75) return null;
  const registry = restingLimitRegistry(config.settlementDb);
  try {
    const record = registry.find(order);
    if (!record || record.terms.program !== config.program || !equal(digest(authorization), record.authorizationHash)) return null;
    return record.status;
  } finally { registry.close(); }
}
