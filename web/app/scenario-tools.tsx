"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { checkScenarioDate, gtaScenario } from "../lib/scenario";
import type { EntryWatch, EntryWatchInput, EntryWatchReference } from "../lib/scenario";
import { cents } from "./display";
import "./scenario-tools.css";

export function ScenarioPayoff() {
  return <section className="scenario-tools" aria-label="Scenario payout">
    <div className="section-heading"><h3>Payout at resolution</h3><span>Per contract</span></div>
    <dl className="ticket perp-breakdown">
      <div><dt>Qualifying US release by March 31</dt><dd>0</dd></div>
      <div><dt>April 1 through June 30</dt><dd>0.00001 test SOL</dd></div>
      <div><dt>Later or no qualifying release</dt><dd>0</dd></div>
    </dl>
    <p className="fine">The March NO and June YES payouts, minus 1, determine the result. Original deposits become refundable if either market is still unresolved seven days after the June cutoff.</p>
    <a className="outbound" href={gtaScenario.url} target="_blank" rel="noreferrer">View both source contracts</a>
  </section>;
}

export function TestScenarioThesis() {
  const [date, setDate] = useState("2027-02-20");
  const [access, setAccess] = useState<"public" | "closed">("public");
  const result = checkScenarioDate(date, access);
  return <details className="scenario-test">
    <summary>Test my thesis</summary>
    <p className="fine">Try a sample release announcement. The venue counts public US betas and full releases.</p>
    <div className="scenario-fields">
      <label>US release date<input type="date" value={date} onChange={event => setDate(event.target.value)}/></label>
      <label>Access<select value={access} onChange={event => setAccess(event.target.value === "public" ? "public" : "closed")}>
        <option value="public">Public release or open beta</option>
        <option value="closed">Closed beta</option>
      </select></label>
    </div>
    <p role="status">{result === "inside" ? "Inside the window. Hold the position."
      : result === "outside" ? "Outside the window. A verified official announcement can trigger an authorized exit."
      : result === "excluded" ? "Closed beta. The venue excludes it, so it leaves the thesis intact." : "Enter a valid date."}</p>
  </details>;
}

const storageKey = "odds.scenario-entry.gta.v1";
const statuses: Record<EntryWatch["status"], string> = {
  waiting: "Waiting for an official release date", ready: "Evidence and price match",
  "price-moved": "Price moved or depth fell short", "outside-window": "The announced release is outside the window",
  unavailable: "Evidence or order book unavailable", ended: "Watch expired",
};

async function watchCall(action: "read" | "save" | "stop", token: string, watch?: EntryWatchInput, signal = AbortSignal.timeout(8_000)) {
  const response = await fetch("/api/scenario-entry", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, token, watch }), signal });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? "Entry watch unavailable.");
  return result.watch as EntryWatch | null;
}

export function ScenarioEntryWatch({ onReview, reviewDisabled }: {
  onReview: (size: number, watch: EntryWatchReference) => void; reviewDisabled: boolean;
}) {
  const [token, setToken] = useState("");
  const [watch, setWatch] = useState<EntryWatch | null>(null);
  const [size, setSize] = useState("100");
  const [limit, setLimit] = useState("40");
  const [hours, setHours] = useState("24");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setToken(localStorage.getItem(storageKey) ?? ""); }, []);
  useEffect(() => {
    if (!token || busy) return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const next = await watchCall("read", token, undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]));
        if (!controller.signal.aborted) { setWatch(next); setError(""); }
      } catch { if (!controller.signal.aborted) setError("Couldn’t refresh your entry watch."); }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(load, 5_000); }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [token, busy]);

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const owner = token || Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
      if (!token) localStorage.setItem(storageKey, owner);
      const next = await watchCall(event ? "save" : "stop", owner, event ? {
        size: Number(size), limit: Math.round(Number(limit) * 100),
        until: Math.min(Date.now() + Number(hours) * 3_600_000, Date.parse(gtaScenario.cutoff)),
      } : undefined);
      setToken(owner);
      setWatch(next);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Entry watch unavailable."); }
    finally { setBusy(false); }
  }

  return <details className="scenario-test">
    <summary>Watch this entry</summary>
    {watch ? <>
      <p role="status"><strong>{statuses[watch.status]}</strong></p>
      <p className="fine">{watch.size} contracts at {cents(watch.limit / 10_000)} or better</p>
      {watch.evidence && <>
        <p className="fine">“{watch.evidence.quote}”</p>
        <a className="outbound" href={watch.evidence.url} target="_blank" rel="noreferrer">{watch.evidence.source}</a>
      </>}
      {watch.worst !== null && <p className="fine">Worst fill observed {cents(watch.worst / 10_000)}</p>}
      <div className="scenario-actions">
        {watch.status === "ready" && <button className="primary-button" type="button" disabled={busy || reviewDisabled}
          onClick={() => onReview(watch.size, { token, revision: watch.revision, limit: watch.limit })}>Review watched order</button>}
        <button className="text-button" type="button" disabled={busy} onClick={() => void save()}>Stop watching</button>
      </div>
    </> : <form onSubmit={event => void save(event)}>
      <p className="fine">Wait for Take-Two to announce a public release date inside the window and for enough depth at your limit.</p>
      <div className="scenario-fields">
        <label>Contracts<input name="watch-size" type="number" min="1" max="100000" value={size} required onChange={e => setSize(e.target.value)}/></label>
        <label>Worst fill (¢)<input type="number" min="0.01" max="99.99" step="0.01" value={limit} required onChange={e => setLimit(e.target.value)}/></label>
        <label>Watch for<select value={hours} onChange={e => setHours(e.target.value)}><option value="1">1 hour</option><option value="24">24 hours</option><option value="168">7 days</option></select></label>
      </div>
      <button className="primary-button" type="submit" disabled={busy}>{busy ? "Saving…" : "Save entry watch"}</button>
    </form>}
    {error && <p className="fine" role="status">{error}</p>}
  </details>;
}
