/**
 * The replay: the final hour of the S&P 500 and Nasdaq 100 contracts that settle in 15 minutes
 * or on the hour, run again the day after against prices that are known by then.
 *
 * The weekly grade (grade.ts) judges one stored reading every five minutes. A fast engine's
 * question is a different one: at the moment a Kalshi price stood, what was the contract
 * worth, was the price outside that after the fee, how many contracts were there, how long did
 * it stand, and what did taking it make. This answers it from two records:
 *
 *   The trade tape   Kalshi's public list of every trade, needing no key. Each trade in the
 *                    final hour is set against the fair price at that moment. A trade says a
 *                    price was there to be taken and how many contracts went; it does not say
 *                    how long the price stood or how many more were behind it.
 *   The stream       What stream.ts recorded with a key: every change of the best bid and
 *                    offer. It says how long a price outside the band stood and how many
 *                    contracts were on it.
 *
 * The fair price here is the one the live page uses for these contracts: the chance from the
 * index price and the swing built for minutes (minutes.ts), with the band the live page gives
 * it (the swing a quarter either way, and one standard move over the age of the price).
 *
 * WHAT THE PRICE UNDER IT IS, AND IS NOT. For the tape it is the close of the last one-minute
 * index bar before the trade, so it is up to a minute old. For the stream it is the index as
 * read every few seconds while recording. Neither is a futures tick. A window shorter than the
 * gap between two prices cannot be told from one that long, and a Kalshi price that moved
 * because the index moved inside that gap reads here as outside the band when it was not.
 * `priceAge` measures how much that costs. A replay on futures ticks needs a tick record that
 * this service does not have.
 *
 * Paper throughout: no order was placed. A contract is taken once, at the price that was
 * there, and held to settlement after Kalshi's taker fee.
 *
 * A ladder Kalshi settled away from the index (more than SETTLE_CHECK of it from the index's
 * own last minute) is left out and named: nothing about pricing is learned from it.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { kalshiBase } from "../../eventCollar/kalshiPublic";
import { takerFeeCents } from "../analytics";
import { listDayFiles, readLines, readablePath } from "../dayFiles";
import { fetchFeeTheta } from "../kalshiLadders";
import { normCdf } from "../model";
import { ASSETS, etParts, etToUtcMs } from "./contracts";
import { MINUTE_SWING_SHARE, MINUTE_SYMBOLS, MinuteIndex, mergeBars, minuteMove, readMinuteBars, type MinuteBars, type MinuteRate } from "./minutes";
import { READER_NAME, pricesBase } from "./prices";
import type { BookTop, StreamLine } from "./stream";
import type { AssetId } from "./types";

/** trading days replayed when a call does not say, and the most it may ask for */
export const REPLAY_DAYS = 3;
export const REPLAY_DAYS_MAX = 5;
/** minutes after New York midnight from which today is a day to replay: half an hour after the 4 PM close */
export const REPLAY_DAY_DONE_MIN = 16 * 60 + 30;
/** the part of a contract's life replayed: its final hour, less the last minute */
export const REPLAY_FROM_LEFT_MS = 3_600_000;
export const REPLAY_TO_LEFT_MS = 60_000;
/** a settlement further than this from the index's own last minute is not the index: the ladder is left out */
export const SETTLE_CHECK = 0.0025;
/** a price must be this far outside the band after the fee to count, cents: the live page's own figure */
export const REPLAY_MIN_PAST_CENTS = 0.5;
/** only contracts with a fair price between this and its mirror are taken, cents: nearer an end the flat curve prices thinner than it should */
export const REPLAY_MIN_FAIR_CENTS = 5;
/** dollars are given at this many contracts a trade at the most */
export const REPLAY_CLIP = 100;
/** a contract with less volume than this has its trades left unread */
const MIN_VOLUME = 20;
/** a recorded index price older than this is not used; the minute bar is */
const TICK_MAX_AGE_MS = 60_000;
const BAR_MAX_AGE_MS = 180_000;
const FEE_FALLBACK = 0.07;
const TRADES_LISTED = 200;
const CACHE_KEEP_MS = 21 * 86_400_000;

export const TIME_LEFT = ["30 to 60 minutes", "15 to 30 minutes", "5 to 15 minutes", "1 to 5 minutes"] as const;
const timeLeftOf = (ms: number): (typeof TIME_LEFT)[number] => (ms >= 1_800_000 ? TIME_LEFT[0] : ms >= 900_000 ? TIME_LEFT[1] : ms >= 300_000 ? TIME_LEFT[2] : TIME_LEFT[3]);

export type ReplayKind = "fifteen" | "hourly";
const KIND_WORD: Record<ReplayKind, string> = { fifteen: "15 minute", hourly: "hourly" };

/* ---- what is replayed ---- */

export interface TapeRow {
  ticker: string;
  kind: "above" | "below" | "range";
  lower: number | null;
  upper: number | null;
  /** 1 when it paid */
  result: 0 | 1;
  volume: number;
  /** [when (ms), Yes price (cents), contracts, the taker's side] in the part of its life replayed, oldest first */
  trades: Array<[number, number, number, "yes" | "no"]>;
}

export interface TapeEvent {
  event: string;
  market: AssetId;
  tenor: ReplayKind;
  settleMs: number;
  /** the value Kalshi settled on; null when it gave none */
  value: number | null;
  rows: TapeRow[];
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** The ladders of one New York day: the hourly ones of both indexes, 10 AM to 4 PM, and the S&P's 15 minute ones, 9:45 AM to 4 PM. */
export function eventsOfDay(y: number, m: number, d: number): Array<{ event: string; market: AssetId; tenor: ReplayKind; settleMs: number }> {
  const tag = `${String(y % 100).padStart(2, "0")}${MONTHS[m - 1]}${String(d).padStart(2, "0")}`;
  const out: Array<{ event: string; market: AssetId; tenor: ReplayKind; settleMs: number }> = [];
  for (const [series, market] of [["KXINXU", "sp500"], ["KXNASDAQ100U", "nasdaq100"]] as const) {
    for (let h = 10; h <= 16; h += 1) out.push({ event: `${series}-${tag}H${h}00`, market, tenor: "hourly", settleMs: etToUtcMs(y, m, d, h, 0) });
  }
  for (let min = 9 * 60 + 45; min <= 16 * 60; min += 15) {
    const hh = Math.floor(min / 60);
    const mm = min % 60;
    out.push({ event: `KXINX15M-${tag}${String(hh).padStart(2, "0")}${String(mm).padStart(2, "0")}`, market: "sp500", tenor: "fifteen", settleMs: etToUtcMs(y, m, d, hh, mm) });
  }
  return out;
}

/** The last `n` New York weekdays before the day of `nowMs`, oldest first. Holidays are not known: a day with no ladders replays as none. */
export function daysBefore(nowMs: number, n: number): Array<{ y: number; m: number; d: number; day: string }> {
  const out: Array<{ y: number; m: number; d: number; day: string }> = [];
  const today = etParts(nowMs);
  // today counts once its last contract has had time to settle
  const done = today.hh * 60 + today.mm >= REPLAY_DAY_DONE_MIN;
  let ms = Date.UTC(today.y, today.m - 1, today.d) + (done ? 86_400_000 : 0);
  while (out.length < n) {
    ms -= 86_400_000;
    const t = new Date(ms);
    if (t.getUTCDay() === 0 || t.getUTCDay() === 6) continue;
    out.unshift({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), day: t.toISOString().slice(0, 10) });
  }
  return out;
}

