import {
  AccountRole, appendTransactionMessageInstruction, blockhash, compileTransaction, createTransactionMessage,
  getAddressEncoder, getProgramDerivedAddress, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address, Instruction } from "@solana/kit";
import type { EntryWatchReference } from "./scenario.ts";
import { isScenarioMarket, scenarioOutcome } from "./scenario.ts";
import type { ScenarioResult, Venue } from "./types";
import type { ThesisExitTerms } from "./position-thesis";

export const SYSTEM = "11111111111111111111111111111111" as Address;
const SCALE = 10_000;
const CLOSE_FEE = 5_000n;
export const REFUND_DELAY = 60;
export const POSITION_SIZE = 246n;
export const ORACLE_ROTATION_SIZE = 40n;
export const ORACLE_ROTATION_WINDOW = 300;
export const ORACLE_ROTATION_OPCODE = 17;
export const TRIGGER_SIZE = 21n;
export const THESIS_EXIT_SIZE = 73n;
export const TRIGGER_OFF = SCALE + 1;
export const QUOTE_WINDOW = 30;
export const PERP_POSITION = 0;

export const leverageOptions = [1, 2, 3] as const;
export type PositionLeverage = typeof leverageOptions[number];
export const validLeverage = (value: unknown): value is PositionLeverage => leverageOptions.some(option => option === value);

export type PositionRequest = {
  venue: Venue; id: string; outcome: string; rulesVersion: string;
  trader: Address; side: "up" | "down"; contracts: number; leverage?: PositionLeverage;
};

export type PositionTerms = PositionRequest & {
  program: Address; maker: Address; protector: Address; oracle: Address;
  nonce: string; entry: number; observed: number; expires: number;
  blockhash: string; lastValidBlockHeight: string;
};

export type PositionQuoteRequest = PositionRequest & {
  thesis?: string; entryWatch?: EntryWatchReference; entryLimit?: number; marginBudgetLamports?: string;
};

export type PositionQuote = {
  terms: PositionTerms; vault: Address; genesis: string; rent: string; networkFee: string; wire: string;
  reviewUntil: number; termSeconds: number; worstFill?: number; thesisExit?: ThesisExitTerms;
};
export type CloseQuote = {
  vault: Address; genesis: string; mark: number; observed: number; reviewUntil: number;
  blockhash: string; lastValidBlockHeight: string; networkFee: string; wire: string;
};

export type ThesisExitApproval = { state: "armed" | "revoked" | "fired"; armed: number; commitment: string; evidence: string };

export type TriggerLevels = { takeProfit: number | null; stopLoss: number | null };
export type TriggerKind = "takeProfit" | "stopLoss";
export type PositionTriggers = TriggerLevels & { revision: string; armed: number; fired: TriggerKind | null };

export function validTriggerLevels(side: PositionTerms["side"], { takeProfit, stopLoss }: TriggerLevels) {
  return [takeProfit, stopLoss].every((mark) => mark === null || (Number.isInteger(mark) && mark >= 0 && mark <= SCALE)) &&
    (takeProfit === null || stopLoss === null || (side === "up" ? takeProfit > stopLoss : takeProfit < stopLoss));
}

export function crossedTrigger(side: PositionTerms["side"], { takeProfit, stopLoss }: TriggerLevels, mark: number): TriggerKind | null {
  if (takeProfit !== null && (side === "up" ? mark >= takeProfit : mark <= takeProfit)) return "takeProfit";
  if (stopLoss !== null && (side === "up" ? mark <= stopLoss : mark >= stopLoss)) return "stopLoss";
  return null;
}

export function openingCollateral(entry: number, side: PositionRequest["side"], contracts: number, scenario = false, leverage: PositionLeverage = 2) {
  if (!Number.isInteger(entry) || entry <= 0 || entry >= SCALE || !Number.isInteger(contracts) || contracts < 1 || contracts > 100_000) {
    throw new Error("The position needs an entry inside 0–100¢ and 1 to 100,000 contracts.");
  }
  const adverseTicks = side === "up" ? entry : SCALE - entry;
  const maxLoss = BigInt(adverseTicks) * BigInt(contracts);
  if (!validLeverage(leverage)) throw new Error("Choose 1×, 2× or 3× leverage.");
  // Keep the original two-way split for previously signed 2× positions.
  const margin = scenario || leverage === 1 ? maxLoss : leverage === 2 ? maxLoss / 2n : (maxLoss + 2n) / 3n;
  return { trader: margin + CLOSE_FEE, protection: maxLoss - margin, maker: BigInt(SCALE - adverseTicks) * BigInt(contracts), closeFee: CLOSE_FEE };
}

