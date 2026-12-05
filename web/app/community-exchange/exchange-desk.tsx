
"use client";

import { isAddress } from "@solana/kit";
import type { Address } from "@solana/kit";
import { ArrowLeft } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { AccountState } from "../../lib/account-model";
import { communitySource, resolutionWindow } from "../../lib/community-market";
import { confirmCommunity, signCommunity } from "../../lib/community-market-chain";
import { exchangeMarketUrl, exchangeOrderFill, exchangePar, exchangePrice, exchangeQuantity, exchangeResolutionPhase, exchangeResultLabels } from "../../lib/exchange-market";
import type { ExchangeAction, ExchangeBookOrder, ExchangeHolding, ExchangeMarket, ExchangeOrder } from "../../lib/exchange-market";
import { prepareExchange } from "../../lib/exchange-market-chain";
import type { ExchangeRequest } from "../../lib/exchange-market-chain";
import { explorerLink, formatSol, parseSol, walletNetwork, walletScope } from "../../lib/wallet-chain";
import { readPending, releaseTransfer, reserveTransfer } from "../../lib/wallet-store";
import { AccountDialog } from "../account-dialog";
import { clock } from "../display";
import { LoadingMark } from "../loading-mark";
import { useClock, useRemote } from "../use-odds";
import { useOddsAccount } from "../use-odds-account";
import { OddsWalletProvider, useOddsWallet } from "../use-odds-wallet";

type Pending = Awaited<ReturnType<typeof signCommunity>> & { market: Address };
type Quote = Awaited<ReturnType<typeof prepareExchange>>;
const scopeFor = (owner: Address) => "exchange:" + walletScope + ":" + owner;
const sol = (amount: bigint | string) => formatSol(BigInt(amount)) + " test SOL";
const count = (value: string | bigint) => BigInt(value).toLocaleString("en-US");
const percent = (price: number) => (price / 100).toFixed(2).replace(/\.?0+$/, "") + "%";
const outcome = (yes: boolean) => yes ? "Yes" : "No";
const actionTitles = {
  order: "Review order", collect: "Review order release", add: "Review deposit", remove: "Review withdrawal",
  buy: "Review purchase", sell: "Review sale", resolve: "Review result", claim: "Review redemption", merge: "Review redemption",
} satisfies Record<ExchangeAction["kind"], string>;

function status(market: ExchangeMarket, now: number) {
  const phase = exchangeResolutionPhase(market, now);
  return ["", "Yes won", "No won", "Void"][market.result] ||
    (phase === "void" ? "Void available" : phase === "voting" ? "Voting open" : "Open");
}

export function ExchangeDesk({ account: initial, appId, enabled, market, createMarket, draft }: {
  account: AccountState; appId?: string; enabled: boolean; market?: Address; createMarket: boolean; draft?: ExchangeBookOrder;
}) {
  const account = useOddsAccount(initial);
  const [authOpen, setAuthOpen] = useState(Boolean(initial.onboarding));
  return <OddsWalletProvider profile={account.profile?.id} linked={account.wallet} walletProvider={account.walletProvider}
    privyAppId={appId} privyWalletPending={account.privyWalletPending}>
    <MarketScreen member={Boolean(account.profile)} signIn={() => setAuthOpen(true)} enabled={enabled} selected={market}
      createMarket={createMarket} draft={draft}/>
    <AccountDialog open={authOpen && !account.profile} onClose={() => setAuthOpen(false)} privyAppId={appId}
      pending={account.onboarding} walletPending={account.privyWalletPending}
      onSignedIn={value => { account.accept(value); if (value.profile) setAuthOpen(false); }}/>
  </OddsWalletProvider>;
}

