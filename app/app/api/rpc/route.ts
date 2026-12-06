// Forwards the app's Solana JSON-RPC calls to the devnet RPC set in DEVNET_RPC (e.g. Helius),
// so the RPC key stays on the server. Only the methods the app uses are allowed.

const UPSTREAM = process.env.DEVNET_RPC || "https://api.devnet.solana.com";

const ALLOWED = new Set([
  "getAccountInfo",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getBalance",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getParsedTokenAccountsByOwner",
  "getLatestBlockhash",
  "isBlockhashValid",
  "getBlockHeight",
  "getSlot",
  "getEpochInfo",
  "getVersion",
  "getGenesisHash",
  "getMinimumBalanceForRentExemption",
  "getFeeForMessage",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getTransaction",
  "simulateTransaction",
  "sendTransaction",
]);

type RpcCall = { method?: string };

export async function POST(request: Request) {
  const text = await request.text();
  let body: RpcCall | RpcCall[];
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  const calls = Array.isArray(body) ? body : [body];
  if (calls.length > 20 || calls.some((c) => !c.method || !ALLOWED.has(c.method))) {
    return Response.json({ error: "method not allowed" }, { status: 403 });
  }
  const res = await fetch(UPSTREAM, { method: "POST", headers: { "content-type": "application/json" }, body: text });
  return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
}
