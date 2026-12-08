"use strict";

// Opens one short market (about 7.5 min of trading, then a 2-minute window) so the
// running bot's sampler and settler can be checked end to end before a real deadline.
//   node bot/scripts/test-settle.cjs [--asset SOL]   (default BTC: its Pyth Pro feed updates many times a
//   second; SOL's on-chain feed updates about once a minute, too slowly to cover a 2-minute test window
//   under rule v3, so a SOL test market is held instead of settled)

const S = require("@closeline/shared");
const { latestPrices } = require("../src/feeds/prices.cjs");
const { openMarkets } = require("../src/rounds.cjs");
const { clientFor } = require("../src/client.cjs");

(async () => {
  const i = process.argv.indexOf("--asset");
  const asset = S.getAsset(i > -1 ? process.argv[i + 1].toUpperCase() : "BTC");
  const p = (await latestPrices([asset]))[asset.id];
  if (p.error) throw new Error(`${asset.id}: ${p.error}`);
  const now = Date.now();
  const marketEndMs = now + 450_000;
  const deadlineMs = marketEndMs + 120_000;
  const level = S.roundLevel(p.price);
  const sigma = asset.vol.fallback;
  const chance = S.fairChance({ price: p.price, level, sigma, years: S.yearsBetween(now, deadlineMs) });
  const market = {
    round: `test-${new Date(now).toISOString().slice(0, 16)}`,
    kind: "test",
    asset: asset.id,
    tier: asset.tier,
    level,
    pct: 0,
    fairChance: chance,
    initialPriceBps: S.toBps(chance),
    name: `TEST ${S.marketName(asset, level, S.nyLabel(deadlineMs))}`.slice(0, 60),
    deadlineMs,
    windowStartMs: marketEndMs,
    marketEndMs,
    windowMins: 2,
    poolUsd: 20,
    priceAtPlan: p.price,
    priceVia: p.via,
    sigma,
    sigmaSource: "fallback",
    stepPct: 0,
  };
  const { client } = clientFor("creator");
  const res = await openMarkets(client, [market]);
  if (!res.opened.length) throw new Error(`not opened: ${res.failed[0]?.error}`);
  console.log(`window ${new Date(marketEndMs).toISOString().slice(11, 19)}–${new Date(deadlineMs).toISOString().slice(11, 19)} UTC; the bot should settle it about 45 s after that`);
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
