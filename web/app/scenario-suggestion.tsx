"use client";

import { ArrowUpRight, Radio } from "lucide-react";
import { useId, useState } from "react";
import { referenceMark, reviewDepth } from "../lib/review";
import { gtaScenario, isScenarioMarket } from "../lib/scenario";
import type { MarketDetail } from "../lib/types";
import { cents } from "./display";
import { useRemote } from "./use-odds";
import "./scenario-tools.css";

export function ScenarioSuggestion({ contracts, currentEntry, now, busy, onDismiss }: {
  contracts: number; currentEntry: number | null; now: number; busy: boolean; onDismiss: () => void;
}) {
  const heading = useId();
  const [dismissed, setDismissed] = useState(false);
  const query = new URLSearchParams({ venue: "Polymarket", id: gtaScenario.id });
  const { value, error } = useRemote<MarketDetail>(dismissed ? null : "/api/market?" + query, 8_000);
  if (dismissed || error || !value?.rulesVersion || value.marketClosed || !isScenarioMarket(value.market) ||
      referenceMark(value.book, now) === null) return null;
  const depth = reviewDepth(value.book, "up", contracts, now);
  if (depth.status !== "ready") return null;
  const entry = Math.round(depth.average * 10_000) / 10_000;
  if (entry <= 0 || entry >= 1) return null;

  const ticket = new URLSearchParams({
    view: "markets", venue: value.market.venue, market: value.market.id, side: "long", size: String(contracts),
  });
  return <section className="scenario-suggestion" aria-labelledby={heading}>
    <span className="scenario-suggestion-source"><Radio size={14} aria-hidden="true"/> Odds Agent</span>
    <h4 id={heading}>Only backing an April–June release?</h4>
    <p>A February launch counts for the June contract. The April–June window order would pay zero.</p>
    <dl className="scenario-suggestion-prices" aria-label={"Entry prices for " + contracts.toLocaleString("en") + " contracts"}>
      {currentEntry !== null && <div><dt>Current quote</dt><dd>{cents(currentEntry)}</dd></div>}
      <div><dt>Window estimate</dt><dd>{cents(entry)}</dd></div>
    </dl>
    <div className="scenario-actions">
      {!busy && <a className="text-button" href={"/?" + ticket + "#trade-ticket"}>
        Open April–June ticket <ArrowUpRight size={14} aria-hidden="true"/>
      </a>}
      <button className="text-button scenario-keep" type="button" disabled={busy} onClick={() => {
        setDismissed(true);
        onDismiss();
      }}>Keep current order</button>
    </div>
  </section>;
}
