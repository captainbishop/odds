import { answerMarketLookup, answerOdds, mentionsOdds } from "../../../lib/odds-agent";
import type { TradeContext } from "../../../lib/odds-agent";
import { discoverMarkets } from "../../../lib/markets";
import { readPositionMarket } from "../../../lib/scenario-market";
import { marketLookupPrompt, marketLookupQuery } from "../../../lib/market-discovery";
import { readNews } from "../../../lib/news";
import { httpsLink } from "../../../lib/upstream";
import { compareStoryMarkets, connectionFacts, explainWithQwen, explanationQuestion, protectionFacts } from "../../../lib/agent-explanation";
import { readMarketBriefs, signalFocus } from "../../../lib/market-briefs";
import { diverseBriefs, signalLabels } from "../../../lib/types";
import { analyzePublicPost, readStoryAnalysis, storyAnalysisReply } from "../../../lib/story-thesis";
import { interpretTradeIntent } from "../../../lib/agent-trade-intent";

export async function POST(request: Request) {
  const deadline = Date.now() + 17_000;
  let input: { prompt?: unknown; mode?: unknown; market?: { venue?: unknown; id?: unknown };
    story?: unknown; headline?: unknown; previousLookup?: unknown; routeTrade?: unknown; intentOnly?: unknown;
    sharedFill?: unknown; previousUser?: unknown; postContext?: { id?: unknown; body?: unknown }; tradeContext?: Partial<TradeContext> } | null = null;
  try {
    const declared = Number(request.headers.get("content-length"));
    if (!Number.isFinite(declared) || declared > 8192) throw new Error("Request too long");
    const body = await request.text();
    if (body.length > 8192) throw new Error("Request too long");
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
  const { id, venue } = input?.market ?? {};
  const draft = privateChat && input?.tradeContext;
  const trade = draft && (draft.side === "up" || draft.side === "down" || draft.side === null) ? {
    side: draft.side,
    contracts: Number.isInteger(draft.contracts) && draft.contracts! >= 1 && draft.contracts! <= 100_000 ? draft.contracts! : null,
    marginBudget: typeof draft.marginBudget === "string" ? draft.marginBudget.slice(0, 20) : undefined,
    entryLimit: Number.isInteger(draft.entryLimit) && draft.entryLimit! >= 1 && draft.entryLimit! < 10_000 ? draft.entryLimit : undefined,
  } : undefined;
  const post = input?.postContext;
  const postContext = !privateChat && typeof post?.id === "string" && /^[0-9a-f-]{36}$/i.test(post.id) &&
    typeof post.body === "string" && post.body.trim() && post.body.length <= 500 ? { id: post.id, body: post.body } : null;
  const hasMarket = typeof id === "string" && id.length <= 160 && (venue === "Kalshi" || venue === "Polymarket");
  const topic = explanationQuestion(prompt);
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (input?.routeTrade === true) {
    const classified = await interpretTradeIntent(prompt, { attachedMarket: hasMarket, sharedFill: input.sharedFill === true,
      previousUser: typeof input.previousUser === "string" ? input.previousUser.slice(0, 500) : undefined }, 5_000);
    headers["X-Odds-Trade-Intent"] = classified.available ? "qwen" : "unavailable";
    if (input.intentOnly === true) return Response.json(classified, { headers });
    if (classified.intent) return Response.json({
      title: classified.intent.kind === "copy" ? "Review a verified fill" : "Prepare an order",
      points: [], evidence: [], tradeIntent: classified.intent,
    }, { headers });
  }
  if (topic === "funded protection" && !trade) {
    const reply = { title: "What funded protection covers", points: [], evidence: [
      { label: "Odds settlement rules", url: "https://github.com/captainbishop/odds/tree/main/contracts#readme" },
    ] };
    return Response.json(await explainWithQwen(reply, topic, protectionFacts, deadline - Date.now()), { headers });
  }
  const storyUrl = httpsLink(input?.story);
  const focus = hasMarket || storyUrl ? null : signalFocus(prompt);
  if (focus) {
    const { items } = await readMarketBriefs(focus, prompt, deadline);
    const briefs = (focus === "all" ? diverseBriefs(items) : items).slice(0, 5);
    return Response.json({ title: focus === "all" ? "Market activity" : signalLabels[focus], briefs, evidence: [],
      points: briefs.length ? [] : [focus === "unusual" ? "I couldn’t verify a contract that met both the volume and price-move thresholds in the latest data. Those measures flag activity for review and cannot establish insider trading."
        : focus === "wallet" ? "I couldn’t verify a qualifying recent fill from the tracked Polymarket leaderboard wallets on a currently open contract."
          : "I couldn’t verify a qualifying signal in the markets Odds tracks."],
    }, { headers });
  }
  const attachedHeadline = typeof input?.headline === "string" ? input.headline.slice(0, 600) : "";
  const storyRequest = storyUrl ? readNews().then((sources) => sources.flatMap((source) => source.items).find((item) => item.url === storyUrl) ?? null) : null;
  const previous = privateChat && typeof input?.previousLookup === "string" ? input.previousLookup.slice(0, 500) : undefined;
  const lookup = topic === "market connection" && hasMarket ? null : marketLookupPrompt(prompt, previous) ??
    (topic === "market connection" && storyUrl ? "Find markets for this headline" : null);
  if (lookup || (storyUrl && !hasMarket)) {
    const story = await storyRequest;
    const headline = story?.title ?? attachedHeadline;
    let query = lookup && marketLookupQuery(lookup, headline);
    let interpretedByModel = false;
    if (!lookup && story) {
      const analysis = await readStoryAnalysis(prompt, story, deadline - Date.now());
      if (analysis.kind !== "market_search") return Response.json(storyAnalysisReply(story, analysis), { headers });
      query = marketLookupQuery("Find markets for this headline", story.title);
      interpretedByModel = true;
    }
    if (query) {
      const reply = answerMarketLookup(await discoverMarkets(query, headline), story);
      if (interpretedByModel) reply.marketLookup = { query, interpretedBy: "qwen" };
      const related = reply.markets?.[0];
      if (topic === "market connection" && story && related) {
        return Response.json(await explainWithQwen(reply, topic, connectionFacts(story, related), deadline - Date.now()), { headers });
      }
      return Response.json(story ? await compareStoryMarkets(reply, story, deadline - Date.now()) : reply, { headers });
    }
    if (lookup || interpretedByModel) return Response.json({ title: "Which event?", points: ["Name the person or event you want to find, or ask from a headline."], evidence: [] }, { headers });
    return Response.json({ error: "I couldn’t verify this story in the publisher’s feed." }, { status: 502, headers });
  }
  const [market, story] = await Promise.all([
    hasMarket ? readPositionMarket(venue, id).catch(() => null) : null,
    storyRequest,
  ]);
  if (hasMarket && !market) return Response.json({ error: "Couldn’t verify the attached market. Try again after the venue refreshes." }, { status: 502 });
  const reply = answerOdds(prompt, market, story, Date.now(), trade);
  if (topic === "market connection" && market && story) {
    return Response.json(await explainWithQwen({ ...reply, title: "How the headline and contract relate" }, topic,
      connectionFacts(story, { ...market.market, rule: market.rules.trim().split(/\n\s*\n/)[0] }), deadline - Date.now()), { headers });
  }
  if (postContext && !story) {
    return Response.json(await analyzePublicPost(prompt, postContext, market ? reply.points.join("\n") : "", deadline - Date.now()), { headers });
  }
  if (market && reply.points.length >= 2) {
    const facts = reply.points.map((text, index) => ({ id: String(index + 1), text }));
    return Response.json(await explainWithQwen({ ...reply, points: [] }, prompt, facts, deadline - Date.now()), { headers });
  }
  return Response.json(reply, { headers });
}
