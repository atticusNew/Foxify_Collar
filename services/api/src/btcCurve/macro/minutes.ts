/**
 * A swing built for minutes: how far an index moves in the next few minutes, measured from its
 * own one-minute moves instead of stretched from options that settle hours or days later.
 *
 * Used for the S&P 500 and Nasdaq 100 contracts that settle within the hour, in the New York
 * session, when the minute bars are fresh. Everything else keeps the option swing.
 *
 * How it is worked:
 *   1. every one-minute move of the index in the session, squared and divided by how much of
 *      the day's movement that minute usually carries (the market clock, model.ts), so a quiet
 *      lunchtime minute and a busy opening minute count on one scale;
 *   2. the average of that over the sessions before today is the starting figure;
 *   3. today's minutes are averaged with the newest counting most (half as much every
 *      HALF_LIFE_MIN minutes) and mixed with the starting figure, which counts as
 *      PRIOR_WEIGHT_MIN minutes of today: early in the day the answer is mostly the last few
 *      sessions, by the afternoon it is mostly today;
 *   4. the move expected from now to settlement is that rate times the market clock left.
 *
 * MEASURED, 12 November to 9 December 2026, 19 sessions of the two indexes' one-minute bars
 * (public chart data): the index's move from one minute to a later one, divided by the move
 * expected, where a spread of 1 is exactly right (`npx tsx scripts/indexSwingCheck.ts`).
 *   - An end at every minute of the session, 14,272 moves for each time left: 1.01 with 1 minute
 *     left, 0.98 with 5, 1.00 with 10, 1.01 with 15, 1.00 with 30, 0.92 with 60, each give or
 *     take 0.05 to 0.08 over days. The swing is right from 1 to 30 minutes and a little wide at 60.
 *   - Ends on the hour only, which is where the hourly contracts settle, 260 moves: 1.12 with 5
 *     minutes left, 1.03 with 10, 0.92 with 15, 0.83 with 30, 0.87 with 60, give or take 0.07 to
 *     0.10. An earlier reading of these same 260 (1.24 with 5 left, 1.10 with 10) was taken to
 *     mean the swing is too narrow inside ten minutes. Fifty times the sample does not bear that
 *     out: inside ten minutes the 260 are within one and a half of their own errors of 1.
 *     With 30 and 45 minutes left they are under 1 by more than twice their error, which points
 *     at the clock's half hours (DAY_SHAPE) and is open: see docs/index-ladders.md.
 *   - What was off was the close. With the session's last half hour spread evenly, ends from
 *     3:51 to 4 PM read 1.13 with 1 minute left and 1.08 with 5, and ends from 3:31 to 3:50 PM
 *     read 0.73 and 0.71: too narrow in the last ten minutes, too wide in the twenty before.
 *     The market clock now puts half of that half hour in its last ten minutes
 *     (CLOSE_LAST_TEN_SHARE, model.ts, measured on 59 sessions), and they read 0.92 and 0.93
 *     against 0.84 and 0.80. Both are still under 1 on these 19 sessions: the half hour as a
 *     whole ran quieter than the clock has it, which is left as measured.
 * So it is within about a quarter either way, which is what MINUTE_SWING_SHARE allows for. It
 * has not been shown to beat the option swing: the weekly grade sets the two side by side as
 * readings come in. The curve is flat: no lean and no fat ends, so a contract far from the
 * money is priced thinner than it should be.
 */

import { etParts } from "./contracts";
import { SWING_BASE, clockUnits, sessionOpen } from "./model";
import type { AssetId, MacroSmile, Tenor } from "./types";

const YEAR_MS = 365 * 86_400_000;

