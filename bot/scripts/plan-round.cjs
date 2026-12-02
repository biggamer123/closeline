"use strict";

// Shows the markets the bot would open for the next weekly round, without opening anything.
// For every asset: price, volatility and its source, deadline, and each level with its fair chance.
// Usage: node bot/scripts/plan-round.cjs [--round weekly|daily]

const S = require("@closeline/shared");
const { latestPrices } = require("../src/feeds/prices.cjs");
const { sigmaFor } = require("../src/feeds/vol.cjs");

const round = process.argv.includes("--round") ? process.argv[process.argv.indexOf("--round") + 1] : "weekly";

(async () => {
  const now = Date.now();
  const assets = S.ASSETS.filter((a) => a.rounds.includes(round));
  const prices = await latestPrices(assets);
  let markets = 0;
  let poolUsd = 0;
  for (const a of assets) {
    const deadline =
      round === "weekly" ? S.nextWeeklyDeadline(now) : S.nextDailyDeadline(now, { weekdaysOnly: a.homeMarket === "US_EQUITY" });
    const tier = S.tierOf(a.tier);
    const win = S.settlementWindow(deadline, tier.windowMins);
    const p = prices[a.id];
    const vol = await sigmaFor(a);
    const sigma = S.sigmaNow(a, vol.sigma, now);
    console.log(`\n${a.id} · tier ${a.tier} · deadline ${S.nyLabel(deadline)} · trading stops ${S.nyLabel(win.marketEndMs)}`);
    console.log(`  volatility ${(sigma * 100).toFixed(1)}% (${vol.source}${sigma !== vol.sigma ? ", raised: home market shut" : ""})`);
    if (!p || p.error) {
      console.log(`  price: not available (${p?.error}) → no markets`);
      continue;
    }
    const years = S.yearsBetween(now, deadline);
    const maxLevels = round === "weekly" ? S.MAX_LEVELS.weekly : S.MAX_LEVELS.daily;
    const levels = S.grid({ price: p.price, sigma, years, tier: a.tier, step: S.stepFor(a, sigma, years), maxLevels });
    const pool = round === "weekly" ? tier.poolUsd : S.SHORT_ROUND_POOL_USD;
    console.log(`  price ${p.price.toPrecision(6)} via ${p.via} · typical move ${(S.typicalMove({ sigma, years }) * 100).toFixed(1)}% · ${levels.length} levels × $${pool}`);
    for (const l of levels) {
      const name = S.marketName(a, l.level, S.nyLabel(deadline));
      console.log(`    ${(l.pct >= 0 ? "+" : "") + l.pct}%`.padEnd(12) + `${String(l.level).padEnd(12)} ${(l.chance * 100).toFixed(1).padStart(5)}%  "${name}"`);
    }
    markets += levels.length;
    poolUsd += levels.length * pool;
  }
  console.log(`\n${round} round: ${markets} markets, $${poolUsd} of test USDC in pools, about ${(markets * 0.05).toFixed(2)} devnet SOL to open`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
