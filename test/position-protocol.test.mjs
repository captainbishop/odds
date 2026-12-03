import assert from "node:assert/strict";
import test from "node:test";
import * as positionProtocol from "../web/lib/position-protocol.ts";
import { realizedPosition } from "../web/lib/position-accounting.ts";

const { marketDigest, openingCollateral } = positionProtocol;

test("long and short deposits fund the adverse boundary and reserve the close fee", () => {
  assert.deepEqual(openingCollateral(4000, "up", 10), { trader: 25000n, protection: 20000n, maker: 60000n, closeFee: 5000n });
  assert.deepEqual(openingCollateral(4000, "down", 10), { trader: 35000n, protection: 30000n, maker: 40000n, closeFee: 5000n });
  assert.deepEqual(openingCollateral(1, "up", 1), { trader: 5000n, protection: 1n, maker: 9999n, closeFee: 5000n });
  assert.throws(() => openingCollateral(10000, "up", 10));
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
