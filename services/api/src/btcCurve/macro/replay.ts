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
 * WHAT THE PRICE UNDER IT IS, AND IS NOT. Best first: a trading firm's own futures ticks for
 * the day, when a file of them has been sent (ticks.ts); the index as read every few seconds
 * while the stream recorded; the close of the last one-minute index bar. The last two are
 * stand-ins. A window shorter than the gap between two prices cannot be told from one that
 * long, and a Kalshi price that moved because the index moved inside that gap reads here as
 * outside the band when it was not. `priceAge` measures how much that costs, and every result
 * says which price it was worked off. Nothing is tuned to a result worked off a stand-in.
 *
 * WHAT OPENS A WINDOW. On the stream a window opens either because the price moved and
 * Kalshi's quote stayed where it was (the stale quote a fast engine is after) or because the
 * quote itself was put outside the band. The two are counted apart. With ticks the replay can
 * also be run with the price moving on futures trades alone and not on quotes: a trade is the
 * public form of the fill a firm hears first.
 *
 * HEDGED. Each price taken is also graded with its futures offset on: the contract's move for
 * one index point at the moment it was taken, times the index's move from then to the
 * settlement, taken off. A day that went one way then drops out of the result. The offset is
 * set once and held; no futures cost is counted.
 *
 * RESTING. Taking pays Kalshi's fee and needs a price that is wrong. The other way to trade the
 * same fair price is to leave orders at the edges of the band and be taken. On the stream that
 * is worked beside the takings, on the same record and the same index price (RestBook): a bid
 * just under the band and an offer just over it on every contract, moved when the band moves,
 * filled only by what the record shows could have filled them. It is worked for an engine that
 * moves its orders at once and for ones that take a tenth of a second and a second to.
 *
 * QUOTING. Those orders are each judged alone. They are also run as one book, the way a firm
 * that quotes holds them: a position limit on each contract, a loss limit on each ladder, a
 * lean against what is held, a book that only ever joins Kalshi's best price beside the ones
 * that may better it, and one futures position for each market held against the whole book and
 * paid for (quote.ts for the quote, quoteLedger.ts for the book and its hedge). A fill is
 * hedged from the first price after it, never at one already known when it was filled.
 *
 * A DAY AT A TIME. The stream is replayed one recorded day at a time into a form that holds
 * every window, every order filled and each book's day before any of it is summed (StreamDay).
 * That form is kept on disk with a hash of all it was worked from, and read back when the
 * hash is the same, so a replay over many days replays only the days that changed.
 *
 * Paper throughout: no order was placed. A contract is taken once, at the price that was
 * there, and held to settlement after Kalshi's taker fee.
 *
 * A ladder Kalshi settled away from the index (more than SETTLE_CHECK of it from the index's
 * own last minute) is left out and named: nothing about pricing is learned from it.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, pipeline } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { createGunzip, gunzipSync, gzipSync } from "node:zlib";
import { kalshiBase } from "../../eventCollar/kalshiPublic";
import { takerFeeCents } from "../analytics";
import { listDayFiles, readLines, readablePath, type DayFile } from "../dayFiles";
import { fetchFeeTheta } from "../kalshiLadders";
import { ASSETS, etParts, etToUtcMs } from "./contracts";
import { HALF_LIFE_MIN, MINUTE_SWING_SHARE, MINUTE_SYMBOLS, MinuteIndex, PRIOR_DAYS, PRIOR_MIN_MOVES, PRIOR_WEIGHT_MIN, mergeBars, minuteMove, readMinuteBars, type MinuteBars, type MinuteRate } from "./minutes";
import { clockUnits } from "./model";
import { READER_NAME, pricesBase } from "./prices";
import { bandOf, chanceOf, deltaOf, quoteOf, type FairBand, type Quote, type QuoteRules, type QuoteSide } from "./quote";
import { QuoteLedger, type FuturesSpec, type LedgerDay, type LedgerTerms } from "./quoteLedger";
import type { BookTop, StreamLine } from "./stream";
import { TickBook, TickParser, TickStore, gapCheck, lastAt, type PriceSeries, type TickFile, type TickSource, type TickTrigger } from "./ticks";
import type { AssetId } from "./types";

/** trading days replayed when a call does not say, and the most it may ask for */
export const REPLAY_DAYS = 15;
export const REPLAY_DAYS_MAX = 20;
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
export const TICK_MAX_AGE_MS = 60_000;
export const BAR_MAX_AGE_MS = 180_000;
const FEE_FALLBACK = 0.07;
/** prices taken that a replay lists when it is not told how many: the newest */
export const TRADES_LISTED = 200;
/** the most a replay built for the operator's view keeps, so its list can be sorted, filtered and downloaded whole */
export const TRADES_KEPT = 60_000;
/** Kalshi's settlement value counts as the minute's close when it is within this of it, index points: the cent both are given to */
export const SETTLE_EXACT_POINTS = 0.0051;
const CACHE_KEEP_MS = 45 * 86_400_000;
/** the price source keeps one-minute bars this far back and no further */
const BARS_REACH_MS = 29 * 86_400_000;
/** a contract counts as near the money while Kalshi's own middle price is between this and its mirror, cents */
export const NEAR_MONEY_CENTS = 20;

/** Lets the service's own loops run: a long replay must not hold up the readings or the stream. */
class Pause {
  private last = Date.now();
  private n = 0;
  async take(): Promise<void> {
    this.n += 1;
    if (this.n % 64 !== 0 || Date.now() - this.last < 20) return;
    await new Promise<void>((r) => setImmediate(r));
    this.last = Date.now();
  }
}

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

// what a contract is worth, its offset and its quote are worked in quote.ts, which reads no clock and no file
export { chanceOf, deltaOf };

/** The fair price and its band: the swing a quarter either way and the price one standard move of its own age either way. */
export function fairBand(row: Terms, price: number, sd: number, ageMove: number): FairBand {
  return bandOf(row, price, sd, ageMove, MINUTE_SWING_SHARE);
}

/** Where the futures offset goes on: the index price it is put on at, and half the future's spread (a share of the price) paid to get it. */
interface OffsetEntry {
  price: number;
  u: number;
}

/**
 * The first price to come after a taking, which is where its offset can be put on: the next
 * futures tick, else the close of the minute under way. Never the price the taking was judged
 * on: that one is already past, and on a price a minute old it is the very move that made the
 * contract look cheap, so an offset booked there would be paid for a move nobody could trade.
 * Null when the settlement comes first, and the taking then stands with no offset.
 */
function offsetEntry(ticks: PriceSeries | null, idx: MinuteIndex | undefined, atMs: number, settleMs: number): OffsetEntry | null {
  if (ticks) {
    let i = lastAt(ticks.t, atMs) + 1;
    while (i < ticks.t.length && ticks.t[i] <= atMs) i += 1;
    if (i < ticks.t.length && ticks.t[i] < settleMs && ticks.t[i] - atMs <= TICK_MAX_AGE_MS) return { price: ticks.p[i], u: ticks.u[i] };
  }
  const bar = idx?.next(atMs) ?? null;
  return bar && bar.atMs < settleMs && bar.atMs - atMs <= BAR_MAX_AGE_MS ? { price: bar.price, u: 0 } : null;
}

/**
 * Cents a contract with the offset on: what the contract made, less what its offset lost as the
 * index moved from where the offset went on to the settlement, less half the future's spread
 * where that is known.
 */
function hedgedCents(side: "buy" | "sell", cents: number, delta: number, entry: OffsetEntry | null, settledOn: number | null): number | null {
  if (settledOn === null) return null;
  if (!entry) return cents;
  const offset = 100 * delta * (settledOn - entry.price);
  return (side === "buy" ? cents - offset : cents + offset) - 100 * Math.abs(delta) * entry.u * entry.price;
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
  /** the days the ladders fell on, and the same error worked over days: ladders of one day share its market, so this is the wider and the safer of the two; null with fewer than two days */
  days: number;
  centsSeByDay: number | null;
  /** dollars at REPLAY_CLIP contracts a price at the most, and how far that sum may be off */
  dollarsAtClip: number;
  dollarsSe: number | null;
  /** the same with each contract's futures offset on, so the day's direction drops out; null when a settlement value was missing */
  hedged: { centsEach: number; centsSe: number | null; centsSeByDay: number | null; dollarsAtClip: number; dollarsSe: number | null } | null;
}

/** The error to judge a result by: the wider of the one over ladders and the one over days. */
export const widerError = (c: { centsSe: number | null; centsSeByDay: number | null }): number | null => (c.centsSe === null ? null : Math.max(c.centsSe, c.centsSeByDay ?? 0));

/** The day a ladder settles on, from its name (KXINXU-26DEC08H1100 gives 26DEC08). */
const dayOfEvent = (event: string): string => (event.split("-")[1] ?? event).slice(0, 7);

class TakeSum {
  n = 0;
  won = 0;
  cents = 0;
  dollars = 0;
  readonly events = new Map<string, { n: number; cents: number; dollars: number }>();
  private readonly byDay = new Map<string, { n: number; cents: number }>();
  private readonly offset: TakeSum | null;
  private unhedged = 0;

  constructor(withHedge = true) {
    this.offset = withHedge ? new TakeSum(false) : null;
  }

