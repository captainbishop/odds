import { readVolumeSignals } from "../../../lib/markets";

export async function GET() {
  return Response.json(await readVolumeSignals(), { headers: { "Cache-Control": "no-store" } });
}
