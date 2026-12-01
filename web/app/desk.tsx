"use client";

import {
  Bookmark, BookmarkCheck, ChartNoAxesCombined, ChevronRight, Compass, Ellipsis, ExternalLink, House,
  Radio, Search, UserCheck, UserPlus,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent, ReactNode } from "react";
import type { Feed, Market, Story, VolumeSignal } from "../lib/types";
import { marketKey } from "../lib/types";
import { cents, clock, compact, count, relativeTime } from "./display";
import { MarketWorkspace } from "./market-workspace";
import type { Selection } from "./market-workspace";
import { useLocal, useRemote } from "./use-odds";

const nav = [
  { name: "Home", icon: House },
  { name: "Explore", icon: Compass },
  { name: "Markets", icon: ChartNoAxesCombined },
  { name: "Bookmarks", icon: Bookmark },
] as const;

const themes = ["System", "Light", "Dark"] as const;
const categories = ["All", "World", "Politics", "Sports", "Crypto", "Economics", "Business", "Culture", "Science", "Weather"];
const noFollows: string[] = [];
const noBookmarks: Story[] = [];
type View = typeof nav[number]["name"];
type Location = { view: View; market: Selection | null };

function readLocation(): Location {
  const params = new URLSearchParams(window.location.search);
  const requested = params.get("view");
  const view = nav.find((item) => item.name.toLowerCase() === requested)?.name ?? "Home";
  const venue = params.get("venue");
  const id = params.get("market");
  return { view, market: id && (venue === "Kalshi" || venue === "Polymarket") ? { venue, id } : null };
}

function marketVolume(market: Market) {
  return (market.volumeUnit === "USD" ? "$" : "") + compact.format(market.volume24h) + (market.volumeUnit === "contracts" ? " contracts" : " volume");
}

function leadMarkets(markets: Market[]) {
  const kalshi = markets.filter(({ venue }) => venue === "Kalshi");
  const poly = markets.filter(({ venue }) => venue === "Polymarket");
  return Array.from({ length: Math.max(kalshi.length, poly.length) }, (_, index) => [kalshi[index], poly[index]])
    .flat().filter((market): market is Market => Boolean(market));
}

function Mark({ size = 44 }: { size?: number }) {
  return <img src="/odds-mark.svg" alt="" width={size} height={size} />;
}

function SearchForm({ submit, initial = "" }: { submit: (value: string) => void; initial?: string }) {
  const [value, setValue] = useState(initial);
  const search = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); submit(value.trim()); };
  return <form className="search" role="search" onSubmit={search}>
    <Search size={19} aria-hidden="true"/>
    <input aria-label="Search Odds" name="query" autoComplete="off" type="search" placeholder="Search Odds" value={value} onChange={(event) => setValue(event.target.value)} />
  </form>;
}

function StoryRow({ story, now, followed, saved, onFollow, onSave }: {
  story: Story; now: number; followed: boolean; saved: boolean; onFollow: () => void; onSave: () => void;
}) {
  const avatar = story.source.startsWith("BBC") ? "BBC" : story.source === "The Guardian" ? "G" :
    story.source === "Federal Reserve" ? "FR" : story.source === "The Block" ? "B" : story.source === "Decrypt" ? "D" : story.source;
  return <article className="timeline-row">
    <span className="source-avatar" data-source={story.source.split(" ")[0]} aria-hidden="true">{avatar}</span>
    <div className="post-body">
      <div className="post-meta">
        <strong>{story.source}</strong>
        <span aria-hidden="true">·</span>
        <time dateTime={story.publishedAt} title={clock(story.publishedAt)}>{relativeTime(story.publishedAt, now)}</time>
      </div>
      <a className="headline" href={story.url} target="_blank" rel="noreferrer">{story.title}</a>
      <div className="row-actions">
        <a className="icon-button" aria-label={"Read at " + story.source} title={"Read at " + story.source} href={story.url} target="_blank" rel="noreferrer"><ExternalLink size={18}/></a>
        <button className="icon-button" aria-label={(followed ? "Unfollow " : "Follow ") + story.source} title={(followed ? "Unfollow " : "Follow ") + story.source} aria-pressed={followed} onClick={onFollow}>{followed ? <UserCheck size={18}/> : <UserPlus size={18}/>}</button>
        <button className="icon-button" aria-label={saved ? "Remove bookmark" : "Bookmark story"} title={saved ? "Remove bookmark" : "Bookmark story"} aria-pressed={saved} onClick={onSave}>{saved ? <BookmarkCheck size={18}/> : <Bookmark size={18}/>}</button>
        <span>{story.category}</span>
      </div>
    </div>
  </article>;
}

