import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readScenarioNews } from "./news.ts";
import { reviewDepth } from "./review.ts";
import { checkScenarioDate, gtaScenario, scenarioIdentity } from "./scenario.ts";
import { scenarioReleaseEvidence } from "./scenario-evidence.ts";
import { scenarioDetail } from "./scenario-market.ts";
import type { EntryWatch, EntryWatchInput } from "./scenario.ts";
import type { MarketDetail } from "./types.ts";

type EntryRow = Omit<EntryWatch, "evidence"> & { key: string; evidence: string | null };
const keyFor = (token: string) => createHash("sha256").update(token).digest("hex");
const asWatch = (row: EntryRow): EntryWatch => {
  const { key: _key, evidence, ...watch } = row;
  return { ...watch, evidence: evidence ? JSON.parse(evidence) : null };
};

export function entryWatchInput(value: unknown, cutoff: number, now = Date.now()): EntryWatchInput | null {
  if (!value || typeof value !== "object") return null;
  const { size, limit, until } = value as EntryWatchInput;
  return Number.isSafeInteger(size) && size >= 1 && size <= 100_000 && Number.isInteger(limit) && limit >= 1 && limit < 10_000 &&
    Number.isSafeInteger(until) && until > now && until <= cutoff ? { size, limit, until } : null;
}

export function entryPrice(watch: EntryWatchInput, book: MarketDetail["book"], now: number) {
  if (now >= watch.until) return { status: "ended", entry: null, worst: null } as const;
  const depth = reviewDepth(book, "up", watch.size, now);
  if (depth.status === "depth") return { status: "price-moved", entry: null, worst: null } as const;
  if (depth.status !== "ready" || !book?.bids.length) return { status: "unavailable", entry: null, worst: null } as const;
  const entry = Math.round(depth.average * 10_000);
  const worst = Math.round(depth.limit * 10_000);
  return { status: entry > 0 && worst <= watch.limit ? "ready" : "price-moved", entry, worst } as const;
}

export function entryRegistry(path: string) {
  if (!isAbsolute(path)) throw new Error("An absolute entry watch database path is required.");
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS scenario_entries (
        key TEXT PRIMARY KEY, revision TEXT NOT NULL, size INTEGER NOT NULL, "limit" INTEGER NOT NULL,
        until INTEGER NOT NULL, startedAt INTEGER NOT NULL, checkedAt INTEGER, status TEXT NOT NULL,
        entry INTEGER, worst INTEGER, evidence TEXT, marketId TEXT NOT NULL DEFAULT '${gtaScenario.id}', rulesVersion TEXT
      ) STRICT;`);
    if (!(db.prepare("PRAGMA table_info(scenario_entries)").all().some(column => column.name === "marketId"))) {
      db.exec("BEGIN IMMEDIATE");
      if (!(db.prepare("PRAGMA table_info(scenario_entries)").all().some(column => column.name === "marketId"))) {
        db.exec(`ALTER TABLE scenario_entries ADD COLUMN marketId TEXT NOT NULL DEFAULT '${gtaScenario.id}';
          ALTER TABLE scenario_entries ADD COLUMN rulesVersion TEXT;`);
      }
      db.exec("COMMIT");
    }
  } catch (error) { db.close(); throw error; }

  const read = (token: string) => {
    const row = db.prepare("SELECT * FROM scenario_entries WHERE key = ?").get(keyFor(token)) as EntryRow | undefined;
    if (!row) return null;
    const watch = asWatch(row);
    return watch.until <= Date.now() ? { ...watch, status: "ended" as const, entry: null, worst: null } : watch;
  };
  return {
    read,
    save(token: string, input: EntryWatchInput, marketId: string = gtaScenario.id, rulesVersion: string | null = null) {
      db.prepare(`INSERT INTO scenario_entries (key, revision, size, "limit", until, startedAt, status, marketId, rulesVersion)
        VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, size=excluded.size,
        "limit"=excluded."limit", until=excluded.until, startedAt=excluded.startedAt, checkedAt=NULL,
        status='waiting', entry=NULL, worst=NULL, evidence=NULL, marketId=excluded.marketId, rulesVersion=excluded.rulesVersion`)
        .run(keyFor(token), randomUUID(), input.size, input.limit, input.until, Math.ceil(Date.now() / 1000) * 1000, marketId, rulesVersion);
      return read(token);
    },
    stop(token: string) { db.prepare("DELETE FROM scenario_entries WHERE key = ?").run(keyFor(token)); },
    due(now: number) {
      db.prepare("DELETE FROM scenario_entries WHERE until < ?").run(now - 86_400_000);
      return (db.prepare("SELECT * FROM scenario_entries WHERE until > ? AND (checkedAt IS NULL OR checkedAt <= ?) ORDER BY checkedAt LIMIT 32")
        .all(now, now - 12_000) as EntryRow[]).map(row => ({ ...asWatch(row), key: row.key }));
    },
    record(watch: Pick<EntryRow, "key" | "revision">, result: Pick<EntryWatch, "status" | "entry" | "worst" | "evidence">, now: number) {
      db.prepare("UPDATE scenario_entries SET checkedAt=?, status=?, entry=?, worst=?, evidence=? WHERE key=? AND revision=? AND (checkedAt IS NULL OR checkedAt < ?)")
        .run(now, result.status, result.entry, result.worst, result.evidence ? JSON.stringify(result.evidence) : null, watch.key, watch.revision, now);
    },
    close() { db.close(); },
  };
}

export async function checkScenarioEntries(registry: ReturnType<typeof entryRegistry>) {
  const now = Date.now();
  const watches = registry.due(now);
  if (!watches.length) return;
  const legacy = watches.filter(watch => watch.marketId === gtaScenario.id);
  const groups = new Map<string, typeof watches>();
  for (const watch of watches) {
    if (watch.marketId === gtaScenario.id || !scenarioIdentity(watch.marketId)) continue;
    const group = groups.get(watch.marketId) ?? [];
    group.push(watch);
    groups.set(watch.marketId, group);
  }
  const markets = [...groups];
  for (let index = 0; index < markets.length; index += 4) await Promise.all(markets.slice(index, index + 4).map(async ([id, group]) => {
    const detail = await scenarioDetail(id).catch(() => null);
    const version = detail && createHash("sha256").update(detail.rules).digest("hex");
    for (const watch of group) {
      const result = detail && version === watch.rulesVersion && !detail.marketClosed
        ? entryPrice(watch, detail.book, Date.now()) : { status: "unavailable", entry: null, worst: null } as const;
      registry.record(watch, { ...result, evidence: null }, now);
    }
  }));
  if (!legacy.length) return;
  const source = await readScenarioNews();
  const known = source.state === "current"
    ? await scenarioReleaseEvidence(source.items, Math.min(...legacy.map(({ startedAt }) => startedAt))) : "unavailable";
  const detail = known && known !== "unavailable" && checkScenarioDate(known.date, "public") === "inside"
    ? await scenarioDetail().catch(() => null) : null;
  for (const watch of legacy) {
    const evidence = known && known !== "unavailable" && Date.parse(known.publishedAt) >= watch.startedAt ? known : null;
    const status = known === "unavailable" ? "unavailable" : !evidence ? "waiting" : "outside-window";
    const result = evidence && checkScenarioDate(evidence.date, "public") === "inside"
      ? entryPrice(watch, detail?.book ?? null, Date.now()) : { status, entry: null, worst: null } as const;
    registry.record(watch, { ...result, evidence }, now);
  }
}
