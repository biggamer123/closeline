"use strict";

// A small index of every trade on Closeline markets, read from the chain.
// For each market it reads new transactions (getSignaturesForAddress), and for each one records
// how the signer's test USDC and YES/NO tickets changed. The bot's own wallets are left out.
// From that: a leaderboard (profit per wallet, open tickets at today's pool price) and the
// traction numbers (players, trades, volume, players who came back on another day).

const fs = require("node:fs");
const path = require("node:path");
const { PublicKey } = require("@solana/web3.js");
const { marketState, fetchMarkets } = require("@closeline/shared/pmamm");
const { DATA_DIR, DEVNET_USDC } = require("./config.cjs");
const { ROLES, loadKeypair } = require("./keys.cjs");

const FILE = () => path.join(DATA_DIR, "index.json");
const BATCH = 5; // the public devnet RPC counts each transaction in a batch
const MAX_TX_PER_TICK = 80; // the rest waits for the next run
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE(), "utf8"));
  } catch {
    return { markets: {}, trades: [], seen: {} };
  }
}

function save(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, FILE());
}

function botWallets() {
  const out = new Set();
  for (const role of ROLES) {
    try {
      out.add(loadKeypair(role).publicKey.toBase58());
    } catch {
      /* a role without a key (e.g. gas on the bot server) is simply skipped */
    }
  }
  return out;
}

/** How the signer's balances of the given mints changed in one parsed transaction. */
function deltas(tx, owner, mints) {
  const pre = tx.meta?.preTokenBalances || [];
  const post = tx.meta?.postTokenBalances || [];
  const out = {};
  const add = (mint, d) => {
    if (mints.has(mint) && Math.abs(d) > 1e-9) out[mint] = (out[mint] || 0) + d;
  };
  for (const b of post) {
    if (b.owner !== owner) continue;
    const p = pre.find((x) => x.accountIndex === b.accountIndex);
    add(b.mint, (b.uiTokenAmount.uiAmount || 0) - (p?.uiTokenAmount.uiAmount || 0));
  }
  for (const p of pre) {
    if (p.owner === owner && !post.some((x) => x.accountIndex === p.accountIndex)) add(p.mint, -(p.uiTokenAmount.uiAmount || 0));
  }
  return out;
}

let state = null;
let botSet = null;

/** Read new transactions for every Closeline market. `markets` is the on-chain list (chain.cjs). */
async function indexTick(connection, client, markets, log) {
  state ??= load();
  botSet ??= botWallets();
  const usdc = DEVNET_USDC.toBase58();

  // Learn each new market's YES/NO mints once.
  const unknown = markets.filter((m) => !state.markets[m.marketPda]);
  for (let i = 0; i < unknown.length; i += 50) {
    const chunk = unknown.slice(i, i + 50);
    const accs = await fetchMarkets(client, chunk.map((m) => new PublicKey(m.marketPda)));
    chunk.forEach((m, j) => {
      if (accs[j]) state.markets[m.marketPda] = { yesMint: accs[j].yesMint.toBase58(), noMint: accs[j].noMint.toBase58(), lastSig: null };
    });
  }

  let added = 0;
  let fetched = 0;
  try {
  for (const m of markets) {
    if (fetched >= MAX_TX_PER_TICK) break;
    const info = state.markets[m.marketPda];
    if (!info) continue;
    const sigs = await connection.getSignaturesForAddress(new PublicKey(m.marketPda), info.lastSig ? { until: info.lastSig, limit: 1000 } : { limit: 1000 });
    if (!sigs.length) continue;
    const fresh = sigs.filter((s) => !s.err && !state.seen[s.signature]).map((s) => s.signature);
    const mints = new Set([usdc, info.yesMint, info.noMint]);
    let complete = true;
    for (let i = 0; i < fresh.length; i += BATCH) {
      if (fetched >= MAX_TX_PER_TICK) {
        complete = false;
        break;
      }
      fetched += Math.min(BATCH, fresh.length - i);
      // One lookup at a time: the public devnet RPC limits batched transaction lookups hard.
      const txs = [];
      for (const sig of fresh.slice(i, i + BATCH)) {
        txs.push(await connection.getParsedTransaction(sig, { maxSupportedTransactionVersion: 0 }));
        await sleep(350);
      }
      for (const tx of txs) {
        if (!tx || tx.meta?.err) continue;
        const sig = tx.transaction.signatures[0];
        state.seen[sig] = 1;
        const wallet = tx.transaction.message.accountKeys[0].pubkey.toBase58();
        if (botSet.has(wallet)) continue;
        const d = deltas(tx, wallet, mints);
        if (!Object.keys(d).length) continue;
        state.trades.push({
          sig,
          wallet,
          market: m.marketPda,
          t: (tx.blockTime || 0) * 1000,
          usdc: d[usdc] || 0,
          yes: d[info.yesMint] || 0,
          no: d[info.noMint] || 0,
        });
        added++;
      }
      await sleep(600); // stay polite to the RPC
    }
    // Only move the bookmark once every new transaction of this market has been read.
    if (complete) info.lastSig = sigs[0].signature;
    await sleep(300);
  }
  } catch (e) {
    log(`index: paused (${String(e.message || e).slice(0, 80)}); progress kept for the next run`);
  }
  save(state);
  if (added) log(`index: ${added} new trade(s), ${state.trades.length} in total`);
  return added;
}

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * Leaderboard and traction numbers. Profit = USDC taken out − USDC put in + open tickets
 * valued at today's pool price (a settled market's winning tickets count $1 until collected).
 */
