
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
const require = createRequire(new URL("../web/package.json", import.meta.url));
const kit = require("@solana/kit");
const addr = byte => kit.getAddressDecoder().decode(new Uint8Array(32).fill(byte));
const program = addr(1);
process.env.NEXT_PUBLIC_ODDS_DEVNET_EXCHANGE_PROGRAM = program;
const {
  decodeExchangeMarket, exchangeMarketAddress, exchangeOrderFill, exchangePoolQuote, exchangeMarketInstruction,
  exchangeReviewLink, readExchangeReview, exchangeBookDraft,
} = await import("../web/lib/exchange-market.ts");

const creator = addr(2);
const trader = addr(3);
const resolver = addr(9);
const row = (id, owner, yes, limit, remaining, filled = "0") => ({
  id: String(id), owner, yes, limit, remaining: String(remaining), filled, cash: String(BigInt(limit) * BigInt(remaining)),
});
const sample = {
  address: addr(4), creator, resolver, closes: 1_800_000_000, nonce: "43", result: 0,
  poolYes: "100", poolNo: "100", lpSupply: "100", locked: "1000000", nextOrder: "18",
  question: "Will the event occur?", rule: "The source must confirm the event.", source: "https://example.com/event",
  orders: [row(4, addr(5), false, 5700, 5), row(3, addr(6), false, 5700, 3),
    row(17, addr(7), false, 6000, 2), row(6, trader, false, 7000, 8), row(7, addr(8), true, 7200, 6)],
};

test("a full book quote uses executable price-time depth and ignores the wallet's orders", () => {
  const quote = exchangeOrderFill(sample, true, 4300, 6n, trader);
  assert.deepEqual(quote, { filled: 6n, currentCost: 25200n, worstPrice: 4300 });
  assert.deepEqual(exchangeOrderFill(sample, true, 4200, 3n, trader), { filled: 2n, currentCost: 8000n, worstPrice: 4000 });
});

test("pool trades use whole-unit invariant rounding and require known liquidity", () => {
  assert.equal(exchangePoolQuote(sample, "buy", true, 10n), 19n);
  assert.equal(exchangePoolQuote(sample, "sell", false, 10n), 22n);
  assert.equal(exchangePoolQuote(sample, "sell", true, 100n), null);
  assert.equal(exchangePoolQuote({ ...sample, poolYes: "0" }, "buy", true, 10n), null);
});

test("a reviewed order keeps its signed outcome, quantity, price cap and fill-or-kill flag", async () => {
  const action = { kind: "order", yes: true, units: "6", limit: 4300, immediate: true };
  const url = new URL(exchangeReviewLink(sample.address, action), "https://tryodds.vercel.app");
  assert.deepEqual(readExchangeReview(url.searchParams), action);
  url.searchParams.set("units", "18446744073709551616");
  assert.equal(readExchangeReview(url.searchParams), undefined);
  const instruction = await exchangeMarketInstruction(program, sample, trader, action, 1_799_999_999);
  assert.equal(instruction.accounts.length, 4);
  assert.equal(instruction.accounts[1].address, trader);
  assert.equal(Buffer.from(instruction.data).toString("hex"), "0101cc10060000000000000001");
  await assert.rejects(exchangeMarketInstruction(program, sample, trader, action, sample.closes), /closed/i);
});

test("book drafts keep budget within the worst approved execution price", () => {
  const market = { ...sample, orders: sample.orders.filter(item => item.owner !== trader) };
  assert.deepEqual(exchangeBookDraft(market, true, null, 25800n), { market: sample.address, yes: true, units: "6", limit: 4300 });
  assert.deepEqual(exchangeBookDraft(market, true, 6n, 25800n), { market: sample.address, yes: true, units: "6", limit: 4300 });
  assert.equal(exchangeBookDraft(market, true, 6n, 25799n), null);
});

async function encodedMarket() {
  const strings = [sample.question, sample.rule, sample.source].map(value => {
    const text = Buffer.from(value);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(text.length);
    return Buffer.concat([len, text]);
  });
  const marketAddress = await exchangeMarketAddress(program, creator, 43n);
  const bytes = Buffer.concat([Buffer.alloc(933), ...strings]);
  bytes.write("ODDSEX01");
  Buffer.from(kit.getAddressEncoder().encode(resolver)).copy(bytes, 8);
  Buffer.from(kit.getAddressEncoder().encode(creator)).copy(bytes, 40);
  bytes.writeBigInt64LE(BigInt(sample.closes), 72);
  bytes.writeBigUInt64LE(43n, 80);
  bytes.writeBigUInt64LE(18n, 89);
  bytes.writeBigUInt64LE(1000000n, 97);
  bytes.writeBigUInt64LE(100n, 105);
  bytes.writeBigUInt64LE(100n, 113);
  bytes.writeBigUInt64LE(100n, 121);
  Buffer.from(kit.getAddressEncoder().encode(sample.orders[0].owner)).copy(bytes, 129);
  bytes.writeBigUInt64LE(4n, 161);
  bytes.writeUInt16LE(5700, 170);
  bytes.writeBigUInt64LE(5n, 172);
  bytes.writeBigUInt64LE(28500n, 188);
  return { marketAddress, bytes };
}

test("decoding a market binds the account to its program, creator and nonce", async () => {
  const { marketAddress, bytes } = await encodedMarket();
  const market = await decodeExchangeMarket(program, marketAddress, bytes);
  assert.deepEqual(market.orders, [sample.orders[0]]);
  assert.equal(market.question, sample.question);
  assert.equal(await decodeExchangeMarket(program, sample.address, bytes), null);

  bytes.writeBigUInt64LE(28501n, 188);
  assert.equal(await decodeExchangeMarket(program, marketAddress, bytes), null);
});

test("an explicitly sized Agent request checks verified book liquidity and returns a draft only", async t => {
  const { POST } = await import("../web/app/api/agent/route.ts");
  const { marketAddress, bytes } = await encodedMarket();
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; });
  const model = { kind: "exchange", side: "yes", contracts: 5, budget: null, price: "45", custom: false };
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "api.groq.com") {
      const modelInput = JSON.parse(JSON.parse(options.body).messages[1].content);
      assert.equal(modelInput.attachedExchange, true);
      return Response.json({ choices: [{ message: { content: JSON.stringify(model) } }] });
    }
    assert.equal(url.hostname, "api.devnet.solana.com");
    const { method, id } = JSON.parse(options.body);
    const result = method === "getGenesisHash" ? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
      : method === "getAccountInfo" ? { context: { slot: 31 },
        value: { owner: program, executable: false, lamports: 1000000, rentEpoch: 0, space: bytes.length,
          data: [bytes.toString("base64"), "base64"] } } : assert.fail("Unexpected call: " + method);
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const ask = prompt => POST(new Request("https://odds.example/api/agent", { method: "POST",
    body: JSON.stringify({ mode: "private", prompt, exchange: marketAddress }) }));
  const response = await ask("Get an order together for 5 Yes units. The ceiling is 45%.");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Odds-Trade-Intent"), "qwen");
  assert.deepEqual((await response.json()).exchangeTrade, { market: marketAddress, yes: true, units: "5", limit: 4500 });
  const mismatch = await ask("Get an order together for 4 Yes units. The ceiling is 45%.");
  assert.equal((await mismatch.json()).exchangeTrade, undefined);
});
