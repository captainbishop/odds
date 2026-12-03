"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import type { Market } from "../lib/types";

export function PositionReviewDialog({ market, mode, heading = "Review order", busy = false, close, children }: {
  market: Pick<Market, "venue" | "title">; mode: string; heading?: "Review order" | "Review refund" | "Review close" | "Review TP/SL" | "Watch thesis"; busy?: boolean;
  close: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const title = useId();
  useEffect(() => {
    dialog.current?.showModal();
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  return <dialog ref={dialog} className="position-review-dialog" aria-labelledby={title} onClose={close}
    onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <header className="feed-trade-head">
      <h2 ref={headingRef} tabIndex={-1} id={title}>{heading}</h2>
      <button className="icon-button" type="button" aria-label={heading === "Review close" ? "Cancel close review" : heading === "Watch thesis" ? "Close thesis watch" : "Close " + heading.slice("Review ".length) + " review"}
        disabled={busy} onClick={() => dialog.current?.close()}><X size={20}/></button>
    </header>
    <section className="position-review-body">
      <div className="position-review-market">
        <p className="fine">{market.venue} · {mode}</p>
        <h3>{market.title}</h3>
      </div>
      {children}
    </section>
  </dialog>;
}
