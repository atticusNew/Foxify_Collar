/**
 * The price of each market the Kalshi contracts are graded against.
 *
 * Read from Yahoo Finance's public chart data, one request per symbol, under this program's
 * own name. What that source is: the cash indexes as they print in New York hours, and CME,
 * COMEX and NYMEX futures delayed by about ten minutes. Each read carries the time the price
 * printed, so the page can say how old it is and widen its fair band by that much. It is a
 * free source good for a first look, not a licensed feed: a trading desk's own feed replaces
 * it by answering the same question (a price and the time it printed).
 *
 * A price that is not a trade. When a futures session starts, the source can go on giving the
 * last session's close as the price, under a time that keeps moving, while the new session's
 * high, low and volume fill in beside it. Seen at the Sunday open on 29 November 2026: from
 * about 6:10 PM to 6:20 PM New York time every future read stood at Friday's close to the
 * cent, stamped ten minutes old, with the E-mini S&P 500 at 7,308.25 under a session low of
 * 7,309.50 and gold at 3,668.5 under a low of 3,675.7. Taken at its word that is a fresh
 * price, and the ladders were graded against it. So a price is refused when the source's own
 * figures say it is not a trade of the session: it lies outside the session's range (which
 * no trade can), or, in the first 45 minutes after the futures start, it equals the last
 * close exactly while the session has traded at more than one price. The second test is
 * kept to that window because a market does trade back to its last close to the tick, and
 * a futures read refused in New York hours would cost the index ladders their carry.
 *
 * A new high or low is a trade. The source moves its price before it moves the session's high
 * and low, so a market running to a new high is given for a read or two at a price a tick or
 * so past the high beside it. Seen at the weekday start on 30 November 2026, with the Nasdaq
 * 100 future up 190 points in six minutes: 27,191.25 beside a high of 27,191.00, 27,229.25
 * beside 27,227.00, the E-mini S&P 500 at 7,369.75 beside 7,369.25 and gold at 3,660.2 beside
 * 3,660.1, each a trade of that minute, and each a price this rule refused as the last close.
 * The furthest was 0.008% past. So a price past the range by no more than RANGE_LAG is taken
 * for the trade it is, unless it is the last close to the cent, which is refused as before.
 *
 * What was tried and left out on 29 November 2026: CME's own site refuses programs by its
 * terms, and Pyth's prices (the source Kalshi names for gold) need a key we do not hold.
 */

import { activeFuture, assetSpec, etParts, quarterlyFutures, ruleMonthSymbol, type AssetSpec } from "./contracts";
import type { AssetId, MacroLadder, PriceRead, Reference, SettlementGap } from "./types";

export const READER_NAME = "atticus-index-read/1.0 (+https://atticustrade.com)";
const DEFAULT_BASE = "https://query1.finance.yahoo.com";
const YEAR_MS = 365 * 86_400_000;

export function pricesBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.MACRO_PRICES_BASE || DEFAULT_BASE).replace(/\/$/, "");
}

export interface ReadOptions {
  fetchImpl?: typeof fetch;
  clock?: () => number;
  timeoutMs?: number;
  base?: string;
}

/** What the source says of one symbol, as far as a read needs it. */
export interface PriceMeta {
  regularMarketPrice?: number;
  regularMarketTime?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  chartPreviousClose?: number;
}

/** how long after the futures start a price equal to the last close is not taken for a trade: the carried close was seen for 20 minutes */
const START_MINUTES = 45;

/**
 * How far past its session's high or low a price can stand and still be a new high or low the
 * source has not yet moved the range to, as a share of the price. A judgment figure: about
 * four times the furthest seen (0.008%), which is 8 points on the Nasdaq 100 future.
 */
const RANGE_LAG = 0.0003;

/** The futures start at 6 PM in New York, Sunday to Thursday. Holidays are not known here. */
export function nearFuturesStart(nowMs: number): boolean {
  const t = etParts(nowMs);
  const minutes = t.hh * 60 + t.mm;
  return t.dow <= 4 && minutes >= 18 * 60 && minutes < 18 * 60 + START_MINUTES;
}

/**
 * Why a price given is the last session's close and not a trade of this one, or null when
 * nothing says so. A source that gives no range and no last close is taken at its word.
 */
