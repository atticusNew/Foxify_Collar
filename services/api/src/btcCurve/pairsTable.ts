/**
 * The pairs model as a table against the index, for a partner whose engine sees the index live.
 *
 * THE PROBLEM OF SPEED (macro/feed.ts has it for the futures ladders). A reading is made every
 * ten seconds off our own figure for the index, and the model's price in it is as of that
 * figure. A partner's engine has its own price of the index tick by tick, so a single price
 * from us is old before it arrives. Each tenor is therefore handed over as a table: for each
 * strike, the model's price of Yes at each of a row of index levels around where the index is.
 * The partner looks its own live figure up in the table and has the model's price for that
 * instant with no call to this service.
 *
 * TIME IS THE SECOND AXIS. Two minutes from its close a 15-minute contract loses about a tenth
 * of its width in ten seconds, so a table worked for one instant is wrong by a cent or more
 * before the next reading. Each row is given twice, as of `computedAt` and as of `validUntil`,
 * and between the two the partner reads in a straight line by its own clock. Both stamps are
 * whole seconds, as the index prints and the closes are.
 *
 * NO TABLE INTO THE CLOSING MINUTE. Inside it the settlement average is already forming and the
 * answer turns on the prints already in, which the reading has and a table against the index
 * level cannot carry. A table ends before that minute opens, and none is given inside it.
 *
 * What is handed over is prices and times. It carries no input to the model.
 */

import { fifteenWidths, moveASecondUsd, settlementDist } from "./indexEstimate";
import { modelProb, type HorizonSet } from "./pairs";

/** entries in a table, at the most and at the least */
export const PAIRS_TABLE_MAX_POINTS = 121;
export const PAIRS_TABLE_MIN_POINTS = 21;
/** a table holds for one interval between readings, and is not given for less than this, seconds */
export const PAIRS_TABLE_VALID_MIN_SEC = 2;
/** the closing average: the last 60 one-second prints before the close */
const CLOSING_SEC = 60;
/** the table reaches this many standard moves of the index, over its own life and the minute our figure may sit behind, either side */
const REACH_MOVES = 4;
const REACH_BEHIND_SEC = 60;
/** entries to one standard deviation of the settlement value, where the count allows */
const STEPS_A_WIDTH = 5;
/** and never less than this share of the index, nor more than this */
const REACH_MIN = 0.0015;
const REACH_MAX = 0.02;

/**
 * How long a reading is current. A cycle that fails leaves the last reading in place, so a
 * reading has an end: this many of its own intervals, and never less than this long. Past it
 * the books in it are not current and no table is worked from it.
 */
export const PAIRS_GOOD_FOR_INTERVALS = 3;
export const PAIRS_GOOD_FOR_MIN_SEC = 30;

export function pairsGoodUntilMs(report: { at: string; intervalSec: number }): number {
  return Date.parse(report.at) + Math.max(PAIRS_GOOD_FOR_MIN_SEC, PAIRS_GOOD_FOR_INTERVALS * report.intervalSec) * 1000;
}

export interface PairsTableRow {
  /** the model's price of Yes, cents, at each index level, as of `computedAt` */
  at: number[];
  /** the same as of `validUntil` */
  atEnd: number[];
}

export interface PairsTable {
  /** the first index level in the table, the step between entries, and how many there are, USD */
  from: number;
  step: number;
  count: number;
  /** where this service has the index on this reading: the middle of the table */
  center: number;
  computedAt: string;
  validUntil: string;
  /** by strike */
  rows: Map<number, PairsTableRow>;
}

export interface PairsTableInput {
  /** our own figure for the index on the reading */
  centerUsd: number;
  /** the vol the reading's model was priced at; null and there is no table */
  volPct: number | null;
  nowMs: number;
  /** seconds between readings: the longest a table holds */
  maxValidSec: number;
  /** the end of the reading the table is worked from; a table does not outlive it */
  goodUntilMs?: number;
}

const c2 = (v: number): number => Math.round(v * 100) / 100;

/** The model's price of Yes at `strike` with the index at `indexUsd` and `leftSec` to the close, cents. Null inside the closing minute. */
function priceAt(horizon: HorizonSet["horizon"], strike: number, indexUsd: number, volPct: number, leftSec: number): number | null {
  if (!(leftSec > CLOSING_SEC)) return null;
  const dist = settlementDist({ spotUsd: indexUsd, volPct, leftSec });
  if (!dist) return null;
  return c2(100 * modelProb(dist.meanUsd, strike, dist.sigmaUsd, horizon === "fifteen" ? fifteenWidths(leftSec) : null));
}

