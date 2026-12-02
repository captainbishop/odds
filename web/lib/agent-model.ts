export async function askQwen(system: string, input: object | string, timeout: number, maxTokens = 72): Promise<unknown> {
  const address = process.env.ODDS_QWEN_URL;
  if (!address || timeout < 1200) return null;
  try {
    const endpoint = new URL(address);
    if (endpoint.username || endpoint.password || (endpoint.protocol !== "https:" &&
      !(endpoint.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)))) return null;
    const key = process.env.ODDS_QWEN_API_KEY;
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: process.env.ODDS_QWEN_MODEL ?? "Qwen3-4B-Instruct-2507", temperature: 0, max_tokens: maxTokens,
        messages: [{ role: "system", content: system }, { role: "user", content: typeof input === "string" ? input : JSON.stringify(input) }] }),
    });
    if (!response.ok) return null;
    const content = (await response.json())?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length > 512) return null;
    return typeof input === "string" ? content.trim() : JSON.parse(content);
  } catch { return null; }
}
