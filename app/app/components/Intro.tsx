"use client";

// The scrolling intro above the app: what a price ticket is, a live playground to try one,
// why results are fair, and the way into the app. Everything here is explanation; trading
// happens in the app below (#app).

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ASSETS, BOT_URL, fairChance, yearsBetween } from "@/lib/pricing";
import { AssetBadge } from "./AssetBadge";

type View = "trade" | "protect" | "launch" | "leaders" | "receipts";

const INK = "#0c1317";
const PAPER = "#eef2fb";
const BLUE = "#4d8dff";
const CORAL = "#ff5c63";
const GREEN = "#2fd08a";
const SUN = "#ffd166";
const LILAC = "#9d8cff";

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** True once the element has scrolled into view (stays true). */
function useInView<T extends Element>(threshold = 0.2) {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reducedMotion()) {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { threshold, rootMargin: "0px 0px -8% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, inView] as const;
}

function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  const [ref, shown] = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className={`reveal ${shown ? "is-shown" : ""} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

/** Closeline's mark: a price line over a dashed level. */
function Mark({ size = 40, bg = "#1a252d" }: { size?: number; bg?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" className="inline-block align-middle">
      <rect width="28" height="28" rx="8" fill={bg} />
      <path d="M5 18 L11 12 L15 15 L23 7" fill="none" stroke={BLUE} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="5" y1="21.5" x2="23" y2="21.5" stroke={CORAL} strokeWidth="2" strokeLinecap="round" strokeDasharray="2 3" />
    </svg>
  );
}

/** A headline whose words light up as it scrolls through the screen. "@mark" becomes the logo. */
function ScrollWords({ text, className = "", dim = 0.14 }: { text: string; className?: string; dim?: number }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [p, setP] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reducedMotion()) {
      setP(1);
      return;
    }
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      setP(Math.max(0, Math.min(1, (vh * 0.92 - r.top) / (vh * 0.5))));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);
  const words = text.split(" ");
  return (
    <h2 ref={ref} className={className}>
      {words.map((w, i) => {
        const o = Math.max(dim, Math.min(1, p * words.length * 1.2 - i));
        return (
          <span key={i} style={{ opacity: o, transition: "opacity 0.2s linear" }}>
            {w === "@mark" ? <Mark size={56} /> : w}
            {i < words.length - 1 ? " " : ""}
          </span>
        );
      })}
    </h2>
  );
}

/** A number that glides to its new value. */
function useTween(target: number | null, ms = 450) {
  const [v, setV] = useState(target ?? 0);
  const from = useRef(target ?? 0);
  useEffect(() => {
    if (target == null) return;
    if (reducedMotion()) {
      setV(target);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const x = a + (target - a) * e;
      setV(x);
      from.current = x;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

// ---------------------------------------------------------------- hero

// A fixed, seeded price walk so the hero looks the same on every load.
function walk(n: number, seed: number, drift: number) {
  let s = seed;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  const pts: [number, number][] = [];
  let y = 560;
  for (let i = 0; i < n; i++) {
    y += (rnd() - 0.5) * 46 - drift;
    y = Math.max(140, Math.min(720, y));
    pts.push([(i / (n - 1)) * 1240 - 20, y]);
  }
  return pts.map(([x, yy], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${yy.toFixed(1)}`).join(" ");
}