type PriceTerms = Pick<PositionTerms, "entry" | "side" | "contracts" | "leverage"> & Partial<Pick<PositionTerms, "venue" | "id">>;

export function positionCollateral(terms: PriceTerms) {
  return openingCollateral(terms.entry, terms.side, terms.contracts, isScenarioMarket(terms), terms.leverage);
}

export function positionProtection(terms: PriceTerms) {
  const { entry, side, contracts } = terms;
  const { trader, closeFee, protection } = positionCollateral(terms);
  const priceMargin = trader - closeFee;
  const firstCoveredMove = Number(priceMargin / BigInt(contracts)) + 1;
  const adverseMark = side === "up" ? 0 : SCALE;
  const firstCoveredMark = side === "up" ? entry - firstCoveredMove : entry + firstCoveredMove;
  return { priceMargin, reserve: protection, firstCoveredMark, adverseMark };
}

export function positionLiquidation(terms: PriceTerms) {
  const { entry, side, contracts } = terms;
  const { priceMargin, reserve } = positionProtection(terms);
  if (!reserve) return null;
  const collateral = priceMargin + reserve;
  const maintenance = (collateral + 19n) / 20n;
  const firstBreach = (equity: bigint) => {
    if (equity < maintenance) return entry;
    const ticks = Number((equity - maintenance) / BigInt(contracts)) + 1;
    return side === "up" ? entry - ticks : entry + ticks;
  };
  return { maintenance, unprotectedMark: firstBreach(priceMargin), liquidationMark: firstBreach(collateral) };
}

export function crossesLiquidation(terms: PriceTerms, mark: number) {
  const risk = positionLiquidation(terms);
  return Number.isInteger(mark) && mark >= 0 && mark <= SCALE && !!risk &&
    (terms.side === "up" ? mark <= risk.liquidationMark : mark >= risk.liquidationMark);
}

export function positionPriceResult(terms: PriceTerms, mark: number) {
  const { entry, side, contracts } = terms;
  const { priceMargin } = positionProtection(terms);
  const pnl = BigInt(side === "up" ? mark - entry : entry - mark) * BigInt(contracts);
  return { pnl, reserveUsed: -pnl > priceMargin ? -pnl - priceMargin : 0n };
}

export function positionCloseAmounts(terms: PriceTerms, mark: number) {
  const { trader, closeFee } = positionCollateral(terms);
  const { pnl, reserveUsed } = positionPriceResult(terms, mark);
  return { pnl, reserveUsed, payout: trader - closeFee + pnl + reserveUsed };
}

export function positionPhase(expires: number, chainTime: number | null) {
  if (chainTime === null) return "unknown";
  if (expires === PERP_POSITION || chainTime < expires) return "active";
  return chainTime < expires + REFUND_DELAY ? "settling" : "refundable";
}

export async function marketDigest({ venue, id, outcome, rulesVersion }: PositionRequest) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([venue, id, outcome, rulesVersion]))));
}

async function positionVault({ program, trader }: Pick<PositionTerms, "program" | "trader">, nonce: Uint8Array) {
  const [vault] = await getProgramDerivedAddress({ programAddress: program,
    seeds: ["position", getAddressEncoder().encode(trader), nonce] });
  return vault;
}

function positionNonce(value: string) {
  const nonce = BigInt(value);
  if (nonce < 0n || nonce > 0xffff_ffff_ffff_ffffn) throw new Error("Invalid position nonce.");
  return nonce;
}

export async function positionAddress(terms: Pick<PositionTerms, "program" | "trader" | "nonce">) {
  const nonce = new Uint8Array(8);
  new DataView(nonce.buffer).setBigUint64(0, positionNonce(terms.nonce), true);
  return positionVault(terms, nonce);
}

export type OracleRotationTerms = Pick<PositionTerms, "program" | "trader" | "maker" | "protector" | "nonce">;

export async function rotatePositionOracleInstruction(terms: OracleRotationTerms, vault: Address, replacement: Address,
  revision: bigint, validAfter: number, validUntil: number): Promise<Instruction> {
  const signers = [terms.trader, terms.maker, terms.protector, replacement];
  if (vault !== await positionAddress(terms) || new Set(signers).size !== 4 || signers.includes(SYSTEM) || signers.includes(vault) ||
      revision < 0n || revision >= 0xffff_ffff_ffff_ffffn || !Number.isSafeInteger(validAfter) || !Number.isSafeInteger(validUntil) ||
      validAfter <= 0 || validUntil <= validAfter || validUntil - validAfter > ORACLE_ROTATION_WINDOW) {
    throw new Error("Invalid position oracle rotation.");
  }
  const data = new Uint8Array(25);
  const view = new DataView(data.buffer);
  view.setUint8(0, ORACLE_ROTATION_OPCODE);
  view.setBigUint64(1, revision, true);
  view.setBigInt64(9, BigInt(validAfter), true);
  view.setBigInt64(17, BigInt(validUntil), true);
  return { programAddress: terms.program, data, accounts: [
    { address: terms.trader, role: AccountRole.WRITABLE_SIGNER },
    { address: terms.maker, role: AccountRole.READONLY_SIGNER },
    { address: terms.protector, role: AccountRole.READONLY_SIGNER },
    { address: replacement, role: AccountRole.READONLY_SIGNER },
    { address: vault, role: AccountRole.WRITABLE },
    { address: SYSTEM, role: AccountRole.READONLY },
  ] };
}

