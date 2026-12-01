"use client";

import { ArrowDownRight, ArrowLeft, ArrowUpRight, ExternalLink, Radio, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Level, MarketDetail, Point, Venue } from "../lib/types";
import { findVolumeRush, reviewDepth } from "../lib/review";
import { cents, clock, compact, count, money } from "./display";
import { useClock, useRemote } from "./use-odds";

export type Selection = { venue: Venue; id: string };
type Side = "up" | "down";

function PriceChart({ history, outcome, venue }: { history: Point[]; outcome: string; venue: Venue }) {
  const prices = history.filter((point): point is Point & { price: number } => point.price !== null);
  if (prices.length < 2) return <p className="empty compact-empty">This venue hasn’t returned enough price history.</p>;
  const min = Math.max(0, Math.floor(Math.min(...prices.map((point) => point.price)) * 100 - 1) / 100);
  const max = Math.min(1, Math.ceil(Math.max(...prices.map((point) => point.price)) * 100 + 1) / 100);
  const start = prices[0].time;
  const end = prices.at(-1)!.time;
  const points = prices.map(({ price, time }) => [
    7 + ((time - start) / Math.max(1, end - start)) * 480,
    17 + ((max - price) / (max - min)) * 131,
  ]);
  const line = points.map(([x, y]) => x.toFixed(2) + "," + y.toFixed(2)).join(" ");
  const last = points.at(-1)!;
  return <figure className="price-chart">
    <svg viewBox="0 0 550 165" role="img" aria-label={outcome + " price history, ending at " + cents(prices.at(-1)!.price)}>
      <defs><linearGradient id="price-fill" x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".2"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
      {[max, (max + min) / 2, min].map((value, index) => <g key={index}>
        <path className="chart-grid" d={"M7 " + (17 + index * 65.5) + "H489"} />
        <text x="502" y={21 + index * 65.5}>{cents(value)}</text>
      </g>)}
      <polygon points={"7,148 " + line + " 487,148"} fill="url(#price-fill)" />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r="4" fill="currentColor" />
    </svg>
    <figcaption><span>{clock(start * 1000)}</span><span>{venue === "Kalshi" ? "Hourly trade close" : "CLOB price history"}</span><span>{clock(end * 1000)}</span></figcaption>
  </figure>;
}

function BookSide({ title, rows, side }: { title: string; rows: Level[]; side: "bid" | "ask" }) {
  const visible = rows.slice(0, 5);
  const max = Math.max(1, ...visible.map(({ size }) => size));
  return <div className={"book-side " + side}>
    <div className="book-label"><span>{title}</span><span>Size</span></div>
    {visible.map(({ price, size }, index) => <div className="book-level" key={price + ":" + index}>
      <span className="book-bar" style={{ width: (size / max * 100) + "%" }} />
      <strong>{cents(price)}</strong><span>{count.format(size)}</span>
    </div>)}
    {visible.length === 0 && <p className="empty compact-empty">No levels returned.</p>}
  </div>;
}

function Review({ detail, now, close }: { detail: MarketDetail; now: number; close: () => void }) {
  const [side, setSide] = useState<Side>("up");
  const [size, setSize] = useState("100");
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => { modal.current?.showModal(); }, []);
  const result = reviewDepth(detail.book, side, Number(size), now);
  const blocked = {
    size: "Enter a whole number from 1 to 100,000.",
    unavailable: "The reference order book is unavailable.",
    stale: "This order book is older than 30 seconds. Waiting for a fresh update.",
    depth: "The available reference book cannot fill this size.",
    crossed: "The venue returned overlapping bids and asks. Waiting for a consistent book.",
  };

  return <dialog ref={modal} onClose={close} aria-labelledby="review-heading">
    <div className="review-inner">
      <button className="icon-button" type="button" aria-label="Close order review" onClick={() => modal.current?.close()}><ArrowLeft size={20}/></button>
      <h2 id="review-heading">Review price exposure</h2>
      <p className="muted">{detail.market.title}</p>
      <p className="fine">Reference only · {detail.market.venue} · {detail.market.outcome}</p>
      <div className="side-toggle" aria-label="Exposure direction">
        <button type="button" aria-pressed={side === "up"} onClick={() => setSide("up")}><ArrowUpRight size={17}/> Up</button>
        <button type="button" aria-pressed={side === "down"} onClick={() => setSide("down")}><ArrowDownRight size={17}/> Down</button>
      </div>
      <label className="size-label">Units<input type="number" name="units" autoComplete="off" inputMode="numeric" min="1" max="100000" step="1" value={size} onChange={(event) => setSize(event.target.value)} /></label>
      {result.status === "ready" ? <dl className="ticket">
        <div><dt>Estimated reference entry</dt><dd>{cents(result.average)}</dd></div>
        <div><dt>Last level used</dt><dd>{cents(result.limit)}</dd></div>
        <div><dt>Loss on jump to {side === "up" ? "0¢" : "$1"}</dt><dd>{money.format(result.boundaryLoss)}</dd></div>
        <div><dt>Funded protection</dt><dd>Unavailable</dd></div>
      </dl> : <p role="status" className="notice">{blocked[result.status]}</p>}
      <p className="fine">Preview based on visible venue depth, before fees and funding. Order submission is unavailable.</p>
    </div>
  </dialog>;
}

