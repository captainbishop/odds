"use client";

import { X } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { AccountState } from "../lib/account-model";
import { AccountSignIn } from "./account-sign-in";
import "./accounts.css";

const PrivyEmail = dynamic(() => import("./privy-email").then((module) => module.PrivyEmail), {
  ssr: false,
  loading: () => <p className="fine" role="status">Loading email sign-in…</p>,
});

type DialogProps = { onClose: () => void; onSignedIn: (state: AccountState) => void; privyAppId?: string };

function SignInDialog({ onClose, onSignedIn, privyAppId }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    title.current?.focus();
    return () => { if (element?.open) element.close(); };
  }, []);

  function complete(account: AccountState) {
    if (account.profile) onSignedIn(account);
  }

  return <dialog ref={dialog} className="account-dialog" aria-labelledby="account-dialog-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div className="account-dialog-body">
      <header>
        <img src="/odds-mark.svg" width={40} height={40} alt=""/>
        <button type="button" className="icon-button" aria-label="Close sign-in" disabled={busy} onClick={onClose}><X size={21}/></button>
      </header>
      <h1 ref={title} tabIndex={-1} id="account-dialog-title">Sign in to Odds</h1>
      <p className="fine">Trade, share positions and follow traders.</p>
      {privyAppId && <PrivyEmail appId={privyAppId} onSignedIn={complete} setBusy={setBusy} busy={busy}/>}
      <AccountSignIn onSignedIn={complete} onBusyChange={setBusy} blocked={busy} emailAvailable={Boolean(privyAppId)}/>
    </div>
  </dialog>;
}

export function AccountDialog({ open, ...props }: DialogProps & { open: boolean }) {
  return open ? <SignInDialog {...props}/> : null;
}
