"use client";

import { ArrowDownRight, ArrowUpRight, Bitcoin, Bookmark, ChartNoAxesCombined, CircleDollarSign, CloudSun,
  FlaskConical, Landmark, Search, SlidersHorizontal, Trophy } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { Market, MarketCardDetails, Venue, VolumeSignal } from "../lib/types";
import { marketEventKey, marketKey } from "../lib/types";
import { compact, count } from "./display";
import { CategoryBar } from "./category-bar";
import { LoadingMark } from "./loading-mark";
import type { useMarketDirectory } from "./use-market-directory";

export type MarketFilters = { query: string; category: string; venue: Venue | "All"; watching: boolean };
export const defaultMarketFilters: MarketFilters = { query: "", category: "All", venue: "All", watching: false };
type Side = "up" | "down";
const marketsPerPage = 12;
type CatalogPagination = Pick<ReturnType<typeof useMarketDirectory>, "hasMore" | "canLoadMore" | "loadingMore" | "pageCount" | "pageError" | "loadMore">;

const categoryIcons = { Crypto: Bitcoin, Economics: CircleDollarSign, Politics: Landmark,
  Sports: Trophy, Science: FlaskConical, Weather: CloudSun };
const percent = (value: number | null) => value === null ? "—" : value > 0 && value < .001 ? "<0.1%"
  : value < 1 && value > .999 ? ">99.9%" : count.format(value * 100) + "%";

function MarketArtwork({ category, url }: { category: string; url: string | null }) {
  const [failed, setFailed] = useState(false);
  const Icon = categoryIcons[category as keyof typeof categoryIcons] ?? ChartNoAxesCombined;
  return <span className="catalog-art" data-category={category} aria-hidden="true">
    {url && !failed ? <img src={url} width="44" height="44" alt="" loading="lazy" referrerPolicy="no-referrer"
      onError={() => setFailed(true)}/> : <Icon size={23} strokeWidth={1.8}/>}
  </span>;
}

function Directions({ market, onReview, compactButtons }: {
  market: Market; onReview: (market: Market, side: Side) => void; compactButtons?: boolean;
}) {
  return <div className={"catalog-directions" + (compactButtons ? " catalog-directions-small" : "")} aria-label="Position preview" role="group">
    <button type="button" data-side="up" aria-label={"Trade long: " + market.title} onClick={() => onReview(market, "up")}>
      {!compactButtons && <ArrowUpRight size={17} aria-hidden="true"/>} Long
    </button>
    <button type="button" data-side="down" aria-label={"Trade short: " + market.title} onClick={() => onReview(market, "down")}>
      {!compactButtons && <ArrowDownRight size={17} aria-hidden="true"/>} Short
    </button>
  </div>;
}

