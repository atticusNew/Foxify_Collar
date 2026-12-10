/**
 * The fair price of a Kalshi row, and what stands outside it after the fee.
 *
 * FAIR PRICE. The chance the market finishes above a level K is the slope of the call price
 * against the strike at K (Black-76 on the forward, with the option swing at each strike), so
 * the lean of the option market is in it. A bracket is the chance of finishing above its
 * bottom less the chance of finishing above its top.
 *
 * CARRYING THE SWING. The option quotes were made at one price, at one time and for one
 * expiry; the row is priced at the price now and for its own settlement time. Two things are
 * carried.
 *   How much movement is left. Markets do not move evenly through the week, so time is counted
 *   on a market clock (below): the movement the options priced over their own life is scaled
 *   by the share of that life, on that clock, that the row has left. Options quoted now for
 *   the row's own settlement time are used exactly as quoted.
 *   Where the level sits. A level one standard move below the forward over the row's life
 *   takes the swing the options showed one standard move below their forward over theirs.
 * The expiry used is the one whose life is nearest the row's. An hourly contract has no option
 * expiry of its own, so it is set against the options for that day's close down to its last
 * minutes, and the band (below) widens with the difference. Options more than MAX_LIFE_RATIO
 * times longer than the row's life, or more than MAX_LIFE_STRETCH times shorter, give no fair
 * price.
 *
 * THE MARKET CLOCK. Each market has its own, measured: how much of a weekday's movement falls
 * in each half hour of the New York day, from that market's own future over sixty days (the
 * table below, and how it was made). An average hour of the overnight electronic session
 * counts 1 and an hour with the futures shut (the weekend, the daily break) counts 0.1, which
 * is a judgment, not a measurement. The S&P 500 has 58% of a weekday's movement in the New
 * York session and gold 30%; the first half hour after 9:30 AM carries about twice an average
 * session half hour for the indexes, and the half hour after 8:30 AM, when the government's
 * figures come out, nearly as much. A curve with no market named is counted on the flat clock
 * this replaced (session hour 8, electronic hour 1, shut 0.1), which had one day for all four
 * markets and every session hour alike. Neither clock knows holidays or early closes, and the
 * measured one is an average day: it does not know whether figures are due this morning.
 *
 * THE BAND. The price the row is graded against printed some time ago and may not be the
 * settlement source itself. The fair price is worked out again with the price moved down and
 * up by one standard move over that age (on the same clock) plus the market's basis
 * allowance. The swing is not known exactly either: quotes have a width, and options for one
 * life say less about a contract with another. So the fair price is also worked out with the
 * swing 3% lower and higher, plus what the width of the option quotes themselves leaves
 * unknown (measured on every read: a fraction of a percent with the option market open, tens
 * of percent on the wide quotes shown before it opens), plus 10% for each doubling between
 * the options' life and the row's (an hourly contract set against options for the close,
 * say), plus 6% for each full trading day, on the market clock, since the option quotes were
 * made (the square root of the time: quotes from Friday's close read on Monday morning are
 * worth less than quotes from a minute ago). The 3%, 10% and 6% are allowances set by
 * judgment, not measured; the stored record is there to check them.
 * The band also carries the cost of money: a buyer pays now for a dollar later,
 * and a seller ties up the rest of the dollar until then, at one interest rate for the whole
 * reading, read off the longest-dated index options (report.ts): a rate read off options with
 * days to run is noise. For a contract settling this week that is nothing; for one settling
 * next year it is several cents. A Kalshi price is only said to stand out when it is outside
 * that whole band after Kalshi's fee.
 *
 * THE OFFSET. `deltaPerUnit` is how much the fair price moves for one unit of the market. It
 * sizes the futures position that cancels the first move, and only the first: a yes-or-no
 * contract's sensitivity changes fast near its level and near its time.
 */

