"use client";

import { decodeJwt } from "jose";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AccountState } from "../lib/account-model";
import { accountRequest } from "./use-odds-account";
import { getEmailClient, getOrCreateEmailWallet } from "./privy-wallet";
import type { PrivyUser } from "./privy-wallet";

type Props = { onSignedIn: (state: AccountState) => void; setBusy: (value: boolean) => void; busy: boolean };
const providerFields = ["privy_oauth_code", "privy_oauth_state", "privy_oauth_provider", "privy_oauth_error"];

export function PrivyEmail({ appId, onSignedIn, setBusy, busy }: Props & { appId: string }) {
  const lock = useRef(false);
  const verified = useRef<PrivyUser | null>(null);
  const googleReturn = useRef(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [walletSetup, setWalletSetup] = useState(false);
  const [googleSetup, setGoogleSetup] = useState(false);

  const run = useCallback((task: () => Promise<void>, failure: () => string) => {
    if (lock.current) return;
    lock.current = true;
    setError("");
    setPending(true);
    setBusy(true);
    void task().catch(() => setError(failure()))
      .finally(() => { lock.current = false; setPending(false); setBusy(false); });
  }, [setBusy]);

  const finish = useCallback(async (user: PrivyUser) => {
    const value = getEmailClient(appId);
    const wallet = await getOrCreateEmailWallet(value, user);
    const accessToken = await value.client.getAccessToken();
    if (!accessToken || decodeJwt(accessToken).sub !== user.id) {
      verified.current = null;
      setWalletSetup(false);
      setGoogleSetup(false);
      throw new Error("The sign-in session changed.");
    }
    const state = await accountRequest({ action: "privy-finish", accessToken, wallet: wallet.address });
    if (!state.profile && !state.onboarding) throw new Error("Odds could not open your profile.");
    onSignedIn(state);
  }, [appId, onSignedIn]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("privy_oauth_code");
    const state = url.searchParams.get("privy_oauth_state");
    const provider = url.searchParams.get("privy_oauth_provider");
    if (googleReturn.current || !providerFields.some(field => url.searchParams.has(field))) return;
    googleReturn.current = true;
    providerFields.forEach(field => url.searchParams.delete(field));
    window.history.replaceState(window.history.state, "", url);
    if (!code || !state || provider && provider !== "google") {
      setError("Google sign-in was interrupted. Try again.");
      return;
    }
    run(async () => {
      const { client, ready } = getEmailClient(appId);
      await ready;
      const { user } = await client.auth.oauth.loginWithCode(code, state, "google");
      verified.current = user;
      setGoogleSetup(true);
      await finish(user);
    }, () => verified.current ? "Google verified your sign-in. Try setting up your Solana wallet again." :
      "Couldn’t sign in with Google. Try again.");
  }, [appId, finish, run]);

  function google() {
    if (busy) return;
    const user = googleSetup ? verified.current : null;
    run(async () => {
      if (user) return finish(user);
      const { client, ready } = getEmailClient(appId);
      await ready;
      if (await client.getAccessToken()) await client.auth.logout();
      const target = new URL(window.location.href);
      providerFields.forEach(field => target.searchParams.delete(field));
      target.searchParams.set("signin", "1");
      const { url } = await client.auth.oauth.generateURL("google", target.href);
      const destination = new URL(url);
      if (destination.protocol !== "https:" || !["accounts.google.com", "auth.privy.io"].includes(destination.hostname)) {
        throw new Error("Invalid Google sign-in URL.");
      }
      window.location.assign(destination.href);
    }, () => user ? "Couldn’t finish setting up your Solana wallet. Try again." : "Couldn’t open Google sign-in. Try again.");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    run(async () => {
      const { client, ready } = getEmailClient(appId);
      await ready;
      if (!codeSent) {
        if (await client.getAccessToken()) await client.auth.logout();
        await client.auth.email.sendCode(email.trim());
        setCodeSent(true);
      } else {
        const user = verified.current ?? (await client.auth.email.loginWithCode(email.trim(), code.trim())).user;
        verified.current = user;
        setWalletSetup(true);
        await finish(user);
      }
    }, () => verified.current ? "Your email was verified. Try setting up your Solana wallet again." :
      codeSent ? "Couldn’t verify that email code. Try again or request a new one." :
      "Couldn’t send the email code. Check your address and try again.");
  }

  return <form className="account-email" onSubmit={submit}>
    {googleSetup ? <button className="primary-button" type="button" disabled={busy} onClick={google}>
      {pending ? "Setting up wallet…" : "Retry wallet setup"}
    </button> : codeSent ? <>
      <p className="fine" role="status">Enter the code sent to {email.trim()}.</p>
      <label>Email code<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
        value={code} onChange={(event) => setCode(event.currentTarget.value)} required/></label>
      <button className="primary-button" type="submit" disabled={busy}>{walletSetup ? (pending ? "Setting up wallet…" : "Retry wallet setup") :
        pending ? "Checking…" : "Verify code"}</button>
      <button className="text-button" type="button" disabled={busy} onClick={() => {
        verified.current = null; setWalletSetup(false); setCodeSent(false); setCode(""); setError("");
      }}>Change email or resend code</button>
    </> : <>
      <label>Email address<input type="email" autoComplete="email" placeholder="you@example.com" maxLength={254}
        value={email} onChange={(event) => setEmail(event.currentTarget.value)} required/></label>
      <button className="primary-button" type="submit" disabled={busy}>{pending ? "Sending…" : "Continue with email"}</button>
      <button className="secondary-button" type="button" disabled={busy} onClick={google}>Continue with Google</button>
    </>}
    {error && <p className="fine account-error" role="alert">{error}</p>}
  </form>;
}
