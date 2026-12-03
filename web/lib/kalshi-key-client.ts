import { saveKalshiKey } from "./wallet-store.ts";
import { isKalshiKeyId, kalshiKeyPaths } from "./venue-connection.ts";
import type { KalshiKeyConnection, KalshiKeyNetwork, KalshiKeyView } from "./venue-connection";
import { kalshiBalancePath, kalshiOrderListPath, kalshiOrderPath } from "./venue-connection.ts";
import { VenueOrderError } from "./venue-orders.ts";

async function signRequest(connection: KalshiKeyConnection, method: string, path: string) {
  const timestamp = Date.now().toString();
  const algorithm = connection.signer.algorithm.name === "Ed25519" ? "Ed25519" : { name: "RSA-PSS", saltLength: 32 };
  const bytes = await crypto.subtle.sign(algorithm, connection.signer, new TextEncoder().encode(timestamp + method + path));
  return { id: connection.id, network: connection.network, timestamp, signature: btoa(String.fromCharCode(...new Uint8Array(bytes))) };
}

function pemBytes(pem: string) {
  const match = pem.trim().match(/^-----BEGIN (PRIVATE KEY|RSA PRIVATE KEY)-----\s+([a-zA-Z0-9+/=\s]+)-----END \1-----$/);
  if (!match) throw new Error("Choose a Kalshi private API-key text file.");
  const bytes = Uint8Array.from(atob(match[2].replace(/\s/g, "")), (char) => char.charCodeAt(0));
  if (match[1] === "PRIVATE KEY") return bytes;
  const der = (tag: number, contents: Uint8Array<ArrayBuffer>) => {
    const length = contents.length < 128 ? [contents.length] : contents.length < 256 ? [129, contents.length] : [130, contents.length >> 8, contents.length & 255];
    return Uint8Array.of(tag, ...length, ...contents);
  };
  const rsaEncryption = [48, 13, 6, 9, 42, 134, 72, 134, 247, 13, 1, 1, 1, 5, 0];
  return der(48, Uint8Array.of(2, 1, 0, ...rsaEncryption, ...der(4, bytes)));
}

async function importSigner(pem: string) {
  const bytes = pemBytes(pem);
  try { return await crypto.subtle.importKey("pkcs8", bytes, "Ed25519", false, ["sign"]); }
  catch { return await crypto.subtle.importKey("pkcs8", bytes, { name: "RSA-PSS", hash: "SHA-256" }, false, ["sign"]); }
  finally { bytes.fill(0); }
}

export async function readKalshiWithKey(connection: KalshiKeyConnection, view: KalshiKeyView, cursor?: string, signal?: AbortSignal) {
  return fetch("/api/portfolio/kalshi-key", { method: "POST", signal, cache: "no-store", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...await signRequest(connection, "GET", kalshiKeyPaths[view]), view, cursor }) });
}

export async function requestKalshiTrade(connection: KalshiKeyConnection, operation: "balance" | "market" | "orders" | "place" | "cancel",
  order: { orderId?: string; [key: string]: unknown } = {}) {
  const method = operation === "place" ? "POST" : operation === "cancel" ? "DELETE" : "GET";
  if (method !== "GET" && !connection.canTrade) throw new VenueOrderError("Connect a Kalshi key with trade permission.");
  const path = operation === "balance" ? kalshiBalancePath : operation === "orders" ? kalshiOrderListPath
    : operation === "cancel" ? kalshiOrderPath + "/" + order.orderId : kalshiOrderPath;
  const auth = operation === "market" ? { network: connection.network } : await signRequest(connection, method, path);
  try {
    const response = await fetch("/api/portfolio/kalshi-trade", { method: "POST", cache: "no-store", signal: AbortSignal.timeout(18_000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...order, ...auth, operation }) });
    const data = await response.json();
    if (!response.ok) throw new VenueOrderError(data.error ?? "Kalshi is unavailable.", data.uncertain === true);
    return data;
  } catch (error) {
    if (error instanceof VenueOrderError) throw error;
    throw new VenueOrderError("Kalshi did not confirm the request. Check orders and fills.", method !== "GET");
  }
}

export async function connectKalshiKey(id: string, file: File, network: KalshiKeyNetwork, requireTrade = false) {
  if (!isKalshiKeyId(id) || file.size > 8192) throw new Error("Enter the Kalshi API key ID and choose its key file.");
  const signer = await importSigner(await file.text()).catch(() => { throw new Error("This file is not a supported Kalshi signing key."); });
  const connection: KalshiKeyConnection = { id, network, signer, canTrade: false };
  const response = await readKalshiWithKey(connection, "verify", undefined, AbortSignal.timeout(12_000));
  const data = await response.json();
  if (!response.ok || typeof data.canTrade !== "boolean") throw new Error(data.error ?? "Kalshi could not verify this key.");
  connection.canTrade = data.canTrade;
  if (requireTrade && !connection.canTrade) throw new Error("This key can only read the account. Choose a key with trade permission.");
  await saveKalshiKey(connection);
  return connection;
}
