"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { emptyAccount } from "../lib/account-model";
import type { AccountState } from "../lib/account-model";

export async function accountRequest<T = AccountState>(input?: object, signal?: AbortSignal) {
  const response = await fetch("/api/account", input ? { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input), cache: "no-store", signal } : { cache: "no-store", signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? "Odds accounts are temporarily unavailable.");
  return data as T;
}

export function useOddsAccount(initial: AccountState = emptyAccount) {
  const [account, setAccount] = useState<AccountState>(initial);
  const [ready, setReady] = useState(Boolean(initial.profile));
  const [error, setError] = useState("");
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const revision = useRef(0);
  const sync = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    function load() {
      const version = ++revision.current;
      void accountRequest(undefined, controller.signal).then((value) => {
        if (version === revision.current && !controller.signal.aborted) { setAccount(value); setError(""); }
      }).catch((cause) => {
        if (version === revision.current && !controller.signal.aborted) setError(cause.message);
      }).finally(() => { if (!controller.signal.aborted) setReady(true); });
    }
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("odds-profile");
    sync.current = channel;
    if (!initial.profile) load();
    channel?.addEventListener("message", load);
    return () => { controller.abort(); channel?.close(); sync.current = null; };
  }, [initial]);

  const accept = useCallback((value: AccountState) => {
    revision.current++;
    setAccount(value);
    setReady(true);
    setError("");
    sync.current?.postMessage("update");
  }, []);

  function update(input: object) {
    const task = queue.current.then(async () => {
      const value = await accountRequest({ ...input, expectedProfile: account.profile?.id });
      accept(value);
      return value;
    });
    queue.current = task.catch(() => {});
    return task;
  }

  return { ...account, ready, error, accept, update };
}
