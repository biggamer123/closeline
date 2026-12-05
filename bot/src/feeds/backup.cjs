"use strict";

// Backup prices for a settlement window the bot missed (for example, the machine was asleep).
// Uses Binance 1-minute closes for assets that have a Binance symbol. The receipt says so.

const TIMEOUT_MS = 15_000;

/** 1-minute closes inside [startMs, endMs], or null if the asset has no backup source. */
async function backupWindowSamples(asset, startMs, endMs) {
  const sym = asset.vol?.history?.kind === "binance" ? asset.vol.history.symbol : null;
  if (!sym) return null;
  // Start a minute early so the candle already open when the window starts is included.
  const url = `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=1m&startTime=${startMs - 60_000}&endTime=${endMs}&limit=1000`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Binance ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) return null;
  // A candle counts if it closes inside the window.
  return rows
    .filter((k) => k[6] >= startMs && k[6] <= endMs + 1000)
    .map((k) => ({ price: Number(k[4]), conf: 0, publishTime: Math.floor(k[6] / 1000), at: k[6], via: `binance ${sym} 1m close` }));
}

function backupLabel(asset) {
  return asset.vol?.history?.kind === "binance" ? `Binance ${asset.vol.history.symbol} 1-minute closes` : null;
}

module.exports = { backupWindowSamples, backupLabel };
