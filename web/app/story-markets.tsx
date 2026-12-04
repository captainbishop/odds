"use client";

import { useEffect, useState } from "react";
import type { MarketMatch } from "../lib/market-discovery";
import type { AgentReply } from "../lib/odds-agent";
import type { PortfolioRow } from "../lib/portfolio";
import { findHeadlineMarkets, isHolding, readOpenHoldings } from "../lib/portfolio-agent";
import type { Story } from "../lib/types";
import { marketKey } from "../lib/types";
import { LoadingMark } from "./loading-mark";
import { agentClientTimeout } from "../lib/agent-timing";

export function StoryMarkets({ story, wallet, openPosition, askPositions }: {
  story: Story; wallet: string; openPosition: (market: MarketMatch) => void; askPositions: () => void;
}) {
  const { url, title, source } = story;
  const [lookup, setLookup] = useState<AgentReply | null>(null);
  const [holdings, setHoldings] = useState<{ wallet: string; rows: PortfolioRow[] } | null>(null);
  const [error, setError] = useState(false);
  const [revision, retry] = useState(0);
  const foundMarkets = Boolean(lookup?.markets?.length);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(agentClientTimeout)]);
    void findHeadlineMarkets({ url, title, source }, signal).then((answer) => {
      if (!controller.signal.aborted) setLookup(answer);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [url, title, source, revision]);

  useEffect(() => {
    if (!foundMarkets) return;
    let controller: AbortController;
    function refresh() {
      controller?.abort();
      controller = new AbortController();
      const current = controller;
      setHoldings(null);
      const signal = AbortSignal.any([current.signal, AbortSignal.timeout(7_000)]);
      void readOpenHoldings(wallet, signal).then(({ rows }) => {
        if (!current.signal.aborted) setHoldings({ wallet, rows });
      });
    }
    refresh();
    window.addEventListener("odds-kalshi-connection-changed", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("odds-kalshi-connection-changed", refresh);
    };
  }, [wallet, foundMarkets]);

  const rows = holdings?.wallet === wallet ? holdings.rows : null;
  const hasMatchingPosition = lookup?.markets?.some((market) => rows?.some((row) => isHolding(row, market)));
  const unavailable = error || lookup?.title === "Market lookup unavailable";
  return <section className="story-markets" aria-label="Related markets">
    <h2>Related markets</h2>
    {unavailable ? <p className="fine" role="status">Market search is unavailable. <button className="text-button" type="button" onClick={() => {
      setError(false); setLookup(null); retry((prior) => prior + 1);
    }}>Try again</button></p>
      : !lookup ? <LoadingMark label="Checking Kalshi and Polymarket" compact/>
      : !foundMarkets ? <p className="fine" role="status">{lookup.title}.</p>
      : <ul>{lookup.markets?.map((market) => <li key={marketKey(market)}>
        <div><small>{market.venue} · {market.outcome}</small><strong>{market.title}</strong></div>
        {rows?.some((row) => isHolding(row, market)) ? <span className="fine">Tracked position</span> : rows &&
          <button className="text-button" type="button" onClick={() => openPosition(market)}>Open a position</button>}
      </li>)}</ul>}
    {hasMatchingPosition && <button className="text-button story-ask-positions" type="button" onClick={askPositions}>Ask privately about my positions</button>}
  </section>;
}
