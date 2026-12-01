"use client";

import { ArrowLeft, ExternalLink, Heart, MessageCircle, Radio, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { marketRef, validateDraft } from "../lib/community";
import type { Draft, MarketRef, Post, PostContext, PostType } from "../lib/community";
import type { Market, MarketDetail } from "../lib/types";
import { marketKey } from "../lib/types";
import { cents, clock, relativeTime } from "./display";
import { useRemote } from "./use-odds";

export type ComposeRequest = PostContext & { type: PostType; prompt?: string };

const types: PostType[] = ["Post", "Forecast", "Bet"];

export function Composer({ request, markets, close, submit }: {
  request: ComposeRequest; markets: Market[]; close: () => void; submit: (draft: Draft) => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState(request.type);
  const [body, setBody] = useState(request.prompt ?? "");
  const [selected, setSelected] = useState(request.market ? marketKey(request.market) : "");
  const [probability, setProbability] = useState("");
  const [side, setSide] = useState<"yes" | "no">("yes");
  const [entry, setEntry] = useState("");
  const [error, setError] = useState<string | null>(null);
  const choices = new Map(markets.map((item) => [marketKey(item), item as MarketRef]));
  if (request.market && !choices.has(marketKey(request.market))) choices.set(marketKey(request.market), request.market);
  const market = choices.get(selected);
  const detail = useRemote<MarketDetail>(market && type !== "Post"
    ? "/api/market?" + new URLSearchParams({ venue: market.venue, id: market.id })
    : null, 60_000);
  const rulesVersion = detail.error ? undefined : detail.value?.rulesVersion;

  useEffect(() => { panel.current?.showModal(); }, []);
  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const attachment = market && type !== "Post" ? {
      market: marketRef(market), rulesVersion,
      ...(type === "Forecast" ? { probability: probability === "" ? undefined : Number(probability) }
        : { side, entry: entry === "" ? undefined : Number(entry) }),
    } : undefined;
    const draft: Draft = {
      type, body: body.trim(), story: request.story, replyTo: request.replyTo, market: market && marketRef(market), attachment,
    };
    const problem = validateDraft(draft);
    if (problem) { setError(problem); return; }
    submit(draft);
    panel.current?.close();
  }

  return <dialog ref={panel} onClose={close} aria-labelledby="compose-title">
    <form className="compose-form" onSubmit={publish}>
      <header className="compose-head">
        <h2 id="compose-title">{request.replyTo || request.story ? "Join the conversation" : "Write a post"}</h2>
        <button type="button" className="icon-button" aria-label="Close composer" onClick={() => panel.current?.close()}><X size={20}/></button>
      </header>
      {request.story && <div className="compose-reference"><strong>{request.story.source}</strong><span>{request.story.title}</span></div>}
      <div className="compose-types" aria-label="Post type">
        {types.map((item) => <button type="button" key={item} aria-pressed={type === item} onClick={() => { setType(item); setError(null); }}>{item}</button>)}
      </div>
      <label className="compose-label"><span>{type === "Post" ? "Post" : "Your thesis (optional)"}</span>
        <textarea autoComplete="off" name="body" value={body} maxLength={500} rows={3} placeholder="What are you seeing?" onChange={(event) => setBody(event.target.value)}/>
      </label>
      <div className="mention-bar">
        <button type="button" className="text-button" onClick={() => setBody((value) => (value ? value.trimEnd() + " " : "") + "@Odds ")}>Tag @Odds</button>
        <span className="fine">Ask for a thesis, rules, or trade risk</span>
      </div>
      {(market || type !== "Post" || choices.size > 0) && <label className="compose-label"><span>{type === "Post" ? "Attach a market (optional)" : "Market"}</span>
        <select name="market" value={selected} onChange={(event) => { setSelected(event.target.value); setError(null); }}>
          <option value="">Choose a market</option>
          {[...choices].map(([key, item]) => <option key={key} value={key}>{item.venue} · {item.title}</option>)}
        </select>
      </label>}
      {type === "Forecast" && <label className="compose-label"><span>Probability {market && "of " + market.outcome} (%)</span>
        <input name="probability" type="number" min="0" max="100" step="1" inputMode="numeric" autoComplete="off" value={probability} onChange={(event) => setProbability(event.target.value)}/>
      </label>}
      {type === "Bet" && <div className="compose-fields">
        <label className="compose-label"><span>Side</span><select name="side" value={side} onChange={(event) => setSide(event.target.value === "no" ? "no" : "yes")}>
          <option value="yes">For {market?.outcome ?? "outcome"}</option><option value="no">Against {market?.outcome ?? "outcome"}</option>
        </select></label>
        <label className="compose-label"><span>Entry (¢)</span><input name="entry" type="number" min="0" max="100" step="0.01" inputMode="decimal" autoComplete="off" value={entry} onChange={(event) => setEntry(event.target.value)}/></label>
      </div>}
      {market && type !== "Post" && <p className="fine" role="status">{detail.error ? "Couldn’t verify the current rules. Choose another market or wait for refresh."
        : rulesVersion ? "This post records the current version of the venue rules." : "Checking venue rules…"}</p>}
      {error && <p className="compose-error" role="alert">{error}</p>}
      <div className="compose-foot"><span>Saved in this browser</span><button className="primary-button" type="submit">{type === "Forecast" ? "Post forecast" : type === "Bet" ? "Share bet" : request.replyTo || request.story ? "Reply" : "Post"}</button></div>
    </form>
  </dialog>;
}

export function PostRow({ post, now, liked, toggleLike, thread, openMarket, children }: {
  post: Post; now: number; liked: boolean; toggleLike: () => void; thread: () => void;
  openMarket: (market: MarketRef) => void; children?: ReactNode;
}) {
  const attachment = post.attachment;
  return <article className="timeline-row community-post">
    <span className="source-avatar personal-avatar" aria-hidden="true">Y</span>
    <div className="post-body">
      <div className="post-meta">
        <strong>You</strong><span>·</span><time dateTime={post.createdAt} title={clock(post.createdAt)}>{relativeTime(post.createdAt, now)}</time>
        {post.type === "Bet" && <span className="post-label">Self-reported bet</span>}
        {post.type === "Forecast" && <span className="post-label">Forecast</span>}
      </div>
      {post.body && <p className="post-text">{post.body}</p>}
      {post.market && <button className="post-market community-market" onClick={() => openMarket(post.market!)}>
        <span><small>{post.market.venue} · {post.market.outcome}</small><strong>{post.market.title}</strong></span>
        {attachment?.probability !== undefined && <span className="post-market-price">{attachment.probability}%</span>}
        {attachment?.entry !== undefined && <span className="post-market-price">{attachment.side === "yes" ? "For" : "Against"} · {cents(attachment.entry / 100)}</span>}
      </button>}
      <div className="row-actions">
        <button className="icon-button" aria-label="View conversation" title="View conversation" onClick={thread}><MessageCircle size={18}/></button>
        <button className="icon-button" aria-label={liked ? "Unlike post" : "Like post"} title={liked ? "Unlike post" : "Like post"} aria-pressed={liked} onClick={toggleLike}><Heart size={18} fill={liked ? "currentColor" : "none"}/></button>
      </div>
      {children}
    </div>
  </article>;
}

export function AgentThreadReply({ post, asking, retry }: { post: Post; asking: boolean; retry: () => void }) {
  return <aside className="agent-reply" aria-label="Odds Agent reply">
    <div className="post-meta"><Radio size={16}/><strong>Odds Agent</strong></div>
    {post.agent ? <>
      <strong>{post.agent.title}</strong>
      <ul>{post.agent.points.map((point) => <li key={point}>{point}</li>)}</ul>
      {post.agent.evidence.map(({ label, url }) => <a className="outbound" key={label + url} href={url} target="_blank" rel="noreferrer">{label}<ExternalLink size={13}/></a>)}
    </> : asking ? <p className="fine" role="status">Checking the available evidence…</p>
      : <button className="text-button" type="button" onClick={retry}>Ask Odds Agent again</button>}
  </aside>;
}

export function SocialHeader({ title, back, children }: { title: string; back: () => void; children?: ReactNode }) {
  return <header className="top-bar market-top">
    <button className="icon-button" type="button" aria-label="Back" onClick={back}><ArrowLeft size={21}/></button>
    <h1>{title}</h1>{children}
  </header>;
}

export function Profile({ source, followed, toggleFollow, following, open, children }: {
  source: string; followed: boolean; toggleFollow: () => void; following: string[];
  open: (source: string) => void; children: ReactNode;
}) {
  const self = source === "You";
  return <>
    <section className="profile-intro">
      <div className="profile-actions">
        <span className={"source-avatar profile-avatar" + (self ? " personal-avatar" : "")} aria-hidden="true">{source[0].toUpperCase()}</span>
        {!self && <button className="follow-profile" type="button" aria-pressed={followed} onClick={toggleFollow}>{followed ? "Following" : "Follow"}</button>}
      </div>
      <h2>{source}</h2>
      <p className="fine">{self ? "@you · On this device" : "Publisher · Latest posts from its public feed"}</p>
      {self && <details className="profile-following">
        <summary>{following.length} following</summary>
        {following.length ? <div>{following.map((name) => <button className="text-button" key={name} onClick={() => open(name)}>{name}</button>)}</div>
          : <p className="fine">Follow a publisher from your timeline.</p>}
      </details>}
    </section>
    <h2 className="social-tab">{self ? "Your posts" : "Posts"}</h2>
    {children}
  </>;
}
