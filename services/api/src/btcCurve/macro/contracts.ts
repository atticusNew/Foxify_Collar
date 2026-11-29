/**
 * The rule table: for each market, which Kalshi series are read, what they settle on, which
 * price stands in for that, which options carry its swing, and which futures contract offsets
 * it. Kept by hand. It is what stops a false gap: two things that look alike and settle on
 * different prices are not the same thing.
 *
 * Read off Kalshi's own rules and series pages on 29 November 2026:
 *
 *   S&P 500, Nasdaq 100   the index value itself at the stated time (10 AM to 4 PM ET), not a
 *                          futures price. CME's futures are the offset and the price out of
 *                          hours; they sit a known financing-less-dividends amount away.
 *   Gold                   the one-minute close of Pyth's 1-ounce gold index at 5 PM ET. Pyth's
 *                          prices need a key we do not hold, so the price here is the active COMEX gold
 *                          future (the centre of Kalshi's own ladder matched it on 29 Nov 2026).
 *   WTI oil                the daily settlement price of the front WTI futures contract, the
 *                          month named in each contract's rule, as ICE publishes it. Read here
 *                          from the same month on NYMEX.
 *
 * Coinbase's index contracts are not here on purpose: they track other indexes (MarketVector's)
 * and are not the S&P 500 or the Nasdaq 100.
 */

import type { AssetId, Tenor } from "./types";

export interface SeriesSpec {
  ticker: string;
  tenor: Tenor;
}

export type ReferenceSpec =
  /** a cash index with quarterly futures on it */
  | { kind: "index"; cash: string; cashName: string; futuresRoot: string; futuresSuffix: string; futuresName: string }
  /** one futures symbol, the same for every ladder */
  | { kind: "future"; symbol: string; name: string }
  /** the futures month each contract's own rule names */
  | { kind: "ruleMonth"; root: string; suffix: string; name: string };

export interface AssetSpec {
  id: AssetId;
  name: string;
  /** one unit of its price, in words */
  unit: string;
  decimals: number;
  series: SeriesSpec[];
  /** what the contracts settle on, in plain words */
  settlesOn: string;
  reference: ReferenceSpec;
  /** how far the price read here can sit from the settlement source for reasons other than its age, as a share of the price */
  basisBand: number;
  /** why that is */
  basisNote: string;
  /**
   * The price read is not the settlement source and cannot be checked against it here. Its
   * ladders are checked against where Kalshi's own prices put the middle of the market, and
   * are not graded when the two sit further apart than the allowance (report.ts).
   */
  standIn?: boolean;
  options: {
    /** the underlying whose options are read */
    symbol: string;
    /** option roots that settle at the 4 PM close, preferred where one date has two roots */
    pmRoots: string[];
    what: string;
  };
  offset: {
    name: string;
    short: string;
    /** dollars one contract gains for one unit of the price */
    dollarsPerUnit: number;
    /** the same in words */
    per: string;
  };
}

export const ASSETS: readonly AssetSpec[] = [
  {
    id: "sp500",
    name: "S&P 500",
    unit: "index point",
    decimals: 2,
    series: [
      { ticker: "KXINXY", tenor: "yearly" },
      { ticker: "KXINX", tenor: "daily" },
      { ticker: "KXINXU", tenor: "hourly" },
    ],
    settlesOn: "The S&P 500 index value at the stated time, as S&P Dow Jones Indices publishes it. Not a futures price.",
    reference: { kind: "index", cash: "^GSPC", cashName: "S&P 500 index", futuresRoot: "ES", futuresSuffix: ".CME", futuresName: "E-mini S&P 500 future" },
    basisBand: 0.0003,
    basisNote: "Out of hours the index is worked back from the futures price by the financing between two futures months.",
    options: { symbol: "SPX", pmRoots: ["SPXW"], what: "S&P 500 index options, the ones that settle at the 4 PM close" },
    offset: { name: "Micro E-mini S&P 500 future (MES)", short: "MES", dollarsPerUnit: 5, per: "$5 an index point" },
  },
  {
    id: "nasdaq100",
    name: "Nasdaq 100",
    unit: "index point",
    decimals: 2,
    series: [
      { ticker: "KXNASDAQ100Y", tenor: "yearly" },
      { ticker: "KXNASDAQ100", tenor: "daily" },
      { ticker: "KXNASDAQ100U", tenor: "hourly" },
    ],
    settlesOn: "The Nasdaq 100 index value at the stated time. Not a futures price.",
    reference: { kind: "index", cash: "^NDX", cashName: "Nasdaq 100 index", futuresRoot: "NQ", futuresSuffix: ".CME", futuresName: "E-mini Nasdaq 100 future" },
    basisBand: 0.0003,
    basisNote: "Out of hours the index is worked back from the futures price by the financing between two futures months.",
    options: { symbol: "NDX", pmRoots: ["NDXP"], what: "Nasdaq 100 index options, the ones that settle at the 4 PM close" },
    offset: { name: "Micro E-mini Nasdaq 100 future (MNQ)", short: "MNQ", dollarsPerUnit: 2, per: "$2 an index point" },
  },
  {
    id: "gold",
    name: "Gold",
    unit: "$1 an ounce",
    decimals: 2,
    series: [
      { ticker: "KXGOLDMON", tenor: "monthly" },
      { ticker: "KXGOLDW", tenor: "weekly" },
      { ticker: "KXGOLDD", tenor: "daily" },
      { ticker: "KXGOLDH", tenor: "hourly" },
    ],
    settlesOn: "The one-minute close of Pyth's 1-ounce gold index at the stated time.",
    // Checked 29 November 2026: Kalshi's weekly ladder was centred on 3,668, the active (February) future, which is
    // what GC=F returned (3,668.5); the December future stood at 3,639.6 and April at 3,698.5. So the index follows
    // the active month, financing included, and nothing is taken out of the future here.
    reference: { kind: "future", symbol: "GC=F", name: "active COMEX gold future" },
    basisBand: 0.001,
    basisNote: "Kalshi settles on Pyth's index, which needs a key this service does not hold. The active COMEX future stands in for it: the index follows that month, and can sit a few dollars away, more when the active month changes. Each ladder is checked against where Kalshi's own prices put the middle.",
    standIn: true,
    options: { symbol: "GLD", pmRoots: [], what: "options on the gold fund GLD, carried over by distance from the money" },
    offset: { name: "Micro gold future (MGC, 10 ounces)", short: "MGC", dollarsPerUnit: 10, per: "$10 for each $1 an ounce" },
  },
  {
    id: "oil",
    name: "WTI oil",
    unit: "$1 a barrel",
    decimals: 2,
    series: [
      { ticker: "KXWTI", tenor: "daily" },
      { ticker: "KXWTIW", tenor: "weekly" },
    ],
    settlesOn: "The daily settlement price of the front WTI futures contract, the month named in each contract's rule, as ICE publishes it.",
    reference: { kind: "ruleMonth", root: "CL", suffix: ".NYM", name: "NYMEX WTI future" },
    basisBand: 0.0005,
    basisNote: "Kalshi names ICE's WTI contract. The same month on NYMEX stands in for it; the two settle within a cent or two of each other.",
    options: { symbol: "USO", pmRoots: [], what: "options on the oil fund USO, carried over by distance from the money" },
    offset: { name: "Micro WTI future (MCL, 100 barrels)", short: "MCL", dollarsPerUnit: 100, per: "$100 for each $1 a barrel" },
  },
];

