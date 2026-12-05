"use client";

import { useEffect, useMemo, useState } from "react";
import { ASSETS, BOT_URL, fairChance, roundLevel, yearsBetween } from "@/lib/pricing";

type Deadline = { ms: number; label: string; kind: string; minLevel: number; maxLevel: number };
type Preview = {
  asset: string;
  name: string;
  short: string;
  tier: string;
  price: number;
  sigma: number;
  sigmaSource: string;
  limits: { minChance: number; maxChance: number };
  seedUsd: number;
  deadlines: Deadline[];
};

const KIND_NAME: Record<string, string> = { daily: "today's close", weekly: "this Friday", round: "open round" };

/** Launch your own market: pick an asset, a level and a deadline; the bot opens it at the fair chance. */
export function LaunchPanel({ onLaunched }: { onLaunched: (pda: string, name: string, status: string) => void }) {
  const [assetId, setAssetId] = useState("SOL");
  const [pv, setPv] = useState<Preview | null>(null);
  const [pvError, setPvError] = useState<string | null>(null);
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null);
  const [level, setLevel] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPv(null);
    setPvError(null);
    setError(null);
    fetch(`${BOT_URL}/launch/preview?asset=${assetId}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || "Couldn't load this asset");
        return body as Preview;
      })
      .then((p) => {
        if (cancelled) return;
        setPv(p);
        const d = p.deadlines[0];
        setDeadlineMs(d?.ms ?? null);
        setLevel(String(roundLevel(p.price)));
      })
      .catch((e) => !cancelled && setPvError(e.message));
    return () => {
      cancelled = true;
    };
  }, [assetId]);

  const deadline = pv?.deadlines.find((d) => d.ms === deadlineMs) ?? null;
  const lvl = Number(level);
  const chance = useMemo(() => {
    if (!pv || !deadline || !(lvl > 0)) return null;
    return fairChance({ price: pv.price, level: lvl, sigma: pv.sigma, years: yearsBetween(Date.now(), deadline.ms) });
  }, [pv, deadline, lvl]);
  const inRange = deadline != null && lvl >= deadline.minLevel && lvl <= deadline.maxLevel;
  const movePct = pv && lvl > 0 ? (lvl / pv.price - 1) * 100 : 0;

  async function submit() {
    if (!pv || !deadline || !inRange) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`${BOT_URL}/launch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ asset: pv.asset, level: lvl, deadlineMs: deadline.ms }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error || "Launch failed");
      onLaunched(body.marketPda, body.name, body.status);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const step = pv ? Number((pv.price / 1000).toPrecision(1)) : 0.01;

  return (
    <section className="mb-10 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-medium">Launch your own market</h2>
      <p className="mb-4 text-sm text-zinc-500">
        Pick any price and deadline. The bot opens it at the fair chance with a ${pv?.seedUsd ?? 20} pool and settles it on Pyth&apos;s averaged price, so nobody can pick the result.
      </p>

      <div className="mb-3 flex flex-wrap gap-2">
        {ASSETS.map((a) => (
          <button
            key={a.id}
            onClick={() => setAssetId(a.id)}
            className={`rounded-full border px-3 py-1 text-sm ${a.id === assetId ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200" : "border-zinc-300 dark:border-zinc-700"}`}
          >
            {a.short}
          </button>
        ))}
      </div>

      {pvError && <p className="text-sm text-zinc-500">{pvError}</p>}
      {!pv && !pvError && <p className="text-sm text-zinc-500">Loading the live price…</p>}

      {pv && (
        <>
          <p className="mb-3 text-sm">
            {pv.name} is at <span className="font-mono">{pv.price.toPrecision(6)}</span> · typical yearly swing {(pv.sigma * 100).toFixed(0)}%
          </p>
          <div className="mb-3 flex flex-wrap gap-2">
            {pv.deadlines.map((d) => (
              <button
                key={d.ms}
                onClick={() => setDeadlineMs(d.ms)}
                className={`rounded-lg border px-3 py-1 text-sm ${d.ms === deadlineMs ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200" : "border-zinc-300 dark:border-zinc-700"}`}
              >
                {d.label} <span className="text-xs text-zinc-500">({KIND_NAME[d.kind] ?? d.kind})</span>
              </button>
            ))}
          </div>
          {deadline && (
            <>
              <div className="flex items-center gap-3">
                <span className="text-sm text-zinc-500">Ends at or above</span>
                <input
                  type="range"
                  min={deadline.minLevel}
                  max={deadline.maxLevel}
                  step={step}
                  value={inRange ? lvl : pv.price}
                  onChange={(e) => setLevel(String(roundLevel(Number(e.target.value))))}
                  className="flex-1"
                  aria-label="Level"
                />
                <input
                  value={level}
                  onChange={(e) => setLevel(e.target.value.replace(/[^\d.]/g, ""))}
                  className="w-24 rounded-lg border border-zinc-300 bg-transparent px-2 py-1 font-mono text-sm dark:border-zinc-700"
                  inputMode="decimal"
                  aria-label="Level value"
                />
              </div>
              <p className="mt-2 text-sm">
                {inRange && chance != null ? (
                  <>
                    {movePct >= 0 ? "+" : ""}
                    {movePct.toFixed(1)}% from now · fair chance <span className="font-medium">{(chance * 100).toFixed(1)}%</span> · tickets start at about{" "}
                    {Math.round(chance * 100)}¢
                  </>
                ) : (
                  <span className="text-amber-700 dark:text-amber-400">
                    Pick a level between {deadline.minLevel} and {deadline.maxLevel}. Outside that the chance is under {pv.limits.minChance * 100}% or over {pv.limits.maxChance * 100}%, which is where prices get easy to push around.
                  </span>
                )}
              </p>
              <button onClick={submit} disabled={busy || !inRange} className="mt-3 rounded-lg bg-zinc-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
                {busy ? "Launching…" : "Launch market"}
              </button>
            </>
          )}
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        </>
      )}
    </section>
  );
}
