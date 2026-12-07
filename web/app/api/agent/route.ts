import { answerMarketLookup, answerOdds, mentionsOdds } from "../../../lib/odds-agent.ts";
import type { AgentReply, TradeContext } from "../../../lib/odds-agent.ts";
import { validLeverage } from "../../../lib/position-protocol.ts";
import { discoverMarkets } from "../../../lib/markets.ts";
import { readPositionMarket } from "../../../lib/scenario-market.ts";
import { marketWords } from "../../../lib/market-discovery.ts";
import { readNews } from "../../../lib/news.ts";
import { httpsLink } from "../../../lib/upstream.ts";
import { compareStoryMarkets, composeAgentAnswer, connectionFacts, protectionFacts } from "../../../lib/agent-explanation.ts";
import type { AnswerFact, DecisionStance } from "../../../lib/agent-explanation.ts";
import { readMarketBriefs } from "../../../lib/market-briefs.ts";
import { diverseBriefs, marketEventKey, signalLabels } from "../../../lib/types.ts";
import { interpretAgentRequest, modelQuestion } from "../../../lib/agent-trade-intent.ts";
import type { AgentConversationTurn } from "../../../lib/agent-trade-intent.ts";
import type { AgentModelTurn } from "../../../lib/agent-model.ts";
import { agentBusyMessage, agentRequestTimeout, agentRoutingTimeout } from "../../../lib/agent-timing.ts";
import { readBoundedText } from "../../../lib/position-access.ts";
import { isAddress } from "@solana/kit";
import { communityMarketLink, communityMarketUrl, communitySource, communityStates } from "../../../lib/community-market.ts";
import { readCommunityMarket } from "../../../lib/community-market-chain.ts";
import { serverWalletRpc, verifiedServerGenesis } from "../../../lib/server-wallet-chain.ts";
import { exchangeBookDraft, exchangeMarketLink, exchangeMarketUrl, exchangeResultLabels } from "../../../lib/exchange-market.ts";
import { readExchangeMarket } from "../../../lib/exchange-market-chain.ts";
import { formatSol } from "../../../lib/wallet-chain.ts";

function conversation(value: unknown): AgentConversationTurn[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-3).flatMap(turn => {
    if (!turn || typeof turn.question !== "string" || !turn.question.trim()) return [];
    return [{ question: turn.question.slice(0, 500), answer: typeof turn.answer === "string" ? turn.answer.slice(0, 630) : undefined }];
  });
}

const capabilities = [
  "Odds Agent can find active contracts across Kalshi and Polymarket, explain their rules, reference prices and order books, and compare verified publisher reports with markets.",
  "Odds uses test SOL on Solana Devnet. New event positions, where enabled, stay open through ordinary moves and settle at the finalized venue result unless closed earlier. The order review shows the exact settlement rule and liquidation threshold when applicable. Previously signed timed positions follow their original terms. Venue orders use the connected venue account.",
  "The Agent can prepare an order or a verified-fill copy review. The wallet holder reviews and signs any new trade separately.",
  "If a question requires live facts, a source, or an exact market and those facts have not been retrieved, ask for that context.",
];
const settlementEvidence = { label: "Odds settlement rules", url: "https://github.com/captainbishop/odds/tree/main/contracts#readme" };
const settlementFacts = protectionFacts.map(({ text }) => ({ text, evidence: settlementEvidence }));

