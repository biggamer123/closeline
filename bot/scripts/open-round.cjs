"use strict";

// Opens a round of markets on devnet.
//   node bot/scripts/open-round.cjs --kind weekly --deadline 2026-12-07 --dry-run
//   node bot/scripts/open-round.cjs --kind weekly --deadline 2026-12-07 --assets SOL,XAU
//   node bot/scripts/open-round.cjs --kind daily
// --deadline is a New York date; the deadline is 4:00 PM ET that day. Without it the next
// regular deadline is used (Friday for weekly, the next day's close for daily).
// Safe to re-run: levels already opened for the round are skipped.

const { LAMPORTS_PER_SOL } = require("@solana/web3.js");
const S = require("@closeline/shared");
const { planRound, openMarkets, deadlineFromDate } = require("../src/rounds.cjs");
const { clientFor, devnet } = require("../src/client.cjs");
const { listMarkets } = require("../src/chain.cjs");

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

(async () => {
  const kind = arg("kind") || "weekly";
  const deadlineMs = arg("deadline") ? deadlineFromDate(arg("deadline")) : undefined;
  const assetIds = arg("assets") ? arg("assets").split(",").map((s) => s.trim().toUpperCase()) : undefined;
  const dryRun = process.argv.includes("--dry-run");

  const { markets, skipped } = await planRound({ kind, deadlineMs, assetIds });
  const byAsset = {};
  for (const m of markets) (byAsset[m.asset] ??= []).push(m);
  for (const [asset, ms] of Object.entries(byAsset)) {
    const m0 = ms[0];
    console.log(`\n${asset} · ${m0.round} · deadline ${S.nyLabel(m0.deadlineMs)} · trading stops ${S.nyLabel(m0.marketEndMs)}`);
    console.log(`  price ${m0.priceAtPlan.toPrecision(6)} (${m0.priceVia}) · vol ${(m0.sigma * 100).toFixed(1)}% (${m0.sigmaSource}) · step ${m0.stepPct}% · $${m0.poolUsd} pools`);
    for (const m of ms) console.log(`    ${(m.pct >= 0 ? "+" : "") + m.pct}%`.padEnd(12) + `${String(m.level).padEnd(12)}${(m.fairChance * 100).toFixed(1).padStart(5)}%  "${m.name}"`);
  }
  for (const s of skipped) console.log(`\n${s.asset}: skipped (${s.reason})`);
  const usd = markets.reduce((s, m) => s + m.poolUsd, 0);
  console.log(`\n${markets.length} markets, $${usd} test USDC, about ${(markets.length * 0.03).toFixed(2)} devnet SOL`);
  if (dryRun || markets.length === 0) return;

  const { client, keypair } = clientFor("creator");
  const sol = (await devnet().getBalance(keypair.publicKey)) / LAMPORTS_PER_SOL;
  if (sol < markets.length * 0.04) throw new Error(`creator has ${sol} SOL, not enough for ${markets.length} markets`);
  console.log(`\nOpening (creator has ${sol.toFixed(3)} SOL)…`);
  const existingNames = new Set((await listMarkets(client)).map((m) => m.name));
  const res = await openMarkets(client, markets, { existingNames });
  console.log(`\nDone: ${res.opened.length} opened, ${res.existing.length} already open, ${res.failed.length} failed`);
  if (res.failed.length) process.exitCode = 1;
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
