"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { AgentPositionDraft } from "../lib/position-intent";
import { localTrader, refreshLocalPosition, requestLocalQuote } from "../lib/position-chain";
import { positionCollateral } from "../lib/position-protocol";
import type { PositionQuote } from "../lib/position-protocol";
import { reviewDepth } from "../lib/review";
import { sizeForMargin } from "../lib/trade-size";
import { broadcastTransfer, parseSol, walletNetwork } from "../lib/wallet-chain";
import { readLocalPositions } from "../lib/wallet-store";
import type { MarketDetail } from "../lib/types";
import { LoadingMark } from "./loading-mark";
import { OpenQuoteDetails, signAndReservePosition } from "./open-position-review";
import { PositionReviewDialog } from "./position-review-dialog";
import { useClock } from "./use-odds";
import { useOddsWallet } from "./use-odds-wallet";

export function AgentOrderReview({ draft, close, onPositions }: {
  draft: AgentPositionDraft;
  close: () => void;
  onPositions: () => void;
}) {
  const { read, selection } = useOddsWallet();
  const now = useClock();
  const action = useRef(false);
  const [review, setReview] = useState<{ quote: PositionQuote; selection: typeof selection }>();
  const [busy, setBusy] = useState(true);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState<"sent" | "unknown">();
  const quote = review?.selection === selection ? review?.quote : undefined;
  const approved = quote && now && now < quote.reviewUntil ? quote : undefined;
  const { market, side } = draft;

  async function prepare(signal?: AbortSignal) {
    if (!side || draft.ticketOnly) return;
    setBusy(true);
    setError("");
    setReview(undefined);
    try {
      const wallet = await localTrader(read);
      if (!wallet) throw new Error("Connect a Solana wallet to review this order.");
      const records = await readLocalPositions(wallet.address);
      const pending = records.filter(({ state }) => state === "pending");
      if (pending.length) {
        await Promise.all(pending.map(position => refreshLocalPosition(position)));
        if ((await readLocalPositions(wallet.address)).some(({ state }) => state === "pending")) {
          throw new Error("Check your pending position before opening another.");
        }
      }
      const query = new URLSearchParams({ venue: market.venue, id: market.id });
      const response = await fetch("/api/market?" + query, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000) });
      if (!response.ok) throw new Error("Couldn’t verify the market. Try the review again.");
      const detail: MarketDetail = await response.json();
      if (detail.market.venue !== market.venue || detail.market.id !== market.id ||
          detail.market.outcome !== market.outcome || !detail.rulesVersion) throw new Error("The market or its rules changed. Select it again.");
      if (detail.marketClosed) throw new Error("This market is closed.");
      const leverage = draft.leverage ?? 2;
      const budget = draft.budget ? parseSol(draft.budget) : null;
      const contracts = draft.contracts ?? (budget ? sizeForMargin(detail.book, side, Date.now(), budget, false, undefined, leverage) : 0);
      if (reviewDepth(detail.book, side, contracts, Date.now()).status !== "ready") {
        throw new Error("The live book can’t quote that size. Try a smaller order or refresh the quote.");
      }
      if (signal?.aborted) return;
      const reviewed = await requestLocalQuote({ venue: market.venue, id: market.id, outcome: market.outcome,
        rulesVersion: detail.rulesVersion, trader: wallet.address, side, contracts, leverage,
        marginBudgetLamports: draft.contracts == null ? budget?.toString() : undefined });
      if (budget !== null && positionCollateral(reviewed.terms).trader > budget) {
        throw new Error("The quoted margin and close fee exceed your budget. Review a fresh quote.");
      }
      if (!signal?.aborted) setReview({ quote: reviewed, selection });
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Couldn’t prepare a fresh order.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  const requestReview = useEffectEvent(prepare);
  useEffect(() => {
    const controller = new AbortController();
    void requestReview(controller.signal);
    return () => controller.abort();
  }, [selection]);

  async function open() {
    if (!approved || action.current || submitted) return;
    action.current = true;
    setError("");
    setSigning(true);
    try {
      const position = await signAndReservePosition(approved, market.title, read);
      try {
        await broadcastTransfer(position.wire!, position.signature);
        setSubmitted("sent");
      } catch {
        setSubmitted("unknown");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t confirm the order.");
    } finally {
      action.current = false;
      setSigning(false);
    }
  }

  return <PositionReviewDialog market={market} mode={walletNetwork + " · Market · test SOL"} busy={signing} close={close}>
    {submitted ? <>
      <p role="status">{submitted === "sent" ? "Order submitted. Check Positions for confirmation."
        : "Submission is uncertain. Check the pending position before opening another."}</p>
      <div className="position-review-actions"><button type="button" className="primary-button" onClick={onPositions}>View positions</button></div>
    </> : <>
      {busy && <LoadingMark label="Preparing order" compact/>}
      {quote && <OpenQuoteDetails quote={quote}/>}
      {draft.budget && quote && <p className="fine">Margin budget · {draft.budget} test SOL. Network fee and rent are separate.</p>}
      {error && <p className="perp-blocked" role="status">{error}</p>}
      {quote && !busy && <p className="fine">{approved ? "Quote expires in " + Math.ceil((quote.reviewUntil - now) / 1000) + "s." : "Quote expired."}</p>}
      {!busy && <div className="position-review-actions">
        {approved ? <button type="button" className="primary-button" disabled={signing} onClick={() => void open()}>{signing ? "Signing…" : "Confirm open"}</button>
          : <button type="button" className="primary-button" onClick={() => void prepare()}>Refresh quote</button>}
      </div>}
    </>}
  </PositionReviewDialog>;
}