/* ---- the fair price ---- */

type Terms = Pick<TapeRow, "kind" | "lower" | "upper">;

const chanceAbove = (price: number, level: number, sd: number): number => (sd > 0 ? normCdf(Math.log(price / level) / sd) : price >= level ? 1 : 0);

/** The chance a contract pays with the index at `price` and one standard move to settlement of `sd` (of the log price). */
export function chanceOf(row: Terms, price: number, sd: number): number {
  if (row.kind === "above") return chanceAbove(price, row.lower as number, sd);
  if (row.kind === "below") return 1 - chanceAbove(price, row.upper as number, sd);
  return Math.max(0, chanceAbove(price, row.lower as number, sd) - chanceAbove(price, row.upper as number, sd));
}

/** The fair price and its band: the swing a quarter either way and the price one standard move of its own age either way. */
export function fairBand(row: Terms, price: number, sd: number, ageMove: number): { p: number; lo: number; hi: number } {
  const p = chanceOf(row, price, sd);
  let lo = p;
  let hi = p;
  for (const step of [-1, -0.5, 0, 0.5, 1]) {
    for (const scale of [1 - MINUTE_SWING_SHARE, 1, 1 + MINUTE_SWING_SHARE]) {
      const q = chanceOf(row, price * Math.exp(step * ageMove), sd * scale);
      if (q < lo) lo = q;
      if (q > hi) hi = q;
    }
  }
  return { p, lo, hi };
}

/** Which side, if either, a price is outside the band on after the fee: buying at an offer under it, selling at a bid over it. */
function sideOf(band: { p: number; lo: number; hi: number }, theta: number, askCents: number | null, bidCents: number | null): { side: "buy" | "sell"; priceCents: number; feeCents: number } | null {
  if (band.p * 100 < REPLAY_MIN_FAIR_CENTS || band.p * 100 > 100 - REPLAY_MIN_FAIR_CENTS) return null;
  if (askCents !== null && askCents > 0 && askCents < 100) {
    const fee = takerFeeCents(theta, askCents);
    if (askCents + fee < band.lo * 100 - REPLAY_MIN_PAST_CENTS) return { side: "buy", priceCents: askCents, feeCents: fee };
  }
  if (bidCents !== null && bidCents > 0 && bidCents < 100) {
    const fee = takerFeeCents(theta, bidCents);
    if (bidCents - fee > band.hi * 100 + REPLAY_MIN_PAST_CENTS) return { side: "sell", priceCents: bidCents, feeCents: fee };
  }
  return null;
}

/* ---- the sums ---- */

const r2 = (v: number): number => Math.round(v * 100) / 100;
const r4 = (v: number): number => Math.round(v * 10_000) / 10_000;

export interface FairLine {
  trades: number;
  ladders: number;
  contracts: number;
  /** mean squared error against the settlement, in probability squared: lower is better */
  fairError: number;
  tradedError: number;
  /** fairError less tradedError: under 0 the fair price was the closer one. `se` is over ladders; null with fewer than two */
  difference: { mean: number; se: number | null };
}

class FairSum {
  n = 0;
  contracts = 0;
  bf = 0;
  bk = 0;
  readonly events = new Map<string, { n: number; d: number }>();

  add(event: string, p: number, traded: number, y: number, contracts: number): void {
    const ef = (p - y) ** 2;
    const ek = (traded - y) ** 2;
    this.n += 1;
    this.contracts += contracts;
    this.bf += ef;
    this.bk += ek;
    const e = this.events.get(event);
    if (e) {
      e.n += 1;
      e.d += ef - ek;
    } else this.events.set(event, { n: 1, d: ef - ek });
  }

  line(): FairLine | null {
    if (!this.n) return null;
    const g = this.events.size;
    const mean = (this.bf - this.bk) / this.n;
    let dev = 0;
    for (const e of this.events.values()) dev += (e.d - mean * e.n) ** 2;
    return { trades: this.n, ladders: g, contracts: Math.round(this.contracts), fairError: r4(this.bf / this.n), tradedError: r4(this.bk / this.n), difference: { mean: r4(mean), se: g > 1 ? r4(Math.sqrt((g / (g - 1)) * dev) / this.n) : null } };
  }
}

export interface TakeLine {
  /** prices taken: a trade on the tape, or a window on the stream */
  taken: number;
  ladders: number;
  /** the share that made money */
  won: number;
  /** cents a contract after the fee, held to settlement; `se` is over ladders, null with fewer than two */
  centsEach: number;
  centsSe: number | null;
  /** dollars at REPLAY_CLIP contracts a price at the most, and how far that sum may be off */
  dollarsAtClip: number;
  dollarsSe: number | null;
}

class TakeSum {
  n = 0;
  won = 0;
  cents = 0;
  dollars = 0;
  readonly events = new Map<string, { n: number; cents: number; dollars: number }>();

  add(event: string, cents: number, contracts: number): void {
    const dollars = (cents * Math.min(contracts, REPLAY_CLIP)) / 100;
    this.n += 1;
    if (cents > 0) this.won += 1;
    this.cents += cents;
    this.dollars += dollars;
    const e = this.events.get(event);
    if (e) {
      e.n += 1;
      e.cents += cents;
      e.dollars += dollars;
    } else this.events.set(event, { n: 1, cents, dollars });
  }

