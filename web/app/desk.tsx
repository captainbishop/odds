"use client";

import {
  Bookmark, BookmarkCheck, ChartNoAxesCombined, ChartPie, ChevronRight, Compass, Ellipsis, ExternalLink, House,
  Heart, Link2, MessageCircle, PenLine, Radio, Search, UserCheck, UserPlus, UserRound, Wallet,
} from "lucide-react";
import dynamic from "next/dynamic";
import { createElement, Fragment, useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent, ReactNode } from "react";
import type { Feed, Market, MarketBrief, Story, StoryText, VolumeSignal } from "../lib/types";
import { diverseBriefs, marketKey, signalLabels } from "../lib/types";
import { marketRef } from "../lib/community";
import type { Draft, MarketRef, Post } from "../lib/community";
import type { PositionDraft } from "../lib/position-intent";
import { previewContracts } from "../lib/position-intent";
import { parseCopyToken } from "../lib/copy-fill";
import type { CopyDraft } from "../lib/copy-fill";
import { CopyTicket } from "./copy-ticket";
import { FeedPositionReview } from "./feed-position-review";
import { AgentChat } from "./agent-chat";
import { CategoryBar } from "./category-bar";
import { LoadingMark } from "./loading-mark";
import { useAgentChat } from "./use-agent-chat";
import { AgentThreadReply, Composer, PostRow, Profile, ReplyComposer, SocialHeader } from "./community";
import { mentionsOdds } from "../lib/odds-agent";
import type { AgentReply } from "../lib/odds-agent";
import type { ComposeRequest, ReplyEditor } from "./community";
import { cents, clock, compact, count, relativeTime } from "./display";
import { MarketWorkspace } from "./market-workspace";
import { Portfolio } from "./portfolio";
import type { Selection } from "./market-workspace";
import { defaultMarketFilters, MarketCatalog } from "./market-catalog";
import { useMarketDirectory } from "./use-market-directory";
import { useLocal, useRemote } from "./use-odds";
import { StoryMarkets } from "./story-markets";
import { setPolyAccount, usePolyAccount } from "./use-venue-account";
import { ConnectedAccounts } from "./connected-accounts";
import { useOddsAccount } from "./use-odds-account";
import { validHandle } from "../lib/account-model";

const WalletPanel = dynamic(() => import("./wallet-panel").then((module) => module.WalletPanel), { ssr: false });

const nav = [
  { name: "Home", icon: House },
  { name: "Explore", icon: Compass },
  { name: "Markets", icon: ChartNoAxesCombined },
  { name: "Bookmarks", icon: Bookmark },
  { name: "Agent", icon: Radio },
  { name: "Portfolio", icon: ChartPie },
  { name: "Profile", icon: UserRound },
  { name: "Accounts", icon: Link2 },
] as const;

const themes = ["System", "Light", "Dark"] as const;
const categories = ["All", "World", "Politics", "Sports", "Crypto", "Entertainment", "Economics", "Business", "Culture", "Science", "Weather"];
const noFollows: string[] = [];
const noBookmarks: Story[] = [];
const noPosts: Post[] = [];
const noMarkets: Market[] = [];
type View = typeof nav[number]["name"];
type TradeSide = NonNullable<PositionDraft["side"]>;
type Location = { view: View; market: Selection | null; side?: TradeSide; contracts?: number | null; publisher?: string; story?: string; post?: string; user?: string };

