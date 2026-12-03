import { getAddressEncoder, getBase64Encoder } from "@solana/kit";
import { marketDigest, openingCollateral, positionPriceResult, POSITION_SIZE } from "./position-protocol.ts";
import type { PositionTerms } from "./position-protocol.ts";
import type { PositionSettlement } from "./wallet-store.ts";

type VaultAccount = {
  owner: string;
  data: readonly [string, string];
  lamports: bigint;
};
type VerifiedPosition = { state: "open" } | { state: "settled" | "refunded"; settlement: PositionSettlement };

function equalBytes(left: Uint8Array, right: ArrayLike<number>) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export async function verifyPositionVault(terms: PositionTerms, value: VaultAccount): Promise<VerifiedPosition> {
  const data = getBase64Encoder().encode(value.data[0]);
  if (value.owner !== terms.program || data.length !== Number(POSITION_SIZE)) throw new Error("The vault account could not be verified.");
  const view = new DataView(Uint8Array.from(data).buffer);
  const accounts = [terms.trader, terms.maker, terms.protector, terms.oracle];
  const proposed = openingCollateral(terms.entry, terms.side, terms.contracts);
  if (!accounts.every((address, index) => equalBytes(data.slice(1 + index * 32, 33 + index * 32), getAddressEncoder().encode(address))) ||
      view.getBigUint64(129, true) !== BigInt(terms.nonce) || !equalBytes(data.slice(137, 169), await marketDigest(terms)) ||
      view.getUint8(169) !== Number(terms.side === "down") || view.getUint16(170, true) !== terms.entry ||
      view.getBigUint64(172, true) !== BigInt(terms.contracts) || view.getBigUint64(180, true) !== proposed.trader ||
      view.getBigUint64(188, true) !== proposed.closeFee || view.getBigUint64(196, true) !== proposed.maker ||
      view.getBigUint64(204, true) !== proposed.protection || view.getBigInt64(212, true) !== BigInt(terms.expires)) {
    throw new Error("The vault terms do not match your position.");
  }
  const state = view.getUint8(0);
  const total = proposed.trader + proposed.maker + proposed.protection;
  if (state === 1 && value.lamports >= total) return { state: "open" };
  if (state === 2 || state === 3) {
    const mark = view.getUint16(220, true);
    const traderPayout = view.getBigUint64(222, true);
    const makerPayout = view.getBigUint64(230, true);
    const protectionReturned = view.getBigUint64(238, true);
    if (mark > 10_000 || traderPayout + makerPayout + protectionReturned !== total) {
      throw new Error("The settlement amounts could not be verified.");
    }
    const { pnl, reserveUsed } = positionPriceResult(terms, mark);
    const valid = state === 2
      ? traderPayout === proposed.trader - proposed.closeFee + pnl + reserveUsed && protectionReturned === proposed.protection - reserveUsed
      : mark === terms.entry && traderPayout === proposed.trader && protectionReturned === proposed.protection;
    if (!valid) throw new Error("The settlement does not match the funded terms.");
    return { state: state === 2 ? "settled" : "refunded", settlement: { mark, traderPayout, protectionReturned } };
  }
  throw new Error("The position state could not be verified.");
}