import { black76Call } from "../model";
import { takerFeeCents } from "../analytics";
import { etParts, type AssetSpec } from "./contracts";
import { MAX_RATE, atmIv, ivAt, smileYears } from "./options";
import type { AssetId, FairPoint, LadderRow, MacroLadder, MacroSmile, Side, Standout } from "./types";

/**
 * How many times longer than the row's own life the options' life may be. At 128 the first
 * hourly contract of the day keeps a fair price, against the options for that day's close,
 * down to the five minutes before it settles (6.5 hours against 5 minutes is 78). Cutting a
 * day's movement down to its last minutes stays inside what the options priced.
 */
export const MAX_LIFE_RATIO = 128;
/**
 * How many times shorter. Stretching a month's options over a year is a guess at how the swing
 * runs over time, which was not read, so this side stays tight.
 */
export const MAX_LIFE_STRETCH = 4;
/** the band never widens past this share of the price: beyond it the read says nothing */
export const MAX_BAND = 0.05;
/** the swing may be off by this share even with options for the row's own settlement time */
export const SWING_BASE = 0.03;
/** and by this much more for each doubling between the options' life and the row's */
export const SWING_PER_DOUBLING = 0.1;
/** and by this much more for each full trading day, on the market clock, since the quotes were made (by the square root of that time) */
export const SWING_PER_DAY_OLD = 0.06;
/** Kalshi sizes can be a fraction of a contract; a price with less than one contract behind it is not counted as a price */
export const MIN_QTY = 1;
/** the swing is never taken to be off by more than this share: past it the band says nothing */
export const MAX_SWING_SHARE = 0.75;

/* ---- the market clock ---- */

const W_SESSION = 8;
const W_ELECTRONIC = 1;
const W_SHUT = 0.1;
const WEEK_MIN = 7 * 1440;
const STEP_MIN = 5;

/**
 * How a weekday's movement is spread over the New York day, by half hour from midnight, for
 * each market. MEASURED: the squared five-minute moves of the market's own future (ES, NQ, GC
 * and CL on the public delayed chart data), 21 September to 30 November 2026, 61 trading days,
 * averaged by half hour and divided by the average half hour of the overnight electronic
 * session (6 PM to 8 AM), so an average overnight hour counts 1 as it did on the flat clock.
 * Outside 8 AM to 4 PM the two half hours of each hour are averaged together: there are too
 * few large moves in any one of them to tell them apart. 5 PM to 6 PM is the daily break.
 *
 * It is one sample of sixty days. Each figure is good to perhaps a fifth of itself, and it
 * should be measured again when the stored record is long enough to check it against.
 */
const DAY_SHAPE: Record<AssetId, number[]> = {
  sp500: [0.55, 0.55, 0.63, 0.63, 0.92, 0.92, 1.22, 1.22, 1.19, 1.19, 0.85, 0.85, 1, 1, 1.14, 1.14, 3.66, 7.41, 4.68, 10.1, 6.85, 7.42, 4.72, 6.34, 5.05, 4.15, 3.23, 3.38, 2.66, 3.34, 2.47, 5.57, 1.39, 1.39, 0, 0, 1.59, 1.59, 1.25, 1.25, 1.39, 1.39, 1.02, 1.02, 0.76, 0.76, 0.51, 0.51],
  nasdaq100: [0.64, 0.64, 0.69, 0.69, 0.92, 0.92, 1.08, 1.08, 0.97, 0.97, 0.68, 0.68, 0.83, 0.83, 0.91, 0.91, 2.61, 7.85, 4.06, 8.47, 5.32, 5.29, 3.44, 4.12, 3.1, 2.82, 1.93, 1.97, 1.58, 2.11, 1.68, 4.01, 1.11, 1.11, 0, 0, 1.62, 1.62, 1.37, 1.37, 1.69, 1.69, 1.15, 1.15, 0.82, 0.82, 0.65, 0.65],
  gold: [1.08, 1.08, 0.99, 0.99, 0.74, 0.74, 1.09, 1.09, 0.74, 0.74, 0.48, 0.48, 0.65, 0.65, 0.78, 0.78, 3.5, 2.73, 1.99, 2.49, 2.73, 1.77, 1.12, 1.18, 0.97, 0.84, 0.8, 1.1, 0.55, 1.16, 0.7, 0.78, 0.5, 0.5, 0, 0, 1.08, 1.08, 1.24, 1.24, 1.94, 1.94, 1.53, 1.53, 1.02, 1.02, 0.64, 0.64],
  oil: [0.54, 0.54, 0.72, 0.72, 1.15, 1.15, 1.85, 1.85, 1.97, 1.97, 1.54, 1.54, 1.38, 1.38, 1.5, 1.5, 3.27, 3.48, 2.25, 2.2, 2.42, 2.07, 2.37, 2.83, 3.47, 1.53, 2.08, 1.67, 1.65, 1.6, 0.81, 0.78, 0.56, 0.56, 0, 0, 0.35, 0.35, 0.48, 0.48, 0.91, 0.91, 0.74, 0.74, 0.49, 0.49, 0.38, 0.38],
};

