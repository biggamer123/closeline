"use strict";

// One place to get the latest price for any asset:
//   1. Pyth's sponsored on-chain account (free) when it is fresh
//   2. otherwise Pyth Hermes, when PYTH_API_KEY is set
//   3. Kraken's public ticker for assets that list a Kraken pair (BTC, EUR/USD) when 1 and 2 fail
//   4. Jupiter's price API for assets with no Pyth feed (pre-IPO tokens), if liquid enough
// Returns { [assetId]: { price, conf, publishTime, via } | { error } }.

const { MAX_PRICE_AGE_SECS } = require("@closeline/shared");
const { readPrices } = require("./pyth-onchain.cjs");
const { hasKey, hermesLatest } = require("./hermes.cjs");
const { jupiterPrices } = require("./jupiter.cjs");
const { krakenTicker } = require("./kraken.cjs");

async function latestPrices(assets) {
  const out = {};
  const withPyth = assets.filter((a) => a.pyth);
  const now = Date.now() / 1000;
  const onchain = await readPrices(withPyth.map((a) => a.pyth.feedId));
  const needHermes = [];
  withPyth.forEach((a, i) => {
    const p = onchain[i];
    if (p && now - p.publishTime <= MAX_PRICE_AGE_SECS) out[a.id] = { ...p, via: "pyth-onchain" };
    else needHermes.push(a);
  });
  if (needHermes.length && hasKey()) {
    try {
      const h = await hermesLatest(needHermes.map((a) => a.pyth.feedId));
      for (const a of needHermes) out[a.id] = h[a.pyth.feedId] ? { ...h[a.pyth.feedId], via: "pyth-hermes" } : { error: "no Hermes price" };
    } catch (e) {
      for (const a of needHermes) out[a.id] = { error: e.message };
    }
  } else {
    for (const a of needHermes) out[a.id] = { error: "on-chain price is stale and PYTH_API_KEY is not set" };
  }
  // Kraken fills in for Pyth feeds that aren't fresh (no API key yet).
  const needKraken = withPyth.filter((a) => out[a.id]?.error && a.kraken?.pair);
  if (needKraken.length) {
    try {
      const k = await krakenTicker(needKraken.map((a) => a.kraken.pair));
      for (const a of needKraken) if (k[a.kraken.pair]) out[a.id] = { ...k[a.kraken.pair], via: `kraken ${a.kraken.pair}` };
    } catch (e) {
      for (const a of needKraken) out[a.id] = { error: `${out[a.id].error}; Kraken: ${e.message}` };
    }
  }

  const withJupiter = assets.filter((a) => !a.pyth && a.jupiter?.mint);
  if (withJupiter.length) {
    try {
      const j = await jupiterPrices(withJupiter.map((a) => a.jupiter.mint));
      for (const a of withJupiter) {
        const p = j[a.jupiter.mint];
        if (!p) out[a.id] = { error: "Jupiter has no reliable price" };
        else if (p.liquidity < (a.jupiter.minLiquidityUsd ?? 0)) out[a.id] = { error: `liquidity $${Math.round(p.liquidity)} is below the listing minimum` };
        else out[a.id] = { ...p, conf: 0, via: "jupiter" };
      }
    } catch (e) {
      for (const a of withJupiter) out[a.id] = { error: e.message };
    }
  }
  for (const a of assets.filter((x) => !x.pyth && !x.jupiter?.mint)) out[a.id] = { error: "no price source configured yet" };
  return out;
}

module.exports = { latestPrices };