  add(event: string, cents: number, contracts: number, hedged: number | null = null): void {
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
    const day = dayOfEvent(event);
    const d = this.byDay.get(day);
    if (d) {
      d.n += 1;
      d.cents += cents;
    } else this.byDay.set(day, { n: 1, cents });
    if (hedged === null) this.unhedged += 1;
    else this.offset?.add(event, hedged, contracts);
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
    const days = this.byDay.size;
    let devDay = 0;
    for (const d of this.byDay.values()) devDay += (d.cents - mean * d.n) ** 2;
    const h = this.offset && !this.unhedged ? this.offset.line() : null;
    return {
      taken: this.n,
      ladders: g,
      won: r4(this.won / this.n),
      centsEach: r2(mean),
      centsSe: g > 1 ? r2(Math.sqrt((g / (g - 1)) * dev) / this.n) : null,
      days,
      centsSeByDay: days > 1 ? r2(Math.sqrt((days / (days - 1)) * devDay) / this.n) : null,
      dollarsAtClip: Math.round(this.dollars),
      dollarsSe: g > 1 ? Math.round(Math.sqrt((g / (g - 1)) * devDollars)) : null,
      hedged: h ? { centsEach: h.centsEach, centsSe: h.centsSe, centsSeByDay: h.centsSeByDay, dollarsAtClip: h.dollarsAtClip, dollarsSe: h.dollarsSe } : null,
    };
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
/** A market and a kind of contract as every table names them: "S&P 500, 15 minute". */
export const cutName = (market: AssetId, tenor: ReplayKind): string => `${marketName(market)}, ${KIND_WORD[tenor]}`;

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
  /** the market and kind of contract, as the tables name it */
  kind: string;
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
  /** the same with the futures offset on */
  hedgedCents: number | null;
}

/** How near Kalshi's settlement values were to the close of the index's one-minute bar ending at the settlement, for one kind of contract. */
export interface SettleLine {
  name: string;
  ladders: number;
  /** the share settled on that close to the cent, and within half an index point of it */
  exact: number;
  withinHalfPoint: number;
  /** how far off, index points: the middle ladder and the furthest */
  medianOffPoints: number;
  worstOffPoints: number;
}

export interface TapeReplay {
  ladders: { asked: number; settled: number; used: number; leftOut: LeftOut[] };
  /** every settled ladder with a settlement value and a bar for its last minute, the ones left out among them */
  settlement: SettleLine[];
  trades: number;
  contracts: number;
  /** the fair price against the price traded, on every trade */
  fair: { all: FairLine | null; byKind: Array<{ name: string } & FairLine>; byTimeLeft: Array<{ timeLeft: string } & FairLine> };
  /** how often the fair price was worked off a futures tick, and how often off the minute bar */
  priceFrom: { ticks: number; minuteBar: number };
  /** the same comparison by the price under the fair price: a futures tick where there is one, then the minute bar made older. What an older price costs */
  priceAge: Array<{ price: "tick" | "bar"; olderBySec: number; byKind: Array<{ name: string } & FairLine> }>;
  /** the trades where the taker's price was outside the band after the fee: had we been first, that price was ours */
  taken: { all: TakeLine | null; buy: TakeLine | null; sell: TakeLine | null; byKind: Array<{ name: string } & TakeLine>; byTimeLeft: Array<{ timeLeft: string } & TakeLine>; byDay: Array<{ day: string } & TakeLine> };
  /** how the days leaned: over every trade in contracts that pay above a level, the mean price traded and the share that paid */
  lean: { trades: number; meanPriceCents: number; paidPct: number } | null;
  /** the newest trades taken, newest first, and whether that is every one of them */
  list: TapeTrade[];
  listIsAll: boolean;
}

export interface ReplayInputs {
  bars: Map<AssetId, MinuteIndex>;
  /** Kalshi's taker fee coefficient by series */
  feeOf?: (series: string) => number;
  /** a firm's own ticks for these days, as index prices (ticks.ts); without them the stand-ins are used */
  ticks?: Pick<TickBook, "series">;
}

interface Priced {
  band: { p: number; lo: number; hi: number };
  ageMs: number;
  /** the index price the band was worked off, and one standard move from then to the settlement */
  price: number;
  sd: number;
}

const PRICE_AGES_SEC = [0, 60, 180, 600] as const;

/** The trade tape replayed: every trade of the final hour against the fair price at that moment. */
export async function replayTape(events: Iterable<TapeEvent> | AsyncIterable<TapeEvent>, inputs: ReplayInputs, asked?: number, listed: number = TRADES_LISTED): Promise<TapeReplay> {
  const keep = Math.max(1, Math.floor(listed));
  const rates = new Rates(inputs.bars);
  const feeOf = inputs.feeOf ?? (() => FEE_FALLBACK);
  const fairAll = new FairSum();
  const fairKind = keyed(() => new FairSum());
  const fairLeft = keyed(() => new FairSum());
  const onTick = keyed(() => new FairSum());
  const onBar = PRICE_AGES_SEC.map((sec) => ({ sec, byKind: keyed(() => new FairSum()) }));
  const takeAll = new TakeSum();
  const takeSide = { buy: new TakeSum(), sell: new TakeSum() };
  const takeKind = keyed(() => new TakeSum());
  const takeLeft = keyed(() => new TakeSum());
  const takeDay = keyed(() => new TakeSum());
  const settledOff = keyed(() => [] as number[]);
  const leftOut: LeftOut[] = [];
  let list: TapeTrade[] = [];
  let dropped = false;
  const from = { ticks: 0, minuteBar: 0 };
  const pause = new Pause();
  let settled = 0;
  let used = 0;
  let trades = 0;
  let contracts = 0;
  const lean = { n: 0, price: 0, paid: 0 };

  for await (const e of events) {
    settled += 1;
    const idx = inputs.bars.get(e.market);
    const lastBar = idx?.last(e.settleMs) ?? null;
    if (lastBar && e.value !== null && e.settleMs - lastBar.atMs <= BAR_MAX_AGE_MS) settledOff.of(cutName(e.market, e.tenor)).push(Math.abs(e.value - lastBar.price));
    const problem = settlementProblem(e, idx);
    if (problem || !idx) {
      if (problem) leftOut.push(problem);
      continue;
    }
    used += 1;
    const theta = feeOf(e.event.split("-")[0]);
    const name = cutName(e.market, e.tenor);
    const day = new Date(e.settleMs).toISOString().slice(0, 10);
    const ticks: PriceSeries | null = inputs.ticks?.series(e.market, day, "quotes") ?? inputs.ticks?.series(e.market, day, "trades") ?? null;
    /** the fair price of a row at `ms` off the newest bar closed `olderMs` before it; null when there is no such bar */
    const barAt = (row: TapeRow, ms: number, olderMs: number): Priced | null => {
      const bar = idx.last(ms - olderMs);
      if (!bar || ms - olderMs - bar.atMs > BAR_MAX_AGE_MS) return null;
      const rate = rates.at(e.market, bar.atMs);
      if (!rate) return null;
      const sd = minuteMove(rate, ms, e.settleMs, e.market);
      return { band: fairBand(row, bar.price, sd, minuteMove(rate, bar.atMs, ms, e.market)), ageMs: ms - bar.atMs, price: bar.price, sd };
    };
    /** the same off the newest futures tick, when the day has ticks */
    const tickAt = (row: TapeRow, ms: number): Priced | null => {
      if (!ticks) return null;
      const at = lastAt(ticks.t, ms);
      if (at < 0 || ms - ticks.t[at] > TICK_MAX_AGE_MS) return null;
      const rate = rates.at(e.market, Math.floor(ms / 60_000) * 60_000);
      if (!rate) return null;
      const sd = minuteMove(rate, ms, e.settleMs, e.market);
      // the index is known from a future to half its spread: the band is that much wider either way
      return { band: fairBand(row, ticks.p[at], sd, minuteMove(rate, ticks.t[at], ms, e.market) + ticks.u[at]), ageMs: ms - ticks.t[at], price: ticks.p[at], sd };
    };
    for (const row of e.rows) {
      for (const [ms, priceCents, qty, taker] of row.trades) {
        const left = e.settleMs - ms;
        if (left < REPLAY_TO_LEFT_MS || left > REPLAY_FROM_LEFT_MS || !(priceCents > 0 && priceCents < 100)) continue;
        await pause.take();
        const live = tickAt(row, ms);
        const bar = barAt(row, ms, 0);
        const now = live ?? bar;
        if (!now) continue;
        if (live) from.ticks += 1;
        else from.minuteBar += 1;
        trades += 1;
        contracts += qty;
        const bucket = timeLeftOf(left);
        for (const sum of [fairAll, fairKind.of(name), fairLeft.of(bucket)]) sum.add(e.event, now.band.p, priceCents / 100, row.result, qty);
        if (live) onTick.of(name).add(e.event, live.band.p, priceCents / 100, row.result, qty);
        for (const a of onBar) {
          const older = a.sec === 0 ? bar : barAt(row, ms, a.sec * 1000);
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
        const hedged = hedgedCents(hit.side, cents, deltaOf(row, now.price, now.sd), offsetEntry(live ? ticks : null, idx, ms, e.settleMs), e.value);
        for (const sum of [takeAll, takeSide[hit.side], takeKind.of(name), takeLeft.of(bucket), takeDay.of(day)]) sum.add(e.event, cents, qty, hedged);
        list.push({ at: new Date(ms).toISOString(), ticker: row.ticker, kind: name, side: hit.side, priceCents: hit.priceCents, fairCents: r2(now.band.p * 100), lowCents: r2(now.band.lo * 100), highCents: r2(now.band.hi * 100), feeCents: r2(hit.feeCents), contracts: qty, secondsLeft: Math.round(left / 1000), priceAgeSec: Math.round(now.ageMs / 100) / 10, paid: row.result, cents: r2(cents), hedgedCents: hedged === null ? null : r2(hedged) });
        // only the newest are listed: the rest are in the sums
        if (list.length >= keep * 2 + 512) {
          list = list.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, keep);
          dropped = true;
        }
      }
    }
  }
  const lines = <T extends object>(k: { map: Map<string, { line(): T | null }> }, label: "name" | "timeLeft" | "day", order?: readonly string[]): any[] =>
    [...k.map]
      .sort(([a], [b]) => (order ? order.indexOf(a) - order.indexOf(b) : a.localeCompare(b)))
      .flatMap(([key, sum]) => {
        const line = sum.line();
        return line ? [{ [label]: key, ...line }] : [];
      });
  return {
    ladders: { asked: asked ?? settled, settled, used, leftOut },
    settlement: [...settledOff.map]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, off]) => ({ name, ladders: off.length, exact: r4(off.filter((d) => d <= SETTLE_EXACT_POINTS).length / off.length), withinHalfPoint: r4(off.filter((d) => d <= 0.5).length / off.length), medianOffPoints: r2(median(off)), worstOffPoints: r2(Math.max(...off)) })),
    trades,
    contracts: Math.round(contracts),
    fair: { all: fairAll.line(), byKind: lines(fairKind, "name"), byTimeLeft: lines(fairLeft, "timeLeft", TIME_LEFT) },
    priceFrom: from,
    priceAge: [...(from.ticks ? [{ price: "tick" as const, olderBySec: 0, byKind: lines(onTick, "name") }] : []), ...onBar.map((a) => ({ price: "bar" as const, olderBySec: a.sec, byKind: lines(a.byKind, "name") }))],
    taken: { all: takeAll.line(), buy: takeSide.buy.line(), sell: takeSide.sell.line(), byKind: lines(takeKind, "name"), byTimeLeft: lines(takeLeft, "timeLeft", TIME_LEFT), byDay: lines(takeDay, "day") },
    lean: lean.n ? { trades: lean.n, meanPriceCents: r2(lean.price / lean.n), paidPct: r2((100 * lean.paid) / lean.n) } : null,
    list: list.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, keep),
    listIsAll: !dropped && list.length <= keep,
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
  /** the value Kalshi settled on, for the offset; hedged figures are left out without it */
  value?: number | null;
}

/** What put a price outside the band: the index price moved and the quote stayed, or the quote itself changed. */
export type OpenedBy = "price" | "book";

export interface StreamWindow {
  from: string;
  ticker: string;
  /** the market and kind of contract, as the tables name it */
  kind: string;
  side: "buy" | "sell";
  openedBy: OpenedBy;
  /** how long the price stood outside the band, seconds: every spell of it added up, until Kalshi's price changed */
  seconds: number;
  /** how long Kalshi's price stood from the moment it was first outside the band, seconds */
  quoteSeconds: number;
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
  hedgedCents: number | null;
}

/** How long windows stood, over the ones seen to end. */
export interface StoodLine {
  ended: number;
  medianSec: number;
  p90Sec: number;
  under1Sec: number;
  from1To10Sec: number;
  from10To60Sec: number;
  over60Sec: number;
}

/** how long after a window opens it is asked whether the price can still be taken: what an engine's round trip has to beat */
export const STILL_AFTER_MS = [1, 10, 100, 1000, 10_000] as const;

/** Of the windows whose fate that long after they opened is on the record, the share where the price was still there and still outside the band. */
export interface StillLine {
  afterMs: number;
  known: number;
  share: number | null;
}

/** Kalshi's own book in the final hour, on contracts near the money: needs no index price. */
export interface BookLine {
  name: string;
  contracts: number;
  /** contract-hours of book seen in the final hour, and the share of it two-sided with a middle price near the money */
  hours: number;
  nearShare: number;
  /** over that near-the-money time, weighted by how long each stood */
  spreadMedianCents: number | null;
  spreadMeanCents: number | null;
  bidSizeMedian: number | null;
  offerSizeMedian: number | null;
  /** changes of the best bid or offer price, a contract a minute */
  priceChangesAMinute: number | null;
  /** how long one pair of best prices stood before either changed, the middle one, seconds */
  quoteLifeMedianSec: number | null;
}

export interface StreamReplay {
  /** lines read, and what they were */
  lines: number;
  bookChanges: number;
  tradesSeen: number;
  holes: number;
  contractsWatched: number;
  ladders: { seen: number; used: number; leftOut: LeftOut[] };
  /** what moved the price when it came from a firm's ticks: its quotes or its trades; null when no tick was used */
  trigger: TickTrigger | null;
  /** how often the fair price was worked off a futures tick, off an index price recorded with the stream, and off the minute bar */
  priceFrom: { ticks: number; recorded: number; minuteBar: number; medianAgeSec: number | null };
  book: BookLine[];
  windows: number;
  /** how long a price outside the band stood, seconds, over the windows that were seen to end */
  stood: StoodLine | null;
  /** could the price still be taken a given time after the window opened */
  still: StillLine[];
  medianContracts: number | null;
  taken: { all: TakeLine | null; buy: TakeLine | null; sell: TakeLine | null; byKind: Array<{ name: string } & TakeLine>; byTimeLeft: Array<{ timeLeft: string } & TakeLine>; byDay: Array<{ day: string } & TakeLine> };
  /** how long a price outside the band stood, for each kind of contract */
  stoodByKind: Array<{ name: string; windows: number; stood: StoodLine | null; medianContracts: number | null }>;
  /** the windows by what opened them */
  byOpener: Array<{ openedBy: OpenedBy; stood: StoodLine | null; still: StillLine[]; medianContracts: number | null; taken: TakeLine | null }>;
  /** orders left resting at the edges of the band on the same record, for each speed of moving them (REST_DELAYS_MS) */
  resting: RestLine[];
  /** the same orders run as one book, with limits, a lean and one futures hedge (QUOTE_BOOKS, QUOTE_RULES) */
  quoting: QuoteLine[];
  /** the newest windows, newest first, and whether that is every one of them */
  list: StreamWindow[];
  listIsAll: boolean;
}

interface OpenWindow {
  startMs: number;
  side: "buy" | "sell";
  openedBy: OpenedBy;
  priceCents: number;
  feeCents: number;
  band: { p: number; lo: number; hi: number };
  contracts: number;
  fewest: number;
  traded: number;
  left: number;
  ageMs: number;
  /** what the fair price was worked off: a firm's tick, the index recorded with the stream, the minute bar */
  from: "tick" | "recorded" | "bar";
  /** where its offset goes on (the first price after it opened; null when the settlement came first) and the contract's move for one index point */
  entry: OffsetEntry | null;
  delta: number;
  /** outside the band now, since when, and for how long in all before that */
  outside: boolean;
  sinceMs: number;
  outsideMs: number;
  /** whether it could be taken at each of STILL_AFTER_MS after it opened, as far as those moments have passed */
  still: Array<0 | 1>;
}

/** How a window ended: Kalshi's price changed, the contract's replayed life ran out, or the record broke off under it. */
type Ended = "gone" | "over" | "cut";

class StillSum {
  private readonly known = STILL_AFTER_MS.map(() => 0);
  private readonly yes = STILL_AFTER_MS.map(() => 0);
  add(still: Array<0 | 1>): void {
    still.forEach((v, i) => {
      this.known[i] += 1;
      this.yes[i] += v;
    });
  }
  lines(): StillLine[] {
    return STILL_AFTER_MS.map((afterMs, i) => ({ afterMs, known: this.known[i], share: this.known[i] ? r4(this.yes[i] / this.known[i]) : null }));
  }
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

const stoodOf = (ms: number[]): StoodLine | null => {
  if (!ms.length) return null;
  const sorted = [...ms].sort((a, b) => a - b);
  const share = (lo: number, hi: number): number => r4(ms.filter((x) => x >= lo && x < hi).length / ms.length);
  return { ended: sorted.length, medianSec: Math.round(median(sorted) / 10) / 100, p90Sec: Math.round(sorted[Math.min(sorted.length - 1, Math.floor(0.9 * sorted.length))] / 10) / 100, under1Sec: share(0, 1000), from1To10Sec: share(1000, 10_000), from10To60Sec: share(10_000, 60_000), over60Sec: share(60_000, Infinity) };
};

/** Values with weights, kept as a count for each value: the middle one by weight, and the mean. */
class Weighted {
  private readonly by = new Map<number, number>();
  private total = 0;
  private sum = 0;
  add(value: number, weight: number): void {
    this.by.set(value, (this.by.get(value) ?? 0) + weight);
    this.total += weight;
    this.sum += value * weight;
  }
  median(): number | null {
    if (!(this.total > 0)) return null;
    let run = 0;
    for (const [value, weight] of [...this.by].sort((a, b) => a[0] - b[0])) {
      run += weight;
      if (run >= this.total / 2) return value;
    }
    return null;
  }
  mean(): number | null {
    return this.total > 0 ? this.sum / this.total : null;
  }
  raw(): WeightedRaw {
    return { by: [...this.by], total: this.total, sum: this.sum };
  }
  merge(r: WeightedRaw): void {
    for (const [value, weight] of r.by) this.by.set(value, (this.by.get(value) ?? 0) + weight);
    this.total += r.total;
    this.sum += r.sum;
  }
}

const twoFigures = (v: number): number => (v > 0 ? Number(v.toPrecision(2)) : 0);

class BookSum {
  readonly tickers = new Set<string>();
  /** contracts of days added from what was kept: a contract belongs to one day */
  private others = 0;
  seenMs = 0;
  nearMs = 0;
  changes = 0;
  readonly spread = new Weighted();
  readonly bid = new Weighted();
  readonly offer = new Weighted();
  readonly life = new Weighted();

