import { readFile } from "node:fs/promises";

export type QwenProvider = "groq" | "local";
export type AgentModelReply = { content: unknown; provider: QwenProvider | "gemini" };
type ModelAttempt<Provider extends AgentModelReply["provider"]> = {
  reply: { content: unknown; provider: Provider } | null;
  retryAt?: number | null;
  usedGroqReserve?: true;
};
export type AgentModelTurn = { preferred?: "qwen" | "groq-reserve" | "gemini"; primaryGroqRetryAt?: number | null };
export type AgentModelOptions = { turn?: AgentModelTurn; onQuota?: (seconds: number | null) => void };
type ModelSelection<T> = AgentModelOptions & { select: (reply: AgentModelReply) => T | null };

const minimumTimeout = 1200;

function modelReply(value: unknown, input: object | string) {
  if (typeof value !== "string" || !value.trim() || value.length > 800) return null;
  try {
    return { content: typeof input === "string" ? value.trim() : JSON.parse(value) as unknown };
  } catch { return null; }
}

async function quotaReset(response: Response) {
  if (response.status !== 429) return undefined;
  const now = Date.now();
  const header = response.headers.get("retry-after");
  if (header && /^\d{1,9}$/.test(header)) return now + Number(header) * 1000;
  if (header?.endsWith("GMT")) {
    const date = Date.parse(header);
    if (Number.isFinite(date)) return date;
  }
  const data = await response.json().catch(() => null);
  const details = data?.error?.details;
  const delay = Array.isArray(details) && details.find(detail => detail?.["@type"] === "type.googleapis.com/google.rpc.RetryInfo")?.retryDelay;
  return typeof delay === "string" && /^\d{1,9}(?:\.\d{1,9})?s$/.test(delay) ? now + Number(delay.slice(0, -1)) * 1000 : null;
}

function earliestReset(...resets: (number | null | undefined)[]) {
  const known = resets.filter(reset => typeof reset === "number");
  if (known.length) return Math.min(...known);
  return resets.includes(null) ? null : undefined;
}

async function queryQwen(system: string, input: object | string, timeout: number, maxTokens: number, jsonObject: boolean,
  reserve?: { key: string; turn?: AgentModelTurn }): Promise<ModelAttempt<QwenProvider>> {
  const unavailable = { reply: null };
  if (timeout < minimumTimeout) return unavailable;
  const deadline = Date.now() + timeout;
  const signal = AbortSignal.timeout(timeout);
  const keyFile = process.env.ODDS_GROQ_API_KEY_FILE;
  const groqKey = process.env.GROQ_API_KEY?.trim() || (keyFile ? (await readFile(keyFile, { encoding: "utf8", signal }).catch(() => "")).trim() : "");
  if (signal.aborted) return unavailable;
  const send = (key: string) => requestQwen(system, input, signal, maxTokens, jsonObject, key);
  const reserveKey = groqKey && reserve?.key !== groqKey ? reserve?.key : undefined;
  const turn = reserve?.turn;

  if (reserveKey && turn?.preferred === "groq-reserve") {
    const attempt = await send(reserveKey);
    return { ...attempt, usedGroqReserve: true, retryAt: earliestReset(turn.primaryGroqRetryAt, attempt.retryAt) };
  }

  const primary = await send(groqKey);
  if (!reserveKey || primary.retryAt === undefined) return primary;
  if (turn) turn.primaryGroqRetryAt = primary.retryAt;
  if (signal.aborted || deadline - Date.now() < minimumTimeout) return primary;

  const backup = await send(reserveKey);
  return { ...backup, usedGroqReserve: true, retryAt: earliestReset(primary.retryAt, backup.retryAt) };
}

