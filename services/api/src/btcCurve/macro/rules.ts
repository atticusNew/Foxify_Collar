/**
 * The rule sheet: what stops an order, contract by contract.
 *
 * Two kinds of rule stand on it.
 *
 *   OURS      when a fair price stops being one. These are fixed and the same for every
 *             contract: a table past its time, a future outside the table, a ladder that is
 *             not graded, an answer that is not 200. They are the feed's own terms, said once.
 *   THEIRS    a partner's own stop numbers ("kill numbers"): how far a price may jump in how
 *             short a time, how many of its resting prices may be taken, and what is pulled
 *             when either happens. This service does not know them and does not guess them.
 *             Until they are given, every one is blank, on the page and in the feed.
 *
 * The partner's numbers are a setting (MACRO_KILL_RULES), one JSON object:
 *
 *   { "default":      { "jump": "10 cents", "within": "250 us", "levels": "2 of 3", "pulls": "both" },
 *     "sp500":        { "within": "100 us" },
 *     "sp500.hourly": { "jump": "8 cents" },
 *     "KXINX15M":     { "pulls": "order", "note": "no resting orders in the last five minutes" } }
 *
 * A key is "default", a market (sp500), a market and a kind of ladder (sp500.hourly), or one
 * Kalshi series (KXINX15M). Each number is taken from the narrowest key that gives it, so a
 * series can change one number and keep the rest. A number that cannot be read is left blank
 * and named in `problems`: a stop rule is never filled in with something that was not written.
 *
 * Nothing here acts on a rule. This service places no order and pulls none; the numbers are
 * carried to the platform that does, and shown on a page a person can check them on.
 */

import { ASSETS } from "./contracts";
import type { AssetId, Tenor } from "./types";

export type KillTimeUnit = "ns" | "us" | "ms" | "s";
/** cents are of the Kalshi contract's price; ticks are of the future the table is laid out against */
export type KillJumpUnit = "cents" | "ticks";
export type KillPulls = "order" | "offset" | "both";

export interface KillNumbers {
  /** the price moves this far... */
  jump: { value: number; unit: KillJumpUnit } | null;
  /** ...inside this long */
  within: { value: number; unit: KillTimeUnit } | null;
  /** with orders resting at `resting` prices, the rest are pulled once `taken` of them have been filled */
  levels: { resting: number; taken: number } | null;
  /** what is pulled: the resting order, the offsetting future, or both */
  pulls: KillPulls | null;
  note: string | null;
}

export const NO_KILL_NUMBERS: KillNumbers = { jump: null, within: null, levels: null, pulls: null, note: null };
export const KILL_FIELDS = ["jump", "within", "levels", "pulls", "note"] as const;
type KillField = (typeof KILL_FIELDS)[number];
export const KILL_NOTE_MAX = 200;

/** What stops a fair price being one, whatever the contract. The feed's own terms, in the order an engine meets them. */
export const STANDING_RULES: readonly string[] = [
  "Past table.validUntil there is no fair price. Ask again before acting.",
  "With your futures price outside the table (under table.from, or over the last entry) there is no fair price. Ask again.",
  "Where either of the two entries your futures price sits between is null, there is no fair price at that price.",
  "A contract that is not graded is not on the sheet. One that drops off the sheet has not become a trade to close: it is no longer ranked.",
  "On any answer other than 200, and past goodUntil, nothing here is current.",
  "No table is given within five minutes of a contract settling.",
];

const JUMP = /^(\d+(?:\.\d+)?)\s*(cents?|ticks?)$/i;
const WITHIN = /^(\d+(?:\.\d+)?)\s*(ns|us|µs|μs|ms|s)$/i;
const LEVELS = /^(\d+)\s*of\s*(\d+)$/i;
const PULLS: Record<string, KillPulls> = { order: "order", orders: "order", offset: "offset", hedge: "offset", future: "offset", both: "both" };

type Read = { ok: KillNumbers[KillField] } | { why: string };

/** One number as written, read, or why it could not be. */
function readField(field: KillField, raw: unknown): Read {
  if (typeof raw !== "string" || !raw.trim()) return { why: "not a line of text" };
  const v = raw.trim();
  if (field === "jump") {
    const m = JUMP.exec(v);
    if (!m || !(Number(m[1]) > 0)) return { why: 'write it as "10 cents" (of the Kalshi price) or "4 ticks" (of the future)' };
    return { ok: { value: Number(m[1]), unit: m[2].toLowerCase().startsWith("c") ? "cents" : "ticks" } };
  }
  if (field === "within") {
    const m = WITHIN.exec(v);
    if (!m || !(Number(m[1]) > 0)) return { why: 'write it as "250 us", with ns, us, ms or s' };
    const unit = m[2].toLowerCase();
    return { ok: { value: Number(m[1]), unit: unit === "ns" || unit === "ms" || unit === "s" ? unit : "us" } };
  }
  if (field === "levels") {
    const m = LEVELS.exec(v);
    const taken = Number(m?.[1]);
    const resting = Number(m?.[2]);
    if (!m || !(taken >= 1 && resting >= 2 && taken < resting && resting <= 50)) return { why: 'write it as "2 of 3": how many of the resting prices are taken before the rest are pulled' };
    return { ok: { resting, taken } };
  }
  if (field === "pulls") {
    const pulls = PULLS[v.toLowerCase()];
    return pulls ? { ok: pulls } : { why: 'one of "order", "offset" or "both"' };
  }
  return v.length <= KILL_NOTE_MAX ? { ok: v } : { why: `longer than ${KILL_NOTE_MAX} characters` };
}