  line(name: string): BookLine {
    const life = this.life.median();
    const spread = this.spread.mean();
    return {
      name,
      contracts: this.tickers.size + this.others,
      hours: r2(this.seenMs / 3_600_000),
      nearShare: this.seenMs > 0 ? r4(this.nearMs / this.seenMs) : 0,
      spreadMedianCents: this.spread.median(),
      spreadMeanCents: spread === null ? null : r2(spread),
      bidSizeMedian: this.bid.median(),
      offerSizeMedian: this.offer.median(),
      priceChangesAMinute: this.nearMs > 0 ? r2(this.changes / (this.nearMs / 60_000)) : null,
      quoteLifeMedianSec: life === null ? null : twoFigures(life / 1000),
    };
  }

  raw(name: string): RawBook {
    return { name, contracts: this.tickers.size + this.others, seenMs: this.seenMs, nearMs: this.nearMs, changes: this.changes, spread: this.spread.raw(), bid: this.bid.raw(), offer: this.offer.raw(), life: this.life.raw() };
  }
  merge(r: RawBook): void {
    this.others += r.contracts;
    this.seenMs += r.seenMs;
    this.nearMs += r.nearMs;
    this.changes += r.changes;
    this.spread.merge(r.spread);
    this.bid.merge(r.bid);
    this.offer.merge(r.offer);
    this.life.merge(r.life);
  }
}

const nearMoney = (top: BookTop): boolean => {
  if (!(top.bidQty >= 1 && top.askQty >= 1 && top.bidCents > 0 && top.askCents < 100 && top.askCents >= top.bidCents)) return false;
  const middle = (top.bidCents + top.askCents) / 2;
  return middle >= NEAR_MONEY_CENTS && middle <= 100 - NEAR_MONEY_CENTS;
};

/* ---- orders left resting at the edges of the band ---- */

/** how long after the band moves a resting order is still where it was, ms: an engine's round trip to cancel one order and place the next */
export const REST_DELAYS_MS = [0, 100, 1000] as const;
/**
 * When Kalshi's best price falls away from under a resting order, the trade that emptied the level
 * may be written a moment after the book that shows it empty. A trade at the order's price this
 * soon after is still counted against the contracts that stood ahead of it.
 */
export const REST_QUEUE_GRACE_MS = 1000;

/** Orders left resting at the edges of the band over the recorded stream, for one speed of moving them. */
export interface RestLine {
  delayMs: number;
  /** orders placed, and the ones filled in whole or in part */
  placed: number;
  filled: number;
  /** contracts filled, REPLAY_CLIP an order at the most */
  contracts: number;
  /** of the orders filled: the share placed at a better price than Kalshi's best, and the share filled by a price that came through them (a trade past the order, or Kalshi's other side arriving at it) */
  improvedShare: number | null;
  throughShare: number | null;
  /** from placing to the first fill, the middle order, seconds */
  waitMedianSec: number | null;
  /** the orders filled, held to settlement with no fee: `taken` counts orders, and the dollars are at the contracts filled */
  all: TakeLine | null;
  buy: TakeLine | null;
  sell: TakeLine | null;
  byKind: Array<{ name: string } & TakeLine>;
}

export const REST_RULES: readonly string[] = [
  `On each contract with a fair price between ${REPLAY_MIN_FAIR_CENTS} and ${100 - REPLAY_MIN_FAIR_CENTS} cents, a bid is left at the highest whole cent at least ${REPLAY_MIN_PAST_CENTS} cents under the band and an offer at the lowest whole cent that far over it, ${REPLAY_CLIP} contracts each. An order that would trade at once is not placed: that is a taking, and it is counted there.`,
  "An order is filled only by what the record shows. A trade past its price fills it. A trade at its price fills it after the contracts that stood ahead of it: none when it was the best price, all of Kalshi's size at that price when it joined, and with nobody ahead assumed to cancel. Under Kalshi's best price the queue is not on the record, so there it is filled only by a trade past it. When Kalshi's other side arrives at or through the order, it is filled up to that size.",
  "The order moves when the band moves to another whole cent. That takes no time at all on the first line, a tenth of a second on the second and a second on the third: until then the old order stands and can be filled. An order filled in full is not placed again until its price changes.",
  "No fee is counted on a resting order: Kalshi's public listing gives these series its plain fee type, which charges the side that takes. That is read off the listing and not confirmed with Kalshi.",
  "Nobody else reacts to our order. On Kalshi they would: a bid that improves the best price is seen, and other orders move. Position is not capped: every fill is held to settlement, with and without its futures offset.",
];

/** The plain resting orders: the edge of the band, no lean and no limit. */
const PLAIN_RULES: QuoteRules = { minPastCents: REPLAY_MIN_PAST_CENTS, minFairCents: REPLAY_MIN_FAIR_CENTS, size: REPLAY_CLIP, maxContracts: Infinity, leanCentsPer100: 0, improve: true };

/** Where the two resting orders of a contract go: whole cents outside the band, and none where it would trade at once. */
export function restPrices(band: FairBand, top: BookTop | undefined): { bid: number | null; offer: number | null } {
  const q = quoteOf(band, top, PLAIN_RULES);
  return { bid: q.bid?.cents ?? null, offer: q.offer?.cents ?? null };
}

/* ---- the same orders run as one book: limits, a lean, and one futures hedge ---- */

/**
 * The replay's own limits for a book of resting orders. They are not anybody's stop numbers and
 * were not chosen off a result: they are small round figures that make the book behave like one
 * (a position has a ceiling, a ladder has a loss it may not pass, a position is leaned against),
 * and a firm's own figures replace them.
 */
export const QUOTE_MAX_CONTRACTS = 300;
export const QUOTE_LEAN_CENTS_PER_100 = 1;
export const QUOTE_MAX_LADDER_LOSS_DOLLARS = 1000;
/** the futures are moved once they are this far from what the book wants, contracts */
export const QUOTE_HEDGE_STEP = 0.75;
/** half a tick of a micro index future, index points: a one-tick market, used where the price is not a future's own quote */
export const QUOTE_HALF_TICK_POINTS = 0.125;
/** fee and commission for one micro future, one way, dollars: an estimate until a firm gives its own */
export const QUOTE_FUTURES_FEE_DOLLARS = 0.62;
export const QUOTE_FUTURES: Record<string, FuturesSpec | undefined> = Object.fromEntries(
  ASSETS.filter((a) => a.id in MINUTE_SYMBOLS).map((a) => [a.id, { name: a.offset.name, dollarsPerPoint: a.offset.dollarsPerUnit, halfSpreadPoints: QUOTE_HALF_TICK_POINTS, feeDollars: QUOTE_FUTURES_FEE_DOLLARS }]),
);
/** the books run: each speed of moving an order with the right to better Kalshi's best price, and one that only ever joins it */
/** a book's dollars a day are a count, not a result, on fewer days than this: the days the stop rule asks for */
export const QUOTE_FEW_DAYS = 10;
export const QUOTE_BOOKS: ReadonlyArray<{ delayMs: number; improve: boolean }> = [
  { delayMs: 0, improve: true },
  { delayMs: 100, improve: true },
  { delayMs: 1000, improve: true },
  { delayMs: 100, improve: false },
];

export const QUOTE_RULES: readonly string[] = [
  `The same orders, run as one book. Orders are sized so that a contract holds ${QUOTE_MAX_CONTRACTS} contracts either way and no more; an order already being cancelled or cut can still be filled, so a slow engine can pass that by less than one order. A ladder that could lose $${QUOTE_MAX_LADDER_LOSS_DOLLARS.toLocaleString("en-US")} at its settlement takes no new risk: only orders that reduce a position are left on it.`,
  `Lean. A position moves both prices ${QUOTE_LEAN_CENTS_PER_100} cent for each 100 contracts held, towards getting rid of it. The side that reduces the position may come in as far as the fair price and no further.`,
  "One line never betters Kalshi's best price: it joins the best bid or offer, behind everyone already there, or sits further back. That is the cautious reading of a book that would react to a better price. The other lines may better it, as the plain orders do.",
  `One futures position is held for each market against the whole book, in whole micro futures, and moved once it is ${QUOTE_HEDGE_STEP} of a contract from what the book wants. A fill is covered from the first index price to come after it and after the engine's delay, never at a price already known when it was filled. Each future moved pays half its spread (the spread measured where the price is a future's own quote, half a tick otherwise) and $${QUOTE_FUTURES_FEE_DOLLARS.toFixed(2)} in fees, which is an estimate. Margin is not counted.`,
  "A contract stops being priced a minute before it settles, or when the record ends: its share of the hedge stays as it was until the settlement and comes off at the settlement value. Each ladder is also credited with the hedge of exactly its own size, with no rounding and no cost, so the result can be worked over ladders as well as over days.",
  "These limits are the replay's own and were not chosen off a result. A firm's own stop numbers replace them. Nobody reacts to our orders here either, and Kalshi's limits on orders and positions are not modelled.",
];

/** One day of one book: what Kalshi's contracts made, what the futures made and cost, and the three together. A day its orders stood and none was filled is a day of nothing. */
export interface QuoteBookDay {
  day: string;
  /** orders filled, and the contracts they were filled for: counted as the book's line counts them, so the days add up to it */
  filled: number;
  contracts: number;
  kalshiDollars: number;
  futuresDollars: number;
  costDollars: number;
  netDollars: number;
}

export interface QuoteBookLine {
  days: number;
  /** ladders with a fill */
  ladders: number;
  kalshiDollars: number;
  futuresDollars: number;
  costDollars: number;
  netDollars: number;
  /** net dollars a day, and how far that may be off over days; null with fewer than two days */
  aDay: { mean: number; se: number | null };
  /** dollars a ladder with the hedge of exactly its size (no rounding, no cost), and how far that may be off over ladders; null when a settlement value was missing */
  aLadder: { mean: number; se: number | null } | null;
  futuresTraded: number;
  mostFutures: number;
  /** the most contracts held on one contract, and the most any ladder could have lost at its settlement, dollars */
  mostHeld: number;
  worstLadderDollars: number;
  byDay: QuoteBookDay[];
}

/** A book of resting orders with limits, a lean and one futures hedge, for one speed of moving an order. */
export interface QuoteLine extends RestLine {
  /** whether its orders may better Kalshi's best price */
  improve: boolean;
  /** null when nothing was filled */
  book: QuoteBookLine | null;
}

interface RestOrder {
  price: number;
  fromMs: number;
  /** when its cancel lands; Infinity while it is wanted */
  untilMs: number;
  /** contracts ahead of it at its price; Infinity under Kalshi's best price, where the queue is not on the record */
  ahead: number;
  /** when Kalshi's best price fell away from under it (Infinity while it has not): REST_QUEUE_GRACE_MS later nothing is ahead */
  clearedMs: number;
  improved: boolean;
  left: number;
  /** a cut in its size on its way to Kalshi: what is left comes down to `cutTo` when it lands (Infinity while there is none) */
  cutTo: number;
  cutMs: number;
  filled: number;
  through: number;
  firstFillMs: number;
  hedgedSum: number;
  hedgedKnown: boolean;
}

interface RestSlot {
  want: number | null;
  live: RestOrder | null;
  next: { price: number; size: number; fromMs: number } | null;
  /** the price of an order filled in full: not placed again until the price wanted changes */
  done: number | null;
  /** the contract's move for one index point, as of the last time it was priced */
  delta: number;
}

type RestSide = "buy" | "sell";
const bestBid = (top: BookTop | undefined): number | null => (top && top.bidQty >= 1 && top.bidCents > 0 && top.bidCents < 100 ? top.bidCents : null);
const bestAsk = (top: BookTop | undefined): number | null => (top && top.askQty >= 1 && top.askCents > 0 && top.askCents < 100 ? top.askCents : null);

/**
 * An order that was filled, as a day keeps it: enough to work every sum again. In order: its
 * ladder (a place in the day's `ladders`), 0 for a bid and 1 for an offer, cents a contract held
 * to settlement, the same with its own futures offset (null when no settlement value is known),
 * contracts filled, 1 when it bettered Kalshi's best price, 1 when a price came through it, and
 * ms from placing to the first fill.
 */
type RawOrder = [ladder: number, side: 0 | 1, cents: number, hedged: number | null, filled: number, improved: 0 | 1, through: 0 | 1, waitMs: number];

/** The resting orders of every contract, for one speed of moving them, and what was filled. */
class RestBook {
  private readonly slots = new Map<string, Record<RestSide, RestSlot>>();
  readonly orders: RawOrder[] = [];
  placed = 0;
  /** contracts whose position changed since they were last quoted: their orders are worked out again */
  readonly moved = new Set<string>();

  constructor(
    readonly delayMs: number,
    readonly rules: QuoteRules,
    private readonly terms: Map<string, StreamTerms>,
    /** where a futures offset can go on after `atMs` */
    private readonly entryAt: (t: StreamTerms, atMs: number) => OffsetEntry | null,
    /** a ladder's place in the day's list of them */
    private readonly ladderOf: (t: StreamTerms) => number,
    /** the book these orders build up, when they are run as one */
    readonly ledger: QuoteLedger | null = null,
  ) {}

  private slot(ticker: string, side: RestSide): RestSlot {
    let both = this.slots.get(ticker);
    if (!both) {
      both = { buy: { want: null, live: null, next: null, done: null, delta: 0 }, sell: { want: null, live: null, next: null, done: null, delta: 0 } };
      this.slots.set(ticker, both);
    }
    return both[side];
  }

  /** An order that is over: what it filled is kept once, as one order. */
  private end(ticker: string, side: RestSide, s: RestSlot): void {
    const o = s.live;
    s.live = null;
    if (!o || !(o.filled > 0)) return;
    const t = this.terms.get(ticker) as StreamTerms;
    const cents = side === "buy" ? 100 * t.result - o.price : o.price - 100 * t.result;
    this.orders.push([this.ladderOf(t), side === "buy" ? 0 : 1, cents, o.hedgedKnown ? o.hedgedSum / o.filled : null, o.filled, o.improved ? 1 : 0, o.through > 0 ? 1 : 0, o.firstFillMs - o.fromMs]);
  }

