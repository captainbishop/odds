import { isScenarioMarket, scenarioOutcome } from "./scenario.ts";
import type { ScenarioResult } from "./types.ts";
import { getAddressDecoder, getAddressEncoder, getBase64Encoder } from "@solana/kit";
import type { Address } from "@solana/kit";
import { crossesLiquidation, marketDigest, positionAddress, positionCollateral, positionPriceResult, validTriggerLevels, ORACLE_ROTATION_SIZE, PERP_POSITION, POSITION_SIZE, SYSTEM, TRIGGER_OFF, TRIGGER_SIZE, THESIS_EXIT_SIZE } from "./position-protocol.ts";
import type { OracleRotationTerms, PositionTerms, PositionTriggers, ThesisExitApproval } from "./position-protocol.ts";
import type { PositionSettlement } from "./wallet-store.ts";

export type VaultAccount = {
  owner: string;
  data: readonly [string, string];
  lamports: bigint;
};
type OracleAuthority = { oracle: Address; oracleRevision: bigint };
type VerifiedPosition = OracleAuthority & ({ state: "open" } | { state: "settled" | "refunded"; settlement: PositionSettlement });

export function verifyPositionTriggers(program: string, account: VaultAccount | null, side: PositionTerms["side"]): PositionTriggers | null {
  if (!account) return null;
  const data = getBase64Encoder().encode(account.data[0]);
  if (account.owner === SYSTEM && data.length === 0) return null; // The PDA can be funded before it is allocated.
  if (account.owner !== program || data.length !== Number(TRIGGER_SIZE)) throw new Error("The TP/SL account could not be verified.");
  const view = new DataView(Uint8Array.from(data).buffer);
  const revision = view.getBigUint64(0, true);
  const armed = Number(view.getBigInt64(8, true));
  const take = view.getUint16(16, true);
  const stop = view.getUint16(18, true);
  const fired = view.getUint8(20);
  const levels = { takeProfit: take === TRIGGER_OFF ? null : take, stopLoss: stop === TRIGGER_OFF ? null : stop };
  if (!revision || !Number.isSafeInteger(armed) || armed <= 0 || !validTriggerLevels(side, levels) || fired > 2 ||
      (fired === 1 && levels.takeProfit === null) || (fired === 2 && levels.stopLoss === null)) {
    throw new Error("The TP/SL state could not be verified.");
  }
  return { ...levels, revision: revision.toString(), armed, fired: fired === 1 ? "takeProfit" : fired === 2 ? "stopLoss" : null };
}

export function verifyThesisExitApproval(program: string, account: VaultAccount | null): ThesisExitApproval | null {
  if (!account) return null;
  const data = getBase64Encoder().encode(account.data[0]);
  if (account.owner === SYSTEM && data.length === 0) return null;
  if (account.owner !== program || data.length !== Number(THESIS_EXIT_SIZE)) throw new Error("The thesis exit approval could not be verified.");
  const view = new DataView(Uint8Array.from(data).buffer);
  const kind = view.getUint8(0);
  const armed = Number(view.getBigInt64(1, true));
  const commitment = data.slice(9, 41);
  const evidence = data.slice(41, 73);
  if (!Number.isSafeInteger(armed) || armed <= 0 || kind < 1 || kind > 3 || !commitment.some(Boolean) ||
      (kind === 3) !== evidence.some(Boolean)) throw new Error("The thesis exit approval could not be verified.");
  const hex = (bytes: ArrayLike<number>) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return { state: kind === 1 ? "armed" : kind === 2 ? "revoked" : "fired", armed,
    commitment: hex(commitment), evidence: hex(evidence) };
}

function equalBytes(left: Uint8Array, right: ArrayLike<number>) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function positionData(program: Address, value: VaultAccount) {
  const data = Uint8Array.from(getBase64Encoder().encode(value.data[0]));
  if (value.owner !== program || (data.length !== Number(POSITION_SIZE) && data.length !== Number(POSITION_SIZE + ORACLE_ROTATION_SIZE))) {
    throw new Error("The vault account could not be verified.");
  }
  return { data, view: new DataView(data.buffer) };
}

function oracleAuthority(data: Uint8Array, view: DataView, parties: readonly Address[], originalOracle: Address, perp: boolean): OracleAuthority {
  const offset = Number(POSITION_SIZE);
  if (data.length === offset) return { oracle: originalOracle, oracleRevision: 0n };
  const oracle = getAddressDecoder().decode(data.subarray(offset, offset + 32));
  const oracleRevision = view.getBigUint64(offset + 32, true);
  if (!perp || oracleRevision === 0n || oracle === SYSTEM || parties.includes(oracle)) throw new Error("Invalid vault oracle rotation.");
  return { oracle, oracleRevision };
}

