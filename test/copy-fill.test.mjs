import assert from "node:assert/strict";
import test from "node:test";
import { copyEntryLimit, copySize, copyToken, parseCopyToken } from "../web/lib/copy-fill.ts";
import { interpretTradeIntent } from "../web/lib/agent-trade-intent.ts";

const signature = "5pWyvy8ZoKKVB3NgS5aPuxdyanb3qzYUCkJ6GhEW6X58WQexNzzrUQQsmCqBfCpT1HCAK1tkQRHS8JiS5wXKBpwy";
const reference = { network: "devnet", venue: "Kalshi", id: "KXBTCD-26DEC0317-T49099.99", signature };

test("a shared fill keeps the exact market including dots and rejects invalid signatures", () => {
  const token = copyToken(reference);
  assert.deepEqual(parseCopyToken("Please review https://odds.example/?view=agent#fill=" + token), { token, reference });
  assert.equal(parseCopyToken(token.slice(0, -1) + "0"), null);
  assert.equal(parseCopyToken(token.replace(".k.", ".p.")), null);
});

test("copies shrink to the budget and stop before a worse book level", () => {
  const now = Date.now();
  const book = { fetchedAt: new Date(now).toISOString(), publishedAt: null,
    asks: [{ price: 0.49, size: 20 }, { price: 0.52, size: 50 }],
    bids: [{ price: 0.47, size: 25 }, { price: 0.43, size: 25 }] };
  const limits = { entry: 4800, maxContracts: 100, budget: 40_000n, drift: 200, expires: now / 1000 + 500 };
  assert.equal(copySize(book, "up", now, limits), 14);
  assert.equal(copySize(book, "up", now, { ...limits, budget: 1_000_000n }), 20);
  assert.equal(copySize(book, "down", now, { ...limits, budget: 1_000_000n }), 25);
  assert.equal(copySize(book, "down", now, { ...limits, maxContracts: 4 }), 4);
  assert.equal(copySize(book, "up", now + 60_000, limits), 0);
  assert.equal(copySize(book, "up", now, { ...limits, budget: 4999n }), 0);
  assert.equal(copyEntryLimit("up", 9700, 1000), 9999);
  assert.equal(copyEntryLimit("down", 300, 1000), 1);
});

test("model copy routing keeps the exact receipt outside Qwen and bounds suggested inputs", async (context) => {
  const old = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-only";
  context.after(() => { if (old === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = old; });
  const token = copyToken(reference);
  const model = context.mock.method(globalThis, "fetch", async (endpoint, options) => {
    const request = JSON.parse(options.body);
    const supplied = JSON.parse(request.messages[1].content);
    assert.equal(new URL(endpoint).hostname, "api.groq.com");
    assert.equal(request.model, "qwen/qwen3.8-27b");
    assert.equal(supplied.prompt.includes(token), false);
    assert.equal(supplied.sharedFill, true);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ kind: "copy", budget: "0.00005", drift: 1000,
      market: "INVENTED-OUTCOME", fill: "invented" }) } }] });
  });
  const result = await interpretTradeIntent("I want exposure like the sender, with 0.00005 SOL and a two-cent limit " + token,
    { attachedMarket: false, sharedFill: true }, 5000);
  assert.deepEqual(result, { available: true, intent: { provider: "groq", kind: "copy", budget: "0.00005", drift: undefined } });
  assert.equal(model.mock.calls.length, 1);
});