  private fill(ticker: string, side: RestSide, s: RestSlot, qty: number, atMs: number, through: boolean): void {
    const o = s.live;
    const n = o ? Math.min(o.left, qty) : 0;
    if (!o || !(n > 0)) return;
    const t = this.terms.get(ticker) as StreamTerms;
    const cents = side === "buy" ? 100 * t.result - o.price : o.price - 100 * t.result;
    const hedged = hedgedCents(side, cents, s.delta, this.entryAt(t, atMs), t.value ?? null);
    if (hedged === null) o.hedgedKnown = false;
    else o.hedgedSum += hedged * n;
    if (!(o.filled > 0)) o.firstFillMs = atMs;
    o.filled += n;
    o.left -= n;
    if (through) o.through += n;
    if (this.ledger) {
      this.ledger.fill(ticker, side === "buy", o.price, n, atMs);
      this.moved.add(ticker);
    }
    if (!(o.left > 0)) {
      s.done = o.price;
      this.end(ticker, side, s);
    }
  }

  /** Time passing: a cancel lands, and the order waiting behind it is placed against the book as it stood (`top`). */
  private step(ticker: string, side: RestSide, s: RestSlot, atMs: number, top: BookTop | undefined): void {
    if (s.live && s.live.cutMs <= atMs) {
      s.live.left = Math.min(s.live.left, s.live.cutTo);
      s.live.cutMs = Infinity;
      s.live.cutTo = Infinity;
    }
    if (s.live && s.live.untilMs <= atMs) this.end(ticker, side, s);
    if (!s.next || s.next.fromMs > atMs || s.live) return;
    // nothing on this contract happened since it was due, so the book it meets is the book of that moment
    const { price, size, fromMs } = s.next;
    s.next = null;
    if (price === s.done || !top) return;
    const mine = side === "buy" ? bestBid(top) : bestAsk(top);
    const other = side === "buy" ? bestAsk(top) : bestBid(top);
    // it would trade at once: a taking, counted there
    if (other !== null && (side === "buy" ? price >= other : price <= other)) return;
    const better = mine === null || (side === "buy" ? price > mine : price < mine);
    const ahead = better ? 0 : price === mine ? (side === "buy" ? top.bidQty : top.askQty) : Infinity;
    s.live = { price, fromMs, untilMs: Infinity, ahead, clearedMs: Infinity, improved: better, left: size, cutTo: Infinity, cutMs: Infinity, filled: 0, through: 0, firstFillMs: 0, hedgedSum: 0, hedgedKnown: true };
    this.placed += 1;
  }

  /** The order wanted on one side as of `atMs` (null: none), with the book as it stands. */
  private want(ticker: string, side: RestSide, order: QuoteSide | null, delta: number, atMs: number, top: BookTop | undefined): void {
    const s = this.slot(ticker, side);
    if (s.next || (s.live && (s.live.untilMs !== Infinity || s.live.cutMs !== Infinity))) this.step(ticker, side, s, atMs, top);
    s.delta = delta;
    const price = order?.cents ?? null;
    if (price === s.want) {
      // the same price for fewer contracts is the same order cut down: it keeps its place in the queue, and the cut takes the engine's delay to land
      if (order && s.live && s.live.untilMs === Infinity && order.size < Math.min(s.live.left, s.live.cutTo)) {
        s.live.cutTo = order.size;
        if (s.live.cutMs === Infinity) s.live.cutMs = atMs + this.delayMs;
        if (s.live.cutMs <= atMs) this.step(ticker, side, s, atMs, top);
      }
      if (order && s.next) s.next.size = order.size;
      // wanted and not there (it would have traded at once when its turn came): asked for again
      if (price === null || s.live || s.next || s.done === price) return;
    } else {
      s.want = price;
      s.done = null;
      if (s.live && s.live.untilMs === Infinity) s.live.untilMs = atMs + this.delayMs;
    }
    s.next = order === null ? null : { price: order.cents, size: order.size, fromMs: atMs + this.delayMs };
    this.step(ticker, side, s, atMs, top);
  }

  /** A contract priced again: the bid and the offer its rules leave on it. `plain` is the quote of the plain rules, worked once for every book that follows them. */
  quote(ticker: string, event: string, band: FairBand, delta: number, atMs: number, top: BookTop | undefined, plain?: Quote): void {
    const q = !this.ledger && plain ? plain : quoteOf(band, top, this.rules, this.ledger?.position(ticker) ?? 0, this.ledger?.room(event) ?? true);
    this.ledger?.delta(ticker, delta);
    this.moved.delete(ticker);
    this.want(ticker, "buy", q.bid, delta, atMs, top);
    this.want(ticker, "sell", q.offer, delta, atMs, top);
  }

  /** A contract that can no longer be priced, or whose replayed life is over: its orders come off at once. */
  pull(ticker: string, atMs: number, top: BookTop | undefined): void {
    const both = this.slots.get(ticker);
    if (!both) return;
    for (const side of ["buy", "sell"] as const) {
      const s = both[side];
      // an order that was due and that nothing has touched since was still placed
      this.step(ticker, side, s, atMs, top);
      s.want = null;
      s.next = null;
      s.done = null;
      if (s.live) this.end(ticker, side, s);
    }
    this.moved.delete(ticker);
  }

  pullAll(atMs: number, tops: Map<string, BookTop>): void {
    for (const ticker of this.slots.keys()) this.pull(ticker, atMs, tops.get(ticker));
  }

  /** Kalshi's book on a contract changed from `before` to `top`. */
  book(ticker: string, before: BookTop | undefined, top: BookTop, atMs: number): void {
    const both = this.slots.get(ticker);
    if (!both) return;
    for (const side of ["buy", "sell"] as const) {
      const s = both[side];
      // an order due before this change is placed against the book before it
      this.step(ticker, side, s, atMs, before);
      if (!s.live) continue;
      const other = side === "buy" ? bestAsk(top) : bestBid(top);
      const otherWas = side === "buy" ? bestAsk(before) : bestBid(before);
      // Kalshi's other side newly at or through the order: whoever put it there trades with us first
      if (other !== null && other !== otherWas && (side === "buy" ? other <= s.live.price : other >= s.live.price)) this.fill(ticker, side, s, side === "buy" ? top.askQty : top.bidQty, atMs, true);
      const o = s.live as RestOrder | null;
      if (!o) continue;
      const mine = side === "buy" ? bestBid(top) : bestAsk(top);
      if (mine === null || (side === "buy" ? mine < o.price : mine > o.price)) {
        if (o.ahead > 0 && o.clearedMs === Infinity) o.clearedMs = atMs;
      } else if (mine === o.price && o.ahead === Infinity) {
        // Kalshi's best came to the order's price: everyone there is taken to be ahead of it
        o.ahead = side === "buy" ? top.bidQty : top.askQty;
        o.clearedMs = Infinity;
      }
    }
  }

  /** A trade on the record: a taker who sold fills a resting bid, one who bought a resting offer. */
  trade(ticker: string, taker: "yes" | "no", cents: number, qty: number, atMs: number, top: BookTop | undefined): void {
    const both = this.slots.get(ticker);
    if (!both) return;
    const side: RestSide = taker === "no" ? "buy" : "sell";
    const s = both[side];
    this.step(ticker, side, s, atMs, top);
    const o = s.live;
    if (!o) return;
    if (side === "buy" ? cents < o.price - 0.005 : cents > o.price + 0.005) return this.fill(ticker, side, s, qty, atMs, true);
    if (Math.abs(cents - o.price) >= 0.005) return;
    if (o.clearedMs !== Infinity && atMs - o.clearedMs > REST_QUEUE_GRACE_MS) {
      o.ahead = 0;
      o.clearedMs = Infinity;
    }
    const first = Math.min(o.ahead, qty);
    o.ahead -= first;
    if (qty > first) this.fill(ticker, side, s, qty - first, atMs, false);
  }
}

/** The orders of one speed over every day replayed, summed. */
class RestSum {
  private readonly sumAll = new TakeSum();
  private readonly sumSide = { buy: new TakeSum(), sell: new TakeSum() };
  private readonly sumKind = keyed(() => new TakeSum());
  private placed = 0;
  private filled = 0;
  private contracts = 0;
  private improved = 0;
  private through = 0;
  private readonly waits: number[] = [];

  constructor(readonly delayMs: number) {}

  add(placed: number, orders: readonly RawOrder[], ladders: ReadonlyArray<readonly [event: string, name: string]>): void {
    this.placed += placed;
    for (const [ladder, side, cents, hedged, filled, improved, through, waitMs] of orders) {
      const [event, name] = ladders[ladder];
      for (const sum of [this.sumAll, side === 0 ? this.sumSide.buy : this.sumSide.sell, this.sumKind.of(name)]) sum.add(event, cents, filled, hedged);
      this.filled += 1;
      this.contracts += filled;
      this.improved += improved;
      this.through += through;
      this.waits.push(waitMs);
    }
  }

  line(): RestLine {
    const share = (n: number): number | null => (this.filled ? r4(n / this.filled) : null);
    return {
      delayMs: this.delayMs,
      placed: this.placed,
      filled: this.filled,
      contracts: Math.round(this.contracts),
      improvedShare: share(this.improved),
      throughShare: share(this.through),
      waitMedianSec: this.waits.length ? Math.round(median(this.waits) / 10) / 100 : null,
      all: this.sumAll.line(),
      buy: this.sumSide.buy.line(),
      sell: this.sumSide.sell.line(),
      byKind: [...this.sumKind.map].sort(([a], [b]) => a.localeCompare(b)).flatMap(([name, sum]) => {
        const line = sum.line();
        return line ? [{ name, ...line }] : [];
      }),
    };
  }
}

const meanSe = (xs: number[]): { mean: number; se: number | null } => {
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  if (xs.length < 2) return { mean: r2(mean), se: null };
  let dev = 0;
  for (const x of xs) dev += (x - mean) ** 2;
  return { mean: r2(mean), se: r2(Math.sqrt(dev / (xs.length - 1) / xs.length)) };
};

/** One book over every day replayed. */
class QuoteSum {
  private readonly orders: RestSum;
  private readonly days: QuoteBookDay[] = [];
  private readonly ladders: number[] = [];
  private laddersKnown = true;
  private traded = 0;
  private mostFutures = 0;
  private mostHeld = 0;
  private worstCents = 0;

  constructor(
    readonly delayMs: number,
    readonly improve: boolean,
  ) {
    this.orders = new RestSum(delayMs);
  }

  add(day: string, placed: number, orders: readonly RawOrder[], ladders: ReadonlyArray<readonly [event: string, name: string]>, book: LedgerDay): void {
    this.orders.add(placed, orders, ladders);
    let kalshi = 0;
    let contracts = 0;
    for (const o of orders) contracts += o[4];
    for (const l of book.ladders) {
      kalshi += l.kalshiCents;
      if (l.hedgeCents === null) this.laddersKnown = false;
      else this.ladders.push((l.kalshiCents + l.hedgeCents) / 100);
      if (l.worstCents > this.worstCents) this.worstCents = l.worstCents;
    }
    let futures = 0;
    let cost = 0;
    for (const m of book.markets) {
      futures += m.futuresCents;
      cost += m.costCents;
      this.traded += m.traded;
      if (m.most > this.mostFutures) this.mostFutures = m.most;
    }
    if (book.mostHeld > this.mostHeld) this.mostHeld = book.mostHeld;
    // a day its orders stood and nothing was filled is a day that made nothing, and counts as one
    if (!placed) return;
    this.days.push({ day, filled: orders.length, contracts: Math.round(contracts), kalshiDollars: r2(kalshi / 100), futuresDollars: r2(futures / 100), costDollars: r2(cost / 100), netDollars: r2((kalshi + futures - cost) / 100) });
  }

