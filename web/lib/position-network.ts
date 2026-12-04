import { isAddress } from "@solana/kit";
import { localWallet } from "./wallet-chain.ts";

const localProgram = process.env.NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM;
const devnetProgram = process.env.NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM;
const program = localWallet ? localProgram : devnetProgram;

export const positionProgram = program && isAddress(program) ? program : null;
export const positionTriggersEnabled = Boolean(positionProgram && process.env.NEXT_PUBLIC_ODDS_LOCAL_TPSL === "1");
export const positionThesisExitsEnabled = Boolean(positionProgram && process.env.NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS === "1");
export const positionScenariosEnabled = Boolean(positionProgram && process.env.NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS === "1");
export const restingLimitsEnabled = Boolean(positionProgram && process.env.NEXT_PUBLIC_ODDS_RESTING_LIMITS === "1");
