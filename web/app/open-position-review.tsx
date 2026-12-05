"use client";

import type { ReadOddsWallet } from "../lib/odds-wallet";
import { signLocalPosition } from "../lib/position-chain";
import { PERP_POSITION, positionCollateral, positionLiquidation } from "../lib/position-protocol";
import type { PositionQuote } from "../lib/position-protocol";
import { isScenarioMarket } from "../lib/scenario";
import { reserveLocalPosition } from "../lib/wallet-store";
import { cents, clock } from "./display";
import { testSol as sol } from "./position-receipt";

export async function signAndReservePosition(quote: PositionQuote, title: string, read: ReadOddsWallet) {
  const position = await signLocalPosition(quote, read);
  if (!await reserveLocalPosition({ ...position, title })) throw new Error("A position is already pending in this wallet.");
  return position;
}

export function OpenQuoteDetails({ quote, entryLimit }: { quote: PositionQuote; entryLimit?: number }) {
  const amounts = positionCollateral(quote.terms);
  const scenario = isScenarioMarket(quote.terms);
  const eventPerp = !scenario && quote.terms.expires === PERP_POSITION;
  const liquidation = eventPerp ? positionLiquidation(quote.terms) : null;
  return <>
    <dl className="ticket perp-breakdown" aria-label="Test position quote">
      <div><dt>Direction</dt><dd>{quote.terms.side === "up" ? "Long" : "Short"} · {quote.terms.outcome}</dd></div>
      <div><dt>Size</dt><dd>{quote.terms.contracts.toLocaleString("en")} units</dd></div>
      <div><dt>Entry</dt><dd>{cents(quote.terms.entry / 10_000)}</dd></div>
      <div><dt>Settlement</dt><dd>{scenario ? "Both outcomes final" : eventPerp ? "Venue resolution" : clock(quote.terms.expires * 1_000)}</dd></div>
      {!scenario && <div><dt>Isolated leverage</dt><dd>{quote.terms.leverage ?? 2}×</dd></div>}
      {eventPerp && <div><dt>Liquidation price</dt><dd>{liquidation ? cents(liquidation.liquidationMark / 10_000) : "None at 1×"}</dd></div>}
      {entryLimit !== undefined && <div><dt>{quote.terms.side === "down" ? "Minimum entry" : "Maximum entry"}</dt><dd>{cents(entryLimit / 10_000)}</dd></div>}
      <div><dt>Margin + close fee</dt><dd>{sol(amounts.trader)}</dd></div>
      <div><dt>Network fee + account rent</dt><dd>{sol(BigInt(quote.rent) + BigInt(quote.thesisExit?.rent ?? "0") + BigInt(quote.networkFee))}</dd></div>
      <div className="perp-total"><dt>From your wallet now</dt><dd>{sol(amounts.trader + BigInt(quote.rent) + BigInt(quote.thesisExit?.rent ?? "0") + BigInt(quote.networkFee))}</dd></div>
    </dl>
    <details className="perp-scenarios review-details"><summary>Size, fees and settlement</summary>
      <dl className="ticket perp-breakdown">
        <div><dt>Per 1¢ move</dt><dd>{sol(BigInt(quote.terms.contracts) * 100n)}</dd></div>
        {!scenario && <div><dt>Funded protection</dt><dd>{sol(amounts.protection)}</dd></div>}
        {liquidation && <div><dt>Liquidation without reserve</dt><dd>{cents(liquidation.unprotectedMark / 10_000)}</dd></div>}
        {quote.worstFill !== undefined && <div><dt>Worst reference fill</dt><dd>{cents(quote.worstFill / 10_000)}</dd></div>}
        <div><dt>Close fee included above</dt><dd>{sol(amounts.closeFee)}</dd></div>
        <div><dt>Vault rent held after close</dt><dd>{sol(BigInt(quote.rent))}</dd></div>
        {quote.thesisExit && <div><dt>Thesis authorization rent</dt><dd>{sol(BigInt(quote.thesisExit.rent))}</dd></div>}
        <div><dt>Network fee</dt><dd>{sol(BigInt(quote.networkFee))}</dd></div>
      </dl>
    </details>
  </>;
}
