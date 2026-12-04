"use client";

import { useRef, useState } from "react";
import { useOddsWallet } from "./use-odds-wallet";
import { preparePositionTriggers, submitPositionTriggers } from "../lib/position-chain";
import type { PositionTriggerReview } from "../lib/position-chain";
import { crossedTrigger, validTriggerLevels } from "../lib/position-protocol";
import type { TriggerLevels } from "../lib/position-protocol";
import { formatSol } from "../lib/wallet-chain";
import type { LocalPosition } from "../lib/wallet-store";
import { cents, count } from "./display";
import { PositionReviewDialog } from "./position-review-dialog";
import "./position-triggers.css";

const shownLevel = (mark: number | null) => mark === null ? "—" : cents(mark / 10_000);
const inputValue = (mark: number | null) => mark === null ? "" : String(mark / 100);
const amount = (lamports: bigint) => formatSol(lamports) + " test SOL";

function parseLevel(value: string) {
  const input = value.trim();
  if (!input) return null;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(input)) return NaN;
  const [whole, fraction = ""] = input.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function PositionTriggerControl({ position, mark, onChange }: { position: LocalPosition; mark: number | null; onChange: () => void }) {
  const { read } = useOddsWallet();
  const [draft, setDraft] = useState<{ takeProfit: string; stopLoss: string; revision: string } | null>(null);
  const [review, setReview] = useState<PositionTriggerReview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const take = position.triggers?.takeProfit ?? null;
  const stop = position.triggers?.stopLoss ?? null;
  const armed = take !== null || stop !== null;

  function open() {
    setError("");
    setReview(null);
    setDraft({ takeProfit: inputValue(take), stopLoss: inputValue(stop), revision: position.triggers?.revision ?? "0" });
  }

  function close() {
    setDraft(null);
    setReview(null);
    setError("");
  }

  async function run(action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error && cause.constructor === Error ? cause.message : "Couldn’t save TP/SL. Check the position and try again.");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function prepare(levels: TriggerLevels) {
    if (!draft) return;
    const { revision } = draft;
    if ([levels.takeProfit, levels.stopLoss].some(level => level !== null && (!Number.isInteger(level) || level < 0 || level > 10_000))) {
      setError("Enter a price from 0 to 100¢ with up to two decimals.");
    } else if (!validTriggerLevels(position.terms.side, levels)) {
      setError("Take profit must be " + (position.terms.side === "up" ? "above" : "below") + " stop loss.");
    } else {
      void run(async () => setReview(await preparePositionTriggers(position, revision, levels, read)));
    }
  }

  async function confirm() {
    if (!review) return;
    try {
      await submitPositionTriggers(position, review, read);
      close();
    } finally {
      onChange();
    }
  }

  const cancel = review?.levels.takeProfit === null && review.levels.stopLoss === null;
  const immediate = review && mark !== null && crossedTrigger(position.terms.side, review.levels, mark);
  return <div className="position-tpsl">
    <button className="text-button" type="button" onClick={open}>{armed ? "Edit TP/SL" : "Set TP/SL"}</button>
    {armed && <span className="position-tpsl-levels">TP <strong>{shownLevel(take)}</strong> <span aria-hidden="true">·</span> SL <strong>{shownLevel(stop)}</strong></span>}
    {draft && <PositionReviewDialog market={{ title: position.title ?? position.terms.id, venue: position.terms.venue }}
      mode="Test SOL" heading="Review TP/SL" busy={busy} close={close}>
      {review ? <>
        <dl className="ticket perp-breakdown">
          <div><dt>Take profit</dt><dd>{shownLevel(review.levels.takeProfit)}</dd></div>
          <div><dt>Stop loss</dt><dd>{shownLevel(review.levels.stopLoss)}</dd></div>
          <div><dt>Size to close</dt><dd>{count.format(position.terms.contracts)} contracts</dd></div>
          <div><dt>Network fee</dt><dd>{amount(review.fee)}</dd></div>
          {review.rent > 0n && <div><dt>One-time TP/SL account rent</dt><dd>{amount(review.rent)}</dd></div>}
        </dl>
        {immediate && <p className="fine">The reference mark has already reached one level. A fresh mark can trigger a close as soon as you sign.</p>}
        {!review.canPay && <p className="fine">Add test SOL in Wallet to cover the network fee and any account rent.</p>}
        <div className="position-review-actions">
          <button className="text-button" type="button" disabled={busy} onClick={() => { setReview(null); setError(""); }}>Back</button>
          <button className="primary-button" type="button" disabled={busy || !review.canPay} onClick={() => void run(confirm)}>
            {busy ? "Confirming…" : cancel ? "Sign and cancel TP/SL" : "Sign and save TP/SL"}
          </button>
        </div>
      </> : <form onSubmit={event => {
        event.preventDefault();
        prepare({ takeProfit: parseLevel(draft.takeProfit), stopLoss: parseLevel(draft.stopLoss) });
      }}>
        <div className="position-trigger-fields">
          <label>Take profit (¢)<input inputMode="decimal" maxLength={6} placeholder="Optional" value={draft.takeProfit}
            disabled={busy} onChange={event => setDraft({ ...draft, takeProfit: event.target.value })}/></label>
          <label>Stop loss (¢)<input inputMode="decimal" maxLength={6} placeholder="Optional" value={draft.stopLoss}
            disabled={busy} onChange={event => setDraft({ ...draft, stopLoss: event.target.value })}/></label>
        </div>
        <p className="fine">Closes the full position at the next verified mark that reaches either level before maturity. The closing mark can differ from the trigger.</p>
        <div className="position-review-actions">
          {armed && <button className="text-button" type="button" disabled={busy}
            onClick={() => prepare({ takeProfit: null, stopLoss: null })}>Cancel both levels</button>}
          <button className="primary-button" type="submit" disabled={busy}>{busy ? "Reviewing…" : "Review changes"}</button>
        </div>
      </form>}
      {error && <p className="fine" role="status">{error}</p>}
    </PositionReviewDialog>}
  </div>;
}
