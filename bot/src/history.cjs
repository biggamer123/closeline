"use strict";

// The chance of every open market over time, so the app can show how it moved.
// The bot already reads every market each minute; every 2 minutes it appends one point.

const fs = require("node:fs");
const path = require("node:path");
const { DATA_DIR } = require("./config.cjs");

const EVERY_MS = 2 * 60_000;
const MAX_POINTS = 3000;
let lastRecord = 0;

const dir = () => {
  const d = path.join(DATA_DIR, "history");
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function read(pda) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pda)) return null;
  const file = path.join(dir(), `${pda}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
}

function record(markets, now = Date.now()) {
  if (now - lastRecord < EVERY_MS) return;
  lastRecord = now;
  for (const m of markets) {
    if (m.resolved || m.chance == null) continue;
    const file = path.join(dir(), `${m.marketPda}.json`);
    const pts = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
    pts.push({ t: now, p: Math.round(m.chance * 10000) / 10000 });
    fs.writeFileSync(file, JSON.stringify(pts.slice(-MAX_POINTS)));
  }
}

module.exports = { read, record };
