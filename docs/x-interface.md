# X interface in Odds

## Timeline and discovery

Home has For you and Following. Open a headline to read and reply inside Odds. The reader shows full text from NASA’s official news feed and links to the publisher when only an excerpt is supplied. The discovery rail surfaces measured market activity and opens the exact contract. Explore keeps primary topics in one row and the rest under **More**. Use **Entertainment** to find stories from BBC Entertainment & Arts, Variety, and Deadline.

## Accounts and conversation

Publisher profiles show source posts and a follow control. Your profile shows posts and followed publishers. A headline can be liked, bookmarked or discussed in Odds. The composer supports a post, a probability forecast and a self-reported bet. Search by title, ticker or venue to attach a market inside the composer. Forecasts and bets retain the contract, tracked outcome and version of the rules. Posts, profiles and interactions are stored in the current browser.

## Markets

Browse events from both venues in a card grid. Use **More** for additional market categories. Search the loaded titles, outcomes or tickers, and use **Load more markets** for more results. Grouped cards show up to two outcomes by 24-hour volume with an option to expand. Choose **Long** or **Short** to open trading with that side selected. Bookmark a contract to find it under **Watching**.

## Market and agent

Trading brings together the outcome-price chart, reference depth ladder and order ticket. On smaller screens **Order ticket** jumps to the trade controls. The ticket shows an entry estimate, trader margin and the required protection deposit.

Reply to a headline with `@Odds is there a market for this?` to look for open contracts. Odds checks Polymarket search and Kalshi’s series index. It reports unavailable sources and links the contracts it finds. In private chat, a follow-up like “but is there?” can continue a recent lookup. Choose **Use in chat** on a result to attach that contract to your next question.

Reply `@Odds what’s your take?` under a story for a conditional take based on the publisher’s headline and excerpt. The reply links to the original. Ask whether there’s a market to search the venues.

For an attached market, Odds can report price history, quote the venue rules and check exposure against fresh order-book depth. `@Odds open a short for 100 contracts` prepares a private draft with the requested direction and size. Choose the account in the ticket and review the order before submitting it.

## Protected positions on Localnet

**Odds → Review order** in the Devnet preview shows estimated test SOL terms. A preview built with `NEXT_PUBLIC_ODDS_LOCALNET_PREVIEW_URL` can also carry the market, side and size to a loopback Localnet instance. Choose the venue in the ticket to use a connected account.

On Localnet, **Review order** shows the quoted entry, deposits, fees and term. **Sign and open position** submits the approved test transaction after the maker, protection provider and price signer have signed the same terms. Track it below the ticket or in **Portfolio → Positions**. With the settlement worker running, Odds searches for a fresh two-sided mark near maturity and submits the close without another wallet prompt. **Closed** shows the settlement mark and protection paid from the verified vault receipt.

Use **Set TP/SL** on an open position to set take profit, stop loss, or both in cents. Sign once to save the levels, and use **Edit TP/SL** to change or cancel them. With the worker running, the next fresh verified mark that reaches a level before maturity closes the full position. The closed receipt shows the trigger, the actual closing mark and protection paid.

In the opening review, **Let Odds close if my thesis changes** is optional. Review the saved thesis and the quoted rent, then sign the opening order to grant permission for that exact position. Before maturity, Odds can close at a fresh venue mark when a cited report contradicts the thesis. **Sign to revoke** ends the permission while the position is open. A confirmed thesis exit records the mark, payout and evidence digest.

Use **Watch thesis** on an open Odds position and write the condition your trade depends on. The Localnet thesis worker checks new reporting after you save. An alert shows the publisher passage, the relevant venue rule and the reason for review. **Review exit** requests a current closing quote for you to sign. Use **Edit thesis** to change the condition or stop the watch.

Use **Close position** before maturity to review a fresh closing mark, payout, protection used and network fee. Sign to close the full position. **Funded protection** shows the first adverse price tick where the reserve pays. The position can reach a zero payout and has no price-triggered liquidation. If the 60-second settlement window expires without a close, select **Claim refund**, review the deposit and fee, then sign. **Closed** shows the confirmed result.

Open **Portfolio → Closed** or **Position history** on the market to see price P&L, any protection paid, the Odds close fee and the verified Solana network fees. **Wallet change incl. rent** includes SOL left in the vault and any approval or TP/SL accounts. Funds held as rent can make the wallet balance fall more than the trading loss.

Run the Odds Position program on the local validator at `127.0.0.1:8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` and `NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM` to the deployed program address before starting or building the web app. Set `ODDS_LOCAL_POSITION_SIGNERS_FILE` to a private JSON file containing the `maker`, `protector` and `oracle` keypair byte arrays. Use three distinct test accounts, fund the maker and protector on the validator, and keep the file outside the repository. The trader opens and funds their own test wallet in Odds.

