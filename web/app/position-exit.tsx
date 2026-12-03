"use client";

import { useRef, useState } from "react";
import { preparePositionClose, preparePositionRefund, resendPositionExit, submitPositionClose, submitPositionRefund } from "../lib/position-chain";
import type { PositionCloseReview, PositionRefundReview } from "../lib/position-chain";
import type { ThesisCloseAlert } from "../lib/position-thesis";
import { formatSol } from "../lib/wallet-chain";
import type { LocalPosition, PositionExit } from "../lib/wallet-store";
import { cents, count } from "./display";
import { PositionReviewDialog } from "./position-review-dialog";

function amount(value: bigint) {
  return (value < 0n ? "−" + formatSol(-value) : formatSol(value)) + " test SOL";
}

type ExitReview = { kind: "close"; details: PositionCloseReview; alert: ThesisCloseAlert | null } | { kind: "refund"; details: PositionRefundReview };

export function PositionExitControl({ position, kind, onChange, closeAlert }: {
  position: LocalPosition; kind: PositionExit; onChange: () => void; closeAlert?: ThesisCloseAlert | null;
}) {
  const active = useRef(false);
  const [review, setReview] = useState<ExitReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function run(task: () => Promise<void>, refresh = false) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    void task().catch((cause: unknown) => {
      setError(cause instanceof Error && cause.constructor === Error ? cause.message : "Couldn’t submit the transaction. Check the position and try again.");
    }).finally(() => {
      active.current = false;
      setBusy(false);
      if (refresh) {
        setReview(null);
        onChange();
      }
    });
  }

  async function prepare() {
    setReview(kind === "close" ? { kind, details: await preparePositionClose(position), alert: closeAlert ?? null } : { kind, details: await preparePositionRefund(position) });
  }

  const pending = position.close || position.refund;
  const reviewedAlert = review?.kind === "close" ? review.alert : null;
  return <div className="position-exit">
    {pending ? <button className="text-button" type="button" disabled={busy}
      onClick={() => run(() => resendPositionExit(position, kind), true)}>Resend signed {kind}</button>
      : <button className="primary-button" type="button" disabled={busy}
        onClick={() => run(prepare)}>
        {busy ? "Reviewing…" : kind === "close" ? closeAlert ? "Review exit" : "Close position" : "Claim refund"}
      </button>}
    {error && <p className="fine" role="status">{error}</p>}
    {review && <PositionReviewDialog market={{ title: position.title ?? position.terms.id, venue: position.terms.venue }}
      mode="Test SOL" heading={review.kind === "close" ? "Review close" : "Review refund"} busy={busy} close={() => setReview(null)}>
      <dl className="ticket perp-breakdown">
        {review.kind === "close" ? <>
          <div><dt>Size to close</dt><dd>{count.format(position.terms.contracts)} contracts</dd></div>
          <div><dt>Closing mark</dt><dd>{cents(review.details.quote.mark / 10_000)}</dd></div>
          <div><dt>Price P&amp;L</dt><dd>{amount(review.details.pnl)}</dd></div>
          <div><dt>Protection paid</dt><dd>{amount(review.details.reserveUsed)}</dd></div>
          <div><dt>Payout</dt><dd>{amount(review.details.payout)}</dd></div>
        </> : <div><dt>Deposit returned</dt><dd>{amount(review.details.amount)}</dd></div>}
        <div><dt>Network fee</dt><dd>{amount(review.details.fee)}</dd></div>
        <div className="perp-total"><dt>Net wallet change</dt>
          <dd>{amount((review.kind === "close" ? review.details.payout : review.details.amount) - review.details.fee)}</dd></div>
      </dl>
      {reviewedAlert && <p className="fine">Odds can submit this exact close after you authorize it.</p>}
      {!review.details.canPayFee && <p className="fine">Add test SOL in Wallet to pay the network fee, then review again.</p>}
      <div className="position-review-actions">
        <button className={reviewedAlert ? "text-button" : "primary-button"} type="button" disabled={busy || !review.details.canPayFee || Boolean(pending)}
          onClick={() => run(() => review.kind === "close" ? submitPositionClose(position, review.details) : submitPositionRefund(position, review.details), true)}>
          {busy ? "Submitting…" : review.kind === "close" ? "Sign and close" : "Sign and claim"}
        </button>
        {review.kind === "close" && reviewedAlert && <button className="primary-button" type="button"
          disabled={busy || !review.details.canPayFee || Boolean(pending)}
          onClick={() => run(() => submitPositionClose(position, review.details, reviewedAlert), true)}>Let Odds close</button>}
      </div>
    </PositionReviewDialog>}
  </div>;
}
