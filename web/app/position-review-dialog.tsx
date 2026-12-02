"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import type { Market } from "../lib/types";

export function PositionReviewDialog({ market, mode, busy = false, close, children }: {
  market: Market; mode: string; busy?: boolean; close: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} className="position-review-dialog" aria-labelledby={title} onClose={close}
    onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <header className="feed-trade-head">
      <h2 id={title}>Review order</h2>
      <button className="icon-button" type="button" aria-label="Close order review" disabled={busy} onClick={() => dialog.current?.close()}><X size={20}/></button>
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
