"use client";

import { useRef, useState } from "react";
import { placeKalshiOrder, reviewKalshiOrder } from "../lib/kalshi-orders";
import type { Market, Venue } from "../lib/types";
import type { CompareRequest, VenueComparison, VenueQuote } from "../lib/venue-comparison";
import { kalshiTicker, polyCondition, VenueOrderError } from "../lib/venue-orders";
import type { VenueOrder, VenueOrderInput } from "../lib/venue-orders";
import { cents } from "./display";
import { MarketPicker } from "./market-picker";
import type { MarketChoice } from "./market-picker";
import { PositionReviewDialog } from "./position-review-dialog";
import { useMarketDirectory } from "./use-market-directory";
import { tradeAccountKey, tradeAccountLabel, useVenueAccount } from "./use-venue-account";
import type { TradeAccount } from "./use-venue-account";
import { KalshiKeyImport, PolymarketWalletConnect } from "./venue-account-connect";
import { confirmTradeAccount, VenueOrderFacts, VenueOrderPanel } from "./venue-order-panel";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 5 });
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 5 });
const money = (value: number, venue: Venue) => venue === "Kalshi" ? usd.format(value) : decimal.format(value) + " pUSD";

async function readComparison({ kalshi, polymarket, outcome, contracts }: CompareRequest): Promise<VenueComparison> {
  const params = new URLSearchParams({ kalshi, polymarket, outcome, contracts: String(contracts) });
  const response = await fetch("/api/venue-comparison?" + params, { cache: "no-store", signal: AbortSignal.timeout(23_000) });
  if (!response.ok) throw new VenueOrderError("Couldn’t load both venue contracts. Check the selected markets and try again.");
  return response.json();
}

async function verifyRoute(comparison: VenueComparison, accepted: VenueQuote) {
  const latest = await readComparison(comparison);
  const current = latest.quotes.find(({ detail }) => detail.market.venue === accepted.detail.market.venue);
  if (latest.status !== "ready" || Date.now() >= latest.expiresAt || !current ||
      current.detail.rulesVersion !== accepted.detail.rulesVersion || current.detail.market.id !== accepted.detail.market.id ||
      current.detail.market.title !== accepted.detail.market.title || current.detail.market.closeAt !== accepted.detail.market.closeAt ||
      JSON.stringify(current.detail.resolutionSources) !== JSON.stringify(accepted.detail.resolutionSources) ||
      JSON.stringify(current.detail.venueOutcomes) !== JSON.stringify(accepted.detail.venueOutcomes) ||
      current.limit > accepted.limit || current.total > accepted.total || current.maxEstimate > accepted.maxEstimate) {
    throw new VenueOrderError("The price, available size, or settlement terms changed. Compare again.");
  }
  return current;
}

