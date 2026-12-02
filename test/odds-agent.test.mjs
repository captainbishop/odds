import test from "node:test";
import assert from "node:assert/strict";
import { answerMarketLookup, answerOdds, mentionsOdds } from "../web/lib/odds-agent.ts";
import { marketLookupPrompt, marketLookupQuery, rankMarkets, wantsMarketLookup } from "../web/lib/market-discovery.ts";
import { validateDraft } from "../web/lib/community.ts";
import { connectionFacts, explainWithQwen, explanationQuestion, protectionFacts } from "../web/lib/agent-explanation.ts";

const now = Date.parse("2026-12-01T14:00:00Z");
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

test("Qwen orders only verified evidence and invalid model output falls back", async (t) => {
  const original = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:3180/v1/chat/completions";
  t.after(() => { if (original === undefined) delete process.env.ODDS_QWEN_URL; else process.env.ODDS_QWEN_URL = original; });
  let content = '["coverage","margin"]';
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url.hostname, "127.0.0.1");
    const payload = JSON.parse(request.body);
    assert.deepEqual(JSON.parse(payload.messages[1].content), { topic: "funded protection", facts: protectionFacts });
    return Response.json({ choices: [{ message: { content } }] });
  });
  const reply = { title: "Protection", points: [], evidence: [] };
  const selected = await explainWithQwen(reply, "funded protection", protectionFacts, 5000);
  assert.equal(selected.explanationEngine, "qwen");
  assert.equal(selected.points[0], protectionFacts[1].text);
  assert.deepEqual(new Set(selected.points), new Set(protectionFacts.map(({ text }) => text)));
  content = '["coverage","guaranteed returns"]';
  const rejected = await explainWithQwen(reply, "funded protection", protectionFacts, 5000);
  assert.deepEqual(rejected, { ...reply, points: protectionFacts.map(({ text }) => text) });
});

test("headline and protection explanations have separate evidence", () => {
  assert.equal(explanationQuestion("Why does this headline match a market?"), "market connection");
  assert.equal(explanationQuestion("What does funded protection cover?"), "funded protection");
  assert.equal(explanationQuestion("Find markets for this headline"), null);
  const facts = connectionFacts({ source: "Decrypt", title: "Why GTA 6's Unofficial PC Ports Only Run Well" },
    { ...market, title: "Will the PC version of GTA 6 be released?", rule: "Only an official Rockstar Games PC release qualifies." });
  assert.match(facts.find(({ id }) => id === "subject").text, /GTA 6/);
  assert.match(facts.find(({ id }) => id === "rule").text, /official Rockstar Games PC release/);
});
