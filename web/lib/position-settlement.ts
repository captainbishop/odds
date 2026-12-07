import { createHash } from "node:crypto";
import {
  appendTransactionMessageInstruction, createTransactionMessage, getBase64EncodedWireTransaction, getSignatureFromTransaction,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import type { Address, KeyPairSigner } from "@solana/kit";
import { readPositionMarket } from "./scenario-market.ts";
import { isScenarioMarket } from "./scenario.ts";
import { crossedTrigger, crossesLiquidation, oracleCloseInstruction, oraclePerpExit, oracleScenarioResolution, oracleThesisExitInstruction,
  oracleTriggerCloseInstruction, positionPhase, positionTriggerAddress, thesisExitAddress, PERP_POSITION, QUOTE_WINDOW } from "./position-protocol.ts";
import type { PositionTerms } from "./position-protocol.ts";
import type { localPositionConfig } from "./local-position-config.ts";
import { verifyPositionTriggers, verifyPositionVault, verifyThesisExitApproval } from "./position-vault.ts";
import { positionReference } from "./review.ts";
import type { ClosingMark, SettlementAttempt, SettlementRegistry } from "./settlement-registry.ts";
import type { ThesisRegistry } from "./thesis-registry.ts";
import type { MarketDetail } from "./types.ts";
import { rpcOptions } from "./wallet-chain.ts";
import { readServerSignatureStatuses, serverBroadcastTransfer as broadcastTransfer, serverWalletRpc as rpc, verifiedServerGenesis as verifiedGenesis } from "./server-wallet-chain.ts";

const sampleWindow = 15;
const maxMarkAge = QUOTE_WINDOW - 6;
const commitment = "confirmed" as const;

function withRulesHash(detail: MarketDetail) {
  return { ...detail, rulesVersion: detail.rules && createHash("sha256").update(detail.rules).digest("hex") };
}

export function observePositionMark(terms: PositionTerms, detail: MarketDetail | null, chainTime: number, wallTime: number): ClosingMark | "changed" | null {
  const reference = positionReference(terms, detail && withRulesHash(detail), wallTime);
  if (reference.kind === "changed") return "changed";
  if (reference.kind !== "live" || !detail?.book) return null;
  const sourceTime = Math.min(Date.parse(reference.at), Date.parse(detail.book.fetchedAt));
  const observed = chainTime - Math.max(0, Math.ceil((wallTime - sourceTime) / 1000));
  if (sourceTime > wallTime) return null;
  return { mark: Math.round(reference.price * 10_000), observed, sourceTime };
}

function withinMaturityWindow(terms: PositionTerms, sample: ClosingMark) {
  return terms.expires !== PERP_POSITION && sample.observed >= terms.expires - sampleWindow && sample.observed <= terms.expires + sampleWindow;
}

export function selectClosingMark(terms: PositionTerms, detail: MarketDetail | null, chainTime: number, wallTime: number) {
  const sample = observePositionMark(terms, detail, chainTime, wallTime);
  if (!sample || sample === "changed") return sample;
  return withinMaturityWindow(terms, sample) ? sample : null;
}

export function selectPerpExit(terms: PositionTerms, detail: MarketDetail | null, chainTime: number, wallTime: number) {
  if (terms.expires !== PERP_POSITION || isScenarioMarket(terms) || !detail) return null;
  const sample = observePositionMark(terms, detail, chainTime, wallTime);
  if (sample === "changed") return null;
  const final = detail.venueSettlementMark ?? (detail.venueResult === undefined ? undefined : detail.venueResult * 10_000);
  if (detail.marketClosed && final !== undefined && Number.isInteger(final) && final >= 0 && final <= 10_000) {
    return { reason: "resolution" as const, sample: { mark: final, observed: chainTime, sourceTime: wallTime } };
  }
  if (sample && wallTime - sample.sourceTime <= maxMarkAge * 1_000 && crossesLiquidation(terms, sample.mark)) {
    return { reason: "liquidation" as const, sample };
  }
  return null;
}
function fresh(sample: ClosingMark, chainTime: number, wallTime = Date.now()) {
  const chainAge = chainTime - sample.observed;
  const wallAge = wallTime - sample.sourceTime;
  return chainAge >= 0 && chainAge <= maxMarkAge && wallAge >= 0 && wallAge <= maxMarkAge * 1_000;
}

export function canReplaySettlement(attempt: SettlementAttempt, phase: ReturnType<typeof positionPhase>, chainTime: number, wallTime = Date.now()) {
  if (phase === "refundable" || !fresh(attempt, chainTime, wallTime)) return false;
  if (attempt.scenarioResolution) return true;
  const activeExit = attempt.perpExit !== undefined || attempt.triggerRevision !== undefined || attempt.thesisEvidence !== undefined;
  return phase === (activeExit ? "active" : "settling");
}

async function chainClock(slot?: bigint) {
  const current = slot ?? await rpc.getSlot({ commitment }).send(rpcOptions());
  const timestamp = await rpc.getBlockTime(current).send(rpcOptions());
  if (timestamp === null) throw new Error("Solana clock unavailable.");
  return Number(timestamp);
}

type SettlementLog = (entry: { status: string; vault: Address; signature?: string; mark?: number }) => void;

export async function settleLocalPositions(
  registry: SettlementRegistry, config: Pick<NonNullable<ReturnType<typeof localPositionConfig>>, "program" | "legacyProgram" | "triggers" | "thesisExits" | "scenarios">,
  oracles: readonly KeyPairSigner[], log: SettlementLog, theses?: ThesisRegistry,
) {
  const [genesis, now] = await Promise.all([verifiedGenesis(), chainClock()]);
  const { program, legacyProgram } = config;
  const before = now + sampleWindow;
  const due = registry.due(genesis, before);
  const jobs = [...due, ...registry.watch(genesis, before, Boolean(config.triggers || theses || config.scenarios))];
  if (!jobs.length) return;
  const addresses = jobs.map(({ vault }) => vault);
  const triggerAddresses = await Promise.all(jobs.map(async ({ vault, terms }) =>
    config.triggers && terms.program === program ? positionTriggerAddress(program, vault) : null));
  const sidecars = triggerAddresses.map((trigger) => trigger ? addresses.push(trigger) - 1 : null);
  const { context, value } = await rpc.getMultipleAccounts(addresses, { commitment, encoding: "base64" }).send(rpcOptions());
  const addressesForTheses: Address[] = [];
  const approvalAddresses = theses ? await Promise.all(jobs.map(({ vault, terms }) =>
    terms.program === program ? thesisExitAddress(program, vault) : null)) : [];
  const approvalIndices = approvalAddresses.map(address => address ? addressesForTheses.push(address) - 1 : null);
  const approvals = addressesForTheses.length ? (await rpc.getMultipleAccounts(addressesForTheses,
    { commitment, encoding: "base64", minContextSlot: context.slot }).send(rpcOptions())).value : [];
  const observedAt = await chainClock(context.slot);
  let finalizedHeight: ReturnType<ReturnType<typeof rpc.getBlockHeight>["send"]> | undefined;
  const marketReads = new Map<string, ReturnType<typeof readPositionMarket>>();

  await Promise.all(jobs.map(async (job, index) => {
    const { vault, terms, attempt } = job;
    const account = value[index];
    try {
      const scenario = config.scenarios && isScenarioMarket(terms);
      const perp = terms.expires === PERP_POSITION && !isScenarioMarket(terms);
      const phase = positionPhase(terms.expires, observedAt);
      if (!account) {
        if (!perp && observedAt >= terms.expires + 5) registry.finish(vault);
        else if ((scenario || perp) && await (finalizedHeight ??= rpc.getBlockHeight({ commitment: "finalized" }).send(rpcOptions())) >
          BigInt(terms.lastValidBlockHeight)) {
          const { value: finalizedVault } = await rpc.getAccountInfo(vault, { commitment: "finalized",
            encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send(rpcOptions());
          if (!finalizedVault) registry.finish(vault);
        }
        return;
      }
      if (terms.program !== program && terms.program !== legacyProgram) {
        if (phase === "refundable") registry.finish(vault);
        return;
      }
      const verified = await verifyPositionVault(terms, account);
      if (verified.state !== "open" || phase === "refundable") {
        if (perp) {
          const finalized = (await rpc.getAccountInfo(vault, { commitment: "finalized", encoding: "base64" }).send(rpcOptions())).value;
          if (!finalized || (await verifyPositionVault(terms, finalized)).state === "open") return;
        }
        if (registry.finish(vault)) log({ vault, status: verified.state === "open" ? "refund-eligible" : verified.settlement.reason ?? verified.state });
        return;
      }
      const oracleRevision = verified.oracleRevision.toString();
      if (attempt && (attempt.oracleRevision ?? "0") !== oracleRevision) {
        registry.release(vault, attempt);
        return;
      }
      const oracle = oracles.find(({ address }) => address === verified.oracle);
      if (!oracle) return;
      const exitTerms = verified.oracle === terms.oracle ? terms : { ...terms, oracle: verified.oracle };
      const sidecar = sidecars[index];
      const triggers = sidecar === null ? null : verifyPositionTriggers(program, value[sidecar], terms.side);
      const approvalIndex = approvalIndices[index];
      const approval = approvalIndex == null ? null : verifyThesisExitApproval(program, approvals[approvalIndex]);
      const evidence = phase === "active" && approval?.state === "armed"
        ? await theses?.closeEvidence(vault, genesis, approval.commitment, Date.now()) : null;
      if (attempt) {
        const triggered = attempt.triggerRevision !== undefined;
        const thesisExit = attempt.thesisEvidence !== undefined;
        if ((triggered && (phase !== "active" || triggers?.revision !== attempt.triggerRevision)) ||
            (thesisExit && evidence !== attempt.thesisEvidence)) {
          registry.release(vault, attempt);
          return;
        }
        const [status] = await readServerSignatureStatuses([attempt.signature]);
        if (status?.err && status.confirmationStatus !== "processed") {
          registry.release(vault, attempt);
        } else if (!status) {
          if (canReplaySettlement(attempt, phase, observedAt)) {
            if (thesisExit && (!approval || await theses?.closeEvidence(vault, genesis, approval.commitment, Date.now(), attempt.thesisEvidence) !== attempt.thesisEvidence)) {
              registry.release(vault, attempt);
            } else {
              await broadcastTransfer(attempt.wire, attempt.signature);
            }
          } else if (observedAt > attempt.observed + QUOTE_WINDOW ||
            await rpc.getBlockHeight({ commitment: "finalized" }).send(rpcOptions()) > BigInt(attempt.lastValidBlockHeight)) {
            registry.release(vault, attempt);
          }
        }
        return;
      }

      const nearMaturity = !perp && observedAt >= terms.expires - sampleWindow;
      const armed = phase === "active" && triggers && !triggers.fired &&
        (triggers.takeProfit !== null || triggers.stopLoss !== null) ? triggers : null;
      if (!nearMaturity && !armed && !evidence && !scenario && !perp) return;
      const key = JSON.stringify([terms.venue, terms.id]);
      if (!marketReads.has(key)) marketReads.set(key, readPositionMarket(terms.venue, terms.id).catch(() => null));
      const detail = await marketReads.get(key)!;
      const current = await chainClock();
      const wallTime = Date.now();
      const sample = observePositionMark(terms, detail, current, wallTime);
      if (sample === "changed") {
        registry.discardMark(vault, job.sample);
        return;
      }
      const final = scenario && detail?.scenarioResult && detail.venueResult !== undefined
        ? { legs: detail.scenarioResult, outcome: detail.venueResult } : undefined;
      const perpExit = perp ? selectPerpExit(terms, detail, current, wallTime) : null;
      let mark = job.sample;
      const useBeforeMaturity = mark && fresh(mark, current) && mark.observed <= terms.expires;
      if (sample && withinMaturityWindow(terms, sample) &&
          (!mark || sample.sourceTime > mark.sourceTime) && (!useBeforeMaturity || sample.observed <= terms.expires)) {
        registry.remember(vault, sample);
        mark = sample;
      }

      const currentPhase = positionPhase(terms.expires, current);
      const triggerRevision = !perpExit && armed && sample && currentPhase === "active" && sample.observed > armed.armed &&
        crossedTrigger(terms.side, armed, sample.mark) ? armed.revision : undefined;
      const thesisEvidence = !perpExit && triggerRevision === undefined && approval && evidence && sample && currentPhase === "active" &&
        sample.observed > approval.armed ? evidence : undefined;
      if (triggerRevision !== undefined || thesisEvidence) mark = sample;
      if (perpExit) mark = perpExit.sample;
      else if (final) mark = { mark: final.outcome * 10_000, observed: current, sourceTime: wallTime };
      else if ((scenario || perp) && triggerRevision === undefined && !thesisEvidence) return;
      const requiredPhase = final !== undefined ? currentPhase : perpExit || triggerRevision !== undefined || thesisEvidence ? "active" : "settling";
      if (requiredPhase === "refundable" || !mark || !fresh(mark, current) || currentPhase !== requiredPhase) return;

      const [instruction, latest] = await Promise.all([
        perpExit ? oraclePerpExit(exitTerms, vault, perpExit.reason, mark.mark, mark.observed)
          : final ? oracleScenarioResolution(exitTerms, vault, final.legs, mark.observed)
          : triggerRevision !== undefined ? oracleTriggerCloseInstruction(exitTerms, vault, mark.mark, mark.observed, triggerRevision)
          : thesisEvidence && approval ? oracleThesisExitInstruction(exitTerms, vault, mark.mark, mark.observed, approval.commitment, thesisEvidence)
            : oracleCloseInstruction(exitTerms, vault, mark.mark, mark.observed),
        rpc.getLatestBlockhash({ commitment }).send(rpcOptions()),
      ]);
      const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(latest.value,
        setTransactionMessageFeePayerSigner(oracle, createTransactionMessage({ version: 0 }))));
      const signed = await signTransactionMessageWithSigners(message);
      const reserved = { ...mark, signature: getSignatureFromTransaction(signed), wire: getBase64EncodedWireTransaction(signed),
        lastValidBlockHeight: latest.value.lastValidBlockHeight.toString(), oracleRevision, triggerRevision, thesisEvidence,
        scenarioResolution: final !== undefined || undefined, perpExit: perpExit?.reason };
      const sendAt = await chainClock();
      if (positionPhase(terms.expires, sendAt) !== requiredPhase || !fresh(mark, sendAt) || !registry.reserve(vault, reserved)) return;
      if (final === undefined && thesisEvidence && approval &&
          await theses?.closeEvidence(vault, genesis, approval.commitment, Date.now(), thesisEvidence) !== thesisEvidence) {
        registry.release(vault, reserved);
        return;
      }
      await broadcastTransfer(reserved.wire, reserved.signature);
      log({ status: "submitted", vault, mark: mark.mark, signature: reserved.signature });
    } catch {
      log({ status: "retrying", vault });
    }
  }));
}
