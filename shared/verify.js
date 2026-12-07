"use strict";

// Verifiable settlement.
//
// When the bot settles a market it writes a short stamp onto Solana in the SAME transaction
// as the result, using the Memo program:
//   closeline:v2 m=<marketId> lvl=<level> avg=<average> n=<samples> r=<YES|NO> h=<sha256 of the receipt core>
// The receipt (every price sample, the window, the average) is published by the bot. Anyone can
// then check, without trusting the bot:
//   1. the receipt's fingerprint matches the stamp written on-chain at settlement time
//   2. the average really is the mean of the published samples
//   3. average ≥ level gives the published result
//   4. the market's on-chain result matches
//   5. the settlement transaction was signed by the market's creator, after trading stopped
// Works in Node and in the browser (WebCrypto).

const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const MAX_GAP_MS = 120_000; // longest allowed gap between settlement prices

/** JSON with object keys sorted at every level, so the same data always hashes the same. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The part of a receipt that is fingerprinted (everything decided before the settle transaction). */
function receiptCore(r) {
  return {
    marketId: String(r.marketId),
    marketPda: r.marketPda,
    name: r.name,
    asset: r.asset,
    level: r.level,
    deadline: r.deadline,
    window: r.window,
    source: r.source,
    samples: r.samples,
    average: r.average,
    result: r.result,
  };
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function receiptHash(r) {
  return sha256Hex(canonical(receiptCore(r)));
}

function memoText(r, hash) {
  return `closeline:v2 m=${r.marketId} lvl=${r.level} avg=${Number(r.average).toPrecision(10)} n=${r.samples.length} r=${String(r.result).toUpperCase()} h=${hash}`;
}

function parseMemo(text) {
  const m = /closeline:v2 m=(\d+) lvl=([\d.]+) avg=([\d.e+-]+) n=(\d+) r=(YES|NO) h=([0-9a-f]{64})/.exec(text || "");
  if (!m) return null;
  return { marketId: m[1], level: Number(m[2]), average: Number(m[3]), samples: Number(m[4]), result: m[5].toLowerCase(), hash: m[6] };
}

/** The Closeline memo inside a parsed transaction (getParsedTransaction), if any. */
function memoFromParsedTx(tx) {
  const ixs = tx?.transaction?.message?.instructions || [];
  for (const ix of ixs) {
    const pid = typeof ix.programId === "string" ? ix.programId : ix.programId?.toBase58?.();
    if (pid === MEMO_PROGRAM_ID && typeof ix.parsed === "string" && ix.parsed.startsWith("closeline:")) return ix.parsed;
  }
  const logs = tx?.meta?.logMessages || [];
  const line = logs.find((l) => l.includes("closeline:v2"));
  return line ? line.slice(line.indexOf("closeline:v2")).replace(/"$/, "") : null;
}

/**
 * Runs every check. Inputs:
 *   receipt     the published receipt (JSON)
 *   tx          the settlement transaction, from getParsedTransaction(receipt.resolveTx)
 *   onChain     { resolved, winningSide (1 YES, 2 NO), authority (base58), endTs (seconds) } from the market account
 * Returns [{ check, ok, detail }].
 */
/** Largest gap between consecutive prices, counting the window's start and end, against the limit. */
function sampleCoverage(receipt) {
  const start = Date.parse(receipt.window.start);
  const end = Date.parse(receipt.window.end);
  const times = (receipt.samples || []).map((x) => x.at ?? x.publishTime * 1000).sort((a, b) => a - b);
  const limitMs = Math.min(MAX_GAP_MS, (end - start) / 4);
  if (!times.length) return { ok: false, detail: "no prices", largestMs: Infinity, limitMs };
  const edges = [start, ...times.map((t) => Math.min(Math.max(t, start), end)), end];
  let largestMs = 0;
  for (let i = 1; i < edges.length; i++) largestMs = Math.max(largestMs, edges[i] - edges[i - 1]);
  return { ok: largestMs <= limitMs, detail: `${times.length} prices, largest gap ${Math.round(largestMs / 1000)} s (limit ${Math.round(limitMs / 1000)} s)`, largestMs, limitMs };
}

async function verifyReceipt({ receipt, tx, onChain }) {
  const checks = [];
  const add = (check, ok, detail) => checks.push({ check, ok: Boolean(ok), detail });

  const hash = await receiptHash(receipt);
  const memo = parseMemo(memoFromParsedTx(tx));
  add("Stamp found in the settlement transaction", memo, memo ? "closeline:v2 memo present" : "no Closeline stamp in this transaction");
  if (memo) {
    add("Receipt matches the on-chain stamp", memo.hash === hash, memo.hash === hash ? `fingerprint ${hash.slice(0, 16)}…` : `receipt ${hash.slice(0, 12)}… vs stamp ${memo.hash.slice(0, 12)}…`);
    add("Stamp is for this market", memo.marketId === String(receipt.marketId), `market ${memo.marketId}`);
  }

  const prices = (receipt.samples || []).map((s) => s.price);
  const mean = prices.reduce((a, b) => a + b, 0) / (prices.length || 1);
  add("Average is the mean of the published prices", prices.length > 0 && Math.abs(mean - receipt.average) <= Math.abs(receipt.average) * 1e-9, `${prices.length} prices, mean ${mean.toPrecision(8)}`);

  const inWindow = (receipt.samples || []).every((s) => s.at >= Date.parse(receipt.window.start) && s.at <= Date.parse(receipt.window.end) + 5000);
  add("Every price is inside the settlement window", inWindow, `${receipt.window.start} to ${receipt.window.end}`);

  // Coverage: prices must span the whole window with no long gap, so a stretch of prices can't be
  // quietly left out. The bot reads every 20 s and keeps each new price; free Pyth feeds update
  // about once a minute, so the limit is 2 minutes (a quarter of the window for short test windows).
  const gap = sampleCoverage(receipt);
  add("Prices cover the whole window (no long gaps)", gap.ok, gap.detail);

  const expected = receipt.average >= receipt.level ? "yes" : "no";
  add("Average vs level gives the published result", expected === receipt.result, `${Number(receipt.average).toPrecision(8)} ${expected === "yes" ? "≥" : "<"} ${receipt.level} → ${expected.toUpperCase()}`);

  const chainResult = onChain?.winningSide === 1 ? "yes" : onChain?.winningSide === 2 ? "no" : null;
  add("Market's on-chain result matches", onChain?.resolved && chainResult === receipt.result, chainResult ? `on-chain: ${chainResult.toUpperCase()}` : "market not resolved on-chain");

  const signer = tx?.transaction?.message?.accountKeys?.find((k) => k.signer);
  const signerKey = signer ? (typeof signer.pubkey === "string" ? signer.pubkey : signer.pubkey?.toBase58?.()) : null;
  add("Settled by the market's creator", signerKey && signerKey === onChain?.authority, signerKey ? `signer ${signerKey.slice(0, 6)}…` : "no signer");

  const settledAt = (tx?.blockTime || 0) * 1000;
  add("Settled after trading stopped and the window closed", settledAt >= Date.parse(receipt.window.end), settledAt ? new Date(settledAt).toISOString() : "unknown time");

  return checks;
}

module.exports = { MEMO_PROGRAM_ID, canonical, receiptCore, sha256Hex, receiptHash, memoText, parseMemo, memoFromParsedTx, verifyReceipt, sampleCoverage, MAX_GAP_MS };
