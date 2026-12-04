import { cookies } from "next/headers";
import { GET } from "../app/api/account/route";
import { sessionCookie } from "./account-cookies";
import type { AccountState } from "./account-model";

export async function readPageAccount(): Promise<AccountState | null | "unavailable"> {
  const jar = await cookies();
  const session = jar.get("__Host-" + sessionCookie) ?? jar.get(sessionCookie);
  if (!session || !/^[A-Za-z0-9_-]{43}$/.test(session.value)) return null;

  const origin = URL.parse(process.env.ODDS_POSITION_ORIGIN ?? process.env.ODDS_ACCOUNT_ORIGIN ?? "");
  if (!origin || !["https:", "http:"].includes(origin.protocol)) return "unavailable";
  const response = await GET(new Request(new URL("/api/account", origin), {
    headers: { Host: origin.host, Cookie: session.name + "=" + session.value },
  }));
  if (!response.ok) return "unavailable";
  const account: AccountState = await response.json();
  return account.profile || account.onboarding ? account : null;
}
