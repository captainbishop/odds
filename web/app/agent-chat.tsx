"use client";

import { ArrowUp, History, LockKeyhole, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { marketRef } from "../lib/community";
import type { AgentPositionDraft } from "../lib/position-intent";
import { localThesisExitsEnabled } from "../lib/position-chain";
import { isScenarioMarket } from "../lib/scenario";
import type { CopyDraft } from "../lib/copy-fill";
import type { Market } from "../lib/types";
import { marketKey } from "../lib/types";
import { communityMarketUrl } from "../lib/community-market";
import { exchangeMarketUrl, exchangeReviewLink } from "../lib/exchange-market";
import { OddsAnswer } from "./community";
import { AgentThinking } from "./loading-mark";
import { MarketPicker } from "./market-picker";
import type { MarketChoice } from "./market-picker";
import type { useAgentChat } from "./use-agent-chat";
import "./trade-agent.css";

const suggestions = ["Find a window trade", "What’s happening in prediction markets?", "Any unusual flow?", "Show trades from ranked wallets", "What does funded protection cover?"];

export function AgentChat({ chat, markets, reviewPosition, openTradeTicket, reviewCopy, compact = false, dismiss }: {
  chat: ReturnType<typeof useAgentChat>; markets: Market[]; reviewPosition: (draft: AgentPositionDraft) => void;
  openTradeTicket: (draft: AgentPositionDraft) => void; reviewCopy: (draft: CopyDraft) => void;
  compact?: boolean; dismiss?: () => void;
}) {
  const [input, setInput] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const historyMenu = useRef<HTMLDetailsElement>(null);
  const active = chat.active;
  const market = active?.context.market;
  const story = active?.context.story;
  const community = active?.context.community;
  const exchange = active?.context.exchange;
  const turns = active?.turns;
  const busy = turns?.some((turn) => chat.pending.includes(turn.id)) ?? false;
  const choices: MarketChoice[] = [...markets];
  if (market && !choices.some((item) => marketKey(item) === marketKey(market))) choices.push(market);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns]);

  function send() {
    if (chat.send(input)) {
      setInput("");
      prompt.current?.focus();
    }
  }

  return <>
    {compact ? <header className="trade-agent-header">
      <div><h2>Ask Odds</h2><p className="fine"><LockKeyhole size={12}/> Private chat</p></div>
      <button className="icon-button" type="button" aria-label="Close private chat" onClick={dismiss}><X size={20}/></button>
    </header> : <header className="top-bar"><div className="top-heading">
      <h1>Odds Agent</h1>
      <div className="chat-controls">
        {chat.history.some((conversation) => conversation.turns.length > 0) && <details className="chat-history" ref={historyMenu}>
          <summary className="icon-button" aria-label="Chat history" title="Chat history"><History size={19}/></summary>
          <div className="chat-history-menu">
            {chat.history.filter((conversation) => conversation.turns.length > 0).map((conversation) => (
              <button type="button" key={conversation.id} aria-current={active?.id === conversation.id ? "true" : undefined}
                onClick={() => { chat.open(conversation.id); setInput(""); if (historyMenu.current) historyMenu.current.open = false; }}>
                {conversation.turns[0].text}
              </button>
            ))}
          </div>
        </details>}
        <button className="text-button" type="button" onClick={() => reviewCopy({ token: "" })}>Copy a fill</button>
        <button className="icon-button" type="button" aria-label="New chat" title="New chat" onClick={() => { chat.start(); setInput(""); prompt.current?.focus(); }}><Plus size={22}/></button>
      </div>
    </div></header>}
    {compact && market && <div className="trade-agent-context">
      <strong>{market.title}</strong>
      <small>{[market.venue, active?.context.trade?.side === "up" ? "Long" : active?.context.trade?.side === "down" ? "Short" : null,
        active?.context.trade?.marginBudget ? active.context.trade.marginBudget + " test SOL" : null,
        active?.context.trade?.entryLimit !== undefined ? "Limit " + active.context.trade.entryLimit / 100 + "¢" : null].filter(Boolean).join(" · ")}</small>
    </div>}

    <div className="chat-scroll" ref={log} role="log" aria-label="Private conversation">
      <div className="chat-thread">
        {!turns?.length && !compact && <div className="chat-empty">
          <img src="/odds-mark.svg" alt="" width={56} height={56}/>
          <h2>Ask Odds</h2>
          <div className="chat-suggestions">{(exchange ? ["What would make this market resolve Yes?", "Prepare a Yes trade with 0.001 test SOL"]
            : community ? ["Prepare the trade for me", "What would make this market resolve Yes?"]
            : story ? ["Find markets for this headline", "Why does this headline match a market?"] : suggestions)
            .map((text) => <button type="button" key={text} onClick={() => { setInput(text); prompt.current?.focus(); }}>{text}</button>)}</div>
        </div>}
        {turns?.map((turn) => <div className="chat-turn" key={turn.id}>
          <div className="chat-user"><p>{turn.text}</p>{turn.context.market && <small>{turn.context.market.venue} · {turn.context.market.title}</small>}</div>
          <div className="chat-answer">
            {chat.pending.includes(turn.id) ? <AgentThinking/> : <>
            <img src="/odds-mark.svg" alt="" width={29} height={29}/>
            <div>
              <span className="chat-author">Odds Agent</span>
              {turn.error ? <><p role="status">{turn.error}</p>
                  <button type="button" className="text-button" onClick={() => active && !busy && void chat.reply(active.id, turn)}>Retry reply</button></>
                : turn.reply?.kind === "answer" ? <>
                  <OddsAnswer answer={turn.reply.value} useMarket={compact ? undefined : (next) => { chat.setMarket(next); prompt.current?.focus(); }}/>
                  {turn.reply.value.communityTrade && <a className="primary-button"
                    href={communityMarketUrl(turn.reply.value.communityTrade.market, true)}>Review trade</a>}
                  {turn.reply.value.exchangeTrade && <a className="primary-button"
                    href={exchangeReviewLink(turn.reply.value.exchangeTrade.market,
                      { ...turn.reply.value.exchangeTrade, kind: "order", immediate: true })}>Review order</a>}
                  {turn.reply.value.marketLookup && <button type="button" className="text-button"
                    onClick={() => active && !busy && void chat.reply(active.id, turn)}>Search markets again</button>}
                </>
                : turn.reply?.kind === "scenario" ? turn.reply.value ? <>
                  <p>{turn.reply.value.title}</p>
                  <a className="primary-button" href={"/?view=markets&venue=Polymarket&market=" + encodeURIComponent(turn.reply.value.id)}>Review window</a>
                </> : <p>Attach a deadline market to check for a current window trade.</p>
                : turn.reply?.kind === "choose-draft-market" ? <>
                  <p>{turn.reply.message}</p>
                  {turn.reply.markets.length > 0 ? <ul className="agent-market-results">
                    {turn.reply.markets.map((next) => <li key={marketKey(next)}>
                      <strong>{next.title}</strong>
                      <small className="fine">{next.venue} · {next.outcome}</small>
                      {next.rule && <small className="agent-market-rule">{next.rule}</small>}
                      <button type="button" className="text-button" aria-label={"Use " + next.title + " on " + next.venue + " for this order"}
                        onClick={() => active && !busy && chat.chooseDraftMarket(active.id, turn.id, next)}>Use this contract</button>
                    </li>)}
                  </ul> : <MarketPicker label="Market for this order" markets={choices}
                    onChange={(next) => active && !busy && next && chat.chooseDraftMarket(active.id, turn.id, next)}/>}
                </>
                : turn.reply?.kind === "draft" ? (() => {
                  const draft = turn.reply.value;
                  const missingTerms = !draft.side || (!draft.contracts && !draft.budget);
                  if (draft.ticketOnly || isScenarioMarket(draft.market)) return <>
                    <p>Set the requested order controls in the trade ticket.</p>
                    <button type="button" className="text-button" onClick={() => openTradeTicket(draft)}>Open trade ticket</button>
                  </>;
                  if (missingTerms) return <>
                    <p>Set the direction and size in the trade ticket.</p>
                    <button type="button" className="text-button" onClick={() => openTradeTicket(draft)}>Open trade ticket</button>
                  </>;
                  return <>
                    <strong>{draft.market.title}</strong>
                    <p>{draft.side === "up" ? "Long" : "Short"} · {draft.market.outcome} · {draft.contracts ?
                      draft.contracts.toLocaleString("en") + " units" : draft.budget + " test SOL margin"} · {draft.leverage ?? 2}×</p>
                    <button type="button" className="primary-button" onClick={() => reviewPosition(draft)}>Review order</button>
                    {localThesisExitsEnabled && <button type="button" className="text-button"
                      onClick={() => openTradeTicket(draft)}>Open ticket for thesis protection</button>}
                  </>;
                })()
                : turn.reply?.kind === "copy" ? <>
                  <p>{turn.reply.value.token ? "Verify the source fill, then size the order against today’s book."
                    : "Paste the trader’s Odds fill link to check the position and current price."}</p>
                  {turn.reply.interpreted && <p className="fine">Odds Agent trade intent</p>}
                  <button type="button" className="text-button" onClick={() => {
                    if (turn.reply?.kind === "copy") reviewCopy(turn.reply.value);
                  }}>{turn.reply.value.token ? "Verify and review fill" : "Paste a fill link"}</button>
                </> : turn.reply?.kind === "message" ? <p>{turn.reply.value}</p>
                : <><p>The reply was interrupted.</p>
                  <button type="button" className="text-button" onClick={() => active && void chat.reply(active.id, turn)}>Retry reply</button></>}
            </div>
            </>}
          </div>
        </div>)}
      </div>
    </div>

    <form className="chat-form" onSubmit={(event) => { event.preventDefault(); send(); }}>
      {story && <p className="fine chat-story">{story.source} · {story.title}</p>}
      {community && <p className="fine chat-story"><a className="outbound" href={communityMarketUrl(community)}>Attached community market</a></p>}
      {exchange && <p className="fine chat-story"><a className="outbound" href={exchangeMarketUrl(exchange)}>Attached community order book</a></p>}
      {!compact && !community && !exchange && <MarketPicker label="Market context" value={market} markets={choices} onChange={(next) => chat.setMarket(next && marketRef(next))}/>}
      <div className="chat-input">
        <textarea ref={prompt} rows={2} maxLength={500} aria-label="Ask Odds privately" placeholder="Ask Odds privately…" value={input}
          onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); }
          }}/>
        <button type="submit" className="icon-button chat-send" aria-label="Send message" disabled={busy || !input.trim()}><ArrowUp size={20}/></button>
      </div>
      <p className="fine chat-privacy">Chat history is saved in this browser. Odds sends recent messages to answer follow-ups.</p>
    </form>
  </>;
}
