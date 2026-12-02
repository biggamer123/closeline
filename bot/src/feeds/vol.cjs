"use strict";

// Starting volatility for each asset, from free public sources:
//   FRED      VIX (SPY) and GVZ (gold) implied volatility, and EUR/USD daily closes
//   Deribit   DVOL for BTC
//   Binance   daily closes for SOL and JUP (realized volatility)
// Any failure falls back to the asset's fixed number, and the result says which was used.

const { realizedVol } = require("@closeline/shared");

const TIMEOUT_MS = 15_000;

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res;
}

/** FRED series as [{ date, value }], skipping blank days. No API key needed for the CSV download. */
async function fredSeries(series) {
  const text = await (await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(series)}`)).text();
  return text
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split(","))
    .filter(([, v]) => v && v !== "." && !Number.isNaN(Number(v)))
    .map(([date, v]) => ({ date, value: Number(v) }));
}

/** Latest Deribit DVOL close for a currency, in percent. */
async function deribitDvol(currency) {
  const end = Date.now();
  const start = end - 6 * 3600e3;
  const url = `https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=${currency}&start_timestamp=${start}&end_timestamp=${end}&resolution=3600`;
  const body = await (await get(url)).json();
  const rows = body?.result?.data;
  if (!rows?.length) throw new Error("no DVOL data");
  return rows.at(-1)[4];
}

/** Last `days` daily closes from Binance, oldest first. */
async function binanceCloses(symbol, days = 31) {
  const rows = await (await get(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=1d&limit=${days}`)).json();
  if (!Array.isArray(rows)) throw new Error(`Binance: ${JSON.stringify(rows).slice(0, 80)}`);
  return rows.map((k) => Number(k[4]));
}

/** Daily prices from CoinGecko's free API (no key), oldest first. */
async function coingeckoCloses(id, days = 30) {
  const body = await (await get(`https://api.coingecko.com/api/v3/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}&interval=daily`)).json();
  if (!Array.isArray(body.prices)) throw new Error("CoinGecko: no prices");
  return body.prices.map((p) => p[1]);
}

/** { sigma, source, asOf } for one asset. */
async function sigmaFor(asset) {
  const v = asset.vol;
  try {
    if (v.source === "fred") {
      const last = (await fredSeries(v.series)).at(-1);
      return { sigma: last.value / 100, source: `FRED ${v.series}`, asOf: last.date };
    }
    if (v.source === "deribit-dvol") {
      return { sigma: (await deribitDvol(v.currency)) / 100, source: `Deribit DVOL ${v.currency}`, asOf: new Date().toISOString() };
    }
    if (v.source === "realized" && v.history?.kind === "binance") {
      const sigma = realizedVol(await binanceCloses(v.history.symbol), 365);
      if (sigma) return { sigma, source: `30-day realized (Binance ${v.history.symbol})`, asOf: new Date().toISOString() };
    }
    if (v.source === "realized" && v.history?.kind === "coingecko") {
      const sigma = realizedVol(await coingeckoCloses(v.history.id), 365);
      if (sigma) return { sigma, source: `30-day realized (CoinGecko ${v.history.id})`, asOf: new Date().toISOString() };
    }
    if (v.source === "realized" && v.history?.kind === "fred") {
      const rows = (await fredSeries(v.history.series)).slice(-31);
      const sigma = realizedVol(rows.map((r) => r.value), 252);
      if (sigma) return { sigma, source: `30-day realized (FRED ${v.history.series})`, asOf: rows.at(-1).date };
    }
  } catch (e) {
    return { sigma: v.fallback, source: `fallback (${e.message})`, asOf: null };
  }
  return { sigma: v.fallback, source: "fallback", asOf: null };
}

module.exports = { fredSeries, deribitDvol, binanceCloses, coingeckoCloses, sigmaFor };
