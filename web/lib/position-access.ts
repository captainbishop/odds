import { timingSafeEqual } from "node:crypto";
import { localWallet } from "./wallet-chain.ts";
import { accountCookies, isAccountSetCookie } from "./account-cookies.ts";
import { agentClientTimeout } from "./agent-timing.ts";

export function httpsOrigin(value: string | undefined) {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/" ? url : null;
  } catch { return null; }
}

function bearerMatches(request: Request, token: string) {
  if (token.length < 32) return false;
  const expected = Buffer.from("Bearer " + token);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function positionAccess(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host")?.toLowerCase();
  if (localWallet) {
    if (!host || !/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host)) return 404;
    return origin && origin !== "http://" + host ? 403 : null;
  }
  const publicSite = httpsOrigin(process.env.ODDS_POSITION_ORIGIN);
  if (!publicSite || request.headers.get("sec-fetch-site") === "cross-site") return 403;
  if (origin !== publicSite.origin && (origin || request.method !== "GET")) return 403;
  const key = process.env.ODDS_POSITION_SERVER_TOKEN;
  if (!key || key.length < 32) return 503;
  if (process.env.ODDS_POSITION_SERVER_URL) return publicSite.host === host ? null : 403;
  return bearerMatches(request, key) ? null : 403;
}

export const positionRoutes = [
  "/api/local-position", "/api/local-position/close", "/api/local-position/copy", "/api/local-position/triggers",
  "/api/local-position/thesis", "/api/local-position/limit", "/api/scenario-entry", "/api/wallet/faucet", "/api/account",
] as const;
type Route = typeof positionRoutes[number];
const cache = { "Cache-Control": "private, no-store" };

export async function readBoundedText(request: Request, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return body + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > limit) { await reader.cancel(); return null; }
      body += decoder.decode(chunk.value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

export async function forwardPositionRequest(request: Request, route: Route, maxBody = 4096): Promise<Response | null> {
  const service = process.env.ODDS_POSITION_SERVER_URL;
  if (localWallet || !service) return null;
  const failure = positionAccess(request);
  if (failure) return new Response(null, { status: failure, headers: cache });
  const configured = httpsOrigin(service);
  const site = httpsOrigin(process.env.ODDS_POSITION_ORIGIN);
  if (!configured || configured.origin === site?.origin) return new Response(null, { status: 503, headers: cache });

  try {
    const url = new URL(route, configured);
    const headers = new Headers({ Authorization: "Bearer " + process.env.ODDS_POSITION_SERVER_TOKEN, Origin: site!.origin });
    const account = route === "/api/account";
    const original = new URL(request.url).searchParams;
    const video = account && request.method === "GET" && original.has("video");
    if (video) {
      const range = request.headers.get("Range");
      if (range !== null) headers.set("Range", range);
      headers.set("Accept-Encoding", "identity");
    } else if (account) {
      const cookies = accountCookies(request.headers.get("cookie"));
      if (cookies) headers.set("Cookie", cookies);
    }
    let body: string | undefined;
    if (request.method === "GET") {
      if (route !== "/api/wallet/faucet" && !account) return new Response(null, { status: 405, headers: cache });
      for (const field of video ? ["video"] : account ? ["handle", "profileActivity", "connections", "after", "profileSearch", "notifications",
        "timeline", "thread", "storyStats", "story", "image"] : ["owner"]) {
        if (field === "story" && original.get("storyStats") === "1") {
          const stories = original.getAll(field);
          if (stories.length > 64 || original.toString().length > 8_192) return new Response(null, { status: 414, headers: cache });
          for (const story of stories) url.searchParams.append(field, story);
          continue;
        }
        const value = original.get(field);
        if (value !== null) url.searchParams.set(field, value);
      }
    } else {
      const type = request.headers.get("content-type");
      if (request.method !== "POST") return new Response(null, { status: 405, headers: cache });
      if (type?.split(";")[0] !== "application/json") return new Response(null, { status: 415, headers: cache });
      const text = await readBoundedText(request, maxBody);
      if (text === null) return new Response(null, { status: 413, headers: cache });
      body = text;
      headers.set("Content-Type", "application/json");
    }
    const result = await fetch(url, { method: request.method, body, headers, cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(account && body ? agentClientTimeout + 4_000 : account ? 24_000 : 14_000) });
    const responseHeaders = new Headers(cache);
    for (const header of ["Content-Type", "Retry-After"]) {
      const value = result.headers.get(header);
      if (value) responseHeaders.set(header, value);
    }
    const contentType = result.headers.get("Content-Type");
    if (video && (contentType === "video/mp4" || result.status === 416)) {
      for (const name of ["Accept-Ranges", "Content-Range", "Content-Length"]) {
        const value = result.headers.get(name);
        if (value !== null) responseHeaders.set(name, value);
      }
    }
    if (account && request.method === "GET" && result.ok && (video ? contentType === "video/mp4" : contentType === "image/webp")) {
      responseHeaders.set("Cache-Control", video ? "public, max-age=0, must-revalidate, no-transform" : "public, max-age=0, must-revalidate");
      responseHeaders.set("X-Content-Type-Options", "nosniff");
      responseHeaders.set("Cross-Origin-Resource-Policy", "same-origin");
    }
    if (account && !video) {
      for (const cookie of result.headers.getSetCookie()) {
        if (isAccountSetCookie(cookie)) responseHeaders.append("Set-Cookie", cookie);
      }
    }
    return new Response(result.body, { status: result.status, headers: responseHeaders });
  } catch { return Response.json({ error: "The test position service is unavailable." }, { status: 503, headers: cache }); }
}
