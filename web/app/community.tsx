"use client";

import { ArrowLeft, Bookmark, Ellipsis, ExternalLink, Heart, ImagePlus, MessageCircle, Radio, Trash2, UserRound, X } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { FormEvent, MouseEvent, ReactNode, Ref } from "react";
import { accountProfilePath } from "../lib/account-model";
import { marketRef, validateDraft } from "../lib/community";
import { wantsMarketLookup } from "../lib/market-discovery";
import { mentionsOdds } from "../lib/odds-agent";
import { parseCopyToken } from "../lib/copy-fill";
import type { CopyDraft } from "../lib/copy-fill";
import type { AgentTradeIntent } from "../lib/agent-trade-intent";
import type { AgentReply } from "../lib/odds-agent";
import { agentRoutingTimeout } from "../lib/agent-timing";
import type { PositionDraft } from "../lib/position-intent";
import type { Draft, MarketRef, Post, PostContext, PostType, TradeShare } from "../lib/community";
import type { Market, MarketDetail } from "../lib/types";
import { marketKey, signalLabels } from "../lib/types";
import { cents, clock, relativeTime } from "./display";
import { useRemote } from "./use-odds";
import { MarketPicker } from "./market-picker";
import type { MarketChoice } from "./market-picker";
import { PublisherAvatar } from "./publisher-avatar";
import { AgentThinking } from "./loading-mark";
import { MediaPicker, Photo, Video } from "./social-photo";
import { mediaUrl } from "../lib/social-media";
import type { PostMedia } from "../lib/social-media";

export type ComposeRequest = { type: PostType; prompt?: string; market?: MarketRef; trade?: TradeShare };

const types: PostType[] = ["Post", "Forecast", "Bet"];
const tagOdds = (body: string) => mentionsOdds(body) ? body : (body.trimEnd() ? body.trimEnd() + " " : "") + "@Odds ";