type MarketTarget = { market: Market; view: View; open: (market: Market) => void; signal?: VolumeSignal };

function MarketLink({ market, view, open, className, children }: MarketTarget & { className: string; children: ReactNode }) {
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    open(market);
  }
  return <a className={className} href={pagePath({ view, market })} onClick={follow}>{children}</a>;
}

function MarketRow({ market, view, open, signal }: MarketTarget) {
  return <MarketLink market={market} view={view} open={open} className="market-row">
    <span>
      <small>{market.category} · {market.venue}</small><strong>{market.title}</strong>
      {signal ? <small className="rush-label"><Radio size={12}/> Volume rush · {count.format(signal.ratio)}× baseline</small>
        : <small>24h · {marketVolume(market)}</small>}
    </span>
    <span className="row-price"><strong>{cents(market.price)}</strong><small>{market.outcome}</small></span>
  </MarketLink>;
}

function AgentRow({ market, view, open, signal }: MarketTarget) {
  return <article className="timeline-row agent">
    <Mark size={40} />
    <div className="post-body">
      <div className="post-meta"><strong>Odds Agent</strong><span className="agent-glyph"><Radio size={15}/></span><span>· {signal ? "Volume rush" : "Market activity"}</span></div>
      <p className="agent-copy">{signal ? <>
        <strong>{count.format(signal.latest)} contracts</strong> traded in the hour ending {clock(signal.end * 1000)}, {count.format(signal.ratio)}× the previous 12-hour median.
      </> : <>{market.venue} reports <strong>{marketVolume(market)}</strong> over 24 hours for this contract.</>}</p>
      <MarketLink className="post-market" market={market} view={view} open={open}>
        <span><small>{market.venue} · {market.category}</small><strong>{market.title}</strong></span>
        <span className="post-market-price">{cents(market.price)}<ChevronRight size={19}/></span>
      </MarketLink>
    </div>
  </article>;
}

function SourceStatus({ feed, localError }: { feed: Feed; localError: string | null }) {
  return <details className="source-status">
    <summary>Data sources</summary>
    {localError && <p>Refresh failed. Showing the last response.</p>}
    <ul>{feed.sources.map(({ name, state }) => <li key={name}><span>{name}</span><span>{state === "current" ? "Available" : state === "delayed" ? "Delayed" : "Unavailable"}</span></li>)}</ul>
  </details>;
}

