"use client";

import { useRef, useState } from "react";
import type { CatalogSource, MarketCatalogPage, Venue } from "../lib/types";
import { catalogSources } from "../lib/types";
import { useRemote } from "./use-odds";

type CatalogLoad = { page: MarketCatalogPage; cursors: Map<CatalogSource, string> };

export function useMarketDirectory(open: boolean, venue: Venue | "All", includeCombos = false) {
  const [pages, setPages] = useState<CatalogLoad[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  const first = useRemote<MarketCatalogPage>(open ? includeCombos ? "/api/markets?kalshi=&polymarket=&kalshiCombos=" : "/api/markets" : null, 45_000, revision);
  const loaded = [...(first.value ? [first.value] : []), ...pages.map(({ page }) => page)];
  const venues = new Map(first.value?.venues.map((source) => [source.name, source]));
  const seen = new Map<CatalogSource, Set<string>>();
  for (const { page, cursors } of pages) {
    for (const source of page.venues) {
      const used = seen.get(source.name) ?? new Set<string>();
      const requested = cursors.get(source.name);
      if (requested !== undefined && source.state !== "unavailable") used.add(requested);
      seen.set(source.name, used);
      venues.set(source.name, source.next !== null && used.has(source.next) ? { ...source, next: null } : source);
    }
  }
  const next = [...venues.values()].filter((source) => source.next !== null &&
    (venue === "All" || (source.name === "Kalshi combos" ? "Kalshi" : source.name) === venue));
  const available = next.filter(({ state }) => state !== "unavailable");
  const unavailable = next.filter(({ state }) => state === "unavailable");

  async function loadMore(retryUnavailable = false) {
    const sources = retryUnavailable ? unavailable : available;
    if (!open || pending.current || !sources.length) return;
    const cursors = new Map(sources.map(({ name, next: cursor }) => [name, cursor!]));
    pending.current = true;
    setLoadingMore(true);
    let page: MarketCatalogPage;
    try {
      const params = new URLSearchParams([...cursors].map(([name, cursor]) => [catalogSources[name], cursor]));
      const response = await fetch("/api/markets?" + params, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("Could not load more markets.");
      const result: MarketCatalogPage = await response.json();
      page = { ...result, venues: sources.map(({ name, next }) =>
        result.venues.find((source) => source.name === name) ?? { name, next, state: "unavailable" }) };
    } catch {
      page = { markets: [], cards: {}, venues: sources.map(({ name, next }) => ({ name, next, state: "unavailable" })) };
    } finally {
      pending.current = false;
      setLoadingMore(false);
    }
    setPages((prior) => [...prior, { page, cursors }]);
  }

  return { loaded, venues: [...venues.values()], hasMore: next.length > 0, canLoadMore: available.length > 0,
    loading: first.loading, loadingMore, pageCount: pages.length,
    error: first.error, pageError: unavailable.length ? "Couldn’t load markets from " + unavailable.map(({ name }) => name).join(" or ") + "." : null,
    loadMore, retry: () => setRevision((value) => value + 1) };
}
