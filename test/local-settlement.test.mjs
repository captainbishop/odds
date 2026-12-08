import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assessPositionThesis } from "../web/lib/position-thesis-agent.ts";
import { reviewThesisIntent } from "../web/lib/position-thesis-intent.ts";
import { canReplaySettlement, selectClosingMark, selectPerpExit } from "../web/lib/position-settlement.ts";
import { thesisEvidenceDigest, thesisExitCommitment, thesisTokenId } from "../web/lib/position-thesis.ts";
import { thesisRegistry } from "../web/lib/thesis-registry.ts";
import { settlementRegistry } from "../web/lib/settlement-registry.ts";

const rules = "The test market resolves Yes if the specified result occurs.";
const terms = { venue: "Kalshi", id: "KXTEST", outcome: "Yes", expires: 150,
  rulesVersion: createHash("sha256").update(rules).digest("hex") };
const wall = Date.parse("2026-12-03T12:00:00Z");
const signaled = { rules, market: { venue: terms.venue, id: terms.id, outcome: terms.outcome }, book: {
  fetchedAt: new Date(wall - 3_000).toISOString(), publishedAt: new Date(wall - 4_000).toISOString(),
  bids: [{ price: .09, size: 100 }], asks: [{ price: .11, size: 100 }],
} };

test("a close mark uses the matching book observation near the position term", () => {
  assert.deepEqual(selectClosingMark(terms, signaled, 151, wall), { mark: 1000, observed: 147, sourceTime: wall - 4_000 });
  assert.equal(selectClosingMark(terms, signaled, 130, wall), null);
  assert.equal(selectClosingMark(terms, signaled, 170, wall), null);
});

test("changed rules, final outcomes, and stale or one-sided books do not produce a close mark", () => {
  assert.equal(selectClosingMark(terms, { ...signaled, rules: "Changed" }, 150, wall), "changed");
  assert.equal(selectClosingMark(terms, { ...signaled, market: { ...signaled.market, outcome: "No" } }, 150, wall), "changed");
  assert.equal(selectClosingMark(terms, { ...signaled, venueResult: 0 }, 150, wall), null);
  assert.equal(selectClosingMark(terms, signaled, 154, wall + 35_000), null);
  assert.equal(selectClosingMark(terms, { ...signaled, book: { ...signaled.book, bids: [] } }, 150, wall), null);
  assert.equal(selectClosingMark(terms, { ...signaled, book: { ...signaled.book, bids: [{ price: .12, size: 100 }] } }, 150, wall), null);
  assert.equal(selectClosingMark(terms, { ...signaled, book: { ...signaled.book, fetchedAt: new Date(wall + 5_100).toISOString() } }, 150, wall), null);
});

test("event positions survive the old term and a protected drawdown, then exit on the first maintenance breach or the final venue result", () => {
  const perp = { ...terms, expires: 0, entry: 6000, side: "up", contracts: 10, leverage: 3 };
  const mark = (price) => ({ ...signaled, book: { ...signaled.book,
    bids: [{ price: price - .0001, size: 100 }], asks: [{ price: price + .0001, size: 100 }] } });
  assert.equal(selectClosingMark(perp, mark(.1), 20_000, wall), null);
  assert.equal(selectPerpExit(perp, mark(.1), 20_000, wall), null);
  assert.equal(selectPerpExit(perp, mark(.03), 20_000, wall), null);
  const crossing = mark(.0299);
  assert.deepEqual(selectPerpExit(perp, crossing, 20_000, wall),
    { reason: "liquidation", sample: { mark: 299, observed: 19_996, sourceTime: wall - 4_000 } });
  assert.equal(selectPerpExit(perp, crossing, 20_030, wall + 30_000), null);
  const final = { ...crossing, book: null, marketClosed: true, venueSettlementMark: 5000 };
  assert.deepEqual(selectPerpExit(perp, final, 25_000, wall),
    { reason: "resolution", sample: { mark: 5000, observed: 25_000, sourceTime: wall } });
  assert.equal(selectPerpExit(perp, { ...final, rules: "Amended" }, 25_000, wall), null);
});

