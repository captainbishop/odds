import type { Address } from "@solana/kit";

export const positionStatusLimit = 32;

export type PositionStatusAccount = { owner: string; data: readonly [string, string]; lamports: string };

export type PositionStatusSnapshot = {
  genesis: string;
  chainTime: number | null;
  positions: { vault: Address; accounts: readonly [PositionStatusAccount | null, PositionStatusAccount | null, PositionStatusAccount | null] | null }[];
};
