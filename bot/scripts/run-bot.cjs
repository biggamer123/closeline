"use strict";

// The always-on bot:
//   every 20 s   sample prices for open settlement windows, settle anything past its deadline
//   every 10 min open the next daily round (SOL, and SPY on weekdays) once today's has closed
//   every 2 min  record each open market's chance (for the app's charts)
//   every 5 min  index trades from the chain, rebuild the leaderboard and traction numbers
//   every 60 s   keeper: trade pools that drift more than 3 points from fair back toward fair
//   web          receipts, history and launch-your-own (see src/web.cjs; when PORT is set)
// Locally:  caffeinate -i node bot/scripts/run-bot.cjs   (caffeinate keeps the Mac awake)
// Server:   node bot/scripts/run-bot.cjs  with CREATOR_SECRET_KEY, DATA_DIR and PORT set

const fs = require("node:fs");
const path = require("node:path");
const S = require("@closeline/shared");
const { clientFor } = require("../src/client.cjs");
const { sampleTick, settleTick, unresolved } = require("../src/settle.cjs");
const { planRound, openMarkets, roundName } = require("../src/rounds.cjs");
const { listMarkets } = require("../src/chain.cjs");
const { startWeb } = require("../src/web.cjs");
const history = require("../src/history.cjs");
const { keeperTick } = require("../src/keeper.cjs");
const { indexTick, leaderboard } = require("../src/indexer.cjs");
const { devnet } = require("../src/client.cjs");
const { DATA_DIR, PORT } = require("../src/config.cjs");

const TICK_MS = 20_000;
const LIST_REFRESH_MS = 60_000;
const DAILY_CHECK_MS = 10 * 60_000;
const KEEPER_MS = 60_000;
const INDEX_MS = 5 * 60_000;
const DAILY_ASSETS = S.ASSETS.filter((a) => a.rounds.includes("daily"));

const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), ...a);

let markets = [];
let listedAt = 0;
let lastTickOk = 0;

async function refreshList(client, force = false) {
  if (!force && Date.now() - listedAt < LIST_REFRESH_MS) return;
  markets = await listMarkets(client);
  listedAt = Date.now();
}

async function maybeOpenDaily(client, now) {
  const names = new Set(markets.map((m) => m.name));
  for (const a of DAILY_ASSETS) {
    const deadline = S.nextDailyDeadline(now, { weekdaysOnly: a.homeMarket === "US_EQUITY" });
    const label = S.nyLabel(deadline);
    // A launched market can share the deadline, so only skip once the daily grid itself (3+ levels) is open.
    if (markets.filter((m) => m.asset === a.id && m.deadlineLabel === label && !m.test).length >= 3) continue;
    const { markets: planned, skipped } = await planRound({ kind: "daily", assetIds: [a.id], now });
    for (const s of skipped) log(`daily ${a.id}: not opened (${s.reason})`);
    if (planned.length) {
      log(`daily ${a.id}: opening ${planned.length} levels for ${label} (${roundName("daily", deadline)})`);
      await openMarkets(client, planned, { log, existingNames: names });
      await refreshList(client, true);
    }
  }
}

/** A fresh server starts with the receipts settled before it existed (bot/seed-receipts). */
function seedReceipts() {
  const from = path.join(__dirname, "..", "seed-receipts");
  const to = path.join(DATA_DIR, "receipts");
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    if (f.endsWith(".json") && !fs.existsSync(path.join(to, f))) fs.copyFileSync(path.join(from, f), path.join(to, f));
  }
}

// A redeploy stops the old copy with SIGTERM. Exit cleanly so it isn't reported as a crash.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log(`stopping (${signal})`);
    process.exit(0);
  });
}

(async () => {
  const { client } = clientFor("creator");
  seedReceipts();
  const state = {
    get markets() {
      return markets;
    },
    get lastTickOk() {
      return lastTickOk;
    },
    unresolvedCount: () => unresolved(markets).length,
    leaderboard: null,
    refresh: () => refreshList(client, true),
  };
  if (PORT) startWeb({ port: PORT, state, client, log });
  await refreshList(client, true);
  log(`Closeline bot started. ${markets.length} Closeline markets on-chain, ${unresolved(markets).length} unresolved.`);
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
          await refreshList(client);
          history.record(markets, now);
          const stored = await sampleTick(markets, now, log);
          if (stored) log(`stored ${stored} sample(s)`);
          await settleTick(client, markets, now, log);
          if (now - lastDaily >= DAILY_CHECK_MS) {
            lastDaily = now;
            await maybeOpenDaily(client, now);
          }
          lastTickOk = Date.now();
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

  // Trade index and leaderboard, on their own slow loop.
  let indexBusy = false;
  const reindex = async () => {
    if (indexBusy) return;
    indexBusy = true;
    try {
      await indexTick(devnet(), client, markets, log);
      state.leaderboard = await leaderboard(client, markets);
    } catch (e) {
      log(`index error: ${e.message || e}`);
    } finally {
      indexBusy = false;
    }
  };
  setTimeout(reindex, 30_000);
  setInterval(reindex, INDEX_MS);

  // The keeper runs on its own loop so a slow trade never delays sampling or settlement.
  // It needs the keeper wallet; without it (e.g. KEEPER_SECRET_KEY unset) it stays off.
  let keeperClient = null;
  try {
    keeperClient = clientFor("keeper").client;
  } catch (e) {
    log(`keeper: off (${e.message})`);
  }
  if (keeperClient && process.env.KEEPER_OFF !== "1") {
    let keeperBusy = false;
    const keep = async () => {
      if (keeperBusy) return;
      keeperBusy = true;
      try {
        await Promise.race([
          keeperTick(keeperClient, markets, log),
          new Promise((_, reject) => setTimeout(() => reject(new Error("keeper run took over 5 minutes")), 300_000)),
        ]);
      } catch (e) {
        log(`keeper error: ${e.message || e}`);
      } finally {
        keeperBusy = false;
      }
    };
    log("keeper: on");
    setTimeout(keep, 15_000);
    setInterval(keep, KEEPER_MS);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
