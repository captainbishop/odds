"use client";

import { ArrowRight, Bitcoin, ChartNoAxesCombined, CloudSun, FlaskConical, Globe2, Landmark, Trophy } from "lucide-react";
import Link from "next/link";
import type { Feed, Market } from "../lib/types";
import { marketKey } from "../lib/types";
import { cents } from "./display";
import { useRemote } from "./use-odds";

const icons = { Crypto: Bitcoin, Sports: Trophy, Politics: Landmark, Economics: Landmark,
  Science: FlaskConical, Weather: CloudSun, World: Globe2 };
const catalog = "/?view=markets";
const feedUrl = "/api/feed?section=markets";

function featuredMarkets(feed: Feed) {
  const ranked = feed.markets.filter(({ price, venue }) => price !== null &&
    feed.sources.some(({ name, state }) => name === venue && state !== "unavailable"));
  const picks: Market[] = [];
  const seenEvents = new Set<string>();
  const seenCategories = new Set<string>();
  for (const venue of ["Kalshi", "Polymarket"] as const) {
    const pick = ranked.find((market) => market.venue === venue && !seenCategories.has(market.category))
      ?? ranked.find((market) => market.venue === venue);
    if (!pick) continue;
    picks.push(pick);
    seenEvents.add(pick.venue + ":" + pick.eventId);
    seenCategories.add(pick.category);
  }
  for (const diversify of [true, false]) {
    for (const market of ranked) {
      const event = market.venue + ":" + market.eventId;
      if (seenEvents.has(event) || (diversify && seenCategories.has(market.category))) continue;
      picks.push(market);
      if (picks.length === 4) return picks;
      seenEvents.add(event);
      seenCategories.add(market.category);
    }
  }
  return picks;
}

function MarketRow({ market, delayed }: { market: Market; delayed: boolean }) {
  const Icon = icons[market.category as keyof typeof icons] ?? ChartNoAxesCombined;
  const href = catalog + "&" + new URLSearchParams({ venue: market.venue, market: market.id });
  return <li>
    <Link href={href} prefetch={false} className="landing-market-link">
      <span className="landing-market-icon" data-category={market.category}><Icon size={19} strokeWidth={1.8} aria-hidden="true"/></span>
      <span className="landing-market-label">
        <strong>{market.title}</strong>
        <small>{market.venue} · {market.category}{delayed && " · Delayed"}</small>
      </span>
      <span className="landing-market-price"><strong>{cents(market.price)}</strong><small>{market.outcome}</small></span>
      <ArrowRight className="landing-market-arrow" size={16} aria-hidden="true"/>
    </Link>
  </li>;
}

export function LandingMarkets() {
  const { value, loading } = useRemote<Feed>(feedUrl, null);
  const picks = value ? featuredMarkets(value) : [];
  return <section className="landing-market-panel" aria-labelledby="landing-market-title">
    <div className="landing-market-heading">
      <h2 id="landing-market-title">Markets to watch</h2>
      <span>Venue prices</span>
    </div>
    {picks.length > 0 ? <ul>
      {picks.map((market) => <MarketRow key={marketKey(market)} market={market}
        delayed={value?.sources.some(({ name, state }) => name === market.venue && state === "delayed") ?? false}/>)}
    </ul> : <div className="landing-market-placeholder" role="status">
      {loading ? <span className="landing-market-skeleton" aria-label="Loading markets"><i/><i/><i/><i/></span>
        : <p>Venue prices are temporarily unavailable.</p>}
    </div>}
    <Link className="landing-market-footer" href={catalog}>All markets <ArrowRight size={17} aria-hidden="true"/></Link>
  </section>;
}
