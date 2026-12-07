import { reviewThesisIntent } from "../../../../lib/position-thesis-intent.ts";
import { thesisLimit } from "../../../../lib/position-thesis.ts";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return new Response(null, { status: 403, headers });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415, headers });
  if (Number(request.headers.get("content-length")) > 4096) return new Response(null, { status: 413, headers });
  const body = await request.text().catch(() => "");
  if (body.length > 4096) return new Response(null, { status: 413, headers });
  let input: { thesis?: unknown; market?: unknown } | null = null;
  try { input = JSON.parse(body); } catch { /* Validate below. */ }
  const thesis = typeof input?.thesis === "string" ? input.thesis.trim() : "";
  const market = typeof input?.market === "string" ? input.market.trim() : "";
  if (!thesis || thesis.length > thesisLimit || !market || market.length > 300) {
    return Response.json({ error: "Enter a thesis and a market." }, { status: 400, headers });
  }
  const result = await reviewThesisIntent(thesis, market);
  return result ? Response.json(result, { headers })
    : Response.json({ error: "Odds couldn’t check this wording." }, { status: 503, headers });
}
