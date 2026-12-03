"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { connectKalshiKey } from "../lib/kalshi-key-client";
import type { KalshiKeyConnection, KalshiKeyNetwork } from "../lib/venue-connection";
import { isPolyWallet } from "../lib/portfolio";
import { VenueOrderError } from "../lib/venue-orders";
import { notifyKalshiConnection, setPolyAccount, usePolyAccount } from "./use-venue-account";

export function PolymarketWalletConnect({ suggestedWallet = "" }: { suggestedWallet?: string }) {
  const account = usePolyAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const address = String(new FormData(event.currentTarget).get("wallet") ?? "").trim();
    if (!isPolyWallet(address)) { setError("Enter the account wallet shown in your Polymarket profile."); return; }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const { connectPolyWallet } = await import("../lib/polymarket-trade");
      setPolyAccount(await connectPolyWallet(address, () => setPolyAccount(null)));
    } catch (failure) {
      setError(failure instanceof VenueOrderError ? failure.message : "The wallet connection didn’t finish. Check the wallet prompt and try again.");
    } finally { lock.current = false; setBusy(false); }
  }
  return account ? <div className="portfolio-connected">
    <span className="fine" title={account.address}>Trading wallet · {account.address.slice(0, 7)}…{account.address.slice(-5)}</span>
    <button type="button" className="text-button" onClick={() => setPolyAccount(null)}>Disconnect</button>
  </div> : <details className="venue-credential">
    <summary>Connect Polymarket wallet</summary>
    <form onSubmit={(event) => { void connect(event); }}>
      <label className="fine">Account wallet from your Polymarket profile<input name="wallet" required maxLength={42}
        defaultValue={suggestedWallet} placeholder="0x…" autoComplete="off" spellCheck={false}/></label>
      <p className="fine">Approve with the wallet that signs for this account. The connection lasts until you reload or disconnect.</p>
      {error && <p className="fine" role="status">{error}</p>}
      <button className="text-button" type="submit" disabled={busy}>{busy ? "Check your wallet…" : "Approve wallet connection"}</button>
    </form>
  </details>;
}

export function KalshiKeyImport({ connected, trading = false }: { connected?: (key: KalshiKeyConnection) => void; trading?: boolean }) {
  const [state, setState] = useState({ busy: false, error: "" });
  const lock = useRef(false);
  async function importKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const input = new FormData(form);
    const file = input.get("file");
    const id = String(input.get("id") ?? "").trim();
    const value = input.get("network");
    const network: KalshiKeyNetwork = value === "demo" ? "demo" : "live";
    if (!(file instanceof File) || !file.size) { setState({ busy: false, error: "Choose the key file Kalshi supplied." }); return; }
    lock.current = true;
    setState({ busy: true, error: "" });
    try {
      const key = await connectKalshiKey(id, file, network, trading);
      connected?.(key);
      notifyKalshiConnection();
      form.reset();
      setState({ busy: false, error: "" });
    }
    catch (error) { setState({ busy: false, error: error instanceof Error ? error.message : "Kalshi could not verify this key." }); }
    finally { lock.current = false; }
  }
  return <details className="venue-credential">
    <summary>{trading ? "Connect Kalshi trading key" : "Connect Kalshi API key"}</summary>
    <form onSubmit={(event) => { void importKey(event); }}>
      <p className="fine">{trading ? "Use a Kalshi key with read and trade permissions. The signing key stays in this browser."
        : "Connect a read-only key for portfolio access, or a trade key to place orders."}</p>
      <label className="fine">Account <select name="network"><option value="live">Live</option><option value="demo">Demo</option></select></label>
      <label className="fine">API key ID<input name="id" required maxLength={128} autoComplete="off" spellCheck={false}/></label>
      <label className="fine">Kalshi key file<input name="file" type="file" accept=".pem,.txt" required/></label>
      {state.error && <p className="fine" role="status">{state.error}</p>}
      <button className="text-button" type="submit" disabled={state.busy}>{state.busy ? "Verifying…" : "Verify Kalshi key"}</button>
      <a className="outbound" href="https://docs.kalshi.com/getting_started/api_keys#scopes" target="_blank" rel="noreferrer">Kalshi key permissions</a>
    </form>
  </details>;
}

type Order = { id: string | null; maker: string | null; market: string | null; outcome: string | null; side: string | null; size: string | null; price: string | null };

export function PolymarketOrderAccess({ trackedWallet }: { trackedWallet: string }) {
  const [result, setResult] = useState<{ orders: Order[]; partial: boolean } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function authorize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const signer = String(data.get("signer") ?? "").trim();
    const key = String(data.get("key") ?? "").trim();
    form.reset();
    lock.current = true;
    setResult(null);
    setError("");
    setBusy(true);
    try {
      const response = await fetch("/api/portfolio/polymarket-orders", { method: "POST", cache: "no-store",
        signal: AbortSignal.timeout(12_000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ signer, key }) });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.orders)) throw new Error(data.error ?? "Polymarket could not verify access.");
      setResult({ orders: data.orders, partial: Boolean(data.partial) });
    } catch (error) { setError(error instanceof Error ? error.message : "Polymarket could not verify access."); }
    finally { lock.current = false; setBusy(false); }
  }
  const makers = [...new Set(result?.orders.flatMap(({ maker }) => maker ? [maker.toLowerCase()] : []) ?? [])];
  const matches = trackedWallet && makers.length === 1 && makers[0] === trackedWallet;
  return <details className="venue-credential">
    <summary>Connect read-only orders</summary>
    {result ? <div className="venue-order-result">
      <p role="status"><strong>Read-only orders verified</strong></p>
      {matches && <p className="fine">Orders match the tracked wallet.</p>}
      {trackedWallet && !matches && <p className="fine">This credential’s orders and the tracked wallet are shown separately.</p>}
      <p className="fine">{result.orders.length ? `${result.orders.length} open ${result.orders.length === 1 ? "order" : "orders"}${result.partial ? " in this sample" : ""}.`
        : result.partial ? "This page has no orders. More results are available at Polymarket." : "No open orders returned."}</p>
      {result.orders.length > 0 && <ul aria-label="Polymarket open orders">{result.orders.map((order, index) => <li key={order.id ?? index}>
        {[order.side, order.outcome, order.size].filter(Boolean).join(" · ")}{order.price && " at " + order.price}
        {order.market && /^0x[a-f0-9]{64}$/i.test(order.market) && <a className="outbound" href={"/?view=markets&venue=Polymarket&market=" + encodeURIComponent(order.market)}>Open market</a>}
      </li>)}</ul>}
      <button className="text-button" type="button" onClick={() => setResult(null)}>Disconnect orders</button>
    </div> : <form onSubmit={(event) => { void authorize(event); }}>
      <p className="fine">Use a Deposit Wallet’s owner or authorized signer address and its read-only API key.</p>
      <label className="fine">Signer address<input name="signer" placeholder="0x…" required maxLength={42} autoComplete="off" spellCheck={false}/></label>
      <label className="fine">Read-only API key<input name="key" type="password" required maxLength={250} autoComplete="off"/></label>
      {error && <p className="fine" role="status">{error}</p>}
      <button className="text-button" type="submit" disabled={busy}>{busy ? "Verifying…" : "Verify Polymarket access"}</button>
      <a className="outbound" href="https://docs.polymarket.com/api-reference/trade/get-wallet-open-orders" target="_blank" rel="noreferrer">Supported Polymarket keys</a>
    </form>}
  </details>;
}
