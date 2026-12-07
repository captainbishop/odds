import test from "node:test";
import assert from "node:assert/strict";
import { answerMarketLookup, answerOdds, mentionsOdds } from "../web/lib/odds-agent.ts";
import { marketLookupPrompt, marketLookupQuery, rankMarkets, wantsMarketLookup } from "../web/lib/market-discovery.ts";
import { validateDraft } from "../web/lib/community.ts";
import { compareStoryMarkets, composeAgentAnswer, connectionFacts, protectionFacts } from "../web/lib/agent-explanation.ts";
import { askQwen } from "../web/lib/agent-model.ts";
import { readStoryAnalysis, storyAnalysisReply } from "../web/lib/story-thesis.ts";
import { POST as askAgent } from "../web/app/api/agent/route.ts";
import { interpretAgentRequest } from "../web/lib/agent-trade-intent.ts";

const now = Date.parse("2026-12-01T14:00:00Z");

const ask = (input) => askAgent(new Request("https://odds.example/api/agent", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
}));

test("the public Agent distinguishes market creation from order preparation and carries the latest context to the model", async (t) => {
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; });
  const history = [{ question: "@Odds can we trade this final?", answer: "The winning team is the outcome." }];
  const routes = [
    { kind: "community-create", publishEvidence: "publish a new listing" },
    { kind: "community-create", publishEvidence: "publish a new contract for other traders to trade" },
    { kind: "draft", side: "up", contracts: 12 },
  ];
  const model = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.hostname, "api.groq.com");
    const input = JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.deepEqual(input.history, history);
    assert.equal(typeof input.prompt, "string");
    return Response.json({ choices: [{ message: { content: JSON.stringify(routes.shift()) } }] });
  });
  const ambiguous = await ask({ prompt: "@Odds can you open a market for me?", history });
  assert.equal(ambiguous.status, 200);
  assert.match((await ambiguous.json()).answer, /existing market.*publish a new community market/);
  const publish = await ask({ prompt: "@Odds I want to publish a new contract for other traders to trade", history });
  assert.equal(publish.status, 200);
  assert.equal((await publish.json()).communityCreate, true);
  const draft = await ask({ prompt: "@Odds can you open a long for 12 units?", history });
  assert.equal(draft.status, 200);
  const order = await draft.json();
  assert.equal(order.tradeIntent.contracts, 12);
  assert.match(order.answer, /Which market is this for/);
  assert.equal(model.mock.callCount(), 3);
});

test("public follow-ups accept a bounded history with multilingual text", async (t) => {
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; });
  const history = Array.from({ length: 3 }, () => ({ question: "@Odds " + "赛".repeat(494), answer: "答".repeat(630) }));
  const body = JSON.stringify({ prompt: "@Odds please open a market", history });
  assert.ok(Buffer.byteLength(body) > 8192);
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.deepEqual(JSON.parse(JSON.parse(options.body).messages[1].content).history, history);
    return Response.json({ choices: [{ message: { content: '{"kind":"clarify-market"}' } }] });
  });
  const response = await askAgent(new Request("https://odds.example/api/agent", { method: "POST", body,
    headers: { "Content-Length": String(Buffer.byteLength(body)) } }));
  assert.equal(response.status, 200);
  assert.match((await response.json()).answer, /existing market/);
});

test("the community trade interpreter checks an explicitly requested stake and needs attached market context", async (t) => {
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const context = JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.equal(typeof context.attachedCommunity, "boolean");
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      kind: "community", side: "no", amount: "0.002", custom: false,
    }) } }] });
  });
  const context = { attachedMarket: false, sharedFill: false, attachedCommunity: true };
  assert.deepEqual(await interpretAgentRequest("Take No for 0.002 test SOL.", context, 5000),
    { kind: "community", side: "no", amount: "2000000", custom: false, provider: "groq" });
  assert.deepEqual(await interpretAgentRequest("Take No for 0.003 test SOL.", context, 5000),
    { kind: "community", side: "no", custom: true, provider: "groq" });
  assert.equal(await interpretAgentRequest("Take No for 0.002 test SOL.", { ...context, attachedCommunity: false }, 5000), null);
});

