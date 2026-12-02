"use client";

import { ArrowLeft, ChartPie, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent, ReactNode } from "react";
import {
  fetchKalshiConnection, fetchPortfolio, isPolyWallet, localKalshiConnection, portfolioViews,
} from "../lib/portfolio";
import type { KalshiConnection, PortfolioPage, PortfolioRow, PortfolioView } from "../lib/portfolio";
import type { Venue } from "../lib/types";
import { clock } from "./display";
import type { Selection } from "./market-workspace";
import { KalshiKeyImport, PolymarketOrderAccess } from "./venue-account-connect";
import { saveKalshiKey } from "../lib/wallet-store";
import type { KalshiKeyConnection } from "../lib/venue-connection";
import { localPositionsEnabled } from "../lib/position-chain";
import { walletNetwork } from "../lib/wallet-chain";
import { PositionReceipt, usePositionReceipts } from "./position-receipt";
import { LoadingMark } from "./loading-mark";

const venues = ["Polymarket", "Kalshi"] as const;
const tabs = { positions: "Positions", closed: "Closed", activity: "Activity" } as const;
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const formatUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
type Entry = { key: string; page?: PortfolioPage; error?: string; busy: boolean };

function PortfolioItem({ row, onOpen, href, ask }: { row: PortfolioRow; onOpen: (selection: Selection) => void;
  href: (selection: Selection) => string; ask: (market: { venue: Venue; id: string; title: string; outcome: string }) => void }) {
  const selection = row.marketId ? { venue: row.venue, id: row.marketId } : null;
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (!selection || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(selection);
  }
  return <article className="portfolio-row">
    <div>
      <p className="portfolio-row-meta"><span>{row.venue}</span><span>{row.label}</span>{row.at && <time dateTime={row.at}>{clock(row.at)}</time>}</p>
      <h3>{selection ? <a href={href(selection)} onClick={follow}>{row.title} <ChevronRight size={16} aria-hidden="true"/></a> : row.title}</h3>
      <p className="fine">{[row.outcome, row.quantity !== null && format.format(Number(row.quantity)) + (row.venue === "Polymarket" ? " shares" : " contracts")].filter(Boolean).join(" · ")}</p>
      {selection && <button type="button" className="text-button portfolio-ask" onClick={() => ask({ ...selection, title: row.title, outcome: row.outcome ?? "Venue outcome" })}>Ask Odds</button>}
    </div>
    {row.amount !== null && <div className="portfolio-amount"><strong>{row.currency === "USD" ? formatUsd.format(Number(row.amount))
      : format.format(Number(row.amount)) + " USDC"}</strong><small>{row.amountLabel}</small></div>}
  </article>;
}