export function carriedClose(meta: PriceMeta, nowMs: number): string | null {
  const price = Number(meta.regularMarketPrice);
  const lo = Number(meta.regularMarketDayLow);
  const hi = Number(meta.regularMarketDayHigh);
  if (!(price > 0) || !(lo > 0) || !(hi >= lo)) return null;
  const tick = price * 1e-9;
  const words = (v: number): string => String(Number(v.toFixed(4)));
  const last = Number(meta.chartPreviousClose);
  const isLast = last > 0 && Math.abs(price - last) <= tick;
  const past = price < lo - tick ? lo - price : price > hi + tick ? price - hi : 0;
  if (past > 0) {
    // with no last close given there is nothing to tell a new high from a carried close, so the range is taken at its word
    if (isLast || !(last > 0)) return `price ${words(price)} is outside its session's range, ${words(lo)} to ${words(hi)}: the last close, not a trade`;
    if (past > price * RANGE_LAG) return `price ${words(price)} is far outside its session's range, ${words(lo)} to ${words(hi)}: not a trade of this session`;
    return null;
  }
  if (nearFuturesStart(nowMs) && isLast && hi - lo > tick) return `price ${words(price)} is the last close to the cent while the session has traded ${words(lo)} to ${words(hi)}: not a trade yet`;
  return null;
}

/** One symbol's last price and the time it printed. Throws in plain words when the source gives neither, or gives the last session's close as if it were a trade. */
export async function readPrice(symbol: string, name: string, opts: ReadOptions = {}): Promise<PriceRead> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const clock = opts.clock ?? Date.now;
  const url = `${opts.base ?? pricesBase()}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": READER_NAME }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
  if (!res.ok) throw new Error(`${symbol}: the price source answered ${res.status}`);
  const data = (await res.json()) as { chart?: { result?: Array<{ meta?: PriceMeta }> } };
  const meta = data.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  const atMs = Number(meta?.regularMarketTime) * 1000;
  if (!(price > 0) || !(atMs > 0)) throw new Error(`${symbol}: the price source gave no price`);
  const carried = carriedClose(meta as PriceMeta, clock());
  if (carried) throw new Error(`${symbol}: ${carried}`);
  return { symbol, name, price, atMs, fetchedAtMs: clock() };
}

/** Reads made once a cycle and shared between the ladders that need the same symbol. */
export class PriceBook {
  private readonly reads = new Map<string, Promise<PriceRead | null>>();
  readonly failed: Array<{ symbol: string; detail: string }> = [];

  constructor(private readonly opts: ReadOptions = {}) {}

  get(symbol: string, name: string): Promise<PriceRead | null> {
    let p = this.reads.get(symbol);
    if (!p) {
      p = readPrice(symbol, name, this.opts).catch((err) => {
        this.failed.push({ symbol, detail: (err as Error).message.slice(0, 160) });
        return null;
      });
      this.reads.set(symbol, p);
    }
    return p;
  }
}

/** Where a measured gap comes from: the collector's keeper for the market (settlementGap.ts). */
export interface GapSource {
  current(symbol: string, nowMs: number): SettlementGap | null;
  why(nowMs: number): string;
}

/**
 * A gap moved along its closing line from `fromMs` to `toMs`: a straight line (in logs) to
 * nothing at `closesAtMs`. A future and the spot value under it meet when the future's own
 * month begins, so the distance between them shrinks with the time left.
 */
export function gapRatioAt(ratio: number, fromMs: number, toMs: number, closesAtMs: number): number {
  const left = closesAtMs - fromMs;
  if (!(left > 0) || !(ratio > 0)) return ratio;
  const share = Math.min(1, Math.max(0, (closesAtMs - toMs) / left));
  return Math.exp(Math.log(ratio) * share);
}

/** how recently the cash index must have printed to be taken as live */
const CASH_LIVE_MS = 20 * 60_000;

/**
 * The cash index is the price to use only while it is being calculated: a weekday between
 * 9:30 AM and 4 PM in New York, and printed within the last 20 minutes (so a holiday or an
 * early close falls back to the futures on its own).
 */
export function cashIsLive(cash: PriceRead, nowMs: number): boolean {
  const t = etParts(nowMs);
  const minutes = t.hh * 60 + t.mm;
  return t.dow >= 1 && t.dow <= 5 && minutes >= 9 * 60 + 30 && minutes < 16 * 60 && nowMs - cash.atMs <= CASH_LIVE_MS;
}

/**
 * The price a ladder is graded against.
 *
 *   index     the cash index while New York is open and it is printing; otherwise the near
 *             future. Either way the financing between the two nearest
 *             futures months says how the forward grows with time, so the index value expected
 *             at a contract's own settlement can be worked out from whichever was read.
 *   measured  the active futures month for every ladder, less the gap between it and the
 *             value Kalshi settles on, measured from Kalshi's own settlements (gold). With
 *             no gap measured the price is still returned, with the reason no value at
 *             settlement can be worked from it: the future is not used on its own.
 *   ruleMonth the futures month the ladder's own rule names (oil).
 *
 * Null when nothing usable was read.
 */
export async function referenceFor(asset: AssetSpec, ladder: MacroLadder | null, book: PriceBook, nowMs: number, gaps?: GapSource): Promise<Reference | null> {
  const ref = asset.reference;
  if (ref.kind === "measured") {
    const month = activeFuture(ref.root, ref.suffix, ref.months, nowMs);
    if (!month) return null;
    const read = await book.get(month.symbol, `${ref.name}, ${month.label}`);
    if (!read) return null;
    const gap = gaps?.current(month.symbol, nowMs) ?? null;
    const base = { asset: asset.id, read, what: `the ${ref.name} for ${month.label}, the active month`, carryPerYear: 0, reads: [read], gap };
    if (!gap) return { ...base, carryNote: "No value at settlement is worked out: the gap to Kalshi's settlement value is not measured.", noForward: gaps ? gaps.why(nowMs) : undefined };
    return { ...base, carryNote: "The gap to Kalshi's settlement value is measured from Kalshi's own settlements, and taken to close in a straight line by the start of the future's own month." };
  }
  if (ref.kind === "ruleMonth") {
    const month = ladder ? ruleMonthSymbol(ref.root, ref.suffix, ladder.rule) : null;
    if (!month) return null;
    const read = await book.get(month.symbol, `${ref.name}, ${month.label}`);
    if (!read) return null;
    return { asset: asset.id, read, what: `the ${ref.name} for ${month.label}, the month the contract's rule names`, carryPerYear: 0, carryNote: "No carry is applied: the contract settles on this future's own settlement price.", reads: [read] };
  }
  const months = quarterlyFutures(ref.futuresRoot, ref.futuresSuffix, nowMs, 2);
  const [cash, near, far] = await Promise.all([
    book.get(ref.cash, ref.cashName),
    months[0] ? book.get(months[0].symbol, `${ref.futuresName}, ${months[0].label}`) : Promise.resolve(null),
    months[1] ? book.get(months[1].symbol, `${ref.futuresName}, ${months[1].label}`) : Promise.resolve(null),
  ]);
  const reads = [cash, near, far].filter((r): r is PriceRead => r !== null);
  let carryPerYear = 0;
  let carryNote = "The financing between two futures months could not be read this cycle, so no carry is applied.";
  if (near && far && months[0] && months[1]) {
    const years = (months[1].expiryMs - months[0].expiryMs) / YEAR_MS;
    const g = Math.log(far.price / near.price) / years;
    // a carry outside plus or minus 15% a year is a bad print, not a financing rate
    if (Number.isFinite(g) && Math.abs(g) < 0.15) {
      carryPerYear = g;
      carryNote = `Carry ${(g * 100).toFixed(2)}% a year, measured between the ${months[0].label} and ${months[1].label} futures.`;
    }
  }
  if (cash && (!near || cashIsLive(cash, nowMs))) {
    return { asset: asset.id, read: cash, what: `the ${ref.cashName} itself`, carryPerYear, carryNote, reads };
  }
  if (near && months[0]) {
    return { asset: asset.id, read: near, what: `the ${ref.futuresName} for ${months[0].label}, with the index out of hours`, carryPerYear, carryNote, reads };
  }
  if (cash) return { asset: asset.id, read: cash, what: `the ${ref.cashName} itself`, carryPerYear, carryNote, reads };
  return null;
}

