import { readFile } from "node:fs/promises";

export type QwenProvider = "groq" | "local";
type QwenReply = { content: unknown; provider: QwenProvider };

export async function askQwen(system: string, input: object | string, timeout: number, maxTokens = 72, jsonObject = false): Promise<QwenReply | null> {
  if (timeout < 1200) return null;
  try {
    const keyFile = process.env.ODDS_GROQ_API_KEY_FILE;
    const groqKey = process.env.GROQ_API_KEY?.trim() || (keyFile ? (await readFile(keyFile, "utf8").catch(() => "")).trim() : "");
    const address = groqKey ? "https://api.groq.com/openai/v1/chat/completions" : process.env.ODDS_QWEN_URL;
    if (!address) return null;
    const endpoint = new URL(address);
    if (endpoint.username || endpoint.password || (endpoint.protocol !== "https:" &&
      !(endpoint.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)))) return null;
    const key = groqKey || process.env.ODDS_QWEN_API_KEY;
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ temperature: 0,
        ...(groqKey ? { model: "qwen/qwen3.8-27b", max_completion_tokens: maxTokens, reasoning_effort: "none",
          ...(jsonObject ? { response_format: { type: "json_object" } } : {}) }
          : { model: process.env.ODDS_QWEN_MODEL ?? "Qwen3-4B-Instruct-2507", max_tokens: maxTokens }),
        messages: [{ role: "system", content: system }, { role: "user", content: typeof input === "string" ? input : JSON.stringify(input) }] }),
    });
    if (!response.ok) return null;
    const content = (await response.json())?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim() || content.length > 800) return null;
    return { content: typeof input === "string" ? content.trim() : JSON.parse(content), provider: groqKey ? "groq" : "local" };
  } catch { return null; }
}
