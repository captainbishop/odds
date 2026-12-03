import type { NextRequest } from "next/server";
import { positionAccess, positionRoutes } from "./lib/position-access";

const routes = new Set<string>(positionRoutes);
const headers = { "Cache-Control": "no-store" };

export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/healthz" && request.method === "GET") {
    return new Response("ok", { headers });
  }
  const status = routes.has(request.nextUrl.pathname) ? positionAccess(request) : 404;
  if (status) return new Response(null, { status, headers });
}
