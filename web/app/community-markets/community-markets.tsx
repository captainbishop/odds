"use client";

import { isAddress } from "@solana/kit";
import type { Address } from "@solana/kit";
import { ArrowLeft } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AccountState } from "../../lib/account-model";
import { communityRefundDeadline, communitySource, communityStates } from "../../lib/community-market";
import { exchangeProgram } from "../../lib/exchange-market";
import type { CommunityAction, CommunityDraft, CommunityMarket } from "../../lib/community-market";
import { confirmCommunity, prepareCommunity, signCommunity } from "../../lib/community-market-chain";
import { explorerLink, formatSol, parseSol, walletNetwork, walletScope } from "../../lib/wallet-chain";
import { readPending, releaseTransfer, reserveTransfer } from "../../lib/wallet-store";
import { AccountDialog } from "../account-dialog";
import { clock } from "../display";
import { LoadingMark } from "../loading-mark";
import { useClock, useRemote } from "../use-odds";
import { useOddsAccount } from "../use-odds-account";
import { OddsWalletProvider, useOddsWallet } from "../use-odds-wallet";

type Pending = Awaited<ReturnType<typeof signCommunity>> & { market: Address };
type DraftRequest = Parameters<typeof prepareCommunity>[1];
type Review = { request: DraftRequest; quote: Awaited<ReturnType<typeof prepareCommunity>> };
const scopeFor = (owner: Address) => "community:" + walletScope + ":" + owner;
const testSol = (value: string | bigint) => formatSol(BigInt(value)) + " test SOL";
const refundClock = new Intl.DateTimeFormat("en-GB", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC", timeZoneName: "short",
});
const titleFor: Record<CommunityAction, string> = {
  take: "Take the other side", cancel: "Cancel offer", refund: "Refund both sides",
  yes: "Resolve Yes", no: "Resolve No", void: "Void and refund",
};

function marketStatus(market: CommunityMarket, now: number) {
  const refundAt = communityRefundDeadline(market);
  if (refundAt !== null && now >= refundAt) return "Refund available";
  if (market.status === 1 && now >= market.closes) return "Awaiting resolution";
  if (market.status === 0 && now >= market.closes) return "Unmatched · Closed";
  return communityStates[market.status];
}

function MarketTerms({ market }: { market: CommunityDraft | CommunityMarket }) {
  const source = communitySource(market.source);
  return <>
    <p className="community-market-rule">{market.rule}</p>
    <dl className="community-market-facts">
      <div><dt>{market.creatorYes ? "Yes" : "No"} stake</dt><dd>{testSol(market.creatorStake)}</dd></div>
      <div><dt>{market.creatorYes ? "No" : "Yes"} stake</dt><dd>{testSol(market.takerStake)}</dd></div>
      <div><dt>{"status" in market && market.status === 4 ? "Total returned" : "Winner receives"}</dt>
        <dd>{testSol(BigInt(market.creatorStake) + BigInt(market.takerStake))}</dd></div>
      <div><dt>Closes</dt><dd>{clock(market.closes * 1000)}</dd></div>
    </dl>
    <p className="fine">Resolver <code>{market.resolver}</code></p>
    {source && <a className="text-button community-source" href={source} target="_blank" rel="noopener noreferrer">Resolution source ↗</a>}
  </>;
}

export function CommunityMarkets({ account: initialAccount, appId, initialMarket, reviewOffer }: {
  account: AccountState; appId?: string; initialMarket?: Address; reviewOffer: boolean;
}) {
  const account = useOddsAccount(initialAccount);
  const [authOpen, setAuthOpen] = useState(Boolean(initialAccount.onboarding));
  return <OddsWalletProvider profile={account.profile?.id} linked={account.wallet} walletProvider={account.walletProvider}
    privyAppId={appId} privyWalletPending={account.privyWalletPending}>
    <CommunityDesk signedIn={Boolean(account.profile)} signIn={() => setAuthOpen(true)} initialMarket={initialMarket} reviewOffer={reviewOffer}/>
    <AccountDialog open={authOpen && !account.profile} onClose={() => setAuthOpen(false)} privyAppId={appId}
      pending={account.onboarding} walletPending={account.privyWalletPending}
      onSignedIn={value => { account.accept(value); if (value.profile) setAuthOpen(false); }}/>
  </OddsWalletProvider>;
}

