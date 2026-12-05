"use strict";

// The always-on bot:
//   every 20 s  sample prices for open settlement windows, settle anything past its deadline
//   every 10 min  open the next daily round (SOL, and SPY on weekdays) once today's has closed
// Run with:  caffeinate -i node bot/scripts/run-bot.cjs   (caffeinate keeps the Mac awake)

const S = require("@closeline/shared");
const { clientFor } = require("../src/client.cjs");
const { sampleTick, settleTick, openMarketsNow } = require("../src/settle.cjs");
const { planRound, openMarkets, roundName } = require("../src/rounds.cjs");
const store = require("../src/store.cjs");

const TICK_MS = 20_000;
const DAILY_CHECK_MS = 10 * 60_000;
const DAILY_ASSETS = S.ASSETS.filter((a) => a.rounds.includes("daily"));

const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), ...a);

async function maybeOpenDaily(client, now) {
  for (const a of DAILY_ASSETS) {
    const deadline = S.nextDailyDeadline(now, { weekdaysOnly: a.homeMarket === "US_EQUITY" });
    const round = roundName("daily", deadline);
    if (store.listMarkets().some((m) => m.round === round && m.asset === a.id)) continue;
    const { markets, skipped } = await planRound({ kind: "daily", assetIds: [a.id], now });
    for (const s of skipped) log(`daily ${a.id}: not opened (${s.reason})`);
    if (markets.length) {
      log(`daily ${a.id}: opening ${markets.length} levels for ${S.nyLabel(deadline)}`);
      await openMarkets(client, markets, { log });
    }
  }
}

(async () => {
  const { client } = clientFor("creator");
  log(`Closeline bot started. ${openMarketsNow().length} open markets.`);
  let lastDaily = 0;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    const now = Date.now();
    try {
      // A hung request must never freeze the bot: give each tick at most 3 minutes.
      await Promise.race([
        (async () => {
          const stored = await sampleTick(now, log);
          if (stored) log(`stored ${stored} sample(s)`);
          await settleTick(client, now, log);
          if (now - lastDaily >= DAILY_CHECK_MS) {
            lastDaily = now;
            await maybeOpenDaily(client, now);
          }
        })(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("tick took over 3 minutes")), 180_000)),
      ]);
    } catch (e) {
      log(`tick error: ${e.message || e}`);
    } finally {
      busy = false;
    }
  };
  await tick();
  setInterval(tick, TICK_MS);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
