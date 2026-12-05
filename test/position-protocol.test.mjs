import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import * as positionProtocol from "../web/lib/position-protocol.ts";
import { readPositionCosts, realizedPosition } from "../web/lib/position-accounting.ts";
import { limitAddress } from "../web/lib/resting-limit.ts";
import { DEVNET_GENESIS } from "../web/lib/wallet-chain.ts";

const { marketDigest, openingCollateral } = positionProtocol;

test("long and short deposits fund the adverse boundary and reserve the close fee", () => {
  assert.deepEqual(openingCollateral(4000, "up", 10), { trader: 25000n, protection: 20000n, maker: 60000n, closeFee: 5000n });
  assert.deepEqual(openingCollateral(4000, "down", 10), { trader: 35000n, protection: 30000n, maker: 40000n, closeFee: 5000n });
  assert.deepEqual(openingCollateral(1, "up", 1), { trader: 5000n, protection: 1n, maker: 9999n, closeFee: 5000n });
  assert.throws(() => openingCollateral(10000, "up", 10));
});

test("isolated leverage changes wallet margin and reserve while funding the same full exposure", () => {
  for (const [side, entry] of [["up", 6_000], ["down", 4_000]]) {
    for (const [leverage, margin, reserve] of [[1, 60_000n, 0n], [2, 30_000n, 30_000n], [3, 20_000n, 40_000n]]) {
      const terms = { side, entry, leverage, contracts: 10 };
      const amounts = positionProtocol.positionCollateral(terms);
      assert.equal(amounts.trader, margin + 5_000n);
      assert.equal(amounts.protection, reserve);
      assert.equal(amounts.trader + amounts.protection + amounts.maker, 105_000n);
      const close = positionProtocol.positionCloseAmounts(terms, side === "up" ? 0 : 10_000);
      assert.equal(close.payout, 0n);
      assert.equal(close.reserveUsed, reserve);
    }
  }
  assert.throws(() => openingCollateral(6_000, "up", 10, false, 4));
});

test("a vault market digest commits to the venue, identifier, outcome and rules", async () => {
  const market = { venue: "Kalshi", id: "KXFEDDECISION", outcome: "Yes", rulesVersion: "a".repeat(64) };
  const key = await marketDigest(market);
  assert.equal(key.length, 32);
  for (const change of [{ venue: "Polymarket" }, { id: "KXFEDDECISION-FEB" }, { outcome: "No" }, { rulesVersion: "b".repeat(64) }]) {
    assert.notDeepEqual(key, await marketDigest({ ...market, ...change }));
  }
});

test("Sacramento's reserve starts below the loss its own price margin can cover", () => {
  const position = { entry: 100, side: "up", contracts: 50 };
  assert.deepEqual(positionProtocol.positionProtection(position), {
    priceMargin: 2500n, reserve: 2500n, firstCoveredMark: 49, adverseMark: 0,
  });
  assert.deepEqual(positionProtocol.positionPriceResult(position, 50), { pnl: -2500n, reserveUsed: 0n });
  assert.deepEqual(positionProtocol.positionPriceResult(position, 49), { pnl: -2550n, reserveUsed: 50n });
  assert.deepEqual(positionProtocol.positionPriceResult(position, 0), { pnl: -5000n, reserveUsed: 2500n });
});

test("a short uses protection on rising prices and exact whole ticks", () => {
  const position = { entry: 4001, side: "down", contracts: 3 };
  assert.deepEqual(positionProtocol.positionProtection(position), {
    priceMargin: 8998n, reserve: 8999n, firstCoveredMark: 7001, adverseMark: 10000,
  });
  assert.deepEqual(positionProtocol.positionPriceResult(position, 4000), { pnl: 3n, reserveUsed: 0n });
  assert.deepEqual(positionProtocol.positionPriceResult(position, 7000), { pnl: -8997n, reserveUsed: 0n });
  assert.deepEqual(positionProtocol.positionPriceResult(position, 7001), { pnl: -9000n, reserveUsed: 2n });
  assert.deepEqual(positionProtocol.positionPriceResult(position, 10000), { pnl: -17997n, reserveUsed: 8999n });
});

test("only the chain clock can advance an open vault through settlement and refund", () => {
  const expires = 1796231766;
  assert.equal(positionProtocol.positionPhase(expires, null), "unknown");
  assert.equal(positionProtocol.positionPhase(expires, expires - 1), "active");
  assert.equal(positionProtocol.positionPhase(expires, expires), "settling");
  assert.equal(positionProtocol.positionPhase(expires, expires + 59), "settling");
  assert.equal(positionProtocol.positionPhase(expires, expires + 60), "refundable");
});

