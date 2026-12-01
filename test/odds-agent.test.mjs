import test from "node:test";
import assert from "node:assert/strict";
import { answerOdds, mentionsOdds } from "../web/lib/odds-agent.ts";
import { validateDraft } from "../web/lib/community.ts";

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

test("forecast and self-reported bet require an exact market with rules", () => {
  const draft = { type: "Forecast", body: "", attachment: { market, rulesVersion: "verified", probability: 0 } };
  assert.equal(validateDraft(draft), null);
  assert.match(validateDraft({ ...draft, attachment: { ...draft.attachment, rulesVersion: undefined } }), /rules/);
  assert.match(validateDraft({ ...draft, attachment: { ...draft.attachment, probability: 101 } }), /probability/);
  assert.equal(validateDraft({ type: "Bet", body: "", attachment: { market, rulesVersion: "verified", side: "no", entry: 57.5 } }), null);
});
