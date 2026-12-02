"use client";

import { ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import { localPositionStatus, localTrader, requestLocalQuote, signLocalPosition } from "../lib/position-chain";
import { openingCollateral } from "../lib/position-protocol";
import type { PositionQuote, PositionRequest } from "../lib/position-protocol";
import type { MarketDetail } from "../lib/types";
import { broadcastTransfer } from "../lib/wallet-chain";
import { readLocalPositions, reserveLocalPosition } from "../lib/wallet-store";
import { cents } from "./display";
import { PositionReceipt, testSol as sol, usePositionReceipts } from "./position-receipt";

export function LocalPosition({ detail, side, contracts, canQuote, now, openWallet }: {
  detail: MarketDetail; side: PositionRequest["side"] | null; contracts: number;
  canQuote: boolean; now: number; openWallet: () => void;
}) {
  const action = useRef(false);
  const [quote, setQuote] = useState<PositionQuote | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const { records, setRecords, statusError } = usePositionReceipts(true, refresh);
  const active = quote && quote.terms.venue === detail.market.venue && quote.terms.id === detail.market.id &&
    quote.terms.rulesVersion === detail.rulesVersion && quote.terms.side === side && quote.terms.contracts === contracts ? quote : null;
  const amounts = active && openingCollateral(active.terms.entry, active.terms.side, active.terms.contracts);
  const seconds = active ? Math.max(0, Math.ceil((active.reviewUntil - now) / 1000)) : 0;
  const pending = records.some(({ state }) => state === "pending");
  const positions = records.filter(({ terms }) => terms.venue === detail.market.venue && terms.id === detail.market.id);

  function run(task: () => Promise<void>) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError("");
    void task().catch((cause: unknown) => setError(cause instanceof Error && cause.constructor === Error
      ? cause.message : "The Localnet request failed. Try again.")).finally(() => { action.current = false; setBusy(false); });
  }

  function prepare() {
    const { rulesVersion, market } = detail;
    if (!side || !canQuote || !rulesVersion || pending) return;
    run(async () => {
      setQuote(null);
      const signer = await localTrader();
      if (!signer) throw new Error("Create and fund your Localnet wallet before opening a position.");
      setQuote(await requestLocalQuote({ venue: market.venue, id: market.id, outcome: market.outcome, rulesVersion,
        trader: signer.address, side, contracts }));
    });
  }

  function open() {
    if (!active || !seconds || pending) return;
    run(async () => {
      const position = await signLocalPosition(active);
      if (!await reserveLocalPosition({ ...position, title: detail.market.title })) throw new Error("A position is already pending in this wallet.");
      setRecords(await readLocalPositions(position.terms.trader));
      setQuote(null);
      try { await broadcastTransfer(position.wire!, position.signature); }
      catch { setError("Submission status is uncertain. Check the pending position before opening another."); }
      setRefresh((value) => value + 1);
    });
  }

  return <section className="local-position" aria-label="Open protected Localnet position">
    <h3><ShieldCheck size={17} aria-hidden="true"/> Protected position <span>Localnet</span></h3>
    <p className="fine">Test SOL backs both sides. Each contract moves by one lamport per price tick.</p>
    {active && amounts ? <>
      <dl className="ticket perp-breakdown" aria-label="Localnet position quote">
        <div><dt>Entry · {active.terms.side === "up" ? "Long" : "Short"} {active.terms.contracts}</dt><dd>{cents(active.terms.entry / 10_000)}</dd></div>
        <div><dt>Your margin, including close fee</dt><dd>{sol(amounts.trader)}</dd></div>
        <div><dt>Maker deposit</dt><dd>{sol(amounts.maker)}</dd></div>
        <div><dt>Protection deposit</dt><dd>{sol(amounts.protection)}</dd></div>
        <div><dt>Close fee included above</dt><dd>{sol(amounts.closeFee)}</dd></div>
        <div><dt>Vault rent retained with receipt</dt><dd>{sol(BigInt(active.rent))}</dd></div>
        <div><dt>Opening network fee</dt><dd>{sol(BigInt(active.networkFee))}</dd></div>
        <div className="perp-total"><dt>From your wallet now</dt><dd>{sol(amounts.trader + BigInt(active.rent) + BigInt(active.networkFee))}</dd></div>
        <div><dt>Position term</dt><dd>{Math.floor(active.termSeconds / 60)}m {active.termSeconds % 60}s</dd></div>
      </dl>
      <p className="fine">{seconds ? "Quote expires in " + seconds + "s." : "Quote expired. Request a fresh review."}</p>
      <button className="primary-button" type="button" onClick={open} disabled={busy || !seconds || pending}>Sign and open position</button>
      <button className="text-button" type="button" onClick={() => setQuote(null)} disabled={busy}>Back to terms</button>
    </> : <button className="primary-button" type="button" onClick={prepare} disabled={busy || !canQuote || pending}>
      {busy ? "Checking Localnet…" : "Review Localnet position"}
    </button>}
    {error && <p role="status" className="perp-blocked">{error}</p>}
    {statusError && <p role="status" className="fine">The latest position status is unavailable.</p>}
    {positions.map((position) => <PositionReceipt position={position} key={position.signature}>
      {position.state === "pending" && position.wire && <button className="text-button" type="button" disabled={busy || now >= position.reviewUntil}
        onClick={() => run(async () => {
          if (position.wire && (await localPositionStatus(position)).state === "pending") await broadcastTransfer(position.wire, position.signature);
          setRefresh((value) => value + 1);
        })}>Resend signed transaction</button>}
    </PositionReceipt>)}
    <button type="button" className="text-button perp-wallet" onClick={openWallet}>Get test SOL</button>
  </section>;
}
