"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AccountState } from "../lib/account-model";
import { accountRequest } from "./use-odds-account";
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
    const { preparePrivyWallet } = await import("./privy-wallet");
    const walletSession = await preparePrivyWallet(appId, user);
    const state = await accountRequest({ action: "privy-finish", ...walletSession, allowPendingWallet: true }, AbortSignal.timeout(18_000));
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
      const { getEmailClient } = await import("./privy-wallet");
      const { client, ready } = getEmailClient(appId);
      await ready;
      const { user } = await client.auth.oauth.loginWithCode(code, state, "google");
      verified.current = user;
      setGoogleSetup(true);
      await finish(user);
    }, () => verified.current ? "Couldn’t finish signing in to Odds. Try again." :
      "Couldn’t sign in with Google. Try again.");
  }, [appId, finish, run]);

  function google() {
    if (busy) return;
    const user = googleSetup ? verified.current : null;
    run(async () => {
      if (user) return finish(user);
      const { getEmailClient } = await import("./privy-wallet");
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
    }, () => user ? "Couldn’t finish signing in to Odds. Try again." : "Couldn’t open Google sign-in. Try again.");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    run(async () => {
      const { getEmailClient } = await import("./privy-wallet");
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
    }, () => verified.current ? "Couldn’t finish signing in to Odds. Try again." :
      codeSent ? "Couldn’t verify that email code. Try again or request a new one." :
      "Couldn’t send the email code. Check your address and try again.");
  }

  return <form className="account-email" onSubmit={submit}>
    {googleSetup ? <button className="primary-button" type="button" disabled={busy} onClick={google}>
      {pending ? "Signing in…" : "Finish Google sign-in"}
    </button> : codeSent ? <>
      <p className="fine" role="status">Enter the code sent to {email.trim()}.</p>
      <label>Email code<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
        value={code} onChange={(event) => setCode(event.currentTarget.value)} required/></label>
      <button className="primary-button" type="submit" disabled={busy}>{walletSetup ? (pending ? "Signing in…" : "Finish sign-in") :
        pending ? "Checking…" : "Verify code"}</button>
      <button className="text-button" type="button" disabled={busy} onClick={() => {
        verified.current = null; setWalletSetup(false); setCodeSent(false); setCode(""); setError("");
      }}>Change email or resend code</button>
    </> : <>
      <button className="account-method" type="button" disabled={busy} onClick={google}>Continue with Google</button>
      <label>Email address<input type="email" autoComplete="email" placeholder="you@example.com" maxLength={254}
        value={email} onChange={(event) => setEmail(event.currentTarget.value)} required/></label>
      <button className="primary-button" type="submit" disabled={busy}>{pending ? "Sending…" : "Continue with email"}</button>
    </>}
    {error && <p className="fine account-error" role="alert">{error}</p>}
  </form>;
}
