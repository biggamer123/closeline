"use client";

import { useEffect, useMemo, useState } from "react";
import { ASSETS, BOT_URL, TIERS, addDays, fairChance, getAsset, isFeedOpen, nyParts, nyTime, roundLevel, settlementWindow, yearsBetween } from "@/lib/pricing";
import { EXAMPLES, parseMarket } from "@/lib/parse";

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
  customError: string | null;
  deadlines: Deadline[];
};
type Mode = "level" | "rise" | "fall";
type Side = "above" | "below";

const KIND_NAME: Record<string, string> = { daily: "today's close", weekly: "this Friday", round: "open round", custom: "custom" };
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
/** The same moment in the visitor's own time zone, e.g. "Wed 2:30 AM". */
const localLabel = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const HOUR = 3600e3;
/** N hours from now, rounded up to the next whole hour (custom deadlines are on the hour). */
const hoursFromNow = (h: number) => Math.ceil((Date.now() + h * HOUR) / HOUR) * HOUR;

const chip = (on: boolean) =>
  `rounded-full border px-3 py-1 text-sm ${on ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200" : "border-zinc-300 dark:border-zinc-700"}`;

/**
 * Launch your own market. Pick an asset, a condition (a price level, "rises X%" or "falls X%")
 * and a deadline, or type it as a sentence. The bot opens it at the fair chance and settles it.
 */