/** the index whose minute bars are read for each market that has contracts settling within the hour */
export const MINUTE_SYMBOLS: Partial<Record<AssetId, string>> = { sp500: "^GSPC", nasdaq100: "^NDX" };
/** the kinds of contract the minute swing is for */
export const MINUTE_TENORS: readonly Tenor[] = ["fifteen", "hourly"];
/** today's minutes count half as much for each of these many minutes of age */
export const HALF_LIFE_MIN = 60;
/** sessions before today the starting figure is averaged over, at the most */
export const PRIOR_DAYS = 5;
/** the starting figure counts as this many minutes of today */
export const PRIOR_WEIGHT_MIN = 60;
/** fewer one-minute moves than this in the sessions before today and no swing is given */
export const PRIOR_MIN_MOVES = 200;
/** how far the minute swing may be off, as a share of itself (see the measurement in the header) */
export const MINUTE_SWING_SHARE = 0.25;
/** the minute swing is for contracts settling within this long: what it was measured over */
export const MINUTE_MAX_LEFT_MS = 3_600_000;
/** bars whose newest closed minute is older than this are not used */
export const MINUTE_MAX_AGE_MS = 300_000;
/** bars older than this are dropped from the book */
const KEEP_MS = 12 * 86_400_000;

/** One-minute bars of one symbol: the start of each minute (ms) and its closing price, oldest first. */
export interface MinuteBars {
  symbol: string;
  t: number[];
  c: number[];
}

/** One one-minute move: the minute it happened in (its start, ms) and its square per unit of the market clock. */
interface Move {
  atMs: number;
  q: number;
}

const dayKey = (ms: number): string => {
  const p = etParts(ms);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
};

/** The one-minute moves inside New York sessions, by session day, each on the market clock's scale. */
function movesByDay(bars: MinuteBars, clock: AssetId | undefined): Map<string, Move[]> {
  const out = new Map<string, Move[]>();
  for (let i = 1; i < bars.t.length; i += 1) {
    const at = bars.t[i];
    if (at - bars.t[i - 1] !== 60_000 || !sessionOpen(at) || !sessionOpen(bars.t[i - 1])) continue;
    const units = clockUnits(at, at + 60_000, clock);
    if (!(units > 0) || !(bars.c[i] > 0) || !(bars.c[i - 1] > 0)) continue;
    const r = Math.log(bars.c[i] / bars.c[i - 1]);
    const day = dayKey(at);
    const list = out.get(day);
    if (list) list.push({ atMs: at, q: (r * r) / units });
    else out.set(day, [{ atMs: at, q: (r * r) / units }]);
  }
  return out;
}

export interface MinuteRate {
  /** the variance of the log price for each unit of the market clock */
  perUnit: number;
  /** sessions before today the starting figure is from */
  priorDays: number;
  /** one-minute moves of today that were known */
  todayMoves: number;
  /** the close of the newest minute used (ms) */
  asOfMs: number;
}

/**
 * One symbol's bars made ready to be asked many times (the replay asks once for every trade):
 * the one-minute moves are worked out once, by session day.
 */
export class MinuteIndex {
  private readonly byDay: Map<string, Move[]>;
  private readonly days: string[];
  private readonly priors = new Map<string, { prior: number; days: number } | null>();

  constructor(
    readonly bars: MinuteBars,
    readonly clock?: AssetId,
  ) {
    this.byDay = movesByDay(bars, clock);
    this.days = [...this.byDay.keys()].sort();
  }

  /** The average over the sessions before `today`; null with fewer than PRIOR_MIN_MOVES moves in them. */
  private priorOf(today: string): { prior: number; days: number } | null {
    const had = this.priors.get(today);
    if (had !== undefined) return had;
    const before = this.days.filter((d) => d < today).slice(-PRIOR_DAYS);
    let sum = 0;
    let n = 0;
    for (const d of before) {
      for (const m of this.byDay.get(d) as Move[]) {
        sum += m.q;
        n += 1;
      }
    }
    const out = n < PRIOR_MIN_MOVES ? null : { prior: sum / n, days: before.length };
    this.priors.set(today, out);
    return out;
  }

