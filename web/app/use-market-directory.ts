"use client";

import { useRef, useState } from "react";
import type { MarketCatalogPage, Venue } from "../lib/types";
import { useRemote } from "./use-odds";

export function useMarketDirectory(open: boolean, venue: Venue | "All") {
  const [pages, setPages] = useState<MarketCatalogPage[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  const first = useRemote<MarketCatalogPage>(open ? "/api/markets" : null, 45_000, revision);
  const loaded = first.value ? [first.value, ...pages] : pages;
  const venues = new Map(loaded.flatMap((page) => page.venues).map((source) => [source.name, source]));
  const next = [...venues.values()].filter((source) => source.next !== null && (venue === "All" || source.name === venue));

  async function loadMore() {
    if (pending.current || !next.length) return;
    pending.current = true;
    setLoadingMore(true);
    setPageError(null);
    try {
      const params = new URLSearchParams(next.map(({ name, next: cursor }) => [name.toLowerCase(), cursor!]));
      const response = await fetch("/api/markets?" + params, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("Could not load more markets.");
      const page: MarketCatalogPage = await response.json();
      setPages((prior) => [...prior, page]);
      const unavailable = page.venues.filter((source) => source.state === "unavailable").map(({ name }) => name);
      if (unavailable.length) setPageError("Couldn’t load more markets from " + unavailable.join(" or ") + ".");
    } catch {
      setPageError("Couldn’t load more markets.");
    } finally {
      pending.current = false;
      setLoadingMore(false);
    }
  }

  return { loaded, venues: [...venues.values()], hasMore: next.length > 0, loading: first.loading, loadingMore,
    error: first.error, pageError, loadMore, retry: () => setRevision((value) => value + 1) };
}
