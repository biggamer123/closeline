"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Keypair } = require("@solana/web3.js");
const { KEYS_DIR } = require("./config.cjs");

// Devnet wallets. "creator" opens and resolves markets; "keeper" trades to keep prices fair;
// "gas" gives new app users a little devnet SOL for transaction fees.
const ROLES = ["creator", "keeper", "gas"];

function keyPath(role) {
  return path.join(KEYS_DIR, `${role}.json`);
}

/**
 * A wallet from its environment variable (CREATOR_SECRET_KEY, a JSON array of 64 numbers,
 * as used on the server) or else from keys/<role>.json (local development).
 */
function loadKeypair(role) {
  const env = process.env[`${role.toUpperCase()}_SECRET_KEY`];
  if (env) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(env)));
  const file = keyPath(role);
  if (!fs.existsSync(file)) throw new Error(`Missing ${file} (or ${role.toUpperCase()}_SECRET_KEY). Run: npm run wallets`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

/** Creates any missing wallet files (never overwrites). Returns { role: { publicKey, created } }. */
function ensureKeypairs() {
  fs.mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  const out = {};
  for (const role of ROLES) {
    const file = keyPath(role);
    if (fs.existsSync(file)) {
      out[role] = { publicKey: loadKeypair(role).publicKey.toBase58(), created: false };
      continue;
    }
    const kp = Keypair.generate();
    fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600, flag: "wx" });
    out[role] = { publicKey: kp.publicKey.toBase58(), created: true };
  }
  return out;
}

module.exports = { ROLES, keyPath, loadKeypair, ensureKeypairs };
