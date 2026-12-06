"use client";

import type { TradeShare } from "../lib/community";

import { ArrowDownRight, ArrowUpRight, ChevronDown, Radio, ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import type { AgentPositionDraft, PositionDraft } from "../lib/position-intent";
import { localnetReviewLink } from "../lib/position-intent";
import { isScenarioMarket } from "../lib/scenario";
import type { EntryWatchReference } from "../lib/scenario";
import { localPositionsEnabled, localScenariosEnabled } from "../lib/position-chain";
import { restingLimitsEnabled } from "../lib/position-network";
import { sizeForRestingLimit } from "../lib/resting-limit";
import { formatSol, parseSol, walletNetwork } from "../lib/wallet-chain";
import { leverageOptions, openingCollateral, positionProtection, validLeverage } from "../lib/position-protocol";
import type { PositionLeverage } from "../lib/position-protocol";
import { reviewDepth, satisfiesEntryLimit } from "../lib/review";
import { sizeForMargin } from "../lib/trade-size";
import type { MarketDetail } from "../lib/types";
import { marketKey } from "../lib/types";
import { limitUnits } from "../lib/venue-orders";
import { cents } from "./display";
import { LocalPosition } from "./local-position";
import { testSol } from "./position-receipt";
import { PositionReviewDialog } from "./position-review-dialog";
import { VenueTicket } from "./venue-ticket";
import { useLocal } from "./use-odds";

const blocked = {
  size: "Enter 1 to 100,000 whole contracts.",
  unavailable: "Reference order book unavailable.",
  stale: "The latest order book is out of date.",
  depth: "Visible depth can’t fill this size. Try fewer contracts.",
  crossed: "Waiting for a consistent bid and ask.",
};

const sizes = [10, 50, 100, 500];
const marginSizes = ["0.00001", "0.00005", "0.0001", "0.0005"];
type OrderEstimate = { side: NonNullable<PositionDraft["side"]>; contracts: number; entry: number };

export function PerpTicket({ detail, book, now, draft, initialSide, initialContracts, outcomeLabel, refreshBook, ask, onPostTrade, signedIn, requireAccount }: {
  detail: MarketDetail;
  book: MarketDetail["book"];
  now: number;
  draft?: AgentPositionDraft;
  initialSide?: PositionDraft["side"];
  initialContracts?: number | null;
  outcomeLabel?: string;
  refreshBook: () => void;
  ask?: (side: PositionDraft["side"], contracts: number | null, marginBudget?: string, entryLimit?: number, leverage?: PositionLeverage) => void;
  onPostTrade?: (trade: TradeShare) => void;
  signedIn: boolean;
  requireAccount: () => boolean;
}) {
  const scenario = isScenarioMarket(detail.market);
  const funded = localPositionsEnabled && (!scenario || localScenariosEnabled);
  const sizeId = useId();
  const leverageId = useId();
  const [entryWatch, setEntryWatch] = useState<EntryWatchReference>();
  const initialUnits = draft?.contracts ?? initialContracts;
  const [side, setSide] = useState(scenario ? "up" : draft ? draft.side : initialSide ?? "up");
  const [size, setSize] = useState(initialUnits?.toString() ?? draft?.budget ?? "");
  const [sizing, setSizing] = useState<"margin" | "units">(initialUnits ? "units" : "margin");
  const [unitBudget, setUnitBudget] = useState(initialUnits ? draft?.budget : undefined);
  const [review, setReview] = useState<OrderEstimate | null>(null);
  const [venueOrder, setVenueOrder] = useState(false);
  const [orderType, setOrderType] = useState<"Market" | "Limit">(!scenario && draft?.entryLimit !== undefined ? "Limit" : "Market");
  const [preferredLeverage, setPreferredLeverage] = useState<PositionLeverage>(draft?.leverage ?? 2);
  const [savedLimitPrice, setSavedLimitPrice] = useLocal("odds.limit-price." + marketKey(detail.market), "");
  const [draftLimitPrice, setDraftLimitPrice] = useState(draft?.entryLimit === undefined ? undefined : String(draft.entryLimit / 100));
  const limitPrice = draftLimitPrice ?? savedLimitPrice;
  const limit = orderType === "Limit" ? limitUnits(limitPrice) : null;
  const rests = restingLimitsEnabled && !scenario && orderType === "Limit";
  const leverage = scenario ? 1 : rests || !funded ? 2 : preferredLeverage;
  const budget = parseSol(sizing === "margin" ? size : unitBudget ?? "");
  const contracts = sizing === "units" ? (/^\d{1,6}$/.test(size) ? Number(size) : 0)
    : budget && side ? rests ? limit === null ? 0 : sizeForRestingLimit(side, limit, budget)
      : now && book ? sizeForMargin(book, side, now, budget, scenario, limit ?? undefined, leverage) : 0 : 0;
  const validSize = Number.isSafeInteger(contracts) && contracts >= 1 && contracts <= 100_000;
  const exposure = side && now && validSize ? reviewDepth(book, side, contracts, now) : null;
  const metLimit = orderType === "Market" || (limit !== null && side !== null && exposure?.status === "ready" &&
    satisfiesEntryLimit(side, Math.round(exposure.limit * 10_000), limit));
  const entry = exposure?.status === "ready" ? Math.round(exposure.average * 10_000) : null;
  const terms = side && metLimit && !detail.marketClosed && detail.rules && entry !== null && entry > 0 && entry < 10_000
    ? openingCollateral(entry, side, contracts, scenario, leverage) : null;
  const risk = terms && side && entry !== null ? positionProtection({ entry, side, contracts, leverage, id: detail.market.id, venue: detail.market.venue }) : null;
  const maxMargin = rests && side && limit !== null && validSize ? openingCollateral(limit, side, contracts).trader : null;
  const quotedMargin = rests ? maxMargin : terms?.trader;
  const overBudget = budget !== null && quotedMargin != null && quotedMargin > budget;
  const priceLoss = terms ? terms.trader - terms.closeFee + terms.protection : 0n;
  const adverse = side === "up" ? "0¢" : "100¢";
  const favorable = side === "up" ? "100¢" : "0¢";
  const refreshable = exposure?.status === "stale" || exposure?.status === "unavailable" || exposure?.status === "crossed";

  function changeSize(value: string) {
    setEntryWatch(undefined);
    setSize(value);
  }

  const accountTabs = !scenario && <div className="perp-sizes venue-ticket-switch" role="group" aria-label="Trading account">
    <button type="button" aria-pressed={!venueOrder} onClick={() => setVenueOrder(false)}>Odds · Perp</button>
    <button type="button" aria-pressed={venueOrder} onClick={() => { if (requireAccount()) setVenueOrder(true); }}>{detail.market.venue}</button>
  </div>;
  if (venueOrder) return <div className="perp-ticket venue-ticket-frame">
    {accountTabs}<VenueTicket detail={detail} direction={side}/>
  </div>;

  return <div className="perp-ticket" data-direction={side ?? undefined}>
    {accountTabs}
    <div className="perp-heading"><h2>{scenario ? "Window trade" : "Open position"}</h2><span>{funded ? walletNetwork : "Preview"}</span></div>
    {outcomeLabel && <p className="fine perp-outcome"><strong>{outcomeLabel}</strong></p>}

    {!scenario && <div className="perp-sizes venue-ticket-switch" role="group" aria-label="Order type">
      {(["Market", "Limit"] as const).map((kind) => <button key={kind} type="button" aria-pressed={kind === orderType}
        onClick={() => setOrderType(kind)}>{kind}</button>)}
    </div>}
    {!scenario && <div className="perp-side" role="group" aria-label="Position direction">
      <button type="button" aria-pressed={side === "up"} onClick={() => setSide("up")}>
        <strong><ArrowUpRight size={17}/> Long</strong>
      </button>
      <button type="button" aria-pressed={side === "down"} onClick={() => setSide("down")}>
        <strong><ArrowDownRight size={17}/> Short</strong>
      </button>
    </div>}
    {!scenario && <div className="perp-leverage" data-leverage={leverage}>
      <div className="perp-leverage-label">
        {funded && !rests ? <label htmlFor={leverageId}>Isolated leverage</label> : <span>Isolated leverage</span>}
        <strong>{leverage}×</strong>
      </div>
      {funded && !rests && <>
        <input id={leverageId} type="range" min={leverageOptions[0]} max={leverageOptions.at(-1)} step={1}
          value={leverage} aria-valuetext={leverage + "×"} onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (validLeverage(value)) setPreferredLeverage(value);
          }}/>
        <div className="perp-leverage-ticks" aria-hidden="true">{leverageOptions.map(value => <span key={value}>{value}×</span>)}</div>
      </>}
    </div>}

    {orderType === "Limit" && <label className="perp-input trade-limit">
      <span>{side === "down" ? "Minimum entry price" : "Maximum entry price"}</span>
      <span className="perp-quantity"><input type="text" inputMode="decimal" maxLength={5}
        autoComplete="off" placeholder="0" value={limitPrice} onChange={(event) => {
          setDraftLimitPrice(undefined); setSavedLimitPrice(event.target.value);
        }}/><span>¢</span></span>
    </label>}
    <div className="size-field">
      <div><label htmlFor={sizeId}>{sizing === "margin" ? "Margin budget" : "Size"}</label>
        <button type="button" className="text-button" onClick={() => {
          if (sizing === "margin") { setSizing("units"); setUnitBudget(undefined); changeSize(validSize ? String(contracts) : ""); }
          else { setSizing("margin"); changeSize(unitBudget ?? (quotedMargin == null ? "" : formatSol(quotedMargin))); }
        }}>{sizing === "margin" ? "Size by units" : "Size by amount"}</button>
      </div>
      <div className="perp-quantity">
        <input id={sizeId} type="text" autoComplete="off" inputMode={sizing === "margin" ? "decimal" : "numeric"}
          maxLength={16} value={size} placeholder="0" onChange={(event) => changeSize(event.target.value)}/>
        <span>{sizing === "margin" ? "test SOL" : "units"}</span>
      </div>
    </div>
    <div className="perp-sizes trade-amount-presets" role="group" aria-label={sizing === "margin" ? "Margin presets" : "Unit presets"}>
      {(sizing === "margin" ? marginSizes : sizes.map(String)).map((amount) => <button type="button" aria-pressed={size === amount}
        key={amount} onClick={() => changeSize(amount)}>{amount}</button>)}
    </div>

    {sizing === "units" && unitBudget && <p className="fine">Draft margin budget · {unitBudget} test SOL</p>}
    <p className="fine trade-currency-hint">Test SOL has no cash value.</p>
    <dl className="ticket perp-breakdown perp-entry">
      <div><dt>Estimated entry</dt><dd>{terms && entry !== null ? cents(entry / 10_000) : "—"}</dd></div>
      <div><dt>{rests ? "Max margin + close fee" : "Margin + close fee"}</dt><dd>{maxMargin !== null ? testSol(maxMargin) : terms ? testSol(terms.trader) : "—"}</dd></div>
    </dl>
    {detail.marketClosed ? <p className="perp-blocked" role="status">This market is closed.</p>
      : !detail.rules ? <p className="perp-blocked" role="status">Venue settlement rules are unavailable.</p>
      : orderType === "Limit" && limit === null ? <p className="fine">Set the price you want to enter at or better.</p>
      : overBudget ? <p className="perp-blocked" role="status">This size exceeds your margin budget at the quoted price.</p>
      : !rests && orderType === "Limit" && size && !metLimit && (sizing === "units" || budget !== null)
        ? <p className="perp-blocked" role="status">Waiting for live depth within your limit. Review and sign when it becomes available.</p>
      : size && !validSize ? <p className="perp-blocked" role="status">{sizing === "units" ? blocked.size
        : !budget ? "Enter a positive test SOL amount." : rests ? "This budget is too small at your limit." : !book ? "Waiting for the order book." : "No fill fits this margin at current prices."}</p>
      : rests ? null : exposure && exposure.status !== "ready" ? <p className="perp-blocked" role="status">
        {blocked[exposure.status]}
        {refreshable && <> <button type="button" className="text-button" onClick={refreshBook}>Refresh book</button></>}
      </p>
      : exposure?.status === "ready" && !terms ? <p className="perp-blocked" role="status">This price is outside the supported entry range.</p> : null}

    {scenario && entryWatch && <p className="fine">Watched entry · Limit {cents(entryWatch.limit / 10_000)}</p>}
    {!scenario && leverage > 1 && (!risk || risk.reserve > 0n) && <details className="perp-scenarios protection-summary">
      <summary><span><ShieldCheck size={17} aria-hidden="true"/> Funded protection</span>{risk && risk.reserve > 0n && <strong>{(side === "up" ? "≤" : "≥") + " " + cents(risk.firstCoveredMark / 10_000)}</strong>}</summary>
      {terms && risk ? <>
        <p className="fine">Reserve kicks in at {side === "up" ? "≤" : "≥"} {cents(risk.firstCoveredMark / 10_000)} and covers the move to {adverse} at settlement.</p>
      </> : <p className="fine">The reserve covers losses beyond your price margin at settlement. Review a quote for your protection level.</p>}
    </details>}

    {terms && !scenario && <details className="perp-scenarios">
      <summary>Size and payoff <ChevronDown size={15} aria-hidden="true"/></summary>
      <dl className="ticket perp-breakdown">
        <div><dt>Position units</dt><dd>{contracts.toLocaleString("en")}</dd></div>
        <div><dt>Price exposure before reserve</dt><dd>{testSol(priceLoss)}</dd></div>
        <div><dt>Your margin at risk</dt><dd>{testSol(terms.trader - terms.closeFee)}</dd></div>
        <div><dt>Per 1¢ move</dt><dd>{testSol(BigInt(contracts) * 100n)}</dd></div>
        {exposure?.status === "ready" && <div><dt>Worst reference fill</dt><dd>{cents(exposure.limit)}</dd></div>}
        <div><dt>Close at {adverse}</dt><dd data-pnl="-1">−{testSol(priceLoss)}</dd></div>
        <div><dt>Close at {favorable}</dt><dd data-pnl="1">+{testSol(terms.maker)}</dd></div>
      </dl>
      <p className="fine">Venue prices are quoted in cents. Odds settles in test SOL. Move estimates exclude fees and protection.</p>
    </details>}

    {funded && signedIn ? <LocalPosition detail={detail} book={book} side={side} contracts={rests && overBudget ? 0 : contracts} leverage={scenario || rests ? undefined : leverage}
      budget={budget} sizeByMargin={sizing === "margin"} canQuote={Boolean(terms && detail.rulesVersion && !overBudget)} now={now} rests={rests}
      entryLimit={limit ?? undefined} entryWatch={entryWatch} onPostTrade={onPostTrade} onWatchDraft={(amount, watch) => { setSizing("units"); setSize(String(amount)); setEntryWatch(watch); }}/>
      : !signedIn ? <button className="primary-button perp-review" type="button" onClick={requireAccount}>Sign in to trade</button>
      : scenario ? <p className="fine">Funded scenario orders are unavailable in this preview.</p> : <button className="primary-button perp-review" type="button" disabled={!terms || overBudget} onClick={() => {
        if (side && entry !== null && terms) setReview({ side, contracts, entry });
      }}>Review order</button>}
    {review && !scenario && <EstimateReview market={detail.market} review={review} close={() => setReview(null)}/>}
    {ask && <button className="text-button perp-ask" type="button"
      onClick={() => ask(side, validSize ? contracts : null, budget === null ? undefined : formatSol(budget), limit ?? undefined, leverage)}><Radio size={15}/> Ask Odds</button>}
  </div>;
}

