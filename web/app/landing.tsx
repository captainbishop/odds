import { ArrowDownRight, ArrowRight, ArrowUpRight, BookOpen, ChartNoAxesCombined, Copy, GitBranch, NotebookPen, Radio, ShieldCheck, Zap } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import "./landing.css";

const desk = "/?view=home";
const accounts = "/?view=accounts";
const proof = "https://explorer.solana.com/tx/HNL2DxD2E8gMjRDnK98aNnXLeiHEamhmxng1dqGK4cvZDNAQRAFKuFxMvtmbASuWcYCbnnku1XbRQEQ8mXg3q6Z?cluster=devnet";

const tools = [
  { Icon: BookOpen, title: "Follow the story", description: "Read reporting across politics, sports, crypto, entertainment and more. Follow publishers, post forecasts and tag @Odds in a thread.", href: desk, link: "Open the feed" },
  { Icon: Zap, title: "See what’s moving", description: "Browse Kalshi and Polymarket. Catch new listings, volume rushes and selected wallet fills, then check the rules, chart and depth.", href: "/?view=markets", link: "Explore markets" },
  { Icon: Radio, title: "Ask Odds Agent", description: "Ask which contract a headline affects, what changes the thesis, or how to prepare a trade. Tag @Odds in a thread or chat privately.", href: "/?view=agent", link: "Open Agent" },
  { Icon: ShieldCheck, title: "Trade with funded protection", description: "Go long or short with test SOL. See where the reserve starts covering losses, set TP/SL and optionally authorize an exit if new evidence breaks your thesis.", href: "/?view=markets", link: "Explore protected positions" },
  { Icon: GitBranch, title: "Trade a window", description: "When compatible deadline markets have enough depth, trade the interval between them. Watch your entry price and review the conditions before signing.", href: "/?view=agent", link: "Explore window trades" },
  { Icon: Copy, title: "Copy a verified fill", description: "Share a signed Odds fill. The next trader sets a budget and price limit, checks the live book and signs their own position.", href: "/?view=agent", link: "Open copy tools" },
] as const;

function Brand() {
  return <Link href="/" className="landing-brand" aria-label="Odds landing page">
    <Image src="/odds-mark.svg" width={32} height={32} alt=""/><span>Odds</span>
  </Link>;
}

export function Landing() {
  return <div className="landing">
    <a className="skip-link" href="#landing-main">Skip to content</a>
    <header className="landing-header"><div className="landing-wrap landing-nav">
      <Brand/>
      <nav aria-label="Landing navigation">
        <a href="#how-odds-works">How it works</a>
        <Link href="/?view=markets">Markets</Link>
        <Link href="/?view=agent">Agent</Link>
      </nav>
      <Link className="landing-signin" href={accounts}>Sign in <ArrowUpRight size={16} aria-hidden="true"/></Link>
    </div></header>

    <main id="landing-main" className="landing-wrap">
      <section className="landing-hero" aria-labelledby="landing-title">
        <div className="landing-lead">
          <h1 id="landing-title">Trade what the<br className="landing-desktop"/> news changes<span>.</span></h1>
          <p>See what’s happening, find the prediction market it moves, and trade with Odds Agent at your side.</p>
          <div className="landing-actions">
            <Link className="landing-primary" href={desk}>Browse Odds <ArrowRight size={19} aria-hidden="true"/></Link>
            <Link className="landing-secondary" href={accounts}>Sign in</Link>
          </div>
        </div>

        <figure className="landing-receipt" aria-labelledby="trade-proof">
          <figcaption>
            <span><ChartNoAxesCombined size={19} aria-hidden="true"/> Verified copy trade</span>
            <small>Solana Devnet</small>
          </figcaption>
          <div className="landing-receipt-main">
            <p id="trade-proof">Long · Bitcoin price market</p>
            <strong>57<span>¢</span></strong>
            <span className="landing-receipt-caption">Entry from the live Kalshi book</span>
          </div>
          <dl>
            <div><dt>Copy size</dt><dd>15 contracts</dd></div>
            <div><dt>Margin + close fee</dt><dd>0.00004775 test SOL</dd></div>
          </dl>
          <a href={proof} target="_blank" rel="noreferrer">View signed transaction <ArrowUpRight size={16} aria-hidden="true"/></a>
        </figure>
      </section>

      <section className="landing-utilities" id="how-odds-works" aria-labelledby="landing-tools">
        <header>
          <h2 id="landing-tools">From the headline<br/> to the trade.</h2>
          <ArrowDownRight size={38} strokeWidth={1.45} aria-hidden="true"/>
        </header>
        <div className="landing-tool-grid">
          {tools.map(({ Icon, title, description, href, link }) => <article className="landing-tool" key={title}>
            <Icon size={23} strokeWidth={1.8} aria-hidden="true"/>
            <h3>{title}</h3>
            <p>{description}</p>
            <Link href={href}>{link} <ArrowUpRight size={14} aria-hidden="true"/></Link>
          </article>)}
        </div>
      </section>

      <section className="landing-venues" aria-labelledby="landing-venues-title">
        <div>
          <h2 id="landing-venues-title">Bring your venue accounts.</h2>
          <p>Connect Kalshi or Polymarket to use your existing account. See positions, open orders, activity and receipts with P&amp;L in Portfolio.</p>
          <Link className="landing-primary" href={accounts}>Connected accounts <ArrowRight size={18} aria-hidden="true"/></Link>
        </div>
        <div className="landing-venue-list">
          <Link href={accounts}><Image src="/venues/kalshi.png" width={28} height={28} alt=""/> Kalshi <ArrowUpRight size={18} aria-hidden="true"/></Link>
          <Link href={accounts}><Image src="/venues/polymarket.svg" width={28} height={28} alt=""/> Polymarket <ArrowUpRight size={18} aria-hidden="true"/></Link>
          <Link href="/?view=portfolio"><NotebookPen size={27} strokeWidth={1.7} aria-hidden="true"/> Portfolio <ArrowUpRight size={18} aria-hidden="true"/></Link>
        </div>
      </section>
    </main>
    <footer className="landing-wrap landing-footer"><Brand/><Link href={desk}>Open the desk <ArrowRight size={16} aria-hidden="true"/></Link></footer>
  </div>;
}
