import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { POST } from "../web/app/api/portfolio/kalshi-trade/route.ts";
import { kalshiOrderBody, kalshiPriceAllowed, limitUnits } from "../web/lib/venue-orders.ts";

test("venue limits preserve sub-cent ticks and Kalshi complements", () => {
  assert.equal(limitUnits("38.75"), 3875);
  assert.equal(limitUnits("38.751"), null);
  assert.equal(kalshiPriceAllowed([{start:"0.0100",end:"0.9900",step:"0.0100"}], 3875), false);
  assert.equal(kalshiPriceAllowed([{start:"0.0100",end:"0.9900",step:"0.0025"}], 3875), true);
  const input = { action: "buy", outcome: "no", contracts: 7, price: 3875 };
  const buy = kalshiOrderBody("KXTEST", "client", input);
  assert.deepEqual([buy.side, buy.count, buy.price, buy.reduce_only], ["ask", "7.00", "0.6125", undefined]);
  const sell = kalshiOrderBody("KXTEST", "client", { ...input, action: "sell" });
  assert.deepEqual([sell.side, sell.price, sell.time_in_force, sell.reduce_only], ["bid", "0.6125", "immediate_or_cancel", true]);
});

test("Kalshi trade forwards a scoped signed request only for the reviewed market", async (context) => {
  const orders = [];
  const mock = context.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.hostname, "external-api.demo.kalshi.co");
    if (url.pathname.endsWith("/markets/KXTEST")) {
      return Response.json({market:{ticker:"KXTEST",title:"Example",status:"active",rules_primary:"Reviewed rules",
        price_ranges:[{start:"0.01",end:"0.99",step:"0.01"}]}});
    }
    orders.push({ url, init });
    return Response.json({order_id:"c03c1c7a-f4ef-4f0d-8b9a-9e53c61f1a0d"}, {status:201});
  });
  const request = (value, headers = {}) => new Request("http://localhost/api/portfolio/kalshi-trade", {
    method: "POST", headers: {"Content-Type":"application/json",...headers}, body: JSON.stringify(value),
  });
  const body = {
    operation:"place", network:"demo", ticker:"KXTEST", id:"qa-key-fixture",
    timestamp:Date.now().toString(), signature:"a".repeat(86) + "==",
    clientId:"d03c1c7a-f4ef-4f0d-8b9a-9e53c61f1a0d", title:"Example",
    rulesVersion:createHash("sha256").update("Reviewed rules").digest("hex"),
    input:{action:"buy",outcome:"no",contracts:7,price:3800},
  };
  assert.equal((await POST(request(body, {"Sec-Fetch-Site":"cross-site"}))).status, 403);
  assert.equal(mock.mock.calls.length, 0);
  assert.equal((await POST(request({...body,rulesVersion:"0".repeat(64)}))).status, 409);
  assert.equal((await POST(request({...body,input:{...body.input,price:3875}}))).status, 422);
  assert.equal(orders.length, 0);
  assert.equal((await POST(request(body))).status, 200);
  assert.equal(orders[0].url.pathname, "/trade-api/v2/portfolio/events/orders");
  assert.equal(orders[0].init.headers["KALSHI-ACCESS-SIGNATURE"], body.signature);
  assert.deepEqual(JSON.parse(orders[0].init.body), {ticker:"KXTEST", client_order_id:body.clientId, side:"ask",
    count:"7.00", price:"0.6200", time_in_force:"good_till_canceled",
    self_trade_prevention_type:"taker_at_cross", cancel_order_on_pause:true, subaccount:0, exchange_index:0});
  await POST(request({...body,operation:"cancel",orderId:"c03c1c7a-f4ef-4f0d-8b9a-9e53c61f1a0d"}));
  assert.equal(orders[1].init.method, "DELETE");
  assert.equal(orders[1].url.searchParams.get("market_ticker"), "KXTEST");
  assert.equal(orders[1].url.pathname, "/trade-api/v2/portfolio/events/orders/c03c1c7a-f4ef-4f0d-8b9a-9e53c61f1a0d");
});

test("a routed Kalshi buy can only use fill-or-kill on the live venue", async (context) => {
  const orders = [];
  context.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.hostname, "external-api.kalshi.com");
    if (url.pathname.endsWith("/markets/KXTEST")) {
      return Response.json({ market: {ticker:"KXTEST",title:"Example",status:"active",rules_primary:"Reviewed rules",
        price_ranges:[{start:"0.01",end:"0.99",step:"0.01"}]} });
    }
    orders.push(JSON.parse(init.body));
    return Response.json({ order_id:"c03c1c7a-f4ef-4f0d-8b9a-9e53c61f1a0d" });
  });
  const request = (value) => new Request("http://localhost/api/portfolio/kalshi-trade", {
    method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(value),
  });
  const body = {
    operation:"place", network:"live", ticker:"KXTEST", id:"qa-key-fixture",
    timestamp:Date.now().toString(), signature:"a".repeat(86) + "==",
    clientId:"d03c1c7a-f4ef-4f0d-8b9a-9e53c61f1a0d", title:"Example",
    rulesVersion:createHash("sha256").update("Reviewed rules").digest("hex"),
    input:{action:"buy",outcome:"no",contracts:7,price:3800,timeInForce:"fill_or_kill"},
  };
  assert.equal((await POST(request({...body,network:"demo"}))).status, 400);
  assert.equal((await POST(request({...body,input:{...body.input,action:"sell"}}))).status, 400);
  assert.equal(orders.length, 0);
  assert.equal((await POST(request(body))).status, 200);
  assert.equal(orders[0].time_in_force, "fill_or_kill");
  assert.equal(orders[0].price, "0.6200");
  assert.equal(orders[0].count, "7.00");
});

test("a routed Polymarket order cannot post after confirmation if the updated route is unavailable", async (context) => {
  const { placePolyOrder } = await import("../web/lib/polymarket-trade.ts");
  const id = "0x" + "2".repeat(64);
  const orderId = "0x" + "3".repeat(64);
  const address = "0x" + "4".repeat(40);
  const actions = [];
  context.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).pathname, "/api/geoblock");
    return Response.json({ blocked: false });
  });
  const account = { address, assertActive: async () => {}, client: {
    getBalanceAllowance: async () => ({ balance:"25000000" }),
    getOrderBook: async () => ({ market:id, asset_id:"123", tick_size:"0.01", min_order_size:"5" }),
    createOrder: async () => {
      actions.push("sign");
      return { maker:address, tokenId:"123", side:"BUY", makerAmount:"4100000", takerAmount:"10000000" };
    },
    postOrder: async (_signed, orderType) => {
      actions.push(orderType);
      return { success:true, orderID:orderId, status:"matched" };
    },
    getOrder: async () => null,
  } };
  const detail = { market:{ id }, venueOutcomes:{ yes:{ token:"123" } } };
  const input = { action:"buy", outcome:"yes", contracts:10, price:4100, timeInForce:"fill_or_kill" };
  await assert.rejects(placePolyOrder(account, detail, input, async () => {
    actions.push("verify");
    throw new Error("Route changed");
  }), /Route changed/);
  assert.deepEqual(actions, ["sign","verify"]);

  actions.length = 0;
  assert.equal((await placePolyOrder(account, detail, input, async () => { actions.push("verify"); })).status, "Matched");
  assert.deepEqual(actions, ["sign","verify","FOK"]);
});
