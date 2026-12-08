# Closeline

[![tests](https://github.com/biggamer123/closeline/actions/workflows/test.yml/badge.svg)](https://github.com/biggamer123/closeline/actions/workflows/test.yml)

**Binary options without the broker.** Yes-or-no price tickets on crypto, stocks, gold, FX and pre-IPO tokens, traded against [pm-AMM](https://predict-pm-amm.dev/) pools on Solana, settled on an averaged public price, with a receipt anyone can check against the chain.

| | |
|---|---|
| **Try it** | https://closeline-nine.vercel.app (Solana devnet, test money, no sign-up) |
| **Settlement receipts** | https://closeline-bot-production.up.railway.app/receipts |
| **Pitch video** (3 min) | https://closeline-nine.vercel.app/videos/closeline-pitch.mp4 |
| **Technical video** (5 min) | https://closeline-nine.vercel.app/videos/closeline-technical.mp4 |
| **Code** | https://github.com/biggamer123/closeline |
| **Built for** | Solana Foundation "Perps and Prediction Markets" hackathon, 2–8 December 2026 |

> Devnet and test USDC only. Nothing here is real money. Unaudited hackathon prototype.

---

## In 30 seconds

- **A ticket asks one question:** "Will Bitcoin be at or above $50,000 on Friday at 4 PM New York time?" A YES ticket pays **$1** if yes, a NO ticket pays **$1** if no.
- **The price is the chance.** A 30¢ YES ticket means the market gives it about 30%. **The most you can lose is what you paid.** No margin, no liquidation.
- **No broker on the other side.** You trade with a pool on Solana that holds every dollar. Each winning ticket is backed by a dollar locked in that pool.
- **The result follows a published rule, and a wrong one is provable.** It's the *average* price over 15–60 minutes after trading stops, so one last-second trade can't swing it. Today the Closeline bot announces it, because the pm-AMM lets only a market's creator resolve. The settlement transaction carries a fingerprint of the full receipt, and **Verify** re-checks every step against the chain, in your browser.
- **Next: no trusted settler.** A small Solana program becomes the market creator and settles only from Pyth or Switchboard prices it verifies on-chain ([roadmap](#roadmap-to-permissionless-settlement)).

## What you can do

| Tab | What it does |
|---|---|
| **Markets** | Pick an asset and a level, buy YES or NO with test USDC, cash out early at the current price. Each market shows the pool's price next to the model's fair chance, so you can see when they differ. Winnings are collected automatically. |
| **Protect** | Insure something you hold against a drop: "below" tickets on levels under today's price pay out if it falls, like a simple put. |
| **Launch** | Open your own market: pick an asset, a level (or "rises X%" / "falls X%") and a deadline up to 7 days away, or type it as a sentence ("SOL above 60 by Friday"). The bot opens it at the fair chance and settles it, so the launcher can't pick the result. |
| **Leaderboard** | Profit per player, built from on-chain trades. The bot's own wallets are left out. |
| **Receipts** | Every settled market with all its prices. **Verify** checks the result against Solana. |

The site makes a test wallet for you and tops it up with test USDC and a little devnet SOL for fees.

## Assets

| Asset | Price source (tried in this order) | When it can settle | Starting volatility | Tier |
|---|---|---|---|---|
| SOL | Pyth on-chain → Pyth Pro | Any time | 30-day realized (Kraken) | A |
| BTC | Pyth on-chain → Pyth Pro → Kraken | Any time | Deribit DVOL (implied) | A |
| VOO (S&P 500 fund) | Pyth Pro | US market hours (10 AM–4 PM ET deadlines, weekdays) | VIX (implied, FRED) | A |
| Gold | Pyth on-chain → Pyth Pro | Not Fri 5 PM–Sun 6 PM ET, nor 5–6 PM ET daily | GVZ (implied, FRED) | A |
| EUR/USD | Pyth on-chain → Pyth Pro → Kraken | As gold | 30-day realized (FRED) | A |
| JUP | Pyth on-chain | Any time | 30-day realized (Kraken) | B |
| NVDAx (tokenized Nvidia) | Jupiter price of the xStocks token | Any time | Fixed 50% (no free history) | B |
| OpenAI (PreStocks pre-IPO token) | Jupiter price of the token | Any time | 30-day realized (CoinGecko) | C |

**What the tiers mean**

| Tier | Levels offered at chances of | Settlement window | Widest price uncertainty accepted | Weekly pool |
|---|---|---|---|---|
| A | 3–97% | 15 minutes | 0.2% of price | $60 |
| B | 5–95% | 30 minutes | 0.5% | $40 |
| C | 10–90% | 60 minutes | 1% | $30 |

Long-shot levels (under 3% or over 97%) are never offered, because their prices are cheap to push around. Jupiter-priced tokens must have at least $250,000 of liquidity.

**The Pyth Pro trial key ends on 14 December 2026.** After that, BTC and EUR/USD settle on Kraken automatically, and no new VOO markets open.

## How a market works

1. **Open.** The bot opens a pm-AMM market at its **fair chance** and puts in the starting pool. Each $1 in the pool is one YES plus one NO ticket.
2. **Trade.** You pay USDC into the pool and get YES or NO back. Buying moves the price. The pool keeps a 2% fee on the USDC side. You can sell back any time before trading stops.
3. **Trading stops** when the settlement window starts: 15, 30 or 60 minutes before the deadline, depending on tier.
4. **Measure.** The bot records the price through the window and averages it (the exact rule is below).
5. **Settle.** About 45 seconds after the deadline, the bot resolves the market and writes the receipt's fingerprint **in the same transaction**.
6. **Pay out.** Each winning ticket redeems $1 from the pool. Whatever the pool has left goes back to whoever put in the starting money.

**Worked example.** The bot opens "BTC ≥ $50,000" with $1,000 at 40¢. Alice pays $40 and gets about 95 YES. Bob pays $30 and gets about 48 NO. The pool now holds $1,070. The average comes out at $50,200, so YES wins. Alice redeems $95 (+$55). Bob gets $0 (−$30). The pool's remaining 975 YES return $975 to the opener (−$25). $1,070 in, $1,070 out.

## Fair chance and volatility

Every market opens at the chance a simple lognormal model gives the price of ending at or above the level:

```
chance(ends at or above K) = Φ( (ln(S/K) − σ²τ/2) / (σ√τ) )
S = price now, K = level, τ = years to the deadline, σ = yearly volatility
```

- **Where σ comes from:** the "Starting volatility" column above. Implied volatility (DVOL, VIX, GVZ) is used where a free index exists. Otherwise it's the last 30 days of realized moves. Each asset has a fixed fallback if its source is down: SOL 70%, VOO 16%, BTC 50%, gold 18%, EUR/USD 7%, JUP 95%, NVDAx 50%, OpenAI 120%.
- **When the home market is shut** (VOO and NVDAx outside US hours), σ is multiplied by 1.5. The first price after a close can gap.
- **The model only sets the opening price.** After that, the pool price is whatever traders make it. The keeper (below) only steps in when the two drift more than 3 points apart.
- **Known limits.** Thinly traded tokens (OpenAI, NVDAx) have unstable volatility, and the model ignores fat tails. Each receipt records the price source used, so the model's role is visible.

`shared/pricing.js` also has implied volatility (`impliedVol`), a market "fear gauge" (`fearGauge`), Protect plans and plain-language sensitivities.

## Settlement rule (version 3)

Every market settled since 8 December 2026 follows this rule. Its settlement transaction is stamped `closeline:v3`. The bot runs the rule in `shared/settlement.js` before it declares a winner, and Verify runs the same code afterwards.

1. **The window** is the last 15, 30 or 60 minutes before the deadline (by tier). Trading stops when it opens.
2. **Sampling.** From the start of the window the bot reads the price every **20 seconds**. A reading is kept only if it is at most **60 seconds old** when read, its uncertainty band is within the tier limit, and it isn't a repeat.
3. **Only prices published inside the window count.** Each price is timed by its own publish time, not by when the bot read it.
4. **The gap check, before any winner is declared.** The counted prices must cover the whole window, with no gap longer than **2 minutes** (a quarter of the window for short test markets), counting the window's start and end. This is the same check Verify runs.
5. **The result** is the plain average of the counted prices. **At or above the level → YES, otherwise NO.**
6. **The stamp.** The resolve transaction carries a memo:
   ```
   closeline:v3 m=<market id> lvl=<level> avg=<average> n=<prices> r=<YES|NO> h=<SHA-256 of the receipt>
   ```
7. **The receipt** is published at `/receipts/<market id>`. It holds every price with its publish time, read time and source, plus the Pyth price account and mainnet slot for on-chain prices.

A source switch is never silent. Every price names where it came from, and the receipt lists every source used.

### When the price feed has missing data

| What happens | What the bot does | What the receipt shows |
|---|---|---|
| The feed covers the window | Settles on it | the window, every price |
| The feed has a gap over 2 minutes (for example it goes down halfway) | **No winner from that window.** Two minutes after the deadline it fetches **Kraken's 1-minute closes** for the same window (BTC, SOL, JUP, EUR/USD) and settles on them if they pass the same gap check | `usedBackup`, the source, and the live prices that had the gap |
| No backup, or the backup has a gap too | Settles on the **next full window** of the same length after the deadline (4:00–4:15 PM for a 4:00 PM market) that passes the gap check, trying up to **4** windows | `settledOn: "next-window"`, the window used, and the scheduled window's prices with the gap |
| None of those windows is complete | **Doesn't settle.** The market is listed as held on the Receipts tab and at [`/held`](https://closeline-bot-production.up.railway.app/held) for a manual check | nothing until it's resolved |

Verify checks that a receipt used the window the rule allows. It passes only when the scheduled window ends at the deadline, or when the scheduled window's own prices (kept in the receipt) really have a gap. A settler can't skip a complete window to pick a friendlier one.

**See it on a real receipt:** `node bot/scripts/outage.cjs <market id> --stop-at=7` takes a published receipt, cuts the feed at minute 7, and prints what rule v2 would have done and what rule v3 does. `shared/test/settlement.test.js` runs the same cases on every push: the feed stops halfway, a backup covers it, the next window covers it, the feed stays down, and a price published before the window opens.

### What changed from version 2

Two weak spots in rule v2 came out of a review on 7 December:

- **v2 needed enough readings, not a covered window.** With at least a quarter of the expected readings, it settled even if the feed had stopped halfway, and Verify would then flag the gap. v3 runs the gap check *before* settling.
- **v2 timed prices by when the bot read them.** A reading taken just after the window opened could have been published up to 60 seconds earlier. v3 counts only prices published inside the window.

We re-checked all 61 real v2 receipts (test markets left out) against the v3 rule:
- **Early price:** 28 had exactly one price published 13–41 seconds before the window opened. All were on-chain Pyth feeds (SOL, gold, JUP), which publish about once a minute.
- **Gaps:** all 61 pass the v3 gap check. The largest gap was 63 seconds, against a 120-second limit.
- **Results:** dropping the early prices changes **no** result.

v2 receipts are still checked against rule v2, the rule they were settled by.

**Why an average and not one print?** A single price at 4:00:00 PM can be pushed by one trade. A 15-minute average can't be pushed cheaply. So a Closeline ticket is a binary option on the *average* price, which is a deliberate product choice.

## Checking a result yourself

**Verify** (Receipts tab) and `node bot/scripts/verify.cjs <market id>` run the same checks from `shared/verify.js`. They read Solana directly. A v3 receipt gets 11 checks:

| Check | What it proves |
|---|---|
| Stamp found in the settlement transaction | The result and the fingerprint were written together |
| Receipt matches the on-chain stamp | The published receipt hasn't changed since settlement (SHA-256), and names the same rule version |
| Stamp is for this market | The stamp can't be reused from another market |
| Average is the mean of the published prices | No hidden adjustment |
| Every price was published inside the settlement window | No prices from before trading stopped (v2 receipts: read inside it) |
| **Prices cover the whole window (no long gaps)** | No stretch of prices left out: the largest gap must be ≤ 2 minutes (≤ ¼ of the window for short test markets). The bot runs this before settling |
| Settlement window follows the rule (v3) | The scheduled window was used, or it really had a gap and the next full window was used |
| Average vs level gives the published result | The YES/NO decision follows the rule |
| Market's on-chain result matches | The pool pays the same side as the receipt says |
| Settled by the market's creator | Signed by the market's authority |
| Settled after the window closed | Not decided early |

The command line also compares the average with **Kraken's own 1-minute prices** for the same window, within 0.5%. Kraken keeps 12 hours of those.

**See tampering caught:** `node bot/scripts/verify.cjs <market id> --tamper` edits a copy of the receipt before checking it. The real receipt is untouched.

| Mode | What it changes | What fails |
|---|---|---|
| `--tamper` (or `=price`) | one price raised 1% | the on-chain stamp, the mean |
| `--tamper=drop` | 5 minutes of prices removed, average recomputed | the on-chain stamp, the no-gaps check |
| `--tamper=result` | YES and NO swapped | the on-chain stamp, average vs level, the on-chain result |

## Trust model and limits

"Without the broker" means prices come from a public pool instead of a dealer's quote, and no one holds your money. It doesn't yet mean no one announces the result. Here's exactly where trust remains.

**Impossible for the bot:** moving money out of a market's pool. The pm-AMM program holds it, and only winning tickets and the pool's leftovers can claim it.

**Possible, but it would be caught:** each of these fails a Verify check that anyone can run.
- changing a receipt after settlement (the fingerprint is on-chain)
- settling before the window closed
- using a price that isn't in the receipt, or getting the average or the YES/NO wrong
- leaving out a stretch of prices, or settling on a window with a gap
- moving to a later window when the scheduled one was complete

**Still trusted today:** the pm-AMM lets **only a market's creator resolve it**, and resolves immediately. So the Closeline bot is the settler. It could choose among valid readings within the rules, or refuse to settle. Receipts make a wrong result **provable, not impossible**: Closeline is verifiable, not trustless.

### Roadmap to permissionless settlement

1. **A settlement program as the market creator.** Markets are created by a Closeline program address instead of a bot wallet. That program resolves only when handed oracle prices it verifies on-chain (Pyth pull updates, or a Switchboard feed) that cover the window, and it computes the average itself. Anyone can trigger it, and no key decides the result.
2. **Timeouts:** if no valid settlement arrives within a set time, the market refunds.
3. **Until then:** a dispute window (the receipt is published before resolving, and anyone can flag it), plus Pyth's signed prices kept in each receipt so every reading can be checked as genuine Pyth data.
4. **For assets no on-chain oracle covers** (thin tokens priced from Jupiter): several independent observers with a quorum.

## The keeper

A keeper bot keeps each pool near its fair chance, so new traders don't walk into stale prices.

- **When it trades:** a pool is more than **3 points** from fair. It first sells tickets it already holds on the overpriced side, otherwise it buys the cheap side. It works out the exact size with our port of the pm-AMM maths (`amountToReach`).
- **Limits:**
  - at most **$25 a trade** and **$150 net an hour**
  - never in the **last 10 minutes** of trading
  - never toward prices under 2% or over 98%
  - it uses an **averaged** price (Pyth's EMA or a 5-minute average), not the latest tick
  - it skips stale prices and ones with a wide uncertainty band
- **Who pays:** its own wallet, funded separately. Traders don't subsidise it, and it has no guaranteed profit: if the model is wrong or slow (a sudden move, stale volatility), informed traders can profit from it. The caps bound that loss.
- **Its trades don't count** in the leaderboard's players, trades or volume.
- **Not yet done:** a simulation of the keeper's profit and loss under fast moves and attempts to bait it.

## Tests

`npm test` runs on every push ([GitHub Actions](https://github.com/biggamer123/closeline/actions)), along with a production build of the app.

- **pm-AMM maths vs the official SDK** (`shared/test/pmamm.test.js`), 400 random pools per check. Our quotes and post-trade prices match `@pm-amm/sdk`'s `estimateSwapOutput` to within one raw unit ($0.000001), and these properties hold:
  - the 2% fee is taken on the USDC side only
  - liquidity shrinks as √(time left)
  - bigger trades get worse average prices
  - buying and selling straight back never returns more than you paid
  - the inverse quotes never come up short
  - extreme prices (the ±5.9 z clamp) stay finite
- **Pricing and schedule** (`shared/test/pricing.test.js`): the normal distribution, the fair chance, level grids, implied volatility, New York deadlines, holidays, and when each feed is open.
- **Verification** (`shared/test/verify.test.js`): gaps in prices are caught, and fingerprints don't depend on key order.
- **Missing data** (`shared/test/settlement.test.js`): the bot's settlement plan when the feed stops halfway, when a backup or the next window covers it, when it stays down (held), and when a price was published before the window. Verify rejects a receipt that skips a complete window.
- **End to end on devnet** (`npm run e2e`, run by hand): opens a market, trades, settles and writes a receipt.

## How it's built

```
shared/   pricing, assets, safety limits, New York schedule, pm-AMM quote maths, receipt checks
          (the same code runs in the bot and in the browser)
bot/      Node service on Railway: opens daily and weekly rounds, records prices, settles and
          stamps results, runs the keeper, indexes trades for the leaderboard, serves a small API
app/      Next.js site on Vercel with a built-in test wallet; reads Solana directly
```

Data used: the pm-AMM program and `@pm-amm/sdk`, Pyth (on-chain sponsored feeds and Pyth Pro), Jupiter's price API, and public Kraken, FRED, Deribit and CoinGecko data. Solana RPC (devnet and mainnet reads) by [Helius](https://www.helius.dev/).

## Running it yourself

```bash
npm install
cp .env.example .env      # RPC URLs; PYTH_API_KEY (Pyth Pro) and FRED_API_KEY are optional
npm run wallets           # creates keys/creator.json, keeper.json, gas.json (git-ignored)
npm run fund              # test USDC from the pm-AMM faucet
npm test                  # unit tests
npm run price             # live prices from Pyth's on-chain feeds
npm run e2e               # one SOL market: open, trade, settle, receipt
npm run bot               # the bot: prices, settling, keeper, indexer, daily rounds, API

node bot/scripts/open-round.cjs --kind weekly --deadline 2026-12-11 --dry-run
node bot/scripts/test-settle.cjs --asset BTC   # a 10-minute market, to watch a settlement end to end
node bot/scripts/verify.cjs <market id>        # check any settled market (add --tamper to see a forged copy fail)

npm run dev -w @closeline/app                  # the site on http://localhost:3000
```

Opening a market costs about 0.05 devnet SOL. Get devnet SOL from https://faucet.solana.com.

## Licence

MIT, see [LICENSE](LICENSE).
