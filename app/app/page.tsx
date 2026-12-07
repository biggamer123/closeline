"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { quoteSwap, minOutput, marketState } from "@closeline/shared/pmamm";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import { fetchTickets, groupRounds, readOnlyClient, type Ticket } from "@/lib/markets";
import { AssetBadge } from "./components/AssetBadge";
import { BigChart } from "./components/BigChart";
import { CATEGORIES, categoryOf, countdown, shortDeadline, type Category } from "@/lib/ui";
import { LaunchPanel } from "./components/LaunchPanel";
import { ProtectPanel } from "./components/ProtectPanel";
import { LeaderboardPanel } from "./components/LeaderboardPanel";
import { ReceiptsPanel } from "./components/ReceiptsPanel";
import { ModelVsPool } from "./components/ModelVsPool";
import { Intro } from "./components/Intro";
import { BOT_URL, MAX_TRADE_USD, settlementRule } from "@/lib/pricing";

type Side = "above" | "below";
// HTTP calls go through the app's own /api/rpc (which holds the RPC key); subscriptions use public devnet.
const RPC = typeof window !== "undefined" ? `${window.location.origin}/api/rpc` : undefined;
const WS = "wss://api.devnet.solana.com";
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const cents = (x: number) => `${Math.round(x * 100)}¢`;

