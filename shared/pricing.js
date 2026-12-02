"use strict";

const { Phi, bisect, median } = require("./math");
const { tierOf, chanceAllowed, PM_AMM, MAX_LEVELS } = require("./safeguards");
const { isHomeMarketOpen } = require("./schedule");

const SECS_PER_YEAR = 365.25 * 24 * 3600;

/** Years between two moments (ms). */
function yearsBetween(fromMs, toMs) {
  return Math.max(toMs - fromMs, 0) / 1000 / SECS_PER_YEAR;
}

/**
 * Fair chance that the price ends at or above `level`.
 * Digital option maths with no interest rate: N(d2), d2 = (ln(S/K) − σ²τ/2) / (σ√τ).
 * price and level in the same units, sigma yearly (0.7 = 70%), years = time left.
 */
function fairChance({ price, level, sigma, years }) {
  if (!(price > 0) || !(level > 0)) throw new RangeError("price and level must be positive");
  if (!(years > 0) || !(sigma > 0)) return price >= level ? 1 : 0;
  const v = sigma * Math.sqrt(years);
  return Phi((Math.log(price / level) - (v * v) / 2) / v);
}

/** A typical move over the period, as a fraction (0.05 = 5%). */
function typicalMove({ sigma, years }) {
  return sigma * Math.sqrt(years);
}

/** Sigma to use right now: raised while the asset's home market is shut. */
function sigmaNow(asset, baseSigma, ms = Date.now()) {
  if (!asset.homeMarket) return baseSigma;
  return isHomeMarketOpen(asset.homeMarket, ms) ? baseSigma : baseSigma * (asset.offHoursVolMult || 1);
}

const NICE_STEPS = [0.25, 0.5, 1, 2, 2.5, 5, 10, 15, 20];

/** Round a step (in percent) to the nearest nice number. */
function niceStep(pct) {
  return NICE_STEPS.reduce((best, s) => (Math.abs(s - pct) < Math.abs(best - pct) ? s : best));
}

/**
 * Grid step for a round: the asset's usual weekly step, made finer when the round is short
 * (about half a typical move), so short rounds still get a full set of levels.
 */
function stepFor(asset, sigma, years) {
  const half = (typicalMove({ sigma, years }) * 100) / 2;
  return Math.min(asset.gridStepPct, niceStep(half));
}

/** Round a level price to 4 significant figures so market names stay readable. */
function roundLevel(x) {
  const mag = Math.floor(Math.log10(Math.abs(x)));
  const decimals = Math.max(0, 3 - mag);
  return Number(x.toFixed(decimals));
}

/** Chance as pm-AMM initialPriceBps, clamped to the program's 1–99% range. */
function toBps(chance) {
  return Math.min(PM_AMM.maxInitialPriceBps, Math.max(PM_AMM.minInitialPriceBps, Math.round(chance * 10000)));
}

/**
 * The level grid for one asset and deadline.
 * Steps are round numbers about half a typical move apart (or `step` if given),
 * kept only where the fair chance is inside the tier's limits,
 * then the `maxLevels` nearest today's price.
 * Returns [{ pct, level, chance, bps }] sorted from lowest to highest level.
 */
function grid({ price, sigma, years, tier, step, maxLevels = MAX_LEVELS.weekly }) {
  const st = step ?? niceStep((typicalMove({ sigma, years }) * 100) / 2);
  const out = [];
  for (let k = -60; k <= 60; k++) {
    const pct = Number((k * st).toFixed(4));
    if (pct <= -95) continue;
    const level = roundLevel(price * (1 + pct / 100));
    const chance = fairChance({ price, level, sigma, years });
    if (!chanceAllowed(chance, tier)) continue;
    out.push({ pct, level, chance, bps: toBps(chance) });
  }
  return out
    .sort((a, b) => Math.abs(a.pct) - Math.abs(b.pct) || a.pct - b.pct)
    .slice(0, maxLevels)
    .sort((a, b) => a.pct - b.pct);
}

