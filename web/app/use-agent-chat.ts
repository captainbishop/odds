"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { MarketRef } from "../lib/community";
import { isScenarioMarket } from "../lib/scenario";
import { wantsMarketLookup } from "../lib/market-discovery";
import type { AgentReply } from "../lib/odds-agent";
import type { TradeContext } from "../lib/odds-agent";
import { positionIntent } from "../lib/position-intent";
import type { PositionDraft } from "../lib/position-intent";
import type { Story } from "../lib/types";
import { useLocal } from "./use-odds";
import { compareHeadlineToPortfolio, portfolioQuestion } from "../lib/portfolio-agent";
import { parseCopyToken } from "../lib/copy-fill";
import type { CopyDraft } from "../lib/copy-fill";

type ChatContext = { market?: MarketRef; story?: Pick<Story, "url" | "title" | "source">; trade?: TradeContext };
type ChatReply = { kind: "answer"; value: AgentReply } | { kind: "draft"; value: PositionDraft } | { kind: "message"; value: string } |
  { kind: "scenario"; value?: { id: string; title: string } } | { kind: "copy"; value: CopyDraft; interpreted?: true };
type ChatTurn = { id: string; text: string; context: ChatContext; reply?: ChatReply; error?: string };
type Conversation = { id: string; context: ChatContext; turns: ChatTurn[] };
const emptyHistory: Conversation[] = [];