export async function positionTriggerAddress(program: Address, vault: Address) {
  const [trigger] = await getProgramDerivedAddress({ programAddress: program, seeds: ["triggers", getAddressEncoder().encode(vault)] });
  return trigger;
}

export async function thesisExitAddress(program: Address, vault: Address) {
  const [approval] = await getProgramDerivedAddress({ programAddress: program, seeds: ["thesis-exit", getAddressEncoder().encode(vault)] });
  return approval;
}

function digestBytes(hex: string) {
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error("Invalid thesis commitment.");
  return Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16));
}

export async function setThesisExitInstruction(program: Address, trader: Address, vault: Address, commitment: string | null): Promise<Instruction> {
  const data = new Uint8Array(33);
  data[0] = 5;
  if (commitment !== null) data.set(digestBytes(commitment), 1);
  return { programAddress: program, data, accounts: [
    { address: trader, role: AccountRole.WRITABLE_SIGNER },
    { address: vault, role: AccountRole.READONLY },
    { address: await thesisExitAddress(program, vault), role: AccountRole.WRITABLE },
    { address: SYSTEM, role: AccountRole.READONLY },
  ] };
}

export function oracleThesisExitInstruction(terms: PositionTerms, vault: Address, mark: number, observed: number, commitment: string, evidence: string) {
  if (!Number.isInteger(mark) || mark < 0 || mark > SCALE || !Number.isSafeInteger(observed) || observed < 1) throw new Error("Invalid oracle close mark.");
  const data = new Uint8Array(75);
  const view = new DataView(data.buffer);
  data[0] = 6;
  view.setUint16(1, mark, true);
  view.setBigInt64(3, BigInt(observed), true);
  data.set(digestBytes(commitment), 11);
  data.set(digestBytes(evidence), 43);
  return resolutionInstruction(terms, vault, data, "thesis");
}

async function resolutionInstruction(terms: PositionTerms, vault: Address, data: Uint8Array, kind: "refund" | "maturity" | "early" | "trigger" | "thesis"): Promise<Instruction> {
  if (vault !== await positionAddress(terms)) throw new Error("The vault does not match the position.");
  const trigger = kind === "trigger" ? await positionTriggerAddress(terms.program, vault)
    : kind === "thesis" ? await thesisExitAddress(terms.program, vault) : null;
  return {
    programAddress: terms.program, data,
    accounts: [
      { address: terms.trader, role: kind === "early" ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE },
      { address: terms.maker, role: AccountRole.WRITABLE },
      { address: terms.protector, role: AccountRole.WRITABLE },
      { address: terms.oracle, role: kind === "refund" ? AccountRole.READONLY : AccountRole.READONLY_SIGNER },
      { address: vault, role: AccountRole.WRITABLE },
      ...(trigger ? [{ address: trigger, role: AccountRole.WRITABLE }] : []),
    ],
  };
}

export async function setTriggersInstruction(terms: PositionTerms, vault: Address, revision: string, levels: TriggerLevels): Promise<Instruction> {
  if (!validTriggerLevels(terms.side, levels)) throw new Error("Invalid TP/SL levels.");
  if (vault !== await positionAddress(terms)) throw new Error("The vault does not match the position.");
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint8(0, 3);
  view.setBigUint64(1, positionNonce(revision), true);
  view.setUint16(9, levels.takeProfit ?? TRIGGER_OFF, true);
  view.setUint16(11, levels.stopLoss ?? TRIGGER_OFF, true);
  const trigger = await positionTriggerAddress(terms.program, vault);
  return { programAddress: terms.program, data, accounts: [
    { address: terms.trader, role: AccountRole.WRITABLE_SIGNER },
    { address: vault, role: AccountRole.READONLY },
    { address: trigger, role: AccountRole.WRITABLE },
    { address: SYSTEM, role: AccountRole.READONLY },
  ] };
}

export function refundInstruction(terms: PositionTerms, vault: Address) {
  return resolutionInstruction(terms, vault, Uint8Array.of(2), "refund");
}