test("a market brief shows only the events cited in its answer and finds other events on follow-up", async (t) => {
  for (const [key, value] of Object.entries({ GROQ_API_KEY: "test-groq-key", GEMINI_API_KEY: "test-gemini-key" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  let qwenUnavailable = true;
  let qwenRankingUnavailable = false;
  const modelCalls = [];
  const first = "What’s happening in prediction markets?";
  const next = "what else is happening on the market?";
  const california = {
    ticker: "KXCALIFORNIA-27-YES", event_ticker: "KXCALIFORNIA-27", title: "California signs the bill",
    status: "active", volume_24h_fp: "100000", last_price_dollars: "0.48", close_time: new Date(Date.now() + 86_400_000).toISOString(),
    created_time: new Date(Date.now() - 10_800_000).toISOString(),
  };
  const philly = { ...california, ticker: "KXPHILADELPHIA-27-YES", event_ticker: "KXPHILADELPHIA-27", title: "Philadelphia wins", volume_24h_fp: "400000" };
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    const gemini = url.hostname === "generativelanguage.googleapis.com";
    if (gemini || url.hostname === "api.groq.com") {
      modelCalls.push(gemini ? "gemini" : "qwen");
      if (!gemini && qwenUnavailable) return new Response(null, { status: 429 });
      const payload = JSON.parse(options.body);
      const request = JSON.parse(gemini ? payload.contents[0].parts[0].text : payload.messages[1].content);
      if (!gemini && qwenRankingUnavailable && request.cards) return new Response(null, { status: 429 });
      let result;
      if (request.prompt) result = { kind: "signals", signal: "all" };
      else if (request.cards) result = request.cards.map(({ n }) => n);
      else {
        assert.ok(request.facts.length > 0);
        assert.equal(request.facts.filter(({ text }) => text.includes("Philadelphia wins")).length, request.question === first ? 1 : 0);
        const cited = request.facts.find(({ text }) => text.includes(request.question === first ? "Philadelphia wins" : "California signs the bill"));
        assert.ok(cited);
        result = { answer: request.question === first ? "Philadelphia recorded substantial volume." : "California recorded substantial volume.", factIds: [cited.id] };
      }
      const content = JSON.stringify(result);
      return Response.json(gemini ? { candidates: [{ finishReason: "STOP", content: { parts: [{ text: content }] } }] }
        : { choices: [{ message: { content } }] });
    }
    if (url.hostname === "api.elections.kalshi.com" && url.pathname.endsWith("/markets")) return Response.json({ markets: [philly, california] });
    if (url.hostname === "api.elections.kalshi.com" && url.pathname.endsWith("/candlesticks")) return Response.json({ candlesticks: [] });
    if (url.hostname === "gamma-api.polymarket.com") return Response.json(url.pathname.endsWith("keyset") ? { events: [] } : []);
    if (url.hostname === "data-api.polymarket.com") return Response.json({ data: [] });
    throw new Error("Unexpected venue request");
  });
  const previous = await ask({ mode: "private", prompt: first });
  assert.equal(previous.status, 200);
  const reply = await previous.json();
  assert.deepEqual(reply.briefs.map(({ market }) => market.title), ["Philadelphia wins"]);
  assert.deepEqual(modelCalls.splice(0), ["qwen", "gemini", "gemini", "gemini"]);
  qwenUnavailable = false;
  qwenRankingUnavailable = true;
  const response = await ask({ mode: "private", prompt: next,
    history: [{ question: first, answer: reply.answer }], seenBriefEvents: ["Kalshi:KXPHILADELPHIA-27"] });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).briefs.map(({ market }) => market.title), ["California signs the bill"]);
  assert.deepEqual(modelCalls, ["qwen", "qwen", "gemini", "gemini"]);
});

test("when Gemini is unconfigured, new prompts start with Qwen and stop when it fails", async (t) => {
  const before = process.env.GROQ_API_KEY;
  const fallback = process.env.GEMINI_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (before === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = before; });
  delete process.env.GEMINI_API_KEY;
  t.after(() => { if (fallback !== undefined) process.env.GEMINI_API_KEY = fallback; });
  const upstream = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.hostname, "api.groq.com");
    return Response.json({ error: "Unavailable" }, { status: 503 });
  });
  for (const input of [{ mode: "private", prompt: "What can you help me with?" },
    { prompt: "@Odds is anyone pricing this?", story: "https://example.org/story" },
    { mode: "private", prompt: "What’s the worst of it?", market: { venue: "Kalshi", id: "KXTEST" } },
    { mode: "private", prompt: "Find a window trade" },
    { mode: "private", prompt: "What moved the positions I own?" },
    { prompt: "@Odds prepare a trade", intentOnly: true }]) {
    const response = await ask(input);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /Odds Agent couldn’t finish/i);
  }
  assert.equal(upstream.mock.callCount(), 6);
});

test("an ordinary question about a profitable close receives the verified reserve accounting", async (t) => {
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; });
  const prompt = "I have not opened a trade. What happens to my reserve if I close a position when the price has moved in my favor?";
  const answer = "The provider gets the entire reserve back. Your price profit comes from the maker’s collateral, and fees reduce what you keep.";
  const model = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.hostname, "api.groq.com");
    const { messages } = JSON.parse(options.body);
    const input = JSON.parse(messages[1].content);
    if (input.prompt) {
      assert.equal(input.prompt, prompt);
      return Response.json({ choices: [{ message: { content: '{"kind":"answer"}' } }] });
    }
    const settlement = input.facts.find(({ text }) => /favorable price move/i.test(text) && /maker/i.test(text) && /provider/i.test(text));
    if (!settlement) return Response.json({ error: "No verified accounting was provided" }, { status: 422 });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ answer, factIds: [settlement.id] }) } }] });
  });
  const response = await ask({ mode: "private", prompt });
  assert.equal(model.mock.callCount(), 2);
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(reply.answer, answer);
  assert.equal(reply.explanationEngine, "qwen");
  assert.deepEqual(reply.evidence.map(({ url }) => url),
    ["https://github.com/captainbishop/odds/tree/main/contracts#readme"]);
  assert.equal(reply.tradeIntent, undefined);
});

test("the Agent accepts only the requested market order size or budget and leverage", async (t) => {
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; });
  let model = { kind: "draft", side: "down", contracts: null, budget: "0.00005", leverage: "3" };
  t.mock.method(globalThis, "fetch", async (input) => {
    assert.equal(input.hostname, "api.groq.com");
    return Response.json({ choices: [{ message: { content: JSON.stringify(model) } }] });
  });
  const market = { venue: "Kalshi", id: "KXTEST" };
  const response = await ask({ mode: "private", market,
    prompt: "Could you short this with a margin budget of 0.00005 test SOL and 3× leverage?" });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).tradeIntent, { kind: "draft", provider: "groq", side: "down",
    contracts: null, budget: "0.00005", leverage: 3 });

  const invented = await ask({ mode: "private", market, prompt: "Could you prepare a short on this?" });
  assert.deepEqual((await invented.json()).tradeIntent, { kind: "draft", provider: "groq", side: "down", contracts: null, ticketOnly: true });

  model = { kind: "draft", side: "down", contracts: "25", leverage: "3" };
  const sized = await ask({ mode: "private", market, prompt: "Can you open a short for 25 units at 3x leverage on this market for me?" });
  assert.deepEqual((await sized.json()).tradeIntent, { kind: "draft", provider: "groq", side: "down", contracts: 25, leverage: 3 });
});

