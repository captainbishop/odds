"use client";

import { ArrowDownRight, ArrowUpRight, ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import type { PositionDraft } from "../lib/position-intent";
import { previewMargin, reviewDepth } from "../lib/review";
import type { MarketDetail } from "../lib/types";
import { cents, clock, money } from "./display";
import { LocalPosition } from "./local-position";
import { localPositionsEnabled } from "../lib/position-chain";

const blocked = {
  size: "Enter 1 to 100,000 whole contracts.",
  unavailable: "The reference order book is unavailable.",
  stale: "Waiting for a reference snapshot less than 30 seconds old.",
  depth: "The visible order book cannot cover this size.",
  crossed: "Waiting for the venue to return a consistent order book.",
};

export function PerpTicket({ detail, book, now, openWallet, draft }: {
  detail: MarketDetail;
  book: MarketDetail["book"];
  now: number;
  openWallet: () => void;
  draft?: PositionDraft;
}) {
  const stressHeading = useId();
  const [side, setSide] = useState<"up" | "down" | null>(draft ? draft.side : "up");
  const [size, setSize] = useState(draft ? draft.contracts?.toString() ?? "" : "100");
  const [margin, setMargin] = useState("");
  const [stress, setStress] = useState<number | null>(null);
  const [costReserve, setCostReserve] = useState("");
  const stressMark = stress ?? (side === "up" ? 0 : 100);
  const exposure = side ? reviewDepth(book, side, Number(size), now) : null;
  const payout = exposure?.status === "ready" && detail.rules && side
    ? previewMargin(exposure, side, Number(size), stressMark / 100, Number(margin), Number(costReserve))
    : null;
  function chooseSide(next: "up" | "down") { setSide(next); setStress(null); }

  return <div className="perp-ticket">
    <div className="perp-heading">
      <h2>Trade odds</h2><span>Preview</span>
    </div>
    <p className="fine">{detail.market.outcome} · {detail.market.venue} reference market</p>
    <div className="side-toggle perp-side" aria-label="Position direction">
      <button type="button" aria-pressed={side === "up"} onClick={() => chooseSide("up")}><ArrowUpRight size={17}/> Long</button>
      <button type="button" aria-pressed={side === "down"} onClick={() => chooseSide("down")}><ArrowDownRight size={17}/> Short</button>
    </div>
    <p className="fine perp-side-hint">{side === "up" ? "Gain when the outcome price rises." : side === "down" ? "Gain when the outcome price falls." : "Choose the direction you want to review."}</p>
    <label className="perp-input">
      <span>Contracts</span>
      <input type="number" name="contracts" autoComplete="off" inputMode="numeric" min="1" max="100000" step="1" value={size} onChange={(event) => setSize(event.target.value)} />
    </label>
    {!detail.rules ? <p className="perp-blocked" role="status">Waiting for the venue’s resolution rules.</p>
      : !exposure ? null
      : exposure.status !== "ready" ? <p className="perp-blocked" role="status">{blocked[exposure.status]}</p>
      : <>
        <dl className="ticket perp-breakdown">
          <div><dt>Estimated reference entry</dt><dd>{cents(exposure.average)}</dd></div>
          <div><dt>Last price level used</dt><dd>{cents(exposure.limit)}</dd></div>
        </dl>
        <section className="perp-risk" aria-labelledby={stressHeading}>
          <h3 id={stressHeading}><ShieldCheck size={17}/> Liquidation stress test</h3>
          <label className="perp-range">
            <span>Scenario mark <strong>{cents(stressMark / 100)}</strong></span>
            <input type="range" min="0" max="100" value={stressMark} onChange={(event) => setStress(Number(event.target.value))}/>
          </label>
          <div className="perp-input-pair">
            <label className="perp-input"><span>Your margin ($)</span><input type="number" name="margin" autoComplete="off" inputMode="decimal" min="0" max="1000000" step="0.01" placeholder="0.00" value={margin} onChange={(event) => setMargin(event.target.value)}/></label>
            <label className="perp-input"><span>Cost reserve ($)</span><input type="number" name="reserve" autoComplete="off" inputMode="decimal" min="0" max="1000000" step="0.01" placeholder="0.00" value={costReserve} onChange={(event) => setCostReserve(event.target.value)}/></label>
          </div>
          {payout ? <dl className="ticket perp-breakdown" aria-label="Stress results">
            <div><dt>Profit / loss at {cents(stressMark / 100)}</dt><dd data-pnl={Math.sign(payout.pnl)}>{money.format(payout.pnl)}</dd></div>
            <div><dt>Worst price move</dt><dd>{side === "up" ? "0¢" : "$1"} · {money.format(payout.maxLoss)} loss</dd></div>
            <div><dt>Margin needed with reserve</dt><dd>{money.format(payout.marginNeeded)}</dd></div>
            <div className="perp-total"><dt>Unfunded margin gap</dt><dd>{money.format(payout.shortfall)}</dd></div>
          </dl> : <p className="perp-blocked" role="status">Enter margin and reserve between $0 and $1,000,000.</p>}
          <p className="fine">The gap is the extra collateral required to cover the worst price move plus your cost reserve.</p>
        </section>
      </>}
    {book && <p className="fine perp-freshness">Reference {book.publishedAt ? "snapshot" : "received"} {clock(book.publishedAt ?? book.fetchedAt)}</p>}
    {localPositionsEnabled ? <LocalPosition detail={detail} side={side} contracts={Number(size)} canQuote={exposure?.status === "ready" && Boolean(detail.rulesVersion)}
      now={now} openWallet={openWallet}/> : <>
      <p className="fine perp-footer">This preview uses the outcome order book. Public position signing and funded protection are pending.</p>
      <button type="button" className="text-button perp-wallet" onClick={openWallet}>Get test SOL</button>
    </>}
  </div>;
}
