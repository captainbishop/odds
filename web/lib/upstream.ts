const cache = new Map<string, { value: unknown; expires: number; received: number }>();
const requests = new Map<string, Promise<{ value: unknown; received: number }>>();

export async function readSource<T>(url: string, ttl: number, parse: (response: Response) => Promise<T>, stale = 0) {
  const existing = cache.get(url);
  if (existing && existing.expires > Date.now()) {
    return { value: existing.value as T, received: existing.received, delayed: false };
  }
  let pending = requests.get(url);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(6500),
        headers: { "User-Agent": "OddsMarketDesk/0.1" },
      });
      if (!response.ok) throw new Error("Provider returned HTTP " + response.status);
      const value = await parse(response);
      const received = Date.now();
      if (cache.size >= 400) cache.delete(cache.keys().next().value!);
      cache.set(url, { value, expires: received + ttl, received });
      return { value, received };
    })().finally(() => requests.delete(url));
    requests.set(url, pending);
  }
  try {
    const result = await pending;
    return { value: result.value as T, received: result.received, delayed: false };
  } catch (error) {
    if (existing && existing.expires + stale > Date.now()) {
      return { value: existing.value as T, received: existing.received, delayed: true };
    }
    throw error;
  }
}

export function jsonSource<T>(url: string, ttl: number, stale = 0) {
  return readSource<T>(url, ttl, (response) => response.json(), stale);
}

export function httpsLink(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function numeric(value: unknown) {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function probability(value: unknown) {
  const number = numeric(value);
  return number !== null && number >= 0 && number <= 1 ? number : null;
}

export function isoTime(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

export const listingTtl = 45_000;
export const listingFallback = 600_000;