test("a named order request returns live contract choices with the original order terms", async (t) => {
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; });
  const prompt = "Put me down for 25 units long at 3x on the California flood aid vote.";
  const query = "California flood aid vote";
  const base = { title: "California flood aid vote", status: "active", volume_24h_fp: "100000", last_price_dollars: "0.48",
    rules_primary: "Resolves Yes if the official tally records passage.", close_time: new Date(Date.now() + 86_400_000).toISOString() };
  const requested = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "api.groq.com") {
      const { messages } = JSON.parse(options.body);
      const context = JSON.parse(messages[1].content);
      requested.push(context.prompt);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        kind: "draft", side: "up", contracts: 25, leverage: 3, marketQuery: query,
      }) } }] });
    }
    if (url.hostname === "api.elections.kalshi.com" && url.pathname.endsWith("/series")) {
      return Response.json({ series: [{ ticker: "KXFLOODAID", title: query, category: "Politics" }] });
    }
    if (url.hostname === "api.elections.kalshi.com" && url.pathname.endsWith("/markets")) {
      assert.equal(url.searchParams.get("status"), "open");
      return Response.json({ markets: [
        { ...base, ticker: "KXFLOODAID-27-SENATE", event_ticker: "KXFLOODAID-27", title: base.title + " in the Senate" },
        { ...base, ticker: "KXFLOODAID-27-HOUSE", event_ticker: "KXFLOODAID-27", title: base.title + " in the House" },
        { ...base, ticker: "KXFLOODAID-26-CLOSED", event_ticker: "KXFLOODAID-26", status: "closed" },
      ] });
    }
    if (url.hostname === "gamma-api.polymarket.com" && url.pathname.endsWith("/public-search")) {
      assert.equal(url.searchParams.get("q"), query);
      return Response.json({ events: [] });
    }
    throw new Error("Unexpected upstream request");
  });

  const response = await ask({ mode: "private", prompt, market: { venue: "Kalshi", id: "KXSTALE" } });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.deepEqual(requested, [prompt]);
  assert.deepEqual(reply.tradeIntent, { kind: "draft", provider: "groq", side: "up", contracts: 25, leverage: 3, marketQuery: query });
  assert.deepEqual(reply.markets?.map(({ venue, id }) => [venue, id]), [
    ["Kalshi", "KXFLOODAID-27-SENATE"], ["Kalshi", "KXFLOODAID-27-HOUSE"],
  ]);
  assert.match(reply.answer, /choose the contract/i);
});

test("named Fed orders match the venue series while keeping the requested meeting month", async () => {
  const { discoveryCloseWindow, rankMarkets } = await import("../web/lib/market-discovery.ts");
  const query = "December Federal Reserve rate decision";
  assert.deepEqual(discoveryCloseWindow(query, new Date("2026-12-07T00:00:00Z")), {
    min_close_ts: "1796083200", max_close_ts: "1798761599",
  });
  assert.equal(discoveryCloseWindow("December films with January award announcements"), null);
  assert.deepEqual(rankMarkets(["Next Fed rate hike", "Fed meeting", "Federal Reserve Balance Sheet"], query, "", title => title, true)
    .map(({ item }) => item), ["Fed meeting"]);
  const december = "Will the Federal Reserve Hike rates by 0bps at their December 2026 meeting?";
  const january = december.replace("December", "January");
  assert.deepEqual(rankMarkets([january, "Will no one dissent the December Fed decision?", december], query, "", title => title)
    .map(({ item }) => item), [december]);
});

test("trade search prefers a team winning the finals over advancing to a different round", async () => {
  const { rankMarkets } = await import("../web/lib/market-discovery.ts");
  const advanced = "Will Orlando Magic advance to the Eastern Conference Finals in the 2027 NBA Playoffs?";
  const direct = "Will Orlando Magic win the 2027 NBA Finals?";
  assert.equal(rankMarkets([advanced, direct], "Orlando Magic winning the NBA Finals in 2027", "", title => title)[0].item, direct);
});