function MarketScreen({ member, signIn, enabled, selected, createMarket: openCreation, draft }: {
  member: boolean; signIn: () => void; enabled: boolean; selected?: Address; createMarket: boolean; draft?: ExchangeBookOrder;
}) {
  const { read, selection } = useOddsWallet();
  const [wallet, setWallet] = useState<Address>();
  const [create, setCreate] = useState(openCreation);
  const [preferred, setPreferred] = useState(draft);
  const [revision, refresh] = useState(0);
  const [review, setReview] = useState<Quote>();
  const [pending, setPending] = useState<Pending>();
  const [confirmed, setConfirmed] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const preparedDraft = useRef(false);
  const scope = useRef<number>(0);
  const now = Math.floor(useClock() / 1_000);
  const listing = useRemote<{ markets: ExchangeMarket[] }>(enabled && !selected ? "/api/community-exchange" : null, 25_000, revision);
  const endpoint = enabled && selected ? "/api/community-exchange?market=" + selected : null;
  const detail = useRemote<ExchangeMarket>(endpoint, 12_000, revision);
  const owned = useRemote<{ holding: ExchangeHolding | null }>(endpoint && wallet ? endpoint + "&owner=" + wallet : null, 12_000, revision);
  const market = detail.value;
  const holding = owned.value?.holding;
  const disabled = busy || Boolean(pending);

  useEffect(() => {
    const version = ++scope.current;
    setWallet(undefined);
    setPending(undefined);
    setReview(undefined);
    setConfirmed(undefined);
    void (async () => {
      const signer = await read().catch(() => null);
      const saved = signer ? await readPending<Pending>(scopeFor(signer.address)).catch(() => undefined) : undefined;
      if (scope.current === version) { setWallet(signer?.address); setPending(saved); }
    })();
    return () => { scope.current++; };
  }, [read, selection]);

  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);

  async function run(work: (version: number) => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    const version = scope.current;
    setBusy(true);
    setMessage("");
    try {
      await work(version);
    } catch (cause) {
      if (version === scope.current) setMessage(cause instanceof Error ? cause.message : "Solana couldn’t complete this request.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function reviewAction(request: ExchangeRequest) {
    if (!member) { signIn(); return; }
    void run(async version => {
      const signer = await read();
      if (!signer) throw new Error("Connect the Solana wallet linked to your Odds account.");
      const saved = await readPending<Pending>(scopeFor(signer.address));
      if (saved) {
        if (version === scope.current) setPending(saved);
        return;
      }
      const quote = await prepareExchange(signer.address, request);
      if (version === scope.current) setReview(quote);
    });
  }

  const prepareLinkedOrder = useEffectEvent((market: Address, draft: ExchangeBookOrder) => reviewAction({ market, action: draft }));
  useEffect(() => {
    if (selected && market && preferred && wallet && member && !pending && !preparedDraft.current) {
      preparedDraft.current = true;
      prepareLinkedOrder(selected, preferred);
    }
  }, [selected, market, preferred, wallet, member, pending]);

  async function finish(attempt: Pending, owner: Address, version: number) {
    const result = await confirmCommunity(attempt);
    if (result === "pending") return;
    await releaseTransfer(scopeFor(owner), attempt.signature);
    if (version !== scope.current) return;
    setPending(undefined);
    if (result !== "confirmed") throw new Error("The transaction did not confirm. Review the current market and try again.");
    if (attempt.market !== selected) {
      window.location.assign(exchangeMarketUrl(attempt.market));
      return;
    }
    setConfirmed(attempt);
    setPreferred(undefined);
    refresh(value => value + 1);
  }

  function submit() {
    if (!review) return;
    void run(async version => {
      const signer = await read();
      if (!signer || signer.address !== review.owner) throw new Error("Reconnect the wallet that prepared this review.");
      const key = scopeFor(signer.address);
      const saved = await readPending<Pending>(key);
      if (saved) {
        if (version === scope.current) setPending(saved);
        return;
      }
      const attempt = { ...await signCommunity(review, signer), market: review.market };
      if (version !== scope.current || (await read())?.address !== review.owner) throw new Error("The wallet changed. Review again.");
      if (!await reserveTransfer(key, attempt)) throw new Error("Another tab is already submitting an order.");
      setPending(attempt);
      setReview(undefined);
      await finish(attempt, signer.address, version);
    });
  }

  function checkSubmission() {
    if (!pending) return;
    void run(async version => {
      const signer = await read();
      if (!signer || (await readPending<Pending>(scopeFor(signer.address)))?.signature !== pending.signature) {
        throw new Error("Switch to the wallet that signed this transaction.");
      }
      await finish(pending, signer.address, version);
    });
  }

  function createMarket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const read = (name: string) => String(data.get(name) ?? "").trim();
    const first = read("resolver-1"), second = read("resolver-2"), third = read("resolver-3");
    if (!isAddress(first) || !isAddress(second) || !isAddress(third) || new Set([first, second, third]).size !== 3) {
      setMessage("Enter three distinct Solana resolver wallets.");
      return;
    }
    reviewAction({ draft: { question: read("question"), rule: read("rule"), source: read("source"), resolvers: [first, second, third],
      closes: Math.floor(Date.parse(read("closes")) / 1_000) } });
  }

  function open(action: ExchangeAction) {
    if (market) reviewAction({ market: market.address, action });
  }

  return <main className="community-markets exchange-page">
    <header className="top-bar community-top">
      <a className="icon-button" href={selected ? "/community-exchange" : "/community-markets"}
        aria-label={selected ? "Back to order books" : "Back to community markets"}><ArrowLeft size={21} aria-hidden="true"/></a>
      <h1>Community exchange</h1>
      {enabled && !selected && <button type="button" className="text-button" disabled={disabled} onClick={() => {
        if (!member) { signIn(); return; }
        setCreate(!create);
        setReview(undefined);
        setMessage("");
      }}>{create ? "Browse markets" : "Create market"}</button>}
    </header>
    <p className="fine">{walletNetwork} · Test SOL</p>
    {message && <p className="notice" role="alert">{message}</p>}
    {pending && <p className="notice" role="status">Awaiting Solana confirmation.{" "}
      <button className="text-button" disabled={busy} type="button" onClick={checkSubmission}>Check submission</button></p>}
    {confirmed && <p className="notice" role="status">Transaction confirmed.{" "}
      <a href={explorerLink("tx", confirmed.signature) ?? "#"} target="_blank" rel="noopener noreferrer">View receipt ↗</a></p>}
    {!enabled && <p className="empty">Community order books are unavailable.</p>}
    {enabled && create && <form className="community-draft" onSubmit={createMarket}>
      <fieldset disabled={disabled || Boolean(review)}>
        <label>Question<input name="question" required minLength={8} maxLength={120}/></label>
        <label>What resolves Yes?<textarea name="rule" required minLength={16} maxLength={280} rows={3}/></label>
        <label>Resolution source<input name="source" type="url" required placeholder="https://" maxLength={160}/></label>
        <fieldset className="exchange-resolver-fields">
          <legend>Resolver wallets</legend>
          <p className="fine">Choose three independent people who can verify the source. Each uses a separate Solana wallet. Two matching votes settle the market.</p>
          {[1, 2, 3].map(index => <label key={index}>Resolver {index} wallet
            <input name={"resolver-" + index} required minLength={32} maxLength={44} autoComplete="off" spellCheck={false}/></label>)}
        </fieldset>
        <label>Closes<input type="datetime-local" name="closes" required/></label>
        <button type="submit" className="primary-button">Review market</button>
      </fieldset>
    </form>}
    {enabled && !selected && !create && <section className="community-market-list" aria-label="Community order books">
      <nav className="exchange-tabs" aria-label="Community market type"><span aria-current="page">Order books</span>
        <a href="/community-markets">One-to-one offers</a></nav>
      {listing.loading && <LoadingMark compact label="Loading markets"/>}
      {listing.error && <p className="fine" role="status">{listing.error} <button className="text-button" type="button" onClick={() => refresh(n => n + 1)}>Retry</button></p>}
      {listing.value?.markets.length === 0 && <p className="empty">No open books yet. Create a market to get trading started.</p>}
      {listing.value?.markets.map(item => <article key={item.address}>
        <div className="exchange-row fine"><span>{status(item, now)}</span><span>{clock(item.closes * 1_000)}</span></div>
        <h2><a href={exchangeMarketUrl(item.address)}>{item.question}</a></h2>
      </article>)}
    </section>}
    {enabled && selected && <>
      {detail.loading && <LoadingMark compact label="Loading market"/>}
      {detail.error && <p className="fine" role="status">{detail.error} <button className="text-button" type="button" onClick={() => refresh(n => n + 1)}>Retry</button></p>}
    </>}
    {market && <section className="community-market-detail exchange-detail" aria-label="Market">
      <div className="exchange-row fine"><span>{status(market, now)}</span><span>Closes {clock(market.closes * 1_000)}</span></div>
      <h2>{market.question}</h2>
      <p className="community-market-rule">{market.rule}</p>
      <div className="community-market-actions">
        <a className="text-button" href={"/?view=agent&exchange=" + market.address}>Ask Odds</a>
        <a className="text-button" href={communitySource(market.source) ?? "#"} target="_blank" rel="noopener noreferrer">Resolution source ↗</a>
      </div>
      <details><summary className="text-button">Payout terms</summary>
        <p className="fine">Each winning unit pays {sol(exchangePar)}. If the market is void, either outcome redeems for {sol(exchangePar / 2n)} per unit.</p>
        <p className="fine">Any unmatched order funds can be recovered separately.</p>
      </details>
      <Resolution market={market} wallet={wallet} now={now} disabled={disabled || Boolean(review)} onAction={open}/>
      <OrderBook orders={market.orders}/>
      {BigInt(market.lpSupply) > 0n && <p className="fine">Pool reserves · {count(market.poolYes)} Yes · {count(market.poolNo)} No</p>}
      {market.result === 0 && now < market.closes && (!wallet || !market.resolvers.includes(wallet)) &&
        <OrderTicket key={market.address + ":" + (preferred?.units ?? "")} initial={preferred} market={market} wallet={wallet}
          disabled={disabled || Boolean(review)} onAction={open} onError={setMessage}/>}
      {wallet && owned.error && <p className="fine" role="status">Holdings could not be refreshed.</p>}
      {wallet && <Holdings market={market} wallet={wallet} holding={holding} disabled={disabled || Boolean(review)} onAction={open} now={now}/>}

    </section>}
    {review && <Review quote={review} disabled={disabled} headingRef={reviewHeading} close={() => setReview(undefined)} submit={submit}/>}
    {busy && !review && <LoadingMark compact label="Preparing Solana transaction"/>}
  </main>;
}

