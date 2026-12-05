
import {
  appendTransactionMessageInstruction, compileTransaction, createTransactionMessage, getBase64Decoder, getBase64Encoder,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import {
  createExchangeInstruction, decodeExchangeHolding, decodeExchangeMarket, exchangeCapacity, exchangeHoldingAddress,
  exchangeHoldingSize, exchangeMarketInstruction, exchangeOrderFill, exchangePar, exchangePoolQuote, exchangeProgram, exchangeResolutionPhase,
} from "./exchange-market.ts";
import type { ExchangeAction, ExchangeDraft, ExchangeHolding, ExchangeMarket } from "./exchange-market.ts";
import { rpcOptions, verifiedGenesis, walletRpc } from "./wallet-chain.ts";

type Rpc = typeof walletRpc;
export type ExchangeRequest = { draft: ExchangeDraft } | { market: Address; action: ExchangeAction };
type OutcomePair = { yes: bigint; no: bigint };

async function accountData(rpc: Rpc, key: Address, program: Address) {
  const { value } = await rpc.getAccountInfo(key, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions());
  if (!value) return null;
  if (value.owner !== program || value.executable) {
    if (value.owner === "11111111111111111111111111111111" && !value.executable && value.data[0] === "") return null;
    throw new Error("Unexpected Solana account owner.");
  }
  return new Uint8Array(getBase64Encoder().encode(value.data[0]));
}

export async function readExchangeMarket(market: Address, rpc = walletRpc, program = exchangeProgram) {
  if (!program) return null;
  const data = await accountData(rpc, market, program);
  return data ? decodeExchangeMarket(program, market, data) : null;
}

async function readHolding(program: Address, market: Address, owner: Address, rpc: Rpc): Promise<ExchangeHolding | null> {
  const key = await exchangeHoldingAddress(program, market, owner);
  const data = await accountData(rpc, key, program);
  if (!data) return null;
  const holding = decodeExchangeHolding(data, market, owner);
  if (!holding) throw new Error("This wallet’s outcome balance could not be verified.");
  return holding;
}

export async function readExchangeHolding(market: Address, owner: Address, rpc = walletRpc, program = exchangeProgram) {
  return program ? readHolding(program, market, owner, rpc) : null;
}

function boundAction(market: ExchangeMarket, owner: Address, action: ExchangeAction, holding: ExchangeHolding | null, now: number) {
  let deposit = 0n, receives = 0n, outcomeUnits = 0n, lpUnits = 0n;
  let outcomes: OutcomePair | undefined, fills: ReturnType<typeof exchangeOrderFill> | undefined;
  let bound = action;
  const yes = BigInt(holding?.yes ?? 0), no = BigInt(holding?.no ?? 0), lp = BigInt(holding?.lp ?? 0);
  const reserveYes = BigInt(market.poolYes), reserveNo = BigInt(market.poolNo), supply = BigInt(market.lpSupply);
  switch (action.kind) {
    case "order": {
      const units = BigInt(action.units);
      deposit = units * BigInt(action.limit);
      fills = exchangeOrderFill(market, action.yes, action.limit, units, owner);
      if (action.immediate && fills.filled !== units) throw new Error("The book no longer has enough liquidity at your price.");
      if (!action.immediate && fills.filled < units && market.orders.length >= exchangeCapacity) {
        throw new Error("The order book is full. A fully matched order can still go through.");
      }
      outcomeUnits = units;
      break;
    }
    case "collect": {
      const order = market.orders.find(item => item.id === action.id && item.owner === owner);
      if (!order) throw new Error("This order is no longer available.");
      outcomeUnits = BigInt(order.filled);
      if (action.cancel || now >= market.closes) receives = BigInt(order.cash);
      if (outcomeUnits === 0n && receives === 0n) throw new Error("There is nothing to collect from this order yet.");
      break;
    }
    case "buy":
    case "sell": {
      const sets = BigInt(action.sets);
      const units = exchangePoolQuote(market, action.kind, action.yes, sets);
      if (!units || units < 0n) throw new Error("The pool cannot fill this amount.");
      outcomeUnits = units;
      if (action.kind === "buy") {
        deposit = sets * exchangePar;
        bound = { ...action, minUnits: units.toString() };
      } else {
        if (units > (action.yes ? yes : no)) throw new Error("Your wallet does not have enough units for this sale.");
        receives = sets * exchangePar;
        bound = { ...action, maxUnits: units.toString() };
      }
      break;
    }
    case "add": {
      const sets = BigInt(action.sets);
      lpUnits = supply === 0n ? sets : sets * supply / (reserveYes > reserveNo ? reserveYes : reserveNo);
      if (lpUnits < 1n) throw new Error("Use a larger amount to receive liquidity shares.");
      deposit = sets * exchangePar;
      bound = { ...action, minShares: lpUnits.toString() };
      break;
    }
    case "remove": {
      const shares = BigInt(action.shares);
      if (shares > lp || supply === 0n) throw new Error("Your wallet does not have that many liquidity shares.");
      outcomes = { yes: shares * reserveYes / supply, no: shares * reserveNo / supply };
      if (outcomes.yes === 0n && outcomes.no === 0n) throw new Error("Use more liquidity shares to withdraw at least one outcome unit.");
      bound = { ...action, minYes: outcomes.yes.toString(), minNo: outcomes.no.toString() };
      lpUnits = shares;
      break;
    }
    case "claim":
      if (yes === 0n && no === 0n) throw new Error("There are no outcomes to redeem.");
      receives = (market.result === 1 ? yes * exchangePar : market.result === 2 ? no * exchangePar : (yes + no) * exchangePar / 2n);
      break;
    case "merge": {
      const units = BigInt(action.units);
      if (units > yes || units > no) throw new Error("You need the same quantity of Yes and No units.");
      receives = units * exchangePar;
      break;
    }
    case "resolve":
      break;
  }
  const resolution = action.kind === "resolve" ? exchangeResolutionPhase(market, now) : undefined;
  return { bound, deposit, receives, outcomeUnits, lpUnits, outcomes, fills, resolution };
}

export async function prepareExchange(owner: Address, request: ExchangeRequest) {
  const program = exchangeProgram;
  if (!program) throw new Error("Community order books are unavailable.");
  const [genesis, clock, latest, balance] = await Promise.all([
    verifiedGenesis(),
    walletRpc.getSlot({ commitment: "confirmed" }).send(rpcOptions()).then(slot => walletRpc.getBlockTime(slot).send(rpcOptions())),
    walletRpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
    walletRpc.getBalance(owner, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (clock === null) throw new Error("Solana time is temporarily unavailable.");
  const now = Number(clock);
  const creation = "draft" in request ? await createExchangeInstruction(program, owner, request.draft, now,
    new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0, true)) : null;
  const [market, holding] = "market" in request ? await Promise.all([
    readExchangeMarket(request.market), request.action.kind === "resolve" ? null : readHolding(program, request.market, owner, walletRpc),
  ]) : [null, null];
  if (!creation && !market) throw new Error("This market could not be verified.");
  const quote = market && "action" in request ? boundAction(market, owner, request.action, holding, now) : undefined;
  const instruction = creation?.instruction ?? (market && quote && await exchangeMarketInstruction(program, market, owner, quote.bound, now));
  if (!instruction) throw new Error("This action is unavailable.");
  const rentSize = creation?.rentSize ?? (holding || quote?.bound.kind === "resolve" ? 0 : exchangeHoldingSize);
  const rent = rentSize ? await walletRpc.getMinimumBalanceForRentExemption(BigInt(rentSize)).send(rpcOptions()) : 0n;
  const transaction = compileTransaction(appendTransactionMessageInstruction(instruction,
    setTransactionMessageLifetimeUsingBlockhash(latest.value, setTransactionMessageFeePayer(owner, createTransactionMessage({ version: 0 })))));
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof walletRpc.getFeeForMessage>[0];
  const fee = (await walletRpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions())).value;
  if (fee === null) throw new Error("Solana couldn’t quote the network fee.");
  const deposit = quote?.deposit ?? 0n;
  if (deposit + rent + fee > balance.value) throw new Error("This wallet needs more test SOL for the order and fees.");
  return { owner, genesis, transaction, market: creation?.market ?? market!.address, deposit, fee, rent, terms: null,
    quote, creation: "draft" in request ? request.draft : undefined,
    heading: market?.question ?? ("draft" in request ? request.draft.question : ""),
    lastValidBlockHeight: latest.value.lastValidBlockHeight };
}
