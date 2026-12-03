import { createSolanaRpc } from "@solana/kit";
import { broadcastTransfer, localWallet, verifiedGenesis, walletRpc } from "./wallet-chain.ts";

function positionRpc() {
  const value = process.env.ODDS_DEVNET_RPC_URL;
  if (localWallet || !value) return walletRpc;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("Configure an HTTPS Devnet RPC.");
  return createSolanaRpc(url.href);
}

export const serverWalletRpc = positionRpc();
export const verifiedServerGenesis = () => verifiedGenesis(serverWalletRpc);

export const serverBroadcastTransfer = (wire: Parameters<typeof broadcastTransfer>[0], signature: Parameters<typeof broadcastTransfer>[1]) =>
  broadcastTransfer(wire, signature, serverWalletRpc);