/**
 * The last half hour of the New York session is not even: its last ten minutes carry this
 * share of its movement, where an even spread would give them a third. The half hour's total
 * stays as DAY_SHAPE has it. Only the two indexes are split: the others were not measured.
 *
 * MEASURED on the indexes' own five-minute bars (public chart data), 16 September to
 * 9 December 2026, 59 full sessions: of the squared moves of 3:30 to 4 PM, 0.53 fell in 3:50
 * to 4 PM on the S&P 500 and 0.54 on the Nasdaq 100, each give or take 0.07 over days. On the
 * first 39 sessions it was 0.62 and 0.57, on the last 20 it was 0.48 and 0.52. 3:50 PM is when
 * the exchanges publish the orders waiting for the close. A half is the round figure inside
 * that error; it is not fitted closer than it was measured.
 *
 * No other half hour is split. The last ten minutes of the half hours ending 11 AM to 3 PM
 * carried 0.35, give or take 0.02: the third an even spread gives. The half hours that start
 * on the hour are front-loaded (0.25 in their last ten minutes, 0.26 for 9:30 to 10 AM): that
 * is measured and left as it is, since no hourly contract settles on the half hour.
 * `npx tsx scripts/indexSwingCheck.ts` reads the bars again and prints all of these.
 */
export const CLOSE_LAST_TEN_SHARE = 0.5;
const CLOSE_FROM_MIN = 15 * 60 + 30;
const CLOSE_LAST_TEN_MIN = 15 * 60 + 50;
const CLOSE_SPLIT: ReadonlySet<AssetId> = new Set<AssetId>(["sp500", "nasdaq100"]);

/** How much of its half hour's average rate a minute of the New York day runs at: 1 everywhere but an index's last half hour. */
function insideHalfHour(min: number, market: AssetId): number {
  if (!CLOSE_SPLIT.has(market) || min < CLOSE_FROM_MIN || min >= 16 * 60) return 1;
  return min >= CLOSE_LAST_TEN_MIN ? CLOSE_LAST_TEN_SHARE * 3 : (1 - CLOSE_LAST_TEN_SHARE) * 1.5;
}

/** True with the futures shut at a minute of the New York week (0 is Sunday midnight): the weekend and the daily break. */
function shutAt(minuteOfWeek: number): boolean {
  const day = Math.floor(minuteOfWeek / 1440);
  const min = minuteOfWeek % 1440;
  if (day === 6) return true;
  if (day === 0) return min < 18 * 60;
  if (day === 5 && min >= 17 * 60) return true;
  return min >= 17 * 60 && min < 18 * 60;
}

