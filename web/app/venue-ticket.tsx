"use client";

import { useRef, useState } from "react";
import { placeKalshiOrder, reviewKalshiOrder } from "../lib/kalshi-orders";
import type { PositionDraft } from "../lib/position-intent";
import type { MarketDetail } from "../lib/types";
import { limitUnits, venueOrderInput, VenueOrderError } from "../lib/venue-orders";
import { sizeForDollars } from "../lib/trade-size";
import type { VenueOrder, VenueOrderInput } from "../lib/venue-orders";
import { cents } from "./display";
import { PositionReviewDialog } from "./position-review-dialog";
import { KalshiKeyImport, PolymarketWalletConnect } from "./venue-account-connect";
import { tradeAccountKey, tradeAccountLabel, useVenueAccount } from "./use-venue-account";
import type { TradeAccount } from "./use-venue-account";
import { confirmTradeAccount, VenueOrderFacts, VenueOrderPanel } from "./venue-order-panel";

const currency = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

export function VenueTicket({ detail, direction, quantity }: {
  detail: MarketDetail; direction: PositionDraft["side"]; quantity: number | null;
}) {
  const account = useVenueAccount(detail.market.venue);
  if (!account || account.venue === "Kalshi" && !account.account.canTrade) return <div className="perp-ticket">
    <div className="perp-heading"><h2>{detail.market.venue} order</h2></div>
    {detail.market.venue === "Polymarket" ? <PolymarketWalletConnect/> : <KalshiKeyImport trading/>}
  </div>;
  return <ConnectedTicket key={tradeAccountKey(account) + ":" + detail.market.id} detail={detail} account={account} direction={direction} quantity={quantity}/>;
}

