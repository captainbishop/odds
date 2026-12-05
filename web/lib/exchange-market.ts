
import { AccountRole, address, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, isAddress } from "@solana/kit";
import type { Address, Instruction } from "@solana/kit";
import { communitySource, resolutionWindow } from "./community-market.ts";

const system = address("11111111111111111111111111111111");
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const marketSeed = encoder.encode("exchange-market");
const holdingSeed = encoder.encode("exchange-owner");
export const exchangePar = 10_000n;
export const exchangeCapacity = 12;
const orderSize = 67;
const ordersOffset = 129;
const textOffset = ordersOffset + exchangeCapacity * orderSize;
const resolverSuffix = 67;
const u64Max = (1n << 64n) - 1n;
export const exchangeHoldingSize = 96;

const configured = process.env.NEXT_PUBLIC_ODDS_DEVNET_EXCHANGE_PROGRAM;
export const exchangeProgram = configured && configured !== system && isAddress(configured) ? configured : null;

export type ExchangeResult = 0 | 1 | 2 | 3;
export const exchangeResultLabels = ["Pending", "Yes", "No", "Void"] as const;
export type ExchangeResolvers = [Address, Address, Address];
export type ExchangeDraft = {
  question: string; rule: string; source: string; resolvers: ExchangeResolvers; closes: number;
};
export type ExchangeOrder = {
  id: string; owner: Address; yes: boolean; limit: number; remaining: string; filled: string; cash: string;
};
export type ExchangeMarket = ExchangeDraft & {
  address: Address; creator: Address; nonce: string; result: ExchangeResult; votes: [ExchangeResult, ExchangeResult, ExchangeResult]; nextOrder: string; locked: string;
  poolYes: string; poolNo: string; lpSupply: string; orders: ExchangeOrder[];
};
export type ExchangeHolding = { yes: string; no: string; lp: string };
export type ExchangeBookOrder = { kind: "order"; yes: boolean; limit: number; units: string; immediate: boolean };
export type ExchangeAction =
  | ExchangeBookOrder
  | { kind: "collect"; id: string; cancel: boolean }
  | { kind: "add"; sets: string; minShares: string }
  | { kind: "remove"; shares: string; minYes: string; minNo: string }
  | { kind: "buy"; yes: boolean; sets: string; minUnits: string }
  | { kind: "sell"; yes: boolean; sets: string; maxUnits: string }
  | { kind: "resolve"; result: Exclude<ExchangeResult, 0> }
  | { kind: "claim" }
  | { kind: "merge"; units: string };
export type ExchangeTradeDraft = Pick<ExchangeBookOrder, "yes" | "limit" | "units"> & { market: Address };

export function exchangeMarketUrl(market: Address) {
  return "/community-exchange?market=" + market;
}

export function exchangeReviewLink(market: Address, action: ExchangeBookOrder) {
  const query = new URLSearchParams({ side: action.yes ? "yes" : "no", price: String(action.limit), units: action.units });
  return exchangeMarketUrl(market) + "&review=" + (action.immediate ? "market" : "limit") + "&" + query;
}

