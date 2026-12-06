import { getBase58Encoder } from "@solana/kit";
import type { Signature } from "@solana/kit";
import { ORACLE_ROTATION_OPCODE, positionCollateral, positionPriceResult, SYSTEM } from "./position-protocol.ts";
import { limitAddress } from "./resting-limit.ts";
import { rpcOptions, verifiedGenesis, walletRpc as rpc } from "./wallet-chain.ts";
import type { LocalPosition } from "./wallet-store.ts";

export function realizedPosition(position: Pick<LocalPosition, "terms" | "state" | "settlement">) {
  const { terms, state, settlement } = position;
  if (!settlement || (state !== "settled" && state !== "refunded")) return null;
  const deposit = positionCollateral(terms);
  const { pnl, reserveUsed } = state === "refunded" ? { pnl: 0n, reserveUsed: 0n } : positionPriceResult(terms, settlement.mark);
  return { deposit: deposit.trader, pnl, reserveUsed, closeFee: state === "refunded" ? 0n : deposit.closeFee,
    result: settlement.traderPayout - deposit.trader };
}

const encoder = getBase58Encoder();
const parsedTransaction = (signature: Signature) => rpc.getTransaction(signature, {
  encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed",
}).send(rpcOptions());

const exitReasons = { 2: "refund", 4: "trigger", 6: "thesis", 8: "resolution", 14: "liquidation", 15: "resolution", 16: "void" } as const;
type ExitReason = "manual" | "term" | typeof exitReasons[keyof typeof exitReasons];

function readPositionTransaction(tx: Awaited<ReturnType<typeof parsedTransaction>>, position: LocalPosition) {
  if (!tx?.meta) return null;
  const { accountKeys, instructions } = tx.transaction.message;
  const index = accountKeys.findIndex(({ pubkey }) => pubkey === position.terms.trader);
  if (index < 0 || !instructions.length || instructions.length > 2) return null;
  const opcodes = instructions.map(instruction => "data" in instruction && instruction.programId === position.terms.program &&
    instruction.accounts.includes(position.vault) ? encoder.encode(instruction.data)[0] : -1);
  const [opcode, second] = opcodes;
  if (opcode < 0 || (second !== undefined && !([0, 7, 13].includes(opcode) && second === 5))) return null;
  const instruction = instructions[0];
  const limitAccounts = (opcode === 9 || opcode === 10) && "data" in instruction ? instruction.accounts : null;
  return { opcode, ok: tx.meta.err === null,
    fee: index === 0 ? tx.meta.fee : 0n, change: tx.meta.postBalances[index] - tx.meta.preBalances[index],
    limitAccounts, payer: accountKeys[0]?.pubkey, traderSigned: accountKeys[index].signer };
}

export async function readPositionCosts(position: LocalPosition) {
  const realized = realizedPosition(position);
  if (!realized || !position.settlement || await verifiedGenesis() !== position.genesis) return null;
  const transactions = await rpc.getSignaturesForAddress(position.vault, { limit: 64, commitment: "confirmed" }).send(rpcOptions());
  const opened = transactions.findIndex(({ signature }) => signature === position.signature);
  if (opened < 0) return null;
  const opening = readPositionTransaction(await parsedTransaction(position.signature), position);
  if (!opening?.ok) return null;
  let change = opening.change, openingFees = opening.fee;
  if (opening.opcode === 10) {
    const { limitPlacementSignature, terms, vault } = position;
    if (!limitPlacementSignature || !transactions.slice(opened + 1).some(({ signature }) => signature === limitPlacementSignature)) return null;
    const [placed, order] = await Promise.all([parsedTransaction(limitPlacementSignature), limitAddress(terms)]);
    const placement = readPositionTransaction(placed, position);
    const expected = [terms.trader, terms.maker, terms.protector, terms.oracle, order, vault, SYSTEM];
    const matches = (accounts: typeof opening.limitAccounts) => accounts?.length === expected.length &&
      accounts.every((address, index) => address === expected[index]);
    if (!placement?.ok || placement.opcode !== 9 || placement.payer !== terms.trader || opening.payer !== terms.oracle ||
        !matches(placement.limitAccounts) || !matches(opening.limitAccounts)) return null;
    change += placement.change;
    openingFees += placement.fee;
  } else if (![0, 7, 13].includes(opening.opcode)) return null;
  const vaultRent = -change - openingFees - realized.deposit;
  if (vaultRent < 0n) return null;
  let setupFees = 0n, exitFees = 0n, controlRent = 0n;
  let closed: { exit: Signature; reason: ExitReason } | undefined;
  for (let offset = 0; offset < opened; offset += 8) {
    const batch = await Promise.all(transactions.slice(offset, Math.min(offset + 8, opened)).map(async ({ signature }) =>
      ({ signature, tx: await parsedTransaction(signature) })));
    for (const { signature, tx } of batch) {
      if (!tx?.meta) return null;
      const row = readPositionTransaction(tx, position);
      if (!row) continue;
      if (row.opcode === 3 || row.opcode === 5 || row.opcode === ORACLE_ROTATION_OPCODE) {
        setupFees += row.fee;
        if (row.ok) {
          const rent = -row.change - row.fee;
          if (rent < 0n) return null;
          controlRent += rent;
        }
      } else if ([1, 2, 4, 6, 8, 14, 15, 16].includes(row.opcode)) {
        exitFees += row.fee;
        if (row.ok && (row.opcode === 2 || row.opcode === 16) === (position.state === "refunded") &&
            row.change + row.fee === position.settlement.traderPayout) {
          const reason = row.opcode === 1 ? row.traderSigned ? "manual" : "term" : exitReasons[row.opcode as keyof typeof exitReasons];
          closed = { exit: signature, reason };
        }
      }
    }
  }
  return closed ? { networkFees: openingFees + setupFees + exitFees, rent: vaultRent + controlRent, ...closed } : null;
}
