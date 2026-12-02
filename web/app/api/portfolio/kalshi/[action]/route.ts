import { NextRequest, NextResponse } from "next/server";
import {
  authorizeKalshi, exchangeKalshi, kalshiClientMetadata, kalshiCookie, kalshiOAuthConfig, KalshiReconnect,
  oauthCookie, oauthWindow, openKalshi, readKalshiPortfolio, revokeKalshi, sealKalshi, sessionCookie,
} from "../../../../../lib/kalshi-portfolio";
import type { KalshiSession } from "../../../../../lib/kalshi-portfolio";
import { isPortfolioView, portfolioCursor } from "../../../../../lib/portfolio";

type Context = { params: Promise<{ action: string }> };
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const json = (value: object, status = 200) => NextResponse.json(value, { status, headers });

export async function GET(request: NextRequest, { params }: Context) {
  const { action } = await params;
  const config = kalshiOAuthConfig();
  const session = config ? openKalshi<KalshiSession>(request.cookies.get(sessionCookie)?.value, sessionCookie, config) : null;
  if (action === "status") return json({ state: !config ? "unavailable" : session ? "connected" : "disconnected" });
  if (!config) return json({ error: "Kalshi sign-in requires a configured HTTPS deployment." }, 503);
  if (action === "client") return json(kalshiClientMetadata(config));
  if (action === "connect") {
    const { authorize, challenge } = authorizeKalshi(config);
    const response = NextResponse.redirect(authorize, { headers });
    response.cookies.set(oauthCookie, sealKalshi(challenge, oauthCookie, config), { ...kalshiCookie, maxAge: oauthWindow });
    return response;
  }
  if (action === "callback") {
    const finish = new URL("/?view=portfolio", config.origin);
    let value: KalshiSession | null = null;
    let sealed = "";
    try {
      value = await exchangeKalshi(request.nextUrl.searchParams, request.cookies.get(oauthCookie)?.value, config);
      sealed = sealKalshi(value, sessionCookie, config);
      if (sealed.length > 3800) throw new Error("Kalshi connection is too large.");
      finish.searchParams.set("kalshi", "connected");
    } catch {
      value = null;
      finish.searchParams.set("kalshi", "error");
    }
    const response = NextResponse.redirect(finish, { headers });
    response.cookies.set(oauthCookie, "", { ...kalshiCookie, maxAge: 0 });
    if (value) response.cookies.set(sessionCookie, sealed, { ...kalshiCookie, expires: new Date(value.expiresAt) });
    return response;
  }
  if (action !== "data") return json({ error: "Portfolio endpoint not found." }, 404);
  if (!session) return json({ error: "Connect Kalshi to view your portfolio." }, 401);
  const view = request.nextUrl.searchParams.get("view");
  const cursor = request.nextUrl.searchParams.get("cursor");
  if (!isPortfolioView(view) || !portfolioCursor(cursor)) return json({ error: "Choose a valid portfolio view." }, 400);
  try {
    return json(await readKalshiPortfolio(session, view, cursor));
  } catch (error) {
    if (error instanceof KalshiReconnect) {
      const response = json({ error: "Reconnect Kalshi to refresh your access." }, 401);
      response.cookies.set(sessionCookie, "", { ...kalshiCookie, maxAge: 0 });
      return response;
    }
    return json({ error: "Kalshi portfolio is temporarily unavailable." }, 502);
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  const { action } = await params;
  const config = kalshiOAuthConfig();
  if (action !== "disconnect" || !config) return json({ error: "Kalshi connection is unavailable." }, 404);
  if (request.headers.get("origin") !== config.origin) return json({ error: "Connection origin does not match." }, 403);
  const session = openKalshi<KalshiSession>(request.cookies.get(sessionCookie)?.value, sessionCookie, config);
  const revoked = session ? await revokeKalshi(session, config).catch(() => false) : true;
  const response = json({ revoked });
  response.cookies.set(sessionCookie, "", { ...kalshiCookie, maxAge: 0 });
  response.cookies.set(oauthCookie, "", { ...kalshiCookie, maxAge: 0 });
  return response;
}