test("an event position stays on the watch list and never appears in timed settlement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "odds-event-position-"));
  const path = join(dir, "settlements.sqlite");
  const registry = settlementRegistry(path);
  const vault = "11111111111111111111111111111111";
  try {
    registry.add({ vault, genesis: "local", terms: { ...terms, expires: 0 } });
    assert.deepEqual(registry.due("local", 20_000), []);
    assert.equal(registry.watch("local", 20_000, false)[0].vault, vault);
    assert.equal(registry.reserve(vault, { mark: 0, observed: 20_001, sourceTime: wall, perpExit: "resolution",
      signature: "settlement", wire: "signed", lastValidBlockHeight: "300" }), true);
    assert.equal(registry.watch("local", 20_002)[0].attempt.perpExit, "resolution");
  } finally {
    registry.close();
    await unlink(path);
    await rmdir(dir);
  }
});

test("an uncertain event exit can replay its signed transaction only while its mark is fresh", () => {
  const attempt = { mark: 299, observed: 200, sourceTime: wall,
    signature: "settlement-signature", wire: "signed-wire", lastValidBlockHeight: "270" };
  for (const perpExit of ["liquidation", "resolution"]) {
    const exit = { ...attempt, perpExit };
    assert.equal(canReplaySettlement(exit, "active", 202, wall + 2_000), true);
    assert.equal(canReplaySettlement(exit, "active", 202, wall + 60_000), false);
    assert.equal(canReplaySettlement(exit, "active", 260, wall + 2_000), false);
    assert.equal(canReplaySettlement(exit, "refundable", 202, wall + 2_000), false);
  }
  assert.equal(canReplaySettlement(attempt, "active", 202, wall + 2_000), false);
  assert.equal(canReplaySettlement(attempt, "settling", 202, wall + 2_000), true);
});

test("a pre-maturity sample and one signed attempt survive restarts and competing workers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "odds-settlement-"));
  const path = join(dir, "settlements.sqlite");
  let first = settlementRegistry(path);
  const second = settlementRegistry(path);
  const vault = "11111111111111111111111111111111";
  const sample = { mark: 1000, observed: 149, sourceTime: wall };
  const attempt = { ...sample, signature: "settlement-signature", wire: "signed-wire", lastValidBlockHeight: "270" };
  try {
    first.add({ vault, genesis: "local", terms });
    assert.deepEqual(second.due("wrong-network", 150), []);
    assert.deepEqual(second.due("local", 149), []);
    first.remember(vault, sample);
    first.close();
    first = settlementRegistry(path);
    assert.deepEqual(first.due("local", 150)[0].sample, sample);
    assert.equal(first.reserve(vault, attempt), true);
    assert.equal(second.reserve(vault, { ...attempt, signature: "another-signature" }), false);
    second.release(vault, { ...attempt, signature: "another-signature" });
    assert.deepEqual(second.due("local", 155)[0].attempt, attempt);
    assert.equal(first.finish(vault), true);
    assert.deepEqual(second.due("local", 200), []);
  } finally {
    first.close();
    second.close();
    await unlink(path);
    await rmdir(dir);
  }
});


test("a thesis watch survives restart and an old assessment cannot overwrite an edit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "odds-thesis-"));
  const path = join(dir, "theses.sqlite");
  let registry = thesisRegistry(path);
  const token = "a".repeat(64);
  const position = { vault: "11111111111111111111111111111111", genesis: "local", terms };
  try {
    const watch = registry.save(token, position, "The opening takes place in December.", null);
    assert.ok(watch);
    assert.equal(registry.read("b".repeat(64)), null);
    const [old] = registry.due("local", Date.now());
    registry.close();
    registry = thesisRegistry(path);
    assert.equal(registry.read(token).thesis, watch.thesis);
    const edit = registry.save(token, position, "The film keeps its opening date.", watch.revision);
    registry.record(old, Date.now(), { state: "watching", alert: { reason: "Old reply" }, fingerprint: "past" });
    assert.equal(registry.read(token).thesis, edit.thesis);
    assert.equal(registry.read(token).alert, null);
    assert.equal(registry.stop(token, watch.revision), false);
    assert.equal(registry.stop(token, edit.revision), true);
    assert.equal(registry.read(token), null);
  } finally {
    registry.close();
    await unlink(path);
    await rmdir(dir);
  }
});

