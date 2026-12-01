import type { Signature } from "@solana/kit";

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

export async function createWallet(scope: string) {
  const keys = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const saved = await storeValue<CryptoKeyPair>("account:" + scope, (current) => current ?? keys);
  if (!saved) throw new Error("Wallet could not be saved in this browser.");
  return saved;
}

export function readPending(scope: string) {
  return storeValue<PendingTransfer>("pending:" + scope);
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