test("an Agent quota failure uses Gemini after Qwen and keeps replies grounded", async (t) => {
  let wallTime = now;
  t.mock.method(Date, "now", () => wallTime);
  const timeout = AbortSignal.timeout;
  const budgets = [];
  t.mock.method(AbortSignal, "timeout", milliseconds => {
    budgets.push(milliseconds);
    return timeout(milliseconds);
  });
  for (const [key, value] of Object.entries({ GROQ_API_KEY: "test-groq-key", GEMINI_API_KEY: "test-gemini-key" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const events = [];
  let groq = 429;
  let timedOut = false;
  let badEvidence = false;
  let badPrimaryRoute = false;
  let badPrimaryEvidence = false;
  let geminiStatus = 200;
  let geminiDelay = "35870s";
  const question = "What does funded protection cover?";
  const answer = "Your margin absorbs the initial loss. The vault can cover further losses up to its funded reserve.";
  const geminiModel = "gemini-3.5-flash-lite";
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    events.push(url.hostname);
    const request = JSON.parse(init.body);
    if (url.hostname === "api.groq.com") {
      assert.equal(init.headers.Authorization, "Bearer test-groq-key");
      const user = JSON.parse(request.messages[1].content);
      if (timedOut && !user.prompt) {
        wallTime += 6_600;
        throw new DOMException("Fixture provider timeout", "TimeoutError");
      }
      if (groq >= 400) return Response.json({ error: "Fixture provider failure" }, { status: groq, headers: { "Retry-After": "120" } });
      const content = user.prompt ? { kind: badPrimaryRoute ? "unexpected" : "protection" }
        : { answer, factIds: badPrimaryEvidence ? [99] : [1, 2] };
      return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    }
    assert.equal(url.href, "https://generativelanguage.googleapis.com/v1beta/models/" + geminiModel + ":generateContent");
    assert.equal(init.headers["x-goog-api-key"], "test-gemini-key");
    assert.equal(request.generationConfig.responseMimeType, "application/json");
    if (geminiStatus === 429) return Response.json({ error: { details: [
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: geminiDelay },
    ] } }, { status: 429 });
    if (geminiStatus !== 200) {
      wallTime += 5_000;
      return Response.json({}, { status: geminiStatus });
    }
    const user = JSON.parse(request.contents[0].parts[0].text);
    let content;
    if (user.prompt) {
      assert.equal(user.prompt, question);
      assert.deepEqual(user.history, [{ question: "What did I sign?", answer: "[credential]" }]);
      content = { kind: "protection" };
    } else {
      assert.equal(user.question, question);
      assert.match(user.facts[0].text, /margin first/);
      content = { answer, factIds: badEvidence ? [99] : [1, 2] };
    }
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(content) }] } }] });
  });
  const askProtection = () => ask({ mode: "private", prompt: question,
    history: [{ question: "What did I sign?", answer: "api key: example-secret" }] });
  const fallback = await askProtection();
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers.get("X-Odds-Trade-Intent"), "gemini");
  const reply = await fallback.json();
  assert.equal(reply.routingEngine, "gemini");
  assert.equal(reply.explanationEngine, "gemini");
  assert.equal(reply.answer, answer);
  assert.equal(reply.tradeIntent, undefined);
  assert.deepEqual(events.splice(0), [
    "api.groq.com", "generativelanguage.googleapis.com", "generativelanguage.googleapis.com",
  ]);

  groq = 503;
  badEvidence = true;
  const invalid = await askProtection();
  assert.equal(invalid.status, 503);
  assert.equal(invalid.headers.get("Retry-After"), null);
  assert.match((await invalid.json()).error, /couldn’t finish/i);
  badEvidence = false;
  groq = 429;
  geminiStatus = 503;
  const failedBackup = await askProtection();
  assert.equal(failedBackup.status, 503);
  assert.equal(failedBackup.headers.get("Retry-After"), "115");
  assert.match((await failedBackup.json()).error, /try again in about 2 minutes/i);
  geminiStatus = 429;
  const throttledBackup = await askProtection();
  assert.equal(throttledBackup.status, 503);
  assert.equal(throttledBackup.headers.get("Retry-After"), "120");
  assert.match((await throttledBackup.json()).error, /busy/i);
  geminiDelay = "45.25s";
  const earlierBackup = await askProtection();
  assert.equal(earlierBackup.status, 503);
  assert.equal(earlierBackup.headers.get("Retry-After"), "46");
  assert.match((await earlierBackup.json()).error, /try again in 46 seconds/i);
  geminiStatus = 200;
  events.length = 0;
  groq = 401;
  assert.equal((await askProtection()).status, 200);
  assert.deepEqual(events.splice(0), ["api.groq.com", "generativelanguage.googleapis.com", "generativelanguage.googleapis.com"]);

  groq = 200;
  badPrimaryRoute = true;
  const recoveredRouting = await askProtection();
  assert.equal(recoveredRouting.status, 200);
  assert.equal((await recoveredRouting.json()).routingEngine, "gemini");
  assert.deepEqual(events.splice(0), ["api.groq.com", "generativelanguage.googleapis.com", "generativelanguage.googleapis.com"]);
  badPrimaryRoute = false;

  const primary = await askProtection();
  assert.equal(primary.status, 200);
  assert.equal(primary.headers.get("X-Odds-Trade-Intent"), "qwen");
  assert.equal((await primary.json()).explanationEngine, "qwen");
  assert.deepEqual(events.splice(0), ["api.groq.com", "api.groq.com"]);

  badPrimaryEvidence = true;
  const recoveredEvidence = await askProtection();
  assert.equal(recoveredEvidence.status, 200);
  assert.equal((await recoveredEvidence.json()).explanationEngine, "gemini");
  assert.deepEqual(events.splice(0), ["api.groq.com", "api.groq.com", "generativelanguage.googleapis.com"]);
  badPrimaryEvidence = false;

  timedOut = true;
  badEvidence = false;
  const mixed = await askProtection();
  assert.equal(mixed.status, 200);
  assert.equal(mixed.headers.get("X-Odds-Trade-Intent"), "qwen");
  assert.equal((await mixed.json()).explanationEngine, "gemini");
  assert.deepEqual(events, ["api.groq.com", "api.groq.com", "generativelanguage.googleapis.com"]);
  assert.deepEqual(budgets.slice(-3), [5_400, 6_600, 4_400]);
});

test("a separate Groq key keeps the same Agent turn on Qwen after a quota error", async (t) => {
  for (const [key, value] of Object.entries({ GROQ_API_KEY: "test-primary", GROQ_BACKUP_API_KEY: "test-reserve", GEMINI_API_KEY: "test-gemini" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  let wallTime = now;
  t.mock.method(Date, "now", () => wallTime);
  let primaryStatus = 429;
  let reserveStatus = 200;
  let geminiStatus = 200;
  let primaryLatency = 0;
  const calls = [];
  const answer = "Your margin takes the first loss. The funded reserve can cover the rest up to the amount in the vault.";
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const request = JSON.parse(init.body);
    if (new URL(input).hostname === "api.groq.com") {
      const isPrimary = init.headers.Authorization === "Bearer test-primary";
      assert.equal(init.headers.Authorization, isPrimary ? "Bearer test-primary" : "Bearer test-reserve");
      calls.push(isPrimary ? "primary" : "reserve");
      if (isPrimary) wallTime += primaryLatency;
      const status = isPrimary ? primaryStatus : reserveStatus;
      if (status !== 200) return new Response(null, { status, headers: { "Retry-After": isPrimary ? "120" : "35" } });
      const user = JSON.parse(request.messages[1].content);
      const content = user.prompt ? { kind: "protection" } : { answer, factIds: [1, 2] };
      return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    }
    assert.equal(new URL(input).hostname, "generativelanguage.googleapis.com");
    assert.equal(init.headers["x-goog-api-key"], "test-gemini");
    calls.push("gemini");
    if (geminiStatus !== 200) return new Response(null, { status: geminiStatus, headers: { "Retry-After": "3600" } });
    const user = JSON.parse(request.contents[0].parts[0].text);
    const content = user.prompt ? { kind: "protection" } : { answer, factIds: [1, 2] };
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(content) }] } }] });
  });

  const askProtection = () => ask({ mode: "private", prompt: "What does funded protection cover?" });
  const recovered = await askProtection();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get("X-Odds-Trade-Intent"), "qwen");
  assert.equal((await recovered.json()).answer, answer);
  assert.deepEqual(calls.splice(0), ["primary", "reserve", "reserve"]);

  primaryStatus = 503;
  assert.equal((await askProtection()).status, 200);
  assert.deepEqual(calls.splice(0), ["primary", "gemini", "gemini"]);

  primaryStatus = 429;
  reserveStatus = 429;
  assert.equal((await askProtection()).status, 200);
  assert.deepEqual(calls.splice(0), ["primary", "reserve", "gemini", "gemini"]);

  geminiStatus = 429;
  const busy = await askProtection();
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("Retry-After"), "35");
  assert.deepEqual(calls.splice(0), ["primary", "reserve", "gemini"]);

  geminiStatus = 200;
  reserveStatus = 200;
  primaryLatency = 4_700;
  assert.equal((await askProtection()).status, 200);
  assert.deepEqual(calls.splice(0), ["primary", "gemini", "gemini"]);

  primaryLatency = 0;
  process.env.GROQ_BACKUP_API_KEY = "test-primary";
  assert.equal((await askProtection()).status, 200);
  assert.deepEqual(calls, ["primary", "gemini", "gemini"]);
});

