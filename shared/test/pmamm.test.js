"use strict";

// Checks shared/pmamm.js (our JavaScript port of the pm-AMM quote maths) against the official
// @pm-amm/sdk on hundreds of random pool states, plus properties every quote must keep:
// fees, monotonic prices, no free round trips, inverse quotes that never come up short,
// and sane answers at extreme prices.

const test = require("node:test");
const assert = require("node:assert/strict");
const sdk = require("@pm-amm/sdk/math");
const P = require("../pmamm");

const NOW = 1_800_000_000;
const RUNS = 400;

// Small seeded random generator, so a failure can be reproduced exactly.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (r, lo, hi) => lo + (hi - lo) * r();
const logBetween = (r, lo, hi) => Math.exp(between(r, Math.log(lo), Math.log(hi)));

// The pm-AMM curve: x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), price = Φ(u).
const base = (u) => u * sdk.capitalPhi(u) + sdk.phi(u);

// I80F48 fixed point, as the program stores it.
const fixed = (v) => (BigInt(Math.round(v * 2 ** 20)) << 28n).toString();
const bn = (n) => ({ toNumber: () => n });

/** A market account as the program stores it, with pool depth L, YES price Φ(u) and `secondsLeft`. */
function market(L, u, secondsLeft = 86_400) {
  return {
    endTs: bn(NOW + secondsLeft),
    lastAccrualTs: bn(NOW),
    lZero: fixed(L / Math.sqrt(secondsLeft)),
    reserveYes: fixed(L * (base(u) - u)),
    reserveNo: fixed(L * base(u)),
    resolved: false,
    winningSide: 0,
  };
}

/** A random pool: depth from $1 to $10,000 (raw 6-decimal units), YES price from about 2% to 98%. */
function randomPool(r) {
  const L = logBetween(r, 1e6, 1e10);
  const u = between(r, -2, 2);
  return { L, u, m: market(L, u) };
}

const feeOn = (amount) => Math.floor((amount * 200) / 10_000);

test("buy quotes match the official SDK (fee taken first, then the curve)", () => {
  const r = rng(1);
  for (let i = 0; i < RUNS; i++) {
    const { L, m } = randomPool(r);
    const s = P.marketState(m, NOW);
    const amountIn = Math.floor(logBetween(r, 1e4, L * 0.5));
    for (const [dir, side] of [["usdcToYes", "yes"], ["usdcToNo", "no"]]) {
      const ours = P.quoteSwap(m, dir, amountIn, NOW);
      const theirs = sdk.estimateSwapOutput(s.x, s.y, s.lEff, amountIn - feeOn(amountIn), side);
      assert.equal(ours.fee, feeOn(amountIn), `${dir} fee`);
      assert.ok(Math.abs(ours.out - Math.floor(theirs.output)) <= 1, `${dir} run ${i}: ours ${ours.out}, SDK ${theirs.output}`);
      const after = P.priceAfterSwap(m, dir, amountIn, NOW);
      assert.ok(Math.abs(after - theirs.priceAfter) < 1e-9, `${dir} price after, run ${i}: ours ${after}, SDK ${theirs.priceAfter}`);
    }
  }
});

test("the pool price is Φ((y − x) / L), the same as the SDK", () => {
  const r = rng(2);
  for (let i = 0; i < RUNS; i++) {
    const { u, m } = randomPool(r);
    const s = P.marketState(m, NOW);
    assert.ok(Math.abs(s.price - sdk.priceFromReserves(s.x, s.y, s.lEff)) < 1e-12);
    assert.ok(Math.abs(s.price - sdk.capitalPhi(u)) < 1e-6);
  }
});

test("liquidity shrinks as √(time left), and reserves are rescaled with it", () => {
  const m = market(1e8, 0.3, 4 * 86_400);
  const now = P.marketState(m, NOW);
  const later = P.marketState(m, NOW + 3 * 86_400); // a quarter of the time left
  assert.ok(Math.abs(later.lEff / now.lEff - 0.5) < 1e-9);
  assert.ok(Math.abs(later.x / now.x - 0.5) < 1e-6 && Math.abs(later.y / now.y - 0.5) < 1e-6);
  assert.ok(Math.abs(later.price - now.price) < 1e-9, "rescaling never moves the price");
});

test("sells pay 2% of the USDC received, and swaps between YES and NO are free", () => {
  const r = rng(3);
  for (let i = 0; i < RUNS; i++) {
    const { L, m } = randomPool(r);
    const amountIn = Math.floor(logBetween(r, 1e4, L * 0.3));
    for (const dir of ["yesToUsdc", "noToUsdc"]) {
      const q = P.quoteSwap(m, dir, amountIn, NOW);
      assert.equal(q.fee, feeOn(q.out + q.fee), `${dir} fee`);
    }
    for (const dir of ["yesToNo", "noToYes"]) assert.equal(P.quoteSwap(m, dir, amountIn, NOW).fee, 0);
  }
});

