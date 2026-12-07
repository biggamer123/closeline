// Turns a sentence like "JUP rises 5% in 6 hours" into launch-form settings.
// Plain rules, no AI: the same sentence always gives the same market.

export type Parsed = {
  assetId?: string;
  mode?: "level" | "rise" | "fall";
  level?: number;
  pct?: number;
  /** "above" buys YES on the market; "below" buys NO. */
  side?: "above" | "below";
  hours?: number;
  deadlineKind?: "daily" | "weekly" | "monday";
  missing: string[];
};

const ASSET_WORDS: [string, string[]][] = [
  ["SOL", ["sol", "solana"]],
  ["BTC", ["btc", "bitcoin"]],
  ["JUP", ["jup", "jupiter"]],
  ["XAU", ["gold", "xau"]],
  ["EURUSD", ["eur/usd", "eurusd", "euro"]],
  ["VOO", ["voo", "s&p 500", "s&p500", "s&p", "sp500", "spy"]],
  ["NVDAX", ["nvdax", "nvda", "nvidia"]],
  ["OPENAI", ["openai", "open ai"]],
];

const num = (s: string) => Number(s.replace(/,/g, ""));

const NUMBER_WORDS: Record<string, string> = {
  an: "1", a: "1", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", eighteen: "18", twenty: "20", "twenty-four": "24", "twenty four": "24", "thirty-six": "36", "forty-eight": "48",
};

/** "six hours" → "6 hours", "an hour" → "1 hour", "a day" → "1 day". */
function numberWords(t: string) {
  return t.replace(/\b(twenty[- ]four|thirty-six|forty-eight|an|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eighteen|twenty)\s+(hours?|hrs?|days?)\b/g, (_, w, unit) => `${NUMBER_WORDS[w.replace(" ", " ")] ?? w} ${unit}`);
}

export function parseMarket(text: string): Parsed {
  const t = numberWords(` ${text.toLowerCase()} `);
  const out: Parsed = { missing: [] };

  for (const [id, words] of ASSET_WORDS) {
    if (words.some((w) => new RegExp(`(^|[^a-z])${w.replace(/[&/]/g, (c) => `\\${c}`)}([^a-z]|$)`).test(t))) {
      out.assetId = id;
      break;
    }
  }

  const rise = /(rise|rises|rising|gain|gains|climb|climbs|up|jump|jumps|pump|pumps|grow|grows)\D{0,15}?(\d+(?:\.\d+)?)\s*%/.exec(t) || /\+\s*(\d+(?:\.\d+)?)\s*%/.exec(t);
  const fall = /(fall|falls|falling|drop|drops|down|lose|loses|dump|dumps|crash|crashes|sink|sinks)\D{0,15}?(\d+(?:\.\d+)?)\s*%/.exec(t) || /-\s*(\d+(?:\.\d+)?)\s*%/.exec(t);
  const above = /(above|over|at least|>=|>|higher than|beyond)\s*\$?\s*(\d[\d,]*(?:\.\d+)?)(?!\s*%)/.exec(t);
  const below = /(below|under|<|lower than|beneath)\s*\$?\s*(\d[\d,]*(?:\.\d+)?)(?!\s*%)/.exec(t);

  if (rise) {
    out.mode = "rise";
    out.pct = num(rise.at(-1)!);
    out.side = "above";
  } else if (fall) {
    out.mode = "fall";
    out.pct = num(fall.at(-1)!);
    out.side = "below";
  } else if (above) {
    out.mode = "level";
    out.level = num(above[2]);
    out.side = "above";
  } else if (below) {
    out.mode = "level";
    out.level = num(below[2]);
    out.side = "below";
  }

  const hours = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)\b/.exec(t);
  const days = /(\d+)\s*(d|day|days)\b/.exec(t);
  if (hours) out.hours = Math.max(1, Math.round(num(hours[1])));
  else if (days) out.hours = num(days[1]) * 24;
  else if (/\b(today|tonight|by close|today's close|end of day|eod)\b/.test(t)) out.deadlineKind = "daily";
  else if (/\b(friday|this week|end of week|eow)\b/.test(t)) out.deadlineKind = "weekly";
  else if (/\bmonday\b/.test(t)) out.deadlineKind = "monday";
  else if (/\btomorrow\b/.test(t)) out.hours = 24;

  if (!out.assetId) out.missing.push("an asset (SOL, BTC, JUP, gold, EUR/USD, VOO, NVDAx or OpenAI)");
  if (!out.mode) out.missing.push('a condition ("rises 5%", "falls 3%", "above 60" or "below 50")');
  if (out.hours == null && !out.deadlineKind) out.missing.push('a time ("in 6 hours", "today", "by Friday")');
  return out;
}

export const EXAMPLES = ["JUP rises 5% in 6 hours", "SOL above 60 by Friday", "OpenAI falls 10% by Monday", "BTC below 60000 in 2 days"];
