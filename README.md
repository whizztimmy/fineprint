# Fineprint

Read the fine print before you bet. Fineprint is a pre-trade and portfolio check for prediction markets and perps on Solana. It shows what a trade on Jupiter Predict really costs, what it really returns, how clearly the market's rules are written, and what the positions in any Solana wallet would actually sell for today. For Jupiter Perps it shows what a leveraged position costs, where it is liquidated, and how often recent prices would have liquidated it. Traders can also flag unclear rules on-chain and stake on whether a market's result will be disputed, through a small Solana program written for this hackathon.

**Live demo:** https://whizztimmy.github.io/fineprint/

Built for the Solana "Perps and Prediction Markets" hackathon (December 2026). Everything in this repository was written during the hackathon.

## The problem

Published research on prediction markets keeps finding the same things:

- Between two thirds and four fifths of trading wallets lose money.
- Fees, spreads and thin order books take more than the headline price suggests.
- Money is locked for months for returns a savings account would beat.
- The biggest public disputes come from vague resolution rules, not from bad luck.

Perps hide their costs the same way. The fee is quoted as 0.06% of the position, but the position is many times the money you put in, and the price only has to touch the liquidation level once.

A trader sees one number before buying: the price. Fineprint shows the rest.

## What it does

### 1. Check a prediction

Pick a market, a side and an amount. Fineprint runs six checks against the live order book:

| Check | Question it answers |
| --- | --- |
| Liquidity | Can the book fill my order, and how far does my order move the price? |
| Cost to enter | How much of my money goes to fees, spread and slippage? |
| Cost to exit | If I change my mind and sell straight back, what do I lose? |
| Break-even | How often do I need to be right, compared with what the market says? |
| Lock-up | How long is my money tied up, and what is the yearly return if I win? |
| Rules | Is the resolution wording clear, or could it be read more than one way? |

The rules panel shows the published rules in full with the flagged phrases highlighted, so you can read the exact wording yourself.

### 2. Check a perp

Pick SOL, ETH or BTC on Jupiter Perps, a direction, an amount, a leverage and how long you plan to hold. Fineprint runs six checks against the live price and borrow rate:

| Check | Question it answers |
| --- | --- |
| Liquidation | How far can the price move against me, and how often did it move that far in the last six weeks? |
| Cost to get in and out | What do the open and close fees take, as a share of the money I put in? |
| Cost of holding | What do borrow fees add over the time I plan to hold? |
| Move you need | How far must the price move my way before I make anything? |
| Position size | Can the pool take the position, and does its size add price impact? |
| Jupiter's own quote | Does Jupiter's own quote for this exact position agree with these numbers? |

The last check is live. For every position, the page asks Jupiter's API for its own quote and compares the liquidation distance. No wallet is named in that request, so Jupiter returns numbers only and there is nothing to sign.

The history panel replays the same position from the start of every hour in the last six weeks or so, and shows how many would have been liquidated before the end, how many survived but ended behind after fees, and how many ended ahead. Example from 7 December 2026: $100 long on SOL at 50x, held for a week, was liquidated in 99% of those periods, and fees alone took 18% of the $100.

**Cover the liquidation.** Jupiter Predict lists "What price will Bitcoin hit ...?" markets by day, week and month. Each outcome pays $1 per contract the moment the price touches a level, which is also how a perp is liquidated. Under the perp check, Fineprint finds the contract whose level sits between the current price and your liquidation price, so it pays before you lose your stake, and prices it from the live order book: what the cover costs, and what you are left with if you are liquidated with and without it. One click opens the full six checks for that contract with the amount filled in, and from there it can be reviewed and placed. If no level sits in between, it says so and gives the leverage at which one would. Example from 7 December 2026: covering a $100 long on BTC at 10x for the week cost $52.25, because traders priced a 50% chance of BTC touching $44,000 by 13 December.