/** Price of a ticket. "above" is the market's YES side, "below" its NO side. */
function ticketPrice(chanceAbove, side) {
  return side === "above" ? chanceAbove : 1 - chanceAbove;
}

/** What a ticket really costs when bought with USDC (the 2% fee comes off the input). */
function withFee(price) {
  return price / (1 - PM_AMM.feeRate);
}

/**
 * The level that gives a chosen payout, e.g. 5× means a 20% chance.
 * side "above": pays if the price ends at or above the level; "below": ends below.
 * Returns { exact, snapped } where snapped is the nearest live grid level, or null if
 * that payout is outside the tier's limits.
 */
function levelForPayout({ multiple, side, price, sigma, years, tier, gridLevels }) {
  const target = 1 / multiple;
  const t = tierOf(tier);
  if (target < t.minChance || target > t.maxChance) return null;
  const chanceForSide = (lvl) => ticketPrice(fairChance({ price, level: lvl, sigma, years }), side);
  // Search in log price. Chance above falls as the level rises; chance below rises.
  const lo = Math.log(price) - 8 * sigma * Math.sqrt(years) - 1e-9;
  const hi = Math.log(price) + 8 * sigma * Math.sqrt(years) + 1e-9;
  const lnLevel = bisect((ln) => chanceForSide(Math.exp(ln)), target, lo, hi, side === "below");
  const exact = Math.exp(lnLevel);
  let snapped = null;
  if (gridLevels && gridLevels.length) {
    snapped = gridLevels.reduce((best, g) =>
      Math.abs(Math.log(g.level / exact)) < Math.abs(Math.log(best.level / exact)) ? g : best,
    );
  }
  return { exact, exactPct: (exact / price - 1) * 100, snapped };
}

/**
 * Big move: pays $1 if the price ends at or above `upper` or below `lower`.
 * Built from YES on the upper level plus NO on the lower level.
 */
function bigMove({ chanceAboveUpper, chanceAboveLower }) {
  const cost = chanceAboveUpper + (1 - chanceAboveLower);
  return { cost, costWithFee: withFee(cost), winChance: cost, payout: 1, multiple: 1 / withFee(cost) };
}

/**
 * Stays calm: YES on the lower level plus NO on the upper level.
 * Inside the range both tickets pay ($2); outside exactly one pays ($1).
 */
function staysCalm({ chanceAboveUpper, chanceAboveLower }) {
  const cost = chanceAboveLower + (1 - chanceAboveUpper);
  const costWithFee = withFee(cost);
  const insideChance = chanceAboveLower - chanceAboveUpper;
  return {
    cost,
    costWithFee,
    insideChance,
    winIfInside: 2 - costWithFee,
    lossIfOutside: costWithFee - 1,
  };
}

/**
 * Protect: "below" tickets on one or more levels under today's price.
 * One level pays holding × drop if the price ends below it. Several levels
 * make a staircase that pays more the further it falls.
 * legs: [{ pct: -10, chanceAbove }, { pct: -20, chanceAbove }, ...]
 */
function protectPlan({ holdingUsd, legs }) {
  const sorted = [...legs].sort((a, b) => b.pct - a.pct); // -10 before -20
  let prev = 0;
  const out = sorted.map((leg) => {
    const stepPct = Math.abs(leg.pct) - prev;
    prev = Math.abs(leg.pct);
    const tickets = (holdingUsd * stepPct) / 100;
    const price = ticketPrice(leg.chanceAbove, "below");
    return { pct: leg.pct, tickets, ticketPrice: price, cost: tickets * withFee(price) };
  });
  const totalCost = out.reduce((s, l) => s + l.cost, 0);
  /** What the plan pays if the price ends `dropPct` down (e.g. -25). */
  const payoutAt = (dropPct) => out.filter((l) => dropPct < l.pct).reduce((s, l) => s + l.tickets, 0);
  return { legs: out, totalCost, payoutAt };
}

