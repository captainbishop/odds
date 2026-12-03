import { getBase58Encoder } from "@solana/kit";
import type { Signature } from "@solana/kit";
import { openingCollateral, positionPriceResult } from "./position-protocol.ts";
import { isScenarioMarket } from "./scenario.ts";
import { rpcOptions, verifiedGenesis, walletRpc as rpc } from "./wallet-chain.ts";
import type { LocalPosition } from "./wallet-store.ts";

export function realizedPosition(position: Pick<LocalPosition, "terms" | "state" | "settlement">) {
  const { terms, state, settlement } = position;
  if (!settlement || (state !== "settled" && state !== "refunded")) return null;
  const deposit = openingCollateral(terms.entry, terms.side, terms.contracts, isScenarioMarket(terms));
  const { pnl, reserveUsed } = state === "refunded" ? { pnl: 0n, reserveUsed: 0n } : positionPriceResult(terms, settlement.mark);
  return { deposit: deposit.trader, pnl, reserveUsed, closeFee: state === "refunded" ? 0n : deposit.closeFee,
    result: settlement.traderPayout - deposit.trader };
}

const encoder = getBase58Encoder();
const parsedTransaction = (signature: Signature) => rpc.getTransaction(signature, {
  encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed",
}).send(rpcOptions());

function readPositionTransaction(tx: Awaited<ReturnType<typeof parsedTransaction>>, position: LocalPosition) {
  if (!tx?.meta) return null;
  const { accountKeys, instructions } = tx.transaction.message;
  const index = accountKeys.findIndex(({ pubkey }) => pubkey === position.terms.trader);
  if (index < 0 || !instructions.length || instructions.length > 2) return null;
  const opcodes = instructions.map(instruction => "data" in instruction && instruction.programId === position.terms.program &&
    instruction.accounts.includes(position.vault) ? encoder.encode(instruction.data)[0] : -1);
  const [opcode, second] = opcodes;
  if (opcode < 0 || (second !== undefined && !((opcode === 0 || opcode === 7) && second === 5))) return null;
  return { opcode, ok: tx.meta.err === null,
    fee: index === 0 ? tx.meta.fee : 0n, change: tx.meta.postBalances[index] - tx.meta.preBalances[index] };
}

export async function readPositionCosts(position: LocalPosition) {
  const realized = realizedPosition(position);
  if (!realized || !position.settlement || await verifiedGenesis() !== position.genesis) return null;
  const transactions = await rpc.getSignaturesForAddress(position.vault, { limit: 64, commitment: "confirmed" }).send(rpcOptions());
  const opened = transactions.findIndex(({ signature }) => signature === position.signature);
  if (opened < 0) return null;
  const opening = readPositionTransaction(await parsedTransaction(position.signature), position);
  if (!opening?.ok || (opening.opcode !== 0 && opening.opcode !== 7)) return null;
  const vaultRent = -opening.change - opening.fee - realized.deposit;
  if (vaultRent < 0n) return null;
  let setupFees = 0n, exitFees = 0n, controlRent = 0n;
  let exit: Signature | undefined;
  for (let offset = 0; offset < opened; offset += 8) {
    const batch = await Promise.all(transactions.slice(offset, Math.min(offset + 8, opened)).map(async ({ signature }) =>
      ({ signature, tx: await parsedTransaction(signature) })));
    for (const { signature, tx } of batch) {
      if (!tx?.meta) return null;
      const row = readPositionTransaction(tx, position);
      if (!row) continue;
      if (row.opcode === 3 || row.opcode === 5) {
        setupFees += row.fee;
        if (row.ok) {
          const rent = -row.change - row.fee;
          if (rent < 0n) return null;
          controlRent += rent;
        }
      } else if ([1, 2, 4, 6, 8].includes(row.opcode)) {
        exitFees += row.fee;
        if (row.ok && (row.opcode === 2) === (position.state === "refunded") &&
            row.change + row.fee === position.settlement.traderPayout) exit = signature;
      }
    }
  }
  return exit ? { networkFees: opening.fee + setupFees + exitFees, rent: vaultRent + controlRent, exit } : null;
}
