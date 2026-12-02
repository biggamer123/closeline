"use strict";

// One place to get the latest price for any asset:
//   1. Pyth's sponsored on-chain account (free) when it is fresh
//   2. otherwise Pyth Hermes, when PYTH_API_KEY is set
// Returns { [assetId]: { price, conf, publishTime, via } | { error } }.

const { MAX_PRICE_AGE_SECS } = require("@closeline/shared");
const { readPrices } = require("./pyth-onchain.cjs");
const { hasKey, hermesLatest } = require("./hermes.cjs");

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
  for (const a of assets.filter((x) => !x.pyth)) out[a.id] = { error: "no price source configured yet" };
  return out;
}

module.exports = { latestPrices };
