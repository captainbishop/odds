"use client";

import { ChevronDown, Fingerprint, Wallet } from "lucide-react";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignMessageFeature } from "@solana/wallet-standard-features";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { useEffect, useRef, useState } from "react";
import type { AccountState } from "../lib/account-model";
import { accountRequest } from "./use-odds-account";

type WalletStandard = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
type MessageWallet = WalletStandard & { features: SolanaSignMessageFeature & {
  "standard:connect": { connect(): Promise<{ accounts: WalletStandard["accounts"] }> };
} };

function supported(wallet: WalletStandard): wallet is MessageWallet {
  return wallet.chains.some((chain) => chain.startsWith("solana:")) &&
    "standard:connect" in wallet.features && "solana:signMessage" in wallet.features;
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function AccountSignIn({ onSignedIn, manage = false }: { onSignedIn: (state: AccountState) => void; manage?: boolean }) {
  const [wallets, setWallets] = useState<MessageWallet[]>([]);
  const [showWallets, setShowWallets] = useState(false);
  const [passkeys, setPasskeys] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  useEffect(() => {
    const registry = getWallets();
    const sync = () => setWallets(registry.get().filter(supported));
    sync();
    setPasskeys(Boolean(window.PublicKeyCredential) && window.isSecureContext);
    const onAdd = registry.on("register", sync), onRemove = registry.on("unregister", sync);
    return () => { onAdd(); onRemove(); };
  }, []);

  function run(task: () => Promise<AccountState>) {
    if (lock.current) return;
    lock.current = true;
    setError("");
    setBusy(true);
    void task().then((state) => { setShowWallets(false); onSignedIn(state); })
      .catch((cause) => setError(cause instanceof Error && cause.name === "NotAllowedError"
        ? "The sign-in prompt was closed or expired." : cause instanceof Error ? cause.message : "Sign-in did not finish. Try again."))
      .finally(() => { lock.current = false; setBusy(false); });
  }

  function solana(wallet: MessageWallet) {
    run(async () => {
      const { accounts } = await wallet.features["standard:connect"].connect();
      const account = accounts.find(({ chains, features }) => chains.some((chain) => chain.startsWith("solana:")) && features.includes("solana:signMessage"));
      if (!account) throw new Error("Choose a Solana account that can sign messages.");
      const { message } = await accountRequest<{ message: string }>({ action: "solana-start", address: account.address });
      const content = new TextEncoder().encode(message);
      const [signed] = await wallet.features["solana:signMessage"].signMessage({ account, message: content });
      if (!signed || signed.signedMessage.length !== content.length || !content.every((value, i) => signed.signedMessage[i] === value)) {
        throw new Error("Your wallet changed the sign-in message. Try a different Solana wallet.");
      }
      return accountRequest({ action: "solana-finish", signature: base64url(signed.signature) });
    });
  }

  function passkey(register: boolean) {
    run(async () => {
      const browser = await import("@simplewebauthn/browser");
      if (register) {
        const { options } = await accountRequest<{ options: PublicKeyCredentialCreationOptionsJSON }>({ action: "passkey-register" });
        const response = await browser.startRegistration({ optionsJSON: options });
        return accountRequest({ action: "passkey-enroll", response });
      }
      const { options } = await accountRequest<{ options: PublicKeyCredentialRequestOptionsJSON }>({ action: "passkey-start" });
      const response = await browser.startAuthentication({ optionsJSON: options });
      return accountRequest({ action: "passkey-finish", response });
    });
  }

  return <div className="account-sign-in">
    {!manage && passkeys && <button className="account-method signin-passkey" type="button" disabled={busy}
      onClick={() => passkey(false)}><Fingerprint size={20} aria-hidden="true"/> Sign in with a passkey</button>}
    <button className="account-method" type="button" disabled={busy} aria-expanded={showWallets}
      onClick={() => setShowWallets((value) => !value)}><Wallet size={19} aria-hidden="true"/>{manage ? "Link a Solana wallet" : "Sign in with Solana"}
      <ChevronDown className="account-method-chevron" size={17} aria-hidden="true"/></button>
    {showWallets && <div className="account-wallets">
      {wallets.length ? wallets.map((wallet) => <button className="text-button" type="button" key={wallet.name} disabled={busy}
        onClick={() => solana(wallet)}>{wallet.name}</button>) : <p className="fine">Open Odds in a browser with a Solana wallet to continue.</p>}
    </div>}
    {passkeys && <>
      {manage ? <button className="account-method" type="button" disabled={busy} onClick={() => passkey(true)}>
        <Fingerprint size={19} aria-hidden="true"/> Add a passkey</button>
        : <p className="signin-register">New to Odds? <button className="text-button" type="button" disabled={busy}
          onClick={() => passkey(true)}>Create a passkey</button></p>}
    </>}
    {busy && <p className="fine" role="status">Waiting for approval…</p>}
    {error && <p className="fine account-error" role="alert">{error}</p>}
  </div>;
}
