"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export function LoadingMark({ label, compact = false }: { label: string; compact?: boolean }) {
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useEffect(() => { if (!compact) setPortal(document.body); }, [compact]);
  const size = compact ? 28 : 62;
  const mark = <img src="/odds-mark.svg" width={size} height={size} alt=""/>;
  return <div className={compact ? "loading-mark loading-mark-compact" : "loading-mark"} role="status">
    {compact ? mark : portal && createPortal(<div className="viewport-loading-mark" aria-hidden="true">{mark}</div>, portal)}
    <span className="loading-announcement">{label}</span>
  </div>;
}

export function AgentThinking() {
  return <span className="agent-thinking" role="status">
    <img src="/odds-mark.svg" width={29} height={29} alt=""/>
    <span className="loading-announcement">Odds Agent is preparing a reply</span>
  </span>;
}
