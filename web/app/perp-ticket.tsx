"use client";

import { ArrowDownRight, ArrowUpRight, ChevronDown, Radio, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { PositionDraft } from "../lib/position-intent";
import { localPositionsEnabled } from "../lib/position-chain";
import { openingCollateral } from "../lib/position-protocol";
import { reviewDepth } from "../lib/review";
import type { MarketDetail } from "../lib/types";
import { cents, clock } from "./display";
import { LocalPosition } from "./local-position";
import { testSol } from "./position-receipt";

const blocked = {
  size: "Enter 1 to 100,000 whole contracts.",
  unavailable: "Reference order book unavailable.",
  stale: "Waiting for a fresh order book.",
  depth: "Visible depth can’t fill this size. Try fewer contracts.",
  crossed: "Waiting for a consistent bid and ask.",
};

const sizes = [10, 50, 100, 500];

export function PerpTicket({ detail, book, now, draft, initialSide, ask }: {
  detail: MarketDetail;
  book: MarketDetail["book"];
  now: number;
  draft?: PositionDraft;
  initialSide?: PositionDraft["side"];
  ask?: (side: PositionDraft["side"], contracts: number | null) => void;
}) {
  const [side, setSide] = useState(draft ? draft.side : initialSide ?? "up");
  const [size, setSize] = useState(draft?.contracts?.toString() ?? "");
  const contracts = Number(size);
  const validSize = Number.isSafeInteger(contracts) && contracts >= 1 && contracts <= 100_000;
  const exposure = side && now && validSize ? reviewDepth(book, side, contracts, now) : null;
  const entry = exposure?.status === "ready" ? Math.round(exposure.average * 10_000) : null;
  const terms = side && detail.rules && entry !== null && entry > 0 && entry < 10_000
    ? openingCollateral(entry, side, contracts) : null;
  const priceLoss = terms ? terms.trader - terms.closeFee + terms.protection : 0n;
  const traderShare = terms ? Number(terms.trader - terms.closeFee) / Number(priceLoss) : 0;
  const direction = side === "down" ? "short" : "long";
  const adverse = side === "up" ? "0¢" : "100¢";
  const favorable = side === "up" ? "100¢" : "0¢";
  const bookTime = book?.publishedAt ?? book?.fetchedAt;

  return <div className="perp-ticket" data-direction={side ?? undefined}>
    <div className="perp-heading"><h2>Order ticket</h2><span>{localPositionsEnabled ? "Localnet" : "Preview"}</span></div>
    <p className="fine perp-outcome"><strong>{detail.market.outcome}</strong> · {detail.market.venue}</p>

    <div className="perp-side" role="group" aria-label="Position direction">
      <button type="button" aria-pressed={side === "up"} onClick={() => setSide("up")}>
        <strong><ArrowUpRight size={17}/> Long</strong><span>Price rises</span>
      </button>
      <button type="button" aria-pressed={side === "down"} onClick={() => setSide("down")}>
        <strong><ArrowDownRight size={17}/> Short</strong><span>Price falls</span>
      </button>
    </div>

    <label className="perp-input"><span>Size</span><span className="perp-quantity">
      <input type="number" name="contracts" aria-label="Contracts" autoComplete="off" inputMode="numeric" min="1" max="100000" step="1"
        value={size} placeholder="0" onChange={(event) => setSize(event.target.value)} />
      <span>contracts</span>
    </span></label>
    <div className="perp-sizes" role="group" aria-label="Set contract size">
      {sizes.map((amount) => <button type="button" aria-pressed={contracts === amount} key={amount} onClick={() => setSize(String(amount))}>{amount}</button>)}
    </div>

    <dl className="ticket perp-breakdown perp-entry">
      <div><dt>Est. entry</dt><dd>{terms && entry !== null ? cents(entry / 10_000) : "—"}</dd></div>
      <div><dt>Worst fill in visible depth</dt><dd>{terms && exposure?.status === "ready" ? cents(exposure.limit) : "—"}</dd></div>
    </dl>
    {!detail.rules ? <p className="perp-blocked" role="status">Venue settlement rules are unavailable.</p>
      : size && !validSize ? <p className="perp-blocked" role="status">{blocked.size}</p>
      : exposure && exposure.status !== "ready" ? <p className="perp-blocked" role="status">{blocked[exposure.status]}</p>
      : exposure?.status === "ready" && !terms ? <p className="perp-blocked" role="status">This price is outside the supported entry range.</p> : null}

    <section className="perp-protection" aria-label="Protection estimate">
      <div className="perp-protection-head"><h3><ShieldCheck size={17} aria-hidden="true"/> Funded protection</h3><span>{localPositionsEnabled ? "Quote required" : "Test SOL estimate"}</span></div>
      {terms ? <>
        <p className="fine">Coverage for a move to {adverse} at close.</p>
        <div className="perp-split" aria-hidden="true"><span style={{ width: `${traderShare * 100}%` }}/></div>
        <dl className="perp-deposits">
          <div><dt>Your margin for price loss</dt><dd>{testSol(terms.trader - terms.closeFee)}</dd></div>
          <div><dt>Protection deposit needed</dt><dd>{testSol(terms.protection)}</dd></div>
        </dl>
      </> : <p className="fine">Choose a side and size to see the margin and protection needed to cover the maximum price loss.</p>}
    </section>

    {terms && <details className="perp-scenarios">
      <summary>P&amp;L at the bounds <ChevronDown size={15} aria-hidden="true"/></summary>
      <dl className="ticket perp-breakdown">
        <div><dt>Close at {adverse}</dt><dd data-pnl="-1">−{testSol(priceLoss)}</dd></div>
        <div><dt>Close at {favorable}</dt><dd data-pnl="1">+{testSol(terms.maker)}</dd></div>
      </dl>
      <p className="fine">Gross price P&amp;L in test SOL, before fees and protection. The position settles at its closing price.</p>
    </details>}

    {localPositionsEnabled ? <LocalPosition detail={detail} side={side} contracts={contracts} canQuote={Boolean(terms && detail.rulesVersion)} now={now}/> : <>
      {terms && <details className="perp-preview">
        <summary className="primary-button">Review {direction} preview</summary>
        <dl className="ticket perp-breakdown">
          <div><dt>Your margin incl. close fee</dt><dd>{testSol(terms.trader)}</dd></div>
          <div><dt>Maker deposit</dt><dd>{testSol(terms.maker)}</dd></div>
          <div><dt>Close fee</dt><dd>{testSol(terms.closeFee)}</dd></div>
        </dl>
        <p className="fine">Illustrative fixed-term Localnet terms. A signed quote and vault receipt confirm actual funding.</p>
      </details>}
      <p className="fine perp-footer">Test position signing is available on Localnet.</p>
    </>}
    {ask && <button className="text-button perp-ask" type="button" onClick={() => ask(side, validSize ? contracts : null)}><Radio size={15}/> Ask Odds about this trade</button>}
    {bookTime && <p className="fine perp-freshness">{detail.market.venue} depth · {clock(bookTime)}</p>}
  </div>;
}
