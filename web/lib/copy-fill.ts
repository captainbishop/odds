import { isSignature } from "@solana/kit";
import type { Signature } from "@solana/kit";
import type { MarketRef } from "./community.ts";
import { openingCollateral } from "./position-protocol.ts";
import type { PositionLeverage, PositionRequest } from "./position-protocol.ts";
import { reviewDepth } from "./review.ts";
import type { MarketDetail, Venue } from "./types.ts";

const tokenPattern = /(?<![\w-])oddsfill1\.[dl]\.[kp]\.(?:[A-Z0-9][A-Z0-9.-]{0,159}|0x[a-f0-9]{64})\.[1-9A-HJ-NP-Za-km-z]{75,90}(?![\w-])/;
export type CopyReference = { network: "devnet" | "localnet"; venue: Venue; id: string; signature: Signature };
export type CopyFill = { market: MarketRef; side: PositionRequest["side"]; leverage?: PositionLeverage; entry: number; contracts: number; expires: number; signature: Signature; vault: string };
export type CopyLimits = { entry: number; maxContracts: number; budget: bigint; drift: number; expires: number };
export type CopyDraft = { token: string; budget?: string; drift?: number };

export function parseCopyToken(text: string) {
  const token = text.length <= 2048 ? text.match(tokenPattern)?.[0] : null;
  if (!token) return null;
  // The last separator belongs to the signature. Kalshi tickers can contain dots.
  const signature = token.slice(token.lastIndexOf(".") + 1);
  const network = token[10] === "d" ? "devnet" : "localnet";
  const venue = token[12] === "k" ? "Kalshi" : "Polymarket";
  const id = token.slice(14, token.lastIndexOf("."));
  if (!isSignature(signature) || !(venue === "Kalshi" ? /^[A-Z0-9][A-Z0-9.-]{0,159}$/ : /^0x[a-f0-9]{64}$/).test(id)) return null;
  return { token, reference: { network, venue, id, signature } } as { token: string; reference: CopyReference };
}

export function copyToken(reference: CopyReference) {
  return "oddsfill1." + (reference.network === "devnet" ? "d" : "l") + "." + (reference.venue === "Kalshi" ? "k" : "p") +
    "." + reference.id + "." + reference.signature;
}

export function copyEntryLimit(side: PositionRequest["side"], entry: number, drift: number) {
  return side === "up" ? Math.min(9_999, entry + drift) : Math.max(1, entry - drift);
}

export function copyPriceAllowed(side: PositionRequest["side"], price: number, entry: number, drift: number) {
  const limit = copyEntryLimit(side, entry, drift);
  return side === "up" ? price <= limit : price >= limit;
}

export function copySize(book: MarketDetail["book"], side: PositionRequest["side"], now: number, limits: CopyLimits) {
  let low = 1, high = limits.maxContracts, best = 0;
  while (low <= high) {
    const size = Math.floor((low + high) / 2);
    const depth = reviewDepth(book, side, size, now);
    const entry = depth.status === "ready" ? Math.round(depth.average * 10_000) : 0;
    if (depth.status === "ready" && entry > 0 && entry < 10_000 &&
        copyPriceAllowed(side, Math.round(depth.limit * 10_000), limits.entry, limits.drift) &&
        openingCollateral(entry, side, size).trader <= limits.budget) {
      best = size;
      low = size + 1;
    } else high = size - 1;
  }
  return best;
}
