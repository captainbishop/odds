import type { Venue } from "./types.ts";

export type VenueOrderInput = { action: "buy" | "sell"; outcome: "yes" | "no"; contracts: number; price: number; timeInForce?: "fill_or_kill" };
export type VenueOrder = {
  id: string;
  marketId: string;
  outcome: string;
  action: "buy" | "sell" | null;
  price: number;
  filled: number | null;
  remaining: number | null;
  status: "Open" | "Matched" | "Filled" | "Canceled" | "Accepted";
};
export type VenueOrdersPage = { orders: VenueOrder[]; cursor: string | null };

export const venueOrderId = (venue: Venue, value: unknown): value is string =>
  typeof value === "string" && (venue === "Kalshi" ? /^[a-z0-9-]{12,80}$/i : /^0x[a-f0-9]{64}$/i).test(value);
export const kalshiTicker = (value: unknown): value is string => typeof value === "string" && /^[A-Z0-9][A-Z0-9.-]{0,159}$/.test(value);
export const polyCondition = (value: unknown): value is string => typeof value === "string" && /^0x[a-f0-9]{64}$/i.test(value);

export function venueQuantity(value: unknown) {
  if (typeof value === "number" || typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) {
    const amount = Number(value);
    if (Number.isFinite(amount) && amount >= 0) return amount;
  }
  return null;
}

// Store limit prices as ten-thousandths of one dollar to keep complements and ticks exact.
export function limitUnits(value: string) {
  if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const price = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return price > 0 && price < 10_000 ? price : null;
}

export function venueOrderInput(value: unknown): value is VenueOrderInput {
  const input = value as Partial<VenueOrderInput> | null;
  return !!input && (input.action === "buy" || input.action === "sell") && (input.outcome === "yes" || input.outcome === "no")
    && (input.timeInForce === undefined || input.timeInForce === "fill_or_kill" && input.action === "buy")
    && Number.isSafeInteger(input.contracts) && input.contracts! > 0 && input.contracts! <= 100_000
    && Number.isSafeInteger(input.price) && input.price! > 0 && input.price! < 10_000;
}

export function kalshiOrderBody(ticker: string, clientId: string, input: VenueOrderInput) {
  const bid = (input.action === "buy") === (input.outcome === "yes");
  const yesPrice = input.outcome === "yes" ? input.price : 10_000 - input.price;
  return { ticker, client_order_id: clientId, side: bid ? "bid" : "ask", count: input.contracts.toFixed(2),
    price: (yesPrice / 10_000).toFixed(4), time_in_force: input.timeInForce ?? (input.action === "sell" ? "immediate_or_cancel" : "good_till_canceled"),
    self_trade_prevention_type: "taker_at_cross",
    cancel_order_on_pause: true, ...(input.action === "sell" && { reduce_only: true }) };
}

export function kalshiPriceAllowed(ranges: unknown, yesPrice: number) {
  if (!Array.isArray(ranges)) return false;
  return ranges.some((range) => {
    const [start, end, step] = [range?.start, range?.end, range?.step].map(venueQuantity).map((value) =>
      value === null ? NaN : Math.round(value * 10_000));
    return step > 0 && yesPrice >= start && yesPrice <= end && (yesPrice - start) % step === 0;
  });
}

export class VenueOrderError extends Error {
  readonly uncertain: boolean;
  constructor(message: string, uncertain = false) {
    super(message);
    this.uncertain = uncertain;
  }
}