export function useAgentChat(polyWallet: string) {
  const [history, setHistory] = useLocal("odds.agent.chats", emptyHistory);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pending, setPending] = useState<string[]>([]);
  const [portfolioReplies, setPortfolioReplies] = useState<Record<string, AgentReply>>({});
  const portfolioRevision = useRef(0);
  const thread = history.find((item) => item.id === activeId) ?? history[0];
  const active = useMemo(() => thread && { ...thread, turns: thread.turns.map((turn) => portfolioReplies[turn.id]
    ? { ...turn, reply: { kind: "answer" as const, value: portfolioReplies[turn.id] } } : turn) }, [thread, portfolioReplies]);

  useEffect(() => {
    function removeOldReplies() { portfolioRevision.current++; setPortfolioReplies({}); }
    removeOldReplies();
    window.addEventListener("odds-kalshi-connection-changed", removeOldReplies);
    return () => window.removeEventListener("odds-kalshi-connection-changed", removeOldReplies);
  }, [polyWallet]);

  function start(context: ChatContext = {}, seed?: string) {
    const id = crypto.randomUUID();
    const turns: ChatTurn[] = seed ? [{ id: crypto.randomUUID(), text: seed, context }] : [];
    setHistory((items) => [{ id, context, turns }, ...items.filter((item) => item.turns.length)]);
    setActiveId(id);
    if (seed) void reply(id, turns[0]);
  }

  function setMarket(market?: MarketRef) {
    if (!active) {
      if (market) start({ market });
      return;
    }
    setHistory((items) => items.map((item) => item.id === active.id ? { ...item, context: { ...item.context, market } } : item));
  }

  async function reply(chatId: string, turn: ChatTurn) {
    function update(change: Pick<ChatTurn, "reply" | "error">) {
      setHistory((items) => items.map((item) => item.id === chatId
        ? { ...item, turns: item.turns.map((entry) => entry.id === turn.id ? { ...entry, ...change } : entry) } : item));
    }

    const intent = positionIntent("@Odds " + turn.text);
    const sharedFill = parseCopyToken(turn.text);

    if (/\b(?:trade|find|build|price)\s+(?:a|this|the)\s+(?:scenario|window trade)\b/i.test(turn.text)) {
      const market = turn.context.market;
      if (market?.venue !== "Polymarket") {
        update({ reply: { kind: "message", value: "Attach a Polymarket deadline market to check for a window trade." } });
        return;
      }
      if (isScenarioMarket(market)) {
        update({ reply: { kind: "scenario", value: market } });
        return;
      }
      setPending(items => [...items, turn.id]);
      try {
        const query = new URLSearchParams({ id: market.id, size: "1" });
        const response = await fetch("/api/scenario-suggestion?" + query, { signal: AbortSignal.timeout(20_000) });
        if (!response.ok) throw new Error();
        const offer = await response.json() as { id: string; title: string } | null;
        update({ reply: offer ? { kind: "scenario", value: offer } : { kind: "message",
          value: "I couldn’t verify an earlier deadline with matching rules and current depth for this market." } });
      } catch {
        update({ error: "The window check is temporarily unavailable." });
      } finally {
        setPending(items => items.filter(id => id !== turn.id));
      }
      return;
    }
    setPending((items) => [...items, turn.id]);
    update({ error: undefined });
    const currentPortfolio = portfolioRevision.current;
    const previousTurns = history.find(({ id }) => id === chatId)?.turns ?? [];
    const index = previousTurns.findIndex(({ id }) => id === turn.id);
    const recent = previousTurns.slice(0, index === -1 ? undefined : index).slice(-6).reverse();
    const previousTurn = recent.find(({ context, text, reply }) =>
      context.story?.url === turn.context.story?.url && context.market?.id === turn.context.market?.id &&
      context.market?.venue === turn.context.market?.venue && (wantsMarketLookup(text) || (reply?.kind === "answer" && reply.value.marketLookup)));
    const previousQuery = previousTurn?.reply?.kind === "answer" ? previousTurn.reply.value.marketLookup?.query : undefined;
    const previousLookup = previousQuery ? "Find markets for " + previousQuery : previousTurn?.text;
    const recentFills = [...new Set(recent.flatMap(({ text }) => {
      const fill = parseCopyToken(text);
      return fill ? [fill.token] : [];
    }))];
    const token = sharedFill?.token ?? (recentFills.length === 1 ? recentFills[0] : "");
    try {
      if (portfolioQuestion.test(turn.text) && !turn.context.trade) {
        const answer = await compareHeadlineToPortfolio(polyWallet, turn.context.story);
        if (currentPortfolio === portfolioRevision.current) setPortfolioReplies((items) => ({ ...items, [turn.id]: answer }));
        return;
      }
      const response = await fetch("/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "private", prompt: turn.text, market: turn.context.market, story: turn.context.story?.url,
          tradeContext: turn.context.trade,
          headline: turn.context.story?.title, previousLookup, routeTrade: true, sharedFill: Boolean(token), previousUser: recent[0]?.text,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const payload = await response.json();
      if (!response.ok) {
        update({ error: typeof payload?.error === "string" ? payload.error : "Odds couldn’t answer right now." });
        return;
      }
      const { tradeIntent } = payload as AgentReply;
      if (tradeIntent?.kind === "copy") {
        update({ reply: { kind: "copy", value: { token, budget: tradeIntent.budget, drift: tradeIntent.drift }, interpreted: true } });
      } else if (tradeIntent?.kind === "draft") {
        const market = turn.context.market;
        update({ reply: market ? { kind: "draft", value: { market, side: tradeIntent.side, contracts: tradeIntent.contracts } }
          : { kind: "message", value: "Choose the exact market you want to trade, then ask me to prepare the order again." } });
      } else if (sharedFill || (intent?.kind === "copy" && response.headers.get("X-Odds-Trade-Intent") === "unavailable")) {
        update({ reply: { kind: "copy", value: { token: sharedFill?.token ?? "" } } });
      } else {
        update({ reply: { kind: "answer", value: payload as AgentReply }, error: undefined });
      }
    } catch {
      update({ error: "Odds couldn’t answer right now." });
    } finally {
      setPending((items) => items.filter((id) => id !== turn.id));
    }
  }

  function send(text: string) {
    const question = text.trim();
    if (!question || question.length > 500 || active?.turns.some((turn) => pending.includes(turn.id))) return false;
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

  return { active, history, pending, start, open: setActiveId, send, setMarket, reply };
}
