"use strict";

// Kraken's public ticker: last trade, best bid and ask. No key needed, serves US servers.
// Used for assets whose free Pyth feed isn't fresh (BTC, EUR/USD) until a Pyth API key is set.

async function onePair(pair, tries = 2) {
  try {
    return await fetchPair(pair);
  } catch (e) {
    if (tries <= 1) throw e;
    await new Promise((r) => setTimeout(r, 1000));
    return onePair(pair, tries - 1);
  }
}

async function fetchPair(pair) {
  const res = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${pair}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Kraken ${res.status}`);
  const body = await res.json();
  if (body.error?.length) throw new Error(`Kraken: ${body.error.join(", ")}`);
  // Kraken renames pairs in its reply (XBTUSD → XXBTZUSD), so ask for one pair at a time.
  const results = Object.values(body.result || {});
  if (results.length !== 1) throw new Error(`Kraken: expected 1 result for ${pair}, got ${results.length}`);
  const r = results[0];
  const bid = Number(r.b[0]);
  const ask = Number(r.a[0]);
  const price = Number(r.c[0]);
  if (!(price > 0)) throw new Error(`Kraken: bad price for ${pair}`);
  return { price, conf: (ask - bid) / 2, publishTime: Math.floor(Date.now() / 1000) };
}

/** { [pair]: { price, conf, publishTime } } where conf is half the bid-ask spread. */
async function krakenTicker(pairs) {
  const rows = await Promise.all(pairs.map(onePair));
  return Object.fromEntries(pairs.map((p, i) => [p, rows[i]]));
}

module.exports = { krakenTicker };
