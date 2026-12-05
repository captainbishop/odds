"use client";

import Privy, { LocalStorage, generateWalletIdempotencyKey, getAllUserEmbeddedSolanaWallets, getEntropyDetailsFromAccount,
  getUserEmbeddedEthereumWallet, getUserEmbeddedSolanaWallet } from "@privy-io/js-sdk-core";
import { getTransactionEncoder, isAddress } from "@solana/kit";
import { decodeJwt } from "jose";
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

async function getOrCreateEmailWallet(value: ReturnType<typeof getEmailClient>, user: PrivyUser) {
  const existing = getUserEmbeddedSolanaWallet(user);
  if (existing) return existing;
  if (value.client.app.getConfig()?.embedded_wallet_config.mode !== "user-controlled-server-wallets-only") await secureFrame(value);
  const { wallet } = await value.client.embeddedWallet.createSolanaWallet({
    ethereumAccount: getUserEmbeddedEthereumWallet(user) ?? undefined,
    idempotencyKey: await generateWalletIdempotencyKey(user.id, "solana"),
  });
  return wallet;
}

export async function preparePrivyWallet(appId: string, signedInUser?: PrivyUser) {
  const value = getEmailClient(appId);
  await value.ready;
  const token = await value.client.getAccessToken();
  if (!token) throw new Error("Sign in with Google or email again to set up your wallet.");
  const subject = decodeJwt(token).sub;
  const user = signedInUser ?? (await value.client.user.refreshUser()).user;
  if (user.id !== subject) throw new Error("Your sign-in changed. Please sign in again.");

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const wallet = await Promise.race([
      getOrCreateEmailWallet(value, user),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 8_000); }),
    ]).catch(() => null);
    const accessToken = await value.client.getAccessToken();
    if (session !== value || !accessToken || decodeJwt(accessToken).sub !== subject) {
      throw new Error("Your sign-in changed. Please sign in again.");
    }
    return { accessToken, wallet: wallet?.address };
  } finally {
    clearTimeout(timer);
  }
}

export function emailOddsWallet(appId: string, address: string): OddsWallet | null {
  if (!isAddress(address)) return null;
  return { address, async sign(transaction) {
    if (!Object.hasOwn(transaction.signatures, address)) throw new Error("This wallet is not a signer for the reviewed transaction.");
    const value = getEmailClient(appId);
    await value.ready;
    const { user } = await value.client.user.refreshUser().catch(() => {
      throw new Error("Sign in with Google or email again to approve this transaction.");
    });
    const wallet = getAllUserEmbeddedSolanaWallets(user).find((candidate) => candidate.address === address);
    if (!wallet || session !== value) throw new Error("This sign-in does not control the selected wallet.");
    const { entropyId, entropyIdVerifier } = getEntropyDetailsFromAccount(wallet);
    await secureFrame(value);
    const provider = await value.client.embeddedWallet.getSolanaProvider(wallet, entropyId, entropyIdVerifier);
    const { signedTransaction } = await provider.request({ method: "signTransaction",
      params: { transaction: Uint8Array.from(getTransactionEncoder().encode(transaction)) } });
    if (session !== value) throw new Error("Your sign-in changed. Review the transaction again.");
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