test("Qwen receives the attached public post before composing a cited public reply", async (t) => {
  const original = process.env.GROQ_API_KEY;
  t.after(() => { if (original === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = original; });
  process.env.GROQ_API_KEY = "test-key";
  const id = "882d9fec-898f-4057-976b-833d6b42ef11";
  const keyLike = "AIza" + "a".repeat(35);
  const body = "The league moved the match. " + keyLike;
  const composed = "The post says the league moved the match. Check the published schedule for confirmation.";
  const upstream = t.mock.method(globalThis, "fetch", async (endpoint, init) => {
    assert.equal(endpoint.hostname, "api.groq.com");
    assert.ok(!init.body.includes(keyLike));
    const message = JSON.parse(JSON.parse(init.body).messages[1].content);
    if (message.prompt) assert.equal(message.postText, "The league moved the match. [credential]");
    else assert.match(message.facts[0].text, /^Unverified public post.*The league moved the match/);
    const content = message.prompt ? { kind: "answer" } : { answer: composed, factIds: [1] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
  });
  const response = await ask({ prompt: "@Odds can you verify this?", postContext: { id, body } });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(reply.answer, composed);
  assert.deepEqual(reply.evidence, [{ label: "Original Odds post", url: "/?view=home&post=" + id }]);
  assert.equal(upstream.mock.callCount(), 2);
});

test("a trade decision follow-up builds on the prior Qwen reply and uses current evidence", async (t) => {
  const before = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (before === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = before; });
  const market = { venue: "Kalshi", id: "KXNBAGAME-26DEC04PHIATL-PHI" };
  const tradeContext = { side: "up", contracts: 1, marginBudget: "0.00001" };
  const firstQuestion = "what do you think about this option";
  const followUp = "do I proceed with the bet on yes or no";
  const firstAnswer = "Philadelphia winning is the outcome behind your Long Yes ticket. The market's move alone gives you no edge.";
  const followUpAnswer = "I’d hold off on both sides. Check the official lineup before deciding whether Philadelphia has a better chance than the price implies.";
  const requests = [];
  let stance = "hold";
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "api.groq.com") {
      const request = JSON.parse(options.body);
      const system = request.messages[0].content;
      const message = JSON.parse(request.messages[1].content);
      requests.push(message);
      const output = message.prompt
        ? { kind: "analysis", focus: message.prompt === followUp && system.includes('"focus":"decision"') ? "decision" : "assessment", side: null, contracts: null }
        : message.question === followUp ? { answer: followUpAnswer, factIds: [1], stance } : { answer: firstAnswer, factIds: [1] };
      return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
    }
    assert.equal(url.hostname, "api.elections.kalshi.com");
    if (url.pathname.endsWith("/orderbook")) return Response.json({ orderbook_fp: {
      yes_dollars: [["0.51", "15"]], no_dollars: [["0.48", "20"]],
    } });
    if (url.pathname.endsWith("/candlesticks")) {
      const hour = Math.floor(Date.now() / 3_600_000) * 3600;
      return Response.json({ candlesticks: [
        { end_period_ts: hour - 3600, price: { close_dollars: "0.54" } },
        { end_period_ts: hour, price: { close_dollars: "0.52" } },
      ] });
    }
    if (url.pathname.endsWith("/series/KXNBAGAME")) return Response.json({ series: {
      settlement_sources: [{ name: "Official result", url: "https://example.org/result" }],
    } });
    assert.ok(url.pathname.endsWith("/markets/" + market.id));
    return Response.json({ market: { ticker: market.id, event_ticker: "KXNBAGAME-26DEC04PHIATL",
      status: "active", title: "Philadelphia wins", last_price_dollars: "0.52",
      close_time: new Date(Date.now() + 3_600_000).toISOString(), rules_primary: "Resolves Yes if Philadelphia wins the game." } });
  });
  const attachedTrade = { mode: "private", market, tradeContext };
  const first = await ask({ ...attachedTrade, prompt: firstQuestion });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).answer, firstAnswer);
  const history = [{ question: firstQuestion, answer: firstAnswer }];
  const second = await ask({ ...attachedTrade, prompt: followUp, history });
  assert.equal(second.status, 200);
  const reply = await second.json();
  assert.equal(reply.answer, followUpAnswer);
  assert.equal(reply.explanationEngine, "qwen");
  assert.equal(reply.tradeIntent, undefined);
  assert.equal(reply.evidence[1].label, "Official result");
  assert.deepEqual(requests[2].history, history);
  assert.deepEqual(requests[3].conversation, history);
  assert.equal(requests[3].decision, "hold");
  const facts = ({ facts }) => facts.map(({ text }) => text).join(" ");
  assert.match(facts(requests[1]), /fell from 54¢ to 52¢/);
  assert.match(facts(requests[3]), /Long Yes would enter near 52¢/);
  assert.match(facts(requests[3]), /margin at risk/);
  assert.match(facts(requests[3]), /Resolves Yes if Philadelphia wins/);
  assert.doesNotMatch(facts(requests[3]), /venue history|volume spike/);

  stance = "yes";
  const unsupported = await ask({ ...attachedTrade, prompt: followUp, history });
  assert.equal(unsupported.status, 503);
});

