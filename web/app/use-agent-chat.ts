"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Address } from "@solana/kit";
import { marketRef } from "../lib/community";
import type { MarketRef } from "../lib/community";
import { isScenarioMarket } from "../lib/scenario";
import type { AgentReply } from "../lib/odds-agent";
import type { TradeContext } from "../lib/odds-agent";
import type { MarketMatch } from "../lib/market-discovery";
import type { AgentPositionDraft } from "../lib/position-intent";
import type { Story } from "../lib/types";
import { marketEventKey, marketKey } from "../lib/types";
import { compareHeadlineToPortfolio } from "../lib/portfolio-agent";
import { parseCopyToken } from "../lib/copy-fill";
import type { CopyDraft } from "../lib/copy-fill";
import { agentClientTimeout } from "../lib/agent-timing";
import { communityMarketLink } from "../lib/community-market";
import { exchangeMarketLink } from "../lib/exchange-market";

type ChatContext = { market?: MarketRef; story?: Pick<Story, "url" | "title" | "source">; trade?: TradeContext; community?: Address; exchange?: Address };
type ChatReply = { kind: "answer"; value: AgentReply } | { kind: "draft"; value: AgentPositionDraft } | { kind: "message"; value: string } |
  { kind: "choose-draft-market"; terms: Omit<AgentPositionDraft, "market">; markets: MarketMatch[]; message: string } |
  { kind: "scenario"; value?: { id: string; title: string } } | { kind: "copy"; value: CopyDraft; interpreted?: true };
type ChatTurn = { id: string; text: string; context: ChatContext; reply?: ChatReply; error?: string };
type Conversation = { id: string; context: ChatContext; turns: ChatTurn[] };
const emptyHistory: Conversation[] = [];

