import {
  appendTransactionMessageInstruction, assertIsFullySignedTransaction, compileTransaction,
  createTransactionMessage, getBase58Decoder, getBase64Decoder, getBase64Encoder,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, partiallySignTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address, Base58EncodedBytes, KeyPairSigner, Signature } from "@solana/kit";
import {
  communityMarketAction, communityProgram, communityRefundDeadline, decodeCommunityMarket,
} from "./community-market.ts";
import { readCommunityMarket } from "./community-market-chain.ts";
import { broadcastTransfer, rpcOptions, verifiedGenesis, walletRpc } from "./wallet-chain.ts";

const feeReserve = 10_000_000n;
const maxFee = 10_000n;
const matchedPrefix = getBase58Decoder().decode(new Uint8Array([...new TextEncoder().encode("ODDSCM01"), 1])) as Base58EncodedBytes;

type RefundAttempt = {
  market: Address; signature: Signature; lastValidBlockHeight: bigint;
  wire: ReturnType<typeof getBase64EncodedWireTransaction>;
};
type RefundEvent = { status: string; market?: Address; signature?: Signature; refundAt?: string };
type RefundLog = (event: RefundEvent) => void;

async function broadcastRefund(rpc: typeof walletRpc, attempt: RefundAttempt, log: RefundLog) {
  let status = "refund-submitted";
  try { await broadcastTransfer(attempt.wire, attempt.signature, rpc); }
  catch { status = "refund-awaiting-confirmation"; }
  log({ status, market: attempt.market, signature: attempt.signature });
  return attempt;
}

export async function runCommunityRefunds(rpc: typeof walletRpc, payer: KeyPairSigner, log: RefundLog,
  pending?: RefundAttempt, target?: Address,
) {
  await verifiedGenesis(rpc);
  if (pending) {
    const { value: [status] } = await rpc.getSignatureStatuses([pending.signature]).send(rpcOptions());
    if (status?.confirmationStatus === "finalized") {
      log({ status: status.err ? "refund-failed" : "refund-confirmed", market: pending.market, signature: pending.signature });
      return;
    }
    if (status) return pending;
    const height = await rpc.getBlockHeight({ commitment: "finalized" }).send(rpcOptions());
    if (height <= pending.lastValidBlockHeight) return broadcastRefund(rpc, pending, log);
    log({ status: "refund-expired", market: pending.market, signature: pending.signature });
    return;
  }

  const slot = await rpc.getSlot({ commitment: "finalized" }).send(rpcOptions());
  const clock = await rpc.getBlockTime(slot).send(rpcOptions());
  if (clock === null) throw new Error("Solana time is temporarily unavailable.");
  const now = Number(clock);
  let markets;
  if (target) {
    markets = [await readCommunityMarket(target, rpc)];
  } else {
    const accounts = await rpc.getProgramAccounts(communityProgram, {
      commitment: "finalized", encoding: "base64", withContext: false,
      filters: [{ memcmp: { offset: 0n, bytes: matchedPrefix, encoding: "base58" } }],
    }).send(rpcOptions());
    const base64 = getBase64Encoder();
    markets = await Promise.all(accounts.map(({ pubkey, account }) => account.owner === communityProgram
      ? decodeCommunityMarket(pubkey, new Uint8Array(base64.encode(account.data[0]))) : null));
  }
  const eligible = markets.flatMap(market => {
    const deadline = market && communityRefundDeadline(market);
    return market && deadline !== null ? [{ market, deadline }] : [];
  }).sort((left, right) => left.deadline - right.deadline);
  const next = eligible.find(({ deadline }) => now >= deadline);
  if (!next) {
    if (target) {
      const waiting = eligible[0];
      log(waiting
        ? { status: "waiting-for-refund-window", market: target, refundAt: new Date(waiting.deadline * 1_000).toISOString() }
        : { status: markets[0] ? "market-not-refundable" : "market-not-found", market: target });
    }
    return;
  }
  const { market } = next;
  const [latest, balance] = await Promise.all([
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
    rpc.getBalance(payer.address, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  const instruction = communityMarketAction(market, payer.address, "refund", now);
  const transaction = compileTransaction(appendTransactionMessageInstruction(instruction,
    setTransactionMessageLifetimeUsingBlockhash(latest.value,
      setTransactionMessageFeePayer(payer.address, createTransactionMessage({ version: 0 })))));
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof rpc.getFeeForMessage>[0];
  const fee = (await rpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions())).value;
  if (fee === null || fee > maxFee || balance.value < feeReserve + fee) {
    log({ status: "refund-fee-budget", market: market.address });
    return;
  }
  const signed = await partiallySignTransaction([payer.keyPair], transaction);
  assertIsFullySignedTransaction(signed);
  return broadcastRefund(rpc, {
    market: market.address, signature: getSignatureFromTransaction(signed), wire: getBase64EncodedWireTransaction(signed),
    lastValidBlockHeight: latest.value.lastValidBlockHeight,
  }, log);
}