The same markets give a second opinion on the risk. Next to its own replay of past prices, the panel shows what traders are paying for the levels on either side of your liquidation price.

The perp check itself places no perp order and needs no wallet.

### 3. Check a wallet

Paste any Solana wallet address, or connect your own wallet. Fineprint reads that wallet's open prediction positions and, for each one, works out:

- what you paid, including fees already charged
- the value a portfolio screen quotes
- the cash you would actually receive selling into today's order book, after fees
- whether the market's rules carry dispute risk

Each position links to its account on Solscan. No wallet of your own is needed to try it: one click loads the most recent public trader on Jupiter.

### 4. Place the trade

With a Solana wallet connected, you can place the trade you just checked. No order can go out by accident, because there are two deliberate steps:

1. **Review.** "Review trade" opens a summary: total cost with fees, what you get back if you win or lose, the break-even price, and Jupiter's own figures for the order next to Fineprint's estimate. Opening it signs nothing and sends nothing. If any check failed, you have to tick a box saying you have read it before you can go on.
2. **Approve.** "Confirm and sign" hands the transaction to your wallet, which shows it again. Nothing moves until you approve it there.

The order is then filled by Jupiter's keepers and settled on Solana. If the wallet does not hold enough USDC, the review still opens and says so.

### 5. Flag the rules, on-chain

The rules reader is automatic, so it can miss things a person would catch. Under the rules, Fineprint shows flags raised by traders who read them and found a problem: how many wallets flagged the market, and why.

The flags are stored by a small Solana program written for this hackathon (`program/lib.rs`), written and first compiled in Solana Playground:

- **One flag per wallet per market.** The flag lives at an address derived from the market and the wallet, so the program cannot create a second one.
- **Five reasons:** unclear wording, no clear resolution source, platform discretion, unclear deadline or time zone, resolved differently from its rules.
- **Open to read.** Flags are ordinary program accounts. Anyone can list a market's flags without a wallet and without going through Fineprint.
- **Withdrawable.** A wallet can close its own flag and gets the deposit back.

It is deployed on devnet, Solana's test network, so flagging costs nothing real. Program address: [`JDdd7fuMQ25csfdLEgksz8JzfN8v9hHdAdgwFSJ9Lkso`](https://explorer.solana.com/address/JDdd7fuMQ25csfdLEgksz8JzfN8v9hHdAdgwFSJ9Lkso?cluster=devnet).

