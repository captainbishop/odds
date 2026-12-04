import { createSolanaRpc, isSolanaError, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_TRANSACTION_HISTORY_NOT_AVAILABLE } from "@solana/kit";
import type { Signature } from "@solana/kit";
import { broadcastTransfer, localWallet, rpcOptions, verifiedGenesis, walletRpc } from "./wallet-chain.ts";

function positionRpc() {
  const value = process.env.ODDS_DEVNET_RPC_URL;
  if (localWallet || !value) return walletRpc;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("Configure an HTTPS Devnet RPC.");
  return createSolanaRpc(url.href);
}

export const serverWalletRpc = positionRpc();
export const verifiedServerGenesis = () => verifiedGenesis(serverWalletRpc);

export async function readServerTransaction(signature: Signature) {
  const options = { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" } as const;
  try {
    return await serverWalletRpc.getTransaction(signature, options).send(rpcOptions());
  } catch (error) {
    if (serverWalletRpc === walletRpc ||
        !isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_TRANSACTION_HISTORY_NOT_AVAILABLE)) throw error;
    return walletRpc.getTransaction(signature, options).send(rpcOptions());
  }
}

export async function readServerSignatureStatuses(signatures: readonly Signature[]) {
  const recent = await serverWalletRpc.getSignatureStatuses(signatures).send(rpcOptions());
  const missing = signatures.filter((_, index) => recent.value[index] == null);
  if (missing.length === 0) return recent.value;

  const fromHistory = (rpc: typeof serverWalletRpc) =>
    rpc.getSignatureStatuses(missing, { searchTransactionHistory: true }).send(rpcOptions());
  const history = await fromHistory(serverWalletRpc).catch((error: unknown) => {
    if (serverWalletRpc === walletRpc ||
        !isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_TRANSACTION_HISTORY_NOT_AVAILABLE)) throw error;
    return fromHistory(walletRpc);
  });
  let next = 0;
  return recent.value.map(status => status ?? history.value[next++]);
}

export const serverBroadcastTransfer = (wire: Parameters<typeof broadcastTransfer>[0], signature: Parameters<typeof broadcastTransfer>[1]) =>
  broadcastTransfer(wire, signature, serverWalletRpc);
