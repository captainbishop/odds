"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { browserOddsWallet, walletForAddress } from "../lib/odds-wallet";
import type { ReadOddsWallet } from "../lib/odds-wallet";

const WalletContext = createContext<{
  read: ReadOddsWallet; linked?: string; selection?: string; browser: boolean; usingBrowser: boolean; embedded?: boolean;
  positionEstimates?: Map<string, { price: number; at: string }>;
  useBrowser: (value: boolean) => void; rememberBrowser: () => void;
}>({ read: async () => null, browser: false, usingBrowser: false, useBrowser: () => {}, rememberBrowser: () => {} });

export function OddsWalletProvider({ profile, linked, privyAppId, walletProvider, privyWalletPending, children }: {
  profile?: string; linked?: string; privyAppId?: string; walletProvider?: "privy"; privyWalletPending?: true; children: ReactNode;
}) {
  const [browser, setBrowser] = useState(false);
  const [browserChoice, setBrowserChoice] = useState<string>();
  const usingBrowser = Boolean(linked && browserChoice === linked);
  const embedded = walletProvider === "privy" && !usingBrowser;
  const selected = profile ? profile + ":" + (usingBrowser ? "browser:" + linked : (embedded ? "privy:" : "") + (linked ?? "browser")) : undefined;
  const positionEstimates = useMemo(() => selected ? new Map<string, { price: number; at: string }>() : undefined, [selected]);
  const active = useRef(selected);
  const previousProfile = useRef(profile);

  useLayoutEffect(() => {
    active.current = selected;
    return () => { active.current = undefined; };
  }, [selected, profile]);

  useEffect(() => {
    if (previousProfile.current && !profile && privyAppId) {
      void import("./privy-wallet").then(({ endEmailSession }) => endEmailSession(privyAppId)).catch(() => {});
    }
    previousProfile.current = profile;
  }, [profile, privyAppId]);

  useEffect(() => {
    let alive = true;
    void browserOddsWallet().then(wallet => { if (alive) setBrowser(Boolean(wallet)); }).catch(() => {});
    return () => { alive = false; };
  }, [profile, linked]);

  const read = useCallback<ReadOddsWallet>(async () => {
    if (!selected || active.current !== selected || privyWalletPending) return null;
    const wallet = embedded ? linked && privyAppId ? (await import("./privy-wallet")).emailOddsWallet(privyAppId, linked) : null
      : linked && !usingBrowser ? walletForAddress(linked) : await browserOddsWallet();
    if (!wallet || active.current !== selected) return null;
    return { ...wallet, sign: async transaction => {
      if (active.current !== selected) throw new Error("The Odds wallet changed. Review the transaction again.");
      const signed = await wallet.sign(transaction);
      if (active.current !== selected) throw new Error("The Odds wallet changed. The transaction was not submitted.");
      return signed;
    } };
  }, [embedded, linked, privyAppId, privyWalletPending, selected, usingBrowser]);

  return <WalletContext.Provider value={{ read, linked, selection: selected, browser, usingBrowser, embedded, positionEstimates,
    useBrowser: (value) => setBrowserChoice(value ? linked : undefined), rememberBrowser: () => setBrowser(true) }}>{children}</WalletContext.Provider>;
}

export function useOddsWallet() { return useContext(WalletContext); }
