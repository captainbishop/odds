"use client";

import type { TradeShare } from "../lib/community";

import { ArrowLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import {
  fetchKalshiConnection, fetchPortfolio, portfolioViews,
} from "../lib/portfolio";
import type { KalshiConnection, PortfolioPage, PortfolioRow, PortfolioView } from "../lib/portfolio";
import type { MarketDetail, Venue } from "../lib/types";
import { positionReference } from "../lib/review";
import { cents, clock, count } from "./display";
import type { Selection } from "./market-workspace";
import { tradeAccountKey, usePolyAccount, useVenueAccount } from "./use-venue-account";
import { VenueOrderPanel } from "./venue-order-panel";
import type { LocalPosition } from "../lib/wallet-store";
import { localPositionsEnabled } from "../lib/position-chain";
import { PositionReceipt, positionStatusLabels, usePositionReceipts } from "./position-receipt";
import type { PositionCheck } from "./position-receipt";
import { LoadingMark } from "./loading-mark";
import { RestingLimitRow } from "./resting-limit-order";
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

function OddsPositionItem({ position, view, now, check, onChange, onOpen, href, onPostTrade }: MarketNavigation & {
  position: LocalPosition; view: PortfolioView; now: number; check?: PositionCheck; onChange: () => void; onPostTrade: (trade: TradeShare) => void;
}) {
  const { state, terms } = position;
  const selection = { venue: terms.venue, id: terms.id };
  const market = <h3 className="position-title"><a href={href(selection)} onClick={(event) => openMarket(event, selection, onOpen)}>
    {position.title ?? terms.id} <ChevronRight size={15} aria-hidden="true"/>
  </a></h3>;
  const url = view === "positions" && state === "open" ? "/api/market?" + new URLSearchParams(selection) : null;
  const result = useRemote<MarketDetail>(url, 12_000);
  const reference = positionReference(terms, result.error ? null : result.value, now);
  if (view !== "activity") return <PositionReceipt position={position} reference={reference} check={check} market={market} onChange={onChange} onPostTrade={onPostTrade}/>;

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

export function Portfolio({ wallet, openAccounts, back, onOpen, href, ask, onPostTrade, children }: {
  wallet: string; openAccounts: () => void; back: () => void;
  onOpen: (selection: Selection) => void; href: (selection: Selection) => string;
  ask: (market: { venue: Venue; id: string; title: string; outcome: string }) => void; onPostTrade: (trade: TradeShare) => void; children?: ReactNode;
}) {
  const [view, setView] = useState<PortfolioView>("positions");
  const [filter, setFilter] = useState<PortfolioSource | "All">("All");
  const [connection, setConnection] = useState<KalshiConnection | null>(null);
  const [positionEntries, setPositionEntries] = useState<Partial<Record<Venue, Entry>>>({});
  const [historyEntries, setHistoryEntries] = useState<Partial<Record<Venue, Entry>>>({});
  const [revision, refresh] = useState(0);
  const positionReceipts = usePositionReceipts(localPositionsEnabled, revision);
  const now = useClock();
  const polyAccount = usePolyAccount();
  const kalshiAccount = useVenueAccount("Kalshi");
  const portfolioWallet = polyAccount?.address ?? wallet;
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  const paging = useRef(new Set<Venue>());

  useEffect(() => {
    const abort = new AbortController();
    void fetchKalshiConnection(abort.signal).then((state) => {
      if (!abort.signal.aborted) setConnection(state);
    }).catch(() => { if (!abort.signal.aborted) setConnection("unavailable"); });
    return () => abort.abort();
  }, [revision, kalshiAccount?.account]);

  const scope = [portfolioWallet, connection, kalshiAccount && tradeAccountKey(kalshiAccount), revision].join(":");
  const key = scope + ":" + view;
  const entries = view === "positions" ? positionEntries : historyEntries;
  const setEntries = view === "positions" ? setPositionEntries : setHistoryEntries;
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
  }, [key, portfolioWallet, view, connection, setEntries]);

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
  const sources: PortfolioSource[] = positionReceipts.records.length || positionReceipts.orders.length || filter === "Odds" ? ["Odds", ...connected] : connected;
  const selected = connected.filter((venue) => filter === "All" || venue === filter);
  const showOdds = filter === "All" || filter === "Odds";
  const oddsOpen = showOdds ? positionReceipts.records.filter(({ state }) => state === "open").length : 0;
  const venuePositions = selected.map((venue) => positionEntries[venue]?.key === scope + ":positions"
    ? positionEntries[venue]?.page : undefined);
  const openCount = oddsOpen + venuePositions.reduce((total, page) => total + (page?.rows.length ?? 0), 0);
  const countPartial = (showOdds && localPositionsEnabled && (positionReceipts.loading || positionReceipts.statusError)) ||
    venuePositions.some((page) => !page || page.partial || page.cursor !== null);
  const countLabel = openCount || !countPartial ? count.format(openCount) + (countPartial ? "+" : "") : null;
  const oddsRecords = showOdds ? positionReceipts.records.filter(({ state }) => view === "activity" ||
    (view === "positions" ? state === "open" || state === "pending" : state === "settled" || state === "refunded")) : [];
  const orders = showOdds ? positionReceipts.orders.filter(({ status }) => view === "activity" ||
    (view === "positions" && (status === "pending" || status === "resting"))) : [];
  const visible = selected.map((venue) => ({ venue, entry: entries[venue]?.key === key ? entries[venue] : undefined }));
  const items = visible.flatMap(({ entry }) => entry?.page?.rows ?? []);
  if (view !== "positions") items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const loading = (showOdds && positionReceipts.loading) || visible.some(({ entry }) => !entry || (entry.busy && !entry.page));
  const failed = (showOdds && positionReceipts.statusError) || visible.some(({ entry }) => entry?.error);
  const empty = !loading && !failed && !items.length && !oddsRecords.length && !orders.length;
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
      <button className="text-button" type="button" onClick={openAccounts}>Connected accounts <ChevronRight size={16}/></button>
      {(polyAccount || kalshiAccount) && <section className="portfolio-connections" aria-label="Venue orders">
        {polyAccount && <VenueOrderPanel key={polyAccount.address} account={{ venue: "Polymarket", account: polyAccount }}
          version={revision} marketLink={marketLink("Polymarket")}/>}
        {kalshiAccount && <VenueOrderPanel key={tradeAccountKey(kalshiAccount)} account={kalshiAccount}
          version={revision} marketLink={marketLink("Kalshi")}/>}
      </section>}
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className="topics portfolio-tabs" role="group" aria-label="Portfolio views">
        {portfolioViews.map((item) => <button type="button" key={item} aria-pressed={view === item} onClick={() => setView(item)}
          aria-label={item === "positions" && countLabel !== null ? "Positions, " + countLabel + " open" : undefined}>
          <span>{tabs[item]}{item === "positions" && countLabel !== null && <span className="position-count" aria-hidden="true">{countLabel}</span>}</span>
        </button>)}
      </div>
      {sources.length > 1 && <div className="topics portfolio-venues" role="group" aria-label="Portfolio source">
        {(["All", ...sources] as const).map((source) => <button type="button" key={source} aria-pressed={filter === source} onClick={() => setFilter(source)}>{source}</button>)}
      </div>}
      <section className="portfolio-results" aria-label={tabs[view]}>
        {showOdds && positionReceipts.statusError && <p className="fine" role="status">Couldn’t refresh Odds position status.</p>}
        {showOdds && positionReceipts.orderError && <p className="fine" role="status">Couldn’t refresh your limit orders.</p>}
        {orders.map(order => {
          const selection = { venue: order.terms.venue, id: order.terms.id };
          return <RestingLimitRow key={order.order} order={order} onChange={() => refresh(value => value + 1)}
            title={<h3 className="position-title"><a href={href(selection)} onClick={event => openMarket(event, selection, onOpen)}>{order.title}</a></h3>}/>;
        })}
        {oddsRecords.map((position) => <OddsPositionItem key={position.signature} position={position} view={view} now={now}
          check={positionReceipts.checks[position.signature]} onChange={() => refresh((value) => value + 1)} onOpen={onOpen} href={href} onPostTrade={onPostTrade}/>)}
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
