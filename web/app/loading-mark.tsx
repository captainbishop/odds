export function LoadingMark({ label, compact = false }: { label: string; compact?: boolean }) {
  const size = compact ? 28 : 62;
  return <div className={compact ? "loading-mark loading-mark-compact" : "loading-mark"} role="status">
    <img src="/odds-mark.svg" width={size} height={size} alt=""/>
    <span className="loading-announcement">{label}</span>
  </div>;
}