export function Portfolio({ wallet, setWallet, back, onOpen, href, ask, children }: {
  wallet: string; setWallet: (value: string) => void; back: () => void;
  onOpen: (selection: Selection) => void; href: (selection: Selection) => string;
  ask: (market: { venue: Venue; id: string; title: string; outcome: string }) => void; children?: ReactNode;
}) {
  const [input, setInput] = useState("");
  const [view, setView] = useState<PortfolioView>("positions");
  const [filter, setFilter] = useState<Venue | "All">("All");
  const [connection, setConnection] = useState<KalshiConnection | null>(null);
  const [localKey, setLocalKey] = useState<Pick<KalshiKeyConnection, "canTrade" | "network"> | null>(null);
  const [entries, setEntries] = useState<Partial<Record<Venue, Entry>>>({});
  const [revision, refresh] = useState(0);
  const positionReceipts = usePositionReceipts(localPositionsEnabled, revision);
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const paging = useRef(new Set<Venue>());

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("kalshi");
    if (result === "error") setNotice("Kalshi couldn’t finish connecting. Try again.");
    if (result) window.history.replaceState(null, "", "/?view=portfolio");
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    void fetchKalshiConnection(abort.signal).then(async (state) => {
      const key = state === "key" ? await localKalshiConnection() : undefined;
      if (!abort.signal.aborted) { setConnection(state); setLocalKey(key ? { canTrade: key.canTrade, network: key.network } : null); }
    })
      .catch(() => { if (!abort.signal.aborted) setConnection("unavailable"); });
    return () => abort.abort();
  }, [revision]);

  const key = [wallet, view, connection, revision].join(":");
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    paging.current.clear();
    function load(venue: Venue) {
      setEntries((value) => ({ ...value, [venue]: { key, busy: true } }));
      void fetchPortfolio(venue, view, wallet, undefined, abort.signal).then(({ page, error, status }) => {
        if (abort.signal.aborted) return;
        if (venue === "Kalshi" && status === 401 && connection === "connected") {
          setConnection("disconnected"); setFilter("All"); setNotice(error ?? "Reconnect Kalshi."); return;
        }
        setEntries((value) => ({ ...value, [venue]: { key, busy: false, page: page ?? undefined, error: error ?? undefined } }));
      }).catch(() => {
        if (!abort.signal.aborted) setEntries((value) => ({ ...value, [venue]: { key, busy: false, error: "Couldn’t refresh " + venue + "." } }));
      });
    }
    if (wallet) load("Polymarket");
    if (connection === "connected" || connection === "key") load("Kalshi");
    return () => abort.abort();
  }, [key, wallet, view, connection]);

  function track(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = input.trim();
    if (!isPolyWallet(address)) { setNotice("Enter the account wallet address shown in your Polymarket profile."); return; }
    setNotice("");
    setWallet(address.toLowerCase());
    setInput("");
    setFilter("All");
  }

  async function disconnect() {
    setWorking(true);
    setNotice("");
    try {
      if (connection === "key") {
        await saveKalshiKey();
        setLocalKey(null);
        setConnection(null);
        setFilter("All");
        window.dispatchEvent(new Event("odds-kalshi-connection-changed"));
        refresh((value) => value + 1);
        return;
      }
      const response = await fetch("/api/portfolio/kalshi/disconnect", { method: "POST" });
      if (!response.ok) throw new Error();
      const { revoked } = await response.json();
      setConnection("disconnected");
      setFilter("All");
      window.dispatchEvent(new Event("odds-kalshi-connection-changed"));
      if (!revoked) setNotice("Disconnected here. Kalshi couldn’t confirm revocation. You can remove access in Kalshi settings.");
    } catch { setNotice("Couldn’t disconnect Kalshi. Try again."); }
    finally { setWorking(false); }
  }

  async function loadMore(venue: Venue, entry: Entry) {
    const signal = controller.current?.signal;
    const cursor = entry.page?.cursor;
    if (!cursor || !signal || signal.aborted || paging.current.has(venue)) return;
    paging.current.add(venue);
    setEntries((value) => ({ ...value, [venue]: { ...entry, busy: true, error: undefined } }));
    try {
      const result = await fetchPortfolio(venue, view, wallet, cursor, signal);
      if (signal.aborted) return;
      if (venue === "Kalshi" && result.status === 401 && connection === "connected") {
        setConnection("disconnected"); setFilter("All"); setNotice(result.error ?? "Reconnect Kalshi."); return;
      }
      if (!result.page) throw new Error(result.error ?? "Couldn’t load more activity.");
      const loaded = result.page;
      const combined = [...new Map([...(entry.page?.rows ?? []), ...loaded.rows].map((row) => [row.key, row])).values()];
      setEntries((value) => ({ ...value, [venue]: { key, busy: false, page: { ...loaded, rows: combined, cursor: loaded.cursor === cursor ? null : loaded.cursor } } }));
    } catch (error) {
      if (!signal.aborted) setEntries((value) => ({ ...value, [venue]: { ...entry, busy: false,
        error: error instanceof Error ? error.message : "Couldn’t load more." } }));
    } finally { if (!signal.aborted) paging.current.delete(venue); }
  }

  const connected = venues.filter((venue) => venue === "Polymarket" ? Boolean(wallet) : connection === "connected" || connection === "key");
  const selected = connected.filter((venue) => filter === "All" || venue === filter);
  const visible = selected.map((venue) => ({ venue, entry: entries[venue]?.key === key ? entries[venue] : undefined }));
  const items = visible.flatMap(({ entry }) => entry?.page?.rows ?? []);
  if (view !== "positions") items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const ready = visible.every(({ entry }) => entry?.page && !entry.busy);

  return <>
    <header className="top-bar market-top portfolio-top">
      <button aria-label="Back to profile" type="button" className="icon-button" onClick={back}><ArrowLeft size={21}/></button>
      <h1>Portfolio</h1>
      <button aria-label="Refresh portfolio" title="Refresh portfolio" type="button" className="icon-button"
        onClick={() => refresh((value) => value + 1)}><RefreshCw size={18}/></button>
      {children}
    </header>
    <div className="portfolio-inner">
      <section className="portfolio-connections" aria-label="Portfolio connections">
        <div>
          <h2>Polymarket</h2>
          {wallet ? <div className="portfolio-connected"><span className="fine" title={wallet}>Tracking {wallet.slice(0, 8)}…{wallet.slice(-5)}</span>
            <button type="button" className="text-button" onClick={() => { setWallet(""); setFilter("All"); }}>Remove wallet</button></div>
            : <form onSubmit={track}>
              <label className="fine" htmlFor="polymarket-wallet">Account wallet address</label>
              <div className="portfolio-connect-form">
                <input id="polymarket-wallet" autoComplete="off" spellCheck={false} value={input} maxLength={50}
                  onChange={(event) => setInput(event.target.value)} placeholder="0x…"/>
                <button type="submit" className="primary-button">Track wallet</button>
              </div>
            </form>}
          <PolymarketOrderAccess trackedWallet={wallet}/>
        </div>
        <div>
          <h2>Kalshi</h2>
          {connection === "connected" || connection === "key" ? <div className="portfolio-connected"><span className="fine">{localKey
            ? (localKey.network === "demo" ? "Demo key" : "Live key") + (localKey.canTrade ? " · Trade permission verified" : " · Read only")
            : "Connected · Read only"}</span>
            <button type="button" className="text-button" disabled={working} onClick={() => { void disconnect(); }}>{connection === "key" ? "Remove key" : "Disconnect"}</button></div>
            : connection === "disconnected" ? <a className="text-button" href="/api/portfolio/kalshi/connect">Connect Kalshi <ChevronRight size={16}/></a>
            : <p className="fine">{connection ? "Kalshi sign-in is unavailable on this deployment." : "Checking connection…"}</p>}
          {connection && connection !== "connected" && connection !== "key" && <KalshiKeyImport connected={(key) => {
            setLocalKey({ canTrade: key.canTrade, network: key.network }); setConnection("key"); setFilter("All"); setNotice("");
            window.dispatchEvent(new Event("odds-kalshi-connection-changed"));
          }}/>}
        </div>
      </section>
      {notice && <p className="notice" role="status">{notice}</p>}
      {(positionReceipts.records.length > 0 || positionReceipts.statusError) && <section className="portfolio-odds" aria-label="Odds positions">
        <h2>Odds positions <small>{walletNetwork}</small></h2>
        {positionReceipts.statusError && <p className="fine" role="status">Couldn’t refresh the latest position status.</p>}
        {positionReceipts.records.map((position) => <article key={position.signature}>
          <h3>{position.title ?? position.terms.id}</h3>
          <p className="fine">{position.terms.venue} · {position.terms.outcome}</p>
          <PositionReceipt position={position}/>
        </article>)}
      </section>}
      <div className="topics portfolio-tabs" role="group" aria-label="Portfolio views">
        {portfolioViews.map((item) => <button type="button" key={item} aria-pressed={view === item} onClick={() => setView(item)}>{tabs[item]}</button>)}
      </div>
      {connected.length > 1 && <div className="topics portfolio-venues" role="group" aria-label="Portfolio venue">
        {(["All", ...venues] as const).map((venue) => <button type="button" key={venue} aria-pressed={filter === venue} onClick={() => setFilter(venue)}>{venue}</button>)}
      </div>}
      {connected.length === 0 && positionReceipts.records.length === 0 && <div className="portfolio-empty"><ChartPie size={30} aria-hidden="true"/>
        <h2>See your positions here</h2><p>Add a venue above to see its positions and activity.</p></div>}
      {visible.some(({ entry }) => !entry || (entry.busy && !entry.page)) && <LoadingMark label={`Loading ${tabs[view].toLowerCase()}`} compact/>}
      {ready && selected.length > 0 && items.length === 0 && <p className="empty">No {tabs[view].toLowerCase()} returned by the selected venues.</p>}
      <div aria-label={tabs[view]}>
        {items.map((row, index) => <PortfolioItem key={row.venue + ":" + row.key + ":" + index} row={row} onOpen={onOpen} href={href} ask={ask}/>)}
      </div>
      {visible.map(({ venue, entry }) => entry && <div className="portfolio-source" key={venue}>
        {entry.error && <p className="fine" role="status">{entry.error}</p>}
        {entry.page && <p className="fine">{venue} · as of {clock(entry.page.receivedAt)}{venue === "Kalshi" && view !== "positions" ? " · Recent history" : ""}
          {entry.page.partial ? " · Partial results" : ""}</p>}
        {entry.page?.cursor && <button className="text-button" type="button" disabled={entry.busy} onClick={() => { void loadMore(venue, entry); }}>
          {entry.busy ? "Loading…" : "Load more from " + venue}</button>}
      </div>)}
    </div>
  </>;
}
