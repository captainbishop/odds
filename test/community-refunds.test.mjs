import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { communityProgram, createCommunityInstruction, resolutionWindow } from "../web/lib/community-market.ts";
import { runCommunityRefunds } from "../web/lib/community-refunds.ts";
import { DEVNET_GENESIS } from "../web/lib/wallet-chain.ts";

const require = createRequire(new URL("../web/package.json", import.meta.url));
const kit = require("@solana/kit");
const addr = byte => kit.getBase58Decoder().decode(new Uint8Array(32).fill(byte));
const rpcValue = value => ({ context: { slot: 100 }, value });
const closes = 1_800_000_000;
const deadline = closes + resolutionWindow;

async function match(nonce) {
  const creator = addr(2), taker = addr(3), resolver = addr(4);
  const { market, instruction, rentSize } = await createCommunityInstruction(creator, {
    question: "Will the event occur?", rule: "Yes if the official source confirms it.",
    source: "https://example.com/resolution", resolver, closes, creatorYes: true,
    creatorStake: "40000", takerStake: "60000",
  }, closes - 1, nonce);
  const bytes = Buffer.alloc(rentSize);
  bytes.write("ODDSCM01", 0);
  bytes[8] = 1;
  bytes[9] = 1;
  Buffer.from(instruction.data.subarray(1, 17)).copy(bytes, 10);
  Buffer.from(instruction.data.subarray(18, 34)).copy(bytes, 26);
  const encode = kit.getAddressEncoder();
  Buffer.from(encode.encode(creator)).copy(bytes, 42);
  Buffer.from(encode.encode(resolver)).copy(bytes, 74);
  Buffer.from(encode.encode(taker)).copy(bytes, 106);
  Buffer.from(instruction.data.subarray(34)).copy(bytes, 138);
  const account = {
    owner: communityProgram, executable: false, lamports: 1_400_000n, rentEpoch: 0n,
    space: BigInt(rentSize), data: [bytes.toString("base64"), "base64"],
  };
  return { pubkey: market, account, creator, taker };
}

function rpcFixture(fixture) {
  const transactions = [];
  const state = { now: deadline - 1, status: null, height: 100n, balance: 20_000_000n, fee: 5_000n, genesis: DEVNET_GENESIS, failSend: false };
  const call = fn => (...args) => ({ send: async () => fn(...args) });
  const rpc = {
    getGenesisHash: call(() => state.genesis),
    getSlot: call(() => 100n),
    getBlockTime: call(() => BigInt(state.now)),
    getProgramAccounts: call(program => { assert.equal(program, communityProgram); return [fixture]; }),
    getAccountInfo: call(address => { assert.equal(address, fixture.pubkey); return rpcValue(fixture.account); }),
    getLatestBlockhash: call(() => rpcValue({ blockhash: addr(7), lastValidBlockHeight: 150n })),
    getBalance: call(() => rpcValue(state.balance)),
    getFeeForMessage: call(() => rpcValue(state.fee)),
    getSignatureStatuses: call(() => rpcValue([state.status])),
    getBlockHeight: call(() => state.height),
    sendTransaction: call(wire => {
      transactions.push(wire);
      if (state.failSend) throw new Error("The RPC did not acknowledge the transaction");
      return kit.getSignatureFromTransaction(kit.getTransactionDecoder().decode(Buffer.from(wire, "base64")));
    }),
  };
  return { rpc, state, transactions };
}

test("the refund keeper waits until the chain deadline and signs only the immutable recipients", async () => {
  const fixture = await match(1n);
  const { rpc, state, transactions } = rpcFixture(fixture);
  const payer = await kit.generateKeyPairSigner();
  const events = [];
  const log = event => events.push(event);
  assert.equal(await runCommunityRefunds(rpc, payer, log, undefined, fixture.pubkey), undefined);
  assert.equal(transactions.length, 0);
  assert.equal(events.at(-1).status, "waiting-for-refund-window");
  assert.equal(events.at(-1).refundAt, new Date(deadline * 1_000).toISOString());

  state.genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2d";
  await assert.rejects(() => runCommunityRefunds(rpc, payer, log), /unexpected network/);
  assert.equal(transactions.length, 0);
  state.genesis = DEVNET_GENESIS;

  state.now = deadline;
  const pending = await runCommunityRefunds(rpc, payer, log);
  assert.equal(pending.market, fixture.pubkey);
  assert.equal(transactions.length, 1);
  const tx = kit.getTransactionDecoder().decode(Buffer.from(transactions[0], "base64"));
  const message = kit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  assert.deepEqual(Object.keys(tx.signatures), [payer.address]);
  assert.equal(message.staticAccounts[0], payer.address);
  const [instruction] = message.instructions;
  assert.equal(message.staticAccounts[instruction.programAddressIndex], communityProgram);
  assert.deepEqual(instruction.accountIndices.map(i => message.staticAccounts[i]), [
    fixture.pubkey, fixture.creator, fixture.taker,
  ]);
  assert.deepEqual([...instruction.data], [4]);
  assert.equal(events.at(-1).status, "refund-submitted");
});

test("an uncertain refund reuses its signed transaction until confirmation and protects the fee payer reserve", async () => {
  const fixture = await match(2n);
  const { rpc, state, transactions } = rpcFixture(fixture);
  const payer = await kit.generateKeyPairSigner();
  const events = [];
  const log = event => events.push(event);
  state.now = deadline;
  state.balance = 10_000_000n;
  assert.equal(await runCommunityRefunds(rpc, payer, log), undefined);
  assert.equal(events.at(-1).status, "refund-fee-budget");
  assert.equal(transactions.length, 0);

  state.balance = 20_000_000n;
  state.fee = 10_001n;
  assert.equal(await runCommunityRefunds(rpc, payer, log), undefined);
  assert.equal(events.at(-1).status, "refund-fee-budget");
  assert.equal(transactions.length, 0);

  state.fee = 5_000n;
  state.failSend = true;
  const pending = await runCommunityRefunds(rpc, payer, log);
  assert.equal(events.at(-1).status, "refund-awaiting-confirmation");
  state.failSend = false;
  assert.equal(await runCommunityRefunds(rpc, payer, log, pending), pending);
  assert.equal(transactions[0], transactions[1]);
  state.status = { confirmationStatus: "finalized", err: null };
  assert.equal(await runCommunityRefunds(rpc, payer, log, pending), undefined);
  assert.equal(events.at(-1).status, "refund-confirmed");
  assert.equal(transactions.length, 2);
});
