"use client";

import { Radio } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { thesisLimit } from "../lib/position-thesis";
import type { ThesisCloseAlert, ThesisWatch } from "../lib/position-thesis";
import { positionThesisToken } from "../lib/wallet-store";
import type { LocalPosition } from "../lib/wallet-store";
import { clock } from "./display";
import { PositionReviewDialog } from "./position-review-dialog";
import "./position-thesis.css";

async function watchRequest(body: object, signal = AbortSignal.timeout(12_000)): Promise<ThesisWatch | null> {
  const response = await fetch("/api/local-position/thesis", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error ?? "Thesis monitoring is unavailable.");
  return result.watch;
}

function watchStatus(watch: ThesisWatch, failed: boolean) {
  if (failed || watch.state === "unavailable") return "Reporting check unavailable";
  if (watch.state === "ended") return "Watch ended";
  if (watch.state === "waiting") return "Waiting for the first check";
  return watch.alert ? "Report challenges your thesis" : "No conflicting report found";
}

export function PositionThesisControl({ position, enabled, children }: {
  position: LocalPosition; enabled: boolean; children: (control: ReactNode, closeAlert: ThesisCloseAlert | null) => ReactNode;
}) {
  const [watch, setWatch] = useState<ThesisWatch | null>(null);
  const [draft, setDraft] = useState<{ text: string; revision: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollFailed, setPollFailed] = useState(false);
  const operation = useRef(0);
  const active = useRef(false);
  const identity = position.terms.trader + position.genesis + position.vault;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      const version = operation.current;
      try {
        if (active.current) return;
        const token = await positionThesisToken(position);
        if (!token || active.current || controller.signal.aborted) return;
        const result = await watchRequest({ action: "read", token }, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
        if (!controller.signal.aborted && operation.current === version) {
          setWatch(result);
          setPollFailed(false);
        }
      } catch {
        if (!controller.signal.aborted && operation.current === version) setPollFailed(true);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, 6_000);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [enabled, identity]);

  async function update(action: "save" | "stop") {
    if (!enabled || !draft || active.current) return;
    if (action === "save" && !draft.text.trim()) return;
    active.current = true;
    operation.current++;
    setBusy(true);
    setError("");
    try {
      const token = await positionThesisToken(position, action === "save");
      if (!token) throw new Error("This watch could not be identified.");
      const data = action === "save" ? { thesis: draft.text, position: { terms: position.terms, vault: position.vault, genesis: position.genesis } } : {};
      setWatch(await watchRequest({ action, token, revision: draft.revision, ...data }));
      setDraft(null);
      setPollFailed(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Thesis monitoring is unavailable.");
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  if (!enabled) return children(null, null);
  const alert = watch?.alert;
  return <>
    {watch && <section className="position-thesis" aria-label="Thesis watch">
      <div className="position-thesis-head"><Radio size={16} aria-hidden="true"/><strong>{watchStatus(watch, pollFailed)}</strong>
        {watch.checkedAt && <time dateTime={new Date(watch.checkedAt).toISOString()} title="Last checked">{clock(watch.checkedAt)}</time>}
      </div>
      <p className="fine">Your thesis</p>
      <p>{watch.thesis}</p>
      {alert && <>
        <p><strong>Odds’ read</strong> {alert.reason}</p>
        <blockquote>“{alert.quote}”</blockquote>
        <a className="outbound" href={alert.url} target="_blank" rel="noreferrer">{alert.title} · {alert.source}</a>
        <time className="fine" dateTime={alert.publishedAt}>Published {clock(alert.publishedAt)}</time>
        <details><summary>Settlement rule cited</summary><p>“{alert.rule}”</p></details>
      </>}
    </section>}
    {children(<button className="text-button position-watch-button" type="button" onClick={() => {
      setError("");
      setDraft({ text: watch?.thesis ?? "", revision: watch?.revision ?? null });
    }}>{watch ? "Edit thesis" : "Watch thesis"}</button>, alert && watch ? { alert, revision: watch.revision } : null)}
    {draft && <PositionReviewDialog heading="Watch thesis" market={{ title: position.title ?? position.terms.id, venue: position.terms.venue }}
      mode="News monitoring" busy={busy} close={() => setDraft(null)}>
      <form className="position-thesis-form" onSubmit={event => { event.preventDefault(); void update("save"); }}>
        <label>What needs to stay true for this trade?
          <textarea rows={3} maxLength={thesisLimit} disabled={busy} required value={draft.text}
            onChange={event => setDraft({ ...draft, text: event.target.value })}/>
        </label>
        <p className="fine">Odds sends your thesis and relevant public reporting to its analysis model. You can review an exit from any alert.</p>
        {error && <p className="fine" role="alert">{error}</p>}
        <div className="position-review-actions">
          {draft.revision && <button type="button" className="text-button" disabled={busy} onClick={() => void update("stop")}>Stop watching</button>}
          <button type="submit" className="primary-button" disabled={busy || !draft.text.trim()}>{busy ? "Saving…" : "Save thesis"}</button>
        </div>
      </form>
    </PositionReviewDialog>}
  </>;
}
