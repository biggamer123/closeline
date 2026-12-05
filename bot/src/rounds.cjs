"use strict";

// Plans and opens a round: for each asset, a grid of "ends at or above this level?" markets,
// each seeded at its fair chance and funded with a pool sized by tier.

const S = require("@closeline/shared");
const { latestPrices } = require("./feeds/prices.cjs");
const { sigmaFor } = require("./feeds/vol.cjs");
const store = require("./store.cjs");
const { explain } = require("./client.cjs");

const MIN_LEAD_SECS = S.PM_AMM.minDurationSecs + 120; // the program needs 300 s; keep a margin

/** "weekly-2026-12-07" */
function roundName(kind, deadlineMs) {
  const p = S.nyParts(deadlineMs);
  return `${kind}-${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/** New York 16:00 on a "YYYY-MM-DD" date. */
function deadlineFromDate(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return S.nyTime(y, m, d, 16, 0);
}

function deadlineFor(asset, kind, now) {
  if (kind === "weekly") return S.nextWeeklyDeadline(now);
  if (kind === "daily") return S.nextDailyDeadline(now, { weekdaysOnly: asset.homeMarket === "US_EQUITY" });
  throw new Error(`unknown round kind ${kind}`);
}

/**
 * The markets a round would open. Nothing is sent.
 * Returns { markets: [...], skipped: [{ asset, reason }] }.
 */
async function planRound({ kind, deadlineMs, assetIds, now = Date.now() }) {
  const assets = S.ASSETS.filter((a) => a.rounds.includes(kind) && (!assetIds || assetIds.includes(a.id)));
  const prices = await latestPrices(assets);
  const markets = [];
  const skipped = [];
  for (const a of assets) {
    const deadline = deadlineMs ?? deadlineFor(a, kind, now);
    const tier = S.tierOf(a.tier);
    const win = S.settlementWindow(deadline, tier.windowMins);
    if ((win.marketEndMs - now) / 1000 < MIN_LEAD_SECS) {
      skipped.push({ asset: a.id, reason: "too close to the deadline" });
      continue;
    }
    const p = prices[a.id];
    if (!p || p.error) {
      skipped.push({ asset: a.id, reason: p?.error || "no price" });
      continue;
    }
    const usable = S.priceUsable(p, a.tier, now / 1000);
    if (!usable.ok) {
      skipped.push({ asset: a.id, reason: usable.reason });
      continue;
    }
    const vol = await sigmaFor(a);
    const sigma = S.sigmaNow(a, vol.sigma, now);
    const years = S.yearsBetween(now, deadline);
    const step = S.stepFor(a, sigma, years);
    const maxLevels = kind === "weekly" ? S.MAX_LEVELS.weekly : S.MAX_LEVELS.daily;
    const levels = S.grid({ price: p.price, sigma, years, tier: a.tier, step, maxLevels });
    const poolUsd = kind === "weekly" ? tier.poolUsd : S.SHORT_ROUND_POOL_USD;
    const round = roundName(kind, deadline);
    for (const l of levels) {
      markets.push({
        round,
        kind,
        asset: a.id,
        tier: a.tier,
        level: l.level,
        pct: l.pct,
        fairChance: l.chance,
        initialPriceBps: l.bps,
        name: S.marketName(a, l.level, S.nyLabel(deadline)),
        deadlineMs: deadline,
        windowStartMs: win.start,
        marketEndMs: win.marketEndMs,
        windowMins: tier.windowMins,
        poolUsd,
        priceAtPlan: p.price,
        priceVia: p.via,
        sigma,
        sigmaSource: vol.source,
        stepPct: step,
      });
    }
  }
  return { markets, skipped };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens planned markets that are not already open. Returns { opened, existing, failed }.
 * existingNames: names of markets already on-chain (from chain.listMarkets), so re-runs and
 * server restarts never open the same level twice.
 */
async function openMarkets(client, markets, { log = console.log, existingNames = new Set() } = {}) {
  const result = { opened: [], existing: [], failed: [] };
  for (const m of markets) {
    const already = existingNames.has(m.name) ? m : store.findMarket(m.round, m.asset, m.level);
    if (already) {
      result.existing.push(already);
      continue;
    }
    const durationSecs = Math.floor((m.marketEndMs - Date.now()) / 1000);
    if (durationSecs < MIN_LEAD_SECS) {
      result.failed.push({ ...m, error: "too close to the deadline" });
      continue;
    }
    try {
      const res = await client.send.createMarket({
        name: m.name,
        durationSecs,
        initialPriceBps: m.initialPriceBps,
        depositUsdc: m.poolUsd,
      });
      const record = {
        ...m,
        marketId: res.marketId,
        marketPda: res.marketPda,
        createTx: res.signature,
        openedAt: new Date().toISOString(),
        resolved: false,
      };
      store.saveMarket(record);
      result.opened.push(record);
      log(`opened #${res.marketId} "${m.name}" at ${(m.fairChance * 100).toFixed(1)}%`);
    } catch (e) {
      result.failed.push({ ...m, error: explain(e) });
      log(`FAILED "${m.name}": ${explain(e)}`);
    }
    await sleep(1500); // be gentle with the public RPC
  }
  return result;
}

module.exports = { roundName, deadlineFromDate, planRound, openMarkets };
