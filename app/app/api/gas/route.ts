// Gets a new burner wallet ready to trade on devnet:
//   - a little devnet SOL for transaction fees, if it has almost none
//   - $20 of test USDC, if the pm-AMM faucet couldn't fund it (the faucet has a shared daily cap)
// The page calls this only after the faucet has been tried. Devnet only. Limits: once per wallet
// per hour, at most MAX_PER_HOUR grants in total and MAX_USDC_PER_HOUR USDC grants, so the gas
// wallet can't be drained.

import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";

const GRANT_SOL = 0.02;
const ONLY_BELOW_SOL = 0.005;
const GRANT_USDC = 20;
const ONLY_BELOW_USDC = 1;
const MAX_PER_HOUR = 60;
const MAX_USDC_PER_HOUR = 30;
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"); // pm-AMM devnet test USDC
const USDC_DECIMALS = 6;
const RPC = process.env.DEVNET_RPC || process.env.NEXT_PUBLIC_DEVNET_RPC || "https://api.devnet.solana.com";

const recent = new Map<string, number>(); // wallet -> time of last grant
let hourStart = Date.now();
let grantsThisHour = 0;
let usdcGrantsThisHour = 0;

function gasKeypair(): Keypair | null {
  const raw = process.env.GAS_SECRET_KEY;
  if (!raw) return null;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
}

async function usdcBalance(connection: Connection, owner: PublicKey): Promise<number> {
  try {
    const b = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(USDC_MINT, owner));
    return b.value.uiAmount ?? 0;
  } catch {
    return 0; // no token account yet
  }
}

export async function POST(request: Request) {
  const gas = gasKeypair();
  if (!gas) return Response.json({ ok: false, reason: "gas wallet not configured" }, { status: 503 });

  let wallet: PublicKey;
  try {
    const body = await request.json();
    wallet = new PublicKey(String(body.wallet));
  } catch {
    return Response.json({ ok: false, reason: "bad wallet" }, { status: 400 });
  }

  const now = Date.now();
  if (now - hourStart > 3600e3) {
    hourStart = now;
    grantsThisHour = 0;
    usdcGrantsThisHour = 0;
  }
  const key = wallet.toBase58();
  if ((recent.get(key) ?? 0) > now - 3600e3) return Response.json({ ok: false, reason: "already topped up this hour" }, { status: 429 });
  if (grantsThisHour >= MAX_PER_HOUR) return Response.json({ ok: false, reason: "busy, try again later" }, { status: 429 });

  const connection = new Connection(RPC, "confirmed");
  const [sol, usdc, gasUsdc] = await Promise.all([
    connection.getBalance(wallet).then((l) => l / LAMPORTS_PER_SOL),
    usdcBalance(connection, wallet),
    usdcBalance(connection, gas.publicKey),
  ]);
  const giveSol = sol < ONLY_BELOW_SOL;
  const giveUsdc = usdc < ONLY_BELOW_USDC && gasUsdc >= GRANT_USDC && usdcGrantsThisHour < MAX_USDC_PER_HOUR;
  if (!giveSol && !giveUsdc) {
    const reason = usdc < ONLY_BELOW_USDC ? "no test USDC left to share right now" : "already has enough SOL and USDC";
    return Response.json({ ok: true, sol: 0, usdc: 0, reason });
  }

  const tx = new Transaction();
  if (giveSol) tx.add(SystemProgram.transfer({ fromPubkey: gas.publicKey, toPubkey: wallet, lamports: Math.round(GRANT_SOL * LAMPORTS_PER_SOL) }));
  if (giveUsdc) {
    const from = getAssociatedTokenAddressSync(USDC_MINT, gas.publicKey);
    const to = getAssociatedTokenAddressSync(USDC_MINT, wallet);
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(gas.publicKey, to, wallet, USDC_MINT),
      createTransferCheckedInstruction(from, USDC_MINT, to, gas.publicKey, GRANT_USDC * 10 ** USDC_DECIMALS, USDC_DECIMALS),
    );
  }

  recent.set(key, now);
  grantsThisHour++;
  if (giveUsdc) usdcGrantsThisHour++;
  try {
    const signature = await sendAndConfirmTransaction(connection, tx, [gas], { commitment: "confirmed" });
    return Response.json({ ok: true, sol: giveSol ? GRANT_SOL : 0, usdc: giveUsdc ? GRANT_USDC : 0, signature });
  } catch (e) {
    recent.delete(key);
    grantsThisHour--;
    if (giveUsdc) usdcGrantsThisHour--;
    return Response.json({ ok: false, reason: e instanceof Error ? e.message.slice(0, 120) : "transfer failed" }, { status: 500 });
  }
}
