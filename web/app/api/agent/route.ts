import { answerMarketLookup, answerOdds, mentionsOdds } from "../../../lib/odds-agent";
import { discoverMarkets, kalshiDetail, polyDetail } from "../../../lib/markets";
import { marketLookupPrompt, marketLookupQuery } from "../../../lib/market-discovery";
import { readNews } from "../../../lib/news";
import { httpsLink } from "../../../lib/upstream";
import { compareStoryMarkets, connectionFacts, explainWithQwen, explanationQuestion, interpretMarketLookup, protectionFacts } from "../../../lib/agent-explanation";
import { readMarketBriefs, signalFocus } from "../../../lib/market-briefs";
import { diverseBriefs, signalLabels } from "../../../lib/types";
import { readStoryThesis, storyThesisReply, wantsStoryThesis } from "../../../lib/story-thesis";

export async function POST(request: Request) {
  const deadline = Date.now() + 17_000;
  let input: { prompt?: unknown; mode?: unknown; market?: { venue?: unknown; id?: unknown };
    story?: unknown; headline?: unknown; previousLookup?: unknown } | null = null;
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
  const hasMarket = typeof id === "string" && id.length <= 160 && (venue === "Kalshi" || venue === "Polymarket");
  const topic = explanationQuestion(prompt);
  const headers = { "Cache-Control": "no-store" };
  if (topic === "funded protection") {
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
  if (storyRequest && !hasMarket && !lookup && !topic && wantsStoryThesis(prompt)) {
    const story = await storyRequest;
    if (!story) return Response.json({ error: "I couldn’t verify this story in the publisher’s feed. Try a current headline." }, { status: 502, headers });
    const thesis = await readStoryThesis(prompt, story, deadline - Date.now());
    const query = thesis.subject ?? marketLookupQuery("Find markets for this headline", story.title);
    const markets = query ? await discoverMarkets(query, story.title) : null;
    return Response.json(storyThesisReply(story, thesis, markets), { headers });
  }
  if (lookup || (storyUrl && !topic && !hasMarket)) {
    const explicit = lookup ? marketLookupQuery(lookup) : null;
    const useModel = !explicit && !topic && !hasMarket;
    const earlyQuery = useModel && attachedHeadline ? interpretMarketLookup(prompt, attachedHeadline, deadline - Date.now()) : null;
    const story = await storyRequest;
    const headline = story?.title ?? attachedHeadline;
    const modelQuery = useModel && headline && (!earlyQuery || headline !== attachedHeadline)
      ? await interpretMarketLookup(prompt, headline, deadline - Date.now()) : await earlyQuery;
    const query = explicit ?? modelQuery ?? (lookup && marketLookupQuery(lookup, headline));
    if (query) {
      const reply = answerMarketLookup(await discoverMarkets(query, headline), story);
      if (modelQuery) reply.marketLookup = { query, interpretedBy: "qwen" };
      const related = reply.markets?.[0];
      if (topic === "market connection" && story && related) {
        return Response.json(await explainWithQwen(reply, topic, connectionFacts(story, related), deadline - Date.now()), { headers });
      }
      return Response.json(story ? await compareStoryMarkets(reply, story, deadline - Date.now()) : reply, { headers });
    }
    if (lookup) return Response.json({ title: "Which event?", points: ["Name the person or event you want to find, or ask from a headline."], evidence: [] }, { headers });
  }
  const [market, story] = await Promise.all([
    hasMarket ? (venue === "Kalshi" ? kalshiDetail(id) : polyDetail(id)).catch(() => null) : null,
    storyRequest,
  ]);
  if (hasMarket && !market) return Response.json({ error: "Couldn’t verify the attached market. Try again after the venue refreshes." }, { status: 502 });
  const reply = answerOdds(prompt, market, story, Date.now());
  if (topic === "market connection" && market && story) {
    return Response.json(await explainWithQwen({ ...reply, title: "How the headline and contract relate" }, topic,
      connectionFacts(story, { ...market.market, rule: market.rules.trim().split(/\n\s*\n/)[0] }), deadline - Date.now()), { headers });
  }
  if (market && reply.points.length >= 2) {
    const facts = reply.points.map((text, index) => ({ id: String(index + 1), text }));
    return Response.json(await explainWithQwen({ ...reply, points: [] }, prompt, facts, deadline - Date.now()), { headers });
  }
  return Response.json(reply, { headers });
}