  line(): QuoteLine {
    const sum = (pick: (d: QuoteBookDay) => number): number => r2(this.days.reduce((s, d) => s + pick(d), 0));
    return {
      ...this.orders.line(),
      improve: this.improve,
      book: this.days.length
        ? {
            days: this.days.length,
            ladders: this.ladders.length,
            kalshiDollars: sum((d) => d.kalshiDollars),
            futuresDollars: sum((d) => d.futuresDollars),
            costDollars: sum((d) => d.costDollars),
            netDollars: sum((d) => d.netDollars),
            aDay: meanSe(this.days.map((d) => d.netDollars)),
            aLadder: this.laddersKnown && this.ladders.length ? meanSe(this.ladders) : null,
            futuresTraded: this.traded,
            mostFutures: this.mostFutures,
            mostHeld: Math.round(this.mostHeld),
            worstLadderDollars: r2(this.worstCents / 100),
            byDay: this.days,
          }
        : null,
    };
  }
}

/* ---- one recorded day replayed, kept in a form every sum can be worked from again ---- */

/**
 * What a day's replay depends on besides its inputs: raised whenever the way a day is replayed
 * changes, so a day kept on disk under the old way is replayed again. The tests hold a small
 * day's result to this number: a change to one without the other fails there.
 */
export const STREAM_DAY_VERSION = 3;

/** A price that stood outside the band, as a day keeps it. */
interface RawWindow {
  startMs: number;
  endMs: number;
  ticker: string;
  event: string;
  name: string;
  /** the day its ladder settles on, YYYY-MM-DD */
  day: string;
  side: "buy" | "sell";
  openedBy: OpenedBy;
  outsideMs: number;
  cutShort: boolean;
  priceCents: number;
  feeCents: number;
  p: number;
  lo: number;
  hi: number;
  contracts: number;
  fewest: number;
  traded: number;
  left: number;
  ageMs: number;
  /** what the fair price was worked off: a firm's tick, the index recorded with the stream, the minute bar */
  from: "tick" | "recorded" | "bar";
  paid: 0 | 1;
  cents: number;
  hedged: number | null;
  still: Array<0 | 1>;
}

interface RawBook {
  name: string;
  contracts: number;
  seenMs: number;
  nearMs: number;
  changes: number;
  spread: WeightedRaw;
  bid: WeightedRaw;
  offer: WeightedRaw;
  life: WeightedRaw;
}

/** One recorded day replayed: every window, every order filled and each book's day, before any of it is summed. */
export interface StreamDay {
  version: number;
  day: string;
  trigger: TickTrigger;
  lines: number;
  bookChanges: number;
  tradesSeen: number;
  holes: number;
  contractsWatched: number;
  /** the ladders with a book on the record, each with the name its tables give it */
  ladders: Array<[event: string, name: string]>;
  windows: RawWindow[];
  book: RawBook[];
  resting: Array<{ delayMs: number; placed: number; orders: RawOrder[] }>;
  quoting: Array<{ delayMs: number; improve: boolean; placed: number; orders: RawOrder[]; book: LedgerDay }>;
}

interface WeightedRaw {
  by: Array<[number, number]>;
  total: number;
  sum: number;
}

/**
 * One recorded day replayed: each time a book or the index price changes, the contract is
 * priced again. A window opens when its best offer is under the band after the fee (or its
 * best bid over it) and lasts until Kalshi's price on that side changes. A resting price is
 * taken once, when it is first outside the band: the index crossing back and out again is the
 * same price, not a second one. For each window: how long in all the price was outside the
 * band, and whether it could still be taken 1 ms, 10 ms, 100 ms, 1 s and 10 s after it
 * opened. `terms` holds the contracts to replay: the caller leaves out a ladder that Kalshi
 * settled away from the index.
 *
 * The index price is, best first: the firm's ticks in `inputs.ticks` (its quotes, or with
 * `trigger: "trades"` its trades alone), the index recorded with the stream, the minute bar.
 * Kalshi's own book near the money (spread, size, how often its prices change) is measured
 * beside the windows and needs no index price at all. Orders left resting at the edges of the
 * same band are worked beside the takings: each judged alone (REST_RULES), and run as one book
 * with limits, a lean and one futures hedge (QUOTE_RULES).
 */
export async function replayStreamDay(lines: Iterable<StreamLine> | AsyncIterable<StreamLine>, terms: Map<string, StreamTerms>, inputs: ReplayInputs, opts: { trigger?: TickTrigger; day?: string } = {}): Promise<StreamDay> {
  const trigger = opts.trigger ?? "quotes";
  const rates = new Rates(inputs.bars);
  const feeOf = inputs.feeOf ?? (() => FEE_FALLBACK);
  const tops = new Map<string, BookTop>();
  const prices = new Map<string, { price: number; atMs: number; tick: boolean; u: number }>();
  const open = new Map<string, OpenWindow>();
  const byMarket = new Map<string, Set<string>>();
  const watched = new Set<string>();
  /** a price taken whose window ended with the price still there: not taken again until it changes */
  const spent = new Map<string, number>();
  const book = keyed(() => new BookSum());
  const quote = new Map<string, { top: BookTop; atMs: number; pricesSinceMs: number }>();
  const windows: RawWindow[] = [];
  const counts = { lines: 0, books: 0, trades: 0, holes: 0 };
  const pause = new Pause();
  const markets = new Set([...terms.values()].map((t) => t.market));
  let tickDay = "";
  let cursors: Array<{ market: string; s: PriceSeries; i: number }> = [];
  const tickSeries = (market: string): PriceSeries | null => (prices.get(market)?.tick ? (cursors.find((c) => c.market === market)?.s ?? null) : null);
  const entryAt = (t: StreamTerms, atMs: number): OffsetEntry | null => offsetEntry(tickSeries(t.market), inputs.bars.get(t.market), atMs, t.settleMs);
  const ladders: Array<[string, string]> = [];
  const ladderAt = new Map<string, number>();
  const ladderOf = (t: StreamTerms): number => {
    let at = ladderAt.get(t.event);
    if (at === undefined) {
      at = ladders.push([t.event, cutName(t.market, t.tenor)]) - 1;
      ladderAt.set(t.event, at);
    }
    return at;
  };
  const rests = REST_DELAYS_MS.map((delayMs) => new RestBook(delayMs, PLAIN_RULES, terms, entryAt, ladderOf));
  const ledgerTerms = (ticker: string): LedgerTerms | undefined => {
    const t = terms.get(ticker);
    return t ? { event: t.event, market: t.market, name: cutName(t.market, t.tenor), kind: t.kind, lower: t.lower, upper: t.upper, result: t.result } : undefined;
  };
  const quotes = QUOTE_BOOKS.map(
    (b) =>
      new RestBook(
        b.delayMs,
        { ...PLAIN_RULES, maxContracts: QUOTE_MAX_CONTRACTS, leanCentsPer100: QUOTE_LEAN_CENTS_PER_100, improve: b.improve },
        terms,
        entryAt,
        ladderOf,
        new QuoteLedger(ledgerTerms, { delayMs: b.delayMs, maxLadderLossCents: QUOTE_MAX_LADDER_LOSS_DOLLARS * 100, hedgeStep: QUOTE_HEDGE_STEP, futures: QUOTE_FUTURES }),
      ),
  );
  const books = [...rests, ...quotes];
  // the ladders in the order they settle: a book's ladder is settled, and its hedge taken off, as the replay passes that moment
  const settles = [...new Map([...terms.values()].map((t) => [t.event, { event: t.event, settleMs: t.settleMs, value: t.value ?? null }] as const)).values()].sort((a, b) => a.settleMs - b.settleMs);
  let settled = 0;
  const settleTo = (ms: number): void => {
    while (settled < settles.length && settles[settled].settleMs <= ms) {
      const s = settles[settled];
      settled += 1;
      for (const q of quotes) q.ledger?.settle(s.event, s.value, s.settleMs);
    }
  };
  /** a new index price reaches every book's hedge, before the contracts are priced again off it */
  const priced = (market: string, price: number, atMs: number, u: number): void => {
    for (const q of quotes) q.ledger?.price(market, price, atMs, u);
  };
  const hedge = (market: string): void => {
    for (const q of quotes) q.ledger?.hedge(market);
  };
  /** the minute bar last passed to the hedges for each market, and the markets whose hedge is to be looked at once the contracts are priced */
  const barAt = new Map<string, number>();
  const toHedge = new Set<string>();
  const hedgeBars = (): void => {
    if (!toHedge.size) return;
    for (const market of toHedge) hedge(market);
    toHedge.clear();
  };
  const pull = (ticker: string, atMs: number): void => {
    for (const r of books) r.pull(ticker, atMs, tops.get(ticker));
  };
  /** Whether a contract's resting orders can still be filled at `atMs`; past its replayed life they come off first. */
  const resting = (ticker: string, atMs: number): boolean => {
    const t = terms.get(ticker);
    if (!t) return false;
    if (t.settleMs - atMs >= REPLAY_TO_LEFT_MS) return true;
    pull(ticker, atMs);
    return false;
  };

  /** The moments after the open that have passed by `atMs`, each answered with how the window stood until now. */
  const mark = (w: OpenWindow, atMs: number): void => {
    while (w.still.length < STILL_AFTER_MS.length && w.startMs + STILL_AFTER_MS[w.still.length] < atMs) w.still.push(w.outside ? 1 : 0);
  };

  const finish = (ticker: string, w: OpenWindow, endMs: number, how: Ended): void => {
    const key = `${ticker}|${w.side}`;
    open.delete(key);
    mark(w, endMs);
    if (w.outside) w.outsideMs += endMs - w.sinceMs;
    // the price went: at every moment not yet reached it was no longer there. Otherwise those moments are not on the record
    if (how === "gone") while (w.still.length < STILL_AFTER_MS.length) w.still.push(0);
    else spent.set(key, w.priceCents);
    const t = terms.get(ticker) as StreamTerms;
    const cents = w.side === "buy" ? 100 * t.result - w.priceCents - w.feeCents : w.priceCents - w.feeCents - 100 * t.result;
    windows.push({
      startMs: w.startMs,
      endMs,
      ticker,
      event: t.event,
      name: cutName(t.market, t.tenor),
      day: new Date(t.settleMs).toISOString().slice(0, 10),
      side: w.side,
      openedBy: w.openedBy,
      outsideMs: w.outsideMs,
      cutShort: how === "cut",
      priceCents: w.priceCents,
      feeCents: w.feeCents,
      p: w.band.p,
      lo: w.band.lo,
      hi: w.band.hi,
      contracts: w.contracts,
      fewest: w.fewest,
      traded: w.traded,
      left: w.left,
      ageMs: w.ageMs,
      from: w.from,
      paid: t.result,
      cents,
      hedged: hedgedCents(w.side, cents, w.delta, w.entry, t.value ?? null),
      still: w.still,
    });
  };
  const closeBoth = (ticker: string, atMs: number, how: Ended): void => {
    for (const side of ["buy", "sell"] as const) {
      const w = open.get(`${ticker}|${side}`);
      if (w) finish(ticker, w, atMs, how);
    }
  };

  /** A contract's fair price, band and offset at `atMs`; "over" outside its replayed life, "cut" with no price to work it off. */
  const fairAt = (t: StreamTerms, atMs: number): { band: FairBand; delta: number; px: { price: number; atMs: number }; from: RawWindow["from"]; idx: MinuteIndex | undefined } | null => {
    const idx = inputs.bars.get(t.market);
    const tick = prices.get(t.market);
    const bar = idx?.last(atMs) ?? null;
    const useTick = tick !== undefined && atMs - tick.atMs <= TICK_MAX_AGE_MS && atMs >= tick.atMs && (tick.tick || !bar || tick.atMs >= bar.atMs);
    const px = useTick ? tick : bar && atMs - bar.atMs <= BAR_MAX_AGE_MS ? bar : null;
    const rate = px ? rates.at(t.market, Math.floor(atMs / 60_000) * 60_000) : null;
    if (!px || !rate) return null;
    const sd = minuteMove(rate, atMs, t.settleMs, t.market);
    // the index is known from a future to half its spread: the band is that much wider either way
    const band = fairBand(t, px.price, sd, minuteMove(rate, px.atMs, atMs, t.market) + (useTick ? tick.u : 0));
    // with nothing but the minute bar, the books' hedges move on it
    if (!useTick && barAt.get(t.market) !== px.atMs) {
      barAt.set(t.market, px.atMs);
      priced(t.market, px.price, px.atMs, 0);
      toHedge.add(t.market);
    }
    return { band, delta: deltaOf(t, px.price, sd), px, from: useTick ? (tick.tick ? "tick" : "recorded") : "bar", idx };
  };

  const look = (ticker: string, atMs: number, by: OpenedBy): void => {
    const t = terms.get(ticker);
    const top = tops.get(ticker);
    if (!t || !top) return;
    const left = t.settleMs - atMs;
    if (left < REPLAY_TO_LEFT_MS) {
      // its replayed life is over: a price change no longer has to visit it
      byMarket.get(t.market)?.delete(ticker);
      pull(ticker, atMs);
      return closeBoth(ticker, atMs, "over");
    }
    if (left > REPLAY_FROM_LEFT_MS) return closeBoth(ticker, atMs, "over");
    const f = fairAt(t, atMs);
    if (!f) {
      pull(ticker, atMs);
      return closeBoth(ticker, atMs, "cut");
    }
    const { band, delta, px } = f;
    const theta = feeOf(t.event.split("-")[0]);
    const buy = top.askQty >= 1 ? sideOf(band, theta, top.askCents, null) : null;
    const sell = top.bidQty >= 1 ? sideOf(band, theta, null, top.bidCents) : null;
    const plain = quoteOf(band, top, PLAIN_RULES);
    for (const r of books) r.quote(ticker, t.event, band, delta, atMs, top, plain);
    for (const [side, hit, qty] of [["buy", buy, top.askQty], ["sell", sell, top.bidQty]] as const) {
      const key = `${ticker}|${side}`;
      const w = open.get(key);
      if (hit && !w) {
        // a price already taken is not taken again while it stands
        if (spent.get(key) === hit.priceCents) continue;
        open.set(key, { startMs: atMs, side, openedBy: by, priceCents: hit.priceCents, feeCents: hit.feeCents, band, contracts: qty, fewest: qty, traded: 0, left, ageMs: atMs - px.atMs, from: f.from, entry: offsetEntry(f.from === "tick" ? (cursors.find((c) => c.market === t.market)?.s ?? null) : null, f.idx, atMs, t.settleMs), delta, outside: true, sinceMs: atMs, outsideMs: 0, still: [] });
      } else if (hit && w) {
        if (!w.outside) {
          mark(w, atMs);
          w.outside = true;
          w.sinceMs = atMs;
        }
        w.fewest = Math.min(w.fewest, qty);
      } else if (w?.outside) {
        // back inside the band with Kalshi's price unchanged: the window waits for the price to move
        mark(w, atMs);
        w.outsideMs += atMs - w.sinceMs;
        w.outside = false;
      }
    }
  };

  /** A book whose position on a contract has just changed works out that contract's orders again: its lean and its limits have moved. */
  const requote = (atMs: number): void => {
    for (const q of quotes) {
      if (!q.moved.size) continue;
      for (const ticker of [...q.moved]) {
        q.moved.delete(ticker);
        const t = terms.get(ticker);
        const top = tops.get(ticker);
        if (!t || !top) continue;
        const left = t.settleMs - atMs;
        if (left < REPLAY_TO_LEFT_MS || left > REPLAY_FROM_LEFT_MS) continue;
        const f = fairAt(t, atMs);
        if (f) q.quote(ticker, t.event, f.band, f.delta, atMs, top);
      }
    }
  };

  /** Kalshi's book between two of its changes, counted for as long as it stood inside the final hour. */
  const account = (ticker: string, untilMs: number): void => {
    const q = quote.get(ticker);
    const t = terms.get(ticker);
    if (!q || !t) return;
    const from = Math.max(q.atMs, t.settleMs - REPLAY_FROM_LEFT_MS);
    const to = Math.min(untilMs, t.settleMs - REPLAY_TO_LEFT_MS);
    if (!(to > from)) return;
    const sum = book.of(cutName(t.market, t.tenor));
    sum.tickers.add(ticker);
    sum.seenMs += to - from;
    if (!nearMoney(q.top)) return;
    sum.nearMs += to - from;
    sum.spread.add(Math.round((q.top.askCents - q.top.bidCents) * 10) / 10, to - from);
    sum.bid.add(twoFigures(q.top.bidQty), to - from);
    sum.offer.add(twoFigures(q.top.askQty), to - from);
  };

  const loadTicks = (atMs: number): void => {
    const day = new Date(atMs).toISOString().slice(0, 10);
    if (!inputs.ticks || day === tickDay) return;
    tickDay = day;
    cursors = [];
    for (const market of markets) {
      // a day whose file holds trades alone is priced off them
      const s = inputs.ticks.series(market, day, trigger) ?? (trigger === "quotes" ? inputs.ticks.series(market, day, "trades") : null);
      if (s) cursors.push({ market, s, i: 0 });
    }
  };

  /** The firm's ticks up to `atMs`, in time order across the markets: each one moves the price and every open contract is priced again. */
  const feed = async (atMs: number): Promise<void> => {
    if (!inputs.ticks) return;
    loadTicks(atMs);
    for (;;) {
      let next: (typeof cursors)[number] | null = null;
      for (const c of cursors) if (c.i < c.s.t.length && c.s.t[c.i] <= atMs && (!next || c.s.t[c.i] < next.s.t[next.i])) next = c;
      if (!next) return;
      const ms = next.s.t[next.i];
      settleTo(ms);
      prices.set(next.market, { price: next.s.p[next.i], atMs: ms, tick: true, u: next.s.u[next.i] });
      // only a future's own tick carries the spread a future is traded at: an index print or a fund's has none of it, and the hedge then pays half a tick
      priced(next.market, next.s.p[next.i], ms, next.s.source === "future" ? next.s.u[next.i] : 0);
      next.i += 1;
      const set = byMarket.get(next.market);
      if (set?.size) for (const ticker of [...set]) look(ticker, ms, "price");
      hedge(next.market);
      await pause.take();
    }
  };

  let lastMs = 0;
  for await (const line of lines) {
    counts.lines += 1;
    const stamp = Number(line[1]);
    if (!(stamp > 0)) continue;
    // The record is in the order it was written, and a line can carry a time before the line
    // ahead of it: a change of size alone is held back up to a second and written with its own
    // time. Nothing could have been done with a line before it was written, so it is replayed
    // no earlier than what is already replayed: priced off the price known then, not off an
    // older one.
    const atMs = Math.max(lastMs, stamp);
    await feed(atMs);
    settleTo(atMs);
    await pause.take();
    lastMs = Math.max(lastMs, atMs);
    if (line[0] === "b") {
      const ticker = line[2];
      counts.books += 1;
      watched.add(ticker);
      const top: BookTop = { bidCents: line[3], bidQty: line[4], askCents: line[5], askQty: line[6] };
      // a window is one resting price: when Kalshi's price on that side changes or goes, it has ended
      const before = tops.get(ticker);
      for (const [side, moved] of [["buy", !before || before.askCents !== top.askCents || top.askQty < 1], ["sell", !before || before.bidCents !== top.bidCents || top.bidQty < 1]] as const) {
        const key = `${ticker}|${side}`;
        const w = moved ? open.get(key) : undefined;
        if (w) finish(ticker, w, atMs, "gone");
        // a price taken before a hole and still there after it is the same price
        const had = spent.get(key);
        if (had !== undefined && (had !== (side === "buy" ? top.askCents : top.bidCents) || (side === "buy" ? top.askQty : top.bidQty) < 1)) spent.delete(key);
      }
      // a resting order meets the new book before it can be moved
      if (resting(ticker, atMs)) for (const r of books) r.book(ticker, before, top, atMs);
      tops.set(ticker, top);
      const t = terms.get(ticker);
      if (!t) continue;
      ladderOf(t);
      // Kalshi's own book: what stood since its last change, and whether a price changed
      const was = quote.get(ticker);
      account(ticker, atMs);
      const samePrices = was !== undefined && was.top.bidCents === top.bidCents && was.top.askCents === top.askCents;
      if (was && !samePrices && nearMoney(was.top) && t.settleMs - atMs >= REPLAY_TO_LEFT_MS && t.settleMs - atMs <= REPLAY_FROM_LEFT_MS) {
        const sum = book.of(cutName(t.market, t.tenor));
        sum.changes += 1;
        sum.life.add(twoFigures(atMs - was.pricesSinceMs), 1);
      }
      quote.set(ticker, { top, atMs, pricesSinceMs: samePrices ? (was as { pricesSinceMs: number }).pricesSinceMs : atMs });
      if (t.settleMs - atMs >= REPLAY_TO_LEFT_MS) {
        let set = byMarket.get(t.market);
        if (!set) {
          set = new Set();
          byMarket.set(t.market, set);
        }
        set.add(ticker);
      }
      look(ticker, atMs, "book");
      requote(atMs);
      hedgeBars();
    } else if (line[0] === "p") {
      // the index recorded with the stream is a stand-in: a fresh tick of the firm's is not replaced by it
      const had = prices.get(line[2]);
      if (had?.tick && atMs - had.atMs <= TICK_MAX_AGE_MS) continue;
      const knownMs = line[4] > 0 ? Math.min(line[4], atMs) : atMs;
      prices.set(line[2], { price: line[3], atMs: knownMs, tick: false, u: 0 });
      priced(line[2], line[3], knownMs, 0);
      for (const ticker of [...(byMarket.get(line[2]) ?? [])]) look(ticker, atMs, "price");
      hedge(line[2]);
    } else if (line[0] === "t") {
      counts.trades += 1;
      const w = open.get(`${line[2]}|${line[5] === "yes" ? "buy" : "sell"}`);
      if (w && Math.abs(line[3] - w.priceCents) < 0.005) w.traded += line[4];
      if (resting(line[2], atMs)) {
        for (const r of books) r.trade(line[2], line[5], line[3], line[4], atMs, tops.get(line[2]));
        requote(atMs);
      }
    } else if (line[0] === "h") {
      counts.holes += 1;
      for (const [key, w] of [...open]) finish(key.slice(0, key.lastIndexOf("|")), w, atMs, "cut");
      for (const r of books) r.pullAll(atMs, tops);
      // what the books were between the last change and the hole is not known
      tops.clear();
      quote.clear();
    }
  }
  for (const ticker of quote.keys()) account(ticker, lastMs);
  for (const [key, w] of [...open]) {
    const ticker = key.slice(0, key.lastIndexOf("|"));
    const t = terms.get(ticker) as StreamTerms;
    // the record ran to the end of the contract's replayed life: the window ended there
    const end = t.settleMs - REPLAY_TO_LEFT_MS;
    finish(ticker, w, Math.min(Math.max(lastMs, w.startMs), end), lastMs < end ? "cut" : "over");
  }
  for (const r of books) r.pullAll(lastMs, tops);
  // the record is over. What the books still hold is carried to each settlement with the hedge it had: a hedge that is not moved makes the same whichever way the index gets there
  settleTo(Infinity);

  return {
    version: STREAM_DAY_VERSION,
    day: opts.day ?? (lastMs > 0 ? new Date(lastMs).toISOString().slice(0, 10) : ""),
    trigger,
    lines: counts.lines,
    bookChanges: counts.books,
    tradesSeen: counts.trades,
    holes: counts.holes,
    contractsWatched: watched.size,
    ladders,
    windows,
    book: [...book.map].map(([name, sum]) => sum.raw(name)),
    resting: rests.map((r) => ({ delayMs: r.delayMs, placed: r.placed, orders: r.orders })),
    quoting: quotes.map((q) => ({ delayMs: q.delayMs, improve: q.rules.improve, placed: q.placed, orders: q.orders, book: (q.ledger as QuoteLedger).day() })),
  };
}

/** Days replayed, summed into the replay the page and the call show. A day is added and let go: only the sums and the list are held. */
export class StreamSum {
  private readonly keep: number;
  private dropped = false;
  private readonly takeAll = new TakeSum();
  private readonly takeSide = { buy: new TakeSum(), sell: new TakeSum() };
  private readonly takeKind = keyed(() => new TakeSum());
  private readonly takeLeft = keyed(() => new TakeSum());
  private readonly takeDay = keyed(() => new TakeSum());
  private readonly kindStood = keyed(() => ({ windows: 0, stood: [] as number[], sizes: [] as number[] }));
  private readonly opener = { price: { take: new TakeSum(), stood: [] as number[], sizes: [] as number[], still: new StillSum() }, book: { take: new TakeSum(), stood: [] as number[], sizes: [] as number[], still: new StillSum() } };
  private readonly stillAll = new StillSum();
  private readonly book = keyed(() => new BookSum());
  private readonly list: StreamWindow[] = [];
  private readonly stoodMs: number[] = [];
  private readonly sizes: number[] = [];
  private readonly ages: number[] = [];
  private readonly counts = { lines: 0, books: 0, trades: 0, holes: 0, watched: 0, ticks: 0, recorded: 0, bar: 0 };
  private readonly seen = new Set<string>();
  private readonly rests = REST_DELAYS_MS.map((delayMs) => new RestSum(delayMs));
  private readonly quotes = QUOTE_BOOKS.map((b) => new QuoteSum(b.delayMs, b.improve));
  private windows = 0;
  private trigger: TickTrigger = "quotes";
  days = 0;

