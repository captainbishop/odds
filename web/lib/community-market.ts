import {
  AccountRole, address, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, isAddress,
} from "@solana/kit";
import type { Address, Instruction } from "@solana/kit";

export const communityProgram = address("BQUEvcyaXFCr6WHDW2k3rNtCwUnysTmg7npEHj42C8ka");
const system = address("11111111111111111111111111111111");
const bytes = new TextEncoder();
const text = new TextDecoder("utf-8", { fatal: true });
const seed = bytes.encode("community-market");
const discriminator = "ODDSCM01";
export const resolutionWindow = 7 * 86_400;
const u64Max = (1n << 64n) - 1n;

export const communityStates = ["Open", "Matched", "Yes won", "No won", "Refunded", "Canceled"] as const;
export type CommunityResult = "yes" | "no" | "void";
export type CommunityDraft = {
  question: string; rule: string; source: string; resolver: Address; closes: number; creatorYes: boolean;
  creatorStake: string; takerStake: string;
};
export type CommunityMarket = CommunityDraft & {
  address: Address; creator: Address; taker: Address | null; nonce: string; status: 0 | 1 | 2 | 3 | 4 | 5;
};
export type CommunityAction = "take" | "cancel" | "refund" | CommunityResult;
export type CommunityTradeDraft = { market: Address; side: "Yes" | "No"; stake: string; payout: string };

export function communityMarketUrl(market: Address, review = false) {
  return "/community-markets?market=" + market + (review ? "&review=take" : "");
}

