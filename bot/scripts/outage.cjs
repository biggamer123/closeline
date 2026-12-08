"use strict";

// What happens when the price feed goes down during a settlement window? This takes a real
// published receipt, pretends the feed stopped at a given minute, and runs both the old rule (v2)
// and the current one (v3, shared/settlement.js, the same code the bot runs before settling).
//   node bot/scripts/outage.cjs <marketId> [--stop-at=7]   (minutes into the window; default 7)

const S = require("@closeline/shared");

const BOT_URL = process.env.BOT_URL || "https://closeline-bot-production.up.railway.app";
const MIN = 60_000;
const at = (ms) => new Date(ms).toISOString().slice(11, 19) + " UTC";

(async () => {
  const id = process.argv[2];
  if (!id) throw new Error("usage: node bot/scripts/outage.cjs <marketId> [--stop-at=7]");
  const stopAt = Number((process.argv.find((a) => a.startsWith("--stop-at=")) || "=7").split("=")[1]);
  const r = await (await fetch(`${BOT_URL}/receipts/${id}`)).json();
  if (r.error) throw new Error(`receipt ${id}: ${r.error}`);
  const startMs = Date.parse(r.window.start);
  const deadlineMs = Date.parse(r.deadline);
  const windowMs = (r.window.minutes || 15) * MIN;
  const cutMs = startMs + stopAt * MIN;
  const live = r.samples.filter((x) => x.publishTime * 1000 < cutMs);

  console.log(`\n${r.name} (market ${id})`);
  console.log(`Window ${at(startMs)} to ${at(deadlineMs)}. Real receipt: ${r.samples.length} prices, average ${r.average.toPrecision(8)}, ${r.result.toUpperCase()}.`);
  console.log(`Simulated outage: the feed stops at minute ${stopAt} (${at(cutMs)}), leaving ${live.length} prices.\n`);

  // Rule v2 (until 8 December): settle if there are at least max(3, window/30 s / 4) prices.
  const needed = Math.max(3, Math.floor(windowMs / 30_000 / 4));
  const avg = (xs) => xs.reduce((s, x) => s + x.price, 0) / xs.length;
  if (live.length >= needed) {
    const a = avg(live);
    console.log(`Rule v2: ${live.length} ≥ ${needed} prices, so it would have SETTLED on the first ${stopAt} minutes: average ${a.toPrecision(8)} → ${a >= r.level ? "YES" : "NO"}.`);
    console.log(`         Verify would then have failed its coverage check. That is the gap this rule change closes.\n`);
  } else {
    console.log(`Rule v2: only ${live.length} of ${needed} prices, so it would have tried the backup history or waited.\n`);
  }

  // Rule v3: the bot's own plan, step by step, with no backup history and the feed still down.
  const cov = S.windowCoverage(live, startMs, deadlineMs);
  console.log(`Rule v3, the same check Verify runs: ${cov.detail} → ${cov.ok ? "complete" : "INCOMPLETE, no winner from this window"}.`);
  const asset = S.getAsset(r.asset);
  const hasBackup = Boolean(asset.kraken || asset.vol?.history?.kind === "kraken");
  const steps = [
    hasBackup
      ? `1. Fetch Kraken's 1-minute closes for the same window (2 minutes after the deadline). If they cover it, settle on them; the receipt says "backup".`
      : `1. ${asset.short} has no backup history, so skip to step 2.`,
  ];
  for (let k = 1; k <= S.MAX_EXTRA_WINDOWS; k++) {
    const w = S.extraWindow(deadlineMs, windowMs, k);
    steps.push(`${k + 1}. Otherwise, if the prices published ${at(w.startMs)} to ${at(w.endMs)} cover that window, settle on it.`);
  }
  steps.push(`${S.MAX_EXTRA_WINDOWS + 2}. Otherwise don't settle: the market is listed as held at ${BOT_URL}/held for a manual check.`);
  console.log(steps.map((s) => `   ${s}`).join("\n"));

  // And with the feed back by the first extra window, what the plan returns.
  const back = S.extraWindow(deadlineMs, windowMs, 1);
  const recovered = [...live, ...r.samples.map((x) => ({ ...x, publishTime: x.publishTime + (back.startMs - startMs) / 1000 }))];
  const p = S.settlementPlan({ startMs, deadlineMs, windowMs, live: recovered, hasBackup: false, nowMs: back.endMs + MIN });
  console.log(`\nIf the feed is back for the next window, the plan returns: ${p.action} on ${p.how} window ${at(p.window.startMs)} to ${at(p.window.endMs)} (${p.samples.length} prices).`);
  const none = S.settlementPlan({ startMs, deadlineMs, windowMs, live, hasBackup: false, nowMs: deadlineMs + (S.MAX_EXTRA_WINDOWS + 1) * windowMs });
  console.log(`If it stays down: ${none.action}: ${none.reason}.`);
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