export function useAgentChat(polyWallet: string, profileId?: string, attachedCommunity?: Address, attachedExchange?: Address) {
  const key = profileId ? "odds.agent.chats." + profileId : null;
  const [saved, setSaved] = useState<{ key: string; history: Conversation[] } | null>(null);
  const history = saved?.key === key ? saved.history : emptyHistory;
  const scope = useRef<{ key: string; requests: AbortController } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pending, setPending] = useState<string[]>([]);
  const [portfolioReplies, setPortfolioReplies] = useState<Record<string, AgentReply>>({});
  const portfolioRevision = useRef(0);
  const attached = useRef<string | null>(null);
  const thread = history.find((item) => item.id === activeId) ?? history[0];
  const active = useMemo(() => thread && { ...thread, turns: thread.turns.map((turn) => portfolioReplies[turn.id]
    ? { ...turn, reply: { kind: "answer" as const, value: portfolioReplies[turn.id] } } : turn) }, [thread, portfolioReplies]);

  useEffect(() => {
    if (!key) {
      setSaved(null);
      return;
    }
    const requests = new AbortController();
    scope.current = { key, requests };
    let conversations = emptyHistory;
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(value)) conversations = value;
    } catch { /* Chat can still work without browser storage. */ }
    setSaved({ key, history: conversations });
    return () => {
      requests.abort();
      scope.current = null;
    };
  }, [key]);

  useEffect(() => {
    if (!key || saved?.key !== key) return;
    try { localStorage.setItem(key, JSON.stringify(saved.history)); }
    catch { /* Chat can still work without browser storage. */ }
  }, [key, saved]);

  function setHistory(update: (items: Conversation[]) => Conversation[]) {
    setSaved(value => value?.key === key && value ? { ...value, history: update(value.history) } : value);
  }

  useEffect(() => {
    function removeOldReplies() { portfolioRevision.current++; setPortfolioReplies({}); }
    removeOldReplies();
    window.addEventListener("odds-kalshi-connection-changed", removeOldReplies);
    return () => window.removeEventListener("odds-kalshi-connection-changed", removeOldReplies);
  }, [key, polyWallet]);

  function start(context: ChatContext = {}, seed?: string) {
    if (!key || scope.current?.key !== key) return;
    const id = crypto.randomUUID();
    const turns: ChatTurn[] = seed ? [{ id: crypto.randomUUID(), text: seed, context }] : [];
    setHistory((items) => [{ id, context, turns }, ...items.filter((item) => item.turns.length)]);
    setActiveId(id);
    if (seed) void reply(id, turns[0]);
  }
  const startAttached = useEffectEvent((context: ChatContext) => start(context));
  const ready = Boolean(key && saved?.key === key);
  useEffect(() => {
    const market = attachedExchange ?? attachedCommunity;
    const handoff = key && market ? key + ":" + (attachedExchange ? "exchange:" : "community:") + market : null;
    if (handoff && ready && market && attached.current !== handoff) {
      attached.current = handoff;
      startAttached(attachedExchange ? { exchange: market } : { community: market });
    }
  }, [attachedCommunity, attachedExchange, key, ready]);

  function setMarket(market?: MarketRef) {
    if (!active) {
      if (market) start({ market });
      return;
    }
    setHistory((items) => items.map((item) => {
      if (item.id !== active.id) return item;
      const trade = item.context.market && market && marketKey(item.context.market) === marketKey(market) ? item.context.trade : undefined;
      return { ...item, context: { ...item.context, market, trade, community: undefined, exchange: undefined } };
    }));
  }

  function chooseDraftMarket(chatId: string, turnId: string, selected: MarketRef) {
    const market = marketRef(selected);
    setHistory(items => items.map(item => {
      if (item.id !== chatId) return item;
      const pending = item.turns.find(turn => turn.id === turnId)?.reply;
      if (pending?.kind !== "choose-draft-market" || (pending.markets.length > 0 && !pending.markets.some(match => marketKey(match) === marketKey(market)))) return item;
      const draft = { ...pending.terms, market };
      return { ...item, context: { ...item.context, market, trade: undefined, community: undefined, exchange: undefined },
        turns: item.turns.map(turn => turn.id === turnId ? { ...turn, reply: { kind: "draft", value: draft } } : turn) };
    }));
  }

  async function reply(chatId: string, turn: ChatTurn) {
    const requests = scope.current?.key === key ? scope.current?.requests : undefined;
    if (!requests || requests.signal.aborted) return;
    function update(change: Pick<ChatTurn, "reply" | "error">) {
      setHistory((items) => items.map((item) => item.id === chatId
        ? { ...item, turns: item.turns.map((entry) => entry.id === turn.id ? { ...entry, ...change } : entry) } : item));
    }

    const sharedFill = parseCopyToken(turn.text);
    setPending((items) => [...items, turn.id]);
    update({ error: undefined });
    const currentPortfolio = portfolioRevision.current;
    const previousTurns = history.find(({ id }) => id === chatId)?.turns ?? [];
    const index = previousTurns.findIndex(({ id }) => id === turn.id);
    const recent = previousTurns.slice(0, index === -1 ? undefined : index).slice(-6).reverse();
    const related = recent.filter(({ context }) =>
      context.story?.url === turn.context.story?.url && context.market?.id === turn.context.market?.id &&
      context.market?.venue === turn.context.market?.venue && context.community === turn.context.community && context.exchange === turn.context.exchange);
    const previousTurn = related.find(({ reply }) => reply?.kind === "answer" && reply.value.marketLookup);
    const previousQuery = previousTurn?.reply?.kind === "answer" ? previousTurn.reply.value.marketLookup?.query : undefined;
    const previousLookup = previousQuery;
    const seenBriefEvents = [...new Set(related.flatMap(({ reply }) =>
      reply?.kind === "answer" ? (reply.value.briefs ?? []).map(({ market }) => marketEventKey(market)) : []))].slice(0, 12);
    const recentFills = [...new Set(recent.flatMap(({ text }) => {
      const fill = parseCopyToken(text);
      return fill ? [fill.token] : [];
    }))];
    const token = sharedFill?.token ?? (recentFills.length === 1 ? recentFills[0] : "");
    try {
      const response = await fetch("/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "private", prompt: turn.text, market: turn.context.market, story: turn.context.story?.url,
          tradeContext: turn.context.trade, community: turn.context.community, exchange: turn.context.exchange,
          headline: turn.context.story?.title, previousLookup, sharedFill: Boolean(token), seenBriefEvents,
          history: related.slice(0, 3).reverse().map(({ text, reply }) => ({ question: text,
            answer: reply?.kind === "answer" ? (reply.value.answer ?? reply.value.points.join(" ")).slice(0, 630) : undefined })),
        }),
        signal: AbortSignal.any([requests.signal, AbortSignal.timeout(agentClientTimeout)]),
      });
      const payload = await response.json();
      if (requests.signal.aborted) return;
      if (!response.ok) {
        update({ error: typeof payload?.error === "string" ? payload.error : "Odds couldn’t answer right now." });
        return;
      }
      const { tradeIntent, clientAction } = payload as AgentReply;
      if (clientAction === "portfolio") {
        const answer = await compareHeadlineToPortfolio(polyWallet, turn.context.story, requests.signal);
        if (currentPortfolio === portfolioRevision.current && !requests.signal.aborted) {
          setPortfolioReplies((items) => ({ ...items, [turn.id]: answer }));
        }
        return;
      }
      if (clientAction === "scenario") {
        const market = turn.context.market;
        if (market?.venue !== "Polymarket") {
          update({ reply: { kind: "message", value: "Attach a Polymarket deadline market to check for a window trade." } });
        } else if (isScenarioMarket(market)) {
          update({ reply: { kind: "scenario", value: market } });
        } else {
          const query = new URLSearchParams({ id: market.id, size: "1" });
          const result = await fetch("/api/scenario-suggestion?" + query, { signal: AbortSignal.any([requests.signal, AbortSignal.timeout(15_000)]) });
          if (!result.ok) {
            update({ error: "The window check is temporarily unavailable." });
          } else {
            const offer = await result.json() as { id: string; title: string } | null;
            update({ reply: offer ? { kind: "scenario", value: offer } : { kind: "message",
              value: "I couldn’t verify an earlier deadline with matching rules and current depth for this market." } });
          }
        }
        return;
      }
      if (tradeIntent?.kind === "copy") {
        update({ reply: { kind: "copy", value: { token, budget: tradeIntent.budget, drift: tradeIntent.drift }, interpreted: true } });
      } else if (tradeIntent?.kind === "draft") {
        const market = tradeIntent.marketQuery ? undefined : turn.context.market;
        const ticket = tradeIntent.useAttachedOrder ? turn.context.trade : undefined;
        const budget = tradeIntent.budget ?? (tradeIntent.contracts === null ? ticket?.marginBudget : undefined);
        const terms = { side: tradeIntent.side ?? ticket?.side ?? null,
          contracts: tradeIntent.contracts ?? (budget ? null : ticket?.contracts ?? null), budget,
          leverage: tradeIntent.leverage ?? ticket?.leverage, entryLimit: ticket?.entryLimit,
          ticketOnly: tradeIntent.ticketOnly ?? (ticket?.entryLimit !== undefined ? true as const : undefined) };
        update({ reply: market ? { kind: "draft", value: { ...terms, market } } : {
          kind: "choose-draft-market", terms, markets: payload.markets ?? [],
          message: payload.answer ?? "Which market is this for? Name the contract or choose one below.",
        } });
      } else {
        update({ reply: { kind: "answer", value: payload as AgentReply }, error: undefined });
      }
    } catch {
      if (!requests.signal.aborted) update({ error: "Odds couldn’t answer right now." });
    } finally {
      setPending((items) => items.filter((id) => id !== turn.id));
    }
  }

  function send(text: string) {
    const question = text.trim();
    if (!key || scope.current?.key !== key || !question || question.length > 500 || active?.turns.some((turn) => pending.includes(turn.id))) return false;
    const exchange = exchangeMarketLink(question);
    if (exchange && active?.context.exchange !== exchange) {
      start({ exchange }, question);
      return true;
    }
    const community = communityMarketLink(question);
    if (community && active?.context.community !== community) {
      start({ community }, question);
      return true;
    }
    const chatId = active?.id ?? crypto.randomUUID();
    const context = active?.context ?? {};
    const turn: ChatTurn = { id: crypto.randomUUID(), text: question, context };
    setHistory((items) => active
      ? items.map((item) => item.id === chatId ? { ...item, turns: [...item.turns, turn] } : item)
      : [{ id: chatId, context, turns: [turn] }, ...items]);
    setActiveId(chatId);
    void reply(chatId, turn);
    return true;
  }

  return { active, history, pending, start, open: setActiveId, send, setMarket, chooseDraftMarket, reply };
}