function readLocation(search: string): Location {
  const params = new URLSearchParams(search);
  const requested = params.get("view");
  const view = nav.find((item) => item.name.toLowerCase() === requested)?.name ?? "Home";
  const venue = params.get("venue");
  const id = params.get("market");
  const direction = params.get("side");
  return {
    view, market: id && (venue === "Kalshi" || venue === "Polymarket") ? { venue, id } : null,
    side: direction === "long" ? "up" : direction === "short" ? "down" : undefined,
    contracts: direction === "long" || direction === "short" ? previewContracts(params.get("size")) : null,
    publisher: params.get("publisher")?.slice(0, 80) || undefined, story: params.get("story")?.slice(0, 2048),
    post: params.get("post")?.slice(0, 60), user: params.get("user")?.slice(0, 20),
  };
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

type StoryInteractions = { liked: boolean; saved: boolean; followed: boolean;
  onLike: () => void; onSave: () => void; onFollow: () => void; profile: () => void };

function PublisherAvatar({ source }: { source: string }) {
  const avatar = source.startsWith("BBC") ? "BBC" : source === "The Guardian" ? "G" :
    source === "Federal Reserve" ? "FR" : source === "The Block" ? "B" :
    source === "Decrypt" || source === "Deadline" || source === "Variety" ? source[0] : source;
  return <span className="source-avatar" data-source={source.split(" ")[0]} aria-hidden="true">{avatar}</span>;
}

function StoryActions({ source, liked, saved, followed, onLike, onSave, onFollow }: Omit<StoryInteractions, "profile"> & { source: string }) {
  return <>
    <button className="icon-button" aria-label={liked ? "Unlike headline" : "Like headline"} title={liked ? "Unlike" : "Like"} aria-pressed={liked} onClick={onLike}><Heart size={18} fill={liked ? "currentColor" : "none"}/></button>
    <button className="icon-button" aria-label={saved ? "Remove bookmark" : "Bookmark story"} title={saved ? "Remove bookmark" : "Bookmark story"} aria-pressed={saved} onClick={onSave}>{saved ? <BookmarkCheck size={18}/> : <Bookmark size={18}/>}</button>
    <button className="icon-button" aria-label={(followed ? "Unfollow " : "Follow ") + source} title={(followed ? "Unfollow " : "Follow ") + source} aria-pressed={followed} onClick={onFollow}>{followed ? <UserCheck size={18}/> : <UserPlus size={18}/>}</button>
  </>;
}

function StoryRow({ story, now, href, thread, ...interactions }: StoryInteractions & {
  story: Story; now: number; href: string; thread: () => void;
}) {
  return <article className="timeline-row">
    <PublisherAvatar source={story.source}/>
    <div className="post-body">
      <div className="post-meta">
        <button type="button" className="identity-link" onClick={interactions.profile}>{story.source}</button>
        <span aria-hidden="true">·</span>
        <time dateTime={story.publishedAt} title={clock(story.publishedAt)}>{relativeTime(story.publishedAt, now)}</time>
      </div>
      <a className="headline" href={href} onClick={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault(); thread();
      }}>{story.title}</a>
      <div className="row-actions">
        <button className="icon-button" aria-label="View headline conversation" title="View conversation" onClick={thread}><MessageCircle size={18}/></button>
        <StoryActions source={story.source} {...interactions}/>
        <span>{story.category}</span>
      </div>
    </div>
  </article>;
}

function renderStoryText(block: StoryText, key: number): ReactNode {
  if (typeof block === "string") return block;
  return createElement(block.tag, { key }, ...block.children.map(renderStoryText));
}

function StoryArticle({ story, reply, ask, ...interactions }: StoryInteractions & {
  story: Story; reply: () => void; ask: () => void;
}) {
  const [revision, retry] = useState(0);
  const article = useRemote<StoryText[]>(story.fullTextAvailable ? "/api/story?" + new URLSearchParams({ url: story.url }) : null, null, revision);
  return <article className="story-article" aria-labelledby="story-title">
    <div className="story-byline">
      <PublisherAvatar source={story.source}/>
      <div>
        <button type="button" className="identity-link" onClick={interactions.profile}>{story.source}</button>
        <p className="fine">{story.category} · <time dateTime={story.publishedAt}>{clock(story.publishedAt)}</time></p>
      </div>
    </div>
    <h2 id="story-title">{story.title}</h2>
    {article.value ? <div className="story-text">{article.value.map(renderStoryText)}</div> : <>
      {story.excerpt && <p className="story-excerpt">{story.excerpt}</p>}
      {story.fullTextAvailable && !article.error ? <LoadingMark label="Loading the article" compact/> : <div className="story-source-actions">
        <a className="story-source" href={story.url} target="_blank" rel="noreferrer">Read full story at {story.source}<ExternalLink size={15}/></a>
        {article.error && <button className="text-button" type="button" onClick={() => retry((value) => value + 1)}>Try loading in Odds again</button>}
      </div>}
    </>}
    <div className="story-actions">
      <button className="text-button" type="button" onClick={reply}><MessageCircle size={18}/> Reply</button>
      <button className="text-button" type="button" onClick={ask}><Radio size={18}/> Ask Odds</button>
      <div className="story-reactions"><StoryActions source={story.source} {...interactions}/></div>
    </div>
  </article>;
}

type MarketTarget = { market: Market; view: View; open: (market: Market) => void; signal?: VolumeSignal; brief?: MarketBrief };
type AskMarket = { askMarket?: (market: Market) => void };

function MarketLink({ market, view, open, className, children }: MarketTarget & { className: string; children: ReactNode }) {
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    open(market);
  }
  return <a className={className} href={pagePath({ view, market })} onClick={follow}>{children}</a>;
}

