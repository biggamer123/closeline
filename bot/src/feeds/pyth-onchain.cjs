"use strict";

// Reads Pyth's sponsored price feed accounts on Solana mainnet.
// These are kept fresh by Pyth and cost nothing to read, so no API key is needed.
// Only some feeds are sponsored; readPrices() returns null for the others.

const { Connection, PublicKey } = require("@solana/web3.js");
const { MAINNET_RPC, PYTH_PUSH_ORACLE } = require("../config.cjs");

/** The sponsored price feed account for a feed id (shard 0). */
function priceFeedAccount(feedIdHex, shard = 0) {
  const shardBuf = Buffer.alloc(2);
  shardBuf.writeUInt16LE(shard);
  const [pda] = PublicKey.findProgramAddressSync([shardBuf, Buffer.from(feedIdHex, "hex")], PYTH_PUSH_ORACLE);
  return pda;
}

/** Decode a PriceUpdateV2 account. */
function decodePriceUpdate(data) {
  let o = 8; // anchor discriminator
  o += 32; // write authority
  const level = data.readUInt8(o);
  o += 1;
  if (level === 0) o += 1; // Partial { num_signatures }
  const feedId = data.subarray(o, o + 32).toString("hex");
  o += 32;
  const price = data.readBigInt64LE(o);
  o += 8;
  const conf = data.readBigUInt64LE(o);
  o += 8;
  const exponent = data.readInt32LE(o);
  o += 4;
  const publishTime = Number(data.readBigInt64LE(o));
  o += 8;
  o += 8; // prev publish time
  const emaPrice = data.readBigInt64LE(o);
  o += 8;
  o += 8; // ema conf
  // The Solana slot this price was posted in: lets anyone find the update on-chain.
  const postedSlot = data.length >= o + 8 ? Number(data.readBigUInt64LE(o)) : null;
  const scale = 10 ** exponent;
  return {
    postedSlot,
    feedId,
    price: Number(price) * scale,
    conf: Number(conf) * scale,
    emaPrice: Number(emaPrice) * scale,
    publishTime,
    verified: level === 1,
  };
}

/** Latest prices for several feed ids in one RPC call. Unsponsored feeds come back as null. */
const timeoutFetch = (url, opts = {}) => fetch(url, { ...opts, signal: AbortSignal.timeout(15_000) });
let mainnet;

async function readPrices(feedIds, connection = (mainnet ??= new Connection(MAINNET_RPC, { commitment: "confirmed", fetch: timeoutFetch }))) {
  const accounts = feedIds.map((id) => priceFeedAccount(id));
  const infos = await connection.getMultipleAccountsInfo(accounts);
  return feedIds.map((id, i) => {
    const info = infos[i];
    if (!info) return null;
    const p = decodePriceUpdate(info.data);
    if (p.feedId !== id) throw new Error(`feed id mismatch for ${id}`);
    return { ...p, account: accounts[i].toBase58() };
  });
}

module.exports = { priceFeedAccount, decodePriceUpdate, readPrices };