test("a thesis exit uses only new reporting for the approved position and thesis", async () => {
  const directory = await mkdtemp(join(tmpdir(), "odds-thesis-exit-"));
  const path = join(directory, "watches.sqlite");
  const registry = thesisRegistry(path);
  const token = "e".repeat(64);
  const revision = "d0847007-d09e-4b6f-a627-d8181421bc3f";
  const thesis = "The release stays in December.";
  const position = { vault: "11111111111111111111111111111111", genesis: "local", terms };
  const commitment = await thesisExitCommitment(await thesisTokenId(token), revision, thesis);
  const openedAt = Math.ceil(Date.now() / 1000) * 1000 + 2_000;
  const alert = { title: "Opening moved", url: "https://example.com/opening", source: "Publisher",
    quote: "The opening moves to January.", rule: "Only December releases qualify.", reason: "January is outside the December window." };
  try {
    const saved = registry.save(token, position, thesis, null, revision);
    assert.equal(saved.state, "awaiting-open");
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, openedAt), null);
    registry.activate(registry.due("local", openedAt)[0], openedAt);
    registry.record(registry.due("local", openedAt)[0], openedAt,
      { state: "watching", fingerprint: "old", alert: { ...alert, publishedAt: new Date(openedAt - 1_000).toISOString() } });
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, openedAt), null);
    const newest = { ...alert, publishedAt: new Date(openedAt + 1_000).toISOString() };
    registry.record(registry.due("local", openedAt + 1_000)[0], openedAt + 1_000, { state: "watching", fingerprint: "new", alert: newest });
    registry.prune(openedAt + 86_400_000);
    assert.equal(registry.read(token)?.state, "watching");
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, openedAt + 1_000), await thesisEvidenceDigest(newest));
    assert.equal(await registry.closeEvidence(position.vault, "different-network", commitment, openedAt + 1_000), null);
    assert.equal(await registry.closeEvidence(position.vault, "local", "f".repeat(64), openedAt + 1_000), null);
    registry.record(registry.due("local", openedAt + 30_000)[0], openedAt + 30_000, null);
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, openedAt + 62_000), null);
    const correctedAt = openedAt + 63_000;
    registry.record(registry.due("local", correctedAt - 1)[0], correctedAt - 1,
      { state: "watching", fingerprint: "fresh-conflict", alert: newest });
    assert.ok(await registry.closeEvidence(position.vault, "local", commitment, correctedAt - 1));
    registry.record(registry.due("local", correctedAt)[0], correctedAt,
      { state: "watching", fingerprint: "corrected", alert: null, review: newest });
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, correctedAt), null);
    assert.equal(registry.read(token)?.alert, null);
    assert.deepEqual(registry.read(token)?.review, newest);
  } finally {
    registry.close();
    await unlink(path);
    await rmdir(directory);
  }
});

test("a closed thesis receipt can still retrieve the exact report after its watch is pruned", async () => {
  const directory = await mkdtemp(join(tmpdir(), "odds-thesis-receipt-"));
  const path = join(directory, "watches.sqlite");
  let registry = thesisRegistry(path);
  const token = "c".repeat(64);
  const revision = "d0847007-d09e-4b6f-a627-d8181421bc3f";
  const thesis = "Exit if the league confirms the final has moved outside December.";
  const position = { vault: "11111111111111111111111111111111", genesis: "local", terms };
  const commitment = await thesisExitCommitment(await thesisTokenId(token), revision, thesis);
  const openedAt = Date.now() + 2_000;
  const checkedAt = openedAt + 2_000;
  const alert = { title: "The league publishes a new final date", url: "https://example.com/final", source: "League",
    quote: "The final will take place in January.", rule: "Only the December final counts.", reason: "The league confirmed the move.",
    publishedAt: new Date(openedAt + 1_000).toISOString() };
  try {
    registry.save(token, position, thesis, null, revision);
    registry.activate(registry.due("local", openedAt)[0], openedAt);
    registry.record(registry.due("local", checkedAt)[0], checkedAt, { state: "watching", fingerprint: "report", alert });
    const digest = await thesisEvidenceDigest(alert);
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, checkedAt, "d".repeat(64)), null);
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, checkedAt, digest), digest);
    registry.record(registry.due("local", checkedAt + 1_000)[0], checkedAt + 1_000,
      { state: "watching", fingerprint: "reports-changed", alert: null });
    registry.record(registry.due("local", checkedAt + 2_000)[0], checkedAt + 2_000, { state: "ended", fingerprint: null, alert: null });
    registry.prune(checkedAt + 86_400_000);
    assert.equal(registry.read(token), null);
    registry.close();
    registry = thesisRegistry(path);
    assert.deepEqual(await registry.readExitEvidence(token, digest), alert);
    assert.equal(await registry.readExitEvidence("e".repeat(64), digest), null);
    assert.equal(await registry.readExitEvidence(token, "d".repeat(64)), null);
    assert.equal(await registry.closeEvidence(position.vault, "local", commitment, checkedAt + 3_000, digest), null);
  } finally {
    registry.close();
    await unlink(path);
    await rmdir(directory);
  }
});

