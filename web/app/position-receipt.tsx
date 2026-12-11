"use client";

import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown, ShieldCheck } from "lucide-react";
import { isScenarioMarket, scenarioIdentity } from "../lib/scenario";
import { localTrader, positionSupportsTriggers, refreshLocalPositions } from "../lib/position-chain";
import { PERP_POSITION, positionCollateral, positionLiquidation, positionPhase, positionPriceResult, positionProtection } from "../lib/position-protocol";
import type { PositionReference } from "../lib/review";
import { formatSol, walletScope } from "../lib/wallet-chain";
import { copyToken } from "../lib/copy-fill";
import type { TradeShare } from "../lib/community";
import { restingLimitsEnabled } from "../lib/position-network";
import { syncRestingLimits } from "../lib/resting-limit-chain";
import { readLocalPositions } from "../lib/wallet-store";
import type { LocalPosition, PositionState, SavedRestingLimit } from "../lib/wallet-store";
import { readPositionCosts, realizedPosition } from "../lib/position-accounting";
import { cents, clock, count } from "./display";
import { PositionExitControl } from "./position-exit";
import { PositionTriggerControl } from "./position-triggers";
import { PositionThesisControl, ThesisExitEvidence } from "./position-thesis";
import { useOddsWallet } from "./use-odds-wallet";
import "./position-accounting.css";

export const positionStatusLabels: Record<PositionState, string> = {
  pending: "Confirming", open: "Open", settled: "Settled", refunded: "Refunded",
  expired: "Order expired", failed: "Order failed", "old-network": "Previous validator",
};

export const testSol = (amount: bigint) => formatSol(amount) + " test SOL";
const signedSol = (amount: bigint) => (amount < 0n ? "−" : amount > 0n ? "+" : "") + testSol(amount < 0n ? -amount : amount);
const pnlTone = (amount: bigint) => amount < 0n ? -1 : amount > 0n ? 1 : 0;

export type PositionCheck = { time: number; fresh: boolean };

export function usePositionReceipts(enabled: boolean, revision: number) {
  const { read, selection } = useOddsWallet();
  const [recordSelection, setRecordSelection] = useState<string>();
  const [records, setRecords] = useState<LocalPosition[]>([]);
  const [checks, setChecks] = useState<Partial<Record<string, PositionCheck>>>({});
  const [statusError, setStatusError] = useState(false);
  const [orders, setOrders] = useState<SavedRestingLimit[]>([]);
  const [orderSelection, setOrderSelection] = useState<string>();
  const [orderError, setOrderError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: number;
    let failures = 0;
    async function load() {
      let interval = 10_000;
      try {
        const signer = await localTrader(read);
        if (restingLimitsEnabled) {
          try {
            const limits = signer ? await syncRestingLimits(signer.address) : { orders: [], failed: false };
            if (!alive) return;
            setOrders(limits.orders);
            setOrderSelection(selection);
            setOrderError(limits.failed);
            if (limits.orders.some(order => order.status === "pending" || order.cancel)) interval = 2_500;
          } catch {
            if (alive) {
              setOrderError(true);
              setOrderSelection(undefined);
            }
          }
        }
        const saved = signer ? await readLocalPositions(signer.address) : [];
        if (!alive) return;
        setRecordSelection(selection);
        setRecords(saved);
        setLoaded(true);
        if (saved.some(({ state, refund, close, triggers, thesisExit }) => state === "pending" || refund || close ||
          (state === "open" && (thesisExit?.state === "armed" || (triggers && (triggers.takeProfit !== null || triggers.stopLoss !== null)))))) interval = 2_500;
        const results = await refreshLocalPositions(saved.filter(({ state, settlement }) => state === "pending" || state === "open" ||
          (!settlement && (state === "settled" || state === "refunded"))));
        const refreshed = signer ? await readLocalPositions(signer.address) : [];
        if (alive) {
          const failed = results.some(({ status }) => status === "rejected");
          const times = new Map(results.flatMap(result => result.status === "fulfilled" ? [result.value] : []));
          failures = failed || [...times.values()].includes(null) ? Math.min(failures + 1, 3) : 0;
          setStatusError(failed);
          setChecks(previous => Object.fromEntries(refreshed.flatMap<[string, PositionCheck]>(({ signature, state }) => {
            if (state !== "open") return [];
            const time = times.get(signature);
            const last = previous[signature];
            if (time != null && (!last || time >= last.time)) return [[signature, { time, fresh: true }]];
            return last ? [[signature, { ...last, fresh: false }]] : [];
          })));
          setRecords(refreshed);
        }
      } catch {
        if (alive) {
          failures = Math.min(failures + 1, 3);
          setStatusError(true);
          setRecordSelection(selection);
          setRecords([]);
          setOrders([]);
          setChecks({});
          setLoaded(true);
        }
      } finally {
        if (alive) timer = window.setTimeout(load, Math.min(interval * 2 ** failures, 30_000));
      }
    }
    void load();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [enabled, revision, read, selection]);
  const current = recordSelection === selection;
  return { records: current ? records : [], setRecords, orders: orderSelection === selection ? orders : [], orderError: current && orderError,
    checks: current ? checks : {}, statusError: current && statusError, loading: enabled && (!loaded || !current) };
}