function Resolution({ market, wallet, now, disabled, onAction }: {
  market: ExchangeMarket; wallet?: Address; now: number; disabled: boolean; onAction: (action: ExchangeAction) => void;
}) {
  const phase = exchangeResolutionPhase(market, now);
  const member = wallet ? market.resolvers.indexOf(wallet) : -1;
  const remaining = market.votes.filter(vote => vote === 0).length;
  const deadline = market.closes + resolutionWindow;
  return <details className="exchange-resolution" open={now >= market.closes || undefined}>
    <summary className="text-button">Resolution votes · {3 - remaining}/3 recorded</summary>
    <p className="fine">Two matching votes settle the market. Each resolver can vote once after close.</p>
    <ul className="exchange-votes">
      {market.resolvers.map((resolver, index) => <li key={resolver}>
        <code>{resolver}</code><span>{market.votes[index] === 0
          ? (market.result === 0 && now < deadline ? "Pending" : "No vote") : exchangeResultLabels[market.votes[index]]}</span>
      </li>)}
    </ul>
    {market.result === 0 && <p className="fine">{phase === "void"
      ? "The voting window ended without two matching votes. Any wallet can mark the market void."
      : <>If the votes don’t settle the market by <time dateTime={new Date(deadline * 1_000).toISOString()}>{clock(deadline * 1_000)}</time>, any wallet can mark it void.</>}</p>}
    {phase === "voting" && member >= 0 && market.votes[member] === 0 && <div className="community-market-actions">
      {([1, 2, 3] as const).map(result => <button className="text-button" type="button" key={result} disabled={disabled}
        onClick={() => onAction({ kind: "resolve", result })}>Vote {exchangeResultLabels[result]}</button>)}
    </div>}
    {phase === "void" && <button className="text-button" type="button" disabled={disabled}
      onClick={() => onAction({ kind: "resolve", result: 3 })}>Mark void</button>}
  </details>;
}