export function communityMarketLink(prompt: string) {
  for (const token of prompt.match(/(?:https?:\/\/|\/community-markets\?)[^\s<>"')]+/g) ?? []) {
    const url = URL.parse(token.replace(/[,.!;]+$/, ""), "https://tryodds.vercel.app");
    const market = url?.searchParams.get("market");
    if (url?.pathname === "/community-markets" && typeof market === "string" && isAddress(market)) return market;
  }
}

function writeText(value: Uint8Array) {
  const result = new Uint8Array(value.length + 4);
  new DataView(result.buffer).setUint32(0, value.length, true);
  result.set(value, 4);
  return result;
}

function concatenate(...pieces: Uint8Array[]) {
  const data = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let offset = 0;
  for (const piece of pieces) { data.set(piece, offset); offset += piece.length; }
  return data;
}

export function communitySource(value: string) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password && !/\s/u.test(value)
    ? url.href : null;
}

export function validateCommunityDraft(draft: CommunityDraft, creator: Address, now: number) {
  const validText = (value: string, min: number, max: number) =>
    bytes.encode(value).length >= min && bytes.encode(value).length <= max &&
    value === value.trim() && !/\p{Cc}/u.test(value);
  if (!validText(draft.question, 8, 120) || !validText(draft.rule, 16, 280)) {
    throw new Error("Enter a question and a clear Yes rule. Use up to 120 and 280 bytes, respectively.");
  }
  if (!validText(draft.source, 9, 160) || !communitySource(draft.source)) throw new Error("Enter a valid HTTPS resolution source.");
  if (!isAddress(draft.resolver) || draft.resolver === creator || draft.resolver === system) throw new Error("Choose a separate Solana resolver wallet.");
  if (!Number.isSafeInteger(draft.closes) || draft.closes <= now || draft.closes > now + 90 * 86_400) {
    throw new Error("Choose a close time within the next 90 days.");
  }
  const deposit = BigInt(draft.creatorStake);
  const match = BigInt(draft.takerStake);
  if (deposit < 1n || match < 1n || deposit + match > u64Max) throw new Error("Enter a positive test SOL stake for each side.");
}

export async function communityAddress(creator: Address, nonce: bigint) {
  const value = new Uint8Array(8);
  new DataView(value.buffer).setBigUint64(0, nonce, true);
  return (await getProgramDerivedAddress({ programAddress: communityProgram, seeds: [seed, getAddressEncoder().encode(creator), value] }))[0];
}

const writable = (address: Address) => ({ address, role: AccountRole.WRITABLE });
const readonly = (address: Address) => ({ address, role: AccountRole.READONLY });
const signer = (address: Address, write = true) =>
  ({ address, role: write ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER });

export async function createCommunityInstruction(creator: Address, draft: CommunityDraft, now: number, nonce: bigint) {
  validateCommunityDraft(draft, creator, now);
  const fixed = new Uint8Array(34);
  const view = new DataView(fixed.buffer);
  view.setBigUint64(1, nonce, true);
  view.setBigInt64(9, BigInt(draft.closes), true);
  fixed[17] = draft.creatorYes ? 1 : 0;
  view.setBigUint64(18, BigInt(draft.creatorStake), true);
  view.setBigUint64(26, BigInt(draft.takerStake), true);
  const strings = [draft.question, draft.rule, draft.source].map((value) => writeText(bytes.encode(value)));
  const data = concatenate(fixed, ...strings);
  const market = await communityAddress(creator, nonce);
  const instruction: Instruction = { programAddress: communityProgram, data,
    accounts: [writable(market), signer(creator), readonly(draft.resolver), readonly(system)] };
  return { market, instruction, rentSize: 138 + strings.reduce((sum, value) => sum + value.length, 0) };
}

export function communityRefundDeadline({ status, closes, taker }: CommunityMarket) {
  return status === 1 && taker ? closes + resolutionWindow : null;
}

export function communityMarketAction(market: CommunityMarket, owner: Address, action: CommunityAction, now: number): Instruction {
  const { status, creator, resolver, taker, closes } = market;
  const accounts = [writable(market.address)];
  const instruction = (data: number[], rest: typeof accounts) =>
    ({ programAddress: communityProgram, accounts: [...accounts, ...rest], data: new Uint8Array(data) });
  if (action === "take" && status === 0 && now < closes && owner !== creator && owner !== resolver) {
    return instruction([1], [signer(owner), readonly(system)]);
  }
  if (action === "cancel" && status === 0 && (owner === creator || now >= closes)) {
    return instruction([2], [owner === creator ? signer(creator) : writable(creator)]);
  }
  const refundDeadline = communityRefundDeadline(market);
  if (refundDeadline !== null && taker && now >= closes) {
    if (action === "refund" && now >= refundDeadline) return instruction([4], [writable(creator), writable(taker)]);
    if (owner === resolver && now < refundDeadline && (action === "yes" || action === "no" || action === "void")) {
      return instruction([3, action === "yes" ? 2 : action === "no" ? 3 : 4],
        [signer(resolver, false), writable(creator), writable(taker)]);
    }
  }
  throw new Error("This action is unavailable in the current market state or for this wallet.");
}

export async function decodeCommunityMarket(market: Address, data: Uint8Array): Promise<CommunityMarket | null> {
  try {
    if (data.length < 150 || data.length > 710 || text.decode(data.subarray(0, 8)) !== discriminator) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const status = data[8];
    if (status > 5 || data[9] > 1) return null;
    const decode = getAddressDecoder();
    const creator = decode.decode(data.subarray(42, 74));
    const resolver = decode.decode(data.subarray(74, 106));
    const addressOfTaker = decode.decode(data.subarray(106, 138));
    const taker = addressOfTaker === system ? null : addressOfTaker;
    const nonce = view.getBigUint64(10, true);
    if (market !== await communityAddress(creator, nonce)) return null;
    const closes = Number(view.getBigInt64(18, true));
    const creatorStake = view.getBigUint64(26, true).toString();
    const takerStake = view.getBigUint64(34, true).toString();
    let offset = 138;
    const strings = Array.from({ length: 3 }, () => {
      const size = view.getUint32(offset, true);
      offset += 4;
      const value = text.decode(data.subarray(offset, offset + size));
      offset += size;
      return value;
    });
    if (offset !== data.length) return null;
    const [question, rule, source] = strings;
    return { address: market, status: status as CommunityMarket["status"], creatorYes: data[9] === 1, nonce: nonce.toString(),
      closes, creatorStake, takerStake, creator, resolver, taker, question, rule, source };
  } catch {
    return null;
  }
}