/** Weight of an hour at a minute of the New York week, on one market's measured clock or, with none named, the flat one. */
function weightAt(minuteOfWeek: number, market?: AssetId): number {
  if (shutAt(minuteOfWeek)) return W_SHUT;
  const min = minuteOfWeek % 1440;
  if (market) return (DAY_SHAPE[market][Math.floor(min / 30)] || W_SHUT) * insideHalfHour(min, market);
  if (min >= 9 * 60 + 30 && min < 16 * 60) return W_SESSION;
  return W_ELECTRONIC;
}

/** running total of a clock through one week, every five minutes */
const WEEKS = new Map<AssetId | "flat", number[]>();

function weekOf(market?: AssetId): number[] {
  const had = WEEKS.get(market ?? "flat");
  if (had) return had;
  const out = [0];
  for (let m = 0; m < WEEK_MIN; m += STEP_MIN) out.push(out[out.length - 1] + (weightAt(m, market) * STEP_MIN) / 60);
  WEEKS.set(market ?? "flat", out);
  return out;
}

function cumAt(week: number[], minuteOfWeek: number): number {
  const x = Math.min(WEEK_MIN, Math.max(0, minuteOfWeek)) / STEP_MIN;
  const i = Math.min(week.length - 2, Math.floor(x));
  return week[i] + (x - i) * (week[i + 1] - week[i]);
}

/**
 * How much market time lies between two instants, in clock units (an average hour of the
 * overnight electronic session is 1), on `market`'s measured clock or, with none named, the
 * flat one. The New York wall clock is read once, at the start: a change of daylight saving
 * inside the span moves the answer by an hour's worth at most.
 */
export function clockUnits(fromMs: number, toMs: number, market?: AssetId): number {
  if (!(toMs > fromMs)) return 0;
  const week = weekOf(market);
  const total = week[week.length - 1];
  const p = etParts(fromMs);
  const start = p.dow * 1440 + p.hh * 60 + p.mm + ((fromMs % 60_000) + 60_000) % 60_000 / 60_000;
  const span = (toMs - fromMs) / 60_000;
  const weeks = Math.floor(span / WEEK_MIN);
  const end = start + (span - weeks * WEEK_MIN);
  const rest = end <= WEEK_MIN ? cumAt(week, end) - cumAt(week, start) : total - cumAt(week, start) + cumAt(week, end - WEEK_MIN);
  return weeks * total + rest;
}

/** One full weekday on the flat clock: the session, the electronic hours either side, and the daily break. */
export const DAY_UNITS = 6.5 * W_SESSION + 16.5 * W_ELECTRONIC + 1 * W_SHUT;

/** One full weekday (a Tuesday, midnight to midnight) on a market's clock; DAY_UNITS on the flat one. */
export function dayUnits(market?: AssetId): number {
  const week = weekOf(market);
  return cumAt(week, 3 * 1440) - cumAt(week, 2 * 1440);
}

/** The share of a weekday's movement a market's clock puts in the New York session, 9:30 AM to 4 PM. */
export function sessionShare(market?: AssetId): number {
  const week = weekOf(market);
  return (cumAt(week, 2 * 1440 + 16 * 60) - cumAt(week, 2 * 1440 + 9 * 60 + 30)) / dayUnits(market);
}

/** True inside the New York session, 9:30 AM to 4 PM on a weekday. Holidays are not known. */
export function sessionOpen(ms: number): boolean {
  const p = etParts(ms);
  const min = p.hh * 60 + p.mm;
  return p.dow >= 1 && p.dow <= 5 && min >= 9 * 60 + 30 && min < 16 * 60;
}

/**
 * The next instant the futures trade, at or after `ms`: `ms` itself when they are trading. Read
 * off the same week the clock counts, minute by minute, so it does not know holidays, and a
 * change of daylight saving on the way moves it by an hour.
 */
export function nextTrading(ms: number): number {
  const p = etParts(ms);
  const start = p.dow * 1440 + p.hh * 60 + p.mm;
  for (let m = 0; m <= WEEK_MIN; m += 1) {
    if (!shutAt((start + m) % WEEK_MIN)) return m === 0 ? ms : Math.floor(ms / 60_000) * 60_000 + m * 60_000;
  }
  return ms;
}

