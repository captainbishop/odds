"use client";

import type { TradeShare } from "../lib/community";

import { useEffect, useId, useRef, useState } from "react";
import { localScenariosEnabled, localThesisExitsEnabled, localPositionStatus, localTrader, requestLocalQuote, signLocalPosition } from "../lib/position-chain";
import { positionCollateral } from "../lib/position-protocol";
import type { PositionLeverage, PositionQuote, PositionRequest } from "../lib/position-protocol";
import type { MarketDetail } from "../lib/types";
import { isScenarioMarket, scenarioThesis } from "../lib/scenario";
import type { EntryWatchReference } from "../lib/scenario";
import { ScenarioEntryWatch, TestScenarioThesis } from "./scenario-tools";
import { thesisLimit } from "../lib/position-thesis";
import { positionReference } from "../lib/review";
import { broadcastTransfer, walletNetwork } from "../lib/wallet-chain";
import { readLocalPositions, reserveLocalPosition } from "../lib/wallet-store";
import type { LocalPosition as LocalPositionRecord } from "../lib/wallet-store";
import { cents } from "./display";
import { PositionReceipt, testSol as sol, usePositionReceipts } from "./position-receipt";
import { PositionReviewDialog } from "./position-review-dialog";
import { useOddsWallet } from "./use-odds-wallet";
import { ScenarioSuggestion } from "./scenario-suggestion";
import { RestingLimitReview, RestingLimitRow } from "./resting-limit-order";

