"use strict";

// Verifiable settlement.
//
// When the bot settles a market it writes a short stamp onto Solana in the SAME transaction
// as the result, using the Memo program:
//   closeline:v3 m=<marketId> lvl=<level> avg=<average> n=<samples> r=<YES|NO> h=<sha256 of the receipt core>
// (v2 receipts, settled before 8 December, carry closeline:v2 and are checked against rule v2.)
// The receipt (every price sample, the window, the average) is published by the bot. Anyone can
// then check, without trusting the bot:
//   1. the receipt's fingerprint matches the stamp written on-chain at settlement time
//   2. the average really is the mean of the published samples
//   3. average ≥ level gives the published result
//   4. the market's on-chain result matches
//   5. the settlement transaction was signed by the market's creator, after trading stopped
//   6. (rule v3) every price was published inside the window, the prices cover it with no long
//      gap, and the window is the one the rule says (see settlement.js)
// Works in Node and in the browser (WebCrypto).

const { MAX_GAP_MS, RULE_VERSION, coverage, windowCoverage, windowFollowsRule } = require("./settlement");

const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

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
    // Rule v3, only when the scheduled window's live prices were not used: what they were and why.
    scheduled: r.scheduled,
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

function memoText(r, hash, version = 2) {
  return `closeline:v${version} m=${r.marketId} lvl=${r.level} avg=${Number(r.average).toPrecision(10)} n=${r.samples.length} r=${String(r.result).toUpperCase()} h=${hash}`;
}

function parseMemo(text) {
  const m = /closeline:v(\d+) m=(\d+) lvl=([\d.]+) avg=([\d.e+-]+) n=(\d+) r=(YES|NO) h=([0-9a-f]{64})/.exec(text || "");
  if (!m) return null;
  return { version: Number(m[1]), marketId: m[2], level: Number(m[3]), average: Number(m[4]), samples: Number(m[5]), result: m[6].toLowerCase(), hash: m[7] };
}

/** The Closeline memo inside a parsed transaction (getParsedTransaction), if any. */
function memoFromParsedTx(tx) {
  const ixs = tx?.transaction?.message?.instructions || [];
  for (const ix of ixs) {
    const pid = typeof ix.programId === "string" ? ix.programId : ix.programId?.toBase58?.();
    if (pid === MEMO_PROGRAM_ID && typeof ix.parsed === "string" && ix.parsed.startsWith("closeline:")) return ix.parsed;
  }
  const logs = tx?.meta?.logMessages || [];
  const line = logs.find((l) => l.includes("closeline:v"));
  return line ? line.slice(line.indexOf("closeline:v")).replace(/"$/, "") : null;
}

/** Largest gap between prices, counting the window's start and end, against the limit. */
function sampleCoverage(receipt) {
  const start = Date.parse(receipt.window.start);
  const end = Date.parse(receipt.window.end);
  if ((receipt.version ?? 2) >= 3) return windowCoverage(receipt.samples, start, end);
  // Rule v2 timed each price by when the bot read it.
  const c = coverage((receipt.samples || []).map((x) => x.at ?? x.publishTime * 1000), start, end);
  return { ...c, ok: c.count > 0 && c.largestMs <= c.limitMs };
}

/**
 * Runs every check. Inputs:
 *   receipt     the published receipt (JSON)
 *   tx          the settlement transaction, from getParsedTransaction(receipt.resolveTx)
 *   onChain     { resolved, winningSide (1 YES, 2 NO), authority (base58), endTs (seconds) } from the market account
 * Returns [{ check, ok, detail }].
 */
async function verifyReceipt({ receipt, tx, onChain }) {
  const checks = [];
  const add = (check, ok, detail) => checks.push({ check, ok: Boolean(ok), detail });

  const hash = await receiptHash(receipt);
  const memo = parseMemo(memoFromParsedTx(tx));
  const version = receipt.version ?? 2;
  add("Stamp found in the settlement transaction", memo, memo ? `closeline:v${memo.version} memo present` : "no Closeline stamp in this transaction");
  if (memo) {
    const same = memo.hash === hash && memo.version === version;
    add(
      "Receipt matches the on-chain stamp",
      same,
      same ? `fingerprint ${hash.slice(0, 16)}…, rule v${version}` : memo.version !== version ? `receipt says rule v${version}, stamp says v${memo.version}` : `receipt ${hash.slice(0, 12)}… vs stamp ${memo.hash.slice(0, 12)}…`,
    );
    add("Stamp is for this market", memo.marketId === String(receipt.marketId), `market ${memo.marketId}`);
  }

  const prices = (receipt.samples || []).map((s) => s.price);
  const mean = prices.reduce((a, b) => a + b, 0) / (prices.length || 1);
  add("Average is the mean of the published prices", prices.length > 0 && Math.abs(mean - receipt.average) <= Math.abs(receipt.average) * 1e-9, `${prices.length} prices, mean ${mean.toPrecision(8)}`);

  const startMs = Date.parse(receipt.window.start);
  const endMs = Date.parse(receipt.window.end);
  if (version >= 3) {
    // Rule v3 times each price by its own publish time, not by when the bot read it.
    const early = (receipt.samples || []).filter((s) => s.publishTime * 1000 < startMs || s.publishTime * 1000 > endMs);
    add("Every price was published inside the settlement window", early.length === 0, early.length ? `${early.length} published outside ${receipt.window.start} to ${receipt.window.end}` : `${receipt.window.start} to ${receipt.window.end}`);
  } else {
    const inWindow = (receipt.samples || []).every((s) => s.at >= startMs && s.at <= endMs + 5000);
    add("Every price was read inside the settlement window", inWindow, `${receipt.window.start} to ${receipt.window.end} (rule v2: read time)`);
  }

  // Coverage: prices must span the whole window with no long gap, so a stretch of prices can't be
  // quietly left out. The bot reads every 20 s and keeps each new price; free Pyth feeds update
  // about once a minute, so the limit is 2 minutes (a quarter of the window for short test windows).
  // Under rule v3 the bot runs this same check before it declares a winner.
  const gap = sampleCoverage(receipt);
  add("Prices cover the whole window (no long gaps)", gap.ok, gap.detail);

  if (version >= 3) {
    const w = windowFollowsRule(receipt);
    add("Settlement window follows the rule", w.ok, w.detail);
  }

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

module.exports = { RULE_VERSION, MEMO_PROGRAM_ID, canonical, receiptCore, sha256Hex, receiptHash, memoText, parseMemo, memoFromParsedTx, verifyReceipt, sampleCoverage, MAX_GAP_MS };
