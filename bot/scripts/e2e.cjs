"use strict";

// One SOL market, end to end on devnet:
//   1. read SOL from Pyth and price a level at today's price
//   2. the creator wallet opens the market at that fair chance with a $50 pool
//   3. the keeper wallet buys $5 of YES
//   4. at the market's end time the settlement window opens: sample Pyth, average
//   5. the creator resolves YES or NO, winners collect, a receipt is written
//
// Usage: node bot/scripts/e2e.cjs [--duration 360] [--window 60] [--resume <marketPda>]

const fs = require("node:fs");
const path = require("node:path");
const { PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const S = require("@closeline/shared");
const { marketState, quoteSwap, minOutput } = require("@closeline/shared/pmamm");
const { readPrices } = require("../src/feeds/pyth-onchain.cjs");
const { clientFor, devnet, explain } = require("../src/client.cjs");
const { DATA_DIR } = require("../src/config.cjs");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const asset = S.getAsset("SOL");
const POOL_USD = 50;
const KEEPER_BUY_USD = 5;

async function solPrice() {
  const [p] = await readPrices([asset.pyth.feedId]);
  const ok = S.priceUsable(p, asset.tier);
  if (!ok.ok) throw new Error(`SOL price not usable: ${ok.reason}`);
  return p;
}

function save(dir, name, obj) {
  const d = path.join(DATA_DIR, dir);
  fs.mkdirSync(d, { recursive: true });
  const file = path.join(d, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  return file;
}

async function openMarket(creator, durationSecs, windowSecs) {
  const p = await solPrice();
  const nowMs = Date.now();
  const endMs = nowMs + durationSecs * 1000;
  const deadlineMs = endMs + windowSecs * 1000;
  const sigma = S.sigmaNow(asset, asset.vol.fallback, nowMs);
  const years = S.yearsBetween(nowMs, deadlineMs);
  const level = S.roundLevel(p.price);
  const chance = S.fairChance({ price: p.price, level, sigma, years });
  const name = S.marketName(asset, level, S.nyLabel(deadlineMs));
  log(`SOL ${p.price.toFixed(4)} · level ${level} · fair chance ${(chance * 100).toFixed(1)}% · "${name}"`);

  const res = await creator.send.createMarket({
    name,
    durationSecs,
    initialPriceBps: S.toBps(chance),
    depositUsdc: POOL_USD,
  });
  log(`opened market #${res.marketId} ${res.marketPda} (tx ${res.signature})`);
  const record = {
    asset: asset.id,
    marketId: res.marketId,
    marketPda: res.marketPda,
    name,
    level,
    openedAt: new Date(nowMs).toISOString(),
    priceAtOpen: p.price,
    sigma,
    fairChance: chance,
    initialPriceBps: S.toBps(chance),
    poolUsd: POOL_USD,
    marketEndMs: endMs,
    deadlineMs,
    windowSecs,
    createTx: res.signature,
  };
  save("markets", String(res.marketId), record);
  return record;
}

async function keeperBuysYes(keeper, marketPda) {
  const m = await keeper.fetchMarket(marketPda);
  const amount = KEEPER_BUY_USD * 1e6;
  const q = quoteSwap(m, "usdcToYes", amount);
  const sig = await keeper.send.swap(marketPda, "usdcToYes", amount, minOutput(q, 100));
  const after = marketState(await keeper.fetchMarket(marketPda));
  log(`keeper bought ${(q.out / 1e6).toFixed(2)} YES for $${KEEPER_BUY_USD} (${((amount / q.out) * 100).toFixed(1)}¢ each, fee included); YES now ${(after.price * 100).toFixed(1)}¢ (tx ${sig})`);
  return sig;
}

async function sampleWindow(record) {
  const startMs = record.marketEndMs;
  const endMs = record.deadlineMs;
  const samples = [];
  if (Date.now() < startMs) {
    log(`waiting ${Math.round((startMs - Date.now()) / 1000)}s for trading to stop and the window to open`);
    await sleep(startMs - Date.now() + 1000);
  }
  log(`settlement window open until ${new Date(endMs).toISOString().slice(11, 19)}`);
  while (Date.now() < endMs) {
    try {
      const p = await solPrice();
      if (!samples.length || samples.at(-1).publishTime !== p.publishTime) {
        samples.push({ price: p.price, conf: p.conf, publishTime: p.publishTime });
      }
    } catch (e) {
      log(`sample skipped: ${e.message}`);
    }
    await sleep(10_000);
  }
  if (samples.length === 0) throw new Error("no usable samples in the window; not resolving");
  const average = samples.reduce((s, x) => s + x.price, 0) / samples.length;
  return { samples, average };
}

(async () => {
  const durationSecs = Math.max(S.PM_AMM.minDurationSecs, Number(arg("duration", 360)));
  const windowSecs = Number(arg("window", 60));
  const { client: creator, keypair: creatorKp } = clientFor("creator");
  const { client: keeper } = clientFor("keeper");

  const sol = (await devnet().getBalance(creatorKp.publicKey)) / LAMPORTS_PER_SOL;
  if (sol < 0.06) {
    throw new Error(`creator wallet ${creatorKp.publicKey.toBase58()} has ${sol} devnet SOL; opening a market needs about 0.05`);
  }

  let record;
  const resume = arg("resume");
  if (resume) {
    const file = fs.readdirSync(path.join(DATA_DIR, "markets")).map((f) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, "markets", f))));
    record = file.find((r) => r.marketPda === resume || String(r.marketId) === resume);
    if (!record) throw new Error(`no saved market ${resume}`);
    log(`resuming market #${record.marketId}`);
  } else {
    record = await openMarket(creator, durationSecs, windowSecs);
    record.keeperBuyTx = await keeperBuysYes(keeper, new PublicKey(record.marketPda));
    save("markets", String(record.marketId), record);
  }

  const marketPda = new PublicKey(record.marketPda);
  const { samples, average } = await sampleWindow(record);
  const side = average >= record.level ? "yes" : "no";
  log(`average of ${samples.length} samples: ${average.toFixed(4)} vs level ${record.level} → ${side.toUpperCase()}`);

  const resolveTx = await creator.send.resolveMarket(marketPda, side);
  log(`resolved ${side.toUpperCase()} (tx ${resolveTx})`);

  const claims = {};
  if (side === "yes") {
    claims.keeper = await keeper.send.claimWinnings(marketPda).catch((e) => `failed: ${explain(e)}`);
    log(`keeper collected winnings: ${claims.keeper}`);
  }
  claims.creatorResiduals = await creator.send.claimLpResiduals(marketPda).catch((e) => `failed: ${explain(e)}`);
  claims.creatorWinnings = await creator.send.claimWinnings(marketPda).catch((e) => `failed: ${explain(e)}`);
  log(`creator collected pool leftovers: ${claims.creatorResiduals} / ${claims.creatorWinnings}`);

  const receipt = {
    market: record,
    window: { start: new Date(record.marketEndMs).toISOString(), end: new Date(record.deadlineMs).toISOString() },
    sampleCount: samples.length,
    samples,
    average,
    widestConfidence: Math.max(...samples.map((s) => s.conf)),
    result: side,
    resolveTx,
    claims,
    source: { feed: asset.pyth.symbol, feedId: asset.pyth.feedId, via: "Pyth sponsored price account on Solana mainnet" },
  };
  const file = save("receipts", String(record.marketId), receipt);
  log(`receipt written to ${path.relative(process.cwd(), file)}`);
})().catch((e) => {
  console.error(`\nE2E failed: ${explain(e)}`);
  process.exit(1);
});
