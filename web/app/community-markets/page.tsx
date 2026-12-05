import type { Metadata } from "next";
import { isAddress } from "@solana/kit";
import { emptyAccount } from "../../lib/account-model";
import { readPageAccount } from "../../lib/page-account";
import { privyAppId } from "../../lib/privy-config";
import { CommunityMarkets } from "./community-markets";
import "./community-markets.css";

export const metadata: Metadata = { title: "Community markets · Odds" };

export default async function CommunityMarketsPage({ searchParams }: { searchParams: Promise<{ market?: string | string[]; review?: string }> }) {
  const [query, account] = await Promise.all([searchParams, readPageAccount()]);
  return <CommunityMarkets account={account && account !== "unavailable" ? account : emptyAccount} appId={privyAppId()}
    initialMarket={typeof query.market === "string" && isAddress(query.market) ? query.market : undefined} reviewOffer={query.review === "take"}/>;
}
