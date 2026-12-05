"use strict";

// Launch-your-own market: anyone picks an asset, a price level and a deadline, and the bot
// opens that market. The bot stays the creator and settler, so whoever launches a market
// can't decide its result. Safety rules:
//   - only listed assets with a fresh, trustworthy price
//   - deadlines the bot already runs (next daily close, Friday, open rounds) or any whole hour
//     from about an hour to 7 days ahead, as long as the asset's price feed is open then
//   - only levels whose fair chance is inside the tier's limits (no 1¢ long-shots)
//   - the starting price is always the fair chance, never one the launcher picks
//   - rate limits per visitor and per day, and a minimum creator SOL balance

const { LAMPORTS_PER_SOL } = require("@solana/web3.js");
const S = require("@closeline/shared");
const { latestPrices } = require("./feeds/prices.cjs");
const { sigmaFor } = require("./feeds/vol.cjs");
const { openMarkets } = require("./rounds.cjs");
const { devnet } = require("./client.cjs");

const LIMITS = { perVisitorPerHour: 3, perDay: 40, seedUsd: 20, minCreatorSol: 0.2, minLeadSecs: 420, maxCustomDays: 7 };

const visitorLog = new Map(); // visitor -> [times]
let dayKey = "";
let dayCount = 0;

function allowedDeadlines(asset, now, markets) {
  const tier = S.tierOf(asset.tier);
  const out = new Map();
  const add = (ms, kind) => {
    const win = S.settlementWindow(ms, tier.windowMins);
    if ((win.marketEndMs - now) / 1000 >= LIMITS.minLeadSecs && !out.has(ms)) out.set(ms, { ms, label: S.nyLabel(ms), kind });
  };
  if (asset.rounds.includes("daily")) add(S.nextDailyDeadline(now, { weekdaysOnly: asset.homeMarket === "US_EQUITY" }), "daily");
  add(S.nextWeeklyDeadline(now), "weekly");
  for (const m of markets) if (m.asset === asset.id && !m.resolved && !m.test) add(m.deadlineMs, "round");
  return [...out.values()].sort((a, b) => a.ms - b.ms);
}

/** A custom deadline (any whole hour) if it passes the rules, else throws with the reason. */
function customDeadline(asset, ms, now) {
  const tier = S.tierOf(asset.tier);
  if (!Number.isFinite(ms) || ms % 3600e3 !== 0) throw new Error("Custom deadlines are on the hour.");
  const win = S.settlementWindow(ms, tier.windowMins);
  if ((win.marketEndMs - now) / 1000 < LIMITS.minLeadSecs) throw new Error("That deadline is too soon. Pick one at least an hour away.");
  if (ms > now + LIMITS.maxCustomDays * 86400e3) throw new Error("Deadlines can be at most 7 days away.");
  if (!S.isFeedOpen(asset, win.start) || !S.isFeedOpen(asset, ms - 60e3)) {
    throw new Error(`${asset.short}'s price feed is closed at that time, so it couldn't settle. Pick another time.`);
  }
  return { ms, label: S.nyLabel(ms), kind: "custom" };
}

/** The level whose fair chance (of ending at or above it) equals `chance`. */
function levelForChance(price, sigma, years, chance) {
  const v = sigma * Math.sqrt(years);
  const f = (ln) => S.fairChance({ price, level: Math.exp(ln), sigma, years });
  return Math.exp(S.bisect(f, chance, Math.log(price) - 10 * v, Math.log(price) + 10 * v, false));
}

/**
 * Everything the app needs to let someone pick a level: price, volatility, deadlines and level limits.
 * With customMs, that custom deadline is checked and added (or customError says why not).
 */