  line(): TakeLine | null {
    if (!this.n) return null;
    const g = this.events.size;
    const mean = this.cents / this.n;
    const per = this.dollars / g;
    let dev = 0;
    let devDollars = 0;
    for (const e of this.events.values()) {
      dev += (e.cents - mean * e.n) ** 2;
      devDollars += (e.dollars - per) ** 2;
    }
    return { taken: this.n, ladders: g, won: r4(this.won / this.n), centsEach: r2(mean), centsSe: g > 1 ? r2(Math.sqrt((g / (g - 1)) * dev) / this.n) : null, dollarsAtClip: Math.round(this.dollars), dollarsSe: g > 1 ? Math.round(Math.sqrt((g / (g - 1)) * devDollars)) : null };
  }
}

const keyed = <T>(make: () => T): { of(key: string): T; map: Map<string, T> } => {
  const map = new Map<string, T>();
  return {
    map,
    of(key: string): T {
      let v = map.get(key);
      if (!v) {
        v = make();
        map.set(key, v);
      }
      return v;
    },
  };
};

const marketName = (id: AssetId): string => ASSETS.find((a) => a.id === id)?.name ?? id;
const cutName = (market: AssetId, tenor: ReplayKind): string => `${marketName(market)}, ${KIND_WORD[tenor]}`;

/** Rates asked for once a minute of each market, kept. */
class Rates {
  private readonly held = new Map<string, MinuteRate | null>();
  constructor(private readonly bars: Map<AssetId, MinuteIndex>) {}
  at(market: AssetId, minuteMs: number): MinuteRate | null {
    const key = `${market}|${minuteMs}`;
    let r = this.held.get(key);
    if (r === undefined) {
      r = this.bars.get(market)?.rate(minuteMs) ?? null;
      this.held.set(key, r);
    }
    return r;
  }
}

/** A ladder Kalshi settled away from the index, or whose settlement could not be checked. */
export interface LeftOut {
  event: string;
  settledOn: number | null;
  indexThen: number | null;
  why: string;
}

/** The ladder's settlement against the index's own last minute; null when it is in order. */
function settlementProblem(e: Pick<TapeEvent, "event" | "settleMs" | "value">, idx: MinuteIndex | undefined): LeftOut | null {
  const bar = idx?.last(e.settleMs) ?? null;
  if (!bar || e.settleMs - bar.atMs > BAR_MAX_AGE_MS) return { event: e.event, settledOn: e.value, indexThen: null, why: "no index bar for its last minute was read" };
  if (e.value === null) return { event: e.event, settledOn: null, indexThen: bar.price, why: "Kalshi's listing gives no settlement value" };
  if (Math.abs(Math.log(e.value / bar.price)) > SETTLE_CHECK) return { event: e.event, settledOn: e.value, indexThen: bar.price, why: `Kalshi settled it ${(Math.abs(e.value / bar.price - 1) * 100).toFixed(2)}% away from the index's last minute` };
  return null;
}

/* ---- the trade tape ---- */

export interface TapeTrade {
  at: string;
  ticker: string;
  side: "buy" | "sell";
  priceCents: number;
  fairCents: number;
  lowCents: number;
  highCents: number;
  feeCents: number;
  contracts: number;
  secondsLeft: number;
  /** how old the index price under the fair price was, seconds */
  priceAgeSec: number;
  paid: 0 | 1;
  /** cents a contract after the fee, held to settlement */
  cents: number;
}

export interface TapeReplay {
  ladders: { asked: number; settled: number; used: number; leftOut: LeftOut[] };
  trades: number;
  contracts: number;
  /** the fair price against the price traded, on every trade */
  fair: { all: FairLine | null; byKind: Array<{ name: string } & FairLine>; byTimeLeft: Array<{ timeLeft: string } & FairLine> };
  /** the same comparison with the index price made older: what an older price costs */
  priceAge: Array<{ olderBySec: number; byKind: Array<{ name: string } & FairLine> }>;
  /** the trades where the taker's price was outside the band after the fee: had we been first, that price was ours */
  taken: { all: TakeLine | null; buy: TakeLine | null; sell: TakeLine | null; byKind: Array<{ name: string } & TakeLine>; byTimeLeft: Array<{ timeLeft: string } & TakeLine> };
  /** how the days leaned: over every trade in contracts that pay above a level, the mean price traded and the share that paid */
  lean: { trades: number; meanPriceCents: number; paidPct: number } | null;
  /** the newest trades taken, newest first */
  list: TapeTrade[];
}

export interface ReplayInputs {
  bars: Map<AssetId, MinuteIndex>;
  /** Kalshi's taker fee coefficient by series */
  feeOf?: (series: string) => number;
}

const PRICE_AGES_SEC = [0, 60, 180, 600] as const;

