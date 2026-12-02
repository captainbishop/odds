import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createKeyPairSignerFromBytes, getBase64Decoder, getBase64EncodedWireTransaction, isAddress, partiallySignTransaction } from "@solana/kit";
import { kalshiDetail, polyDetail } from "./markets";
import { openingCollateral, openingTransaction, POSITION_SIZE, QUOTE_WINDOW } from "./position-protocol";
import type { PositionQuote, PositionRequest, PositionTerms } from "./position-protocol";
import { reviewDepth } from "./review";
import { localWallet, rpcOptions, verifiedGenesis, walletRpc as rpc } from "./wallet-chain";

export class PositionQuoteError extends Error {}

export function localPositionRequest(value: unknown): PositionRequest | null {
  if (!value || typeof value !== "object") return null;
  const { venue, id, outcome, rulesVersion, trader, side, contracts } = value as Partial<PositionRequest>;
  if ((venue !== "Kalshi" && venue !== "Polymarket") || typeof id !== "string" || id.length > 160 || !id ||
      typeof outcome !== "string" || !outcome || outcome.length > 180 || typeof rulesVersion !== "string" || !/^[a-f0-9]{64}$/.test(rulesVersion) ||
      typeof trader !== "string" || !isAddress(trader) || (side !== "up" && side !== "down") ||
      typeof contracts !== "number" || !Number.isInteger(contracts) || contracts < 1 || contracts > 100_000) return null;
  return { venue, id, outcome, rulesVersion, trader, side, contracts };
}

async function roleSigners(path: string) {
  const input: Record<string, unknown> = JSON.parse(await readFile(path, "utf8"));
  return Promise.all(["maker", "protector", "oracle"].map((role) => {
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
  return localWallet && program && isAddress(program) && signers ? { program, signers } : null;
}

export async function quoteLocalPosition(request: PositionRequest, config: NonNullable<ReturnType<typeof localPositionConfig>>): Promise<PositionQuote> {
  const { program, signers } = config;
  const [genesis, detail, [maker, protector, oracle], deployment, latest, rent, slot] = await Promise.all([
    verifiedGenesis(), request.venue === "Kalshi" ? kalshiDetail(request.id) : polyDetail(request.id), roleSigners(signers),
    rpc.getAccountInfo(program, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send(rpcOptions()),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMinimumBalanceForRentExemption(POSITION_SIZE).send(rpcOptions()),
    rpc.getSlot({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (!deployment.value?.executable) throw new PositionQuoteError("The Odds program is unavailable on Localnet.");
  if (!detail?.rules || detail.market.id !== request.id || detail.market.venue !== request.venue || detail.market.outcome !== request.outcome ||
      createHash("sha256").update(detail.rules).digest("hex") !== request.rulesVersion) {
    throw new PositionQuoteError("The outcome or venue rules changed. Refresh the market before reviewing again.");
  }
  const chainTime = await rpc.getBlockTime(slot).send(rpcOptions());
  if (chainTime === null) throw new PositionQuoteError("Localnet has not reported its clock yet.");
  const wallTime = Date.now();
  const depth = reviewDepth(detail.book, request.side, request.contracts, wallTime);
  if (!detail.book || depth.status !== "ready") throw new PositionQuoteError("The venue must return fresh depth for this size.");
  const now = Number(chainTime);
  const bookTime = Math.min(wallTime, Date.parse(detail.book.fetchedAt), Date.parse(detail.book.publishedAt ?? detail.book.fetchedAt));
  const age = Math.ceil((wallTime - bookTime) / 1000);
  // Localnet may resume a ledger whose clock is behind the live reference venue.
  const observed = now - age;
  const remaining = detail.market.closeAt ? Math.floor((Date.parse(detail.market.closeAt) - wallTime) / 1000) : Infinity;
  const termSeconds = Math.min(15 * 60, remaining);
  const expires = now + termSeconds;
  const reviewUntil = bookTime + (QUOTE_WINDOW - 2) * 1000;
  if (age > QUOTE_WINDOW - 8 || termSeconds < 45) {
    throw new PositionQuoteError("The quote is too old or the market is about to close. Try another quote or market.");
  }
  if (new Set([request.trader, maker.address, protector.address, oracle.address]).size !== 4) {
    throw new PositionQuoteError("Localnet needs four distinct position signers.");
  }
  const terms: PositionTerms = { ...request, program, maker: maker.address, protector: protector.address, oracle: oracle.address,
    nonce: randomBytes(8).readBigUInt64LE().toString(), entry: Math.round(depth.average * 10_000), observed, expires,
    blockhash: latest.value.blockhash, lastValidBlockHeight: latest.value.lastValidBlockHeight.toString() };
  if (terms.entry <= 0 || terms.entry >= 10_000) throw new PositionQuoteError("The position needs an entry between 0¢ and 100¢.");
  const { vault, transaction } = await openingTransaction(terms);
  const message = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const [fee, balances] = await Promise.all([
    rpc.getFeeForMessage(message, { commitment: "confirmed" }).send(rpcOptions()),
    rpc.getMultipleAccounts([request.trader, terms.maker, terms.protector], {
      commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 },
    }).send(rpcOptions()),
  ]);
  if (fee.value === null) throw new PositionQuoteError("The quote expired before the network could price its fee.");
  const amounts = openingCollateral(terms.entry, terms.side, terms.contracts);
  const [traderBalance, makerBalance, protectionBalance] = balances.value.map((account) => account?.lamports ?? 0n);
  if (traderBalance < amounts.trader + rent + fee.value) throw new PositionQuoteError("Add test SOL to cover your deposit, vault rent, and network fee.");
  if (makerBalance < amounts.maker || protectionBalance < amounts.protection) throw new PositionQuoteError("The Localnet maker or protection account needs test SOL.");
  const signed = await partiallySignTransaction([maker.keyPair, protector.keyPair, oracle.keyPair], transaction);
  return { terms, vault, genesis, rent: rent.toString(), networkFee: fee.value.toString(), reviewUntil, termSeconds,
    wire: getBase64EncodedWireTransaction(signed) };
}
