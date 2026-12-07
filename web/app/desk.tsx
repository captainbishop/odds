"use client";

import {
  ArrowUp, Bell, Bookmark, BookmarkCheck, ChartNoAxesCombined, ChartPie, ChevronRight, Compass, ExternalLink, House,
  Heart, Link2, MessageCircle, Moon, MoonStar, PenLine, Radio, Search, UserCheck, UserPlus, UserRound, Wallet, X,
} from "lucide-react";
import dynamic from "next/dynamic";
import { createElement, Fragment, useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent, ReactNode } from "react";
import type { Feed, Market, MarketBrief, Story, StoryText, VolumeSignal } from "../lib/types";
import { diverseBriefs, marketEventKey, marketKey, signalLabels } from "../lib/types";
import { rankTrendingMarkets } from "../lib/market-discovery";
import { trendingHeadlines } from "../lib/market-headlines";
import { marketRef, readProfileActivity, readProfileConnectionList } from "../lib/community";
import { feedSnapshot, reconcileFeed, timelineTime } from "../lib/timeline";
import type { FeedSnapshot } from "../lib/timeline";
import type { Draft, Engagement, MarketRef, NotificationInbox, Post, ProfileActivity, ProfileConnectionList, SocialInteraction,
  SocialNotification, TraderProfile, TradeShare } from "../lib/community";
import type { AgentPositionDraft, PositionDraft } from "../lib/position-intent";
import type { PositionLeverage } from "../lib/position-protocol";
import { previewContracts } from "../lib/position-intent";
import { parseCopyToken } from "../lib/copy-fill";
import type { CopyDraft } from "../lib/copy-fill";
import { CopyTicket } from "./copy-ticket";
import { AgentChat } from "./agent-chat";
import { AgentOrderReview } from "./agent-order-review";
import { CategoryBar } from "./category-bar";
import { LoadingMark } from "./loading-mark";
import { useAgentChat } from "./use-agent-chat";
import { AgentThreadReply, Avatar, Composer, PostRow, ProfileAvatarLink, PublisherProfile, ReplyComposer, SocialHeader } from "./community";
import { SocialInbox, TraderActivity, TraderConnections } from "./trader-social";
import { mentionsOdds } from "../lib/odds-agent";
import type { AgentReply } from "../lib/odds-agent";
import { agentClientTimeout } from "../lib/agent-timing";
import { isScenarioMarket } from "../lib/scenario";
import type { ComposeRequest, ReplyEditor } from "./community";
import { cents, clock, compact, count, relativeTime } from "./display";
import { MarketWorkspace } from "./market-workspace";
import { Portfolio } from "./portfolio";
import type { Selection } from "./market-workspace";
import { defaultMarketFilters, MarketCatalog } from "./market-catalog";
import { HeadlineTicker } from "./market-news";
import { useMarketDirectory } from "./use-market-directory";
import { useLocal, useRemote } from "./use-odds";
import { StoryMarkets } from "./story-markets";
import { setPolyAccount, usePolyAccount } from "./use-venue-account";
import { ConnectedAccounts } from "./connected-accounts";
import { AccountDialog } from "./account-dialog";
import { PublisherAvatar } from "./publisher-avatar";
import { Photo, PublisherVideo } from "./social-photo";
import { accountRequest, useOddsAccount } from "./use-odds-account";
import { OddsWalletProvider } from "./use-odds-wallet";
import { handleSearchPrefix, validHandle } from "../lib/account-model";
import type { AccountState } from "../lib/account-model";
import type { PostMedia } from "../lib/social-media";
import { isAddress } from "@solana/kit";

const WalletPanel = dynamic(() => import("./wallet-panel").then((module) => module.WalletPanel), { ssr: false });

const nav = {
  Home: House,
  Explore: Compass,
  Notifications: Bell,
  Markets: ChartNoAxesCombined,
  Bookmarks: Bookmark,
  Agent: Radio,
  Portfolio: ChartPie,
  Profile: UserRound,
  Accounts: Link2,
};
type View = keyof typeof nav;
const desktopNav = Object.keys(nav) as View[];
const mobileNav = ["Home", "Markets", "Notifications", "Agent"] as const;
const accountNav = ["Profile", "Explore", "Bookmarks", "Portfolio", "Accounts"] as const;

const themes = ["System", "Light", "Dark"] as const;
const homeTabs = ["For you", "Following", "Traders", "News"] as const;
const categories = ["All", "World", "Politics", "Sports", "Crypto", "Entertainment", "Economics", "Business", "Culture", "Science", "Technology", "Weather"];
const noBookmarks: Story[] = [];
const noPosts: Post[] = [];
const noMarkets: Market[] = [];
const noSavedPosts: string[] = [];
type TradeSide = NonNullable<PositionDraft["side"]>;
type Location = { view: View; market: Selection | null; side?: TradeSide; contracts?: number | null; trade?: boolean;
  agentDraft?: { draft: AgentPositionDraft; profile: string; revision: string };
  publisher?: string; story?: string; post?: string; user?: string; activity?: ProfileActivity; connections?: ProfileConnectionList };
type SocialFeed = { posts: Post[]; viewer: string | null; asOf?: number; copySource?: { post: string; token: string } };
type UpdatedInteraction = { viewer: string; received: number; value: SocialInteraction };

function readLocation(search: string): Location {
  const params = new URLSearchParams(search);
  const requested = params.get("view");
  const view = desktopNav.find((name) => name.toLowerCase() === requested) ?? "Home";
  const venue = params.get("venue");
  const id = params.get("market");
  const direction = params.get("side");
  return {
    view, market: id && (venue === "Kalshi" || venue === "Polymarket") ? { venue, id } : null,
    side: direction === "long" ? "up" : direction === "short" ? "down" : undefined,
    contracts: direction === "long" || direction === "short" ? previewContracts(params.get("size")) : null,
    trade: params.get("trade") === "1",
    publisher: params.get("publisher")?.slice(0, 80) || undefined, story: params.get("story")?.slice(0, 2048),
    post: params.get("post")?.slice(0, 60), user: params.get("user")?.slice(0, 20),
    activity: readProfileActivity(params.get("activity")),
    connections: view === "Profile" ? readProfileConnectionList(params.get("connections")) : undefined,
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

function SearchForm({ submit, value: controlled, change }: { submit: (value: string) => void; value?: string; change?: (value: string) => void }) {
  const [draft, setDraft] = useState("");
  const value = controlled ?? draft;
  const update = change ?? setDraft;
  const search = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); submit(value.trim()); };
  return <form className="search" role="search" onSubmit={search}>
    <Search size={19} aria-hidden="true"/>
    <input aria-label="Search Odds" name="query" autoComplete="off" spellCheck={false} type="search"
      placeholder={change ? "Search people, markets, headlines" : "Search Odds"} value={value}
      onChange={(event) => update(event.target.value)}/>
  </form>;
}

type StoryInteractions = { liked: boolean; likes: number; replies: number; saved: boolean; followed: boolean;
  onLike: () => void; onSave: () => void; onFollow: () => void; profile: () => void };

function StoryActions({ source, liked, likes, saved, followed, onLike, onSave, onFollow }: Omit<StoryInteractions, "profile" | "replies"> & { source: string }) {
  return <>
    <button className="icon-button social-count" aria-label={`${liked ? "Unlike headline" : "Like headline"}${likes ? ` · ${likes} ${likes === 1 ? "like" : "likes"}` : ""}`}
      title={liked ? "Unlike" : "Like"} aria-pressed={liked} onClick={onLike}><Heart size={18} fill={liked ? "currentColor" : "none"}/>{likes > 0 && <span>{likes}</span>}</button>
    <button className="icon-button" aria-label={saved ? "Remove bookmark" : "Bookmark story"} title={saved ? "Remove bookmark" : "Bookmark story"} aria-pressed={saved} onClick={onSave}>{saved ? <BookmarkCheck size={18}/> : <Bookmark size={18}/>}</button>
    <button className="icon-button" aria-label={(followed ? "Unfollow " : "Follow ") + source} title={(followed ? "Unfollow " : "Follow ") + source} aria-pressed={followed} onClick={onFollow}>{followed ? <UserCheck size={18}/> : <UserPlus size={18}/>}</button>
  </>;
}