function EstimateReview({ market, review, close }: { market: MarketDetail["market"]; review: OrderEstimate; close: () => void }) {
  const { side, contracts, entry } = review;
  const terms = openingCollateral(entry, side, contracts);
  const testLink = localnetReviewLink(process.env.NEXT_PUBLIC_ODDS_LOCALNET_PREVIEW_URL, { market, side, contracts });
  return <PositionReviewDialog market={market} mode="Test SOL estimate" close={close}>
    <dl className="ticket perp-breakdown" aria-label="Order estimate">
      <div><dt>Direction</dt><dd>{side === "up" ? "Long" : "Short"} · {market.outcome}</dd></div>
      <div><dt>Estimated entry</dt><dd>{cents(entry / 10_000)}</dd></div>
      <div><dt>Your margin incl. close fee</dt><dd>{testSol(terms.trader)}</dd></div>
      <div><dt>Close fee included above</dt><dd>{testSol(terms.closeFee)}</dd></div>
      <div><dt>Protection deposit needed</dt><dd>{testSol(terms.protection)}</dd></div>
    </dl>
    <details className="perp-scenarios review-details"><summary>Position details</summary>
      <dl className="ticket perp-breakdown"><div><dt>Position units</dt><dd>{contracts.toLocaleString("en")}</dd></div></dl>
    </details>
    <div className="position-review-actions">
      {testLink && <a href={testLink} className="primary-button">Review and sign on Localnet</a>}
    </div>
    <p className="fine">{testLink ? "Localnet checks a fresh quote before you sign." : "Funded Odds trading is unavailable in this preview."}</p>
  </PositionReviewDialog>;
}