function closeInstruction(terms: PositionTerms, vault: Address, mark: number, observed: number, kind: "maturity" | "early" | "trigger", revision?: string) {
  if (!Number.isInteger(mark) || mark < 0 || mark > SCALE || !Number.isSafeInteger(observed) || observed < 1) {
    throw new Error("Invalid oracle close mark.");
  }
  const markOffset = revision === undefined ? 1 : 9;
  const data = new Uint8Array(markOffset + 10);
  const view = new DataView(data.buffer);
  view.setUint8(0, revision === undefined ? 1 : 4);
  if (revision !== undefined) view.setBigUint64(1, positionNonce(revision), true);
  view.setUint16(markOffset, mark, true);
  view.setBigInt64(markOffset + 2, BigInt(observed), true);
  return resolutionInstruction(terms, vault, data, kind);
}

export function oracleScenarioResolution(terms: PositionTerms, vault: Address, result: ScenarioResult, observed: number) {
  if (!isScenarioMarket(terms) || scenarioOutcome(...result) === null || !Number.isSafeInteger(observed) || observed < 1) {
    throw new Error("A final scenario result is required.");
  }
  const data = new Uint8Array(11);
  const view = new DataView(data.buffer);
  data[0] = 8;
  data.set(result, 1);
  view.setBigInt64(3, BigInt(observed), true);
  return resolutionInstruction(terms, vault, data, "maturity");
}

export function oracleCloseInstruction(terms: PositionTerms, vault: Address, mark: number, observed: number) {
  if (terms.expires === PERP_POSITION) throw new Error("This position has no timed close.");
  return closeInstruction(terms, vault, mark, observed, "maturity");
}

export type PerpExit = "liquidation" | "resolution" | "void";

export function oraclePerpExit(terms: PositionTerms, vault: Address, reason: PerpExit, mark: number, observed: number) {
  if (terms.expires !== PERP_POSITION || isScenarioMarket(terms) || !Number.isSafeInteger(observed) || observed < 1 ||
      !Number.isInteger(mark) || mark < 0 || mark > SCALE || (reason === "liquidation" && !crossesLiquidation(terms, mark)) ||
      (reason === "void" && mark !== terms.entry)) throw new Error("Invalid event position close.");
  const data = new Uint8Array(reason === "void" ? 9 : 11);
  data[0] = reason === "liquidation" ? 14 : reason === "resolution" ? 15 : 16;
  const view = new DataView(data.buffer);
  if (reason !== "void") view.setUint16(1, mark, true);
  view.setBigInt64(reason === "void" ? 1 : 3, BigInt(observed), true);
  return resolutionInstruction(terms, vault, data, "maturity");
}

export function oracleTriggerCloseInstruction(terms: PositionTerms, vault: Address, mark: number, observed: number, revision: string) {
  return closeInstruction(terms, vault, mark, observed, "trigger", revision);
}

export async function traderCloseTransaction(terms: PositionTerms, quote: Pick<CloseQuote, "vault" | "mark" | "observed" | "blockhash" | "lastValidBlockHeight">) {
  const instruction = await closeInstruction(terms, quote.vault, quote.mark, quote.observed, "early");
  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash({
    blockhash: blockhash(quote.blockhash), lastValidBlockHeight: BigInt(quote.lastValidBlockHeight),
  }, setTransactionMessageFeePayer(terms.trader, createTransactionMessage({ version: 0 }))));
  return compileTransaction(message);
}
export async function openingTransaction(terms: PositionTerms, commitment?: string) {
  const amounts = positionCollateral(terms);
  const data = new Uint8Array(84);
  const view = new DataView(data.buffer);
  if (isScenarioMarket(terms)) data[0] = 7;
  else if (terms.expires === PERP_POSITION) data[0] = 13;
  view.setBigUint64(1, positionNonce(terms.nonce), true);
  data.set(await marketDigest(terms), 9);
  view.setUint8(41, Number(terms.side === "down"));
  view.setUint16(42, terms.entry, true);
  view.setBigUint64(44, BigInt(terms.contracts), true);
  view.setBigUint64(52, amounts.trader, true);
  view.setBigUint64(60, amounts.closeFee, true);
  view.setBigInt64(68, BigInt(terms.observed), true);
  view.setBigInt64(76, BigInt(terms.expires), true);

  const vault = await positionVault(terms, data.subarray(1, 9));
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
  const reviewed = commitment ? appendTransactionMessageInstruction(
    await setThesisExitInstruction(terms.program, terms.trader, vault, commitment), message,
  ) : message;
  return { vault, transaction: compileTransaction(reviewed) };
}