export function LocalPosition({ detail, book, side, contracts, leverage, budget, canQuote, now, entryLimit, entryWatch, rests, onWatchDraft, onPostTrade }: {
  detail: MarketDetail; book: MarketDetail["book"]; side: PositionRequest["side"] | null; contracts: number;
  leverage?: PositionLeverage; budget: bigint | null; canQuote: boolean; now: number; entryWatch?: EntryWatchReference;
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
  const [review, setReview] = useState<{ quote: PositionQuote; entryLimit?: number } | null>(null);
  const quote = review?.entryLimit === entryLimit ? review?.quote : undefined;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const { records, setRecords, checks, statusError, orders, orderError } = usePositionReceipts(true, refresh);
  const active = !rests && quote && quote.terms.venue === detail.market.venue && quote.terms.id === detail.market.id &&
    quote.terms.rulesVersion === detail.rulesVersion && quote.terms.side === side && quote.terms.contracts === contracts &&
    quote.terms.leverage === leverage ? quote : null;
  const amounts = active && positionCollateral(active.terms);
  const withinBudget = budget === null || Boolean(amounts && amounts.trader <= budget);
  const seconds = active ? Math.max(0, Math.ceil((active.reviewUntil - now) / 1000)) : 0;
  const wantedThesis = allowExit ? officialReleaseWatch ? scenarioThesis : thesis.trim() : undefined;
  const matchesApproval = active?.thesisExit?.thesis === wantedThesis;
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

  function run(task: () => Promise<void>) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError("");
    void task().catch((cause: unknown) => setError(cause instanceof Error && cause.constructor === Error
      ? cause.message : "The Solana request failed. Try again.")).finally(() => { action.current = false; setBusy(false); });
  }

  function prepare(amount = contracts, watch = entryWatch) {
    const { rulesVersion, market } = detail;
    if (!side || (!watch && !canQuote) || !rulesVersion || pending) return;
    run(async () => {
      const signer = await localTrader(read);
      if (!signer) throw new Error("Open Wallet to connect a Solana wallet.");
      const next = await requestLocalQuote({ venue: market.venue, id: market.id, outcome: market.outcome, rulesVersion,
        trader: signer.address, side, contracts: amount, leverage, thesis: wantedThesis, entryWatch: watch, entryLimit });
      if (!watch && budget !== null && positionCollateral(next.terms).trader > budget) {
        setReview(null);
        throw new Error("The price moved above your margin budget. Review the new price.");
      }
      setReview({ quote: next, entryLimit });
    });
  }

  function dismiss() {
    setReview(null);
    setAllowExit(false);
    setThesis("");
    setError("");
  }

  function open() {
    if (!active || !seconds || !matchesApproval || pending || !withinBudget) return;
    run(async () => {
      const position = await signLocalPosition(active, read);
      if (!await reserveLocalPosition({ ...position, title: detail.market.title })) throw new Error("A position is already pending in this wallet.");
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
      rulesVersion={detail.rulesVersion} reviewDisabled={busy || pending || Boolean(active)} onReview={(size, watch) => {
      onWatchDraft(size, watch);
      prepare(size, watch);
    }}/>}
    {rests ? <RestingLimitReview detail={detail} side={side} contracts={contracts} limit={entryLimit ?? null} onChange={refreshReceipts}/>
      : <button className="primary-button" type="button" onClick={() => prepare()} disabled={busy || (!canQuote && !entryWatch) || pending}>
      {busy ? "Checking Solana…" : entryWatch ? "Review watched entry" : "Review order"}
    </button>}
    {active && amounts && <PositionReviewDialog market={detail.market} mode={walletNetwork + " · test SOL"} busy={busy} close={dismiss}>
      {localScenariosEnabled && !scenario && detail.market.venue === "Polymarket" && detail.market.outcome === "Yes" &&
        !detail.marketClosed && active.terms.side === "up" &&
        <ScenarioSuggestion id={active.terms.id} rules={active.terms.rulesVersion} contracts={active.terms.contracts}
          currentEntry={seconds ? active.terms.entry / 10_000 : null} busy={busy} onDismiss={() => reviewAction.current?.focus()}/>}
      <dl className="ticket perp-breakdown" aria-label="Test position quote">
        <div><dt>Direction</dt><dd>{active.terms.side === "up" ? "Long" : "Short"} · {active.terms.outcome}</dd></div>
        <div><dt>Entry</dt><dd>{cents(active.terms.entry / 10_000)}</dd></div>
        {!scenario && <div><dt>Isolated leverage</dt><dd>{active.terms.leverage ?? 2}×</dd></div>}
        {entryLimit !== undefined && <div><dt>{side === "down" ? "Minimum entry" : "Maximum entry"}</dt><dd>{cents(entryLimit / 10_000)}</dd></div>}
        <div><dt>Margin + close fee</dt><dd>{sol(amounts.trader)}</dd></div>
        <div><dt>Network fee + account rent</dt><dd>{sol(BigInt(active.rent) + BigInt(active.thesisExit?.rent ?? "0") + BigInt(active.networkFee))}</dd></div>
        <div className="perp-total"><dt>From your wallet now</dt><dd>{sol(amounts.trader + BigInt(active.rent) + BigInt(active.thesisExit?.rent ?? "0") + BigInt(active.networkFee))}</dd></div>
      </dl>
      <details className="perp-scenarios review-details"><summary>Size, fees and settlement</summary>
        <dl className="ticket perp-breakdown">
          <div><dt>Position units</dt><dd>{active.terms.contracts.toLocaleString("en")}</dd></div>
          <div><dt>Per 1¢ move</dt><dd>{sol(BigInt(active.terms.contracts) * 100n)}</dd></div>
          {!scenario && <div><dt>Funded protection</dt><dd>{sol(amounts.protection)}</dd></div>}
          {active.worstFill !== undefined && <div><dt>Worst reference fill</dt><dd>{cents(active.worstFill / 10_000)}</dd></div>}
          <div><dt>Close fee included above</dt><dd>{sol(amounts.closeFee)}</dd></div>
          <div><dt>Vault rent held after close</dt><dd>{sol(BigInt(active.rent))}</dd></div>
          {active.thesisExit && <div><dt>Thesis authorization rent</dt><dd>{sol(BigInt(active.thesisExit.rent))}</dd></div>}
          <div><dt>Network fee</dt><dd>{sol(BigInt(active.networkFee))}</dd></div>
          <div><dt>Settlement</dt><dd>{scenario ? "After both outcomes are final" : Math.floor(active.termSeconds / 60) + "m " + (active.termSeconds % 60) + "s"}</dd></div>
        </dl>
      </details>
      {detail.scenario && <TestScenarioThesis window={detail.scenario}/>}
      {localThesisExitsEnabled && <div className="position-thesis-form position-opening-thesis">
        <label className="position-thesis-opt-in">
          <input type="checkbox" checked={allowExit} disabled={busy} onChange={event => setAllowExit(event.target.checked)}/>
          Let Odds close if my thesis changes
        </label>
        {allowExit && <>
          {officialReleaseWatch ? <p className="fine">{scenarioThesis}</p> : <label>What needs to stay true?
            <textarea value={thesis} rows={2} maxLength={thesisLimit} disabled={busy} onChange={event => setThesis(event.target.value)}/>
          </label>}
          <p className="fine">Odds checks your thesis against publisher reports. Your opening signature lets Odds close this position at a fresh venue mark if a cited report contradicts it. You can revoke while the position is open.</p>
        </>}
      </div>}
      <p className="fine">{seconds ? "Quote expires in " + seconds + "s." : "Quote expired. Review a fresh quote."}</p>
      {error && <p role="status" className="perp-blocked">{error}</p>}
      <div className="position-review-actions">
        {seconds && matchesApproval && withinBudget ? <button ref={reviewAction} className="primary-button" type="button" onClick={open} disabled={busy || pending}>{busy ? "Signing…" : "Confirm open"}</button>
          : <button ref={reviewAction} className="primary-button" type="button" onClick={() => prepare()} disabled={busy || (!canQuote && !entryWatch) || pending || (allowExit && !wantedThesis)}>
            {busy ? "Checking quote…" : matchesApproval ? "Refresh quote" : allowExit ? "Review with permission" : "Review order"}
          </button>}
      </div>
    </PositionReviewDialog>}
    {error && !active && <p role="status" className="perp-blocked">{error}</p>}
    {(restingOrders.length > 0 || (rests && orderError)) && <section className="market-positions" aria-label="Your resting orders">
      <h3>Your orders</h3>
      {orderError && <p className="fine" role="status">Couldn’t refresh your limit orders.</p>}
      {restingOrders.map(order => <RestingLimitRow order={order} onChange={refreshReceipts} key={order.order}/>)}
    </section>}
    {(positions.length > 0 || statusError) && <section ref={positionsPanel} tabIndex={-1} className="market-positions" aria-labelledby={positionsHeading}>
      <h3 id={positionsHeading}>Your positions</h3>
      {statusError && <p role="status" className="fine">Couldn’t refresh position status.</p>}
      {openPositions.map((position) => <PositionReceipt position={position}
        reference={positionReference(position.terms, { ...detail, book }, now)}
        checkedAt={checks[position.signature]} onPostTrade={onPostTrade} onChange={() => setRefresh((value) => value + 1)} key={position.signature}>
        {position.state === "pending" && position.wire && <button className="text-button" type="button" disabled={busy || now >= position.reviewUntil}
          onClick={() => run(async () => {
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
