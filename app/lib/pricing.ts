// Typed access to the shared pricing code (a CommonJS package also used by the bot).
import * as shared from "@closeline/shared";

type Shared = {
  fairChance(a: { price: number; level: number; sigma: number; years: number }): number;
  yearsBetween(fromMs: number, toMs: number): number;
  roundLevel(x: number): number;
  ASSETS: { id: string; name: string; short: string; tier: string; pyth?: unknown; jupiter?: unknown }[];
};

const S = shared as unknown as Shared;

export const fairChance = S.fairChance;
export const yearsBetween = S.yearsBetween;
export const roundLevel = S.roundLevel;
export const ASSETS = S.ASSETS;

/** The bot's public API: receipts, chance history and launch-your-own. */
export const BOT_URL = process.env.NEXT_PUBLIC_BOT_URL || "https://closeline-bot-production.up.railway.app";
