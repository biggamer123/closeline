"use strict";

// Times are handled in New York time because US markets set the deadlines.
const NY = "America/New_York";

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: NY,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of a moment in New York. */
function nyParts(ms) {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    y: +parts.year,
    m: +parts.month,
    d: +parts.day,
    hh: +parts.hour,
    mm: +parts.minute,
    ss: +parts.second,
    weekday: WEEKDAYS[parts.weekday],
  };
}

/** The UTC moment of a New York wall-clock time. */
function nyTime(y, m, d, hh = 0, mm = 0) {
  const wanted = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wanted + 5 * 3600e3;
  for (let i = 0; i < 3; i++) {
    const p = nyParts(guess);
    const seen = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
    guess += wanted - seen;
  }
  return guess;
}

/** New York date (y, m, d) shifted by a number of days. */
function addDays({ y, m, d }, days) {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

// NYSE full-day holidays that matter for the hackathon window and soon after.
const US_HOLIDAYS = new Set(["2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15"]);

function isoDate({ y, m, d }) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** True during US stock market regular hours (9:30 to 16:00 New York, weekdays, not holidays). */
function isUsEquityOpen(ms) {
  const p = nyParts(ms);
  if (p.weekday === 0 || p.weekday === 6) return false;
  if (US_HOLIDAYS.has(isoDate(p))) return false;
  const mins = p.hh * 60 + p.mm;
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

/**
 * True when the asset's price feed is trading at `ms`, so a settlement window there gets real prices.
 * Crypto and Solana tokens trade all the time. SPY only in US regular hours. Gold and FX close
 * from Friday 17:00 to Sunday 18:00 New York, plus a daily break from 17:00 to 18:00.
 */
function isFeedOpen(asset, ms) {
  if (asset.type === "index-fund") return isUsEquityOpen(ms);
  if (asset.type === "metal" || asset.type === "fx") {
    const p = nyParts(ms);
    const mins = p.hh * 60 + p.mm;
    if (p.weekday === 6) return false;
    if (p.weekday === 5 && mins >= 17 * 60) return false;
    if (p.weekday === 0 && mins < 18 * 60) return false;
    return !(mins >= 17 * 60 && mins < 18 * 60);
  }
  return true;
}

function isHomeMarketOpen(homeMarket, ms) {
  if (!homeMarket) return true;
  if (homeMarket === "US_EQUITY") return isUsEquityOpen(ms);
  throw new Error(`Unknown home market ${homeMarket}`);
}

/** The next weekly deadline: Friday 16:00 New York, strictly after `ms`. */
function nextWeeklyDeadline(ms) {
  const p = nyParts(ms);
  let date = { y: p.y, m: p.m, d: p.d };
  const daysToFri = (5 - p.weekday + 7) % 7;
  date = addDays(date, daysToFri);
  let t = nyTime(date.y, date.m, date.d, 16, 0);
  if (t <= ms) {
    date = addDays(date, 7);
    t = nyTime(date.y, date.m, date.d, 16, 0);
  }
  return t;
}

/** The next daily deadline at 16:00 New York after `ms`. Weekdays only for stock assets. */
function nextDailyDeadline(ms, { weekdaysOnly }) {
  const p = nyParts(ms);
  let date = { y: p.y, m: p.m, d: p.d };
  for (let i = 0; i < 10; i++) {
    const t = nyTime(date.y, date.m, date.d, 16, 0);
    const wd = nyParts(t).weekday;
    const tradingDay = !weekdaysOnly || (wd !== 0 && wd !== 6 && !US_HOLIDAYS.has(isoDate(date)));
    if (t > ms && tradingDay) return t;
    date = addDays(date, 1);
  }
  throw new Error("no daily deadline found");
}

/**
 * Settlement window for a deadline. Trading stops when the window opens,
 * so the pm-AMM market's end time is the window start.
 */
function settlementWindow(deadlineMs, windowMins) {
  const start = deadlineMs - windowMins * 60e3;
  return { start, end: deadlineMs, marketEndMs: start };
}

/** SPY weekend gap: reference = Friday's last 15 min, result = Monday's first 15 min. */
function weekendGap(fridayDeadlineMs) {
  const p = nyParts(fridayDeadlineMs);
  let mon = addDays({ y: p.y, m: p.m, d: p.d }, 3);
  while (US_HOLIDAYS.has(isoDate(mon))) mon = addDays(mon, 1);
  const open = nyTime(mon.y, mon.m, mon.d, 9, 30);
  return {
    reference: { start: fridayDeadlineMs - 15 * 60e3, end: fridayDeadlineMs },
    result: { start: open, end: open + 15 * 60e3 },
    marketEndMs: open,
  };
}

/** Short label like "Fri 4 Dec 4:00 PM ET". */
function nyLabel(ms) {
  const s = new Intl.DateTimeFormat("en-US", {
    timeZone: NY,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
  return `${s} ET`;
}

module.exports = {
  NY,
  nyParts,
  nyTime,
  addDays,
  isUsEquityOpen,
  isFeedOpen,
  isHomeMarketOpen,
  nextWeeklyDeadline,
  nextDailyDeadline,
  settlementWindow,
  weekendGap,
  nyLabel,
  US_HOLIDAYS,
};
