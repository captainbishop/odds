import {
  appendTransactionMessageInstruction, assertIsFullySignedTransaction, compileTransaction, createNoopSigner, createSolanaRpc, createTransactionMessage,
  getBase64Decoder, getBase64EncodedWireTransaction,
  getSignatureFromTransaction, isAddress, lamports, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address, Signature } from "@solana/kit";
import type { OddsWallet } from "./odds-wallet";
import { getTransferSolInstruction } from "@solana-program/system";
import type { PendingTransfer } from "./wallet-store";

export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PUBLIC_GENESIS = new Set([DEVNET_GENESIS, "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2d", "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY"]);

export const localWallet = process.env.NEXT_PUBLIC_ODDS_WALLET_NETWORK === "localnet";
export const walletNetwork = localWallet ? "Localnet" : "Devnet";
export const walletScope = localWallet ? "localnet" : "devnet";
const localRpc = "http://127.0.0.1:8896";
export const walletRpc = createSolanaRpc(localWallet ? localRpc : "https://api.devnet.solana.com");
const rpc = walletRpc;
const oneSol = 1_000_000_000n;

export const rpcOptions = () => ({ abortSignal: AbortSignal.timeout(8_000) });

export function formatSol(value: bigint) {
  const decimal = (value % oneSol).toString().padStart(9, "0").replace(/0+$/, "");
  return (value / oneSol).toString() + (decimal ? "." + decimal : "");
}

export function parseSol(input: string): bigint | null {
  const value = input.trim();
  if (!/^\d{1,10}(?:\.\d{1,9})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole) * oneSol + BigInt(fraction.padEnd(9, "0"));
  return amount > 0n ? amount : null;
}

export async function verifiedGenesis(client = walletRpc) {
  if (localWallet && typeof window !== "undefined" &&
      window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1") {
    throw new Error("Open the local wallet from localhost.");
  }
  const genesis = await client.getGenesisHash().send(rpcOptions());
  if (localWallet ? PUBLIC_GENESIS.has(genesis) : genesis !== DEVNET_GENESIS) {
    throw new Error("Solana returned an unexpected network. Wallet actions are paused.");
  }
  return genesis;
}

export async function readWalletSnapshot(owner: Address) {
  const genesis = await verifiedGenesis();
  const [balance, activity] = await Promise.allSettled([
    rpc.getBalance(owner, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getSignaturesForAddress(owner, { limit: 8, commitment: "confirmed" }).send(rpcOptions()),
  ]);
  return {
    genesis,
    balance: balance.status === "fulfilled" ? balance.value.value : null,
    activity: activity.status === "fulfilled" ? activity.value : null,
  };
}
export type WalletSnapshot = Awaited<ReturnType<typeof readWalletSnapshot>>;

export async function prepareTransfer(owner: Address, recipient: string, input: string) {
  if (!isAddress(recipient)) throw new Error("Enter a valid Solana address.");
  if (recipient === owner) throw new Error("Choose a different recipient.");
  const amount = parseSol(input);
  if (amount === null) throw new Error("Enter a positive SOL amount with up to 9 decimal places.");
  const genesis = await verifiedGenesis();
  const [latest, balance, recipientAccount] = await Promise.all([
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(owner, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(recipient, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (recipientAccount.value === 0n) {
    const minimum = await rpc.getMinimumBalanceForRentExemption(0n).send(rpcOptions());
    if (amount < minimum) throw new Error("A new recipient needs at least " + formatSol(minimum) + " SOL.");
  }
  const message = appendTransactionMessageInstruction(
    getTransferSolInstruction({ source: createNoopSigner(owner), destination: recipient, amount: lamports(amount) }),
    setTransactionMessageLifetimeUsingBlockhash(latest.value,
      setTransactionMessageFeePayer(owner, createTransactionMessage({ version: 0 }))),
  );
  const transaction = compileTransaction(message);
  const encoded = getBase64Decoder().decode(transaction.messageBytes);
  const fee = (await rpc.getFeeForMessage(encoded as Parameters<typeof rpc.getFeeForMessage>[0],
    { commitment: "confirmed" }).send(rpcOptions())).value;
  if (fee === null) throw new Error("The network fee is unavailable. Review again.");
  if (amount + fee > balance.value) throw new Error("Your test SOL balance is too low for this transfer and its network fee.");
  return { transaction, genesis, recipient, amount, fee, lastValidBlockHeight: latest.value.lastValidBlockHeight, owner, network: walletNetwork };
}
export type TransferReview = Awaited<ReturnType<typeof prepareTransfer>>;

export async function signTransfer(review: TransferReview, signer: OddsWallet) {
  if (signer.address !== review.owner) throw new Error("The wallet changed. Review the transfer again.");
  const genesis = await verifiedGenesis();
  if (genesis !== review.genesis) throw new Error("The network changed. Review the transfer again.");
  const [height, balance] = await Promise.all([
    rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(review.owner, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (height >= review.lastValidBlockHeight) throw new Error("The review expired. Review the transfer again.");
  if (balance.value < review.amount + review.fee) throw new Error("Your balance changed. Review the transfer again.");
  const signed = await signer.sign(review.transaction);
  assertIsFullySignedTransaction(signed);
  return { wire: getBase64EncodedWireTransaction(signed), signature: getSignatureFromTransaction(signed) };
}

export async function broadcastTransfer(wire: Awaited<ReturnType<typeof signTransfer>>["wire"], expected: Signature, client = walletRpc) {
  const actual = await client.sendTransaction(wire, {
    encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 2n,
  }).send(rpcOptions());
  if (actual !== expected) throw new Error("The network returned an unexpected signature.");
}

export async function transferStatus(transfer: PendingTransfer) {
  if (await verifiedGenesis() !== transfer.genesis) return "old-network";
  const { value: [status] } = await rpc.getSignatureStatuses([transfer.signature], { searchTransactionHistory: true }).send(rpcOptions());
  if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return status.err ? "failed" : "confirmed";
  if (status) return "pending";
  const height = await rpc.getBlockHeight({ commitment: "finalized" }).send(rpcOptions());
  return height > transfer.lastValidBlockHeight ? "expired" : "pending";
}

export async function fundLocalWallet(owner: Address) {
  if (!localWallet) throw new Error("The local faucet is available on Localnet.");
  await verifiedGenesis();
  return rpc.requestAirdrop(owner, lamports(oneSol), { commitment: "confirmed" }).send(rpcOptions());
}

export async function requestFaucetGrant(owner: Address) {
  const response = await fetch("/api/wallet/faucet", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner }), signal: AbortSignal.timeout(25_000) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error ?? "The Odds faucet is unavailable. Try again shortly.");
  return result.claimed === true;
}

export function explorerLink(kind: "address" | "tx", id: string) {
  if (localWallet) return null;
  return "https://explorer.solana.com/" + kind + "/" + encodeURIComponent(id) + "?cluster=devnet";
}
