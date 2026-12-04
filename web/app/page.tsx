import { emptyAccount } from "../lib/account-model";
import { privyAppId } from "../lib/privy-config";
import { readPageAccount } from "../lib/page-account";
import { Desk } from "./desk";
import { Landing } from "./landing";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const values = await searchParams;
  if (!values.view && !values.market && !values.story && !values.post && !values.publisher) return <Landing/>;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first) query.set(key, first);
  }
  const account = await readPageAccount();
  return <Desk initialQuery={query.toString()} initialAccount={!account || account === "unavailable" ? emptyAccount : account}
    initialAuthOpen={query.get("signin") === "1" && (!account || account === "unavailable")} privyAppId={privyAppId()}/>;
}