function OrderBook({ orders }: { orders: ExchangeOrder[] }) {
  const active = orders.filter(({ remaining }) => BigInt(remaining) > 0n);
  return <section className="exchange-book" aria-label="Order book">
    <h3>Order book</h3>
    <div className="exchange-book-grid">
      {[true, false].map(yes => {
        const levels = active.filter(order => order.yes === yes).reduce((prices, order) => {
          prices.set(order.limit, (prices.get(order.limit) ?? 0n) + BigInt(order.remaining));
          return prices;
        }, new Map<number, bigint>());
        return <table key={String(yes)}>
          <caption>{outcome(yes)} bids</caption>
          <thead><tr><th scope="col">Price</th><th scope="col">Units</th></tr></thead>
          <tbody>{[...levels].sort(([a], [b]) => b - a).map(([price, units]) => <tr key={price}>
            <td>{percent(price)}</td><td>{count(units)}</td>
          </tr>)}
          {levels.size === 0 && <tr><td colSpan={2} className="fine">No bids</td></tr>}</tbody>
        </table>;
      })}
    </div>
  </section>;
}

function OrderTicket({ market, wallet, initial, disabled, onAction, onError }: {
  market: ExchangeMarket; wallet?: Address; initial?: ExchangeBookOrder; disabled: boolean; onAction: (action: ExchangeAction) => void; onError: (message: string) => void;
}) {
  const [route, setRoute] = useState<"book" | "pool" | "liquidity">("book");
  const [yes, setYes] = useState(initial?.yes ?? true);
  const [entry, setEntry] = useState(initial?.immediate === false ? "limit" : "market");
  const [poolOrder, setPoolOrder] = useState<"buy" | "sell">("buy");
  const [price, setPrice] = useState(initial ? String(initial.limit / 100) : "");
  const [budget, setBudget] = useState(initial ? formatSol(BigInt(initial.units) * BigInt(initial.limit)) : "");
  const bookPrice = entry === "market" ? exchangeOrderFill(market, yes, 9999, 1n, wallet).worstPrice : 0;
  const livePrice = bookPrice ? String(bookPrice / 100) : "";
  const cap = exchangePrice(price || livePrice);
  const amount = parseSol(budget);
  const units = cap && amount ? amount / BigInt(cap) : 0n;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!amount) { onError("Enter a positive amount in test SOL."); return; }
    if (route === "book") {
      if (!cap || units < 1n) { onError("Enter a valid price and enough test SOL for at least one unit."); return; }
      onAction({ kind: "order", yes, immediate: entry === "market", limit: cap, units: units.toString() });
      return;
    }
    if (amount % exchangePar !== 0n) { onError("Use increments of 0.00001 test SOL."); return; }
    const sets = (amount / exchangePar).toString();
    if (route === "liquidity") onAction({ kind: "add", sets, minShares: "1" });
    else if (poolOrder === "buy") onAction({ kind: "buy", yes, sets, minUnits: "1" });
    else onAction({ kind: "sell", yes, sets, maxUnits: "1" });
  }
  return <form className="community-draft exchange-ticket" onSubmit={submit}>
    <fieldset disabled={disabled}>
      <legend>Trade or provide liquidity</legend>
      <div className="exchange-tabs" role="group" aria-label="Trade source">
        {(["book", "pool", "liquidity"] as const).map(item => <button type="button" key={item} aria-pressed={route === item}
          onClick={() => setRoute(item)}>{item === "book" ? "Order book" : item === "pool" ? "Pool" : "Add liquidity"}</button>)}
      </div>
      {route !== "liquidity" && <div className="exchange-outcomes" role="group" aria-label="Outcome">
        {[true, false].map(value => <button type="button" key={String(value)} aria-pressed={yes === value} onClick={() => setYes(value)}>{outcome(value)}</button>)}
      </div>}
      <div className="community-market-stakes">
        {route === "book" && <label>Order type<select value={entry} onChange={event => setEntry(event.target.value)}>
          <option value="market">Fill now</option><option value="limit">Resting limit</option>
        </select></label>}
        {route === "pool" && <label>Side<select value={poolOrder} onChange={event => setPoolOrder(event.target.value === "sell" ? "sell" : "buy")}>
          <option value="buy">Buy</option><option value="sell">Sell</option>
        </select></label>}
        {route === "book" && <label>Max price (%)<input inputMode="decimal" value={price} placeholder={livePrice || "0.00"}
          onChange={event => setPrice(event.target.value)} required={!livePrice}/></label>}
        <label>{route === "book" ? "Budget (test SOL)" : route === "pool" && poolOrder === "sell" ? "Receive (test SOL)" : "Deposit (test SOL)"}
          <input inputMode="decimal" value={budget} onChange={event => setBudget(event.target.value)} required/></label>
      </div>
      {route === "book" && units > 0n && <p className="fine">{count(units)} {outcome(yes)} units · {sol(units * exchangePar)} if {outcome(yes)} wins</p>}
      <button className="primary-button" type="submit">{route === "liquidity" ? "Review deposit" : "Review order"}</button>
    </fieldset>
  </form>;
}

