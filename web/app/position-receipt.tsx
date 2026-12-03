"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown, ExternalLink, ShieldCheck } from "lucide-react";
import { gtaScenario, isScenarioMarket } from "../lib/scenario";
import { localTrader, positionSupportsTriggers, refreshLocalPosition } from "../lib/position-chain";
import { positionPhase, positionPriceResult, positionProtection } from "../lib/position-protocol";
import type { PositionReference } from "../lib/review";
import { formatSol } from "../lib/wallet-chain";
import { readLocalPositions } from "../lib/wallet-store";
import type { LocalPosition, PositionState } from "../lib/wallet-store";
import { cents, clock, count } from "./display";
import { PositionExitControl } from "./position-exit";
import { PositionTriggerControl } from "./position-triggers";
import { PositionThesisControl, ThesisExitEvidence } from "./position-thesis";

export const positionStatusLabels: Record<PositionState, string> = {
  pending: "Confirming", open: "Open", settled: "Settled", refunded: "Refunded",
  expired: "Order expired", failed: "Order failed", "old-network": "Previous validator",
};

export const testSol = (amount: bigint) => formatSol(amount) + " test SOL";

export function usePositionReceipts(enabled: boolean, revision: number) {
  const [records, setRecords] = useState<LocalPosition[]>([]);
  const [checks, setChecks] = useState<Partial<Record<string, number | null>>>({});
  const [statusError, setStatusError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: number;
    async function load() {
      let interval = 10_000;
      try {
        const signer = await localTrader();
        const saved = signer ? await readLocalPositions(signer.address) : [];
        if (!alive) return;
        setRecords(saved);
        setLoaded(true);
        if (saved.some(({ state, refund, close, triggers, thesisExit }) => state === "pending" || refund || close ||
          (state === "open" && (thesisExit?.state === "armed" || (triggers && (triggers.takeProfit !== null || triggers.stopLoss !== null)))))) interval = 2_500;
        const results = await Promise.allSettled(saved.filter(({ state, settlement }) => state === "pending" || state === "open" ||
          (!settlement && (state === "settled" || state === "refunded"))).map(async (position) => {
          return [position.signature, await refreshLocalPosition(position)] as const;
        }));
        const refreshed = signer ? await readLocalPositions(signer.address) : [];
        if (alive) {
          setStatusError(results.some(({ status }) => status === "rejected"));
          setChecks(Object.fromEntries(results.flatMap((result) =>
            result.status === "fulfilled" && result.value[1] !== undefined ? [result.value] : [])));
          setRecords(refreshed);
        }
      } catch {
        if (alive) {
          setStatusError(true);
          setChecks({});
          setLoaded(true);
        }
      } finally {
        if (alive) timer = window.setTimeout(load, interval);
      }
    }
    void load();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [enabled, revision]);
  return { records, setRecords, checks, statusError, loading: enabled && !loaded };
}

const markStatus = {
  changed: "Market terms changed", closed: "Venue closed", stale: "Book is stale",
  "one-sided": "No two-sided book", crossed: "Book is crossed", unavailable: "Unavailable",
};

