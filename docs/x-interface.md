# X interface in Odds

## Timeline and discovery

Home has For you and Following. Publisher posts link to the publisher’s profile and open a conversation. The discovery rail surfaces measured market activity and opens the exact contract. Explore searches the headlines and markets the app has loaded.

## Accounts and conversation

Publisher profiles show source posts and a follow control. Your profile shows posts and followed publishers. A headline can be liked, bookmarked, opened at its source or discussed in a thread. The composer supports a post, a probability forecast and a self-reported bet. Search by title, ticker or venue to attach a market inside the composer. Forecasts and bets retain the contract, tracked outcome and version of the rules. Posts, profiles and interactions are stored in the current browser.

## Markets

Browse events from both venues in a card grid. Search the loaded titles, outcomes or tickers, and use **Load more markets** for more results. Grouped cards show up to two outcomes by 24-hour volume with an option to expand. Open an outcome for its contract details or choose **Long** or **Short** for a private preview. Bookmark a contract to find it under **Watching**.

## Market and agent

The market detail shows the venue’s chart, reference order book and settlement rules. On desktop the position preview sits beside them. On smaller screens **Trade odds** takes you to the preview.

Reply to a headline with `@Odds is there a market for this?` to look for open contracts. Odds checks Polymarket search and Kalshi’s series index. It reports unavailable sources and links the contracts it finds. In private chat, a follow-up like “but is there?” can continue a recent lookup. Choose **Use in chat** on a result to attach that contract to your next question.

For an attached market, Odds can report price history, quote the venue rules and check exposure against fresh order-book depth. `@Odds open a short for 100 contracts` prepares a private preview with the requested direction and size. Public execution and shared fills are pending.

## Protected positions on Localnet

The Localnet ticket can open a position with test SOL. **Review Localnet position** shows the exact price, deposits, fees and maturity. **Sign and open position** submits the approved transaction after the maker, protection provider and price signer have signed the same terms. The receipt shows the vault and transaction signature after Odds verifies the deposited protection against the vault account.

Run the Odds Position program on the local validator at `127.0.0.1:8896`. Set `NEXT_PUBLIC_ODDS_WALLET_NETWORK=localnet` and `NEXT_PUBLIC_ODDS_LOCAL_POSITION_PROGRAM` to the deployed program address before starting or building the web app. Set `ODDS_LOCAL_POSITION_SIGNERS_FILE` to a private JSON file containing the `maker`, `protector` and `oracle` keypair byte arrays. Use three distinct test accounts, fund the maker and protector on the validator, and keep the file outside the repository. The trader opens and funds their own test wallet in Odds.

## Wallet

Wallet opens from navigation or the trade ticket and stays inside the desk. It shows test SOL balance, a receive address, activity and a transfer review before signing. The test wallet is tied to the current browser and the selected network.

## Remaining surfaces

Shared identities and conversations, reposts, public trader records, lists, push notifications, private messages, media attachments, and live coverage are planned surfaces. Odds-position signing, finalized trade receipts and funded protection in the web app remain separate from social actions.
