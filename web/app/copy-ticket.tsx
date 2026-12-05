"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { copyEntryLimit, copyPriceAllowed, parseCopyToken } from "../lib/copy-fill";
import type { CopyDraft, CopyFill } from "../lib/copy-fill";
import { localPositionsEnabled, localTrader, signLocalPosition } from "../lib/position-chain";
import { openingCollateral, PERP_POSITION, positionLiquidation, positionProtection } from "../lib/position-protocol";
import type { PositionQuote } from "../lib/position-protocol";
import { broadcastTransfer, parseSol, walletNetwork } from "../lib/wallet-chain";
import { reserveLocalPosition } from "../lib/wallet-store";
import { cents, clock } from "./display";
import { testSol } from "./position-receipt";
import { useOddsWallet } from "./use-odds-wallet";
import { useClock } from "./use-odds";
import "./copy-ticket.css";

const fillPath = "/api/local-position/copy";

async function copyRequest(input: Record<string, unknown>) {
  const response = await fetch(fillPath, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input), cache: "no-store", signal: AbortSignal.timeout(23_000) });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? "Couldn’t verify this copy. Try again.");
  return data as { fill: CopyFill; quote?: PositionQuote };
}

function inputsMatch(fill: CopyFill, quote: PositionQuote, owner: string, budget: bigint, drift: number) {
  const { terms, worstFill } = quote;
  return terms.trader === owner && terms.venue === fill.market.venue && terms.id === fill.market.id && terms.outcome === fill.market.outcome
    && terms.side === fill.side && (terms.leverage ?? 2) === 2 && terms.contracts <= fill.contracts && !quote.thesisExit
    && (fill.expires === PERP_POSITION ? terms.expires === PERP_POSITION : terms.expires > 0 && terms.expires <= fill.expires)
    && worstFill !== undefined && copyPriceAllowed(fill.side, worstFill, fill.entry, drift)
    && openingCollateral(terms.entry, terms.side, terms.contracts).trader <= budget;
}

