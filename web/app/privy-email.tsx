"use client";

import Privy from "@privy-io/js-sdk-core";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AccountState } from "../lib/account-model";
import { accountRequest } from "./use-odds-account";

type Props = { onSignedIn: (state: AccountState) => void; setBusy: (value: boolean) => void; busy: boolean };
let emailClient: { appId: string; client: Privy; ready: Promise<void> } | undefined;

function getEmailClient(appId: string) {
  if (emailClient?.appId === appId) return emailClient;
  const storage = new Map<string, unknown>();
  const client = new Privy({ appId, storage: {
    get: (key) => storage.get(key) ?? null,
    put: (key, value) => { storage.set(key, value); },
    del: (key) => { storage.delete(key); },
    getKeys: () => [...storage.keys()],
  }, sessions: { cookieWriteBehavior: "never" } });
  const ready = client.initialize().catch((error) => { emailClient = undefined; throw error; });
  emailClient = { appId, client, ready };
  return emailClient;
}

export function PrivyEmail({ appId, onSignedIn, setBusy, busy }: Props & { appId: string }) {
  const lock = useRef(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || lock.current) return;
    lock.current = true;
    setError("");
    setPending(true);
    setBusy(true);
    void (async () => {
      const { client, ready } = getEmailClient(appId);
      await ready;
      if (!codeSent) {
        if (await client.getAccessToken()) await client.auth.logout();
        await client.auth.email.sendCode(email.trim());
        setCodeSent(true);
      } else {
        await client.auth.email.loginWithCode(email.trim(), code.trim());
        const accessToken = await client.getAccessToken();
        if (!accessToken) throw new Error("Email sign-in did not return a session. Request a new code.");
        const state = await accountRequest({ action: "privy-finish", accessToken }).finally(() => client.auth.logout().catch(() => undefined));
        if (!state.profile && !state.onboarding) throw new Error("Odds could not open your profile. Try again.");
        onSignedIn(state);
      }
    })().catch(() => setError(codeSent ? "Couldn’t verify that email code. Try again or request a new one." :
      "Couldn’t send the email code. Check your address and try again."))
      .finally(() => { lock.current = false; setPending(false); setBusy(false); });
  }

  return <form className="account-email" onSubmit={submit}>
    {codeSent ? <>
      <p className="fine" role="status">Enter the code sent to {email.trim()}.</p>
      <label>Email code<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
        value={code} onChange={(event) => setCode(event.currentTarget.value)} required/></label>
      <button className="primary-button" type="submit" disabled={busy}>{pending ? "Checking…" : "Verify code"}</button>
      <button className="text-button" type="button" disabled={busy} onClick={() => { setCodeSent(false); setCode(""); setError(""); }}>Change email or resend code</button>
    </> : <>
      <label>Email address<input type="email" autoComplete="email" placeholder="you@example.com" maxLength={254}
        value={email} onChange={(event) => setEmail(event.currentTarget.value)} required/></label>
      <button className="primary-button" type="submit" disabled={busy}>{pending ? "Sending…" : "Continue with email"}</button>
    </>}
    {error && <p className="fine account-error" role="alert">{error}</p>}
  </form>;
}