/**
 * The value expected at `settleMs`, from the reference.
 *
 * A cash index read at its own print time grows at the carry until settlement. A future is
 * already the value expected at its own expiry, so it is moved by the carry over the time
 * between its expiry and the contract's settlement (backwards when the contract settles
 * first). With no carry measured the read itself is the forward. A future with a measured gap
 * to the settlement value is moved by that gap, as it will stand at settlement.
 */
export function forwardAt(refr: Reference, settleMs: number, nowMs: number): number {
  const asset = assetSpec(refr.asset as AssetId);
  if (refr.gap) return refr.read.price * gapRatioAt(refr.gap.ratio, nowMs, settleMs, refr.gap.closesAtMs);
  if (asset.reference.kind !== "index" || refr.carryPerYear === 0) return refr.read.price;
  if (refr.read.symbol === asset.reference.cash) {
    return refr.read.price * Math.exp((refr.carryPerYear * Math.max(0, settleMs - nowMs)) / YEAR_MS);
  }
  const month = quarterlyFutures(asset.reference.futuresRoot, asset.reference.futuresSuffix, nowMs, 2).find((m) => m.symbol === refr.read.symbol);
  if (!month) return refr.read.price;
  return refr.read.price * Math.exp((refr.carryPerYear * (settleMs - month.expiryMs)) / YEAR_MS);
}
