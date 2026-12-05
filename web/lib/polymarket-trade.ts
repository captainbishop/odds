import { AssetType, Chain, ClobClient, OrderType, Side, SignatureTypeV2 } from "@polymarket/clob-client-v2";
import type { OpenOrder } from "@polymarket/clob-client-v2";
import { createPublicClient, createWalletClient, custom, getAddress, http, parseAbi } from "viem";
import type { EIP1193Provider } from "viem";
import { polygon } from "viem/chains";
import type { MarketDetail } from "./types.ts";
import { polyCondition, venueOrderId, venueQuantity, VenueOrderError } from "./venue-orders.ts";
import type { VenueOrder, VenueOrderInput, VenueOrdersPage } from "./venue-orders.ts";

type BrowserWallet = EIP1193Provider & { removeListener: EIP1193Provider["removeListener"] };
export type PolyAccount = { address: string; client: ClobClient; assertActive: () => Promise<void>; dispose: () => void };
const clob = "https://clob.polymarket.com";
const options = { host: clob, chain: Chain.POLYGON, useServerTime: true };
const ownerAbi = parseAbi(["function owner() view returns (address)", "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)"]);

export async function connectPolyWallet(profileWallet: string, invalidate: () => void): Promise<PolyAccount> {
  const provider = (window as Window & { ethereum?: BrowserWallet }).ethereum;
  if (!provider) throw new VenueOrderError("Open Odds in a browser with the wallet that signs for your Polymarket account.");
  const address = getAddress(profileWallet.trim().toLowerCase());
  const [selected] = await provider.request({ method: "eth_requestAccounts" });
  if (!selected) throw new VenueOrderError("Choose the signer for your Polymarket account.");
  const signerAddress = getAddress(selected);
  const currentChain = await provider.request({ method: "eth_chainId" });
  if (Number(currentChain) !== polygon.id) await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x89" }] });

  let active = true;
  const assertActive = async () => {
    const [accounts, chain] = await Promise.all([provider.request({ method: "eth_accounts" }), provider.request({ method: "eth_chainId" })]);
    if (!active || accounts[0]?.toLowerCase() !== signerAddress.toLowerCase() || Number(chain) !== polygon.id) {
      throw new VenueOrderError("Reconnect the Polymarket signer on Polygon.");
    }
  };
  let signatureType = SignatureTypeV2.EOA;
  if (address !== signerAddress) {
    const rpc = createPublicClient({ chain: polygon, transport: http("https://polygon-bor-rpc.publicnode.com", { timeout: 7_000, retryCount: 0 }) });
    const [owner, owners, threshold] = await Promise.allSettled([
      rpc.readContract({ address, abi: ownerAbi, functionName: "owner" }),
      rpc.readContract({ address, abi: ownerAbi, functionName: "getOwners" }),
      rpc.readContract({ address, abi: ownerAbi, functionName: "getThreshold" }),
    ]);
    if (owners.status === "fulfilled" && threshold.status === "fulfilled" && threshold.value === 1n && owners.value.includes(signerAddress)) {
      signatureType = SignatureTypeV2.POLY_GNOSIS_SAFE;
    } else if (owner.status === "fulfilled" && owner.value === signerAddress) {
      signatureType = SignatureTypeV2.POLY_1271;
    } else throw new VenueOrderError("This signer couldn’t be verified for that Polymarket wallet. Check the address in your Polymarket profile.");
  }
  await assertActive();
  const signer = createWalletClient({ chain: polygon, account: signerAddress, transport: custom(provider) });
  const auth = new ClobClient({ ...options, signer });
  const creds = await auth.deriveApiKey();
  if (!creds.key || !creds.passphrase || !creds.secret) throw new VenueOrderError("Polymarket couldn’t authorize this signer. Set up its trading access on Polymarket and reconnect.");
  const client = new ClobClient({ ...options, signer, creds, funderAddress: address, signatureType, throwOnError: true });
  await polyBalance(client);
  await assertActive();
  provider.on("accountsChanged", invalidate);
  provider.on("chainChanged", invalidate);
  provider.on("disconnect", invalidate);
  const dispose = () => {
    active = false;
    provider.removeListener("accountsChanged", invalidate);
    provider.removeListener("chainChanged", invalidate);
    provider.removeListener("disconnect", invalidate);
  };
  return { address: address.toLowerCase(), client, assertActive, dispose };
}

async function polyBalance(client: ClobClient) {
  const raw = await client.getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
  const balance = venueQuantity(raw.balance);
  if (balance === null) throw new VenueOrderError("Polymarket did not return a trading balance.");
  return balance / 1_000_000;
}

async function eligibleToTrade() {
  const response = await fetch("https://polymarket.com/api/geoblock", { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6_000) });
  const data = response.ok ? await response.json() : null;
  if (data?.blocked === true) throw new VenueOrderError("Polymarket trading is unavailable from this location.");
  if (data?.blocked !== false) throw new VenueOrderError("Polymarket couldn’t confirm trading availability. Try again.");
}

