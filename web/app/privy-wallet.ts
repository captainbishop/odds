"use client";

import Privy, { LocalStorage, generateWalletIdempotencyKey, getAllUserEmbeddedSolanaWallets, getEntropyDetailsFromAccount,
  getUserEmbeddedEthereumWallet, getUserEmbeddedSolanaWallet } from "@privy-io/js-sdk-core";
import { getTransactionEncoder, isAddress } from "@solana/kit";
import type { OddsWallet } from "../lib/odds-wallet";
import { verifyWalletSignature } from "../lib/odds-wallet";

export type PrivyUser = Awaited<ReturnType<Privy["user"]["refreshUser"]>>["user"];
let session: { appId: string; client: Privy; ready: Promise<void>; frame?: Promise<() => void> } | undefined;

export function getEmailClient(appId: string) {
  if (session?.appId === appId) return session;
  const client = new Privy({ appId, storage: new LocalStorage(), sessions: { cookieWriteBehavior: "never" } });
  const ready = client.initialize().catch((error) => {
    if (session?.client === client) session = undefined;
    throw error;
  });
  session = { appId, client, ready };
  return session;
}

function secureFrame(value: ReturnType<typeof getEmailClient>) {
  value.frame ??= (async () => {
    const url = new URL(await value.client.embeddedWallet.getURLAsync());
    if (url.origin !== "https://auth.privy.io") throw new Error("The Odds wallet could not reach Privy.");
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "Privy wallet";
    frame.src = url.href;
    frame.allow = "publickey-credentials-get; publickey-credentials-create";
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.origin !== url.origin) return;
      try {
        const message = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (typeof message?.event === "string" && message.event.startsWith("privy:")) value.client.embeddedWallet.onMessage(message);
      } catch { /* Ignore unrelated secure-frame messages. */ }
    };
    window.addEventListener("message", onMessage);
    value.client.setMessagePoster({
      postMessage: (message, _target, transfer) => {
        frame.contentWindow?.postMessage(message, url.origin, transfer ? [transfer] : []);
      },
      reload: () => { frame.src = url.href; },
    });
    document.body.append(frame);
    return () => { window.removeEventListener("message", onMessage); frame.remove(); };
  })();
  return value.frame;
}

export async function getOrCreateEmailWallet(value: ReturnType<typeof getEmailClient>, user: PrivyUser) {
  const { user: active } = await value.client.user.refreshUser();
  if (active.id !== user.id) throw new Error("The email session changed. Request a new code.");
  const existing = getUserEmbeddedSolanaWallet(active);
  if (existing) return existing;
  await secureFrame(value);
  const { wallet } = await value.client.embeddedWallet.createSolanaWallet({
    ethereumAccount: getUserEmbeddedEthereumWallet(active) ?? undefined,
    idempotencyKey: await generateWalletIdempotencyKey(active.id, "solana"),
  });
  return wallet;
}

export function emailOddsWallet(appId: string, address: string): OddsWallet | null {
  if (!isAddress(address)) return null;
  return { address, async sign(transaction) {
    if (!Object.hasOwn(transaction.signatures, address)) throw new Error("This wallet is not a signer for the reviewed transaction.");
    const value = getEmailClient(appId);
    await value.ready;
    const { user } = await value.client.user.refreshUser().catch(() => {
      throw new Error("Sign in again with your email to approve this transaction.");
    });
    const wallet = getAllUserEmbeddedSolanaWallets(user).find((candidate) => candidate.address === address);
    if (!wallet || session !== value) throw new Error("This email session does not control the selected wallet.");
    const { entropyId, entropyIdVerifier } = getEntropyDetailsFromAccount(wallet);
    await secureFrame(value);
    const provider = await value.client.embeddedWallet.getSolanaProvider(wallet, entropyId, entropyIdVerifier);
    const { signedTransaction } = await provider.request({ method: "signTransaction",
      params: { transaction: Uint8Array.from(getTransactionEncoder().encode(transaction)) } });
    if (session !== value) throw new Error("The email session changed. Review the transaction again.");
    return verifyWalletSignature(address, transaction, signedTransaction);
  } };
}

export async function endEmailSession(appId: string) {
  const value = getEmailClient(appId);
  await value.ready.catch(() => undefined);
  try { await value.client.auth.logout(); }
  finally {
    if (session === value) session = undefined;
    (await value.frame?.catch(() => undefined))?.();
  }
}