function MarketRow({ market, view, open, signal, brief, askMarket }: MarketTarget & AskMarket) {
  const row = <MarketLink market={market} view={view} open={open} className="market-row">
    <span>
      <small>{brief ? signalLabels[brief.kind] : market.category} · {market.venue}</small><strong>{market.title}</strong>
      {brief ? <small>{brief.observation}</small> : signal ? <small className="rush-label"><Radio size={12}/> Volume rush · {count.format(signal.ratio)}× baseline</small>
        : <small>24h · {marketVolume(market)}</small>}
    </span>
    <span className="row-price"><strong>{cents(market.price)}</strong><small>{market.outcome}</small></span>
  </MarketLink>;
  return askMarket ? <div className="discover-market">{row}
    <button type="button" className="icon-button" aria-label={"Ask Odds about " + market.title} title="Ask @Odds" onClick={() => askMarket(market)}><Radio size={16}/></button>
  </div> : row;
}

function AgentRow({ market, view, open, signal, brief, askMarket, more }: MarketTarget & AskMarket & { more: () => void }) {
  return <article className="timeline-row agent">
    <Mark size={40} />
    <div className="post-body">
      <div className="post-meta"><strong>Odds Agent</strong><span className="agent-glyph"><Radio size={15}/></span><span>· {brief ? signalLabels[brief.kind] : signal ? "Volume rush" : "Market activity"}</span></div>
      <p className="agent-copy">{brief ? brief.observation : signal ? <>
        <strong>{count.format(signal.latest)} contracts</strong> traded in the hour ending {clock(signal.end * 1000)}, {count.format(signal.ratio)}× the previous 12-hour median.
      </> : <>{market.venue} reports <strong>{marketVolume(market)}</strong> over 24 hours for this contract.</>}</p>
      <MarketLink className="post-market" market={market} view={view} open={open}>
        <span><small>{market.venue} · {market.category}</small><strong>{market.title}</strong></span>
        <span className="post-market-price">{cents(market.price)}<ChevronRight size={19}/></span>
      </MarketLink>
      {brief && <p className="fine market-brief-check">{brief.check}</p>}
      <div className="market-brief-actions">
        {askMarket && <button className="text-button market-ask" type="button" onClick={() => askMarket(market)}><Radio size={15}/> Ask @Odds</button>}
        {brief?.kind === "wallet" && <a className="outbound" href={brief.source.url} target="_blank" rel="noreferrer">View fill <ExternalLink size={13}/></a>}
        <button className="text-button" type="button" onClick={more}>More signals in Agent</button>
      </div>
    </div>
  </article>;
}

function SourceStatus({ sources, localError }: { sources: Feed["sources"]; localError: string | null }) {
  return <details className="source-status">
    <summary>Data sources</summary>
    {localError && <p>Refresh failed. Showing the last response.</p>}
    <ul>{sources.map(({ name, state }) => <li key={name}><span>{name}</span><span>{state === "current" ? "Available" : state === "delayed" ? "Delayed" : "Unavailable"}</span></li>)}</ul>
  </details>;
}

