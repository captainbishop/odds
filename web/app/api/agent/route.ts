import { answerMarketLookup, answerOdds, mentionsOdds } from "../../../lib/odds-agent";
import { discoverMarkets, kalshiDetail, polyDetail } from "../../../lib/markets";
import { marketLookupPrompt, marketLookupQuery } from "../../../lib/market-discovery";
import { readNews } from "../../../lib/news";
import { httpsLink } from "../../../lib/upstream";
import { connectionFacts, explainWithQwen, explanationQuestion, protectionFacts } from "../../../lib/agent-explanation";

export async function POST(request: Request) {
  const deadline = Date.now() + 17_000;
  let input: { prompt?: unknown; mode?: unknown; market?: { venue?: unknown; id?: unknown };
    story?: unknown; headline?: unknown; previousLookup?: unknown; explain?: unknown } | null = null;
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
  const topic = privateChat && input?.explain === true ? explanationQuestion(prompt) : null;
  const headers = { "Cache-Control": "no-store" };
  if (topic === "funded protection") {
    const reply = { title: "What funded protection covers", points: [], evidence: [
      { label: "Odds settlement rules", url: "https://github.com/captainbishop/odds/tree/main/contracts#readme" },
    ] };
    return Response.json(await explainWithQwen(reply, topic, protectionFacts, deadline - Date.now()), { headers });
  }
  const storyUrl = httpsLink(input?.story);
  const storyRequest = storyUrl ? readNews().then((sources) => sources.flatMap((source) => source.items).find((item) => item.url === storyUrl) ?? null) : null;
  const previous = privateChat && typeof input?.previousLookup === "string" ? input.previousLookup.slice(0, 500) : undefined;
  const lookup = topic === "market connection" && hasMarket ? null : marketLookupPrompt(prompt, previous) ??
    (topic === "market connection" && storyUrl ? "Find markets for this headline" : null);
  if (lookup) {
    const story = await storyRequest;
    const headline = story?.title ?? (typeof input?.headline === "string" ? input.headline.slice(0, 600) : "");
    const query = marketLookupQuery(lookup, headline);
    const reply = query ? answerMarketLookup(await discoverMarkets(query, headline), story) : {
      title: "Which event?", points: ["Name the person or event you want to find, or ask from a headline."], evidence: [],
    };
    const related = "markets" in reply ? reply.markets?.[0] : undefined;
    return Response.json(topic === "market connection" && story && related
      ? await explainWithQwen(reply, topic, connectionFacts(story, related), deadline - Date.now()) : reply, { headers });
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
  return Response.json(reply, { headers });
}
