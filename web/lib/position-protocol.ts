import {
  AccountRole, appendTransactionMessageInstruction, blockhash, compileTransaction, createTransactionMessage,
  getAddressEncoder, getProgramDerivedAddress, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address, Instruction } from "@solana/kit";
import type { Venue } from "./types";

const SYSTEM = "11111111111111111111111111111111" as Address;
const SCALE = 10_000;
const CLOSE_FEE = 5_000n;
const REFUND_DELAY = 60;
export const POSITION_SIZE = 246n;
export const QUOTE_WINDOW = 30;

export type PositionRequest = {
  venue: Venue; id: string; outcome: string; rulesVersion: string;
  trader: Address; side: "up" | "down"; contracts: number;
};

export type PositionTerms = PositionRequest & {
  program: Address; maker: Address; protector: Address; oracle: Address;
  nonce: string; entry: number; observed: number; expires: number;
  blockhash: string; lastValidBlockHeight: string;
};

export type PositionQuote = {
  terms: PositionTerms; vault: Address; genesis: string; rent: string; networkFee: string; wire: string;
  reviewUntil: number; termSeconds: number;
};

export function openingCollateral(entry: number, side: PositionRequest["side"], contracts: number) {
  if (!Number.isInteger(entry) || entry <= 0 || entry >= SCALE || !Number.isInteger(contracts) || contracts < 1 || contracts > 100_000) {
    throw new Error("The position needs an entry inside 0–100¢ and 1 to 100,000 contracts.");
  }
  const adverseTicks = side === "up" ? entry : SCALE - entry;
  const maxLoss = BigInt(adverseTicks) * BigInt(contracts);
  const protection = (maxLoss + 1n) / 2n;
  return { trader: maxLoss - protection + CLOSE_FEE, protection, maker: BigInt(SCALE - adverseTicks) * BigInt(contracts), closeFee: CLOSE_FEE };
}

type PriceTerms = Pick<PositionTerms, "entry" | "side" | "contracts">;

export function positionProtection({ entry, side, contracts }: PriceTerms) {
  const { trader, closeFee, protection } = openingCollateral(entry, side, contracts);
  const priceMargin = trader - closeFee;
  const firstCoveredMove = Number(priceMargin / BigInt(contracts)) + 1;
  const adverseMark = side === "up" ? 0 : SCALE;
  const firstCoveredMark = side === "up" ? entry - firstCoveredMove : entry + firstCoveredMove;
  return { priceMargin, reserve: protection, firstCoveredMark, adverseMark };
}

export function positionPriceResult(terms: PriceTerms, mark: number) {
  const { entry, side, contracts } = terms;
  const { priceMargin } = positionProtection(terms);
  const pnl = BigInt(side === "up" ? mark - entry : entry - mark) * BigInt(contracts);
  return { pnl, reserveUsed: -pnl > priceMargin ? -pnl - priceMargin : 0n };
}

export function positionPhase(expires: number, chainTime: number | null) {
  if (chainTime === null) return "unknown";
  if (chainTime < expires) return "active";
  return chainTime < expires + REFUND_DELAY ? "settling" : "refundable";
}

export async function marketDigest({ venue, id, outcome, rulesVersion }: PositionRequest) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([venue, id, outcome, rulesVersion]))));
}

export async function openingTransaction(terms: PositionTerms) {
  const amounts = openingCollateral(terms.entry, terms.side, terms.contracts);
  const data = new Uint8Array(84);
  const view = new DataView(data.buffer);
  const nonce = BigInt(terms.nonce);
  if (nonce < 0n || nonce > 0xffff_ffff_ffff_ffffn) throw new Error("Invalid position nonce.");
  view.setBigUint64(1, nonce, true);
  data.set(await marketDigest(terms), 9);
  view.setUint8(41, Number(terms.side === "down"));
  view.setUint16(42, terms.entry, true);
  view.setBigUint64(44, BigInt(terms.contracts), true);
  view.setBigUint64(52, amounts.trader, true);
  view.setBigUint64(60, amounts.closeFee, true);
  view.setBigInt64(68, BigInt(terms.observed), true);
  view.setBigInt64(76, BigInt(terms.expires), true);

  const [vault] = await getProgramDerivedAddress({ programAddress: terms.program,
    seeds: ["position", getAddressEncoder().encode(terms.trader), data.subarray(1, 9)] });
  const instruction: Instruction = { programAddress: terms.program, data, accounts: [
    { address: terms.trader, role: AccountRole.WRITABLE_SIGNER },
    { address: terms.maker, role: AccountRole.WRITABLE_SIGNER },
    { address: terms.protector, role: AccountRole.WRITABLE_SIGNER },
    { address: terms.oracle, role: AccountRole.READONLY_SIGNER },
    { address: vault, role: AccountRole.WRITABLE },
    { address: SYSTEM, role: AccountRole.READONLY },
  ] };
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash({
    blockhash: blockhash(terms.blockhash), lastValidBlockHeight: BigInt(terms.lastValidBlockHeight),
  }, setTransactionMessageFeePayer(terms.trader, createTransactionMessage({ version: 0 }))));
  return { vault, transaction: compileTransaction(message) };
}
