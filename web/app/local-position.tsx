"use client";

import type { TradeShare } from "../lib/community";
import { ChevronRight } from "lucide-react";

import { useEffect, useId, useRef, useState } from "react";
import { localScenariosEnabled, localThesisExitsEnabled, localPositionStatus, localTrader, requestLocalQuote } from "../lib/position-chain";
import { positionCollateral } from "../lib/position-protocol";
import type { PositionLeverage, PositionQuote, PositionRequest } from "../lib/position-protocol";
import type { MarketDetail } from "../lib/types";
import { isScenarioMarket, scenarioThesis } from "../lib/scenario";
import type { EntryWatchReference } from "../lib/scenario";
import { ScenarioEntryWatch, TestScenarioThesis } from "./scenario-tools";
import { thesisLimit } from "../lib/position-thesis";
import type { ThesisIntentReview } from "../lib/position-thesis-intent";
import { positionReference } from "../lib/review";
import { broadcastTransfer, walletNetwork } from "../lib/wallet-chain";
import { readLocalPositions } from "../lib/wallet-store";
import type { LocalPosition as LocalPositionRecord } from "../lib/wallet-store";
import { PositionReceipt, usePositionReceipts } from "./position-receipt";
import { PositionReviewDialog } from "./position-review-dialog";
import { OpenQuoteDetails, signAndReservePosition } from "./open-position-review";
import { useOddsWallet } from "./use-odds-wallet";
import { ScenarioSuggestion } from "./scenario-suggestion";
import { RestingLimitReview, RestingLimitRow } from "./resting-limit-order";

