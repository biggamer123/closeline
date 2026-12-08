"use strict";

// Settlement rule v3: which prices decide a market, and what happens when the price feed has gaps.
// The bot runs this before it declares a winner, and Verify runs the same code afterwards.
//
//   1. The scheduled window is the last W minutes before the deadline (15, 30 or 60 by tier).
//   2. A price counts only if it was PUBLISHED inside the window (its own publish time, not the
//      time the bot read it). Rule v2 counted any price the bot read inside the window if it was
//      under 60 s old, so a window could start with a price published up to 60 s earlier.
//   3. Coverage: the counted prices must cover the whole window, with no gap longer than
//      min(2 minutes, W/4), counting the window's start and end. Rule v2 only needed enough
//      prices, so a feed that stopped halfway could still settle on the first half.
//   4. If the live prices fail the coverage check, the bot tries the backup history (Kraken
//      1-minute closes, for assets that have one) for the same window, with the same check.
//   5. If that fails too, the market settles on the first full window of the same length right
//      after the deadline that passes the check, trying up to MAX_EXTRA_WINDOWS windows.
//   6. If none passes, the bot does not settle. The market is listed as held, for a manual check.
// The average of the counted prices decides: at or above the level is YES, below is NO.

const RULE_VERSION = 3;
const MAX_GAP_MS = 120_000; // longest allowed gap between settlement prices
const MAX_EXTRA_WINDOWS = 4;
const MIN_PRICES = 3;

const publishedMs = (x) => x.publishTime * 1000;

/** Prices published inside [startMs, endMs]. */
function pricesInWindow(samples, startMs, endMs) {
  return (samples || []).filter((x) => publishedMs(x) >= startMs && publishedMs(x) <= endMs);
}

/**
 * Largest gap between consecutive times, counting the window's start and end, against the limit
 * min(2 min, a quarter of the window). `times` are milliseconds.
 */
function coverage(times, startMs, endMs) {
  const limitMs = Math.min(MAX_GAP_MS, (endMs - startMs) / 4);
  if (!times.length) return { ok: false, detail: "no prices", largestMs: Infinity, limitMs, count: 0 };
  const sorted = [...times].sort((a, b) => a - b);
  const edges = [startMs, ...sorted.map((t) => Math.min(Math.max(t, startMs), endMs)), endMs];
  let largestMs = 0;
  let gapAt = startMs;
  for (let i = 1; i < edges.length; i++) {
    if (edges[i] - edges[i - 1] > largestMs) {
      largestMs = edges[i] - edges[i - 1];
      gapAt = edges[i - 1];
    }
  }
  const ok = largestMs <= limitMs && times.length >= MIN_PRICES;
  const detail = `${times.length} prices, largest gap ${Math.round(largestMs / 1000)} s (limit ${Math.round(limitMs / 1000)} s)`;
  return { ok, detail, largestMs, limitMs, gapAt, count: times.length };
}

/** Coverage of the prices published inside a window (rule v3). */
function windowCoverage(samples, startMs, endMs) {
  return coverage(pricesInWindow(samples, startMs, endMs).map(publishedMs), startMs, endMs);
}

/** The k-th window after the deadline (k = 1 is the one that starts at the deadline). */
function extraWindow(deadlineMs, windowMs, k) {
  return { startMs: deadlineMs + (k - 1) * windowMs, endMs: deadlineMs + k * windowMs };
}

/**
 * What the bot should do for one asset and deadline. Pure: no network, no clock.
 *   startMs, deadlineMs   the scheduled window
 *   windowMs              its nominal length (15, 30 or 60 minutes; 2 for test markets)
 *   live                  every price the bot stored for this asset and deadline, in or after the window
 *   backup                undefined = not fetched yet, null = none available, or the backup prices
 *   hasBackup             whether the asset has a backup source at all
 *   nowMs                 the current time
 *   settleDelayMs         how long after a window ends before settling (lets the last prices arrive)
 *   backupAfterMs         how long after the deadline before the backup history is complete
 * Returns one of:
 *   { action: "settle", how: "live" | "backup" | "next-window", window, samples, scheduled }
 *   { action: "fetch-backup" }   ask for the backup history, then call again with it
 *   { action: "wait", reason }
 *   { action: "hold", reason, scheduled }
 * `scheduled` describes the scheduled window's live prices (with how many and the gap), so a
 * receipt that settles on another window carries the reason.
 */
