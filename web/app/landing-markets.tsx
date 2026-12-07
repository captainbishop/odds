"use client";

import { ArrowRight, Bitcoin, ChartNoAxesCombined, CloudSun, FlaskConical, Globe2, Landmark, Search, Trophy } from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { rankTrendingMarkets } from "../lib/market-discovery";
import { trendingHeadlines } from "../lib/market-headlines";
import { referenceMark } from "../lib/review";
import type { Feed, Market, MarketCardDetails, MarketDetail } from "../lib/types";
import { marketKey } from "../lib/types";
import { cents, compact, count } from "./display";
import { CategoryBar } from "./category-bar";
import { HeadlineTicker } from "./market-news";
import { LoadingMark } from "./loading-mark";
import type { ReactNode } from "react";
import { useRemote } from "./use-odds";

const icons = { Crypto: Bitcoin, Sports: Trophy, Politics: Landmark, Economics: Landmark,
  Science: FlaskConical, Weather: CloudSun, World: Globe2 };
const categoryOrder = ["Sports", "Politics", "Crypto", "Economics", "Business", "World", "Science", "Culture", "Weather"];
const primaryCategories = ["All", "Sports", "Politics", "Crypto", "Economics", "Business", "World"];
const catalog = "/?view=markets";
const feedUrl = "/api/feed?section=markets";
const rotationInterval = 18_000;
type Preview = { value: MarketDetail; received: number };

function marketHref(market: Market) {
  return catalog + "&" + new URLSearchParams({ venue: market.venue, market: market.id });
}

function distinctEvents(feed: Feed, now: number) {
  const seen = new Set<string>();
  const available = new Set(feed.sources.filter(({ state }) => state !== "unavailable").map(({ name }) => name));
  const active = feed.markets.filter(({ venue, price, closeAt }) =>
    available.has(venue) && price !== null && (!closeAt || Date.parse(closeAt) > now));
  const kalshi = active.filter(({ venue }) => venue === "Kalshi");
  const polymarket = active.filter(({ venue }) => venue === "Polymarket");
  return Array.from({ length: Math.max(kalshi.length, polymarket.length) }, (_, index) => [kalshi[index], polymarket[index]])
    .flat().filter((market): market is Market => {
      if (!market) return false;
      const event = market.venue + ":" + market.eventId;
      if (seen.has(event)) return false;
      seen.add(event);
      return true;
    });
}