test("the funded reserve extends 3× maintenance headroom in both directions", () => {
  const { positionLiquidation, crossesLiquidation, positionPhase } = positionProtocol;
  const long = { entry: 6000, side: "up", contracts: 10, leverage: 3 };
  const short = { entry: 4000, side: "down", contracts: 10, leverage: 3 };
  assert.deepEqual(positionLiquidation(long), { maintenance: 3000n, unprotectedMark: 4299, liquidationMark: 299 });
  assert.deepEqual(positionLiquidation(short), { maintenance: 3000n, unprotectedMark: 5701, liquidationMark: 9701 });
  assert.equal(crossesLiquidation(long, 300), false);
  assert.equal(crossesLiquidation(long, 299), true);
  assert.equal(crossesLiquidation(short, 9700), false);
  assert.equal(crossesLiquidation(short, 9701), true);
  assert.equal(positionLiquidation({ ...long, leverage: 1 }), null);
  assert.equal(positionPhase(0, 1796231766 + 7 * 86400), "active");
});

test("a refund uses the opening vault and pays the original participants", async () => {
  const terms = {
    venue: "Kalshi", id: "KXTEST", outcome: "Yes", rulesVersion: "v1",
    trader: "So11111111111111111111111111111111111111112",
    maker: "Vote111111111111111111111111111111111111111",
    protector: "Stake11111111111111111111111111111111111111",
    oracle: "ComputeBudget111111111111111111111111111111",
    program: "DtBbMPZ7gfmwBwXMAFy5yToebFrV6ZFyAPa9NHpnhfxr",
    nonce: "42", entry: 100, contracts: 50, side: "up", observed: 1796231766, expires: 1796231826,
    blockhash: "11111111111111111111111111111111", lastValidBlockHeight: "10",
  };
  const { vault } = await positionProtocol.openingTransaction(terms);
  const { transaction } = await positionProtocol.openingTransaction({ ...terms, leverage: 3 });
  const { getCompiledTransactionMessageDecoder } = createRequire(new URL("../web/package.json", import.meta.url))("@solana/kit");
  const data = Uint8Array.from(getCompiledTransactionMessageDecoder().decode(transaction.messageBytes).instructions[0].data);
  assert.equal(new DataView(data.buffer).getBigUint64(52, true), 6667n);
  const perp = { ...terms, expires: 0 };
  const eventOrder = await positionProtocol.openingTransaction(perp);
  const eventData = getCompiledTransactionMessageDecoder().decode(eventOrder.transaction.messageBytes).instructions[0].data;
  assert.equal(eventData[0], 13);
  const settled = await positionProtocol.oraclePerpExit(perp, vault, "resolution", 5000, terms.observed);
  assert.deepEqual([...settled.data].slice(0, 3), [15, 136, 19]);
  assert.throws(() => positionProtocol.oracleCloseInstruction(perp, vault, 5000, terms.observed), /no timed close/);
  const instruction = await positionProtocol.refundInstruction(terms, vault);
  assert.equal(instruction.programAddress, terms.program);
  assert.deepEqual([...instruction.data], [2]);
  assert.deepEqual(instruction.accounts.map(({ address }) => address), [terms.trader, terms.maker, terms.protector, terms.oracle, vault]);
  await assert.rejects(positionProtocol.refundInstruction(terms, terms.maker), /vault does not match/);
});


