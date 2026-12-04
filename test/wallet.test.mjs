import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSol, parseSol, walletScope } from "../web/lib/wallet-chain.ts";
import { connectedOddsWallet, signWithConnectedOddsWallet, supportsOddsTransactions } from "../web/lib/odds-wallet.ts";
import { faucetClaimed, grantTestSol } from "../web/lib/wallet-faucet.ts";

const require = createRequire(new URL("../web/package.json", import.meta.url));
const { appendTransactionMessageInstruction, blockhash, compileTransaction, createTransactionMessage, generateKeyPairSigner,
  getAddressDecoder, getAddressEncoder, getCompiledTransactionMessageDecoder, getSignatureFromTransaction, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash } = require("@solana/kit");
const { getTransferSolInstruction } = require("@solana-program/system");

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

test("the sponsored faucet signs a 0.05 test SOL grant once per wallet", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-faucet-test-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicBytes = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const sponsor = getAddressDecoder().decode(publicBytes);
  const owner = (await generateKeyPairSigner()).address;
  const keypair = join(directory, "faucet.json");
  writeFileSync(keypair, JSON.stringify([...privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32), ...publicBytes]));
  const previous = { ODDS_FAUCET_KEYPAIR_FILE: process.env.ODDS_FAUCET_KEYPAIR_FILE, ODDS_DEVNET_RPC_URL: process.env.ODDS_DEVNET_RPC_URL };
  process.env.ODDS_FAUCET_KEYPAIR_FILE = keypair;
  process.env.ODDS_DEVNET_RPC_URL = "https://rpc.odds.example";
  context.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  let sent = 0;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    const { id, method, params } = JSON.parse(options.body);
    const index = { slot: 1 };
    let result;
    if (method === "getGenesisHash") result = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
    else if (method === "getBalance") result = { context: index, value: 100_000_000 };
    else if (method === "getMinimumBalanceForRentExemption") result = 329_600;
    else if (method === "getLatestBlockhash") result = { context: index,
      value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 } };
    else if (method === "getAccountInfo") result = { context: index, value: sent ?
      { owner: sponsor, lamports: 329_600, executable: false, rentEpoch: 1, space: 0, data: ["", "base64"] } : null };
    else if (method === "sendTransaction") {
      const transaction = getTransactionDecoder().decode(Buffer.from(params[0], "base64"));
      const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
      assert.equal(message.instructions.length, 2);
      const transfer = message.instructions[1];
      const data = new DataView(transfer.data.buffer, transfer.data.byteOffset, transfer.data.byteLength);
      assert.equal(data.getUint32(0, true), 2);
      assert.equal(data.getBigUint64(4, true), 50_000_000n);
      assert.deepEqual([...transfer.accountIndices].map(position => message.staticAccounts[position]), [sponsor, owner]);
      result = getSignatureFromTransaction(transaction);
      sent++;
    } else assert.fail(method);
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  assert.deepEqual(await grantTestSol(owner), { claimed: false });
  assert.equal(await faucetClaimed(owner), true);
  assert.deepEqual(await grantTestSol(owner), { claimed: true });
  assert.equal(sent, 1);
});

test("a linked Wallet Standard account signs only the reviewed transaction on the configured network", async () => {
  const [trader, recipient, other] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
  const chain = "solana:" + walletScope;
  const account = {
    address: trader.address,
    publicKey: Uint8Array.from(getAddressEncoder().encode(trader.address)),
    chains: [chain], features: ["solana:signTransaction"],
  };
  const lifetime = { blockhash: blockhash("11111111111111111111111111111111"), lastValidBlockHeight: 1n };
  function transfer(amount) {
    return compileTransaction(appendTransactionMessageInstruction(
      getTransferSolInstruction({ source: trader, destination: recipient.address, amount }),
      setTransactionMessageLifetimeUsingBlockhash(lifetime, setTransactionMessageFeePayer(trader.address, createTransactionMessage({ version: 0 }))),
    ));
  }
  const reviewed = transfer(111n);
  let replacement;
  let signingKey = trader.keyPair;
  let switchAfterSigning = false;
  let signedOn;
  const wallet = {
    chains: [chain], accounts: [account], features: {
      "standard:connect": {},
      "solana:signTransaction": {
        supportedTransactionVersions: [0],
        async signTransaction(input) {
          signedOn = input.chain;
          assert.equal(input.account.address, trader.address);
          const original = getTransactionDecoder().decode(input.transaction);
          const transaction = replacement ?? original;
          let signed;
          if (signingKey === trader.keyPair) {
            signed = await partiallySignTransaction([signingKey], transaction);
          } else {
            const wrongSignature = new Uint8Array(await crypto.subtle.sign("Ed25519", signingKey.privateKey, transaction.messageBytes));
            signed = { ...transaction, signatures: { [trader.address]: wrongSignature } };
          }
          if (switchAfterSigning) wallet.accounts = [];
          return [{ signedTransaction: Uint8Array.from(getTransactionEncoder().encode(signed)) }];
        },
      },
    },
  };
  assert.equal(supportsOddsTransactions({ ...wallet, chains: ["solana:mainnet"] }), false);
  assert.equal(supportsOddsTransactions({ ...wallet, features: {
    ...wallet.features, "solana:signTransaction": { supportedTransactionVersions: ["legacy"] },
  } }), false);
  assert.equal(connectedOddsWallet(other.address, [wallet]), undefined);

  const signed = await signWithConnectedOddsWallet(trader.address, reviewed, [wallet]);
  assert.equal(signedOn, chain);
  assert.deepEqual(signed.messageBytes, reviewed.messageBytes);
  assert.equal(signed.signatures[trader.address].length, 64);

  replacement = transfer(222n);
  await assert.rejects(signWithConnectedOddsWallet(trader.address, reviewed, [wallet]), /does not match/);
  replacement = undefined;
  signingKey = other.keyPair;
  await assert.rejects(signWithConnectedOddsWallet(trader.address, reviewed, [wallet]), /does not match/);
  signingKey = trader.keyPair;
  switchAfterSigning = true;
  await assert.rejects(signWithConnectedOddsWallet(trader.address, reviewed, [wallet]), /account changed/);
});
