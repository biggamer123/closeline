"use strict";

// Moves devnet SOL between the bot's own wallets, e.g. creator -> keeper for transaction fees.
// Usage: node bot/scripts/send-sol.cjs <from-role> <to-role> <amount-sol>
const { SystemProgram, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { ROLES, loadKeypair } = require("../src/keys.cjs");
const { devnet } = require("../src/client.cjs");

(async () => {
  const [fromRole, toRole, amountStr] = process.argv.slice(2);
  const amount = Number(amountStr);
  if (!ROLES.includes(fromRole) || !ROLES.includes(toRole) || fromRole === toRole || !(amount > 0 && amount <= 2)) {
    throw new Error("usage: send-sol.cjs <creator|keeper> <creator|keeper> <amount up to 2 SOL>");
  }
  const from = loadKeypair(fromRole);
  const to = loadKeypair(toRole).publicKey;
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: Math.round(amount * LAMPORTS_PER_SOL) }),
  );
  const sig = await sendAndConfirmTransaction(devnet(), tx, [from], { commitment: "confirmed" });
  for (const role of [fromRole, toRole]) {
    const bal = (await devnet().getBalance(loadKeypair(role).publicKey)) / LAMPORTS_PER_SOL;
    console.log(`${role.padEnd(8)} ${bal} SOL`);
  }
  console.log(`sent ${amount} SOL ${fromRole} -> ${toRole} (tx ${sig})`);
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