async function requestQwen(system: string, input: object | string, signal: AbortSignal, maxTokens: number,
  jsonObject: boolean, groqKey: string): Promise<ModelAttempt<QwenProvider>> {
  const unavailable = { reply: null };
  const address = groqKey ? "https://api.groq.com/openai/v1/chat/completions" : process.env.ODDS_QWEN_URL;
  const endpoint = address && URL.parse(address);
  if (!endpoint || endpoint.username || endpoint.password || (endpoint.protocol !== "https:" &&
    !(endpoint.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)))) return unavailable;
  const key = groqKey || process.env.ODDS_QWEN_API_KEY;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST", redirect: "error", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ temperature: 0,
        ...(groqKey ? { model: "qwen/qwen3.8-27b", max_completion_tokens: maxTokens, reasoning_effort: "none",
          ...(jsonObject ? { response_format: { type: "json_object" } } : {}) }
          : { model: process.env.ODDS_QWEN_MODEL ?? "Qwen3-4B-Instruct-2507", max_tokens: maxTokens }),
        messages: [{ role: "system", content: system }, { role: "user", content: typeof input === "string" ? input : JSON.stringify(input) }] }),
    });
  } catch { return unavailable; }
  if (!response.ok) return { reply: null, retryAt: await quotaReset(response) };
  const data = await response.json().catch(() => null);
  const parsed = modelReply(data?.choices?.[0]?.message?.content, input);
  return { reply: parsed && { ...parsed, provider: groqKey ? "groq" : "local" } };
}

export async function askQwen(system: string, input: object | string, timeout: number, maxTokens = 72, jsonObject = false) {
  return (await queryQwen(system, input, timeout, maxTokens, jsonObject)).reply;
}

async function queryGemini(key: string, system: string, input: object | string, timeout: number, maxTokens: number,
  jsonObject: boolean): Promise<ModelAttempt<"gemini">> {
  const unavailable = { reply: null };
  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: typeof input === "string" ? input : JSON.stringify(input) }] }],
        generationConfig: { maxOutputTokens: maxTokens, thinkingConfig: { thinkingLevel: "MINIMAL" },
          ...(typeof input === "string" ? {} : { responseMimeType: "application/json" }) },
      }),
    });
    if (!response.ok) return { reply: null, retryAt: await quotaReset(response) };
    const candidate = (await response.json())?.candidates?.[0];
    if (candidate?.finishReason !== "STOP" || !Array.isArray(candidate.content?.parts)) return unavailable;
    const output = candidate.content.parts.filter((part: { thought?: boolean; text?: string }) => !part.thought)
      .map((part: { text?: string }) => part.text).join("");
    const parsed = modelReply(output, input);
    return { reply: parsed && { ...parsed, provider: "gemini" } };
  } catch { return unavailable; }
}

export function askAgentModel<T>(system: string, input: object | string, timeout: number, maxTokens: number,
  jsonObject: boolean, options: ModelSelection<T>): Promise<T | null>;
export function askAgentModel(system: string, input: object | string, timeout: number, maxTokens: number,
  jsonObject?: boolean, options?: AgentModelOptions): Promise<AgentModelReply | null>;
export async function askAgentModel(system: string, input: object | string, timeout: number, maxTokens: number,
  jsonObject = false, { turn, onQuota, select = reply => reply }: AgentModelOptions & { select?: ModelSelection<unknown>["select"] } = {}): Promise<unknown> {
  if (timeout < minimumTimeout) return null;
  const key = process.env.GEMINI_API_KEY?.trim();
  const reserveKey = process.env.GROQ_BACKUP_API_KEY?.trim();
  const qwen = (budget: number) => queryQwen(system, input, budget, maxTokens, jsonObject,
    reserveKey ? { key: reserveKey, turn } : undefined);
  const gemini = key ? (budget: number) => queryGemini(key, system, input, budget, maxTokens, jsonObject) : undefined;
  const primary = turn?.preferred === "gemini" && gemini ? gemini : qwen;
  const backup = primary === qwen ? gemini : qwen;
  const primaryBudget = backup && timeout >= minimumTimeout * 2
    ? Math.min(8_000, timeout - minimumTimeout, Math.floor(timeout * 0.6)) : timeout;
  const accept = (attempt?: ModelAttempt<AgentModelReply["provider"]>) => {
    const reply = attempt?.reply;
    if (!reply) return null;
    const result = select(reply);
    if (result != null && turn) {
      turn.preferred = reply.provider === "gemini" ? "gemini" : attempt.usedGroqReserve ? "groq-reserve" : "qwen";
    }
    return result;
  };
  const deadline = Date.now() + timeout;
  const first = await primary(primaryBudget);
  const selected = accept(first);
  if (selected != null) return selected;

  const remaining = deadline - Date.now();
  const second = backup && remaining >= minimumTimeout ? await backup(remaining) : undefined;
  const recovered = accept(second);
  if (recovered != null) return recovered;

  const retryAt = earliestReset(first.retryAt, second?.retryAt);
  if (retryAt !== undefined) {
    onQuota?.(retryAt === null ? null : Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)));
  }
  return null;
}
