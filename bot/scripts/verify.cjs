"use strict";

// Check a Closeline result without trusting the bot.
//   node bot/scripts/verify.cjs <marketId>            (reads the public receipt)
//   node bot/scripts/verify.cjs <marketId> --local    (reads data/receipts on this machine)
//   node bot/scripts/verify.cjs <marketId> --tamper   (demo: edits a copy of the receipt first,
//        to show the checks catch it; --tamper=price nudges one price up 1% (the default),
//        --tamper=drop removes a 5-minute stretch of prices, --tamper=result flips YES/NO)
// It fetches the receipt, the settlement transaction and the market from Solana devnet, runs every
// check in shared/verify.js, then compares the prices with an independent exchange (Kraken).

const fs = require("node:fs");
const path = require("node:path");
const { Connection, PublicKey } = require("@solana/web3.js");
const { verifyReceipt } = require("@closeline/shared/verify");
const S = require("@closeline/shared");
const { DEVNET_RPC, DATA_DIR, PM_AMM_PROGRAM_ID, DEVNET_USDC } = require("../src/config.cjs");
const { PmAmmClient } = require("@pm-amm/sdk");

const BOT_URL = process.env.BOT_URL || "https://closeline-bot-production.up.railway.app";

async function independentAverage(asset, startMs, endMs) {
  const pair = asset.vol?.history?.kind === "kraken" ? asset.vol.history.pair : asset.kraken?.pair || null;
  if (!pair) return null;
  const res = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1&since=${Math.floor((startMs - 60_000) / 1000)}`);
  const body = await res.json();
  const key = Object.keys(body.result || {}).find((k) => k !== "last");
  const closes = (key ? body.result[key] : [])
    .map((k) => ({ closeMs: (Number(k[0]) + 60) * 1000, price: Number(k[4]) }))
    .filter((k) => k.closeMs >= startMs && k.closeMs <= endMs + 1000)
    .map((k) => k.price);
  if (!closes.length) return null;
  return { source: `Kraken ${pair}`, average: closes.reduce((a, b) => a + b, 0) / closes.length, n: closes.length };
}

/** Edits the receipt in memory the way a dishonest settler might, and says what changed. */
function tamper(receipt, how) {
  const samples = receipt.samples || [];
  if (how === "drop") {
    const start = Date.parse(receipt.window.start) + 5 * 60e3;
    const before = samples.length;
    receipt.samples = samples.filter((s) => (s.at ?? s.publishTime * 1000) < start || (s.at ?? s.publishTime * 1000) > start + 5 * 60e3);
    receipt.average = receipt.samples.reduce((a, s) => a + s.price, 0) / receipt.samples.length;
    return `removed ${before - receipt.samples.length} prices from minutes 5-10 of the window and recomputed the average`;
  }
  if (how === "result") {
    receipt.result = receipt.result === "yes" ? "no" : "yes";
    return `flipped the result to ${receipt.result.toUpperCase()}`;
  }
  const i = Math.floor(samples.length / 2);
  const was = samples[i].price;
  samples[i].price = was * 1.01;
  return `raised price #${i + 1} from ${was} to ${samples[i].price.toPrecision(8)}`;
}

(async () => {
  const id = process.argv[2];
  if (!id) throw new Error("usage: node bot/scripts/verify.cjs <marketId> [--local]");
  const receipt = process.argv.includes("--local")
    ? JSON.parse(fs.readFileSync(path.join(DATA_DIR, "receipts", `${id}.json`), "utf8"))
    : await (await fetch(`${BOT_URL}/receipts/${id}`)).json();
  if (receipt.error) throw new Error(`receipt ${id}: ${receipt.error}`);
  const tamperArg = process.argv.find((a) => a.startsWith("--tamper"));
  if (tamperArg) console.log(`\nTAMPERED COPY: ${tamper(receipt, tamperArg.split("=")[1] || "price")}. The real receipt is unchanged.`);
  if (!(receipt.version >= 2)) {
    console.log(`Receipt ${id} was settled before on-chain stamps started, so it can't be checked against a stamp.`);
  }

  const connection = new Connection(DEVNET_RPC, "confirmed");
  const reader = PmAmmClient.readOnly(connection, PM_AMM_PROGRAM_ID, DEVNET_USDC);
  const [tx, market] = await Promise.all([
    connection.getParsedTransaction(receipt.resolveTx, { maxSupportedTransactionVersion: 0 }),
    reader.fetchMarket(new PublicKey(receipt.marketPda)),
  ]);
  const onChain = market && { resolved: market.resolved, winningSide: market.winningSide, authority: market.authority.toBase58(), endTs: market.endTs.toNumber() };

  console.log(`\n${receipt.name}  (market ${receipt.marketId}, settlement rule v${receipt.version ?? 1})`);
  console.log(`settlement transaction: https://explorer.solana.com/tx/${receipt.resolveTx}?cluster=devnet\n`);
  const checks = await verifyReceipt({ receipt, tx, onChain });
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.check.padEnd(52)} ${c.detail}`);

  const asset = S.getAsset(receipt.asset);
  const cross = () => independentAverage(asset, Date.parse(receipt.window.start), Date.parse(receipt.window.end));
  // Kraken occasionally drops a request; try twice.
  const ind = await cross().catch(() => new Promise((r) => setTimeout(r, 1500)).then(cross)).catch(() => null);
  if (ind) {
    const diff = Math.abs(ind.average / receipt.average - 1) * 100;
    // When the receipt's own prices came from Kraken, this is a consistency check, not an independent one.
    const label = String(receipt.source || "").startsWith("Kraken") ? "Prices agree with Kraken's 1-minute history" : "Prices agree with an independent exchange";
    console.log(`${diff < 0.5 ? "✓" : "✗"} ${label.padEnd(52)} ${ind.source} average ${ind.average.toPrecision(8)} over ${ind.n} minutes (${diff.toFixed(3)}% apart)`);
  } else {
    const hasPair = asset.kraken || asset.vol?.history?.kind === "kraken";
    const tooOld = Date.now() - Date.parse(receipt.window.end) > 11.5 * 3600e3; // Kraken keeps 720 one-minute prices
    const why = !hasPair ? `not available for ${asset.short}` : tooOld ? "Kraken only keeps the last 12 hours of 1-minute prices" : "Kraken didn't answer, try again";
    console.log(`· ${"Exchange cross-check".padEnd(52)} ${why}`);
  }

  const pyth = (receipt.samples || []).filter((s) => s.account && s.slot);
  if (pyth.length) {
    console.log(`\nEach Pyth price names its on-chain source, e.g. account ${pyth[0].account} at mainnet slot ${pyth[0].slot}:`);
    console.log(`  https://explorer.solana.com/address/${pyth[0].account}`);
  }
  const failed = checks.filter((c) => !c.ok).length;
  console.log(failed ? `\n${failed} check(s) failed.${tamperArg ? " The tampering is caught." : ""}` : "\nAll checks passed.");
  process.exitCode = failed ? 1 : 0;
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