async function leaderboard(client, markets) {
  state ??= load();
  const byPda = new Map(markets.map((m) => [m.marketPda, m]));
  const accs = await fetchMarkets(client, markets.map((m) => new PublicKey(m.marketPda)));
  const yesValue = new Map();
  markets.forEach((m, i) => {
    const acc = accs[i];
    if (!acc) return;
    yesValue.set(m.marketPda, m.resolved ? (acc.winningSide === 1 ? 1 : 0) : marketState(acc).price);
  });

  const players = new Map();
  let volume = 0;
  for (const tr of state.trades) {
    const p = players.get(tr.wallet) || { wallet: tr.wallet, cash: 0, trades: 0, markets: new Set(), days: new Set(), pos: new Map(), first: tr.t, last: tr.t };
    p.cash += tr.usdc;
    const isTrade = tr.yes !== 0 || tr.no !== 0;
    if (isTrade && tr.usdc < 0) volume += -tr.usdc;
    if (isTrade && tr.usdc > 0 && (tr.yes < 0 || tr.no < 0)) volume += tr.usdc;
    p.trades += 1;
    p.markets.add(tr.market);
    p.days.add(dayOf(tr.t));
    const pos = p.pos.get(tr.market) || { yes: 0, no: 0 };
    pos.yes += tr.yes;
    pos.no += tr.no;
    p.pos.set(tr.market, pos);
    p.first = Math.min(p.first, tr.t);
    p.last = Math.max(p.last, tr.t);
    players.set(tr.wallet, p);
  }

  const rows = [...players.values()].map((p) => {
    let open = 0;
    for (const [pda, pos] of p.pos) {
      const y = yesValue.get(pda);
      if (y == null || !byPda.has(pda)) continue;
      open += Math.max(pos.yes, 0) * y + Math.max(pos.no, 0) * (1 - y);
    }
    return {
      wallet: p.wallet,
      profit: Math.round((p.cash + open) * 100) / 100,
      openValue: Math.round(open * 100) / 100,
      trades: p.trades,
      markets: p.markets.size,
      days: p.days.size,
      lastActive: new Date(p.last).toISOString(),
    };
  });
  rows.sort((a, b) => b.profit - a.profit);

  // Activity per market (trades and volume by players), for the app's Trending list.
  const activity = {};
  for (const tr of state.trades) {
    const a = (activity[tr.market] ??= { trades: 0, volumeUsd: 0 });
    a.trades += 1;
    if (tr.yes !== 0 || tr.no !== 0) a.volumeUsd = Math.round((a.volumeUsd + Math.abs(tr.usdc)) * 100) / 100;
  }

  const settled = markets.filter((m) => m.resolved && !m.test).length;
  return {
    updatedAt: new Date().toISOString(),
    stats: {
      players: rows.length,
      returningPlayers: rows.filter((r) => r.days >= 2).length,
      trades: state.trades.length,
      volumeUsd: Math.round(volume * 100) / 100,
      markets: markets.filter((m) => !m.test).length,
      settledMarkets: settled,
    },
    players: rows.slice(0, 100),
    markets: activity,
  };
}

module.exports = { indexTick, leaderboard };
