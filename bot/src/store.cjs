"use strict";

// Local records of the markets the bot opened, their price samples and receipts.
// Files live in data/ (git-ignored): markets/<marketId>.json, samples/<key>.json, receipts/<marketId>.json.

const fs = require("node:fs");
const path = require("node:path");
const { DATA_DIR } = require("./config.cjs");

const dir = (name) => {
  const d = path.join(DATA_DIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, obj) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

function listMarkets() {
  const d = dir("markets");
  return fs
    .readdirSync(d)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson(path.join(d, f)));
}

function saveMarket(record) {
  writeJson(path.join(dir("markets"), `${record.marketId}.json`), record);
}

/** The market already opened for this round, asset and level, if any. */
function findMarket(round, assetId, level) {
  return listMarkets().find((m) => m.round === round && m.asset === assetId && m.level === level) || null;
}

/** Samples are shared by every level of one asset and deadline. */
function samplesKey(assetId, deadlineMs) {
  return `${assetId}-${new Date(deadlineMs).toISOString().replace(/[:.]/g, "")}`;
}

function readSamples(key) {
  const file = path.join(dir("samples"), `${key}.json`);
  return fs.existsSync(file) ? readJson(file) : [];
}

function appendSample(key, sample) {
  const samples = readSamples(key);
  if (samples.length && samples.at(-1).publishTime === sample.publishTime && samples.at(-1).price === sample.price) return false;
  samples.push(sample);
  writeJson(path.join(dir("samples"), `${key}.json`), samples);
  return true;
}

function receiptExists(marketId) {
  return fs.existsSync(path.join(dir("receipts"), `${marketId}.json`));
}

function saveReceipt(marketId, receipt) {
  const file = path.join(dir("receipts"), `${marketId}.json`);
  writeJson(file, receipt);
  return file;
}

/** A market the bot would not settle (rule v3: no complete window). Shown at /held. */
function saveHold(marketId, hold) {
  writeJson(path.join(dir("held"), `${marketId}.json`), hold);
}

function listHolds() {
  const d = dir("held");
  return fs.readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(d, f), "utf8")));
}

module.exports = { listMarkets, saveMarket, findMarket, samplesKey, readSamples, appendSample, receiptExists, saveReceipt, saveHold, listHolds };