export function LaunchPanel({ onLaunched }: { onLaunched: (pda: string, name: string, status: string, side: Side) => void }) {
  const [assetId, setAssetId] = useState("SOL");
  const [customMs, setCustomMs] = useState<number | null>(null);
  const [pv, setPv] = useState<Preview | null>(null);
  const [pvError, setPvError] = useState<string | null>(null);
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("level");
  const [value, setValue] = useState("");
  const [hoursInput, setHoursInput] = useState("6");
  const [pickDay, setPickDay] = useState(1); // days after today in New York
  const [pickHour, setPickHour] = useState(16); // New York hour
  const [prompt, setPrompt] = useState("");
  const [promptNote, setPromptNote] = useState<string | null>(null);
  const [pendingKind, setPendingKind] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the live price, volatility and allowed deadlines (plus a custom one if chosen).
  useEffect(() => {
    let cancelled = false;
    setPvError(null);
    setError(null);
    const q = `asset=${assetId}${customMs ? `&deadlineMs=${customMs}` : ""}`;
    fetch(`${BOT_URL}/launch/preview?${q}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || "Couldn't load this asset");
        return body as Preview;
      })
      .then((p) => {
        if (cancelled) return;
        setPv(p);
        if (customMs && p.deadlines.some((d) => d.ms === customMs)) setDeadlineMs(customMs);
        else if (pendingKind) {
          const d = p.deadlines.find((x) => (pendingKind === "monday" ? x.label.startsWith("Mon") : x.kind === pendingKind));
          setDeadlineMs(d?.ms ?? p.deadlines[0]?.ms ?? null);
          if (!d && p.deadlines[0]) setPromptNote(`${p.short} has no ${pendingKind === "daily" ? "close today" : pendingKind === "weekly" ? "Friday deadline" : "Monday deadline"}, so the nearest one is picked: ${p.deadlines[0].label}.`);
        } else if (!p.deadlines.some((d) => d.ms === deadlineMs)) setDeadlineMs(p.deadlines[0]?.ms ?? null);
        setPendingKind(null);
        setValue((v) => (v === "" ? String(roundLevel(p.price)) : v));
      })
      .catch((e) => {
        if (!cancelled) {
          setPv(null);
          setPvError(e.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, customMs]); // eslint-disable-line react-hooks/exhaustive-deps

  const deadline = pv?.deadlines.find((d) => d.ms === deadlineMs) ?? null;

  // Date and hour choices for a custom deadline (New York time, up to 7 days ahead). An hour is
  // offered only if the asset's price feed is open for its whole settlement window.
  const picker = useMemo(() => {
    if (!pv) return null;
    const asset = getAsset(pv.asset);
    const windowMins = TIERS[asset.tier].windowMins;
    const now = Date.now();
    const today = nyParts(now);
    const days = Array.from({ length: 8 }, (_, i) => {
      const d = addDays(today, i);
      const noon = nyTime(d.y, d.m, d.d, 12);
      return { i, d, label: `${i === 0 ? "Today" : i === 1 ? "Tomorrow" : WEEKDAY[nyParts(noon).weekday]}, ${MONTH[d.m - 1]} ${d.d}` };
    });
    const day = days[pickDay].d;
    const hours = Array.from({ length: 24 }, (_, h) => {
      const ms = nyTime(day.y, day.m, day.d, h);
      const win = settlementWindow(ms, windowMins);
      const ok = win.marketEndMs - now > 3600e3 && ms <= now + 7 * 86400e3 && isFeedOpen(asset, win.start) && isFeedOpen(asset, ms - 60e3);
      return { h, ms, ok };
    });
    return { days, hours, chosen: hours[pickHour] };
  }, [pv, pickDay, pickHour]);

  // The market's level, and which ticket the launcher wants (YES above, NO below).
  const { level, side } = useMemo(() => {
    const v = Number(value);
    if (!pv || !(v > 0)) return { level: NaN, side: "above" as Side };
    if (mode === "rise") return { level: roundLevel(pv.price * (1 + v / 100)), side: "above" as Side };
    if (mode === "fall") return { level: roundLevel(pv.price * (1 - v / 100)), side: "below" as Side };
    return { level: roundLevel(v), side: "above" as Side };
  }, [pv, value, mode]);

  const chanceAbove = useMemo(() => {
    if (!pv || !deadline || !(level > 0)) return null;
    return fairChance({ price: pv.price, level, sigma: pv.sigma, years: yearsBetween(Date.now(), deadline.ms) });
  }, [pv, deadline, level]);
  const inRange = deadline != null && level >= deadline.minLevel && level <= deadline.maxLevel;
  const ticketChance = chanceAbove == null ? null : side === "above" ? chanceAbove : 1 - chanceAbove;

  function applyPrompt() {
    const p = parseMarket(prompt);
    if (p.missing.length) {
      setPromptNote(`Add ${p.missing.join(" and ")}.`);
      return;
    }
    setPromptNote(null);
    setMode(p.mode!);
    setValue(String(p.mode === "level" ? p.level : p.pct));
    if (p.hours != null) {
      setHoursInput(String(p.hours));
      setCustomMs(hoursFromNow(p.hours));
    } else {
      setCustomMs(null);
      setPendingKind(p.deadlineKind!);
    }
    setAssetId(p.assetId!);
    if (p.assetId === assetId && p.hours == null && pv) {
      const d = pv.deadlines.find((x) => (p.deadlineKind === "monday" ? x.label.startsWith("Mon") : x.kind === p.deadlineKind));
      if (d) setDeadlineMs(d.ms);
      setPendingKind(null);
    }
  }

  async function submit() {
    if (!pv || !deadline || !inRange) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`${BOT_URL}/launch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ asset: pv.asset, level, deadlineMs: deadline.ms }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error || "Launch failed");
      onLaunched(body.marketPda, body.name, body.status, side);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-10 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-medium">Launch your own market</h2>
      <p className="mb-4 text-sm text-zinc-500">
        Pick any price and deadline, or just type it. The bot opens it at the fair chance with a ${pv?.seedUsd ?? 20} pool and settles it by the published rule on the averaged price,
        so whoever launches it can't pick the result.
      </p>

      <div className="mb-2 flex gap-2">
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && applyPrompt()}
          placeholder="JUP rises 5% in 6 hours"
          className="flex-1 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"
          aria-label="Describe a market"
        />
        <button onClick={applyPrompt} className="rounded-lg border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700">
          Fill in
        </button>
      </div>
      <div className="mb-4 flex flex-wrap gap-2 text-xs text-zinc-500">
        Try:
        {EXAMPLES.map((ex) => (
          <button key={ex} onClick={() => setPrompt(ex)} className="underline decoration-dotted">
            {ex}
          </button>
        ))}
      </div>
      {promptNote && <p className="mb-3 text-sm text-amber-700 dark:text-amber-400">{promptNote}</p>}

      <div className="mb-3 flex flex-wrap gap-2">
        {ASSETS.map((a) => (
          <button
            key={a.id}
            onClick={() => {
              // A price typed for one asset makes no sense for another: start from the new price.
              if (a.id !== assetId && mode === "level") setValue("");
              setAssetId(a.id);
            }}
            className={chip(a.id === assetId)}
          >
            {a.short}
          </button>
        ))}
      </div>

      {pvError && <p className="text-sm text-zinc-500">{pvError}</p>}
      {!pv && !pvError && <p className="text-sm text-zinc-500">Loading the live price…</p>}

      {pv && pv.asset === assetId && (
        <>
          <p className="mb-3 text-sm">
            {pv.name} is at <span className="font-mono">{pv.price.toPrecision(6)}</span> · typical yearly swing {(pv.sigma * 100).toFixed(0)}%
          </p>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-sm text-zinc-500">Ends</span>
            {pv.deadlines.map((d) => (
              <button key={d.ms} onClick={() => setDeadlineMs(d.ms)} className={chip(d.ms === deadlineMs)}>
                {d.label} <span className="text-xs text-zinc-500">({KIND_NAME[d.kind] ?? d.kind})</span>
              </button>
            ))}
            <span className="flex items-center gap-1 text-sm">
              or in
              <input
                value={hoursInput}
                onChange={(e) => setHoursInput(e.target.value.replace(/[^\d]/g, ""))}
                className="w-12 rounded-md border border-zinc-300 bg-transparent px-1 py-0.5 text-center dark:border-zinc-700"
                aria-label="Hours from now"
              />
              hours
              <button onClick={() => Number(hoursInput) > 0 && setCustomMs(hoursFromNow(Number(hoursInput)))} className="rounded-md border border-zinc-300 px-2 py-0.5 text-xs dark:border-zinc-700">
                Set
              </button>
            </span>
          </div>
          {picker && (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-zinc-500">or pick</span>
              <select
                value={pickDay}
                onChange={(e) => setPickDay(Number(e.target.value))}
                className="rounded-md border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700"
                aria-label="Deadline date (New York)"
              >
                {picker.days.map((d) => (
                  <option key={d.i} value={d.i}>
                    {d.label}
                  </option>
                ))}
              </select>
              <select
                value={pickHour}
                onChange={(e) => setPickHour(Number(e.target.value))}
                className="rounded-md border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700"
                aria-label="Deadline hour (New York)"
              >
                {picker.hours.map((h) => (
                  <option key={h.h} value={h.h} disabled={!h.ok}>
                    {hourLabel(h.h)} ET{h.ok ? "" : " (closed)"}
                  </option>
                ))}
              </select>
              <button
                onClick={() => picker.chosen.ok && setCustomMs(picker.chosen.ms)}
                disabled={!picker.chosen.ok}
                className="rounded-md border border-zinc-300 px-2 py-0.5 text-xs disabled:opacity-40 dark:border-zinc-700"
              >
                Set
              </button>
              <span className="text-xs text-zinc-500">
                {picker.chosen.ok ? `= ${localLabel(picker.chosen.ms)} your time` : `${pv.short} can't settle then (market shut or too soon)`}
              </span>
            </div>
          )}
          {pv.customError && customMs && <p className="mb-3 text-sm text-amber-700 dark:text-amber-400">{pv.customError}</p>}

          <div className="mb-3 flex flex-wrap gap-2">
            {(
              [
                ["level", "Ends at or above a price"],
                ["rise", "Rises at least X%"],
                ["fall", "Falls at least X%"],
              ] as [Mode, string][]
            ).map(([m, label]) => (
              <button
                key={m}
                onClick={() => {
                  setMode(m);
                  setValue(m === "level" ? String(roundLevel(pv.price)) : "5");
                }}
                className={chip(m === mode)}
              >
                {label}
              </button>
            ))}
          </div>

          {deadline && (
            <>
              <div className="flex items-center gap-3">
                <span className="text-sm text-zinc-500">{mode === "level" ? "Price" : mode === "rise" ? "Rises by %" : "Falls by %"}</span>
                <input
                  value={value}
                  onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ""))}
                  className="w-28 rounded-lg border border-zinc-300 bg-transparent px-2 py-1 font-mono text-sm dark:border-zinc-700"
                  inputMode="decimal"
                  aria-label="Level or percent"
                />
              </div>
              <p className="mt-2 text-sm">
                {inRange && ticketChance != null ? (
                  <>
                    Market: {pv.short} ends at or above <span className="font-mono">{level}</span> by {deadline.label}. You&apos;d hold{" "}
                    {side === "above" ? "YES" : "NO"} tickets, fair chance <span className="font-medium">{(ticketChance * 100).toFixed(1)}%</span>, about{" "}
                    {Math.round(ticketChance * 100)}¢ each.
                  </>
                ) : (
                  <span className="text-amber-700 dark:text-amber-400">
                    That works out to a level of {Number.isFinite(level) ? level : "?"}. For this deadline pick between {deadline.minLevel} and {deadline.maxLevel}: outside that the
                    chance is under {pv.limits.minChance * 100}% or over {pv.limits.maxChance * 100}%, where prices get easy to push around.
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