test("bigger trades get more tickets, at a worse average price", () => {
  const r = rng(4);
  for (let i = 0; i < RUNS; i++) {
    const { L, m } = randomPool(r);
    const a = Math.floor(logBetween(r, 1e4, L * 0.3));
    const b = a * 2;
    for (const dir of ["usdcToYes", "usdcToNo", "yesToUsdc", "noToUsdc"]) {
      const qa = P.quoteSwap(m, dir, a, NOW);
      const qb = P.quoteSwap(m, dir, b, NOW);
      assert.ok(qb.out >= qa.out, `${dir}: more in, more out`);
      // Outputs are rounded down to whole raw units (a millionth of a dollar), so allow 2 units.
      assert.ok(qb.out <= qa.out * (b / a) + 2, `${dir}: average price gets worse with size`);
    }
  }
});

test("no free money: buying tickets and selling them straight back never returns more", () => {
  const r = rng(5);
  for (let i = 0; i < RUNS; i++) {
    const { L, u } = randomPool(r);
    const spend = Math.floor(logBetween(r, 1e4, L * 0.3));
    const net = spend - feeOn(spend);
    // Buy YES: the pool mints `net` YES+NO pairs, keeps the NO and pays out YES.
    const x0 = L * (base(u) - u);
    const y1 = L * base(u) + net;
    const u1 = (() => {
      let lo = -40;
      let hi = 40;
      for (let k = 0; k < 200; k++) {
        const mid = (lo + hi) / 2;
        if (base(mid) < y1 / L) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    })();
    const yesOut = P.quoteSwap(market(L, u), "usdcToYes", spend, NOW).out;
    const after = market(L, u1); // the pool right after the buy
    assert.ok(Math.abs(L * (base(u1) - u1) - (x0 + net - yesOut)) <= 2, "pool after the buy is back on the curve");
    const back = P.quoteSwap(after, "yesToUsdc", yesOut, NOW).out;
    assert.ok(back <= spend, `run ${i}: spent ${spend}, got back ${back}`);
  }
});

test("amountToReach never comes up short, and isn't wasteful", () => {
  const r = rng(6);
  for (let i = 0; i < RUNS; i++) {
    const { L, m } = randomPool(r);
    const p = P.marketState(m, NOW).price;
    const up = Math.min(0.97, p + between(r, 0.005, 0.15));
    const down = Math.max(0.03, p - between(r, 0.005, 0.15));
    for (const [dir, target, raises] of [["usdcToYes", up, true], ["usdcToNo", down, false]]) {
      const { amount, reaches } = P.amountToReach(m, dir, target, L * 20, NOW);
      if (!reaches) continue;
      const priceAt = (a) => P.priceAfterSwap(m, dir, a, NOW);
      assert.ok(raises ? priceAt(amount) >= target : priceAt(amount) <= target, `${dir} run ${i}: ${amount} falls short`);
      const smaller = Math.floor(amount * 0.97) - 2;
      if (smaller > 0) assert.ok(raises ? priceAt(smaller) < target : priceAt(smaller) > target, `${dir} run ${i}: ${amount} is more than needed`);
    }
  }
});

test("amountForOutput buys at least the tickets asked for", () => {
  const r = rng(7);
  for (let i = 0; i < RUNS; i++) {
    const { L, m } = randomPool(r);
    const want = Math.floor(logBetween(r, 1e4, L * 0.2));
    for (const dir of ["usdcToYes", "usdcToNo"]) {
      const spend = P.amountForOutput(m, dir, want, L * 20, NOW);
      if (spend == null) continue;
      assert.ok(P.quoteSwap(m, dir, spend, NOW).out >= want, `${dir} run ${i}`);
    }
  }
});

test("extreme prices still give finite, non-negative quotes (the ±5.9 z clamp)", () => {
  for (const u of [-5.5, -4, 4, 5.5]) {
    const m = market(1e8, u);
    for (const dir of ["usdcToYes", "usdcToNo", "yesToUsdc", "noToUsdc", "yesToNo", "noToYes"]) {
      for (const amt of [1, 1e6, 1e9]) {
        const q = P.quoteSwap(m, dir, amt, NOW);
        assert.ok(Number.isFinite(q.out) && q.out >= 0, `${dir} at u=${u}, amount ${amt}: ${q.out}`);
      }
    }
    // Selling can never pay out more USDC than the pool's tickets are worth ($1 each, before fees).
    assert.ok(P.quoteSwap(m, "yesToUsdc", 1e9, NOW).out <= 1e9);
  }
});

test("resolved or expired markets refuse quotes", () => {
  const m = market(1e8, 0);
  assert.throws(() => P.quoteSwap({ ...m, resolved: true }, "usdcToYes", 1e6, NOW));
  assert.throws(() => P.quoteSwap(m, "usdcToYes", 1e6, NOW + 86_400));
});
