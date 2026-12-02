import { answerOdds, mentionsOdds } from "../../../lib/odds-agent";
import { kalshiDetail, polyDetail } from "../../../lib/markets";
import { readNews } from "../../../lib/news";
import { httpsLink } from "../../../lib/upstream";

export async function POST(request: Request) {
  let input: { prompt?: unknown; mode?: unknown; market?: { venue?: unknown; id?: unknown }; story?: unknown } | null = null;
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
  const hasMarket = typeof id === "string" && id.length <= 160 && (venue === "Kalshi" || venue === "Polymarket");
  const [market, story] = await Promise.all([
    hasMarket ? (venue === "Kalshi" ? kalshiDetail(id) : polyDetail(id)).catch(() => null) : null,
    storyUrl ? readNews().then((sources) => sources.flatMap((source) => source.items).find((item) => item.url === storyUrl) ?? null) : null,
  ]);
  if (hasMarket && !market) return Response.json({ error: "Couldn’t verify the attached market. Try again after the venue refreshes." }, { status: 502 });
  return Response.json(answerOdds(prompt, market, story, Date.now()), { headers: { "Cache-Control": "no-store" } });
}
