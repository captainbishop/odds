
import type { Metadata } from "next";
import { isAddress } from "@solana/kit";
import { emptyAccount } from "../../lib/account-model";
import { exchangeProgram, readExchangeReview } from "../../lib/exchange-market";
import { readPageAccount } from "../../lib/page-account";
import { privyAppId } from "../../lib/privy-config";
import { ExchangeDesk } from "./exchange-desk";
import "../community-markets/community-markets.css";
import "./exchange.css";

export const metadata: Metadata = { title: "Community exchange · Odds" };

export default async function ExchangePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [query, account] = await Promise.all([searchParams, readPageAccount()]);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (typeof value === "string") params.set(key, value);
  const market = params.get("market");
  return <ExchangeDesk account={account && account !== "unavailable" ? account : emptyAccount} appId={privyAppId()}
    enabled={Boolean(exchangeProgram)} market={market && isAddress(market) ? market : undefined}
    createMarket={params.get("create") === "1" && !market} draft={readExchangeReview(params)}/>;
}