export function CopyTicket({ draft, onClose, onPortfolio }: { draft: CopyDraft; onClose: () => void; onPortfolio: () => void }) {
  const { read } = useOddsWallet();
  const [input, setInput] = useState(draft.token);
  const [budget, setBudget] = useState(draft.budget ?? "");
  const [drift, setDrift] = useState(draft.drift?.toString() ?? "2");
  const [fill, setFill] = useState<CopyFill>();
  const [review, setReview] = useState<PositionQuote>();
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const lock = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const now = useClock();
  const proof = parseCopyToken(input);
  const amount = parseSol(budget);
  const tolerance = /^\d{1,3}(?:\.\d{1,2})?$/.test(drift) && Number(drift) <= 100 ? Math.round(Number(drift) * 100) : null;
  const seconds = review && now ? Math.max(0, Math.ceil((review.reviewUntil - now) / 1000)) : 0;

  useEffect(() => { dialog.current?.showModal(); }, []);

  function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNote("");
    void task().catch((error: unknown) => setNote(error instanceof Error ? error.message : "The copy request couldn’t finish."))
      .finally(() => { lock.current = false; setBusy(false); });
  }

  function inspect(event: FormEvent) {
    event.preventDefault();
    if (!proof || !localPositionsEnabled) return;
    run(async () => {
      const result = await copyRequest({ action: "inspect", token: proof.token });
      if (result.fill.signature !== proof.reference.signature) throw new Error("The fill doesn’t match this link.");
      setFill(result.fill);
    });
  }

  function quote(event: FormEvent) {
    event.preventDefault();
    if (!proof || !fill || amount === null || tolerance === null) return;
    run(async () => {
      const signer = await localTrader(read);
      if (!signer) throw new Error("Open Wallet to connect a Solana wallet.");
      const result = await copyRequest({ action: "review", token: proof.token, trader: signer.address, budget, drift: tolerance });
      if (!result.quote || result.fill.signature !== fill.signature || result.fill.entry !== fill.entry ||
          !inputsMatch(fill, result.quote, signer.address, amount, tolerance)) {
        throw new Error("The quote doesn’t match the verified fill or your limits.");
      }
      setReview(result.quote);
    });
  }

  function confirm() {
    if (!proof || !review || !fill || !seconds || amount === null || tolerance === null || submitted) return;
    run(async () => {
      const result = await copyRequest({ action: "inspect", token: proof.token });
      if (result.fill.vault !== fill.vault || result.fill.signature !== fill.signature) throw new Error("The source fill changed. Review it again.");
      const signer = await localTrader(read);
      if (!signer || !inputsMatch(fill, review, signer.address, amount, tolerance)) throw new Error("The wallet or copy limits changed. Review again.");
      const position = await signLocalPosition(review, read);
      if (!await reserveLocalPosition({ ...position, title: fill.market.title })) throw new Error("A position is already pending in this wallet.");
      setSubmitted(true);
      try { await broadcastTransfer(position.wire!, position.signature); }
      catch { setNote("Submission is uncertain. Check the pending position before trying again."); }
    });
  }

  const costs = review && openingCollateral(review.terms.entry, review.terms.side, review.terms.contracts);
  const protection = review && positionProtection(review.terms);
  const liquidation = review?.terms.expires === PERP_POSITION ? positionLiquidation(review.terms) : null;
  const sourceMargin = fill && openingCollateral(fill.entry, fill.side, fill.contracts, false, fill.leverage).trader;
  return <dialog ref={dialog} className="position-review-dialog copy-ticket" aria-labelledby={title} onClose={onClose}
    onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <header className="feed-trade-head"><h2 id={title}>Copy a verified fill</h2>
      <button className="icon-button" type="button" aria-label="Close copy review" disabled={busy} onClick={() => dialog.current?.close()}><X size={20}/></button>
    </header>
    <div className="position-review-body">
      {!localPositionsEnabled ? <p className="fine">Copy trading is unavailable on this deployment.</p>
        : submitted ? <><p role="status">Signed copy saved in Portfolio.</p>
          <button className="primary-button" type="button" onClick={onPortfolio}>Open Portfolio</button></>
        : !fill ? <form className="copy-fields" onSubmit={inspect}>
          <label>Shared fill link<input value={input} onChange={(event) => { setInput(event.target.value); setNote(""); }} maxLength={2048}
            autoComplete="off" spellCheck={false} disabled={busy} placeholder="Paste a fill link" /></label>
          <button className="primary-button" type="submit" disabled={!proof || busy}>{busy ? "Verifying…" : "Verify fill"}</button>
        </form> : <>
          <div className="position-review-market"><p className="fine">{walletNetwork} · {fill.market.venue}</p><h3>{fill.market.title}</h3></div>
          <dl className="ticket perp-breakdown">
            <div><dt>Source fill</dt><dd>{fill.side === "up" ? "Long" : "Short"} {fill.market.outcome} · {cents(fill.entry / 10_000)}</dd></div>
            <div><dt>Source leverage</dt><dd>{fill.leverage ?? 2}×</dd></div>
            {sourceMargin !== null && sourceMargin !== undefined && <div><dt>Source margin and close fee</dt><dd>{testSol(sourceMargin)}</dd></div>}
            {tolerance !== null && <div><dt>Your worst acceptable entry</dt><dd>{cents(copyEntryLimit(fill.side, fill.entry, tolerance) / 10_000)}</dd></div>}
          </dl>
          {!review ? <form className="copy-fields" onSubmit={quote}>
            <label>Margin budget, including close fee<input required inputMode="decimal" value={budget} maxLength={20} disabled={busy}
              onChange={(event) => setBudget(event.target.value)} placeholder="Test SOL" /></label>
            <label>Allow a worse entry by (¢)<input required inputMode="decimal" value={drift} maxLength={6} disabled={busy}
              onChange={(event) => setDrift(event.target.value)} /></label>
            <button className="primary-button" type="submit" disabled={amount === null || tolerance === null || busy}>{busy ? "Checking live depth…" : "Review copy"}</button>
          </form> : costs && protection && <>
            <dl className="ticket perp-breakdown">
              <div><dt>Your average entry</dt><dd>{cents(review.terms.entry / 10_000)}</dd></div>
              <div><dt>Settlement</dt><dd>{review.terms.expires === PERP_POSITION ? "Venue resolution" : clock(review.terms.expires * 1_000)}</dd></div>
              <div><dt>Your isolated leverage</dt><dd>2×</dd></div>
              {liquidation && <div><dt>Liquidation price</dt><dd>{cents(liquidation.liquidationMark / 10_000)}</dd></div>}
              <div><dt>Worst reference fill</dt><dd>{cents(review.worstFill! / 10_000)}</dd></div>
              <div><dt>Protection starts at</dt><dd>{review.terms.side === "up" ? "≤ " : "≥ "}{cents(protection.firstCoveredMark / 10_000)}</dd></div>
              <div><dt>Margin and close fee</dt><dd>{testSol(costs.trader)}</dd></div>
              <div><dt>Opening fee and vault rent</dt><dd>{testSol(BigInt(review.rent) + BigInt(review.networkFee))}</dd></div>
              <div className="perp-total"><dt>From your wallet now</dt><dd>{testSol(costs.trader + BigInt(review.rent) + BigInt(review.networkFee))}</dd></div>
            </dl>
            <details className="perp-scenarios"><summary>Size details</summary>
              <p className="fine">{fill.contracts} units in the source fill · {review.terms.contracts} units in your order</p>
            </details>
            <p className="fine">{seconds ? "Quote expires in " + seconds + "s." : "Quote expired. Review current prices."}</p>
            <div className="position-review-actions">
              <button type="button" className="text-button" disabled={busy} onClick={() => { setReview(undefined); setNote(""); }}>Edit limits</button>
              <button type="button" className="primary-button" disabled={busy || !seconds} onClick={confirm}>{busy ? "Rechecking fill…" : "Sign and copy"}</button>
            </div>
          </>}
        </>}
      {note && <p role="status" className="perp-blocked">{note}</p>}
    </div>
  </dialog>;
}
