"use client";

import { useState } from "react";
import type { MarketDetail, Venue } from "../../lib/types";
import { cents } from "../display";
import { LoadingMark } from "../loading-mark";
import { OutcomeChart } from "../outcome-chart";
import { useRemote } from "../use-odds";

export function MarketEmbed({ venue, id, preview }: { venue: Venue; id: string; preview: boolean }) {
  const query = new URLSearchParams({ venue, id });
  const result = useRemote<MarketDetail>("/api/market?" + query, 30_000);
  const [copyState, setCopyState] = useState("");
  const detail = result.value;
  const market = detail?.market;
  const marketPath = "/?" + new URLSearchParams({ view: "markets", venue, market: id });

  async function copy() {
    const url = new URL("/embed?" + query, window.location.origin).href.replaceAll("&", "&amp;");
    const code = '<iframe src="' + url + '" title="Odds market chart" width="100%" height="460" loading="lazy" style="border:0"></iframe>';
    try {
      await navigator.clipboard.writeText(code);
      setCopyState("Embed code copied.");
    } catch {
      setCopyState("Couldn’t copy the code. Try again from this tab.");
    }
  }

  return <main className="market-embed">
    <header>
      <span className="market-embed-brand"><img src="/odds-mark.svg" alt="" width={24} height={24}/> Odds · {venue}</span>
      {market && <h1>{market.title}</h1>}
      {market && <p>{detail.marketClosed ? "Market closed" : market.outcome + " · " + cents(market.price)}</p>}
      {market && result.error && <p role="status">Showing the last available quote.</p>}
    </header>
    {market ? <OutcomeChart market={market}/> : result.error
      ? <p role="status">Market data is temporarily unavailable.</p> : <LoadingMark label="Loading market chart" compact/>}
    <footer>
      <a href={marketPath} target="_blank" rel="noopener noreferrer">Open market on Odds ↗</a>
      {preview && market && <button type="button" className="text-button" onClick={copy}>Copy embed code</button>}
      {copyState && <span aria-live="polite">{copyState}</span>}
    </footer>
  </main>;
}