function HeroArt() {
  const main = useMemo(() => walk(64, 7, 5.2), []);
  const ghostA = useMemo(() => walk(64, 21, 2.2), []);
  const ghostB = useMemo(() => walk(64, 3, 6.5), []);
  const LEVEL = 420;
  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="above" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={BLUE} stopOpacity="0.22" />
          <stop offset="1" stopColor={BLUE} stopOpacity="0.02" />
        </linearGradient>
        <linearGradient id="below" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={CORAL} stopOpacity="0.02" />
          <stop offset="1" stopColor={CORAL} stopOpacity="0.2" />
        </linearGradient>
        <radialGradient id="veil" cx="50%" cy="50%" r="55%">
          <stop offset="0" stopColor={INK} stopOpacity="0.92" />
          <stop offset="0.7" stopColor={INK} stopOpacity="0.55" />
          <stop offset="1" stopColor={INK} stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="1200" height={LEVEL} fill="url(#above)" />
      <rect x="0" y={LEVEL} width="1200" height={800 - LEVEL} fill="url(#below)" />
      {Array.from({ length: 13 }, (_, i) => (
        <line key={i} x1={i * 100} y1="0" x2={i * 100} y2="800" stroke="#ffffff" strokeOpacity="0.04" />
      ))}
      <path d={ghostA} fill="none" stroke={LILAC} strokeOpacity="0.35" strokeWidth="3" pathLength={1} className="draw-line" style={{ animationDelay: "0.3s" }} />
      <path d={ghostB} fill="none" stroke={GREEN} strokeOpacity="0.3" strokeWidth="3" pathLength={1} className="draw-line" style={{ animationDelay: "0.5s" }} />
      <path d={main} fill="none" stroke={BLUE} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="draw-line" />
      <line x1="0" y1={LEVEL} x2="1200" y2={LEVEL} stroke="#ffffff" strokeOpacity="0.55" strokeWidth="2" strokeDasharray="10 12" />
      <text x="1180" y={LEVEL - 14} textAnchor="end" fill="#ffffff" fillOpacity="0.6" fontSize="18" fontFamily="var(--font-geist-mono), monospace">
        your level
      </text>
      <rect x="0" y="0" width="1200" height="800" fill="url(#veil)" />
    </svg>
  );
}