export function LocalPosition({ detail, book, side, contracts, leverage, budget, sizeByMargin, canQuote, now, entryLimit, entryWatch, rests, onWatchDraft, onPostTrade }: {
  detail: MarketDetail; book: MarketDetail["book"]; side: PositionRequest["side"] | null; contracts: number;
  leverage?: PositionLeverage; budget: bigint | null; sizeByMargin: boolean; canQuote: boolean; now: number; entryWatch?: EntryWatchReference;
  entryLimit?: number;
  rests?: boolean;
  onWatchDraft?: (size: number, watch: EntryWatchReference) => void;
  onPostTrade?: (trade: TradeShare) => void;
}) {
  const { read } = useOddsWallet();
  const scenario = isScenarioMarket(detail.market);
  const officialReleaseWatch = detail.scenario?.officialReleaseWatch === true;
  const action = useRef(false);
  const reviewAction = useRef<HTMLButtonElement>(null);
  const positionsPanel = useRef<HTMLElement>(null);
  const submitted = useRef<LocalPositionRecord["signature"] | null>(null);
  const positionsHeading = useId();
  const [allowExit, setAllowExit] = useState(false);
  const [thesis, setThesis] = useState("");
  const [thesisIntent, setThesisIntent] = useState<{ text: string; result: ThesisIntentReview | "unavailable" } | null>(null);
  const [review, setReview] = useState<{ quote: PositionQuote; entryLimit?: number; budget: bigint | null;
    sizeByMargin: boolean; watch?: EntryWatchReference } | null>(null);
  const quote = review?.quote;
  const [error, setError] = useState("");
  const [working, setWorking] = useState<"review" | "sign" | "resend" | null>(null);
  const busy = working !== null;
  const [refresh, setRefresh] = useState(0);
  const { records, setRecords, checks, statusError, orders, orderError } = usePositionReceipts(true, refresh);
  const orderChanged = review && (rests || detail.marketClosed || review.quote.terms.venue !== detail.market.venue ||
    review.quote.terms.id !== detail.market.id || review.quote.terms.outcome !== detail.market.outcome ||
    review.quote.terms.rulesVersion !== detail.rulesVersion || review.quote.terms.side !== side ||
    review.quote.terms.leverage !== leverage || review.entryLimit !== entryLimit ||
    (review.watch ? review.watch.token !== entryWatch?.token || review.watch.revision !== entryWatch?.revision
      : review.budget !== budget || review.sizeByMargin !== sizeByMargin) ||
    (!review.sizeByMargin && review.quote.terms.contracts !== contracts));
  const withinBudget = budget === null || Boolean(quote && positionCollateral(quote.terms).trader <= budget);
  const seconds = quote ? Math.max(0, Math.ceil((quote.reviewUntil - now) / 1000)) : 0;
  const wantedThesis = allowExit ? officialReleaseWatch ? scenarioThesis : thesis.trim() : undefined;
  const checkedIntent = thesisIntent?.text === wantedThesis ? thesisIntent?.result : undefined;
  const intent = checkedIntent === "unavailable" ? undefined : checkedIntent;
  const exitRule = intent?.kind === "clear" ? intent : undefined;
  const clarification = intent?.kind === "clarify" ? intent : undefined;
  const quoteThesis = officialReleaseWatch ? wantedThesis : exitRule?.condition;
  const matchesApproval = (!allowExit || Boolean(quoteThesis)) && quote?.thesisExit?.thesis === quoteThesis;
  const canConfirm = seconds > 0 && matchesApproval && withinBudget;
  const pending = records.some(({ state }) => state === "pending");
  const positions = records.filter(({ terms }) => terms.venue === detail.market.venue && terms.id === detail.market.id && terms.outcome === detail.market.outcome);
  const openPositions = positions.filter(({ state }) => state === "pending" || state === "open");
  const history = positions.filter(({ state }) => state !== "pending" && state !== "open");
  const restingOrders = orders.filter(({ terms, status }) => terms.venue === detail.market.venue && terms.id === detail.market.id &&
    terms.outcome === detail.market.outcome && (status === "pending" || status === "resting"));
  const refreshReceipts = () => setRefresh(value => value + 1);

  useEffect(() => {
    if (submitted.current && positionsPanel.current && records.some(({ signature }) => signature === submitted.current)) {
      submitted.current = null;
      positionsPanel.current.focus();
    }
  }, [records]);

  function run(operation: NonNullable<typeof working>, task: () => Promise<void>) {
    if (action.current) return;
    action.current = true;
    setWorking(operation);
    setError("");
    void task().catch((cause: unknown) => setError(cause instanceof Error && cause.constructor === Error
      ? cause.message : "The Solana request failed. Try again.")).finally(() => { action.current = false; setWorking(null); });
  }

  function prepare(amount = contracts, watch = entryWatch, chosenRule?: string) {
    const { rulesVersion, market } = detail;
    if (!side || !rulesVersion || detail.marketClosed || pending || orderChanged || (!review && !watch && !canQuote)) return;
    if (allowExit && (!wantedThesis || (clarification && !chosenRule))) return;
    const margin = sizeByMargin && !watch ? budget : null;
    const requested = amount || (margin !== null ? quote?.terms.contracts : undefined);
    if (requested === undefined || !Number.isInteger(requested) || requested < 1 || requested > 100_000) {
      setError("Choose a size that fits the current order book.");
      return;
    }
    run("review", async () => {
      let condition = chosenRule ?? quoteThesis;
      if (review && wantedThesis && !condition) {
        const result = await fetch("/api/agent/thesis-intent", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ thesis: wantedThesis, market: market.title.slice(0, 300) }), signal: AbortSignal.timeout(11_000),
        }).then(response => response.ok ? response.json() as Promise<ThesisIntentReview> : null).catch(() => null);
        setThesisIntent({ text: wantedThesis, result: result ?? "unavailable" });
        if (result?.kind !== "clear") return;
        condition = result.condition;
      }
      const signer = await localTrader(read);
      if (!signer) throw new Error("Open Wallet to connect a Solana wallet.");
      const next = await requestLocalQuote({ venue: market.venue, id: market.id, outcome: market.outcome, rulesVersion,
        trader: signer.address, side, contracts: requested, leverage, thesis: condition, entryWatch: watch, entryLimit,
        marginBudgetLamports: margin?.toString() });
      if (!watch && budget !== null && positionCollateral(next.terms).trader > budget) {
        throw new Error("The price moved above your margin budget. Refresh the quote.");
      }
      setReview({ quote: next, entryLimit, budget, sizeByMargin: margin !== null, watch });
      if (condition && review) requestAnimationFrame(() => reviewAction.current?.focus({ preventScroll: true }));
    });
  }

  function dismiss() {
    setReview(null);
    setAllowExit(false);
    setThesis("");
    setThesisIntent(null);
    setError("");
  }

  function open() {
    if (!quote || orderChanged || !matchesApproval || pending || !withinBudget) return;
    if (Date.now() >= quote.reviewUntil) {
      prepare();
      return;
    }
    run("sign", async () => {
      const position = await signAndReservePosition(quote, detail.market.title, read);
      submitted.current = position.signature;
      setRecords(await readLocalPositions(position.terms.trader));
      dismiss();
      try { await broadcastTransfer(position.wire!, position.signature); }
      catch { setError("Submission status is uncertain. Check the pending position before opening another."); }
      setRefresh((value) => value + 1);
    });
  }

  return <section className="local-position" aria-label={scenario ? "Open scenario position" : "Open protected position"}>
    {detail.scenario && detail.rulesVersion && onWatchDraft && <ScenarioEntryWatch window={detail.scenario} marketId={detail.market.id}
      rulesVersion={detail.rulesVersion} reviewDisabled={busy || pending || Boolean(review)} onReview={(size, watch) => {
      onWatchDraft(size, watch);
      prepare(size, watch);
    }}/>}
    {rests ? <RestingLimitReview detail={detail} side={side} contracts={contracts} limit={entryLimit ?? null} onChange={refreshReceipts}/>
      : <button className="primary-button" type="button" onClick={() => prepare()} disabled={busy || (!canQuote && !entryWatch) || pending}>
      {busy ? "Checking Solana…" : entryWatch ? "Review watched entry" : "Review order"}
    </button>}
    {review && <PositionReviewDialog market={detail.market} mode={walletNetwork + " · test SOL"} busy={busy} close={dismiss}>
      {localScenariosEnabled && !scenario && detail.market.venue === "Polymarket" && detail.market.outcome === "Yes" &&
        !orderChanged && review.quote.terms.side === "up" &&
        <ScenarioSuggestion id={review.quote.terms.id} rules={review.quote.terms.rulesVersion} contracts={review.quote.terms.contracts}
          currentEntry={seconds ? review.quote.terms.entry / 10_000 : null} busy={busy} onDismiss={() => reviewAction.current?.focus()}/>}
      <OpenQuoteDetails quote={review.quote} entryLimit={review.entryLimit}/>
      {detail.scenario && <TestScenarioThesis window={detail.scenario}/>}
      {localThesisExitsEnabled && <div className="position-thesis-form position-opening-thesis">
        <label className="position-thesis-opt-in">
          <input type="checkbox" checked={allowExit} disabled={busy} onChange={event => setAllowExit(event.target.checked)}/>
          Let Odds close if my thesis changes
        </label>
        {allowExit && <>
          {officialReleaseWatch ? <p className="fine">{scenarioThesis}</p> : exitRule ? <div className="thesis-selected">
            <strong>Your exit trigger</strong>
            <button type="button" className="text-button" disabled={busy} onClick={() => setThesisIntent(null)}>Edit</button>
            <p>{exitRule.condition}</p>
            {exitRule.explanation !== exitRule.condition && <p className="fine">{exitRule.explanation}</p>}
          </div> : <label>What news would change your mind?
            <textarea value={thesis} rows={2} maxLength={thesisLimit} disabled={busy}
              placeholder={detail.market.category === "Sports"
                ? "Example: Exit if the team confirms a key player won’t play." : "Write a thesis or an exit condition for this market."}
              onChange={event => { setThesis(event.target.value); setThesisIntent(null); }}/>
          </label>}
          {checkedIntent === "unavailable" ? <p className="fine" role="status">Odds couldn’t check this wording. Retry, or place the order without delegating an exit.</p>
            : clarification ? <section className="thesis-clarification" aria-label="Clarify exit trigger">
              <p className="thesis-question" role="status">{clarification.question}</p>
              {clarification.choices.length === 0 && <p className="fine">Add that detail to your instruction above.</p>}
              {clarification.choices.map(({ label, condition }) => <button key={condition} type="button" className="thesis-choice"
                disabled={busy || pending || Boolean(orderChanged)} onClick={() => {
                  if (!wantedThesis || orderChanged || pending || action.current) return;
                  setThesisIntent({ text: wantedThesis, result: { kind: "clear", condition, explanation: condition } });
                  prepare(contracts, entryWatch, condition);
                }}><span><strong>{label}</strong><span>{condition}</span></span><ChevronRight size={16} aria-hidden="true"/></button>)}
            </section> : null}
          <p className="fine">Signing lets Odds close this position at a fresh venue mark if new reporting meets your terms. Revoke from your open position.</p>
        </>}
      </div>}
      {orderChanged ? <p role="status" className="perp-blocked">The order or market terms changed. Close this review and review again.</p>
        : matchesApproval && working !== "review" && <p className="fine">{seconds ? "Quote expires in " + seconds + "s." : "Quote expired. Refresh to review the latest price."}</p>}
      {error && <p role="status" className="perp-blocked">{error}</p>}
      <div className="position-review-actions">
        {!orderChanged && !clarification && <button ref={reviewAction} className="primary-button" type="button"
          onClick={canConfirm ? open : () => prepare()} disabled={busy || pending || (allowExit && !wantedThesis)}>
          {working === "sign" ? "Signing…" : busy ? "Checking review…" : canConfirm ? "Confirm open"
            : checkedIntent === "unavailable" ? "Retry exit rule" : matchesApproval || exitRule ? "Refresh quote"
              : allowExit ? "Review exit rule" : "Review order"}
        </button>}
      </div>
    </PositionReviewDialog>}
    {error && !review && <p role="status" className="perp-blocked">{error}</p>}
    {(restingOrders.length > 0 || (rests && orderError)) && <section className="market-positions" aria-label="Your resting orders">
      <h3>Your orders</h3>
      {orderError && <p className="fine" role="status">Couldn’t refresh your limit orders.</p>}
      {restingOrders.map(order => <RestingLimitRow order={order} onChange={refreshReceipts} key={order.order}/>)}
    </section>}
    {(positions.length > 0 || statusError) && <section ref={positionsPanel} tabIndex={-1} className="market-positions" aria-labelledby={positionsHeading}>
      <h3 id={positionsHeading}>Your positions <span className="position-count">{openPositions.filter(({ state }) => state === "open").length}</span></h3>
      {statusError && <p role="status" className="fine">Couldn’t refresh position status.</p>}
      {openPositions.map((position) => <PositionReceipt position={position}
        reference={positionReference(position.terms, { ...detail, book }, now)}
        checkedAt={checks[position.signature]} onPostTrade={onPostTrade} onChange={() => setRefresh((value) => value + 1)} key={position.signature}>
        {position.state === "pending" && position.wire && <button className="text-button" type="button" disabled={busy || now >= position.reviewUntil}
          onClick={() => run("resend", async () => {
            if (position.wire && (await localPositionStatus(position)).state === "pending") await broadcastTransfer(position.wire, position.signature);
            setRefresh((value) => value + 1);
          })}>Resend signed transaction</button>}
      </PositionReceipt>)}
      {history.length > 0 && <details className="market-position-history" open={openPositions.length === 0}>
        <summary>Position history ({history.length})</summary>
        {history.map((position) => <PositionReceipt position={position} key={position.signature}/>)}
      </details>}
    </section>}
  </section>;
}
