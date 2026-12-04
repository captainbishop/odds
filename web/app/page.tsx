import { emptyAccount } from "../lib/account-model";
import { privyAppId } from "../lib/privy-config";
import { readPageAccount } from "../lib/page-account";
import { Desk } from "./desk";
import { Landing } from "./landing";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const values = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first) query.set(key, first);
  }
  const account = await readPageAccount();
  const initialAccount = !account || account === "unavailable" ? emptyAccount : account;
  const initialAuthOpen = query.get("signin") === "1" && !initialAccount.profile;
  const appId = privyAppId();
  if (!values.view && !values.market && !values.story && !values.post && !values.publisher) {
    return <Landing account={initialAccount} initialAuthOpen={initialAuthOpen} privyAppId={appId}/>;
  }
  return <Desk initialQuery={query.toString()} initialAccount={initialAccount} initialAuthOpen={initialAuthOpen} privyAppId={appId}/>;
}
