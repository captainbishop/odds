import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Address, Base64EncodedWireTransaction, Signature } from "@solana/kit";
import type { LimitFill, LimitStatus, LimitTerms } from "./resting-limit.ts";

type SignedPlacement = { signature: Signature; wire: Base64EncodedWireTransaction };
type Attempt = ({
  kind: "fill";
  fill: LimitFill;
} | {
  kind: "refund";
}) & SignedPlacement & { lastValidBlockHeight: string };
export type RegisteredLimit = {
  order: Address; vault: Address; genesis: string; authorizationHash: string; terms: LimitTerms;
  placement: SignedPlacement; attempt: Attempt | null; status: LimitStatus;
};
type StoredOrder = { record: string; attempt: string | null; status: string };

function unpack(row: StoredOrder): RegisteredLimit {
  return { ...JSON.parse(row.record), attempt: row.attempt && JSON.parse(row.attempt), status: JSON.parse(row.status) };
}

export function restingLimitRegistry(path: string) {
  if (!isAbsolute(path)) throw new Error("The resting limit database needs an absolute path.");
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS resting_limits (
        address TEXT PRIMARY KEY, genesis TEXT NOT NULL, record TEXT NOT NULL,
        state TEXT NOT NULL, status TEXT NOT NULL, attempt TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS resting_limits_active ON resting_limits (genesis, address) WHERE state IN ('pending', 'resting');
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  let cursor = "";
  const pageSize = 12;
  return {
    add(record: Omit<RegisteredLimit, "attempt" | "status">) {
      db.prepare("INSERT INTO resting_limits VALUES (?, ?, ?, 'pending', ?, NULL) ON CONFLICT(address) DO NOTHING")
        .run(record.order, record.genesis, JSON.stringify(record), JSON.stringify({ state: "pending" }));
    },
    find(order: Address) {
      const row = db.prepare("SELECT record, attempt, status FROM resting_limits WHERE address = ?").get(order) as StoredOrder | undefined;
      return row && unpack(row);
    },
    watch(genesis: string) {
      const query = db.prepare(`SELECT address, record, attempt, status FROM resting_limits
        WHERE genesis = ? AND address > ? AND state IN ('pending', 'resting') ORDER BY address LIMIT ?`);
      let rows = query.all(genesis, cursor, pageSize) as (StoredOrder & { address: string })[];
      if (!rows.length && cursor) rows = query.all(genesis, "", pageSize) as typeof rows;
      cursor = rows.length === pageSize ? rows.at(-1)!.address : "";
      return rows.map(unpack);
    },
    markResting(order: Address) {
      db.prepare("UPDATE resting_limits SET state = 'resting', status = ? WHERE address = ? AND state = 'pending'")
        .run(JSON.stringify({ state: "resting" }), order);
    },
    reserve(order: Address, attempt: Attempt) {
      return db.prepare("UPDATE resting_limits SET attempt = ? WHERE address = ? AND state = 'resting' AND attempt IS NULL")
        .run(JSON.stringify(attempt), order).changes === 1;
    },
    clear(order: Address, attempt: Attempt) {
      db.prepare("UPDATE resting_limits SET attempt = NULL WHERE address = ? AND attempt = ?")
        .run(order, JSON.stringify(attempt));
    },
    finish(order: Address, status: Extract<LimitStatus, { state: "filled" }> | { state: "released" | "failed" }) {
      db.prepare("UPDATE resting_limits SET state = ?, status = ?, attempt = NULL WHERE address = ? AND state IN ('pending', 'resting')")
        .run(status.state, JSON.stringify(status), order);
    },
    close() { db.close(); },
  };
}

export type RestingLimitRegistry = ReturnType<typeof restingLimitRegistry>;
