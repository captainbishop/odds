"use client";

import { ArrowLeft, ArrowRight, KeyRound, Wallet } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { accountProfilePath } from "../lib/account-model";
import { fetchKalshiConnection, isPolyWallet } from "../lib/portfolio";
import type { KalshiConnection } from "../lib/portfolio";
import { saveKalshiKey } from "../lib/wallet-store";
import { AccountSignIn } from "./account-sign-in";
import type { useOddsAccount } from "./use-odds-account";
import { KalshiKeyImport, PolymarketOrderAccess, PolymarketWalletConnect } from "./venue-account-connect";
import { notifyKalshiConnection, setPolyAccount, usePolyAccount, useVenueAccount } from "./use-venue-account";
import "./accounts.css";

export function ConnectedAccounts({ account, wallet, setWallet, back, openPortfolio, openTestWallet }: {
  account: ReturnType<typeof useOddsAccount>; wallet: string; setWallet: (value: string) => void; back: () => void;
  openPortfolio: () => void; openTestWallet: () => void;
}) {
  const [status, setStatus] = useState<KalshiConnection>();
  const [revision, refresh] = useState(0);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const poly = usePolyAccount();
  const connected = useVenueAccount("Kalshi");
  const kalshi = connected?.venue === "Kalshi" ? connected : null;
  const { profile } = account;

  useEffect(() => {
    if (!profile) return;
    const controller = new AbortController();
    void fetchKalshiConnection(controller.signal).then((value) => {
      if (!controller.signal.aborted) setStatus(value);
    }).catch(() => { if (!controller.signal.aborted) setStatus("unavailable"); });
    return () => controller.abort();
  }, [profile, revision]);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("kalshi");
    if (result === "error") setNote("Kalshi couldn’t finish connecting. Try again.");
    if (result) window.history.replaceState(window.history.state, "", "/?view=accounts");
  }, []);

  function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setNote("");
    void task().catch((error) => setNote(error instanceof Error ? error.message : "Couldn’t save this change."))
      .finally(() => { lock.current = false; setBusy(false); });
  }

  async function disconnectKalshi(all = false) {
    try {
      if (all || status === "key" || kalshi) await saveKalshiKey();
      if (all || status === "connected") {
        const response = await fetch("/api/portfolio/kalshi/disconnect", { method: "POST" });
        if (all && response.status === 404) return;
        if (!response.ok) throw new Error("Couldn’t disconnect Kalshi. Try again.");
        if (!(await response.json()).revoked) setNote("Disconnected here. You can revoke access in Kalshi settings.");
      }
    } finally {
      notifyKalshiConnection();
      refresh((value) => value + 1);
    }
  }

  function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const handle = new FormData(event.currentTarget).get("handle");
    run(async () => { await account.update({ action: "handle", handle }); });
  }

  function track(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = String(new FormData(event.currentTarget).get("wallet") ?? "").trim();
    if (!isPolyWallet(address)) { setNote("Enter the wallet address from your Polymarket profile."); return; }
    setWallet(address.toLowerCase());
    setNote("Tracking wallet in Portfolio.");
  }

  return <>
    <header className="top-bar market-top">
      <button aria-label="Back to feed" type="button" className="icon-button" onClick={back}><ArrowLeft size={21}/></button>
      <h1>{profile ? "Connected accounts" : "Sign in to Odds"}</h1>
    </header>
    <div className="account-pane">
      {!account.ready ? <p className="fine" role="status">Checking your session…</p> : !profile ? <>
        <h2>Make it your desk.</h2>
        <p className="fine">Sign in with your Solana wallet or use a passkey. Your handle, posts and follows come with you.</p>
        <AccountSignIn onSignedIn={account.accept}/>
        {account.error && <p className="fine account-error" role="status">{account.error}</p>}
        <button className="text-button" type="button" onClick={back}>Continue browsing <ArrowRight size={15}/></button>
        <button className="text-button account-demo-wallet" type="button" onClick={openTestWallet}><Wallet size={17}/> Open the Devnet demo wallet</button>
      </> : <>
        <section className="account-identity" aria-label="Odds profile">
          <div><h2>@{profile.handle}</h2><a className="text-button" href={accountProfilePath(profile.handle)}>Public profile <ArrowRight size={15}/></a></div>
          <form className="account-handle" key={profile.handle} onSubmit={handle}>
            <label className="fine">Public handle<input name="handle" minLength={3} maxLength={20} defaultValue={profile.handle} required
              autoComplete="nickname" autoCapitalize="none" spellCheck={false}/></label>
            <button className="text-button" type="submit" disabled={busy}>Save</button>
          </form>
          <details className="venue-credential"><summary><KeyRound size={16}/> Sign-in methods</summary><AccountSignIn manage onSignedIn={account.accept}/></details>
        </section>
        <section className="account-venues" aria-label="Venue connections">
          <div>
            <h2 className="venue-account-title"><Image src="/venues/kalshi.png" width={25} height={25} alt="" unoptimized/>Kalshi</h2>
            {status === "connected" || status === "key" ? <div className="portfolio-connected">
              <span className="fine">{kalshi?.account.canTrade ? "Trading key connected" : "Read access connected"}</span>
              <button className="text-button" type="button" disabled={busy} onClick={() => run(disconnectKalshi)}>
                {status === "key" ? "Remove key" : "Disconnect"}
              </button>
            </div> : status === "disconnected" && <a className="text-button" href="/api/portfolio/kalshi/connect">Sign in to Kalshi <ArrowRight size={15}/></a>}
            {!kalshi?.account.canTrade && <KalshiKeyImport trading={Boolean(kalshi)} connected={() => { setStatus("key"); refresh((value) => value + 1); }}/>}
          </div>
          <div>
            <h2 className="venue-account-title"><Image src="/venues/polymarket.svg" width={25} height={25} alt="" unoptimized/>Polymarket</h2>
            <PolymarketWalletConnect suggestedWallet={wallet}/>
            {!poly && (wallet ? <div className="portfolio-connected"><span className="fine" title={wallet}>Tracking {wallet.slice(0, 8)}…{wallet.slice(-5)}</span>
              <button type="button" className="text-button" onClick={() => setWallet("")}>Remove</button></div>
              : <details className="venue-credential"><summary>Track a public wallet</summary><form onSubmit={track}>
                <label className="fine">Wallet address<input name="wallet" autoComplete="off" spellCheck={false} maxLength={42} placeholder="0x…" required/></label>
                <button className="text-button" type="submit">Track wallet</button>
              </form></details>)}
            {!poly && <PolymarketOrderAccess trackedWallet={wallet}/>}
          </div>
        </section>
        <div className="account-bottom">
          <button className="primary-button" type="button" onClick={openPortfolio}>Open Portfolio</button>
          <button className="text-button" type="button" onClick={openTestWallet}>Devnet demo wallet</button>
          <button className="text-button" type="button" disabled={busy} onClick={() => run(async () => {
            await disconnectKalshi(true);
            setPolyAccount(null);
            await account.update({ action: "sign-out" });
          })}>Sign out</button>
        </div>
      </>}
      {note && <p className="fine" role="status">{note}</p>}
    </div>
  </>;
}
