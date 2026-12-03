"use client";

import { ArrowLeft, ChevronRight, RefreshCw } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent, ReactNode } from "react";
import {
  fetchKalshiConnection, fetchPortfolio, isPolyWallet, localKalshiConnection, portfolioViews,
} from "../lib/portfolio";
import type { KalshiConnection, PortfolioPage, PortfolioRow, PortfolioView } from "../lib/portfolio";
import type { MarketDetail, Venue } from "../lib/types";
import { positionReference } from "../lib/review";
import { cents, clock, count } from "./display";
import type { Selection } from "./market-workspace";
import { KalshiKeyImport, PolymarketOrderAccess, PolymarketWalletConnect } from "./venue-account-connect";
import { notifyKalshiConnection, tradeAccountKey, usePolyAccount, useVenueAccount } from "./use-venue-account";
import { VenueOrderPanel } from "./venue-order-panel";
import { saveKalshiKey } from "../lib/wallet-store";
import type { LocalPosition } from "../lib/wallet-store";
import type { KalshiKeyConnection } from "../lib/venue-connection";
import { localPositionsEnabled } from "../lib/position-chain";
import { PositionReceipt, positionStatusLabels, usePositionReceipts } from "./position-receipt";
import { LoadingMark } from "./loading-mark";
import { useClock, useRemote } from "./use-odds";

const venues = ["Polymarket", "Kalshi"] as const;
const tabs = { positions: "Positions", closed: "Closed", activity: "Activity" } as const;
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const formatUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
type Entry = { key: string; page?: PortfolioPage; error?: string; busy: boolean };
type PortfolioSource = "Odds" | Venue;
type MarketNavigation = { onOpen: (selection: Selection) => void; href: (selection: Selection) => string };

function openMarket(event: MouseEvent<HTMLAnchorElement>, selection: Selection, onOpen: MarketNavigation["onOpen"]) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  onOpen(selection);
}

function OddsPositionItem({ position, view, now, checkedAt, onChange, onOpen, href }: MarketNavigation & {
  position: LocalPosition; view: PortfolioView; now: number; checkedAt?: number | null; onChange: () => void;
}) {
  const { state, terms } = position;
  const selection = { venue: terms.venue, id: terms.id };
  const market = <h3 className="position-title"><a href={href(selection)} onClick={(event) => openMarket(event, selection, onOpen)}>
    {position.title ?? terms.id} <ChevronRight size={15} aria-hidden="true"/>
  </a></h3>;
  const url = view === "positions" && state === "open" ? "/api/market?" + new URLSearchParams(selection) : null;
  const result = useRemote<MarketDetail>(url, 12_000);
  const reference = positionReference(terms, result.error ? null : result.value, now);
  if (view !== "activity") return <PositionReceipt position={position} reference={reference} checkedAt={checkedAt} market={market} onChange={onChange}/>;

  const event = state === "open" ? "Position opened" : state === "settled" ? "Position settled"
    : state === "refunded" ? "Margin refunded" : positionStatusLabels[state];
  return <article className="portfolio-row position-activity">
    <div><p className="portfolio-row-meta">Odds · {terms.venue}</p>{market}
      <p className="fine">{terms.side === "up" ? "Long" : "Short"} {terms.outcome} · {count.format(terms.contracts)} contracts · {cents(terms.entry / 10_000)} entry</p>
    </div>
    <strong className="position-event" data-state={state}>{event}</strong>
  </article>;
}

