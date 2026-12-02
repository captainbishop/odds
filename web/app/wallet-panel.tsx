"use client";

import { createSignerFromKeyPair } from "@solana/kit";
import type { KeyPairSigner } from "@solana/kit";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, ChevronRight, Copy, ExternalLink, Plus, RefreshCw, Wallet, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  broadcastTransfer, explorerLink, formatSol, fundLocalWallet, localWallet, prepareTransfer, readWalletSnapshot,
  requestFaucetGrant, signTransfer, transferStatus, walletNetwork, walletScope,
} from "../lib/wallet-chain";
import type { TransferReview, WalletSnapshot } from "../lib/wallet-chain";
import { createWallet, readPending, readWallet, releaseTransfer, reserveTransfer } from "../lib/wallet-store";
import type { PendingTransfer } from "../lib/wallet-store";
import { clock } from "./display";
import { LoadingMark } from "./loading-mark";
import { useRemote } from "./use-odds";

type Screen = "overview" | "receive" | "send" | "review";
type Funding = { baseline: bigint | null; received: bigint | null; handoff: boolean };
const headings: Record<Screen, string> = { overview: "Wallet", receive: "Receive test SOL", send: "Send test SOL", review: "Review transfer" };

const shortAddress = (value: string) => value.slice(0, 8) + "…" + value.slice(-6);

