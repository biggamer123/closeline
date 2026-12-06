"use strict";

// Sampling and settlement.
// During a settlement window the bot stores fresh prices for each asset. After the deadline
// it averages them, resolves every level of that asset and deadline, collects what the pool
// owes the creator, and writes a public receipt.

const { PublicKey, Transaction, TransactionInstruction } = require("@solana/web3.js");
const { MEMO_PROGRAM_ID, receiptHash, memoText } = require("@closeline/shared/verify");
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
    // Pyth samples carry their on-chain source (price account and posted slot) for checking later.
    const sample = { price: p.price, conf: p.conf, publishTime: p.publishTime, at: now, via: p.via };
    if (p.account) sample.account = p.account;
    if (p.postedSlot) sample.slot = p.postedSlot;
    if (store.appendSample(g.key, sample)) stored++;
  }
  return stored;
}

/**
 * Resolve a market and, in the same transaction, write the receipt's fingerprint on-chain
 * (Memo program), so the published receipt can be checked against what was decided at the time.
 */
async function resolveWithStamp(client, pda, side, memo) {
  const resolveIx = await client.ix.resolveMarket({ signer: client.walletPubkey(), market: pda, side });
  const memoIx = new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from(memo, "utf8") });
  return client.provider.sendAndConfirm(new Transaction().add(memoIx, resolveIx));
}

/** Settle every group whose deadline has passed. */
async function settleTick(client, markets, now, log) {
  const due = groups(unresolved(markets)).filter((g) => now >= g.deadlineMs + SETTLE_DELAY_MS);
  for (const g of due) {
    const a = S.getAsset(g.asset);
    let samples = store.readSamples(g.key).filter((s) => s.at >= g.windowStartMs && s.at <= g.deadlineMs + 5_000);
    // Name the sources the samples actually came from (Pyth on-chain, Pyth Hermes, Kraken or Jupiter).
    // Each sample also keeps its own `via` in the receipt, so a mixed window is visible line by line.
    const sourceName = (via) => (via?.startsWith("kraken") ? `Kraken ${a.kraken?.pair} ticker` : via === "jupiter" ? "Jupiter Price API" : a.pyth ? `Pyth ${a.pyth.symbol}` : "Jupiter Price API");
    let source = [...new Set((samples.length ? samples : [{}]).map((x) => sourceName(x.via)))].join(" + ");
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
      // Everything decided before the settlement transaction; its fingerprint goes on-chain.
      const core = {
        marketId: String(m.marketId),
        marketPda: m.marketPda,
        name: m.name,
        asset: m.asset,
        level: m.level,
        deadline: new Date(g.deadlineMs).toISOString(),
        window: { start: new Date(g.windowStartMs).toISOString(), end: new Date(g.deadlineMs).toISOString(), minutes: g.windowMins },
        source,
        samples,
        average,
        result: side,
      };
      const hash = await receiptHash(core);
      const memo = memoText(core, hash);
      let resolveTx;
      try {
        resolveTx = await resolveWithStamp(client, pda, side, memo);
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
        version: 2,
        ...core,
        round: m.round,
        sampleCount: samples.length,
        widestConfidence: Math.max(...samples.map((s) => s.conf || 0)),
        usedBackup,
        hash,
        memo,
        resolveTx,
        creatorClaims: { residuals, winnings },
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
