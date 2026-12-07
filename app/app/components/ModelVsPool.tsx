"use client";

import { useEffect, useState } from "react";
import { BOT_URL, TIERS, fairChance, getAsset, yearsBetween } from "@/lib/pricing";

type Live = { price: number; sigma: number; sigmaSource: string; priceVia: string; at: number };

const VIA: Record<string, string> = { "pyth-onchain": "Pyth on-chain", "pyth-pro": "Pyth Pro", jupiter: "Jupiter" };
const viaName = (v: string) => VIA[v] ?? (v.startsWith("kraken") ? "Kraken" : v);
const pct = (p: number) => (p > 0.999 ? ">99.9%" : p < 0.001 ? "<0.1%" : `${(p * 100).toFixed(1)}%`);

/**
 * The model's fair chance next to the pool's price. They are different things: the model is a
 * lognormal estimate from the live price and volatility; the pool price is what traders made it.
 * The keeper trades only when they are more than 3 points apart.
 */
export function ModelVsPool({ assetId, level, endTs, poolChance }: { assetId: string; level: number; endTs: number; poolChance: number }) {
  const [live, setLive] = useState<Live | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`${BOT_URL}/launch/preview?asset=${assetId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((p) => {
          if (!cancelled) setLive(p ? { price: p.price, sigma: p.sigma, sigmaSource: p.sigmaSource, priceVia: p.priceVia, at: Date.now() } : null);
        })
        .catch(() => !cancelled && setLive(null));
    load();
    const t = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [assetId]);

  if (!live) return null;
  const asset = getAsset(assetId);
  const deadlineMs = Math.round((endTs * 1000 + TIERS[asset.tier].windowMins * 60e3) / 60e3) * 60e3;
  const model = fairChance({ price: live.price, level, sigma: live.sigma, years: yearsBetween(live.at, deadlineMs) });
  const gap = (poolChance - model) * 100;

  return (
    <div className="mt-3 rounded-2xl border border-line p-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <span>
          <span className="text-muted">Pool</span> <span className="font-display font-semibold">{pct(poolChance)}</span>
        </span>
        <span>
          <span className="text-muted">Model&apos;s fair chance</span> <span className="font-display font-semibold">{pct(model)}</span>
        </span>
        <span className={Math.abs(gap) > 3 ? "text-amber-400" : "text-muted"}>
          {gap >= 0 ? "+" : "−"}
          {Math.abs(gap).toFixed(1)} points
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Model: {asset.short} at {live.price.toPrecision(6)} ({viaName(live.priceVia)}), {(live.sigma * 100).toFixed(0)}% yearly volatility ({live.sigmaSource}). The pool moves with
        trades; the keeper trades back toward the model only when they are more than 3 points apart, and
        never pushes a pool past 2% or 98%.
      </p>
    </div>
  );
}