export function Desk() {
  const [location, setLocation] = useState<Location>({ view: "Home", market: null });
  const [tab, setTab] = useState<"For you" | "Following">("For you");
  const [topic, setTopic] = useState("All");
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [theme, setTheme] = useLocal("odds.appearance", "System");
  const [following, setFollowing] = useLocal("odds.following", noFollows);
  const [bookmarks, setBookmarks] = useLocal("odds.bookmarks", noBookmarks);
  const feed = useRemote<Feed>("/api/feed", 45_000, revision);
  const signals = useRemote<VolumeSignal[]>(feed.value ? "/api/signals" : null, 60_000, revision);
  const origin = useRef<{ view: View; scroll: number } | null>(null);
  const { view, market } = location;

  useEffect(() => {
    function sync() { setLocation(readLocation()); }
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme.toLowerCase();
  }, [theme]);

  function navigate(next: Location, replace = false) {
    const path = pagePath(next);
    if (path !== window.location.pathname + window.location.search) {
      window.history[replace ? "replaceState" : "pushState"](null, "", path);
    }
    setLocation(next);
    window.scrollTo(0, 0);
  }

  function open(selection: Selection) {
    if (!market) origin.current = { view, scroll: window.scrollY };
    navigate({ view, market: { venue: selection.venue, id: selection.id } }, Boolean(market));
  }
  function goBack() {
    const restore = origin.current;
    origin.current = null;
    navigate({ view, market: null }, true);
    if (restore?.view === view) requestAnimationFrame(() => window.scrollTo(0, restore.scroll));
  }
  function changeView(next: View) {
    if (next !== view) { setQuery(""); setTopic("All"); }
    navigate({ view: next, market: null });
  }
  function search(value: string) {
    navigate({ view: "Explore", market: null });
    setQuery(value);
    setTopic("All");
  }

  const observedAt = Math.max(feed.received ?? 0, signals.received ?? 0);
  const currentSignals = new Map((signals.error ? [] : signals.value ?? [])
    .filter(({ end }) => observedAt - end * 1000 < 7_200_000)
    .map((signal) => [signal.id, signal]));
  const allMarkets = leadMarkets(feed.value?.markets ?? []);
  const discoveries = [...allMarkets].sort((a, b) =>
    (currentSignals.get(b.id)?.ratio ?? 0) - (currentSignals.get(a.id)?.ratio ?? 0));
  const normalized = query.toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(normalized);
  const shownMarkets = allMarkets.filter((item) => (topic === "All" || topic === item.category) && matches(item.title + " " + item.venue + " " + item.id));
  const allStories = feed.value?.stories ?? [];
  const shownStories = view === "Bookmarks" ? bookmarks
    : view === "Home" && tab === "Following" ? allStories.filter((story) => following.includes(story.source))
    : allStories.filter((story) => (topic === "All" || topic === story.category) && matches(story.title + " " + story.source));
  const lead = view === "Home" && tab === "For you" ? discoveries[0] : null;
  const homeNews = view === "Home" && tab === "For you" ? shownStories.slice(0, 30) : shownStories.slice(0, 60);
  const row = (story: Story) => <StoryRow key={story.url} story={story} now={feed.received ?? Date.parse(story.publishedAt)}
    followed={following.includes(story.source)} saved={bookmarks.some(({ url }) => url === story.url)}
    onFollow={() => setFollowing((items) => items.includes(story.source) ? items.filter((item) => item !== story.source) : [...items, story.source])}
    onSave={() => setBookmarks((items) => items.some(({ url }) => url === story.url) ? items.filter(({ url }) => url !== story.url) : [story, ...items])}/>;

  return <div className="shell">
    <a className="skip-link" href="#main">Skip to content</a>
    <aside className="sidebar">
      <div className="side-inner">
        <button className="brand" onClick={() => changeView("Home")} aria-label="Odds Home"><Mark/><span>Odds</span></button>
        <nav aria-label="Primary">
          {nav.map(({ name, icon: Icon }) => <button key={name} className="nav-button" aria-current={view === name ? "page" : undefined} onClick={() => changeView(name)}><Icon size={26} strokeWidth={view === name ? 2.5 : 1.8}/><span>{name}</span></button>)}
        </nav>
        <details className="appearance">
          <summary title="Appearance" aria-label="Appearance"><Ellipsis size={24}/><span>Appearance</span></summary>
          <div className="appearance-options" aria-label="Theme">
            {themes.map((option) => <button key={option} aria-pressed={theme === option} onClick={() => setTheme(option)}>{option}</button>)}
          </div>
        </details>
      </div>
    </aside>

    <main id="main" className="center">
      {market ? <MarketWorkspace key={market.venue + ":" + market.id} selection={market} goBack={goBack}/> : <>
        <header className="top-bar">
          <div className="top-heading"><h1>{view}</h1><button className="icon-button mobile-theme" aria-label="Cycle appearance" title={"Appearance: " + theme} onClick={() => setTheme(themes[(themes.indexOf(theme as typeof themes[number]) + 1) % themes.length])}><Ellipsis size={22}/></button></div>
          {view === "Home" && <div className="tabs" aria-label="Home timeline">
            {(["For you", "Following"] as const).map((item) => <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}><span>{item}</span></button>)}
          </div>}
        </header>
        {view === "Explore" && <div className="inset-search"><SearchForm initial={query} submit={search}/></div>}
        {(view === "Explore" || view === "Markets") && <div className="topics" aria-label="Categories">
          {categories.filter((item) => view === "Explore" || item === "All" || allMarkets.some((contract) => contract.category === item)).map((item) =>
            <button key={item} aria-pressed={topic === item} onClick={() => setTopic(item)}>{item}</button>
          )}
        </div>}
        {view !== "Bookmarks" && feed.loading && <p className="empty" role="status">Loading headlines and markets…</p>}
        {view !== "Bookmarks" && feed.error && <p className="notice" role="status">{feed.error} <button className="text-button" onClick={() => setRevision((value) => value + 1)}>Retry</button></p>}
        {(view === "Markets" || view === "Explore") && <>
          {view === "Explore" && (query || topic !== "All") && shownMarkets.length > 0 && <h2 className="feed-label">Markets</h2>}
          {(view === "Markets" || query || topic !== "All") && shownMarkets.slice(0, view === "Markets" ? 100 : 4).map((item) => <MarketRow key={marketKey(item)} market={item} view={view} open={open} signal={currentSignals.get(item.id)}/>)}
          {view === "Markets" && !feed.loading && !feed.error && shownMarkets.length === 0 && <p className="empty">No open markets returned for this category.</p>}
        </>}
        {view !== "Markets" && <>
          {view === "Explore" && !feed.loading && <h2 className="feed-label">{query ? "Headlines" : "Latest headlines"}</h2>}
          {homeNews.map((story, index) => <Fragment key={story.url}>{index === 1 && lead && <AgentRow market={lead} view={view} open={open} signal={currentSignals.get(lead.id)}/>} {row(story)}</Fragment>)}
          {homeNews.length < 2 && lead && <AgentRow market={lead} view={view} open={open} signal={currentSignals.get(lead.id)}/>}
          {homeNews.length === 0 && (view === "Bookmarks" || (!feed.loading && !feed.error)) &&
            <p className="empty">{view === "Bookmarks" ? "Bookmark a headline to find it here." : view === "Home" && tab === "Following" ? "Follow a publisher from a headline to build this timeline." : "No headlines found."}</p>}
        </>}
      </>}
    </main>

    <aside className="rail" aria-label="Discover">
      <div className="rail-inner">
        <SearchForm submit={search}/>
        <section className="happening" aria-labelledby="happening">
          <h2 id="happening">What’s happening</h2>
          {discoveries.slice(0, 5).map((item) => <MarketRow key={marketKey(item)} market={item} view={view} open={open} signal={currentSignals.get(item.id)}/>)}
          {allMarkets.length === 0 && <p className="empty compact-empty">{feed.loading ? "Loading markets…" : "Markets unavailable."}</p>}
          {allMarkets.length > 0 && <button className="show-market" onClick={() => changeView("Markets")}>Show more markets</button>}
        </section>
        {feed.value && <SourceStatus feed={feed.value} localError={feed.error}/>}
      </div>
    </aside>
  </div>;
}

function pagePath({ view, market }: Location) {
  const params = new URLSearchParams();
  if (view !== "Home") params.set("view", view.toLowerCase());
  if (market) {
    params.set("venue", market.venue);
    params.set("market", market.id);
  }
  const query = params.toString();
  return query ? "/?" + query : "/";
}
