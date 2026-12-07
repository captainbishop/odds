"use client";

import { Radio } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useOddsWallet } from "./use-odds-wallet";
import type { ReactNode } from "react";
import { revokePositionThesisExit } from "../lib/position-chain";
import { thesisEvidenceDigest, thesisLimit } from "../lib/position-thesis";
import type { ThesisAlert, ThesisWatch } from "../lib/position-thesis";
import { gtaScenario, scenarioThesis } from "../lib/scenario";
import { positionThesisToken } from "../lib/wallet-store";
import type { LocalPosition } from "../lib/wallet-store";
import { clock } from "./display";
import { PositionReviewDialog } from "./position-review-dialog";
import "./position-thesis.css";

async function thesisRequest<T>(body: object, signal = AbortSignal.timeout(12_000)): Promise<T> {
  const response = await fetch("/api/local-position/thesis", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error ?? "Thesis monitoring is unavailable.");
  return result;
}

async function watchRequest(body: object, signal?: AbortSignal) {
  const { watch } = await thesisRequest<{ watch: ThesisWatch | null }>(body, signal);
  return watch;
}

function watchStatus(watch: ThesisWatch, failed: boolean) {
  if (failed || watch.state === "unavailable") return "Reporting check unavailable";
  if (watch.state === "ended") return "Watch ended";
  if (watch.state === "waiting" || watch.state === "awaiting-open") return "Waiting for the first check";
  if (watch.state === "no-reports") return "No new related report in monitored sources";
  if (watch.review && !watch.alert) return "Related report reviewed";
  return watch.alert ? "Report meets your thesis exit criteria" : "No qualifying change in the reports checked";
}

export function PositionThesisControl({ position, enabled, onChange, children }: {
  position: LocalPosition; enabled: boolean; onChange: () => void; children: (control: ReactNode, challenged: boolean) => ReactNode;
}) {
  const { read } = useOddsWallet();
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

  async function revoke() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try { await revokePositionThesisExit(position, read); }
    catch (error) { setError(error instanceof Error ? error.message : "Couldn’t revoke the approval."); }
    finally { active.current = false; setBusy(false); onChange(); }
  }

  if (!enabled) return children(null, false);
  const delegated = position.thesisExit?.state === "armed";
  const scenario = position.terms.id === gtaScenario.id;
  const alert = watch?.state === "watching" && !pollFailed ? watch.alert : null;
  const report = alert ?? (watch?.state === "watching" && !pollFailed ? watch.review : null);
  return <>
    {delegated && <div className="position-thesis-permission">
      <span>Odds can close if your thesis changes</span>
      <button className="text-button" type="button" disabled={busy} onClick={() => void revoke()}>
        {busy ? "Revoking…" : "Sign to revoke"}
      </button>
    </div>}
    {delegated && error && <p className="fine" role="status">{error}</p>}
    {watch && <section className="position-thesis" aria-label="Thesis watch">
      <div className="position-thesis-head"><Radio size={16} aria-hidden="true"/><strong>{watchStatus(watch, pollFailed)}</strong>
        {watch.checkedAt && <time dateTime={new Date(watch.checkedAt).toISOString()} title="Last checked">{clock(watch.checkedAt)}</time>}
      </div>
      <p className="fine">Your thesis or exit condition</p>
      <p>{watch.thesis}</p>
      {report && <>
        <p><strong>Odds’ read</strong> {report.reason}</p>
        <blockquote>“{report.quote}”</blockquote>
        <a className="outbound" href={report.url} target="_blank" rel="noreferrer">{report.title} · {report.source}</a>
        <time className="fine" dateTime={report.publishedAt}>Published {clock(report.publishedAt)}</time>
        <details><summary>Settlement rule cited</summary><p>“{report.rule}”</p></details>
      </>}
    </section>}
    {children(delegated ? null : <button className="text-button position-watch-button" type="button" onClick={() => {
      setError("");
      setDraft({ text: scenario ? scenarioThesis : watch?.thesis ?? "", revision: watch?.revision ?? null });
    }}>{watch ? scenario ? "Manage watch" : "Edit thesis" : "Watch thesis"}</button>, Boolean(alert))}
    {draft && <PositionReviewDialog heading="Watch thesis" market={{ title: position.title ?? position.terms.id, venue: position.terms.venue }}
      mode="News monitoring" busy={busy} close={() => setDraft(null)}>
      <form className="position-thesis-form" onSubmit={event => { event.preventDefault(); void update("save"); }}>
        {scenario ? <p>{scenarioThesis}</p> : <label>What needs to stay true for this trade?
          <textarea rows={3} maxLength={thesisLimit} disabled={busy} required value={draft.text}
            placeholder="Write what needs to stay true for this position."
            onChange={event => setDraft({ ...draft, text: event.target.value })}/>
        </label>}
        <p className="fine">Odds checks new reports from monitored publishers for changes to your thesis. You can review an exit from any alert.</p>
        {error && <p className="fine" role="alert">{error}</p>}
        <div className="position-review-actions">
          {draft.revision && <button type="button" className="text-button" disabled={busy} onClick={() => void update("stop")}>Stop watching</button>}
          <button type="submit" className="primary-button" disabled={busy || !draft.text.trim()}>{busy ? "Saving…" : "Save thesis"}</button>
        </div>
      </form>
    </PositionReviewDialog>}
  </>;
}

export function ThesisExitEvidence({ position }: { position: LocalPosition }) {
  const [article, setArticle] = useState<{ digest: string; alert: ThesisAlert } | null>(null);
  const evidence = position.settlement?.thesisExit?.evidence;
  const token = position.thesisToken;
  useEffect(() => {
    if (!evidence || !token) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    void thesisRequest<{ alert: ThesisAlert | null }>({ action: "read-exit", token, digest: evidence }, signal).then(async ({ alert }) => {
      if (alert && await thesisEvidenceDigest(alert) === evidence && !signal.aborted) setArticle({ digest: evidence, alert });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [evidence, token]);
  const report = article && article.digest === evidence ? article.alert : null;
  return <span>Closed by Odds · Thesis changed{report && <>{" "}
    <a className="outbound" href={report.url} target="_blank" rel="noreferrer">{report.title} · {report.source}</a>
  </>}</span>;
}