function StoryRow({ story, now, href, thread, ...interactions }: StoryInteractions & {
  story: Story; now: number; href: string; thread: () => void;
}) {
  return <article className="timeline-row">
    <PublisherAvatar source={story.source} open={interactions.profile}/>
    <div className="post-body">
      <div className="post-meta">
        <button type="button" className="identity-link" onClick={interactions.profile}>{story.source}</button>
        <span aria-hidden="true">·</span>
        <time dateTime={story.publishedAt} title={clock(story.publishedAt)}>{relativeTime(story.publishedAt, now)}</time>
      </div>
      <a className="headline" href={href} onClick={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault(); thread();
      }}>{story.title}
        {!story.video && story.imageUrl && <Photo src={story.imageUrl} alt="" className="story-photo"/>}
      </a>
      {story.video && <PublisherVideo key={story.url} video={story.video} title={story.title} poster={story.imageUrl} article={story.url}/>}
      <div className="row-actions">
        <button className="icon-button social-count" aria-label={interactions.replies ? `View headline conversation · ${interactions.replies} ${interactions.replies === 1 ? "reply" : "replies"}` : "View headline conversation"}
          title="View conversation" onClick={thread}><MessageCircle size={18}/>{interactions.replies > 0 && <span>{interactions.replies}</span>}</button>
        <StoryActions source={story.source} {...interactions}/>
        <span>{story.category}</span>
      </div>
    </div>
  </article>;
}

function renderStoryText(block: StoryText, key: number): ReactNode {
  if (typeof block === "string") return block;
  const children = block.children.map(renderStoryText);
  if (block.tag === "a") return <a key={key} href={block.href} target="_blank" rel="noreferrer">{children}</a>;
  return createElement(block.tag, { key }, ...children);
}