export function exchangeMarketLink(prompt: string) {
  for (const token of prompt.match(/(?:https?:\/\/|\/community-exchange\?)[^\s<>"')]+/g) ?? []) {
    const url = URL.parse(token.replace(/[,.!;]+$/, ""), "https://tryodds.vercel.app");
    const market = url?.searchParams.get("market");
    if (url?.pathname === "/community-exchange" && market && isAddress(market)) return market;
  }
}

export function exchangeQuantity(value: string) {
  if (!/^[1-9]\d{0,19}$/.test(value)) return null;
  const result = BigInt(value);
  return result <= u64Max ? result : null;
}

export function exchangePrice(value: string) {
  if (!/^(?:\d{1,2}(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) return null;
  const ticks = Math.round(Number(value) * 100);
  return ticks > 0 && ticks < Number(exchangePar) ? ticks : null;
}

export function readExchangeReview(query: URLSearchParams): ExchangeBookOrder | undefined {
  const [review, side, price, units] = ["review", "side", "price", "units"].map(key => query.get(key));
  const limit = Number(price);
  if ((review !== "market" && review !== "limit") || (side !== "yes" && side !== "no") ||
      !Number.isInteger(limit) || limit < 1 || limit >= Number(exchangePar) ||
      !units || !exchangeQuantity(units) || BigInt(units) * BigInt(limit) > u64Max) return;
  return { kind: "order", yes: side === "yes", units, limit, immediate: review === "market" };
}

export async function exchangeMarketAddress(program: Address, creator: Address, nonce: bigint) {
  return (await getProgramDerivedAddress({ programAddress: program, seeds: [marketSeed, getAddressEncoder().encode(creator), fixed([nonce])] }))[0];
}

export async function exchangeHoldingAddress(program: Address, market: Address, owner: Address) {
  const encode = getAddressEncoder();
  return (await getProgramDerivedAddress({ programAddress: program, seeds: [holdingSeed, encode.encode(market), encode.encode(owner)] }))[0];
}

function fixed(values: bigint[]) {
  const bytes = new Uint8Array(values.length * 8);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => {
    if (value < 0n || value > u64Max) throw new Error("The amount is outside the supported range.");
    view.setBigUint64(index * 8, value, true);
  });
  return bytes;
}

function join(...pieces: Uint8Array[]) {
  return Uint8Array.from(pieces.flatMap(piece => [...piece]));
}

function sizedText(value: string) {
  const text = encoder.encode(value);
  const data = new Uint8Array(4 + text.byteLength);
  new DataView(data.buffer).setUint32(0, text.byteLength, true);
  data.set(text, 4);
  return data;
}

const writable = (address: Address) => ({ address, role: AccountRole.WRITABLE });
const readonly = (address: Address) => ({ address, role: AccountRole.READONLY });
const signer = (address: Address) => ({ address, role: AccountRole.WRITABLE_SIGNER });

function validResolvers(values: ExchangeResolvers, creator: Address) {
  return Array.isArray(values) && values.length === 3 && new Set(values).size === 3 &&
    values.every(wallet => typeof wallet === "string" && isAddress(wallet) && wallet !== creator && wallet !== system);
}

export function exchangeResolutionPhase(market: ExchangeMarket, now: number) {
  if (market.result !== 0 || now < market.closes) return "unavailable";
  return now < market.closes + resolutionWindow ? "voting" : "void";
}

export async function createExchangeInstruction(program: Address, actor: Address, draft: ExchangeDraft, now: number, nonce: bigint) {
  const valid = (value: string, min: number, max: number) => {
    const size = encoder.encode(value).byteLength;
    return value === value.trim() && size >= min && size <= max && !/\p{Cc}/u.test(value);
  };
  if (!valid(draft.question, 8, 120) || !valid(draft.rule, 16, 280)) throw new Error("Enter a market question and a clear Yes rule.");
  if (!valid(draft.source, 9, 160) || !communitySource(draft.source)) throw new Error("Enter a valid HTTPS resolution source.");
  if (!validResolvers(draft.resolvers, actor)) throw new Error("Enter three distinct Solana resolver wallets separate from your wallet.");
  if (!Number.isSafeInteger(draft.closes) || draft.closes <= now || draft.closes > now + 90 * 86_400) {
    throw new Error("Choose a close time within the next 90 days.");
  }
  const market = await exchangeMarketAddress(program, actor, nonce);
  const fields = join(...[draft.question, draft.rule, draft.source].map(sizedText));
  const instruction: Instruction = { programAddress: program, data: join(Uint8Array.of(0), fixed([nonce, BigInt(draft.closes)]), fields),
    accounts: [writable(market), signer(actor), ...draft.resolvers.map(readonly), readonly(system)] };
  return { market, instruction, rentSize: textOffset + fields.length + resolverSuffix };
}

const positive = (value: string) => {
  const parsed = exchangeQuantity(value);
  if (parsed === null) throw new Error("Enter a positive whole quantity.");
  return parsed;
};

export async function exchangeMarketInstruction(program: Address, market: ExchangeMarket, actor: Address, action: ExchangeAction, now: number): Promise<Instruction> {
  const accounts = [writable(market.address), signer(actor)];
  if (action.kind === "resolve") {
    const phase = exchangeResolutionPhase(market, now);
    if (phase === "unavailable") throw new Error("Resolution is unavailable now.");
    if (phase === "void" && action.result !== 3) throw new Error("The voting window ended. This market can only be marked void.");
    if (phase === "voting") {
      const member = market.resolvers.indexOf(actor);
      if (member === -1) throw new Error("Only a designated resolver can vote.");
      if (market.votes[member] !== 0) throw new Error("This wallet has already voted.");
    }
    return { programAddress: program, accounts, data: Uint8Array.of(7, action.result) };
  }
  if (["order", "add", "buy", "sell"].includes(action.kind)) {
    if (market.result !== 0 || now >= market.closes) throw new Error("Trading is closed for this market.");
    if (market.resolvers.includes(actor)) throw new Error("Resolver wallets cannot trade or add liquidity.");
  }
  const holding = await exchangeHoldingAddress(program, market.address, actor);
  let data: Uint8Array;
  switch (action.kind) {
    case "order": {
      const units = positive(action.units);
      if (!Number.isInteger(action.limit) || action.limit < 1 || action.limit >= Number(exchangePar) ||
          units * BigInt(action.limit) > u64Max) throw new Error("Enter an outcome price between 0.01% and 99.99%.");
      data = join(Uint8Array.of(1, Number(action.yes), action.limit & 255, action.limit >> 8),
        fixed([units]), Uint8Array.of(Number(action.immediate)));
      break;
    }
    case "collect":
      if (!market.orders.some(order => order.id === action.id && order.owner === actor)) throw new Error("This order is not in your wallet’s active orders.");
      data = join(Uint8Array.of(2), fixed([positive(action.id)]), Uint8Array.of(Number(action.cancel)));
      break;
    case "add":
      data = join(Uint8Array.of(3), fixed([positive(action.sets), positive(action.minShares)]));
      break;
    case "remove":
      data = join(Uint8Array.of(4), fixed([positive(action.shares), BigInt(action.minYes), BigInt(action.minNo)]));
      break;
    case "buy":
      data = join(Uint8Array.of(5, Number(action.yes)), fixed([positive(action.sets), positive(action.minUnits)]));
      break;
    case "sell":
      data = join(Uint8Array.of(6, Number(action.yes)), fixed([positive(action.sets), positive(action.maxUnits)]));
      break;
    case "claim":
      if (market.result === 0) throw new Error("This market has not resolved.");
      data = Uint8Array.of(8);
      break;
    case "merge":
      data = join(Uint8Array.of(9), fixed([positive(action.units)]));
      break;
  }
  return { programAddress: program, accounts: [...accounts, writable(holding), readonly(system)], data };
}

function opposingOrders(market: ExchangeMarket, yes: boolean, limit: number, actor?: Address) {
  return market.orders.filter(order => order.yes !== yes && order.owner !== actor &&
    BigInt(order.remaining) > 0n && Number(exchangePar) - order.limit <= limit)
    .sort((a, b) => b.limit - a.limit || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

export function exchangeOrderFill(market: ExchangeMarket, yes: boolean, limit: number, units: bigint, actor?: Address) {
  const orders = opposingOrders(market, yes, limit, actor);
  let filled = 0n, currentCost = 0n, worstPrice = 0;
  for (const order of orders) {
    const available = BigInt(order.remaining);
    const take = available < units - filled ? available : units - filled;
    worstPrice = Number(exchangePar) - order.limit;
    currentCost += take * BigInt(worstPrice);
    filled += take;
    if (filled >= units) break;
  }
  return { filled, currentCost, worstPrice };
}

export function exchangeBookDraft(market: ExchangeMarket, yes: boolean, size: bigint | null, budget?: bigint, priceCap?: number) {
  const limit = priceCap ?? Number(exchangePar) - 1;
  if (size !== null) {
    const fill = exchangeOrderFill(market, yes, limit, size);
    const bound = priceCap ?? fill.worstPrice;
    if (fill.filled !== size || bound < 1 || (budget !== undefined && size * BigInt(bound) > budget)) return null;
    return { market: market.address, yes, units: size.toString(), limit: bound } satisfies ExchangeTradeDraft;
  }
  if (budget === undefined || budget <= 0n) return null;
  let depth = 0n;
  let best: ExchangeTradeDraft | null = null;
  for (const order of opposingOrders(market, yes, limit)) {
    depth += BigInt(order.remaining);
    const bound = priceCap ?? Number(exchangePar) - order.limit;
    const affordable = budget / BigInt(bound);
    const units = depth < affordable ? depth : affordable;
    if (units > BigInt(best?.units ?? 0)) best = { market: market.address, yes, units: units.toString(), limit: bound };
  }
  return best;
}

export function exchangePoolQuote(market: ExchangeMarket, action: "buy" | "sell", yes: boolean, sets: bigint) {
  const selected = BigInt(yes ? market.poolYes : market.poolNo);
  const other = BigInt(yes ? market.poolNo : market.poolYes);
  if (selected < 1n || other < 1n || sets < 1n || (action === "sell" && sets >= other)) return null;
  const invariant = selected * other;
  const divisor = action === "buy" ? other + sets : other - sets;
  const remaining = (invariant + divisor - 1n) / divisor;
  return action === "buy" ? selected + sets - remaining : sets + remaining - selected;
}

export async function decodeExchangeMarket(program: Address, market: Address, bytes: Uint8Array): Promise<ExchangeMarket | null> {
  try {
    if (bytes.length < textOffset + 12 + resolverSuffix || bytes.length > textOffset + 12 + 560 + resolverSuffix ||
        decoder.decode(bytes.subarray(0, 8)) !== "ODDSEX01") return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u64 = (offset: number) => view.getBigUint64(offset, true);
    const key = getAddressDecoder();
    const resolver = key.decode(bytes.subarray(8, 40)), creator = key.decode(bytes.subarray(40, 72));
    const closes = Number(view.getBigInt64(72, true)), nonce = u64(80), result = bytes[88], nextOrder = u64(89);
    if (!Number.isSafeInteger(closes) || closes < 1 || result > 3 || nextOrder < 1n ||
        market !== await exchangeMarketAddress(program, creator, nonce)) return null;
    const orders: ExchangeOrder[] = [];
    for (let index = 0; index < exchangeCapacity; index++) {
      const start = ordersOffset + index * orderSize;
      const id = u64(start + 32);
      if (id === 0n) continue;
      const side = bytes[start + 40], limit = view.getUint16(start + 41, true);
      const remaining = u64(start + 43), filled = u64(start + 51), cash = u64(start + 59);
      if (id >= nextOrder || side > 1 || limit < 1 || limit >= Number(exchangePar) ||
          cash !== remaining * BigInt(limit) || orders.some(order => order.id === id.toString())) return null;
      orders.push({ id: id.toString(), owner: key.decode(bytes.subarray(start, start + 32)), yes: side === 1,
        limit, remaining: remaining.toString(), filled: filled.toString(), cash: cash.toString() });
    }
    const suffixOffset = bytes.length - resolverSuffix;
    let offset = textOffset;
    const fields = [120, 280, 160].map(max => {
      const size = view.getUint32(offset, true);
      offset += 4;
      if (size > max || offset + size > suffixOffset) throw new Error("Invalid market text.");
      const text = decoder.decode(bytes.subarray(offset, offset + size));
      offset += size;
      return text;
    });
    if (offset !== suffixOffset || !communitySource(fields[2])) return null;
    const resolvers: ExchangeResolvers = [resolver, key.decode(bytes.subarray(offset, offset + 32)),
      key.decode(bytes.subarray(offset + 32, offset + 64))];
    if (!validResolvers(resolvers, creator) || bytes.subarray(offset + 64).some(vote => vote > 3)) return null;
    const votes = [bytes[offset + 64], bytes[offset + 65], bytes[offset + 66]] as ExchangeMarket["votes"];
    return { address: market, resolvers, votes, creator, closes, nonce: nonce.toString(), result: result as ExchangeResult,
      nextOrder: nextOrder.toString(), locked: u64(97).toString(), poolYes: u64(105).toString(),
      poolNo: u64(113).toString(), lpSupply: u64(121).toString(), orders, question: fields[0], rule: fields[1], source: fields[2] };
  } catch {
    return null;
  }
}

export function decodeExchangeHolding(bytes: Uint8Array, market: Address, owner: Address): ExchangeHolding | null {
  try {
    const key = getAddressDecoder();
    if (bytes.length !== exchangeHoldingSize || decoder.decode(bytes.subarray(0, 8)) !== "ODDSOW01" ||
        key.decode(bytes.subarray(8, 40)) !== owner || key.decode(bytes.subarray(40, 72)) !== market) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { yes: view.getBigUint64(72, true).toString(), no: view.getBigUint64(80, true).toString(),
      lp: view.getBigUint64(88, true).toString() };
  } catch {
    return null;
  }
}
