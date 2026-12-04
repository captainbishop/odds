import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  appendTransactionMessageInstructions, createAddressWithSeed, createKeyPairSignerFromBytes, createSolanaRpc, createTransactionMessage,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import { getAllocateWithSeedInstruction, getCreateAccountWithSeedInstruction, getTransferSolInstruction, SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { DEVNET_GENESIS, localWallet, rpcOptions, verifiedGenesis, walletRpc } from "./wallet-chain.ts";

const grantAmount = 50_000_000n;
const feeReserve = 10_000n;

export function faucetConfigured() {
  return Boolean(process.env.ODDS_FAUCET_KEYPAIR_FILE && (localWallet || process.env.ODDS_FAUCET_ORIGIN));
}

export function faucetOriginAllowed(request: Request) {
  const origin = request.headers.get("origin");
  if (localWallet) {
    const host = request.headers.get("host")?.toLowerCase();
    return Boolean(host && /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host) && origin === `http://${host}`);
  }
  try {
    const configured = new URL(process.env.ODDS_FAUCET_ORIGIN ?? "");
    return origin === configured.origin && (configured.protocol === "https:" ||
      (configured.protocol === "http:" && ["localhost", "127.0.0.1"].includes(configured.hostname)));
  } catch { return false; }
}

export class FaucetError extends Error {}

async function faucetAccounts(owner: Address) {
  const endpoint = !localWallet && process.env.ODDS_DEVNET_RPC_URL ? new URL(process.env.ODDS_DEVNET_RPC_URL) : null;
  if (endpoint && endpoint.protocol !== "https:") throw new Error("Devnet RPC must use HTTPS.");
  const rpc = endpoint ? createSolanaRpc(endpoint.href) : walletRpc;
  if (endpoint) {
    if (await rpc.getGenesisHash().send(rpcOptions()) !== DEVNET_GENESIS) throw new Error("Unexpected faucet network.");
  } else await verifiedGenesis();

  const bytes: unknown = JSON.parse(await readFile(process.env.ODDS_FAUCET_KEYPAIR_FILE!, "utf8"));
  if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error("Invalid faucet keypair.");
  }
  const sponsor = await createKeyPairSignerFromBytes(Uint8Array.from(bytes));
  if (sponsor.address === owner) throw new FaucetError("Use your Odds wallet address.");
  const seed = createHash("sha256").update("odds-faucet:" + owner).digest("base64url").slice(0, 32);
  const receipt = await createAddressWithSeed({ baseAddress: sponsor.address, programAddress: sponsor.address, seed });
  const readReceipt = () => rpc.getAccountInfo(receipt, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions());
  return { rpc, sponsor, seed, receipt, readReceipt };
}

export async function faucetClaimed(owner: Address) {
  const { sponsor, readReceipt } = await faucetAccounts(owner);
  return (await readReceipt()).value?.owner === sponsor.address;
}

export async function grantTestSol(owner: Address) {
  const { rpc, sponsor, seed, receipt, readReceipt } = await faucetAccounts(owner);
  const [{ value: prior }, { value: block }, { value: balance }, rent] = await Promise.all([
    readReceipt(), rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(sponsor.address, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(0n).send(rpcOptions()),
  ]);
  if (prior?.owner === sponsor.address) return { claimed: true };
  if (balance < grantAmount + rent + feeReserve) throw new FaucetError("The Odds faucet is out of test SOL.");

  // The receipt and grant commit together, so retries and multiple server instances cannot pay the same wallet twice.
  const receiptTerms = { newAccount: receipt, baseAccount: sponsor, base: sponsor.address, seed, space: 0n, programAddress: sponsor.address };
  const instructions = prior?.owner === SYSTEM_PROGRAM_ADDRESS && prior.lamports >= rent
    ? [getAllocateWithSeedInstruction(receiptTerms)]
    : [getCreateAccountWithSeedInstruction({ ...receiptTerms, payer: sponsor, amount: rent })];
  const message = appendTransactionMessageInstructions([...instructions, getTransferSolInstruction({ source: sponsor, destination: owner, amount: grantAmount })],
    setTransactionMessageLifetimeUsingBlockhash(block, setTransactionMessageFeePayerSigner(sponsor, createTransactionMessage({ version: 0 }))));
  const signed = await signTransactionMessageWithSigners(message);
  try {
    const signature = await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), {
      encoding: "base64", preflightCommitment: "confirmed", skipPreflight: false, maxRetries: 2n,
    }).send(rpcOptions());
    if (signature !== getSignatureFromTransaction(signed)) throw new Error("Unexpected faucet transaction signature.");
    return { claimed: false };
  } catch (error) {
    if ((await readReceipt()).value?.owner === sponsor.address) return { claimed: true };
    throw error;
  }
}
