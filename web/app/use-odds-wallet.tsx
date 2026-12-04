"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { browserOddsWallet, walletForAddress } from "../lib/odds-wallet";
import type { ReadOddsWallet } from "../lib/odds-wallet";

const WalletContext = createContext<{
  read: ReadOddsWallet; linked?: string; selection?: string; browser: boolean; usingBrowser: boolean;
  useBrowser: (value: boolean) => void; rememberBrowser: () => void;
}>({ read: async () => null, browser: false, usingBrowser: false, useBrowser: () => {}, rememberBrowser: () => {} });

export function OddsWalletProvider({ profile, linked, children }: { profile?: string; linked?: string; children: ReactNode }) {
  const [browser, setBrowser] = useState(false);
  const [browserChoice, setBrowserChoice] = useState<string>();
  const usingBrowser = Boolean(linked && browserChoice === linked);
  const selected = profile ? profile + ":" + (usingBrowser ? "browser:" + linked : linked ?? "browser") : undefined;
  const active = useRef(selected);

  useLayoutEffect(() => {
    active.current = selected;
    return () => { active.current = undefined; };
  }, [selected, profile]);

  useEffect(() => {
    let alive = true;
    void browserOddsWallet().then(wallet => { if (alive) setBrowser(Boolean(wallet)); }).catch(() => {});
    return () => { alive = false; };
  }, [profile, linked]);

  const read = useCallback<ReadOddsWallet>(async () => {
    if (!selected || active.current !== selected) return null;
    const wallet = linked && !usingBrowser ? walletForAddress(linked) : await browserOddsWallet();
    if (!wallet || active.current !== selected) return null;
    return { ...wallet, sign: async transaction => {
      if (active.current !== selected) throw new Error("The Odds wallet changed. Review the transaction again.");
      const signed = await wallet.sign(transaction);
      if (active.current !== selected) throw new Error("The Odds wallet changed. The transaction was not submitted.");
      return signed;
    } };
  }, [linked, selected, usingBrowser]);

  return <WalletContext.Provider value={{ read, linked, selection: selected, browser, usingBrowser,
    useBrowser: (value) => setBrowserChoice(value ? linked : undefined), rememberBrowser: () => setBrowser(true) }}>{children}</WalletContext.Provider>;
}

export function useOddsWallet() { return useContext(WalletContext); }
