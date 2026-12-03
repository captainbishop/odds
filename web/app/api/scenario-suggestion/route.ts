import { previewContracts } from "../../../lib/position-intent";
import { findScenarioSuggestion } from "../../../lib/scenario-market";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const id = query.get("id");
  const size = previewContracts(query.get("size"));
  const rulesVersion = query.get("rules");
  if (!id || !/^0x[a-f0-9]{64}$/.test(id) || !size || (rulesVersion && !/^[a-f0-9]{64}$/.test(rulesVersion))) {
    return new Response(null, { status: 400 });
  }
  try {
    return Response.json(await findScenarioSuggestion(id, size, rulesVersion ?? undefined), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(null, { status: 502 });
  }
}