/** The trade tape replayed: every trade of the final hour against the fair price at that moment. */
export function replayTape(events: TapeEvent[], inputs: ReplayInputs, asked = events.length): TapeReplay {
  const rates = new Rates(inputs.bars);
  const feeOf = inputs.feeOf ?? (() => FEE_FALLBACK);
  const fairAll = new FairSum();
  const fairKind = keyed(() => new FairSum());
  const fairLeft = keyed(() => new FairSum());
  const aged = PRICE_AGES_SEC.slice(1).map((sec) => ({ sec, byKind: keyed(() => new FairSum()) }));
  const takeAll = new TakeSum();
  const takeSide = { buy: new TakeSum(), sell: new TakeSum() };
  const takeKind = keyed(() => new TakeSum());
  const takeLeft = keyed(() => new TakeSum());
  const leftOut: LeftOut[] = [];
  const list: TapeTrade[] = [];
  let used = 0;
  let trades = 0;
  let contracts = 0;
  const lean = { n: 0, price: 0, paid: 0 };

  for (const e of events) {
    const idx = inputs.bars.get(e.market);
    const problem = settlementProblem(e, idx);
    if (problem || !idx) {
      if (problem) leftOut.push(problem);
      continue;
    }
    used += 1;
    const theta = feeOf(e.event.split("-")[0]);
    const name = cutName(e.market, e.tenor);
    /** the fair price of a row at `ms` off the newest bar closed `olderMs` before it; null when there is no such bar */
    const fairAt = (row: TapeRow, ms: number, olderMs: number): { band: { p: number; lo: number; hi: number }; ageMs: number } | null => {
      const bar = idx.last(ms - olderMs);
      if (!bar || ms - olderMs - bar.atMs > BAR_MAX_AGE_MS) return null;
      const rate = rates.at(e.market, bar.atMs);
      if (!rate) return null;
      return { band: fairBand(row, bar.price, minuteMove(rate, ms, e.settleMs, e.market), minuteMove(rate, bar.atMs, ms, e.market)), ageMs: ms - bar.atMs };
    };
    for (const row of e.rows) {
      for (const [ms, priceCents, qty, taker] of row.trades) {
        const left = e.settleMs - ms;
        if (left < REPLAY_TO_LEFT_MS || left > REPLAY_FROM_LEFT_MS || !(priceCents > 0 && priceCents < 100)) continue;
        const now = fairAt(row, ms, 0);
        if (!now) continue;
        trades += 1;
        contracts += qty;
        const bucket = timeLeftOf(left);
        for (const sum of [fairAll, fairKind.of(name), fairLeft.of(bucket)]) sum.add(e.event, now.band.p, priceCents / 100, row.result, qty);
        for (const a of aged) {
          const older = fairAt(row, ms, a.sec * 1000);
          if (older) a.byKind.of(name).add(e.event, older.band.p, priceCents / 100, row.result, qty);
        }
        if (row.kind === "above") {
          lean.n += 1;
          lean.price += priceCents;
          lean.paid += row.result;
        }
        // the taker bought Yes at this price, or sold it: an offer, or a bid, stood there
        const hit = sideOf(now.band, theta, taker === "yes" ? priceCents : null, taker === "no" ? priceCents : null);
        if (!hit) continue;
        const cents = hit.side === "buy" ? 100 * row.result - hit.priceCents - hit.feeCents : hit.priceCents - hit.feeCents - 100 * row.result;
        for (const sum of [takeAll, takeSide[hit.side], takeKind.of(name), takeLeft.of(bucket)]) sum.add(e.event, cents, qty);
        list.push({ at: new Date(ms).toISOString(), ticker: row.ticker, side: hit.side, priceCents: hit.priceCents, fairCents: r2(now.band.p * 100), lowCents: r2(now.band.lo * 100), highCents: r2(now.band.hi * 100), feeCents: r2(hit.feeCents), contracts: qty, secondsLeft: Math.round(left / 1000), priceAgeSec: Math.round(now.ageMs / 1000), paid: row.result, cents: r2(cents) });
      }
    }
  }
  const lines = <T extends object>(k: { map: Map<string, { line(): T | null }> }, label: "name" | "timeLeft", order?: readonly string[]): any[] =>
    [...k.map]
      .sort(([a], [b]) => (order ? order.indexOf(a) - order.indexOf(b) : a.localeCompare(b)))
      .flatMap(([key, sum]) => {
        const line = sum.line();
        return line ? [{ [label]: key, ...line }] : [];
      });
  return {
    ladders: { asked, settled: events.length, used, leftOut },
    trades,
    contracts: Math.round(contracts),
    fair: { all: fairAll.line(), byKind: lines(fairKind, "name"), byTimeLeft: lines(fairLeft, "timeLeft", TIME_LEFT) },
    priceAge: [{ olderBySec: 0, byKind: lines(fairKind, "name") }, ...aged.map((a) => ({ olderBySec: a.sec, byKind: lines(a.byKind, "name") }))],
    taken: { all: takeAll.line(), buy: takeSide.buy.line(), sell: takeSide.sell.line(), byKind: lines(takeKind, "name"), byTimeLeft: lines(takeLeft, "timeLeft", TIME_LEFT) },
    lean: lean.n ? { trades: lean.n, meanPriceCents: r2(lean.price / lean.n), paidPct: r2((100 * lean.paid) / lean.n) } : null,
    list: list.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, TRADES_LISTED),
  };
}

/* ---- the stream ---- */

/** One contract's terms and result, for the stream's replay. */
export interface StreamTerms extends Terms {
  event: string;
  market: AssetId;
  tenor: ReplayKind;
  settleMs: number;
  result: 0 | 1;
}

export interface StreamWindow {
  from: string;
  ticker: string;
  side: "buy" | "sell";
  /** how long the price stood outside the band, seconds */
  seconds: number;
  /** true when the record ended before the window did (a hole, or the end of the file): it stood at least this long */
  cutShort: boolean;
  priceCents: number;
  fairCents: number;
  lowCents: number;
  highCents: number;
  feeCents: number;
  /** contracts at the price when the window opened, and the fewest while it stood */
  contracts: number;
  fewest: number;
  /** contracts that traded at the price on that side while it stood */
  traded: number;
  secondsLeft: number;
  /** how old the index price under the fair price was when the window opened, seconds */
  priceAgeSec: number;
  paid: 0 | 1;
  cents: number;
}

export interface StreamReplay {
  /** lines read, and what they were */
  lines: number;
  bookChanges: number;
  tradesSeen: number;
  holes: number;
  contractsWatched: number;
  ladders: { seen: number; used: number; leftOut: LeftOut[] };
  /** how often the fair price was worked off an index price recorded with the stream, and how often off the minute bar */
  priceFrom: { recorded: number; minuteBar: number; medianAgeSec: number | null };
  windows: number;
  /** how long a price outside the band stood, seconds, over the windows that were seen to end */
  stood: { ended: number; medianSec: number; p90Sec: number; under1Sec: number; from1To10Sec: number; from10To60Sec: number; over60Sec: number } | null;
  medianContracts: number | null;
  taken: { all: TakeLine | null; buy: TakeLine | null; sell: TakeLine | null; byKind: Array<{ name: string } & TakeLine>; byTimeLeft: Array<{ timeLeft: string } & TakeLine> };
  list: StreamWindow[];
}