/** The next start of the New York session, at or after `ms`: `ms` itself inside one. Holidays are not known. */
export function nextSession(ms: number): number {
  const p = etParts(ms);
  const start = p.dow * 1440 + p.hh * 60 + p.mm;
  for (let m = 0; m <= WEEK_MIN; m += 1) {
    if (weightAt((start + m) % WEEK_MIN) === W_SESSION) return m === 0 ? ms : Math.floor(ms / 60_000) * 60_000 + m * 60_000;
  }
  return ms;
}

/** The options' own life on their market's clock. */
export function smileUnits(smile: Pick<MacroSmile, "asOfMs" | "expiryMs" | "clock">): number {
  return clockUnits(smile.asOfMs, smile.expiryMs, smile.clock);
}

/**
 * Years of movement, at the options' own rate, between two instants: the options' life in
 * years times the share of it, on the market clock, that the span covers.
 */
export function movementYears(smile: MacroSmile, fromMs: number, toMs: number): number {
  const units = smileUnits(smile);
  return units > 0 ? (smileYears(smile) * clockUnits(fromMs, toMs, smile.clock)) / units : 0;
}

/**
 * The smile whose life on the market clock is nearest the row's, as a ratio; null when the
 * nearest is more than MAX_LIFE_RATIO times longer than the row's life or more than
 * MAX_LIFE_STRETCH times shorter.
 */
export function smileFor(smiles: MacroSmile[], nowMs: number, settleMs: number): MacroSmile | null {
  if (!(settleMs > nowMs)) return null;
  const wants = new Map<AssetId | undefined, number>();
  let best: MacroSmile | null = null;
  let bestD = Infinity;
  for (const s of smiles) {
    if (!wants.has(s.clock)) wants.set(s.clock, clockUnits(nowMs, settleMs, s.clock));
    const want = wants.get(s.clock) as number;
    const have = smileUnits(s);
    if (!(want > 0) || !(have > 0) || !(smileYears(s) > 0)) continue;
    const d = Math.log(have / want);
    if (Math.abs(d) < Math.abs(bestD)) {
      bestD = d;
      best = s;
    }
  }
  return best && bestD <= Math.log(MAX_LIFE_RATIO) + 1e-9 && bestD >= -Math.log(MAX_LIFE_STRETCH) - 1e-9 ? best : null;
}

/** The interest rate one expiry's option prices imply, a year, kept between 0 and MAX_RATE. */
export function impliedRate(smile: MacroSmile): number {
  const t = smileYears(smile);
  if (!(t > 0) || !(smile.discount > 0)) return 0;
  return Math.min(MAX_RATE, Math.max(0, -Math.log(smile.discount) / t));
}

/** The swing for a level `k` (log distance from the forward) over a life of `tYears`. */
export function swingAt(smile: MacroSmile, k: number, tYears: number): { iv: number; beyond: boolean } {
  return ivAt(smile, k * Math.sqrt(smileYears(smile) / tYears));
}

/** The chance of finishing above `level`, with the forward at `forward`. `swingScale` multiplies the swing at every level (1 is the swing as read). */
export function probAbove(smile: MacroSmile, forward: number, level: number, tYears: number, swingScale = 1): { p: number; iv: number; beyond: boolean } {
  const at = swingAt(smile, Math.log(level / forward), tYears);
  if (!(tYears > 0)) return { p: forward > level ? 1 : 0, iv: at.iv, beyond: at.beyond };
  const sd = atmIv(smile) * Math.sqrt(tYears);
  // a step small against one standard move, so the slope is the slope at the level
  const h = level * Math.min(0.002, Math.max(1e-6, 0.02 * sd));
  const lo = swingAt(smile, Math.log((level - h) / forward), tYears);
  const hi = swingAt(smile, Math.log((level + h) / forward), tYears);
  const p = (black76Call(forward, level - h, lo.iv * swingScale, tYears) - black76Call(forward, level + h, hi.iv * swingScale, tYears)) / (2 * h);
  // a slope needs the curve on both sides: at the very last strike read there is none on one of them
  return { p: Math.min(1, Math.max(0, p)), iv: at.iv, beyond: at.beyond || lo.beyond || hi.beyond };
}

