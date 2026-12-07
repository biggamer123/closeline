"use strict";

// pm-AMM market helpers: current state and exact swap quotes.
// Ported to JavaScript from the official helpers at https://predict-pm-amm.dev/helpers/pm-amm-helpers.ts
//
// On-chain reserves are stored as of lastAccrualTs and liquidity decays as
// L_eff = L_0·√(T−t). marketState() rescales reserves to now the way the program does,
// and quoteSwap() reproduces the program's swap maths with the 2% fee.

const { capitalPhi, i80f48ToNumber, phi } = require("@pm-amm/sdk/math");

const FEE_BPS = 200; // 2% on the USDC leg; YES<->NO is free
const Z_CLAMP = 5.9; // the program clamps the sell-side z to ±5.9

const nowSecs = () => Math.floor(Date.now() / 1000);

/** State of a market as the program would see it at `now` (after accrual). */
function marketState(m, now = nowSecs()) {
  const endTs = m.endTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const secondsLeft = Math.max(endTs - now, 0);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(m.reserveYes) * scale;
  const y = i80f48ToNumber(m.reserveNo) * scale;
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  const price = winner ? (winner === "yes" ? 1 : 0) : lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5;
  return { x, y, lEff, price, secondsLeft, expired: secondsLeft === 0, resolved: m.resolved, winner };
}

// The pm-AMM curve: x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L
const base = (u) => u * capitalPhi(u) + phi(u);

function solveU(f, target, increasing) {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
const xFromY = (y, L) => y - L * solveU(base, y / L, true);
const yFromX = (x, L) => x + solveU((v) => base(v) - v, x / L, false) * L;

function curveOut(s, dir, dIn) {
  const { x, y, lEff: L } = s;
  const clampZ = (z) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));
  switch (dir) {
    case "usdcToYes":
      return dIn + (x - xFromY(y + dIn, L));
    case "usdcToNo":
      return dIn + (y - yFromX(x + dIn, L));
    case "yesToUsdc":
      return y - L * base(clampZ((y - x - dIn) / L));
    case "noToUsdc": {
      const z = clampZ((y - x + dIn) / L);
      return x - L * (base(z) - z);
    }
    case "yesToNo":
      return y - yFromX(x + dIn, L);
    case "noToYes":
      return x - xFromY(y + dIn, L);
    default:
      throw new Error(`unknown direction ${dir}`);
  }
}

/** Exact quote for client.send.swap. amountIn in raw 6-dp units (5_000_000 = 5 USDC). */
function quoteSwap(m, direction, amountIn, now = nowSecs()) {
  const s = marketState(m, now);
  if (s.resolved || s.expired) throw new Error("market is resolved or expired: no swaps");
  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const usdcOut = direction === "yesToUsdc" || direction === "noToUsdc";
  const feeIn = usdcIn ? Math.floor((amountIn * FEE_BPS) / 10_000) : 0;
  const gross = Math.max(Math.floor(curveOut(s, direction, amountIn - feeIn)), 0);
  const feeOut = usdcOut ? Math.floor((gross * FEE_BPS) / 10_000) : 0;
  const out = gross - feeOut;
  return { out, fee: feeIn + feeOut, avgPrice: amountIn > 0 ? out / amountIn : 0 };
}

/** minOutput for a swap with slippageBps tolerance (default 1%). */
function minOutput(q, slippageBps = 100) {
  return Math.floor((q.out * (10_000 - slippageBps)) / 10_000);
}

/** Read many markets in one RPC call. Null for addresses that aren't markets. */
function fetchMarkets(client, pdas) {
  return client.program.account.market.fetchMultiple(pdas);
}

// ---- Closeline additions: where a trade leaves the price, and how big a trade reaches a target ----

/** The pool's YES price after a swap of amountIn (raw units), following the same curve maths. */
function priceAfterSwap(m, direction, amountIn, now = nowSecs()) {
  const s = marketState(m, now);
  const L = s.lEff;
  const clampZ = (z) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));
  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const net = usdcIn ? amountIn - Math.floor((amountIn * FEE_BPS) / 10_000) : amountIn;
  switch (direction) {
    case "usdcToYes":
      return capitalPhi(solveU(base, (s.y + net) / L, true));
    case "usdcToNo":
      return capitalPhi(solveU((v) => base(v) - v, (s.x + net) / L, false));
    case "yesToUsdc":
      return capitalPhi(clampZ((s.y - s.x - net) / L));
    case "noToUsdc":
      return capitalPhi(clampZ((s.y - s.x + net) / L));
    default:
      throw new Error(`priceAfterSwap: unsupported direction ${direction}`);
  }
}

/**
 * The smallest swap (raw units, at most maxAmount) that moves the YES price to `target`.
 * Buying YES or selling NO raises the price; buying NO or selling YES lowers it.
 * Returns { amount, reaches } where reaches is false if maxAmount isn't enough.
 */
function amountToReach(m, direction, target, maxAmount, now = nowSecs()) {
  const raises = direction === "usdcToYes" || direction === "noToUsdc";
  const reached = (amt) => (raises ? priceAfterSwap(m, direction, amt, now) >= target : priceAfterSwap(m, direction, amt, now) <= target);
  const max = Math.floor(maxAmount);
  if (max <= 0) return { amount: 0, reaches: false };
  if (!reached(max)) return { amount: max, reaches: false };
  // Search whole raw units: the 2% fee is rounded down per unit, so the amount after the fee
  // only rises with whole amounts. A fractional search rounded up could land a unit short.
  let lo = 0; // never reaches (zero moves nothing)
  let hi = max; // always reaches
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (reached(mid)) hi = mid;
    else lo = mid;
  }
  return { amount: hi, reaches: true };
}

/**
 * The USDC (raw) needed to receive at least `outRaw` tickets from a buy (usdcToYes / usdcToNo),
 * fee and slippage included. Returns null if even maxIn isn't enough.
 */
function amountForOutput(m, direction, outRaw, maxIn, now = nowSecs()) {
  if (outRaw <= 0) return 0;
  const max = Math.floor(maxIn);
  if (quoteSwap(m, direction, max, now).out < outRaw) return null;
  let lo = 0;
  let hi = max;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (quoteSwap(m, direction, mid, now).out >= outRaw) hi = mid;
    else lo = mid;
  }
  return hi;
}

module.exports = { marketState, quoteSwap, minOutput, fetchMarkets, priceAfterSwap, amountToReach, amountForOutput };
