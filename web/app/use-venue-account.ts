"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { localKalshiConnection } from "../lib/portfolio";
import type { Venue } from "../lib/types";
import type { KalshiKeyConnection } from "../lib/venue-connection";
import type { PolyAccount } from "../lib/polymarket-trade";

let polyAccount: PolyAccount | null = null;
const changed = new EventTarget();
const subscribe = (callback: () => void) => {
  changed.addEventListener("change", callback);
  return () => changed.removeEventListener("change", callback);
};

export function setPolyAccount(account: PolyAccount | null) {
  polyAccount?.dispose();
  polyAccount = account;
  changed.dispatchEvent(new Event("change"));
}

export function usePolyAccount() {
  return useSyncExternalStore(subscribe, () => polyAccount, () => null);
}

export type TradeAccount = { venue: "Polymarket"; account: PolyAccount } | { venue: "Kalshi"; account: KalshiKeyConnection };

export function useVenueAccount(venue: Venue): TradeAccount | null {
  const poly = usePolyAccount();
  const [kalshi, setKalshi] = useState<KalshiKeyConnection>();
  useEffect(() => {
    if (venue !== "Kalshi") return;
    let active = true;
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("odds-kalshi");
    const load = () => { void localKalshiConnection().then((key) => { if (active) setKalshi(key); }); };
    load();
    channel?.addEventListener("message", load);
    window.addEventListener("odds-kalshi-connection-changed", load);
    return () => {
      active = false;
      channel?.close();
      window.removeEventListener("odds-kalshi-connection-changed", load);
    };
  }, [venue]);
  return venue === "Polymarket" ? (poly && { venue, account: poly }) : (kalshi ? { venue, account: kalshi } : null);
}

export function notifyKalshiConnection() {
  window.dispatchEvent(new Event("odds-kalshi-connection-changed"));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("odds-kalshi");
    channel.postMessage("change");
    channel.close();
  }
}

export function tradeAccountKey(value: TradeAccount) {
  return value.venue === "Polymarket" ? value.account.address : value.account.network + ":" + value.account.id;
}

export function tradeAccountLabel(value: TradeAccount) {
  return value.venue === "Polymarket" ? value.account.address.slice(0, 7) + "…" + value.account.address.slice(-5)
    : (value.account.network === "demo" ? "Demo" : "Live") + " · key ending " + value.account.id.slice(-6);
}