export function VenueComparisonTicket({ market, initialOutcome }: { market: Market; initialOutcome: CompareRequest["outcome"] }) {
  const other = market.venue === "Kalshi" ? "Polymarket" : "Kalshi";
  const directory = useMarketDirectory(true, other);
  const choices = [...new Map(directory.loaded.flatMap((page) => page.markets)
    .filter(({ venue }) => venue === other).map((choice) => [choice.id, choice])).values()];
  const [choice, setChoice] = useState<MarketChoice>();
  const [identifier, setIdentifier] = useState("");
  const [outcome, setOutcome] = useState(initialOutcome);
  const [size, setSize] = useState("");
  const [comparison, setComparison] = useState<VenueComparison | null>(null);
  const [selected, setSelected] = useState<Venue | null>(null);
  const [review, setReview] = useState<{ quote: VenueQuote; account: TradeAccount; input: VenueOrderInput; clientId: string } | null>(null);
  const [receipt, setReceipt] = useState<VenueOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const lock = useRef(false);
  const account = useVenueAccount(selected ?? market.venue);
  const canTrade = account && (account.venue === "Polymarket" || account.account.canTrade && account.account.network === "live");
  const target = (choice?.id ?? identifier).trim();
  const kalshi = market.venue === "Kalshi" ? market.id : target;
  const polymarket = market.venue === "Polymarket" ? market.id : target;
  const contracts = /^\d{1,6}$/.test(size) ? Number(size) : 0;
  const valid = kalshiTicker(kalshi) && polyCondition(polymarket) && contracts > 0 && contracts <= 100_000;
  const activeQuote = comparison?.quotes.find(({ detail }) => detail.market.venue === selected);

  function clearQuote() {
    setComparison(null);
    setSelected(null);
    setReview(null);
    setError("");
    setReceipt(null);
  }

  async function compare() {
    if (lock.current || !valid || uncertain) return;
    lock.current = true;
    clearQuote();
    setBusy(true);
    try {
      setComparison(await readComparison({ kalshi, polymarket, outcome, contracts }));
    } catch (error) {
      setError(error instanceof VenueOrderError ? error.message : "Couldn’t compare prices. Try again.");
    } finally { lock.current = false; setBusy(false); }
  }

  async function reviewOrder() {
    if (lock.current || !comparison || !activeQuote || !account || !canTrade || uncertain) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await confirmTradeAccount(account);
      const quote = await verifyRoute(comparison, activeQuote);
      const input: VenueOrderInput = { action: "buy", outcome, contracts, price: quote.limit, timeInForce: "fill_or_kill" };
      const balance = account.venue === "Kalshi" ? await reviewKalshiOrder(account.account, quote.detail, input)
        : await (await import("../lib/polymarket-trade")).reviewPolyOrder(account.account, quote.detail, input);
      if (balance < quote.maxEstimate) throw new VenueOrderError("The estimated cost at your limit exceeds this account’s available balance.");
      setReview({ quote, account, input, clientId: crypto.randomUUID() });
    } catch (error) {
      setError(error instanceof VenueOrderError ? error.message : "Couldn’t verify this venue account. Try again.");
    } finally { lock.current = false; setBusy(false); }
  }

  async function confirmOrder() {
    if (lock.current || !comparison || !review || !account || tradeAccountKey(review.account) !== tradeAccountKey(account) || uncertain) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await confirmTradeAccount(review.account);
      await verifyRoute(comparison, review.quote);
      const order = review.account.venue === "Kalshi"
        ? await placeKalshiOrder(review.account.account, review.quote.detail, review.input, review.clientId)
        : await (await import("../lib/polymarket-trade")).placePolyOrder(review.account.account, review.quote.detail, review.input, async () => {
          await verifyRoute(comparison, review.quote);
        });
      setReview(null);
      setReceipt(order);
    } catch (error) {
      setReview(null);
      setComparison(null);
      if (error instanceof VenueOrderError && error.uncertain) setUncertain(true);
      setError(error instanceof VenueOrderError ? error.message : "Couldn’t complete the reviewed order.");
    } finally { lock.current = false; setBusy(false); }
  }

  return <section className="perp-ticket venue-comparison" aria-label="Compare venues">
    <div className="perp-heading"><h2>Compare venues</h2></div>
    <form onSubmit={(event) => { event.preventDefault(); void compare(); }}>
      {busy ? <p className="fine">{choice?.title ?? (target || "Checking both venues…")}</p> :
        <MarketPicker label={other + " contract"} placeholder={"Choose a " + other + " market"} value={choice}
          markets={choices} onChange={(value) => { setChoice(value); setIdentifier(""); clearQuote(); }}/>}
      <div className="venue-order-actions">
        {directory.hasMore && <button className="text-button" type="button" disabled={busy || directory.loadingMore}
          onClick={() => { void directory.loadMore(!directory.canLoadMore); }}>{directory.loadingMore ? "Loading…" : "More markets"}</button>}
      </div>
      {!choice && <details>
        <summary>Enter market ID</summary>
        <label className="perp-input"><span>{other} market ID</span><span className="perp-quantity">
          <input type="text" value={identifier} onChange={({ target }) => { setIdentifier(target.value); clearQuote(); }}
            disabled={busy} autoComplete="off" spellCheck={false} maxLength={160}/>
        </span></label>
      </details>}
      <div className="perp-side" role="group" aria-label="Compare outcome">
        {(["yes", "no"] as const).map((side) => <button key={side} type="button" aria-pressed={outcome === side}
          disabled={busy} onClick={() => { setOutcome(side); clearQuote(); }}><strong>{side === "yes" ? "Yes" : "No"}</strong></button>)}
      </div>
      <label className="perp-input"><span>Payout if correct</span><span className="perp-quantity">
        <input type="text" inputMode="numeric" placeholder="0" value={size} maxLength={6} disabled={busy}
          onChange={({ target }) => { setSize(target.value); clearQuote(); }}/>
        <span>USD / pUSD</span>
      </span></label>
      <button className="primary-button perp-review" type="submit" disabled={!valid || busy || uncertain}>
        {busy && !comparison ? "Checking venues…" : comparison ? "Refresh quotes" : "Compare prices"}
      </button>
      {(directory.error || directory.pageError) && !choice && <p className="fine" role="status">Market search is temporarily unavailable. You can enter the market ID.</p>}
    </form>
    {comparison && <>
      {comparison.status === "different" && <p className="fine" role="status">Odds couldn’t verify matching payout terms. Review both rules.</p>}
      {comparison.status === "unavailable" && <p className="fine" role="status">Both venues need current prices, fee data, and enough depth for this size.</p>}
      {comparison.status === "ready" && <p className="fine">Fee estimates compare USD and pUSD at face value. Each venue charges in its own currency.</p>}
      {comparison.quotes.map((quote, index) => {
        const venue = quote.detail.market.venue;
        return <div className="venue-order-row" key={venue}>
          <div className="venue-quote-heading"><strong>{venue}</strong><strong>{money(quote.total, venue)}</strong></div>
          <p className="fine">{index === 0 && quote.total < comparison.quotes[1].total ? "Lowest estimate · " : ""}{money(quote.fee, venue)} estimated fee · limit {cents(quote.limit / 10_000)}</p>
          <button className="text-button" type="button" aria-pressed={selected === venue} disabled={busy || uncertain}
            onClick={() => { setSelected(venue); setError(""); setReceipt(null); }}>Choose {venue}</button>
        </div>;
      })}
      <details>
        <summary>Settlement terms</summary>
        {comparison.markets.map(({ title, rules, closeAt, label }, index) => <div key={index} className="venue-order-row">
          <strong>{index === 0 ? "Kalshi" : "Polymarket"} · {title}{label && " · " + label}</strong>
          {closeAt && <p className="fine">Closes {new Date(closeAt).toLocaleString()}</p>}
          <p className="fine venue-rules">{rules || "Rules unavailable"}</p>
        </div>)}
      </details>
      {activeQuote && selected && !receipt && (!canTrade
        ? selected === "Polymarket" ? <PolymarketWalletConnect/> : <>
          <p className="fine">Connect a live Kalshi trading account to use this route.</p><KalshiKeyImport trading/>
        </>
        : <button className="primary-button perp-review" type="button" disabled={busy || uncertain}
          onClick={() => { void reviewOrder(); }}>Review {selected} order</button>)}
    </>}
    {receipt && selected && <section className="venue-order-row" aria-label="Order receipt"><VenueOrderFacts order={receipt} venue={selected}/></section>}
    {uncertain && account && <><VenueOrderPanel account={account}/><button className="text-button" type="button"
      onClick={() => { setUncertain(false); setError(""); }}>I checked the venue. Start a new order</button></>}
    {!review && error && <p className="fine" role="status">{error}</p>}
    {review && <PositionReviewDialog market={review.quote.detail.market} mode={tradeAccountLabel(review.account)} busy={busy}
      close={() => { if (!lock.current) setReview(null); }}>
      <dl className="ticket perp-breakdown">
        <div><dt>Order</dt><dd>Buy {outcome === "yes" ? "Yes" : "No"} · {contracts} units</dd></div>
        <div><dt>Estimated cost</dt><dd>{money(review.quote.total, review.account.venue)}</dd></div>
        <div><dt>Included fee estimate</dt><dd>{money(review.quote.fee, review.account.venue)}</dd></div>
        <div><dt>Price limit</dt><dd>{cents(review.input.price / 10_000)}</dd></div>
        <div><dt>Estimated cost at limit</dt><dd>{money(review.quote.maxEstimate, review.account.venue)}</dd></div>
      </dl>
      <p className="fine">Fill or kill. The venue cancels this order if it can’t fill it immediately at your limit or better.</p>
      <button className="primary-button perp-review" type="button" disabled={busy || !account || tradeAccountKey(account) !== tradeAccountKey(review.account)}
        onClick={() => { void confirmOrder(); }}>{busy ? "Checking route…" : review.account.venue === "Polymarket" ? "Sign and submit" : "Place Kalshi order"}</button>
    </PositionReviewDialog>}
  </section>;
}