function StoryArticle({ story, reply, ask, ...interactions }: StoryInteractions & {
  story: Story; reply: () => void; ask: () => void;
}) {
  const [revision, retry] = useState(0);
  const article = useRemote<StoryText[]>(story.fullTextAvailable ? "/api/story?" + new URLSearchParams({ url: story.url }) : null, null, revision);
  return <article className="story-article" aria-labelledby="story-title">
    <div className="story-byline">
      <PublisherAvatar source={story.source} open={interactions.profile}/>
      <div>
        <button type="button" className="identity-link" onClick={interactions.profile}>{story.source}</button>
        <p className="fine">{story.category} · <time dateTime={story.publishedAt}>{clock(story.publishedAt)}</time></p>
      </div>
    </div>
    <h2 id="story-title">{story.title}</h2>
    {story.video ? <PublisherVideo key={story.url} video={story.video} title={story.title} poster={story.imageUrl} article={story.url}/>
      : story.imageUrl && <Photo src={story.imageUrl} alt="" className="story-photo story-hero-photo"/>}
    {article.value ? <div className="story-text">{article.value.map(renderStoryText)}</div> : <>
      {story.excerpt && <p className="story-excerpt">{story.excerpt}</p>}
      {story.fullTextAvailable && !article.error ? <LoadingMark label="Loading the article" compact/> : <div className="story-source-actions">
        <a className="story-source" href={story.url} target="_blank" rel="noreferrer">Read full story at {story.source}<ExternalLink size={15}/></a>
        {article.error && <button className="text-button" type="button" onClick={() => retry((value) => value + 1)}>Try loading in Odds again</button>}
      </div>}
    </>}
    <div className="story-actions">
      <button className="text-button" type="button" onClick={reply}><MessageCircle size={18}/> Reply{interactions.replies > 0 && <span>{interactions.replies}</span>}</button>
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

export function Desk({ initialQuery, initialAccount, initialAuthOpen = false, privyAppId }: {
  initialQuery: string; initialAccount: AccountState; initialAuthOpen?: boolean; privyAppId?: string;
}) {
  const [location, setLocation] = useState<Location>(() => readLocation(initialQuery));
  const [openedStory, setOpenedStory] = useState<Story | null>(null);
  const [tab, setTab] = useState<typeof homeTabs[number]>("For you");
  const [topic, setTopic] = useState("All");
  const [query, setQuery] = useState("");
  const [debouncedHandle, setDebouncedHandle] = useState<string | null>(null);
  const [marketFilters, setMarketFilters] = useState(defaultMarketFilters);
  const [newsRevision, retryNews] = useState(0);
  const [marketRevision, retryMarkets] = useState(0);
  const [theme, setTheme] = useLocal<typeof themes[number]>("odds.appearance", "System");
  const [bookmarks, setBookmarks] = useLocal("odds.bookmarks", noBookmarks);
  const [savedPosts, setSavedPosts] = useLocal("odds.bookmarked-posts", noSavedPosts);
  const account = useOddsAccount(initialAccount);
  const [authOpen, setAuthOpen] = useState(initialAuthOpen || Boolean(initialAccount.onboarding));
  const [accountNote, setAccountNote] = useState("");
  const [socialRevision, refreshSocial] = useState(0);
  const [socialUpdates, setSocialUpdates] = useState<UpdatedInteraction[]>([]);
  const pendingLikes = useRef(new Set<string>());
  const [visiblePosts, setVisiblePosts] = useState<FeedSnapshot<Post> | null>(null);
  const [visibleNews, setVisibleNews] = useState<FeedSnapshot<Story> | null>(null);
  const previousProfile = useRef<string | undefined>(undefined);
  const profileId = account.profile?.id;
  useEffect(() => {
    if (previousProfile.current && previousProfile.current !== profileId) {
      setPolyAccount(null);
    }
    if (previousProfile.current !== profileId) refreshSocial((value) => value + 1);
    previousProfile.current = profileId;
  }, [profileId]);
  const following = account.following;
  const ownPosts = account.posts;
  const [composer, setComposer] = useState<ComposeRequest | null>(null);
  const replyEditor = useRef<ReplyEditor>(null);
  const replyTarget = useRef<{ id: string; mention: boolean } | null>(null);
  const profileDrawer = useRef<HTMLDialogElement>(null);
  const drawerTitle = useRef<HTMLHeadingElement>(null);
  const [walletOpen, setWalletOpen] = useState(false);
  const [copyDraft, setCopyDraft] = useState<CopyDraft | null>(null);
  const [agentOrder, setAgentOrder] = useState<{ draft: AgentPositionDraft; profile: string } | null>(null);
  const [polyWallet, setPolyWallet] = useLocal("odds.portfolio.polymarket", "");
  const polyAccount = usePolyAccount();
  const chatQuery = new URLSearchParams(initialQuery);
  const communityContext = chatQuery.get("community");
  const exchangeContext = chatQuery.get("exchange");
  const privateChat = useAgentChat(polyAccount?.address ?? polyWallet, account.profile?.id,
    communityContext && isAddress(communityContext) ? communityContext : undefined,
    exchangeContext && isAddress(exchangeContext) ? exchangeContext : undefined);
  const agentDialog = useRef<HTMLDialogElement>(null);
  const [showTradeChat, setShowTradeChat] = useState(false);
  useEffect(() => {
    if (showTradeChat) {
      agentDialog.current?.showModal();
      agentDialog.current?.querySelector("textarea")?.focus({ preventScroll: true });
    }
  }, [showTradeChat]);
  useEffect(() => {
    if (!window.location.hash.startsWith("#fill=")) return;
    const fill = parseCopyToken(window.location.hash);
    if (fill) {
      if (!profileId) { setAuthOpen(true); return; }
      setCopyDraft({ token: fill.token });
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  }, [profileId]);
  const [watching, setWatching] = useLocal("odds.watching", noMarkets);
  const [asking, setAsking] = useState<string[]>([]);
  const pendingAsks = useRef(new Set<string>());
  const [askResults, setAskResults] = useState<Record<string, { reply?: AgentReply; error?: string; received: number }>>({});
  const [deletedPosts, setDeletedPosts] = useState<ReadonlySet<string>>(new Set());
  const headlines = useRemote<Feed>("/api/feed?section=headlines", 15_000, newsRevision, true);
  const marketFeed = useRemote<Feed>("/api/feed?section=markets", 30_000, marketRevision, true);
  const watchedKalshi = watching.filter(({ venue }) => venue === "Kalshi").map(({ id }) => id);
  const signalUrl = "/api/signals" + (watchedKalshi.length ? "?" + new URLSearchParams(watchedKalshi.map((id) => ["watch", id])).toString() : "");
  const signals = useRemote<VolumeSignal[]>(marketFeed.value ? signalUrl : null, 60_000, marketRevision);
  const origin = useRef<{ location: Location; scroll: number } | null>(null);
  const socialOrigins = useRef(new Map<string, { location: Location; scroll: number }>());
  const { view, market, publisher, story: storyId, post: postId, user, connections } = location;
  const activity = location.activity ?? "posts";
  const profileHandle = view === "Profile" && !publisher ? user ?? account.profile?.handle : undefined;
  const [profileSummary, setProfileSummary] = useState<(Omit<TraderProfile, "posts"> & { viewer: string | null }) | null>(null);
  const [inboxRevision, refreshInbox] = useState(0);
  const [readThrough, setReadThrough] = useState<{ viewer: string; id: number } | null>(null);
  const handlePrefix = view === "Explore" && !market && !storyId && !postId ? handleSearchPrefix(query) : null;
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedHandle(handlePrefix), 250);
    return () => window.clearTimeout(timer);
  }, [handlePrefix]);
  const people = useRemote<{ handles: string[]; traders?: Pick<TraderProfile, "handle" | "avatarId">[] }>(handlePrefix && handlePrefix === debouncedHandle
    ? "/api/account?" + new URLSearchParams({ profileSearch: handlePrefix }) : null, null);
  const peopleFound = people.value?.traders ?? people.value?.handles.map((handle) => ({ handle, avatarId: undefined })) ?? [];
  const peopleOnly = view === "Explore" && query.trimStart().startsWith("@");
  const timeline = useRemote<SocialFeed>("/api/account?timeline=1", 12_000, socialRevision, true);
  const discussionFeed = useRemote<SocialFeed>(postId || storyId
    ? "/api/account?" + new URLSearchParams({ timeline: "1", ...(postId ? { thread: postId } : { story: storyId! }) }) : null, 20_000, socialRevision);
  useEffect(() => {
    const removed = discussionFeed.value?.posts.filter(({ deleted }) => deleted).map(({ id }) => id) ?? [];
    if (removed.length) setDeletedPosts((ids) => removed.some((id) => !ids.has(id)) ? new Set([...ids, ...removed]) : ids);
  }, [discussionFeed.value]);
  const publicProfile = useRemote<TraderProfile & { viewer: string | null }>(
    profileHandle && validHandle(profileHandle) && !connections && !postId && !storyId && !market
      ? "/api/account?" + new URLSearchParams({ handle: profileHandle, profileActivity: activity }) : null, 20_000, socialRevision);
  const currentProfile = publicProfile.value?.viewer === (profileId ?? null) ? publicProfile.value : null;
  useEffect(() => {
    if (!currentProfile) return;
    const { handle, avatarId, followers, following, viewer } = currentProfile;
    setProfileSummary({ handle, avatarId, followers, following, viewer });
  }, [currentProfile]);
  const shownProfile = currentProfile ?? (profileSummary?.handle === profileHandle && profileSummary?.viewer === (profileId ?? null)
    ? profileSummary : null);
  const inboxFeed = useRemote<NotificationInbox>(profileId ? "/api/account?notifications=1" : null,
    view === "Notifications" ? 12_000 : 25_000, inboxRevision + socialRevision);
  const receivedInbox = inboxFeed.value?.viewer === profileId ? inboxFeed.value : null;
  const readThroughId = readThrough?.viewer === profileId ? readThrough?.id ?? 0 : 0;
  const inbox = receivedInbox && readThroughId > 0 ? {
    ...receivedInbox,
    items: receivedInbox.items.map((item) => item.id <= readThroughId && !item.read ? { ...item, read: true } : item),
    unread: (receivedInbox.items.at(-1)?.id ?? Infinity) <= readThroughId
      ? receivedInbox.items.filter((item) => item.id > readThroughId && !item.read).length : receivedInbox.unread,
  } : receivedInbox;
  const unread = inbox?.unread ?? 0;
  const news = reconcileFeed(visibleNews, headlines.value?.stories ?? [], ({ url }) => url);
  const storyQuery = new URLSearchParams({ storyStats: "1" });
  const overviewStories = view === "Bookmarks" ? bookmarks : publisher ? (headlines.value?.stories ?? []).filter(({ source }) => source === publisher)
    : view === "Home" ? news.visible : headlines.value?.stories ?? [];
  for (const url of [...new Set([...(storyId ? [storyId] : []), ...overviewStories.slice(0, 60).map(({ url }) => url)])]) {
    const entry = new URLSearchParams({ story: url }).toString();
    if (url.length <= 2048 && (storyQuery.toString().length + entry.length < 6500 || !storyQuery.has("story"))) storyQuery.append("story", url);
  }
  const storyStats = useRemote<{ stories: Engagement[]; viewer: string | null }>(
    account.ready && storyQuery.has("story") ? "/api/account?" + storyQuery : null, 30_000, socialRevision);
  const briefs = useRemote<{ items: MarketBrief[] }>(view === "Home" || view === "Explore" ? "/api/briefs" : null, 60_000, marketRevision);
  const directory = useMarketDirectory(view === "Markets", marketFilters.venue, true);

  useEffect(() => {
    function sync() { setLocation(readLocation(window.location.search)); }
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme.toLowerCase();
  }, [theme]);
  useEffect(() => {
    const { value, received } = timeline;
    if (value && received) setVisiblePosts((snapshot) => snapshot ?? feedSnapshot(value.posts, value.asOf ?? received));
  }, [timeline.value, timeline.received]);
  useEffect(() => {
    const { value, received } = headlines;
    if (value && received) setVisibleNews((snapshot) => snapshot ?? feedSnapshot(value.stories, value.asOf ?? received));
  }, [headlines.value, headlines.received]);
  useEffect(() => {
    const target = replyTarget.current;
    if (target && target.id === postId && replyEditor.current) {
      replyEditor.current.focus(target.mention);
      replyTarget.current = null;
    }
  }, [postId, discussionFeed.value, ownPosts]);

  function requireAccount() {
    if (account.profile) return true;
    setAuthOpen(true);
    return false;
  }
  function closeAuth() {
    setAuthOpen(false);
    const url = new URL(window.location.href);
    if (url.searchParams.has("signin")) {
      url.searchParams.delete("signin");
      window.history.replaceState(window.history.state, "", url);
    }
  }
  function compose(request: ComposeRequest | null) {
    if (!request || requireAccount()) setComposer(request);
  }
  function reviewCopy(draft: CopyDraft) {
    if (requireAccount()) setCopyDraft(draft);
  }
  function openWallet() {
    if (requireAccount()) setWalletOpen(true);
  }

  function navigate(next: Location, replace = false) {
    if (next.post !== replyTarget.current?.id) replyTarget.current = null;
    const path = pagePath(next);
    if (path !== window.location.pathname + window.location.search) {
      window.history[replace ? "replaceState" : "pushState"](null, "", path);
    }
    setLocation(next);
    window.scrollTo(0, 0);
  }

  function open(selection: Selection, side?: TradeSide, contracts?: number | null, trade = false, agentDraft?: Location["agentDraft"]) {
    if (!market) origin.current = { location, scroll: window.scrollY };
    navigate({ view, publisher, side, contracts, trade, agentDraft, market: { venue: selection.venue, id: selection.id } }, Boolean(market));
  }
  function reviewPosition(draft: PositionDraft) {
    if (!requireAccount()) return;
    setShowTradeChat(false);
    open(draft.market, draft.side ?? undefined, draft.contracts, true);
  }
  function reviewAgentOrder(draft: AgentPositionDraft) {
    if (account.profile && draft.side && (draft.contracts || draft.budget)) {
      agentDialog.current?.close();
      setAgentOrder({ draft, profile: account.profile.id });
    }
  }

  function openAgentTicket(draft: AgentPositionDraft) {
    if (!account.profile) return;
    setShowTradeChat(false);
    open(draft.market, undefined, undefined, true,
      { draft, profile: account.profile.id, revision: crypto.randomUUID() });
  }
  function goBack() {
    const restore = origin.current;
    origin.current = null;
    navigate(restore?.location ?? { view, publisher, market: null }, true);
    if (restore) requestAnimationFrame(() => window.scrollTo(0, restore.scroll));
  }
  function changeView(next: View) {
    profileDrawer.current?.close();
    if (["Portfolio", "Accounts", "Bookmarks", "Agent", "Profile", "Notifications"].includes(next) && !requireAccount()) return;
    if (next === "Home") {
      setVisiblePosts(null);
      setVisibleNews(null);
      refreshSocial((value) => value + 1);
      retryNews((value) => value + 1);
      retryMarkets((value) => value + 1);
    }
    if (next !== view) { setQuery(""); setTopic("All"); }
    origin.current = null;
    socialOrigins.current.clear();
    navigate({ view: next, market: null });
  }
  function openSocial(next: Location) {
    const path = socialPath(next);
    if (path === socialPath(location)) return;
    socialOrigins.current.set(path, { location, scroll: window.scrollY });
    navigate(next);
  }
  function openProfile(source: string) {
    openSocial(source.startsWith("@")
      ? { view: "Profile", market: null, user: source.slice(1) }
      : { view: "Profile", market: null, publisher: source === "You" ? undefined : source });
  }
  function openOwnProfile() {
    if (account.profile) openProfile("@" + account.profile.handle);
  }
  function openStory(story: Story) {
    if (storyId === story.url) return;
    setOpenedStory(story);
    openSocial({ view, market: null, publisher, story: story.url });
  }
  function postLocation(id: string): Location {
    return { view, market: null, publisher, user, activity: location.activity, post: id };
  }
  function openPost(post: Post, mention = false, focusReply = true) {
    if (mention && !requireAccount()) return;
    if (postId === post.id) { if (focusReply) replyEditor.current?.focus(mention); return; }
    if (focusReply) replyTarget.current = { id: post.id, mention };
    openSocial(postLocation(post.id));
  }
  function backSocial() {
    const path = socialPath(location);
    const previous = socialOrigins.current.get(path);
    socialOrigins.current.delete(path);
    const parentStory = threadPost?.story?.url ?? threadPost?.deletedFromStory;
    const fallback = connections && !discussion ? { ...location, connections: undefined }
      : threadPost?.replyTo ? postLocation(threadPost.replyTo) : parentStory
      ? { view, market: null, publisher, story: parentStory }
      : { view: view === "Profile" && !discussion ? "Home" as const : view, market: null, publisher, user, activity: location.activity };
    navigate(previous?.location ?? fallback, true);
    if (previous) requestAnimationFrame(() => window.scrollTo(0, previous.scroll));
  }
  function updateSocial(result?: AccountState) {
    if (result?.interaction && result.profile) {
      const update = { viewer: result.profile.id, received: Date.now(), value: result.interaction };
      setSocialUpdates((items) => [update, ...items.filter(({ viewer, value }) =>
        viewer === update.viewer && (value.key !== update.value.key || value.kind !== update.value.kind))].slice(0, 120));
    }
    refreshSocial((value) => value + 1);
  }
  function setLike(kind: "post" | "story", key: string, wanted: boolean) {
    if (!requireAccount() || pendingLikes.current.has(key)) return;
    pendingLikes.current.add(key);
    setAccountNote("");
    void account.update(kind === "post" ? { action: "like", id: key, wanted } : { action: "like-story", story: key, wanted })
      .then(updateSocial).catch((error) => setAccountNote(error.message)).finally(() => pendingLikes.current.delete(key));
  }
  function toggleFollow(source: string) {
    if (!requireAccount()) return;
    setAccountNote("");
    void account.update({ action: "follow", source, following: !following.includes(source) })
      .then(() => refreshSocial((value) => value + 1)).catch((error) => setAccountNote(error.message));
  }
  function markNotifications(marker: { id: number } | { through: number }) {
    const pending = profileId && "through" in marker ? { viewer: profileId, id: marker.through } : null;
    if (pending) setReadThrough((prior) => prior?.viewer === pending.viewer && prior.id >= pending.id ? prior : pending);
    void account.update({ action: "read-notifications", ...marker }).then(() => refreshInbox((value) => value + 1))
      .catch((error) => {
        if (pending) setReadThrough((current) => current === pending ? null : current);
        setAccountNote(error.message);
      });
  }
  function openNotification(item: SocialNotification, actorOnly = false) {
    if (!item.read) markNotifications({ id: item.id });
    if (item.post && !actorOnly) openSocial({ view: "Notifications", market: null, post: item.post });
    else openProfile("@" + item.actor);
  }
  function askMarket(item: MarketRef, side?: PositionDraft["side"], contracts?: number | null, marginBudget?: string, entryLimit?: number, leverage?: PositionLeverage) {
    if (!requireAccount()) return;
    const trade = side === undefined ? undefined : { side, contracts: contracts ?? null, marginBudget, entryLimit, leverage };
    const matchingChat = privateChat.history.find(({ context, turns }) => turns.length > 0 && !context.story &&
      context.market?.venue === item.venue && context.market.id === item.id &&
      context.trade?.side === trade?.side && context.trade?.contracts === trade?.contracts &&
      context.trade?.marginBudget === trade?.marginBudget && context.trade?.entryLimit === trade?.entryLimit &&
      context.trade?.leverage === trade?.leverage);
    if (matchingChat) privateChat.open(matchingChat.id);
    else privateChat.start({ market: marketRef(item), trade });
    setShowTradeChat(true);
  }
  function postTrade(trade: TradeShare) {
    compose({ type: "Post", market: trade.market, trade });
  }
  function moreSignals() {
    if (!requireAccount()) return;
    privateChat.start({}, "What’s happening in prediction markets?");
    changeView("Agent");
  }
  function toggleWatch(item: Market) {
    if (!requireAccount()) return;
    setWatching((items) => items.some((entry) => marketKey(entry) === marketKey(item))
      ? items.filter((entry) => marketKey(entry) !== marketKey(item)) : [item, ...items].slice(0, 10));
  }
  async function ask(post: Post) {
    if (!requireAccount() || pendingAsks.current.has(post.id)) return;
    pendingAsks.current.add(post.id);
    setAsking((items) => [...items, post.id]);
    try {
      const result = await accountRequest<{ reply?: AgentReply; posts?: Post[] }>(
        { action: "ask", id: post.id, expectedProfile: profileId }, AbortSignal.timeout(agentClientTimeout + 5_000));
      const reply = result.reply ?? result.posts?.find(({ id }) => id === post.id)?.agent;
      setAskResults((items) => ({ ...items, [post.id]: { reply, received: Date.now() } }));
      refreshSocial((value) => value + 1);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "Odds couldn’t answer this post. Try again.";
      setAskResults((items) => ({ ...items, [post.id]: { ...items[post.id], error, received: Date.now() } }));
    } finally {
      pendingAsks.current.delete(post.id);
      setAsking((items) => items.filter((id) => id !== post.id));
    }
  }
  async function deletePost(post: Post) {
    const noun = post.replyTo || post.story ? "reply" : "post";
    if (!window.confirm("Delete this " + noun + "?")) return;
    setAccountNote("");
    try {
      const result = await account.update({ action: "delete-post", id: post.id });
      setDeletedPosts((ids) => new Set([...ids, post.id]));
      setSavedPosts((ids) => ids.filter((id) => id !== post.id));
      updateSocial(result);
      if (postId === post.id) backSocial();
    } catch (cause) {
      setAccountNote(cause instanceof Error ? cause.message : "Couldn’t delete this " + noun + ".");
    }
  }
  async function publish(draft: Draft, media?: PostMedia, id = crypto.randomUUID()) {
    if (!requireAccount()) throw new Error("Sign in to continue.");
    const post = { ...draft, id, createdAt: new Date().toISOString() };
    const state = await account.update({ action: "publish", id: post.id, draft, ...media });
    const saved = state.posts.find(({ id }) => id === post.id);
    if (saved && !saved.replyTo && !saved.story) {
      setVisiblePosts((snapshot) => ({
        items: [saved, ...(snapshot?.items ?? timeline.value?.posts ?? []).filter(({ id }) => id !== saved.id)],
        asOf: snapshot?.asOf ?? timeline.value?.asOf ?? timeline.received ?? Date.now(),
      }));
    }
    updateSocial(state);
    if (mentionsOdds(post.body)) void ask(post);
    if (!draft.story && !draft.replyTo && (view !== "Home" || market)) {
      navigate({ view: "Home", market: null });
      setTab("For you");
    }
  }
  async function saveAvatar(image: string | null) {
    if (!requireAccount()) throw new Error("Sign in to change your profile photo.");
    updateSocial(await account.update({ action: "profile-photo", image }));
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
  const marketCandidates = allMarkets.length ? allMarkets : directory.loaded[0]?.markets ?? [];
  const discoveries = rankTrendingMarkets(marketCandidates.filter(({ closeAt }) => !closeAt || Date.parse(closeAt) > observedAt), currentSignals);
  const trending = discoveries.filter(({ volume24h }) => volume24h > 0).slice(0, 8);
  const listedByEvent = new Map(listed.map((item) => [marketEventKey(item), item]));
  const catalogMarkets = new Map<string, Market>();
  for (const item of [...trending, ...listed, ...allMarkets]) {
    const key = item.category === "Combos" ? marketKey(item) : marketEventKey(item);
    if (!catalogMarkets.has(key)) catalogMarkets.set(key, listedByEvent.get(key) ?? item);
  }
  const catalogCards: NonNullable<Feed["marketCards"]> = Object.assign({}, marketFeed.value?.marketCards, ...directory.loaded.map((page) => page.cards));
  const selectedEvent = market && (catalogCards[marketKey(market)] ??
    Object.values(catalogCards).find((card) => card.options.some((option) => marketKey(option.market) === marketKey(market))));
  const briefItems = briefs.error ? [] : briefs.value?.items ?? [];
  const railBriefs = diverseBriefs(briefItems).slice(0, 5);
  const normalized = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(normalized);
  const shownMarkets = allMarkets.filter((item) => (topic === "All" || topic === item.category) && matches(item.title + " " + item.venue + " " + item.id));
  const allStories = headlines.value?.stories ?? [];
  const confirmedPosts = (timeline.value?.posts ?? noPosts).filter(({ id }) => !deletedPosts.has(id));
  const knownPostIds = new Set(confirmedPosts.map(({ id }) => id));
  const latestPosts = [...confirmedPosts, ...ownPosts.filter(post => !post.replyTo && !post.story &&
    timelineTime(post) >= (timeline.value?.asOf ?? timeline.received ?? Infinity) && !knownPostIds.has(post.id))];
  const social = reconcileFeed(visiblePosts, latestPosts, ({ id }) => id);
  const postUpdates = new Map(socialUpdates.filter(({ viewer, value }) => viewer === profileId && value.kind === "post")
    .map((update) => [update.value.key, update]));
  const postsById = new Map(ownPosts.map((post) => [post.id, post]));
  const postReceived = new Map<string, number>();
  for (const source of [timeline, publicProfile, discussionFeed].sort((a, b) => (a.received ?? 0) - (b.received ?? 0))) {
    for (const post of source.value?.posts ?? []) {
      if (!post.deleted && (deletedPosts.has(post.id) || postsById.get(post.id)?.deleted)) continue;
      postsById.set(post.id, { ...post, liked: Boolean(profileId && source.value?.viewer === profileId && post.liked) });
      postReceived.set(post.id, source.received ?? 0);
    }
  }
  for (const [id, { received, value }] of postUpdates) {
    const post = postsById.get(id);
    if (post && received >= (postReceived.get(id) ?? 0)) {
      postsById.set(id, { ...post, likes: value.likes, liked: value.liked, replies: value.replies });
    }
  }
  const storiesByUrl = new Map((storyStats.value?.stories ?? [])
    .map(({ liked, ...stats }) => [stats.key, { ...stats, liked: Boolean(profileId && storyStats.value?.viewer === profileId && liked) }]));
  for (const { viewer, received, value } of socialUpdates) {
    if (viewer === profileId && value.kind === "story" && (!storiesByUrl.has(value.key) || received >= (storyStats.received ?? 0))) {
      storiesByUrl.set(value.key, value);
    }
  }
  const timelinePosts = social.visible.map(post => postsById.get(post.id) ?? post).sort((a, b) => timelineTime(b) - timelineTime(a));
  const stableStories = news.visible;
  const incomingPosts = social.incoming.filter(({ author }) =>
    (tab === "For you" || tab === "Traders" || tab === "Following" && following.includes("@" + author)));
  const incomingStories = news.incoming.filter(({ source }) =>
    (tab === "For you" || tab === "News" || tab === "Following" && following.includes(source)));
  const incomingCount = incomingPosts.length + incomingStories.length;
  const incomingAuthors = new Map(incomingPosts.flatMap(({ author, authorAvatarId }) => author ? [[author, authorAvatarId] as const] : []));
  const incomingPublishers = [...new Set(incomingStories.map(({ source }) => source))].slice(0, Math.max(0, 3 - incomingAuthors.size));
  function revealFeed() {
    if (incomingPosts.length) setVisiblePosts(feedSnapshot([...social.visible, ...social.incoming], timeline.value?.asOf ?? timeline.received ?? Date.now()));
    if (incomingStories.length) setVisibleNews(feedSnapshot([...news.visible, ...news.incoming], headlines.value?.asOf ?? headlines.received ?? Date.now()));
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  const sources = [...(marketFeed.value?.sources ?? []), ...(headlines.value?.sources ?? [])];
  const threadStory = storyId ? allStories.find(({ url }) => url === storyId) ?? (openedStory?.url === storyId ? openedStory :
    stableStories.find(({ url }) => url === storyId) ?? bookmarks.find(({ url }) => url === storyId) ??
    [...postsById.values()].find(({ story }) => story?.url === storyId)?.story) : undefined;
  const threadPost = postId ? postsById.get(postId) : undefined;
  const replyContext = threadStory ? { story: threadStory } : threadPost && !threadPost.deleted
    ? { replyTo: threadPost.id, story: threadPost.story, market: threadPost.market } : null;
  const discussion = Boolean(storyId || postId);
  const showingChat = view === "Agent" && !discussion;
  const showingCatalog = view === "Markets" && !market && !discussion;
  const discussionIds = new Set(discussionFeed.value?.posts.map(({ id }) => id));
  const discussionAsOf = discussionFeed.value?.asOf ?? discussionFeed.received ?? 0;
  const threadReplies = discussion ? [...postsById.values()].filter((post) => (storyId
    ? (post.story?.url ?? post.deletedFromStory) === storyId && !post.replyTo : post.replyTo === postId) &&
    (!discussionFeed.value || discussionIds.has(post.id) || post.author === account.profile?.handle && timelineTime(post) >= discussionAsOf))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : [];
  const visibleTimeline = tab === "News" ? [] : tab === "Following"
    ? timelinePosts.filter(({ author }) => following.includes("@" + author)) : timelinePosts;
  const traderAvatars = new Map<string, string | undefined>();
  for (const { author, authorAvatarId } of timelinePosts) {
    if (!author || author === account.profile?.handle || traderAvatars.has(author)) continue;
    traderAvatars.set(author, authorAvatarId);
    if (traderAvatars.size === 6) break;
  }
  const shownStories = view === "Bookmarks" ? bookmarks
    : view === "Home" ? tab === "Traders" ? [] : stableStories.filter((story) => tab !== "Following" || following.includes(story.source))
    : allStories.filter((story) => (topic === "All" || topic === story.category) && matches(story.title + " " + story.source));
  const leadBrief = briefItems.find(({ kind }) => kind !== "new") ?? briefItems[0];
  const newListing = briefItems.find(({ kind, market }) => kind === "new"
    && marketEventKey(market) !== (leadBrief ? marketEventKey(leadBrief.market) : null));
  const lead = view === "Home" && tab === "For you" ? leadBrief?.market ?? discoveries[0] : null;
  const homeNews = view === "Home" && tab === "For you" ? shownStories.slice(0, 30) : shownStories.slice(0, 60);
  const forYou = view === "Home" && tab === "For you";
  const homeItems = forYou ? [...visibleTimeline, ...shownStories].sort((a, b) => timelineTime(b) - timelineTime(a)).slice(0, 38) : [];
  const showHeadlines = !peopleOnly && (view !== "Explore" || peopleFound.length === 0 || homeNews.length > 0);
  const headlineTopic = showingCatalog ? marketFilters.category : topic;
  const highlights = (showingCatalog && !marketFilters.watching && !marketFilters.query.trim() || view === "Explore" && !normalized && !discussion)
    ? trendingHeadlines(allStories.filter((story) => headlineTopic === "All" || headlineTopic === story.category), headlines.received ?? 0) : [];
  const headlineRotation = highlights.length > 0 && <div className="discovery-headline-slot">
    <HeadlineTicker stories={highlights} received={headlines.received} label="Trending headlines" visible openStory={openStory}/>
  </div>;
  const storyInteractions = (story: Story): StoryInteractions => {
    const key = URL.parse(story.url)?.href ?? story.url;
    const { liked = false, likes = 0, replies = 0 } = storiesByUrl.get(key) ?? {};
    return { liked, likes, replies, saved: bookmarks.some(({ url }) => url === story.url), followed: following.includes(story.source),
      profile: () => openProfile(story.source), onLike: () => setLike("story", key, !liked), onFollow: () => toggleFollow(story.source),
      onSave: () => { if (requireAccount()) setBookmarks((items) => items.some(({ url }) => url === story.url) ? items.filter(({ url }) => url !== story.url) : [story, ...items]); },
    };
  };
  const row = (story: Story) => <StoryRow key={story.url} story={story} now={headlines.received ?? Date.parse(story.publishedAt)}
    {...storyInteractions(story)} href={pagePath({ view, market: null, publisher, story: story.url })} thread={() => openStory(story)}/>;
  const postRow = (entry: Post) => {
    const savedPost = postsById.get(entry.id) ?? entry;
    if (savedPost.deleted) return <article className="deleted-post" key={entry.id}>
      <p>This post was deleted.</p>
      {postId !== entry.id && <button className="text-button" type="button" onClick={() => openPost(savedPost, false, false)}>View replies</button>}
    </article>;
    if (deletedPosts.has(entry.id)) return null;
    const result = askResults[entry.id];
    const post = result?.reply && (!savedPost.agent || result.received >= (postReceived.get(entry.id) ?? 0))
      ? { ...savedPost, agent: result.reply } : savedPost;
    const copied = post.fill ?? parseCopyToken(post.body)?.token;
    const action = post.agent?.tradeIntent;
    const parent = action?.kind === "copy" ? postsById.get(post.replyTo ?? "") : undefined;
    const source = discussionFeed.value?.copySource;
    const parentFill = parent?.fill ?? parseCopyToken(parent?.body ?? "")?.token ?? (source?.post === post.id ? source.token : undefined);
    const mine = Boolean(profileId && post.author === account.profile?.handle);
    const bookmarked = savedPosts.includes(post.id);
    const useTicket = action?.kind === "draft" && Boolean(action.ticketOnly || !action.side || (!action.budget && !action.contracts) ||
      post.market && isScenarioMarket(post.market));
    const order = action?.kind === "draft" ? {
      label: useTicket ? "Open trade ticket" : "Review order",
      open: (market: MarketRef) => {
        if (!requireAccount()) return;
        const { side, contracts, budget, leverage, ticketOnly } = action;
        const draft = { market, side, contracts, budget, leverage, ticketOnly };
        if (useTicket || isScenarioMarket(market)) openAgentTicket(draft);
        else reviewAgentOrder(draft);
      },
    } : undefined;
    return <PostRow key={post.id} post={post} author={post.author} now={Math.max(headlines.received ?? 0, timeline.received ?? 0, Date.parse(post.createdAt))}
    liked={Boolean(profileId && post.liked)} toggleLike={() => setLike("post", post.id, !post.liked)} openMarket={open}
    openAuthor={post.author ? () => openProfile("@" + post.author) : undefined}
    saved={bookmarked} toggleSave={() => { if (requireAccount()) setSavedPosts((ids) => ids.includes(post.id) ? ids.filter((id) => id !== post.id) : [post.id, ...ids]); }}
    thread={() => openPost(post)} askOdds={() => openPost(post, true)}
    conversation={postId === post.id ? undefined : { href: pagePath(postLocation(post.id)), open: () => openPost(post, false, false) }}
    remove={mine ? () => { void deletePost(post); } : undefined}>
    {action?.kind === "copy" && (copied || parentFill) ? <button type="button" className="text-button" onClick={() => reviewCopy({
      token: (copied ?? parentFill)!, budget: action.budget, drift: action.drift,
    })}>Review verified fill</button> : copied && <button type="button" className="text-button"
      onClick={() => reviewCopy({ token: copied })}>Copy trade</button>}
    {mentionsOdds(post.body) && (discussion || post.agent || asking.includes(post.id) || result?.error) &&
      <AgentThreadReply post={post} asking={asking.includes(post.id)} order={order} failure={mine ? result?.error : undefined}
      retry={mine ? () => { void ask(post); } : undefined}/>}
    </PostRow>;
  };

  const nextTheme = themes[(themes.indexOf(theme) + 1) % themes.length];
  const themeControl = {
    "aria-label": `${theme} appearance. Switch to ${nextTheme}.`,
    title: `Appearance: ${theme}`,
    onClick: () => setTheme(nextTheme),
  };
  const AppearanceIcon = theme === "System" ? MoonStar : Moon;
  const appearanceFill = theme === "Dark" ? "currentColor" : "none";
  const themeButton = <button type="button" className="icon-button mobile-theme" {...themeControl}>
    <AppearanceIcon size={22} fill={appearanceFill} aria-hidden="true"/>
  </button>;
  function navButton(name: View) {
    const Icon = nav[name];
    return <button type="button" key={name} className="nav-button"
      aria-current={view === name ? "page" : undefined}
      aria-label={name === "Notifications" && unread ? `Notifications, ${unread} unread` : undefined}
      onClick={() => changeView(name)}>
      <span className="nav-icon" aria-hidden="true"><Icon size={26} strokeWidth={view === name ? 2.5 : 1.8}/>
        {name === "Notifications" && unread > 0 && <small className="notification-badge">{unread > 99 ? "99+" : unread}</small>}</span>
      <span>{name}</span>
    </button>;
  }
  const walletButton = <button type="button" className="nav-button" aria-haspopup="dialog" aria-expanded={walletOpen}
    onClick={openWallet}><Wallet size={26} strokeWidth={1.8} aria-hidden="true"/><span>Wallet</span></button>;

  const gatedView = !account.profile && !discussion &&
    (view === "Accounts" || view === "Portfolio" || view === "Agent" || view === "Bookmarks" || view === "Notifications" || view === "Profile" && !user && !publisher);
  const ticketDraft = location.agentDraft?.profile === account.profile?.id ? location.agentDraft : undefined;
  const repairWallet = account.privyWalletPending && privyAppId ? async () => {
    const { preparePrivyWallet } = await import("./privy-wallet");
    const session = await preparePrivyWallet(privyAppId);
    if (!session.wallet) throw new Error("Your Solana wallet couldn’t be set up yet. Try again.");
    await account.update({ action: "privy-wallet", ...session });
  } : undefined;
  return <OddsWalletProvider profile={profileId} linked={account.wallet} walletProvider={account.walletProvider} privyAppId={privyAppId}
    privyWalletPending={account.privyWalletPending}>
    <div className={"shell" + (market ? " terminal-shell" : showingCatalog ? " catalog-shell" : "")}>
    <a className="skip-link" href="#main">Skip to content</a>
    <aside className="sidebar">
      <div className="side-inner">
        <button className="brand" onClick={() => changeView("Home")} aria-label="Odds Home"><Mark/><span>Odds</span></button>
        <nav className="desktop-primary" aria-label="Primary">
          {desktopNav.map(navButton)}
          {walletButton}
        </nav>
        <nav className="mobile-primary" aria-label="Primary">
          {mobileNav.map(navButton)}
          {walletButton}
        </nav>
        <button type="button" className="primary-button sidebar-compose"
          onClick={() => account.profile ? compose({ type: "Post" }) : setAuthOpen(true)}>
          {account.profile ? <PenLine size={18}/> : <UserRound size={18}/>}<span>{account.profile ? "Post" : "Sign in"}</span>
        </button>
        <button type="button" className="nav-button appearance-toggle" {...themeControl}>
          <AppearanceIcon size={24} fill={appearanceFill} aria-hidden="true"/><span>{theme} appearance</span>
        </button>
      </div>
    </aside>

    {market ? <MarketWorkspace key={market.venue + ":" + (selectedEvent?.options[0]?.market.eventId ?? market.id)} selection={market}
      initialSide={location.side} initialContracts={location.contracts} agentDraft={ticketDraft} startTrading={location.trade} goBack={goBack} onCompose={compose}
      event={selectedEvent || undefined} onSelect={(item, side) => open(item, side ?? undefined)} onPostTrade={postTrade}
      openStory={openStory} onAsk={askMarket} requireAccount={requireAccount} signedIn={Boolean(account.profile)}
      backLabel={view === "Markets" ? "Back to markets" : view === "Portfolio" ? "Back to portfolio" : undefined}
      watching={watching.some((item) => marketKey(item) === marketKey(market))} onWatch={toggleWatch}/> : <>
    <main key={discussion ? "thread:" + (storyId ?? postId) : view} id="main"
      className={showingCatalog ? "market-catalog" : showingChat ? "center private-agent" : "center"}>
      {accountNote && <p className="notice" role="status">{accountNote}</p>}
      {gatedView ? <section className="empty">
        <h1>{view}</h1><p>Sign in to use your Odds account.</p>
        <button className="primary-button" type="button" onClick={() => setAuthOpen(true)}>Sign in</button>
      </section> : discussion ? <>
        <SocialHeader title={storyId ? "Story" : "Post"} back={backSocial}>{themeButton}</SocialHeader>
        {threadStory ? <StoryArticle story={threadStory} {...storyInteractions(threadStory)} reply={() => { if (requireAccount()) replyEditor.current?.focus(); }}
          ask={() => { if (requireAccount()) replyEditor.current?.focus(true); }}/>
          : threadPost ? postRow(threadPost) : (storyId ? headlines.loading || discussionFeed.loading : discussionFeed.loading) ? <LoadingMark label="Opening conversation"/>
          : <p role="status" className="empty">{storyId ? "This headline is no longer available here." : "This post is unavailable."}</p>}
        {replyContext && (account.profile ? <ReplyComposer key={storyId ?? postId} context={replyContext} editor={replyEditor}
          submit={publish} author={account.profile.handle} avatarId={account.profile.avatarId} openAuthor={openOwnProfile}/>
          : <button type="button" className="text-button" onClick={() => setAuthOpen(true)}>Sign in to reply</button>)}
        <section aria-label="Replies">
          {discussionFeed.error && <p className="notice" role="status">Replies couldn’t load. <button className="text-button" type="button"
            onClick={() => refreshSocial((value) => value + 1)}>Try again</button></p>}
          {discussionFeed.loading && Boolean(threadPost?.replies) && <LoadingMark compact label="Loading replies"/>}
          {threadReplies.map(postRow)}
        </section>
        {threadStory && <StoryMarkets key={threadStory.url} story={threadStory} wallet={account.profile ? polyAccount?.address ?? polyWallet : ""}
          openPosition={(matched) => reviewPosition({ market: marketRef(matched), side: null, contracts: null })}
          askPositions={() => { privateChat.start({ story: threadStory }, "What does this change for my positions?"); changeView("Agent"); }}/>}
      </> : view === "Accounts" ? <ConnectedAccounts account={account} wallet={polyWallet} setWallet={setPolyWallet} back={() => changeView("Home")}
        openPortfolio={() => changeView("Portfolio")} openTestWallet={openWallet}/>
      : view === "Notifications" ? <>
        <SocialHeader title="Notifications" back={() => changeView("Home")}/>
        <SocialInbox key={profileId} inbox={inbox} error={inboxFeed.error} now={inboxFeed.received ?? 0} opening={openNotification}
          openActor={item => openNotification(item, true)} markAll={through => markNotifications({ through })}
          retry={() => refreshInbox((value) => value + 1)}/>
      </> : view === "Profile" && publisher ? <>
        <SocialHeader title={publisher} back={backSocial}/>
        <PublisherProfile source={publisher} followed={following.includes(publisher)} toggleFollow={() => toggleFollow(publisher)}>
          {allStories.filter((story) => story.source === publisher).map(row)}
          {!allStories.some((story) => story.source === publisher) && (headlines.loading
            ? <LoadingMark label="Loading publisher posts"/> : <p className="empty">No current posts from this publisher.</p>)}
        </PublisherProfile>
      </> : view === "Profile" && connections && profileHandle && validHandle(profileHandle) ? <>
        <SocialHeader title={"@" + profileHandle} back={backSocial}/>
        <TraderConnections handle={profileHandle} list={connections} viewer={profileId} revision={socialRevision}
          select={list => { if (list !== connections) navigate({ ...location, connections: list }, true); }} openProfile={openProfile}/>
      </> : view === "Profile" ? <>
        <SocialHeader title={shownProfile ? "@" + shownProfile.handle : "Profile"} back={backSocial}/>
        {shownProfile ? <TraderActivity key={shownProfile.handle} profile={shownProfile.handle === account.profile?.handle
          ? { ...shownProfile, avatarId: account.profile.avatarId } : shownProfile} activity={activity} select={tab => navigate({ ...location, activity: tab })}
          own={shownProfile.handle === account.profile?.handle} followed={following.includes("@" + shownProfile.handle)}
          toggleFollow={() => toggleFollow("@" + shownProfile.handle)}
          openConnections={list => openSocial({ ...location, user: shownProfile.handle, connections: list })}
          openPortfolio={() => changeView("Portfolio")} openAccounts={() => changeView("Accounts")} saveAvatar={saveAvatar}>
          {publicProfile.error ? <p className="notice" role="status">Activity couldn’t refresh. <button type="button" className="text-button"
            onClick={() => refreshSocial((value) => value + 1)}>Try again</button></p>
            : publicProfile.loading || !currentProfile ? <LoadingMark label="Loading profile activity" compact/>
            : currentProfile.posts.length ? currentProfile.posts.map(postRow) : <p className="empty">No {activity} yet.</p>}
        </TraderActivity> : !profileHandle || !validHandle(profileHandle) || publicProfile.error ? <p className="empty">Profile unavailable.</p>
          : <LoadingMark label="Opening profile"/>}
      </> : view === "Portfolio" ? <Portfolio wallet={polyWallet} openAccounts={() => changeView("Accounts")} back={() => changeView("Profile")} onOpen={open} onPostTrade={postTrade}
        href={(selection) => pagePath({ view, market: selection })} ask={askMarket}>
        {themeButton}
      </Portfolio> : showingChat ? <AgentChat chat={privateChat} markets={allMarkets} reviewPosition={reviewAgentOrder}
        openTradeTicket={openAgentTicket} reviewCopy={setCopyDraft}/> : showingCatalog ? <>
        {directory.error && <p className="notice" role="status">{directory.error} <button className="text-button" onClick={directory.retry}>Retry</button></p>}
        <MarketCatalog markets={[...catalogMarkets.values()]} cards={catalogCards} watching={watching} signals={currentSignals}
          trending={new Set(trending.map(marketEventKey))}
          filters={marketFilters} onFilter={setMarketFilters} onWatch={toggleWatch} onOpen={open}
          href={(item) => pagePath({ view, market: item })} onReview={open}
          loading={!marketFilters.watching && (directory.loading || marketFeed.loading) && !catalogMarkets.size}
          pagination={directory} headlines={headlineRotation}>
          {themeButton}
        </MarketCatalog>
        {directory.venues.length > 0 && <SourceStatus sources={directory.venues} localError={null}/>}
      </> : <>
        <header className="top-bar">
          <div className={"top-heading" + (view === "Home" ? " home-heading" : "")}>
            {view === "Home" && <button type="button" className="avatar-button mobile-profile" aria-label="Open account menu"
              onClick={() => { profileDrawer.current?.showModal(); drawerTitle.current?.focus(); }}>
              <Avatar name={account.profile?.handle} imageId={account.profile?.avatarId}/>
            </button>}
            <h1>{view === "Home" ? <><span>Home</span><Mark size={30}/></> : view}</h1>{themeButton}
          </div>
          {view === "Home" && <div className="tabs" aria-label="Home timeline">
            {homeTabs.map((item) => <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}><span>{item}</span></button>)}
          </div>}
        </header>
        {view === "Home" && incomingCount > 0 && <div className="incoming-posts">
          <button type="button" onClick={revealFeed} aria-label={`Show ${incomingCount} new posts`}><ArrowUp size={17}/>
            <span className="incoming-avatars">
              {[...incomingAuthors].slice(0, 3).map(([name, avatarId]) => <Avatar key={name} name={name} imageId={avatarId}/>)}
              {incomingPublishers.map((source) => <PublisherAvatar key={source} source={source}/>)}
            </span>
            <span>{incomingCount} new</span></button>
        </div>}
        {view === "Home" && (tab === "For you" || tab === "Traders") && <>
          <div className="inline-compose">
            {account.profile ? <ProfileAvatarLink name={account.profile.handle} imageId={account.profile.avatarId} open={openOwnProfile}/> : <Avatar/>}
            <button type="button" className="compose-trigger" onClick={() => compose({ type: "Post" })}>What are you seeing?</button>
            <button type="button" className="primary-button" onClick={() => compose({ type: "Post" })}>Post</button>
          </div>
        </>}
        {view === "Home" && tab === "Traders" && traderAvatars.size > 0 && <section className="trader-discovery" aria-labelledby="trader-discovery">
          <h2 id="trader-discovery">Traders to follow</h2>
          <ul className="trader-discovery-grid">
            {[...traderAvatars].map(([handle, avatarId]) => {
              const name = "@" + handle;
              const followed = following.includes(name);
              return <li className="trader-discovery-card" key={handle}>
                <button type="button" className="identity-link" onClick={() => openProfile(name)}>
                  <Avatar name={handle} imageId={avatarId}/><strong>{name}</strong>
                </button>
                <button type="button" className="follow-profile" aria-label={`${followed ? "Following" : "Follow"} ${name}`} aria-pressed={followed}
                  onClick={() => toggleFollow(name)}>{followed ? "Following" : "Follow"}</button>
              </li>;
            })}
          </ul>
        </section>}
        {view === "Home" && !forYou && visibleTimeline.slice(0, 80).map(postRow)}
        {view === "Home" && tab === "Traders" && !visibleTimeline.length && !timeline.loading && !timeline.error && <p className="empty">No trader posts yet.</p>}
        {view === "Home" && tab !== "News" && timeline.error && !timeline.value
          && <p className="fine" role="status">Reconnecting to trader posts…</p>}
        {view === "Bookmarks" && savedPosts.map((id) => {
          const post = postsById.get(id);
          return post ? postRow(post) : <article className="timeline-row saved-post" key={id}><button type="button" className="text-button"
            onClick={() => navigate({ view, market: null, post: id })}>Open bookmarked post</button>
            <button type="button" className="icon-button" aria-label="Remove post bookmark" onClick={() => setSavedPosts((ids) => ids.filter((item) => item !== id))}><BookmarkCheck size={18}/></button>
          </article>;
        })}
        {view === "Explore" && <div className="inset-search"><SearchForm value={query} change={setQuery} submit={setQuery}/></div>}
        {view === "Explore" && <CategoryBar categories={categories} featured={categories.slice(0, 6)} wideOnly={["World", "Politics"]}
          selected={topic} select={setTopic} label="Categories" moreLabel="More topics" className="topics explore-topics"/>}
        {view === "Explore" && headlineRotation}
        {view === "Explore" && (peopleFound.length > 0 || peopleOnly || people.error) && <section className="trader-discovery" aria-labelledby="people-search">
          <h2 id="people-search">People</h2>
          {peopleFound.map(({ handle, avatarId }) => <div className="trader-discovery-row" key={handle}>
            <button type="button" className="identity-link" onClick={() => openProfile("@" + handle)}><Avatar name={handle} imageId={avatarId}/> @{handle}</button>
          </div>)}
          {people.error ? <p className="fine" role="status">People search is temporarily unavailable.</p>
            : peopleOnly && !handlePrefix ? <p className="fine">Enter at least two characters of a handle.</p>
            : peopleOnly && people.loading ? <p className="fine" role="status">Searching people…</p>
            : peopleOnly && peopleFound.length === 0 && <p className="fine">No matching handles.</p>}
        </section>}
        {showHeadlines && view !== "Bookmarks" && headlines.error && !headlines.value
          && <p className="fine" role="status">Reconnecting to headlines…</p>}
        {view === "Explore" && !peopleOnly && (query || topic !== "All") && shownMarkets.length > 0 && <>
          <h2 className="feed-label">Markets</h2>
          {shownMarkets.slice(0, 4).map((item) => <MarketRow key={marketKey(item)} market={item} view={view} open={open} signal={currentSignals.get(item.id)}/>)}
        </>}
        {view === "Explore" && showHeadlines && <h2 className="feed-label">{query ? "Headlines" : "Latest headlines"}</h2>}
        {showHeadlines && view !== "Bookmarks" && headlines.loading && <LoadingMark label="Loading headlines"/>}
        {forYou ? homeItems.map((item, index) => <Fragment key={"id" in item ? item.id : item.url}>
          {index === 1 && lead && <AgentRow market={lead} view={view} open={open} signal={currentSignals.get(lead.id)} brief={leadBrief} askMarket={askMarket} more={moreSignals}/>}
          {index === 4 && newListing && <AgentRow market={newListing.market} view={view} open={open} brief={newListing} askMarket={askMarket} more={moreSignals}/>}
          {"id" in item ? postRow(item) : row(item)}
        </Fragment>) : showHeadlines && homeNews.map(row)}
        {homeItems.length < 2 && !headlines.loading && lead && <AgentRow market={lead} view={view} open={open} signal={currentSignals.get(lead.id)} brief={leadBrief} askMarket={askMarket} more={moreSignals}/>}
        {forYou && homeItems.length <= 4 && !headlines.loading && newListing && <AgentRow market={newListing.market} view={view} open={open}
          brief={newListing} askMarket={askMarket} more={moreSignals}/>}
        {showHeadlines && homeNews.length === 0 && (view === "Bookmarks" ? !savedPosts.length
          : view === "Home" && (tab === "Traders" || visibleTimeline.length) ? false : !headlines.loading && !headlines.error) &&
          <p className="empty">{view === "Bookmarks" ? "Bookmark a post or headline to find it here." : view === "Home" && tab === "Following" ? "Follow traders and publishers to build this timeline." : "No headlines found."}</p>}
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
          {allMarkets.length > 0 && <button className="show-market" onClick={() => changeView("Markets")}>All markets</button>}
        </section>
        {sources.length > 0 && <SourceStatus sources={sources} localError={(headlines.value && headlines.error) || (marketFeed.value && marketFeed.error)}/>}
      </div>
    </aside>}
    </>}
    <dialog ref={profileDrawer} className="account-drawer" aria-labelledby="account-drawer-title"
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="account-drawer-body">
        <div className="account-drawer-head">
          {account.profile ? <ProfileAvatarLink name={account.profile.handle} imageId={account.profile.avatarId}
            open={() => { profileDrawer.current?.close(); openOwnProfile(); }}/> : <Avatar/>}
          <button type="button" className="icon-button" aria-label="Close account menu" onClick={() => profileDrawer.current?.close()}><X size={21}/></button></div>
        <h2 id="account-drawer-title" ref={drawerTitle} tabIndex={-1}>{account.profile?.handle ? "@" + account.profile.handle : "Your account"}</h2>
        <nav aria-label="Account menu">
          {accountNav.map((name) => {
            const Icon = nav[name];
            return <button type="button" key={name} onClick={() => changeView(name)}><Icon size={21}/> {name === "Accounts" && !account.profile ? "Sign in" : name}</button>;
          })}
          <button type="button" onClick={() => { profileDrawer.current?.close(); openWallet(); }}><Wallet size={21}/> Wallet</button>
        </nav>
        <button type="button" className="account-appearance" {...themeControl}>
          <AppearanceIcon size={21} fill={appearanceFill} aria-hidden="true"/><span>{theme} appearance</span>
        </button>
      </div>
    </dialog>
    {account.profile && composer && <Composer key={composer.market?.id ?? "new"}
      request={composer} author={account.profile?.handle} markets={allMarkets} close={() => compose(null)} submit={publish} reviewPosition={reviewPosition} reviewCopy={setCopyDraft}/>}
    {account.profile && showTradeChat && <dialog ref={agentDialog} className="trade-agent-dialog" aria-label="Ask Odds privately" onClose={() => setShowTradeChat(false)}>
      <div className="trade-agent-chat">
        <AgentChat chat={privateChat} markets={allMarkets} reviewPosition={reviewAgentOrder} openTradeTicket={openAgentTicket} compact
          dismiss={() => agentDialog.current?.close()} reviewCopy={(draft) => { agentDialog.current?.close(); setCopyDraft(draft); }}/>
      </div>
    </dialog>}
    {agentOrder && agentOrder.profile === account.profile?.id && <AgentOrderReview draft={agentOrder.draft} close={() => setAgentOrder(null)}
      onPositions={() => { setAgentOrder(null); changeView("Portfolio"); }}/>}
    {account.profile && copyDraft && <CopyTicket key={copyDraft.token} draft={copyDraft} onClose={() => setCopyDraft(null)}
      onPortfolio={() => { setCopyDraft(null); changeView("Portfolio"); }}/>}
    {account.profile && walletOpen && <WalletPanel close={() => setWalletOpen(false)} repairWallet={repairWallet}
      openAccounts={() => { setWalletOpen(false); changeView("Accounts"); }}/>}
    <AccountDialog open={authOpen && !account.profile} pending={account.onboarding} walletPending={account.privyWalletPending} onClose={closeAuth}
      onSignedIn={(value) => { account.accept(value); if (value.profile) closeAuth(); }} privyAppId={privyAppId}/>
    </div>
  </OddsWalletProvider>;
}

function pagePath({ view, market, side, contracts, trade, publisher, story, post, user, activity, connections }: Location) {
  const params = new URLSearchParams({ view: view.toLowerCase() });
  if (market) {
    params.set("venue", market.venue);
    params.set("market", market.id);
    if (side) params.set("side", side === "up" ? "long" : "short");
    if (side && contracts) params.set("size", String(contracts));
    if (trade) params.set("trade", "1");
  }
  if (publisher) params.set("publisher", publisher);
  if (story) params.set("story", story);
  if (post) params.set("post", post);
  if (user) params.set("user", user);
  if (view === "Profile" && activity && activity !== "posts") params.set("activity", activity);
  if (view === "Profile" && connections) params.set("connections", connections);
  return "/?" + params.toString();
}

const socialPath = (location: Location) => pagePath({ ...location, activity: undefined,
  connections: location.connections && "followers" });
