"use client";

import { useEffect, useState } from "react";
import { PublicKey, type Connection } from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import * as verify from "@closeline/shared/verify";
import { BOT_URL } from "@/lib/pricing";
import { AssetBadge } from "./AssetBadge";

type Summary = {
  version?: number;
  marketId: string;
  name: string;
  asset: string;
  level: number;
  average: number;
  result: string;
  sampleCount?: number;
  source?: string;
  usedBackup?: boolean;
  settledOn?: string;
  resolveTx?: string;
  settledAt?: string;
};
type Check = { check: string; ok: boolean; detail: string };
type Held = { marketId: string; name: string; reason: string; deadline: string };

const V = verify as unknown as {
  verifyReceipt(a: { receipt: unknown; tx: unknown; onChain: unknown }): Promise<Check[]>;
};

/** Every settled market, each with a Verify button that checks the result in this browser against Solana. */
export function ReceiptsPanel({ connection, reader }: { connection: Connection; reader: PmAmmClient }) {
  const [list, setList] = useState<Summary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, Check[] | "running" | string>>({});
  const [held, setHeld] = useState<Held[]>([]);

  useEffect(() => {
    // Test markets are hidden unless the address has ?tests (used to check settlement before a real deadline).
    const showTests = new URLSearchParams(window.location.search).has("tests");
    fetch(`${BOT_URL}/receipts`)
      .then((r) => r.json())
      .then((d: Summary[]) => setList(Array.isArray(d) ? d.filter((r) => r.name && (showTests || !r.name.startsWith("TEST"))) : []))
      .catch(() => setList([]));
    fetch(`${BOT_URL}/held`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d: Held[]) => setHeld(Array.isArray(d) ? d.filter((h) => showTests || !h.name.startsWith("TEST")) : []))
      .catch(() => {});
  }, []);

  async function run(r: Summary) {
    setOpen(r.marketId);
    setChecks((c) => ({ ...c, [r.marketId]: "running" }));
    try {
      const receipt = await (await fetch(`${BOT_URL}/receipts/${r.marketId}`)).json();
      const [tx, market] = await Promise.all([
        connection.getParsedTransaction(receipt.resolveTx, { maxSupportedTransactionVersion: 0 }),
        reader.fetchMarket(new PublicKey(receipt.marketPda)),
      ]);
      const onChain = market && { resolved: market.resolved, winningSide: market.winningSide, authority: market.authority.toBase58(), endTs: market.endTs.toNumber() };
      setChecks((c) => ({ ...c, [r.marketId]: [] }));
      const result = await V.verifyReceipt({ receipt, tx, onChain });
      setChecks((c) => ({ ...c, [r.marketId]: result }));
    } catch (e) {
      setChecks((c) => ({ ...c, [r.marketId]: e instanceof Error ? e.message : String(e) }));
    }
  }

  return (
    <section>
      <h2 className="font-display text-2xl font-semibold">Receipts</h2>
      <p className="mb-5 mt-1 text-sm text-muted">
        Every result comes with its prices. Since 6 December each result&apos;s fingerprint is also written onto Solana in the same transaction that settles the market. Press Verify and your browser
        checks it against the chain. Our bot still announces each result (the pm-AMM lets only a market&apos;s creator settle it), so this makes a wrong result provable, not
        impossible.
      </p>
      <p className="mb-5 -mt-2 text-sm text-muted">
        <span className="text-foreground">Rule v3, since 8 December:</span> only prices published inside the window count, and before declaring a winner the bot runs the same gap check
        as Verify. If the feed has a gap longer than 2 minutes, it uses Kraken&apos;s 1-minute history for that window; if that has a gap too, it settles on the next full window after
        the deadline (up to 4 tries); if none is complete, it doesn&apos;t settle and the market is listed here as held.
      </p>
      {held.length > 0 && (
        <div className="mb-5 rounded-2xl border border-amber-400/40 bg-amber-400/10 p-4 text-sm">
          <div className="font-medium text-amber-400">Held: not settled because the price feed had gaps</div>
          <ul className="mt-2 space-y-1">
            {held.map((h) => (
              <li key={h.marketId}>
                {h.name} <span className="text-muted">· {h.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!list && <p className="text-sm text-muted">Loading receipts…</p>}
      {list && list.length === 0 && <p className="text-sm text-muted">No settled markets yet.</p>}
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
        {list?.map((r) => {
          const c = checks[r.marketId];
          const stamped = (r.version ?? 0) >= 2;
          return (
            <div key={r.marketId} className="px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <AssetBadge assetId={r.asset} size={30} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{r.name}</div>
                  <div className="text-xs text-muted">
                    average {Number(r.average).toPrecision(6)} from {r.sampleCount ?? "?"} prices{r.usedBackup ? " (backup source)" : ""}
                    {r.settledOn === "next-window" ? " (next full window: the feed had a gap)" : ""}
                    {stamped ? ` · rule v${r.version}` : ""}
                    {r.settledAt ? ` · settled ${new Date(r.settledAt).toLocaleString()}` : ""}
                  </div>
                </div>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${r.result === "yes" ? "bg-yes/20 text-yes" : "bg-no/20 text-no"}`}>{String(r.result).toUpperCase()}</span>
                {stamped ? (
                  <button onClick={() => run(r)} className="rounded-full border border-line px-3 py-1 text-xs hover:border-muted">
                    {c === "running" ? "Checking…" : "Verify"}
                  </button>
                ) : (
                  <span className="text-xs text-muted">before stamps</span>
                )}
              </div>
              {open === r.marketId && c && c !== "running" && (
                <div className="mt-3 rounded-xl bg-surface-2 p-3 text-sm">
                  {typeof c === "string" ? (
                    <p className="text-no">Couldn&apos;t check: {c}</p>
                  ) : (
                    <>
                      <ul className="space-y-1">
                        {c.map((x) => (
                          <li key={x.check} className="flex gap-2">
                            <span className={x.ok ? "text-up" : "text-no"}>{x.ok ? "✓" : "✗"}</span>
                            <span className="flex-1">{x.check}</span>
                            <span className="hidden text-xs text-muted sm:inline">{x.detail}</span>
                          </li>
                        ))}
                      </ul>
                      <p className={`mt-2 font-medium ${c.every((x) => x.ok) ? "text-up" : "text-no"}`}>
                        {c.every((x) => x.ok) ? "All checks passed." : `${c.filter((x) => !x.ok).length} check(s) failed.`}{" "}
                        {r.resolveTx && (
                          <a className="font-normal text-muted underline" href={`https://explorer.solana.com/tx/${r.resolveTx}?cluster=devnet`} target="_blank" rel="noreferrer">
                            See the settlement transaction
                          </a>
                        )}
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
