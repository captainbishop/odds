import { readFile } from "node:fs/promises";
import { createKeyPairSignerFromBytes, isAddress } from "@solana/kit";
import { localWallet } from "./wallet-chain.ts";
import { positionProgram, positionScenariosEnabled, positionThesisExitsEnabled, positionTriggersEnabled } from "./position-network.ts";

type PositionRole = "maker" | "protector" | "oracle";

export async function readPositionSigners(path: string, roles: readonly PositionRole[]) {
  const input: Record<string, unknown> = JSON.parse(await readFile(path, "utf8"));
  return Promise.all(roles.map((role) => {
    const bytes = input[role];
    if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error("Invalid test position signer configuration.");
    }
    return createKeyPairSignerFromBytes(Uint8Array.from(bytes));
  }));
}

export function localPositionConfig() {
  const program = positionProgram;
  const signers = process.env.ODDS_LOCAL_POSITION_SIGNERS_FILE;
  const legacyProgram = localWallet ? process.env.NEXT_PUBLIC_ODDS_LOCAL_LEGACY_POSITION_PROGRAM : undefined;
  const settlementDb = process.env.ODDS_LOCAL_SETTLEMENT_DB;
  return program && signers ? { program, signers, settlementDb, triggers: positionTriggersEnabled,
    thesisExits: positionThesisExitsEnabled, scenarios: positionScenariosEnabled,
    eventPerps: process.env.ODDS_EVENT_PERPS === "1",
    legacyProgram: legacyProgram && isAddress(legacyProgram) ? legacyProgram : null } : null;
}