Checked end to end through the page on devnet: [flagging a market](https://explorer.solana.com/tx/4QDKB57951ij2zt9FFaTX4V1vwFbTkb1b7oRWFqjtcpSs1p1PnT9mELkx3hBH9UVCejYtc7agUFwE9bSscVg8MQs?cluster=devnet) and [withdrawing the flag](https://explorer.solana.com/tx/25VxyTfQ8NRAGL1JYkdczi6X71Zi7Bt13Cqe5rVeohoZFg13XvSGgxmnndDg4YJ2LANvQGQstNZodXjFCeErJC53?cluster=devnet). Those test flags were withdrawn, so every flag shown comes from a real wallet's choice.

### 6. Cover the dispute risk, on-chain

A rating says the rules are risky. It does not say how risky, and it gives someone holding the market nothing to do about it. So under the flags, each market has a dispute pool:

- **One question.** Will this market's result be disputed? A result counts as disputed if it is formally challenged on the market's oracle, the same record the rules rating was tested against.
- **Two sides.** Wallets stake SOL on "disputed" or "not disputed" until the market closes. Each wallet can stake once on each side.
- **The right side shares the pot.** When the result is recorded, each winning stake is paid its share of everything staked, in proportion to its size. If nobody backed the winning side, or the pool is voided, every stake is returned.
- **The stakes give a price.** The share of the pot on "disputed" is the chance of a dispute the stakers imply. It is shown next to how often rules with the same rating were disputed in the past.
- **It works as cover.** Someone holding the market can stake on "disputed", which pays out in the case where their position is most at risk.

The pool is part of the same Solana program (`program/lib.rs`). The program keeps the stakes in the pool's own account and pays them out itself, so Fineprint never holds them. It runs on devnet with free test SOL, so nothing in it is real money, and a pool only ever holds what real wallets have staked.

Checked end to end on devnet with a pool on a made-up test market, not a real one: [opening the pool](https://explorer.solana.com/tx/Ke5cYFLdXhgAryDsgVPQLwe6qpGwQwhzNsu4q51QqUBZnFD9KkcbNxyEmoR6YP4K9qKuAxJg12mkhXj1pfZmVWj?cluster=devnet), a stake on [each](https://explorer.solana.com/tx/23GvQJbMZkWT2X7PGEtAjuWHQF5783Fo1kQQhXMe81wJG2ht66KHe2pMLD77y6BAMSh4pr3gWapBePwzfPr5i3Nw?cluster=devnet) [side](https://explorer.solana.com/tx/4aUuRBPCjkTvSWza7oQGuuK58HKJsXt4M6w2N64Ep9aWSLmPiSCd7qcEySMT4gXVW5HnC4kPU6UcBh8Gn8REVy8g?cluster=devnet), [recording the result](https://explorer.solana.com/tx/2wLWiaCX29EWW1Fjbr7tnsPrq9hkmFnc1d8t7oT9hrugDVkFoashu83Vx8VFa1znQcs6LA1Qaj7ULS5HKr5f24iG?cluster=devnet), and [the winner claiming the whole pot](https://explorer.solana.com/tx/4hLvwedNKb9pKqD7QD9LFTXWRbpLpP6TaMJoGExx62Br71kp3cNfvBVEvQcfZqX1GrLqnKYeCtBzYRzPcBLy84r8?cluster=devnet).

## Why Solana

- **It has its own Solana program.** Rule flags and dispute pools are written and enforced on-chain by `program/lib.rs`, not kept in a private database. One wallet, one flag per market is a rule of the program, the program itself holds and pays out pool stakes, and the record is public.

- **Positions are Solana accounts.** The wallet check reads positions that live on-chain and links each one to Solscan.
- **Fees are measured from Solana transactions.** Jupiter's documentation publishes a fee table, but real filled orders do not follow it. Fineprint's fee model was fitted to actual fills from Jupiter's history endpoint, each one a Solana transaction. On a 97 cent contract the documented fee is about 0.2% and the real fee is about 2.2%, which turns an apparent 3% return into less than 1%.
- **Wallets connect through the Wallet Standard.** Phantom, Solflare, Backpack and other Solana wallets work without a wallet library being bundled. The transactions for the flags program are also built by hand (`src/lib/solana.ts`), so no Solana library ships with the page.
- **Both markets in the hackathon title run on Solana.** Jupiter Predict and Jupiter Perps settle there, so one page can check a prediction, a perp and a wallet with no account and no backend.
- **Orders settle on Solana.** Trades are built by Jupiter's Prediction API, signed in the user's wallet and executed on-chain.
- **Speed and cost make the check worth doing.** Solana's low fees mean the costs that matter are the ones Fineprint shows: trading fees, spread and slippage.

## How the numbers are worked out

- **Fill price.** A bid for the other side at price `p` is an offer for your side at `1 - p`. Fineprint walks those offers from the cheapest until your amount is spent.
- **Fees.** `2% of the trade value + 5% x contracts x price x (1 - price)`. This was fitted to real filled orders. A few markets charge a lower rate, so the figure is an upper estimate. On 7 December 2026 Jupiter's own estimate for two $5 orders was $0.31 and $0.18, and this formula gave $0.33 and $0.19. When a wallet is connected, the order dialog shows Jupiter's own fee for that exact order. See `src/lib/quote.ts`.
- **Spread and slippage.** Spread is the gap between the midpoint and the best offer. Slippage is what you pay above the best offer because your order is larger than the first price level.
- **Break-even.** Total cost divided by contracts bought. Each winning contract pays $1.
- **Lock-up.** Return if you win, annualized to the market's close date, next to what the same money would earn at a 4% savings rate.
- **Perp size and fees.** Jupiter shrinks the position by the opening fees first: `size = deposit x leverage x (1 - leverage x fee rate)`. The fee rate is 0.06% plus a price impact fee of at least 0.01%, charged on the position to open and again to close. The borrow fee is the pool's hourly rate times the position, for every hour held.
- **Perp liquidation.** A position is liquidated when collateral, less the close fee and the borrow fees so far, falls below `size / 500`. The distance to that point, as a share of the entry price, is `(collateral - close fee - borrow fees - size / 500) / size`. These rules come from Jupiter's documentation and were checked against seven quotes from Jupiter's API from 2x to 250x (`src/lib/perps.test.ts`): the liquidation price matched within 0.02% of the entry price each time.
- **Perp history.** Hourly candles for the last 1,000 hours. A period counts as liquidated if any hour's low (for a long) or high (for a short) reaches the liquidation level, which moves closer each hour as borrow fees add up.
- **Liquidation cover.** Of the open price levels against the position that the price has not reached yet, the one closest to the liquidation price that is still reached first. The market used is the one that ends soonest while covering the whole holding time. The cost is the same order book walk and fee formula as any other trade.
- **Dispute pool.** A winning stake is paid `stake x everything staked / everything staked on the winning side`, in whole lamports rounded down. The implied chance of a dispute is the share of the pot on "disputed", and is only shown once both sides hold something. The page's sums mirror the program's and the live devnet test checks that they agree (`src/lib/pool.ts`).
- **Rules.** Pattern matching on the published rules text (`src/lib/rules.ts`), scored with points fitted to real dispute history. See "How the rules rating was tested" below.

## How the rules rating was tested

The first version of the rules reader was a list of wording that looked risky. Before trusting it, it was tested against history, and it failed: across 7,801 closed events its overall rating did not predict which outcomes ended up disputed.

So it was rebuilt from the data. Polymarket's public market list records whether each closed market's outcome was disputed on its oracle, and most Jupiter Predict markets carry the same rule text. `research/rules-backtest.mjs` runs the app's own reader over those rule texts and compares its rating with what happened. One market is counted per event, because markets in an event share a rule template.

| Markets | Events | Rated Clear | Rated Some | Rated High |
|---|---|---|---|---|
| Fit period: closed before 1 July 2026, used to set the points | 5,357 | 0.6% disputed (25 of 4,395) | 8.2% (29 of 355) | 27.3% (166 of 607) |
| Later period: closed from 1 July 2026 | 2,444 | 0.6% (10 of 1,813) | 0.4% (2 of 477) | 18.8% (29 of 154) |
| Fresh markets: the next 6,000 by volume, never looked at | 4,301 | 0.4% (13 of 3,712) | 0.9% (3 of 343) | 11.0% (27 of 246) |

On the fresh markets, rules rated High were disputed about 31 times as often as rules rated Clear (95% interval 16 to 60).

What the history showed:

- **How a market is settled matters most.** Markets settled by a result on the field were disputed 0.4% of the time. Markets whose rules have to list what does and does not count were disputed 24.8% of the time, against 1.2% without such a list.
- **Markets on what someone says** were disputed in 20 of 24 cases. The sample is small, but nothing else comes close.
- **News reports as the resolution source** go with more disputes: 7.0% against 2.5%.
- **Several first guesses were wrong.** A missing time zone, very short rules and an unnamed source did not go with more disputes. They are still shown as notes, but no longer count toward the rating.

Read it with these limits in mind:

- A dispute is not proof the wording was vague. Some disputes are about timing or a bad proposal. This is a correlation across many markets, not a prediction for one.
- Only the High rating separates reliably. Outside the fit period, Some was not clearly different from Clear.
- The points were fitted on the earlier markets only, but the list of signals was chosen with the whole main sample in view. The fresh markets were not used for either.
- The test uses Polymarket rule text. Markets from other sources may be worded differently. The platform-discretion pattern never appeared in the sample, so it is untested.

To reproduce it (the script downloads about 20,000 public market records):

```
node research/rules-backtest.mjs main.json fresh.json
```

## Demo walkthrough

1. Open "Largest Company end of December 2026?" and pick the favourite at about 97 cents. It looks like a safe 3%. Fineprint shows the fees take most of it, the break-even is above 99%, and the rules rest on a "consensus of credible reporting".
2. Change the amount to $2,500 on a thinner market and watch slippage and exit cost grow.
3. Open "Check a perp". Leave it on SOL, $100, 10x, 1 day, then press 50x and 1 week. Watch the fees go from under 2% of your money to about 18%, and the share of past weeks that ended in liquidation go to nearly all of them. The last check shows Jupiter's own liquidation figure next to Fineprint's. Then pick BTC at 10x and scroll to "Cover the liquidation" to see the contract that would pay first, what it costs, and "Check this contract".
4. Open "My positions" and load the most recent trader. Compare the quoted value with what the positions would sell for.
5. Connect a wallet and open "Review trade" to see the confirmation screen, with Jupiter's order next to the estimate.
6. Scroll to "Flags on these rules" under the resolution rules to see flags read from the Solana program. With a wallet holding a little devnet SOL, pick a reason and flag the market.
7. Just below, "Dispute pool" shows what has been staked on the result being disputed. With the same wallet, open the pool if nobody has, pick a side and stake a little devnet SOL.

## Limits

- The rules reader is keyword based. It can miss ambiguity that needs real understanding of the event, and it can flag wording that is harmless in context. Its rating was tested against dispute history, but that is a correlation across many markets, not a forecast for one.
- The fee model is fitted to observed fills, not published by Jupiter, and could change.
- The order book is a snapshot refreshed every 20 seconds. Prices can move before you trade.
- Order placement is verified up to the signature. Jupiter's API accepted the app's order request for funded public wallets and returned a real unsigned transaction (nothing was signed or sent), and the review, signing and confirmation steps were tested against simulated responses. A real order has not yet been signed and executed through it.
- Jupiter does not accept prediction orders from some regions, including the United States, South Korea and Australia.
- Jupiter's API is in beta and is used here without an API key, which is rate limited.
- Rule flags run on devnet, not mainnet. A flag is one wallet's opinion and wallets are free to create, so a flag count is a signal to read the rules more carefully, not proof. To make empty wallets easy to spot, the panel shows how many flagging wallets hold a position in that market on Jupiter.
- The pool on the walkthrough's Apple market was [opened by the project](https://explorer.solana.com/tx/2yBN5FaKKRRis9d6qrPgRrxy6pTFt15oytzVQmoPsWEqtq9rYJzsNzW4rXwta14WGid9NmLq4Uxi6bFcdxkv5qpS?cluster=devnet), empty, so there is one to stake in. Any stakes it shows come from other wallets.
- The dispute pool is a working prototype on devnet, not mainnet, and uses test SOL with no value. Its result is recorded by hand by one key held by the project (`program/resolve.mjs`), so it is trusted, not trustless. Whoever opens a pool sets its closing time, which the page takes from the market's own close. A new pool starts empty, and a pool with stakes on one side only gives no price. Nothing was staked by the project to make pools look busy.
- The perps check does not place orders. It covers SOL, ETH and BTC on Jupiter Perps only.
- Perp prices, borrow rates and quotes come from the API behind Jupiter's own perps page. It needs no key but is not a documented public API, so it could change or limit requests. If the quote cannot be loaded, the page says so and shows its own maths alone.
- The borrow rate changes every hour. The holding cost assumes the current rate for the whole period.
- A long funded with USDC is swapped into the asset first, which makes Jupiter's position about 0.1% to 0.2% smaller than shown here. The liquidation distance is not affected.
- The perp history uses hourly Binance spot candles (Coinbase if Binance is unreachable, which gives about 12 days). Jupiter liquidates on its own oracle price, which can differ slightly, and a move inside one hour is only seen through that hour's high and low. The periods overlap, so the percentages describe what recent prices would have done. They are not odds for the next trade.
- Liquidation cover is a match between two different products. The contract settles on Binance one minute prices and is paid once the market is settled. Jupiter Perps liquidates on its own price feed. The two levels can differ slightly, and the payout does not arrive at the moment of liquidation. Cover exists only where Jupiter Predict lists a price level between the current price and the liquidation price, which at high leverage it usually does not.
- This is a cost and rules checker, not financial advice.

## Run it

```
npm install
npm run dev
```

Optional: set `VITE_JUP_API_KEY` in a `.env.local` file to use your own Jupiter API key for higher rate limits.

## Tests

```
npm test
```

114 tests cover the parts a wrong answer would hurt most:

- **Cost math** (`src/lib/quote.test.ts`): turning the order book into offers, filling an order level by level, the fee formula checked against a real fill, break-even, thin books, selling back, and the lock-up comparison.
- **Perp math** (`src/lib/perps.test.ts`): position size, fees and liquidation price checked against seven real quotes from Jupiter's API from 2x to 250x, borrow fees moving the liquidation price, break-even, and the history replay (a wick below the liquidation price counts even if the price recovers).
- **Liquidation cover** (`src/lib/cover.test.ts`): reading the price levels, choosing the market that covers the holding time, choosing the level reached before liquidation for longs and shorts, reporting a gap when liquidation comes first, and pricing the cover from an order book.
- **Dispute pool** (`src/lib/pool.test.ts`): the payout for winning, losing, void and one-sided pools, that payouts never exceed the pot, the implied chance, and the hand-built instructions and account layouts checked against `@solana/web3.js` and Anchor's naming.
- **Rules reader** (`src/lib/rules.test.ts`): rule wording modelled on live markets, covering rules that define what counts, markets on what someone says, games settled on the field, price feeds, news consensus as the only source versus a backup source, and platform discretion. The reader's rating is also measured against real dispute history, as described above.
- **Solana code** (`src/lib/solana.test.ts`): the hand-written address encoding, program address derivation and transaction building, each checked against `@solana/web3.js`, the reference library.

A separate live check runs against the deployed program on devnet (`program/devnet.test.ts`). It flags a market, reads the flag back, confirms that a second flag and an unknown reason are refused, and withdraws the flag:

```
DEVNET=1 npx vitest run program/devnet.test.ts
```

A second live check runs a whole dispute pool on devnet (`program/pools.devnet.test.ts`, 14 steps). It opens a pool, stakes on both sides from two wallets, checks the pool account holds exactly what was staked, settles it, and checks the winner is paid the whole pot and the loser nothing. It also confirms the program refuses a closing time in the past, a second stake on the same side, a stake below the minimum, a claim before the result, a result from any key but the resolver, a stake or second result after settling, and a second claim. It needs the resolver key, so only the project can run it.

## Built with

Open-source components: React, TypeScript, Vite, Vitest, and the Inter and Newsreader typefaces (via Fontsource). The Solana program uses the Anchor framework. It was written and first compiled in Solana Playground. Devnet did not accept the program format Playground's build server produced, so the deployed build comes from the GitHub Actions workflow in `.github/workflows/program.yml`, which builds the same source with the current Solana toolchain and deploys it to devnet. `@solana/web3.js` is used in tests only. Market data, order building and execution come from the Jupiter Prediction Market API. Perp prices, borrow rates and quotes come from Jupiter's perps API, and hourly price history from Binance's public market data, with Coinbase as a fallback. There is no backend: the page talks to those services and to Solana directly.
