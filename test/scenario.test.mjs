import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { entryPrice, entryRegistry } from "../web/lib/scenario-entry.ts";
import { scenarioReleaseEvidence } from "../web/lib/scenario-evidence.ts";
import { openingCollateral, positionCloseAmounts } from "../web/lib/position-protocol.ts";
import { checkScenarioDate, gtaScenario, pairedBook, scenarioIdentity, scenarioOutcome } from "../web/lib/scenario.ts";
import { verifiedScenarioWindow } from "../web/lib/scenario-market.ts";

test("different event families can form a window only with equivalent rules and consistent deadlines", () => {
  function source(key, date, cutoff, eventId, subject, sourceUrl = "https://example.com/official") {
    return { market: { venue: "Polymarket", id: "0x" + key.repeat(64), eventId, title: subject + " by " + date + "?", closeAt: cutoff },
      rules: 'This market will resolve to "Yes" if ' + subject + ' by ' + date + ', 11:59 PM ET. Otherwise, this market will resolve to "No".',
      resolutionSources: [{ url: sourceUrl }] };
  }
  for (const [family, event] of [["gpu-futures", "A GPU futures contract is traded"], ["museum", "A museum opens"]]) {
    const early = source("a", "December 31, 2026", "2027-01-01T04:59:00Z", family, event);
    const late = source("b", "March 31, 2027", "2027-04-01T03:59:00Z", family, event);
    const window = verifiedScenarioWindow(early, late);
    assert.equal(window?.window.start, "2027-01-01");
    assert.equal(window?.window.end, "2027-03-31");
    assert.equal(scenarioIdentity(window.id).lateId, late.market.id);
    assert.equal(checkScenarioDate("2027-01-01", "public", window.window), "inside");
    assert.equal(verifiedScenarioWindow(early, { ...late, market: { ...late.market, closeAt: "2027-04-01T04:59:00Z" } }), null);
    assert.equal(verifiedScenarioWindow(early, { ...late, market: { ...late.market, eventId: "other" } }), null);
    assert.equal(verifiedScenarioWindow(early, { ...late, rules: late.rules + " A different exception applies." }), null);
    assert.equal(verifiedScenarioWindow(early, { ...late, resolutionSources: [{ url: "https://example.com/other" }] }), null);
    const shifted = (item) => ({ ...item, rules: item.rules.replace(" by ", " after market creation and by ") });
    assert.equal(verifiedScenarioWindow(shifted(early), shifted(late)), null);
  }
});

test("only the window earns the full escrowed scenario payout", () => {
  assert.equal(scenarioOutcome(0, 1), 0);
  assert.equal(scenarioOutcome(1, 1), 1);
  assert.equal(scenarioOutcome(1, 0), 0);
  assert.equal(scenarioOutcome(0, 0), null);
  assert.equal(checkScenarioDate("2027-03-31", "public"), "outside");
  assert.equal(checkScenarioDate("2027-04-01", "public"), "inside");
  assert.equal(checkScenarioDate("2027-06-30", "public"), "inside");
  assert.equal(checkScenarioDate("2027-07-01", "public"), "outside");
  assert.equal(checkScenarioDate("2027-04-01", "closed"), "excluded");
  assert.equal(checkScenarioDate("2027-06-31", "public"), null);
  const terms = { entry: 3100, side: "up", contracts: 100, id: gtaScenario.id, venue: "Polymarket" };
  assert.deepEqual(openingCollateral(3100, "up", 100, true), { trader: 315_000n, maker: 690_000n, protection: 0n, closeFee: 5_000n });
  assert.equal(positionCloseAmounts(terms, 10_000).payout, 1_000_000n);
  assert.equal(positionCloseAmounts(terms, 0).payout, 0n);
});

test("a watched order checks the worst paired fill at full size and uses the older observation", () => {
  const now = Date.now();
  const watch = { size: 100, limit: 4000, until: now + 30_000 };
  const leg = (asks, bid, age = 0) => ({
    fetchedAt: new Date(now - age).toISOString(), publishedAt: new Date(now - age).toISOString(),
    asks, bids: [{ price: bid, size: 100 }],
  });
  const june = leg([{ price: .60, size: 100 }], .57);
  const shallow = leg([{ price: .78, size: 5 }, { price: .81, size: 95 }], .77);
  const deep = leg([{ price: .79, size: 100 }], .77);
  assert.equal(entryPrice(watch, pairedBook(shallow, june), now).status, "price-moved");
  assert.deepEqual(entryPrice(watch, pairedBook(deep, june), now), { status: "ready", entry: 3900, worst: 3900 });
  const oldJune = leg(june.asks, .57, 30_000);
  assert.equal(entryPrice(watch, pairedBook(deep, oldJune), now).status, "unavailable");
});

test("entry watches survive restarts and old scans cannot overwrite a changed watch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "odds-entry-"));
  const path = join(dir, "entry.sqlite");
  let registry = entryRegistry(path);
  const token = "b".repeat(64);
  const now = Date.now();
  try {
    const input = { size: 100, limit: 4000, until: now + 30_000 };
    registry.save(token, input);
    const [previous] = registry.due(now);
    registry.close();
    registry = entryRegistry(path);
    assert.equal(registry.read(token).revision, previous.revision);
    registry.save(token, { ...input, size: 50 });
    registry.record(previous, { status: "ready", entry: 3900, worst: 3900, evidence: null }, now);
    assert.equal(registry.read(token).status, "waiting");
    assert.equal(registry.read(token).size, 50);
    registry.stop(token);
    assert.equal(registry.read(token), null);
  } finally {
    registry.close();
    await rm(dir, { recursive: true });
  }
});

test("Qwen can locate a qualifying official statement but cannot promote a quoted fragment or a closed beta", async (t) => {
  const env = process.env;
  t.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ message: { content: JSON.stringify([0, quote, "2027-05-07"]) } }],
  }));
  t.after(() => { process.env = env; });
  process.env = { ...env, GROQ_API_KEY: "", ODDS_GROQ_API_KEY_FILE: "", ODDS_QWEN_URL: "http://127.0.0.1:9112/v1/chat/completions" };
  const now = Date.now();
  const official = "GTA VI Online will launch worldwide on May 7, 2027.";
  let quote = official;
  const report = { source: "Take-Two Interactive", title: "GTA VI schedules a launch",
    url: "https://ir.take2games.com/news-releases/fixture", publishedAt: new Date(now).toISOString(), excerpt: official };
  assert.equal((await scenarioReleaseEvidence([report], now - 1000)).date, "2027-05-07");
  assert.equal(await scenarioReleaseEvidence([{ ...report, excerpt: "We deny the claim that " + official }], now - 1000), "unavailable");
  quote = "The closed beta for GTA VI Online will launch worldwide on May 7, 2027.";
  assert.equal(await scenarioReleaseEvidence([{ ...report, excerpt: quote }], now - 1000), "unavailable");
  assert.equal(await scenarioReleaseEvidence([{ ...report, url: "https://lookalike.example/news" }], now - 1000), null);
});
