import { readStoryText } from "../../../lib/news";
import { httpsLink } from "../../../lib/upstream";

export async function GET(request: Request) {
  const input = new URL(request.url).searchParams.get("url");
  const url = input && input.length <= 2048 ? httpsLink(input) : null;
  if (!url || !["https://www.nasa.gov", "https://science.nasa.gov"].includes(new URL(url).origin)) {
    return Response.json({ error: "Full text unavailable." }, { status: 404 });
  }
  const text = await readStoryText(url);
  return text ? Response.json(text) : Response.json({ error: "Full text unavailable." }, { status: 404 });
}