/**
 * One tenor's table as of the whole second at or before `nowMs`. Null without a vol or an index
 * figure, when the reading has run out, and when less than PAIRS_TABLE_VALID_MIN_SEC is left
 * before the closing minute opens.
 */
export function pairsTable(set: { horizon: HorizonSet["horizon"]; settlesAt: string; pairs: Array<{ strike: number }> }, input: PairsTableInput): PairsTable | null {
  const { centerUsd, volPct } = input;
  if (!(centerUsd > 0) || volPct === null || !(volPct > 0) || !set.pairs.length) return null;
  const settleMs = Date.parse(set.settlesAt);
  const computedAtMs = Math.floor(input.nowMs / 1000) * 1000;
  const leftSec = (settleMs - computedAtMs) / 1000;
  if (!Number.isFinite(leftSec)) return null;
  const toReadingEnd = input.goodUntilMs === undefined ? Infinity : Math.floor((input.goodUntilMs - computedAtMs) / 1000);
  const validSec = Math.min(Math.floor(input.maxValidSec), Math.floor(leftSec - CLOSING_SEC - 1), toReadingEnd);
  if (!(validSec >= PAIRS_TABLE_VALID_MIN_SEC)) return null;
  const leftEndSec = leftSec - validSec;

  const reach = Math.min(REACH_MAX * centerUsd, Math.max(REACH_MIN * centerUsd, REACH_MOVES * moveASecondUsd(centerUsd, volPct) * Math.sqrt(validSec + REACH_BEHIND_SEC)));
  // fine enough that a straight line between two entries is the curve to about a tenth of a cent: a fifth of the narrowest width the table holds
  const end = settlementDist({ spotUsd: centerUsd, volPct, leftSec: leftEndSec });
  if (!end || !(end.sigmaUsd > 0)) return null;
  const narrowest = end.sigmaUsd * (set.horizon === "fifteen" ? fifteenWidths(leftEndSec).narrow : 1);
  const want = Math.ceil((2 * reach) / (narrowest / STEPS_A_WIDTH)) + 1;
  const count = Math.min(PAIRS_TABLE_MAX_POINTS, Math.max(PAIRS_TABLE_MIN_POINTS, want % 2 === 0 ? want + 1 : want));
  const step = c2((2 * reach) / (count - 1));
  if (!(step > 0)) return null;
  const from = c2(centerUsd - (step * (count - 1)) / 2);

  const rows = new Map<number, PairsTableRow>();
  for (const p of set.pairs) {
    const row: PairsTableRow = { at: [], atEnd: [] };
    for (let i = 0; i < count; i += 1) {
      const level = from + i * step;
      const a = priceAt(set.horizon, p.strike, level, volPct, leftSec);
      const b = priceAt(set.horizon, p.strike, level, volPct, leftEndSec);
      if (a === null || b === null) return null;
      row.at.push(a);
      row.atEnd.push(b);
    }
    rows.set(p.strike, row);
  }
  return { from, step, count, center: c2(centerUsd), computedAt: new Date(computedAtMs).toISOString(), validUntil: new Date(computedAtMs + validSec * 1000).toISOString(), rows };
}

/**
 * The lookup the table's `use` line describes, as a partner's engine would do it: between the
 * two nearest index levels in a straight line, in both copies of the row, and between the two
 * results by the clock. Null outside the table or its time. Here so the tests read the table
 * the way it is meant to be read.
 */
export function readPairsTable(t: PairsTable, strike: number, indexUsd: number, atMs: number): number | null {
  const row = t.rows.get(strike);
  const t0 = Date.parse(t.computedAt);
  const t1 = Date.parse(t.validUntil);
  if (!row || atMs < t0 || atMs > t1) return null;
  const x = (indexUsd - t.from) / t.step;
  if (x < 0 || x > t.count - 1) return null;
  const i = Math.min(t.count - 2, Math.floor(x));
  const w = x - i;
  const along = (v: number[]): number => v[i] + (v[i + 1] - v[i]) * w;
  const a = along(row.at);
  return a + (along(row.atEnd) - a) * ((atMs - t0) / (t1 - t0));
}
