import { createHash } from "node:crypto";
import {
  appendTransactionMessageInstruction, createTransactionMessage, getBase64EncodedWireTransaction, getSignatureFromTransaction,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import type { Address, KeyPairSigner } from "@solana/kit";
import { kalshiDetail, polyDetail } from "./markets.ts";
import { crossedTrigger, oracleCloseInstruction, oracleTriggerCloseInstruction, positionPhase, positionTriggerAddress, QUOTE_WINDOW } from "./position-protocol.ts";
import type { PositionTerms } from "./position-protocol.ts";
import type { localPositionConfig } from "./local-position-config.ts";
import { verifyPositionTriggers, verifyPositionVault } from "./position-vault.ts";
import { positionReference } from "./review.ts";
import type { ClosingMark, SettlementRegistry } from "./settlement-registry.ts";
import type { MarketDetail } from "./types.ts";
import { broadcastTransfer, rpcOptions, verifiedGenesis, walletRpc as rpc } from "./wallet-chain.ts";

const sampleWindow = 15;
const maxMarkAge = QUOTE_WINDOW - 6;
const commitment = "confirmed" as const;

export function observePositionMark(terms: PositionTerms, detail: MarketDetail | null, chainTime: number, wallTime: number): ClosingMark | "changed" | null {
  if (!detail) return null;
  const rulesVersion = detail.rules && createHash("sha256").update(detail.rules).digest("hex");
  const reference = positionReference(terms, { ...detail, rulesVersion }, wallTime);
  if (reference.kind === "changed") return "changed";
  if (reference.kind !== "live" || !detail.book) return null;
  const sourceTime = Math.min(Date.parse(reference.at), Date.parse(detail.book.fetchedAt));
  const observed = chainTime - Math.max(0, Math.ceil((wallTime - sourceTime) / 1000));
  if (sourceTime > wallTime) return null;
  return { mark: Math.round(reference.price * 10_000), observed, sourceTime };
}

function withinMaturityWindow(terms: PositionTerms, sample: ClosingMark) {
  return sample.observed >= terms.expires - sampleWindow && sample.observed <= terms.expires + sampleWindow;
}

export function selectClosingMark(terms: PositionTerms, detail: MarketDetail | null, chainTime: number, wallTime: number) {
  const sample = observePositionMark(terms, detail, chainTime, wallTime);
  if (!sample || sample === "changed") return sample;
  return withinMaturityWindow(terms, sample) ? sample : null;
}
function fresh(sample: ClosingMark, chainTime: number) {
  const chainAge = chainTime - sample.observed;
  const wallAge = Date.now() - sample.sourceTime;
  return chainAge >= 0 && chainAge <= maxMarkAge && wallAge >= 0 && wallAge <= maxMarkAge * 1_000;
}

async function chainClock(slot?: bigint) {
  const current = slot ?? await rpc.getSlot({ commitment }).send(rpcOptions());
  const timestamp = await rpc.getBlockTime(current).send(rpcOptions());
  if (timestamp === null) throw new Error("Localnet clock unavailable.");
  return Number(timestamp);
}

type SettlementLog = (entry: { status: string; vault: Address; signature?: string; mark?: number }) => void;

export async function settleLocalPositions(
  registry: SettlementRegistry, config: Pick<NonNullable<ReturnType<typeof localPositionConfig>>, "program" | "legacyProgram" | "triggers">,
  oracle: KeyPairSigner, log: SettlementLog,
) {
  const [genesis, now] = await Promise.all([verifiedGenesis(), chainClock()]);
  const { program, legacyProgram } = config;
  const before = now + sampleWindow;
  const due = registry.due(genesis, before);
  const jobs = [...due, ...(config.triggers ? registry.watch(genesis, before) : [])];
  if (!jobs.length) return;
  const addresses = jobs.map(({ vault }) => vault);
  const triggerAddresses = await Promise.all(jobs.map(async ({ vault, terms }) =>
    config.triggers && terms.program === program ? positionTriggerAddress(program, vault) : null));
  const sidecars = triggerAddresses.map((trigger) => trigger ? addresses.push(trigger) - 1 : null);
  const { context, value } = await rpc.getMultipleAccounts(addresses, { commitment, encoding: "base64" }).send(rpcOptions());
  const observedAt = await chainClock(context.slot);

  await Promise.all(jobs.map(async (job, index) => {
    const { vault, terms, attempt } = job;
    const account = value[index];
    try {
      const phase = positionPhase(terms.expires, observedAt);
      if (!account) {
        if (observedAt >= terms.expires + 5) registry.finish(vault);
        return;
      }
      if ((terms.program !== program && terms.program !== legacyProgram) || terms.oracle !== oracle.address) {
        if (phase === "refundable") registry.finish(vault);
        return;
      }
      const verified = await verifyPositionVault(terms, account);
      if (verified.state !== "open" || phase === "refundable") {
        if (registry.finish(vault)) log({ vault, status: verified.state === "open" ? "refund-eligible" : verified.state });
        return;
      }
      const sidecar = sidecars[index];
      const triggers = sidecar === null ? null : verifyPositionTriggers(program, value[sidecar], terms.side);
      if (attempt) {
        const triggered = attempt.triggerRevision !== undefined;
        if (triggered && (phase !== "active" || triggers?.revision !== attempt.triggerRevision)) {
          registry.release(vault, attempt);
          return;
        }
        const { value: [status] } = await rpc.getSignatureStatuses([attempt.signature], { searchTransactionHistory: true }).send(rpcOptions());
        if (status?.err && status.confirmationStatus !== "processed") {
          registry.release(vault, attempt);
        } else if (!status && !fresh(attempt, observedAt)) {
          if (observedAt > attempt.observed + QUOTE_WINDOW ||
            await rpc.getBlockHeight({ commitment: "finalized" }).send(rpcOptions()) > BigInt(attempt.lastValidBlockHeight)) {
            registry.release(vault, attempt);
          }
        } else if (!status && phase === (triggered ? "active" : "settling")) {
          await broadcastTransfer(attempt.wire, attempt.signature);
        }
        return;
      }

      const nearMaturity = observedAt >= terms.expires - sampleWindow;
      const armed = phase === "active" && triggers && !triggers.fired &&
        (triggers.takeProfit !== null || triggers.stopLoss !== null) ? triggers : null;
      if (!nearMaturity && !armed) return;
      const detail = await (terms.venue === "Kalshi" ? kalshiDetail(terms.id) : polyDetail(terms.id)).catch(() => null);
      const current = await chainClock();
      const sample = observePositionMark(terms, detail, current, Date.now());
      if (sample === "changed") {
        registry.discardMark(vault, job.sample);
        return;
      }
      let mark = job.sample;
      const useBeforeMaturity = mark && fresh(mark, current) && mark.observed <= terms.expires;
      if (sample && withinMaturityWindow(terms, sample) &&
          (!mark || sample.sourceTime > mark.sourceTime) && (!useBeforeMaturity || sample.observed <= terms.expires)) {
        registry.remember(vault, sample);
        mark = sample;
      }

      const currentPhase = positionPhase(terms.expires, current);
      const triggerRevision = armed && sample && currentPhase === "active" && sample.observed > armed.armed &&
        crossedTrigger(terms.side, armed, sample.mark) ? armed.revision : undefined;
      if (triggerRevision !== undefined) mark = sample;
      const requiredPhase = triggerRevision !== undefined ? "active" : "settling";
      if (!mark || !fresh(mark, current) || currentPhase !== requiredPhase) return;

      const [instruction, latest] = await Promise.all([
        triggerRevision !== undefined ? oracleTriggerCloseInstruction(terms, vault, mark.mark, mark.observed, triggerRevision)
          : oracleCloseInstruction(terms, vault, mark.mark, mark.observed),
        rpc.getLatestBlockhash({ commitment }).send(rpcOptions()),
      ]);
      const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(latest.value,
        setTransactionMessageFeePayerSigner(oracle, createTransactionMessage({ version: 0 }))));
      const signed = await signTransactionMessageWithSigners(message);
      const reserved = { ...mark, signature: getSignatureFromTransaction(signed), wire: getBase64EncodedWireTransaction(signed),
        lastValidBlockHeight: latest.value.lastValidBlockHeight.toString(), triggerRevision };
      const sendAt = await chainClock();
      if (positionPhase(terms.expires, sendAt) !== requiredPhase || !fresh(mark, sendAt) || !registry.reserve(vault, reserved)) return;
      await broadcastTransfer(reserved.wire, reserved.signature);
      log({ status: "submitted", vault, mark: mark.mark, signature: reserved.signature });
    } catch {
      log({ status: "retrying", vault });
    }
  }));
}
