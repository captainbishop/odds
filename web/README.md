# Web

Odds reads public prediction market data from Kalshi and Polymarket. The timeline links to publishers across world news, politics, sports, economics, business, culture, science and crypto. Open a publisher profile from the feed, follow the publisher and open a story to reply. Use Post to write a take, forecast a market or share a self-reported bet. Forecast and bet attachments record their market, outcome and a hash of the venue rules at posting. Profiles, posts, likes, follows and bookmarks are stored on this device.

## Run locally

Use Node.js 22.18 or newer.

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). The feed polls public sources about every 45 seconds. Market screens refresh independently. Unavailable providers, missing history and stale order books have visible states.

Tag **@Odds** in a post or reply for a rules-based answer using the attached reference market or headline. Watch a market from its workspace to see it in the Agent tab. The tab checks available signals while the desk is open.

The market screen pairs the venue chart, order book and resolution rules with the trade preview. Pick **Long** to gain when the tracked outcome price rises or **Short** to gain when it falls. Enter contracts, move the scenario mark and enter proposed margin and a fee and funding reserve. The ticket shows the estimated reference entry and the collateral required to cover the adverse boundary. The gap shows how much additional funded protection would be needed. Wallet execution is pending.

```sh
npm test
npm run check:references
npm run build
```
