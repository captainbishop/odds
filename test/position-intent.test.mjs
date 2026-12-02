import assert from "node:assert/strict";
import test from "node:test";
import { localnetReviewLink, positionIntent, previewContracts } from "../web/lib/position-intent.ts";

test("a direct mention prepares only the requested direction and size", () => {
  assert.deepEqual(positionIntent("@Odds open a short for 1,250 contracts"), { kind: "review", side: "down", contracts: 1250 });
  assert.deepEqual(positionIntent("@ODDS, could you help me go long 90?"), { kind: "review", side: "up", contracts: 90 });
  assert.deepEqual(positionIntent("@Odds prepare a long position"), { kind: "review", side: "up", contracts: null });
});

test("a private draft leaves missing, ambiguous or invalid terms unset", () => {
  assert.deepEqual(positionIntent("@Odds open a long or short for 50 contracts"), { kind: "review", side: null, contracts: 50 });
  for (const size of ["1.5", "-100", "0", "100001", "1,50"]) {
    assert.deepEqual(positionIntent("@Odds open a short for " + size + " contracts"), { kind: "review", side: "down", contracts: null });
  }
});

test("analysis mentions remain conversations and a copy request needs a receipt", () => {
  assert.equal(positionIntent("@Odds what is the risk of a short for 20 contracts?"), null);
  assert.equal(positionIntent("@Odds review this market’s rules"), null);
  assert.equal(positionIntent("@Odds review the risk of my short"), null);
  assert.equal(positionIntent("@Odds long term thesis?"), null);
  assert.equal(positionIntent("open a long for 100 contracts"), null);
  assert.deepEqual(positionIntent("@odds copy their trade"), { kind: "copy" });
});

test("Localnet review preserves the exact market, side and size through the preview link", () => {
  const draft = { market: { venue: "Kalshi", id: "KXNBAGAME-26DEC02DENPHI-PHI" }, side: "down", contracts: 100 };
  const link = new URL(localnetReviewLink("http://127.0.0.1:3086", draft));
  assert.equal(link.origin, "http://127.0.0.1:3086");
  assert.equal(link.searchParams.get("venue"), "Kalshi");
  assert.equal(link.searchParams.get("market"), draft.market.id);
  assert.equal(link.searchParams.get("side"), "short");
  assert.equal(previewContracts(link.searchParams.get("size")), 100);
  assert.equal(localnetReviewLink("https://example.com", draft), null);
  assert.equal(localnetReviewLink("http://localhost:3086", { ...draft, contracts: 0 }), null);
  assert.equal(previewContracts("1e2"), null);
});
