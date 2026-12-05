"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { AccountState } from "../lib/account-model";
import { AccountDialog } from "./account-dialog";
import { useOddsAccount } from "./use-odds-account";

export function LandingLogin({ initial, initialOpen, privyAppId }: {
  initial: AccountState; initialOpen: boolean; privyAppId?: string;
}) {
  const account = useOddsAccount(initial);
  const router = useRouter();
  const [open, setOpen] = useState(initialOpen || Boolean(initial.onboarding));

  function close() {
    setOpen(false);
    const url = new URL(window.location.href);
    if (url.searchParams.has("signin")) {
      url.searchParams.delete("signin");
      window.history.replaceState(window.history.state, "", url);
    }
  }

  return <>
    {account.profile ? <Link className="landing-signin" href="/?view=home">Open Odds <ArrowRight size={16} aria-hidden="true"/></Link>
      : <Link className="landing-signin" href="/?signin=1" prefetch={false}
        onNavigate={(event) => { event.preventDefault(); setOpen(true); }}>Log in / Sign up</Link>}
    <AccountDialog heading="Log in / Sign up" open={open && !account.profile} onClose={close} privyAppId={privyAppId}
      pending={account.onboarding} walletPending={account.privyWalletPending}
      onSignedIn={(state) => {
        account.accept(state);
        if (state.profile) router.replace("/?view=home");
      }}/>
  </>;
}