const MARKETS = new Set<string>(ASSETS.map((a) => a.id));
const SERIES = new Set<string>(ASSETS.flatMap((a) => a.series.map((s) => s.ticker)));
const MARKET_TENORS = new Set<string>(ASSETS.flatMap((a) => a.series.map((s) => `${a.id}.${s.tenor}`)));

/** The partner's stop numbers as they were set, and the ones each contract gets. */
export class KillBook {
  private readonly byKey = new Map<string, Partial<KillNumbers>>();
  /** what in the setting could not be read, without the value that was written */
  readonly problems: string[] = [];

  constructor(raw?: string) {
    const text = (raw ?? "").trim();
    if (!text) return;
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      this.problems.push("the setting is not JSON: every stop number is blank");
      return;
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      this.problems.push("the setting is not a JSON object: every stop number is blank");
      return;
    }
    for (const [key, value] of Object.entries(doc as Record<string, unknown>)) {
      if (key !== "default" && !MARKETS.has(key) && !MARKET_TENORS.has(key) && !SERIES.has(key)) {
        this.problems.push(`"${key.slice(0, 40)}" is not default, a market, a market and a kind of ladder, or a series read here: left out`);
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        this.problems.push(`"${key}" is not an object: left out`);
        continue;
      }
      const held: Partial<KillNumbers> = {};
      for (const [field, written] of Object.entries(value as Record<string, unknown>)) {
        if (!(KILL_FIELDS as readonly string[]).includes(field)) {
          this.problems.push(`"${key}": "${field.slice(0, 40)}" is not one of ${KILL_FIELDS.join(", ")}: left out`);
          continue;
        }
        const got = readField(field as KillField, written);
        if ("why" in got) this.problems.push(`"${key}".${field}: ${got.why}. Left blank`);
        else (held as Record<string, unknown>)[field] = got.ok;
      }
      if (Object.keys(held).length) this.byKey.set(key, held);
    }
  }

  /** how many keys of the setting carry at least one number */
  get keys(): number {
    return this.byKey.size;
  }

  /** The numbers one kind of contract gets: each from the narrowest key that gives it. `set` is false while any of the four numbers is blank. */
  of(market: AssetId, tenor: Tenor, series: string): { kill: KillNumbers; set: boolean } {
    const kill: KillNumbers = { ...NO_KILL_NUMBERS };
    for (const key of ["default", market, `${market}.${tenor}`, series]) {
      const held = this.byKey.get(key);
      if (held) Object.assign(kill, held);
    }
    return { kill, set: kill.jump !== null && kill.within !== null && kill.levels !== null && kill.pulls !== null };
  }
}

const TIME_WORD: Record<KillTimeUnit, string> = { ns: "nanoseconds", us: "microseconds", ms: "milliseconds", s: "seconds" };
const PULLS_WORD: Record<KillPulls, string> = { order: "the resting order", offset: "the offsetting future", both: "the resting order and the offsetting future" };
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** The stop numbers in words, one line each, with `blank` wherever one has not been given. */
export function killWords(k: KillNumbers, blank = "not set"): { jump: string; levels: string; pulls: string; note: string | null } {
  const jump = k.jump ? `${k.jump.value} ${k.jump.unit === "cents" ? plural(k.jump.value, "cent", "cents") + " of the Kalshi price" : plural(k.jump.value, "tick", "ticks") + " of the future"}` : blank;
  const within = k.within ? `${k.within.value} ${k.within.value === 1 ? TIME_WORD[k.within.unit].slice(0, -1) : TIME_WORD[k.within.unit]}` : blank;
  return {
    jump: `Pull when the price moves ${jump} inside ${within}.`,
    levels: k.levels ? `With orders resting at ${k.levels.resting} prices, pull the rest once ${k.levels.taken} ${plural(k.levels.taken, "has", "have")} been taken.` : `With orders resting at ${blank} prices, pull the rest once ${blank} have been taken.`,
    pulls: `What is pulled: ${k.pulls ? PULLS_WORD[k.pulls] : blank}.`,
    note: k.note,
  };
}
