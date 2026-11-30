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
 * THE MARKET CLOCK. An hour of the New York session counts 8, an hour of electronic trading
 * outside it counts 1, and an hour with the futures shut (the weekend, the daily break) counts
 * 0.1. That puts about three quarters of a day's movement in the session, which is what index
 * futures show. It does not know holidays, and it is one clock for all four markets.
 *
 * THE BAND. The price the row is graded against printed some time ago and may not be the
 * settlement source itself. The fair price is worked out again with the price moved down and
 * up by one standard move over that age (on the same clock) plus the market's basis
 * allowance. The swing is not known exactly either: quotes have a width, and options for one
 * life say less about a contract with another. So the fair price is also worked out with the
 * swing 3% lower and higher, plus 10% for each doubling between the options' life and the
 * row's (an hourly contract set against options for the close, say), plus 6% for each full
 * trading day, on the market clock, since the option quotes were made (the square root of the
 * time: quotes from Friday's close read on Monday morning are worth less than quotes from a
 * minute ago). Those figures are allowances set by judgment, not measured; the stored record
 * is there to check them.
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
import type { FairPoint, LadderRow, MacroLadder, MacroSmile, Side, Standout } from "./types";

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

/** Weight of an hour at a minute of the New York week (0 is Sunday midnight). */
function weightAt(minuteOfWeek: number): number {
  const day = Math.floor(minuteOfWeek / 1440);
  const min = minuteOfWeek % 1440;
  if (day === 6) return W_SHUT;
  if (day === 0) return min >= 18 * 60 ? W_ELECTRONIC : W_SHUT;
  if (day === 5 && min >= 17 * 60) return W_SHUT;
  if (min >= 17 * 60 && min < 18 * 60) return W_SHUT;
  if (min >= 9 * 60 + 30 && min < 16 * 60) return W_SESSION;
  return W_ELECTRONIC;
}

/** running total of the clock through one week, every five minutes */
const CUM: number[] = (() => {
  const out = [0];
  for (let m = 0; m < WEEK_MIN; m += STEP_MIN) out.push(out[out.length - 1] + (weightAt(m) * STEP_MIN) / 60);
  return out;
})();
const WEEK_UNITS = CUM[CUM.length - 1];

function cumAt(minuteOfWeek: number): number {
  const x = Math.min(WEEK_MIN, Math.max(0, minuteOfWeek)) / STEP_MIN;
  const i = Math.min(CUM.length - 2, Math.floor(x));
  return CUM[i] + (x - i) * (CUM[i + 1] - CUM[i]);
}

/**
 * How much market time lies between two instants, in clock units (an hour of the New York
 * session is 8). The New York wall clock is read once, at the start: a change of daylight
 * saving inside the span moves the answer by an hour's worth at most.
 */
export function clockUnits(fromMs: number, toMs: number): number {
  if (!(toMs > fromMs)) return 0;
  const p = etParts(fromMs);
  const start = p.dow * 1440 + p.hh * 60 + p.mm + ((fromMs % 60_000) + 60_000) % 60_000 / 60_000;
  const span = (toMs - fromMs) / 60_000;
  const weeks = Math.floor(span / WEEK_MIN);
  const end = start + (span - weeks * WEEK_MIN);
  const rest = end <= WEEK_MIN ? cumAt(end) - cumAt(start) : WEEK_UNITS - cumAt(start) + cumAt(end - WEEK_MIN);
  return weeks * WEEK_UNITS + rest;
}

/** One full weekday on the clock: the session, the electronic hours either side, and the daily break. */
export const DAY_UNITS = 6.5 * W_SESSION + 16.5 * W_ELECTRONIC + 1 * W_SHUT;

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
    if (weightAt((start + m) % WEEK_MIN) !== W_SHUT) return m === 0 ? ms : Math.floor(ms / 60_000) * 60_000 + m * 60_000;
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

/** The options' own life on the market clock. */
export function smileUnits(smile: Pick<MacroSmile, "asOfMs" | "expiryMs">): number {
  return clockUnits(smile.asOfMs, smile.expiryMs);
}

/**
 * Years of movement, at the options' own rate, between two instants: the options' life in
 * years times the share of it, on the market clock, that the span covers.
 */
export function movementYears(smile: MacroSmile, fromMs: number, toMs: number): number {
  const units = smileUnits(smile);
  return units > 0 ? (smileYears(smile) * clockUnits(fromMs, toMs)) / units : 0;
}

/**
 * The smile whose life on the market clock is nearest the row's, as a ratio; null when the
 * nearest is more than MAX_LIFE_RATIO times longer than the row's life or more than
 * MAX_LIFE_STRETCH times shorter.
 */
export function smileFor(smiles: MacroSmile[], nowMs: number, settleMs: number): MacroSmile | null {
  const want = clockUnits(nowMs, settleMs);
  if (!(want > 0)) return null;
  let best: MacroSmile | null = null;
  let bestD = Infinity;
  for (const s of smiles) {
    const have = smileUnits(s);
    if (!(have > 0) || !(smileYears(s) > 0)) continue;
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
 * The share the swing may be off by for a row settling at `settleMs`: SWING_BASE, plus
 * SWING_PER_DOUBLING for each doubling between the options' own life and the row's, plus
 * SWING_PER_DAY_OLD for the age of the quotes, all on the market clock; never past
 * MAX_SWING_SHARE.
 */
export function swingShare(smile: MacroSmile, nowMs: number, settleMs: number): number {
  const have = smileUnits(smile);
  const want = clockUnits(nowMs, settleMs);
  const aged = SWING_PER_DAY_OLD * Math.sqrt(clockUnits(smile.asOfMs, nowMs) / DAY_UNITS);
  if (!(have > 0) || !(want > 0)) return Math.min(MAX_SWING_SHARE, SWING_BASE + aged);
  return Math.min(MAX_SWING_SHARE, SWING_BASE + SWING_PER_DOUBLING * Math.abs(Math.log2(have / want)) + aged);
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
