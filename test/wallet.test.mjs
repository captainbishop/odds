import test from "node:test";
import assert from "node:assert/strict";
import { formatSol, parseSol } from "../web/lib/wallet-chain.ts";

test("SOL amounts preserve lamport precision without rounding", () => {
  assert.equal(parseSol("0.000000001"), 1n);
  assert.equal(parseSol(" 1.25 "), 1_250_000_000n);
  assert.equal(formatSol(1_250_000_000n), "1.25");
  assert.equal(formatSol(1n), "0.000000001");
  assert.equal(formatSol(0n), "0");
});

test("invalid, negative, zero and fractional lamport amounts cannot be reviewed", () => {
  for (const value of ["", "0", "-1", "1e-9", "4,5", "0.0000000001", "10000000000"]) {
    assert.equal(parseSol(value), null, value);
  }
});