function rowProb(smile: MacroSmile, row: Pick<LadderRow, "kind" | "lower" | "upper">, forward: number, tYears: number, swingScale = 1): { p: number; iv: number; beyond: boolean } {
  if (row.kind === "above") return probAbove(smile, forward, row.lower as number, tYears, swingScale);
  if (row.kind === "below") {
    const a = probAbove(smile, forward, row.upper as number, tYears, swingScale);
    return { p: 1 - a.p, iv: a.iv, beyond: a.beyond };
  }
  const lo = probAbove(smile, forward, row.lower as number, tYears, swingScale);
  const hi = probAbove(smile, forward, row.upper as number, tYears, swingScale);
  return { p: Math.max(0, lo.p - hi.p), iv: (lo.iv + hi.iv) / 2, beyond: lo.beyond || hi.beyond };
}

/**
 * The share the swing may be off by for a row settling at `settleMs`: SWING_BASE, plus what
 * the width of the option quotes leaves unknown (measured on each read, options.ts), plus
 * SWING_PER_DOUBLING for each doubling between the options' own life and the row's, plus
 * SWING_PER_DAY_OLD for the age of the quotes, all on the market clock; never past
 * MAX_SWING_SHARE.
 */
export function swingShare(smile: MacroSmile, nowMs: number, settleMs: number): number {
  const have = smileUnits(smile);
  const want = clockUnits(nowMs, settleMs, smile.clock);
  const aged = SWING_PER_DAY_OLD * Math.sqrt(clockUnits(smile.asOfMs, nowMs, smile.clock) / dayUnits(smile.clock));
  const known = SWING_BASE + Math.max(0, smile.quoteShare ?? 0) + aged;
  if (!(have > 0) || !(want > 0)) return Math.min(MAX_SWING_SHARE, known);
  return Math.min(MAX_SWING_SHARE, known + SWING_PER_DOUBLING * Math.abs(Math.log2(have / want)));
}

/** One standard move of the market between when its price printed and now, plus its basis allowance, as a share of the price. */
export function bandShare(asset: AssetSpec, smile: MacroSmile, readAtMs: number, nowMs: number): number {
  return Math.min(MAX_BAND, asset.basisBand + atmIv(smile) * Math.sqrt(movementYears(smile, readAtMs, nowMs)));
}

export interface RowFair extends FairPoint {
  /** the level is past the last option strike read: the fair price is shown and not graded */
  beyond: boolean;
}

/**
 * The fair price of one row at the forward, with its band and its sensitivity. `tYears` is the
 * movement left (movementYears); `band` the share the price may have moved; `discount` what a
 * dollar at settlement is worth now; `swing` the share the swing may be off by.
 */
export function fairRow(smile: MacroSmile, row: Pick<LadderRow, "kind" | "lower" | "upper">, forward: number, tYears: number, band: number, discount = 1, swing = 0): RowFair {
  const at = rowProb(smile, row, forward, tYears);
  let lo = at.p;
  let hi = at.p;
  // a bracket's chance peaks with the price inside it, so the band is searched, not read off its two ends
  const scales = swing > 0 ? [1, 1 - swing, 1 + swing] : [1];
  for (const scale of scales) {
    for (const step of [-1, -0.5, 0, 0.5, 1]) {
      if (step === 0 && scale === 1) continue;
      const p = rowProb(smile, row, forward * (1 + step * band), tYears, scale).p;
      lo = Math.min(lo, p);
      hi = Math.max(hi, p);
    }
  }
  // wide enough against one standard move that the slope is not the noise between two option strikes
  const d = forward * Math.min(0.005, Math.max(1e-4, 0.1 * atmIv(smile) * Math.sqrt(tYears)));
  const deltaPerUnit = (rowProb(smile, row, forward + d, tYears).p - rowProb(smile, row, forward - d, tYears).p) / (2 * d);
  const dsc = Math.min(1, Math.max(0.5, discount));
  // a buyer pays now for a dollar later; a seller ties up the rest of the dollar until then
  return { p: at.p, lo: lo * dsc, hi: hi * dsc + (1 - dsc), iv: at.iv, deltaPerUnit, beyond: at.beyond };
}

