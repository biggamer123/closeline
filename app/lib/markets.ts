// Finds Closeline's markets on devnet (every market opened by the Closeline creator wallet)
// and turns each into something the UI can show.

import { Connection, PublicKey } from "@solana/web3.js";
import { PmAmmClient, type MarketAccount } from "@pm-amm/sdk";
// CommonJS packages shared with the bot.
import * as shared from "@closeline/shared";
import { marketState } from "@closeline/shared/pmamm";
import { DEVNET } from "./burner";

export const CREATOR = new PublicKey("3t6b8hYybVriDKPEDHnhQC3AGbBV8Bcao359j2TS4qBi");

export interface Ticket {
  pda: PublicKey;
  account: MarketAccount;
  name: string;
  assetId: string;
  assetName: string;
  short: string;
  level: number;
  deadlineLabel: string;
  endTs: number;
  /** Chance the price ends at or above the level, from the pool (0..1). */
  chanceAbove: number;
  secondsLeft: number;
  resolved: boolean;
  winner: "yes" | "no" | null;
}

const NAME_RE = /^(.+?) ≥ ([\d.]+) · (.+)$/;

function decodeName(bytes: number[]): string {
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(Uint8Array.from(end === -1 ? bytes : bytes.slice(0, end)));
}

type SharedAsset = { id: string; name: string; short: string };
const ASSETS: SharedAsset[] = (shared as unknown as { ASSETS: SharedAsset[] }).ASSETS;
const BY_SHORT = new Map(ASSETS.map((a) => [a.short, a]));

export function readOnlyClient(connection: Connection) {
  return PmAmmClient.readOnly(connection, DEVNET.programId, DEVNET.usdcMint);
}

/** All Closeline markets, newest deadline last. Test markets are left out. */
export async function fetchTickets(client: PmAmmClient): Promise<Ticket[]> {
  const ns = client.program.account as unknown as {
    market: { all(filters: unknown[]): Promise<{ publicKey: PublicKey; account: MarketAccount }[]> };
  };
  const rows = await ns.market.all([{ memcmp: { offset: 8, bytes: CREATOR.toBase58() } }]);
  const out: Ticket[] = [];
  for (const { publicKey, account } of rows) {
    const name = decodeName(account.name as unknown as number[]);
    const m = NAME_RE.exec(name);
    if (!m || name.startsWith("TEST")) continue;
    const asset = BY_SHORT.get(m[1]);
    if (!asset) continue;
    const s = marketState(account);
    out.push({
      pda: publicKey,
      account,
      name,
      assetId: asset.id,
      assetName: asset.name,
      short: asset.short,
      level: Number(m[2]),
      deadlineLabel: m[3],
      endTs: account.endTs.toNumber(),
      chanceAbove: s.price,
      secondsLeft: s.secondsLeft,
      resolved: s.resolved,
      winner: s.winner as Ticket["winner"],
    });
  }
  return out.sort((a, b) => a.endTs - b.endTs || a.level - b.level);
}

/** Groups tickets into rounds: one asset and one deadline. */
export function groupRounds(tickets: Ticket[]) {
  const map = new Map<string, Ticket[]>();
  for (const t of tickets) {
    const key = `${t.assetId}|${t.deadlineLabel}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(t);
  }
  return [...map.entries()].map(([key, ts]) => ({ key, assetId: ts[0].assetId, assetName: ts[0].assetName, short: ts[0].short, deadlineLabel: ts[0].deadlineLabel, tickets: ts }));
}

export function formatLeft(secs: number) {
  if (secs <= 0) return "trading closed";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`;
}
