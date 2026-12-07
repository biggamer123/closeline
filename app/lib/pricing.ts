// Typed access to the shared pricing code (a CommonJS package also used by the bot).
import * as shared from "@closeline/shared";

export type Asset = {
  id: string;
  name: string;
  short: string;
  tier: string;
  pyth?: { symbol: string };
  pythPro?: { id: number; symbol: string };
  jupiter?: { mint: string };
  kraken?: { pair: string };
  vol?: { history?: { kind: string; pair?: string } };
};

type Shared = {
  fairChance(a: { price: number; level: number; sigma: number; years: number }): number;
  yearsBetween(fromMs: number, toMs: number): number;
  roundLevel(x: number): number;
  nyLabel(ms: number): string;
  nyParts(ms: number): { y: number; m: number; d: number; hh: number; mm: number; weekday: number };
  nyTime(y: number, m: number, d: number, hh?: number, mm?: number): number;
  addDays(date: { y: number; m: number; d: number }, days: number): { y: number; m: number; d: number };
  isFeedOpen(asset: Asset, ms: number): boolean;
  settlementWindow(deadlineMs: number, windowMins: number): { start: number; marketEndMs: number };
  getAsset(id: string): Asset;
  TIERS: Record<string, { windowMins: number; minChance: number; maxChance: number }>;
  MAX_PRICE_AGE_SECS: number;
  ASSETS: Asset[];
};

const S = shared as unknown as Shared;

export const fairChance = S.fairChance;
export const yearsBetween = S.yearsBetween;
export const roundLevel = S.roundLevel;
export const nyLabel = S.nyLabel;
export const nyParts = S.nyParts;
export const nyTime = S.nyTime;
export const addDays = S.addDays;
export const isFeedOpen = S.isFeedOpen;
export const settlementWindow = S.settlementWindow;
export const TIERS = S.TIERS;
export const getAsset = S.getAsset;
export const ASSETS = S.ASSETS;

/** Where an asset's prices come from, in the order the bot tries them. */
export function priceSource(a: Asset) {
  const pyth = a.pyth?.symbol || a.pythPro?.symbol;
  if (!pyth) return `Jupiter's price for the ${a.short} token on Solana`;
  const fallback = a.kraken ? ` (Kraken ${a.kraken.pair} if Pyth has no fresh price)` : "";
  return `Pyth ${pyth}${fallback}`;
}

/** The exact rule a market settles by, in plain words. */
export function settlementRule(assetId: string, level: number, tradingEndsMs: number, deadlineLabel: string) {
  const a = S.getAsset(assetId);
  const windowMins = S.TIERS[a.tier].windowMins;
  // The on-chain end time can be a few seconds off the planned minute (the chain's clock); show the minute.
  tradingEndsMs = Math.round(tradingEndsMs / 60_000) * 60_000;
  const source = priceSource(a);
  const krakenPair = a.vol?.history?.kind === "kraken" ? a.vol.history.pair : a.kraken?.pair;
  const backup = krakenPair ? `Kraken ${krakenPair} 1-minute closes` : null;
  return {
    stops: nyLabel(tradingEndsMs),
    text:
      `Trading stops at ${nyLabel(tradingEndsMs)}. The result is the average of ${source} prices over the next ${windowMins} minutes, ending ${deadlineLabel}. ` +
      `Prices more than ${S.MAX_PRICE_AGE_SECS} seconds old are skipped. At or above ${level}, YES tickets pay $1; otherwise NO tickets do. ` +
      (backup
        ? `If the bot misses the window, it uses ${backup} and says so on the receipt.`
        : "If too few prices come in, the market isn't settled until it's checked by hand."),
  };
}

/** Largest single trade, so one trade can't move a small pool too far. */
export const MAX_TRADE_USD = 100;

/** The bot's public API: receipts, chance history and launch-your-own. */
export const BOT_URL = process.env.NEXT_PUBLIC_BOT_URL || "https://closeline-bot-production.up.railway.app";
