import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { deskReturnPath } from "../../lib/account-model";
import { readPageAccount } from "../../lib/page-account";
import { SignInScreen } from "./sign-in-screen";

export const metadata: Metadata = { title: "Sign in · Odds" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  const returnTo = deskReturnPath(Array.isArray(next) ? next[0] : next);
  const account = await readPageAccount();
  if (account && account !== "unavailable") redirect(returnTo);
  return <SignInScreen returnTo={returnTo} unavailable={account === "unavailable"}/>;
}
