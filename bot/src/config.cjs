"use strict";

const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env"), quiet: true });
const { PublicKey } = require("@solana/web3.js");

const ROOT = path.join(__dirname, "..", "..");

module.exports = {
  ROOT,
  KEYS_DIR: path.join(ROOT, "keys"),
  // On a server, point DATA_DIR at a persistent volume (samples and receipts live here).
  DATA_DIR: process.env.DATA_DIR || path.join(ROOT, "data"),
  // The bot's web endpoint (receipts and health) listens here when PORT is set.
  PORT: process.env.PORT ? Number(process.env.PORT) : null,

  // Markets live on devnet.
  DEVNET_RPC: process.env.DEVNET_RPC || "https://api.devnet.solana.com",
  // Pyth's sponsored price accounts are read from mainnet (free, no API key).
  MAINNET_RPC: process.env.MAINNET_RPC || "https://api.mainnet-beta.solana.com",

  PM_AMM_PROGRAM_ID: new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"),
  DEVNET_USDC: new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"),
  FAUCET_URL: "https://pm-amm-devnet.vercel.app/api/faucet",

  // Pyth push-oracle program that owns the sponsored price feed accounts on Solana.
  PYTH_PUSH_ORACLE: new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT"),

  // Pyth Hermes (needs an API key since 26 Aug 2026).
  HERMES_URL: process.env.PYTH_HERMES_URL || "https://pyth.dourolabs.app/hermes",
  PYTH_API_KEY: process.env.PYTH_API_KEY || "",
};
