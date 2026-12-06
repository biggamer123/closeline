"use strict";

// The keeper: keeps every open pool near its fair chance.
//
// Each run, for each market still trading:
//   fair  = chance the asset ends at or above the level, from an averaged price and volatility
//   pool  = the pool's own chance (pm-AMM YES price)
// If they differ by more than KEEPER.driftPoints (3 points), the keeper trades toward fair:
// it first sells tickets it already holds on the overpriced side, otherwise buys the cheap side.
//
// Safety: averaged prices only (Pyth's EMA, or a rolling average for Jupiter-priced assets),
// skip any price that is stale or has a wide confidence band, at most $25 a trade and
// KEEPER.maxSpendPerHourUsd net spend per hour, never trade in the last 10 minutes before
// trading stops, and never chase prices below 2% or above 98%.

const { PublicKey } = require("@solana/web3.js");
const { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = require("@solana/spl-token");
const S = require("@closeline/shared");
const { marketState, quoteSwap, minOutput, amountToReach, fetchMarkets } = require("@closeline/shared/pmamm");
const { latestPrices } = require("./feeds/prices.cjs");
const { sigmaFor } = require("./feeds/vol.cjs");
const { explain } = require("./client.cjs");

const MAX_TRADE_RAW = 25 * 1e6;
const STOP_BEFORE_END_SECS = 10 * 60;
const TARGET_FLOOR = 0.02;
const TARGET_CAP = 0.98;
const SIGMA_TTL_MS = 30 * 60_000;
const ROLLING_MS = 5 * 60_000;

const sigmaCache = new Map(); // assetId -> { at, sigma }
const rolling = new Map(); // assetId -> [{ t, price }] for assets without an EMA
let spendLog = []; // [{ t, usd }] positive = spent, negative = received

function netSpendLastHour(now) {
  spendLog = spendLog.filter((x) => x.t > now - 3600e3);
  return spendLog.reduce((s, x) => s + x.usd, 0);
}

async function sigmaOf(asset, now) {
  const c = sigmaCache.get(asset.id);
  if (c && now - c.at < SIGMA_TTL_MS) return c.sigma;
  const v = await sigmaFor(asset);
  sigmaCache.set(asset.id, { at: now, sigma: v.sigma });
  return v.sigma;
}

/** An averaged reference price: Pyth's EMA when there is one, else a 5-minute rolling average. */
function averagedPrice(asset, p, now) {
  if (p.emaPrice > 0) return p.emaPrice;
  const pts = (rolling.get(asset.id) || []).filter((x) => x.t > now - ROLLING_MS);
  pts.push({ t: now, price: p.price });
  rolling.set(asset.id, pts);
  if (pts.length < 3) return null; // not enough history yet
  return pts.reduce((s, x) => s + x.price, 0) / pts.length;
}

/** The keeper's ticket balances by mint, in raw units. */
async function holdings(connection, owner) {
  const map = new Map();
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const res = await connection.getParsedTokenAccountsByOwner(owner, { programId });
    for (const { account } of res.value) {
      const info = account.data.parsed.info;
      const raw = Number(info.tokenAmount.amount || 0);
      if (raw > 0) map.set(info.mint, (map.get(info.mint) || 0) + raw);
    }
  }
  return map;
}

/**
 * One keeper run. `markets` is the on-chain list (chain.cjs). Returns the trades made.
 * With dryRun, decides but doesn't trade.
 */
