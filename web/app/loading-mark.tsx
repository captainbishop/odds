export function LoadingMark({ label, compact = false }: { label: string; compact?: boolean }) {
  const size = compact ? 28 : 62;
  return <div className={compact ? "loading-mark loading-mark-compact" : "loading-mark"} role="status">
    <img src="/odds-mark.svg" width={size} height={size} alt=""/>
    <span className="loading-announcement">{label}</span>
  </div>;
}

export function AgentThinking() {
  return <span className="agent-thinking" role="status">
    <img src="/odds-mark.svg" width={29} height={29} alt=""/>
    <span className="loading-announcement">Odds Agent is preparing a reply</span>
  </span>;
}
