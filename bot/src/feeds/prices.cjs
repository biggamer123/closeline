"use strict";

// One place to get the latest price for any asset. Each asset tries its sources in this order
// and keeps the first fresh price (at most MAX_PRICE_AGE_SECS old):
//   1. Pyth's sponsored on-chain account (free), for assets with `pyth`
//   2. Pyth Pro over REST, for assets with `pythPro`, when PYTH_API_KEY is set
//   3. Kraken's public ticker, for assets with `kraken`
//   4. Jupiter's price API, for assets with `jupiter` (Solana tokens), if liquid enough
// Returns { [assetId]: { price, conf, publishTime, via, ... } | { error } }.

const { MAX_PRICE_AGE_SECS } = require("@closeline/shared");
const { readPrices } = require("./pyth-onchain.cjs");
const { hasProKey, proLatest } = require("./pythpro.cjs");
const { jupiterPrices } = require("./jupiter.cjs");
const { krakenTicker } = require("./kraken.cjs");

const fresh = (p) => p && Date.now() / 1000 - p.publishTime <= MAX_PRICE_AGE_SECS;

async function latestPrices(assets) {
  const out = {};
  const why = Object.fromEntries(assets.map((a) => [a.id, []]));
  const open = (pred) => assets.filter((a) => !out[a.id] && pred(a));

  // 1. Pyth on-chain
  const onchainAssets = open((a) => a.pyth);
  if (onchainAssets.length) {
    try {
      const prices = await readPrices(onchainAssets.map((a) => a.pyth.feedId));
      onchainAssets.forEach((a, i) => {
        const p = prices[i];
        if (fresh(p)) out[a.id] = { ...p, via: "pyth-onchain" };
        else why[a.id].push(p ? `on-chain Pyth price is ${Math.round(Date.now() / 1000 - p.publishTime)}s old` : "no on-chain Pyth price");
      });
    } catch (e) {
      for (const a of onchainAssets) why[a.id].push(`on-chain Pyth: ${e.message}`);
    }
  }

  // 2. Pyth Pro
  const proAssets = open((a) => a.pythPro);
  if (proAssets.length) {
    if (!hasProKey()) for (const a of proAssets) why[a.id].push("PYTH_API_KEY is not set");
    else {
      try {
        const prices = await proLatest(proAssets.map((a) => a.pythPro.id));
        for (const a of proAssets) {
          const p = prices[a.pythPro.id];
          if (fresh(p)) out[a.id] = { ...p, via: "pyth-pro" };
          else why[a.id].push(p ? `Pyth Pro price is ${Math.round(Date.now() / 1000 - p.publishTime)}s old (${p.session})` : "no Pyth Pro price");
        }
      } catch (e) {
        for (const a of proAssets) why[a.id].push(e.message);
      }
    }
  }

  // 3. Kraken
  const krakenAssets = open((a) => a.kraken?.pair);
  if (krakenAssets.length) {
    try {
      const prices = await krakenTicker(krakenAssets.map((a) => a.kraken.pair));
      for (const a of krakenAssets) {
        const p = prices[a.kraken.pair];
        if (p) out[a.id] = { ...p, via: `kraken ${a.kraken.pair}` };
      }
    } catch (e) {
      for (const a of krakenAssets) why[a.id].push(`Kraken: ${e.message}`);
    }
  }

  // 4. Jupiter
  const jupAssets = open((a) => a.jupiter?.mint);
  if (jupAssets.length) {
    try {
      const prices = await jupiterPrices(jupAssets.map((a) => a.jupiter.mint));
      for (const a of jupAssets) {
        const p = prices[a.jupiter.mint];
        if (!p) why[a.id].push("Jupiter has no reliable price");
        else if (p.liquidity < (a.jupiter.minLiquidityUsd ?? 0)) why[a.id].push(`Jupiter liquidity $${Math.round(p.liquidity)} is below the listing minimum`);
        else out[a.id] = { ...p, conf: 0, via: "jupiter" };
      }
    } catch (e) {
      for (const a of jupAssets) why[a.id].push(`Jupiter: ${e.message}`);
    }
  }

  for (const a of assets) if (!out[a.id]) out[a.id] = { error: why[a.id].join("; ") || "no price source configured yet" };
  return out;
}

/** Plain-words name of the source behind a sample's `via`, for receipts. */
function sourceName(asset, via = "") {
  if (via === "pyth-pro") return `Pyth Pro ${asset.pythPro.symbol}`;
  if (via.startsWith("pyth")) return `Pyth ${asset.pyth.symbol}`;
  if (via.startsWith("kraken")) return `Kraken ${asset.kraken?.pair} ticker`;
  if (via === "jupiter") return `Jupiter Price API (${asset.short} token)`;
  return asset.pythPro ? `Pyth Pro ${asset.pythPro.symbol}` : asset.pyth ? `Pyth ${asset.pyth.symbol}` : `Jupiter Price API (${asset.short} token)`;
}

module.exports = { latestPrices, sourceName };
