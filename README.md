# Closeline

Price tickets on any asset with a price feed, built on the [pm-AMM](https://predict-pm-amm.dev/) on Solana devnet.

A ticket pays $1 if the price ends past the level you pick, so its price is the chance and the most you can lose is what you paid. Holders **protect** what they own, others **earn** by insuring them, and traders **trade** direction, big moves or calm. Every result settles on an averaged Pyth price with a public receipt.

> Devnet and test USDC only. Nothing here is real money.

## Layout

```
shared/   pricing, asset settings, safeguards, New York schedule, pm-AMM quote helpers
bot/      opens, keeps and settles markets (Node, CommonJS, @pm-amm/sdk)
app/      the web app (Next.js), coming next
```

## Assets

| Asset | Tier | Price source | Starting volatility | Grid step |
|---|---|---|---|---|
| SOL | A | Pyth SOL/USD | past moves | 5% |
| SPY (S&P 500 fund) | A | Pyth SPY | VIX | 1% |
| BTC | A | Pyth BTC/USD | Deribit DVOL | 2.5% |
| Gold | A | Pyth XAU/USD | GVZ | 1% |
| EUR/USD | A | Pyth EUR/USD | past moves | 0.5% |
| JUP | B | Pyth JUP/USD | past moves | 5% |
| NVDAx | B | Pyth NVDAX/USD | past moves | 2.5% |
| OpenAI (PreStocks pre-IPO token) | C | Jupiter price API | past moves (CoinGecko) | 5% |

Tiers set the safeguards: levels are only offered where the fair chance is 3–97% (A), 5–95% (B) or 10–90% (C), and settlement averages Pyth over 15, 30 or 60 minutes.

## Pricing

```
chance(ends at or above K) = Φ( (ln(S/K) − σ²τ/2) / (σ√τ) )
```

`shared/pricing.js` has the fair chance, the level grid, pick-by-payout, big move and stays calm, Protect plans, implied volatility (the fear gauge) and plain-language sensitivities. Run the tests with `npm test`.

## Running the bot

```bash
npm install
cp .env.example .env      # add keys if you have them
npm run wallets           # creates keys/creator.json and keys/keeper.json (git-ignored)
npm run fund              # 1,000 test USDC per wallet from the pm-AMM faucet
npm run price             # live prices from Pyth's on-chain feeds
npm run e2e               # one SOL market: open, trade, settle, receipt
```

Opening a market costs about 0.05 devnet SOL. The public devnet airdrop is closed, so get devnet SOL from https://faucet.solana.com or the hackathon organisers.

## Built during the hackathon

All code was written for the Solana Foundation "Perps and Prediction Markets" hackathon, 2–8 December 2026. It uses the pm-AMM program and `@pm-amm/sdk`, Pyth price feeds, and a JavaScript port of the official pm-AMM quote helpers.

## Licence

MIT
