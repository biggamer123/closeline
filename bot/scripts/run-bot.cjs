"use strict";

// The always-on bot:
//   every 20 s   sample prices for open settlement windows, settle anything past its deadline
//   every 10 min open the next daily round (SOL, and SPY on weekdays) once today's has closed
//   web          GET /health, GET /receipts, GET /receipts/<marketId> (when PORT is set)
// Locally:  caffeinate -i node bot/scripts/run-bot.cjs   (caffeinate keeps the Mac awake)
// Server:   node bot/scripts/run-bot.cjs  with CREATOR_SECRET_KEY, DATA_DIR and PORT set

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const S = require("@closeline/shared");
const { clientFor } = require("../src/client.cjs");
const { sampleTick, settleTick, unresolved } = require("../src/settle.cjs");
const { planRound, openMarkets, roundName } = require("../src/rounds.cjs");
const { listMarkets } = require("../src/chain.cjs");
const { DATA_DIR, PORT } = require("../src/config.cjs");

const TICK_MS = 20_000;
const LIST_REFRESH_MS = 60_000;
const DAILY_CHECK_MS = 10 * 60_000;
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
    if (markets.some((m) => m.asset === a.id && m.deadlineLabel === label && !m.test)) continue;
    const { markets: planned, skipped } = await planRound({ kind: "daily", assetIds: [a.id], now });
    for (const s of skipped) log(`daily ${a.id}: not opened (${s.reason})`);
    if (planned.length) {
      log(`daily ${a.id}: opening ${planned.length} levels for ${label} (${roundName("daily", deadline)})`);
      await openMarkets(client, planned, { log, existingNames: names });
      await refreshList(client, true);
    }
  }
}

function startWeb() {
  if (!PORT) return;
  const receiptsDir = path.join(DATA_DIR, "receipts");
  const send = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(body));
  };
  http
    .createServer((req, res) => {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/health") {
        const ok = Date.now() - lastTickOk < 5 * 60_000;
        return send(res, ok ? 200 : 503, { ok, lastTickOk: new Date(lastTickOk).toISOString(), open: unresolved(markets).length });
      }
      if (url.pathname === "/receipts") {
        const files = fs.existsSync(receiptsDir) ? fs.readdirSync(receiptsDir).filter((f) => f.endsWith(".json")) : [];
        const list = files
          .map((f) => JSON.parse(fs.readFileSync(path.join(receiptsDir, f), "utf8")))
          // Wednesday's first end-to-end test receipt used an older shape: { market: {...}, ... }.
          .map(({ samples, market, ...r }) => (market ? { ...r, marketId: String(market.marketId), name: market.name, asset: market.asset, level: market.level, settledAt: r.window?.end } : r))
          .sort((a, b) => ((a.settledAt || "") < (b.settledAt || "") ? 1 : -1));
        return send(res, 200, list);
      }
      const m = /^\/receipts\/(\d+)$/.exec(url.pathname);
      if (m) {
        const file = path.join(receiptsDir, `${m[1]}.json`);
        if (!fs.existsSync(file)) return send(res, 404, { error: "not found" });
        return send(res, 200, JSON.parse(fs.readFileSync(file, "utf8")));
      }
      send(res, 404, { error: "not found" });
    })
    .listen(PORT, () => log(`web: listening on ${PORT}`));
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

(async () => {
  const { client } = clientFor("creator");
  seedReceipts();
  startWeb();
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
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
