import { mentionsOdds } from "./odds-agent.ts";
import type { MarketRef } from "./community.ts";
import type { PositionLeverage } from "./position-protocol.ts";

export type PositionDraft = { market: MarketRef; side: "up" | "down" | null; contracts: number | null };
export type AgentPositionDraft = PositionDraft & { budget?: string; leverage?: PositionLeverage; entryLimit?: number; ticketOnly?: true };
export type PositionIntent = Omit<PositionDraft, "market"> & { kind: "review" } | { kind: "copy" };

export function previewContracts(value: string | null) {
  const contracts = value && /^\d{1,6}$/.test(value) ? Number(value) : 0;
  return contracts >= 1 && contracts <= 100_000 ? contracts : null;
}

export function localnetReviewLink(origin: string | undefined, { market, side, contracts }: PositionDraft) {
  if (!origin || !side || contracts === null || previewContracts(String(contracts)) === null) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.username || url.password) return null;
    const query = new URLSearchParams({ view: "markets", venue: market.venue, market: market.id,
      side: side === "up" ? "long" : "short", size: String(contracts) });
    return `${url.origin}/?${query}#trade-ticket`;
  } catch { return null; }
}

export function positionIntent(text: string): PositionIntent | null {
  if (!mentionsOdds(text)) return null;
  const command = text.replace(/(?:^|[^\w@])@odds(?:agent)?\b/gi, " ").trim().replace(/^[,:\s]+/, "");
  const start = command.replace(/^(?:(?:can|could|would) you\s+|please\s+|help me\s+|i (?:want|would like) to\s+|i['’]d like to\s+)+/i, "");
  if (/^(?:copy(?:trade)?|mirror)\b/i.test(start)) return { kind: "copy" };

  const directions = [...new Set([...start.matchAll(/\b(long|short)\b/gi)].map((match) => match[1].toLowerCase()))];
  const units = [...start.matchAll(/([+-]?\d[\d,.]*)\s*[- ]?\s*(?:contracts?|units?)\b/gi)];
  const direct = /^(?:open|prepare|draft|review|take)\s+(?:(?:a|an|the|my|me|this|new|test)\s+)*(?:(?:long|short)\s+)?(?:position|trade|order)\b/i.test(start);
  const directional = /^(?:open|go)\b/i.test(start) && directions.length > 0;
  const sized = /^(?:long|short)(?:$|[.!?]|\s+(?:for\s+)?\d)/i.test(start);
  const isRequest = direct || directional || sized || /^open[.!?]?$/i.test(start);
  if (!isRequest) return null;

  const side = directions.length === 1 ? directions[0] === "long" ? "up" : "down" : null;
  const size = units.length === 1 ? units[0][1] : start.match(/^(?:go )?(?:long|short)\s+(\d{1,6})[.!?]?$/i)?.[1];
  const normalized = size && /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(size) ? Number(size.replaceAll(",", "")) : 0;
  return { kind: "review", side, contracts: normalized >= 1 && normalized <= 100_000 ? normalized : null };
}
