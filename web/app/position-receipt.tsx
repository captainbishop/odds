"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { localPositionStatus, localTrader } from "../lib/position-chain";
import { openingCollateral } from "../lib/position-protocol";
import { formatSol } from "../lib/wallet-chain";
import { readLocalPositions, recordPositionState } from "../lib/wallet-store";
import type { LocalPosition, PositionState } from "../lib/wallet-store";
import { cents, clock, count } from "./display";

export const positionStatusLabels: Record<PositionState, string> = {
  pending: "Confirming", open: "Open", settled: "Settled", refunded: "Refunded",
  expired: "Order expired", failed: "Order failed", "old-network": "Previous validator",
};

export const testSol = (amount: bigint) => formatSol(amount) + " test SOL";

export function usePositionReceipts(enabled: boolean, revision: number) {
  const [records, setRecords] = useState<LocalPosition[]>([]);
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
        if (saved.some(({ state }) => state === "pending")) interval = 2_500;
        const results = await Promise.allSettled(saved.filter(({ state, settlement }) => state === "pending" || state === "open" ||
          (!settlement && (state === "settled" || state === "refunded"))).map(async (position) => {
          const status = await localPositionStatus(position);
          if (status.state !== position.state || status.settlement) await recordPositionState(position, status);
        }));
        const refreshed = signer ? await readLocalPositions(signer.address) : [];
        if (alive) {
          setStatusError(results.some(({ status }) => status === "rejected"));
          setRecords(refreshed);
        }
      } catch {
        if (alive) {
          setStatusError(true);
          setLoaded(true);
        }
      } finally {
        if (alive) timer = window.setTimeout(load, interval);
      }
    }
    void load();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [enabled, revision]);
  return { records, setRecords, statusError, loading: enabled && !loaded };
}

export function PositionReceipt({ position, mark, market, children }: {
  position: LocalPosition; mark?: number | null; market?: ReactNode; children?: ReactNode;
}) {
  const { terms, settlement, state } = position;
  const amounts = openingCollateral(terms.entry, terms.side, terms.contracts);
  const delta = mark == null ? null : (Math.round(mark * 10_000) - terms.entry) * (terms.side === "up" ? 1 : -1);
  const pnl = delta === null ? null : formatSol(BigInt(Math.abs(delta)) * BigInt(terms.contracts));
  const expiresAt = new Date(terms.expires * 1000);
  return <article className="local-position-receipt">
    <div className="position-header">
      <div>{market}
        <p className="position-side"><strong data-side={terms.side}>{terms.side === "up" ? "Long" : "Short"}</strong><span>{terms.outcome} · {terms.venue}</span></p>
      </div>
      <span className="position-status" data-state={state}>{positionStatusLabels[state]}</span>
    </div>
    <dl className="position-metrics">
      <div><dt>Size</dt><dd>{count.format(terms.contracts)} <small>contracts</small></dd></div>
      <div><dt>Entry</dt><dd>{cents(terms.entry / 10_000)}</dd></div>
      {state === "open" && <>
        <div><dt>Reference mark</dt><dd>{cents(mark ?? null)}</dd></div>
        <div><dt>Est. price P&amp;L</dt><dd data-pnl={delta === null ? undefined : Math.sign(delta)}>
          {pnl === null || delta === null ? "—" : <>{delta < 0 ? "−" : delta > 0 ? "+" : ""}{pnl} <small>test SOL</small></>}
        </dd></div>
      </>}
      {state === "settled" && settlement && <div><dt>Settlement mark</dt><dd>{cents(settlement.mark / 10_000)}</dd></div>}
      {settlement && <div><dt>Payout</dt><dd>{formatSol(settlement.traderPayout)} <small>test SOL</small></dd></div>}
    </dl>
    <div className="position-footer">
      {state === "open" && <span>Protection <strong>{testSol(amounts.protection)}</strong></span>}
      {state === "settled" && settlement && <span>Protection used <strong>{testSol(amounts.protection - settlement.protectionReturned)}</strong></span>}
      {(state === "open" || state === "pending") && <span>Term ends <time dateTime={expiresAt.toISOString()}>{clock(expiresAt.getTime())}</time></span>}
    </div>
    <details className="position-proof"><summary><ChevronDown size={14} aria-hidden="true"/> Transaction details</summary>
      <dl><div><dt>Opening transaction</dt><dd><code>{position.signature}</code></dd></div>
        <div><dt>Vault</dt><dd><code>{position.vault}</code></dd></div></dl>
    </details>
    {children}
  </article>;
}
