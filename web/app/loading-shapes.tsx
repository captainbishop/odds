export function LoadingRows({ label, count, kind }: { label: string; count: number; kind: "timeline" | "market" }) {
  return <div className={`loading-rows loading-${kind}`}>
    <span className="loading-announcement" role="status">{label}</span>
    <div aria-hidden="true">{Array.from({ length: count }, (_, index) => <div className={kind === "timeline" ? "timeline-row loading-post" : "market-row loading-market-row"} key={index}>
      {kind === "timeline" && <i className="loading-piece loading-avatar"/>}
      <div className="loading-lines">
        <i className="loading-piece loading-meta"/>
        <i className="loading-piece loading-line"/>
        {kind === "timeline" && <>
          <i className="loading-piece loading-line loading-short"/>
          <div className="loading-reactions"><i/><i/><i/><i/></div>
        </>}
      </div>
      {kind === "market" && <i className="loading-piece loading-price"/>}
    </div>)}</div>
  </div>;
}

export function LoadingArticle({ kind }: { kind: "body" | "story" | "market" }) {
  const label = kind === "market" ? "Loading market details" : "Loading article";
  return <div className={`loading-article loading-${kind}-body`}>
    <span className="loading-announcement" role="status">{label}</span>
    <div className="loading-lines" aria-hidden="true">
      {kind !== "body" && <>
        <i className="loading-piece loading-meta"/>
        <i className="loading-piece loading-title"/>
        <i className="loading-piece loading-title loading-short"/>
      </>}
      <i className="loading-piece loading-line"/>
      <i className="loading-piece loading-line"/>
      <i className="loading-piece loading-line loading-short"/>
      {kind === "market" && <i className="loading-piece loading-chart"/>}
    </div>
  </div>;
}

export function LoadingMarketCards() {
  return <div className="loading-catalog">
    <span className="loading-announcement" role="status">Loading listed markets</span>
    <div className="catalog-grid" aria-hidden="true">{Array.from({ length: 4 }, (_, index) => <div className="catalog-card loading-market-card" key={index}>
      <div className="loading-card-head"><i className="loading-piece loading-card-icon"/>
        <div className="loading-lines"><i className="loading-piece loading-line"/><i className="loading-piece loading-line loading-short"/></div>
      </div>
      <div className="catalog-directions"><i className="loading-piece"/><i className="loading-piece"/></div>
      <i className="loading-piece loading-meta"/>
    </div>)}</div>
  </div>;
}
