"use client";

// The app's five sections, so every part of the UI names and draws them the same way:
// the tab bar in the header, and the "More you can do" cards on the Markets page.

export type View = "trade" | "protect" | "launch" | "leaders" | "receipts";

type Tab = { v: View; label: string; blurb: string; color: string };

export const TABS: readonly Tab[] = [
  { v: "trade", label: "Markets", blurb: "Buy Yes or No on where a price ends", color: "#4d8dff" },
  { v: "protect", label: "Protect", blurb: "Cover yourself if a price falls", color: "#2fd08a" },
  { v: "launch", label: "Launch", blurb: "Open a market at any price and date", color: "#ffd166" },
  { v: "leaders", label: "Leaderboard", blurb: "See who has made the most", color: "#b18cff" },
  { v: "receipts", label: "Receipts", blurb: "Check how every market settled", color: "#5fd4e8" },
];

export function TabIcon({ v, size = 18 }: { v: View; size?: number }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      {v === "trade" && (
        <>
          <path {...p} d="M3 17l6-6 4 4 8-8" />
          <path {...p} d="M15 7h6v6" />
        </>
      )}
      {v === "protect" && (
        <>
          <path {...p} d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z" />
          <path {...p} d="M8.5 12l2.5 2.5 4.5-5" />
        </>
      )}
      {v === "launch" && (
        <>
          <circle {...p} cx="12" cy="12" r="9" />
          <path {...p} d="M12 8v8M8 12h8" />
        </>
      )}
      {v === "leaders" && (
        <>
          <path {...p} d="M8 4h8v5a4 4 0 0 1-8 0z" />
          <path {...p} d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7" />
        </>
      )}
      {v === "receipts" && (
        <>
          <path {...p} d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
          <path {...p} d="M9 8h6M9 12h6M9 16h3" />
        </>
      )}
    </svg>
  );
}

/** The header's tab bar. `wide` is the one-row desktop version; otherwise a scrollable row under the logo. */
export function TabBar({ view, onPick, wide }: { view: View; onPick: (v: View) => void; wide?: boolean }) {
  return (
    <nav aria-label="Sections" className={wide ? "ml-3 hidden gap-1.5 xl:flex" : "scroll-thin mx-auto flex max-w-6xl gap-2 overflow-x-auto px-5 pb-3.5 xl:hidden"}>
      {TABS.map((t) => {
        const on = view === t.v;
        return (
          <button
            key={t.v}
            onClick={() => onPick(t.v)}
            title={t.blurb}
            aria-current={on ? "page" : undefined}
            className={`flex shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-base font-semibold transition-colors ${
              on ? "border-transparent text-foreground" : "border-line text-foreground/80 hover:border-muted hover:text-foreground"
            }`}
            style={on ? { background: `${t.color}26`, boxShadow: `inset 0 0 0 1px ${t.color}80` } : undefined}
          >
            <span style={{ color: t.color }}>
              <TabIcon v={t.v} size={20} />
            </span>
            {t.label}
          </button>
        );
      })}
    </nav>
  );
}

/** Cards on the Markets page that point to the other four sections, so nobody misses them. */
export function MoreToDo({ onPick }: { onPick: (v: View) => void }) {
  return (
    <section aria-label="More you can do" className="mb-7">
      <h2 className="font-display mb-3 text-xl font-semibold">More you can do</h2>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {TABS.filter((t) => t.v !== "trade").map((t) => (
          <button
            key={t.v}
            onClick={() => {
              onPick(t.v);
              document.getElementById("app")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            className="group flex flex-col items-start gap-3 rounded-3xl border border-line bg-surface p-4 text-left transition-colors hover:border-muted sm:flex-row sm:items-center sm:gap-4 sm:p-5"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl sm:h-14 sm:w-14" style={{ background: `${t.color}22`, color: t.color }}>
              <TabIcon v={t.v} size={26} />
            </span>
            <span className="w-full min-w-0 flex-1">
              <span className="font-display block text-lg font-semibold leading-tight sm:text-xl">{t.label}</span>
              <span className="mt-1 block text-sm leading-snug text-muted">{t.blurb}</span>
            </span>
            <span className="hidden text-xl text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-foreground sm:inline">→</span>
          </button>
        ))}
      </div>
    </section>
  );
}
