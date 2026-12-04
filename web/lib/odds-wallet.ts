import {
  createSignerFromKeyPair, getPublicKeyFromAddress, getTransactionDecoder, getTransactionEncoder,
  isAddress, partiallySignTransaction, verifySignature,
} from "@solana/kit";
import type { Address, Transaction } from "@solana/kit";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { walletScope } from "./wallet-chain.ts";
import { readWallet } from "./wallet-store.ts";

export type OddsWallet = { address: Address; sign: (transaction: Transaction) => Promise<Transaction> };
export type ReadOddsWallet = () => Promise<OddsWallet | null>;
type StandardWallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
type TradingWallet = StandardWallet & { features: SolanaSignTransactionFeature & {
  "standard:connect": { connect(): Promise<{ accounts: StandardWallet["accounts"] }> };
} };
const chain = `solana:${walletScope}` as const;

export function supportsOddsTransactions(wallet: StandardWallet): wallet is TradingWallet {
  return wallet.chains.includes(chain) && "standard:connect" in wallet.features &&
    "solana:signTransaction" in wallet.features &&
    (wallet as TradingWallet).features["solana:signTransaction"].supportedTransactionVersions.includes(0);
}

function matchingAccount(accounts: StandardWallet["accounts"], owner: Address) {
  return accounts.find(account => account.address === owner && account.chains.includes(chain) && account.features.includes("solana:signTransaction"));
}

export function connectedOddsWallet(owner: Address, wallets = getWallets().get()) {
  return wallets.find(wallet => supportsOddsTransactions(wallet) && matchingAccount(wallet.accounts, owner));
}

export async function reconnectOddsWallet(wallet: StandardWallet, owner: Address) {
  if (!supportsOddsTransactions(wallet)) throw new Error("This wallet can’t approve transactions on this Odds network.");
  const { accounts } = await wallet.features["standard:connect"].connect();
  if (!matchingAccount(accounts, owner) || !matchingAccount(wallet.accounts, owner)) {
    throw new Error("Select the Solana account linked to your Odds profile.");
  }
}

export async function signWithConnectedOddsWallet(owner: Address, transaction: Transaction, wallets = getWallets().get()) {
  const wallet = connectedOddsWallet(owner, wallets);
  const account = wallet && matchingAccount(wallet.accounts, owner);
  if (!wallet || !account || !supportsOddsTransactions(wallet)) throw new Error("Reconnect the wallet linked to your Odds profile in Wallet.");
  if (!Object.hasOwn(transaction.signatures, owner)) throw new Error("This wallet is not a signer for the reviewed transaction.");
  const [result] = await wallet.features["solana:signTransaction"].signTransaction({
    account, chain, transaction: Uint8Array.from(getTransactionEncoder().encode(transaction)),
  });
  if (!result || !matchingAccount(wallet.accounts, owner)) throw new Error("Your wallet account changed. Review the transaction again.");
  return verifyWalletSignature(owner, transaction, result.signedTransaction);
}

export async function verifyWalletSignature(owner: Address, transaction: Transaction, signedTransaction: Uint8Array) {
  const returned = getTransactionDecoder().decode(signedTransaction);
  const signature = returned.signatures[owner];
  if (!signature || transaction.messageBytes.length !== returned.messageBytes.length ||
      !transaction.messageBytes.every((byte, index) => byte === returned.messageBytes[index]) ||
      !await verifySignature(await getPublicKeyFromAddress(owner), signature, transaction.messageBytes)) {
    throw new Error("The wallet signature does not match the reviewed transaction.");
  }
  return { ...transaction, signatures: { ...transaction.signatures, [owner]: signature } };
}

export async function browserOddsWallet(): Promise<OddsWallet | null> {
  const keys = await readWallet(walletScope);
  if (!keys) return null;
  const signer = await createSignerFromKeyPair(keys);
  return { address: signer.address, sign: transaction => partiallySignTransaction([signer.keyPair], transaction) };
}

export function walletForAddress(value: string | undefined): OddsWallet | null {
  return value && isAddress(value) ? { address: value, sign: transaction => signWithConnectedOddsWallet(value, transaction) } : null;
}
