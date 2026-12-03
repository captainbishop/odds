"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { kalshiOrders, cancelKalshiOrder } from "../lib/kalshi-orders";
import { readKalshiKey } from "../lib/wallet-store";
import { VenueOrderError } from "../lib/venue-orders";
import type { VenueOrder, VenueOrdersPage } from "../lib/venue-orders";
import type { Venue } from "../lib/types";
import { cents } from "./display";
import { tradeAccountKey } from "./use-venue-account";
import type { TradeAccount } from "./use-venue-account";

export async function confirmTradeAccount(value: TradeAccount) {
  if (value.venue === "Polymarket") return value.account.assertActive();
  const current = await readKalshiKey();
  if (!current || current.id !== value.account.id || current.network !== value.account.network || !current.canTrade) {
    throw new VenueOrderError("Reconnect the Kalshi key used for this review.");
  }
}

export function VenueOrderFacts({ order, venue }: { order: VenueOrder; venue: Venue }) {
  return <><strong>{order.status}</strong>
    <p className="fine">{[order.action, order.outcome].filter(Boolean).join(" ")} · {cents(order.price)}{order.filled !== null && " · " + order.filled + (venue === "Polymarket" ? " matched" : " filled")}
      {order.remaining !== null && order.status === "Open" && " · " + order.remaining + " open"}</p>
    <small className="fine venue-order-id">{order.id}</small>
  </>;
}

export function VenueOrderPanel({ account, ticker, version = 0, onChange, marketLink }: {
  account: TradeAccount; ticker?: string; version?: number; onChange?: () => void; marketLink?: (marketId: string) => ReactNode;
}) {
  const [page, setPage] = useState<VenueOrdersPage | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancel, setCancel] = useState<VenueOrder | null>(null);
  const [opened, setOpened] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const lock = useRef(false);
  const canCancel = account.venue === "Polymarket" || account.account.canTrade;
  const connectionKey = tradeAccountKey(account);

  async function read(cursor?: string) {
    if (account.venue === "Kalshi") return kalshiOrders(account.account, ticker, cursor);
    return (await import("../lib/polymarket-trade")).polyOrders(account.account, ticker);
  }

  useEffect(() => {
    if (!opened) return;
    let active = true;
    setPage(null);
    setBusy(true);
    void read().then((value) => { if (active) setPage(value); })
      .catch(() => { if (active) setError("Couldn’t load venue orders. Refresh to try again."); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [opened, connectionKey, ticker, version, refresh]);

  async function cancelSelected(order: VenueOrder) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await confirmTradeAccount(account);
      if (account.venue === "Kalshi") await cancelKalshiOrder(account.account, order);
      else await (await import("../lib/polymarket-trade")).cancelPolyOrder(account.account, order);
      setRefresh((value) => value + 1);
      onChange?.();
    } catch (failure) {
      setError(failure instanceof VenueOrderError ? failure.message : "Couldn’t confirm cancellation. Refresh orders to check.");
    } finally { lock.current = false; setBusy(false); setCancel(null); }
  }

  async function loadMore(cursor: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const more = await read(cursor);
      setPage((value) => value && { orders: [...new Map([...value.orders, ...more.orders].map((order) => [order.id, order])).values()], cursor: more.cursor });
    } catch { setError("Couldn’t load more orders."); }
    finally { lock.current = false; setBusy(false); }
  }

  return <details className="venue-credential" onToggle={(event) => setOpened(event.currentTarget.open)}>
    <summary>{account.venue === "Polymarket" ? "Open orders on Polymarket" : "Orders on Kalshi"}</summary>
    <button type="button" className="text-button" disabled={busy} onClick={() => { setError(""); setRefresh((value) => value + 1); }}>Refresh orders</button>
    {busy && !page && <p role="status" className="fine">Checking orders…</p>}
    {error && <p className="fine" role="status">{error}</p>}
    {page && !page.orders.length && <p className="fine">No orders returned.</p>}
    {page?.orders.map((order) => <article className="venue-order-row" key={order.id}>
      {marketLink?.(order.marketId)}
      <VenueOrderFacts order={order} venue={account.venue}/>
      {canCancel && order.status === "Open" && (cancel?.id === order.id ? <div className="venue-order-actions">
        <button type="button" className="text-button" disabled={busy} onClick={() => { void cancelSelected(order); }}>Confirm cancel</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => setCancel(null)}>Keep order</button>
      </div> : <button type="button" className="text-button" disabled={busy} onClick={() => setCancel(order)}>Cancel order</button>)}
    </article>)}
    {page?.cursor && <button type="button" className="text-button" disabled={busy} onClick={() => { if (page.cursor) void loadMore(page.cursor); }}>More orders</button>}
    {account.venue === "Polymarket" && page && <p className="fine">Latest open orders. Fills appear in Portfolio activity.</p>}
  </details>;
}
