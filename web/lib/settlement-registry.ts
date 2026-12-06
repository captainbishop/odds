import { DatabaseSync } from "node:sqlite";
import { isAbsolute } from "node:path";
import type { Address, Base64EncodedWireTransaction, Signature } from "@solana/kit";
import { PERP_POSITION } from "./position-protocol.ts";
import type { PerpExit, PositionTerms } from "./position-protocol.ts";

export type ClosingMark = { mark: number; observed: number; sourceTime: number };
export type SettlementAttempt = ClosingMark & {
  signature: Signature;
  wire: Base64EncodedWireTransaction;
  lastValidBlockHeight: string;
  oracleRevision?: string;
  triggerRevision?: string;
  thesisEvidence?: string;
  scenarioResolution?: boolean;
  perpExit?: PerpExit;
};
export type RegisteredPosition = { vault: Address; genesis: string; terms: PositionTerms };
type DuePosition = RegisteredPosition & { sample: ClosingMark | null; attempt: SettlementAttempt | null };
const pageSize = 24;
type StoredPosition = { vault: Address; genesis: string; terms: string; sample: string | null; attempt: string | null };

export function settlementRegistry(path: string) {
  if (!isAbsolute(path)) throw new Error("The settlement database needs an absolute path.");
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS positions (
        vault TEXT PRIMARY KEY, genesis TEXT NOT NULL, expires INTEGER NOT NULL, terms TEXT NOT NULL,
        sample TEXT, sample_at INTEGER, attempt TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS positions_due ON positions(genesis, expires);
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  let watchAfter = "";
  function positions(rows: StoredPosition[]): DuePosition[] {
    return rows.map(({ vault, genesis, terms, sample, attempt }) => ({
      vault, genesis, terms: JSON.parse(terms), sample: sample && JSON.parse(sample), attempt: attempt && JSON.parse(attempt),
    }));
  }
  return {
    add({ vault, genesis, terms }: RegisteredPosition) {
      db.prepare("INSERT INTO positions (vault, genesis, expires, terms) VALUES (?, ?, ?, ?)")
        .run(vault, genesis, terms.expires, JSON.stringify(terms));
    },
    ensure({ vault, genesis, terms }: RegisteredPosition) {
      db.prepare("INSERT INTO positions (vault, genesis, expires, terms) VALUES (?, ?, ?, ?) ON CONFLICT(vault) DO NOTHING")
        .run(vault, genesis, terms.expires, JSON.stringify(terms));
    },
    due(genesis: string, before: number) {
      return positions(db.prepare("SELECT vault, genesis, terms, sample, attempt FROM positions WHERE genesis = ? AND expires > ? AND expires <= ? ORDER BY expires LIMIT ?")
        .all(genesis, PERP_POSITION, before, pageSize) as StoredPosition[]);
    },
    watch(genesis: string, after: number, includeLegacy = true) {
      const query = db.prepare("SELECT vault, genesis, terms, sample, attempt FROM positions WHERE genesis = ? AND (expires = ? OR (? AND expires > ?)) AND vault > ? ORDER BY vault LIMIT ?");
      let rows = query.all(genesis, PERP_POSITION, Number(includeLegacy), after, watchAfter, pageSize) as StoredPosition[];
      if (!rows.length && watchAfter) rows = query.all(genesis, PERP_POSITION, Number(includeLegacy), after, "", pageSize) as StoredPosition[];
      watchAfter = rows.length === pageSize ? rows.at(-1)!.vault : "";
      return positions(rows);
    },
    remember(vault: Address, sample: ClosingMark) {
      db.prepare("UPDATE positions SET sample = ?, sample_at = ? WHERE vault = ? AND attempt IS NULL AND (sample_at IS NULL OR sample_at < ?)")
        .run(JSON.stringify(sample), sample.sourceTime, vault, sample.sourceTime);
    },
    discardMark(vault: Address, sample: ClosingMark | null) {
      if (sample) db.prepare("UPDATE positions SET sample = NULL, sample_at = NULL WHERE vault = ? AND attempt IS NULL AND sample_at = ?")
        .run(vault, sample.sourceTime);
    },
    reserve(vault: Address, attempt: SettlementAttempt) {
      if (attempt.triggerRevision !== undefined || attempt.thesisEvidence !== undefined || attempt.scenarioResolution || attempt.perpExit) {
        return db.prepare("UPDATE positions SET attempt = ? WHERE vault = ? AND attempt IS NULL")
          .run(JSON.stringify(attempt), vault).changes === 1;
      }
      return db.prepare("UPDATE positions SET attempt = ? WHERE vault = ? AND attempt IS NULL AND sample_at = ?")
        .run(JSON.stringify(attempt), vault, attempt.sourceTime).changes === 1;
    },
    release(vault: Address, attempt: SettlementAttempt) {
      db.prepare("UPDATE positions SET attempt = NULL WHERE vault = ? AND attempt = ?")
        .run(vault, JSON.stringify(attempt));
    },
    finish(vault: Address) {
      return db.prepare("DELETE FROM positions WHERE vault = ?").run(vault).changes === 1;
    },
    close() { db.close(); },
  };
}

export type SettlementRegistry = ReturnType<typeof settlementRegistry>;
