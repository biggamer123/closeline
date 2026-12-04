// Gives a new burner wallet a little devnet SOL so it can pay transaction fees.
// Devnet only. Limits: only wallets below the threshold, once per wallet per hour,
// and at most MAX_PER_HOUR grants in total, so the gas wallet can't be drained.

import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";

const GRANT_SOL = 0.02;
const ONLY_BELOW_SOL = 0.005;
const MAX_PER_HOUR = 60;
const RPC = process.env.DEVNET_RPC || process.env.NEXT_PUBLIC_DEVNET_RPC || "https://api.devnet.solana.com";

const recent = new Map<string, number>(); // wallet -> time of last grant
let hourStart = Date.now();
let grantsThisHour = 0;

function gasKeypair(): Keypair | null {
  const raw = process.env.GAS_SECRET_KEY;
  if (!raw) return null;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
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
  }
  const key = wallet.toBase58();
  if ((recent.get(key) ?? 0) > now - 3600e3) return Response.json({ ok: false, reason: "already topped up this hour" }, { status: 429 });
  if (grantsThisHour >= MAX_PER_HOUR) return Response.json({ ok: false, reason: "busy, try again later" }, { status: 429 });

  const connection = new Connection(RPC, "confirmed");
  const balance = (await connection.getBalance(wallet)) / LAMPORTS_PER_SOL;
  if (balance >= ONLY_BELOW_SOL) return Response.json({ ok: true, sol: 0, reason: "already has enough SOL" });

  recent.set(key, now);
  grantsThisHour++;
  try {
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: gas.publicKey, toPubkey: wallet, lamports: Math.round(GRANT_SOL * LAMPORTS_PER_SOL) }),
    );
    const signature = await sendAndConfirmTransaction(connection, tx, [gas], { commitment: "confirmed" });
    return Response.json({ ok: true, sol: GRANT_SOL, signature });
  } catch (e) {
    recent.delete(key);
    grantsThisHour--;
    return Response.json({ ok: false, reason: e instanceof Error ? e.message.slice(0, 120) : "transfer failed" }, { status: 500 });
  }
}