## Scenario trades

Review a long on a Polymarket deadline contract. Odds looks for an earlier deadline in the same event with matching rules, cutoff conventions and sources. The suggestion appears when both books can quote your full size. **Keep current order** dismisses it. **Open window ticket** carries your size over for a fresh review. You can also attach a market in private chat and ask Odds to find a window trade.

The window combines the earlier NO and later YES shares. The reference price subtracts 1 from the sum of the two share prices. On Localnet, Odds locks test SOL from the trader and maker. The oracle submits both final Polymarket outcomes, and the Solana vault calculates and records the payout. Early closes use a fresh paired mark.

**Watch this entry** checks visible depth at the trader's limit for the full size and opens a fresh review when it matches. **Test my thesis** shows how a qualifying event date affects the payout. Traders can authorize a thesis exit for the exact window position. The original GTA VI Online entry watch also checks the official Take-Two feed.

## Wallet

Wallet opens from navigation and stays inside the desk. Tap **+** beside the balance to request starter SOL. The sponsor faucet sends 0.01 test SOL and hides the icon when the wallet’s grant is confirmed. The default Localnet setup requests funds from the validator. Devnet can use the official Solana faucet when the sponsor faucet is disabled. The test wallet is tied to the current browser and the selected network.

## Portfolio

Open **Portfolio** from the sidebar or your profile. Use the source filters to see one account at a time. **Track a public wallet** shows Polymarket holdings and activity for an address. **Connect Kalshi** authorizes read-only access to positions, recent fills and settlements.

In a story or post, **Ask Odds** adds `@Odds` to the reply field. Submit a question to get an answer in the thread. **Open a position** opens a draft for a related contract. Odds shows **Ask privately about my positions** when the venue and contract ID match a holding on the first page of a tracked account. The private answer checks price history and settlement rules for those positions and stays in memory for the current session.

For Kalshi sign-in, configure `ODDS_KALSHI_PUBLIC_ORIGIN` as the Odds HTTPS origin and `ODDS_KALSHI_SESSION_KEY` as a private 32-byte base64url key. The app serves the client metadata at `/api/portfolio/kalshi/client`. You can also configure registered `ODDS_KALSHI_CLIENT_ID` and `ODDS_KALSHI_CLIENT_SECRET` values. The current preview keeps connections in this browser and asks users to reconnect when authorization expires.

### Trading with a venue account

In a market or agent draft, choose **Polymarket** or **Kalshi** in the order ticket. Review the outcome, quantity, limit and venue balance, then confirm. The ticket shows the order ID and the quantity reported by the venue. Open orders can be canceled from the market or Portfolio. Check **Portfolio → Activity** for venue fills.

- **Polymarket**. Enter the account address shown in your Polymarket profile and approve with its Polygon browser wallet. The connection requires an existing CLOB credential and supports an externally controlled account, a Deposit Wallet with a verifiable owner, or a single-owner-approval Safe. Wallet connections end on reload. Orders use the account’s pUSD or shares.
- **Kalshi**. Import a dedicated Live or Demo key with `read` and `write::trade`. The browser holds the signing key. Removing it from Odds clears that copy. Revoke it in Kalshi to end its authority there. Demo orders require matching market terms in the demo environment. Sell orders reduce existing exposure immediately up to the available fill and cancel the remainder.

The trade journey was checked against venue response fixtures. Funded live-account execution still needs verification.

### Copy a verified Odds fill

Use **Share verified fill** on an open Odds position. Open the link in another browser or ask the Agent in your own words to follow the shared position. Qwen reads the margin budget and price tolerance you specify. Odds verifies the opening transaction, rules and vault, then sizes the copy against live venue depth. The source size and remaining term cap the copy. Review your entry, protection threshold and total wallet cost before signing.

The follower signs a separate Odds position with test SOL. Two-wallet signing was verified on Devnet using live Kalshi reference prices. [Copy transaction](https://explorer.solana.com/tx/3znXJuNY8XeR5YzQiGYinAWRvYd8xNuxrTPQ7Dd8nttxm9WXT3pZJRZ9csHvVocoWXBiYzmSsNPmuYJVrSsCy8H4?cluster=devnet)

## Remaining surfaces

Shared identities and conversations, reposts, public trader records, lists, push notifications, private messages, media attachments, and live coverage are planned surfaces. The hosted Devnet preview still needs a [position service](../web/README.md#public-devnet-preview-on-vercel).
