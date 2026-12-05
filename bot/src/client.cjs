"use strict";

const { Connection } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient, mapAnchorError } = require("@pm-amm/sdk");
const { DEVNET_RPC, PM_AMM_PROGRAM_ID, DEVNET_USDC } = require("./config.cjs");
const { loadKeypair } = require("./keys.cjs");

/** fetch with a timeout, so one stuck request can't freeze the bot. */
const timeoutFetch = (url, opts = {}) => fetch(url, { ...opts, signal: AbortSignal.timeout(20_000) });

let connection;
function devnet() {
  connection ??= new Connection(DEVNET_RPC, { commitment: "confirmed", fetch: timeoutFetch });
  return connection;
}

/** A pm-AMM client that signs as one of the bot's wallets ("creator" or "keeper"). */
function clientFor(role) {
  const keypair = loadKeypair(role);
  const provider = new AnchorProvider(devnet(), new Wallet(keypair), { commitment: "confirmed" });
  return { client: PmAmmClient.fromProvider(provider, PM_AMM_PROGRAM_ID, DEVNET_USDC), keypair };
}

/** Turns an Anchor error into a short readable message. */
function explain(err) {
  try {
    const m = mapAnchorError(err);
    if (m && m.name) return `${m.name} (${m.code})${m.msg ? `: ${m.msg}` : ""}`;
  } catch {
    /* fall through */
  }
  return String(err && err.message ? err.message : err).slice(0, 300);
}

module.exports = { devnet, clientFor, explain, timeoutFetch };