export function assetSpec(id: AssetId): AssetSpec {
  const a = ASSETS.find((x) => x.id === id);
  if (!a) throw new Error(`no such market: ${id}`);
  return a;
}

/* ---- New York time ---- */

const ET_PARTS = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** The wall clock in New York at an instant. */
export function etParts(ms: number): { y: number; m: number; d: number; hh: number; mm: number; dow: number } {
  const p: Record<string, number> = {};
  for (const part of ET_PARTS.formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = Number(part.value);
  const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return { y: p.year, m: p.month, d: p.day, hh: p.hour, mm: p.minute, dow };
}

/** The instant a New York wall-clock time falls on, daylight saving included. */
export function etToUtcMs(y: number, m: number, d: number, hh: number, mm = 0): number {
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let ms = wall + 5 * 3_600_000;
  for (let i = 0; i < 2; i += 1) {
    const p = etParts(ms);
    ms += wall - Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
  }
  return ms;
}

/* ---- futures months ---- */

const MONTH_CODES = "FGHJKMNQUVXZ";
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function monthCode(month1to12: number): string {
  return MONTH_CODES[month1to12 - 1];
}

/** The third Friday of a month, 9:30 AM New York: when a quarterly index future stops trading. */
export function thirdFridayMs(y: number, m: number): number {
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const day = 1 + ((5 - firstDow + 7) % 7) + 14;
  return etToUtcMs(y, m, day, 9, 30);
}

export interface FuturesMonth {
  symbol: string;
  expiryMs: number;
  /** "Dec 26" */
  label: string;
}

const SHORT_MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The next `count` quarterly index futures still trading at `nowMs`, nearest first. */
export function quarterlyFutures(root: string, suffix: string, nowMs: number, count = 2): FuturesMonth[] {
  const out: FuturesMonth[] = [];
  const start = etParts(nowMs);
  for (let i = 0; out.length < count && i < 24; i += 1) {
    const m0 = start.m - 1 + i;
    const y = start.y + Math.floor(m0 / 12);
    const m = (m0 % 12) + 1;
    if (m % 3 !== 0) continue;
    const expiryMs = thirdFridayMs(y, m);
    if (expiryMs <= nowMs) continue;
    out.push({ symbol: `${root}${monthCode(m)}${String(y % 100).padStart(2, "0")}${suffix}`, expiryMs, label: `${SHORT_MONTH[m - 1]} ${String(y % 100).padStart(2, "0")}` });
  }
  return out;
}

/**
 * The futures month a Kalshi rule names: "...WTI crude oil(January 2027 contract)..." is
 * { month: 1, year: 2027 }. Null when the rule names none.
 */
export function ruleMonth(rule: string): { month: number; year: number } | null {
  const m = /\(\s*([A-Za-z]+)\s+(\d{4})\s+contract\s*\)/.exec(rule);
  if (!m) return null;
  const month = MONTH_NAMES.indexOf(m[1].toLowerCase()) + 1;
  const year = Number(m[2]);
  return month > 0 && year >= 2020 && year < 2100 ? { month, year } : null;
}

export function ruleMonthSymbol(root: string, suffix: string, rule: string): { symbol: string; label: string } | null {
  const rm = ruleMonth(rule);
  if (!rm) return null;
  return { symbol: `${root}${monthCode(rm.month)}${String(rm.year % 100).padStart(2, "0")}${suffix}`, label: `${SHORT_MONTH[rm.month - 1]} ${String(rm.year % 100).padStart(2, "0")}` };
}