test("TP/SL preserves boundary prices, encodes cancellation and links the oracle close to the armed revision", async () => {
  const { crossedTrigger, positionAddress, positionTriggerAddress, setTriggersInstruction, oracleTriggerCloseInstruction } = positionProtocol;
  const terms = {
    trader: "So11111111111111111111111111111111111111112",
    maker: "Vote111111111111111111111111111111111111111",
    protector: "Stake11111111111111111111111111111111111111",
    oracle: "ComputeBudget111111111111111111111111111111",
    program: "DtBbMPZ7gfmwBwXMAFy5yToebFrV6ZFyAPa9NHpnhfxr",
    nonce: "42", side: "down",
  };
  const vault = await positionAddress(terms);
  const trigger = await positionTriggerAddress(terms.program, vault);
  const levels = { takeProfit: 0, stopLoss: 10_000 };
  const update = await setTriggersInstruction(terms, vault, "7", levels);
  assert.deepEqual([...update.data], [3, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 39]);
  assert.equal(update.accounts[2].address, trigger);
  assert.equal(crossedTrigger("down", levels, 10_000), "stopLoss");
  assert.equal(crossedTrigger("down", levels, 1), null);
  assert.equal(crossedTrigger("down", levels, 0), "takeProfit");
  const cancel = await setTriggersInstruction(terms, vault, "8", { takeProfit: null, stopLoss: null });
  assert.deepEqual([...cancel.data.slice(9)], [17, 39, 17, 39]);
  const close = await oracleTriggerCloseInstruction(terms, vault, 0, 100, "8");
  assert.deepEqual([...close.data], [4, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(close.accounts.at(-1).address, trigger);
  await assert.rejects(setTriggersInstruction(terms, vault, "7", { takeProfit: 6000, stopLoss: 3000 }), /Invalid TP\/SL/);
});
test("closed receipts distinguish price loss, protection, the close fee and refunds", () => {
  const terms = { entry: 4000, side: "up", contracts: 10, venue: "Kalshi", id: "KXFEDDECISION" };
  assert.deepEqual(realizedPosition({ terms, state: "settled", settlement: { mark: 0, traderPayout: 0n } }),
    { deposit: 25_000n, pnl: -40_000n, reserveUsed: 20_000n, closeFee: 5_000n, result: -25_000n });
  assert.deepEqual(realizedPosition({ terms, state: "settled", settlement: { mark: 6500, traderPayout: 45_000n } }),
    { deposit: 25_000n, pnl: 25_000n, reserveUsed: 0n, closeFee: 5_000n, result: 20_000n });
  assert.deepEqual(realizedPosition({ terms, state: "refunded", settlement: { mark: 4000, traderPayout: 25_000n } }),
    { deposit: 25_000n, pnl: 0n, reserveUsed: 0n, closeFee: 0n, result: 0n });
});

test("a closed resting fill uses the net wallet cash flow and excludes the oracle’s fill fee", async (context) => {
  const { getBase58Decoder } = createRequire(new URL("../web/package.json", import.meta.url))("@solana/kit");
  const encode = (bytes) => getBase58Decoder().decode(bytes);
  const signature = (number) => encode(new Uint8Array(64).fill(number));
  const [placement, fill, close] = [signature(7), signature(8), signature(9)];
  const terms = { venue: "Kalshi", id: "KXFEDDECISION", outcome: "Yes", rulesVersion: "a".repeat(64),
    program: "DtBbMPZ7gfmwBwXMAFy5yToebFrV6ZFyAPa9NHpnhfxr", trader: "So11111111111111111111111111111111111111112",
    maker: "Vote111111111111111111111111111111111111111", protector: "Stake11111111111111111111111111111111111111",
    oracle: "ComputeBudget111111111111111111111111111111", nonce: "42", entry: 4000, side: "up", contracts: 10,
    observed: 1796231766, expires: 1796231826 };
  const [order, vault] = await Promise.all([limitAddress(terms), positionProtocol.positionAddress(terms)]);
  const { program, trader, maker, protector, oracle } = terms;
  const accounts = [trader, maker, protector, oracle, order, vault, positionProtocol.SYSTEM];
  const makeRow = (signature, feePayer, fee, change, data, instructionAccounts) => {
    const keys = [...new Set([feePayer, ...instructionAccounts, program])];
    const preBalances = keys.map(() => 99_000_000);
    const postBalances = keys.map((key, index) => preBalances[index] + (key === trader ? change : 0));
    return { slot: 42, meta: { err: null, fee, preBalances, postBalances }, transaction: { signatures: [signature], message: {
      accountKeys: keys.map((pubkey, index) => ({ pubkey, signer: index === 0, writable: true, source: "transaction" })),
      instructions: [{ accounts: instructionAccounts, data: encode(data), programId: program }],
    } } };
  };
  const placeData = new Uint8Array(72);
  placeData[0] = 9;
  new DataView(placeData.buffer).setBigUint64(1, 42n, true);
  const fillData = new Uint8Array(53);
  fillData[0] = 10;
  const rows = {
    [placement]: makeRow(placement, trader, 5_000, -3_065_000, placeData, accounts),
    [fill]: makeRow(fill, oracle, 15_000, 1_035_000, fillData, accounts),
    [close]: makeRow(close, trader, 10_000, 35_000, Uint8Array.of(1), [trader, maker, protector, oracle, vault]),
  };
  context.mock.method(globalThis, "fetch", async (_input, options) => {
    const { id, method, params } = JSON.parse(options.body);
    const result = { getGenesisHash: DEVNET_GENESIS, getSignaturesForAddress: [close, fill, placement].map(signature => ({ signature })),
      getTransaction: rows[params?.[0]] }[method];
    assert.notEqual(result, undefined);
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const position = { terms, vault, genesis: DEVNET_GENESIS, signature: fill, limitPlacementSignature: placement,
    state: "settled", settlement: { mark: 6500, traderPayout: 45_000n } };
  assert.deepEqual(await readPositionCosts(position), { networkFees: 15_000n, rent: 2_000_000n, exit: close, reason: "manual" });
  rows[close] = makeRow(close, oracle, 10_000, 45_000, Uint8Array.of(1), [trader, maker, protector, oracle, vault]);
  assert.deepEqual(await readPositionCosts(position), { networkFees: 5_000n, rent: 2_000_000n, exit: close, reason: "term" });
  assert.equal(await readPositionCosts({ ...position, limitPlacementSignature: close }), null);
});
