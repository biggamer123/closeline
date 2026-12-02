"use strict";

// Jupiter Price API v3 (no key needed for light use: about one request every 2 seconds).
// Used for assets with no Pyth feed, such as PreStocks pre-IPO tokens.

const URL_BASE = "https://api.jup.ag/price/v3";

/** Prices by mint: { [mint]: { price, liquidity, publishTime } }. Mints with no reliable price are left out. */
async function jupiterPrices(mints) {
  const res = await fetch(`${URL_BASE}?ids=${mints.join(",")}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Jupiter ${res.status}`);
  const body = await res.json();
  const now = Math.floor(Date.now() / 1000);
  const out = {};
  for (const mint of mints) {
    const p = body[mint];
    if (p && p.usdPrice > 0) out[mint] = { price: p.usdPrice, liquidity: p.liquidity ?? 0, publishTime: now };
  }
  return out;
}

module.exports = { jupiterPrices };