function Holdings({ market, wallet, holding, now, disabled, onAction }: {
  market: ExchangeMarket; wallet: Address; holding?: ExchangeHolding | null; now: number; disabled: boolean; onAction: (action: ExchangeAction) => void;
}) {
  const [shares, setShares] = useState("");
  const yes = BigInt(holding?.yes ?? 0), no = BigInt(holding?.no ?? 0), lp = BigInt(holding?.lp ?? 0);
  const orders = market.orders.filter(order => order.owner === wallet);
  if (!holding && !orders.length) return null;
  const redeemable = yes < no ? yes : no;
  return <section className="exchange-holdings" aria-label="Your holdings">
    <h3>Your holdings</h3>
    <dl className="community-market-facts"><div><dt>Yes</dt><dd>{count(yes)}</dd></div>
      <div><dt>No</dt><dd>{count(no)}</dd></div>{lp > 0n && <div><dt>Liquidity shares</dt><dd>{count(lp)}</dd></div>}</dl>
    {orders.map(order => <div className="exchange-order" key={order.id}>
      <strong>{outcome(order.yes)} · {percent(order.limit)}</strong>
      <span className="fine">{count(order.remaining)} resting · {count(order.filled)} ready to collect</span>
      <div className="community-market-actions">
        {(BigInt(order.filled) > 0n || (BigInt(order.remaining) > 0n && now >= market.closes)) &&
          <button className="text-button" type="button" disabled={disabled} onClick={() => onAction({ kind: "collect", id: order.id, cancel: false })}>
            {now >= market.closes ? "Recover order" : "Collect fill"}</button>}
        {BigInt(order.remaining) > 0n && now < market.closes && <button className="text-button" type="button" disabled={disabled}
          onClick={() => onAction({ kind: "collect", id: order.id, cancel: true })}>Cancel order</button>}
      </div>
    </div>)}
    {lp > 0n && <form className="community-draft exchange-withdraw" onSubmit={event => {
      event.preventDefault();
      const amount = exchangeQuantity(shares);
      if (amount && amount <= lp) onAction({ kind: "remove", shares, minYes: "0", minNo: "0" });
    }}><fieldset disabled={disabled}>
      <label>Liquidity shares to withdraw<input inputMode="numeric" value={shares} onChange={event => setShares(event.target.value)} required/></label>
      <button className="text-button" type="submit" disabled={!exchangeQuantity(shares) || BigInt(shares) > lp}>Review withdrawal</button>
    </fieldset></form>}
    <div className="community-market-actions">
      {market.result !== 0 && (yes > 0n || no > 0n) && <button className="text-button" type="button" disabled={disabled}
        onClick={() => onAction({ kind: "claim" })}>Redeem outcomes</button>}
      {market.result === 0 && redeemable > 0n && <button className="text-button" type="button" disabled={disabled}
        onClick={() => onAction({ kind: "merge", units: redeemable.toString() })}>Redeem {count(redeemable)} pairs</button>}
    </div>
  </section>;
}