export function Desk({ initialQuery = "" }: { initialQuery?: string }) {
  const [location, setLocation] = useState<Location>(() => readLocation(initialQuery));
  const [openedStory, setOpenedStory] = useState<Story | null>(null);
  const [tab, setTab] = useState<"For you" | "Following">("For you");
  const [topic, setTopic] = useState("All");
  const [query, setQuery] = useState("");
  const [marketFilters, setMarketFilters] = useState(defaultMarketFilters);
  const [newsRevision, retryNews] = useState(0);
  const [marketRevision, retryMarkets] = useState(0);
  const [theme, setTheme] = useLocal("odds.appearance", "System");
  const [guestFollowing, setFollowing] = useLocal("odds.following", noFollows);
  const [bookmarks, setBookmarks] = useLocal("odds.bookmarks", noBookmarks);
  const [likes, setLikes] = useLocal("odds.likes", noFollows);
  const [guestPosts, setPosts] = useLocal("odds.posts", noPosts);
  const account = useOddsAccount();
  const [accountNote, setAccountNote] = useState("");
  const [answers, setAnswers] = useState<Record<string, AgentReply>>({});
  const previousProfile = useRef<string | undefined>(undefined);
  const profileId = account.profile?.id;
  useEffect(() => {
    if (previousProfile.current && previousProfile.current !== profileId) {
      setPolyAccount(null);
      setAnswers({});
    }
    previousProfile.current = profileId;
  }, [profileId]);
  const following = account.profile ? account.following : guestFollowing;
  const posts = account.profile ? account.posts.map((post) => ({ ...post, agent: answers[post.id] })) : guestPosts;
  const [composer, compose] = useState<ComposeRequest | null>(null);
  const replyEditor = useRef<ReplyEditor>(null);
  const [walletOpen, setWalletOpen] = useState(false);
  const [positionDraft, setPositionDraft] = useState<PositionDraft | null>(null);
  const [copyDraft, setCopyDraft] = useState<CopyDraft | null>(null);
  const [polyWallet, setPolyWallet] = useLocal("odds.portfolio.polymarket", "");
  const polyAccount = usePolyAccount();
  const privateChat = useAgentChat(polyAccount?.address ?? polyWallet);
  useEffect(() => {
    if (!window.location.hash.startsWith("#fill=")) return;
    const fill = parseCopyToken(window.location.hash);
    if (fill) {
      setCopyDraft({ token: fill.token });
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  }, []);
  const [watching, setWatching] = useLocal("odds.watching", noMarkets);
  const [asking, setAsking] = useState<string[]>([]);
  const headlines = useRemote<Feed>("/api/feed?section=headlines", 45_000, newsRevision);
  const marketFeed = useRemote<Feed>("/api/feed?section=markets", 45_000, marketRevision);
  const watchedKalshi = watching.filter(({ venue }) => venue === "Kalshi").map(({ id }) => id);
  const signalUrl = "/api/signals" + (watchedKalshi.length ? "?" + new URLSearchParams(watchedKalshi.map((id) => ["watch", id])).toString() : "");
  const signals = useRemote<VolumeSignal[]>(marketFeed.value ? signalUrl : null, 60_000, marketRevision);
  const origin = useRef<{ location: Location; scroll: number } | null>(null);
  const socialOrigin = useRef<{ location: Location; scroll: number } | null>(null);
  const { view, market, publisher, story: storyId, post: postId, user } = location;
  const publicProfile = useRemote<{ handle: string; posts: Post[] }>(
    view === "Profile" && user && validHandle(user) ? "/api/account?handle=" + encodeURIComponent(user) : null, null);
  const briefs = useRemote<{ items: MarketBrief[] }>(view === "Home" || view === "Explore" ? "/api/briefs" : null, 60_000, marketRevision);
  const directory = useMarketDirectory(view === "Markets", marketFilters.venue);

  useEffect(() => {
    function sync() { setLocation(readLocation(window.location.search)); }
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

  function open(selection: Selection, side?: TradeSide) {
    if (!market) origin.current = { location, scroll: window.scrollY };
    navigate({ view, publisher, side, market: { venue: selection.venue, id: selection.id } }, Boolean(market));
  }
  function goBack() {
    const restore = origin.current;
    origin.current = null;
    navigate(restore?.location ?? { view, publisher, market: null }, true);
    if (restore) requestAnimationFrame(() => window.scrollTo(0, restore.scroll));
  }
  function changeView(next: View) {
    if (next !== view) { setQuery(""); setTopic("All"); }
    origin.current = null;
    socialOrigin.current = null;
    navigate({ view: next, market: null });
  }
  function openProfile(source: string) {
    socialOrigin.current = { location, scroll: window.scrollY };
    navigate({ view: "Profile", market: null, publisher: source === "You" ? undefined : source });
  }
  function openStory(story: Story) {
    if (storyId === story.url) return;
    setOpenedStory(story);
    socialOrigin.current = { location, scroll: window.scrollY };
    navigate({ view, market: null, publisher, story: story.url });
  }
  function openPost(post: Post) {
    if (postId === post.id) return;
    socialOrigin.current = { location, scroll: window.scrollY };
    navigate({ view, market: null, publisher, post: post.id });
  }
  function backSocial() {
    const previous = socialOrigin.current;
    socialOrigin.current = null;
    navigate(previous?.location ?? { view: view === "Profile" && !discussion ? "Home" : view, market: null, publisher }, true);
    if (previous) requestAnimationFrame(() => window.scrollTo(0, previous.scroll));
  }
  function toggleLike(id: string) {
    setLikes((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
  }
  function toggleFollow(source: string) {
    if (account.profile) {
      setAccountNote("");
      void account.update({ action: "follow", source, following: !following.includes(source) })
        .catch((error) => setAccountNote(error.message));
      return;
    }
    setFollowing((items) => items.includes(source) ? items.filter((item) => item !== source) : [...items, source]);
  }
  function askMarket(item: MarketRef) {
    compose({ type: "Post", market: marketRef(item), prompt: "@Odds " });
  }
  function moreSignals() {
    privateChat.start({}, "What’s happening in prediction markets?");
    changeView("Agent");
  }
  function toggleWatch(item: Market) {
    setWatching((items) => items.some((entry) => marketKey(entry) === marketKey(item))
      ? items.filter((entry) => marketKey(entry) !== marketKey(item)) : [item, ...items].slice(0, 10));
  }
  async function ask(post: Post) {
    setAsking((items) => [...items, post.id]);
    try {
      const source = posts.find(({ id }) => id === post.replyTo);
      const response = await fetch("/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: post.body, market: post.market, story: post.story?.url, headline: post.story?.title,
          routeTrade: true, sharedFill: Boolean(parseCopyToken(post.body) ?? parseCopyToken(source?.body ?? "")) }),
      });
      if (!response.ok) return;
      const agent: AgentReply = await response.json();
      if (account.profile) setAnswers((items) => ({ ...items, [post.id]: agent }));
      else setPosts((items) => items.map((item) => item.id === post.id ? { ...item, agent } : item));
    } catch {
      // The post remains available for a retry after a connection failure.
    } finally {
      setAsking((items) => items.filter((id) => id !== post.id));
    }
  }
  async function publish(draft: Draft) {
    const post = { ...draft, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    if (account.profile) await account.update({ action: "publish", id: post.id, draft });
    else setPosts((items) => [post, ...items]);
    if (mentionsOdds(post.body)) void ask(post);
    if (!draft.story && !draft.replyTo && (view !== "Home" || market)) {
      navigate({ view: "Home", market: null });
      setTab("For you");
    }
  }
  function search(value: string) {
    navigate({ view: "Explore", market: null });
    setQuery(value);
    setTopic("All");
  }

  const observedAt = Math.max(marketFeed.received ?? 0, signals.received ?? 0);
  const currentSignals = new Map((signals.error ? [] : signals.value ?? [])
    .filter(({ end }) => observedAt - end * 1000 < 7_200_000)
    .map((signal) => [signal.id, signal]));
  const allMarkets = leadMarkets(marketFeed.value?.markets ?? []);
  const listed = leadMarkets(directory.loaded.flatMap((page) => page.markets));
  const eventKey = (item: Market) => item.venue + ":" + item.eventId;
  const listedByEvent = new Map(listed.map((item) => [eventKey(item), item]));
  const catalogMarkets = new Map<string, Market>();
  for (const item of [...allMarkets.slice(0, 8), ...listed, ...allMarkets.slice(8)]) {
    const key = eventKey(item);
    if (!catalogMarkets.has(key)) catalogMarkets.set(key, listedByEvent.get(key) ?? item);
  }
  const catalogCards = Object.assign({}, marketFeed.value?.marketCards, ...directory.loaded.map((page) => page.cards));
  const discoveries = [...allMarkets].sort((a, b) =>
    (currentSignals.get(b.id)?.ratio ?? 0) - (currentSignals.get(a.id)?.ratio ?? 0));
  const briefItems = briefs.error ? [] : briefs.value?.items ?? [];
  const railBriefs = diverseBriefs(briefItems).slice(0, 5);
  const normalized = query.toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(normalized);
  const shownMarkets = allMarkets.filter((item) => (topic === "All" || topic === item.category) && matches(item.title + " " + item.venue + " " + item.id));
  const allStories = headlines.value?.stories ?? [];
  const sources = [...(marketFeed.value?.sources ?? []), ...(headlines.value?.sources ?? [])];
  const threadStory = storyId ? allStories.find(({ url }) => url === storyId) ?? (openedStory?.url === storyId ? openedStory :
    bookmarks.find(({ url }) => url === storyId) ?? posts.find(({ story }) => story?.url === storyId)?.story) : undefined;
  const threadPost = postId ? posts.find(({ id }) => id === postId) : undefined;
  const replyContext = threadStory ? { story: threadStory } : threadPost
    ? { replyTo: threadPost.id, story: threadPost.story, market: threadPost.market } : null;
  const discussion = Boolean(storyId || postId);
  const showingChat = view === "Agent" && !discussion;
  const showingCatalog = view === "Markets" && !market && !discussion;
  const threadReplies = discussion ? posts.filter((post) => storyId ? post.story?.url === storyId && !post.replyTo : post.replyTo === postId) : [];
  const ownPosts = posts.filter((post) => !post.replyTo && !post.story);
  const shownStories = view === "Bookmarks" ? bookmarks
    : view === "Home" && tab === "Following" ? allStories.filter((story) => following.includes(story.source))
    : allStories.filter((story) => (topic === "All" || topic === story.category) && matches(story.title + " " + story.source));
  const leadBrief = briefItems[0];
  const lead = view === "Home" && tab === "For you" ? leadBrief?.market ?? discoveries[0] : null;
  const homeNews = view === "Home" && tab === "For you" ? shownStories.slice(0, 30) : shownStories.slice(0, 60);
  const storyInteractions = (story: Story): StoryInteractions => ({
    liked: likes.includes(story.url), saved: bookmarks.some(({ url }) => url === story.url), followed: following.includes(story.source),
    profile: () => openProfile(story.source), onLike: () => toggleLike(story.url), onFollow: () => toggleFollow(story.source),
    onSave: () => setBookmarks((items) => items.some(({ url }) => url === story.url) ? items.filter(({ url }) => url !== story.url) : [story, ...items]),
  });
  const row = (story: Story) => <StoryRow key={story.url} story={story} now={headlines.received ?? Date.parse(story.publishedAt)}
    {...storyInteractions(story)} href={pagePath({ view, market: null, publisher, story: story.url })} thread={() => openStory(story)}/>;
  const postRow = (post: Post) => {
    const copied = parseCopyToken(post.body);
    const action = post.agent?.tradeIntent;
    const parentFill = action?.kind === "copy" && parseCopyToken(posts.find(({ id }) => id === post.replyTo)?.body ?? "");
    return <PostRow key={post.id} post={post} author={account.profile?.handle} now={headlines.received ?? Date.parse(post.createdAt)}
    liked={likes.includes(post.id)} toggleLike={() => toggleLike(post.id)} openMarket={open}
    thread={post.id === postId ? () => replyEditor.current?.focus() : () => openPost(post)}
    askOdds={post.id === postId ? () => replyEditor.current?.focus(true) : undefined}>
    {action?.kind === "copy" ? <button type="button" className="text-button" onClick={() => setCopyDraft({
      token: copied?.token ?? (parentFill || null)?.token ?? "", budget: action.budget, drift: action.drift,
    })}>Review verified fill</button> : copied && <button type="button" className="text-button"
      onClick={() => setCopyDraft({ token: copied.token })}>Review shared fill</button>}
    {action?.kind === "draft" && post.market && <button type="button" className="text-button" onClick={() => {
      if (post.market) setPositionDraft({ market: post.market, side: action.side, contracts: action.contracts });
    }}>Review position</button>}
    {mentionsOdds(post.body) && <AgentThreadReply post={post} asking={asking.includes(post.id)} retry={() => { void ask(post); }}/>}
    </PostRow>;
  };

  const themeButton = <button className="icon-button mobile-theme" aria-label="Cycle appearance" title={"Appearance: " + theme}
    onClick={() => setTheme(themes[(themes.indexOf(theme as typeof themes[number]) + 1) % themes.length])}><Ellipsis size={22}/></button>;

  return <div className={"shell" + (market ? " terminal-shell" : showingCatalog ? " catalog-shell" : "")}>
    <a className="skip-link" href="#main">Skip to content</a>
    <aside className="sidebar">
      <div className="side-inner">
        <button className="brand" onClick={() => changeView("Home")} aria-label="Odds Home"><Mark/><span>Odds</span></button>
        <nav aria-label="Primary">
          {nav.map(({ name, icon: Icon }) => <button key={name} className={"nav-button" + (name === "Portfolio" ? " nav-portfolio" : "")}
            aria-current={view === name ? "page" : undefined} onClick={() => changeView(name)}><Icon size={26} strokeWidth={view === name ? 2.5 : 1.8}/><span>{name}</span></button>)}
          <button type="button" className="nav-button" onClick={() => setWalletOpen(true)}><Wallet size={26} strokeWidth={1.8}/><span>Wallet</span></button>
        </nav>
        <button type="button" className="primary-button sidebar-compose" onClick={() => compose({ type: "Post" })}><PenLine size={18}/><span>Post</span></button>
        <details className="appearance">
          <summary title="Appearance" aria-label="Appearance"><Ellipsis size={24}/><span>Appearance</span></summary>
          <div className="appearance-options" aria-label="Theme">
            {themes.map((option) => <button key={option} aria-pressed={theme === option} onClick={() => setTheme(option)}>{option}</button>)}
          </div>
        </details>
      </div>
    </aside>

    {market ? <MarketWorkspace key={[market.venue, market.id, location.side, location.contracts].join(":")} selection={market}
      initialSide={location.side} initialContracts={location.contracts} goBack={goBack} onCompose={compose}
      backLabel={view === "Markets" ? "Back to markets" : view === "Portfolio" ? "Back to portfolio" : undefined}
      watching={watching.some((item) => marketKey(item) === marketKey(market))} onWatch={toggleWatch}/> : <>
    <main id="main" className={showingCatalog ? "market-catalog" : showingChat ? "center private-agent" : "center"}>
      {accountNote && <p className="notice" role="status">{accountNote}</p>}
      {discussion ? <>
        <SocialHeader title={storyId ? "Story" : "Post"} back={backSocial}>{themeButton}</SocialHeader>
        {threadStory ? <StoryArticle story={threadStory} {...storyInteractions(threadStory)} reply={() => replyEditor.current?.focus()}
          ask={() => replyEditor.current?.focus(true)}/>
          : threadPost ? postRow(threadPost) : storyId && headlines.loading ? <LoadingMark label="Opening the story"/>
          : <p role="status" className="empty">{storyId ? "This headline is no longer available here." : "This post is unavailable in this browser."}</p>}
        {replyContext && <ReplyComposer key={storyId ?? postId} context={replyContext} editor={replyEditor} submit={publish}/>}
        {threadReplies.map(postRow)}
        {threadStory && <StoryMarkets key={threadStory.url} story={threadStory} wallet={polyAccount?.address ?? polyWallet}
          openPosition={(matched) => setPositionDraft({ market: marketRef(matched), side: null, contracts: null })}
          askPositions={() => { privateChat.start({ story: threadStory }, "What does this change for my positions?"); changeView("Agent"); }}/>}
      </> : view === "Accounts" ? <ConnectedAccounts account={account} wallet={polyWallet} setWallet={setPolyWallet} back={() => changeView("Home")}
        openPortfolio={() => changeView("Portfolio")} openTestWallet={() => setWalletOpen(true)}/>
      : view === "Profile" && user ? <>
        <SocialHeader title={publicProfile.value ? "@" + publicProfile.value.handle : "Profile"} back={backSocial}/>
        {!validHandle(user) || publicProfile.error ? <p className="empty">Profile unavailable.</p>
          : publicProfile.loading ? <LoadingMark label="Opening profile"/>
          : publicProfile.value?.posts.length ? publicProfile.value.posts.map((post) => <article className="timeline-row community-post" key={post.id}>
            <span className="source-avatar personal-avatar" aria-hidden="true">{user[0].toUpperCase()}</span>
            <div className="post-body"><div className="post-meta"><strong>@{user}</strong><time dateTime={post.createdAt}>{clock(post.createdAt)}</time></div>
              <p className="post-text">{post.body}</p>
              {post.attachment && <button className="text-button" type="button" onClick={() => open(post.attachment!.market)}>
                {post.attachment.market.title} · {post.attachment.probability !== undefined ? post.attachment.probability + "%" : post.attachment.side}
              </button>}
            </div>
          </article>) : <p className="empty">No posts yet.</p>}
      </> : view === "Profile" ? <>
        <SocialHeader title={publisher ?? "Profile"} back={backSocial}/>
        <Profile source={publisher ?? "You"} handle={account.profile?.handle} followed={Boolean(publisher && following.includes(publisher))}
          toggleFollow={() => { if (publisher) toggleFollow(publisher); }} following={following} open={openProfile}
          openPortfolio={() => changeView("Portfolio")} openAccounts={() => changeView("Accounts")}>
          {publisher ? allStories.filter((story) => story.source === publisher).map(row) : posts.map(postRow)}
          {publisher ? !allStories.some((story) => story.source === publisher) && (headlines.loading
            ? <LoadingMark label="Loading publisher posts"/> : <p className="empty">No current posts from this publisher.</p>)
            : posts.length === 0 && <p className="empty">Your posts, forecasts and shared bets will appear here.</p>}
        </Profile>
      </> : view === "Portfolio" ? <Portfolio wallet={polyWallet} openAccounts={() => changeView("Accounts")} back={() => changeView("Profile")} onOpen={open}
        href={(selection) => pagePath({ view, market: selection })} ask={askMarket}>
        {themeButton}
      </Portfolio> : showingChat ? <AgentChat chat={privateChat} markets={allMarkets} reviewPosition={setPositionDraft} reviewCopy={setCopyDraft}/> : showingCatalog ? <>
        {directory.error && <p className="notice" role="status">{directory.error} <button className="text-button" onClick={directory.retry}>Retry</button></p>}
        <MarketCatalog markets={[...catalogMarkets.values()]} cards={catalogCards} watching={watching} signals={currentSignals}
          filters={marketFilters} onFilter={setMarketFilters} onWatch={toggleWatch} onOpen={open}
          href={(item) => pagePath({ view, market: item })} onReview={open}
          loading={!marketFilters.watching && (directory.loading || marketFeed.loading) && !catalogMarkets.size}>
          {themeButton}
        </MarketCatalog>
        {!marketFilters.watching && <div className="catalog-pagination">
          {directory.pageError && <p role="status">{directory.pageError}</p>}
          {directory.hasMore && <button type="button" className="text-button" disabled={directory.loadingMore} onClick={directory.loadMore}>
            {directory.loadingMore ? "Loading markets…" : "Load more markets"}
          </button>}
          {catalogMarkets.size > 0 && <p aria-live="polite">{count.format(catalogMarkets.size)} events loaded</p>}
        </div>}
        {directory.venues.length > 0 && <SourceStatus sources={directory.venues} localError={null}/>}
      </> : <>
        <header className="top-bar">
          <div className="top-heading"><h1>{view}</h1>{themeButton}</div>
          {view === "Home" && <div className="tabs" aria-label="Home timeline">
            {(["For you", "Following"] as const).map((item) => <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}><span>{item}</span></button>)}
          </div>}
        </header>
        {view === "Home" && tab === "For you" && <>
          <div className="inline-compose">
            <span className="source-avatar personal-avatar" aria-hidden="true">Y</span>
            <button type="button" className="compose-trigger" onClick={() => compose({ type: "Post" })}>What are you seeing?</button>
            <button type="button" className="primary-button" onClick={() => compose({ type: "Post" })}>Post</button>
          </div>
          {ownPosts.slice(0, 8).map(postRow)}
        </>}
        {view === "Explore" && <div className="inset-search"><SearchForm initial={query} submit={search}/></div>}
        {view === "Explore" && <CategoryBar categories={categories} featured={categories.slice(0, 6)} wideOnly={["World", "Politics"]}
          selected={topic} select={setTopic} label="Categories" moreLabel="More topics" className="topics explore-topics"/>}
        {view !== "Bookmarks" && headlines.error && <p className="notice" role="status">Headlines couldn’t refresh. <button className="text-button" onClick={() => retryNews((value) => value + 1)}>Retry</button></p>}
        {view === "Explore" && (query || topic !== "All") && shownMarkets.length > 0 && <>
          <h2 className="feed-label">Markets</h2>
          {shownMarkets.slice(0, 4).map((item) => <MarketRow key={marketKey(item)} market={item} view={view} open={open} signal={currentSignals.get(item.id)}/>)}
        </>}
        {view === "Explore" && <h2 className="feed-label">{query ? "Headlines" : "Latest headlines"}</h2>}
        {view !== "Bookmarks" && headlines.loading && <LoadingMark label="Loading headlines"/>}
        {homeNews.map((story, index) => <Fragment key={story.url}>{index === 1 && lead && <AgentRow market={lead} view={view} open={open} signal={currentSignals.get(lead.id)} brief={leadBrief} askMarket={askMarket} more={moreSignals}/>} {row(story)}</Fragment>)}
        {homeNews.length < 2 && !headlines.loading && lead && <AgentRow market={lead} view={view} open={open} signal={currentSignals.get(lead.id)} brief={leadBrief} askMarket={askMarket} more={moreSignals}/>}
        {homeNews.length === 0 && (view === "Bookmarks" || (!headlines.loading && !headlines.error)) &&
          <p className="empty">{view === "Bookmarks" ? "Bookmark a headline to find it here." : view === "Home" && tab === "Following" ? "Follow a publisher from a headline to build this timeline." : "No headlines found."}</p>}
      </>}
    </main>

    {!showingChat && !showingCatalog && <aside className="rail" aria-label="Discover">
      <div className="rail-inner">
        <SearchForm submit={search}/>
        <section className="happening" aria-labelledby="happening">
          <h2 id="happening">What’s happening</h2>
          {railBriefs.map((brief) => <MarketRow key={brief.id} market={brief.market} view={view} open={open} brief={brief} askMarket={view === "Home" ? askMarket : undefined}/>)}
          {!railBriefs.length && discoveries.slice(0, 5).map((item) => <MarketRow key={marketKey(item)} market={item} view={view} open={open} signal={currentSignals.get(item.id)} askMarket={view === "Home" ? askMarket : undefined}/>)}
          {!railBriefs.length && allMarkets.length === 0 && (marketFeed.loading ? !headlines.loading && <LoadingMark label="Loading market activity" compact/>
            : <p className="empty compact-empty">Markets unavailable. {marketFeed.error && <button type="button" className="text-button" onClick={() => retryMarkets((value) => value + 1)}>Retry</button>}</p>)}
          {allMarkets.length > 0 && <button className="show-market" onClick={() => changeView("Markets")}>Show more markets</button>}
        </section>
        {sources.length > 0 && <SourceStatus sources={sources} localError={(headlines.value && headlines.error) || (marketFeed.value && marketFeed.error)}/>}
      </div>
    </aside>}
    </>}
    {composer && <Composer key={composer.market?.id ?? "new"}
      request={composer} author={account.profile?.handle} markets={allMarkets} close={() => compose(null)} submit={publish} reviewPosition={setPositionDraft} reviewCopy={setCopyDraft}/>}
    {copyDraft && <CopyTicket key={copyDraft.token} draft={copyDraft} onClose={() => setCopyDraft(null)}
      onPortfolio={() => { setCopyDraft(null); changeView("Portfolio"); }}/>}
    {positionDraft && <FeedPositionReview draft={positionDraft} close={() => setPositionDraft(null)}
      watching={watching.some((market) => marketKey(market) === marketKey(positionDraft.market))} toggleWatch={toggleWatch}/>}
    {walletOpen && <WalletPanel close={() => setWalletOpen(false)}/>}
  </div>;
}

function pagePath({ view, market, side, contracts, publisher, story, post, user }: Location) {
  const params = new URLSearchParams({ view: view.toLowerCase() });
  if (market) {
    params.set("venue", market.venue);
    params.set("market", market.id);
    if (side) params.set("side", side === "up" ? "long" : "short");
    if (side && contracts) params.set("size", String(contracts));
  }
  if (publisher) params.set("publisher", publisher);
  if (story) params.set("story", story);
  if (post) params.set("post", post);
  if (user) params.set("user", user);
  return "/?" + params.toString();
}