export default function TradePage() {
  const wallet = useBurnerWallet({ storageKey: "closeline-burner", rpc: RPC, wsEndpoint: RPC ? WS : undefined });
  const reader = useMemo(() => readOnlyClient(wallet.connection), [wallet.connection]);
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [roundKey, setRoundKey] = useState<string | null>(null);
  const [levelIdx, setLevelIdx] = useState(0);
  const [side, setSide] = useState<Side>("above");
  const [amount, setAmount] = useState("5");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string; tx?: string } | null>(null);
  // Token balances by mint: display amount and raw 6-decimal amount (for selling back).
  const [holdings, setHoldings] = useState<Map<string, { ui: number; raw: number }>>(new Map());
  const [focusPda, setFocusPda] = useState<string | null>(null);
  const [view, setView] = useState<"trade" | "protect" | "launch" | "leaders" | "receipts">("trade");

  // The intro sits above the app. Its buttons scroll down to the app (#app), on the right tab.
  const openApp = useCallback((v?: "trade" | "protect" | "launch" | "leaders" | "receipts") => {
    if (v) setView(v);
    try {
      localStorage.setItem("closeline:introSeen", "1");
    } catch {}
    requestAnimationFrame(() => document.getElementById("app")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);
  // Returning visitors (and links with a query, such as ?tests) start at the app; ?intro shows the intro.
  useEffect(() => {
    try {
      const q = window.location.search;
      if (window.location.hash || q.includes("intro")) return;
      if (localStorage.getItem("closeline:introSeen") === "1" || q.length > 1) document.getElementById("app")?.scrollIntoView({ block: "start" });
    } catch {}
  }, []);
  // First-time hints on the Markets tab, until dismissed.
  const [hintsOff, setHintsOff] = useState(true);
  useEffect(() => {
    try {
      setHintsOff(localStorage.getItem("closeline:hints") === "off");
    } catch {}
  }, []);
  const keepLevel = useRef(false);
  const autoCollected = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      setTickets(await fetchTickets(reader));
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, [reader]);

  const loadHoldings = useCallback(async () => {
    if (!wallet.publicKey) return;
    const map = new Map<string, { ui: number; raw: number }>();
    for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const res = await wallet.connection.getParsedTokenAccountsByOwner(wallet.publicKey, { programId });
      for (const { account } of res.value) {
        const info = account.data.parsed.info;
        const ui = Number(info.tokenAmount.uiAmount || 0);
        const raw = Number(info.tokenAmount.amount || 0);
        if (raw > 0) {
          const prev = map.get(info.mint) || { ui: 0, raw: 0 };
          map.set(info.mint, { ui: prev.ui + ui, raw: prev.raw + raw });
        }
      }
    }
    setHoldings(map);
  }, [wallet.connection, wallet.publicKey]);

  useEffect(() => {
    load();
    const id = setInterval(() => {
      if (!document.hidden) load();
    }, 30_000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    loadHoldings();
  }, [loadHoldings, tickets]);

  // New wallets get test USDC from the pm-AMM faucet; Closeline adds a little SOL for fees, and
  // $20 of test USDC if the faucet couldn't (it has a shared daily cap). This runs after the
  // faucet has been tried, because balances are only set once that attempt finishes.
  const [gasAsked, setGasAsked] = useState(false);
  useEffect(() => {
    if (gasAsked || !wallet.publicKey || !wallet.balances || (wallet.balances.sol >= 0.005 && wallet.balances.usdc >= 1)) return;
    setGasAsked(true);
    fetch("/api/gas", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: wallet.publicKey.toBase58() }) })
      .then((r) => r.json())
      .then(() => wallet.refresh())
      .catch(() => {});
  }, [gasAsked, wallet]);

  const rounds = useMemo(() => groupRounds(tickets ?? []), [tickets]);
  const openRounds = rounds.filter((r) => r.tickets.some((t) => t.secondsLeft > 0 && !t.resolved));
  const round = openRounds.find((r) => r.key === roundKey) ?? openRounds[0] ?? null;
  const levels = round?.tickets ?? [];
  const ticket = levels[Math.min(levelIdx, levels.length - 1)];

  // Jump to a market (e.g. one just launched) once it shows up in the list.
  useEffect(() => {
    if (!focusPda || !tickets) return;
    const t = tickets.find((x) => x.pda.toBase58() === focusPda);
    if (!t) return;
    const r = groupRounds(tickets).find((g) => g.key === `${t.assetId}|${t.deadlineLabel}`);
    if (!r) return;
    keepLevel.current = true;
    setRoundKey(r.key);
    setLevelIdx(r.tickets.findIndex((x) => x.pda.toBase58() === focusPda));
    setFocusPda(null);
  }, [focusPda, tickets]);

  useEffect(() => {
    // Start on the level closest to a coin flip when the round changes.
    if (!round) return;
    if (keepLevel.current) {
      keepLevel.current = false;
      return;
    }
    const i = round.tickets.reduce((best, t, j) => (Math.abs(t.chanceAbove - 0.5) < Math.abs(round.tickets[best].chanceAbove - 0.5) ? j : best), 0);
    setLevelIdx(i);
  }, [round?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const amountNum = Number(amount);
  const overCap = amountNum > MAX_TRADE_USD;
  const quote = useMemo(() => {
    if (!ticket || !(amountNum > 0) || amountNum > MAX_TRADE_USD || ticket.secondsLeft <= 0) return null;
    try {
      return quoteSwap(ticket.account, side === "above" ? "usdcToYes" : "usdcToNo", Math.floor(amountNum * 1e6));
    } catch {
      return null;
    }
  }, [ticket, side, amountNum]);

  async function buy() {
    if (!wallet.client || !ticket || !quote) return;
    setBusy(true);
    setNotice(null);
    try {
      const dir = side === "above" ? "usdcToYes" : "usdcToNo";
      const fresh = (await reader.fetchMarket(ticket.pda))!;
      const q = quoteSwap(fresh, dir, Math.floor(amountNum * 1e6));
      const before = side === "above" ? marketState(fresh).price : 1 - marketState(fresh).price;
      const tx = await wallet.client.send.swap(ticket.pda, dir, Math.floor(amountNum * 1e6), minOutput(q, 100));
      const afterAcc = await reader.fetchMarket(ticket.pda);
      const after = afterAcc ? (side === "above" ? marketState(afterAcc).price : 1 - marketState(afterAcc).price) : before;
      setNotice({ kind: "ok", text: `Bought ${(q.out / 1e6).toFixed(2)} tickets. Your trade moved the chance from ${pct(before)} to ${pct(after)}.`, tx });
      wallet.refresh();
      await load();
    } catch (e) {
      setNotice({ kind: "err", text: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    } finally {
      setBusy(false);
    }
  }

  /** Sell tickets back to the pool at today's price. */
  async function cashOut(t: Ticket, s: Side, raw: number) {
    if (!wallet.client) return;
    setBusy(true);
    setNotice(null);
    try {
      const dir = s === "above" ? "yesToUsdc" : "noToUsdc";
      const fresh = (await reader.fetchMarket(t.pda))!;
      const q = quoteSwap(fresh, dir, raw);
      const tx = await wallet.client.send.swap(t.pda, dir, raw, minOutput(q, 100));
      setNotice({ kind: "ok", text: `Cashed out ${(raw / 1e6).toFixed(2)} tickets for $${(q.out / 1e6).toFixed(2)}.`, tx });
      wallet.refresh();
      await load();
    } catch (e) {
      setNotice({ kind: "err", text: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function collect(t: Ticket, auto = false) {
    if (!wallet.client) return;
    setBusy(true);
    try {
      const tx = await wallet.client.send.claimWinnings(t.pda);
      setNotice({ kind: "ok", text: `${auto ? "Winnings collected automatically" : "Collected winnings"} from ${t.short} ≥ ${t.level}.`, tx });
      wallet.refresh();
      await loadHoldings();
    } catch (e) {
      setNotice({ kind: "err", text: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const myTickets = (tickets ?? []).flatMap((t) => {
    const yes = holdings.get(t.account.yesMint.toBase58());
    const no = holdings.get(t.account.noMint.toBase58());
    const rows: { t: Ticket; side: Side; qty: number; raw: number }[] = [];
    if (yes && yes.ui > 0.0001) rows.push({ t, side: "above", qty: yes.ui, raw: yes.raw });
    if (no && no.ui > 0.0001) rows.push({ t, side: "below", qty: no.ui, raw: no.raw });
    return rows;
  });

  // Winnings are collected automatically: no click needed once a market settles your way.
  useEffect(() => {
    if (busy || !wallet.client) return;
    const due = myTickets.find(
      ({ t, side: s }) => t.resolved && ((s === "above" && t.winner === "yes") || (s === "below" && t.winner === "no")) && !autoCollected.current.has(t.pda.toBase58()),
    );
    if (!due) return;
    autoCollected.current.add(due.t.pda.toBase58());
    collect(due.t, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const price = ticket ? (side === "above" ? ticket.chanceAbove : 1 - ticket.chanceAbove) : 0;

  // ---- Redesign: categories, live clock, activity for Trending ----
  const [category, setCategory] = useState<Category>("All");
  // The clock starts empty: it is filled in the browser (pages are prerendered without one).
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const [activity, setActivity] = useState<Record<string, { trades: number; volumeUsd: number }>>({});
  useEffect(() => {
    const get = () =>
      fetch(`${BOT_URL}/leaderboard`)
        .then((r) => r.json())
        .then((b) => setActivity(b.markets || {}))
        .catch(() => {});
    get();
    const id = setInterval(get, 60_000);
    return () => clearInterval(id);
  }, []);
  const secsLeft = (t: Ticket) => (now ? t.endTs - now / 1000 : t.secondsLeft);
  const inCategory = (assetId: string) => category === "All" || categoryOf(assetId) === category;
  const live = (tickets ?? []).filter((t) => !t.resolved && secsLeft(t) > 0 && inCategory(t.assetId));
  const trending = [...live]
    .sort((a, b) => (activity[b.pda.toBase58()]?.trades ?? 0) - (activity[a.pda.toBase58()]?.trades ?? 0) || Math.abs(a.chanceAbove - 0.5) - Math.abs(b.chanceAbove - 0.5))
    .slice(0, 7);
  const closingSoon = openRounds
    .filter((r) => inCategory(r.assetId))
    .map((r) => ({ r, atm: r.tickets.filter((t) => !t.resolved && secsLeft(t) > 0).reduce<Ticket | null>((best, t) => (!best || Math.abs(t.chanceAbove - 0.5) < Math.abs(best.chanceAbove - 0.5) ? t : best), null) }))
    .filter((x) => x.atm)
    .sort((a, b) => a.atm!.endTs - b.atm!.endTs)
    .slice(0, 6);
  useEffect(() => {
    // Keep the featured market inside the chosen category.
    if (round && !inCategory(round.assetId)) {
      const first = openRounds.find((r) => inCategory(r.assetId));
      if (first) setRoundKey(first.key);
    }
  }, [category]); // eslint-disable-line react-hooks/exhaustive-deps

  // Start on the top Trending market (once), instead of whatever round happens to come first.
  const autoFeatured = useRef(false);
  useEffect(() => {
    if (autoFeatured.current || !trending.length) return;
    autoFeatured.current = true;
    setFocusPda(trending[0].pda.toBase58());
  }, [trending.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (t: Ticket, s?: Side) => {
    setFocusPda(t.pda.toBase58());
    if (s) setSide(s);
    setView("trade");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const featuredActivity = ticket ? activity[ticket.pda.toBase58()] : undefined;

  return (
    <div className="min-h-screen">
      <Intro onOpenApp={openApp} />
      <header id="app" className="sticky top-0 z-10 border-b border-line bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-5 py-3">
          <button onClick={() => setView("trade")} className="flex items-center gap-2" aria-label="Closeline home">
            <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
              <rect width="28" height="28" rx="8" fill="#1a252d" />
              <path d="M5 18 L11 12 L15 15 L23 7" fill="none" stroke="#4d8dff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              <line x1="5" y1="21.5" x2="23" y2="21.5" stroke="#ff5c63" strokeWidth="2" strokeLinecap="round" strokeDasharray="2 3" />
            </svg>
            <span className="font-display text-xl font-semibold">closeline</span>
          </button>
          <nav className="ml-2 hidden gap-1 md:flex">
            {(
              [
                ["trade", "Markets"],
                ["protect", "Protect"],
                ["launch", "Launch"],
                ["leaders", "Leaderboard"],
                ["receipts", "Receipts"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`rounded-full px-4 py-1.5 text-sm ${view === v ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
              >
                {label}
              </button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <span className="rounded-full border border-line px-3 py-1.5 text-sm">
              {wallet.status === "ready" && wallet.balances ? (
                <>
                  <span className="font-display font-semibold">${wallet.balances.usdc.toFixed(2)}</span> <span className="text-muted">test USDC</span>
                </>
              ) : wallet.status === "funding" ? (
                "Getting test money…"
              ) : wallet.status === "error" ? (
                wallet.error
              ) : (
                "Loading wallet…"
              )}
            </span>
            <span className="hidden rounded-full bg-surface-2 px-3 py-1.5 font-mono text-xs text-muted sm:inline">
              {wallet.publicKey ? `${wallet.publicKey.toBase58().slice(0, 4)}…${wallet.publicKey.toBase58().slice(-4)}` : "…"}
            </span>
          </div>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-5 pb-2 md:hidden">
          {(
            [
              ["trade", "Markets"],
              ["protect", "Protect"],
              ["launch", "Launch"],
              ["leaders", "Leaderboard"],
              ["receipts", "Receipts"],
            ] as const
          ).map(([v, label]) => (
            <button key={v} onClick={() => setView(v)} className={`rounded-full px-3 py-1 text-sm ${view === v ? "bg-surface-2" : "text-muted"}`}>
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-6">
        {notice && (
          <div className={`mb-5 rounded-xl border px-4 py-3 text-sm ${notice.kind === "ok" ? "border-up/40 bg-up/10 text-up" : "border-no/40 bg-no/10 text-no"}`}>
            {notice.text}{" "}
            {notice.tx && (
              <a className="underline" href={`https://explorer.solana.com/tx/${notice.tx}?cluster=devnet`} target="_blank" rel="noreferrer">
                View transaction
              </a>
            )}
          </div>
        )}

        {view === "trade" && !hintsOff && (
          <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border border-line bg-surface p-4 text-sm">
            <span className="font-display text-base font-semibold">New here?</span>
            {[
              "Pick a market and a price level",
              "Tap Yes or No: the price is the chance",
              "Spend some test USDC (it's free)",
              "Right at the deadline? Each ticket pays $1",
            ].map((t, i) => (
              <span key={t} className="flex items-center gap-2 text-muted">
                <span className="font-display flex h-6 w-6 items-center justify-center rounded-full bg-yes text-xs font-semibold text-white">{i + 1}</span>
                {t}
              </span>
            ))}
            <button
              onClick={() => {
                setHintsOff(true);
                try {
                  localStorage.setItem("closeline:hints", "off");
                } catch {}
              }}
              className="ml-auto rounded-full border border-line px-3 py-1 text-xs text-muted hover:text-foreground"
            >
              Got it
            </button>
          </div>
        )}

        {view === "trade" && (
          <>
            <div className="mb-5 flex gap-1 overflow-x-auto">
              {CATEGORIES.map((c) => (
                <button
                  key={c}
                  onClick={() => setCategory(c)}
                  className={`font-display rounded-full px-4 py-1.5 text-[15px] ${category === c ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
                >
                  {c}
                </button>
              ))}
            </div>

            {loadError && <p className="mb-4 text-sm text-no">Couldn&apos;t load markets: {loadError}</p>}
            {!tickets && !loadError && <p className="text-sm text-muted">Loading markets…</p>}
            {tickets && live.length === 0 && <p className="text-sm text-muted">No open markets in this category right now.</p>}

            {round && ticket && inCategory(round.assetId) && (
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
                {/* Featured market (min-w-0 keeps the level chips from widening the page on phones) */}
                <section className="min-w-0 rounded-3xl border border-line bg-surface p-5 sm:p-6">
                  <div className="mb-4 flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <AssetBadge assetId={round.assetId} size={44} />
                      <div>
                        <h1 className="font-display text-2xl font-semibold leading-tight sm:text-[28px]">
                          {round.assetName} {side === "above" ? "at or above" : "below"} {ticket.level}?
                        </h1>
                        <p className="text-sm text-muted">
                          {categoryOf(round.assetId)} · ends {round.deadlineLabel}
                        </p>
                      </div>
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5 text-sm text-up">
                      <span className="h-2 w-2 rounded-full bg-up" />
                      {countdown(secsLeft(ticket))}
                    </span>
                  </div>

                  <div className="scroll-thin mb-5 flex gap-2 overflow-x-auto pb-1">
                    {levels.map((t, i) => (
                      <button
                        key={t.pda.toBase58()}
                        onClick={() => setLevelIdx(i)}
                        className={`shrink-0 rounded-xl border px-3 py-1.5 text-left ${i === levelIdx ? "border-yes bg-yes/10" : "border-line hover:border-muted"}`}
                      >
                        <div className="font-mono text-sm">{t.level}</div>
                        <div className="text-[11px] text-muted">{(t.chanceAbove * 100).toFixed(0)}% above</div>
                      </button>
                    ))}
                  </div>

                  <div className="grid gap-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
                    <div>
                      {(
                        [
                          ["above", `At or above ${ticket.level}`, "Yes", ticket.chanceAbove, "yes"],
                          ["below", `Below ${ticket.level}`, "No", 1 - ticket.chanceAbove, "no"],
                        ] as const
                      ).map(([s, label, tag, p, color]) => (
                        <div key={s} className="flex items-center justify-between border-b border-line py-3 last:border-b-0">
                          <div>
                            <div className="font-display text-lg">{label}</div>
                            <div className="text-xs text-muted">
                              {tag} pays $1 · {(p * 100).toFixed(1)}% chance
                            </div>
                          </div>
                          <button
                            onClick={() => setSide(s)}
                            className={`font-display min-w-[84px] rounded-full border-2 px-4 py-2 text-lg font-semibold ${
                              color === "yes"
                                ? side === s
                                  ? "border-yes bg-yes text-white"
                                  : "border-yes text-yes hover:bg-yes/10"
                                : side === s
                                  ? "border-no bg-no text-white"
                                  : "border-no text-no hover:bg-no/10"
                            }`}
                          >
                            {cents(p)}
                          </button>
                        </div>
                      ))}

                      {!ticket.resolved && ticket.secondsLeft > 0 && (
                        <ModelVsPool assetId={ticket.assetId} level={ticket.level} endTs={ticket.endTs} poolChance={ticket.chanceAbove} />
                      )}

                      <div className="mt-4 rounded-2xl bg-surface-2 p-4">
                        <div className="mb-2 flex items-center gap-2">
                          <span className="text-sm text-muted">Spend</span>
                          <div className="flex items-center rounded-lg border border-line bg-background px-2">
                            <span className="text-muted">$</span>
                            <input
                              value={amount}
                              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
                              className="w-20 bg-transparent px-1 py-1.5 font-mono outline-none"
                              inputMode="decimal"
                              aria-label="Amount in dollars"
                            />
                          </div>
                          {[5, 10, 25].map((v) => (
                            <button key={v} onClick={() => setAmount(String(v))} className="rounded-md border border-line px-2 py-1 text-xs text-muted hover:text-foreground">
                              ${v}
                            </button>
                          ))}
                        </div>
                        <button
                          onClick={buy}
                          disabled={busy || !quote || wallet.status !== "ready"}
                          className={`font-display w-full rounded-xl py-3 text-base font-semibold text-white disabled:opacity-40 ${side === "above" ? "bg-yes" : "bg-no"}`}
                        >
                          {busy ? "Working…" : `Buy ${side === "above" ? "Yes" : "No"} at ${cents(price)}`}
                        </button>
                        {overCap && <p className="mt-2 text-xs text-amber-400">One trade can be at most ${MAX_TRADE_USD}, so a single trade can&apos;t push a small pool too far.</p>}
                        {quote && (
                          <p className="mt-2 text-xs text-muted">
                            About {(quote.out / 1e6).toFixed(2)} tickets at {cents((amountNum * 1e6) / quote.out)} each (2% fee included). Pays ${(quote.out / 1e6).toFixed(2)} if right. Most you can lose: $
                            {amountNum.toFixed(2)}.
                          </p>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="mb-2 flex gap-4 text-sm">
                        <span className="flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-yes" />
                          Yes {(ticket.chanceAbove * 100).toFixed(1)}%
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-no" />
                          No {((1 - ticket.chanceAbove) * 100).toFixed(1)}%
                        </span>
                      </div>
                      <BigChart marketPda={ticket.pda.toBase58()} chanceNow={ticket.chanceAbove} />
                      <div className="mt-3 flex gap-5 text-sm text-muted">
                        <span>{featuredActivity ? `${featuredActivity.trades} trades` : "No trades yet"}</span>
                        {featuredActivity && featuredActivity.volumeUsd > 0 && <span>${featuredActivity.volumeUsd.toFixed(0)} volume</span>}
                      </div>
                    </div>
                  </div>

                  <details className="mt-5 border-t border-line pt-4 text-sm text-muted">
                    <summary className="cursor-pointer select-none text-foreground">Rules and settlement</summary>
                    <p className="mt-2">{settlementRule(ticket.assetId, ticket.level, ticket.endTs * 1000, ticket.deadlineLabel).text}</p>
                    <p className="mt-1">
                      Every result is published with its prices:{" "}
                      <a className="underline" href={`${BOT_URL}/receipts`} target="_blank" rel="noreferrer">
                        receipts
                      </a>
                      .
                    </p>
                  </details>
                </section>

                {/* Trending */}
                <aside className="rounded-3xl border border-line bg-surface p-3">
                  <h2 className="font-display px-3 pb-2 pt-2 text-lg font-semibold">Trending</h2>
                  <ol>
                    {trending.map((t, i) => {
                      const a = activity[t.pda.toBase58()];
                      const selected = t.pda.equals(ticket.pda);
                      return (
                        <li key={t.pda.toBase58()}>
                          <button onClick={() => pick(t)} className={`flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left ${selected ? "bg-surface-2" : "hover:bg-surface-2/60"}`}>
                            <span className="w-4 text-sm text-muted">{i + 1}</span>
                            <AssetBadge assetId={t.assetId} size={30} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">
                                {t.short} ≥ {t.level}
                              </span>
                              <span className="block truncate text-xs text-muted">
                                {shortDeadline(t.deadlineLabel)} · {a ? `${a.trades} trades` : "new"}
                              </span>
                            </span>
                            <span className="font-display text-xl font-semibold">{Math.round(t.chanceAbove * 100)}%</span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </aside>
              </div>
            )}

            {closingSoon.length > 0 && (
              <section className="mt-10">
                <h2 className="font-display mb-4 text-2xl font-semibold">Closing soon</h2>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {closingSoon.map(({ r, atm }) => (
                    <div key={r.key} className="rounded-3xl border border-line bg-surface p-5">
                      <div className="mb-4 flex items-center gap-3">
                        <AssetBadge assetId={r.assetId} />
                        <div className="min-w-0 flex-1">
                          <div className="font-display truncate text-lg font-semibold">{r.short}</div>
                          <div className="text-xs text-muted">ends {shortDeadline(r.deadlineLabel)}</div>
                        </div>
                        <span className="text-sm text-up">{countdown(secsLeft(atm!))}</span>
                      </div>
                      <div className="mb-3 text-sm text-muted">
                        Ends at or above <span className="font-mono text-foreground">{atm!.level}</span>?
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => pick(atm!, "above")} className="rounded-xl bg-yes/15 py-2.5 text-yes hover:bg-yes/25">
                          <span className="font-display font-semibold">Yes {cents(atm!.chanceAbove)}</span>
                        </button>
                        <button onClick={() => pick(atm!, "below")} className="rounded-xl bg-no/15 py-2.5 text-no hover:bg-no/25">
                          <span className="font-display font-semibold">No {cents(1 - atm!.chanceAbove)}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {view === "receipts" && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <ReceiptsPanel connection={wallet.connection} reader={reader} />
          </div>
        )}

        {view === "leaders" && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <LeaderboardPanel me={wallet.publicKey?.toBase58() ?? null} />
          </div>
        )}

        {view === "protect" && tickets && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <ProtectPanel
              tickets={tickets}
              client={wallet.client}
              reload={async () => {
                wallet.refresh();
                await load();
              }}
              onNotice={setNotice}
            />
          </div>
        )}

        {view === "launch" && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <LaunchPanel
              onLaunched={async (pda, name, status, launchSide) => {
                setSide(launchSide);
                setView("trade");
                setNotice({ kind: "ok", text: status === "exists" ? `"${name}" already exists, so here it is.` : `Your market is live: "${name}". Buy the first tickets.` });
                await load();
                setFocusPda(pda);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            />
          </div>
        )}

        <section className="mt-10">
          <h2 className="font-display mb-4 text-2xl font-semibold">Your tickets</h2>
          {myTickets.length === 0 && <p className="text-sm text-muted">None yet. Pick a market above and buy your first tickets.</p>}
          <div className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-surface">
            {myTickets.map(({ t, side: s, qty, raw }) => {
              const won = t.resolved && ((s === "above" && t.winner === "yes") || (s === "below" && t.winner === "no"));
              const value = t.resolved ? (won ? qty : 0) : qty * (s === "above" ? t.chanceAbove : 1 - t.chanceAbove);
              return (
                <div key={`${t.pda.toBase58()}-${s}`} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <AssetBadge assetId={t.assetId} size={30} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {qty.toFixed(2)} × {t.short} {s === "above" ? "≥" : "<"} {t.level}
                    </div>
                    <div className="text-xs text-muted">{t.deadlineLabel}</div>
                  </div>
                  <span className="font-display text-lg font-semibold">${value.toFixed(2)}</span>
                  {won && (
                    <button onClick={() => collect(t)} disabled={busy} className="rounded-full bg-up px-3 py-1 text-xs font-medium text-black">
                      Collect
                    </button>
                  )}
                  {won && (
                    <a
                      className="rounded-full border border-line px-3 py-1 text-xs"
                      target="_blank"
                      rel="noreferrer"
                      href={`https://x.com/intent/post?text=${encodeURIComponent(
                        `I called ${t.short} ${s === "above" ? "≥" : "<"} ${t.level} on Closeline and it paid $1 a ticket. Pick a price, see the chance, never lose more than you pay: ${typeof window !== "undefined" ? window.location.origin : ""}`,
                      )}`}
                    >
                      Share
                    </a>
                  )}
                  {!t.resolved && secsLeft(t) > 0 && (
                    <button onClick={() => cashOut(t, s, raw)} disabled={busy} className="rounded-full border border-line px-3 py-1 text-xs hover:border-muted">
                      Cash out
                    </button>
                  )}
                  {!t.resolved && secsLeft(t) <= 0 && <span className="text-xs text-muted">settling</span>}
                  {t.resolved && !won && <span className="text-xs text-muted">lost</span>}
                </div>
              );
            })}
          </div>
        </section>

        <footer className="mt-12 border-t border-line pt-4 text-xs text-muted">
          Unaudited hackathon prototype on Solana devnet, using test money only. Built on the pm-AMM, with prices from Pyth (Kraken as a backup for BTC and EUR/USD, Jupiter for tokenized NVDAx and OpenAI).{" "}
          <a className="underline" href={`${BOT_URL}/receipts`} target="_blank" rel="noreferrer">
            Settlement receipts
          </a>{" "}
          ·{" "}
          <button className="underline" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
            What is Closeline? See the intro
          </button>
        </footer>
      </main>
    </div>
  );
}
