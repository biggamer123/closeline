"use client";

import { useEffect, useState } from "react";
import { BOT_URL } from "@/lib/pricing";

type Point = { t: number; p: number };

/** The chance of one market over time, as recorded by the bot every 2 minutes. */
export function Sparkline({ marketPda, side, now }: { marketPda: string; side: "above" | "below"; now: number | null }) {
  const [points, setPoints] = useState<Point[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPoints(null);
    fetch(`${BOT_URL}/history/${marketPda}`)
      .then((r) => r.json())
      .then((d: Point[]) => !cancelled && setPoints(Array.isArray(d) ? d : []))
      .catch(() => !cancelled && setPoints([]));
    return () => {
      cancelled = true;
    };
  }, [marketPda]);

  const series = (points ?? []).map((x) => ({ t: x.t, p: side === "above" ? x.p : 1 - x.p }));
  if (now != null) series.push({ t: Date.now(), p: side === "above" ? now : 1 - now });

  if (!points) return <p className="mt-3 text-xs text-zinc-500">Loading the chance history…</p>;
  if (series.length < 2) return <p className="mt-3 text-xs text-zinc-500">The chance chart fills in as the bot records this market (every 2 minutes).</p>;

  const W = 640, H = 70, P = 4;
  const t0 = series[0].t, t1 = series.at(-1)!.t || t0 + 1;
  const lo = Math.max(0, Math.min(...series.map((s) => s.p)) - 0.05);
  const hi = Math.min(1, Math.max(...series.map((s) => s.p)) + 0.05);
  const x = (t: number) => P + ((t - t0) / Math.max(t1 - t0, 1)) * (W - 2 * P);
  const y = (p: number) => P + (1 - (p - lo) / Math.max(hi - lo, 0.01)) * (H - 2 * P);
  const d = series.map((s, i) => `${i ? "L" : "M"}${x(s.t).toFixed(1)} ${y(s.p).toFixed(1)}`).join("");
  const first = series[0].p, last = series.at(-1)!.p;
  const hours = (t1 - t0) / 3600e3;

  return (
    <div className="mt-3">
      <div className="mb-1 flex justify-between text-xs text-zinc-500">
        <span>Chance over the last {hours < 1 ? `${Math.max(1, Math.round(hours * 60))} min` : `${hours.toFixed(1)} h`}</span>
        <span>
          {(first * 100).toFixed(1)}% → <span className="text-zinc-900 dark:text-zinc-100">{(last * 100).toFixed(1)}%</span>
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Chance over time">
        <path d={d} fill="none" stroke="#2a78d6" strokeWidth={2} strokeLinejoin="round" />
        <circle cx={x(series.at(-1)!.t)} cy={y(last)} r={4} fill="#2a78d6" />
      </svg>
    </div>
  );
}
