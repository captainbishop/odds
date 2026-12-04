"use client";

import { useRef, useState } from "react";
import { useOddsWallet } from "./use-odds-wallet";
import { preparePositionClose, preparePositionRefund, resendPositionExit, submitPositionClose, submitPositionRefund } from "../lib/position-chain";
import type { PositionCloseReview, PositionRefundReview } from "../lib/position-chain";
import { formatSol } from "../lib/wallet-chain";
import type { LocalPosition, PositionExit } from "../lib/wallet-store";
import { cents, count } from "./display";
import { PositionReviewDialog } from "./position-review-dialog";
import { useClock } from "./use-odds";

function amount(value: bigint) {
  return (value < 0n ? "−" + formatSol(-value) : formatSol(value)) + " test SOL";
}

type ExitReview = { kind: "close"; details: PositionCloseReview } | { kind: "refund"; details: PositionRefundReview };

export function PositionExitControl({ position, kind, onChange, closeLabel = "Close position" }: {
  position: LocalPosition; kind: PositionExit; onChange: () => void; closeLabel?: string;
}) {
  const active = useRef(false);
  const { read } = useOddsWallet();
  const [review, setReview] = useState<ExitReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const now = useClock();

  function run(task: () => Promise<void>, refresh = false, submitting = false) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    void task().then(() => { if (submitting) setReview(null); }).catch((cause: unknown) => {
      setError(cause instanceof Error && cause.constructor === Error ? cause.message : "Couldn’t submit the transaction. Check the position and try again.");
    }).finally(() => {
      active.current = false;
      setBusy(false);
      if (refresh) onChange();
    });
  }

  async function prepare() {
    setReview(kind === "close" ? { kind, details: await preparePositionClose(position, read) } : { kind, details: await preparePositionRefund(position, read) });
  }

  const pending = position.close || position.refund;
  const net = review ? (review.kind === "close" ? review.details.payout : review.details.amount) - review.details.fee : 0n;
  const expired = review?.kind === "close" && now > 0 && now >= review.details.quote.reviewUntil;
  return <div className="position-exit">
    {pending ? <button className="text-button" type="button" disabled={busy}
      onClick={() => run(() => resendPositionExit(position, kind), true)}>Resend signed {kind}</button>
      : <button className="primary-button" type="button" disabled={busy}
        onClick={() => run(prepare)}>
        {busy ? "Reviewing…" : kind === "close" ? closeLabel : "Claim refund"}
      </button>}
    {error && !review && <p className="fine" role="status">{error}</p>}
    {review && <PositionReviewDialog market={{ title: position.title ?? position.terms.id, venue: position.terms.venue }}
      mode="Test SOL" heading={review.kind === "close" ? "Review close" : "Review refund"} busy={busy} close={() => setReview(null)}>
      <dl className="ticket perp-breakdown">
        {review.kind === "close" ? <>
          <div><dt>Closing price</dt><dd>{cents(review.details.quote.mark / 10_000)}</dd></div>
          <div><dt>Price P&amp;L</dt><dd>{amount(review.details.pnl)}</dd></div>
          {review.details.reserveUsed > 0n && <div><dt>Protection paid</dt><dd>{amount(review.details.reserveUsed)}</dd></div>}
        </> : <div><dt>Deposit returned</dt><dd>{amount(review.details.amount)}</dd></div>}
        <div><dt>Network fee</dt><dd>{amount(review.details.fee)}</dd></div>
        <div className="perp-total"><dt>{net < 0n ? "Net cost to close" : "You receive"}</dt>
          <dd>{amount(net < 0n ? -net : net)}</dd></div>
      </dl>
      <details className="perp-scenarios review-details"><summary>Size and fees</summary><dl className="ticket perp-breakdown">
        <div><dt>Position units</dt><dd>{count.format(position.terms.contracts)}</dd></div>
        <div><dt>Before network fee</dt><dd>{amount(review.kind === "close" ? review.details.payout : review.details.amount)}</dd></div>
      </dl></details>
      {!review.details.canPayFee && <p className="fine">Add test SOL in Wallet to pay the network fee, then review again.</p>}
      {expired && !pending && <p className="fine" role="status">Quote expired.</p>}
      {error && <p className="fine" role="status">{error}</p>}
      {pending && <p className="fine" role="status">A signed transaction is pending. Check the position before retrying.</p>}
      <div className="position-review-actions">
        {expired && !pending ? <button className="primary-button" type="button" disabled={busy} onClick={() => run(prepare)}>
          {busy ? "Refreshing…" : "Refresh quote"}
        </button> : <button className="primary-button" type="button" disabled={busy || !review.details.canPayFee || Boolean(pending)}
          onClick={() => run(() => review.kind === "close" ? submitPositionClose(position, review.details, read) : submitPositionRefund(position, review.details, read), true, true)}>
          {busy ? "Submitting…" : review.kind === "close" ? "Confirm close" : "Confirm refund"}
        </button>}
      </div>
    </PositionReviewDialog>}
  </div>;
}