interface OpenWindow {
  startMs: number;
  side: "buy" | "sell";
  priceCents: number;
  feeCents: number;
  band: { p: number; lo: number; hi: number };
  contracts: number;
  fewest: number;
  traded: number;
  left: number;
  ageMs: number;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

/**
 * The recorded stream replayed: each time a book or the index price changes, the contract is
 * priced again. A window opens when its best offer is under the band after the fee (or its
 * best bid over it) and closes when it no longer is. Each window is taken once, at the price it
 * opened at. `terms` holds the contracts to replay: the caller leaves out a ladder that Kalshi
 * settled away from the index.
 */
export async function replayStream(lines: Iterable<StreamLine> | AsyncIterable<StreamLine>, terms: Map<string, StreamTerms>, inputs: ReplayInputs): Promise<StreamReplay> {
  const rates = new Rates(inputs.bars);
  const feeOf = inputs.feeOf ?? (() => FEE_FALLBACK);
  const tops = new Map<string, BookTop>();
  const prices = new Map<string, { price: number; atMs: number }>();
  const open = new Map<string, OpenWindow>();
  const byMarket = new Map<string, Set<string>>();
  const watched = new Set<string>();
  const seen = new Set<string>();
  const takeAll = new TakeSum();
  const takeSide = { buy: new TakeSum(), sell: new TakeSum() };
  const takeKind = keyed(() => new TakeSum());
  const takeLeft = keyed(() => new TakeSum());
  const list: StreamWindow[] = [];
  const stoodMs: number[] = [];
  const sizes: number[] = [];
  const ages: number[] = [];
  const counts = { lines: 0, books: 0, trades: 0, holes: 0, recorded: 0, bar: 0 };
  let windows = 0;

  const finish = (ticker: string, w: OpenWindow, endMs: number, cutShort: boolean): void => {
    open.delete(`${ticker}|${w.side}`);
    const t = terms.get(ticker) as StreamTerms;
    const cents = w.side === "buy" ? 100 * t.result - w.priceCents - w.feeCents : w.priceCents - w.feeCents - 100 * t.result;
    const name = cutName(t.market, t.tenor);
    for (const sum of [takeAll, takeSide[w.side], takeKind.of(name), takeLeft.of(timeLeftOf(w.left))]) sum.add(t.event, cents, w.contracts);
    if (!cutShort) stoodMs.push(endMs - w.startMs);
    sizes.push(w.contracts);
    if (list.length >= TRADES_LISTED * 2) list.splice(0, list.length - TRADES_LISTED);
    windows += 1;
    list.push({ from: new Date(w.startMs).toISOString(), ticker, side: w.side, seconds: Math.round((endMs - w.startMs) / 10) / 100, cutShort, priceCents: w.priceCents, fairCents: r2(w.band.p * 100), lowCents: r2(w.band.lo * 100), highCents: r2(w.band.hi * 100), feeCents: r2(w.feeCents), contracts: w.contracts, fewest: w.fewest, traded: r2(w.traded), secondsLeft: Math.round(w.left / 1000), priceAgeSec: Math.round(w.ageMs / 1000), paid: t.result, cents: r2(cents) });
  };
  const closeBoth = (ticker: string, atMs: number, cutShort: boolean): void => {
    for (const side of ["buy", "sell"] as const) {
      const w = open.get(`${ticker}|${side}`);
      if (w) finish(ticker, w, atMs, cutShort);
    }
  };

  const look = (ticker: string, atMs: number): void => {
    const t = terms.get(ticker);
    const top = tops.get(ticker);
    if (!t || !top) return;
    const left = t.settleMs - atMs;
    if (left < REPLAY_TO_LEFT_MS || left > REPLAY_FROM_LEFT_MS) return closeBoth(ticker, atMs, false);
    const idx = inputs.bars.get(t.market);
    const tick = prices.get(t.market);
    const bar = idx?.last(atMs) ?? null;
    const useTick = tick !== undefined && atMs - tick.atMs <= TICK_MAX_AGE_MS && atMs >= tick.atMs && (!bar || tick.atMs >= bar.atMs);
    const px = useTick ? tick : bar && atMs - bar.atMs <= BAR_MAX_AGE_MS ? bar : null;
    const rate = px ? rates.at(t.market, Math.floor(atMs / 60_000) * 60_000) : null;
    if (!px || !rate) return closeBoth(ticker, atMs, true);
    if (useTick) counts.recorded += 1;
    else counts.bar += 1;
    const band = fairBand(t, px.price, minuteMove(rate, atMs, t.settleMs, t.market), minuteMove(rate, px.atMs, atMs, t.market));
    const theta = feeOf(t.event.split("-")[0]);
    const buy = top.askQty >= 1 ? sideOf(band, theta, top.askCents, null) : null;
    const sell = top.bidQty >= 1 ? sideOf(band, theta, null, top.bidCents) : null;
    for (const [side, hit, qty] of [["buy", buy, top.askQty], ["sell", sell, top.bidQty]] as const) {
      const key = `${ticker}|${side}`;
      const w = open.get(key);
      if (hit && !w) {
        open.set(key, { startMs: atMs, side, priceCents: hit.priceCents, feeCents: hit.feeCents, band, contracts: qty, fewest: qty, traded: 0, left, ageMs: atMs - px.atMs });
        ages.push(atMs - px.atMs);
      } else if (hit && w) w.fewest = Math.min(w.fewest, qty);
      else if (!hit && w) finish(ticker, w, atMs, false);
    }
  };

  let lastMs = 0;
  for await (const line of lines) {
    counts.lines += 1;
    const atMs = Number(line[1]);
    if (!(atMs > 0)) continue;
    lastMs = Math.max(lastMs, atMs);
    if (line[0] === "b") {
      const ticker = line[2];
      counts.books += 1;
      watched.add(ticker);
      tops.set(ticker, { bidCents: line[3], bidQty: line[4], askCents: line[5], askQty: line[6] });
      const t = terms.get(ticker);
      if (!t) continue;
      seen.add(t.event);
      let set = byMarket.get(t.market);
      if (!set) {
        set = new Set();
        byMarket.set(t.market, set);
      }
      set.add(ticker);
      look(ticker, atMs);
    } else if (line[0] === "p") {
      prices.set(line[2], { price: line[3], atMs: line[4] > 0 ? Math.min(line[4], atMs) : atMs });
      for (const ticker of byMarket.get(line[2]) ?? []) look(ticker, atMs);
    } else if (line[0] === "t") {
      counts.trades += 1;
      const w = open.get(`${line[2]}|${line[5] === "yes" ? "buy" : "sell"}`);
      if (w && Math.abs(line[3] - w.priceCents) < 0.005) w.traded += line[4];
    } else if (line[0] === "h") {
      counts.holes += 1;
      for (const [key, w] of [...open]) finish(key.slice(0, key.lastIndexOf("|")), w, atMs, true);
      tops.clear();
    }
  }
  for (const [key, w] of [...open]) {
    const ticker = key.slice(0, key.lastIndexOf("|"));
    const t = terms.get(ticker) as StreamTerms;
    // the record ran to the end of the contract's replayed life: the window ended there
    const end = t.settleMs - REPLAY_TO_LEFT_MS;
    finish(ticker, w, Math.min(Math.max(lastMs, w.startMs), end), lastMs < end);
  }

  const lines2 = (k: { map: Map<string, TakeSum> }, label: "name" | "timeLeft", order?: readonly string[]): any[] =>
    [...k.map]
      .sort(([a], [b]) => (order ? order.indexOf(a) - order.indexOf(b) : a.localeCompare(b)))
      .flatMap(([key, sum]) => {
        const line = sum.line();
        return line ? [{ [label]: key, ...line }] : [];
      });
  const sorted = [...stoodMs].sort((a, b) => a - b);
  const share = (lo: number, hi: number): number => r4(stoodMs.filter((x) => x >= lo && x < hi).length / stoodMs.length);
  return {
    lines: counts.lines,
    bookChanges: counts.books,
    tradesSeen: counts.trades,
    holes: counts.holes,
    contractsWatched: watched.size,
    ladders: { seen: seen.size, used: seen.size, leftOut: [] },
    priceFrom: { recorded: counts.recorded, minuteBar: counts.bar, medianAgeSec: ages.length ? Math.round(median(ages) / 100) / 10 : null },
    windows,
    stood: sorted.length ? { ended: sorted.length, medianSec: Math.round(median(sorted) / 10) / 100, p90Sec: Math.round(sorted[Math.min(sorted.length - 1, Math.floor(0.9 * sorted.length))] / 10) / 100, under1Sec: share(0, 1000), from1To10Sec: share(1000, 10_000), from10To60Sec: share(10_000, 60_000), over60Sec: share(60_000, Infinity) } : null,
    medianContracts: sizes.length ? Math.round(median(sizes)) : null,
    taken: { all: takeAll.line(), buy: takeSide.buy.line(), sell: takeSide.sell.line(), byKind: lines2(takeKind, "name"), byTimeLeft: lines2(takeLeft, "timeLeft", TIME_LEFT) },
    list: list.sort((a, b) => (a.from < b.from ? 1 : -1)).slice(0, TRADES_LISTED),
  };
}

/* ---- reading Kalshi's public record ---- */

interface RawSettled {
  ticker?: string;
  strike_type?: string;
  floor_strike?: number | string | null;
  cap_strike?: number | string | null;
  result?: string;
  expiration_value?: string | number | null;
  close_time?: string;
  volume_fp?: string | number | null;
  volume?: number | null;
}

export interface ReadOptions {
  fetchImpl?: typeof fetch;
  pauseMs?: number;
  timeoutMs?: number;
}

async function kalshiGet(path: string, opts: ReadOptions): Promise<any> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const pause = opts.pauseMs ?? 150;
  let last = "";
  for (let i = 0; i < 4; i += 1) {
    if (pause > 0) await new Promise((r) => setTimeout(r, i === 0 ? pause : pause * 8 * i));
    try {
      const res = await fetchImpl(`${kalshiBase()}${path}`, { headers: { accept: "application/json", "user-agent": READER_NAME }, signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000) });
      if (res.ok) return await res.json();
      last = `Kalshi answered ${res.status}`;
      if (res.status !== 429 && res.status < 500) break;
    } catch (err) {
      last = String((err as Error).message ?? err).slice(0, 80);
    }
  }
  throw new Error(`${last} for ${path.split("?")[0]}`);
}

