// Small UI helpers: asset look, categories, time labels.
import { ASSETS } from "./pricing";

type AssetType = "crypto" | "solana-token" | "index-fund" | "tokenized-stock" | "metal" | "fx" | "pre-ipo";

export const CATEGORIES = ["All", "Crypto", "Stocks", "Metals", "FX", "Pre-IPO"] as const;
export type Category = (typeof CATEGORIES)[number];

const CATEGORY_OF: Record<AssetType, Category> = {
  crypto: "Crypto",
  "solana-token": "Crypto",
  "index-fund": "Stocks",
  "tokenized-stock": "Stocks",
  metal: "Metals",
  fx: "FX",
  "pre-ipo": "Pre-IPO",
};

const TYPE_BY_ID = new Map(ASSETS.map((a) => [a.id, (a as unknown as { type: AssetType }).type]));

export function categoryOf(assetId: string): Category {
  return CATEGORY_OF[TYPE_BY_ID.get(assetId) as AssetType] ?? "Crypto";
}

/** Two- or three-letter badge and colour per asset (our own simple marks, not logos). */
export const BADGE: Record<string, { text: string; bg: string; fg: string }> = {
  SOL: { text: "SOL", bg: "#1d1640", fg: "#b69cff" },
  BTC: { text: "BTC", bg: "#3a2508", fg: "#ffb347" },
  JUP: { text: "JUP", bg: "#0d3330", fg: "#5ee0c8" },
  XAU: { text: "Au", bg: "#3a3108", fg: "#f2cf55" },
  EURUSD: { text: "€$", bg: "#0e2a44", fg: "#7cc0ff" },
  SPY: { text: "SPY", bg: "#102a1c", fg: "#6fdc95" },
  NVDAX: { text: "NV", bg: "#18300d", fg: "#9be35a" },
  OPENAI: { text: "AI", bg: "#262b31", fg: "#e7eef3" },
};

/** "2d 4h", "3h 12m", "4:59" (under an hour, as a ticking clock). */
export function countdown(secs: number) {
  if (secs <= 0) return "closed";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** "Mon 4:00 PM" from "Mon, Dec 7, 4:00 PM ET". */
export function shortDeadline(label: string) {
  const m = /^(\w{3}), \w{3} \d{1,2}, (.+) ET$/.exec(label);
  return m ? `${m[1]} ${m[2]}` : label;
}
