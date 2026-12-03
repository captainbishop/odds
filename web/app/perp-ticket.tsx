"use client";

import { ArrowDownRight, ArrowUpRight, ChevronDown, ExternalLink, Radio, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { PositionDraft } from "../lib/position-intent";
import { localnetReviewLink } from "../lib/position-intent";
import { isScenarioMarket } from "../lib/scenario";
import type { EntryWatchReference } from "../lib/scenario";
import { localPositionsEnabled, localScenariosEnabled } from "../lib/position-chain";
import { walletNetwork } from "../lib/wallet-chain";
import { openingCollateral, positionProtection } from "../lib/position-protocol";
import { reviewDepth } from "../lib/review";
import type { MarketDetail } from "../lib/types";
import { cents, clock } from "./display";
import { LocalPosition } from "./local-position";
import { testSol } from "./position-receipt";
import { PositionReviewDialog } from "./position-review-dialog";
import { VenueTicket } from "./venue-ticket";

const blocked = {
  size: "Enter 1 to 100,000 whole contracts.",
  unavailable: "Reference order book unavailable.",
  stale: "The latest order book is out of date.",
  depth: "Visible depth can’t fill this size. Try fewer contracts.",
  crossed: "Waiting for a consistent bid and ask.",
};

const sizes = [10, 50, 100, 500];
type OrderEstimate = { side: NonNullable<PositionDraft["side"]>; contracts: number; entry: number };

export function PerpTicket({ detail, book, now, draft, initialSide, initialContracts, refreshBook, ask }: {
  detail: MarketDetail;
  book: MarketDetail["book"];
  now: number;
  draft?: PositionDraft;
  initialSide?: PositionDraft["side"];
  initialContracts?: number | null;
  refreshBook: () => void;
  ask?: (side: PositionDraft["side"], contracts: number | null) => void;
}) {
  const scenario = isScenarioMarket(detail.market);
  const funded = localPositionsEnabled && (!scenario || localScenariosEnabled);
  const [entryWatch, setEntryWatch] = useState<EntryWatchReference>();
  const [side, setSide] = useState(scenario ? "up" : draft ? draft.side : initialSide ?? "up");
  const [size, setSize] = useState((draft?.contracts ?? initialContracts)?.toString() ?? "");
  const [review, setReview] = useState<OrderEstimate | null>(null);
  const [venueOrder, setVenueOrder] = useState(false);
  const contracts = Number(size);
  const validSize = Number.isSafeInteger(contracts) && contracts >= 1 && contracts <= 100_000;
  const exposure = side && now && validSize ? reviewDepth(book, side, contracts, now) : null;
  const entry = exposure?.status === "ready" ? Math.round(exposure.average * 10_000) : null;
  const terms = side && detail.rules && entry !== null && entry > 0 && entry < 10_000
    ? openingCollateral(entry, side, contracts, scenario) : null;
  const risk = terms && side && entry !== null ? positionProtection({ entry, side, contracts, id: detail.market.id, venue: detail.market.venue }) : null;
  const priceLoss = terms ? terms.trader - terms.closeFee + terms.protection : 0n;
  const traderShare = terms ? Number(terms.trader - terms.closeFee) / Number(priceLoss) : 0;
  const adverse = side === "up" ? "0¢" : "100¢";
  const favorable = side === "up" ? "100¢" : "0¢";
  const bookTime = book?.publishedAt ?? book?.fetchedAt;
  const refreshable = exposure?.status === "stale" || exposure?.status === "unavailable" || exposure?.status === "crossed";

  function changeSize(value: string) {
    setEntryWatch(undefined);
    setSize(value);
  }

  const accountTabs = !scenario && <div className="perp-sizes venue-ticket-switch" role="group" aria-label="Trading account">
    <button type="button" aria-pressed={!venueOrder} onClick={() => setVenueOrder(false)}>Odds</button>
    <button type="button" aria-pressed={venueOrder} onClick={() => setVenueOrder(true)}>{detail.market.venue}</button>
  </div>;
  if (venueOrder) return <>{accountTabs}<VenueTicket detail={detail} direction={side} quantity={validSize ? contracts : null}/></>;

  return <div className="perp-ticket" data-direction={side ?? undefined}>
    {accountTabs}
    <div className="perp-heading"><h2>{scenario ? "Scenario order" : "Order ticket"}</h2><span>{funded ? walletNetwork : "Preview"}</span></div>
    <p className="fine perp-outcome"><strong>{detail.market.outcome}</strong> · {detail.market.venue}</p>

    {!scenario && <div className="perp-side" role="group" aria-label="Position direction">
      <button type="button" aria-pressed={side === "up"} onClick={() => setSide("up")}>
        <strong><ArrowUpRight size={17}/> Long</strong><span>Price rises</span>
      </button>
      <button type="button" aria-pressed={side === "down"} onClick={() => setSide("down")}>
        <strong><ArrowDownRight size={17}/> Short</strong><span>Price falls</span>
      </button>
    </div>}

    <label className="perp-input"><span>Size</span><span className="perp-quantity">
      <input type="number" name="contracts" aria-label="Contracts" autoComplete="off" inputMode="numeric" min="1" max="100000" step="1"
        value={size} placeholder="0" onChange={(event) => changeSize(event.target.value)} />
      <span>contracts</span>
    </span></label>
    <div className="perp-sizes" role="group" aria-label="Set contract size">
      {sizes.map((amount) => <button type="button" aria-pressed={contracts === amount} key={amount} onClick={() => changeSize(String(amount))}>{amount}</button>)}
    </div>

    <dl className="ticket perp-breakdown perp-entry">
      <div><dt>Est. entry</dt><dd>{terms && entry !== null ? cents(entry / 10_000) : "—"}</dd></div>
      <div><dt>Worst fill in visible depth</dt><dd>{terms && exposure?.status === "ready" ? cents(exposure.limit) : "—"}</dd></div>
    </dl>
    {!detail.rules ? <p className="perp-blocked" role="status">Venue settlement rules are unavailable.</p>
      : size && !validSize ? <p className="perp-blocked" role="status">{blocked.size}</p>
      : exposure && exposure.status !== "ready" ? <p className="perp-blocked" role="status">
        {detail.marketClosed ? "This market is closed." : blocked[exposure.status]}
        {refreshable && !detail.marketClosed && <> <button type="button" className="text-button" onClick={refreshBook}>Refresh book</button></>}
      </p>
      : exposure?.status === "ready" && !terms ? <p className="perp-blocked" role="status">This price is outside the supported entry range.</p> : null}

    {scenario && entryWatch && <p className="fine">Watched entry · Limit {cents(entryWatch.limit / 10_000)}</p>}
    {!scenario && <section className="perp-protection" aria-label="Protection estimate">
      <div className="perp-protection-head"><h3><ShieldCheck size={17} aria-hidden="true"/> Funded protection</h3><span>{localPositionsEnabled ? "Quote required" : "Test SOL estimate"}</span></div>
      {terms && risk ? <>
        <p className="fine">Reserve kicks in at {side === "up" ? "≤" : "≥"} {cents(risk.firstCoveredMark / 10_000)} and covers the move to {adverse} at settlement.</p>
        <div className="perp-split" aria-hidden="true"><span style={{ width: `${traderShare * 100}%` }}/></div>
        <dl className="perp-deposits">
          <div><dt>Your margin for price loss</dt><dd>{testSol(terms.trader - terms.closeFee)}</dd></div>
          <div><dt>Protection deposit needed</dt><dd>{testSol(terms.protection)}</dd></div>
        </dl>
      </> : <p className="fine">{side && validSize ? "A quotable order book is required for the protection estimate."
        : "Choose a side and size to estimate margin and protection."}</p>}
    </section>}

    {terms && !scenario && <details className="perp-scenarios">
      <summary>P&amp;L at the bounds <ChevronDown size={15} aria-hidden="true"/></summary>
      <dl className="ticket perp-breakdown">
        <div><dt>Close at {adverse}</dt><dd data-pnl="-1">−{testSol(priceLoss)}</dd></div>
        <div><dt>Close at {favorable}</dt><dd data-pnl="1">+{testSol(terms.maker)}</dd></div>
      </dl>
      <p className="fine">Gross price P&amp;L in test SOL, before fees and protection. The position settles at its closing price.</p>
    </details>}

    {funded ? <LocalPosition detail={detail} book={book} side={side} contracts={contracts} canQuote={Boolean(terms && detail.rulesVersion)} now={now}
      entryWatch={entryWatch} onWatchDraft={(amount, watch) => { setSize(String(amount)); setEntryWatch(watch); }}/>
      : scenario ? <p className="fine">Funded scenario orders are unavailable in this preview.</p> : <button className="primary-button perp-review" type="button" disabled={!terms} onClick={() => {
        if (side && entry !== null && terms) setReview({ side, contracts, entry });
      }}>Review order</button>}
    {review && !scenario && <EstimateReview market={detail.market} review={review} close={() => setReview(null)}/>}
    {ask && <button className="text-button perp-ask" type="button" onClick={() => ask(side, validSize ? contracts : null)}><Radio size={15}/> Ask Odds about this trade</button>}
    {bookTime && <p className="fine perp-freshness">{detail.market.venue} depth · {clock(bookTime)}</p>}
  </div>;
}

function EstimateReview({ market, review, close }: { market: MarketDetail["market"]; review: OrderEstimate; close: () => void }) {
  const { side, contracts, entry } = review;
  const terms = openingCollateral(entry, side, contracts);
  const testLink = localnetReviewLink(process.env.NEXT_PUBLIC_ODDS_LOCALNET_PREVIEW_URL, { market, side, contracts });
  return <PositionReviewDialog market={market} mode="Test SOL estimate" close={close}>
    <dl className="ticket perp-breakdown" aria-label="Order estimate">
      <div><dt>Direction</dt><dd>{side === "up" ? "Long" : "Short"} · {market.outcome}</dd></div>
      <div><dt>Size</dt><dd>{contracts.toLocaleString("en")} contracts</dd></div>
      <div><dt>Estimated entry</dt><dd>{cents(entry / 10_000)}</dd></div>
      <div><dt>Your margin incl. close fee</dt><dd>{testSol(terms.trader)}</dd></div>
      <div><dt>Close fee included above</dt><dd>{testSol(terms.closeFee)}</dd></div>
      <div><dt>Protection deposit needed</dt><dd>{testSol(terms.protection)}</dd></div>
    </dl>
    <div className="position-review-actions">
      {testLink && <a href={testLink} className="primary-button">Review and sign on Localnet</a>}
      <a className={testLink ? "text-button" : "primary-button"} href={market.url} target="_blank" rel="noreferrer">Place a bet on {market.venue} <ExternalLink size={14}/></a>
    </div>
    {testLink && <p className="fine">Localnet checks a fresh quote before you sign.</p>}
  </PositionReviewDialog>;
}