test("a natural-language story question uses the model's take and retains the publisher source", async (t) => {
  const original = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:3180/v1/chat/completions";
  t.after(() => { if (original === undefined) delete process.env.ODDS_QWEN_URL; else process.env.ODDS_QWEN_URL = original; });
  const prompt = "@odds what's your take?";
  const story = { source: "ESPN", title: "Giants claim Miller off waivers", excerpt: "Pass rusher Von Miller was claimed off waivers by the Giants.",
    url: "https://www.espn.com/nfl/story/_/id/50667780/giants-claim-pass-rusher-von-miller-waivers" };
  let content = "Analysis: The pickup gives the Giants another pass-rush option. The first thing I’d watch is whether Miller gets passing-down snaps.\nEvidence: " + story.excerpt;
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const payload = JSON.parse(request.body);
    assert.match(payload.messages[1].content, /Question: what's your take\?/);
    assert.ok(payload.messages[1].content.includes(story.excerpt));
    return Response.json({ choices: [{ message: { content } }] });
  });
  const analysis = await readStoryAnalysis(prompt, story, 7000);
  assert.equal(analysis.kind, "analysis");
  const response = storyAnalysisReply(story, analysis);
  assert.equal(response.storyAnalysis, "qwen");
  assert.equal(response.storyAnalysisProvider, "local");
  assert.match(response.points[0], /passing-down snaps/);
  assert.equal(response.marketLookup, undefined);
  assert.equal(response.evidence[0].url, story.url);

  content = 'Analysis: Watch whether Miller gets passing-down snaps. Evidence: "' + story.excerpt + '"';
  assert.equal((await readStoryAnalysis(prompt, story, 7000)).kind, "analysis");

  content = "Analysis: Miller could start for Kansas City.\nEvidence: Miller signed with Kansas City.";
  const rejected = await readStoryAnalysis(prompt, story, 7000);
  assert.deepEqual(rejected, { kind: "unavailable" });
  const fallback = storyAnalysisReply(story, rejected);
  assert.equal(fallback.storyAnalysis, "unavailable");
  assert.equal(fallback.storyAnalysisProvider, undefined);
  assert.match(fallback.points[0], /couldn’t get an answer from Qwen/);

  content = "Answer: " + story.excerpt;
  const factual = await readStoryAnalysis(prompt, story, 7000);
  assert.equal(factual.kind, "answer");
  assert.equal(storyAnalysisReply(story, factual).points[0], story.excerpt);

  content = "Unknown";
  assert.deepEqual(await readStoryAnalysis(prompt, story, 7000), { kind: "insufficient" });
});

