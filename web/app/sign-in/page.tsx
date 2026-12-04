import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { deskReturnPath } from "../../lib/account-model";
import { readPageAccount } from "../../lib/page-account";

export const metadata: Metadata = { title: "Sign in · Odds" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  const returnTo = deskReturnPath(Array.isArray(next) ? next[0] : next);
  const account = await readPageAccount();
  if (account && account !== "unavailable" && account.profile) redirect(returnTo);
  const target = new URL(returnTo, "https://odds.invalid");
  target.searchParams.set("signin", "1");
  redirect(target.pathname + target.search + target.hash);
}
