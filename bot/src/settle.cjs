"use strict";

// Sampling and settlement (rule v3, shared/settlement.js).
// During a settlement window the bot stores fresh prices for each asset. After the deadline it
// runs the same coverage check Verify runs. If the prices published in the window cover it, it
// averages them, resolves every level of that asset and deadline, collects what the pool owes the
// creator, and writes a public receipt. If they don't, it tries the backup history, then the next
// full windows after the deadline, and otherwise holds the market for a manual check.

const { PublicKey, Transaction, TransactionInstruction } = require("@solana/web3.js");
const { MEMO_PROGRAM_ID, receiptHash, memoText } = require("@closeline/shared/verify");
const S = require("@closeline/shared");
const store = require("./store.cjs");
const { latestPrices, sourceName } = require("./feeds/prices.cjs");
const { explain } = require("./client.cjs");
const { backupWindowSamples, backupLabel } = require("./feeds/backup.cjs");

const SETTLE_DELAY_MS = 45_000; // wait a little after a window closes so the last prices are in
const BACKUP_AFTER_MS = 2 * 60_000; // try the backup source this long after the deadline
const WARN_EVERY_MS = 10 * 60_000;
const lastWarn = new Map();
const backups = new Map(); // group key -> backup prices (or null once given up)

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

const windowMs = (g) => (g.windowMins || 15) * 60e3;

/** Store a sample for every asset whose window is open now. */
async function sampleTick(markets, now, log) {
  // Keep sampling after the deadline while a market is unsettled: if the scheduled window had a
  // gap, rule v3 settles on the next full window, up to MAX_EXTRA_WINDOWS of them.
  const live = groups(unresolved(markets)).filter((g) => now >= g.windowStartMs && now <= g.deadlineMs + S.MAX_EXTRA_WINDOWS * windowMs(g) + SETTLE_DELAY_MS);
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

/** The rule v3 plan for a group, fetching the backup history when the plan asks for it. */
async function planFor(g, a, now, log) {
  const args = {
    startMs: g.windowStartMs,
    deadlineMs: g.deadlineMs,
    windowMs: windowMs(g),
    live: store.readSamples(g.key),
    hasBackup: Boolean(backupLabel(a)),
    backup: backups.get(g.key),
    nowMs: now,
    settleDelayMs: SETTLE_DELAY_MS,
    backupAfterMs: BACKUP_AFTER_MS,
  };
  let plan = S.settlementPlan(args);
  if (plan.action !== "fetch-backup") return plan;
  try {
    const b = await backupWindowSamples(a, g.windowStartMs, g.deadlineMs);
    backups.set(g.key, b && b.length ? b : null);
  } catch (e) {
    warn(`${g.key}:backup`, log, `${g.asset}: backup prices failed (${e.message})`);
    // Kraken keeps 12 hours, so keep retrying until the first extra window has closed.
    if (now < g.deadlineMs + windowMs(g)) return { action: "wait", reason: "backup history failed; retrying" };
    backups.set(g.key, null);
  }
  return S.settlementPlan({ ...args, backup: backups.get(g.key) });
}

/** Settle every group whose deadline has passed. */
async function settleTick(client, markets, now, log) {
  const due = groups(unresolved(markets)).filter((g) => now >= g.deadlineMs + SETTLE_DELAY_MS);
  for (const g of due) {
    const a = S.getAsset(g.asset);
    const plan = await planFor(g, a, now, log);
    if (plan.action === "wait") {
      if (now >= g.deadlineMs + BACKUP_AFTER_MS) warn(g.key, log, `${g.asset} ${S.nyLabel(g.deadlineMs)}: not settled yet: ${plan.reason}`);
      continue;
    }
    if (plan.action === "hold") {
      warn(`${g.key}:hold`, log, `${g.asset} ${S.nyLabel(g.deadlineMs)}: HELD, not settling: ${plan.reason}. Needs a manual check.`);
      for (const m of g.markets) store.saveHold(m.marketId, { marketId: String(m.marketId), name: m.name, asset: m.asset, level: m.level, deadline: new Date(g.deadlineMs).toISOString(), reason: plan.reason, scheduled: { ...plan.scheduled, samples: undefined, prices: plan.scheduled.samples.length }, heldAt: new Date(now).toISOString() });
      continue;
    }
    const samples = plan.samples;
    const usedBackup = plan.how === "backup";
    // Name the sources the samples actually came from (Pyth on-chain, Pyth Pro, Kraken or Jupiter).
    // Each sample also keeps its own `via` in the receipt, so a mixed window is visible line by line.
    let source = [...new Set(samples.map((x) => sourceName(a, x.via)))].join(" + ");
    if (usedBackup) source = `${backupLabel(a)} (backup: the live prices had a gap)`;
    if (plan.how === "next-window") source += ` (next full window: the scheduled one had a gap)`;
    const average = samples.reduce((s, x) => s + x.price, 0) / samples.length;
    log(`${g.asset} ${S.nyLabel(g.deadlineMs)}: ${plan.how} window, average of ${samples.length} prices = ${average}`);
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
        window: { start: new Date(plan.window.startMs).toISOString(), end: new Date(plan.window.endMs).toISOString(), minutes: g.windowMins },
        source,
        samples,
        average,
        result: side,
        // Only when the scheduled window's live prices were not used: what they were and why.
        scheduled: plan.how === "live" ? undefined : plan.scheduled,
      };
      const hash = await receiptHash(core);
      const memo = memoText(core, hash, S.RULE_VERSION);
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
        version: S.RULE_VERSION,
        ...core,
        round: m.round,
        sampleCount: samples.length,
        widestConfidence: Math.max(...samples.map((s) => s.conf || 0)),
        usedBackup,
        settledOn: plan.how,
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
