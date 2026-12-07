"use strict";

// Pyth Pro (formerly Lazer): latest prices over REST, for feeds the PYTH_API_KEY plan covers.
// Docs: https://docs.pyth.network/api-reference/real-time-prices/latest-price
// Feed ids here are Pyth Pro ids (pyth_lazer_id from https://pyth.dourolabs.app/v1/symbols),
// not the 32-byte ids used on-chain.

const { PYTH_API_KEY } = require("../config.cjs");

const URL_LATEST = "https://pyth-lazer.dourolabs.app/v1/latest_price";

function hasProKey() {
  return Boolean(PYTH_API_KEY);
}

/**
 * { [proId]: { price, conf, publishTime, session } } for each feed id.
 * publishTime is when the feed last changed (a closed market repeats its last price, so this
 * is what the 60-second freshness rule must look at).
 */
async function proLatest(ids) {
  if (!hasProKey()) throw new Error("PYTH_API_KEY is not set");
  const res = await fetch(URL_LATEST, {
    method: "POST",
    headers: { Authorization: `Bearer ${PYTH_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      channel: "fixed_rate@200ms",
      formats: [],
      properties: ["price", "exponent", "confidence", "feedUpdateTimestamp", "marketSession"],
      priceFeedIds: ids,
      parsed: true,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    // The error text can name feeds but never the key; trim it anyway.
    const why = (await res.text().catch(() => "")).slice(0, 120).replaceAll(PYTH_API_KEY, "[key]");
    throw new Error(`Pyth Pro ${res.status}${why ? `: ${why}` : ""}`);
  }
  const body = await res.json();
  const out = {};
  for (const f of body.parsed?.priceFeeds || []) {
    if (f.price == null || f.exponent == null) continue;
    const scale = 10 ** f.exponent;
    const price = Number(f.price) * scale;
    if (!(price > 0)) continue;
    out[f.priceFeedId] = {
      price,
      conf: f.confidence != null ? Number(f.confidence) * scale : 0,
      publishTime: f.feedUpdateTimestamp ? Math.floor(Number(f.feedUpdateTimestamp) / 1e6) : Math.floor(Number(body.parsed.timestampUs) / 1e6),
      session: f.marketSession,
    };
  }
  return out;
}

module.exports = { hasProKey, proLatest };
