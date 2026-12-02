"use client";

import { useEffect, useState } from "react";

export function useLocal<T>(key: string, initial: T) {
  const [value, setValue] = useState(initial);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(initial) ? Array.isArray(parsed) : typeof parsed === typeof initial) setValue(parsed);
      }
    } catch {
      // The desk works in memory when local storage is unavailable.
    }
    setReady(true);
  }, [key, initial]);
  useEffect(() => {
    if (ready) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // Storage may be disabled or full.
      }
    }
  }, [key, ready, value]);
  return [value, setValue] as const;
}

type Remote<T> = { value: T | null; error: string | null; loading: boolean; received: number | null };

const pending = { value: null, error: null, loading: true, received: null };

export function useRemote<T>(url: string | null, interval: number | null, revision = 0): Remote<T> {
  const [response, setResponse] = useState<Remote<T> & { url: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const res = await fetch(url!, { signal: controller.signal, cache: "no-store" });
        if (!res.ok) throw new Error("Data is temporarily unavailable.");
        const value: T = await res.json();
        if (!controller.signal.aborted) setResponse({ url: url!, value, error: null, loading: false, received: Date.now() });
      } catch {
        if (!controller.signal.aborted) {
          setResponse((prior) => ({
            url: url!, value: prior?.url === url ? prior.value : null,
            received: prior?.url === url ? prior.received : null,
            error: "Data is temporarily unavailable.", loading: false,
          }));
        }
      } finally {
        if (!controller.signal.aborted && interval !== null) timer = window.setTimeout(load, interval);
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [url, interval, revision]);
  return url && response?.url === url ? response : pending;
}

export function useClock() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