/**
 * Implied volatility from a ticket's price: the sigma that makes fairChance equal `chance`.
 * Returns null when no sigma gives that chance.
 */
function impliedVol({ price, level, years, chance }) {
  if (!(years > 0) || !(chance > 0 && chance < 1)) return null;
  const f = (s) => fairChance({ price, level, sigma: s, years });
  const maxSigma = 5;
  if (level > price) {
    // Chance of ending above a higher level rises with sigma up to a peak, then falls.
    const peak = Math.min(Math.sqrt(2 * Math.log(level / price)) / Math.sqrt(years), maxSigma);
    if (chance > f(peak)) return null;
    return bisect(f, chance, 1e-6, peak, true);
  }
  // At or below today's price, the chance falls as sigma rises.
  if (chance > f(1e-6) || chance < f(maxSigma)) return null;
  return bisect(f, chance, 1e-6, maxSigma, false);
}

/**
 * Fear gauge: the move the crowd expects, from its own ticket prices.
 * points: [{ level, chance }] read from the pools (time-averaged by the caller).
 * Uses the median implied vol of levels priced between 10% and 90%.
 */
function fearGauge({ price, years, points }) {
  const vols = points
    .filter((p) => p.chance >= 0.1 && p.chance <= 0.9)
    .map((p) => impliedVol({ price, level: p.level, years, chance: p.chance }));
  const sigma = median(vols);
  if (sigma == null) return null;
  return { sigma, typicalMovePct: typicalMove({ sigma, years }) * 100 };
}

/**
 * Plain-language sensitivities, in cents per ticket.
 * side "above" (YES) or "below" (NO).
 */
function plainGreeks({ price, level, sigma, years, side }) {
  const value = (p, s, y) => ticketPrice(fairChance({ price: p, level, sigma: s, years: y }), side);
  const now = value(price, sigma, years);
  const yourWay = side === "above" ? 1.01 : 0.99;
  return {
    nowCents: now * 100,
    ifMoves1PctYourWayCents: (value(price * yourWay, sigma, years) - now) * 100,
    ifHalfTimePassesCents: (value(price, sigma, years / 2) - now) * 100,
    ifFearRisesCents: (value(price, sigma * 1.25, years) - now) * 100,
  };
}

/**
 * Realized volatility from a series of closing prices (oldest first), yearly.
 * periodsPerYear: 365 for assets that trade every day, 252 for weekday-only markets.
 */
function realizedVol(closes, periodsPerYear) {
  const r = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > 0 && closes[i - 1] > 0) r.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (r.length < 5) return null;
  const mean = r.reduce((s, x) => s + x, 0) / r.length;
  const variance = r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(variance * periodsPerYear);
}

/** Market name, at most 64 bytes: "SOL ≥ 142.5 · Fri 4 Dec 4:00 PM ET". */
function marketName(asset, level, deadlineLabel) {
  const name = `${asset.short} ≥ ${level} · ${deadlineLabel}`;
  if (Buffer.byteLength(name, "utf8") > PM_AMM.maxNameBytes) {
    const shorter = `${asset.short} ≥ ${level} · ${deadlineLabel.replace(/ ET$/, "")}`;
    if (Buffer.byteLength(shorter, "utf8") > PM_AMM.maxNameBytes) throw new Error(`market name too long: ${name}`);
    return shorter;
  }
  return name;
}

module.exports = {
  SECS_PER_YEAR,
  yearsBetween,
  fairChance,
  typicalMove,
  sigmaNow,
  niceStep,
  stepFor,
  roundLevel,
  toBps,
  grid,
  ticketPrice,
  withFee,
  levelForPayout,
  bigMove,
  staysCalm,
  protectPlan,
  impliedVol,
  fearGauge,
  plainGreeks,
  realizedVol,
  marketName,
};
