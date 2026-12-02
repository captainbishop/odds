import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { kalshiPortfolioPage } from "./portfolio-data.ts";
import type { PortfolioView } from "./portfolio";

export const issuer = "https://api.elections.kalshi.com";
const resource = issuer + "/mcp";
const scope = "read::mcp_portfolio";
const basePath = "/api/portfolio/kalshi";
export const oauthCookie = "odds_kalshi_oauth";
export const sessionCookie = "odds_kalshi_session";
export const oauthWindow = 600;
export const kalshiCookie = { httpOnly: true, secure: true, sameSite: "lax", path: basePath } as const;

export function kalshiOAuthConfig() {
  const origin = process.env.ODDS_KALSHI_PUBLIC_ORIGIN;
  const secret = process.env.ODDS_KALSHI_SESSION_KEY;
  if (!origin || !secret || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin) return null;
    const clientId = process.env.ODDS_KALSHI_CLIENT_ID || origin + basePath + "/client";
    return { origin, key: Buffer.from(secret, "base64url"), clientId,
      clientSecret: process.env.ODDS_KALSHI_CLIENT_SECRET, callback: origin + basePath + "/callback" };
  } catch { return null; }
}

type Config = NonNullable<ReturnType<typeof kalshiOAuthConfig>>;
type Challenge = { state: string; verifier: string; expiresAt: number };
export type KalshiSession = { accessToken: string; refreshToken?: string; expiresAt: number };

export function sealKalshi(value: Challenge | KalshiSession, name: string, config: Config) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.key, iv);
  cipher.setAAD(Buffer.from(name + " " + config.origin));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

export function openKalshi<T extends Challenge | KalshiSession>(cookie: string | undefined, name: string, config: Config): T | null {
  if (!cookie || !/^[A-Za-z0-9_-]{38,3800}$/.test(cookie)) return null;
  try {
    const raw = Buffer.from(cookie, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", config.key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(name + " " + config.origin));
    decipher.setAuthTag(raw.subarray(12, 28));
    const value = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as T;
    return Number.isFinite(value.expiresAt) && value.expiresAt > Date.now() ? value : null;
  } catch { return null; }
}

export function authorizeKalshi(config: Config) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL("https://kalshi.com/oauth/authorize");
  authorize.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.callback,
    scope, resource, state, response_type: "code", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
  return { authorize, challenge: { state, verifier, expiresAt: Date.now() + oauthWindow * 1000 } };
}

export function kalshiClientMetadata(config: Config) {
  return { client_id: config.origin + basePath + "/client", client_name: "Odds", client_uri: config.origin,
    redirect_uris: [config.callback], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    token_endpoint_auth_method: "none", scope };
}

export async function exchangeKalshi(params: URLSearchParams, cookie: string | undefined, config: Config): Promise<KalshiSession> {
  const challenge = openKalshi<Challenge>(cookie, oauthCookie, config);
  const state = params.get("state");
  const code = params.get("code");
  const returnedIssuer = params.get("iss");
  if (!challenge || !state || !/^[A-Za-z0-9_-]{43}$/.test(state) ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(challenge.state)) || !code || code.length > 2048 ||
      (returnedIssuer && returnedIssuer !== issuer) || params.has("error")) throw new Error("Invalid Kalshi authorization response.");
  const body = new URLSearchParams({ grant_type: "authorization_code", code, client_id: config.clientId,
    redirect_uri: config.callback, code_verifier: challenge.verifier, resource });
  if (config.clientSecret) body.set("client_secret", config.clientSecret);
  const response = await fetch(issuer + "/v1/oauth/token", { method: "POST", body, cache: "no-store",
    signal: AbortSignal.timeout(8000), redirect: "error" });
  if (!response.ok) throw new Error("Kalshi authorization failed.");
  const token = await response.json();
  if (typeof token.access_token !== "string" || !token.access_token || !Number.isFinite(token.expires_in) ||
      token.expires_in <= 0 || (typeof token.scope === "string" && token.scope !== scope) ||
      (typeof token.token_type === "string" && token.token_type.toLowerCase() !== "bearer")) throw new Error("Kalshi returned an invalid token.");
  return { accessToken: token.access_token, refreshToken: typeof token.refresh_token === "string" ? token.refresh_token : undefined,
    expiresAt: Date.now() + Math.min(token.expires_in, 86_400) * 1000 };
}

export async function revokeKalshi(session: KalshiSession, config: Config) {
  const body = new URLSearchParams({ token: session.refreshToken ?? session.accessToken, client_id: config.clientId,
    token_type_hint: session.refreshToken ? "refresh_token" : "access_token" });
  if (config.clientSecret) body.set("client_secret", config.clientSecret);
  const response = await fetch(issuer + "/v1/oauth/revoke", { method: "POST", body, cache: "no-store",
    signal: AbortSignal.timeout(5000), redirect: "error" });
  return response.ok;
}

export class KalshiReconnect extends Error {}

export async function readKalshiPortfolio(session: KalshiSession, view: PortfolioView, cursor: string | null) {
  const headers = new Headers({ Accept: "application/json, text/event-stream", "Content-Type": "application/json",
    Authorization: "Bearer " + session.accessToken });
  const signal = AbortSignal.timeout(9_000);
  async function send(method: string, params: object, id?: number) {
    const response = await fetch(resource, { method: "POST", headers, signal, cache: "no-store", redirect: "error",
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id }) });
    if (response.status === 401 || response.status === 403) throw new KalshiReconnect();
    if (!response.ok) throw new Error("Kalshi portfolio request failed.");
    const sessionId = response.headers.get("Mcp-Session-Id");
    if (sessionId) headers.set("Mcp-Session-Id", sessionId);
    if (id === undefined) return;
    const payload = await response.json();
    if (payload.id !== id || payload.error || !payload.result) throw new Error("Kalshi returned an unexpected response.");
    return payload.result;
  }
  const init = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Odds", version: "0.1.0" } }, 1);
  if (init.protocolVersion !== "2025-06-18") throw new Error("Unsupported Kalshi connection version.");
  headers.set("MCP-Protocol-Version", init.protocolVersion);
  await send("notifications/initialized", {});
  const names = { positions: "get_positions", closed: "get_settlements", activity: "get_fills" } as const;
  const result = await send("tools/call", { name: names[view], arguments: { limit: 20, ...(cursor ? { cursor } : {}) } }, 2);
  if (result._meta?.["mcp/www_authenticate"]) throw new KalshiReconnect();
  if (result.isError) throw new Error("Kalshi could not read this account.");
  const content = result.content?.find((item: { type: string }) => item.type === "text")?.text;
  const data = result.structuredContent ?? (typeof content === "string" ? JSON.parse(content) : null);
  return kalshiPortfolioPage(data?.data ?? data, view);
}
