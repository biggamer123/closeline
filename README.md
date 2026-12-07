# Closeline

**Binary options without the broker.** Yes/no price tickets on crypto, stocks, gold, FX and pre-IPO tokens, built on the [pm-AMM](https://predict-pm-amm.dev/) on Solana devnet.

A ticket pays $1 if the price ends at or above (or below) a level, so its price is the chance and the most you can lose is what you paid. Every result is the average of a public price feed over a window, stamped on Solana with a receipt anyone can re-check.

- **Live app:** https://closeline-nine.vercel.app
- **Settlement receipts (bot API):** https://closeline-bot-production.up.railway.app/receipts

> Devnet and test USDC only. Nothing here is real money. Unaudited hackathon prototype.

## What you can do

| Tab | What it does |
|---|---|
| **Markets** | Buy YES or NO tickets on a price level by a deadline. Cash out early at the current price; winnings are collected automatically. |
| **Protect** | Insure something you hold against a drop (buy the "below" ticket), or earn by selling that protection. |
| **Launch** | Open your own market: pick an asset, a level (or "rises X%" / "falls X%") and a deadline up to 7 days away, or type it as a sentence. The bot opens it at the fair chance and settles it, so the launcher can't pick the result. |
| **Leaderboard** | Profit per player, indexed from on-chain trades. |
| **Receipts** | Every settled market with its prices. **Verify** checks the result against Solana in your browser. |

## How a market works

1. The bot opens a pm-AMM market at the **fair chance** (below) with a starting pool.
2. Traders buy YES or NO from the pool. A **keeper** trades small amounts when a pool drifts more than 3 points from the fair chance, so prices stay honest.
3. Trading stops before the deadline. The bot then samples the price every 20 seconds over a **15, 30 or 60 minute window** (by asset tier) and averages it, so one trade at the last second can't decide the result.
4. The bot resolves the market and, **in the same transaction**, writes a memo:
   `closeline:v2 m=<market> lvl=<level> avg=<average> n=<samples> r=<YES|NO> h=<sha256 of the receipt>`
5. Winners redeem $1 per ticket from the market's vault; the pool's leftovers go back to the creator.

### Checking a result yourself

The receipt lists every price sample. `shared/verify.js` re-checks it against the chain: the stamp is in the settlement transaction, the receipt's SHA-256 matches the stamp, the average is the mean of the samples, every sample is inside the window, the result follows from average vs level, the market's on-chain winner matches, and it was settled by the market's creator after the window closed.

```bash
node bot/scripts/verify.cjs <marketId>     # also compares with Kraken's 1-minute prices
```

or press **Verify** on the Receipts tab. Pyth on-chain samples also record the price account and mainnet slot they were read from.

**Trust model, honestly:** one bot key announces each result. It can't touch the money in a market's vault, and every result is publicly checkable, but it is *verifiable*, not *trustless*. A real-money version would add a dispute window, multiple signers, or on-chain verification of Pyth's signed prices.

## Assets

| Asset | Tier | Price source (in order tried) | Starting volatility | Grid step |
|---|---|---|---|---|
| SOL | A | Pyth on-chain, Pyth Pro | past moves (Kraken) | 5% |
| VOO (S&P 500 fund) | A | Pyth Pro | VIX (FRED) | 1% |
| BTC | A | Pyth Pro, then Kraken | Deribit DVOL | 2.5% |
| Gold | A | Pyth on-chain, Pyth Pro | GVZ (FRED) | 1% |
| EUR/USD | A | Pyth Pro, then Kraken | past moves (FRED) | 0.5% |
| JUP | B | Pyth on-chain | past moves (Kraken) | 5% |
| NVDAx (tokenized Nvidia) | B | Jupiter price of the xStocks token | fallback | 2.5% |
| OpenAI (PreStocks pre-IPO token) | C | Jupiter price of the token | past moves (CoinGecko) | 5% |

A price is only used if it is at most 60 seconds old. Each receipt names the source its samples came from. If the bot misses a window, assets with a Kraken pair settle on Kraken's 1-minute closes and the receipt says so.

Tiers set the safeguards: levels are only offered where the fair chance is 3–97% (A), 5–95% (B) or 10–90% (C), with 15, 30 or 60 minute settlement windows. Assets whose market closes (VOO, gold, EUR/USD) only get deadlines when their feed is open.

## Pricing

```
chance(ends at or above K) = Φ( (ln(S/K) − σ²τ/2) / (σ√τ) )
```

`shared/pricing.js` has the fair chance, the level grid, pick-by-payout, big move and stays calm, Protect plans, implied volatility and plain-language sensitivities. `shared/pmamm.js` ports the pm-AMM quote helpers (price after a swap, amount to reach a price). Run the tests with `npm test`.

## Layout

```
shared/   pricing, assets, safeguards, New York schedule, pm-AMM quotes, receipt verification
bot/      opens, keeps, settles and indexes markets; small web API (Node, @pm-amm/sdk)
app/      the web app (Next.js) with a built-in test wallet
```

## Running it

```bash
npm install
cp .env.example .env      # RPC URLs; PYTH_API_KEY (Pyth Pro) and FRED_API_KEY are optional
npm run wallets           # creates keys/creator.json, keys/keeper.json, keys/gas.json (git-ignored)
npm run fund              # test USDC from the pm-AMM faucet
npm run price             # live prices from Pyth's on-chain feeds
npm run e2e               # one SOL market: open, trade, settle, receipt
npm run bot               # the bot: sampling, settling, keeper, indexer, daily rounds, web API

node bot/scripts/open-round.cjs --kind weekly --deadline 2026-12-07 --dry-run
node bot/scripts/test-settle.cjs --asset BTC   # a 10-minute market to watch settle end to end

npm run dev -w @closeline/app                  # the app on http://localhost:3000
```

Opening a market costs about 0.05 devnet SOL. Get devnet SOL from https://faucet.solana.com.

## Built during the hackathon

All code was written for the Solana Foundation "Perps and Prediction Markets" hackathon, 2–8 December 2026. It uses the pm-AMM program and `@pm-amm/sdk`, Pyth price feeds (on-chain and Pyth Pro), Jupiter's price API, and public Kraken, FRED, Deribit and CoinGecko data.

## Licence

MIT, see [LICENSE](LICENSE).