export function MarketWorkspace({ selection, goBack }: { selection: Selection; goBack: () => void }) {
  const [revision, retry] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const now = useClock();
  const query = new URLSearchParams(selection).toString();
  const result = useRemote<MarketDetail>("/api/market?" + query, 8_000, revision);
  const detail = result.value;
  const book = result.error ? null : detail?.book ?? null;
  const rush = detail?.market.venue === "Kalshi" && now ? findVolumeRush(detail.history, now) : null;
  const probe = reviewDepth(book, "up", 1, now);
  return <>
    <header className="top-bar market-top">
      <button className="icon-button" onClick={goBack} aria-label="Back to timeline"><ArrowLeft size={22}/></button>
      <div><h1>Market</h1><span>{selection.venue}</span></div>
    </header>
    {result.loading && <p role="status" className="empty">Loading market and venue evidence…</p>}
    {result.error && <p role="status" className="notice">{result.error} <button className="text-button" onClick={() => retry((value) => value + 1)}>Retry</button></p>}
    {detail && <>
      <section className="market-intro">
        <p className="fine">{detail.market.venue} · {detail.market.category}</p>
        <h2>{detail.market.title}</h2>
        <div className="market-stats">
          <div><strong>{cents(detail.market.price)}</strong><span>{detail.market.outcome} · Venue {detail.market.venue === "Kalshi" ? "last price" : "indicative price"}</span></div>
          <div><strong>{detail.market.volumeUnit === "USD" ? "$" : ""}{compact.format(detail.market.volume24h)}</strong><span>24h {detail.market.volumeUnit === "USD" ? "volume" : "contracts"}</span></div>
          <button className="primary-button" disabled={!detail.rules} onClick={() => setReviewing(true)}>Review exposure</button>
        </div>
      </section>
      <section className="market-section">
        <h3>Price history</h3><PriceChart history={detail.history} outcome={detail.market.outcome} venue={detail.market.venue}/>
      </section>
      <section className="market-section">
        <div className="section-heading"><h3>Reference order book</h3>{book && <time dateTime={book.publishedAt ?? book.fetchedAt}>{book.publishedAt ? "Snapshot" : "Received"} {clock(book.publishedAt ?? book.fetchedAt)}</time>}</div>
        {book ? <>
          {probe.status === "stale" && <p className="notice">This snapshot is stale. Exposure estimates are paused.</p>}
          <div className="book"><BookSide title="Bids" rows={book.bids} side="bid"/><BookSide title="Asks" rows={book.asks} side="ask"/></div>
        </> : <p className="empty compact-empty">Order book unavailable.</p>}
      </section>
      <section className="market-section evidence">
        <div className="section-heading"><h3><Radio size={18}/> Odds Agent</h3><span>Venue evidence</span></div>
        {rush ? <p><strong>Volume rush.</strong> The hour ending {clock(rush.end * 1000)} traded {count.format(rush.latest)} contracts, {count.format(rush.ratio)}× the median of the previous 12 hours.</p>
          : <p>{detail.market.venue === "Kalshi" ? "A rush is flagged when a completed hour trades at least 100 contracts and reaches 3× the previous 12-hour median." : "Polymarket supplies 24-hour volume for this market. An hourly rush label requires comparable hourly trade counts."}</p>}
        <p className="muted">Volume alone gives no evidence of direction, cause, or trader identity.</p>
        {detail.resolutionSources.map((source) => <a key={source.url} className="outbound" href={source.url} target="_blank" rel="noreferrer">{source.name} <ExternalLink size={14}/></a>)}
        {detail.resolutionSources.length === 0 && <p className="fine">Open the venue rules for resolution-source details.</p>}
      </section>
      <section className="market-section rules">
        <div className="section-heading"><h3><ShieldCheck size={18}/> Resolution rules</h3><a className="outbound" href={detail.market.url} target="_blank" rel="noreferrer">{detail.market.venue} <ExternalLink size={14}/></a></div>
        {detail.market.closeAt && <p className="fine">Venue-listed end {clock(detail.market.closeAt)}</p>}
        <p>{detail.rules || "Rules unavailable from the venue."}</p>
        <p className="contract-id">{detail.market.id}</p>
      </section>
      {reviewing && <Review detail={{ ...detail, book }} now={now} close={() => setReviewing(false)}/>}
    </>}
  </>;
}
