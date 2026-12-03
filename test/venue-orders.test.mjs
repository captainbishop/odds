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
