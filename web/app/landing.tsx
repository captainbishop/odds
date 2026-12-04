import { ArrowRight, ArrowUpRight, ChartNoAxesCombined, Copy, GitBranch, NotebookPen, Radio, ShieldCheck, Wallet, Zap } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { AccountState } from "../lib/account-model";
import { LandingLogin } from "./landing-login";
import { LandingMarkets } from "./landing-markets";
import "./landing.css";

const home = "/?view=home";
const markets = "/?view=markets";
const agent = "/?view=agent";
const accounts = "/?view=accounts";
const portfolio = "/?view=portfolio";
const proof = "https://explorer.solana.com/tx/HNL2DxD2E8gMjRDnK98aNnXLeiHEamhmxng1dqGK4cvZDNAQRAFKuFxMvtmbASuWcYCbnnku1XbRQEQ8mXg3q6Z?cluster=devnet";

const tools = [
  { Icon: NotebookPen, title: "Follow the story", description: "Read the news, follow publishers and traders, and discuss or post a forecast in your feed.", href: home, link: "Open the feed" },
  { Icon: Zap, title: "Spot the move", description: "See volume spikes, new markets and trades from ranked wallets. Check the price, order book and settlement rules in Odds.", href: markets, link: "Open markets" },
  { Icon: Radio, title: "Ask Odds Agent", description: "Tag @Odds on a post or chat privately. Ask which market a story affects, what could change your thesis or how to prepare an order.", href: agent, link: "Ask Odds" },
  { Icon: ShieldCheck, title: "Trade a protected perp", description: "Go long or short with test SOL. Review funded protection, set take-profit or stop-loss, and choose whether Odds may close if new evidence breaks your thesis.", href: markets, link: "Find a market" },
  { Icon: GitBranch, title: "Trade the time window", description: "When two compatible markets have enough depth, take a position on what happens between their deadlines.", href: agent, link: "Find a window" },
  { Icon: Copy, title: "Copy a verified fill", description: "Open a shared Odds fill, set your own budget and price limit, and review a fresh quote before you sign.", href: agent, link: "Open copy tools" },
] as const;

function Brand() {
  return <Link href="/" className="landing-brand" aria-label="Odds home">
    <Image src="/odds-mark.svg" width={30} height={30} alt=""/>
    <span>Odds</span>
  </Link>;
}

function TradeReceipt() {
  return <figure className="landing-receipt">
    <figcaption>
      <span><ChartNoAxesCombined size={19} aria-hidden="true"/> Verified copy trade</span>
      <small>Solana Devnet</small>
    </figcaption>
    <div className="landing-receipt-main">
      <div><p>Long · Bitcoin price market</p><span>Entry from the Kalshi order book</span></div>
      <strong>57<small>¢</small></strong>
    </div>
    <dl>
      <div><dt>Margin and close fee</dt><dd>0.00004775 test SOL</dd></div>
      <div><dt>Copy size</dt><dd>15 units</dd></div>
    </dl>
    <a href={proof} target="_blank" rel="noreferrer">View signed transaction <ArrowUpRight size={17} aria-hidden="true"/></a>
  </figure>;
}

export function Landing({ account, initialAuthOpen, privyAppId }: { account: AccountState; initialAuthOpen: boolean; privyAppId?: string }) {
  return <div className="landing">
    <a className="skip-link" href="#landing-main">Skip to content</a>
    <header className="landing-header">
      <div className="landing-wrap landing-nav">
        <Brand/>
        <nav aria-label="Primary">
          <a href="#landing-main" aria-current="page">Markets</a>
          <Link href={home}>Feed</Link>
          <Link href={agent}>Odds Agent</Link>
        </nav>
        <LandingLogin initial={account} initialOpen={initialAuthOpen} privyAppId={privyAppId}/>
      </div>
    </header>
    <div className="landing-sky">
      <div className="landing-starfield" aria-hidden="true">
        <i/><i/><i/><i/><i/><i/><i/>
      </div>
      <main id="landing-main" className="landing-wrap">
        <LandingMarkets/>
      </main>
    </div>

    <div className="landing-wrap">
      <section className="landing-utilities" id="how-odds-works" aria-labelledby="landing-tools">
        <header><h2 id="landing-tools">From headline to trade.</h2></header>
        <div className="landing-tool-grid">
          {tools.map(({ Icon, title, description, href, link }) => <article className="landing-tool" key={title}>
            <span className="landing-tool-icon"><Icon size={21} strokeWidth={1.75} aria-hidden="true"/></span>
            <h3>{title}</h3>
            <p>{description}</p>
            <Link href={href}>{link} <ArrowRight size={15} aria-hidden="true"/></Link>
          </article>)}
        </div>
      </section>

      <section className="landing-venues" aria-labelledby="landing-venues-title">
        <div>
          <h2 id="landing-venues-title">Your accounts, together.</h2>
          <p>Connect Kalshi or Polymarket to place orders in Odds and see your positions and activity in Portfolio.</p>
          <div className="landing-connections" aria-label="Account options">
            <Link href={accounts}><Image src="/venues/kalshi.png" width={22} height={22} alt=""/> Kalshi</Link>
            <Link href={accounts}><Image src="/venues/polymarket.svg" width={22} height={22} alt=""/> Polymarket</Link>
            <Link href={portfolio}><Wallet size={20} strokeWidth={1.8} aria-hidden="true"/> Portfolio</Link>
          </div>
        </div>
        <TradeReceipt/>
      </section>
    </div>

    <footer className="landing-wrap landing-footer">
      <Brand/>
      <Link href={home}>Open Odds <ArrowRight size={16} aria-hidden="true"/></Link>
    </footer>
  </div>;
}