function Review({ quote, disabled, headingRef, close, submit }: {
  quote: Quote; disabled: boolean; headingRef: React.RefObject<HTMLHeadingElement | null>; close: () => void; submit: () => void;
}) {
  const plan = quote.quote;
  const action = plan?.bound;
  let details: ReactNode = null;
  if (action?.kind === "order" && plan?.fills) details = <>
    <div><dt>Outcome</dt><dd>{outcome(action.yes)} · {count(action.units)} units</dd></div>
    <div><dt>Max price</dt><dd>{percent(action.limit)}</dd></div>
    <div><dt>{action.immediate ? "Quoted cost" : "Currently matchable"}</dt>
      <dd>{action.immediate ? sol(plan.fills.currentCost) : count(plan.fills.filled) + " units"}</dd></div>
    <div><dt>Order type</dt><dd>{action.immediate ? "Fill or cancel" : "Resting limit"}</dd></div>
  </>;
  if (action?.kind === "buy" || action?.kind === "sell") details = <div>
    <dt>{action.kind === "buy" ? "Minimum received" : "Maximum sold"}</dt><dd>{count(plan!.outcomeUnits)} {outcome(action.yes)} units</dd>
  </div>;
  if (action?.kind === "add") details = <div><dt>Minimum received</dt><dd>{count(plan!.lpUnits)} liquidity shares</dd></div>;
  if (action?.kind === "remove" && plan?.outcomes) details = <div><dt>Minimum received</dt>
    <dd>{count(plan.outcomes.yes)} Yes · {count(plan.outcomes.no)} No</dd></div>;
  if (action?.kind === "collect" && plan?.outcomeUnits) details = <div><dt>Units to collect</dt><dd>{count(plan.outcomeUnits)}</dd></div>;
  if (action?.kind === "resolve") details = <div><dt>{plan?.resolution === "voting" ? "Your vote" : "Result"}</dt>
    <dd>{exchangeResultLabels[action.result]}</dd></div>;
  return <section className="community-review exchange-review" aria-label="Review transaction">
    <h2 ref={headingRef} tabIndex={-1}>{action?.kind === "resolve" && plan?.resolution === "voting" ? "Review resolution vote"
      : action ? actionTitles[action.kind] : "Review market"}</h2>
    <p>{quote.heading}</p>
    {quote.creation && <><p>{quote.creation.rule}</p><p className="fine">Closes {clock(quote.creation.closes * 1_000)}</p>
      <ul className="exchange-votes" aria-label="Resolver wallets">{quote.creation.resolvers.map(wallet => <li key={wallet}><code>{wallet}</code></li>)}</ul></>}
    {plan?.resolution === "voting" && <p className="fine">This vote is final. If it matches a recorded vote, Solana settles the market.</p>}
    {plan?.resolution === "void" && <p className="fine">Either outcome becomes redeemable for {sol(exchangePar / 2n)} per unit.</p>}
    {action?.kind === "claim" && plan?.receives === 0n && <p className="fine">This wallet holds losing outcomes. Redeeming clears them without a payout.</p>}
    <dl className="community-market-facts">
      {details}
      {quote.deposit > 0n && <div><dt>{action?.kind === "order" ? "Maximum cost" : "Deposit"}</dt><dd>{sol(quote.deposit)}</dd></div>}
      {plan && plan.receives > 0n && <div><dt>Expected receipt</dt><dd>{sol(plan.receives)}</dd></div>}
      {quote.rent > 0n && <div><dt>Account rent</dt><dd>{sol(quote.rent)}</dd></div>}
      <div><dt>Network fee</dt><dd>{sol(quote.fee)}</dd></div>
    </dl>
    <div className="community-market-actions">
      <button className="text-button" type="button" disabled={disabled} onClick={close}>Back</button>
      <button className="primary-button" type="button" disabled={disabled} onClick={submit}>Sign transaction</button>
    </div>
  </section>;
}