  constructor(listed: number = TRADES_LISTED) {
    this.keep = Math.max(1, Math.floor(listed));
  }

  add(d: StreamDay): void {
    this.days += 1;
    this.trigger = d.trigger;
    this.counts.lines += d.lines;
    this.counts.books += d.bookChanges;
    this.counts.trades += d.tradesSeen;
    this.counts.holes += d.holes;
    this.counts.watched += d.contractsWatched;
    for (const [event] of d.ladders) this.seen.add(event);
    for (const w of d.windows) {
      for (const sum of [this.takeAll, this.takeSide[w.side], this.takeKind.of(w.name), this.takeLeft.of(timeLeftOf(w.left)), this.takeDay.of(w.day), this.opener[w.openedBy].take]) sum.add(w.event, w.cents, w.contracts, w.hedged);
      const ofKind = this.kindStood.of(w.name);
      ofKind.windows += 1;
      ofKind.sizes.push(w.contracts);
      if (!w.cutShort) {
        this.stoodMs.push(w.outsideMs);
        this.opener[w.openedBy].stood.push(w.outsideMs);
        ofKind.stood.push(w.outsideMs);
      }
      this.stillAll.add(w.still);
      this.opener[w.openedBy].still.add(w.still);
      this.sizes.push(w.contracts);
      this.opener[w.openedBy].sizes.push(w.contracts);
      this.ages.push(w.ageMs);
      if (w.from === "tick") this.counts.ticks += 1;
      else if (w.from === "recorded") this.counts.recorded += 1;
      else this.counts.bar += 1;
      if (this.list.length >= this.keep * 2 + 512) {
        // windows end in time order near enough: the oldest are at the front
        this.list.sort((a, b) => (a.from < b.from ? -1 : 1));
        this.list.splice(0, this.list.length - this.keep);
        this.dropped = true;
      }
      this.windows += 1;
      this.list.push({ from: new Date(w.startMs).toISOString(), ticker: w.ticker, kind: w.name, side: w.side, openedBy: w.openedBy, seconds: Math.round(w.outsideMs / 10) / 100, quoteSeconds: Math.round((w.endMs - w.startMs) / 10) / 100, cutShort: w.cutShort, priceCents: w.priceCents, fairCents: r2(w.p * 100), lowCents: r2(w.lo * 100), highCents: r2(w.hi * 100), feeCents: r2(w.feeCents), contracts: w.contracts, fewest: w.fewest, traded: Math.round(w.traded), secondsLeft: Math.round(w.left / 1000), priceAgeSec: Math.round(w.ageMs / 100) / 10, paid: w.paid, cents: r2(w.cents), hedgedCents: w.hedged === null ? null : r2(w.hedged) });
    }
    for (const b of d.book) this.book.of(b.name).merge(b);
    d.resting.forEach((r, i) => this.rests[i]?.add(r.placed, r.orders, d.ladders));
    d.quoting.forEach((q, i) => this.quotes[i]?.add(d.day, q.placed, q.orders, d.ladders, q.book));
  }

  result(): StreamReplay {
    const lines2 = (k: { map: Map<string, TakeSum> }, label: "name" | "timeLeft" | "day", order?: readonly string[]): any[] =>
      [...k.map]
        .sort(([a], [b]) => (order ? order.indexOf(a) - order.indexOf(b) : a.localeCompare(b)))
        .flatMap(([key, sum]) => {
          const line = sum.line();
          return line ? [{ [label]: key, ...line }] : [];
        });
    const { opener, kindStood, counts } = this;
    return {
      lines: counts.lines,
      bookChanges: counts.books,
      tradesSeen: counts.trades,
      holes: counts.holes,
      contractsWatched: counts.watched,
      ladders: { seen: this.seen.size, used: this.seen.size, leftOut: [] },
      trigger: counts.ticks ? this.trigger : null,
      priceFrom: { ticks: counts.ticks, recorded: counts.recorded, minuteBar: counts.bar, medianAgeSec: this.ages.length ? Math.round(median(this.ages) / 100) / 10 : null },
      book: [...this.book.map].sort(([a], [b]) => a.localeCompare(b)).map(([name, sum]) => sum.line(name)),
      windows: this.windows,
      stood: stoodOf(this.stoodMs),
      still: this.stillAll.lines(),
      medianContracts: this.sizes.length ? Math.round(median(this.sizes)) : null,
      taken: { all: this.takeAll.line(), buy: this.takeSide.buy.line(), sell: this.takeSide.sell.line(), byKind: lines2(this.takeKind, "name"), byTimeLeft: lines2(this.takeLeft, "timeLeft", TIME_LEFT), byDay: lines2(this.takeDay, "day") },
      stoodByKind: [...kindStood.map].sort(([a], [b]) => a.localeCompare(b)).map(([name, k]) => ({ name, windows: k.windows, stood: stoodOf(k.stood), medianContracts: k.sizes.length ? Math.round(median(k.sizes)) : null })),
      byOpener: (["price", "book"] as const).map((openedBy) => ({ openedBy, stood: stoodOf(opener[openedBy].stood), still: opener[openedBy].still.lines(), medianContracts: opener[openedBy].sizes.length ? Math.round(median(opener[openedBy].sizes)) : null, taken: opener[openedBy].take.line() })),
      resting: this.rests.map((r) => r.line()),
      quoting: this.quotes.map((q) => q.line()),
      list: this.list.sort((a, b) => (a.from < b.from ? 1 : -1)).slice(0, this.keep),
      listIsAll: !this.dropped && this.list.length <= this.keep,
    };
  }
}

/** The recorded stream replayed in one piece: a day's worth of lines, or a few lines in a test. See replayStreamDay. */
export async function replayStream(lines: Iterable<StreamLine> | AsyncIterable<StreamLine>, terms: Map<string, StreamTerms>, inputs: ReplayInputs, opts: { trigger?: TickTrigger; listed?: number } = {}): Promise<StreamReplay> {
  const sum = new StreamSum(opts.listed);
  sum.add(await replayStreamDay(lines, terms, inputs, { trigger: opts.trigger }));
  return sum.result();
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

/** Settled ladders kept on disk once read: a settled ladder's tape does not change. Kept 45 days. */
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

  has(event: string, trades: boolean): boolean {
    return this.dir !== null && existsSync(this.path(event, trades));
  }

  /** False when it could not be written: a full disk costs the next replay a re-read, nothing else. */
  put(e: TapeEvent, trades: boolean): boolean {
    if (!this.dir) return false;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.path(e.event, trades), gzipSync(JSON.stringify(e)));
      return true;
    } catch {
      return false;
    }
  }

  /** Files older than 45 days are removed. */
  prune(nowMs: number): void {
    if (!this.dir) return;
    try {
      for (const name of readdirSync(this.dir)) {
        const path = join(this.dir, name);
        if (/^(tape|terms|stream)-.*\.json(\.gz)?$/.test(name) && nowMs - statSync(path).mtimeMs > CACHE_KEEP_MS) unlinkSync(path);
      }
    } catch {
      // nothing to prune
    }
  }
}