/**
 * The level the fair prices put at an even chance of finishing above, found by halving. It is
 * what kalshiMiddle (report.ts) reads off Kalshi's own prices, read off the fair prices instead,
 * so the two can be set side by side. Null when it lies past the option strikes read.
 */
export function fairMiddle(smile: MacroSmile, forward: number, tYears: number): number | null {
  if (!(forward > 0) || !(tYears > 0)) return null;
  const above = (level: number): { p: number; beyond: boolean } => rowProb(smile, { kind: "above", lower: level }, forward, tYears);
  const start = above(forward);
  if (start.beyond) return null;
  const up = start.p > 0.5;
  // walk out from the forward a quarter of a standard move at a time until the even chance is passed
  const stride = forward * Math.max(1e-5, 0.25 * atmIv(smile) * Math.sqrt(tYears));
  let near = forward;
  let far = forward;
  let found = false;
  for (let i = 1; i <= 12 && !found; i += 1) {
    far = forward + (up ? i : -i) * stride;
    const at = above(far);
    if (at.beyond || !(far > 0)) return null;
    if (at.p > 0.5 === up) near = far;
    else found = true;
  }
  if (!found) return null;
  for (let i = 0; i < 30; i += 1) {
    const mid = (near + far) / 2;
    if (above(mid).p > 0.5 === up) near = mid;
    else far = mid;
  }
  return (near + far) / 2;
}

/**
 * Where a row's Kalshi price stands against the band, for one side, after the taker fee.
 * Null when there is no price on that side or it is inside the band.
 */
export function standoutOf(
  asset: AssetSpec,
  ladder: Pick<MacroLadder, "event" | "settlesAt" | "feeTheta">,
  row: LadderRow,
  fair: RowFair,
  side: Side,
): Standout | null {
  if (fair.beyond) return null;
  const price = side === "buy" ? row.askCents : row.bidCents;
  const qty = side === "buy" ? row.askQty : row.bidQty;
  if (!(price > 0 && price < 100) || !(qty >= MIN_QTY)) return null;
  const fee = takerFeeCents(ladder.feeTheta, price);
  const fairCents = fair.p * 100;
  const bandLo = fair.lo * 100;
  const bandHi = fair.hi * 100;
  const pastBand = side === "buy" ? bandLo - price - fee : price - fee - bandHi;
  if (!(pastBand > 0)) return null;
  const pastFair = side === "buy" ? fairCents - price - fee : price - fee - fairCents;
  // bought Yes gains when the fair price rises, so the offset is sold; sold Yes the other way
  const sign = side === "buy" ? -1 : 1;
  return {
    asset: asset.id,
    event: ladder.event,
    settlesAt: ladder.settlesAt,
    ticker: row.ticker,
    label: row.label,
    side,
    priceCents: price,
    qty,
    fairCents,
    bandLoCents: bandLo,
    bandHiCents: bandHi,
    feeCents: fee,
    pastBandCents: pastBand,
    pastFairCents: pastFair,
    dollarsAtSize: (pastBand * qty) / 100,
    offsetPer1000: (sign * 1000 * fair.deltaPerUnit) / asset.offset.dollarsPerUnit,
    confirmed: row.bookAtMs !== undefined,
  };
}
