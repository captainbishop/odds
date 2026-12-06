"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AccountState } from "../lib/account-model";
import { normalizeHandle, validHandle } from "../lib/account-model";
import { AccountSignIn } from "./account-sign-in";
import { PrivyEmail } from "./privy-email";
import { accountRequest } from "./use-odds-account";
import "./accounts.css";

type DialogProps = { onClose: () => void; onSignedIn: (state: AccountState) => void; privyAppId?: string;
  pending?: AccountState["onboarding"]; walletPending?: true; heading?: string };

function SignInDialog({ onClose, onSignedIn, privyAppId, pending, walletPending, heading = "Sign in to Odds" }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const profileSetup = Boolean(pending);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, [profileSetup]);

  return <dialog ref={dialog} className="account-dialog" aria-labelledby="account-dialog-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div className="account-dialog-body">
      <header>
        <img src="/odds-mark.svg" width={40} height={40} alt=""/>
        <button type="button" className="icon-button" aria-label={pending ? "Close profile setup" : "Close sign-in"} disabled={busy} onClick={onClose}><X size={21}/></button>
      </header>
      <h1 ref={title} tabIndex={-1} id="account-dialog-title">{pending ? "Choose your handle" : heading}</h1>
      {pending
        ? <HandleForm key={pending.id} account={pending.id} walletPending={walletPending} onSave={onSignedIn} onClose={onClose} setBusy={setBusy}/>
        : <>
          <p className="fine">Trade, share positions and follow traders.</p>
          {privyAppId && <PrivyEmail appId={privyAppId} onSignedIn={onSignedIn} setBusy={setBusy} busy={busy}/>}
          <AccountSignIn onSignedIn={onSignedIn} onBusyChange={setBusy} blocked={busy} emailAvailable={Boolean(privyAppId)}/>
        </>}
    </div>
  </dialog>;
}

function HandleForm({ account, walletPending, onSave, onClose, setBusy }: {
  account: string; walletPending?: true; onSave: DialogProps["onSignedIn"]; onClose: DialogProps["onClose"]; setBusy: (value: boolean) => void;
}) {
  const helpId = useId();
  const errorId = useId();
  const field = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [handle, setHandle] = useState("");
  const [busy, setPending] = useState(false);
  const [error, setError] = useState("");
  function run(action: () => Promise<void>) {
    if (saving.current) return;
    saving.current = true;
    setError("");
    setPending(true);
    setBusy(true);
    void action().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Try again.");
      requestAnimationFrame(() => field.current?.focus());
    }).finally(() => {
      saving.current = false;
      setPending(false);
      setBusy(false);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = normalizeHandle(handle);
    if (!validHandle(value)) {
      setError("Choose an available handle with 3–20 letters, numbers, or underscores. Start with a letter.");
      field.current?.focus();
      return;
    }
    run(async () => {
      const state = await accountRequest({ action: "finish-onboarding", handle: value, expectedProfile: account });
      if (!state.profile) throw new Error("Couldn’t finish profile setup. Try again.");
      onSave(state);
    });
  }

  return <form className="account-email account-onboarding" onSubmit={submit}>
    <label>Public handle<span className="onboarding-input">
      <span aria-hidden="true">@</span><input ref={field} autoComplete="nickname" autoCapitalize="none" spellCheck={false}
        value={handle} maxLength={21} onChange={(event) => { setHandle(event.currentTarget.value.replace(/^@/, "")); setError(""); }}
        aria-describedby={error ? errorId : helpId} aria-invalid={error ? true : undefined} disabled={busy}/>
    </span></label>
    {error ? <p className="fine account-error" id={errorId} role="alert">{error}</p>
      : <p className="fine" id={helpId}>People can find and tag you by this name.</p>}
    {walletPending && <p className="fine">You can finish setting up your Solana wallet later in Wallet.</p>}
    <button className="primary-button" type="submit" disabled={busy || !handle.trim()}>{busy ? "Saving…" : "Finish setup"}</button>
    <button className="text-button" type="button" disabled={busy} onClick={() => run(async () => {
      onSave(await accountRequest({ action: "sign-out", expectedProfile: account }));
    })}>Use another sign-in method</button>
    <button className="text-button" type="button" disabled={busy} onClick={onClose}>Browse for now</button>
  </form>;
}

export function AccountDialog({ open, ...props }: DialogProps & { open: boolean }) {
  return open ? <SignInDialog {...props}/> : null;
}