async function keeperTick(client, markets, log, { dryRun = false, now = Date.now() } = {}) {
  const open = markets.filter((m) => !m.resolved && !m.test && (m.marketEndMs - now) / 1000 > STOP_BEFORE_END_SECS);
  if (!open.length) return [];
  const assets = [...new Set(open.map((m) => m.asset))].map((id) => S.getAsset(id));
  const prices = await latestPrices(assets);
  const accounts = await fetchMarkets(client, open.map((m) => new PublicKey(m.marketPda)));
  const held = await holdings(client.provider.connection, client.walletPubkey());
  const trades = [];

  // One averaged reference price and volatility per asset (only usable, fresh prices).
  const refs = new Map();
  for (const a of assets) {
    const p = prices[a.id];
    if (!p || p.error || !S.priceUsable(p, a.tier, now / 1000).ok) continue;
    const ref = averagedPrice(a, p, now);
    if (ref) refs.set(a.id, { ref, sigma: S.sigmaNow(a, await sigmaOf(a, now), now) });
  }

  // Every pool that is out of line, biggest gap first.
  const candidates = [];
  for (const [i, m] of open.entries()) {
    const acc = accounts[i];
    const r = refs.get(m.asset);
    if (!acc || !r) continue;
    const fair = S.fairChance({ price: r.ref, level: m.level, sigma: r.sigma, years: S.yearsBetween(now, m.deadlineMs) });
    const pool = marketState(acc, Math.floor(now / 1000)).price;
    const target = Math.min(TARGET_CAP, Math.max(TARGET_FLOOR, fair));
    // Act only beyond the drift band, and not to chase prices past 2% / 98%.
    if (Math.abs(fair - pool) <= S.KEEPER.driftPoints || Math.abs(target - pool) <= S.KEEPER.driftPoints) continue;
    candidates.push({ m, acc, fair, pool, target });
  }
  candidates.sort((x, y) => Math.abs(y.target - y.pool) - Math.abs(x.target - x.pool));

  for (const { m, acc, fair, pool, target } of candidates) {
    // Pool too low → raise it (sell held NO, else buy YES). Pool too high → lower it (sell held YES, else buy NO).
    const raise = target > pool;
    const heldSell = held.get((raise ? acc.noMint : acc.yesMint).toBase58()) || 0;
    let dir;
    let max;
    if (heldSell > 0) {
      dir = raise ? "noToUsdc" : "yesToUsdc";
      max = heldSell;
    } else {
      const budgetLeft = S.KEEPER.maxSpendPerHourUsd - netSpendLastHour(now);
      if (budgetLeft <= 1) {
        log(`keeper: hourly budget used up; ${m.name} stays at ${(pool * 100).toFixed(1)}% (fair ${(fair * 100).toFixed(1)}%)`);
        continue;
      }
      dir = raise ? "usdcToYes" : "usdcToNo";
      max = Math.min(MAX_TRADE_RAW, Math.floor(budgetLeft * 1e6));
    }
    const { amount, reaches } = amountToReach(acc, dir, target, max, Math.floor(now / 1000));
    if (amount < 100_000) continue; // under $0.10: not worth a transaction

    const q = quoteSwap(acc, dir, amount, Math.floor(now / 1000));
    const line = `${m.name}: pool ${(pool * 100).toFixed(1)}% vs fair ${(fair * 100).toFixed(1)}% → ${dir} ${(amount / 1e6).toFixed(2)}${reaches ? "" : " (capped)"}`;
    if (dryRun) {
      trades.push({ market: m.name, dir, amount, pool, fair, dryRun: true });
      log(`keeper (dry run): ${line}`);
      continue;
    }
    try {
      const sig = await client.send.swap(new PublicKey(m.marketPda), dir, amount, minOutput(q, S.KEEPER.slippageBps));
      const usd = dir.startsWith("usdc") ? amount / 1e6 : -q.out / 1e6;
      spendLog.push({ t: now, usd });
      if (!dir.startsWith("usdc")) held.set((raise ? acc.noMint : acc.yesMint).toBase58(), heldSell - amount);
      trades.push({ market: m.name, dir, amount, pool, fair, sig });
      log(`keeper: ${line} (tx ${sig.slice(0, 12)}…)`);
    } catch (e) {
      log(`keeper: ${m.name} trade failed: ${explain(e)}`);
    }
  }
  return trades;
}

module.exports = { keeperTick };