test("the thesis worker distinguishes no relevant coverage from a checked exit condition", async (t) => {
  const previous = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:9999/v1/chat/completions";
  t.after(() => {
    if (previous === undefined) delete process.env.ODDS_QWEN_URL;
    else process.env.ODDS_QWEN_URL = previous;
  });
  const startedAt = Date.now() - 30_000;
  const watch = { thesis: "Exit if Bitcoin Core confirms post-quantum protection for BTC.", startedAt, fingerprint: null };
  const rule = "The target upgrade must be in use on the production network by year end.";
  const context = { market: { title: "Will the target upgrade ship before year end?", outcome: "Yes" }, rules: rule };
  const story = { source: "Publisher", title: "Bitcoin Core confirms protocol-wide quantum protection is active",
    url: "https://example.com/bitcoin-core", publishedAt: new Date(startedAt + 1_000).toISOString() };
  const earlier = { ...story, url: "https://example.com/earlier", publishedAt: new Date(startedAt - 1_000).toISOString() };
  const unrelated = { ...story, title: "Gold climbs on central bank demand", url: "https://example.com/gold" };
  let evidence = story;
  let resultShape = [0, story.title, rule, "The stated exit condition was met on the production network."];
  const model = t.mock.method(globalThis, "fetch", async (_url, request) => {
    const [system, input] = JSON.parse(request.body).messages;
    assert.match(system.content, /explicit exit condition/i);
    assert.deepEqual(JSON.parse(input.content).reports.map(item => item.title), [evidence.title]);
    return Response.json({ choices: [{ message: { content: JSON.stringify(resultShape) } }] });
  });
  const result = await assessPositionThesis(watch, context, [{ state: "current", items: [earlier, unrelated] }]);
  assert.equal(result.state, "no-reports");
  assert.equal(result.alert, null);
  assert.equal(model.mock.callCount(), 0);
  const checked = await assessPositionThesis(watch, context, [{ state: "current", items: [story, earlier, unrelated] }]);
  assert.equal(checked.alert?.quote, story.title);
  assert.equal(model.mock.callCount(), 1);

  evidence = { ...story, title: "Researchers send one quantum-safe Bitcoin transaction" };
  resultShape = ["review", 0, evidence.title, rule, "The reported transaction shows a successful test. Protocol-wide activation still needs confirmation."];
  const reviewed = await assessPositionThesis(watch, context, [{ state: "current", items: [evidence] }]);
  assert.equal(reviewed.alert, null);
  assert.equal(reviewed.review?.quote, evidence.title);
  assert.match(reviewed.review?.reason, /activation still needs confirmation/);
});

test("Odds asks which event should trigger an exit when the trader’s words can mean two different milestones", async (t) => {
  const previous = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:9999/v1/chat/completions";
  t.after(() => {
    if (previous === undefined) delete process.env.ODDS_QWEN_URL;
    else process.env.ODDS_QWEN_URL = previous;
  });
  const thesis = "If any bitcoin dev confirms post quantum protection for btc";
  const market = "Will Bitcoin adopt post-quantum protection by 2027?";
  const answer = {
    kind: "clarify", question: "Would a verified test transaction count, or do you mean a protocol upgrade?",
    choices: [
      { label: "A verified test transaction", condition: "Exit if a Bitcoin developer verifies a quantum-safe transaction on mainnet." },
      { label: "Protocol-wide activation", condition: "Exit if Bitcoin Core confirms activation of protocol-wide post-quantum protection." },
    ],
  };
  let response = answer;
  t.mock.method(globalThis, "fetch", async (_url, input) => {
    assert.deepEqual(JSON.parse(JSON.parse(input.body).messages[1].content), { thesis, market });
    return Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] });
  });
  assert.deepEqual(await reviewThesisIntent(thesis, market), answer);
  response = { ...answer, choices: [answer.choices[0], answer.choices[0]] };
  assert.equal(await reviewThesisIntent(thesis, market), null);
});

