import {
  assertIsFullySignedTransaction, getBase64EncodedWireTransaction, getBase64Encoder, getPublicKeyFromAddress,
  getSignatureFromTransaction, getTransactionDecoder, isBlockhash, verifySignature,
} from "@solana/kit";
import { localCloseRequest, PositionQuoteError } from "./position-server";
import { QUOTE_WINDOW, traderCloseTransaction } from "./position-protocol";
import type { CloseReviewTerms } from "./position-protocol";
import { verifyPositionVault } from "./position-vault";
import { thesisCloseReference } from "./position-thesis";
import type { ThesisCloseReference } from "./position-thesis";
import { thesisRegistry } from "./thesis-registry";
import { broadcastTransfer, rpcOptions, verifiedGenesis, walletRpc as rpc } from "./wallet-chain";

type RelayRequest = {
  position: NonNullable<ReturnType<typeof localCloseRequest>>;
  quote: CloseReviewTerms;
  thesis: ThesisCloseReference & { token: string };
  wire: string;
};

export function localCloseRelayRequest(value: unknown): RelayRequest | null {
  if (!value || typeof value !== "object") return null;
  const { position: raw, quote, thesis, wire } = value as Partial<RelayRequest>;
  const position = localCloseRequest(raw);
  if (!position || !quote || quote.vault !== position.vault || quote.genesis !== position.genesis ||
      !Number.isInteger(quote.mark) || quote.mark < 0 || quote.mark > 10_000 ||
      !Number.isSafeInteger(quote.observed) || quote.observed < 1 || !Number.isSafeInteger(quote.reviewUntil) ||
      typeof quote.blockhash !== "string" || !isBlockhash(quote.blockhash) ||
      typeof quote.lastValidBlockHeight !== "string" || !/^\d{1,20}$/.test(quote.lastValidBlockHeight) ||
      !thesis || typeof thesis.token !== "string" || !/^[a-f0-9]{64}$/.test(thesis.token) ||
      typeof thesis.digest !== "string" || !/^[a-f0-9]{64}$/.test(thesis.digest) ||
      typeof thesis.revision !== "string" || !/^[a-f\d-]{36}$/.test(thesis.revision) ||
      typeof wire !== "string" || wire.length > 1800 || !/^[A-Za-z0-9+/]+={0,2}$/.test(wire)) return null;
  return { position, quote, thesis, wire };
}

export async function relayThesisClose({ position, quote, thesis, wire }: RelayRequest, config: {
  program: string; legacyProgram: string | null; settlementDb: string;
}) {
  const { terms, vault, genesis } = position;
  if ((terms.program !== config.program && terms.program !== config.legacyProgram) || await verifiedGenesis() !== genesis) {
    throw new PositionQuoteError("This position belongs to a different Localnet deployment.");
  }
  function enforceExpiry() {
    const now = Date.now();
    if (quote.reviewUntil <= now || quote.reviewUntil > now + QUOTE_WINDOW * 1000) {
      throw new PositionQuoteError("The close quote expired. Review a fresh price.");
    }
  }
  enforceExpiry();

  const registry = thesisRegistry(config.settlementDb);
  let watch;
  try { watch = registry.read(thesis.token, position); }
  finally { registry.close(); }
  if (!watch?.alert || watch.state === "ended" || watch.revision !== thesis.revision ||
      (await thesisCloseReference({ revision: watch.revision, alert: watch.alert })).digest !== thesis.digest) {
    throw new PositionQuoteError("The thesis alert changed. Review the current position again.");
  }

  const approved = await (async () => {
    try {
      const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
      assertIsFullySignedTransaction(transaction);
      const expected = await traderCloseTransaction(terms, quote);
      if (!Buffer.from(transaction.messageBytes).equals(Buffer.from(expected.messageBytes)) ||
          getBase64EncodedWireTransaction(transaction) !== wire) return null;
      const valid = await Promise.all([terms.trader, terms.oracle].map(async (address) => {
        const signature = transaction.signatures[address];
        return signature && verifySignature(await getPublicKeyFromAddress(address), signature, transaction.messageBytes);
      }));
      return valid.every(Boolean) ? { wire: getBase64EncodedWireTransaction(transaction), signature: getSignatureFromTransaction(transaction) } : null;
    } catch { return null; }
  })();
  if (!approved) throw new PositionQuoteError("Odds requires the wallet-signed close you reviewed.");

  const [{ value, context }, height] = await Promise.all([
    rpc.getAccountInfo(vault, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions()),
    rpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions()),
  ]);
  if (!value || (await verifyPositionVault(terms, value).catch(() => null))?.state !== "open") {
    throw new PositionQuoteError("The trade is no longer open.");
  }
  const blockTime = await rpc.getBlockTime(context.slot).send(rpcOptions());
  const chainTime = blockTime === null ? null : Number(blockTime);
  if (chainTime === null || chainTime >= terms.expires || quote.observed > chainTime ||
      chainTime - quote.observed >= QUOTE_WINDOW - 2 || height >= BigInt(quote.lastValidBlockHeight)) {
    throw new PositionQuoteError("The close quote expired. Review a fresh price.");
  }
  enforceExpiry();
  await broadcastTransfer(approved.wire, approved.signature);
  return { signature: approved.signature };
}