function TicketChip({ label, color, className, tilt = 0, delay = 0 }: { label: string; color: string; className: string; tilt?: number; delay?: number }) {
  return (
    <div className={`bob absolute hidden md:block ${className}`} style={{ ["--tilt" as string]: `${tilt}deg`, animationDelay: `${delay}s` }}>
      <div className="font-display rounded-2xl px-5 py-3 text-lg font-semibold shadow-2xl" style={{ background: color, color: INK }}>
        {label}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- playground

type Preview = {
  asset: string;
  name: string;
  short: string;
  price: number;
  sigma: number;
  priceVia: string;
  deadlines: { ms: number; label: string; kind: string; minLevel: number; maxLevel: number }[];
};

const fmt = (x: number) => (x >= 1000 ? Math.round(x).toLocaleString("en-US") : x >= 10 ? x.toFixed(2) : x.toFixed(4));

function niceStep(x: number) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

/** The chance curve: how likely each final price is, split at the level into the YES and NO areas. */
function ChanceCurve({ pv, level, years }: { pv: Preview; level: number; years: number }) {
  const W = 560;
  const H = 190;
  const d = pv.deadlines[0];
  const lo = Math.min(d.minLevel, pv.price) * 0.985;
  const hi = Math.max(d.maxLevel, pv.price) * 1.015;
  const s = pv.sigma * Math.sqrt(Math.max(years, 1e-6));
  const mu = Math.log(pv.price) - (s * s) / 2;
  const xs = Array.from({ length: 140 }, (_, i) => lo + ((hi - lo) * i) / 139);
  const pdf = xs.map((x) => Math.exp(-((Math.log(x) - mu) ** 2) / (2 * s * s)) / (x * s));
  const top = Math.max(...pdf);
  const X = (x: number) => ((x - lo) / (hi - lo)) * W;
  const Y = (v: number) => H - 8 - (v / top) * (H - 30);
  const area = (keep: (x: number) => boolean) => {
    const pts = xs.map((x, i) => [x, pdf[i]] as const).filter(([x]) => keep(x));
    if (pts.length < 2) return "";
    return `M${X(pts[0][0])} ${H - 8} ` + pts.map(([x, v]) => `L${X(x).toFixed(1)} ${Y(v).toFixed(1)}`).join(" ") + ` L${X(pts[pts.length - 1][0])} ${H - 8} Z`;
  };
  const line = xs.map((x, i) => `${i ? "L" : "M"}${X(x).toFixed(1)} ${Y(pdf[i]).toFixed(1)}`).join(" ");
  const lx = X(level);
  const px = X(pv.price);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="How likely each final price is, split at your level">
      <path d={area((x) => x < level)} fill={CORAL} fillOpacity="0.28" />
      <path d={area((x) => x >= level)} fill={BLUE} fillOpacity="0.32" />
      <path d={line} fill="none" stroke={INK} strokeOpacity="0.55" strokeWidth="2" />
      <line x1={px} x2={px} y1="16" y2={H - 8} stroke={INK} strokeOpacity="0.35" strokeDasharray="3 4" />
      <text x={px} y="12" textAnchor="middle" fontSize="11" fill={INK} fillOpacity="0.6">
        now
      </text>
      <line x1={lx} x2={lx} y1="16" y2={H - 8} stroke={BLUE} strokeWidth="3" />
      <circle cx={lx} cy={H - 8} r="6" fill={BLUE} />
      <line x1="0" x2={W} y1={H - 8} y2={H - 8} stroke={INK} strokeOpacity="0.25" />
    </svg>
  );
}

function Playground({ onOpenApp }: { onOpenApp: (v?: View) => void }) {
  const choices = ["BTC", "SOL", "XAU", "EURUSD", "VOO", "NVDAX", "JUP", "OPENAI"];
  const [assetId, setAssetId] = useState("BTC");
  const [pv, setPv] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [dIdx, setDIdx] = useState(0);
  const [level, setLevel] = useState<number | null>(null);
  const [spend, setSpend] = useState(10);
  const [now, setNow] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setErr(null);
    fetch(`${BOT_URL}/launch/preview?asset=${assetId}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || "No live price right now");
        return body as Preview;
      })
      .then((p) => {
        if (cancelled) return;
        setNow(Date.now());
        setPv(p);
        setDIdx(0);
        const d = p.deadlines[0];
        const step = niceStep((d.maxLevel - d.minLevel) / 40);
        setLevel(Math.round((p.price * 1.01) / step) * step);
      })
      .catch((e) => !cancelled && setErr(e.message));
    return () => {
      cancelled = true;
    };
  }, [assetId]);

  const d = pv?.deadlines[dIdx];
  const step = d ? niceStep((d.maxLevel - d.minLevel) / 200) : 1;
  // Snap to round numbers (48,000 rather than 48,010), staying inside the allowed range.
  const lvl = d && level != null ? Math.min(d.maxLevel, Math.max(d.minLevel, Math.round(level / (step * 5)) * step * 5)) : null;
  const years = d && now ? yearsBetween(now, d.ms) : 0;
  const chance = pv && d && lvl != null && years > 0 ? fairChance({ price: pv.price, level: lvl, sigma: pv.sigma, years }) : null;
  const shown = useTween(chance == null ? null : chance * 100);
  const yesC = Math.min(99, Math.max(1, Math.round(shown)));
  const noC = 100 - yesC;
  const tickets = chance ? spend / chance : 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
      <div className="rounded-[28px] bg-white p-6 shadow-[0_30px_60px_-40px_rgba(12,19,23,0.5)] md:p-8">
        <div className="text-sm font-medium" style={{ color: "#5b6b7d" }}>
          1 · Pick an asset
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {choices.map((id) => {
            const a = ASSETS.find((x) => x.id === id);
            return (
              <button
                key={id}
                onClick={() => setAssetId(id)}
                className={`flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm transition ${assetId === id ? "border-transparent text-white" : "border-[#d6deea] hover:border-[#9fb0c4]"}`}
                style={assetId === id ? { background: INK } : { color: INK }}
              >
                <AssetBadge assetId={id} size={24} />
                {a?.short ?? id}
              </button>
            );
          })}
        </div>

        {err && <p className="mt-6 rounded-2xl bg-[#fff1f1] p-4 text-sm" style={{ color: "#a3242a" }}>{err.includes("closed") || err.includes("stale") ? `${assetId === "VOO" ? "VOO" : "This asset"}'s market is shut right now. Pick another to play with.` : err}</p>}

        {pv && d && lvl != null && (
          <>
            <div className="mt-7 text-sm font-medium" style={{ color: "#5b6b7d" }}>
              2 · Pick a deadline
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {pv.deadlines.slice(0, 3).map((x, i) => (
                <button
                  key={x.ms}
                  onClick={() => setDIdx(i)}
                  className={`rounded-full border px-3 py-1.5 text-sm transition ${i === dIdx ? "border-transparent text-white" : "border-[#d6deea]"}`}
                  style={i === dIdx ? { background: INK } : { color: INK }}
                >
                  {x.label}
                </button>
              ))}
            </div>

            <div className="mt-7 flex items-baseline justify-between text-sm font-medium" style={{ color: "#5b6b7d" }}>
              <span>3 · Drag your price level</span>
              <span>
                now <span className="font-mono">{fmt(pv.price)}</span>
              </span>
            </div>
            <div className="font-display mt-2 text-4xl font-semibold" style={{ color: INK }}>
              {pv.short} ≥ {fmt(lvl)}
            </div>
            <input
              type="range"
              className="level-slider mt-4 w-full"
              min={d.minLevel}
              max={d.maxLevel}
              step={step}
              value={lvl}
              onChange={(e) => setLevel(Number(e.target.value))}
              aria-label="Price level"
            />
            <div className="flex justify-between text-xs" style={{ color: "#5b6b7d" }}>
              <span>{fmt(d.minLevel)}</span>
              <span>{fmt(d.maxLevel)}</span>
            </div>

            <div className="mt-7 rounded-2xl p-4" style={{ background: PAPER, color: INK }}>
              <div className="text-xs font-medium" style={{ color: "#5b6b7d" }}>
                Your ticket asks
              </div>
              <div className="font-display mt-1 text-lg font-semibold leading-snug">
                &ldquo;Will {pv.name} be at or above {fmt(lvl)} on {d.label}?&rdquo;
              </div>
              <div className="mt-2 text-sm" style={{ color: "#4a5a6c" }}>
                {lvl > pv.price ? `It has to rise ${(((lvl - pv.price) / pv.price) * 100).toFixed(1)}% from today for YES to win.` : `It can fall ${(((pv.price - lvl) / pv.price) * 100).toFixed(1)}% from today and YES still wins.`}{" "}
                The result is the average price over the last minutes before the deadline, so one late trade can&apos;t swing it.
              </div>
            </div>
          </>
        )}
        {!pv && !err && <p className="mt-6 text-sm" style={{ color: "#5b6b7d" }}>Loading the live price…</p>}
      </div>

      <div className="rounded-[28px] p-6 md:p-8" style={{ background: "#dfe8fb" }}>
        {pv && d && lvl != null && chance != null ? (
          <>
            <div className="flex items-end justify-between gap-4">
              <div>
                <div className="text-sm" style={{ color: "#46576b" }}>
                  Chance it ends at or above {fmt(lvl)}
                </div>
                <div className="font-display text-6xl font-semibold md:text-7xl" style={{ color: INK }}>
                  {Math.round(shown)}%
                </div>
              </div>
              <div className="text-right text-xs" style={{ color: "#46576b" }}>
                by {d.label}
              </div>
            </div>
            <div className="mt-4 rounded-2xl bg-white/70 p-3">
              <ChanceCurve pv={{ ...pv, deadlines: [d] }} level={lvl} years={years} />
              <div className="mt-1 flex justify-between text-xs" style={{ color: "#46576b" }}>
                <span>
                  <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: CORAL }} />
                  ends below: NO wins
                </span>
                <span>
                  ends at or above: YES wins
                  <span className="ml-1 inline-block h-2 w-2 rounded-full" style={{ background: BLUE }} />
                </span>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-2xl p-4 text-white" style={{ background: BLUE }}>
                <div className="text-sm opacity-90">YES ticket</div>
                <div className="font-display text-3xl font-semibold">{yesC}¢</div>
                <div className="text-xs opacity-90">pays $1 · {(100 / yesC).toFixed(2)}×</div>
              </div>
              <div className="rounded-2xl p-4 text-white" style={{ background: CORAL }}>
                <div className="text-sm opacity-90">NO ticket</div>
                <div className="font-display text-3xl font-semibold">{noC}¢</div>
                <div className="text-xs opacity-90">pays $1 · {(100 / noC).toFixed(2)}×</div>
              </div>
            </div>
            <div className="mt-4 rounded-2xl bg-white/70 p-4 text-sm" style={{ color: INK }}>
              <div className="mb-2 flex items-center gap-2">
                Spend
                {[5, 10, 25].map((x) => (
                  <button key={x} onClick={() => setSpend(x)} className={`rounded-full px-3 py-0.5 ${spend === x ? "text-white" : ""}`} style={spend === x ? { background: INK } : { background: "#ffffff" }}>
                    ${x}
                  </button>
                ))}
                on YES
              </div>
              You get about <b>{tickets.toFixed(1)} tickets</b>. If {pv.short} ends at or above {fmt(lvl)}, they pay <b>${tickets.toFixed(2)}</b>. If not, you lose the ${spend}, and never more.
            </div>
            <p className="mt-3 text-xs" style={{ color: "#46576b" }}>
              Fair chance from the live price and {(pv.sigma * 100).toFixed(0)}% yearly volatility. Real pools move with trades and take a 2% fee.
            </p>
            <button onClick={() => onOpenApp("trade")} className="mt-4 w-full rounded-full py-3 font-medium text-white transition hover:opacity-90" style={{ background: INK }}>
              Trade a real market like this →
            </button>
          </>
        ) : (
          <div className="flex h-full min-h-[300px] items-center justify-center text-sm" style={{ color: "#46576b" }}>
            The chance, prices and payout appear here.
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- cards

function StepCard({ n, title, bg, fg = INK, children, delay }: { n: number; title: string; bg: string; fg?: string; children: ReactNode; delay: number }) {
  return (
    <Reveal delay={delay} className="h-full">
      <div className="tilt-card flex h-full min-h-[240px] flex-col rounded-[28px] p-6 lg:min-h-[360px]" style={{ background: bg, color: fg }}>
        <div className="font-display text-sm font-semibold opacity-70">Step {n}</div>
        <div className="font-display mt-1 text-2xl font-semibold leading-tight">{title}</div>
        <div className="mt-auto pt-6">{children}</div>
      </div>
    </Reveal>
  );
}

function FairCard({ title, body, children, delay }: { title: string; body: string; children: ReactNode; delay: number }) {
  return (
    <Reveal delay={delay} className="h-full">
      <div className="tilt-card flex h-full flex-col rounded-[28px] border border-white/10 p-6" style={{ background: "#131c22" }}>
        <div className="mb-6">{children}</div>
        <div className="font-display mt-auto text-xl font-semibold text-white">{title}</div>
        <p className="mt-2 text-sm text-[#a9b8c4]">{body}</p>
      </div>
    </Reveal>
  );
}

// ---------------------------------------------------------------- the intro

export function Intro({ onOpenApp }: { onOpenApp: (v?: View) => void }) {
  const [tone, setTone] = useState<"light" | "dark">("light");
  const [navVisible, setNavVisible] = useState(true);
  const root = useRef<HTMLDivElement>(null);

  // The page colour follows the section in the middle of the screen; the pill nav hides once the app is reached.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const sections = [...el.querySelectorAll<HTMLElement>("[data-tone]")];
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setTone((e.target as HTMLElement).dataset.tone as "light" | "dark");
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    sections.forEach((s) => io.observe(s));
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const app = document.getElementById("app");
        const reached = !!app && app.getBoundingClientRect().top <= 90;
        setNavVisible(!reached);
        if (reached) {
          try {
            localStorage.setItem("closeline:introSeen", "1");
          } catch {}
        }
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      io.disconnect();
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const ink = tone === "dark" ? "#e7eef3" : INK;

  return (
    <div ref={root} style={{ background: tone === "dark" ? INK : PAPER, color: ink, transition: "background-color 0.7s ease, color 0.7s ease" }}>
      {/* Floating pill nav */}
      <div className={`fixed inset-x-0 top-4 z-30 flex justify-center px-4 transition duration-500 ${navVisible ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-6 opacity-0"}`}>
        <nav className="flex w-full max-w-3xl items-center gap-1 rounded-full bg-white/90 p-1.5 pl-3 shadow-[0_10px_30px_-12px_rgba(12,19,23,0.35)] backdrop-blur" style={{ color: INK }}>
          <button onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} className="flex items-center gap-2 pr-2" aria-label="Back to top">
            <Mark size={26} />
            <span className="font-display text-lg font-semibold">closeline</span>
          </button>
          <div className="ml-2 hidden gap-1 text-sm md:flex">
            {[
              ["how", "How it works"],
              ["try", "Try a ticket"],
              ["fair", "Why it's fair"],
            ].map(([id, label]) => (
              <button key={id} onClick={() => go(id)} className="rounded-full px-3 py-1.5 hover:bg-[#eef2fb]">
                {label}
              </button>
            ))}
          </div>
          <button onClick={() => onOpenApp()} className="ml-auto rounded-full px-4 py-2 text-sm font-medium text-white" style={{ background: BLUE }}>
            Open the app
          </button>
        </nav>
      </div>

      {/* Hero */}
      <section data-tone="light" className="px-3 pt-3 md:px-5 md:pt-5">
        <div className="relative overflow-hidden rounded-[28px] md:rounded-[44px]" style={{ background: INK }}>
          <HeroArt />
          <TicketChip label="YES 63¢" color={BLUE} className="left-[8%] top-[26%]" tilt={-6} />
          <TicketChip label="NO 37¢" color={CORAL} className="right-[9%] top-[60%]" tilt={5} delay={1.2} />
          <TicketChip label="+$1.00 a ticket" color={GREEN} className="left-[14%] bottom-[14%]" tilt={3} delay={2.1} />
          <div className="relative z-10 flex min-h-[86vh] flex-col items-center justify-center px-6 pb-10 pt-28 text-center text-white">
            <p className="rise-in mb-5 rounded-full border border-white/20 px-4 py-1.5 text-sm text-white/80">Binary options without the broker · on Solana</p>
            <h1 className="font-display max-w-6xl text-5xl font-semibold leading-[1.02] md:text-6xl lg:text-[4.1rem]">
              <span className="rise-in block" style={{ animationDelay: "0.1s" }}>
                Pick a price.
              </span>
              <span className="rise-in block" style={{ animationDelay: "0.25s" }}>
                See the chance.
              </span>
              <span className="rise-in block" style={{ animationDelay: "0.4s", color: "#8fb8ff" }}>
                Never lose more than you pay.
              </span>
            </h1>
            <p className="rise-in mt-6 max-w-xl text-base text-white/70 md:text-lg" style={{ animationDelay: "0.55s" }}>
              Yes-or-no price tickets on Bitcoin, SOL, gold, the euro, the S&amp;P 500, tokenized Nvidia and OpenAI. Each pays $1 if you&apos;re right.
            </p>
            <div className="rise-in mt-8 flex flex-wrap justify-center gap-3" style={{ animationDelay: "0.7s" }}>
              <button onClick={() => onOpenApp()} className="rounded-full bg-white px-7 py-3.5 font-medium transition hover:scale-[1.03]" style={{ color: INK }}>
                Try it free
              </button>
              <button onClick={() => go("try")} className="rounded-full border border-white/30 px-7 py-3.5 font-medium text-white transition hover:bg-white/10">
                How a ticket works
              </button>
            </div>
            <p className="rise-in mt-5 text-xs text-white/50" style={{ animationDelay: "0.85s" }}>
              No sign-up · free test money · Solana devnet
            </p>
          </div>
        </div>
      </section>

      {/* What a ticket is */}
      <section id="how" data-tone="light" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-10 pt-28 md:pt-40">
        <ScrollWords text="A ticket is a yes-or-no question @mark about a price." className="font-display mx-auto max-w-4xl text-center text-4xl font-semibold leading-[1.1] md:text-6xl" />
        <Reveal className="mt-6 text-center">
          <p className="mx-auto max-w-xl text-lg" style={{ color: tone === "dark" ? "#a9b8c4" : "#4a5a6c" }}>
            &ldquo;Will Bitcoin be at or above $47,623 on Monday at 4 PM?&rdquo; Buy YES if you think so, NO if you don&apos;t. Whoever is right gets $1 a ticket.
          </p>
        </Reveal>
        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StepCard n={1} title="Pick a price and a deadline" bg="#cfe0ff" delay={0}>
            <div className="flex flex-wrap gap-2">
              {["57.6", "59.5", "61.1", "62.7"].map((x, i) => (
                <span key={x} className={`rounded-xl px-3 py-2 font-mono text-sm ${i === 2 ? "text-white" : "bg-white/80"}`} style={i === 2 ? { background: INK } : undefined}>
                  {x}
                </span>
              ))}
            </div>
            <div className="mt-3 text-sm opacity-70">SOL · Friday, 4:00 PM ET</div>
          </StepCard>
          <StepCard n={2} title="Buy YES or NO. The price is the chance." bg="#e3dcff" delay={120}>
            <div className="flex gap-2">
              <span className="font-display flex-1 rounded-full py-2.5 text-center text-lg font-semibold text-white" style={{ background: BLUE }}>
                Yes 63¢
              </span>
              <span className="font-display flex-1 rounded-full border-2 py-2 text-center text-lg font-semibold" style={{ borderColor: CORAL, color: CORAL }}>
                No 37¢
              </span>
            </div>
            <div className="mt-3 text-sm opacity-70">63¢ means about a 63% chance</div>
          </StepCard>
          <StepCard n={3} title="Right? Each ticket pays $1." bg="#c9f2de" delay={240}>
            <div className="rounded-2xl bg-white/80 p-4">
              <div className="text-xs opacity-60">Payout collected</div>
              <div className="font-display text-3xl font-semibold" style={{ color: "#138a55" }}>
                +$15.87
              </div>
            </div>
            <div className="mt-3 text-sm opacity-70">Collected for you automatically</div>
          </StepCard>
          <StepCard n={4} title="Changed your mind? Cash out any time." bg="#ffe9b8" delay={360}>
            <span className="font-display inline-block rounded-full px-5 py-2.5 text-base font-semibold text-white" style={{ background: INK }}>
              Cash out $9.40
            </span>
            <div className="mt-3 text-sm opacity-70">Sell back to the pool before trading stops. The most you can lose is what you paid.</div>
          </StepCard>
        </div>
      </section>

      {/* Playground */}
      <section id="try" data-tone="light" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-10 pt-24 md:pt-32">
        <ScrollWords text="Try one. Drag the price, watch the chance." className="font-display mx-auto max-w-4xl text-center text-4xl font-semibold leading-[1.1] md:text-6xl" />
        <Reveal className="mt-4 text-center">
          <p className="mx-auto max-w-xl text-lg" style={{ color: "#4a5a6c" }}>
            Live prices, real maths, no money involved. The further your level is from today&apos;s price, the cheaper the ticket and the bigger the payout.
          </p>
        </Reveal>
        <Reveal className="mt-12">
          <Playground onOpenApp={onOpenApp} />
        </Reveal>
      </section>

      {/* Fair by design */}
      <section id="fair" data-tone="dark" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-10 pt-28 md:pt-40">
        <ScrollWords text="No broker. Your money sits on Solana, not with us." className="font-display mx-auto max-w-4xl text-center text-4xl font-semibold leading-[1.1] md:text-6xl" dim={0.18} />
        <div className="mt-14 grid gap-4 md:grid-cols-3">
          <FairCard delay={0} title="Locked in a pool" body="Every market is a pm-AMM pool on Solana. Each winning ticket is backed by a dollar inside it, and we can't move it.">
            <div className="flex items-end gap-2">
              {[38, 64, 50, 80, 58].map((h, i) => (
                <div key={i} className="w-8 rounded-t-lg" style={{ height: h, background: i % 2 ? BLUE : "#25415f" }} />
              ))}
              <div className="font-display ml-2 text-3xl font-semibold text-white">$1</div>
            </div>
          </FairCard>
          <FairCard delay={120} title="An average, not one moment" body="The result is the average price over 15 to 60 minutes after trading stops, so one last-second trade can't swing it.">
            <svg viewBox="0 0 240 80" className="h-20 w-full" aria-hidden="true">
              <rect x="150" y="4" width="86" height="72" rx="10" fill={BLUE} fillOpacity="0.16" />
              <path d="M4 58 L30 50 L52 56 L80 36 L104 42 L128 28 L150 34 L170 24 L190 38 L212 26 L236 32" fill="none" stroke={BLUE} strokeWidth="3" strokeLinejoin="round" />
              <line x1="150" x2="236" y1="30" y2="30" stroke={GREEN} strokeWidth="3" strokeDasharray="6 5" />
              <text x="193" y="70" textAnchor="middle" fontSize="11" fill="#a9b8c4">
                averaged
              </text>
            </svg>
          </FairCard>
          <FairCard delay={240} title="A receipt you can check" body="Every result's fingerprint is written on Solana when it settles. Verify re-checks it in your browser, and a forged receipt fails.">
            <div className="space-y-1.5 font-mono text-xs">
              {["Stamp found on Solana", "Fingerprint matches", "Average is the mean", "No gaps in the prices", "On-chain result matches"].map((c) => (
                <div key={c} className="flex items-center gap-2 text-[#cfe0ea]">
                  <span style={{ color: GREEN }}>✓</span>
                  {c}
                </div>
              ))}
            </div>
          </FairCard>
        </div>
        <Reveal className="mt-8">
          <p className="mx-auto max-w-3xl text-center text-sm text-[#a9b8c4]">
            To be clear: today our bot announces each result, because the pm-AMM lets only a market&apos;s creator settle it. Receipts make a wrong result provable, not impossible. Next, a program
            that settles from Pyth or Switchboard prices on its own replaces the bot.{" "}
            <button onClick={() => onOpenApp("receipts")} className="text-white underline underline-offset-4">
              See the receipts
            </button>
          </p>
        </Reveal>
      </section>

      {/* Three ways in */}
      <section data-tone="dark" className="mx-auto max-w-6xl px-5 pb-10 pt-24">
        <ScrollWords text="Trade it, protect with it, or launch your own." className="font-display mx-auto max-w-4xl text-center text-4xl font-semibold leading-[1.1] md:text-5xl" dim={0.18} />
        <div className="mt-12 grid gap-4 md:grid-cols-3">
          {(
            [
              ["trade", "Trade", "Up or down past any level, on any open market. Cash out whenever you like.", BLUE, "Open markets"],
              ["protect", "Protect", "Hold SOL or JUP? Buy cover that pays if it falls below a level you pick, like a simple put.", GREEN, "Get protection"],
              ["launch", "Launch", "Type “SOL above 60 by Friday”, or pick any date and hour. The bot opens it at the fair chance.", SUN, "Launch a market"],
            ] as const
          ).map(([view, title, body, color, cta], i) => (
            <Reveal key={view} delay={i * 120} className="h-full">
              <button onClick={() => onOpenApp(view)} className="tilt-card flex h-full w-full flex-col rounded-[28px] p-6 text-left" style={{ background: color, color: INK }}>
                <div className="font-display text-3xl font-semibold">{title}</div>
                <p className="mt-3 text-[15px] opacity-80">{body}</p>
                <span className="mt-8 inline-block rounded-full px-4 py-2 text-sm font-medium text-white" style={{ background: INK }}>
                  {cta} →
                </span>
              </button>
            </Reveal>
          ))}
        </div>
      </section>

      {/* Assets marquee */}
      <section data-tone="dark" className="overflow-hidden py-16">
        <div className="marquee-track flex w-max gap-3">
          {[...ASSETS, ...ASSETS].map((a, i) => (
            <div key={`${a.id}-${i}`} className="flex items-center gap-3 rounded-full border border-white/10 bg-[#131c22] py-2 pl-2 pr-5 text-white">
              <AssetBadge assetId={a.id} size={36} />
              <span className="font-display text-lg">{a.name}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Way in */}
      <section data-tone="dark" className="mx-auto max-w-5xl px-5 pb-24 pt-10 text-center">
        <Reveal>
          <div className="relative overflow-hidden rounded-[36px] px-6 py-16 md:py-20" style={{ background: "linear-gradient(135deg, #1b3a73 0%, #131c22 55%, #3a1d2a 100%)" }}>
            <p className="text-sm text-white/70">No sign-up · free test money · settles on Solana</p>
            <h2 className="font-display mt-3 text-4xl font-semibold text-white md:text-6xl">
              Get started. <Mark size={52} bg="#0c1317" /> It takes a minute.
            </h2>
            <button onClick={() => onOpenApp()} className="mt-8 rounded-full bg-white px-8 py-4 text-lg font-medium transition hover:scale-[1.03]" style={{ color: INK }}>
              Open Closeline ↓
            </button>
          </div>
        </Reveal>
      </section>
    </div>
  );
}