test("Odds offers observable choices for a future exit after the first model asks for a specific headline", async (t) => {
  const previous = { url: process.env.ODDS_QWEN_URL, gemini: process.env.GEMINI_API_KEY };
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:9999/v1/chat/completions";
  process.env.GEMINI_API_KEY = "test-thesis-key";
  t.after(() => {
    if (previous.url === undefined) delete process.env.ODDS_QWEN_URL;
    else process.env.ODDS_QWEN_URL = previous.url;
    if (previous.gemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previous.gemini;
  });
  const thesis = "If any headline slows down fast development maybe by reducing the threat of quantum attacks";
  const market = "Will Bitcoin get a quantum-resistant upgrade by the end of 2026?";
  const choices = {
    kind: "clarify", question: "Does the cause matter for this exit?",
    choices: [
      { label: "Any confirmed delay", condition: "Exit if reporting confirms a delay to Bitcoin’s quantum-resistant upgrade." },
      { label: "Delay tied to lower quantum risk", condition: "Exit if reporting confirms a delay to Bitcoin’s quantum-resistant upgrade and attributes it to a lower assessed risk of quantum attacks." },
    ],
  };
  const model = t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).hostname === "generativelanguage.googleapis.com") {
      assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), { thesis, market });
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
        kind: "clarify-cause", event: "a delay to Bitcoin’s quantum-resistant upgrade", cause: "a lower assessed risk of quantum attacks",
        eventLabel: "Any confirmed delay", causeLabel: "Delay tied to lower quantum risk",
      }) }] } }] });
    }
    assert.deepEqual(JSON.parse(body.messages[1].content), { thesis, market });
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      kind: "clarify", question: "Which specific headline or event do you want to monitor as the exit condition?", choices: [],
    }) } }] });
  });
  assert.deepEqual(await reviewThesisIntent(thesis, market), choices);
  assert.equal(model.mock.callCount(), 2);
});

test("Odds returns the reviewable exit rule alongside its explanation", async (t) => {
  const previous = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:9999/v1/chat/completions";
  t.after(() => {
    if (previous === undefined) delete process.env.ODDS_QWEN_URL;
    else process.env.ODDS_QWEN_URL = previous;
  });
  const thesis = "I’m out if the election commission formally moves the vote past June 30.";
  const market = "Will the election take place by June 30?";
  const answer = {
    kind: "clear", condition: "Exit if the election commission formally moves the vote past June 30.",
    explanation: "An official statement moving the election past June 30 would qualify.",
  };
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.deepEqual(JSON.parse(JSON.parse(init.body).messages[1].content), { thesis, market });
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
  });
  assert.deepEqual(await reviewThesisIntent(thesis, market), answer);
});

test("a missing participant asks for a detail without offering a signable placeholder", async (t) => {
  const previous = process.env.ODDS_QWEN_URL;
  process.env.ODDS_QWEN_URL = "http://127.0.0.1:9999/v1/chat/completions";
  t.after(() => {
    if (previous === undefined) delete process.env.ODDS_QWEN_URL;
    else process.env.ODDS_QWEN_URL = previous;
  });
  const question = "Which striker must the club confirm is out?";
  let response = { kind: "clarify", question, choices: [] };
  const thesis = "Bail if the striker is out";
  const market = "Will Milan win the league final?";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] }));
  assert.deepEqual(await reviewThesisIntent(thesis, market), { kind: "clarify", question, choices: [] });
  response = { ...response, choices: [
    { label: "Specific player", condition: "Exit if [Specific Player Name] is confirmed out." },
    { label: "Any striker", condition: "Exit if any starting striker is confirmed out." },
  ] };
  assert.deepEqual(await reviewThesisIntent(thesis, market), { kind: "clarify", question, choices: [] });
});