export async function readOracleRotationVault(program: Address, vault: Address, value: VaultAccount) {
  const { data, view } = positionData(program, value);
  if (data[0] !== 1 || view.getBigInt64(212, true) !== BigInt(PERP_POSITION)) throw new Error("Oracle rotation requires an open event position.");
  const decode = (offset: number) => getAddressDecoder().decode(data.subarray(offset, offset + 32));
  const terms: OracleRotationTerms = { program, trader: decode(1), maker: decode(33), protector: decode(65), nonce: view.getBigUint64(129, true).toString() };
  const parties = [terms.trader, terms.maker, terms.protector];
  if (await positionAddress(terms) !== vault) throw new Error("The vault address does not match the position.");
  const collateral = [180, 196, 204].reduce((total, offset) => total + view.getBigUint64(offset, true), 0n);
  if (value.lamports < collateral) throw new Error("The vault collateral could not be verified.");
  return { terms, ...oracleAuthority(data, view, parties, decode(97), true), collateral };
}

export async function verifyPositionVault(terms: PositionTerms, value: VaultAccount): Promise<VerifiedPosition> {
  const { data, view } = positionData(terms.program, value);
  const accounts = [terms.trader, terms.maker, terms.protector, terms.oracle];
  const scenario = isScenarioMarket(terms);
  const perp = terms.expires === PERP_POSITION && !scenario;
  const proposed = positionCollateral(terms);
  if (!accounts.every((address, index) => equalBytes(data.slice(1 + index * 32, 33 + index * 32), getAddressEncoder().encode(address))) ||
      view.getBigUint64(129, true) !== BigInt(terms.nonce) || !equalBytes(data.slice(137, 169), await marketDigest(terms)) ||
      view.getUint8(169) !== Number(terms.side === "down") || view.getUint16(170, true) !== terms.entry ||
      view.getBigUint64(172, true) !== BigInt(terms.contracts) || view.getBigUint64(180, true) !== proposed.trader ||
      view.getBigUint64(188, true) !== proposed.closeFee || view.getBigUint64(196, true) !== proposed.maker ||
      view.getBigUint64(204, true) !== proposed.protection || view.getBigInt64(212, true) !== BigInt(terms.expires)) {
    throw new Error("The vault terms do not match your position.");
  }
  const state = view.getUint8(0);
  const authority = oracleAuthority(data, view, accounts.slice(0, 3), terms.oracle, perp);
  const total = proposed.trader + proposed.maker + proposed.protection;
  if (state === (scenario ? 4 : 1) && value.lamports >= total) return { state: "open", ...authority };
  const scenarioResult: ScenarioResult | undefined = scenario && state >= 6 && state <= 8
    ? [state >= 7 ? 1 : 0, state === 7 ? 0 : 1] : undefined;
  const reason = perp ? state === 9 ? "void" : state === 10 ? "liquidation" : state === 11 ? "resolution" : undefined : undefined;
  if (state === 2 || (state === 3 && !perp) || scenarioResult || reason) {
    const mark = view.getUint16(220, true);
    const traderPayout = view.getBigUint64(222, true);
    const makerPayout = view.getBigUint64(230, true);
    const protectionReturned = view.getBigUint64(238, true);
    if (mark > 10_000 || traderPayout + makerPayout + protectionReturned !== total ||
        (scenarioResult && mark !== Number(scenarioOutcome(...scenarioResult)) * 10_000) ||
        (reason === "liquidation" && !crossesLiquidation(terms, mark))) {
      throw new Error("The settlement amounts could not be verified.");
    }
    const { pnl, reserveUsed } = positionPriceResult(terms, mark);
    const refunded = state === 3 || reason === "void";
    const valid = !refunded
      ? traderPayout === proposed.trader - proposed.closeFee + pnl + reserveUsed && protectionReturned === proposed.protection - reserveUsed
      : mark === terms.entry && traderPayout === proposed.trader && protectionReturned === proposed.protection;
    if (!valid) throw new Error("The settlement does not match the funded terms.");
    return { state: refunded ? "refunded" : "settled", ...authority, settlement: { mark, traderPayout, protectionReturned,
      ...(scenarioResult && { scenarioResult }), ...(reason && { reason }) } };
  }
  throw new Error("The position state could not be verified.");
}