export function PositionReceipt({ position, reference, checkedAt, market, onChange, children }: {
  position: LocalPosition; reference?: PositionReference; checkedAt?: number | null; market?: ReactNode;
  onChange?: () => void; children?: ReactNode;
}) {
  const { terms, settlement, state } = position;
  const scenario = isScenarioMarket(terms);
  const risk = positionProtection(terms);
  const phase = positionPhase(terms.expires, checkedAt ?? null);
  const exitKind = position.close ? "close" : position.refund ? "refund" : phase === "active" ? "close" : phase === "refundable" ? "refund" : null;
  const status = state !== "open" ? positionStatusLabels[state] : position.close ? "Close pending" : position.refund ? "Refund pending" : phase === "refundable" ? "Refund eligible"
    : phase === "settling" ? "Awaiting settlement" : phase === "active" ? "Open" : "Open · last known";
  const isLive = state === "open" && phase === "active" && reference?.kind === "live";
  const pnl = isLive ? positionPriceResult(terms, Math.round(reference.price * 10_000)).pnl : null;
  const resolved = reference?.kind === "resolved" ? reference : null;
  const referenceStatus = reference && reference.kind !== "live" && reference.kind !== "resolved" ? markStatus[reference.kind] : "Unavailable";
  const remaining = checkedAt == null ? null : Math.max(0, terms.expires - checkedAt);
  return <article className="local-position-receipt">
    <div className="position-header">
      <div>{market}
        <p className="position-side"><strong data-side={terms.side}>{terms.side === "up" ? "Long" : "Short"}</strong><span>{terms.outcome} · {terms.venue}</span></p>
      </div>
      <span className="position-status" data-state={state === "open" && phase !== "active" ? phase : state}>{status}</span>
    </div>
    <dl className="position-metrics">
      <div><dt>Size</dt><dd>{count.format(terms.contracts)} <small>contracts</small></dd></div>
      <div><dt>Entry</dt><dd>{cents(terms.entry / 10_000)}</dd></div>
      {state === "open" && <>
        <div><dt>{resolved ? "Venue result" : "Reference mark"}</dt>
          {resolved ? <dd><a href={resolved.url} target="_blank" rel="noreferrer" aria-label={`${terms.venue} result, ${cents(resolved.price)}`}>
            {terms.venue === "Kalshi" && (resolved.price ? "Yes · " : "No · ")}{cents(resolved.price)} <ExternalLink size={12} aria-hidden="true"/>
          </a></dd> : isLive ? <>
            <dd>{cents(reference.price)}</dd>
            <small className="position-mark-time"><time dateTime={reference.at} title={reference.at}>{clock(reference.at)}</time></small>
          </> : <dd className="position-missing">{phase === "refundable" || phase === "settling" ? "Term ended" : referenceStatus}</dd>}
        </div>
        <div><dt>{phase === "refundable" || phase === "settling" ? "Odds settlement" : "Est. price P&L"}</dt>
          {pnl === null ? <dd className="position-missing">{phase === "refundable" ? "No close recorded"
            : phase === "settling" ? "Awaiting close" : phase === "unknown" ? "Chain time unavailable" : "Mark required"}</dd>
            : <dd data-pnl={pnl < 0n ? -1 : pnl > 0n ? 1 : 0}>{pnl < 0n ? "−" : pnl > 0n ? "+" : ""}
              {formatSol(pnl < 0n ? -pnl : pnl)} <small>test SOL</small></dd>}
        </div>
      </>}
      {state === "settled" && settlement && <div><dt>{settlement.scenarioResult ? "Final payout mark" : scenario || settlement.trigger || settlement.thesisExit ? "Closing mark" : "Settlement mark"}</dt><dd>{cents(settlement.mark / 10_000)}</dd></div>}
      {settlement && <div><dt>{state === "refunded" ? "Deposit returned" : "Payout"}</dt>
        <dd>{formatSol(settlement.traderPayout)} <small>test SOL</small></dd></div>}
    </dl>
    <div className="position-footer">
      {settlement?.thesisExit && <ThesisExitEvidence position={position}/>}
      {settlement?.scenarioResult && <a className="outbound" href={gtaScenario.url} target="_blank" rel="noreferrer">
        March NO {cents(settlement.scenarioResult[0])} · June YES {cents(settlement.scenarioResult[1])} <ExternalLink size={12} aria-hidden="true"/>
      </a>}
      {settlement?.trigger && <span>{settlement.trigger.kind === "takeProfit" ? "Take profit" : "Stop loss"} hit <strong>{cents(settlement.trigger.mark / 10_000)}</strong></span>}
      {state === "settled" && settlement && !scenario && <span>Protection paid <strong>{testSol(risk.reserve - settlement.protectionReturned)}</strong></span>}
      {state === "open" && remaining !== null && <span>{remaining === 0 ? "Term ended" : <>
        Term left <strong>{remaining >= 86_400 ? Math.ceil(remaining / 86_400) + " days" : remaining >= 60 ? Math.ceil(remaining / 60) + " min" : remaining + " sec"}</strong>
      </>}</span>}
    </div>
    {state === "open" && exitKind && onChange && <PositionThesisControl position={position} onChange={onChange}
      enabled={phase === "active" && !position.close && !position.refund}>
      {(thesis, challenged) => <div className="position-actions">
        <div className="position-tools">
          {phase === "active" && !position.close && !position.refund && positionSupportsTriggers(position) &&
            <PositionTriggerControl position={position} mark={isLive ? Math.round(reference.price * 10_000) : null} onChange={onChange}/>}
          {thesis}
        </div>
        <PositionExitControl position={position} kind={exitKind} onChange={onChange} closeLabel={challenged ? "Review exit" : undefined}/>
      </div>}
    </PositionThesisControl>}
    {state === "open" && !scenario && <section className="position-risk" aria-label="Funded protection">
      <div className="position-risk-head"><ShieldCheck size={17} aria-hidden="true"/><strong>Funded protection</strong>
        <small>{checkedAt === undefined ? "Vault check pending" : "Vault verified"}</small>
      </div>
      <dl className="position-risk-levels">
        <div><dt>Reserve kicks in at</dt><dd>{terms.side === "up" ? "≤" : "≥"} {cents(risk.firstCoveredMark / 10_000)}</dd></div>
        <div><dt>Price liquidation</dt><dd>None</dd></div>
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
    <details className="position-proof"><summary><ChevronDown size={14} aria-hidden="true"/> Vault &amp; transaction</summary>
      <dl><div><dt>Opening transaction</dt><dd><code>{position.signature}</code></dd></div>
        {position.refundSignature && <div><dt>Refund transaction</dt><dd><code>{position.refundSignature}</code></dd></div>}
        {position.closeSignature && <div><dt>Closing transaction</dt><dd><code>{position.closeSignature}</code></dd></div>}
        <div><dt>Vault</dt><dd><code>{position.vault}</code></dd></div>
        {settlement?.thesisExit && <>
          <div><dt>Thesis exit approval</dt><dd><code>{settlement.thesisExit.address}</code></dd></div>
          <div><dt>Evidence digest</dt><dd><code>{settlement.thesisExit.evidence}</code></dd></div>
        </>}
        {settlement?.trigger && <div><dt>TP/SL account</dt><dd><code>{settlement.trigger.address}</code></dd></div>}</dl>
    </details>
    {children}
  </article>;
}
