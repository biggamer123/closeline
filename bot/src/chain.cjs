"use strict";

// Closeline's markets read straight from the chain, so the bot keeps no market list of its own
// and a restart or redeploy can't lose track of anything.
//
// Every market the creator wallet opens is named "<asset> ≥ <level> · <deadline>", and its
// on-chain end time is the start of the settlement window. The deadline is that end time
// plus the asset tier's window length.

const S = require("@closeline/shared");
const { marketState } = require("@closeline/shared/pmamm");

const NAME_RE = /^(TEST )?(.+?) ≥ ([\d.]+) · (.+)$/;
const BY_SHORT = new Map(S.ASSETS.map((a) => [a.short, a]));
const TEST_WINDOW_MINS = 2; // bot/scripts/test-settle.cjs

function decodeName(bytes) {
  const arr = Uint8Array.from(bytes);
  const end = arr.indexOf(0);
  return Buffer.from(end === -1 ? arr : arr.subarray(0, end)).toString("utf8");
}

/** A market account as the record the settle loop works with, or null if it isn't ours. */
function toRecord(publicKey, account) {
  const name = decodeName(account.name);
  const m = NAME_RE.exec(name);
  if (!m) return null;
  const asset = BY_SHORT.get(m[2]);
  if (!asset) return null;
  const isTest = Boolean(m[1]);
  const windowMins = isTest ? TEST_WINDOW_MINS : S.tierOf(asset.tier).windowMins;
  const windowStartMs = account.endTs.toNumber() * 1000;
  return {
    marketId: account.marketId.toString(),
    marketPda: publicKey.toBase58(),
    name,
    asset: asset.id,
    tier: asset.tier,
    level: Number(m[3]),
    deadlineLabel: m[4],
    windowMins,
    windowStartMs,
    marketEndMs: windowStartMs,
    // Opening rounds the end time down by up to a second; real deadlines are on the minute.
    deadlineMs: isTest ? windowStartMs + windowMins * 60e3 : Math.round((windowStartMs + windowMins * 60e3) / 60e3) * 60e3,
    resolved: account.resolved,
    winningSide: account.winningSide,
    // The pool's chance that it ends at or above the level, right now.
    chance: account.resolved ? null : marketState(account).price,
    test: isTest,
  };
}

/** Every Closeline market (opened by the creator wallet). */
async function listMarkets(client) {
  const creator = client.walletPubkey();
  const rows = await client.program.account.market.all([{ memcmp: { offset: 8, bytes: creator.toBase58() } }]);
  return rows.map(({ publicKey, account }) => toRecord(publicKey, account)).filter(Boolean);
}

module.exports = { listMarkets, toRecord, decodeName };
