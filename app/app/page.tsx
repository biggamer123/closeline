"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { quoteSwap, minOutput, marketState } from "@closeline/shared/pmamm";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import { fetchTickets, groupRounds, readOnlyClient, formatLeft, type Ticket } from "@/lib/markets";
import { Sparkline } from "./components/Sparkline";
import { LaunchPanel } from "./components/LaunchPanel";
import { ProtectPanel } from "./components/ProtectPanel";
import { LeaderboardPanel } from "./components/LeaderboardPanel";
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
  const [view, setView] = useState<"trade" | "protect" | "launch" | "leaders">("trade");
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

  // New wallets get test USDC from the pm-AMM faucet; Closeline adds a little SOL for fees.
  const [gasAsked, setGasAsked] = useState(false);
  useEffect(() => {
    if (gasAsked || !wallet.publicKey || !wallet.balances || wallet.balances.sol >= 0.005) return;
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

  return (
    <main className="mx-auto max-w-3xl px-5 py-8 text-zinc-900 dark:text-zinc-100">
      <header className="mb-6 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Closeline</h1>
          <p className="text-sm text-zinc-500">Pick a price. See the chance. Never lose more than you pay.</p>
        </div>
        <div className="text-right text-sm">
          <div className="font-mono text-xs text-zinc-500">{wallet.publicKey ? `${wallet.publicKey.toBase58().slice(0, 4)}…${wallet.publicKey.toBase58().slice(-4)}` : "…"}</div>
          <div>
            {wallet.status === "ready" && wallet.balances ? `$${wallet.balances.usdc.toFixed(2)} test USDC · ${wallet.balances.sol.toFixed(3)} SOL` :wallet.status === "funding" ? "Getting test money…" : wallet.status === "error" ? wallet.error : "Loading wallet…"}
          </div>
        </div>
      </header>

      <p className="mb-6 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
        Devnet only, with free test money. A ticket pays $1 if you&apos;re right, so its price is the chance.
      </p>

      <nav className="mb-6 flex gap-1 rounded-lg bg-zinc-100 p-1 text-sm dark:bg-zinc-900">
        {(
          [
            ["trade", "Trade"],
            ["protect", "Protect"],
            ["launch", "Launch a market"],
            ["leaders", "Leaderboard"],
          ] as const
        ).map(([v, label]) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`flex-1 rounded-md px-3 py-1.5 ${view === v ? "bg-white font-medium shadow-sm dark:bg-zinc-800" : "text-zinc-500"}`}
          >
            {label}
          </button>
        ))}
      </nav>

      {loadError && <p className="mb-4 text-sm text-red-600">Couldn&apos;t load markets: {loadError}</p>}
      {!tickets && !loadError && <p className="text-sm text-zinc-500">Loading markets…</p>}
      {view === "trade" && tickets && openRounds.length === 0 && <p className="text-sm text-zinc-500">No open rounds right now. The next one opens soon.</p>}

      {view === "leaders" && <LeaderboardPanel me={wallet.publicKey?.toBase58() ?? null} />}

      {view === "protect" && tickets && <ProtectPanel tickets={tickets} client={wallet.client} reload={async () => { wallet.refresh(); await load(); }} onNotice={setNotice} />}

      {view === "trade" && round && ticket && (
        <section className="mb-10">
          <div className="mb-4 flex flex-wrap gap-2">
            {openRounds.map((r) => (
              <button
                key={r.key}
                onClick={() => setRoundKey(r.key)}
                className={`rounded-full border px-3 py-1 text-sm ${r.key === round.key ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200" : "border-zinc-300 dark:border-zinc-700"}`}
              >
                {r.short} · {r.deadlineLabel.replace(/, \d{1,2}:\d{2} [AP]M ET$/, "")}
              </button>
            ))}
          </div>

          <h2 className="mb-1 text-lg font-medium">
            Will {round.assetName} end {side === "above" ? "at or above" : "below"} {ticket.level}?
          </h2>
          <p className="mb-1 text-sm text-zinc-500">
            Deadline {round.deadlineLabel} · {formatLeft(ticket.secondsLeft)}
          </p>
          <details className="mb-4 text-sm text-zinc-500">
            <summary className="cursor-pointer select-none">How this settles</summary>
            <p className="mt-1">{settlementRule(ticket.assetId, ticket.level, ticket.endTs * 1000, ticket.deadlineLabel).text}</p>
            <p className="mt-1">
              Every result is published with its prices:{" "}
              <a className="underline" href={`${BOT_URL}/receipts`} target="_blank" rel="noreferrer">
                receipts
              </a>
              .
            </p>
          </details>

          <ChanceChart tickets={levels} selected={levelIdx} side={side} onPick={setLevelIdx} />

          <div className="mt-4 flex items-center gap-3">
            <input type="range" min={0} max={levels.length - 1} step={1} value={levelIdx} onChange={(e) => setLevelIdx(Number(e.target.value))} className="flex-1" aria-label="Level" />
            <span className="w-20 text-right font-mono text-sm">{ticket.level}</span>
          </div>

          <div className="mt-4 flex gap-2">
            {(["above", "below"] as Side[]).map((s) => (
              <button key={s} onClick={() => setSide(s)} className={`flex-1 rounded-lg border px-3 py-2 text-sm ${side === s ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200" : "border-zinc-300 dark:border-zinc-700"}`}>
                Ends {s === "above" ? "at or above" : "below"}
              </button>
            ))}
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3 text-center">
            <Stat label="Chance" value={pct(price)} />
            <Stat label="Ticket price" value={cents(price)} />
            <Stat label="Pays if right" value={price > 0 ? `${(1 / price).toFixed(2)}×` : "–"} />
          </div>

          <Sparkline marketPda={ticket.pda.toBase58()} side={side} now={ticket.chanceAbove} />

          <div className="mt-4 flex items-center gap-3">
            <label className="text-sm text-zinc-500" htmlFor="amt">Spend $</label>
            <input id="amt" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} className="w-24 rounded-lg border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700" inputMode="decimal" />
            <button onClick={buy} disabled={busy || !quote || wallet.status !== "ready"} className="ml-auto rounded-lg bg-zinc-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              {busy ? "Working…" : "Buy tickets"}
            </button>
          </div>
          {overCap && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">One trade can be at most ${MAX_TRADE_USD}, so a single trade can&apos;t push a small pool too far.</p>}
          {quote && (
            <p className="mt-2 text-sm text-zinc-500">
              You get about {(quote.out / 1e6).toFixed(2)} tickets ({cents((amountNum * 1e6) / quote.out)} each, 2% fee included). If you&apos;re right they pay ${(quote.out / 1e6).toFixed(2)}. The most you can lose is ${amountNum.toFixed(2)}.
            </p>
          )}
        </section>
      )}

      {notice && (
        <p className={`mb-6 text-sm ${notice.kind === "ok" ? "text-green-700 dark:text-green-400" : "text-red-600"}`}>
          {notice.text}{" "}
          {notice.tx && (
            <a className="underline" href={`https://explorer.solana.com/tx/${notice.tx}?cluster=devnet`} target="_blank" rel="noreferrer">
              View transaction
            </a>
          )}
        </p>
      )}

      {view === "launch" && <LaunchPanel
        onLaunched={async (pda, name, status, launchSide) => {
          setSide(launchSide);
          setView("trade");
          setNotice({ kind: "ok", text: status === "exists" ? `"${name}" already exists, so here it is.` : `Your market is live: "${name}". Buy the first tickets above.` });
          await load();
          setFocusPda(pda);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />}

      <section>
        <h2 className="mb-3 text-lg font-medium">Your tickets</h2>
        {myTickets.length === 0 && <p className="text-sm text-zinc-500">None yet.</p>}
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {myTickets.map(({ t, side: s, qty, raw }) => {
            const won = t.resolved && ((s === "above" && t.winner === "yes") || (s === "below" && t.winner === "no"));
            const value = t.resolved ? (won ? qty : 0) : qty * (s === "above" ? t.chanceAbove : 1 - t.chanceAbove);
            return (
              <li key={`${t.pda.toBase58()}-${s}`} className="flex items-center justify-between py-2 text-sm">
                <span>
                  {qty.toFixed(2)} × {t.short} ends {s === "above" ? "≥" : "<"} {t.level} <span className="text-zinc-500">· {t.deadlineLabel}</span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="font-mono">${value.toFixed(2)}</span>
                  {won && (
                    <button onClick={() => collect(t)} disabled={busy} className="rounded-md bg-green-600 px-2 py-1 text-xs text-white">
                      Collect
                    </button>
                  )}
                  {won && (
                    <a
                      className="rounded-md border border-zinc-300 px-2 py-1 text-xs dark:border-zinc-700"
                      target="_blank"
                      rel="noreferrer"
                      href={`https://x.com/intent/post?text=${encodeURIComponent(
                        `I called ${t.short} ${s === "above" ? "≥" : "<"} ${t.level} on Closeline and it paid $1 a ticket. Pick a price, see the chance, never lose more than you pay: ${typeof window !== "undefined" ? window.location.origin : ""}`,
                      )}`}
                    >
                      Share
                    </a>
                  )}
                  {!t.resolved && t.secondsLeft > 0 && (
                    <button onClick={() => cashOut(t, s, raw)} disabled={busy} className="rounded-md border border-zinc-300 px-2 py-1 text-xs dark:border-zinc-700">
                      Cash out
                    </button>
                  )}
                  {!t.resolved && t.secondsLeft <= 0 && <span className="text-xs text-zinc-500">settling</span>}
                  {t.resolved && !won && <span className="text-xs text-zinc-500">lost</span>}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <footer className="mt-12 border-t border-zinc-200 pt-4 text-xs text-zinc-500 dark:border-zinc-800">
        Unaudited hackathon prototype on Solana devnet, using test money only. Built on the pm-AMM, with prices from Pyth (and Jupiter for pre-IPO tokens).{" "}
        <a className="underline" href={`${BOT_URL}/receipts`} target="_blank" rel="noreferrer">
          Settlement receipts
        </a>
      </footer>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-zinc-100 px-3 py-2 dark:bg-zinc-900">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="text-lg font-medium">{value}</div>
    </div>
  );
}

/** The round's levels as a curve: each dot is a live market's chance. */
function ChanceChart({ tickets, selected, side, onPick }: { tickets: Ticket[]; selected: number; side: Side; onPick: (i: number) => void }) {
  const W = 640, H = 180, L = 40, R = 16, T = 12, B = 28;
  const n = tickets.length;
  const x = (i: number) => L + (n === 1 ? (W - L - R) / 2 : (i / (n - 1)) * (W - L - R));
  const y = (p: number) => T + (1 - p) * (H - T - B);
  const val = (t: Ticket) => (side === "above" ? t.chanceAbove : 1 - t.chanceAbove);
  const d = tickets.map((t, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(val(t)).toFixed(1)}`).join("");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Chance for each live level">
      {[0, 0.5, 1].map((p) => (
        <g key={p}>
          <line x1={L} x2={W - R} y1={y(p)} y2={y(p)} stroke="currentColor" strokeOpacity={0.12} />
          <text x={L - 6} y={y(p) + 4} textAnchor="end" fontSize="11" fill="currentColor" fillOpacity={0.5}>
            {p * 100}%
          </text>
        </g>
      ))}
      <path d={d} fill="none" stroke="#2a78d6" strokeWidth={2} strokeLinejoin="round" />
      {tickets.map((t, i) => (
        <g key={t.pda.toBase58()} onClick={() => onPick(i)} className="cursor-pointer">
          <circle cx={x(i)} cy={y(val(t))} r={i === selected ? 7 : 4.5} fill="#2a78d6" stroke="white" strokeWidth={2} />
          <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="11" fill="currentColor" fillOpacity={i === selected ? 0.9 : 0.5}>
            {t.level}
          </text>
        </g>
      ))}
    </svg>
  );
}
