"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("..");

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ""} expected ${b}, got ${a}`);
const WEEK = 1 / 52;

test("normal distribution", () => {
  close(S.Phi(0), 0.5, 1e-15);
  close(S.Phi(1.959963984540054), 0.975, 1e-12);
  close(S.Phi(-1.959963984540054), 0.025, 1e-12);
  close(S.Phi(-8), 6.220960574271785e-16, 1e-20);
  close(S.PhiInv(0.975), 1.959963984540054, 1e-9);
  close(S.PhiInv(0.001), -3.090232306167813, 1e-9);
  for (const p of [0.01, 0.2, 0.5, 0.77, 0.999]) close(S.Phi(S.PhiInv(p)), p, 1e-12);
});

test("fair chance", () => {
  const sigma = 0.7;
  const v = sigma * Math.sqrt(WEEK);
  close(S.fairChance({ price: 100, level: 100, sigma, years: WEEK }), S.Phi(-v / 2), 1e-15, "at today's price");
  // Falls as the level rises.
  let prev = 1;
  for (const level of [80, 90, 100, 110, 120]) {
    const c = S.fairChance({ price: 100, level, sigma, years: WEEK });
    assert.ok(c < prev);
    prev = c;
  }
  // At expiry it is the plain answer.
  assert.equal(S.fairChance({ price: 101, level: 100, sigma, years: 0 }), 1);
  assert.equal(S.fairChance({ price: 99, level: 100, sigma, years: 0 }), 0);
  assert.throws(() => S.fairChance({ price: 0, level: 100, sigma, years: WEEK }));
});

test("level grid stays inside the tier limits", () => {
  const g = S.grid({ price: 140, sigma: 0.7, years: WEEK, tier: "A", step: 5, maxLevels: 7 });
  assert.equal(g.length, 7);
  assert.deepEqual(g.map((l) => l.pct), [-15, -10, -5, 0, 5, 10, 15]);
  for (const l of g) {
    assert.ok(l.chance >= 0.03 && l.chance <= 0.97, `chance ${l.chance} at ${l.pct}%`);
    assert.ok(l.bps >= 100 && l.bps <= 9900);
  }
  // Tier C cuts the far levels.
  const c = S.grid({ price: 140, sigma: 0.7, years: WEEK, tier: "C", step: 5, maxLevels: 9 });
  for (const l of c) assert.ok(l.chance >= 0.1 && l.chance <= 0.9);
  assert.ok(c.length < g.length);
  // Without a step it picks one about half a typical move apart.
  const auto = S.grid({ price: 600, sigma: 0.16, years: WEEK, tier: "A" });
  assert.equal(auto[1].pct - auto[0].pct, 1);
});

test("every asset's grid has levels and short enough market names", () => {
  for (const asset of S.ASSETS) {
    const g = S.grid({ price: 100, sigma: asset.vol.fallback, years: WEEK, tier: asset.tier, step: asset.gridStepPct, maxLevels: 7 });
    assert.ok(g.length >= 3, `${asset.id} has only ${g.length} levels`);
    for (const l of g) {
      const name = S.marketName(asset, l.level, "Fri 4 Dec 4:00 PM ET");
      assert.ok(Buffer.byteLength(name) <= 64, name);
    }
  }
});

test("short rounds get a finer step", () => {
  const sol = S.getAsset("SOL");
  assert.equal(S.stepFor(sol, 0.7, WEEK), 5, "a full week keeps SOL's 5% step");
  assert.equal(S.stepFor(sol, 0.63, 1.5 / 365), 2, "a day and a half goes finer (half a typical move is 2.02%)");
  const g = S.grid({ price: 72, sigma: 0.63, years: 1.5 / 365, tier: "A", step: S.stepFor(sol, 0.63, 1.5 / 365) });
  assert.ok(g.length >= 5, `only ${g.length} levels`);
});

test("pick by payout", () => {
  const args = { price: 140, sigma: 0.7, years: WEEK, tier: "A" };
  const gridLevels = S.grid({ ...args, step: 5 });
  const up5 = S.levelForPayout({ ...args, multiple: 5, side: "above", gridLevels });
  close(S.fairChance({ ...args, level: up5.exact }), 0.2, 1e-9);
  assert.ok(up5.exact > 140);
  assert.ok(gridLevels.includes(up5.snapped));
  const down4 = S.levelForPayout({ ...args, multiple: 4, side: "below", gridLevels });
  close(1 - S.fairChance({ ...args, level: down4.exact }), 0.25, 1e-9);
  assert.ok(down4.exact < 140);
  // 50× needs a 2% chance, below tier A's 3% floor.
  assert.equal(S.levelForPayout({ ...args, multiple: 50, side: "above", gridLevels }), null);
});

test("big move and stays calm", () => {
  const chanceAboveUpper = 0.2;
  const chanceAboveLower = 0.85;
  const big = S.bigMove({ chanceAboveUpper, chanceAboveLower });
  const calm = S.staysCalm({ chanceAboveUpper, chanceAboveLower });
  close(big.cost, 0.35, 1e-12);
  close(calm.cost, 1.65, 1e-12);
  close(big.cost + calm.cost, 2, 1e-12, "the four tickets always cost $2 together");
  close(calm.insideChance, 0.65, 1e-12);
  close(big.winChance + calm.insideChance, 1, 1e-12);
});

test("protect plan staircase", () => {
  const plan = S.protectPlan({
    holdingUsd: 1000,
    legs: [
      { pct: -20, chanceAbove: 0.96 },
      { pct: -10, chanceAbove: 0.85 },
      { pct: -30, chanceAbove: 0.99 },
    ],
  });
  assert.deepEqual(plan.legs.map((l) => l.tickets), [100, 100, 100]);
  assert.equal(plan.payoutAt(-5), 0);
  assert.equal(plan.payoutAt(-15), 100);
  assert.equal(plan.payoutAt(-25), 200);
  assert.equal(plan.payoutAt(-35), 300);
  close(plan.totalCost, (100 * (0.15 + 0.04 + 0.01)) / 0.98, 1e-9);
  // One level: $1,000 covered below -20% for about $8 at a 4% chance.
  const basic = S.protectPlan({ holdingUsd: 1000, legs: [{ pct: -20, chanceAbove: 0.96 }] });
  assert.equal(basic.legs[0].tickets, 200);
  close(basic.totalCost, 8.16, 0.01);
});

test("implied vol and fear gauge recover sigma", () => {
  const price = 140;
  const sigma = 0.65;
  for (const level of [112, 126, 133, 140, 147, 154]) {
    const chance = S.fairChance({ price, level, sigma, years: WEEK });
    close(S.impliedVol({ price, level, years: WEEK, chance }), sigma, 1e-6, `level ${level}`);
  }
  const points = [126, 133, 140, 147, 154].map((level) => ({ level, chance: S.fairChance({ price, level, sigma, years: WEEK }) }));
  close(S.fearGauge({ price, years: WEEK, points }).sigma, sigma, 1e-6);
  assert.equal(S.impliedVol({ price, level: 150, years: WEEK, chance: 0.6 }), null, "no sigma gives 60% above a higher level");
});

test("plain greeks point the right way", () => {
  const g = S.plainGreeks({ price: 140, level: 147, sigma: 0.7, years: WEEK, side: "above" });
  assert.ok(g.ifMoves1PctYourWayCents > 0);
  assert.ok(g.ifHalfTimePassesCents < 0, "an out-of-reach ticket loses value as time passes");
  assert.ok(g.ifFearRisesCents > 0);
  const n = S.plainGreeks({ price: 140, level: 126, sigma: 0.7, years: WEEK, side: "below" });
  assert.ok(n.ifMoves1PctYourWayCents > 0);
});

test("New York schedule", () => {
  const wed = Date.UTC(2026, 11, 2, 18, 0); // Wed 2 Dec 2026, 1 PM New York
  assert.equal(S.nyTime(2026, 12, 4, 16, 0), Date.UTC(2026, 11, 4, 21, 0), "EST is UTC-5");
  assert.equal(S.nyTime(2026, 7, 1, 16, 0), Date.UTC(2026, 6, 1, 20, 0), "EDT is UTC-4");
  const fri = S.nextWeeklyDeadline(wed);
  assert.equal(fri, Date.UTC(2026, 11, 4, 21, 0));
  assert.equal(S.nextWeeklyDeadline(fri), Date.UTC(2026, 11, 11, 21, 0));
  const friEvening = Date.UTC(2026, 11, 4, 22, 0);
  assert.equal(S.nextDailyDeadline(friEvening, { weekdaysOnly: true }), Date.UTC(2026, 11, 7, 21, 0), "SPY skips the weekend");
  assert.equal(S.nextDailyDeadline(friEvening, { weekdaysOnly: false }), Date.UTC(2026, 11, 5, 21, 0), "SOL runs Saturday");
  const gap = S.weekendGap(fri);
  assert.equal(gap.result.start, Date.UTC(2026, 11, 7, 14, 30));
  assert.equal(gap.reference.start, Date.UTC(2026, 11, 4, 20, 45));
  const w = S.settlementWindow(fri, 15);
  assert.equal(w.marketEndMs, fri - 15 * 60e3);
  assert.equal(S.isUsEquityOpen(Date.UTC(2026, 11, 7, 15, 0)), true);
  assert.equal(S.isUsEquityOpen(Date.UTC(2026, 11, 5, 15, 0)), false, "Saturday");
  assert.equal(S.isUsEquityOpen(Date.UTC(2026, 11, 25, 15, 0)), false, "Christmas");
});

test("price feeds are open when they should be", () => {
  const sol = S.getAsset("SOL");
  const spy = S.getAsset("VOO");
  const gold = S.getAsset("XAU");
  const sat = Date.UTC(2026, 11, 5, 15, 0); // Saturday 10 AM New York
  const monMorning = Date.UTC(2026, 11, 7, 15, 0); // Monday 10 AM New York
  const monBreak = Date.UTC(2026, 11, 7, 22, 30); // Monday 5:30 PM New York
  assert.equal(S.isFeedOpen(sol, sat), true, "crypto never closes");
  assert.equal(S.isFeedOpen(spy, sat), false);
  assert.equal(S.isFeedOpen(spy, monMorning), true);
  assert.equal(S.isFeedOpen(gold, sat), false, "gold is shut on Saturday");
  assert.equal(S.isFeedOpen(gold, monMorning), true);
  assert.equal(S.isFeedOpen(gold, monBreak), false, "gold's daily break");
});

test("volatility is raised while the home market is shut", () => {
  const spy = S.getAsset("VOO");
  const sol = S.getAsset("SOL");
  const saturday = Date.UTC(2026, 11, 5, 15, 0);
  const monday = Date.UTC(2026, 11, 7, 15, 0);
  close(S.sigmaNow(spy, 0.16, saturday), 0.24, 1e-12);
  close(S.sigmaNow(spy, 0.16, monday), 0.16, 1e-12);
  close(S.sigmaNow(sol, 0.7, saturday), 0.7, 1e-12);
});

test("realized volatility", () => {
  // Alternating ±1% days: daily stdev ≈ 1.0%, yearly ≈ 1% × √365.
  const closes = [100];
  for (let i = 0; i < 30; i++) closes.push(closes.at(-1) * (i % 2 ? 1.01 : 0.99));
  close(S.realizedVol(closes, 365), 0.01 * Math.sqrt(365), 0.01);
  assert.equal(S.realizedVol([100, 101], 365), null, "too few prices");
});

test("safeguards", () => {
  assert.equal(S.chanceAllowed(0.02, "A"), false);
  assert.equal(S.chanceAllowed(0.04, "A"), true);
  assert.equal(S.chanceAllowed(0.04, "B"), false);
  const now = 1_800_000_000;
  assert.equal(S.priceUsable({ price: 140, conf: 0.1, publishTime: now - 5 }, "A", now).ok, true);
  assert.equal(S.priceUsable({ price: 140, conf: 0.1, publishTime: now - 120 }, "A", now).ok, false);
  assert.equal(S.priceUsable({ price: 140, conf: 1, publishTime: now - 5 }, "A", now).ok, false);
  assert.equal(S.toBps(0.001), 100);
  assert.equal(S.toBps(0.5), 5000);
  assert.equal(S.toBps(0.999), 9900);
});