export function Composer({ request, author, markets, close, submit, reviewPosition, reviewCopy }: {
  request: ComposeRequest; author?: string; markets: Market[]; close: () => void;
  submit: (draft: Draft, media?: PostMedia, id?: string) => Promise<void>;
  reviewPosition: (draft: PositionDraft) => void;
  reviewCopy: (draft: CopyDraft) => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const postText = useRef<HTMLTextAreaElement>(null);
  const [type, setType] = useState(request.type);
  const [body, setBody] = useState(request.prompt ?? "");
  const [market, setMarket] = useState(request.market);
  const [probability, setProbability] = useState("");
  const [side, setSide] = useState<"up" | "down">("up");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [media, setMedia] = useState<PostMedia>();
  const [preparingMedia, setPreparingMedia] = useState(false);
  const [postingVideo, setPostingVideo] = useState(false);
  const checkLock = useRef(false);
  const videoPostId = useRef<string | null>(null);
  const choices = new Map<string, MarketChoice>(markets.map((item) => [marketKey(item), item]));
  for (const pinned of [request.market, market]) {
    if (pinned && !choices.has(marketKey(pinned))) choices.set(marketKey(pinned), pinned);
  }
  const detail = useRemote<MarketDetail>(market && type === "Forecast"
    ? "/api/market?" + new URLSearchParams({ venue: market.venue, id: market.id })
    : null, 60_000);
  const rulesVersion = detail.error ? undefined : detail.value?.rulesVersion;
  const tagged = !request.trade && type === "Post" && mentionsOdds(body);

  useEffect(() => { panel.current?.showModal(); (postText.current ?? panel.current?.querySelector("h2"))?.focus(); }, []);
  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checkLock.current || preparingMedia) return;
    if (type === "Bet") {
      if (!market) { setError("Choose a market."); return; }
      panel.current?.close();
      reviewPosition({ market: marketRef(market), side, contracts: null });
      return;
    }
    const attachment = market && type === "Forecast" ? {
      market: marketRef(market), rulesVersion,
      probability: probability === "" ? undefined : Number(probability),
    } : undefined;
    const draft: Draft = {
      type, body: body.trim(), market: market && marketRef(market), attachment, fill: request.trade?.fill,
    };
    const problem = validateDraft(draft, Boolean(media));
    if (problem) { setError(problem); return; }
    if (tagged) {
      checkLock.current = true;
      setChecking(true);
      setError(null);
      try {
        const fill = parseCopyToken(draft.body);
        const response = await fetch("/api/agent", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: draft.body, market, intentOnly: true, sharedFill: Boolean(fill) }),
          signal: AbortSignal.timeout(agentRoutingTimeout + 3_000),
        });
        const result: { error?: string; intent: AgentTradeIntent | null } = await response.json();
        if (!response.ok) { setError(result.error ?? "Odds couldn’t check this request. Try again."); return; }
        if (!panel.current?.open) return;
        if (result.intent?.kind === "copy") {
          panel.current.close();
          reviewCopy({ token: fill?.token ?? "", budget: result.intent.budget, drift: result.intent.drift });
          return;
        }
        if (result.intent?.kind === "draft") {
          if (!market) { setError("Attach the market you want to trade."); return; }
          panel.current.close();
          reviewPosition({ market: marketRef(market), side: result.intent.side, contracts: result.intent.contracts });
          return;
        }
      } catch {
        if (panel.current?.open) setError("Odds couldn’t check this request. Try again.");
        return;
      } finally { checkLock.current = false; setChecking(false); }
    }
    checkLock.current = true;
    setChecking(true); setError(null);
    const video = Boolean(media && "video" in media);
    setPostingVideo(video);
    if (video) videoPostId.current ??= crypto.randomUUID();
    try { await submit(draft, media, video ? videoPostId.current! : undefined); panel.current?.close(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t save this post."); }
    finally { checkLock.current = false; setChecking(false); setPostingVideo(false); }
  }

  return <dialog ref={panel} onClose={close} aria-labelledby="compose-title">
    <form className="compose-form" onSubmit={publish}>
      <header className="compose-head">
        <h2 id="compose-title" tabIndex={-1}>{request.trade ? "Share a trade" : type === "Bet" ? "Place a bet" : "Write a post"}</h2>
        <button type="button" className="icon-button" aria-label="Close composer" onClick={() => panel.current?.close()}><X size={20}/></button>
      </header>
      {author && type !== "Bet" && <p className="fine">Public post · @{author}</p>}
      {!request.trade && <div className="compose-types" aria-label="Post type">
        {types.map((item) => <button type="button" key={item} aria-pressed={type === item} onClick={() => { setType(item); setError(null); }}>{item}</button>)}
      </div>}
      {type !== "Bet" && <label className="compose-label">{type !== "Post" && <span>Thesis (optional)</span>}
        <textarea ref={postText} autoComplete="off" name="body" aria-label={type === "Post" ? "Post text" : undefined}
          value={body} maxLength={500} rows={3} placeholder={request.trade ? "Add a note (optional)" : type === "Post" ? "What’s happening?" : undefined}
          onChange={(event) => { setBody(event.target.value); setError(null); }}/>
      </label>}
      {type !== "Bet" && media && <div className="compose-media">
        {"image" in media ? <Photo src={media.image} alt="Attached photo preview"/>
          : <Video src={media.video} label="Attached video preview" preview/>}
        <button type="button" className="icon-button" aria-label="Remove attachment" title="Remove attachment"
          onClick={() => setMedia(undefined)} disabled={checking || preparingMedia}><X size={19}/></button>
      </div>}
      {request.trade ? <div className="post-market community-market">
        <span><small>Odds fill · {request.trade.market.venue}</small><strong>{request.trade.market.title}</strong></span>
      </div> : (market || type !== "Post" || choices.size > 0) && <MarketPicker
        label={type === "Post" ? undefined : "Market"} placeholder={type === "Post" ? "Attach a market" : undefined}
        markets={[...choices.values()]} value={market}
        onChange={(next) => { setMarket(next && marketRef(next)); setError(null); }}/>}
      {type === "Forecast" && <label className="compose-label"><span>Probability {market && "of " + market.outcome} (%)</span>
        <input name="probability" type="number" min="0" max="100" step="1" inputMode="numeric" autoComplete="off" value={probability} onChange={(event) => setProbability(event.target.value)}/>
      </label>}
      {type === "Bet" && <div className="perp-side" role="group" aria-label="Position direction">
        <button type="button" aria-pressed={side === "up"} onClick={() => setSide("up")}><strong>Long</strong></button>
        <button type="button" aria-pressed={side === "down"} onClick={() => setSide("down")}><strong>Short</strong></button>
      </div>}
      {market && type === "Forecast" && !rulesVersion && <p className="fine" role="status">{detail.error ? "Venue rules unavailable." : "Checking venue rules…"}</p>}
      {error && <p className="compose-error" role="alert">{error}</p>}
      <div className="compose-foot">
        <div className="compose-tools">
          {type !== "Bet" && <MediaPicker label={media ? "Replace media" : "Add photo or video"} className="icon-button"
            onPhoto={(image) => setMedia({ image })} onVideo={(video) => setMedia({ video })}
            onBusy={setPreparingMedia} onError={setError} disabled={checking}><ImagePlus size={20}/></MediaPicker>}
          {!request.trade && type === "Post" && <button type="button" className="text-button" aria-label="Tag @Odds" title="Tag @Odds" onClick={() => {
            const next = tagOdds(body);
            if (next.length <= 500) setBody(next);
            else setError("Leave room for @Odds.");
            postText.current?.focus();
          }}>@Odds</button>}
        </div>
        <button className="primary-button" type="submit" disabled={checking || preparingMedia}>{postingVideo ? "Posting…" : checking ? "Checking…" : tagged ? "Ask Odds"
          : request.trade ? "Post trade" : type === "Forecast" ? "Post forecast" : type === "Bet" ? "Continue to trade" : "Post"}</button>
      </div>
    </form>
  </dialog>;
}