function settlementPlan({ startMs, deadlineMs, windowMs, live, backup, hasBackup, nowMs, settleDelayMs = 45_000, backupAfterMs = 120_000 }) {
  const scheduledWindow = { startMs, endMs: deadlineMs };
  if (nowMs < deadlineMs + settleDelayMs) return { action: "wait", reason: "the window has not closed yet" };

  const inScheduled = pricesInWindow(live, startMs, deadlineMs);
  const cov = coverage(inScheduled.map(publishedMs), startMs, deadlineMs);
  const scheduled = { start: iso(startMs), end: iso(deadlineMs), samples: inScheduled, coverage: cov.detail };
  if (cov.ok) return { action: "settle", how: "live", window: scheduledWindow, samples: inScheduled, scheduled };

  if (hasBackup && backup === undefined) {
    if (nowMs < deadlineMs + backupAfterMs) return { action: "wait", reason: `live prices have a gap (${cov.detail}); waiting for the backup history` };
    return { action: "fetch-backup" };
  }
  if (backup && backup.length) {
    const inBackup = pricesInWindow(backup, startMs, deadlineMs);
    const bcov = coverage(inBackup.map(publishedMs), startMs, deadlineMs);
    scheduled.backup = bcov.detail;
    if (bcov.ok) return { action: "settle", how: "backup", window: scheduledWindow, samples: inBackup, scheduled };
  } else {
    scheduled.backup = hasBackup ? "backup history unavailable" : "no backup source for this asset";
  }

  for (let k = 1; k <= MAX_EXTRA_WINDOWS; k++) {
    const w = extraWindow(deadlineMs, windowMs, k);
    if (nowMs < w.endMs + settleDelayMs) {
      return { action: "wait", reason: `the scheduled window had a gap (${cov.detail}); settling on the next full window, now ${iso(w.startMs)} to ${iso(w.endMs)}` };
    }
    const inW = pricesInWindow(live, w.startMs, w.endMs);
    if (coverage(inW.map(publishedMs), w.startMs, w.endMs).ok) {
      return { action: "settle", how: "next-window", window: w, samples: inW, scheduled: { ...scheduled, nextWindow: k } };
    }
  }
  return { action: "hold", reason: `no complete window: the scheduled one had a gap (${cov.detail}) and so did the next ${MAX_EXTRA_WINDOWS}`, scheduled };
}

/**
 * Checks that a v3 receipt used the window the rule says: the scheduled one, or (only when the
 * scheduled window's published prices had a gap) one of the next MAX_EXTRA_WINDOWS full windows.
 */
function windowFollowsRule(receipt) {
  const deadlineMs = Date.parse(receipt.deadline);
  const startMs = Date.parse(receipt.window.start);
  const endMs = Date.parse(receipt.window.end);
  if (endMs === deadlineMs) return { ok: true, detail: "the scheduled window, ending at the deadline" };
  const s = receipt.scheduled;
  if (!s) return { ok: false, detail: "settled on another window without saying why" };
  const windowMs = (receipt.window.minutes || 15) * 60e3;
  const k = s.nextWindow;
  const w = k >= 1 && k <= MAX_EXTRA_WINDOWS ? extraWindow(deadlineMs, windowMs, k) : null;
  if (!w || w.startMs !== startMs || w.endMs !== endMs) return { ok: false, detail: "the window is not one the rule allows" };
  const cov = windowCoverage(s.samples, Date.parse(s.start), deadlineMs);
  if (cov.ok) return { ok: false, detail: `the scheduled window's prices had no gap (${cov.detail}), so it should have been used` };
  return { ok: true, detail: `the scheduled window had a gap (${cov.detail}); used the next full window (#${k})` };
}

function iso(ms) {
  return new Date(ms).toISOString();
}

module.exports = { RULE_VERSION, MAX_GAP_MS, MAX_EXTRA_WINDOWS, MIN_PRICES, pricesInWindow, coverage, windowCoverage, extraWindow, settlementPlan, windowFollowsRule };