/**
 * One-minute bars of both indexes from a few sessions before `fromMs` to `toMs`, a week a read.
 * The price source keeps a month of them and no more, so every bar read is also kept under
 * `cacheDir`: a day replayed once can be replayed again after the source has let it go. A week
 * that cannot be read is passed over, and what was kept stands in.
 */
export async function readReplayBars(fromMs: number, toMs: number, opts: { fetchImpl?: typeof fetch; base?: string; cacheDir?: string | null; nowMs?: number } = {}): Promise<Map<AssetId, MinuteIndex>> {
  const out = new Map<AssetId, MinuteIndex>();
  const nowMs = opts.nowMs ?? Date.now();
  for (const [market, symbol] of Object.entries(MINUTE_SYMBOLS) as Array<[AssetId, string]>) {
    const path = opts.cacheDir ? join(opts.cacheDir, `bars-${market}.json.gz`) : null;
    let bars: MinuteBars | undefined;
    if (path && existsSync(path)) {
      try {
        const kept = JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as MinuteBars;
        if (Array.isArray(kept.t) && Array.isArray(kept.c) && kept.t.length === kept.c.length) bars = { symbol, t: kept.t, c: kept.c };
      } catch {
        // a kept file that cannot be read is read again from the source
      }
    }
    const had = bars?.t.length ?? 0;
    // the swing's starting figure wants five sessions before the first day replayed: nine calendar days covers them
    for (let from = Math.max(fromMs - 9 * 86_400_000, nowMs - BARS_REACH_MS); from < toMs; from += 7 * 86_400_000) {
      try {
        bars = mergeBars(bars, await readMinuteBars(symbol, from, Math.min(toMs, from + 7 * 86_400_000), { fetchImpl: opts.fetchImpl, base: opts.base ?? pricesBase(), userAgent: READER_NAME, timeoutMs: 15_000 }));
      } catch {
        // this week stays as it was kept, or missing: its ladders are then left out and named
      }
    }
    if (!bars?.t.length) continue;
    if (path && bars.t.length !== had) {
      try {
        mkdirSync(opts.cacheDir as string, { recursive: true });
        const keepFrom = nowMs - CACHE_KEEP_MS;
        const at = bars.t.findIndex((t) => t >= keepFrom);
        writeFileSync(path, gzipSync(JSON.stringify({ symbol, t: at > 0 ? bars.t.slice(at) : bars.t, c: at > 0 ? bars.c.slice(at) : bars.c })));
      } catch {
        // a full disk costs a later replay its oldest days, nothing else
      }
    }
    out.set(market, new MinuteIndex(bars, market));
  }
  return out;
}

/* ---- taking in a firm's tick file ---- */

/** a future sits within a percent or so of its index: a file further off than this is not what it was taken for */
const TICK_GAP_MAX_PCT = 5;
/** the ticks' minute moves against the index's own, as a correlation: under this the clock of the file is not the index's */
const TICK_MATCH_MIN = 0.5;
export const TICKS_HOW =
  "Send the file as the body of a POST (plain or gzip): CSV with a first line naming the columns, or one JSON object a line. Columns are found by name: a time (ts_event, timestamp, time), a symbol (ES or NQ with its month, SPX or NDX for the index itself, SPY or QQQ for the fund that tracks it), bid and ask for a quote, price for a trade, and size and side where there are any. Add market=sp500|nasdaq100 and source=future|etf|index when the file has no symbol column, and assume=utc|newyork when its times are written without a zone. One day and one market a file is best.";

/**
 * A firm's tick file (ticks.ts) read a line at a time, checked against the index's own
 * one-minute bars, and kept under the data folder for the replay. Nothing is kept from a file
 * the reader could not make sense of, or from a day whose prices or clock do not match the
 * index (`force` keeps it all the same). `kept` is the number of day files written.
 */
export async function keepTickFile(
  body: AsyncIterable<Buffer | string>,
  ask: { market?: string | null; source?: string | null; assume?: string | null; force?: boolean },
  opts: { dataDir: string; fetchImpl?: typeof fetch; pricesBase?: string; nowMs?: number },
): Promise<{ status: number; kept: number; body: Record<string, unknown> }> {
  const refuse = (error: string, more: Record<string, unknown> = {}) => ({ status: 400, kept: 0, body: { ok: false, error, ...more, how: TICKS_HOW } });
  const { market, source, assume } = ask;
  if (market != null && market !== "sp500" && market !== "nasdaq100") return refuse("market is sp500 or nasdaq100");
  if (source != null && source !== "future" && source !== "etf" && source !== "index") return refuse("source is future, etf or index");
  if (assume != null && assume !== "utc" && assume !== "newyork") return refuse("assume is utc or newyork");
  const parser = new TickParser({ market: market ?? undefined, source: source ?? undefined, assume: assume ?? undefined });
  const chunks = body[Symbol.asyncIterator]();
  const first = await chunks.next();
  if (first.done) return refuse("the file is empty");
  const head = Buffer.from(first.value as Buffer);
  const raw = Readable.from(
    (async function* () {
      yield head;
      for (;;) {
        const next = await chunks.next();
        if (next.done) return;
        yield Buffer.from(next.value as Buffer);
      }
    })(),
  );
  // gzip is known by its first two bytes, whatever the sender called it
  const text = head[0] === 0x1f && head[1] === 0x8b ? pipeline(raw, createGunzip(), () => undefined) : raw;
  const decoder = new StringDecoder("utf8");
  let rest = "";
  try {
    for await (const chunk of text) {
      const lines = (rest + decoder.write(chunk as Buffer)).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) parser.line(line);
      if (parser.stopped) break;
    }
  } catch (err) {
    return refuse(`the file could not be read: ${String((err as Error).message ?? err).slice(0, 120)}`);
  } finally {
    raw.destroy();
  }
  if (!parser.stopped && rest) parser.line(rest);
  const { days, ...read } = parser.finish();
  if (read.problem) return refuse(read.problem, read);
  // against the index's own minute bars: the gap between the two, and whether they moved together
  const from = Math.min(...days.map((d) => Date.parse(`${d.day}T00:00:00Z`)));
  const to = Math.max(...days.map((d) => Date.parse(`${d.day}T23:59:59Z`)));
  const bars = await readReplayBars(from, to, { fetchImpl: opts.fetchImpl, base: opts.pricesBase, cacheDir: join(opts.dataDir, "replay"), nowMs: opts.nowMs }).catch(() => new Map<AssetId, MinuteIndex>());
  const store = new TickStore(ticksDir(opts.dataDir));
  const kept: Array<Record<string, unknown>> = [];
  const refused: Array<Record<string, unknown>> = [];
  for (const d of days) {
    const check = gapCheck(d, bars.get(d.market));
    const line = { day: d.day, market: d.market, source: d.source, symbol: d.symbol, quotes: d.qt.length, trades: d.tt.length, againstTheIndex: check.bars ? check : "not checked: the index's one-minute bars for that day could not be read" };
    // a fund's share is a set fraction of its index, not within a percent of it: only its moves are checked
    const farOff = d.source !== "etf" && check.bars >= 30 && check.medianPct !== null && Math.abs(check.medianPct) > TICK_GAP_MAX_PCT;
    const otherClock = check.bars >= 30 && check.moveMatch !== null && check.moveMatch < TICK_MATCH_MIN;
    if ((farOff || otherClock) && !ask.force) {
      refused.push({ ...line, why: farOff ? `its prices sit ${check.medianPct}% from the index: not this market's future, or prices in another unit` : `its minute moves do not follow the index's (${check.moveMatch} where 1 is the same): the times are in another zone, or it is another market` });
      continue;
    }
    try {
      store.put(d);
      kept.push(line);
    } catch (err) {
      refused.push({ ...line, why: `it could not be written: ${String((err as Error).message ?? err).slice(0, 120)}` });
    }
  }
  return { status: kept.length ? 200 : 400, kept: kept.length, body: { ok: kept.length > 0, ...read, kept, refused, ...(kept.length ? { next: "The replay is built again with these the next time it is asked for." } : { error: "nothing was kept", how: TICKS_HOW }) } };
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
  /** the stream replayed again with the price moving on the firm's futures trades alone; null without both quotes and trades */
  streamOnTrades: StreamReplay | null;
  /** the tick files held for those days; empty when none was sent */
  ticks: TickFile[];
  ticksOff: string | null;
  /** the one kind of tick file the replay was asked to price off; null when it took the best kind held for each day */
  tickSource: TickSource | null;
  /** each recorded day in the stream's replay: its lines, and whether it was read back from an earlier replay (`kept`) or replayed now, and how long that took */
  streamDays: Array<{ day: string; lines: number; kept: boolean; tookMs: number }>;
  /** how the orders left resting are worked, and what is assumed */
  resting: readonly string[];
  /** how the same orders are run as one book, and what its limits are */
  quoting: readonly string[];
  notes: string[];
}

export const REPLAY_PAPER = "Paper: no order was placed. Each price is taken once, where it stood, and held to settlement after Kalshi's taker fee.";

export const TICKS_OFF_WORDS = "No futures tick file is held for these days, so the price under each fair price is a stand-in: the index as read every few seconds while the stream recorded, or the close of the last one-minute bar. Nothing is tuned to a result worked off a stand-in.";

export const REPLAY_NOTES: readonly string[] = [
  "Where no futures tick is held, the fair price under the trade tape is worked off the close of the last one-minute index bar, so the price is up to a minute old. A Kalshi price that moved because the index moved inside that minute reads here as outside the band when it was not. That is why the result on the tape is not a forecast of what a fast engine makes.",
  `Dollars are at ${REPLAY_CLIP} contracts a price at the most. They are a sum over prices that stood at different moments, not money that could all have been taken.`,
  "Each error is worked out twice, over ladders and over days, and the wider of the two is the one shown and judged on. Ladders of one day lean on the same market move, and a few days that all went one way make buying look bad and selling look good, or the reverse. The lean line says which way these days went, and the offset column takes part of the day's direction out.",
  "With the futures offset on is each contract with its offset: put on at the first price to come after the taking (the next futures tick, or the close of the minute under way where no tick is held), never at the price the taking was judged on, and held to the settlement. Half the future's spread is paid where it is known. No futures fee or margin is counted, an offset set once does not follow the contract as the index moves, and a taking the settlement reached first has none.",
  `Only contracts with a fair price between ${REPLAY_MIN_FAIR_CENTS} and ${100 - REPLAY_MIN_FAIR_CENTS} cents are taken: nearer an end the flat curve prices thinner than it should.`,
  "A trade on the tape says a price was there and how many contracts went. It does not say how long the price stood or how many more were behind it. The stream does.",
  "On the stream a window is one resting Kalshi price: it is taken once, however often the fair price crosses it, and it ends when Kalshi's price on that side changes. Kalshi stamps its book in milliseconds, so a window shorter than a millisecond cannot be seen, and the two clocks (Kalshi's and the futures feed's) are taken as they are.",
  "A future's tick, or a trade of the fund that tracks the index (SPY, QQQ), is brought to the index by the gap between the two: measured against the index's own ticks, once a second, where a file of them is held for the day, and at the close of each one-minute index bar where none is. The index prints a second or two behind the future, which that gap cannot see. The fund trades in New York hours only.",
];

export interface ReplayBuildOptions extends ReadOptions {
  nowMs: number;
  days?: number;
  dataDir: string;
  pricesBase?: string;
  /** why no stream is recorded, when none is (no key set) */
  streamOff?: string | null;
  /** prices taken that each list keeps, the newest: TRADES_LISTED when not said */
  listed?: number;
  /** price off this one kind of tick file and no other; the best kind held for each day when not said */
  tickSource?: TickSource;
  progress?: (words: string) => void;
}

/** Where a firm's tick files are kept, under the index data folder. */
export const ticksDir = (dataDir: string): string => join(dataDir, "ticks");

/* ---- a recorded day, replayed once and kept ---- */

/** What a recorded day's file holds: its lines, a hash of them, and the ladders with a book in it. */
interface StreamFileFacts {
  lines: number;
  sha: string;
  events: string[];
}

const streamLines = async function* (f: DayFile): AsyncGenerator<StreamLine> {
  for await (const text of readLines(readablePath(f))) {
    try {
      const line = JSON.parse(text) as StreamLine;
      if (Array.isArray(line) && typeof line[0] === "string") yield line;
    } catch {
      // a torn line at the end of a file is skipped
    }
  }
};

/**
 * A recorded day's file read once for what it holds. The answer is kept beside the replay's
 * other files under the file's size and date, so a day is read through once and not on every
 * replay. The hash is of the lines themselves: the same day reads the same whether its file is
 * still plain or has been compressed since.
 */