async function preview(assetId, markets, now = Date.now(), customMs = null) {
  const a = S.getAsset(assetId);
  const p = (await latestPrices([a]))[a.id];
  if (!p || p.error) throw new Error(`${a.short} has no usable price right now (${p?.error || "no price"})`);
  const usable = S.priceUsable(p, a.tier, now / 1000);
  if (!usable.ok) throw new Error(`${a.short} price isn't usable right now (${usable.reason})`);
  const vol = await sigmaFor(a);
  const sigma = S.sigmaNow(a, vol.sigma, now);
  const tier = S.tierOf(a.tier);
  const list = allowedDeadlines(a, now, markets);
  let customError = null;
  if (customMs != null && !list.some((d) => d.ms === customMs)) {
    try {
      list.push(customDeadline(a, customMs, now));
    } catch (e) {
      customError = e.message;
    }
  }
  const deadlines = list.map((d) => {
    const years = S.yearsBetween(now, d.ms);
    return {
      ...d,
      // A higher level means a lower chance, so the max chance gives the lowest level.
      minLevel: S.roundLevel(levelForChance(p.price, sigma, years, tier.maxChance)),
      maxLevel: S.roundLevel(levelForChance(p.price, sigma, years, tier.minChance)),
    };
  });
  return {
    asset: a.id,
    name: a.name,
    short: a.short,
    tier: a.tier,
    price: p.price,
    priceVia: p.via,
    sigma,
    sigmaSource: vol.source,
    limits: { minChance: tier.minChance, maxChance: tier.maxChance },
    seedUsd: LIMITS.seedUsd,
    custom: { minHours: 1, maxDays: LIMITS.maxCustomDays },
    customError,
    deadlines,
  };
}

function checkRate(visitor, now) {
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== dayKey) {
    dayKey = today;
    dayCount = 0;
  }
  if (dayCount >= LIMITS.perDay) throw new Error("Today's launch limit is reached. Try again tomorrow.");
  const recent = (visitorLog.get(visitor) || []).filter((t) => t > now - 3600e3);
  if (recent.length >= LIMITS.perVisitorPerHour) throw new Error("You can launch 3 markets an hour. Try again later.");
  return () => {
    recent.push(now);
    visitorLog.set(visitor, recent);
    dayCount++;
  };
}

/**
 * Opens one market for { asset, level, deadlineMs }. Returns { status: "opened" | "exists", market }.
 * Throws an Error with a plain message when a rule says no.
 */
async function launch({ asset: assetId, level: rawLevel, deadlineMs }, visitor, client, markets, log) {
  const now = Date.now();
  const a = S.getAsset(String(assetId || "").toUpperCase());
  const pv = await preview(a.id, markets, now, Number(deadlineMs));
  if (pv.customError) throw new Error(pv.customError);
  const d = pv.deadlines.find((x) => x.ms === Number(deadlineMs));
  if (!d) throw new Error("That deadline isn't available.");
  const level = S.roundLevel(Number(rawLevel));
  if (!(level > 0)) throw new Error("Enter a price level.");
  if (level < d.minLevel || level > d.maxLevel) {
    throw new Error(`Pick a level between ${d.minLevel} and ${d.maxLevel}. Outside that, the chance is under ${pv.limits.minChance * 100}% or over ${pv.limits.maxChance * 100}%.`);
  }
  const years = S.yearsBetween(now, d.ms);
  const chance = S.fairChance({ price: pv.price, level, sigma: pv.sigma, years });
  if (!S.chanceAllowed(chance, a.tier)) throw new Error("That level is too likely or too unlikely to offer.");

  const name = S.marketName(a, level, d.label);
  const existing = markets.find((m) => m.name === name);
  if (existing) return { status: "exists", market: existing };

  const commit = checkRate(visitor, now);
  const sol = (await devnet().getBalance(client.walletPubkey())) / LAMPORTS_PER_SOL;
  if (sol < LIMITS.minCreatorSol) throw new Error("Launching is paused while the bot tops up. Try again soon.");

  const tier = S.tierOf(a.tier);
  const win = S.settlementWindow(d.ms, tier.windowMins);
  const planned = {
    round: `custom-${new Date(d.ms).toISOString().slice(0, 10)}`,
    kind: "custom",
    asset: a.id,
    tier: a.tier,
    level,
    pct: Number(((level / pv.price - 1) * 100).toFixed(2)),
    fairChance: chance,
    initialPriceBps: S.toBps(chance),
    name,
    deadlineMs: d.ms,
    windowStartMs: win.start,
    marketEndMs: win.marketEndMs,
    windowMins: tier.windowMins,
    poolUsd: LIMITS.seedUsd,
    priceAtPlan: pv.price,
    priceVia: pv.priceVia,
    sigma: pv.sigma,
    sigmaSource: pv.sigmaSource,
    stepPct: 0,
  };
  const res = await openMarkets(client, [planned], { log, existingNames: new Set(markets.map((m) => m.name)) });
  if (!res.opened.length) throw new Error(`Couldn't open the market: ${res.failed[0]?.error || "unknown error"}`);
  commit();
  log(`launched on request: "${name}" at ${(chance * 100).toFixed(1)}%`);
  return { status: "opened", market: res.opened[0] };
}

module.exports = { preview, launch, allowedDeadlines, LIMITS };