test("a configured Groq key routes Qwen calls to the hosted 3.8 model", async (t) => {
  const before = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => { if (before === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = before; });
  t.mock.method(globalThis, "fetch", async (endpoint, request) => {
    assert.equal(endpoint.href, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(request.headers.Authorization, "Bearer test-key");
    const payload = JSON.parse(request.body);
    assert.equal(payload.model, "qwen/qwen3.8-27b");
    assert.equal(payload.reasoning_effort, "none");
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  });
  assert.deepEqual(await askQwen("Reply OK.", "test", 5000), { content: "OK", provider: "groq" });
});
const market = {
  id: "KXTEST", venue: "Kalshi", title: "Will the event happen?", outcome: "Yes", price: 0.46,
  url: "https://kalshi.com/markets/test",
};
const detail = {
  market,
  history: [{ time: now / 1000 - 3_600, price: 0.4 }, { time: now / 1000, price: 0.46 }],
  resolutionSources: [{ name: "Official result", url: "https://www.example.org/results" }],
  rules: "Resolves Yes if the official result confirms the event.",
  book: { bids: [{ price: 0.45, size: 50 }], asks: [{ price: 0.47, size: 50 }], fetchedAt: new Date(now).toISOString(), publishedAt: null },
};

test("a mention with no evidence asks for a market", () => {
  assert.equal(mentionsOdds("Thinking aloud @Odds give me a thesis"), true);
  assert.equal(mentionsOdds("Email me at me@odds.com or ask @oddsmaker"), false);
  assert.equal(answerOdds("@Odds thoughts?", null, null, now).title, "Give me a market or story");
});

test("agent grounds a thesis and exit risk in venue observations", () => {
  assert.match(answerOdds("@Odds thesis", detail, null, now).points[0], /from 40¢ to 46¢/);
  const risk = answerOdds("@Odds short risk for 20 contracts", detail, null, now);
  assert.equal(risk.title, "Exposure check");
  assert.match(risk.points[0], /100¢ is \$11\.00/);
  assert.equal(risk.evidence[1].label, "Official result");
  assert.match(answerOdds("@Odds short risk for 20 contracts", detail, null, now + 30_000).points[0], /fresh depth/);
});

test("a private ticket question prices the current direction and shows exposure in test SOL", () => {
  const reply = answerOdds("What could this cost me?", detail, null, now,
    { side: "down", contracts: 20, marginBudget: "0.00005" });
  assert.equal(reply.title, "About your planned trade");
  assert.match(reply.points.join(" "), /Short Yes would enter near 45¢ with 0.00006 test SOL/);
  assert.match(reply.points.join(" "), /above your margin budget/);
  assert.doesNotMatch(reply.points.join(" "), /\$/);
  assert.match(answerOdds("What could this cost me?", detail, null, now,
    { side: "up", contracts: null }).points.join(" "), /enter a test SOL amount/);
});

test("the Agent grounds a limit order in the user's limit and the worst fill", () => {
  const answer = answerOdds("Can my limit order fill?", detail, null, now, {
    side: "down", contracts: 20, marginBudget: "0.0001", entryLimit: 4600,
  }).points.join(" ");
  assert.match(answer, /minimum entry is 46¢/);
  assert.match(answer, /reaches 45¢.*outside your entry limit/);
  assert.doesNotMatch(answer, /would enter near/);
});

test("the headline lookup uses the named subject and puts related contracts ahead of name-only matches", () => {
  const headline = "Obama and Clinton lead tributes after billionaire investor Warren Buffett dies aged 96";
  const query = marketLookupQuery("@odds is there a market for this?", headline);
  assert.equal(query, "Warren Buffett");
  const titles = ["Will Warren Buffett be the richest person?", "Will Bill Gates be the most-searched passing?",
    "Will Warren Buffett be the most-searched passing?"];
  assert.deepEqual(rankMarkets(titles, query, headline, (title) => title).map(({ item }) => item), [titles[2], titles[0]]);
  assert.equal(wantsMarketLookup("What moved this market?"), false);
  assert.equal(wantsMarketLookup("What is the risk on this market?"), false);
  assert.equal(marketLookupPrompt("but is there?", "@Odds is there a market for this?"), "@Odds is there a market for this?");
  assert.equal(marketLookupPrompt("but is there?", "How does this market resolve?"), null);
});

test("a market lookup reports partial venue coverage without claiming the market is unavailable everywhere", () => {
  const result = answerMarketLookup({ query: "Warren Buffett", matches: [], checked: ["Polymarket"], unavailable: ["Kalshi"], related: true }, null);
  assert.equal(result.title, "No matching open markets found");
  assert.match(result.points[0], /Searched Polymarket/);
  assert.match(result.points[1], /unavailable on Kalshi/);
});

test("asking for an active market searches for the title from the linked story", () => {
  const headline = "‘Project Hail Mary’ Named Best Film Of 2026 By National Board Of Review, Also Honored For Director And Screenplay";
  const question = "is there an active market for this?";
  assert.equal(marketLookupPrompt(question), question);
  assert.equal(marketLookupQuery(question, headline), "Project Hail Mary");
  assert.equal(marketLookupQuery("Are there any live markets for this article?", headline), "Project Hail Mary");
  assert.equal(marketLookupQuery("Find active markets about Bitcoin", headline), "Bitcoin");
  assert.equal(marketLookupQuery(question), null);
});

test("headline searches keep the game or event edition when ranking market matches", () => {
  const prompt = "Find markets for this headline";
  const gta = "Why GTA 6's Unofficial PC Ports Only Run Well on High-End Machines";
  assert.equal(marketLookupQuery(prompt, gta), "GTA 6");
  const games = ["How many GTA VI units sold reported before 2027?", "GTA 5 PC sales"];
  assert.deepEqual(rankMarkets(games, "GTA 6", gta, (title) => title).map(({ item }) => item), [games[0]]);
  const music = "Hit songwriter Kamille to represent UK at Eurovision 2027";
  assert.equal(marketLookupQuery(prompt, music), "Eurovision 2027");
  assert.equal(rankMarkets(["Eurovision 2026 Winner"], "Eurovision 2027", music, (title) => title).length, 0);
});

test("forecast and self-reported bet require an exact market with rules", () => {
  const draft = { type: "Forecast", body: "", attachment: { market, rulesVersion: "verified", probability: 0 } };
  assert.equal(validateDraft(draft), null);
  assert.match(validateDraft({ ...draft, attachment: { ...draft.attachment, rulesVersion: undefined } }), /rules/);
  assert.match(validateDraft({ ...draft, attachment: { ...draft.attachment, probability: 101 } }), /probability/);
  assert.equal(validateDraft({ type: "Bet", body: "", attachment: { market, rulesVersion: "verified", side: "no", entry: 57.5 } }), null);
});

test("Qwen writes the answer and must cite supplied evidence", async (t) => {
  const original = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:3180/v1/chat/completions";
  t.after(() => { if (original === undefined) delete process.env.ODDS_QWEN_URL; else process.env.ODDS_QWEN_URL = original; });
  const answer = "Your margin absorbs the first loss. The funded deposit covers the rest up to the amount in the vault.";
  let content = JSON.stringify({ answer, factIds: [1, 2] });
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url.hostname, "127.0.0.1");
    const payload = JSON.parse(request.body);
    assert.deepEqual(JSON.parse(payload.messages[1].content), {
      question: "What does protection cover?", conversation: [],
      facts: protectionFacts.map(({ text }, index) => ({ id: index + 1, text })),
    });
    return Response.json({ choices: [{ message: { content } }] });
  });
  const reply = { title: "Protection", points: [], evidence: [] };
  const compose = () => composeAgentAnswer(reply, "What does protection cover?", protectionFacts.map(({ text }) => text), [], 5000);
  assert.deepEqual(await compose(), { ...reply, answer, explanationEngine: "qwen" });
  content = JSON.stringify({ answer: "Guaranteed returns", factIds: [99] });
  assert.equal(await compose(), null);
});

test("headline comparisons include the shared subject and exact resolution rule", () => {
  const facts = connectionFacts({ source: "Decrypt", title: "Why GTA 6's Unofficial PC Ports Only Run Well" },
    { ...market, title: "Will the PC version of GTA 6 be released?", rule: "Only an official Rockstar Games PC release qualifies." });
  assert.match(facts.find(({ id }) => id === "subject").text, /GTA 6/);
  assert.match(facts.find(({ id }) => id === "rule").text, /official Rockstar Games PC release/);
});

