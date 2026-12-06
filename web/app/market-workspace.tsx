"use client";

import { ArrowLeft, ArrowUpRight, Bell, BellRing, ChevronDown, Radio, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { marketRef } from "../lib/community";
import type { MarketRef, TradeShare } from "../lib/community";
import type { PositionLeverage } from "../lib/position-protocol";
import type { AgentPositionDraft, PositionDraft } from "../lib/position-intent";
import { findVolumeRush, reviewDepth } from "../lib/review";
import type { Market, MarketDetail, Point, Story, Venue } from "../lib/types";
import type { ComposeRequest } from "./community";
import { cents, clock, compact, count } from "./display";
import { LoadingMark } from "./loading-mark";
import { MarketNews } from "./market-news";
import { OutcomeChart } from "./outcome-chart";
import { isScenarioMarket } from "../lib/scenario";
import { ScenarioPayoff } from "./scenario-tools";
import { PerpTicket } from "./perp-ticket";
import { useClock, useRemote } from "./use-odds";
import "./trading-workspace.css";

export type Selection = { venue: Venue; id: string };

function PriceChart({ history, outcome, venue, scenario }: { history: Point[]; outcome: string; venue: Venue; scenario: boolean }) {
  const fill = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const prices = history.filter((point): point is Point & { price: number } => point.price !== null);
  if (prices.length < 2) return <p className="fine trade-empty">Price history unavailable.</p>;
  const min = Math.max(0, Math.floor(Math.min(...prices.map(({ price }) => price)) * 100 - 1) / 100);
  const max = Math.min(1, Math.ceil(Math.max(...prices.map(({ price }) => price)) * 100 + 1) / 100);
  const start = prices[0].time;
  const end = prices.at(-1)!.time;
  const points = prices.map(({ price, time }) => ({ x: 8 + ((time - start) / Math.max(1, end - start)) * 502,
    y: 19 + ((max - price) / (max - min)) * 199 }));
  const line = points.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const selected = Math.min(cursor ?? points.length - 1, points.length - 1);
  const point = points[selected];
  const change = prices.at(-1)!.price - prices[0].price;

  function inspect(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * 565 / bounds.width;
    setCursor(points.reduce((nearest, point, index) => Math.abs(point.x - x) < Math.abs(points[nearest].x - x) ? index : nearest, 0));
  }
  function move(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setCursor(Math.max(0, Math.min(points.length - 1, selected + (event.key === "ArrowLeft" ? -1 : 1))));
  }

  return <figure className="price-chart">
    <div className="chart-readout"><strong>{cents(prices[selected].price)}</strong>
      {cursor === null ? <span data-move={Math.sign(change)}>{change > 0 ? "+" : change < 0 ? "−" : ""}{cents(Math.abs(change))} in range</span>
        : <time dateTime={new Date(prices[selected].time * 1000).toISOString()}>{clock(prices[selected].time * 1000)}</time>}</div>
    <svg viewBox="0 0 565 235" role="img" aria-label={`${outcome} price history, ${cents(prices[selected].price)}. Use arrow keys to inspect.`} tabIndex={0}
      onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={() => setCursor(null)} onKeyDown={move} onBlur={() => setCursor(null)}>
      <defs><linearGradient id={fill} x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".23"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
      {[max, (max + min) / 2, min].map((value, index) => <g key={index}>
        <path className="chart-grid" d={`M8 ${19 + index * 99.5}H510`}/>
        <text x="521" y={23 + index * 99.5}>{cents(value)}</text>
      </g>)}
      <polygon points={`8,218 ${line} 510,218`} fill={`url(#${fill})`}/>
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinejoin="round"/>
      {cursor !== null && <path className="chart-crosshair" d={`M${point.x} 19V218`}/>}
      <circle cx={point.x} cy={point.y} r="4" fill="currentColor"/>
    </svg>
    <figcaption><span>{clock(start * 1000)}</span><span>{scenario ? "Paired reference history" : venue === "Kalshi" ? "Hourly closes" : "CLOB history"}</span><span>{clock(end * 1000)}</span></figcaption>
  </figure>;
}

function DepthLadder({ book, now }: { book: MarketDetail["book"]; now: number }) {
  if (!book) return <p className="fine trade-empty">Order book unavailable.</p>;
  const asks = book.asks.slice(0, 5);
  const bids = book.bids.slice(0, 5);
  const max = Math.max(1, ...[asks, bids].map((levels) => levels.reduce((depth, level) => depth + level.size, 0)));
  const spread = bids[0] && asks[0] && asks[0].price > bids[0].price ? asks[0].price - bids[0].price : null;
  const status = now ? reviewDepth(book, "up", 1, now).status : null;
  function rows(levels: typeof asks, side: "bid" | "ask") {
    let depth = 0;
    const entries = levels.map(({ price, size }, index) => {
      depth += size;
      return <div role="row" className={`ladder-level ${side}`} key={`${price}:${index}`}>
        <span className="ladder-bar" style={{ width: `${depth / max * 100}%` }} aria-hidden="true"/>
        <strong role="cell">{cents(price)}</strong><span role="cell">{count.format(size)}</span><span role="cell">{compact.format(depth)}</span>
      </div>;
    });
    return levels.length ? side === "ask" ? entries.reverse() : entries
      : <div className="ladder-empty" role="row"><span role="cell">No {side === "ask" ? "asks" : "bids"}</span></div>;
  }
  return <>
    {status === "stale" && <p className="fine trade-empty">Snapshot is stale.</p>}
    {status === "crossed" && <p className="fine trade-empty">Waiting for a consistent spread.</p>}
    <div className="ladder" role="table" aria-label="Reference order book in contracts">
      <div className="ladder-label" role="row"><span role="columnheader">Price</span><span role="columnheader">Size</span><span role="columnheader">Total</span></div>
      {rows(asks, "ask")}
      <div className="ladder-spread" role="row"><span role="cell">Spread</span><strong role="cell">{cents(spread)}</strong></div>
      {rows(bids, "bid")}
    </div>
  </>;
}

export function MarketWorkspace({ selection, initialSide, initialContracts, agentDraft, startTrading, goBack, backLabel = "Back to timeline",
  onCompose, watching, onWatch, event, onSelect, onPostTrade, openStory, onAsk, requireAccount, signedIn }: {
  selection: Selection; initialSide?: PositionDraft["side"]; initialContracts?: number | null;
  agentDraft?: { draft: AgentPositionDraft; revision: string };
  startTrading?: boolean;
  goBack: () => void; backLabel?: string; onCompose: (request: ComposeRequest) => void;
  watching: boolean; onWatch: (market: Market) => void;
  event?: { title: string; options: { label: string; market: Market }[] }; onSelect: (market: Market, side?: PositionDraft["side"]) => void;
  onPostTrade: (trade: TradeShare) => void; openStory: (story: Story) => void;
  onAsk: (market: MarketRef, side: PositionDraft["side"], contracts: number | null, marginBudget?: string, entryLimit?: number, leverage?: PositionLeverage) => void;
  requireAccount: () => boolean; signedIn: boolean;
}) {
  const ticket = useRef<HTMLElement>(null);
  const [revision, retry] = useState(0);
  const now = useClock();
  const query = new URLSearchParams(selection).toString();
  const result = useRemote<MarketDetail>("/api/market?" + query, 8_000, revision);
  const detail = result.value;
  const hasDetail = Boolean(detail);
  const market = detail?.market;
  const draft = agentDraft && market && agentDraft.draft.market.venue === market.venue && agentDraft.draft.market.id === market.id &&
    agentDraft.draft.market.outcome === market.outcome ? agentDraft.draft : undefined;
  const outcomes = event && event.options.length > 1 ? event.options : null;
  const chartSelection = outcomes?.find(({ market: option }) => option.id === selection.id);
  const chartMarket = market ?? chartSelection?.market;
  const selectedOutcome = chartSelection?.label;
  const priceLabel = selectedOutcome ?? market?.outcome ?? "Market";
  const scenario = Boolean(market && isScenarioMarket(market));
  const book = result.error ? null : detail?.book ?? null;
  const rush = market?.venue === "Kalshi" && detail && now ? findVolumeRush(detail.history, now) : null;

  useEffect(() => {
    if (!hasDetail || !(startTrading || initialSide) || !window.matchMedia("(max-width: 850px)").matches) return;
    const frame = window.requestAnimationFrame(() => ticket.current?.scrollIntoView({ block: "start" }));
    return () => window.cancelAnimationFrame(frame);
  }, [hasDetail, initialSide, startTrading]);

  function trade() {
    ticket.current?.focus({ preventScroll: true });
    ticket.current?.scrollIntoView({ block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  return <main id="main" className="center market-terminal trading-workspace">
    <header className="top-bar market-top">
      <button className="icon-button" type="button" onClick={goBack} aria-label={backLabel}><ArrowLeft size={22}/></button>
      <span>Market</span>
      {detail && <button className="primary-button workspace-trade-jump" type="button" onClick={trade}>Trade <ArrowUpRight size={16} aria-hidden="true"/></button>}
    </header>
    {result.loading && <LoadingMark label="Loading market details"/>}
    {result.error && <p role="status" className="notice">{result.error} <button className="text-button" onClick={() => retry((value) => value + 1)}>Retry</button></p>}
    {detail && market && <>
      <section className="market-intro terminal-intro">
        <p className="fine terminal-market-label">{scenario ? "Odds window" : market.venue} · {market.category}</p>
        <h1>{event?.title ?? market.title}</h1>
        <div className="market-stats terminal-stats">
          <div><strong>{cents(market.price)}</strong><span>{scenario ? detail.venueResult !== undefined ? "Final result" : "Indicative mark"
            : priceLabel + (market.venue === "Kalshi" ? " · Last trade" : " · Indicative")}</span></div>
          {!scenario && <div><strong>{market.volumeUnit === "USD" ? "$" : ""}{compact.format(market.volume24h)}</strong><span>24h {market.volumeUnit === "USD" ? "volume" : "contracts"}</span></div>}
          {market.closeAt && <div><strong>{clock(market.closeAt)}</strong><span>{scenario ? "Later cutoff" : "Venue-listed end"}</span></div>}
        </div>
      </section>

    </>}
    {chartMarket && <div className="workspace-grid">
        <div className="workspace-market">
          <div className="workspace-board">
            <section className="terminal-chart" aria-label="Market chart">
              {scenario && detail && market ? <>
                <div className="section-heading"><h2>{priceLabel} price</h2></div>
                <PriceChart history={detail.history} outcome={priceLabel} venue={market.venue} scenario/>
              </> : <OutcomeChart market={chartMarket} outcomes={outcomes ?? undefined}/>}
            </section>
            {outcomes && <section className="market-outcomes" id="market-outcomes" aria-labelledby="market-outcomes-title">
              <h2 id="market-outcomes-title">Bet options</h2>
              <div className="workspace-options">
                {outcomes.map(({ label, market: option }) => {
                  const current = option.id === selection.id;
                  return <button type="button" className="workspace-option" key={option.id} aria-pressed={current}
                    onClick={() => { if (!current) onSelect(option); }}>
                    <span>{label}</span><strong>{cents(current ? chartMarket.price : option.price)}</strong>
                  </button>;
                })}
              </div>
            </section>}
          </div>
          <MarketNews market={chartMarket} openStory={openStory}/>
        </div>
        {detail && market && <aside ref={ticket} className="trade-rail" id="trade-ticket" aria-label="Order ticket" tabIndex={-1}>
          {detail.scenario && <ScenarioPayoff window={detail.scenario}/>}
          <PerpTicket key={[selection.id, initialSide, initialContracts, draft && agentDraft?.revision].join(":")}
            detail={detail} book={book} now={now} outcomeLabel={selectedOutcome} draft={draft} initialSide={initialSide} initialContracts={initialContracts}
            requireAccount={requireAccount} signedIn={signedIn}
            refreshBook={() => retry((value) => value + 1)} onPostTrade={onPostTrade}
            ask={(side, contracts, marginBudget, entryLimit, leverage) => onAsk(marketRef(market), side, contracts, marginBudget, entryLimit, leverage)}/>
        </aside>}
        {detail && market && <div className="terminal-context">
          <div className="market-social">
            <button type="button" className="text-button" onClick={() => { if (requireAccount()) onCompose({ type: "Forecast", market: marketRef(market) }); }}>Forecast</button>
            <button type="button" className="text-button watch-button" aria-pressed={watching} onClick={() => { if (requireAccount()) onWatch(market); }}>
              {watching ? <BellRing size={15}/> : <Bell size={15}/>} {watching ? "Watching" : "Watch"}
            </button>
            {!detail.scenario && <a className="text-button" href={"/embed?" + query + "&preview=1"} target="_blank" rel="noopener noreferrer">Embed chart</a>}
          </div>
          <details className="market-section terminal-book">
            <summary><strong>Order book</strong><ChevronDown size={15} aria-hidden="true"/></summary>
            <DepthLadder book={book} now={now}/>
          </details>
          {rush && <section className="market-section evidence">
            <div className="section-heading"><h3><Radio size={17}/> Volume rush</h3><time dateTime={new Date(rush.end * 1000).toISOString()}>{clock(rush.end * 1000)}</time></div>
            <p>{count.format(rush.latest)} contracts traded in one hour, {count.format(rush.ratio)}× the prior 12-hour median.</p>
          </section>}
          <details className="market-section rules" id="market-rules">
            <summary><span><ShieldCheck size={17} aria-hidden="true"/> Settlement rules</span><ChevronDown size={15} aria-hidden="true"/></summary>
            <p>{detail.rules || "Venue rules unavailable."}</p>
            {detail.resolutionSources.length > 0 && <p className="fine">{detail.resolutionSources.map(({ name }) => name).join(" · ")}</p>}
          </details>
        </div>}
      </div>}
  </main>;
}
