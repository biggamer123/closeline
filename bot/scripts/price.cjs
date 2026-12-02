"use strict";

// Prints the live price of every asset that has a free on-chain Pyth feed.
const { ASSETS, priceUsable } = require("@closeline/shared");
const { readPrices } = require("../src/feeds/pyth-onchain.cjs");

(async () => {
  const withPyth = ASSETS.filter((a) => a.pyth);
  const prices = await readPrices(withPyth.map((a) => a.pyth.feedId));
  const now = Date.now() / 1000;
  for (const [i, a] of withPyth.entries()) {
    const p = prices[i];
    if (!p) {
      console.log(`${a.id.padEnd(7)} no free on-chain feed (needs Hermes + API key)`);
      continue;
    }
    const age = Math.round(now - p.publishTime);
    const usable = priceUsable(p, a.tier, now);
    console.log(
      `${a.id.padEnd(7)} ${p.price.toPrecision(6).padStart(12)}  ±${p.conf.toPrecision(2)}  ${age}s old  ${usable.ok ? "ok" : usable.reason}  ${p.account}`,
    );
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
