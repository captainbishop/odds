import { readFile } from "node:fs/promises";
import { createKeyPairSignerFromBytes, isAddress } from "@solana/kit";
import { localWallet } from "./wallet-chain.ts";

type PositionRole = "maker" | "protector" | "oracle";

export async function readPositionSigners(path: string, roles: readonly PositionRole[]) {
  const input: Record<string, unknown> = JSON.parse(await readFile(path, "utf8"));
  return Promise.all(roles.map((role) => {
    const bytes = input[role];
    if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error("Invalid Localnet signer configuration.");
    }
    return createKeyPairSignerFromBytes(Uint8Array.from(bytes));
  }));
}

export function localPositionConfig() {
  const program = process.env.NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM;
  const signers = process.env.ODDS_LOCAL_POSITION_SIGNERS_FILE;
  const legacyProgram = process.env.NEXT_PUBLIC_ODDS_LOCAL_LEGACY_POSITION_PROGRAM;
  const triggers = process.env.NEXT_PUBLIC_ODDS_LOCAL_TPSL === "1";
  const thesisExits = process.env.NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS === "1";
  const scenarios = process.env.NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS === "1";
  const settlementDb = process.env.ODDS_LOCAL_SETTLEMENT_DB;
  return localWallet && program && isAddress(program) && signers ? { program, signers, settlementDb, triggers, thesisExits, scenarios, legacyProgram: legacyProgram && isAddress(legacyProgram) ? legacyProgram : null } : null;
}