export type ReplyEditor = { focus: (tagOdds?: boolean) => void };

export function Avatar({ name, imageId, className = "" }: { name?: string; imageId?: string; className?: string }) {
  const seed = [...(name ?? "guest")].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0);
  return <span className={`source-avatar account-avatar ${className}`} data-tone={seed % 6} aria-hidden="true">
    {name ? name.replace(/^@/, "").slice(0, 1).toUpperCase() : <UserRound size={20}/>}
    {imageId && <Photo src={mediaUrl(imageId)} alt=""/>}
  </span>;
}

export function ProfileAvatarLink({ name, imageId, open }: { name: string; imageId?: string; open: () => void }) {
  return <a className="avatar-button" href={accountProfilePath(name)} aria-label={`Open @${name} profile`} onClick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open();
  }}><Avatar name={name} imageId={imageId}/></a>;
}

export function ReplyComposer({ context, editor, submit, author, avatarId, openAuthor }: {
  context: PostContext; editor: Ref<ReplyEditor>; submit: (draft: Draft) => Promise<void>; author: string; avatarId?: string; openAuthor: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const sendLock = useRef(false);

  useImperativeHandle(editor, () => ({
    focus(mention) {
      if (mention) {
        const next = tagOdds(body);
        if (next.length <= 500) setBody(next);
        else setError("Leave room for @Odds in your reply.");
      }
      input.current?.focus();
    },
  }), [body]);

  async function reply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = body.trim();
    if (sendLock.current || !text || text.length > 500) return;
    sendLock.current = true;
    setPending(true); setError("");
    try { await submit({ ...context, type: "Post", body: text }); setBody(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t save this reply."); }
    finally { sendLock.current = false; setPending(false); }
  }

  return <form className="thread-compose" aria-label="Write a reply" onSubmit={reply}>
    <ProfileAvatarLink name={author} imageId={avatarId} open={openAuthor}/>
    <textarea ref={input} autoComplete="off" name="reply" aria-label="Your reply" rows={1} maxLength={500}
      placeholder="Post your reply" value={body} disabled={pending} onChange={(event) => { setBody(event.target.value); setError(""); }}/>
    <button type="submit" className="primary-button" disabled={pending || !body.trim()}>Reply</button>
    {error && <p className="compose-error" role="status">{error}</p>}
  </form>;
}

export function PostRow({ post, author, now, liked, toggleLike, thread, conversation, askOdds, openMarket, openAuthor, saved, toggleSave, remove, children }: {
  post: Post; author?: string; now: number; liked: boolean; toggleLike: () => void; thread: () => void;
  conversation?: { href: string; open: () => void }; askOdds?: () => void; openMarket: (market: MarketRef) => void; openAuthor?: () => void;
  saved?: boolean; toggleSave?: () => void; remove?: () => void; children?: ReactNode;
}) {
  const attachment = post.attachment;
  const market = post.type === "Post" && (post.story || post.replyTo) ? undefined : post.market;
  const body = post.body.replace(/https?:\/\/[^\s]+#fill=oddsfill1\.[^\s]+/g, "").trim();
  const time = <time dateTime={post.createdAt} title={clock(post.createdAt)}>{relativeTime(post.createdAt, now)}</time>;
  function openCard(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof Element) || event.target.closest("a, button, details, input, textarea, video, audio, [contenteditable]")) return;
    const selection = window.getSelection();
    if (selection?.anchorNode && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
    conversation?.open();
  }
  return <article className="timeline-row community-post" aria-label={author ? `Post by @${author}` : "Post"}
    data-conversation={Boolean(conversation) || undefined} onClick={conversation ? openCard : undefined}>
    {openAuthor ? <button type="button" className="avatar-button" aria-label={`Open @${author} profile`} onClick={openAuthor}>
      <Avatar name={author} imageId={post.authorAvatarId}/>
    </button> : <Avatar name={author} imageId={post.authorAvatarId}/>}
    <div className="post-body">
      <div className="post-meta">
        {openAuthor ? <button type="button" className="identity-link" onClick={openAuthor}>@{author}</button> : <strong>{author ? "@" + author : "You"}</strong>}
        <span>·</span>{conversation ? <a href={conversation.href} className="identity-link" aria-label="Open post conversation" onClick={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          conversation.open();
        }}>{time}</a> : time}
        {post.type === "Bet" && <span className="post-label">Self-reported bet</span>}
        {post.type === "Forecast" && <span className="post-label">Forecast</span>}
        {remove && <details className="post-options">
          <summary className="icon-button" aria-label="Post options" title="Post options"><Ellipsis size={18}/></summary>
          <button className="post-delete" type="button" onClick={event => {
            event.currentTarget.closest("details")!.open = false;
            remove();
          }}><Trash2 size={16} aria-hidden="true"/> Delete {post.replyTo || post.story ? "reply" : "post"}</button>
        </details>}
      </div>
      {body && <p className="post-text">{body}</p>}
      {post.imageId && <Photo src={mediaUrl(post.imageId)} alt={author ? `Photo shared by @${author}` : "Shared photo"} className="post-photo"/>}
      {post.videoId && <Video src={mediaUrl(post.videoId, "video")} poster={mediaUrl(post.videoId)}
        label={author ? `Video shared by @${author}` : "Shared video"}/>}
      {market && <button className="post-market community-market" onClick={() => openMarket(market)}>
        <span><small>{post.fill ? "Odds fill · " : ""}{market.venue} · {market.outcome}</small><strong>{market.title}</strong></span>
        {attachment?.probability !== undefined && <span className="post-market-price">{attachment.probability}%</span>}
        {attachment?.entry !== undefined && <span className="post-market-price">{attachment.side === "yes" ? "For" : "Against"} · {cents(attachment.entry / 100)}</span>}
      </button>}
      <div className="row-actions">
        <button className="icon-button social-count" aria-label={post.replies ? `Reply · ${post.replies} ${post.replies === 1 ? "reply" : "replies"}` : "Reply"} title="Reply" onClick={thread}><MessageCircle size={18}/>{Boolean(post.replies) && <span>{post.replies}</span>}</button>
        <button className="icon-button social-count" aria-label={`${liked ? "Unlike post" : "Like post"}${post.likes ? ` · ${post.likes} ${post.likes === 1 ? "like" : "likes"}` : ""}`} title={liked ? "Unlike post" : "Like post"} aria-pressed={liked} onClick={toggleLike}><Heart size={18} fill={liked ? "currentColor" : "none"}/>{Boolean(post.likes) && <span>{post.likes}</span>}</button>
        {toggleSave && <button className="icon-button" aria-label={saved ? "Remove post bookmark" : "Bookmark post"} aria-pressed={saved} onClick={toggleSave}><Bookmark size={18} fill={saved ? "currentColor" : "none"}/></button>}
        {askOdds && <button className="text-button thread-ask" type="button" onClick={askOdds}><Radio size={16}/> Ask Odds</button>}
      </div>
      {children}
    </div>
  </article>;
}

type OrderAction = { label: string; open: (market: MarketRef) => void };

export function OddsAnswer({ answer, useMarket, order }: { answer: AgentReply; useMarket?: (market: MarketRef) => void; order?: OrderAction }) {
  return <>
    <strong>{answer.title}</strong>
    {answer.answer && <p className="agent-copy">{answer.answer}</p>}
    {answer.communityCreate && <a className="outbound" href="/community-exchange?create=1">Open market setup</a>}
    {answer.storyAnalysis && answer.points.length === 1 ? <p className="agent-copy">{answer.points[0]}</p>
      : answer.points.length > 0 && <ul>{answer.points.map((point, index) => <li key={index}>{point}</li>)}</ul>}
    {answer.briefs && answer.briefs.length > 0 && <ul className="agent-market-results">
      {answer.briefs.map(({ id, kind, market, observation, check, source, profile }) => <li key={id}>
        <small className="fine agent-market-rule">{signalLabels[kind]} · {market.venue}</small>
        <a href={"/?" + new URLSearchParams({ view: "markets", venue: market.venue, market: market.id })}>{market.title}</a>
        <p className="agent-copy">{observation}</p>
        <small className="agent-market-rule">{check}</small>
        <a className="outbound" href={source.url} target="_blank" rel="noreferrer">{source.label}<ExternalLink size={13} aria-hidden="true"/></a>
        {profile && <a className="outbound" href={profile} target="_blank" rel="noreferrer">Polymarket profile<ExternalLink size={13} aria-hidden="true"/></a>}
        {useMarket && <button className="text-button" type="button" aria-label={"Use " + market.title + " in chat"}
          onClick={() => useMarket(marketRef(market))}>Use in chat</button>}
      </li>)}
    </ul>}
    {answer.markets && answer.markets.length > 0 && <ul className="agent-market-results">
      {answer.markets.map(({ venue, id, title, outcome, rule }, index) => <li key={venue + ":" + id}>
        <a href={"/?" + new URLSearchParams({ view: "markets", venue, market: id })}>{title}</a>
        <small className="fine">{venue}</small>
        {useMarket && <button className="text-button" type="button" aria-label={"Use " + title + " in chat"}
          onClick={() => useMarket({ venue, id, title, outcome })}>Use in chat</button>}
        {order && <button className="text-button" type="button" aria-label={order.label + " for " + title}
          onClick={() => order.open({ venue, id, title, outcome })}>{order.label}</button>}
        {index === 0 && rule && <small className="agent-market-rule">“{rule}”</small>}
      </li>)}
    </ul>}
    {answer.evidence.map(({ label, url }, index) => <a className="outbound" key={index} href={url} target="_blank" rel="noreferrer">{label}<ExternalLink size={13}/></a>)}
  </>;
}

export function AgentThreadReply({ post, asking, retry, failure, order }: {
  post: Post; asking: boolean; retry?: () => void; failure?: string; order?: OrderAction;
}) {
  const canRetryThesis = post.agent?.storyAnalysis === "unavailable" || post.agent?.title === "What I can check";
  const canRetrySearch = !post.agent?.storyAnalysis && (post.agent?.markets || wantsMarketLookup(post.body));
  const draft = post.agent?.tradeIntent;
  const oldDraft = draft?.kind === "draft" && !post.agent?.answer && !post.market && !post.agent?.markets?.length;
  if (asking) return <aside className="agent-reply" aria-label="Odds Agent reply"><AgentThinking/></aside>;
  return <aside className="agent-reply" aria-label="Odds Agent reply">
    <div className="post-meta"><Radio size={16}/><strong>Odds Agent</strong></div>
    {post.agent && <OddsAnswer answer={post.agent} order={order}/>}
    {oldDraft && <p className="fine">Reply with the event and outcome you want to trade.</p>}
    {order && post.market && draft?.kind === "draft" && !draft.marketQuery && !(post.agent?.markets?.length) &&
      <button className="text-button agent-continue" type="button" onClick={() => order.open(post.market!)}>{order.label}</button>}
    {failure && <p className="fine" role="status">{failure}</p>}
    {!post.agent && !retry && <p className="fine">No reply yet</p>}
    {retry && (failure || !post.agent || oldDraft) && <button className="text-button" type="button" onClick={retry}>Ask Odds again</button>}
    {retry && !failure && !oldDraft && post.agent && (canRetryThesis || canRetrySearch) &&
      (!order || !post.agent.markets?.length) &&
      <button className="text-button agent-continue" type="button" onClick={retry}>{canRetryThesis ? "Ask Odds again" : "Search markets again"}</button>}
  </aside>;
}

export function SocialHeader({ title, back, children }: { title: string; back: () => void; children?: ReactNode }) {
  return <header className="top-bar market-top">
    <button className="icon-button" type="button" aria-label="Back" onClick={back}><ArrowLeft size={21}/></button>
    <h1>{title}</h1>{children}
  </header>;
}

export function PublisherProfile({ source, followed, toggleFollow, children }: {
  source: string; followed: boolean; toggleFollow: () => void; children: ReactNode;
}) {
  return <>
    <section className="profile-intro">
      <div className="profile-actions">
        <PublisherAvatar source={source} className="profile-avatar"/>
        <button className="follow-profile" type="button" aria-pressed={followed} onClick={toggleFollow}>{followed ? "Following" : "Follow"}</button>
      </div>
      <h2>{source}</h2>
      <p className="fine">Publisher · Latest posts from its public feed</p>
    </section>
    <h2 className="social-tab">Posts</h2>
    {children}
  </>;
}