function MarketArt({ market, imageUrl }: { market: Market; imageUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  const Icon = icons[market.category as keyof typeof icons] ?? ChartNoAxesCombined;
  return <span className="landing-market-icon" aria-hidden="true">
    {imageUrl && !failed ? <img src={imageUrl} alt="" width="44" height="44" loading="lazy"
      referrerPolicy="no-referrer" onError={() => setFailed(true)}/> : <Icon size={20} strokeWidth={1.8}/>}
  </span>;
}

function detailPath(market: Market) {
  return "/api/market?" + new URLSearchParams({ venue: market.venue, id: market.id });
}

function FeaturedChart({ market, visible, preview }: { market: Market; visible: boolean; preview?: Preview }) {
  const quote = useRemote<MarketDetail>(visible ? detailPath(market) : null, 15_000);
  const { loading, error } = quote;
  const value = quote.value ?? preview?.value;
  const received = quote.received ?? preview?.received;
  const prices = value?.history.flatMap(({ price, time }) => price === null ? [] : [{ price, time }]).slice(-90) ?? [];
  const book = value?.book;
  const mark = value && !error && received && !value.marketClosed ? referenceMark(value.book, received) : null;
  const observed = book ? Math.floor(Date.parse(book.publishedAt ?? book.fetchedAt) / 1000) : 0;
  const price = mark ?? value?.market.price ?? market.price;
  const quoteLabel = value?.marketClosed ? "Market closed" : mark !== null ? "Live book midpoint" : error ? "Last available quote" : "Venue reference price";
  if (prices.length < 2) return <div className="landing-market-trend-empty">
    <p>{quoteLabel}</p><strong>{cents(price)}</strong>
    {loading ? <small role="status">Checking price history…</small> : <small>Price history unavailable</small>}
  </div>;
  const first = prices[0], last = prices[prices.length - 1];
  const live = mark !== null && observed > last.time ? { price: mark, time: observed } : null;
  const extent = live ? [...prices, live] : prices;
  const min = Math.min(...extent.map(({ price }) => price));
  const max = Math.max(...extent.map(({ price }) => price));
  const span = Math.max(.02, max - min + .02);
  const duration = Math.max(1, (live ?? last).time - first.time);
  const axisX = (time: number) => 5 + 350 * (time - first.time) / duration;
  const axisY = (quote: number) => 99 - 91 * (quote - min + .01) / span;
  const point = ({ time, price }: { time: number; price: number }) => `${axisX(time).toFixed(2)},${axisY(price).toFixed(2)}`;
  const points = prices.map(point).join(" ");
  const delta = last.price - first.price;
  return <figure className="landing-market-trend">
    <div><strong>{cents(price)}</strong><small className="landing-quote-state" data-live={mark !== null}>{quoteLabel}</small>
      <small data-move={Math.sign(delta)}>{delta === 0 ? "Flat in history" : (delta > 0 ? "+" : "−") + cents(Math.abs(delta)) + " in history"}</small></div>
    <svg viewBox="0 0 360 108" preserveAspectRatio="none" role="img" aria-label={market.outcome + " price history"}>
      <path d="M5 24H355M5 55H355M5 87H355" stroke="var(--line)" fill="none" vectorEffect="non-scaling-stroke"/>
      <polygon points={`5,106 ${points} ${axisX(last.time)},106`} fill="currentColor" opacity=".12"/>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
      {live && <><polyline points={point(last) + " " + point(live)} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3"
        vectorEffect="non-scaling-stroke"/><circle cx={axisX(live.time)} cy={axisY(live.price)} r="3" fill="currentColor"/></>}
    </svg>
    <figcaption>{market.venue} price history</figcaption>
  </figure>;
}

function FeaturedMarket({ market, card, delayed, visible, preview, headlines, fallback }: {
  market?: Market; card?: MarketCardDetails; delayed: boolean; visible: boolean; preview?: Preview; fallback?: ReactNode;
  headlines: { value: Feed | null; received: number | null; error: string | null };
}) {
  const title = card?.title ?? market?.title;
  return <article className="landing-featured" data-market-tone={market?.category} aria-labelledby={market ? "landing-featured-title" : undefined}>
    {market ? <><header>
      <MarketArt key={card?.imageUrl} market={market} imageUrl={card?.imageUrl}/>
      <div><p className="landing-market-meta">{market.venue} · {market.category}{delayed && " · Delayed"}</p>
        <h2 id="landing-featured-title"><Link href={marketHref(market)} prefetch={false}>{title}</Link></h2></div>
    </header>
    <div className="landing-featured-body">
      <div>
        <dl className="landing-featured-outcomes" title="Venue reference prices">
          {card?.options.length ? card.options.slice(0, 3).map(({ label, market: option }) =>
            <div key={marketKey(option)}><dt><Link href={marketHref(option)} prefetch={false}>{label}</Link></dt><dd>{cents(option.price)}</dd></div>)
            : <div><dt>{market.outcome}</dt><dd>{cents(market.price)}</dd></div>}
        </dl>
        <Link className="landing-primary" href={marketHref(market)} prefetch={false}>Open market <ArrowRight size={16} aria-hidden="true"/></Link>
      </div>
      <FeaturedChart key={marketKey(market)} market={market} visible={visible} preview={preview}/>
    </div></> : fallback}
    <HeadlineTicker stories={trendingHeadlines(headlines.value?.stories ?? [], headlines.received ?? 0)} received={headlines.received} visible={visible}
      label="Trending headlines" empty={headlines.error ? "Headlines are temporarily unavailable." : undefined}/>
  </article>;
}

function MarketCard({ market, card, delayed }: { market: Market; card?: MarketCardDetails; delayed: boolean }) {
  return <article className="landing-browse-card" data-market-tone={market.category}>
    <div className="landing-market-card-head">
      <MarketArt key={card?.imageUrl} market={market} imageUrl={card?.imageUrl}/>
      <div><p className="landing-market-meta">{market.venue} · {market.category}{delayed && " · Delayed"}</p>
        <h3><Link href={marketHref(market)} prefetch={false} className="landing-browse-link">{card?.title ?? market.title}</Link></h3></div>
    </div>
    <footer><span title={market.outcome}><span>{market.outcome}</span><strong>{cents(market.price)}</strong></span>
      <span>{market.volumeUnit === "USD" ? "$" : ""}{compact.format(market.volume24h)} {market.volumeUnit === "USD" ? "volume" : "contracts"}</span></footer>
  </article>;
}

export function LandingMarkets() {
  const [category, setCategory] = useState("All");
  const [search, setSearch] = useState("");
  const [retry, setRetry] = useState(0);
  const [rotation, setRotation] = useState(0);
  const [visible, setVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(true);
  const [lookAhead, setLookAhead] = useState(1);
  const [selection, setSelection] = useState<{ key: string; preview?: Preview }>();
  const hero = useRef<HTMLDivElement>(null);
  const browse = useRef<HTMLDivElement>(null);
  const activity = useRef<HTMLElement>(null);
  const { value, loading, error, received } = useRemote<Feed>(feedUrl, 30_000, retry, true);
  const headlines = useRemote<Feed>("/api/feed?section=headlines", 15_000, 0, true);
  const markets = value && received ? distinctEvents(value, received) : [];
  const names = new Set(markets.map((market) => market.category));
  const categories = ["All", ...categoryOrder.filter((name) => names.delete(name)), ...names];
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const results = markets.filter((market) => {
    if (category !== "All" && market.category !== category) return false;
    const card = value?.marketCards?.[marketKey(market)];
    const text = [market.title, market.venue, market.outcome, market.id, card?.title, ...(card?.options.map(({ label }) => label) ?? [])].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const featuredPool = terms.length ? [] : rankTrendingMarkets(results.filter(({ volume24h }) => volume24h > 0), new Map()).slice(0, 8);
  const selected = featuredPool.findIndex(market => marketKey(market) === selection?.key);
  const featured = featuredPool[Math.max(0, selected)] ?? (!terms.length ? results[0] : undefined);
  const next = featuredPool.length > 1 ? featuredPool[(Math.max(0, selected) + Math.min(lookAhead, featuredPool.length - 1)) % featuredPool.length] : undefined;
  const detail = useRemote<MarketDetail>(visible && !reducedMotion && next ? detailPath(next) : null, 15_000);
  const otherMarkets = results.filter((market) => market !== featured);
  const activityMarkets = markets.filter((market) => market !== featured);
  const slice = (items: Market[], capacity: number, step: number) => {
    if (terms.length || items.length <= capacity) return items.slice(0, capacity);
    return Array.from({ length: capacity }, (_, index) => items[(rotation * step + index) % items.length]);
  };
  const shown = slice(otherMarkets, 9, 4);
  const trending = slice(activityMarkets, 4, 3);
  const rotateLists = !terms.length && (otherMarkets.length > 9 || Boolean(featured && activityMarkets.length > 4));
  const delayed = (market: Market) => Boolean(error || value?.sources.some(({ name, state }) => name === market.venue && state === "delayed"));

  function advance() {
    if (!next) return;
    const key = marketKey(next);
    if (detail.value && !detail.value.marketClosed && marketKey(detail.value.market) === key &&
        detail.value.history.filter(point => typeof point.price === "number").length >= 2) {
      setSelection({ key, preview: { value: detail.value, received: Date.now() } });
      setLookAhead(1);
    } else {
      setLookAhead(lookAhead < featuredPool.length - 1 ? lookAhead + 1 : 1);
    }
  }

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    function updateMotion() { setReducedMotion(motion.matches); }
    function updateVisibility() { setVisible(!document.hidden); }
    updateMotion();
    updateVisibility();
    motion.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      motion.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, []);

  const rotate = useEffectEvent(() => {
    const hover = window.matchMedia("(hover: hover)").matches;
    const interacting = (element: HTMLElement | null) => element?.matches(":focus-within") || (hover && element?.matches(":hover"));
    if (!reducedMotion && !interacting(hero.current)) advance();
    if (!reducedMotion && rotateLists && !interacting(browse.current) && !interacting(activity.current)) setRotation(value => value + 1);
  });
  const canRotate = !reducedMotion && (Boolean(next) || rotateLists);
  useEffect(() => {
    if (!visible || !canRotate) return;
    const timer = window.setInterval(() => rotate(), rotationInterval);
    return () => window.clearInterval(timer);
  }, [visible, canRotate, category]);

  return <section className="landing-discover" aria-labelledby="landing-title">
    <div className="landing-discover-toolbar">
      <h1 id="landing-title">Prediction markets</h1>
      <div className="search landing-search" role="search">
        <Search size={18} aria-hidden="true"/>
        <input type="search" aria-label="Search markets" name="market" autoComplete="off" placeholder="Search markets"
          value={search} onChange={(event) => { setSearch(event.currentTarget.value); setSelection(undefined); setLookAhead(1); setRotation(0); }}/>
      </div>
    </div>
    <CategoryBar categories={categories} featured={primaryCategories} wideOnly={["Business", "World"]}
      selected={category} select={(category) => { setCategory(category); setSelection(undefined); setLookAhead(1); setRotation(0); }}
      label="Market categories" moreLabel="More market categories" className="landing-category-nav"/>
    {(featured || loading || error && !value || !terms.length && Boolean(headlines.value?.stories.length)) &&
      <div className="landing-discover-hero">
      <div className="landing-featured-slot" ref={hero}>
        <FeaturedMarket market={featured} card={featured && value?.marketCards?.[marketKey(featured)]} delayed={Boolean(featured && delayed(featured))}
          visible={visible} headlines={headlines} preview={featured && selection?.key === marketKey(featured) ? selection.preview : undefined}
          fallback={loading ? <LoadingMark compact label="Loading markets"/> : error && !value ? <div className="landing-market-placeholder" role="status">
            <p>Market prices are temporarily unavailable.</p><button type="button" className="text-button" onClick={() => setRetry((count) => count + 1)}>Try again</button>
          </div> : null}/>
      </div>
      {featured && trending.length > 0 && <aside className="landing-activity" aria-labelledby="landing-activity-title" ref={activity}>
        <header><h2 id="landing-activity-title">Market activity</h2></header>
        <ul>{trending.map((market) => <li key={marketKey(market)}>
          <Link href={marketHref(market)} prefetch={false}><span><span className="landing-activity-title">{market.title}</span><small>{market.venue}</small></span>
            <strong>{cents(market.price)}</strong></Link>
        </li>)}</ul>
      </aside>}
    </div>}
    {!loading && (!error || value) && <div className="landing-browse" ref={browse}>
      <header><h2>{terms.length ? "Search results" : category === "All" ? "More markets" : category + " markets"}</h2>
        <Link href={catalog}>All markets <ArrowRight size={15} aria-hidden="true"/></Link></header>
      {shown.length ? <div className="landing-browse-grid">{shown.map((market) =>
        <MarketCard key={marketKey(market)} market={market} card={value?.marketCards?.[marketKey(market)]} delayed={delayed(market)}/>)}</div>
        : <p className="landing-discover-empty" role="status">{featured ? "See the full directory for more markets." : terms.length ? "No markets match this search." : "No markets were returned."}</p>}
      {terms.length > 0 && results.length > shown.length && <p className="landing-discover-note">Showing {count.format(shown.length)} of {count.format(results.length)} matches.</p>}
    </div>}
  </section>;
}
