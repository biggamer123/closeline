"use client";

import { useEffect, useState } from "react";
import { BOT_URL } from "@/lib/pricing";

type Row = { wallet: string; profit: number; openValue: number; trades: number; markets: number; days: number; lastActive: string };
type Board = {
  updatedAt: string | null;
  note?: string;
  stats: { players: number; returningPlayers: number; trades: number; volumeUsd: number; markets: number; settledMarkets: number } | null;
  players: Row[];
};

const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

/** Profit per player in test USDC, plus the numbers behind Closeline's traction. */
export function LeaderboardPanel({ me }: { me: string | null }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`${BOT_URL}/leaderboard`)
        .then((r) => r.json())
        .then((b: Board) => !cancelled && setBoard(b))
        .catch((e) => !cancelled && setError(String(e)));
    load();
    const id = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (error) return <p className="mb-10 text-sm text-red-600">Couldn&apos;t load the leaderboard.</p>;
  if (!board) return <p className="mb-10 text-sm text-zinc-500">Loading the leaderboard…</p>;

  const myRank = me ? board.players.findIndex((r) => r.wallet === me) : -1;
  const s = board.stats;

  return (
    <section className="mb-10">
      <h2 className="text-lg font-medium">Leaderboard</h2>
      <p className="mb-4 text-sm text-zinc-500">
        Profit in test USDC since the start: what you took out minus what you put in, plus open tickets at today&apos;s price. Counted from the chain every 5 minutes.
      </p>

      {s && (
        <div className="mb-4 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
          {[
            ["Players", s.players],
            ["Came back another day", s.returningPlayers],
            ["Trades", s.trades],
            ["Volume", `$${s.volumeUsd.toFixed(0)}`],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-lg bg-zinc-100 px-3 py-2 dark:bg-zinc-900">
              <div className="text-xs text-zinc-500">{label}</div>
              <div className="text-lg font-medium">{value}</div>
            </div>
          ))}
        </div>
      )}

      {board.note && <p className="text-sm text-zinc-500">{board.note}</p>}
      {myRank >= 0 && (
        <p className="mb-3 text-sm">
          You&apos;re <span className="font-medium">#{myRank + 1}</span> of {board.players.length}.
        </p>
      )}

      {board.players.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr>
              <th className="py-1 font-normal">#</th>
              <th className="py-1 font-normal">Player</th>
              <th className="py-1 text-right font-normal">Profit</th>
              <th className="py-1 text-right font-normal">Trades</th>
              <th className="py-1 text-right font-normal">Days</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {board.players.slice(0, 25).map((r, i) => (
              <tr key={r.wallet} className={r.wallet === me ? "bg-blue-50 dark:bg-blue-950" : ""}>
                <td className="py-1">{i + 1}</td>
                <td className="py-1 font-mono">
                  {short(r.wallet)}
                  {r.wallet === me && <span className="ml-2 font-sans text-xs text-blue-700 dark:text-blue-300">you</span>}
                </td>
                <td className={`py-1 text-right font-mono ${r.profit >= 0 ? "text-green-700 dark:text-green-400" : "text-red-600"}`}>
                  {r.profit >= 0 ? "+" : "−"}${Math.abs(r.profit).toFixed(2)}
                </td>
                <td className="py-1 text-right">{r.trades}</td>
                <td className="py-1 text-right">{r.days}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {board.updatedAt && <p className="mt-2 text-xs text-zinc-500">Updated {new Date(board.updatedAt).toLocaleTimeString()}</p>}
    </section>
  );
}
