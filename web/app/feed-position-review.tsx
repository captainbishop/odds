"use client";

import { Bell, BellRing, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PositionDraft } from "../lib/position-intent";
import type { Market, MarketDetail } from "../lib/types";
import { marketKey } from "../lib/types";
import { PerpTicket } from "./perp-ticket";
import { LoadingMark } from "./loading-mark";
import { useClock, useRemote } from "./use-odds";

export function FeedPositionReview({ draft, watching, toggleWatch, openWallet, close }: {
  draft: PositionDraft;
  watching: boolean;
  toggleWatch: (market: Market) => void;
  openWallet: () => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [revision, retry] = useState(0);
  const now = useClock();
  const query = new URLSearchParams({ venue: draft.market.venue, id: draft.market.id });
  const request = useRemote<MarketDetail>("/api/market?" + query, 8_000, revision);
  const detail = request.value && marketKey(request.value.market) === marketKey(draft.market) ? request.value : null;
  const book = request.error ? null : detail?.book ?? null;

  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} className="feed-trade-dialog" aria-labelledby="feed-review-title" onClose={close}>
    <header className="feed-trade-head">
      <div><p className="fine">Private draft</p><h2 id="feed-review-title">Review position</h2></div>
      <button className="icon-button" type="button" aria-label="Close position review" onClick={() => dialog.current?.close()}><X size={20}/></button>
    </header>
    <section className="feed-trade-market">
      <p className="fine">{draft.market.venue} · {detail?.market.outcome ?? draft.market.outcome}</p>
      <h3>{detail?.market.title ?? draft.market.title}</h3>
      {detail && <div className="feed-trade-actions">
        <button className="text-button watch-button" type="button" aria-pressed={watching} onClick={() => toggleWatch(detail.market)}>
          {watching ? <BellRing size={15}/> : <Bell size={15}/>} {watching ? "Watching market" : "Watch market"}
        </button>
        <a className="outbound" href={detail.market.url} target="_blank" rel="noreferrer">Venue rules</a>
      </div>}
    </section>
    {request.loading && <LoadingMark label="Checking market rules and reference depth" compact/>}
    {request.error && <p className="notice" role="status">Market data is unavailable. <button className="text-button" type="button" onClick={() => retry((value) => value + 1)}>Retry</button></p>}
    {detail && <PerpTicket detail={detail} book={book} now={now} openWallet={openWallet} draft={draft}/>}
  </dialog>;
}