  /**
   * The oldest minute the rate on the day of `ms` is worked from: the start of the first of the
   * sessions before it that its starting figure averages, or `ms` itself with none before it.
   * What is kept for a day (the replay keeps days) is good for as long as the bars from here on are the same.
   */
  reach(ms: number): number {
    const today = dayKey(ms);
    const before = this.days.filter((d) => d < today).slice(-PRIOR_DAYS);
    return before.length ? Math.min(ms, (this.byDay.get(before[0]) as Move[])[0].atMs - 60_000) : ms;
  }

  /**
   * The rate the index is moving at as of `nowMs`, from the minutes that had closed by then.
   * Null when the sessions before today hold fewer than PRIOR_MIN_MOVES one-minute moves.
   */
  rate(nowMs: number): MinuteRate | null {
    const today = dayKey(nowMs);
    const p = this.priorOf(today);
    if (!p) return null;
    let a = 0;
    let b = 0;
    let newest = 0;
    let known = 0;
    for (const m of this.byDay.get(today) ?? []) {
      if (m.atMs + 60_000 > nowMs) break;
      const k = 0.5 ** ((nowMs - 60_000 - m.atMs) / 60_000 / HALF_LIFE_MIN);
      a += k * m.q;
      b += k;
      newest = m.atMs + 60_000;
      known += 1;
    }
    return { perUnit: (a + PRIOR_WEIGHT_MIN * p.prior) / (b + PRIOR_WEIGHT_MIN), priorDays: p.days, todayMoves: known, asOfMs: newest };
  }

  /** The close of the newest minute that had closed by `ms`, and when it closed; null when there is none. */
  last(ms: number): { price: number; atMs: number } | null {
    const t = this.bars.t;
    let lo = 0;
    let hi = t.length - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] + 60_000 <= ms) {
        at = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return at < 0 ? null : { price: this.bars.c[at], atMs: t[at] + 60_000 };
  }

  /** The close of the first minute to close after `ms`, and when it closed; null when there is none. */
  next(ms: number): { price: number; atMs: number } | null {
    const t = this.bars.t;
    let lo = 0;
    let hi = t.length - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] + 60_000 > ms) {
        at = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    return at < 0 ? null : { price: this.bars.c[at], atMs: t[at] + 60_000 };
  }
}

/** The rate as of `nowMs` from a set of bars (MinuteIndex.rate), for a caller that asks once. */
export function minuteRate(bars: MinuteBars, nowMs: number, clock?: AssetId): MinuteRate | null {
  return new MinuteIndex(bars, clock).rate(nowMs);
}

/** One standard move of the log price between two instants at a rate. */
export function minuteMove(rate: Pick<MinuteRate, "perUnit">, fromMs: number, toMs: number, clock?: AssetId): number {
  return Math.sqrt(Math.max(0, rate.perUnit * clockUnits(fromMs, toMs, clock)));
}

/**
 * The minute swing as a curve the fair price reads like any other (model.ts): flat, made now,
 * settling when the contract does, so its life is the contract's own and nothing is stretched.
 * Null when the contract has settled or the rate gives no move.
 */
export function minuteSmile(symbol: string, rate: MinuteRate, forward: number, nowMs: number, settleMs: number, clock?: AssetId): MacroSmile | null {
  const years = (settleMs - nowMs) / YEAR_MS;
  const sd = minuteMove(rate, nowMs, settleMs, clock);
  if (!(years > 0) || !(sd > 0)) return null;
  const iv = sd / Math.sqrt(years);
  return {
    symbol,
    expiryMs: settleMs,
    asOfMs: nowMs,
    forward,
    discount: 1,
    // far enough apart that no contract is past the curve's ends
    points: [
      { k: -5, iv },
      { k: 5, iv },
    ],
    quoteShare: MINUTE_SWING_SHARE - SWING_BASE,
    clock,
    minutes: { priorDays: rate.priorDays, todayMoves: rate.todayMoves, barsAsOfMs: rate.asOfMs },
  };
}

