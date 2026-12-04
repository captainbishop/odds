"use client";

import { ArrowRight, Bitcoin, ChartNoAxesCombined, CloudSun, FlaskConical, Globe2, Landmark, Search, Trophy } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { Feed, Market, MarketCardDetails, MarketDetail } from "../lib/types";
import { marketKey } from "../lib/types";
import { cents, compact, count } from "./display";
import { CategoryBar } from "./category-bar";
import { useRemote } from "./use-odds";

const icons = { Crypto: Bitcoin, Sports: Trophy, Politics: Landmark, Economics: Landmark,
  Science: FlaskConical, Weather: CloudSun, World: Globe2 };
const categoryOrder = ["Sports", "Politics", "Crypto", "Economics", "Business", "World", "Science", "Culture", "Weather"];
const primaryCategories = ["All", "Sports", "Politics", "Crypto", "Economics", "Business", "World"];
const catalog = "/?view=markets";
const feedUrl = "/api/feed?section=markets";

function marketHref(market: Market) {
  return catalog + "&" + new URLSearchParams({ venue: market.venue, market: market.id });
}

function distinctEvents(feed: Feed) {
  const seen = new Set<string>();
  const available = new Set(feed.sources.filter(({ state }) => state !== "unavailable").map(({ name }) => name));
  const active = feed.markets.filter(({ venue, price }) => available.has(venue) && price !== null);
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

function FeaturedChart({ market }: { market: Market }) {
  const query = new URLSearchParams({ venue: market.venue, id: market.id });
  const { value, loading } = useRemote<MarketDetail>("/api/market?" + query, null);
  const prices = value?.history.flatMap(({ price, time }) => price === null ? [] : [{ price, time }]).slice(-90) ?? [];
  if (prices.length < 2) return <div className="landing-market-trend-empty">
    <p>Reference price</p><strong>{cents(market.price)}</strong>
    {loading ? <small role="status">Checking price history…</small> : <small>Price history unavailable</small>}
  </div>;
  const first = prices[0], last = prices.at(-1)!;
  const min = Math.min(...prices.map(({ price }) => price));
  const max = Math.max(...prices.map(({ price }) => price));
  const span = Math.max(.02, max - min + .02);
  const points = prices.map(({ time, price }, i) => {
    const x = 5 + 350 * (last.time > first.time ? (time - first.time) / (last.time - first.time) : i / (prices.length - 1));
    const y = 99 - 91 * ((price - min + .01) / span);
    return x.toFixed(2) + "," + y.toFixed(2);
  }).join(" ");
  const delta = last.price - first.price;
  return <figure className="landing-market-trend">
    <div><strong>{cents(last.price)}</strong><small>{delta === 0 ? "No change" : (delta > 0 ? "+" : "−") + cents(Math.abs(delta)) + " in range"}</small></div>
    <svg viewBox="0 0 360 108" preserveAspectRatio="none" role="img" aria-label={market.outcome + " price history"}>
      <path d="M5 24H355M5 55H355M5 87H355" stroke="var(--line)" fill="none" vectorEffect="non-scaling-stroke"/>
      <polygon points={`5,106 ${points} 355,106`} fill="var(--accent-soft)"/>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
    </svg>
    <figcaption>{market.venue} price history</figcaption>
  </figure>;
}

function FeaturedMarket({ market, card, delayed }: { market: Market; card?: MarketCardDetails; delayed: boolean }) {
  const title = card?.title ?? market.title;
  return <article className="landing-featured" aria-labelledby="landing-featured-title">
    <header>
      <MarketArt key={card?.imageUrl} market={market} imageUrl={card?.imageUrl}/>
      <div><p className="landing-market-meta">{market.venue} · {market.category}{delayed && " · Delayed"}</p>
        <h2 id="landing-featured-title"><Link href={marketHref(market)} prefetch={false}>{title}</Link></h2></div>
    </header>
    <div className="landing-featured-body">
      <div>
        <dl className="landing-featured-outcomes">
          {card?.options.length ? card.options.slice(0, 3).map(({ label, market: option }) =>
            <div key={marketKey(option)}><dt><Link href={marketHref(option)} prefetch={false}>{label}</Link></dt><dd>{cents(option.price)}</dd></div>)
            : <div><dt>{market.outcome}</dt><dd>{cents(market.price)}</dd></div>}
        </dl>
        <Link className="landing-primary" href={marketHref(market)} prefetch={false}>Open market <ArrowRight size={16} aria-hidden="true"/></Link>
      </div>
      <FeaturedChart market={market}/>
    </div>
  </article>;
}

function MarketCard({ market, card, delayed }: { market: Market; card?: MarketCardDetails; delayed: boolean }) {
  return <article className="landing-browse-card">
    <div className="landing-market-card-head">
      <MarketArt key={card?.imageUrl} market={market} imageUrl={card?.imageUrl}/>
      <div><p className="landing-market-meta">{market.venue} · {market.category}{delayed && " · Delayed"}</p>
        <h3><Link href={marketHref(market)} prefetch={false} className="landing-browse-link">{card?.title ?? market.title}</Link></h3></div>
    </div>
    <footer><span>{market.outcome} <strong>{cents(market.price)}</strong></span>
      <span>{market.volumeUnit === "USD" ? "$" : ""}{compact.format(market.volume24h)} {market.volumeUnit === "USD" ? "volume" : "contracts"}</span></footer>
  </article>;
}

export function LandingMarkets() {
  const [category, setCategory] = useState("All");
  const [search, setSearch] = useState("");
  const [retry, setRetry] = useState(0);
  const { value, loading, error } = useRemote<Feed>(feedUrl, null, retry);
  const markets = value ? distinctEvents(value) : [];
  const names = new Set(markets.map((market) => market.category));
  const categories = ["All", ...categoryOrder.filter((name) => names.delete(name)), ...names];
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const results = markets.filter((market) => {
    if (category !== "All" && market.category !== category) return false;
    const card = value?.marketCards?.[marketKey(market)];
    const text = [market.title, market.venue, market.outcome, market.id, card?.title, ...(card?.options.map(({ label }) => label) ?? [])].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const featured = categories.includes(category) && !terms.length ? results[0] : null;
  const shown = (featured ? results.slice(1) : results).slice(0, 9);
  const trending = markets.filter((market) => market !== featured).slice(0, 4);
  const delayed = (market: Market) => value?.sources.some(({ name, state }) => name === market.venue && state === "delayed") ?? false;
  return <section className="landing-discover" aria-labelledby="landing-title">
    <div className="landing-discover-toolbar">
      <h1 id="landing-title">Prediction markets</h1>
      <div className="search landing-search" role="search">
        <Search size={18} aria-hidden="true"/>
        <input type="search" aria-label="Search markets" name="market" autoComplete="off" placeholder="Search markets"
          value={search} onChange={(event) => setSearch(event.currentTarget.value)}/>
      </div>
    </div>
    <CategoryBar categories={categories} featured={primaryCategories} wideOnly={["Business", "World"]}
      selected={category} select={setCategory} label="Market categories" moreLabel="More market categories" className="landing-category-nav"/>
    {loading ? <div className="landing-market-placeholder" role="status">Loading markets…</div> : error ? <div className="landing-market-placeholder" role="status">
      <p>Market prices are temporarily unavailable.</p><button type="button" className="text-button" onClick={() => setRetry((count) => count + 1)}>Try again</button>
    </div> : null}
    {featured && <div className="landing-discover-hero">
      <FeaturedMarket market={featured} card={value?.marketCards?.[marketKey(featured)]} delayed={delayed(featured)}/>
      {trending.length > 0 && <aside className="landing-activity" aria-labelledby="landing-activity-title">
        <header><h2 id="landing-activity-title">Market activity</h2></header>
        <ul>{trending.map((market) => <li key={marketKey(market)}>
          <Link href={marketHref(market)} prefetch={false}><span>{market.title}<small>{market.venue}</small></span>
            <strong>{cents(market.price)}</strong></Link>
        </li>)}</ul>
      </aside>}
    </div>}
    {!loading && !error && <div className="landing-browse">
      <header><h2>{terms.length ? "Search results" : category === "All" ? "More markets" : category + " markets"}</h2>
        <Link href={catalog}>All markets <ArrowRight size={15} aria-hidden="true"/></Link></header>
      {shown.length ? <div className="landing-browse-grid">{shown.map((market) =>
        <MarketCard key={marketKey(market)} market={market} card={value?.marketCards?.[marketKey(market)]} delayed={delayed(market)}/>)}</div>
        : <p className="landing-discover-empty" role="status">{featured ? "See the full directory for more markets." : terms.length ? "No markets match this search." : "No markets were returned."}</p>}
      {terms.length > 0 && results.length > shown.length && <p className="landing-discover-note">Showing {count.format(shown.length)} of {count.format(results.length)} matches.</p>}
    </div>}
  </section>;
}