export function MarketCatalog({ markets, cards, watching, signals, trending, filters, onFilter, onWatch, onOpen, href, onReview, loading, headlines, pagination, children }: {
  markets: Market[];
  cards?: Record<string, MarketCardDetails>;
  watching: Market[];
  signals: Map<string, VolumeSignal>;
  trending: ReadonlySet<string>;
  filters: MarketFilters;
  onFilter: (filters: MarketFilters) => void;
  onWatch: (market: Market) => void;
  onOpen: (market: Market) => void;
  href: (market: Market) => string;
  onReview: (market: Market, side: Side) => void;
  loading: boolean;
  pagination: CatalogPagination;
  headlines?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { category, query, venue } = filters;
  const [expanded, setExpanded] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const edge = useRef<HTMLDivElement>(null);
  const [nearEdge, setNearEdge] = useState(false);
  const [visible, setVisible] = useState(true);
  const filterKey = JSON.stringify(filters);
  const updateFilters = (next: MarketFilters) => { setPage(1); onFilter(next); };
  const current = new Map(markets.map((market) => [marketKey(market), market]));
  const artwork = new Map<string, string | null>();
  for (const market of markets) {
    const key = marketKey(market);
    const card = cards?.[key];
    if (!card) continue;
    artwork.set(key, card.imageUrl);
    for (const { market } of card.options) {
      current.set(marketKey(market), market);
      artwork.set(marketKey(market), card.imageUrl);
    }
  }
  const watched = new Set(watching.map(marketKey));
  const entries = filters.watching ? watching.map((saved) => current.get(marketKey(saved)) ?? saved) : markets;
  const categories = [...new Set(entries.map((market) => market.category))].sort();
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = (...values: string[]) => {
    const text = values.join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  };
  const results = entries.flatMap((market) => {
    if ((venue !== "All" && market.venue !== venue) || (category !== "All" && market.category !== category)) return [];
    const card = filters.watching ? undefined : cards?.[marketKey(market)];
    const title = card?.title ?? market.title;
    const options = card?.options.filter(({ market: option, label }) => matches(title, market.venue, market.category, label, option.title, option.id)) ?? [];
    if (!options.length && !matches(title, market.title, market.venue, market.category, market.id)) return [];
    return [{ market, card, title, options }];
  });
  const localMore = results.length > page * marketsPerPage;
  const canLoadMore = !filters.watching && pagination.canLoadMore;
  const scanning = visible && nearEdge && !loading && !localMore && canLoadMore;
  const scan = useRef({ filterKey, count: 0, emptyPages: 0 });
  const requestPage = useEffectEvent(() => { void pagination.loadMore(); });
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNearEdge(entry.isIntersecting), { rootMargin: "0px 0px 360px" });
    if (edge.current) observer.observe(edge.current);
    const updateVisibility = () => setVisible(!document.hidden);
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, []);
  useEffect(() => {
    const state = scan.current;
    if (!nearEdge || state.filterKey !== filterKey || state.count !== results.length) {
      scan.current = { filterKey, count: results.length, emptyPages: 0 };
    }
    if (!visible || !nearEdge || loading) return;
    if (localMore) {
      const timer = window.setTimeout(() => setPage((shown) => shown + 1), 100);
      return () => window.clearTimeout(timer);
    }
    if (!canLoadMore || pagination.loadingMore) return;
    // Keep scanning sparse filters at a slower pace while the end stays in view.
    const delay = Math.min(4_000, 300 * 2 ** scan.current.emptyPages);
    const timer = window.setTimeout(() => {
      scan.current.emptyPages++;
      requestPage();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [visible, nearEdge, filterKey, results.length, loading, localMore, page, canLoadMore, pagination.loadingMore, pagination.pageCount]);

  function watchButton(market: Market, label = market.title, full = false) {
    const saved = watched.has(marketKey(market));
    return <button type="button" className={full ? "catalog-watch-option" : "icon-button catalog-control"}
      aria-label={(saved ? "Unwatch " : "Watch ") + market.title} title={(saved ? "Unwatch " : "Watch ") + market.title}
      aria-pressed={saved} onClick={() => onWatch(market)}>
      {full && <span>{label}</span>}<Bookmark size={18} fill={saved ? "currentColor" : "none"} aria-hidden="true"/>
    </button>;
  }

  function marketLink(market: Market, label: string, className: string) {
    return <a className={className} href={href(market)} title={label} onClick={(event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      onOpen(market);
    }}>{label}</a>;
  }

  return <>
    <div className="catalog-toolbar">
      <div className="catalog-title-group">
        <h1>{filters.watching ? "Watching" : "All markets"}</h1>
        <a className="text-button" href="/community-markets">Community markets</a>
      </div>
      <div className="catalog-tools">
        <div className="search catalog-search" role="search">
          <Search size={18} aria-hidden="true"/>
          <input type="search" name="market-query" autoComplete="off" aria-label="Search markets" placeholder="Search markets" value={query}
            onChange={(event) => updateFilters({ ...filters, query: event.target.value })}/>
        </div>
        <details className="catalog-menu catalog-venue">
          <summary className="icon-button catalog-control" aria-label="Filter by venue" title="Filter by venue" data-filtered={venue !== "All"}>
            <SlidersHorizontal size={21} aria-hidden="true"/>
          </summary>
          <div className="catalog-menu-body" role="group" aria-label="Market venue">
            {(["All", "Kalshi", "Polymarket"] as const).map((item) => <button type="button" key={item} aria-pressed={venue === item}
              onClick={() => updateFilters({ ...filters, venue: item })}>{item === "All" ? "All venues" : item}</button>)}
          </div>
        </details>
        <button type="button" className="icon-button catalog-control" aria-label="Watching" title="Watching"
          aria-pressed={filters.watching} onClick={() => updateFilters({ ...defaultMarketFilters, watching: !filters.watching })}>
          <Bookmark size={21} fill={filters.watching ? "currentColor" : "none"} aria-hidden="true"/>
        </button>
        {children}
      </div>
    </div>
    {categories.length > 0 && <CategoryBar categories={["All", ...categories]} featured={["All", "Crypto", "Sports", "Politics", "Business", "Economics"]}
      wideOnly={["Business", "Economics"]} selected={category} select={(item) => updateFilters({ ...filters, category: item })}
      label="Market categories" moreLabel="More market categories" className="catalog-topics"/>}
    {headlines}
    {loading && <LoadingMark label="Loading listed markets"/>}
    {!loading && !scanning && !pagination.loadingMore && results.length === 0 && <p className="empty" role="status">{filters.watching && !watching.length
      ? "Bookmark an outcome to find it here." : !filters.watching && pagination.hasMore
        ? "No matches in the markets loaded so far." : "No listed markets match these filters."}</p>}
    <div className="catalog-grid">
      {results.slice(0, page * marketsPerPage).map(({ market, card, title, options }) => {
        const key = marketKey(market);
        const active = current.has(key);
        const image = artwork.get(key) ?? null;
        const group = (card?.options.length ?? 0) > 1 && options.length > 0;
        const open = expanded.includes(key);
        const shownOptions = open ? options : options.slice(0, 2);
        const outcomeList = "outcomes-" + key;
        const signal = group ? undefined : signals.get(market.id);
        const volume = group ? card?.volume24h : active ? market.volume24h : null;
        const volumeText = volume == null ? null : (market.volumeUnit === "USD" ? "$" : "") + compact.format(volume) +
          (market.volumeUnit === "USD" ? " vol." : " contracts");
        return <article className="catalog-card" key={key}>
          <header className="catalog-card-head">
            <MarketArtwork key={image} category={market.category} url={image}/>
            <h2>{marketLink(group ? options[0].market : market, title, "catalog-title catalog-card-link")}</h2>
            {!group && active && <div className="catalog-quote" title={market.venue + " indicative price"}>
              <div className="catalog-gauge" data-priced={market.price !== null} style={{ "--gauge-fill": ((market.price ?? 0) * 180) + "deg" } as CSSProperties}>
                <strong>{percent(market.price)}</strong>
              </div>
              <span>{market.outcome}</span>
            </div>}
          </header>
          {group ? <ul className="catalog-outcomes" id={outcomeList}>
            {shownOptions.map(({ market: option, label }) => <li key={marketKey(option)}>
              {marketLink(option, label, "catalog-outcome")}
              <strong className="catalog-outcome-price">{percent(option.price)}</strong>
              <Directions market={option} onReview={onReview} compactButtons/>
            </li>)}
          </ul> : active ? <div className="catalog-single"><Directions market={market} onReview={onReview}/></div>
            : <p className="catalog-unlisted">Current quote unavailable</p>}
          {options.length > 2 && <button type="button" className="catalog-expand" aria-expanded={open} aria-controls={outcomeList}
            onClick={() => setExpanded((prior) => open ? prior.filter((item) => item !== key) : [...prior, key])}>
            {open ? "Show fewer outcomes" : "Show all " + count.format(options.length) + " outcomes"}
          </button>}
          <footer className="catalog-meta">
            <p><span>{market.venue}</span>
              {volumeText && <span title="24-hour venue volume">{volumeText}</span>}
              {signal && <span className="catalog-rush" title="Volume rush against the previous 12-hour median">{count.format(signal.ratio)}× rush</span>}
              {!signal && !filters.watching && trending.has(marketEventKey(market)) && <span className="catalog-rush">Trending</span>}
            </p>
            {group ? <details className="catalog-menu">
              <summary className="icon-button catalog-control" title="Watch outcomes" aria-label={"Watch outcomes in " + title}>
                <Bookmark size={18} fill={options.some(({ market: option }) => watched.has(marketKey(option))) ? "currentColor" : "none"} aria-hidden="true"/>
              </summary>
              <div className="catalog-menu-body">
                {shownOptions.map(({ market: option, label }) => <div key={marketKey(option)}>{watchButton(option, label, true)}</div>)}
              </div>
            </details> : watchButton(market)}
          </footer>
        </article>;
      })}
    </div>
    <div ref={edge} className="catalog-page-edge" aria-hidden="true"/>
    {!filters.watching && (scanning || pagination.loadingMore) && <LoadingMark compact label="Loading more markets"/>}
    {!filters.watching && pagination.pageError && <div className="catalog-pagination">
      <p role="status">{pagination.pageError}</p>
      <button type="button" className="text-button" disabled={pagination.loadingMore} onClick={() => { void pagination.loadMore(true); }}>Retry</button>
    </div>}
  </>;
}