async function streamFileFacts(f: DayFile, cacheDir: string, pause: Pause): Promise<StreamFileFacts> {
  const source = readablePath(f);
  const at = statSync(source);
  const stamp = { gz: source.endsWith(".gz"), size: at.size, mtimeMs: Math.round(at.mtimeMs) };
  const path = join(cacheDir, `stream-${f.day}-file.json`);
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as { stamp: typeof stamp; facts: StreamFileFacts };
    if (kept.stamp.gz === stamp.gz && kept.stamp.size === stamp.size && kept.stamp.mtimeMs === stamp.mtimeMs && Array.isArray(kept.facts.events)) return kept.facts;
  } catch {
    // not kept, or not readable: the file is read through
  }
  const hash = createHash("sha256");
  const events = new Set<string>();
  let lines = 0;
  for await (const text of readLines(source)) {
    lines += 1;
    hash.update(text);
    hash.update("\n");
    if (text.startsWith('["b",')) {
      // ["b", ms, ticker, ...]: the ladder is the ticker less its last part
      const from = text.indexOf('"', 5);
      const to = from < 0 ? -1 : text.indexOf('"', from + 1);
      const cut = to < 0 ? -1 : text.lastIndexOf("-", to);
      if (cut > from) events.add(text.slice(from + 1, cut));
    }
    await pause.take();
  }
  const facts = { lines, sha: hash.digest("hex"), events: [...events].sort() };
  try {
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path, JSON.stringify({ stamp, facts }));
  } catch {
    // a full disk costs the next replay a read of the file, nothing else
  }
  return facts;
}

/**
 * The market clock as the replay reads it: each index's session, five minutes at a time. The
 * swing is a rate times this clock, so a clock measured again is a different replay of every day.
 */
const clockPrint = (): number[][] => {
  const open = etToUtcMs(2026, 12, 8, 9, 30);
  return (Object.keys(MINUTE_SYMBOLS) as AssetId[]).sort().map((market) => Array.from({ length: 78 }, (_, i) => Number(clockUnits(open + i * 300_000, open + (i + 1) * 300_000, market).toFixed(9))));
};

/** Every figure a day's replay is worked with. A day kept under other figures is replayed again. */
const STREAM_DAY_FIGURES = JSON.stringify([
  HALF_LIFE_MIN, PRIOR_DAYS, PRIOR_WEIGHT_MIN, PRIOR_MIN_MOVES, clockPrint(),
  REPLAY_FROM_LEFT_MS, REPLAY_TO_LEFT_MS, REPLAY_MIN_PAST_CENTS, REPLAY_MIN_FAIR_CENTS, REPLAY_CLIP, TICK_MAX_AGE_MS, BAR_MAX_AGE_MS, NEAR_MONEY_CENTS, STILL_AFTER_MS, MINUTE_SWING_SHARE,
  REST_DELAYS_MS, REST_QUEUE_GRACE_MS, QUOTE_BOOKS, QUOTE_MAX_CONTRACTS, QUOTE_LEAN_CENTS_PER_100, QUOTE_MAX_LADDER_LOSS_DOLLARS, QUOTE_HEDGE_STEP, QUOTE_FUTURES,
]);

/**
 * What a day's replay was worked from, as one hash: the way a day is replayed (STREAM_DAY_VERSION
 * and its figures), the record itself, each contract's terms and result, Kalshi's fees, the
 * index's one-minute bars the day can reach, and the tick files held for it. A day kept under
 * the same hash is the same replay.
 */
function streamDayKey(k: { trigger: TickTrigger; tickSource: TickSource | null; facts: StreamFileFacts; terms: Map<string, StreamTerms>; fees: Map<string, number>; bars: Map<AssetId, MinuteIndex>; dayMs: number; ticks: TickFile[] }): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([STREAM_DAY_VERSION, STREAM_DAY_FIGURES, k.trigger, k.tickSource, k.facts.lines, k.facts.sha]));
  hash.update(JSON.stringify([...k.terms].sort(([a], [b]) => (a < b ? -1 : 1))));
  hash.update(JSON.stringify([...new Set([...k.terms.values()].map((t) => t.event.split("-")[0]))].sort().map((series) => [series, k.fees.get(series) ?? FEE_FALLBACK])));
  for (const market of [...k.bars.keys()].sort()) {
    const idx = k.bars.get(market) as MinuteIndex;
    const { t, c } = idx.bars;
    // back to the first of the sessions the day's swing starts from, forward to the end of the day: a
    // bar of a later day changes nothing in this one, and must not make a kept day look like another
    const since = idx.reach(k.dayMs + 18 * 3_600_000);
    const from = t.findIndex((ms) => ms >= Math.min(since, k.dayMs));
    let to = t.findIndex((ms) => ms >= k.dayMs + 86_400_000);
    if (to < 0) to = t.length;
    hash.update(JSON.stringify([market, from < 0 ? [] : t.slice(from, to), from < 0 ? [] : c.slice(from, to)]));
  }
  hash.update(JSON.stringify([...k.ticks].sort((a, b) => (`${a.market}${a.source}` < `${b.market}${b.source}` ? -1 : 1))));
  return hash.digest("hex");
}

function readStreamDay(path: string, key: string): StreamDay | null {
  try {
    if (!existsSync(path)) return null;
    const kept = JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as { key: string; day: StreamDay };
    return kept.key === key && kept.day.version === STREAM_DAY_VERSION ? kept.day : null;
  } catch {
    return null;
  }
}

/** A full disk costs the next replay the day's replay again, nothing else. */
function keepStreamDay(path: string, key: string, day: StreamDay): void {
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, gzipSync(JSON.stringify({ key, day })));
  } catch {
    // not kept
  }
}

/** Build the replay over the last `days` New York trading days before today. */
export async function buildReplay(opts: ReplayBuildOptions): Promise<IndexReplay> {
  const t0 = Date.now();
  const days = daysBefore(opts.nowMs, Math.min(REPLAY_DAYS_MAX, Math.max(1, Math.floor(opts.days ?? REPLAY_DAYS))));
  const cacheDir = join(opts.dataDir, "replay");
  const cache = new TapeCache(cacheDir);
  cache.prune(opts.nowMs);
  const specs = days.flatMap((d) => eventsOfDay(d.y, d.m, d.d));
  const say = opts.progress ?? (() => undefined);
  const notes: string[] = [];

  say("Reading the index's one-minute bars.");
  const first = etToUtcMs(days[0].y, days[0].m, days[0].d, 0, 0);
  const lastDay = days[days.length - 1];
  const bars = await readReplayBars(first, etToUtcMs(lastDay.y, lastDay.m, lastDay.d, 23, 59), { fetchImpl: opts.fetchImpl, base: opts.pricesBase, cacheDir, nowMs: opts.nowMs });

  const fees = new Map<string, number>();
  for (const series of new Set(specs.map((s) => s.event.split("-")[0]))) {
    try {
      fees.set(series, await fetchFeeTheta(series, opts.fetchImpl ?? fetch));
    } catch {
      fees.set(series, FEE_FALLBACK);
      notes.push(`Kalshi's fee for ${series} could not be read; its standard ${FEE_FALLBACK * 100}% × price × (1 − price) is used.`);
    }
  }
  const store = new TickStore(ticksDir(opts.dataDir));
  store.prune(opts.nowMs);
  const dayNames = new Set(days.map((d) => d.day));
  const tickFiles = store.list().filter((f) => dayNames.has(f.day));
  // with one kind asked for, the index's own ticks still count where they are held: a future's or a fund's gap is measured against them
  const priced = tickFiles.some((f) => !opts.tickSource || f.source === opts.tickSource);
  const inputs: ReplayInputs = { bars, feeOf: (series) => fees.get(series) ?? FEE_FALLBACK, ticks: priced ? new TickBook(store, bars, opts.tickSource) : undefined };

  // settled ladders are read once and kept on disk; the replay then takes them one at a time
  const have: string[] = [];
  const inHand = new Map<string, TapeEvent>();
  let failed = 0;
  let failure = "";
  for (let i = 0; i < specs.length; i += 1) {
    if (cache.has(specs[i].event, true)) {
      have.push(specs[i].event);
      continue;
    }
    say(`Reading Kalshi's trades: ladder ${i + 1} of ${specs.length} (${specs[i].event}).`);
    try {
      const e = await readTapeEvent(specs[i], opts);
      if (e) {
        have.push(e.event);
        if (!cache.put(e, true)) inHand.set(e.event, e);
      }
    } catch (err) {
      failed += 1;
      failure = String((err as Error).message ?? err).slice(0, 120);
    }
  }
  if (failed) notes.push(`Kalshi's listing did not answer for ${failed} ladder${failed === 1 ? "" : "s"} (${failure}); ${failed === 1 ? "it is" : "they are"} read again on the next replay.`);
  const taped = (event: string): TapeEvent | null => inHand.get(event) ?? cache.get(event, true);
  say("Replaying the trade tape.");
  const tape = await replayTape(
    (function* () {
      for (const event of have) {
        const e = taped(event);
        if (e) yield e;
      }
    })(),
    inputs,
    specs.length,
    opts.listed,
  );

  // the stream, where one was recorded on those days
  let stream: StreamReplay | null = null;
  let streamOnTrades: StreamReplay | null = null;
  const streamDays: IndexReplay["streamDays"] = [];
  const files = listDayFiles(opts.dataDir, ["stream"]).filter((f) => dayNames.has(new Date(f.dayMs).toISOString().slice(0, 10)));
  if (files.length) {
    say("Reading the recorded stream.");
    const pause = new Pause();
    const facts: StreamFileFacts[] = [];
    for (const f of files) facts.push(await streamFileFacts(f, cacheDir, pause));
    const eventsSeen = new Set(facts.flatMap((x) => x.events));
    const known = new Map(specs.map((s) => [s.event, s] as const));
    const terms = new Map<string, StreamTerms>();
    for (const event of eventsSeen) {
      const spec = known.get(event);
      if (!spec) continue;
      let e = taped(event) ?? cache.get(event, false);
      if (!e) {
        try {
          e = await readTapeEvent(spec, { ...opts, trades: false });
          if (e) cache.put(e, false);
        } catch {
          e = null;
        }
      }
      for (const row of e?.rows ?? []) terms.set(row.ticker, { event, market: spec.market, tenor: spec.tenor, settleMs: (e as TapeEvent).settleMs, kind: row.kind, lower: row.lower, upper: row.upper, result: row.result, value: (e as TapeEvent).value });
    }
    const out = new Set(tape.ladders.leftOut.map((x) => x.event));
    for (const [ticker, t] of [...terms]) if (out.has(t.event)) terms.delete(ticker);
    // a ladder settled away from the index is left out of the stream's replay as it is of the tape's
    const leftOut = tape.ladders.leftOut.filter((x) => eventsSeen.has(x.event));
    const used = tickFiles.filter((f) => !opts.tickSource || f.source === opts.tickSource);
    const quotes = used.some((f) => f.quotes > 0);
    const trades = used.some((f) => f.trades > 0);
    // a day at a time: a day already replayed off the same record, prices and results is read back, not replayed again
    const run = async (trigger: TickTrigger, listed: number | undefined, words: string, note: boolean): Promise<StreamReplay> => {
      const sum = new StreamSum(listed);
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        const inDay = new Set(facts[i].events);
        const dayTerms = new Map([...terms].filter(([, t]) => inDay.has(t.event)));
        const key = streamDayKey({ trigger, tickSource: opts.tickSource ?? null, facts: facts[i], terms: dayTerms, fees, bars, dayMs: f.dayMs, ticks: tickFiles.filter((x) => x.day === f.day) });
        const path = join(cacheDir, `stream-${f.day}-${trigger}-${opts.tickSource ?? "best"}.json.gz`);
        let day = readStreamDay(path, key);
        const kept = day !== null;
        if (!day) {
          say(`${words}: ${f.day}, day ${i + 1} of ${files.length}.`);
          const started = Date.now();
          day = await replayStreamDay(streamLines(f), dayTerms, inputs, { trigger, day: f.day });
          keepStreamDay(path, key, day);
          if (note) streamDays.push({ day: f.day, lines: day.lines, kept: false, tookMs: Date.now() - started });
        } else if (note) streamDays.push({ day: f.day, lines: day.lines, kept: true, tookMs: 0 });
        sum.add(day);
        await pause.take();
      }
      const result = sum.result();
      result.ladders.leftOut.push(...leftOut);
      return result;
    };
    stream = await run(quotes || !trades ? "quotes" : "trades", opts.listed, "Replaying the recorded stream", true);
    if (quotes && trades) streamOnTrades = await run("trades", undefined, "Replaying the recorded stream on futures trades alone", false);
  }

  return {
    builtAt: new Date(opts.nowMs).toISOString(),
    tookMs: Date.now() - t0,
    days: days.map((d) => d.day),
    paper: REPLAY_PAPER,
    tape,
    stream,
    streamOff: stream ? null : (opts.streamOff ?? "No stream was recorded on these days."),
    streamOnTrades,
    ticks: tickFiles,
    ticksOff: priced ? null : TICKS_OFF_WORDS,
    tickSource: opts.tickSource ?? null,
    streamDays,
    resting: REST_RULES,
    quoting: QUOTE_RULES,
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

  /** What is kept is let go: the next ask builds it again (a tick file has arrived). */
  forget(): void {
    this.kept = null;
    this.failed = null;
    // one being built now started without the file: it is shown when it ends and built again at once
    this.forgotten = this.running !== null;
  }
  private forgotten = false;

  constructor(private readonly opts: Omit<ReplayBuildOptions, "nowMs" | "progress" | "streamOff"> & { clock?: () => number; log?: (line: string) => void; keepMs?: number; streamOff?: () => string | null }) {}

  /** the New York days a build runs over */
  get days(): number {
    return Math.min(REPLAY_DAYS_MAX, Math.max(1, Math.floor(this.opts.days ?? REPLAY_DAYS)));
  }

  /** What is held, without starting a read: null when no replay has been asked for yet, or the last one is past its time. */
  peek(): ReplayView | null {
    const nowMs = (this.opts.clock ?? Date.now)();
    if (this.kept) return { state: "ready", replay: this.kept.replay, ageSec: Math.max(0, Math.round((nowMs - this.kept.atMs) / 1000)), refreshing: Boolean(this.running) };
    if (this.running) return { state: "reading", since: new Date(this.running.sinceMs).toISOString(), progress: this.running.progress };
    return null;
  }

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
            this.kept = { replay, atMs: this.forgotten ? 0 : clock() };
            this.forgotten = false;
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
