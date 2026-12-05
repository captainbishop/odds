import type { Address, Base64EncodedWireTransaction, Signature } from "@solana/kit";
import type { PositionQuote, PositionTriggers, ThesisExitApproval, TriggerKind, PositionTerms } from "./position-protocol";
import type { LimitReview, LimitStatus } from "./resting-limit";
import type { KalshiKeyConnection } from "./venue-connection";
import type { ScenarioResult } from "./types";
import { walletScope } from "./wallet-chain.ts";

export type PendingTransfer = { signature: Signature; genesis: string; lastValidBlockHeight: bigint };

function openStorage() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("odds-wallet", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("wallet");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeValue<T>(key: string, update?: (current: T | undefined) => T | undefined) {
  const database = await openStorage();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = database.transaction("wallet", update ? "readwrite" : "readonly");
      const store = transaction.objectStore("wallet");
      const request = store.get(key);
      let result: T | undefined;
      request.onsuccess = () => {
        result = request.result;
        if (update) {
          const next = update(result);
          if (next === result) return;
          if (next === undefined) store.delete(key);
          else store.put(next, key);
          result = next;
        }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error ?? new Error("Wallet storage write failed."));
    });
  } finally {
    database.close();
  }
}

export function readWallet(scope: string) {
  return storeValue<CryptoKeyPair>("account:" + scope);
}

export function readKalshiKey() {
  return storeValue<KalshiKeyConnection>("connection:kalshi");
}

export function saveKalshiKey(connection?: KalshiKeyConnection) {
  return storeValue<KalshiKeyConnection>("connection:kalshi", () => connection);
}

export async function createWallet(scope: string) {
  const keys = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const saved = await storeValue<CryptoKeyPair>("account:" + scope, (current) => current ?? keys);
  if (!saved) throw new Error("Wallet could not be saved in this browser.");
  return saved;
}

export function readPending<T extends PendingTransfer = PendingTransfer>(scope: string) {
  return storeValue<T>("pending:" + scope);
}

export async function reserveTransfer(scope: string, transfer: PendingTransfer) {
  let claimed = false;
  await storeValue<PendingTransfer>("pending:" + scope, (current) => {
    if (current) return current;
    claimed = true;
    return transfer;
  });
  return claimed;
}

export function releaseTransfer(scope: string, signature: Signature) {
  return storeValue<PendingTransfer>("pending:" + scope, (current) => current?.signature === signature ? undefined : current);
}

export type PositionState = "pending" | "open" | "settled" | "refunded" | "expired" | "failed" | "old-network";
export type PositionSettlement = { mark: number; traderPayout: bigint; protectionReturned: bigint;
  reason?: "liquidation" | "resolution" | "void";
  scenarioResult?: ScenarioResult;
  thesisExit?: { evidence: string; address: Address };
  trigger?: { kind: TriggerKind; mark: number; address: Address } };
export type PositionStatus = { state: PositionState; settlement?: PositionSettlement; triggers?: PositionTriggers | null; thesisExit?: ThesisExitApproval | null };
export type PositionExit = "close" | "refund";
export type PendingPositionExit = PendingTransfer & { wire: Base64EncodedWireTransaction; observed?: number };
export type LocalPosition = PendingTransfer & Pick<PositionQuote, "vault"> & {
  terms: PositionTerms;
  title?: string;
  limitPlacementSignature?: Signature;
  reviewUntil: number;
  thesisToken?: string;
  wire?: Base64EncodedWireTransaction;
  refund?: PendingPositionExit;
  close?: PendingPositionExit;
  refundSignature?: Signature;
  closeSignature?: Signature;
} & PositionStatus;

const positionKey = (owner: string) => "positions:" + walletScope + ":" + owner;

export async function readLocalPositions(owner: string) {
  return await storeValue<LocalPosition[]>(positionKey(owner)) ?? [];
}

export type SavedRestingLimit = Pick<LimitReview, "terms" | "order" | "vault" | "genesis" | "authorization"> & {
  title: string;
  status: LimitStatus["state"];
  signature: Signature;
  submission?: Base64EncodedWireTransaction;
  cancel?: PendingTransfer;
};

const limitKey = (owner: string) => "limits:" + walletScope + ":" + owner;

export async function readRestingLimits(owner: Address) {
  return await storeValue<SavedRestingLimit[]>(limitKey(owner)) ?? [];
}

export async function saveRestingLimit(limit: SavedRestingLimit) {
  await storeValue<SavedRestingLimit[]>(limitKey(limit.terms.trader), (orders = []) =>
    orders.some(({ order }) => order === limit.order) ? orders : [limit, ...orders]);
}

export async function updateRestingLimit(limit: SavedRestingLimit, update: (order: SavedRestingLimit) => SavedRestingLimit) {
  await storeValue<SavedRestingLimit[]>(limitKey(limit.terms.trader), (orders) =>
    orders?.map((order) => order.order === limit.order ? update(order) : order));
}

export async function rememberLimitFill(position: LocalPosition) {
  await storeValue<LocalPosition[]>(positionKey(position.terms.trader), (positions = []) =>
    positions.some(({ vault }) => vault === position.vault) ? positions : [position, ...positions]);
}

export function positionThesisToken(position: LocalPosition, create = false) {
  if (position.thesisToken) return Promise.resolve(position.thesisToken);
  const key = JSON.stringify(["thesis-watch", position.terms.trader, position.genesis, position.vault]);
  return storeValue<string>(key, create ? (current) => current ?? Array.from(crypto.getRandomValues(new Uint8Array(32)),
    (byte) => byte.toString(16).padStart(2, "0")).join("") : undefined);
}

export async function reserveLocalPosition(position: LocalPosition) {
  let reserved = false;
  await storeValue<LocalPosition[]>(positionKey(position.terms.trader), (items = []) => {
    if (items.some((item) => item.state === "pending" || item.signature === position.signature)) return items;
    reserved = true;
    return [position, ...items];
  });
  return reserved;
}

export async function recordPositionState(position: LocalPosition, status: PositionStatus, signature?: Signature) {
  await storeValue<LocalPosition[]>(positionKey(position.terms.trader), (items) => items?.map((item) =>
    item.signature === position.signature && item.state === position.state &&
      (status.state !== "open" || (item.triggers?.revision === position.triggers?.revision && item.thesisExit?.state === position.thesisExit?.state))
      ? { ...item, ...status, wire: undefined, thesisExit: status.state === "open" ? status.thesisExit : null, triggers: status.state === "open" ? status.triggers : null, refund: status.state === "open" ? item.refund : undefined,
        close: status.state === "open" ? item.close : undefined,
        refundSignature: status.state === "refunded" ? signature ?? item.refundSignature : item.refundSignature,
        closeSignature: status.state === "settled" ? signature ?? item.closeSignature : item.closeSignature } : item));
}

export async function reservePositionExit(position: LocalPosition, kind: PositionExit, pending: PendingPositionExit) {
  let reserved = false;
  await storeValue<LocalPosition[]>(positionKey(position.terms.trader), (items) => items?.map((item) => {
    if (item.signature !== position.signature || item.state !== "open" || item.refund || item.close) return item;
    reserved = true;
    return { ...item, [kind]: pending };
  }));
  return reserved;
}

export async function releasePositionExit(position: LocalPosition, kind: PositionExit, signature: Signature) {
  await storeValue<LocalPosition[]>(positionKey(position.terms.trader), (items) => items?.map((item) =>
    item.signature === position.signature && item[kind]?.signature === signature ? { ...item, [kind]: undefined } : item));
}