const markStatus = {
  changed: "Market terms changed", closed: "Venue closed", stale: "Book is stale",
  "one-sided": "No two-sided book", crossed: "Book is crossed", unavailable: "Unavailable",
};
const closeReasons = {
  manual: "Closed manually", term: "Term ended", trigger: "Price trigger",
  thesis: "Thesis exit", resolution: "Venue resolved", refund: "Refund claimed", liquidation: "Liquidated", void: "Market voided",
};

export function PositionReceipt({ position, reference, check, market, onChange, onPostTrade, children }: {
  position: LocalPosition; reference?: PositionReference; check?: PositionCheck; market?: ReactNode;
  onChange?: () => void; onPostTrade?: (trade: TradeShare) => void; children?: ReactNode;
}) {
  const { terms, settlement, state } = position;
  const realized = realizedPosition(position);
  const { positionEstimates } = useOddsWallet();
  const [share, setShare] = useState("");
  const [receipt, setReceipt] = useState<{ signature: string; costs: Awaited<ReturnType<typeof readPositionCosts>> }>();
  const { signature } = position;
  const shortVault = position.vault.slice(-7);
  const quoteTime = terms.observed > 0 ? new Date(terms.observed * 1000).toISOString() : null;
  const costs = receipt?.signature === signature ? receipt.costs : null;
  const hasSettlement = Boolean(settlement);
  const readCosts = useEffectEvent(() => readPositionCosts(position));
  useEffect(() => {
    if (!hasSettlement || receipt?.signature === signature) return;
    let alive = true;
    void readCosts().catch(() => null).then(result => {
      if (alive) setReceipt({ signature, costs: result });
    });
    return () => { alive = false; };
  }, [hasSettlement, receipt?.signature, signature]);
  const scenario = isScenarioMarket(terms);
  const eventPerp = !scenario && terms.expires === PERP_POSITION;
  const liquidation = eventPerp ? positionLiquidation(terms) : null;
  const openingMargin = positionCollateral(terms).trader;
  const venuePair = scenario ? scenarioIdentity(terms.id) : null;
  const risk = positionProtection(terms);
  const phase = positionPhase(terms.expires, check?.time ?? null);
  const exitKind = position.close ? "close" : position.refund ? "refund" : phase === "active" ? "close" : phase === "refundable" ? "refund" : null;
  const confirmedReason = settlement?.reason ? closeReasons[settlement.reason] : state === "refunded" ? closeReasons.refund
    : settlement?.trigger ? settlement.trigger.kind === "takeProfit" ? "Take profit" : "Stop loss"
      : settlement?.thesisExit ? closeReasons.thesis : settlement?.scenarioResult ? "Window resolved"
        : costs ? closeReasons[costs.reason] : undefined;
  const status = state !== "open" ? confirmedReason ?? positionStatusLabels[state] : position.close ? "Close pending" : position.refund ? "Refund pending" : phase === "refundable" ? "Refund eligible"
    : phase === "settling" ? "Awaiting settlement" : check?.fresh ? "Open" : "Open · last known";
  const trackable = state === "open" && (phase === "active" || phase === "unknown") &&
    reference?.kind !== "changed" && reference?.kind !== "closed" && reference?.kind !== "resolved";
  const liveReference = trackable && reference?.kind === "live" ? reference : null;
  const freshEstimate = phase === "active" && check?.fresh ? liveReference : null;
  const estimatePrice = freshEstimate?.price;
  const estimateAt = freshEstimate?.at;
  useEffect(() => {
    if (!trackable) positionEstimates?.delete(signature);
    else if (estimatePrice !== undefined && estimateAt !== undefined) {
      positionEstimates?.set(signature, { price: estimatePrice, at: estimateAt });
    }
  }, [trackable, estimatePrice, estimateAt, signature, positionEstimates]);
  const previousEstimate = trackable ? positionEstimates?.get(signature) : undefined;
  const shownMark = liveReference ?? previousEstimate;
  const shownEstimate = freshEstimate ?? previousEstimate;
  const pnl = shownEstimate ? positionPriceResult(terms, Math.round(shownEstimate.price * 10_000)).pnl : null;
  const resolved = reference?.kind === "resolved" ? reference : null;
  const referenceStatus = reference && reference.kind !== "live" && reference.kind !== "resolved" ? markStatus[reference.kind] : "Unavailable";
  const remaining = !check?.fresh || eventPerp ? null : Math.max(0, terms.expires - check.time);
  const mark = freshEstimate ? Math.round(freshEstimate.price * 10_000) : null;
  const protecting = liquidation && mark !== null && (terms.side === "up"
    ? mark <= liquidation.unprotectedMark && mark > liquidation.liquidationMark
    : mark >= liquidation.unprotectedMark && mark < liquidation.liquidationMark);

  function tradeShare(): TradeShare {
    return { fill: copyToken({ network: walletScope, venue: terms.venue, id: terms.id, signature: position.signature }),
      market: { venue: terms.venue, id: terms.id, title: (position.title ?? terms.id).slice(0, 250), outcome: terms.outcome.slice(0, 120) } };
  }
  function fillLink() {
    const url = new URL("/?view=agent", window.location.origin);
    url.hash = "fill=" + tradeShare().fill;
    return url.href;
  }
  async function shareFill() {
    const url = fillLink();
    try { await navigator.clipboard.writeText(url); setShare("Link copied"); }
    catch { setShare(url); }
  }
  return <article className="local-position-receipt" aria-label={(position.title ?? terms.id) + " position " + shortVault}>
    <div className="position-header">
      <div>{market}
        <p className="position-side"><strong data-side={terms.side}>{terms.side === "up" ? "Long" : "Short"}</strong>
          <span>{terms.outcome} · {terms.venue}</span>
          <span>{count.format(terms.contracts)} units{!scenario && " · " + (terms.leverage ?? 2) + "×"}</span></p>
        <p className="position-identity"><code title={"Vault " + position.vault}>#{shortVault}</code>
          {quoteTime && <time dateTime={quoteTime}>Quoted {clock(quoteTime)}</time>}</p>
      </div>
      <span className="position-status" data-state={state === "open" && phase !== "active" ? phase : state}>{status}</span>
    </div>
    <dl className="position-metrics">
      <div><dt>Opening margin + close fee</dt><dd>{formatSol(openingMargin)} <small>test SOL</small></dd></div>
      <div><dt>Entry</dt><dd>{cents(terms.entry / 10_000)}</dd></div>
      {state === "open" && <>
        <div><dt>{resolved ? "Venue result" : "Reference mark"}</dt>
          {resolved ? <dd aria-label={`${terms.venue} result, ${cents(resolved.price)}`}>
            {terms.venue === "Kalshi" && (resolved.price === 1 ? "Yes · " : resolved.price === 0 ? "No · " : "")}{cents(resolved.price)}
          </dd> : shownMark ? <>
            <dd>{cents(shownMark.price)}</dd>
            <small className="position-mark-time">{!liveReference && "Last updated "}
              <time dateTime={shownMark.at} title={shownMark.at}>{clock(shownMark.at)}</time></small>
          </> : <dd className="position-missing">{phase === "refundable" || phase === "settling" ? "Term ended" : referenceStatus}</dd>}
        </div>
        <div><dt>{phase === "refundable" || phase === "settling" ? "Odds settlement" : "Est. price P&L"}</dt>
          {pnl === null ? <dd className="position-missing">{phase === "refundable" ? "No close recorded"
            : phase === "settling" ? "Awaiting close" : !check?.fresh ? "Checking position status" : "Mark required"}</dd>
            : <><dd data-pnl={pnl < 0n ? -1 : pnl > 0n ? 1 : 0}>{pnl < 0n ? "−" : pnl > 0n ? "+" : ""}
              {formatSol(pnl < 0n ? -pnl : pnl)} <small>test SOL</small></dd>
              {!freshEstimate && shownEstimate && <small className="position-mark-time">Last updated {" "}
                <time dateTime={shownEstimate.at} title={shownEstimate.at}>{clock(shownEstimate.at)}</time></small>}</>}
        </div>
        {eventPerp && <div><dt>Liquidation price</dt><dd>{liquidation ? cents(liquidation.liquidationMark / 10_000) : "None"}</dd></div>}
      </>}
      {state === "settled" && settlement && <div><dt>{settlement.scenarioResult || settlement.reason === "resolution" ? "Final payout mark"
        : scenario || settlement.trigger || settlement.thesisExit || (costs && costs.reason !== "term") ? "Closing mark" : "Settlement mark"}</dt>
        <dd>{cents(settlement.mark / 10_000)}</dd></div>}
      {settlement && <div><dt>{state === "refunded" ? "Deposit returned" : "Payout"}</dt>
        <dd>{formatSol(settlement.traderPayout)} <small>test SOL</small></dd></div>}
    </dl>
    {realized && <section className="position-accounting" aria-label="Trade breakdown">
      <div className="position-accounting-head">
        <h3>{costs ? "Realized P&L after fees" : "Realized P&L before network fees"}</h3>
        <strong data-pnl={pnlTone(realized.result - (costs?.networkFees ?? 0n))}>{signedSol(realized.result - (costs?.networkFees ?? 0n))}</strong>
      </div>
      <dl className="ticket perp-breakdown">
        <div><dt>Price P&amp;L</dt><dd data-pnl={pnlTone(realized.pnl)}>{signedSol(realized.pnl)}</dd></div>
        {realized.reserveUsed > 0n && <div><dt>Protection paid</dt><dd>{signedSol(realized.reserveUsed)}</dd></div>}
        <div><dt>Odds close fee</dt><dd>{signedSol(-realized.closeFee)}</dd></div>
        <div><dt>Solana network fees</dt><dd>{costs ? signedSol(-costs.networkFees)
          : receipt?.signature === position.signature ? "History unavailable" : "Checking receipt…"}</dd></div>
        {costs && <>
          <div><dt>Account rent held</dt><dd>{testSol(costs.rent)}</dd></div>
          <div className="perp-total"><dt>Wallet change incl. rent</dt>
            <dd data-pnl={pnlTone(realized.result - costs.networkFees - costs.rent)}>{signedSol(realized.result - costs.networkFees - costs.rent)}</dd></div>
        </>}
      </dl>
      {costs && costs.rent > 0n && <p className="fine">Rent is SOL still held in the trade’s accounts.</p>}
    </section>}
    <div className="position-footer">
      {settlement?.thesisExit && <ThesisExitEvidence position={position}/>}
      {settlement?.scenarioResult && venuePair && <span>
        <a className="outbound" href={"/?view=markets&venue=Polymarket&market=" + venuePair.earlyId}>Earlier NO {cents(settlement.scenarioResult[0])}</a>
        {" · "}
        <a className="outbound" href={"/?view=markets&venue=Polymarket&market=" + venuePair.lateId}>Later YES {cents(settlement.scenarioResult[1])}</a>
      </span>}
      {settlement?.trigger && <span>{settlement.trigger.kind === "takeProfit" ? "Take profit" : "Stop loss"} hit <strong>{cents(settlement.trigger.mark / 10_000)}</strong></span>}
      {state === "open" && eventPerp && <span>{resolved ? "Awaiting venue settlement" : "Settles at venue resolution"}</span>}
      {state === "open" && remaining !== null && <span>{remaining === 0 ? "Term ended" : <>
        Term left <strong>{remaining >= 86_400 ? Math.ceil(remaining / 86_400) + " days" : remaining >= 60 ? Math.ceil(remaining / 60) + " min" : remaining + " sec"}</strong>
      </>}</span>}
    </div>
    {state === "open" && exitKind && onChange && <PositionThesisControl position={position} onChange={onChange}
      enabled={phase === "active" && !position.close && !position.refund}>
      {(thesis, challenged) => <div className="position-actions">
        <div className="position-tools">
          {phase === "active" && !position.close && !position.refund && positionSupportsTriggers(position) &&
            <PositionTriggerControl position={position} mark={mark} onChange={onChange}/>}
          {thesis}
        </div>
        <PositionExitControl position={position} kind={exitKind} onChange={onChange} closeLabel={challenged ? "Review exit" : undefined}/>
      </div>}
    </PositionThesisControl>}
    {state === "open" && !scenario && risk.reserve > 0n && <section className="position-risk" aria-label="Funded protection">
      <div className="position-risk-head"><ShieldCheck size={17} aria-hidden="true"/><strong>Funded protection</strong>
        <small>{protecting ? "Reserve holding position open" : check?.fresh ? "Vault verified" : check ? "Vault status · last known" : "Vault check pending"}</small>
      </div>
      <dl className="position-risk-levels">
        <div><dt>Reserve covers losses from</dt><dd>{terms.side === "up" ? "≤" : "≥"} {cents(risk.firstCoveredMark / 10_000)}</dd></div>
        {liquidation && <div><dt>Liquidation without reserve</dt><dd>{cents(liquidation.unprotectedMark / 10_000)}</dd></div>}
      </dl>
      <div className="perp-split" aria-hidden="true"><span style={{ width: `${Number(risk.priceMargin) / Number(risk.priceMargin + risk.reserve) * 100}%` }}/></div>
      <dl className="perp-deposits">
        <div><dt>Your margin for price loss</dt><dd>{testSol(risk.priceMargin)}</dd></div>
        <div><dt>Reserve funded to {cents(risk.adverseMark / 10_000)}</dt><dd>{testSol(risk.reserve)}</dd></div>
      </dl>
      <p className="fine">{position.close ? "Waiting for the vault to confirm the close." : position.refund ? "Waiting for the vault to confirm the refund."
        : phase === "refundable" ? "The settlement window ended. Claim to return the original deposits."
        : "At settlement, the reserve covers losses beyond your price margin. Your payout can reach zero."}</p>
    </section>}
    <details className="position-proof"><summary><ChevronDown size={14} aria-hidden="true"/> Position details</summary>
      <dl><div><dt>Position units</dt><dd>{count.format(terms.contracts)}</dd></div>
        {!scenario && <div><dt>Isolated leverage</dt><dd>{terms.leverage ?? 2}×</dd></div>}
        <div><dt>Opening transaction</dt><dd><code>{position.signature}</code></dd></div>
        {(position.refundSignature || (state === "refunded" && costs)) && <div><dt>Refund transaction</dt><dd><code>{position.refundSignature ?? costs?.exit}</code></dd></div>}
        {(position.closeSignature || (state === "settled" && costs)) && <div><dt>Closing transaction</dt><dd><code>{position.closeSignature ?? costs?.exit}</code></dd></div>}
        <div><dt>Vault</dt><dd><code>{position.vault}</code></dd></div>
        {settlement?.thesisExit && <>
          <div><dt>Thesis exit approval</dt><dd><code>{settlement.thesisExit.address}</code></dd></div>
          <div><dt>Evidence digest</dt><dd><code>{settlement.thesisExit.evidence}</code></dd></div>
        </>}
        {settlement?.trigger && <div><dt>TP/SL account</dt><dd><code>{settlement.trigger.address}</code></dd></div>}</dl>
    </details>
    {!scenario && state === "open" && phase === "active" && !position.close && !position.refund &&
      <div className="copy-fill-share">
        <button className="text-button" type="button" onClick={() => { void shareFill(); }}>Share verified fill</button>
        {onPostTrade && <button className="text-button" type="button" onClick={() => onPostTrade(tradeShare())}>Post trade</button>}
        {share === "Link copied" ? <span className="fine" role="status">{share}</span>
          : share && <input aria-label="Verified fill link" readOnly value={share} onFocus={(event) => event.target.select()}/>}
      </div>}
    {children}
  </article>;
}
