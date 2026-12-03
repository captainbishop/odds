"use client";

import { ArrowLeft, LockKeyhole } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { AccountState } from "../../lib/account-model";
import { AccountSignIn } from "../account-sign-in";
import "../accounts.css";
import "./sign-in.css";

export function SignInScreen({ returnTo, unavailable }: { returnTo: string; unavailable: boolean }) {
  function enterDesk(account: AccountState) {
    if (!account.profile) throw new Error("Sign-in did not finish. Try again.");
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel("odds-profile");
      channel.postMessage("update");
      channel.close();
    }
    window.location.replace(returnTo + window.location.hash);
  }

  return <div className="signin-shell">
    <div className="orbit-sky" aria-hidden="true"/>
    <header className="signin-header">
      <Link href="/" className="signin-brand" aria-label="Odds home"><Image src="/odds-mark.svg" width={32} height={32} alt=""/> Odds</Link>
      <Link href="/" className="signin-back"><ArrowLeft size={16} aria-hidden="true"/> Back to Odds</Link>
    </header>
    <main className="signin-main">
      <section className="signin-scene" aria-hidden="true">
        <div className="signin-halo"><i/><i/><i/><span><Image src="/odds-mark.svg" width={88} height={88} alt=""/></span></div>
      </section>
      <section className="signin-panel" aria-labelledby="signin-title">
        <h1 id="signin-title">Sign in to Odds</h1>
        <p>Use a passkey or Solana wallet to open your trading desk.</p>
        {unavailable ? <div className="signin-unavailable" role="status">
          <p>Odds couldn’t check your session. Try again in a moment.</p>
          <button type="button" className="primary-button" onClick={() => window.location.reload()}>Try again</button>
        </div> : <>
          <AccountSignIn onSignedIn={enterDesk}/>
          <p className="signin-foot"><LockKeyhole size={15} aria-hidden="true"/> Your wallet keys stay with you.</p>
        </>}
      </section>
    </main>
  </div>;
}
