import { readFile } from "node:fs/promises";
import { createKeyPairSignerFromBytes, isAddress } from "@solana/kit";
import { localWallet } from "./wallet-chain.ts";
import { positionProgram, positionScenariosEnabled, positionThesisExitsEnabled, positionTriggersEnabled } from "./position-network.ts";

type PositionRole = "maker" | "protector" | "oracle";
const signerConfigurationError = "Invalid test position signer configuration.";
const maxSettlementOracles = 4;

async function readSignerConfig(path: string): Promise<Record<string, unknown>> {
  try {
    const input: unknown = JSON.parse(await readFile(path, "utf8"));
    if (input && typeof input === "object" && !Array.isArray(input)) return input as Record<string, unknown>;
  } catch { /* Keep paths and any malformed key data out of error messages. */ }
  throw new Error(signerConfigurationError);
}

async function positionSigner(bytes: unknown) {
  if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error(signerConfigurationError);
  }
  return createKeyPairSignerFromBytes(Uint8Array.from(bytes)).catch(() => { throw new Error(signerConfigurationError); });
}

export async function readPositionSigners(path: string, roles: readonly PositionRole[]) {
  const input = await readSignerConfig(path);
  return Promise.all(roles.map(role => positionSigner(input[role])));
}

export async function readPositionOracles(path: string) {
  const { oracle, settlementOracles = [] } = await readSignerConfig(path);
  if (!Array.isArray(settlementOracles) || settlementOracles.length > maxSettlementOracles) {
    throw new Error(signerConfigurationError);
  }
  const signers = await Promise.all([oracle, ...settlementOracles].map(positionSigner));
  if (new Set(signers.map(({ address }) => address)).size !== signers.length) throw new Error(signerConfigurationError);
  return signers;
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
