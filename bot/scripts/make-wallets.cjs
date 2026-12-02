"use strict";

// Creates the bot's devnet wallets in keys/ (kept out of git). Safe to re-run.
const { ensureKeypairs } = require("../src/keys.cjs");

const wallets = ensureKeypairs();
for (const [role, w] of Object.entries(wallets)) {
  console.log(`${role.padEnd(8)} ${w.publicKey}${w.created ? "  (new)" : ""}`);
}
console.log("\nDevnet only. Back up keys/creator.json somewhere other than this Mac: only it can resolve markets.");
