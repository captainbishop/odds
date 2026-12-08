# Odds interface walkthrough

## Timeline and discovery

The landing page lets visitors browse, rotates featured markets and refreshes their charts as venue data arrives. The headline ticker scrolls slowly upward on the landing page, Explore, and the market views. **Log in / Sign up** opens over the landing page and launches the desk after setup.

Odds uses X’s timeline and conversation layout to bring market discussion, news and trade receipts into the same feed. Home has **For you**, **Following**, **Traders**, and **News**. Tap **Home** again to refresh all of them at once. Background updates wait behind the new-posts pill. The feed and story reader show photos and play video when the publisher supplies a supported clip. Open a headline to read and reply inside Odds, or tap the publisher's avatar or name to visit its profile. When supported, the reader preserves publisher text, links and lists. When Odds has an excerpt, **Read full story** opens the source. Use **Entertainment** in Explore to find stories from BBC Entertainment & Arts, Variety, and Deadline.

Find accounts in the **Traders** card grid or search a handle from **Explore**. Start an Explore search with `@` to see only people. On mobile, open **Explore** from the account menu. **Agent** and **Wallet** sit at the right edge of the bottom bar. Tap the moon to cycle through System, Light and Dark.

Select the **Following** or **Followers** count on a trader’s profile to open that list. Switch between the two tabs and select an avatar or name to open the account. Public profiles show trader follows. Your own **Following** count and list also include your publisher subscriptions. **Posts** holds regular updates, **Replies** includes post and headline conversations, **Theses** holds public forecasts, and **Bets** holds shared fills and self-reported bets.

Open **Notifications** from the bell to clear the unread badge. The avatar on a notification opens the trader’s profile. The text opens the related post or reply, or the profile after a follow. On mobile, tap the Home avatar to open the account menu and tap your avatar inside it to visit your profile.

## Accounts and conversation

Trader and publisher profiles show posts and a follow control. You can like, bookmark and discuss headlines and trader posts. Select a post to browse its replies. Each reply opens its own conversation, and you can continue your own post by replying to it. Use a post’s options menu to delete your own post or reply. Other traders’ replies stay in the conversation. The composer supports a post, a probability forecast and a **Bet** mode that opens a trade ticket. Search by title, ticker or venue to attach a market. Forecasts retain the contract, tracked outcome and version of the rules. A confirmed Odds position can be shared from its receipt. Signed-in posts, replies and Odds answers appear in the public feed. **For you** orders headlines and trader posts by publish time. The feed removes entries that disappear from its sources and queues newer items behind the new-posts pill.

## Markets

Browse open events from Kalshi and Polymarket in a card grid. Scroll to load more, including Kalshi’s publicly listed combinations. Fresh volume rushes and markets with high reported activity relative to other tracked markets on the same venue appear first. **For you** gives a qualifying new listing its own Odds Agent brief with observed activity and a check to make before trading. Use **More** for additional market categories. Search by title, outcome or ticker. Grouped cards show up to two outcomes by 24-hour volume with an option to expand. Choose **Long** or **Short** to open trading with that side selected. Bookmark a contract to find it under **Watching**.

### Embed a market chart

Open a Kalshi or Polymarket market in Odds. Select **Embed chart** below the trade view, then **Copy embed code**. Add the iframe to a site that accepts embeds. Readers can inspect outcome prices, change the chart range and open the exact market in Odds to trade.

## Market and agent

Trading shows separate outcome histories when the venue supplies them, with the chart above the outcome choices. Related headlines scroll alongside the trade view. On smaller screens **Trade** jumps to the order ticket. Enter a margin budget in test SOL for an Odds position. Kalshi takes USD and Polymarket takes pUSD.

Market orders and limits reviewed against live depth offer a 1×–3× isolated leverage slider. The multiplier uses the position’s adverse price exposure before fees. At 1× the trader covers the full price exposure. At 2× or 3× the Solana vault holds a reserve for the rest. Resting limits and copy orders use 2×.

Reply to a headline with `@Odds is there a market for this?` to look for open contracts. Odds checks Polymarket search and Kalshi’s series index. It reports unavailable sources and links the contracts it finds. In a public thread, Odds reads your recent questions in that conversation. Ask it to prepare an order to review the terms before signing. If you mean publishing a market for other traders, Odds can open the community market setup. In private chat, choose **Use in chat** on a result to attach that contract to your next question.