const rowTerms = (m: RawSettled): Terms | null => {
  const floor = Number(m.floor_strike);
  const cap = Number(m.cap_strike);
  const type = String(m.strike_type ?? "");
  if ((type === "greater" || type === "greater_or_equal") && floor > 0) return { kind: "above", lower: floor, upper: null };
  if ((type === "less" || type === "less_or_equal") && cap > 0) return { kind: "below", lower: null, upper: cap };
  // a bracket runs to a cent under the next one's floor
  if (type === "between" && floor > 0 && cap > floor) return { kind: "range", lower: floor, upper: Math.round((cap + 0.01) * 100) / 100 };
  return null;
};

/**
 * One settled ladder with the trades of its final hour, off Kalshi's public listing. Null when
 * the ladder is not there or has no result yet. `trades` false reads the contracts and their
 * results only (the stream's replay brings its own record).
 */
export async function readTapeEvent(spec: { event: string; market: AssetId; tenor: ReplayKind; settleMs: number }, opts: ReadOptions & { trades?: boolean } = {}): Promise<TapeEvent | null> {
  const raw: RawSettled[] = [];
  let cursor = "";
  for (let page = 0; page < 6; page += 1) {
    const data = (await kalshiGet(`/markets?event_ticker=${encodeURIComponent(spec.event)}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, opts)) as { markets?: RawSettled[]; cursor?: string };
    raw.push(...(data.markets ?? []));
    cursor = data.cursor ?? "";
    if (!cursor || !(data.markets ?? []).length) break;
  }
  const rows: TapeRow[] = [];
  let value: number | null = null;
  let settleMs = spec.settleMs;
  for (const m of raw) {
    const terms = rowTerms(m);
    if (!terms || !m.ticker || (m.result !== "yes" && m.result !== "no")) continue;
    const v = Number(m.expiration_value);
    if (value === null && Number.isFinite(v) && v > 0) value = v;
    const close = Date.parse(String(m.close_time ?? ""));
    if (Number.isFinite(close)) settleMs = close;
    rows.push({ ticker: m.ticker, ...terms, result: m.result === "yes" ? 1 : 0, volume: Number(m.volume_fp ?? m.volume ?? 0) || 0, trades: [] });
  }
  if (!rows.length) return null;
  if (opts.trades !== false) {
    const from = Math.floor((settleMs - REPLAY_FROM_LEFT_MS) / 1000);
    const to = Math.ceil(settleMs / 1000);
    for (const row of rows) {
      if (row.volume < MIN_VOLUME) continue;
      let at = "";
      for (let page = 0; page < 40; page += 1) {
        const data = (await kalshiGet(`/markets/trades?ticker=${encodeURIComponent(row.ticker)}&limit=1000&min_ts=${from}&max_ts=${to}${at ? `&cursor=${encodeURIComponent(at)}` : ""}`, opts)) as { trades?: Array<Record<string, unknown>>; cursor?: string };
        for (const t of data.trades ?? []) {
          const ms = Date.parse(String(t.created_time ?? ""));
          const price = Math.round(Number(t.yes_price_dollars) * 10_000) / 100;
          const qty = Number(t.count_fp ?? t.count);
          if (Number.isFinite(ms) && price > 0 && price < 100 && qty > 0 && (t.taker_side === "yes" || t.taker_side === "no")) row.trades.push([ms, price, qty, t.taker_side]);
        }
        at = data.cursor ?? "";
        if (!at || !(data.trades ?? []).length) break;
      }
      row.trades.sort((a, b) => a[0] - b[0]);
    }
  }
  return { ...spec, settleMs, value, rows };
}

/** Settled ladders kept on disk once read: a settled ladder's tape does not change. */
export class TapeCache {
  constructor(private readonly dir: string | null) {}

  private path(event: string, trades: boolean): string {
    return join(this.dir as string, `${trades ? "tape" : "terms"}-${event.replace(/[^A-Za-z0-9_.-]/g, "_")}.json.gz`);
  }

  get(event: string, trades: boolean): TapeEvent | null {
    if (!this.dir) return null;
    try {
      const path = this.path(event, trades);
      return existsSync(path) ? (JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as TapeEvent) : null;
    } catch {
      return null;
    }
  }

  put(e: TapeEvent, trades: boolean): void {
    if (!this.dir) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.path(e.event, trades), gzipSync(JSON.stringify(e)));
    } catch {
      // a full disk costs the next replay a re-read, nothing else
    }
  }

  /** Files older than three weeks are removed. */
  prune(nowMs: number): void {
    if (!this.dir) return;
    try {
      for (const name of readdirSync(this.dir)) {
        const path = join(this.dir, name);
        if (/^(tape|terms)-.*\.json\.gz$/.test(name) && nowMs - statSync(path).mtimeMs > CACHE_KEEP_MS) unlinkSync(path);
      }
    } catch {
      // nothing to prune
    }
  }
}

/** One-minute bars of both indexes from a few sessions before `fromMs` to `toMs`, a week a read. */
export async function readReplayBars(fromMs: number, toMs: number, opts: { fetchImpl?: typeof fetch; base?: string } = {}): Promise<Map<AssetId, MinuteIndex>> {
  const out = new Map<AssetId, MinuteIndex>();
  for (const [market, symbol] of Object.entries(MINUTE_SYMBOLS) as Array<[AssetId, string]>) {
    let bars: MinuteBars | undefined;
    // the swing's starting figure wants five sessions before the first day replayed: nine calendar days covers them
    for (let from = fromMs - 9 * 86_400_000; from < toMs; from += 7 * 86_400_000) {
      bars = mergeBars(bars, await readMinuteBars(symbol, from, Math.min(toMs, from + 7 * 86_400_000), { fetchImpl: opts.fetchImpl, base: opts.base ?? pricesBase(), userAgent: READER_NAME, timeoutMs: 15_000 }));
    }
    if (bars) out.set(market, new MinuteIndex(bars, market));
  }
  return out;
}

/* ---- the replay as a whole, built off the request and kept ---- */

export interface IndexReplay {
  builtAt: string;
  tookMs: number;
  /** the New York days replayed, oldest first */
  days: string[];
  paper: string;
  tape: TapeReplay;
  /** null when no stream was recorded on those days */
  stream: StreamReplay | null;
  streamOff: string | null;
  notes: string[];
}

export const REPLAY_PAPER = "Paper: no order was placed. Each price is taken once, where it stood, and held to settlement after Kalshi's taker fee.";

export const REPLAY_NOTES: readonly string[] = [
  "The fair price under the trade tape is worked off the close of the last one-minute index bar, so the price is up to a minute old. A Kalshi price that moved because the index moved inside that minute reads here as outside the band when it was not. That is why the result on the tape is not a forecast of what a fast engine makes.",
  `Dollars are at ${REPLAY_CLIP} contracts a price at the most. They are a sum over prices that stood at different moments, not money that could all have been taken.`,
  "Each error is worked out over ladders. Ladders of one day lean on the same market move, so the true error is wider than the one given, and a few days that all went one way make buying look bad and selling look good, or the reverse. The lean line says which way these days went.",
  `Only contracts with a fair price between ${REPLAY_MIN_FAIR_CENTS} and ${100 - REPLAY_MIN_FAIR_CENTS} cents are taken: nearer an end the flat curve prices thinner than it should.`,
  "A trade on the tape says a price was there and how many contracts went. It does not say how long the price stood or how many more were behind it. The stream does.",
  "On the stream, a resting price near the edge of the band can open more than one window as the fair price moves across it, and each window counts. The index price recorded with the stream is the cash index read every few seconds, not a futures tick.",
];

export interface ReplayBuildOptions extends ReadOptions {
  nowMs: number;
  days?: number;
  dataDir: string;
  pricesBase?: string;
  /** why no stream is recorded, when none is (no key set) */
  streamOff?: string | null;
  progress?: (words: string) => void;
}

/** Build the replay over the last `days` New York trading days before today. */
export async function buildReplay(opts: ReplayBuildOptions): Promise<IndexReplay> {
  const t0 = Date.now();
  const days = daysBefore(opts.nowMs, Math.min(REPLAY_DAYS_MAX, Math.max(1, Math.floor(opts.days ?? REPLAY_DAYS))));
  const cache = new TapeCache(join(opts.dataDir, "replay"));
  cache.prune(opts.nowMs);
  const specs = days.flatMap((d) => eventsOfDay(d.y, d.m, d.d));
  const say = opts.progress ?? (() => undefined);
  const notes: string[] = [];

  say("Reading the index's one-minute bars.");
  const first = etToUtcMs(days[0].y, days[0].m, days[0].d, 0, 0);
  const lastDay = days[days.length - 1];
  const bars = await readReplayBars(first, etToUtcMs(lastDay.y, lastDay.m, lastDay.d, 23, 59), { fetchImpl: opts.fetchImpl, base: opts.pricesBase });

  const fees = new Map<string, number>();
  for (const series of new Set(specs.map((s) => s.event.split("-")[0]))) {
    try {
      fees.set(series, await fetchFeeTheta(series, opts.fetchImpl ?? fetch));
    } catch {
      fees.set(series, FEE_FALLBACK);
      notes.push(`Kalshi's fee for ${series} could not be read; its standard ${FEE_FALLBACK * 100}% × price × (1 − price) is used.`);
    }
  }
  const inputs: ReplayInputs = { bars, feeOf: (series) => fees.get(series) ?? FEE_FALLBACK };

  const events: TapeEvent[] = [];
  let failed = 0;
  let failure = "";
  for (let i = 0; i < specs.length; i += 1) {
    const had = cache.get(specs[i].event, true);
    if (had) {
      events.push(had);
      continue;
    }
    say(`Reading Kalshi's trades: ladder ${i + 1} of ${specs.length} (${specs[i].event}).`);
    try {
      const e = await readTapeEvent(specs[i], opts);
      if (e) {
        events.push(e);
        cache.put(e, true);
      }
    } catch (err) {
      failed += 1;
      failure = String((err as Error).message ?? err).slice(0, 120);
    }
  }
  if (failed) notes.push(`Kalshi's listing did not answer for ${failed} ladder${failed === 1 ? "" : "s"} (${failure}); ${failed === 1 ? "it is" : "they are"} read again on the next replay.`);
  const tape = replayTape(events, inputs, specs.length);

  // the stream, where one was recorded on those days
  let stream: StreamReplay | null = null;
  const dayNames = new Set(days.map((d) => d.day));
  const files = listDayFiles(opts.dataDir, ["stream"]).filter((f) => dayNames.has(new Date(f.dayMs).toISOString().slice(0, 10)));
  if (files.length) {
    say("Reading the recorded stream.");
    // read twice, a line at a time: once for the ladders on the record, once to replay it
    const recorded = async function* (): AsyncGenerator<StreamLine> {
      for (const f of files) {
        for await (const text of readLines(readablePath(f))) {
          try {
            const line = JSON.parse(text) as StreamLine;
            if (Array.isArray(line) && typeof line[0] === "string") yield line;
          } catch {
            // a torn line at the end of a file is skipped
          }
        }
      }
    };
    const eventsSeen = new Set<string>();
    for await (const l of recorded()) if (l[0] === "b") eventsSeen.add(l[2].slice(0, l[2].lastIndexOf("-")));
    const known = new Map(specs.map((s) => [s.event, s] as const));
    const terms = new Map<string, StreamTerms>();
    for (const event of eventsSeen) {
      const spec = known.get(event);
      if (!spec) continue;
      let e = events.find((x) => x.event === event) ?? cache.get(event, false);
      if (!e) {
        try {
          e = await readTapeEvent(spec, { ...opts, trades: false });
          if (e) cache.put(e, false);
        } catch {
          e = null;
        }
      }
      for (const row of e?.rows ?? []) terms.set(row.ticker, { event, market: spec.market, tenor: spec.tenor, settleMs: (e as TapeEvent).settleMs, kind: row.kind, lower: row.lower, upper: row.upper, result: row.result });
    }
    const out = new Set(tape.ladders.leftOut.map((x) => x.event));
    for (const [ticker, t] of [...terms]) if (out.has(t.event)) terms.delete(ticker);
    stream = await replayStream(recorded(), terms, inputs);
    // a ladder settled away from the index is left out of the stream's replay as it is of the tape's
    stream.ladders.leftOut.push(...tape.ladders.leftOut.filter((x) => eventsSeen.has(x.event)));
  }

  return {
    builtAt: new Date(opts.nowMs).toISOString(),
    tookMs: Date.now() - t0,
    days: days.map((d) => d.day),
    paper: REPLAY_PAPER,
    tape,
    stream,
    streamOff: stream ? null : (opts.streamOff ?? "No stream was recorded on these days."),
    notes: [...REPLAY_NOTES, ...notes],
  };
}

export type ReplayView = { state: "ready"; replay: IndexReplay; ageSec: number; refreshing: boolean } | { state: "reading"; since: string; progress: string } | { state: "failed"; error: string };

const KEEP_MS = 3_600_000;
const RETRY_MS = 120_000;

/** The replay, built off the request and kept an hour. One build at a time. */
export class ReplayKeeper {
  private kept: { replay: IndexReplay; atMs: number } | null = null;
  private running: { sinceMs: number; progress: string } | null = null;
  private failed: { error: string; atMs: number } | null = null;
  pending: Promise<void> | null = null;

  constructor(private readonly opts: Omit<ReplayBuildOptions, "nowMs" | "progress" | "streamOff"> & { clock?: () => number; log?: (line: string) => void; keepMs?: number; streamOff?: () => string | null }) {}

  view(): ReplayView {
    const clock = this.opts.clock ?? Date.now;
    const nowMs = clock();
    const fresh = this.kept !== null && nowMs - this.kept.atMs <= (this.opts.keepMs ?? KEEP_MS);
    const failedNow = this.failed && nowMs - this.failed.atMs < RETRY_MS ? this.failed : null;
    if (!this.running && !fresh && !failedNow) {
      this.running = { sinceMs: nowMs, progress: "Starting." };
      const log = this.opts.log ?? ((line: string) => console.log(line));
      this.pending = buildReplay({
        ...this.opts,
        nowMs,
        streamOff: this.opts.streamOff?.() ?? null,
        progress: (words) => {
          if (this.running) this.running.progress = words;
        },
      })
        .then(
          (replay) => {
            this.kept = { replay, atMs: clock() };
            this.failed = null;
            log(`[indexes] replay built over ${replay.days.length} days in ${Math.round(replay.tookMs / 1000)}s: ${replay.tape.trades} trades on ${replay.tape.ladders.used} ladders${replay.stream ? `, ${replay.stream.windows} windows on the stream` : ""}`);
          },
          (err) => {
            this.failed = { error: String((err as Error)?.message ?? err).slice(0, 200), atMs: clock() };
            log(`[indexes] the replay could not be built: ${this.failed.error}`);
          },
        )
        .finally(() => {
          this.running = null;
          this.pending = null;
        });
    }
    if (this.kept) return { state: "ready", replay: this.kept.replay, ageSec: Math.max(0, Math.round((nowMs - this.kept.atMs) / 1000)), refreshing: Boolean(this.running) };
    if (this.running) return { state: "reading", since: new Date(this.running.sinceMs).toISOString(), progress: this.running.progress };
    return { state: "failed", error: failedNow?.error ?? "The read did not start." };
  }
}