function CommunityDesk({ signedIn, signIn, initialMarket, reviewOffer }: {
  signedIn: boolean; signIn: () => void; initialMarket?: Address; reviewOffer: boolean;
}) {
  const { read, selection } = useOddsWallet();
  const [wallet, setWallet] = useState<Address>();
  const [pending, setPending] = useState<Pending>();
  const [selected, setSelected] = useState(initialMarket);
  const [revision, refresh] = useState(0);
  const [creating, setCreating] = useState(false);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Pending>();
  const busyRef = useRef(false);
  const reviewedOffer = useRef(false);
  const now = Math.floor(useClock() / 1000);
  const list = useRemote<{ markets: CommunityMarket[] }>("/api/community-markets", 25_000, revision);
  const detail = useRemote<CommunityMarket>(selected ? "/api/community-markets?market=" + selected : null, 12_000, revision);
  const market = detail.value;
  const refundAt = market ? communityRefundDeadline(market) : null;

  useEffect(() => {
    let current = true;
    void (async () => {
      const signer = await read().catch(() => null);
      const prior = signer ? await readPending<Pending>(scopeFor(signer.address)).catch(() => undefined) : undefined;
      if (current) { setWallet(signer?.address); setPending(prior); setReview(undefined); }
    })();
    return () => { current = false; };
  }, [read, selection]);

  function openMarket(address?: Address) {
    setSelected(address);
    setCreating(false);
    setReview(undefined);
    window.history.replaceState(null, "", address ? "/community-markets?market=" + address : "/community-markets");
  }

  async function run(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try { await work(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t complete the Solana request."); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function reviewAction(request: DraftRequest) {
    if (!signedIn) { signIn(); return; }
    await run(async () => {
      const signer = await read();
      if (!signer) throw new Error("Connect the Solana wallet linked to your Odds account.");
      const prior = await readPending<Pending>(scopeFor(signer.address));
      if (prior) { setPending(prior); return; }
      setReview({ request, quote: await prepareCommunity(signer.address, request) });
    });
  }
  const prepareOffer = useEffectEvent((address: Address) => void reviewAction({ market: address, action: "take" }));
  useEffect(() => {
    if (reviewOffer && signedIn && wallet && selected && selected === initialMarket && !pending && !reviewedOffer.current) {
      reviewedOffer.current = true;
      prepareOffer(selected);
    }
  }, [initialMarket, pending, reviewOffer, selected, signedIn, wallet]);

  function submitDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const resolver = value("resolver");
    const deposit = parseSol(value("creatorStake"));
    const match = parseSol(value("takerStake"));
    if (!isAddress(resolver) || !deposit || !match) {
      setError("Enter a Solana resolver address and a positive test SOL amount for each side.");
      return;
    }
    void reviewAction({ draft: { question: value("question"), rule: value("rule"), source: value("source"), resolver,
      creatorYes: value("side") === "yes", closes: Math.floor(Date.parse(value("closes")) / 1000),
      creatorStake: deposit.toString(), takerStake: match.toString() } });
  }

  async function finish(attempt: Pending, owner: Address) {
    const status = await confirmCommunity(attempt);
    if (status === "pending") return;
    await releaseTransfer(scopeFor(owner), attempt.signature);
    setPending(undefined);
    if (status !== "confirmed") throw new Error("The transaction did not confirm. Check the market before reviewing again.");
    setConfirmation(attempt);
    openMarket(attempt.market);
    refresh(value => value + 1);
  }

  function submit() {
    if (!review) return;
    void run(async () => {
      const signer = await read();
      if (!signer) throw new Error("Reconnect your Odds wallet.");
      const scope = scopeFor(signer.address);
      const existing = await readPending<Pending>(scope);
      if (existing) { setPending(existing); return; }
      const signed = { ...await signCommunity(review.quote, signer), market: review.quote.market };
      if (!await reserveTransfer(scope, signed)) throw new Error("Another tab is submitting a market transaction.");
      setPending(signed);
      setReview(undefined);
      await finish(signed, signer.address);
    });
  }

  function checkPending() {
    if (!pending) return;
    void run(async () => {
      const signer = await read();
      if (!signer || (await readPending<Pending>(scopeFor(signer.address)))?.signature !== pending.signature) {
        throw new Error("Switch to the wallet that signed this transaction.");
      }
      await finish(pending, signer.address);
    });
  }

  const action = (kind: CommunityAction) => <button type="button" className="text-button" key={kind}
    disabled={busy || Boolean(pending)} onClick={() => void reviewAction({ market: market!.address, action: kind })}>{titleFor[kind]}</button>;
  const quote = review?.quote;
  const reviewDraft = review && "draft" in review.request ? review.request.draft : null;
  const reviewActionName = review && "action" in review.request ? review.request.action : null;
  const reviewingRefund = reviewActionName === "refund" || reviewActionName === "void";
  const confirmationUrl = confirmation && explorerLink("tx", confirmation.signature);

  return <main className="community-markets">
    <header className="top-bar community-top">
      <a className="icon-button" href="/?view=markets" aria-label="Back to Odds markets"><ArrowLeft size={21}/></a>
      <h1>Community markets</h1>
      {exchangeProgram && !creating
        ? <a className="text-button" href="/community-exchange?create=1">Create market</a>
        : <button type="button" className="text-button" disabled={busy || Boolean(pending)} onClick={() => {
          if (!signedIn) { signIn(); return; }
          openMarket(); setCreating(!creating);
        }}>{creating ? "Back to markets" : "Create market"}</button>}
    </header>
    <p className="fine">{walletNetwork} · Test SOL</p>
    {error && <p role="alert" className="notice">{error}</p>}
    {pending && <p className="notice" role="status">Transaction submitted for confirmation.{" "}
      <button type="button" className="text-button" disabled={busy} onClick={checkPending}>Check submission</button></p>}
    {confirmation && <p className="fine" role="status">Transaction confirmed.{" "}
      {confirmationUrl && <a className="outbound" href={confirmationUrl} target="_blank" rel="noopener noreferrer">View on Solana ↗</a>}</p>}
    {creating && <form className="community-draft" onSubmit={submitDraft}>
      <fieldset disabled={busy || Boolean(pending) || Boolean(review)} hidden={Boolean(review)}>
      <label>Market question<input name="question" required maxLength={120} placeholder="Will the event happen?"/></label>
      <label>What makes Yes win?<textarea name="rule" required maxLength={280} rows={3}/></label>
      <label>Resolution source<input name="source" type="url" required maxLength={160} placeholder="https://"/></label>
      <label>Resolver’s Solana address<input name="resolver" required minLength={32} maxLength={44}/></label>
      <label>Close time (your local time)<input name="closes" type="datetime-local" required/></label>
      <label>Your side<select name="side"><option value="yes">Yes</option><option value="no">No</option></select></label>
      <div className="community-market-stakes">
        <label>Your stake (test SOL)<input name="creatorStake" inputMode="decimal" required maxLength={20}/></label>
        <label>Matching stake (test SOL)<input name="takerStake" inputMode="decimal" required maxLength={20}/></label>
      </div>
      <button className="primary-button">{busy ? "Checking Solana…" : "Review market"}</button>
      </fieldset>
    </form>}
    {selected && <section className="community-market-detail" aria-label="Selected community market">
      <button className="text-button" type="button" onClick={() => openMarket()} disabled={busy}>All community markets</button>
      {market && <>
        <h2>{market.question}</h2>
        <p className="fine">{marketStatus(market, now)}</p>
        <MarketTerms market={market}/>
        {refundAt !== null && now >= market.closes && <p className="fine">
          {now < refundAt
            ? <>If the resolver hasn’t reported a result by <time dateTime={new Date(refundAt * 1_000).toISOString()}>{refundClock.format(refundAt * 1_000)}</time>, any wallet can submit a refund for both stakes.</>
            : "Submitting the refund returns both stakes to the original wallets."}
        </p>}
        <div className="community-market-actions">
          <a className="text-button" href={"/?view=agent&community=" + market.address}>Ask Odds</a>
          {market.status === 0 && now < market.closes && wallet !== market.creator && wallet !== market.resolver && action("take")}
          {market.status === 0 && (wallet === market.creator || now >= market.closes) && action("cancel")}
          {refundAt !== null && now >= refundAt && action("refund")}
          {refundAt !== null && wallet === market.resolver && now >= market.closes && now < refundAt
            && (["yes", "no", "void"] as const).map(action)}
        </div>
      </>}
      {!market && (detail.error ? <p className="fine" role="status">This market could not be loaded.</p> : <LoadingMark compact label="Loading market"/>)}
    </section>}
    {review && quote && <section className="community-review" aria-label="Review community transaction">
      <h2>{reviewDraft ? "Review market" : reviewActionName ? titleFor[reviewActionName] : "Review transaction"}</h2>
      {reviewDraft && <><h3>{reviewDraft.question}</h3><p className="fine">You fund {reviewDraft.creatorYes ? "Yes" : "No"}. Only the resolver can report a result in the seven days after closing.</p>
        <MarketTerms market={reviewDraft}/></>}
      {!reviewDraft && quote.terms && <>
        <p>{quote.terms.question}</p>
        {reviewActionName === "take" && <p className="fine">
          You take {quote.terms.creatorYes ? "No" : "Yes"}. The winner receives {testSol(BigInt(quote.terms.creatorStake) + BigInt(quote.terms.takerStake))}.
        </p>}
      </>}
      <dl className="community-market-facts">
        {reviewingRefund && quote.terms ? <>
          <div><dt>{quote.terms.creatorYes ? "Yes" : "No"} stake returned</dt><dd>{testSol(quote.terms.creatorStake)}</dd></div>
          <div><dt>{quote.terms.creatorYes ? "No" : "Yes"} stake returned</dt><dd>{testSol(quote.terms.takerStake)}</dd></div>
        </> : quote.deposit > 0n && <div><dt>Stake</dt><dd>{testSol(quote.deposit)}</dd></div>}
        {quote.rent > 0n && <div><dt>Receipt rent held</dt><dd>{testSol(quote.rent)}</dd></div>}
        <div><dt>Network fee</dt><dd>{testSol(quote.fee)}</dd></div>
      </dl>
      <div className="community-market-actions">
        <button type="button" className="text-button" disabled={busy} onClick={() => setReview(undefined)}>Back</button>
        <button type="button" className="primary-button" onClick={submit} disabled={busy || Boolean(pending)}>Sign transaction</button>
      </div>
    </section>}
    {!selected && !creating && <section className="community-market-list" aria-label="Markets">
      {exchangeProgram && <a className="text-button community-source" href="/community-exchange">Trade community order books ↗</a>}
      {list.loading && <LoadingMark compact label="Loading community markets"/>}
      {list.error && <p className="fine" role="status">Couldn’t load markets. <button type="button" className="text-button"
        onClick={() => refresh(value => value + 1)}>Retry</button></p>}
      {list.value?.markets.length === 0 && <p className="empty">No community markets yet.</p>}
      {(list.value?.markets ?? []).map(item => <article key={item.address}>
        <p className="fine">{marketStatus(item, now)}</p>
        <h2><a href={"/community-markets?market=" + item.address} onClick={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault(); openMarket(item.address);
        }}>{item.question}</a></h2>
        <p className="fine">{clock(item.closes * 1000)}</p>
      </article>)}
    </section>}
  </main>;
}
