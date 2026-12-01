import { readVolumeSignals } from "../../../lib/markets";

export async function GET(request: Request) {
  const watched = new URL(request.url).searchParams.getAll("watch").slice(0, 10);
  return Response.json(await readVolumeSignals(watched), { headers: { "Cache-Control": "no-store" } });
}
