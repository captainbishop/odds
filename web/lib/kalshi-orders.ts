import { requestKalshiTrade } from "./kalshi-key-client.ts";
import type { MarketDetail } from "./types.ts";
import type { KalshiKeyConnection } from "./venue-connection.ts";
import { kalshiOrderBody, kalshiPriceAllowed, kalshiTicker, venueOrderId, venueQuantity, VenueOrderError } from "./venue-orders.ts";
import type { VenueOrder, VenueOrderInput, VenueOrdersPage } from "./venue-orders.ts";

export async function reviewKalshiOrder(account: KalshiKeyConnection, detail: MarketDetail, input: VenueOrderInput) {
  const ticker = detail.market.id;
  const [market, funds] = await Promise.all([
    requestKalshiTrade(account, "market", { ticker }),
    requestKalshiTrade(account, "balance"),
  ]);
  if (market.title !== detail.market.title || market.rulesVersion !== detail.rulesVersion) {
    throw new VenueOrderError("This Kalshi account uses different market terms. Choose a matching contract.");
  }
  const price = input.outcome === "yes" ? input.price : 10_000 - input.price;
  if (!kalshiPriceAllowed(market.ranges, price)) throw new VenueOrderError("Choose a limit on this market’s price increments.");
  if (input.action === "buy" && funds.balance < input.contracts * input.price / 10_000) {
    throw new VenueOrderError("This order exceeds your available Kalshi balance.");
  }
  return funds.balance as number;
}

type KalshiOrderRow = Record<string, unknown>;

function kalshiOrder(row: KalshiOrderRow): VenueOrder | null {
  if (!venueOrderId("Kalshi", row.order_id) || !kalshiTicker(row.ticker)) return null;
  const outcome = row.side === "yes" || row.side === "no" ? row.side : row.outcome_side;
  if (outcome !== "yes" && outcome !== "no") return null;
  const action = row.action === "buy" || row.action === "sell" ? row.action : null;
  const price = venueQuantity(outcome === "yes" ? row.yes_price_dollars : row.no_price_dollars);
  if (price === null || price <= 0 || price >= 1) return null;
  const status = row.status === "resting" ? "Open" : row.status === "executed" ? "Filled"
    : row.status === "canceled" ? "Canceled" : "Accepted";
  return { id: row.order_id, marketId: row.ticker, outcome, action, price,
    filled: venueQuantity(row.fill_count_fp), remaining: venueQuantity(row.remaining_count_fp), status };
}

export async function kalshiOrders(account: KalshiKeyConnection, ticker?: string, cursor?: string): Promise<VenueOrdersPage> {
  const data = await requestKalshiTrade(account, "orders", { ticker, cursor });
  if (!Array.isArray(data.orders)) throw new VenueOrderError("Kalshi did not return orders.");
  const orders = data.orders.flatMap((row: KalshiOrderRow | null) => {
    const order = row && kalshiOrder(row);
    return order && (!ticker || order.marketId === ticker) ? [order] : [];
  });
  return { orders, cursor: typeof data.cursor === "string" && data.cursor ? data.cursor : null };
}

export async function placeKalshiOrder(account: KalshiKeyConnection, detail: MarketDetail, input: VenueOrderInput, clientId: string): Promise<VenueOrder> {
  const ticker = detail.market.id;
  const order = { ticker, clientId, input, title: detail.market.title, rulesVersion: detail.rulesVersion };
  const payload = kalshiOrderBody(ticker, clientId, input);
  let result;
  try { result = await requestKalshiTrade(account, "place", order); }
  catch (error) {
    if (!(error instanceof VenueOrderError) || !error.uncertain) throw error;
    const data = await requestKalshiTrade(account, "orders", { ticker }).catch(() => null);
    const found = Array.isArray(data?.orders) ? data.orders.find((row: KalshiOrderRow | null) => row?.client_order_id === payload.client_order_id) : null;
    const matched = found?.ticker === ticker ? kalshiOrder(found) : null;
    if (matched) return { ...matched, action: input.action, outcome: input.outcome, price: input.price / 10_000 };
    throw new VenueOrderError("Kalshi did not confirm this order. Check orders and fills before placing another.", true);
  }
  const filled = venueQuantity(result.fill_count), remaining = venueQuantity(result.remaining_count);
  if (!venueOrderId("Kalshi", result.order_id) || result.client_order_id !== clientId || filled === null || remaining === null) {
    throw new VenueOrderError("Kalshi did not confirm this order. Check orders and fills before placing another.", true);
  }
  const immediate = input.action === "sell" || input.timeInForce === "fill_or_kill";
  if (input.timeInForce === "fill_or_kill" && filled !== 0 && filled !== input.contracts) {
    throw new VenueOrderError("Check Kalshi orders and fills. The venue returned an unexpected fill quantity.", true);
  }
  return { id: result.order_id, marketId: ticker, outcome: input.outcome, action: input.action, price: input.price / 10_000,
    filled, remaining, status: immediate ? (filled === input.contracts ? "Filled" : "Canceled")
      : remaining > 0 ? "Open" : filled === input.contracts ? "Filled" : "Accepted" };
}

export async function cancelKalshiOrder(account: KalshiKeyConnection, order: VenueOrder) {
  const response = await requestKalshiTrade(account, "cancel", { ticker: order.marketId, orderId: order.id });
  if (response.order_id !== order.id || !(Number(response.reduced_by) > 0)) throw new VenueOrderError("Refresh Kalshi orders to check the remaining quantity.");
}
