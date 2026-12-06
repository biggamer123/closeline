"use strict";

// Backup prices for a settlement window the bot missed (for example, the machine was asleep).
// Uses Kraken 1-minute closes for assets that have a Kraken pair (Kraken serves US servers;
// Binance blocks them). Kraken keeps the last 720 minutes. The receipt says a backup was used.

const TIMEOUT_MS = 15_000;

function krakenPair(asset) {
  return asset.vol?.history?.kind === "kraken" ? asset.vol.history.pair : asset.kraken?.pair || null;
}

/** 1-minute closes inside [startMs, endMs], or null if the asset has no backup source. */
async function backupWindowSamples(asset, startMs, endMs) {
  const pair = krakenPair(asset);
  if (!pair) return null;
  // Start a minute early so the candle already open when the window starts is included.
  const since = Math.floor((startMs - 60_000) / 1000);
  const res = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1&since=${since}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Kraken ${res.status}`);
  const body = await res.json();
  if (body.error?.length) throw new Error(`Kraken: ${body.error.join(", ")}`);
  const key = Object.keys(body.result || {}).find((k) => k !== "last");
  const rows = key ? body.result[key] : [];
  // A candle [openTime, open, high, low, close, ...] counts if it closes inside the window.
  return rows
    .map((k) => ({ closeMs: (Number(k[0]) + 60) * 1000, price: Number(k[4]) }))
    .filter((k) => k.closeMs >= startMs && k.closeMs <= endMs + 1000)
    .map((k) => ({ price: k.price, conf: 0, publishTime: Math.floor(k.closeMs / 1000), at: k.closeMs, via: `kraken ${pair} 1m close` }));
}

function backupLabel(asset) {
  const pair = krakenPair(asset);
  return pair ? `Kraken ${pair} 1-minute closes` : null;
}

module.exports = { backupWindowSamples, backupLabel };
