"use client";

import { useEffect, useMemo, useState } from "react";
import type { PmAmmClient } from "@pm-amm/sdk";
import { amountForOutput, minOutput, priceAfterSwap, quoteSwap } from "@closeline/shared/pmamm";
import type { Ticket } from "@/lib/markets";
import { BOT_URL, MAX_TRADE_USD } from "@/lib/pricing";

type Style = "one" | "staircase";
type Leg = {
  t: Ticket;
  /** How far the price must fall to reach this level (0.1 = 10%). */
  drop: number;
  tickets: number;
  costRaw: number | null;
  noNow: number;
  noAfter: number | null;
};

const MAX_STAIR_DROP = 0.3;
const chip = (on: boolean) =>
  `rounded-full border px-3 py-1 text-sm ${on ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200" : "border-zinc-300 dark:border-zinc-700"}`;

/**
 * Protect what you hold: "below" tickets (NO on "ends at or above") on levels under today's
 * price. One level pays what you'd lose at that level if the price ends below it. A staircase
 * of levels pays more the further it falls, like a simple put.
 */
export function ProtectPanel({
  tickets,
  client,
  reload,
  onNotice,
}: {
  tickets: Ticket[];
  client: PmAmmClient | null;
  reload: () => Promise<void>;
  onNotice: (n: { kind: "ok" | "err"; text: string; tx?: string }) => void;
}) {
  const open = useMemo(() => tickets.filter((t) => !t.resolved && t.secondsLeft > 600), [tickets]);
  const assets = useMemo(() => [...new Map(open.map((t) => [t.assetId, t])).values()], [open]);
  const [assetId, setAssetId] = useState<string | null>(null);
  const asset = assets.find((a) => a.assetId === assetId) ?? assets[0] ?? null;
  const deadlines = useMemo(() => [...new Set(open.filter((t) => t.assetId === asset?.assetId).map((t) => t.deadlineLabel))], [open, asset]);
  const [deadlineLabel, setDeadlineLabel] = useState<string | null>(null);
  const deadline = deadlines.includes(deadlineLabel ?? "") ? deadlineLabel! : deadlines.at(-1) ?? null;
  const [holding, setHolding] = useState("100");
  const [style, setStyle] = useState<Style>("staircase");
  const [oneLevel, setOneLevel] = useState<number | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [previewDeadlines, setPreviewDeadlines] = useState<{ ms: number; label: string; minLevel: number; maxLevel: number }[]>([]);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  // Today's price for the asset (from the bot, which reads Pyth or Jupiter).
  useEffect(() => {
    if (!asset) return;
    let cancelled = false;
    setPrice(null);
    fetch(`${BOT_URL}/launch/preview?asset=${asset.assetId}`)
      .then((r) => r.json())
      .then((d) => {
        if (cancelled) return;
        setPrice(typeof d.price === "number" ? d.price : null);
        setPreviewDeadlines(Array.isArray(d.deadlines) ? d.deadlines : []);
      })
      .catch(() => !cancelled && setPrice(null));
    return () => {
      cancelled = true;
    };
  }, [asset?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Levels under today's price, nearest first.
  const below = useMemo(
    () =>
      price == null
        ? []
        : open
            .filter((t) => t.assetId === asset?.assetId && t.deadlineLabel === deadline && t.level < price)
            .sort((a, b) => b.level - a.level)
            .map((t) => ({ t, drop: 1 - t.level / price })),
    [open, asset, deadline, price],
  );

  const holdingUsd = Number(holding);
  const legs: Leg[] = useMemo(() => {
    if (!(holdingUsd > 0) || !below.length) return [];
    let chosen: { t: Ticket; drop: number }[];
    if (style === "one") {
      const pick = below.find((b) => b.t.level === oneLevel) ?? below.find((b) => b.drop >= 0.05) ?? below[0];
      chosen = [pick];
    } else {
      chosen = below.filter((b) => b.drop <= MAX_STAIR_DROP);
    }
    let prev = 0;
    return chosen.map(({ t, drop }) => {
      // One level covers the whole drop to it; a staircase covers each step between levels.
      const tickets = style === "one" ? holdingUsd * drop : holdingUsd * (drop - prev);
      prev = drop;
      const raw = Math.round(tickets * 1e6);
      let costRaw: number | null = null;
      let noAfter: number | null = null;
      try {
        costRaw = amountForOutput(t.account, "usdcToNo", raw, MAX_TRADE_USD * 1e6);
        if (costRaw != null) noAfter = 1 - priceAfterSwap(t.account, "usdcToNo", costRaw);
      } catch {
        costRaw = null;
      }
      return { t, drop, tickets, costRaw, noNow: 1 - t.chanceAbove, noAfter };
    });
  }, [below, style, oneLevel, holdingUsd]);

  const tooBig = legs.some((l) => l.costRaw == null);
  const totalCost = legs.reduce((s, l) => s + (l.costRaw ?? 0), 0) / 1e6;
  const bigMove = legs.find((l) => l.noAfter != null && l.noAfter - l.noNow > 0.15);
  const payoutAt = (fall: number) => legs.filter((l) => fall > l.drop).reduce((s, l) => s + l.tickets, 0);

  // Levels the protection would like (−5%, −10%, −15%) that don't exist yet and are inside the limits.
  const missingLevels = useMemo(() => {
    const d = previewDeadlines.find((x) => x.label === deadline);
    if (!d || price == null) return [];
    return [0.05, 0.1, 0.15]
      .map((drop) => Number((price * (1 - drop)).toPrecision(4)))
      .filter((lvl) => lvl >= d.minLevel && lvl <= d.maxLevel && !below.some((b) => Math.abs(b.t.level / lvl - 1) < 0.02));
  }, [previewDeadlines, deadline, price, below]);

  /** Ask the bot to open the missing protection levels (it settles them; same safety rules as Launch). */
  async function addLevels() {
    const d = previewDeadlines.find((x) => x.label === deadline);
    if (!d || !asset) return;
    setAdding(true);
    let opened = 0;
    try {
      for (const level of missingLevels) {
        const r = await fetch(`${BOT_URL}/launch`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ asset: asset.assetId, level, deadlineMs: d.ms }),
        });
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || "launch failed");
        opened++;
      }
      onNotice({ kind: "ok", text: `Added ${opened} protection level${opened === 1 ? "" : "s"}.` });
    } catch (e) {
      onNotice({ kind: "err", text: `Added ${opened} level${opened === 1 ? "" : "s"}, then: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      await reload();
      setAdding(false);
    }
  }

  async function buyPlan() {
    if (!client || !legs.length || tooBig) return;
    setBusy(true);
    let done = 0;
    try {
      for (const l of legs) {
        const fresh = await client.fetchMarket(l.t.pda);
        if (!fresh) throw new Error("market not found");
        const raw = Math.round(l.tickets * 1e6);
        const amount = amountForOutput(fresh, "usdcToNo", raw, MAX_TRADE_USD * 1e6);
        if (amount == null) throw new Error(`the ${l.t.level} pool is too small for this plan now`);
        const q = quoteSwap(fresh, "usdcToNo", amount);
        await client.send.swap(l.t.pda, "usdcToNo", amount, minOutput(q, 100));
        done++;
      }
      onNotice({ kind: "ok", text: `Protection bought: ${done} level${done === 1 ? "" : "s"} for about $${totalCost.toFixed(2)}. It shows under Your tickets.` });
      await reload();
    } catch (e) {
      onNotice({ kind: "err", text: `Bought ${done} of ${legs.length} levels, then: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}` });
    } finally {
      setBusy(false);
    }
  }

  if (!asset) return <p className="mb-10 text-sm text-zinc-500">No open markets to protect with right now.</p>;

  return (
    <section className="mb-10">
      <h2 className="text-lg font-medium">Protect what you hold</h2>
      <p className="mb-4 text-sm text-zinc-500">
        Buy tickets that pay if the price ends below a level. If it falls, they pay you back; if it doesn&apos;t, the most you lose is what the protection cost.
      </p>

      <div className="mb-3 flex flex-wrap gap-2">
        {assets.map((a) => (
          <button key={a.assetId} onClick={() => setAssetId(a.assetId)} className={chip(a.assetId === asset.assetId)}>
            {a.short}
          </button>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        {deadlines.map((d) => (
          <button key={d} onClick={() => setDeadlineLabel(d)} className={chip(d === deadline)}>
            until {d}
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
        <label htmlFor="hold">I hold $</label>
        <input id="hold" value={holding} onChange={(e) => setHolding(e.target.value.replace(/[^\d.]/g, ""))} className="w-24 rounded-lg border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700" inputMode="decimal" />
        <span>of {asset.assetName}</span>
        {price != null && <span className="text-zinc-500">· now {price.toPrecision(6)}</span>}
      </div>

      <div className="mb-3 flex flex-wrap gap-2">
        <button onClick={() => setStyle("staircase")} className={chip(style === "staircase")}>
          Staircase: pays more the further it falls
        </button>
        <button onClick={() => setStyle("one")} className={chip(style === "one")}>
          One level
        </button>
      </div>
      {style === "one" && below.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          {below.map((b) => (
            <button key={b.t.pda.toBase58()} onClick={() => setOneLevel(b.t.level)} className={chip((legs[0]?.t.level ?? null) === b.t.level)}>
              below {b.t.level} (−{(b.drop * 100).toFixed(1)}%)
            </button>
          ))}
        </div>
      )}

      {price == null && <p className="text-sm text-zinc-500">Loading today&apos;s price…</p>}
      {price != null && below.length === 0 && missingLevels.length === 0 && (
        <p className="text-sm text-zinc-500">No levels under today&apos;s price for this deadline yet, and none can be added inside the safety limits.</p>
      )}
      {price != null && below.filter((b) => b.drop <= MAX_STAIR_DROP).length < 3 && missingLevels.length > 0 && (
        <p className="mb-3 text-sm">
          {below.length === 0 ? "No levels under today's price yet." : "Only a few levels under today's price."}{" "}
          <button onClick={addLevels} disabled={adding} className="rounded-md border border-zinc-300 px-2 py-0.5 text-xs disabled:opacity-40 dark:border-zinc-700">
            {adding ? "Adding…" : `Add protection levels at ${missingLevels.join(", ")}`}
          </button>
        </p>
      )}

      {legs.length > 0 && (
        <>
          <table className="mt-2 w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="py-1 font-normal">Pays if it ends below</th>
                <th className="py-1 font-normal">Tickets</th>
                <th className="py-1 font-normal">Price now</th>
                <th className="py-1 text-right font-normal">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {legs.map((l) => (
                <tr key={l.t.pda.toBase58()}>
                  <td className="py-1">
                    {l.t.level} <span className="text-zinc-500">(−{(l.drop * 100).toFixed(1)}%)</span>
                  </td>
                  <td className="py-1 font-mono">{l.tickets.toFixed(2)}</td>
                  <td className="py-1">{Math.round(l.noNow * 100)}¢</td>
                  <td className="py-1 text-right font-mono">{l.costRaw == null ? "too big" : `$${(l.costRaw / 1e6).toFixed(2)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-3 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
            {[0.05, 0.1, 0.2, 0.3].map((f) => (
              <div key={f} className="rounded-lg bg-zinc-100 px-3 py-2 dark:bg-zinc-900">
                <div className="text-xs text-zinc-500">If it ends {(f * 100).toFixed(0)}% lower</div>
                <div className="text-sm">
                  you lose <span className="font-mono">${(holdingUsd * f).toFixed(0)}</span>
                </div>
                <div className="text-sm">
                  plan pays <span className="font-mono font-medium">${payoutAt(f).toFixed(0)}</span>
                </div>
              </div>
            ))}
          </div>

          <p className="mt-3 text-sm">
            {tooBig ? (
              <span className="text-amber-700 dark:text-amber-400">
                Part of this plan is bigger than the pool can take in one ${MAX_TRADE_USD} trade. Try a smaller amount.
              </span>
            ) : (
              <>
                Total cost <span className="font-medium">${totalCost.toFixed(2)}</span> ({holdingUsd > 0 ? ((totalCost / holdingUsd) * 100).toFixed(1) : "0"}% of what you hold), 2% fee included. The most you can lose is that
                cost.
              </>
            )}
          </p>
          {bigMove && !tooBig && (
            <p className="mt-1 text-sm text-amber-700 dark:text-amber-400">
              The {bigMove.t.level} pool is small: this plan moves its price from {Math.round(bigMove.noNow * 100)}¢ to {Math.round((bigMove.noAfter ?? 0) * 100)}¢, so you pay up. A smaller amount
              gets a better price.
            </p>
          )}
          <button onClick={buyPlan} disabled={busy || tooBig || !client} className="mt-3 rounded-lg bg-zinc-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
            {busy ? "Buying…" : "Buy this protection"}
          </button>
        </>
      )}
    </section>
  );
}

