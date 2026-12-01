# Web

Odds reads public prediction market data from Kalshi and Polymarket. The timeline links to publishers across world news, politics, sports, economics, business, culture, science and crypto. Follow publishers and bookmark stories in this browser.

## Run locally

Use Node.js 22.18 or newer.

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). The feed polls public sources about every 45 seconds. Market screens refresh independently. Unavailable providers, missing history and stale order books have visible states.

The market screen shows price history, reference depth, outcome rules and the venue's named resolution sources when available. Its exposure review walks the visible reference book for the selected size and models a jump to the adverse price boundary before fees and funding. It is read-only and has no wallet, order submission or funded protection.

```sh
npm test
npm run build
```