export function WalletPanel({ close, initialScreen }: { close: () => void; initialScreen: "overview" | "receive" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const action = useRef(false);
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [signer, setSigner] = useState<KeyPairSigner | null>(null);
  const [loading, setLoading] = useState(true);
  const [storageFailed, setStorageFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);
  const [funding, setFunding] = useState<Funding | null>(null);
  const [rpcFailed, setRpcFailed] = useState(false);
  const [pending, setPending] = useState<PendingTransfer | null>(null);
  const [revision, refresh] = useState(0);
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [review, setReview] = useState<TransferReview | null>(null);
  const receiving = screen === "receive";
  const faucetStatus = useRemote<{ configured: boolean }>(signer ? "/api/wallet/faucet" : null, null);
  const sponsored = faucetStatus.value?.configured === true;

  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    (async () => {
      try {
        const keys = await readWallet(walletScope);
        const wallet = keys ? await createSignerFromKeyPair(keys) : null;
        if (active) setSigner(wallet);
      } catch {
        if (active) setStorageFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!signer) return;
    const owner = signer.address;
    let active = true;
    let checking = false;
    let timer: number;
    async function load() {
      if (checking) return;
      checking = true;
      window.clearTimeout(timer);
      let nextPoll = receiving && document.visibilityState === "visible" ? 5_000 : 20_000;
      const [network, record] = await Promise.allSettled([readWalletSnapshot(owner), readPending(walletScope)]);
      if (!active) return;
      setSnapshot(network.status === "fulfilled" ? network.value : null);
      setRpcFailed(network.status === "rejected");
      if (network.status === "fulfilled" && network.value.balance !== null) {
        const confirmed = network.value.balance;
        setFunding((current) => {
          if (!current || current.received !== null) return current;
          if (current.baseline === null) return { ...current, baseline: confirmed };
          return confirmed > current.baseline ? { ...current, received: confirmed - current.baseline } : current;
        });
      }
      if (record.status === "fulfilled") {
        const transfer = record.value;
        setPending(transfer ?? null);
        if (transfer) {
          nextPoll = 4_000;
          try {
            const status = await transferStatus(transfer);
            if (status !== "pending") {
              await releaseTransfer(walletScope, transfer.signature);
              if (active) {
                setPending((current) => current?.signature === transfer.signature ? null : current);
                setFeedback(status === "confirmed" ? "Transfer confirmed."
                  : status === "expired" ? "The transfer expired before confirmation."
                    : status === "failed" ? "The network rejected the transfer." : "The local validator restarted.");
                if (status === "confirmed") refresh((value) => value + 1);
              }
            }
          } catch {
            // Keep the signature locked until the network can report its status.
          }
        }
      }
      checking = false;
      if (active) timer = window.setTimeout(load, nextPoll);
    }
    function onReturn() { if (document.visibilityState === "visible") void load(); }
    void load();
    if (receiving) {
      window.addEventListener("focus", onReturn);
      document.addEventListener("visibilitychange", onReturn);
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [signer, revision, receiving]);

  async function run(task: () => Promise<void>, fallback: string) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error && cause.constructor === Error ? cause.message : fallback);
    } finally {
      action.current = false;
      setBusy(false);
    }
  }

  function open(next: Screen) {
    setError("");
    setFeedback("");
    if (next !== "review") setReview(null);
    setScreen(next);
  }

  function makeWallet() {
    void run(async () => {
      if (!window.isSecureContext || !window.crypto?.subtle) throw new Error("Open Odds on HTTPS or localhost to create a wallet.");
      setSigner(await createSignerFromKeyPair(await createWallet(walletScope)));
    }, "This browser couldn’t create or save the wallet.");
  }

  function copy(value: string, label: string) {
    void (async () => {
      try {
        await navigator.clipboard.writeText(value);
        setFeedback(label + " copied.");
      } catch {
        setError("Clipboard access is unavailable.");
      }
    })();
  }

  function startFunding(handoff: boolean, baseline = snapshot?.balance ?? null) {
    setFunding({ baseline, received: null, handoff });
    setError("");
    setFeedback("");
  }

  function requestTestSol(owner: KeyPairSigner["address"]) {
    void run(async () => {
      const baseline = snapshot?.balance ?? (await readWalletSnapshot(owner).catch(() => null))?.balance ?? null;
      startFunding(false, baseline);
      try {
        if (sponsored && await requestFaucetGrant(owner)) {
          setFunding(null);
          setFeedback("This wallet has already received its Odds grant.");
        } else if (!sponsored) await fundLocalWallet(owner);
      } catch (cause) {
        setFunding(null);
        throw cause;
      }
      if (!sponsored) setFeedback("Test SOL requested.");
      refresh((value) => value + 1);
    }, "The Odds faucet is temporarily unavailable.");
  }

  function quote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!signer || pending) return;
    void run(async () => {
      if (await readPending(walletScope)) throw new Error("Wait for the previous transfer to resolve.");
      const prepared = await prepareTransfer(signer, recipient.trim(), amount);
      setReview(prepared);
      setScreen("review");
    }, "Couldn’t prepare a transfer. Check the network and try again.");
  }

  function send() {
    if (!review || !signer || signer.address !== review.owner || pending) return;
    void run(async () => {
      const signed = await signTransfer(review);
      const record = { signature: signed.signature, genesis: review.genesis, lastValidBlockHeight: review.lastValidBlockHeight };
      if (!await reserveTransfer(walletScope, record)) throw new Error("Another transfer is still pending.");
      setPending(record);
      setReview(null);
      setScreen("overview");
      setRecipient("");
      setAmount("");
      try {
        await broadcastTransfer(signed.wire, record.signature);
        setFeedback("Transfer submitted.");
      } catch {
        setFeedback("Waiting for the network to report this transfer.");
      }
      refresh((value) => value + 1);
    }, "Couldn’t sign the transfer. Review it again.");
  }

  const explorer = signer && explorerLink("address", signer.address);
  const balance = snapshot?.balance;
  const faucet = signer && !localWallet ? "https://faucet.solana.com/?" + new URLSearchParams({ walletAddress: signer.address, cluster: "devnet" }) : null;
  return <dialog ref={dialog} className="wallet-dialog" aria-labelledby="wallet-heading" onClose={close}
    onCancel={(event) => { if (action.current) event.preventDefault(); }}>
    <div className="wallet-panel">
      <header className="wallet-head">
        {screen !== "overview" && <button className="icon-button" type="button" aria-label="Back" disabled={busy} onClick={() => open(screen === "review" ? "send" : "overview")}><ArrowLeft size={20}/></button>}
        <h2 id="wallet-heading">{headings[screen]}</h2>
        <span className="wallet-network">{walletNetwork}</span>
        <button type="button" className="icon-button" aria-label="Close wallet" disabled={busy} onClick={() => dialog.current?.close()}><X size={20}/></button>
      </header>
      {error && <p className="wallet-alert" role="alert">{error}</p>}
      {feedback && <p className="wallet-status fine" role="status">{feedback}</p>}
      {loading ? <LoadingMark label="Opening wallet" compact/> : storageFailed ? <p className="wallet-alert" role="alert">Wallet storage is unavailable in this browser.</p>
        : !signer ? <section className="wallet-create">
          <span className="wallet-symbol"><Wallet size={22}/></span>
          <h3>Create a test wallet</h3>
          <p className="muted">Send and receive test SOL inside Odds. Access lives in this browser and clears with site data.</p>
          <button type="button" className="primary-button" disabled={busy} onClick={makeWallet}>{busy ? "Creating…" : "Create test wallet"}</button>
        </section>
        : screen === "overview" ? <>
          <section className="wallet-balance">
            <div className="wallet-balance-label"><span>Test SOL balance</span>
              <button className="icon-button" type="button" aria-label="Refresh wallet" onClick={() => refresh((value) => value + 1)}><RefreshCw size={17}/></button>
            </div>
            <strong>{typeof balance === "bigint" ? formatSol(balance) : "—"} <span>SOL</span></strong>
            {rpcFailed && <p className="fine">Solana is unreachable. Refresh to try again.</p>}
            {!rpcFailed && snapshot && balance === null && <p className="fine">Balance currently unavailable.</p>}
            <button type="button" className="wallet-address-line" onClick={() => copy(signer.address, "Address")} title={signer.address}>{shortAddress(signer.address)}<Copy size={14}/></button>
          </section>
          <button type="button" className="primary-button wallet-faucet-action" disabled={busy || (!localWallet && faucetStatus.loading)}
            onClick={() => { open("receive"); if (sponsored || localWallet) requestTestSol(signer.address); }}>
            <Plus size={17} aria-hidden="true"/> Get test SOL
          </button>
          <div className="wallet-actions">
            <button type="button" onClick={() => open("receive")}><ArrowDownLeft size={18}/> Receive</button>
            <button type="button" disabled={Boolean(pending)} onClick={() => open("send")}><ArrowUpRight size={18}/> Send</button>
          </div>
          {pending && <p className="wallet-status fine" role="status">Transfer awaiting confirmation · {shortAddress(pending.signature)}</p>}
          <section className="wallet-activity">
            <h3>Activity</h3>
            {snapshot?.activity?.length ? <ul>{snapshot.activity.map((entry) => {
              const description = entry.err ? "Failed transaction" : entry.confirmationStatus === "finalized" ? "Finalized" : "Confirmed";
              const link = explorerLink("tx", entry.signature);
              const label = <><span><strong>{description}</strong><small>{entry.blockTime ? clock(Number(entry.blockTime) * 1000) : shortAddress(entry.signature)}</small></span>
                {link ? <ExternalLink size={14}/> : <Copy size={14}/>}</>;
              return <li key={entry.signature}>{link ? <a href={link} target="_blank" rel="noreferrer">{label}</a>
                : <button type="button" title={entry.signature} onClick={() => copy(entry.signature, "Signature")}>{label}</button>}</li>;
            })}</ul> : <p className="fine">{snapshot?.activity ? "No transactions yet." : "Activity unavailable."}</p>}
          </section>
        </> : screen === "receive" ? <section className="wallet-receive">
          <p className="muted">Use this address on {walletNetwork} for test SOL.</p>
          <code>{signer.address}</code>
          <div className="wallet-actions">
            <button type="button" onClick={() => copy(signer.address, "Address")}><Copy size={17}/> Copy address</button>
            {explorer && <a href={explorer} target="_blank" rel="noreferrer">Explorer <ExternalLink size={15}/></a>}
          </div>
          <div className="wallet-funding">
            <div className="wallet-funding-balance">
              <span className="fine">Test SOL balance</span>
              <strong>{typeof balance === "bigint" ? `${formatSol(balance)} SOL` : "—"}</strong>
            </div>
            {sponsored || localWallet ? <button className="primary-button" type="button" disabled={busy}
              onClick={() => requestTestSol(signer.address)}>{busy ? "Requesting…" : sponsored ? "Request 0.01 test SOL" : "Request 1 test SOL"}</button>
              : !faucetStatus.loading && faucet && <a className="primary-button" href={faucet} target="_blank" rel="noreferrer"
                onClick={() => startFunding(true)}>Open Solana faucet <ExternalLink size={15}/></a>}
            {funding?.received != null ? <p className="wallet-funded fine" role="status">{formatSol(funding.received)} test SOL received.</p>
              : <p className="fine" role="status">{rpcFailed || (snapshot && balance === null) ? "The balance is temporarily unavailable. Check again shortly."
                : funding ? funding.handoff ? "Complete the request in the faucet tab. Odds checks your balance when you return." : "Checking for confirmation…"
                  : sponsored ? "One starter grant per wallet."
                    : localWallet ? "Get test SOL from the local validator."
                      : faucetStatus.loading ? "Checking the faucet…" : "The faucet opens in a new tab with your Devnet address filled in."}</p>}
            <div className="wallet-funding-links">
              <button className="text-button" type="button" onClick={() => refresh((value) => value + 1)}>Check balance</button>
              {initialScreen === "receive" && <button className="text-button" type="button" disabled={busy}
                onClick={() => dialog.current?.close()}>Back to position</button>}
            </div>
          </div>
        </section> : screen === "send" ? <form onSubmit={quote} className="wallet-send">
          <label className="compose-label"><span>Recipient address</span><input name="recipient" required autoComplete="off" spellCheck={false} value={recipient}
            onChange={(event) => setRecipient(event.target.value)} placeholder="Solana address" maxLength={60}/></label>
          <label className="compose-label"><span>Amount (test SOL)</span><input name="amount" required inputMode="decimal" autoComplete="off" value={amount}
            onChange={(event) => setAmount(event.target.value)} placeholder="0.01" maxLength={21}/></label>
          <button className="primary-button" type="submit" disabled={busy || Boolean(pending)}>{busy ? "Checking network…" : "Review transfer"}<ChevronRight size={16}/></button>
        </form> : review && <section className="wallet-review">
          <dl>
            <div><dt>To</dt><dd><code>{review.recipient}</code></dd></div>
            <div><dt>Network</dt><dd>{review.network}</dd></div>
            <div><dt>Amount</dt><dd>{formatSol(review.amount)} SOL</dd></div>
            <div><dt>Estimated network fee</dt><dd>{formatSol(review.fee)} SOL</dd></div>
            <div className="wallet-total"><dt>Total</dt><dd>{formatSol(review.amount + review.fee)} SOL</dd></div>
          </dl>
          <button className="primary-button" type="button" onClick={send} disabled={busy || Boolean(pending)}>{busy ? "Submitting…" : "Sign and send"}</button>
        </section>}
    </div>
  </dialog>;
}
