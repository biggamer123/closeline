"use strict";

// Pyth Hermes: latest prices for any feed. Needs PYTH_API_KEY (free trial at Pyth Terminal).
const { HERMES_URL, PYTH_API_KEY } = require("../config.cjs");

function hasKey() {
  return Boolean(PYTH_API_KEY);
}

/** Latest prices for feed ids, as { [feedId]: { price, conf, publishTime } }. */
async function hermesLatest(feedIds) {
  if (!hasKey()) throw new Error("PYTH_API_KEY is not set");
  const qs = feedIds.map((id) => `ids[]=${id}`).join("&");
  const res = await fetch(`${HERMES_URL}/v2/updates/price/latest?${qs}&parsed=true`, {
    headers: { Authorization: `Bearer ${PYTH_API_KEY}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Hermes ${res.status}`);
  const body = await res.json();
  const out = {};
  for (const p of body.parsed || []) {
    const scale = 10 ** p.price.expo;
    const emaScale = p.ema_price ? 10 ** p.ema_price.expo : 0;
    out[p.id] = { price: Number(p.price.price) * scale, conf: Number(p.price.conf) * scale, publishTime: p.price.publish_time, emaPrice: p.ema_price ? Number(p.ema_price.price) * emaScale : undefined };
  }
  return out;
}

module.exports = { hasKey, hermesLatest };
