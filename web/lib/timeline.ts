export type FeedSnapshot<T> = { items: T[]; asOf: number };
const publicationDelay = 30 * 60_000;

export function timelineTime(item: { createdAt: string } | { publishedAt: string }) {
  const time = Date.parse("createdAt" in item ? item.createdAt : item.publishedAt);
  return Number.isFinite(time) ? time : 0;
}

export function feedSnapshot<T>(items: T[], asOf: number): FeedSnapshot<T> {
  return { items, asOf };
}

export function reconcileFeed<T extends { createdAt: string } | { publishedAt: string }>(
  snapshot: FeedSnapshot<T> | null, latest: T[], key: (item: T) => string,
) {
  if (!snapshot) return { visible: latest, incoming: [] };
  const previous = new Set(snapshot.items.map(key));
  return {
    visible: latest.filter(item => previous.has(key(item))),
    incoming: latest.filter(item => !previous.has(key(item)) && timelineTime(item) > snapshot.asOf - publicationDelay),
  };
}
