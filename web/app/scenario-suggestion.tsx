"use client";

import { ArrowUpRight, Radio } from "lucide-react";
import { useId, useState } from "react";
import { scenarioDateLabel } from "../lib/scenario";
import type { ScenarioWindow } from "../lib/scenario";
import { cents } from "./display";
import { useRemote } from "./use-odds";
import "./scenario-tools.css";

export function ScenarioSuggestion({ id, rules, contracts, currentEntry, busy, onDismiss }: {
  id: string; rules: string; contracts: number; currentEntry: number | null; busy: boolean; onDismiss: () => void;
}) {
  const heading = useId();
  const [dismissed, setDismissed] = useState(false);
  const query = new URLSearchParams({ id, rules, size: String(contracts) });
  const { value, error } = useRemote<{ id: string; window: ScenarioWindow; entry: number }>(dismissed ? null : "/api/scenario-suggestion?" + query, 8_000);
  if (dismissed || error || !value) return null;

  const ticket = new URLSearchParams({
    view: "markets", venue: "Polymarket", market: value.id, side: "long", size: String(contracts),
  });
  return <section className="scenario-suggestion" aria-labelledby={heading}>
    <span className="scenario-suggestion-source"><Radio size={14} aria-hidden="true"/> Odds Agent</span>
    <h4 id={heading}>Trade {value.window.label}</h4>
    <p>If the event happens by {scenarioDateLabel(value.window.early)}, the source market counts it. The window order pays zero.</p>
    <dl className="scenario-suggestion-prices" aria-label={"Entry prices for " + contracts.toLocaleString("en") + " contracts"}>
      {currentEntry !== null && <div><dt>Current quote</dt><dd>{cents(currentEntry)}</dd></div>}
      <div><dt>Window estimate</dt><dd>{cents(value.entry)}</dd></div>
    </dl>
    <div className="scenario-actions">
      {!busy && <a className="text-button" href={"/?" + ticket + "#trade-ticket"}>
        Open window ticket <ArrowUpRight size={14} aria-hidden="true"/>
      </a>}
      <button className="text-button scenario-keep" type="button" disabled={busy} onClick={() => {
        setDismissed(true);
        onDismiss();
      }}>Keep current order</button>
    </div>
  </section>;
}
