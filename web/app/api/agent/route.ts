import { answerMarketLookup, answerOdds, mentionsOdds } from "../../../lib/odds-agent";
import { discoverMarkets, kalshiDetail, polyDetail } from "../../../lib/markets";
import { marketLookupPrompt, marketLookupQuery } from "../../../lib/market-discovery";
import { readNews } from "../../../lib/news";
import { httpsLink } from "../../../lib/upstream";

export async function POST(request: Request) {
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
  const storyUrl = httpsLink(input?.story);
  const storyRequest = storyUrl ? readNews().then((sources) => sources.flatMap((source) => source.items).find((item) => item.url === storyUrl) ?? null) : null;
  const headers = { "Cache-Control": "no-store" };
  const previous = privateChat && typeof input?.previousLookup === "string" ? input.previousLookup.slice(0, 500) : undefined;
  const lookup = marketLookupPrompt(prompt, previous);
  if (lookup) {
    const story = await storyRequest;
    const headline = story?.title ?? (typeof input?.headline === "string" ? input.headline.slice(0, 600) : "");
    const query = marketLookupQuery(lookup, headline);
    const reply = query ? answerMarketLookup(await discoverMarkets(query, headline), story) : {
      title: "Which event?", points: ["Name the person or event you want to find, or ask from a headline."], evidence: [],
    };
    return Response.json(reply, { headers });
  }
  const hasMarket = typeof id === "string" && id.length <= 160 && (venue === "Kalshi" || venue === "Polymarket");
  const [market, story] = await Promise.all([
    hasMarket ? (venue === "Kalshi" ? kalshiDetail(id) : polyDetail(id)).catch(() => null) : null,
    storyRequest,
  ]);
  if (hasMarket && !market) return Response.json({ error: "Couldn’t verify the attached market. Try again after the venue refreshes." }, { status: 502 });
  return Response.json(answerOdds(prompt, market, story, Date.now()), { headers });
}
