import {
  AccountRole, appendTransactionMessageInstruction, blockhash, compileTransaction, createTransactionMessage,
  getAddressEncoder, getBase64Encoder, getProgramDerivedAddress, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address, Instruction, Signature } from "@solana/kit";
import { marketDigest, openingCollateral, positionAddress, SYSTEM } from "./position-protocol.ts";
import type { PositionRequest, PositionTerms } from "./position-protocol.ts";

export const RESTING_LIMIT_SIZE = 207n;
export const LIMIT_DURATION = 3_600;
export const LIMIT_POSITION_TERM = 900;

export type LimitTerms = PositionRequest & Pick<PositionTerms,
  "program" | "maker" | "protector" | "oracle" | "nonce" | "expires" | "blockhash" | "lastValidBlockHeight"> & {
  limit: number;
  positionTerm: number;
};

export type LimitReview = {
  terms: LimitTerms; order: Address; vault: Address; genesis: string;
  networkFee: string; orderRent: string; vaultRent: string; authorization: string;
};

export type LimitFill = { terms: PositionTerms; signature: Signature; worstFill: number; quoteDigest: string };
export type LimitStatus = { state: "pending" | "resting" | "released" | "failed" } | { state: "filled"; fill: LimitFill };

type LimitQuote = { entry: number; worstFill: number; observed: number; quoteDigest: string; positionExpires: number };
type LimitAccount = { owner: string; data: readonly [string, string]; lamports: bigint };

export function maxLimitMargin(terms: Pick<LimitTerms, "side" | "limit" | "contracts">) {
  return openingCollateral(terms.limit, terms.side, terms.contracts).trader;
}

export function sizeForRestingLimit(side: PositionRequest["side"], limit: number, budget: bigint) {
  const fee = openingCollateral(limit, side, 1).closeFee;
  if (budget < fee) return 0;
  const adverse = BigInt(side === "up" ? limit : 10_000 - limit);
  const size = (2n * (budget - fee) + 1n) / adverse;
  return Number(size > 100_000n ? 100_000n : size);
}

export async function limitAddress({ program, trader, nonce }: Pick<LimitTerms, "program" | "trader" | "nonce">) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(nonce), true);
  const [order] = await getProgramDerivedAddress({ programAddress: program, seeds: ["limit", getAddressEncoder().encode(trader), bytes] });
  return order;
}

export const limitVaultAddress = positionAddress;

export async function limitPlacement(terms: LimitTerms) {
  const [order, vault] = await Promise.all([limitAddress(terms), limitVaultAddress(terms)]);
  const data = new Uint8Array(72);
  const view = new DataView(data.buffer);
  data[0] = 9;
  view.setBigUint64(1, BigInt(terms.nonce), true);
  data.set(await marketDigest(terms), 9);
  data[41] = Number(terms.side === "down");
  view.setUint16(42, terms.limit, true);
  view.setBigUint64(44, BigInt(terms.contracts), true);
  view.setBigUint64(52, openingCollateral(terms.limit, terms.side, terms.contracts).closeFee, true);
  view.setBigInt64(60, BigInt(terms.expires), true);
  view.setUint32(68, terms.positionTerm, true);
  const instruction: Instruction = { programAddress: terms.program, data, accounts: [
    { address: terms.trader, role: AccountRole.WRITABLE_SIGNER },
    { address: terms.maker, role: AccountRole.READONLY },
    { address: terms.protector, role: AccountRole.READONLY },
    { address: terms.oracle, role: AccountRole.READONLY },
    { address: order, role: AccountRole.WRITABLE },
    { address: vault, role: AccountRole.READONLY },
    { address: SYSTEM, role: AccountRole.READONLY },
  ] };
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash({
    blockhash: blockhash(terms.blockhash), lastValidBlockHeight: BigInt(terms.lastValidBlockHeight),
  }, setTransactionMessageFeePayer(terms.trader, createTransactionMessage({ version: 0 }))));
  return { order, vault, transaction: compileTransaction(message) };
}

export function fillLimitInstruction(terms: LimitTerms, order: Address, vault: Address, quote: LimitQuote): Instruction {
  const data = new Uint8Array(53);
  const view = new DataView(data.buffer);
  if (!/^[0-9a-f]{64}$/.test(quote.quoteDigest)) throw new Error("Invalid venue book commitment.");
  data[0] = 10;
  view.setUint16(1, quote.entry, true);
  view.setUint16(3, quote.worstFill, true);
  view.setBigInt64(5, BigInt(quote.observed), true);
  data.set(Uint8Array.from(quote.quoteDigest.match(/../g)!, pair => parseInt(pair, 16)), 13);
  view.setBigInt64(45, BigInt(quote.positionExpires), true);
  return { programAddress: terms.program, data, accounts: [
    { address: terms.trader, role: AccountRole.WRITABLE },
    { address: terms.maker, role: AccountRole.WRITABLE_SIGNER },
    { address: terms.protector, role: AccountRole.WRITABLE_SIGNER },
    { address: terms.oracle, role: AccountRole.READONLY_SIGNER },
    { address: order, role: AccountRole.WRITABLE },
    { address: vault, role: AccountRole.WRITABLE },
    { address: SYSTEM, role: AccountRole.READONLY },
  ] };
}

export function releaseLimitInstruction(terms: LimitTerms, order: Address, expired = false): Instruction {
  return { programAddress: terms.program, data: Uint8Array.of(expired ? 12 : 11), accounts: [
    { address: terms.trader, role: expired ? AccountRole.WRITABLE : AccountRole.WRITABLE_SIGNER },
    { address: order, role: AccountRole.WRITABLE },
  ] };
}

export async function verifyRestingLimit(terms: LimitTerms, account: LimitAccount | null) {
  if (!account) return null;
  const data = getBase64Encoder().encode(account.data[0]);
  if (account.owner === SYSTEM && data.length === 0) return null;
  if (account.owner !== terms.program || data.length !== Number(RESTING_LIMIT_SIZE)) throw new Error("Cannot verify the resting order account.");
  const match = (offset: number, bytes: ArrayLike<number>) => data.subarray(offset, offset + bytes.length).every((byte, i) => byte === bytes[i]);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const placed = Number(view.getBigInt64(199, true));
  const signers = [terms.trader, terms.maker, terms.protector, terms.oracle];
  if (signers.some((address, index) => !match(index * 32, getAddressEncoder().encode(address))) ||
      view.getBigUint64(128, true) !== BigInt(terms.nonce) || !match(136, await marketDigest(terms)) ||
      data[168] !== Number(terms.side === "down") || view.getUint16(169, true) !== terms.limit ||
      view.getBigUint64(171, true) !== BigInt(terms.contracts) ||
      view.getBigUint64(179, true) !== openingCollateral(terms.limit, terms.side, terms.contracts).closeFee ||
      view.getBigInt64(187, true) !== BigInt(terms.expires) || view.getUint32(195, true) !== terms.positionTerm ||
      !Number.isSafeInteger(placed) || placed <= 0 || placed >= terms.expires || account.lamports < maxLimitMargin(terms)) {
    throw new Error("The resting order does not match the signed terms.");
  }
  return { placed };
}
