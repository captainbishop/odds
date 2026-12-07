import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Address } from "@solana/kit";
import type { RegisteredPosition } from "./settlement-registry.ts";
import { thesisEvidenceDigest, thesisExitCommitment } from "./position-thesis.ts";
import { gtaScenario } from "./scenario.ts";
import type { ThesisAlert, ThesisState, ThesisWatch } from "./position-thesis.ts";

type Record = ThesisWatch & { id: string; position: RegisteredPosition; fingerprint: string | null };
type Row = Omit<Record, "position" | "alert" | "review"> & { position: string; alert: string | null; review: string | null };
type Scan = Pick<Record, "state" | "alert" | "review" | "fingerprint">;
const key = (token: string) => createHash("sha256").update(token).digest("hex");

function deserialize({ position, alert, review, ...row }: Row): Record {
  return { ...row, position: JSON.parse(position), alert: alert ? JSON.parse(alert) : null, ...(review && { review: JSON.parse(review) }) };
}

function publicWatch(row?: Row): ThesisWatch | null {
  if (!row) return null;
  const { thesis, revision, startedAt, checkedAt, state, alert, review } = deserialize(row);
  return { thesis, revision, startedAt, checkedAt, state, alert, ...(review && { review }) };
}

export function thesisRegistry(path: string) {
  if (!isAbsolute(path)) throw new Error("The thesis database needs an absolute path.");
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS thesis_watches (
        id TEXT PRIMARY KEY, revision TEXT NOT NULL, genesis TEXT NOT NULL, vault TEXT NOT NULL,
        position TEXT NOT NULL, thesis TEXT NOT NULL, startedAt INTEGER NOT NULL,
        checkedAt INTEGER, fingerprint TEXT, alert TEXT, evidenceAt INTEGER, review TEXT, state TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS thesis_watches_due ON thesis_watches(genesis, state, checkedAt);
      CREATE INDEX IF NOT EXISTS thesis_watches_vault ON thesis_watches(vault, genesis);
      CREATE TABLE IF NOT EXISTS thesis_exit_evidence (
        watch TEXT NOT NULL, digest TEXT NOT NULL, alert TEXT NOT NULL, PRIMARY KEY(watch, digest)
      ) STRICT;
    `);
    const columns = () => new Set(db.prepare("PRAGMA table_info(thesis_watches)").all().map(({ name }) => name));
    const current = columns();
    if (!current.has("evidenceAt") || !current.has("review")) {
      db.exec("BEGIN IMMEDIATE");
      const actual = columns();
      if (!actual.has("evidenceAt")) {
        db.exec("ALTER TABLE thesis_watches ADD COLUMN evidenceAt INTEGER");
        // Old alerts could have survived a clearing assessment. Require a new assessment after migration.
        db.exec("UPDATE thesis_watches SET fingerprint = NULL WHERE state = 'watching'");
      }
      if (!actual.has("review")) db.exec("ALTER TABLE thesis_watches ADD COLUMN review TEXT");
      db.exec("COMMIT");
    }
  } catch (error) {
    db.close();
    throw error;
  }
  const get = (id: string) => db.prepare("SELECT * FROM thesis_watches WHERE id = ?").get(id) as Row | undefined;
  return {
    read(token: string) { return publicWatch(get(key(token))); },
    async readExitEvidence(token: string, digest: string): Promise<ThesisAlert | null> {
      const id = key(token);
      const archived = db.prepare("SELECT alert FROM thesis_exit_evidence WHERE watch = ? AND digest = ?").get(id, digest);
      if (typeof archived?.alert === "string") return JSON.parse(archived.alert);
      const alert = publicWatch(get(id))?.alert;
      return alert && await thesisEvidenceDigest(alert) === digest ? alert : null;
    },
    save(token: string, position: RegisteredPosition, thesis: string, expected: string | null, openingRevision?: string) {
      const id = key(token), revision = openingRevision ?? randomUUID();
      const payload = JSON.stringify(position);
      const startedAt = Math.floor(Date.now() / 1000) * 1000;
      const changed = expected === null
        ? db.prepare("INSERT INTO thesis_watches (id, revision, genesis, vault, position, thesis, startedAt, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
          .run(id, revision, position.genesis, position.vault, payload, thesis, startedAt, openingRevision ? "awaiting-open" : "waiting").changes
        : db.prepare(`UPDATE thesis_watches SET revision = ?, thesis = ?, startedAt = ?, checkedAt = NULL,
            fingerprint = NULL, alert = NULL, evidenceAt = NULL, review = NULL, state = 'waiting' WHERE id = ? AND revision = ? AND genesis = ? AND vault = ?`)
          .run(revision, thesis, startedAt, id, expected, position.genesis, position.vault).changes;
      return changed ? publicWatch(get(id)) : null;
    },
    stop(token: string, expected: string) {
      return db.prepare("DELETE FROM thesis_watches WHERE id = ? AND revision = ?").run(key(token), expected).changes === 1;
    },
    activate(watch: Record, now: number) {
      db.prepare(`UPDATE thesis_watches SET state = 'waiting', startedAt = ?, checkedAt = NULL
        WHERE id = ? AND revision = ? AND state = 'awaiting-open'`).run(Math.ceil(now / 1000) * 1000, watch.id, watch.revision);
    },
    async closeEvidence(vault: Address, genesis: string, commitment: string, now: number, expectedDigest?: string) {
      const rows = db.prepare(`SELECT * FROM thesis_watches WHERE vault = ? AND genesis = ?
        AND state = 'watching' AND evidenceAt BETWEEN ? AND ? AND alert IS NOT NULL`).all(vault, genesis, now - 60_000, now) as Row[];
      for (const row of rows) {
        const watch = deserialize(row);
        if (!watch.alert || await thesisExitCommitment(watch.id, watch.revision, watch.thesis) !== commitment) continue;
        const publishedAt = Date.parse(watch.alert.publishedAt);
        if (!(publishedAt >= watch.startedAt && publishedAt <= now)) continue;
        const digest = await thesisEvidenceDigest(watch.alert);
        if (expectedDigest === undefined) return digest;
        if (digest !== expectedDigest) return null;
        // Save the exact report before broadcast and recheck that the watch still authorizes it.
        const retained = db.prepare(`INSERT INTO thesis_exit_evidence (watch, digest, alert)
          SELECT id, ?, alert FROM thesis_watches WHERE id = ? AND revision = ? AND alert = ?
            AND state = 'watching' AND evidenceAt BETWEEN ? AND ?
          ON CONFLICT(watch, digest) DO UPDATE SET digest = excluded.digest RETURNING digest`)
          .get(digest, watch.id, watch.revision, row.alert, now - 60_000, now);
        return retained ? digest : null;
      }
      return null;
    },
    due(genesis: string, before: number) {
      const rows = db.prepare(`SELECT * FROM thesis_watches WHERE genesis = ? AND state != 'ended'
        AND (checkedAt IS NULL OR checkedAt <= ?) ORDER BY checkedAt LIMIT 8`).all(genesis, before) as Row[];
      return rows.map(deserialize);
    },
    record(watch: Record, checkedAt: number, scan: Scan | null) {
      const state: ThesisState = scan?.state ?? watch.state;
      const fingerprint = scan ? scan.fingerprint : watch.fingerprint;
      db.prepare(`UPDATE thesis_watches SET checkedAt = ?, state = ?, fingerprint = ?,
        alert = CASE WHEN ? THEN ? ELSE alert END,
        review = CASE WHEN ? THEN ? ELSE review END,
        evidenceAt = CASE WHEN ? THEN ? ELSE evidenceAt END
        WHERE id = ? AND revision = ? AND (checkedAt IS NULL OR checkedAt <= ?)`).run(
        checkedAt, state, fingerprint, Number(scan?.state === "watching" || scan?.state === "no-reports"), scan?.alert ? JSON.stringify(scan.alert) : null,
        Number(scan !== null), scan?.state === "watching" && !scan.alert && scan.review ? JSON.stringify(scan.review) : null,
        Number(scan !== null), scan?.state === "watching" && scan.alert ? checkedAt : null,
        watch.id, watch.revision, watch.checkedAt ?? 0,
      );
    },
    prune(before: number) {
      db.prepare(`DELETE FROM thesis_watches WHERE startedAt < ? AND state = 'ended'
        AND (alert IS NULL OR (json_extract(position, '$.terms.id') != ? AND json_extract(position, '$.terms.id') NOT LIKE 'window:%') OR startedAt < ?)`)
        .run(before, gtaScenario.id, before - 370 * 86_400_000);
    },
    close() { db.close(); },
  };
}
export type ThesisRegistry = ReturnType<typeof thesisRegistry>;
