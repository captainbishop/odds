"use client";

import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { localTrader } from "../lib/position-chain";
import type { PositionRequest } from "../lib/position-protocol";
import { cancelRestingLimit, reviewRestingLimit, signRestingLimit, submitRestingLimit } from "../lib/resting-limit-chain";
import { maxLimitMargin } from "../lib/resting-limit";
import type { LimitReview } from "../lib/resting-limit";
import { explorerLink } from "../lib/wallet-chain";
import type { MarketDetail } from "../lib/types";
import type { SavedRestingLimit } from "../lib/wallet-store";
import { cents } from "./display";
import { testSol } from "./position-receipt";
import { useOddsWallet } from "./use-odds-wallet";
import { PositionReviewDialog } from "./position-review-dialog";

export function RestingLimitReview({ detail, side, contracts, limit, onChange }: {
  detail: MarketDetail; side: PositionRequest["side"] | null; contracts: number; limit: number | null; onChange: () => void;
}) {
  const { read } = useOddsWallet();
  const [review, setReview] = useState<LimitReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const action = useRef(false);
  const { market, rulesVersion } = detail;
  const active = review && review.terms.side === side && review.terms.limit === limit && review.terms.contracts === contracts &&
    review.terms.id === market.id && review.terms.venue === market.venue && review.terms.outcome === market.outcome &&
    review.terms.rulesVersion === rulesVersion ? review : null;
  const margin = active ? maxLimitMargin(active.terms) : 0n;
  const rent = active ? BigInt(active.orderRent) + BigInt(active.vaultRent) : 0n;
  const fee = active ? BigInt(active.networkFee) : 0n;

  function run(task: () => Promise<void>) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError("");
    void task().catch(cause => setError(cause instanceof Error ? cause.message : "The order could not be reviewed."))
      .finally(() => { action.current = false; setBusy(false); });
  }

  return <>
    <button className="primary-button" type="button" disabled={busy || detail.marketClosed || !side || limit === null || !rulesVersion || contracts < 1 || contracts > 100_000}
      onClick={() => run(async () => {
        if (!side || !rulesVersion || limit === null) return;
        const signer = await localTrader(read);
        if (!signer) throw new Error("Open Wallet to connect a Solana wallet.");
        setReview(await reviewRestingLimit({ id: market.id, venue: market.venue, outcome: market.outcome, rulesVersion,
          trader: signer.address, side, contracts, entryLimit: limit }));
      })}>{busy && !active ? "Checking Solana…" : "Review limit order"}</button>
    {error && !active && <p role="status" className="perp-blocked">{error}</p>}
    {active && <PositionReviewDialog market={market} mode="Limit · test SOL" busy={busy} close={() => { setReview(null); setError(""); }}>
      <dl className="ticket perp-breakdown" aria-label="Resting limit order">
        <div><dt>Direction</dt><dd>{side === "up" ? "Long" : "Short"} · {active.terms.outcome}</dd></div>
        <div><dt>{side === "up" ? "Maximum entry" : "Minimum entry"}</dt><dd>{cents(active.terms.limit / 10_000)}</dd></div>
        <div><dt>Order size</dt><dd>{active.terms.contracts.toLocaleString("en")} units</dd></div>
        <div><dt>Order expires</dt><dd><time dateTime={new Date(active.terms.expires * 1_000).toISOString()}>
          {new Date(active.terms.expires * 1_000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
        </time></dd></div>
        <div><dt>Position settlement</dt><dd>{active.terms.positionTerm === 0 ? "Venue resolution" : active.terms.positionTerm / 60 + " min after fill"}</dd></div>
        <div><dt>Max margin + close fee</dt><dd>{testSol(margin)}</dd></div>
        <div><dt>Account rent + network fee</dt><dd>{testSol(rent + fee)}</dd></div>
        <div className="perp-total"><dt>From your wallet now</dt><dd>{testSol(margin + rent + fee)}</dd></div>
      </dl>
      <p className="fine">Odds opens one position when the live reference book covers your full size at your limit or better. Cancel while the order is resting. Cancellation or expiry returns the locked test SOL.</p>
      {error && <p role="status" className="perp-blocked">{error}</p>}
      <div className="position-review-actions">
        <button className="primary-button" type="button" disabled={busy} onClick={() => run(async () => {
          const order = await signRestingLimit(active, market.title, read);
          setReview(null);
          onChange();
          try { await submitRestingLimit(order); }
          catch { setError("The signed order is saved. Odds will retry while the signature is valid."); }
          onChange();
        })}>{busy ? "Signing…" : "Place limit order"}</button>
      </div>
    </PositionReviewDialog>}
  </>;
}

export function RestingLimitRow({ order, onChange, title }: { order: SavedRestingLimit; onChange: () => void; title?: ReactNode }) {
  const { read } = useOddsWallet();
  const action = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { terms, status, cancel } = order;
  const link = explorerLink("tx", order.signature);
  const label = cancel ? "Canceling" : status === "pending" ? "Confirming" : status === "resting" ? "Resting"
    : status === "released" ? "Funds released" : status === "failed" ? "Order failed" : "Filled";

  return <article className="local-position-receipt">
    <div className="position-header">
      <div>{title}<p className="position-side"><strong data-side={terms.side}>{terms.side === "up" ? "Long" : "Short"}</strong>
        <span>Limit · {terms.outcome}</span></p></div>
      <span className="position-status" data-state={status === "resting" ? "open" : status}>{label}</span>
    </div>
    <dl className="position-metrics">
      <div><dt>{terms.side === "up" ? "Maximum entry" : "Minimum entry"}</dt><dd>{cents(terms.limit / 10_000)}</dd></div>
      <div><dt>Size</dt><dd>{terms.contracts.toLocaleString("en")} units</dd></div>
    </dl>
    {error && <p className="fine" role="status">{error}</p>}
    {status === "resting" && <button className="text-button" type="button" disabled={busy || Boolean(cancel)} onClick={() => {
      if (action.current) return;
      action.current = true;
      setBusy(true);
      setError("");
      void cancelRestingLimit(order, read).catch(() => setError("Cancellation hasn’t confirmed. Check the order status.")).finally(() => {
        action.current = false;
        setBusy(false);
        onChange();
      });
    }}>{busy || cancel ? "Canceling…" : "Cancel order"}</button>}
    {link && status !== "pending" && <a className="outbound" href={link} target="_blank" rel="noreferrer">Solana receipt</a>}
  </article>;
}