Reply `@Odds what’s your take?` under a story for a conditional take based on the publisher’s headline and excerpt. The reply links to the original. Ask whether there’s a market to search the venues.

In private chat, ask Odds to draft a short with a test SOL margin budget and leverage. Attach a market or select the intended outcome if Odds finds several matches. The Agent uses your current request and recent conversation to understand the direction and size. **Review order** retrieves a Devnet quote against fresh depth. **Open ticket for thesis protection** carries your side, sizing and leverage into the full ticket, where you can add a thesis exit. If you request an advanced order in chat, **Open trade ticket** takes you there with the draft. The ticket’s **Ask Odds** opens a private conversation with the current order context. [Agent technical flow](architecture.md#from-a-headline-to-an-order)

## Agent-protected positions

**Market** uses a fresh quote. When the resting limit worker is enabled, **Limit** escrows test SOL under a signed price bound, order size and expiry. The order can fill once the book covers the entire size within the limit. A resting order can be canceled before filling.

**Review order** shows the quoted entry, size, deposits, fees, settlement rule and liquidation price. Live price updates leave the reviewed quote visible. When it expires, **Refresh quote** checks current prices before you can sign. For a margin-budget order, the quote service can reduce the size to stay within your budget. **Confirm open** asks your wallet to sign the displayed quote. Track the position below the ticket or in **Portfolio → Positions**. Each Odds position shows its own close controls, size, leverage, quote time and vault reference. Event positions settle at the venue’s finalized result if they are still open. **Closed** shows the verified close reason, closing mark and protection paid.

Use **Set TP/SL** on an open position to set take profit, stop loss, or both in cents. Sign once to save the levels, and use **Edit TP/SL** to change or cancel them. The worker checks fresh marks while the position is open. The closed receipt shows the trigger, actual closing mark and protection paid.

In the market or window ticket’s opening review, enable **Let Odds close if my thesis changes**, enter your thesis and select **Review exit rule**. If Odds needs a detail, add it to your instruction. If it offers two interpretations, choose the trigger you mean. The same dialog shows the exact rule and a fresh quote, including the approval’s rent. If the quote expires, review the latest price before confirming. Signing the opening grants permission for that exact position. Odds needs fresh qualifying reporting and a fresh venue mark to close. **Sign to revoke** ends the permission while the position is open. A confirmed thesis exit records the mark, payout and evidence digest. The receipt links to the saved report that matches the digest.

Use **Watch thesis** on an open Odds position and write the condition your trade depends on. The thesis worker checks new reporting after you save. An alert shows the publisher passage, the relevant venue rule and the reason for review. A related report may appear with the confirmation that is still needed. **Review exit** requests a closing quote you can sign. Use **Edit thesis** to change the alert condition or stop the watch. [Watch and exit requirements](architecture.md#watches-and-exits)

Use **Close position** to review a fresh mark, payout, reserve used and network fee, then sign to close the full position. **Funded protection** shows how the reserve moves the liquidation price for a leveraged position. Liquidation can occur if its marked equity falls below maintenance even with the reserve. A previously signed timed position can use **Claim refund** if its own settlement window expires.

Open **Portfolio → Closed** or **Position history** on the market to see price P&L, any protection paid, the Odds close fee and the verified Solana network fees. **Wallet change incl. rent** includes SOL left in the vault and any approval or TP/SL accounts. Funds held as rent can make the wallet balance fall more than the trading loss.

### Protected positions on Localnet

Run the Odds Position program on the local validator at `127.0.0.1:8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` and `NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM` to the deployed program address before starting or building the web app. Set `ODDS_LOCAL_POSITION_SIGNERS_FILE` to a private JSON file containing the `maker`, `protector` and `oracle` keypair byte arrays. Fund all three test accounts on the validator and keep the file outside the repository. Fund the trader wallet separately.

## Scenario trades

Review a long on a Polymarket deadline contract. Odds looks for an earlier deadline in the same event with matching rules, cutoff conventions and sources. The suggestion appears when both books can quote your full size. **Keep current order** dismisses it. **Open window ticket** carries your size over for a fresh review. You can also attach a market in private chat and ask Odds to find a window trade.

The window combines the earlier NO and later YES shares. The reference price subtracts 1 from the sum of the two share prices. A funded order locks test SOL from the trader and maker. The oracle submits both final Polymarket outcomes, and the Solana vault calculates and records the payout. Early closes use a fresh paired mark.

**Watch this entry** checks visible depth at the trader's limit for the full size and offers a fresh review when it matches. **Test my thesis** shows how a qualifying event date affects the payout. Traders can authorize a thesis exit for the exact window position.

## Wallet

Wallet opens inside the desk. Email and Google sign-in set up a Privy Solana wallet and reuse it on later sign-ins. If wallet setup fails, you can finish creating your profile and retry from **Wallet**. Solflare and other compatible Solana wallets can sign in and sign trades on the same account. Tap **+** beside the balance to request 0.05 test SOL on Devnet for an address that has yet to claim. The icon disappears once the grant is confirmed. The browser-held demo wallet remains available for Localnet and existing demo positions.

## Portfolio

Connect a venue from **Accounts**. **Track a public wallet** shows Polymarket holdings and activity for an address. When configured, **Sign in to Kalshi** authorizes read-only access to positions, recent fills and settlements. Open **Portfolio** from the sidebar or your profile and use the source filters to see one account at a time.

In a story or post, **Ask Odds** adds `@Odds` to the reply field. Submit a question to get an answer in the thread. **Open a position** opens a draft for a related contract. Odds shows **Ask privately about my positions** when the venue and contract ID match a holding on the first page of a tracked account. The private answer checks price history and settlement rules for those positions. Private chats are saved in the current browser under your Odds profile.

For Kalshi sign-in, configure `ODDS_KALSHI_PUBLIC_ORIGIN` as the Odds HTTPS origin and `ODDS_KALSHI_SESSION_KEY` as a private 32-byte base64url key. The app serves the client metadata at `/api/portfolio/kalshi/client`. You can also configure registered `ODDS_KALSHI_CLIENT_ID` and `ODDS_KALSHI_CLIENT_SECRET` values. The current preview keeps connections in this browser and asks users to reconnect when authorization expires.

### Trading with a venue account

In the order ticket, choose **Polymarket** or **Kalshi**. Review the outcome, quantity, limit and venue balance, then confirm. The ticket shows the order ID and the quantity reported by the venue. Open orders can be canceled from the market or Portfolio. Check **Portfolio → Activity** for venue fills.

- **Polymarket**. Enter the account address shown in your Polymarket profile and approve with its Polygon browser wallet. The connection requires an existing CLOB credential and supports an externally controlled account, a Deposit Wallet with a verifiable owner, or a single-owner-approval Safe. Wallet connections end on reload. Orders use the account’s pUSD or shares.
- **Kalshi**. Import a dedicated Live or Demo key with `read` and `write::trade`. The browser holds the signing key. Removing it from Odds clears that copy. Revoke it in Kalshi to end its authority there. Demo orders require matching market terms in the demo environment. Sell orders reduce existing exposure immediately up to the available fill and cancel the remainder.

The trade journey was checked against venue response fixtures. Funded live-account execution still needs verification.

### Copy a verified Odds fill

Use **Share verified fill** on an open Odds position. Open the link in another browser or ask the Agent in your own words to follow the shared position. Qwen reads the margin budget and price tolerance you specify. Odds verifies the opening transaction, rules and vault, then sizes the copy against live venue depth up to the source size. A copy of a timed position also inherits its time bound. Review your entry, liquidation price and total wallet cost before signing.

Use **Post trade** to share the fill in the timeline with an optional caption. It keeps the receipt attached when you edit the caption. Other readers can open the conversation or use **Copy trade** to check the original fill and review their own order. Like and reply counts update on trader posts and publisher headlines.

The follower signs a separate Odds position with test SOL. Two-wallet signing was verified on Devnet using live Kalshi reference prices. [Copy transaction](https://explorer.solana.com/tx/3znXJuNY8XeR5YzQiGYinAWRvYd8xNuxrTPQ7Dd8nttxm9WXT3pZJRZ9csHvVocoWXBiYzmSsNPmuYJVrSsCy8H4?cluster=devnet)

## Remaining surfaces

Reposts, custom feed lists, push notifications and private messages are planned.
