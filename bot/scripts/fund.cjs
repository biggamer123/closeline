"use strict";

// Tops up the bot's devnet wallets: test USDC from the pm-AMM faucet (once an hour per wallet)
// and devnet SOL from the public airdrop (often rate-limited).
const { Connection, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { DEVNET_RPC, DEVNET_USDC, FAUCET_URL } = require("../src/config.cjs");
const { ROLES, loadKeypair } = require("../src/keys.cjs");

async function balances(connection, pubkey) {
  const sol = (await connection.getBalance(pubkey)) / LAMPORTS_PER_SOL;
  let usdc = 0;
  try {
    const ata = getAssociatedTokenAddressSync(DEVNET_USDC, pubkey);
    usdc = (await connection.getTokenAccountBalance(ata)).value.uiAmount ?? 0;
  } catch {
    usdc = 0;
  }
  return { sol, usdc };
}

(async () => {
  const connection = new Connection(DEVNET_RPC, "confirmed");
  const skipAirdrop = process.argv.includes("--no-airdrop");
  for (const role of ROLES) {
    const pubkey = loadKeypair(role).publicKey;
    const before = await balances(connection, pubkey);
    console.log(`\n${role} ${pubkey.toBase58()}  before: ${before.sol} SOL, ${before.usdc} USDC`);

    const res = await fetch(FAUCET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: pubkey.toBase58() }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) console.log(`  faucet: +${body.amount} USDC, +${body.sol ?? 0} SOL`);
    else console.log(`  faucet: ${res.status} ${body.error || ""} ${res.headers.get("retry-after") ? `(retry in ${res.headers.get("retry-after")}s)` : ""}`);

    if (!skipAirdrop) {
      try {
        const sig = await connection.requestAirdrop(pubkey, 1 * LAMPORTS_PER_SOL);
        await connection.confirmTransaction(sig, "confirmed");
        console.log("  airdrop: +1 SOL");
      } catch (e) {
        console.log(`  airdrop failed: ${String(e.message || e).slice(0, 120)}`);
      }
    }
    const after = await balances(connection, pubkey);
    console.log(`  after: ${after.sol} SOL, ${after.usdc} USDC`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
