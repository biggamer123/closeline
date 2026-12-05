"use strict";

// Sampling and settlement.
// During a settlement window the bot stores fresh prices for each asset. After the deadline
// it averages them, resolves every level of that asset and deadline, collects what the pool
// owes the creator, and writes a public receipt.

const { PublicKey } = require("@solana/web3.js");
const S = require("@closeline/shared");
const store = require("./store.cjs");
const { latestPrices } = require("./feeds/prices.cjs");
const { explain } = require("./client.cjs");
const { backupWindowSamples, backupLabel } = require("./feeds/backup.cjs");

const SETTLE_DELAY_MS = 45_000; // wait a little after the deadline so the last prices are in
const EXPECTED_UPDATE_SECS = 30; // free on-chain Pyth feeds update about every 30 s
const BACKUP_AFTER_MS = 2 * 60_000; // try the backup source this long after the deadline
const WARN_EVERY_MS = 10 * 60_000;
const lastWarn = new Map();

function warn(key, log, msg) {
  const now = Date.now();
  if ((lastWarn.get(key) ?? 0) > now - WARN_EVERY_MS) return;
  lastWarn.set(key, now);
  log(msg);
}

/** Unresolved markets from the on-chain list (see chain.cjs). */
function unresolved(markets) {
  return markets.filter((m) => !m.resolved && m.deadlineMs && !store.receiptExists(m.marketId));
}

/** Groups unresolved markets by asset and deadline: all levels share one set of samples. */
function groups(markets) {
  const out = new Map();
  for (const m of markets) {
    const key = store.samplesKey(m.asset, m.deadlineMs);
    if (!out.has(key)) out.set(key, { key, asset: m.asset, deadlineMs: m.deadlineMs, windowStartMs: m.windowStartMs ?? m.marketEndMs, windowMins: m.windowMins, markets: [] });
    out.get(key).markets.push(m);
  }
  return [...out.values()];
}

/** Store a sample for every asset whose window is open now. */
async function sampleTick(markets, now, log) {
  const live = groups(unresolved(markets)).filter((g) => now >= g.windowStartMs && now <= g.deadlineMs);
  if (!live.length) return 0;
  const assets = [...new Set(live.map((g) => g.asset))].map((id) => S.getAsset(id));
  const prices = await latestPrices(assets);
  let stored = 0;
  for (const g of live) {
    const a = S.getAsset(g.asset);
    const p = prices[g.asset];
    if (!p || p.error) {
      log(`${g.asset}: no sample (${p?.error || "no price"})`);
      continue;
    }
    const ok = S.priceUsable(p, a.tier, now / 1000);
    if (!ok.ok) {
      log(`${g.asset}: sample rejected (${ok.reason})`);
      continue;
    }
    if (store.appendSample(g.key, { price: p.price, conf: p.conf, publishTime: p.publishTime, at: now, via: p.via })) stored++;
  }
  return stored;
}

/** Settle every group whose deadline has passed. */
async function settleTick(client, markets, now, log) {
  const due = groups(unresolved(markets)).filter((g) => now >= g.deadlineMs + SETTLE_DELAY_MS);
  for (const g of due) {
    const a = S.getAsset(g.asset);
    let samples = store.readSamples(g.key).filter((s) => s.at >= g.windowStartMs && s.at <= g.deadlineMs + 5_000);
    let source = a.pyth ? `Pyth ${a.pyth.symbol}` : "Jupiter Price API";
    let usedBackup = false;
    const expected = ((g.windowMins || 15) * 60) / EXPECTED_UPDATE_SECS;
    const needed = Math.max(3, Math.floor(expected / 4));
    if (samples.length < needed) {
      // The bot missed the window. Use a backup history if the asset has one.
      let backup = null;
      if (now >= g.deadlineMs + BACKUP_AFTER_MS) {
        try {
          backup = await backupWindowSamples(a, g.windowStartMs, g.deadlineMs);
        } catch (e) {
          warn(g.key, log, `${g.asset}: backup prices failed (${e.message})`);
        }
      }
      const neededBackup = Math.max(2, Math.floor((g.windowMins || 15) / 2));
      if (backup && backup.length >= neededBackup) {
        log(`${g.asset} ${S.nyLabel(g.deadlineMs)}: only ${samples.length} live samples; using ${backup.length} backup prices (${backupLabel(a)})`);
        samples = backup;
        source = `${backupLabel(a)} (backup: the bot missed the live ${source} samples)`;
        usedBackup = true;
      } else {
        warn(g.key, log, `${g.asset} ${S.nyLabel(g.deadlineMs)}: NOT settling, only ${samples.length} of ${needed} samples and no usable backup. Needs a manual check.`);
        continue;
      }
    }
    const average = samples.reduce((s, x) => s + x.price, 0) / samples.length;
    log(`${g.asset} ${S.nyLabel(g.deadlineMs)}: average of ${samples.length} samples = ${average}`);
    for (const m of g.markets) {
      const pda = new PublicKey(m.marketPda);
      const side = average >= m.level ? "yes" : "no";
      let resolveTx;
      try {
        resolveTx = await client.send.resolveMarket(pda, side);
      } catch (e) {
        const msg = explain(e);
        if (!/AlreadyResolved/i.test(msg)) {
          log(`  #${m.marketId} resolve FAILED: ${msg}`);
          continue;
        }
        resolveTx = "already resolved";
      }
      const residuals = await client.send.claimLpResiduals(pda).catch((e) => `failed: ${explain(e)}`);
      const winnings = await client.send.claimWinnings(pda).catch((e) => `failed: ${explain(e)}`);
      const receipt = {
        marketId: m.marketId,
        marketPda: m.marketPda,
        name: m.name,
        asset: m.asset,
        round: m.round,
        level: m.level,
        deadline: new Date(g.deadlineMs).toISOString(),
        window: { start: new Date(g.windowStartMs).toISOString(), end: new Date(g.deadlineMs).toISOString(), minutes: g.windowMins },
        sampleCount: samples.length,
        average,
        widestConfidence: Math.max(...samples.map((s) => s.conf || 0)),
        source,
        usedBackup,
        result: side,
        resolveTx,
        creatorClaims: { residuals, winnings },
        samples,
        settledAt: new Date().toISOString(),
      };
      store.saveReceipt(m.marketId, receipt);
      m.resolved = true;
      log(`  #${m.marketId} "${m.name}" → ${side.toUpperCase()}`);
    }
  }
  return due.length;
}

module.exports = { sampleTick, settleTick, unresolved };
