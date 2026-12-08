"use strict";

// Rule v3: what the bot does when the price feed has gaps, and what Verify says about the result.
// Each test simulates a feed and runs the same settlementPlan the bot runs before settling.

const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../settlement");
const V = require("../verify");

const MIN = 60_000;
const start = Date.parse("2026-12-08T20:45:00Z");
const deadline = start + 15 * MIN;
const W = 15 * MIN;

/** A feed that publishes every `everySecs` from `fromMs` to `toMs` (like on-chain Pyth, about every 50 s). */
function feed(fromMs, toMs, everySecs = 50, price = 60) {
  const out = [];
  for (let t = fromMs; t <= toMs; t += everySecs * 1000) out.push({ price, conf: 0.02, publishTime: Math.floor(t / 1000), at: t + 5_000, via: "pyth-onchain" });
  return out;
}

const plan = (live, nowMs, extra = {}) => R.settlementPlan({ startMs: start, deadlineMs: deadline, windowMs: W, live, hasBackup: false, nowMs, ...extra });
const afterDeadline = deadline + 60_000;

test("a complete feed settles on the scheduled window", () => {
  const p = plan(feed(start + 10_000, deadline), afterDeadline);
  assert.equal(p.action, "settle");
  assert.equal(p.how, "live");
  assert.equal(p.window.endMs, deadline);
});

test("a price published before the window opens is not counted, even if it was read inside it", () => {
  // Published 41 s early, read 4 s after the window opened (rule v2 counted it).
  const early = { price: 999, conf: 0.02, publishTime: Math.floor((start - 41_000) / 1000), at: start + 4_000, via: "pyth-onchain" };
  const p = plan([early, ...feed(start + 10_000, deadline)], afterDeadline);
  assert.equal(p.action, "settle");
  assert.ok(p.samples.every((x) => x.publishTime * 1000 >= start), "every counted price was published inside the window");
  assert.ok(!p.samples.includes(early));
});

test("the feed stops halfway: no winner from half a window (rule v2 would have settled on 9 prices)", () => {
  const half = feed(start + 10_000, start + 7.5 * MIN);
  assert.ok(half.length >= 7, "enough prices for rule v2's count");
  const p = plan(half, afterDeadline);
  assert.equal(p.action, "wait");
  assert.match(p.reason, /gap/);
});

test("…with a complete backup history, it settles on the backup for the same window", () => {
  const half = feed(start + 10_000, start + 7.5 * MIN);
  const krakenMinutes = feed(start + MIN, deadline, 60, 60.1).map((x) => ({ ...x, via: "kraken SOLUSD 1m close" }));
  assert.equal(plan(half, deadline + 60_000, { hasBackup: true }).action, "wait", "waits until the backup history is complete");
  assert.equal(plan(half, deadline + 3 * MIN, { hasBackup: true }).action, "fetch-backup");
  const p = plan(half, deadline + 3 * MIN, { hasBackup: true, backup: krakenMinutes });
  assert.equal(p.action, "settle");
  assert.equal(p.how, "backup");
  assert.equal(p.window.endMs, deadline);
  assert.equal(p.scheduled.samples.length, half.length, "the receipt keeps the live prices that had the gap");
});

test("…without a backup, it settles on the next full window after the deadline", () => {
  const half = feed(start + 10_000, start + 7.5 * MIN);
  const recovered = feed(deadline + 20_000, deadline + W);
  const live = [...half, ...recovered];
  assert.equal(plan(live, deadline + 10 * MIN).action, "wait", "the next window is still running");
  const p = plan(live, deadline + W + 60_000);
  assert.equal(p.action, "settle");
  assert.equal(p.how, "next-window");
  assert.deepEqual(p.window, { startMs: deadline, endMs: deadline + W });
  assert.equal(p.scheduled.nextWindow, 1);
});

test("if the feed stays down for 4 more windows, the market is held, not settled", () => {
  const half = feed(start + 10_000, start + 7.5 * MIN);
  const p = plan(half, deadline + 5 * W);
  assert.equal(p.action, "hold");
  assert.match(p.reason, /no complete window/);
});

test("a feed that comes back after a 3-minute gap in a later window keeps looking", () => {
  const half = feed(start + 10_000, start + 7.5 * MIN);
  const w1WithGap = feed(deadline + 20_000, deadline + 5 * MIN).concat(feed(deadline + 8 * MIN, deadline + W));
  const w2 = feed(deadline + W + 20_000, deadline + 2 * W);
  const p = plan([...half, ...w1WithGap, ...w2], deadline + 2 * W + 60_000);
  assert.equal(p.action, "settle");
  assert.equal(p.scheduled.nextWindow, 2);
});

test("Verify accepts a next-window receipt only when the scheduled window really had a gap", () => {
  const half = feed(start + 10_000, start + 7.5 * MIN);
  const p = plan([...half, ...feed(deadline + 20_000, deadline + W)], deadline + W + 60_000);
  const receipt = {
    version: 3,
    deadline: new Date(deadline).toISOString(),
    window: { start: new Date(p.window.startMs).toISOString(), end: new Date(p.window.endMs).toISOString(), minutes: 15 },
    samples: p.samples,
    scheduled: p.scheduled,
  };
  assert.equal(R.windowFollowsRule(receipt).ok, true);
  assert.equal(V.sampleCoverage(receipt).ok, true);

  // A settler that skips a complete scheduled window (to pick a later, friendlier one) is caught.
  const full = feed(start + 10_000, deadline);
  const dishonest = { ...receipt, scheduled: { ...receipt.scheduled, samples: full } };
  assert.equal(R.windowFollowsRule(dishonest).ok, false);

  // So is one that moves the window without saying why.
  assert.equal(R.windowFollowsRule({ ...receipt, scheduled: undefined }).ok, false);
});

test("Verify (rule v3) times prices by publish time, so a feed that stalled is caught even if the bot kept reading it", () => {
  // The feed stopped publishing at minute 7; the bot kept reading the same stale price every 20 s.
  const stalled = feed(start + 10_000, start + 7 * MIN);
  const last = stalled.at(-1);
  for (let t = start + 7 * MIN + 20_000; t <= deadline; t += 20_000) stalled.push({ ...last, at: t });
  const r = { version: 3, window: { start: new Date(start).toISOString(), end: new Date(deadline).toISOString() }, samples: stalled };
  assert.equal(V.sampleCoverage(r).ok, false);
  assert.equal(R.windowCoverage(stalled, start, deadline).ok, false, "and the bot's own check refuses it");
});

test("rule v2 receipts are still checked the way they were settled (read time)", () => {
  const r = { window: { start: new Date(start).toISOString(), end: new Date(deadline).toISOString() }, samples: feed(start + 10_000, deadline) };
  assert.equal(V.sampleCoverage(r).ok, true);
});

test("the stamp names the rule, and a receipt can't claim an older rule than its stamp", () => {
  const text = V.memoText({ marketId: "7", level: 60, average: 61, samples: [1, 2, 3], result: "yes" }, "a".repeat(64), 3);
  assert.match(text, /^closeline:v3 /);
  assert.equal(V.parseMemo(text).version, 3);
  assert.equal(V.parseMemo(text.replace("v3", "v2")).version, 2);
});