function ConnectedTicket({ detail, direction, quantity, account }: {
  detail: MarketDetail; direction: PositionDraft["side"]; quantity: number | null; account: TradeAccount;
}) {
  const [action, setAction] = useState<VenueOrderInput["action"]>("buy");
  const [outcome, setOutcome] = useState<VenueOrderInput["outcome"]>(() => {
    const primary = detail.market.outcome.toLowerCase() === "no" ? "no" : "yes";
    return direction === "down" ? (primary === "yes" ? "no" : "yes") : primary;
  });
  const [size, setSize] = useState(quantity?.toString() ?? "");
  const [sizing, setSizing] = useState<"amount" | "units">(quantity ? "units" : "amount");
  const [price, setPrice] = useState("");
  const [review, setReview] = useState<{ detail: MarketDetail; input: VenueOrderInput; balance: number; clientId: string } | null>(null);
  const [receipt, setReceipt] = useState<VenueOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const lock = useRef(false);
  const amountUnit = account.venue === "Kalshi" ? "USD" : "pUSD";
  const unit = account.venue === "Kalshi" ? "contracts" : "shares";
  const marketOpen = !detail.marketClosed && Boolean(detail.rules) && (account.venue === "Kalshi" || Boolean(detail.venueOutcomes));
  const limit = limitUnits(price);
  const input = { action, outcome, contracts: action === "buy" && sizing === "amount" ? sizeForDollars(size, limit) : /^\d{1,6}$/.test(size) ? Number(size) : 0, price: limit };
  const valid = venueOrderInput(input);

  async function reviewOrder() {
    if (!valid || lock.current || !marketOpen || uncertain) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await confirmTradeAccount(account);
      const balance = account.venue === "Kalshi" ? await reviewKalshiOrder(account.account, detail, input)
        : await (await import("../lib/polymarket-trade")).reviewPolyOrder(account.account, detail, input);
      setReview({ detail, input, balance, clientId: crypto.randomUUID() });
    } catch (failure) {
      setError(failure instanceof VenueOrderError ? failure.message : "Couldn’t verify this account and limit. Try again.");
    } finally { lock.current = false; setBusy(false); }
  }

  async function confirmOrder() {
    if (!review || lock.current || uncertain) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await confirmTradeAccount(account);
      if (!marketOpen || review.detail.rulesVersion !== detail.rulesVersion || review.detail.market.id !== detail.market.id ||
          review.detail.market.title !== detail.market.title ||
          JSON.stringify(review.detail.venueOutcomes) !== JSON.stringify(detail.venueOutcomes)) {
        setReview(null);
        throw new VenueOrderError("The market changed. Review the order again.");
      }
      const placed = account.venue === "Kalshi" ? await placeKalshiOrder(account.account, review.detail, review.input, review.clientId)
        : await (await import("../lib/polymarket-trade")).placePolyOrder(account.account, review.detail, review.input);
      setReceipt(placed);
      setVersion((value) => value + 1);
      setReview(null);
    } catch (failure) {
      if (failure instanceof VenueOrderError && failure.uncertain) {
        setUncertain(true);
        setReview(null);
        setVersion((value) => value + 1);
      }
      setError(failure instanceof VenueOrderError ? failure.message : "Signing didn’t finish. Check the wallet prompt and try again.");
    } finally { lock.current = false; setBusy(false); }
  }

  return <div className="perp-ticket">
    <div className="perp-heading"><h2>{account.venue} order</h2><span>{tradeAccountLabel(account)}</span></div>
    <div className="perp-sizes" role="group" aria-label="Order action">
      {(["buy", "sell"] as const).map((item) => <button type="button" key={item} aria-pressed={action === item} disabled={busy}
        onClick={() => { if (action !== item) { setAction(item); setSize(""); } }}>{item === "buy" ? "Buy" : "Sell"}</button>)}
    </div>
    <div className="perp-side" role="group" aria-label="Venue outcome">
      {(["yes", "no"] as const).map((item) => <button type="button" key={item} aria-pressed={outcome === item} disabled={busy}
        onClick={() => setOutcome(item)}><strong>{item === "yes" ? "Yes" : "No"}</strong></button>)}
    </div>
    <label className="perp-input"><span>{action === "buy" && sizing === "amount" ? "Amount before fees" : "Size"}</span><span className="perp-quantity">
      <input type="text" inputMode={action === "buy" && sizing === "amount" ? "decimal" : "numeric"} value={size} placeholder="0" maxLength={11}
        disabled={busy} onChange={(event) => setSize(event.target.value)}/>
      <span>{action === "buy" && sizing === "amount" ? amountUnit : unit}</span>
    </span></label>
    {action === "buy" && <button className="text-button size-switch" type="button" disabled={busy} onClick={() => {
      setSizing(sizing === "amount" ? "units" : "amount"); setSize("");
    }}>{sizing === "amount" ? "Size by " + unit : "Size by amount"}</button>}
    <label className="perp-input"><span>Limit price</span><span className="perp-quantity">
      <input type="text" placeholder="0" inputMode="decimal" maxLength={5} value={price} disabled={busy} onChange={(event) => setPrice(event.target.value)}/>
      <span>¢</span>
    </span></label>
    {valid && <dl className="ticket perp-breakdown">
      <div><dt>{action === "buy" ? "Max cost before fees" : "If fully filled at limit"}</dt>
        <dd>{currency.format(input.contracts * input.price / 10_000)} {amountUnit}</dd></div>
    </dl>}
    {!marketOpen && <p className="fine" role="status">Venue trading is unavailable for this contract.</p>}
    {!review && error && <p className="fine" role="status">{error}</p>}
    <button className="primary-button perp-review" type="button" disabled={!marketOpen || !valid || busy || uncertain} onClick={() => { void reviewOrder(); }}>
      {busy && !review ? "Checking order…" : "Review limit order"}
    </button>
    {receipt && <section aria-label="Order receipt" className="venue-order-row"><VenueOrderFacts order={receipt} venue={account.venue}/></section>}
    <VenueOrderPanel account={account} ticker={detail.market.id} version={version} onChange={() => setReceipt(null)}/>
    {uncertain && <button className="text-button" type="button" onClick={() => { setUncertain(false); setError(""); }}>I checked the venue. Start a new order</button>}
    {review && <PositionReviewDialog market={review.detail.market} mode={tradeAccountLabel(account)} busy={busy} close={() => { setReview(null); setError(""); }}>
      <dl className="ticket perp-breakdown">
        <div><dt>Order</dt><dd>{review.input.action === "buy" ? "Buy" : "Sell"} {review.input.outcome === "yes" ? "Yes" : "No"} · {review.input.contracts} {unit}</dd></div>
        <div><dt>Limit</dt><dd>{cents(review.input.price / 10_000)}</dd></div>
        <div><dt>{review.input.action === "buy" ? "Maximum cost before fees" : "Proceeds at limit if fully filled"}</dt>
          <dd>{currency.format(review.input.price * review.input.contracts / 10_000)} {amountUnit}</dd></div>
        <div><dt>Venue balance</dt><dd>{currency.format(review.balance)} {amountUnit}</dd></div>
      </dl>
      <p className="fine">{account.venue === "Kalshi" && review.input.action === "sell"
        ? "Closes up to this size at your limit or better. Any unfilled quantity is canceled."
        : "Open until filled or canceled."} {account.venue} applies its own fees.</p>
      {error && <p className="fine" role="status">{error}</p>}
      <button type="button" className="primary-button perp-review" disabled={busy} onClick={() => { void confirmOrder(); }}>
        {busy ? "Sending order…" : account.venue === "Polymarket" ? "Sign and place order" : "Place Kalshi order"}
      </button>
    </PositionReviewDialog>}
  </div>;
}
