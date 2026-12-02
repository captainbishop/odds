"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { localPositionStatus, localTrader } from "../lib/position-chain";
import { openingCollateral } from "../lib/position-protocol";
import { formatSol } from "../lib/wallet-chain";
import { readLocalPositions, recordPositionState } from "../lib/wallet-store";
import type { LocalPosition, PositionState } from "../lib/wallet-store";
import { cents } from "./display";

const states: Record<PositionState, string> = {
  pending: "Awaiting confirmation", open: "Position opened", settled: "Position settled", refunded: "Margin refunded",
  expired: "Opening transaction expired", failed: "Opening transaction failed", "old-network": "Saved on a previous validator",
};

export const testSol = (amount: bigint) => formatSol(amount) + " test SOL";

export function usePositionReceipts(enabled: boolean, revision: number) {
  const [records, setRecords] = useState<LocalPosition[]>([]);
  const [statusError, setStatusError] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: number;
    async function load() {
      let interval = 10_000;
      try {
        const signer = await localTrader();
        const saved = signer ? await readLocalPositions(signer.address) : [];
        if (saved.some(({ state }) => state === "pending")) interval = 2_500;
        const results = await Promise.allSettled(saved.filter(({ state, settlement }) => state === "pending" || state === "open" ||
          (!settlement && (state === "settled" || state === "refunded"))).map(async (position) => {
          const status = await localPositionStatus(position);
          if (status.state !== position.state || status.settlement) await recordPositionState(position, status);
        }));
        if (alive) {
          setStatusError(results.some(({ status }) => status === "rejected"));
          if (signer) setRecords(await readLocalPositions(signer.address));
          else setRecords([]);
        }
      } catch {
        if (alive) setStatusError(true);
      } finally {
        if (alive) timer = window.setTimeout(load, interval);
      }
    }
    void load();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [enabled, revision]);
  return { records, setRecords, statusError };
}

export function PositionReceipt({ position, children }: { position: LocalPosition; children?: ReactNode }) {
  const { terms, settlement, state } = position;
  const amounts = openingCollateral(terms.entry, terms.side, terms.contracts);
  const priceMove = settlement ? (settlement.mark - terms.entry) * (terms.side === "up" ? 1 : -1) : 0;
  const loss = BigInt(Math.max(0, -priceMove)) * BigInt(terms.contracts);
  return <div className="local-position-receipt">
    <strong role="status">{states[state]}</strong>
    <p className="fine">{terms.side === "up" ? "Long" : "Short"} {terms.contracts} at {cents(terms.entry / 10_000)}</p>
    {state === "open" && <p className="fine">Protection funded · {testSol(amounts.protection)}</p>}
    {state === "settled" && settlement && <>
      <p className="fine">Closed at {cents(settlement.mark / 10_000)}{loss > 0n && <> · Price loss {testSol(loss)}</>}</p>
      <p className="fine">Protection used · {testSol(amounts.protection - settlement.protectionReturned)}</p>
    </>}
    {settlement && <p className="fine">Your payout · {testSol(settlement.traderPayout)}</p>}
    <details><summary>Opening transaction and vault</summary><code>{position.signature}</code><code>{position.vault}</code></details>
    {children}
  </div>;
}