function PortfolioItem({ row, onOpen, href, ask }: { row: PortfolioRow; onOpen: (selection: Selection) => void;
  href: (selection: Selection) => string; ask: (market: { venue: Venue; id: string; title: string; outcome: string }) => void }) {
  const selection = row.marketId ? { venue: row.venue, id: row.marketId } : null;
  return <article className="portfolio-row">
    <div>
      <p className="portfolio-row-meta"><span>{row.venue}</span><span>{row.label}</span>{row.at && <time dateTime={row.at}>{clock(row.at)}</time>}</p>
      <h3>{selection ? <a href={href(selection)} onClick={(event) => openMarket(event, selection, onOpen)}>{row.title} <ChevronRight size={16} aria-hidden="true"/></a> : row.title}</h3>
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
  const [filter, setFilter] = useState<PortfolioSource | "All">("All");
  const [connection, setConnection] = useState<KalshiConnection | null>(null);
  const [localKey, setLocalKey] = useState<Pick<KalshiKeyConnection, "canTrade" | "network"> | null>(null);
  const [entries, setEntries] = useState<Partial<Record<Venue, Entry>>>({});
  const [revision, refresh] = useState(0);
  const positionReceipts = usePositionReceipts(localPositionsEnabled, revision);
  const now = useClock();
  const polyAccount = usePolyAccount();
  const kalshiAccount = useVenueAccount("Kalshi");
  const portfolioWallet = polyAccount?.address ?? wallet;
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

  const key = [portfolioWallet, view, connection, kalshiAccount && tradeAccountKey(kalshiAccount), revision].join(":");
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    paging.current.clear();
    function load(venue: Venue) {
      setEntries((value) => ({ ...value, [venue]: { key, busy: true } }));
      void fetchPortfolio(venue, view, portfolioWallet, undefined, abort.signal).then(({ page, error, status }) => {
        if (abort.signal.aborted) return;
        if (venue === "Kalshi" && status === 401 && connection === "connected") {
          setConnection("disconnected"); setFilter("All"); setNotice(error ?? "Reconnect Kalshi."); return;
        }
        setEntries((value) => ({ ...value, [venue]: { key, busy: false, page: page ?? undefined, error: error ?? undefined } }));
      }).catch(() => {
        if (!abort.signal.aborted) setEntries((value) => ({ ...value, [venue]: { key, busy: false, error: "Couldn’t refresh " + venue + "." } }));
      });
    }
    if (portfolioWallet) load("Polymarket");
    if (connection === "connected" || connection === "key") load("Kalshi");
    return () => abort.abort();
  }, [key, portfolioWallet, view, connection]);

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
        notifyKalshiConnection();
        refresh((value) => value + 1);
        return;
      }
      const response = await fetch("/api/portfolio/kalshi/disconnect", { method: "POST" });
      if (!response.ok) throw new Error();
      const { revoked } = await response.json();
      setConnection("disconnected");
      setFilter("All");
      notifyKalshiConnection();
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
      const result = await fetchPortfolio(venue, view, portfolioWallet, cursor, signal);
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

  const connected = venues.filter((venue) => venue === "Polymarket" ? Boolean(portfolioWallet) : connection === "connected" || connection === "key");
  const sources: PortfolioSource[] = positionReceipts.records.length || filter === "Odds" ? ["Odds", ...connected] : connected;
  const selected = connected.filter((venue) => filter === "All" || venue === filter);
  const showOdds = filter === "All" || filter === "Odds";
  const oddsRecords = showOdds ? positionReceipts.records.filter(({ state }) => view === "activity" ||
    (view === "positions" ? state === "open" || state === "pending" : state === "settled" || state === "refunded")) : [];
  const visible = selected.map((venue) => ({ venue, entry: entries[venue]?.key === key ? entries[venue] : undefined }));
  const items = visible.flatMap(({ entry }) => entry?.page?.rows ?? []);
  if (view !== "positions") items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const loading = (showOdds && positionReceipts.loading) || visible.some(({ entry }) => !entry || (entry.busy && !entry.page));
  const failed = (showOdds && positionReceipts.statusError) || visible.some(({ entry }) => entry?.error);
  const empty = !loading && !failed && !items.length && !oddsRecords.length;
  const marketLink = (venue: Venue) => (id: string) => {
    const selection = { venue, id };
    return <a className="outbound" href={href(selection)} onClick={(event) => openMarket(event, selection, onOpen)}>Open market</a>;
  };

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
          <h2 className="venue-account-title"><Image src="/venues/polymarket.svg" width={24} height={24} alt="" unoptimized/>Polymarket</h2>
          <PolymarketWalletConnect suggestedWallet={wallet}/>
          {polyAccount ? <VenueOrderPanel key={polyAccount.address} account={{ venue: "Polymarket", account: polyAccount }}
            version={revision} marketLink={marketLink("Polymarket")}/>
          : wallet ? <div className="portfolio-connected"><span className="fine" title={wallet}>Tracking {wallet.slice(0, 8)}…{wallet.slice(-5)}</span>
            <button type="button" className="text-button" onClick={() => { setWallet(""); setFilter("All"); }}>Remove wallet</button></div>
            : <details className="venue-credential"><summary>Track a public wallet</summary><form onSubmit={track}>
              <label className="fine" htmlFor="polymarket-wallet">Account wallet address</label>
              <div className="portfolio-connect-form">
                <input id="polymarket-wallet" autoComplete="off" spellCheck={false} value={input} maxLength={50}
                  onChange={(event) => setInput(event.target.value)} placeholder="0x…"/>
                <button type="submit" className="primary-button">Track wallet</button>
              </div>
            </form></details>}
          {!polyAccount && <PolymarketOrderAccess trackedWallet={wallet}/>}
        </div>
        <div>
          <h2 className="venue-account-title"><Image src="/venues/kalshi.png" width={24} height={24} alt="" unoptimized/>Kalshi</h2>
          {connection === "connected" || connection === "key" ? <div className="portfolio-connected"><span className="fine">{localKey
            ? (localKey.network === "demo" ? "Demo key" : "Live key") + (localKey.canTrade ? " · Trading enabled" : " · Read only")
            : "Connected · Read only"}</span>
            <button type="button" className="text-button" disabled={working} onClick={() => { void disconnect(); }}>{connection === "key" ? "Remove key" : "Disconnect"}</button></div>
            : connection === "disconnected" ? <a className="text-button" href="/api/portfolio/kalshi/connect">Connect Kalshi <ChevronRight size={16}/></a>
            : <p className="fine">{connection ? "Kalshi sign-in for portfolio reads is unavailable here." : "Checking connection…"}</p>}
          {!localKey?.canTrade && <KalshiKeyImport trading={Boolean(localKey)} connected={(key) => {
            setLocalKey({ canTrade: key.canTrade, network: key.network }); setConnection("key"); setFilter("All"); setNotice("");
          }}/>}
          {kalshiAccount && <VenueOrderPanel key={tradeAccountKey(kalshiAccount)} account={kalshiAccount}
            version={revision} marketLink={marketLink("Kalshi")}/>}
        </div>
      </section>
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className="topics portfolio-tabs" role="group" aria-label="Portfolio views">
        {portfolioViews.map((item) => <button type="button" key={item} aria-pressed={view === item} onClick={() => setView(item)}>{tabs[item]}</button>)}
      </div>
      {sources.length > 1 && <div className="topics portfolio-venues" role="group" aria-label="Portfolio source">
        {(["All", ...sources] as const).map((source) => <button type="button" key={source} aria-pressed={filter === source} onClick={() => setFilter(source)}>{source}</button>)}
      </div>}
      <section className="portfolio-results" aria-label={tabs[view]}>
        {showOdds && positionReceipts.statusError && <p className="fine" role="status">Couldn’t refresh Odds position status.</p>}
        {oddsRecords.map((position) => <OddsPositionItem key={position.signature} position={position} view={view} now={now}
          checkedAt={positionReceipts.checks[position.signature]} onChange={() => refresh((value) => value + 1)} onOpen={onOpen} href={href}/>)}
        {items.map((row, index) => <PortfolioItem key={row.venue + ":" + row.key + ":" + index} row={row} onOpen={onOpen} href={href} ask={ask}/>)}
        {loading && <LoadingMark label={`Loading ${tabs[view].toLowerCase()}`} compact/>}
        {empty && <p className="empty">{view === "activity" ? "No activity yet." : view === "closed" ? "No closed positions yet." : "No open positions."}</p>}
      </section>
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