export async function reviewPolyOrder(account: PolyAccount, detail: MarketDetail, input: VenueOrderInput) {
  const asset = detail.venueOutcomes?.[input.outcome];
  if (!asset) throw new VenueOrderError("This market’s exact Polymarket outcomes are unavailable.");
  await account.assertActive();
  const [balance, book] = await Promise.all([polyBalance(account.client), account.client.getOrderBook(asset.token), eligibleToTrade()]);
  if (book.market !== detail.market.id || book.asset_id !== asset.token) throw new VenueOrderError("Polymarket returned a different order book.");
  const tick = Math.round(Number(book.tick_size) * 10_000);
  if (!Number.isInteger(tick) || tick <= 0 || input.price % tick !== 0) throw new VenueOrderError("Choose a limit on this market’s price increments.");
  const min = venueQuantity(book.min_order_size);
  if (min === null || input.contracts < min) throw new VenueOrderError(min === null ? "The Polymarket minimum size is unavailable." : "Polymarket minimum size is " + min + " shares.");
  if (input.action === "buy" && balance < input.contracts * input.price / 10_000) {
    throw new VenueOrderError("This order exceeds your Polymarket trading balance.");
  }
  if (input.action === "sell") {
    const holdings = await account.client.getBalanceAllowance({ asset_type: AssetType.CONDITIONAL, token_id: asset.position ?? asset.token });
    const shares = venueQuantity(holdings.balance);
    if (shares === null || shares < input.contracts * 1_000_000) throw new VenueOrderError("This order exceeds your available Polymarket shares.");
  }
  return balance;
}

function polyOrder(raw: OpenOrder, account: PolyAccount): VenueOrder | null {
  if (!venueOrderId("Polymarket", raw.id) || !polyCondition(raw.market) || raw.maker_address?.toLowerCase() !== account.address) return null;
  const action = raw.side?.toLowerCase();
  const price = venueQuantity(raw.price);
  const total = venueQuantity(raw.original_size), filled = venueQuantity(raw.size_matched);
  if ((action !== "buy" && action !== "sell") || price === null || price <= 0 || price >= 1 || total === null || filled === null || filled > total) return null;
  const state = raw.status?.toLowerCase();
  const status = state === "live" ? "Open" : state === "matched" ? "Matched"
    : state === "canceled" || state === "cancelled" ? "Canceled" : "Accepted";
  return { id: raw.id, marketId: raw.market, outcome: raw.outcome || "Outcome", action, price, filled, remaining: total - filled, status };
}

export async function polyOrders(account: PolyAccount, market?: string): Promise<VenueOrdersPage> {
  await account.assertActive();
  const rows = await account.client.getOpenOrders(market ? { market } : {}, true);
  if (!Array.isArray(rows)) throw new VenueOrderError("Polymarket did not return open orders.");
  return { orders: rows.flatMap((row) => {
    const order = row && polyOrder(row, account);
    return order && (!market || order.marketId === market) ? [order] : [];
  }), cursor: null };
}

export async function placePolyOrder(account: PolyAccount, detail: MarketDetail, input: VenueOrderInput,
  beforePost?: () => Promise<void>): Promise<VenueOrder> {
  const asset = detail.venueOutcomes?.[input.outcome];
  if (!asset) throw new VenueOrderError("This outcome is unavailable.");
  await reviewPolyOrder(account, detail, input);
  const signed = await account.client.createOrder({
    ...(asset.position ? { positionID: asset.position } : { tokenID: asset.token }),
    side: input.action === "buy" ? Side.BUY : Side.SELL, price: input.price / 10_000, size: input.contracts,
  });
  await account.assertActive();
  const buy = input.action === "buy";
  const shares = BigInt(input.contracts) * 1_000_000n;
  const collateral = BigInt(input.contracts) * BigInt(input.price) * 100n;
  if (signed.maker.toLowerCase() !== account.address || signed.tokenId !== (asset.position ?? asset.token)
      || signed.side !== (buy ? Side.BUY : Side.SELL)
      || BigInt(signed.makerAmount) !== (buy ? collateral : shares) || BigInt(signed.takerAmount) !== (buy ? shares : collateral)) {
    throw new VenueOrderError("The signed order doesn’t match the reviewed wallet and outcome.");
  }
  if (beforePost) {
    await beforePost();
    await account.assertActive();
  }
  let receipt;
  try { receipt = await account.client.postOrder(signed, input.timeInForce === "fill_or_kill" ? OrderType.FOK : OrderType.GTC); }
  catch (failure) {
    const status = failure && typeof failure === "object" && "status" in failure ? Number(failure.status) : 0;
    if (status >= 400 && status < 500 && status !== 409 && status !== 408) {
      throw new VenueOrderError("Polymarket rejected the order. Check the balance, holdings and trading approvals.");
    }
    throw new VenueOrderError("Polymarket did not confirm this order. Check orders and activity before placing another.", true);
  }
  if (receipt?.success === false) throw new VenueOrderError("Polymarket rejected the order. Check the balance, holdings and trading approvals.");
  if (!receipt?.success || !venueOrderId("Polymarket", receipt.orderID)) {
    throw new VenueOrderError("Polymarket did not confirm this order. Check orders and activity before placing another.", true);
  }
  const row = await account.client.getOrder(receipt.orderID).catch(() => null);
  const order = row && row.market === detail.market.id ? polyOrder(row, account) : null;
  if (input.timeInForce === "fill_or_kill" && (order?.status === "Open" || receipt.status === "live")) {
    throw new VenueOrderError("Check Polymarket orders and activity. The venue returned an unexpected open order.", true);
  }
  if (order) return order;
  return { id: receipt.orderID, marketId: detail.market.id, outcome: input.outcome, action: input.action,
    price: input.price / 10_000, filled: null, remaining: null,
    status: receipt.status === "matched" ? "Matched" : receipt.status === "live" ? "Open" : "Accepted" };
}

export async function cancelPolyOrder(account: PolyAccount, order: VenueOrder) {
  await account.assertActive();
  const result = await account.client.cancelOrder({ orderID: order.id });
  if (!Array.isArray(result?.canceled) || !result.canceled.includes(order.id)) {
    throw new VenueOrderError("Polymarket did not confirm cancellation. Refresh orders and check activity.");
  }
}
