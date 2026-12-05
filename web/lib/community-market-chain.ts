import {
  appendTransactionMessageInstruction, assertIsFullySignedTransaction, compileTransaction, createTransactionMessage,
  getBase64Encoder, getBase64Decoder, getBase64EncodedWireTransaction, getSignatureFromTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import type { OddsWallet } from "./odds-wallet.ts";
import { broadcastTransfer, rpcOptions, transferStatus, verifiedGenesis, walletRpc } from "./wallet-chain.ts";
import { communityMarketAction, communityProgram, createCommunityInstruction, decodeCommunityMarket } from "./community-market.ts";
import type { CommunityAction, CommunityDraft } from "./community-market.ts";

export async function readCommunityMarket(market: Address, rpc = walletRpc) {
  const { value } = await rpc.getAccountInfo(market, { commitment: "confirmed", encoding: "base64" }).send(rpcOptions());
  if (!value || value.owner !== communityProgram) return null;
  return decodeCommunityMarket(market, new Uint8Array(getBase64Encoder().encode(value.data[0])));
}

export async function prepareCommunity(owner: Address, request: { draft: CommunityDraft } | { market: Address; action: CommunityAction }) {
  const [genesis, clock] = await Promise.all([
    verifiedGenesis(),
    walletRpc.getSlot({ commitment: "confirmed" }).send(rpcOptions()).then(slot => walletRpc.getBlockTime(slot).send(rpcOptions())),
  ]);
  if (clock === null) throw new Error("Solana time is temporarily unavailable.");
  const now = Number(clock);
  const [latest, balance] = await Promise.all([
    walletRpc.getLatestBlockhash({ commitment: "confirmed" }).send(rpcOptions()),
    walletRpc.getBalance(owner, { commitment: "confirmed" }).send(rpcOptions()),
  ]);
  const creation = "draft" in request ? await createCommunityInstruction(owner, request.draft, now,
    new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0, true)) : null;
  const market = "market" in request ? await readCommunityMarket(request.market) : null;
  if ("market" in request && !market) throw new Error("This market could not be verified.");
  const instruction = creation?.instruction ?? (market && "action" in request && communityMarketAction(market, owner, request.action, now));
  if (!instruction) throw new Error("This market action is unavailable.");
  const deposit = "draft" in request ? BigInt(request.draft.creatorStake) :
    request.action === "take" && market ? BigInt(market.takerStake) : 0n;
  const rent = creation ? await walletRpc.getMinimumBalanceForRentExemption(BigInt(creation.rentSize)).send(rpcOptions()) : 0n;
  const transaction = compileTransaction(appendTransactionMessageInstruction(instruction,
    setTransactionMessageLifetimeUsingBlockhash(latest.value, setTransactionMessageFeePayer(owner, createTransactionMessage({ version: 0 })))));
  const encoded = getBase64Decoder().decode(transaction.messageBytes) as Parameters<typeof walletRpc.getFeeForMessage>[0];
  const fee = (await walletRpc.getFeeForMessage(encoded, { commitment: "confirmed" }).send(rpcOptions())).value;
  if (fee === null) throw new Error("Solana couldn’t quote the network fee.");
  if (deposit + rent + fee > balance.value) throw new Error("This wallet needs more test SOL for the deposit and fees.");
  return { owner, genesis, transaction, market: creation?.market ?? market!.address, deposit, rent, fee, terms: market,
    lastValidBlockHeight: latest.value.lastValidBlockHeight };
}

export async function signCommunity(review: Awaited<ReturnType<typeof prepareCommunity>>, wallet: OddsWallet) {
  if (review.owner !== wallet.address || review.genesis !== await verifiedGenesis()) throw new Error("The wallet or network changed.");
  const height = await walletRpc.getBlockHeight({ commitment: "confirmed" }).send(rpcOptions());
  if (height >= review.lastValidBlockHeight) throw new Error("The review expired. Review the transaction again.");
  const signed = await wallet.sign(review.transaction);
  assertIsFullySignedTransaction(signed);
  const signature = getSignatureFromTransaction(signed);
  return { signature, genesis: review.genesis, lastValidBlockHeight: review.lastValidBlockHeight,
    wire: getBase64EncodedWireTransaction(signed) };
}

export async function confirmCommunity(attempt: Awaited<ReturnType<typeof signCommunity>>) {
  await broadcastTransfer(attempt.wire, attempt.signature).catch(() => {});
  for (let check = 0; check < 10; check++) {
    const status = await transferStatus(attempt).catch(() => null);
    if (status && status !== "pending") return status;
    await new Promise(resolve => setTimeout(resolve, 700));
  }
  return "pending";
}
