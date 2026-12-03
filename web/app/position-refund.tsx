"use client";

import { useRef, useState } from "react";
import { preparePositionRefund, resendPositionRefund, submitPositionRefund } from "../lib/position-chain";
import type { PositionRefundReview } from "../lib/position-chain";
import { formatSol } from "../lib/wallet-chain";
import type { LocalPosition } from "../lib/wallet-store";
import { PositionReviewDialog } from "./position-review-dialog";

function amount(value: bigint) {
  return (value < 0n ? "−" + formatSol(-value) : formatSol(value)) + " test SOL";
}

export function PositionRefund({ position, onChange }: { position: LocalPosition; onChange: () => void }) {
  const active = useRef(false);
  const [review, setReview] = useState<PositionRefundReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function run(task: () => Promise<void>, refresh = false) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    void task().catch((cause: unknown) => {
      setError(cause instanceof Error && cause.constructor === Error ? cause.message : "Couldn’t submit the refund. Check the position and try again.");
    }).finally(() => {
      active.current = false;
      setBusy(false);
      if (refresh) {
        setReview(null);
        onChange();
      }
    });
  }

  return <div className="position-refund">
    {position.refund ? <button className="text-button" type="button" disabled={busy}
      onClick={() => run(() => resendPositionRefund(position), true)}>Resend signed refund</button>
      : <button className="primary-button" type="button" disabled={busy}
        onClick={() => run(async () => { setReview(await preparePositionRefund(position)); })}>
        {busy ? "Checking refund…" : "Claim refund"}
      </button>}
    {error && <p className="fine" role="status">{error}</p>}
    {review && <PositionReviewDialog market={{ title: position.title ?? position.terms.id, venue: position.terms.venue }}
      mode="Test SOL" heading="Review refund" busy={busy} close={() => setReview(null)}>
      <dl className="ticket perp-breakdown">
        <div><dt>Deposit returned</dt><dd>{amount(review.amount)}</dd></div>
        <div><dt>Network fee</dt><dd>{amount(review.fee)}</dd></div>
        <div className="perp-total"><dt>Net wallet change</dt><dd>{amount(review.amount - review.fee)}</dd></div>
      </dl>
      {!review.canPayFee && <p className="fine">Add test SOL in Wallet to pay the network fee, then review again.</p>}
      <div className="position-review-actions">
        <button className="primary-button" type="button" disabled={busy || !review.canPayFee || Boolean(position.refund)}
          onClick={() => run(() => submitPositionRefund(position, review), true)}>{busy ? "Submitting…" : "Sign and claim"}</button>
      </div>
    </PositionReviewDialog>}
  </div>;
}
