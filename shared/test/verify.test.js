"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../verify");

const start = Date.parse("2026-12-07T20:45:00Z");
const end = Date.parse("2026-12-07T21:00:00Z");
const receipt = (times) => ({ window: { start: new Date(start).toISOString(), end: new Date(end).toISOString() }, samples: times.map((t) => ({ price: 1, at: start + t * 1000 })) });

test("prices every 30 s cover a 15-minute window", () => {
  const every30 = Array.from({ length: 30 }, (_, i) => 15 + i * 30);
  assert.equal(V.sampleCoverage(receipt(every30)).ok, true);
});

test("a 5-minute hole in the prices is caught", () => {
  const withHole = Array.from({ length: 30 }, (_, i) => 15 + i * 30).filter((t) => t < 300 || t > 600);
  const c = V.sampleCoverage(receipt(withHole));
  assert.equal(c.ok, false);
  assert.ok(c.largestMs > 300_000);
});

test("prices that stop early or start late are caught", () => {
  assert.equal(V.sampleCoverage(receipt([10, 60, 120, 180])).ok, false, "nothing after minute 3");
  assert.equal(V.sampleCoverage(receipt([600, 700, 800, 890])).ok, false, "nothing before minute 10");
});

test("no prices at all fails", () => {
  assert.equal(V.sampleCoverage(receipt([])).ok, false);
});

test("the receipt fingerprint ignores key order", async () => {
  const r = { marketId: "1", marketPda: "p", name: "n", asset: "SOL", level: 60, deadline: "d", window: { start: "a", end: "b" }, source: "s", samples: [{ price: 1, at: 2 }], average: 1, result: "yes" };
  const shuffled = { result: "yes", average: 1, samples: [{ at: 2, price: 1 }], source: "s", window: { end: "b", start: "a" }, deadline: "d", level: 60, asset: "SOL", name: "n", marketPda: "p", marketId: "1" };
  assert.equal(await V.receiptHash(r), await V.receiptHash(shuffled));
});
