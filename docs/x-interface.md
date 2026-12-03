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

For an attached market, Odds can report price history, quote the venue rules and check exposure against fresh order-book depth. `@Odds open a short for 100 contracts` prepares a private preview with the requested direction and size. Public execution and shared fills are pending.

## Protected positions on Localnet

**Review order** in the Devnet preview shows estimated test SOL terms and links to the venue for live bets. A preview built with `NEXT_PUBLIC_ODDS_LOCALNET_PREVIEW_URL` can also carry the market, side and size to a loopback Localnet instance.

On Localnet, **Review order** shows the quoted entry, deposits, fees and term. **Sign and open position** submits the approved test transaction after the maker, protection provider and price signer have signed the same terms. Track it below the ticket or in **Portfolio → Positions**. With the settlement worker running, Odds searches for a fresh two-sided mark near maturity and submits the close without another wallet prompt. **Closed** shows the settlement mark and protection paid from the verified vault receipt.

Use **Set TP/SL** on an open position to set take profit, stop loss, or both in cents. Sign once to save the levels, and use **Edit TP/SL** to change or cancel them. With the worker running, the next fresh verified mark that reaches a level before maturity closes the full position. The closed receipt shows the trigger, the actual closing mark and protection paid.

In the opening review, **Let Odds close if my thesis changes** is optional. Review the saved thesis and the quoted rent, then sign the opening order to grant permission for that exact position. Before maturity, Odds can close at a fresh venue mark when a cited report contradicts the thesis. **Sign to revoke** ends the permission while the position is open. A confirmed thesis exit records the mark, payout and evidence digest.

Use **Watch thesis** on an open Odds position and write the condition your trade depends on. The Localnet thesis worker checks new reporting after you save. An alert shows the publisher passage, the relevant venue rule and the reason for review. **Review exit** requests a current closing quote for you to sign. Use **Edit thesis** to change the condition or stop the watch.

Use **Close position** before maturity to review a fresh closing mark, payout, protection used and network fee. Sign to close the full position. **Funded protection** shows the first adverse price tick where the reserve pays. The position can reach a zero payout and has no price-triggered liquidation. If the 60-second settlement window expires without a close, select **Claim refund**, review the deposit and fee, then sign. **Closed** shows the confirmed result.

Run the Odds Position program on the local validator at `127.0.0.1:8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` and `NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM` to the deployed program address before starting or building the web app. Set `ODDS_LOCAL_POSITION_SIGNERS_FILE` to a private JSON file containing the `maker`, `protector` and `oracle` keypair byte arrays. Use three distinct test accounts, fund the maker and protector on the validator, and keep the file outside the repository. The trader opens and funds their own test wallet in Odds.

## Scenario trades

Review a long on the June GTA VI Online market to see the Odds Agent suggestion when the April–June window has fresh depth for your size. **Keep current order** dismisses the suggestion. **Open April–June ticket** carries your quantity to the window order for a fresh review.

Open **Trade a scenario** in Markets or tell Odds Agent “GTA VI Online launches in Q2 2027.” Odds verifies the March NO and June YES rules and pairs equal size at visible depth. The reference price subtracts 1 from the sum of the two share prices. The Localnet order locks test SOL from the trader and maker. Odds' oracle submits the two final Polymarket outcomes to the Solana vault, which calculates the payout and records both outcomes in the receipt. Early closes use a fresh paired mark.

**Watch this entry** checks official Take-Two releases for a qualifying date and checks visible depth at the trader's limit for the full size. Open the watched order to recheck the limit, review terms and sign. **Test my thesis** replays a public release or closed beta against the exact window. A trader can authorize Odds to close the position if a verified official announcement puts the release outside the window. The scenario uses a fixed release rule. Test orders settle in the Odds vault. The source books provide reference pricing.

## Wallet

Wallet opens from navigation and stays inside the desk. Tap **+** beside the balance to request starter SOL. The sponsor faucet sends 0.01 test SOL and hides the icon when the wallet’s grant is confirmed. The default Localnet setup requests funds from the validator. Devnet can use the official Solana faucet when the sponsor faucet is disabled. The test wallet is tied to the current browser and the selected network.

## Portfolio

Open **Portfolio** from the sidebar or your profile. Odds positions appear alongside any connected venue accounts. Track the wallet address shown in your Polymarket profile to see its positions and wallet activity. **Connect Kalshi** authorizes read-only access to positions, recent fills and settlements. Use the source filters to see one account at a time. Odds test positions use test SOL, Polymarket reports in USDC and Kalshi reports in USD.

In a story or post, **Ask Odds** adds `@Odds` to the reply field. Submit a question to get an answer in the thread. **Open a position** opens a draft for a related contract. Odds shows **Ask privately about my positions** when the venue and contract ID match a holding on the first page of a tracked account. The private answer checks price history and settlement rules for those positions and stays in memory for the current session.

For Kalshi sign-in, configure `ODDS_KALSHI_PUBLIC_ORIGIN` as the Odds HTTPS origin and `ODDS_KALSHI_SESSION_KEY` as a private 32-byte base64url key. The app serves the client metadata at `/api/portfolio/kalshi/client`. You can also configure registered `ODDS_KALSHI_CLIENT_ID` and `ODDS_KALSHI_CLIENT_SECRET` values. The current preview keeps connections in this browser and asks users to reconnect when authorization expires.

**Import Kalshi API key** also works with a dedicated Live or Demo key. Choose the file and enter its key ID. Odds uses the file in the browser to sign a read request and verifies that the key has `read`, with optional `write::trade`. The signing key stays in this browser and the account connection reads positions, fills and settlements. Removing the key from Odds clears the local copy. Revoke it in Kalshi to end its authority there.

**Connect Polymarket orders** verifies a Deposit Wallet signer’s read-only API key by retrieving wallet-wide open orders. A successful check gives a sample of the authenticated orders. The public holdings view uses the tracked wallet address. An owner-authorized Polymarket trading session and venue order submission are pending.

## Remaining surfaces

Shared identities and conversations, reposts, public trader records, lists, push notifications, private messages, media attachments, and live coverage are planned surfaces. Public Devnet position signing and venue order submission are pending.