test("natural-language discovery is limited to a grounded query and venue-returned contracts", async (t) => {
  for (const [key, value] of Object.entries({ ODDS_QWEN_URL: "http://127.0.0.1:3180/v1/chat/completions", GEMINI_API_KEY: "test-gemini-key" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const headline = "‘Project Hail Mary’ Named Best Film Of 2026 By National Board Of Review";
  let content = "MARKET_SEARCH";
  let backupCalls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (new URL(url).hostname === "generativelanguage.googleapis.com") {
      backupCalls += 1;
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "[1,true]" }] } }] });
    }
    return Response.json({ choices: [{ message: { content } }] });
  });
  assert.equal(wantsMarketLookup("Is anyone pricing this yet?"), false);
  const story = { source: "Deadline", title: headline, url: "https://deadline.com/news" };
  assert.deepEqual(await readStoryAnalysis("Is anyone pricing this yet?", story, 5000), { kind: "market_search" });
  content = "2027 Academy Awards";
  assert.deepEqual(await readStoryAnalysis("Is anyone pricing this yet?", story, 5000), { kind: "unavailable" });

  const awards = { ...market, id: "AWARDS", title: "Will Project Hail Mary win Best Picture at the 99th Academy Awards?" };
  const revenue = { ...market, id: "REVENUE", title: "Will Project Hail Mary be the top grossing movie of 2026?" };
  const reply = answerMarketLookup({ query: "Project Hail Mary", matches: [revenue, awards], checked: ["Kalshi"], unavailable: [], related: true }, story);
  content = '[1,true]';
  const ranked = await compareStoryMarkets(reply, story, 5000);
  assert.deepEqual(ranked.markets, [awards, revenue]);
  assert.match(ranked.points[0], /99th Academy Awards.*different outcome.*Deadline/);
  assert.deepEqual(ranked.evidence, reply.evidence);
  content = "null";
  assert.deepEqual(await compareStoryMarkets(reply, story, 5000), reply);
  assert.equal(backupCalls, 0);
  content = "[99,true]";
  assert.deepEqual(await compareStoryMarkets(reply, story, 5000), ranked);
  assert.equal(backupCalls, 1);
});


test("a position thesis alert cites the exact current report and venue rule", async (t) => {
  const { assessPositionThesis } = await import("../web/lib/position-thesis-agent.ts");
  const start = Date.now() - 60_000;
  const title = "Dune 3 release moves to January";
  const rule = "Only the December opening weekend counts.";
  const market = { title: "Will Dune 3 win its December opening weekend?", outcome: "Dune 3" };
  const story = { title, excerpt: "The studio said Dune 3 will now open in January.", source: "Variety",
    url: "https://variety.com/dune-3-release", publishedAt: new Date(start + 1000).toISOString() };
  const earlier = { ...story, url: "https://variety.com/previous-release", publishedAt: new Date(start - 1000).toISOString() };
  const delayed = { ...story, url: "https://variety.com/delayed-release", title: "Dune 3 moves to March" };
  const thesis = "Dune 3 opens in December.";
  let reply = [0, "Dune 3 will now open in January.", rule, "The reported move puts the opening outside December."];
  const request = t.mock.method(globalThis, "fetch", async (url, options) => {
    const content = JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.deepEqual(content.reports.map(({ title }) => title), [story.title]);
    assert.equal(content.thesis, thesis);
    assert.equal(content.market.outcome, "Dune 3");
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] });
  });
  const prior = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:9999/v1/chat/completions";
  t.after(() => {
    if (prior === undefined) delete process.env.ODDS_QWEN_URL;
    else process.env.ODDS_QWEN_URL = prior;
  });
  const sources = [{ state: "current", items: [earlier, story] }, { state: "delayed", items: [delayed] }];
  const watch = { thesis, startedAt: start, fingerprint: null };
  const result = await assessPositionThesis(watch, { market, rules: rule }, sources);
  assert.equal(result.state, "watching");
  assert.deepEqual(result.alert, { title, source: story.source, url: story.url, publishedAt: story.publishedAt,
    quote: "Dune 3 will now open in January.", rule, reason: reply[3] });
  assert.equal(await assessPositionThesis({ ...watch, fingerprint: result.fingerprint }, { market, rules: rule }, sources), null);
  assert.equal(request.mock.callCount(), 1);
  reply = [0, "The studio cancelled the movie.", rule, "It will no longer open in December."];
  const invented = await assessPositionThesis(watch, { market, rules: rule }, sources);
  assert.equal(invented.state, "unavailable");
  assert.equal(invented.alert, null);
});

test("the thesis watcher uses Gemini after a Qwen quota failure and still checks its quotes", async (t) => {
  const { assessPositionThesis } = await import("../web/lib/position-thesis-agent.ts");
  for (const name of ["GROQ_API_KEY", "GEMINI_API_KEY"]) {
    const previous = process.env[name];
    process.env[name] = "test-key";
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  const startedAt = Date.now() - 60_000;
  const title = "The studio moved the Dune premiere to January.";
  const rules = "Only the December opening weekend counts.";
  const context = { market: { title: "Will Dune open in December?", outcome: "Yes" }, rules };
  const watch = { thesis: "Dune opens in December.", startedAt, fingerprint: null };
  const url = "https://variety.com/dune-premiere";
  const sources = [{ state: "current", items: [{ title, source: "Variety", url, publishedAt: new Date(startedAt + 1_000).toISOString() }] }];
  const hosts = [];
  let quote = title;
  t.mock.method(globalThis, "fetch", async (input) => {
    const host = new URL(input).hostname;
    hosts.push(host);
    if (host === "api.groq.com") return new Response(null, { status: 429 });
    assert.equal(host, "generativelanguage.googleapis.com");
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{
      text: JSON.stringify([0, quote, rules, "The reported move puts the opening outside December."]),
    }] } }] });
  });
  assert.equal((await assessPositionThesis(watch, context, sources)).alert?.url, url);
  assert.deepEqual(hosts, ["api.groq.com", "generativelanguage.googleapis.com"]);
  quote = "The studio reported a second fictional date.";
  assert.equal((await assessPositionThesis(watch, context, sources)).state, "unavailable");
});