/** True when a ladder of this kind, settling then, is one the minute swing is for. */
export function minuteSwingFor(asset: AssetId, tenor: Tenor, nowMs: number, settleMs: number): boolean {
  return MINUTE_SYMBOLS[asset] !== undefined && MINUTE_TENORS.includes(tenor) && settleMs > nowMs && settleMs - nowMs <= MINUTE_MAX_LEFT_MS && sessionOpen(nowMs);
}

export interface MinuteReadOptions {
  fetchImpl?: typeof fetch;
  base: string;
  userAgent: string;
  timeoutMs?: number;
}

/**
 * One-minute bars of a symbol from the public chart data, between two instants (a week at the
 * most in one call, and about a month back). A minute with no close is left out.
 */
export async function readMinuteBars(symbol: string, fromMs: number, toMs: number, opts: MinuteReadOptions): Promise<MinuteBars> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const url = `${opts.base}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&period1=${Math.floor(fromMs / 1000)}&period2=${Math.ceil(toMs / 1000)}`;
  const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": opts.userAgent }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
  if (!res.ok) throw new Error(`${symbol}: the minute bars answered ${res.status}`);
  const data = (await res.json()) as { chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ close?: Array<number | null> }> } }> } };
  const r = data.chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const close = r?.indicators?.quote?.[0]?.close ?? [];
  const bars: MinuteBars = { symbol, t: [], c: [] };
  for (let i = 0; i < ts.length; i += 1) {
    const c = close[i];
    // the newest entry can be the last trade itself, stamped off the minute: only whole minutes are bars
    if (typeof c !== "number" || !(c > 0) || ts[i] % 60 !== 0) continue;
    bars.t.push(ts[i] * 1000);
    bars.c.push(c);
  }
  return bars;
}

/** Two sets of bars of one symbol as one, oldest first; where both have a minute the newer read wins. */
export function mergeBars(old: MinuteBars | undefined, fresh: MinuteBars, keepFromMs = 0): MinuteBars {
  const by = new Map<number, number>();
  if (old) for (let i = 0; i < old.t.length; i += 1) if (old.t[i] >= keepFromMs) by.set(old.t[i], old.c[i]);
  for (let i = 0; i < fresh.t.length; i += 1) if (fresh.t[i] >= keepFromMs) by.set(fresh.t[i], fresh.c[i]);
  const t = [...by.keys()].sort((x, y) => x - y);
  return { symbol: fresh.symbol, t, c: t.map((x) => by.get(x) as number) };
}

/**
 * The minute bars the reading loop keeps: a week of them read on the first call for a symbol,
 * then the newest day on each call after, so the sessions before today build up to PRIOR_DAYS.
 * A read that fails keeps what was held; the rate is then given only while the newest closed
 * minute is no older than MINUTE_MAX_AGE_MS.
 */
export class MinuteBook {
  private readonly held = new Map<string, MinuteBars>();
  readonly failed = new Map<string, string>();

  constructor(private readonly opts: MinuteReadOptions) {}

  async refresh(symbol: string, nowMs: number): Promise<void> {
    const had = this.held.get(symbol);
    try {
      const fresh = await readMinuteBars(symbol, nowMs - (had && had.t.length ? 86_400_000 : 7 * 86_400_000), nowMs, this.opts);
      this.held.set(symbol, mergeBars(had, fresh, nowMs - KEEP_MS));
      this.failed.delete(symbol);
    } catch (err) {
      this.failed.set(symbol, (err as Error).message.slice(0, 160));
    }
  }

  bars(symbol: string): MinuteBars | null {
    return this.held.get(symbol) ?? null;
  }

  /** The rate as of now, when the bars are fresh enough to give one. */
  rate(symbol: string, nowMs: number, clock?: AssetId): MinuteRate | null {
    const bars = this.held.get(symbol);
    if (!bars) return null;
    const rate = minuteRate(bars, nowMs, clock);
    return rate && rate.asOfMs > 0 && nowMs - rate.asOfMs <= MINUTE_MAX_AGE_MS ? rate : null;
  }
}