export async function POST(request: Request) {
  const deadline = Date.now() + agentRequestTimeout;
  let input: { prompt?: unknown; mode?: unknown; market?: { venue?: unknown; id?: unknown; title?: unknown };
    story?: unknown; headline?: unknown; previousLookup?: unknown; intentOnly?: unknown; history?: unknown; seenBriefEvents?: unknown;
    community?: unknown; exchange?: unknown; sharedFill?: unknown; previousUser?: unknown; postContext?: { id?: unknown; body?: unknown }; tradeContext?: Partial<TradeContext> } | null = null;
  try {
    const body = await readBoundedText(request, 32_768);
    if (!body) throw new Error("Missing or oversized prompt");
    input = JSON.parse(body);
  } catch {
    return Response.json({ error: "Enter a valid prompt." }, { status: 400 });
  }
  const prompt = input?.prompt;
  const privateChat = input?.mode === "private";
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 500 || (!privateChat && !mentionsOdds(prompt))) {
    const error = privateChat ? "Enter a message of up to 500 characters." : "Tag @Odds in a post of up to 500 characters.";
    return Response.json({ error }, { status: 400 });
  }
  const { id, venue, title: marketTitle } = input?.market ?? {};
  const exchange = privateChat && (exchangeMarketLink(prompt) ||
    (typeof input?.exchange === "string" && isAddress(input.exchange) ? input.exchange : undefined));
  const community = privateChat && !exchange && (communityMarketLink(prompt) ||
    (typeof input?.community === "string" && isAddress(input.community) ? input.community : undefined));
  const hasMarket = typeof id === "string" && id.length <= 160 && /^[a-z0-9][a-z0-9.:_-]*$/i.test(id) && (venue === "Kalshi" || venue === "Polymarket");
  const storyUrl = httpsLink(input?.story);
  const attachedHeadline = typeof input?.headline === "string" ? input.headline.slice(0, 600) : undefined;
  const history = conversation(input?.history);
  const post = input?.postContext;
  const postContext = !privateChat && typeof post?.id === "string" && /^[0-9a-f-]{36}$/i.test(post.id) &&
    typeof post.body === "string" && post.body.trim() && post.body.length <= 500 ? { id: post.id, body: post.body } : null;
  const draft = privateChat && input?.tradeContext;
  const trade = draft && (draft.side === "up" || draft.side === "down" || draft.side === null) ? {
    side: draft.side,
    contracts: Number.isInteger(draft.contracts) && draft.contracts! >= 1 && draft.contracts! <= 100_000 ? draft.contracts! : null,
    marginBudget: typeof draft.marginBudget === "string" && /^\d{1,10}(?:\.\d{1,9})?$/.test(draft.marginBudget) ? draft.marginBudget : undefined,
    entryLimit: Number.isInteger(draft.entryLimit) && draft.entryLimit! >= 1 && draft.entryLimit! < 10_000 ? draft.entryLimit : undefined,
    leverage: validLeverage(draft.leverage) ? draft.leverage : undefined,
  } : undefined;

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  let retryAfter: number | null | undefined;
  const onQuota = (seconds: number | null) => { retryAfter = seconds; };
  const turn: AgentModelTurn = {};
  const unavailable = () => {
    if (typeof retryAfter === "number") headers["Retry-After"] = String(retryAfter);
    const error = retryAfter !== undefined ? agentBusyMessage(retryAfter)
      : "Odds Agent couldn’t finish that reply. Try again.";
    return Response.json({ error }, { status: 503, headers });
  };
  const postLink = postContext && { label: "Original Odds post", url: "/?view=home&post=" + encodeURIComponent(postContext.id) };
  const route = await interpretAgentRequest(prompt, {
    attachedMarket: hasMarket, attachedOrder: Boolean(trade), attachedStory: Boolean(storyUrl), attachedPost: Boolean(postContext),
    marketTitle: hasMarket && typeof marketTitle === "string" ? marketTitle.slice(0, 300) : undefined,
    sharedFill: input?.sharedFill === true, attachedCommunity: Boolean(community), attachedExchange: Boolean(exchange), headline: attachedHeadline, postText: postContext?.body, history,
    previousLookup: typeof input?.previousLookup === "string" ? input.previousLookup.slice(0, 500) : undefined,
    previousUser: privateChat && typeof input?.previousUser === "string" ? input.previousUser.slice(0, 500) : undefined,
  }, Math.min(agentRoutingTimeout, deadline - Date.now()), { turn, onQuota });
  const routingEngine = route?.provider === "gemini" ? "gemini" : "qwen";
  headers["X-Odds-Trade-Intent"] = route ? routingEngine : "unavailable";
  if (!route) return unavailable();
  const tradeIntent = route.kind === "copy" || route.kind === "draft" ? route : null;
  if (input?.intentOnly === true) return Response.json({ available: true, intent: tradeIntent, routingEngine }, { headers });

  const explain = async (reply: AgentReply, facts: AnswerFact[] = reply.points, decision?: DecisionStance) => {
    const result = await composeAgentAnswer({ ...reply, routingEngine }, prompt, facts, history, deadline - Date.now(), decision, { turn, onQuota });
    return result ? Response.json(result, { headers }) : unavailable();
  };
  if (exchange) {
    const market = await verifiedServerGenesis().then(() => readExchangeMarket(exchange, serverWalletRpc)).catch(() => null);
    if (!market) return Response.json({ error: "Odds couldn’t verify this order book on Solana." }, { status: 502, headers });
    const source = communitySource(market.source);
    const evidence = [{ label: "Community order book", url: exchangeMarketUrl(market.address) },
      ...(source ? [{ label: "Published resolution source", url: source }] : [])];
    const available = market.result === 0 && Date.now() < market.closes * 1000;
    if (route.kind === "exchange") {
      const draft = available && !route.custom && route.side
        ? exchangeBookDraft(market, route.side === "yes", route.units ? BigInt(route.units) : null,
          route.budget ? BigInt(route.budget) : undefined, route.limit) : null;
      const answer = !available ? "This book has closed."
        : route.custom ? "Use the market ticket to set those terms. I can prepare an immediate book order here."
        : !route.side || (!route.units && !route.budget) ? "Tell me Yes or No and give me a budget in test SOL or a number of units."
        : !draft ? "The current book can’t fill that order within your terms. You can set a resting limit in the market ticket."
        : "I prepared " + draft.units + " " + (draft.yes ? "Yes" : "No") + " units at up to " + draft.limit / 100 +
          "%. Review the price and stake, then sign with your wallet.";
      return Response.json({ title: market.question, points: [], answer, evidence, routingEngine,
        ...(draft && { exchangeTrade: draft }) } satisfies AgentReply, { headers });
    }
    return explain({ title: market.question, points: [], evidence }, [
      "User-published market question: “" + market.question + "”. The rule for Yes is “" + market.rule + "”.",
      "This is a community order book on Solana Devnet. State: " + (available ? "open" :
        (["closed to trading", "Yes won", "No won", "Void"][market.result])) + ". Closes " + new Date(market.closes * 1000).toISOString() + ".",
      "The three designated resolver wallets can each record one final vote during the seven days after close. Two matching votes settle the market. Recorded votes: " +
        market.votes.map(vote => exchangeResultLabels[vote]).join(", ") +
        ". Without two matching votes by the deadline, any wallet can mark the market void. Either outcome then redeems at half the standard winning payout.",
      "The market pairs complementary bids. An immediate order must fill fully at or below the approved price. The user can also provide liquidity to the outcome pool.",
    ]);
  }
  if (community) {
    const market = await readCommunityMarket(community, serverWalletRpc).catch(() => null);
    if (!market) return Response.json({ error: "Odds couldn’t verify this community market on Solana." }, { status: 502, headers });
    const source = communitySource(market.source);
    const evidence = [{ label: "Community market", url: communityMarketUrl(market.address) },
      ...(source ? [{ label: "Published resolution source", url: source }] : [])];
    const side = market.creatorYes ? "No" : "Yes";
    const available = market.status === 0 && Date.now() < market.closes * 1000;
    const stake = formatSol(BigInt(market.takerStake));
    const payout = formatSol(BigInt(market.creatorStake) + BigInt(market.takerStake));
    if (route.kind === "community") {
      const matches = !route.custom && (!route.amount || route.amount === market.takerStake) &&
        (!route.side || route.side === side.toLowerCase());
      const answer = !available ? "This offer is no longer open for matching."
        : !matches ? "This offer is fixed at " + stake + " test SOL for " + side + ". Your requested terms don’t match."
        : "I prepared " + side + " for " + stake + " test SOL. The winner receives " + payout + " test SOL. Review the terms and sign with your wallet.";
      return Response.json({ title: market.question, points: [], answer, evidence, routingEngine,
        ...(available && matches && { communityTrade: { market: market.address, side, stake, payout } }) } satisfies AgentReply, { headers });
    }
    return explain({ title: market.question, points: [], evidence }, [
      "On-chain community market question: “" + market.question + "”. Published Yes rule: “" + market.rule + "”.",
      "This is a fixed-stake Devnet market. State: " + (market.status === 0 && !available ? "closed to matching" : communityStates[market.status]) +
        ". The listed matching side is " + side + " for " + stake + " test SOL. Winner receives " + payout + " test SOL. Offers close at " +
        new Date(market.closes * 1000).toISOString() + ".",
      "A designated, separate resolver can report Yes, No, or Void over seven days after close. If unresolved after seven days, both stakes can be refunded.",
    ]);
  }
  if (route.kind === "clarify-market") return Response.json({
    title: "Which would you like to do?", answer: "Place a trade in an existing market, or publish a new community market for this story?",
    points: [], evidence: [], routingEngine,
  } satisfies AgentReply, { headers });
  if (route.kind === "community-create") return Response.json({
    title: "Create a community market",
    answer: "Start with a question, a closing time, and a public source that can confirm the outcome. You can review the rules and sign in the community exchange.",
    communityCreate: true, points: [], evidence: [], routingEngine,
  } satisfies AgentReply, { headers });
  if (tradeIntent) {
    const query = tradeIntent.kind === "draft" ? tradeIntent.marketQuery : undefined;
    const lookup = query && marketWords(query).length > 0 ? await discoverMarkets(query, attachedHeadline ?? "") : null;
    const answer = lookup ? lookup.matches.length ? "Choose the contract for this order. I’ll keep the terms you gave me."
      : lookup.checked.length ? "I couldn’t find an open contract for “" + query + "” on " + lookup.checked.join(" or ") + ". Reply with a more specific event or outcome."
        : "I couldn’t check the venues right now. Choose a market or try the search again."
      : tradeIntent.kind === "draft" ? !hasMarket || query ? "Which market is this for? Give me the event name and outcome you want to trade."
        : "Open the ticket to review the terms before signing."
        : input?.sharedFill === true ? "Open the copy review to check the source fill and your entry price."
          : "Share or reply to a verified fill so I can prepare a copy review.";
    return Response.json({
      title: tradeIntent.kind === "copy" ? "Review a verified fill" : lookup?.matches.length ? "Open markets for this order" : "Trade request",
      points: [], evidence: [], tradeIntent, routingEngine, answer,
      ...(lookup && { markets: lookup.matches, marketLookup: { query: lookup.query, interpretedBy: routingEngine } }),
    } satisfies AgentReply, { headers });
  }
  if (privateChat && (route.kind === "portfolio" || route.kind === "scenario")) return Response.json({
    title: route.kind === "portfolio" ? "Check my positions" : "Check a window trade",
    points: [], evidence: [], clientAction: route.kind, routingEngine,
  }, { headers });
  if (route.kind === "protection" && !trade) {
    return explain({ title: "Funded protection", points: [], evidence: [settlementEvidence] }, settlementFacts);
  }

  if (route.kind === "signals" && !hasMarket && !storyUrl) {
    const focus = route.signal;
    const { items } = await readMarketBriefs(focus, modelQuestion(prompt), deadline, turn);
    const seen = new Set<string>(privateChat && !route.revisit && Array.isArray(input?.seenBriefEvents)
      ? input.seenBriefEvents.slice(0, 16).filter(key => typeof key === "string" && /^(Kalshi|Polymarket):[a-z\d.:_-]{1,256}$/i.test(key)) : []);
    const events = new Set(seen);
    const briefs = (focus === "all" ? diverseBriefs(items) : items).filter(({ market }) => {
      const key = marketEventKey(market);
      if (events.has(key)) return false;
      events.add(key);
      return true;
    }).slice(0, 5);
    const facts = briefs.length ? briefs.map(brief => ({ brief,
      text: [brief.market.venue, brief.market.title, brief.observation, brief.check].join(" · "),
    })) : [seen.size && items.length ? "The current verified signals are all for events already shown. There are no additional qualifying events in the checked data." :
      focus === "unusual" ? "The latest checked markets have no verified signals that meet both volume and price-move thresholds. These thresholds cannot establish insider trading." :
        focus === "wallet" ? "No qualifying recent, verified fill was found from the tracked Polymarket leaderboard wallets on an open contract." :
          "There were no qualifying verified signals in the checked markets."];
    return explain({ title: focus === "all" ? "Market activity" : signalLabels[focus], points: [], evidence: [] }, facts);
  }

  const storyRequest = storyUrl ? readNews().then((sources) => sources.flatMap((source) => source.items).find((item) => item.url === storyUrl) ?? null).catch(() => null) : null;
  if (route.kind === "search" || (route.kind === "connection" && !hasMarket)) {
    const story = await storyRequest;
    const query = route.query;
    if (!query || !marketWords(query).length) return explain({ title: "Market search", points: [], evidence: [] },
      ["No exact subject was supplied for this requested market search. The user can name an event or attach its headline."]);
    const lookup = answerMarketLookup(await discoverMarkets(query, story?.title ?? ""), story);
    const reply = story ? await compareStoryMarkets(lookup, story, deadline - Date.now() - 7_000, turn) : lookup;
    reply.marketLookup = { query, interpretedBy: routingEngine };
    if (postLink) reply.evidence.push(postLink);
    const facts = [...reply.points, ...(reply.markets ?? []).slice(0, 5).map(market => market.venue + " lists an open contract: " + market.title +
      (market.rule ? ". Venue rule: " + market.rule : ""))];
    if (route.kind === "connection" && story && reply.markets?.[0]) {
      facts.push(...connectionFacts(story, reply.markets[0]).map(({ text }) => text));
    }
    return explain(reply, facts);
  }

  const [market, story] = await Promise.all([
    hasMarket ? readPositionMarket(venue, id).catch(() => null) : null,
    storyRequest,
  ]);
  if (hasMarket && !market) return Response.json({ error: "Couldn’t verify the attached market. Try again after the venue refreshes." }, { status: 502, headers });
  if (storyUrl && !story && !market && !postContext) {
    return Response.json({ error: "I couldn’t verify this story in the publisher’s feed." }, { status: 502, headers });
  }
  const interpreted = route.kind === "analysis" ? route : { focus: "overview" as const, side: null, contracts: null };
  const reply = market ? answerOdds(prompt, market, story, Date.now(), trade, interpreted) :
    { title: story ? "About this story" : postContext ? "About this post" : "Odds Agent", points: [],
      evidence: story ? [{ label: story.source + " · Original story", url: story.url }] : [] };
  const facts: AnswerFact[] = [...reply.points];
  if (story) facts.push(story.source + " reports “" + story.title + "”.", story.excerpt ?? "");
  if (route.kind === "connection" && market && story) {
    facts.push(...connectionFacts(story, { ...market.market, rule: market.rules.trim().split(/\n\s*\n/)[0] }).map(({ text }) => text));
  }
  if (postContext && postLink) {
    facts.push("Unverified public post, attribute any claims to its author: “" + postContext.body + "”");
    reply.evidence.push(postLink);
  }
  const productHelp = !market && !story && !postContext;
  if (productHelp) facts.push(...capabilities);
  if (productHelp || route.kind === "protection" || interpreted.focus === "exit" || interpreted.focus === "risk") facts.push(...settlementFacts);
  const decision = interpreted.focus === "decision" && market ? market.marketClosed ? "closed" : "hold" : undefined;
  return explain(reply, facts, decision);
}
