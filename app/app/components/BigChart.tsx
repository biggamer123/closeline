"use client";

import { useEffect, useState } from "react";
import { BOT_URL } from "@/lib/pricing";

type Point = { t: number; p: number };

/**
 * The market's chance over time: YES (at or above) in blue, NO (below) in red, each labelled
 * at its latest value. Points come from the bot every 2 minutes, plus the live pool price now.
 */
export function BigChart({ marketPda, chanceNow }: { marketPda: string; chanceNow: number }) {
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

  const series = [...(points ?? [])];
  series.push({ t: Date.now(), p: chanceNow });
  if (series.length === 1) series.unshift({ t: Date.now() - 60_000, p: chanceNow });

  const W = 440, H = 230, L = 6, R = 72, T = 14, B = 26;
  const t0 = series[0].t;
  const t1 = series.at(-1)!.t;
  const all = series.flatMap((s) => [s.p, 1 - s.p]);
  const lo = Math.max(0, Math.floor((Math.min(...all) - 0.05) * 20) / 20);
  const hi = Math.min(1, Math.ceil((Math.max(...all) + 0.05) * 20) / 20);
  const x = (t: number) => L + 34 + ((t - t0) / Math.max(t1 - t0, 1)) * (W - L - 34 - R);
  const y = (p: number) => T + (1 - (p - lo) / Math.max(hi - lo, 0.05)) * (H - T - B);
  const path = (f: (p: number) => number) => series.map((s, i) => `${i ? "L" : "M"}${x(s.t).toFixed(1)} ${y(f(s.p)).toFixed(1)}`).join("");
  const grid = [0, 1, 2, 3].map((i) => lo + ((hi - lo) * (i + 0.5)) / 4);
  const ticks = [0, 1, 2, 3, 4].map((i) => t0 + ((t1 - t0) * i) / 4);
  const fmtT = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const yes = chanceNow;
  const no = 1 - chanceNow;
  // Keep the two end labels from overlapping.
  let yYes = y(yes);
  let yNo = y(no);
  if (Math.abs(yYes - yNo) < 22) {
    const mid = (yYes + yNo) / 2;
    yYes = yes >= no ? mid - 11 : mid + 11;
    yNo = yes >= no ? mid + 11 : mid - 11;
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Chance over time: Yes ${(yes * 100).toFixed(1)}%, No ${(no * 100).toFixed(1)}%`}>
      {grid.map((g) => (
        <g key={g}>
          <line x1={L + 34} x2={W - R} y1={y(g)} y2={y(g)} stroke="#233139" strokeDasharray="2 5" />
          <text x={L} y={y(g) + 4} textAnchor="start" fontSize="12" fill="#8899a6">
            {Math.round(g * 100)}%
          </text>
        </g>
      ))}
      <path d={path((p) => 1 - p)} fill="none" stroke="#ff5c63" strokeWidth={2.2} strokeLinejoin="round" />
      <path d={path((p) => p)} fill="none" stroke="#4d8dff" strokeWidth={2.2} strokeLinejoin="round" />
      <circle cx={x(t1)} cy={y(no)} r={4} fill="#ff5c63" />
      <circle cx={x(t1)} cy={y(yes)} r={4} fill="#4d8dff" />
      <g transform={`translate(${x(t1) + 8}, ${yNo})`}>
        <rect x={0} y={-11} width={54} height={22} rx={11} fill="#ff5c63" />
        <text x={27} y={4} textAnchor="middle" fontSize="12" fontWeight="600" fill="#fff">
          {(no * 100).toFixed(1)}%
        </text>
      </g>
      <g transform={`translate(${x(t1) + 8}, ${yYes})`}>
        <rect x={0} y={-11} width={54} height={22} rx={11} fill="#4d8dff" />
        <text x={27} y={4} textAnchor="middle" fontSize="12" fontWeight="600" fill="#fff">
          {(yes * 100).toFixed(1)}%
        </text>
      </g>
      {points &&
        points.length > 1 &&
        ticks.map((t, i) => (
          <text key={i} x={x(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"} fontSize="12" fill="#8899a6">
            {fmtT(t)}
          </text>
        ))}
    </svg>
  );
}
