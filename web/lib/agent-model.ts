import { readFile } from "node:fs/promises";

export type QwenProvider = "groq" | "local";
type QwenReply = { content: unknown; provider: QwenProvider };
type AgentModelReply = { content: unknown; provider: QwenProvider | "gemini" };
type QwenAttempt = { reply: QwenReply | null; retryable?: true; retryAfter?: number | null };

const minimumTimeout = 1200;

function modelReply(value: unknown, input: object | string) {
  if (typeof value !== "string" || !value.trim() || value.length > 800) return null;
  try {
    return { content: typeof input === "string" ? value.trim() : JSON.parse(value) as unknown };
  } catch { return null; }
}

function quotaDelay(response: Response) {
  if (response.status !== 429) return undefined;
  const header = response.headers.get("retry-after");
  return header && /^\d{1,6}$/.test(header) ? Number(header) : null;
}

async function queryQwen(system: string, input: object | string, timeout: number, maxTokens: number, jsonObject: boolean): Promise<QwenAttempt> {
  const unavailable = { reply: null };
  if (timeout < minimumTimeout) return unavailable;
  const keyFile = process.env.ODDS_GROQ_API_KEY_FILE;
  const groqKey = process.env.GROQ_API_KEY?.trim() || (keyFile ? (await readFile(keyFile, "utf8").catch(() => "")).trim() : "");
  const address = groqKey ? "https://api.groq.com/openai/v1/chat/completions" : process.env.ODDS_QWEN_URL;
  const endpoint = address && URL.parse(address);
  if (!endpoint || endpoint.username || endpoint.password || (endpoint.protocol !== "https:" &&
    !(endpoint.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)))) return unavailable;
  const key = groqKey || process.env.ODDS_QWEN_API_KEY;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ temperature: 0,
        ...(groqKey ? { model: "qwen/qwen3.8-27b", max_completion_tokens: maxTokens, reasoning_effort: "none",
          ...(jsonObject ? { response_format: { type: "json_object" } } : {}) }
          : { model: process.env.ODDS_QWEN_MODEL ?? "Qwen3-4B-Instruct-2507", max_tokens: maxTokens }),
        messages: [{ role: "system", content: system }, { role: "user", content: typeof input === "string" ? input : JSON.stringify(input) }] }),
    });
  } catch { return { reply: null, retryable: true }; }
  if (!response.ok) {
    return response.status === 408 || response.status === 429 || response.status >= 500
      ? { reply: null, retryable: true, retryAfter: quotaDelay(response) } : unavailable;
  }
  const data = await response.json().catch(() => null);
  const parsed = modelReply(data?.choices?.[0]?.message?.content, input);
  return { reply: parsed && { ...parsed, provider: groqKey ? "groq" : "local" } };
}

export async function askQwen(system: string, input: object | string, timeout: number, maxTokens = 72, jsonObject = false): Promise<QwenReply | null> {
  return (await queryQwen(system, input, timeout, maxTokens, jsonObject)).reply;
}

export async function askAgentModel(system: string, input: object | string, timeout: number, maxTokens: number,
  jsonObject = false, onQuota?: (seconds: number | null) => void): Promise<AgentModelReply | null> {
  const key = process.env.GEMINI_API_KEY?.trim();
  const started = Date.now();
  const canFailOver = Boolean(key) && timeout >= minimumTimeout * 2;
  const qwenBudget = canFailOver
    ? Math.min(8_000, timeout - minimumTimeout, Math.floor(timeout * 0.6))
    : timeout;
  const qwen = await queryQwen(system, input, qwenBudget, maxTokens, jsonObject);
  if (qwen.reply) return qwen.reply;
  const remaining = timeout - (Date.now() - started);
  if (!key || !qwen.retryable || remaining < minimumTimeout) {
    if (qwen.retryAfter !== undefined) onQuota?.(qwen.retryAfter);
    return null;
  }
  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(remaining),
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: typeof input === "string" ? input : JSON.stringify(input) }] }],
        generationConfig: { maxOutputTokens: maxTokens, thinkingConfig: { thinkingLevel: "MINIMAL" },
          ...(typeof input === "string" ? {} : { responseMimeType: "application/json" }) },
      }),
    });
    if (!response.ok) {
      const delay = quotaDelay(response);
      if (delay !== undefined) onQuota?.(delay);
      return null;
    }
    const candidate = (await response.json())?.candidates?.[0];
    if (candidate?.finishReason !== "STOP" || !Array.isArray(candidate.content?.parts)) return null;
    const output = candidate.content.parts.filter((part: { thought?: boolean; text?: string }) => !part.thought)
      .map((part: { text?: string }) => part.text).join("");
    const parsed = modelReply(output, input);
    return parsed && { ...parsed, provider: "gemini" };
  } catch { return null; }
}
