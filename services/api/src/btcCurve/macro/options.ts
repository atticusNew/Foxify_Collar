/**
 * Option quotes, and the implied swing at each level read off them.
 *
 * WHY OPTIONS. A Kalshi contract pays $1 when a market finishes above a level. Its fair price
 * is the chance of that, and the chance depends on how far the market is expected to move and
 * on which way the moves lean. One swing figure for the whole market (the VIX, say) gets the
 * lean wrong: on 27 November 2026 a flat figure priced the S&P 500 year-end bracket 7,400 to
 * 7,599 at 13.8 cents where option prices at each level put it at 24.7 and Kalshi stood at
 * 27.0. So the fair price here is only ever built from option quotes at each level, and with
 * no source of them connected the page shows no fair price at all.
 *
 * WHAT IS DONE WITH A CHAIN (the quotes of one expiry):
 *   1. The forward comes from the quotes themselves: at every strike call minus put equals
 *      discount x (forward - strike), a straight line in the strike. Each strike counts by how
 *      tight both of its quotes are, so the strikes at the money, where both options trade,
 *      set it, and a wide quote on an option deep in the money does not move it. The discount
 *      is kept between no interest and 10% a year: over a few days the quotes cannot tell 3%
 *      from 6%, and a wrong discount must not move the forward.
 *   2. Each strike's implied swing is solved from the out-of-the-money option (the put below
 *      the forward, the call above), the side that trades. Within one standard move of the
 *      forward the other side is quoted well too, and the two are joined by how tight each
 *      is. That matters more than it looks: a forward a few points off makes the puts read
 *      high and the calls low, and a curve that switches from one to the other at the forward
 *      then has a step exactly where most of the contracts sit. A fair price is a slope, so a
 *      step there is cents. Joined, the two errors cancel at the money.
 *   3. The swings are smoothed across strikes. A fair price is the slope of the option price
 *      against the strike, and a bracket is the change in that slope, so noise in the quotes
 *      is magnified twice. The window is as narrow as the quotes allow: it starts at a third
 *      of a standard move and widens until the quotes inside it pin the slope. Tight quotes
 *      (the S&P 500) keep the narrow window and their own shape; wide ones (the Nasdaq 100)
 *      are averaged over more strikes. A strike far off the curve its neighbours make is left
 *      out.
 *   4. The result is kept by distance from the forward, so it can be carried to the price as
 *      it stands now, and read back through a curve with no corners (a cubic through the
 *      smoothed points): a corner in the swing is a jump in the fair price.
 *
 * SOURCES. No free source of index option quotes answers a program: Cboe's delayed files
 * answer browsers only and CME's site refuses programs by its terms (both tried 29 November
 * 2026), and this service does not pose as a browser. So a source is connected by a setting:
 *
 *   MACRO_OPTIONS_TRADIER_TOKEN   a Tradier API token (its free developer token gives quotes
 *                                 delayed 15 minutes): S&P 500 and Nasdaq 100 index options,
 *                                 and options on the gold and oil funds GLD and USO.
 *   MACRO_OPTIONS_FEED_URL        an https address that returns chains in the format below,
 *   MACRO_OPTIONS_FEED_FILE       or a file holding the same (a desk's own feed, written out).
 *
 * The feed format, one JSON document:
 *   { "source": "who made the quotes, in words",
 *     "chains": [ { "symbol": "SPX", "expiry": "2026-12-31T21:00:00Z", "asOf": "2026-11-27T21:15:00Z",
 *                   "rows": [ [7400, "C", 151.2, 152.0], [7400, "P", 228.1, 229.3] ] } ] }
 * A row is [strike, "C" or "P", bid, ask]. `expiry` is the instant the options settle. A chain
 * that settles on the morning's opening prices says "morning": true.
 */

import { readFile } from "node:fs/promises";
import { black76Call, normCdf } from "../model";
import { etParts, etToUtcMs } from "./contracts";
import type { ChainRow, MacroSmile, OptionChain } from "./types";

const YEAR_MS = 365 * 86_400_000;

/* ---- the forward the quotes imply ---- */

/** an interest rate read off option quotes is kept between nothing and this, a year */
export const MAX_RATE = 0.1;
/** no quote counts as tighter than this share of its strike: a quote with no width at all is a test fixture or a mistake */
const WIDTH_FLOOR = 2e-5;

interface Quote {
  mid: number;
  half: number;
}

/** The tightest two-sided quote of each strike and side. */
function quotesByStrike(rows: ChainRow[]): Map<number, { c?: Quote; p?: Quote }> {
  const by = new Map<number, { c?: Quote; p?: Quote }>();
  for (const r of rows) {
    if (!(r.bid > 0) || !(r.ask >= r.bid) || !(r.strike > 0)) continue;
    const q: Quote = { mid: (r.bid + r.ask) / 2, half: (r.ask - r.bid) / 2 };
    const e = by.get(r.strike) ?? {};
    const side = r.type === "C" ? "c" : "p";
    const had = e[side];
    if (!had || q.half < had.half) e[side] = q;
    by.set(r.strike, e);
  }
  return by;
}

/**
 * The forward and the discount the quotes imply. With `tYears` (the options' life) the discount
 * is kept between no interest and MAX_RATE a year; without it, as the line through the quotes
 * gives it.
 */
export function impliedForward(rows: ChainRow[], tYears?: number): { forward: number; discount: number; strikes: number } | null {
  const pairs = [...quotesByStrike(rows).entries()]
    .flatMap(([k, e]) => (e.c && e.p ? [{ k, y: e.c.mid - e.p.mid, v: e.c.half ** 2 + e.p.half ** 2 + (WIDTH_FLOOR * k) ** 2, straddle: e.c.mid + e.p.mid }] : []))
    .sort((x, y) => x.k - y.k);
  if (pairs.length < 3) return null;
  // the forward sits beside the strike where the call and the put cost the same; a wide quote is not trusted to say where
  let at = 0;
  const off = (p: (typeof pairs)[number]): number => Math.abs(p.y) + 2 * Math.sqrt(p.v);
  for (let i = 1; i < pairs.length; i += 1) if (off(pairs[i]) < off(pairs[at])) at = i;
  let centre = pairs[at].k;
  // the call and the put at the money together cost about 0.8 of one standard move: the line is fitted over a move and a half each way, and never fewer than ten strikes
  const reach = 1.5 * 1.25 * pairs[at].straddle;
  let forward = NaN;
  let discount = NaN;
  let used = 0;
  // fitted, then fitted again around the forward found: a first guess off to one side does not carry through
  for (let pass = 0; pass < 3; pass += 1) {
    let mid = 0;
    for (let i = 1; i < pairs.length; i += 1) if (Math.abs(pairs[i].k - centre) < Math.abs(pairs[mid].k - centre)) mid = i;
    const win = pairs.filter((p, i) => Math.abs(i - mid) <= 10 || Math.abs(p.k - centre) <= reach);
    if (win.length < 3) return null;
    let sw = 0;
    let sk = 0;
    let sy = 0;
    for (const p of win) {
      const w = 1 / p.v;
      sw += w;
      sk += w * p.k;
      sy += w * p.y;
    }
    const mk = sk / sw;
    const my = sy / sw;
    let sxx = 0;
    let sxy = 0;
    for (const p of win) {
      const w = 1 / p.v;
      sxx += w * (p.k - mk) ** 2;
      sxy += w * (p.k - mk) * (p.y - my);
    }
    if (!(sxx > 0)) return null;
    discount = -sxy / sxx;
    if (tYears !== undefined && tYears > 0) discount = Math.min(1, Math.max(Math.exp(-MAX_RATE * tYears), discount));
    if (!(discount > 0.5 && discount < 1.1)) return null;
    const next = mk + my / discount;
    used = win.length;
    if (!(next > 0)) return null;
    const moved = Math.abs(next - forward);
    forward = next;
    centre = next;
    if (moved < 1e-9 * next) break;
  }
  if (!(forward > 0)) return null;
  return { forward, discount, strikes: used };
}

/* ---- implied swing ---- */

/**
 * The swing a price implies, Black-76 on the forward. `price` is undiscounted. Null when the
 * price is at or under what the option is worth if nothing moves, or too small to solve.
 */
export function impliedVol(forward: number, strike: number, tYears: number, price: number, type: "C" | "P"): number | null {
  if (!(tYears > 0) || !(forward > 0) || !(strike > 0)) return null;
  const intrinsic = type === "C" ? Math.max(forward - strike, 0) : Math.max(strike - forward, 0);
  if (!(price > intrinsic + 3e-6 * forward)) return null;
  // a put's price as the call at the same strike, by parity
  const call = type === "C" ? price : price + forward - strike;
  let lo = 0.0005;
  let hi = 6;
  if (black76Call(forward, strike, hi, tYears) < call || black76Call(forward, strike, lo, tYears) > call) return null;
  for (let i = 0; i < 70; i += 1) {
    const mid = (lo + hi) / 2;
    if (black76Call(forward, strike, mid, tYears) < call) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---- smoothing ---- */

/** how far from the forward the curve is kept, in standard moves over the options' life */
export const SMILE_REACH = 12;
/** the smoothing window starts at this share of one standard move */
export const WINDOW_MIN = 0.35;
/** and is never widened past this many standard moves: wider, and the curve's own bend is smoothed away */
export const WINDOW_MAX = 1.5;
/** the window is widened until the quotes pin the fair price at the money to this, as a share of $1 */
export const SLOPE_TOLERANCE = 0.0025;
/** the quotes are never taken to be surer than this share of half their own width */
const NOISE_FLOOR = 0.25;
/** a strike this many times its own noise off the curve its neighbours make is left out */
const OUTLIER = 4;

/** One strike's swing, and how far it may be off given the width of its quote (absent when not known). */
export interface SwingPoint {
  k: number;
  iv: number;
  sd?: number;
}

const tricube = (u: number): number => (u >= 1 ? 0 : (1 - u ** 3) ** 3);
const normPdf = (x: number): number => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

/** Solve a 3x3 system; null when it has no single answer. */
function solve3(a: number[][], b: number[]): number[] | null {
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col += 1) {
    let piv = col;
    for (let r = col + 1; r < 3; r += 1) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    if (Math.abs(m[piv][col]) < 1e-12 * Math.max(1, Math.abs(m[0][0]))) return null;
    [m[col], m[piv]] = [m[piv], m[col]];
    for (let r = 0; r < 3; r += 1) {
      if (r === col) continue;
      const f = m[r][col] / m[col][col];
      for (let c = col; c < 4; c += 1) m[r][c] -= f * m[col][c];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

/**
 * A curve (a quadratic) fitted to the strikes within `h` of `k`, nearer and tighter-quoted
 * strikes counting for more. `slopeSd` is how far the fitted slope may be off, per unit of k,
 * when every strike is off by its own `sd`. `skip` leaves one strike out.
 */
function localFit(pts: Array<Required<SwingPoint>>, k: number, h: number, skip = -1): { iv: number; slopeSd: number } | null {
  const a = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const v = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const b = [0, 0, 0];
  let sw = 0;
  let swy = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    if (i === skip) continue;
    const p = pts[i];
    const x = (p.k - k) / h;
    const w = tricube(Math.abs(x)) / (p.sd * p.sd);
    if (!(w > 0)) continue;
    const basis = [1, x, x * x];
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        a[r][c] += w * basis[r] * basis[c];
        v[r][c] += w * w * p.sd * p.sd * basis[r] * basis[c];
      }
      b[r] += w * basis[r] * p.iv;
    }
    sw += w;
    swy += w * p.iv;
    lo = Math.min(lo, p.iv);
    hi = Math.max(hi, p.iv);
  }
  if (!(sw > 0)) return null;
  const fit = solve3(a, b);
  let iv = fit ? fit[0] : swy / sw;
  // the fitted value stays inside what the strikes around it said, with a little room
  if (!(iv > lo * 0.9 && iv < hi * 1.1)) iv = Math.min(hi, Math.max(lo, swy / sw));
  const z = solve3(a, [0, 1, 0]);
  let slopeVar = Infinity;
  if (z) {
    slopeVar = 0;
    for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) slopeVar += z[r] * v[r][c] * z[c];
  }
  return { iv, slopeSd: Math.sqrt(Math.max(0, slopeVar)) / h };
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

export interface Smoothed {
  points: Array<{ k: number; iv: number }>;
  /** the window used, in standard moves over the options' life */
  windowMoves: number;
  /** strikes left out as far off the curve their neighbours make */
  leftOut: number;
  /** how far a strike sat off that curve, typically, as a multiple of half its quote's width (of the typical miss, when no widths are given) */
  noise: number;
}

/**
 * The swings smoothed onto an even grid. At each grid point a curve is fitted to the strikes
 * around it. `scale` is one standard move over the options' life, as a share of the price.
 *
 * How noisy the quotes are is measured, not assumed: each strike is set against the curve its
 * neighbours make without it. The window starts at WINDOW_MIN of a standard move (never fewer
 * than six strikes) and is widened, up to WINDOW_MAX, until that noise leaves the slope at the
 * money pinned to SLOPE_TOLERANCE of fair price.
 */
export function smoothSwings(points: SwingPoint[], scale: number): Smoothed {
  const known = points.every((p) => p.sd !== undefined && p.sd > 0);
  const typical = known ? median(points.map((p) => p.sd as number)) : 1;
  // one quote printed with no width must not carry the curve by itself
  let pts = points
    .map((p) => ({ k: p.k, iv: p.iv, sd: known ? Math.max(p.sd as number, typical / 3) : 1 }))
    .sort((x, y) => x.k - y.k);
  if (pts.length < 5) return { points: pts.map(({ k, iv }) => ({ k, iv })), windowMoves: 0, leftOut: 0, noise: 0 };
  const gaps = pts.slice(1).map((p, i) => p.k - pts[i].k).sort((x, y) => x - y);
  const spacing = gaps[Math.floor(gaps.length / 2)] || (pts[pts.length - 1].k - pts[0].k) / pts.length;
  const least = Math.max(WINDOW_MIN * scale, 6 * spacing);
  const most = Math.max(least, WINDOW_MAX * scale);
  /** the window at `k`: `h`, or wide enough to hold six strikes where they are sparse; it changes smoothly with k */
  const windowAt = (k: number, h: number, of: typeof pts): number => {
    if (of.length <= 7) return Math.max(h, 1.05 * Math.max(k - of[0].k, of[of.length - 1].k - k));
    const d = of.map((p) => Math.abs(p.k - k)).sort((x, y) => x - y);
    return Math.max(h, 1.05 * d[6]);
  };

  // each strike against the curve its neighbours make without it
  const central = (of: typeof pts): number[] => {
    const idx = of.map((_, i) => i).filter((i) => Math.abs(of[i].k) <= 3 * scale);
    return idx.length >= 8 ? idx : of.map((_, i) => i);
  };
  const misses = (of: typeof pts): number[] =>
    of.map((p, i) => {
      const fit = localFit(of, p.k, windowAt(p.k, least, of), i);
      return fit ? (p.iv - fit.iv) / p.sd : 0;
    });
  // the middle of squared misses of a normal error is 0.455 of its variance
  const noiseOf = (m: number[], idx: number[]): number => Math.sqrt(median(idx.map((i) => m[i] * m[i])) / 0.455);
  const floor = known ? NOISE_FLOOR : 0;
  let miss = misses(pts);
  let noise = noiseOf(miss, central(pts));
  let leftOut = 0;
  // the strike furthest off is left out and the rest measured again, one at a time: a bad strike drags the curve its neighbours are set against
  for (let pass = 0; pass < Math.min(12, Math.max(1, Math.floor(pts.length / 20))); pass += 1) {
    let worst = -1;
    for (let i = 0; i < pts.length; i += 1) {
      const far = Math.abs(miss[i]) > OUTLIER * Math.max(noise, floor) && Math.abs(miss[i]) * pts[i].sd > 0.002;
      if (far && (worst < 0 || Math.abs(miss[i]) > Math.abs(miss[worst]))) worst = i;
    }
    if (worst < 0) break;
    const kept = pts.filter((_, i) => i !== worst);
    if (kept.length < 5 || !(kept[0].k < 0) || !(kept[kept.length - 1].k > 0)) break;
    pts = kept;
    leftOut += 1;
    miss = misses(pts);
    noise = noiseOf(miss, central(pts));
  }
  if (!Number.isFinite(noise)) noise = 0;
  const level = Math.max(noise, floor);

  // widen until the slope at the money is pinned: a slope off by e moves the fair price by 0.4 x sqrt(life) x e
  const nearest = pts.reduce((x, p) => (Math.abs(p.k) < Math.abs(x.k) ? p : x), pts[0]);
  const perSlope = scale > 0 && nearest.iv > 0 ? normPdf(0) * (scale / nearest.iv) : 0;
  let h = least;
  for (let i = 0; i < 12 && h < most; i += 1) {
    const fit = localFit(pts, 0, windowAt(0, h, pts));
    if (!fit || !(fit.slopeSd * level * perSlope > SLOPE_TOLERANCE)) break;
    h = Math.min(most, h * 1.25);
  }

  const k0 = pts[0].k;
  const k1 = pts[pts.length - 1].k;
  // six grid points to a window, so the curve between them is the fitted one
  const n = Math.min(601, Math.max(41, pts.length * 2, Math.ceil(((k1 - k0) / h) * 6) + 1));
  const out: Array<{ k: number; iv: number }> = [];
  for (let i = 0; i < n; i += 1) {
    const k = k0 + ((k1 - k0) * i) / (n - 1);
    const fit = localFit(pts, k, windowAt(k, h, pts));
    if (fit) out.push({ k, iv: fit.iv });
  }
  return { points: out, windowMoves: scale > 0 ? h / scale : 0, leftOut, noise };
}

/** The smoothed curve alone (see smoothSwings). */
export function smoothSmile(points: SwingPoint[], scale: number): Array<{ k: number; iv: number }> {
  return smoothSwings(points, scale).points;
}

/* ---- a curve that makes sense as chances ---- */

/** a chance may come out this far the wrong way round, as a share of $1, before the strikes that say so count as unsound */
export const UNSOUND = 0.0005;

export interface Sound {
  points: Array<{ k: number; iv: number }>;
  /** points moved so that no chance comes out negative */
  mended: number;
  /** points dropped at the two ends, where the quotes do not make a curve that can be read as chances */
  trimmed: number;
}

/**
 * The smoothed curve, made to say something possible. The chance of finishing above a level
 * can only fall as the level rises, which in option prices means the call price falls as the
 * strike rises and bends upward. Thin quotes far from the money can break that: on 29 November
 * 2026 the Nasdaq 100 curve for the next close turned down over its last few strikes, and the
 * fair price of "25,600 or above" came out under the fair price of "25,700 or above".
 *
 * Working outward from the money, a point that breaks the rule is moved to the nearest price
 * that keeps it, and its swing solved again. Where the break is more than UNSOUND and runs to
 * the end of the curve, that end is cut off: past it a contract is given no fair price, the
 * same as past the last strike read, and not a made-up one. `tYears` is the options' life.
 */
export function soundSwings(points: Array<{ k: number; iv: number }>, tYears: number): Sound {
  const n = points.length;
  const same: Sound = { points, mended: 0, trimmed: 0 };
  if (n < 5 || !(tYears > 0)) return same;
  const K = points.map((p) => Math.exp(p.k));
  const c = points.map((p, i) => black76Call(1, K[i], p.iv, tYears));
  let m = 0;
  for (let i = 1; i < n; i += 1) if (Math.abs(points[i].k) < Math.abs(points[m].k)) m = i;
  m = Math.min(n - 3, Math.max(1, m));
  const slope = (i: number): number => (c[i + 1] - c[i]) / (K[i + 1] - K[i]);
  const moved = new Array<boolean>(n).fill(false);
  const far = new Array<boolean>(n).fill(false);
  const set = (i: number, price: number, by: number): void => {
    c[i] = price;
    moved[i] = true;
    if (by > UNSOUND) far[i] = true;
  };
  // below the money: each stretch must be at least as steep as the one above it, and no steeper than a dollar for a dollar
  for (let i = m - 1; i >= 0; i -= 1) {
    const s = slope(i);
    const next = Math.max(-1, slope(i + 1));
    const w = K[i + 1] - K[i];
    if (s > next + 1e-10) set(i, c[i + 1] - next * w, s - next);
    else if (s < -1 - 1e-10) set(i, c[i + 1] + w, -1 - s);
  }
  // above it: each stretch at most as steep as the one below it, and never rising
  for (let i = m + 2; i < n; i += 1) {
    const s = slope(i - 1);
    const prev = Math.min(0, slope(i - 2));
    const w = K[i] - K[i - 1];
    if (s < prev - 1e-10) set(i, c[i - 1] + prev * w, prev - s);
    else if (s > 1e-10) set(i, c[i - 1], s);
  }
  const mended = moved.filter(Boolean).length;
  if (!mended) return same;
  const out = points.map((p, i) => {
    if (!moved[i]) return p;
    const iv = impliedVol(1, K[i], tYears, c[i], "C");
    // a price with no swing behind it cannot be mended: the stretch is unsound
    if (iv === null) far[i] = true;
    return { k: p.k, iv: iv ?? p.iv };
  });
  // an end that is moved all the way out, and by more than a hair anywhere, is cut off
  let from = 0;
  while (from < m - 1 && moved[from]) from += 1;
  if (!far.slice(0, from).some(Boolean)) from = 0;
  let to = n;
  while (to > m + 2 && moved[to - 1]) to -= 1;
  if (!far.slice(to).some(Boolean)) to = n;
  const kept = out.slice(from, to);
  if (kept.length < 5 || !(kept[0].k < 0) || !(kept[kept.length - 1].k > 0)) return { points: out, mended, trimmed: 0 };
  return { points: kept, mended: mended - (n - kept.length), trimmed: n - kept.length };
}

/* ---- reading the curve ---- */

/** the bend of the cubic through a smile's points at each of them, worked out once per smile */
const BENDS = new WeakMap<object, Float64Array>();

function bendsOf(p: Array<{ k: number; iv: number }>): Float64Array {
  const had = BENDS.get(p);
  if (had) return had;
  const n = p.length;
  const y2 = new Float64Array(n);
  const u = new Float64Array(n);
  for (let i = 1; i < n - 1; i += 1) {
    const sig = (p[i].k - p[i - 1].k) / (p[i + 1].k - p[i - 1].k);
    const q = sig * y2[i - 1] + 2;
    y2[i] = (sig - 1) / q;
    const d = (p[i + 1].iv - p[i].iv) / (p[i + 1].k - p[i].k) - (p[i].iv - p[i - 1].iv) / (p[i].k - p[i - 1].k);
    u[i] = ((6 * d) / (p[i + 1].k - p[i - 1].k) - sig * u[i - 1]) / q;
  }
  y2[n - 1] = 0;
  for (let i = n - 2; i >= 0; i -= 1) y2[i] = y2[i] * y2[i + 1] + u[i];
  BENDS.set(p, y2);
  return y2;
}

/**
 * The swing at a distance from the forward; `beyond` when that is past the last strike read.
 * Between the smile's points the curve is a cubic with no corners: a fair price is the slope
 * of the option price, and a corner in the swing would be a jump in it.
 */
export function ivAt(smile: Pick<MacroSmile, "points">, k: number): { iv: number; beyond: boolean } {
  const p = smile.points;
  if (k <= p[0].k) return { iv: p[0].iv, beyond: k < p[0].k - 1e-9 };
  const last = p[p.length - 1];
  if (k >= last.k) return { iv: last.iv, beyond: k > last.k + 1e-9 };
  let lo = 0;
  let hi = p.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p[mid].k <= k) lo = mid;
    else hi = mid;
  }
  const h = p[hi].k - p[lo].k;
  const a = (p[hi].k - k) / h;
  const b = 1 - a;
  if (p.length < 3) return { iv: a * p[lo].iv + b * p[hi].iv, beyond: false };
  const y2 = bendsOf(p);
  const iv = a * p[lo].iv + b * p[hi].iv + (((a ** 3 - a) * y2[lo] + (b ** 3 - b) * y2[hi]) * h * h) / 6;
  // between two points the curve stays between them, with a little room
  const low = Math.min(p[lo].iv, p[hi].iv);
  const high = Math.max(p[lo].iv, p[hi].iv);
  const room = 0.25 * (high - low) + 1e-4;
  return { iv: Math.min(high + room, Math.max(low - room, iv)), beyond: false };
}

export function atmIv(smile: Pick<MacroSmile, "points">): number {
  return ivAt(smile, 0).iv;
}

/** years from when the quotes were made to when the options settle */
export function smileYears(smile: Pick<MacroSmile, "expiryMs" | "asOfMs">): number {
  return (smile.expiryMs - smile.asOfMs) / YEAR_MS;
}

/** One side's swing at a strike, and how far it may be off given the width of its quote. */
function sideSwing(q: Quote | undefined, type: "C" | "P", strike: number, forward: number, discount: number, t: number): { iv: number; sd: number; width: number } | null {
  if (!q) return null;
  const intrinsic = discount * (type === "C" ? Math.max(forward - strike, 0) : Math.max(strike - forward, 0));
  const timeValue = q.mid - intrinsic;
  // a quote wider than 70% of what it says about the swing (its price over what it is worth if nothing moves) says too little
  if (!(timeValue > 0) || (2 * q.half) / timeValue > 0.7) return null;
  const iv = impliedVol(forward, strike, t, q.mid / discount, type);
  if (iv === null) return null;
  const d1 = (Math.log(forward / strike) + 0.5 * iv * iv * t) / (iv * Math.sqrt(t));
  const vega = forward * normPdf(d1) * Math.sqrt(t);
  if (!(vega > 0)) return null;
  // `sd` is what the strike counts for in the curve, with a floor so no quote counts as exact; `width` is the quote as it stood
  return { iv, sd: Math.max(q.half, WIDTH_FLOOR * strike) / discount / vega, width: q.half / discount / vega };
}

/** the width of the quotes is never taken to leave the swing unknown by more than this share */
export const MAX_QUOTE_SHARE = 0.5;

/**
 * How far the swing near the money may be off, as a share of itself, given how wide the quotes
 * it was read from were. Each strike's swing is known to half its quote's width; the figure is
 * the lower quartile of that over the strikes within one standard move of the forward, so a
 * quarter of them were at least that tight, and never less than a third of the typical one, so
 * one quote printed with no width does not speak for the rest (the smoothing holds it to the
 * same floor). With the option market open it is a fraction of a percent; before the open, on
 * indicative quotes several dollars wide, it is tens of percent, and the band says so.
 */
export function quoteShareOf(points: SwingPoint[], scale: number): number {
  const near = points.filter((p) => Math.abs(p.k) <= scale && p.sd !== undefined && p.sd >= 0 && p.iv > 0);
  const use = near.length >= 3 ? near : points.filter((p) => p.sd !== undefined && p.sd >= 0 && p.iv > 0);
  if (!use.length) return 0;
  const shares = use.map((p) => (p.sd as number) / p.iv).sort((x, y) => x - y);
  const quartile = shares[Math.floor(shares.length / 4)];
  return Math.min(MAX_QUOTE_SHARE, Math.max(quartile, median(shares) / 3));
}

/** One expiry's quotes as a smoothed swing curve; null when the quotes cannot carry one. */
export function buildSmile(chain: OptionChain): MacroSmile | null {
  const t = (chain.expiryMs - chain.asOfMs) / YEAR_MS;
  if (!(t > 0)) return null;
  const fwd = impliedForward(chain.rows, t);
  if (!fwd) return null;
  const quotes = [...quotesByStrike(chain.rows).entries()].sort((x, y) => x[0] - y[0]);
  const sides = quotes.map(([strike, e]) => ({
    k: Math.log(strike / fwd.forward),
    call: sideSwing(e.c, "C", strike, fwd.forward, fwd.discount, t),
    put: sideSwing(e.p, "P", strike, fwd.forward, fwd.discount, t),
  }));
  // one standard move over the options' life, from the strike nearest the forward that has a swing
  let scale = 0;
  let near = Infinity;
  for (const s of sides) {
    const iv = (s.k < 0 ? s.put ?? s.call : s.call ?? s.put)?.iv;
    if (iv !== undefined && Math.abs(s.k) < near) {
      near = Math.abs(s.k);
      scale = iv * Math.sqrt(t);
    }
  }
  if (!(scale > 0)) return null;
  const raw: SwingPoint[] = [];
  const widths: SwingPoint[] = [];
  for (const s of sides) {
    // the put counts in full below the forward and fades above it, the call the other way, both by how tight they are
    const x = s.k / scale;
    const wp = s.put && x < 2 ? normCdf(-x) / s.put.sd ** 2 : 0;
    const wc = s.call && x > -2 ? normCdf(x) / s.call.sd ** 2 : 0;
    if (!(wp + wc > 0)) continue;
    const iv = (wp * (s.put?.iv ?? 0) + wc * (s.call?.iv ?? 0)) / (wp + wc);
    const sd = Math.sqrt((wp * wp * (s.put?.sd ?? 0) ** 2 + wc * wc * (s.call?.sd ?? 0) ** 2) / (wp + wc) ** 2);
    raw.push({ k: s.k, iv, sd });
    widths.push({ k: s.k, iv, sd: Math.sqrt((wp * wp * (s.put?.width ?? 0) ** 2 + wc * wc * (s.call?.width ?? 0) ** 2) / (wp + wc) ** 2) });
  }
  if (raw.length < 5 || !(raw[0].k < 0) || !(raw[raw.length - 1].k > 0)) return null;
  // strikes more than twelve standard moves away say nothing a ladder needs and would thin the grid
  const used = raw.filter((p) => Math.abs(p.k) <= SMILE_REACH * scale);
  if (used.length < 5) return null;
  const smooth = smoothSwings(used, scale);
  if (smooth.points.length < 5) return null;
  const sound = soundSwings(smooth.points, t);
  return {
    symbol: chain.symbol,
    expiryMs: chain.expiryMs,
    asOfMs: chain.asOfMs,
    forward: fwd.forward,
    discount: fwd.discount,
    points: sound.points,
    strikes: used.length - smooth.leftOut,
    windowMoves: smooth.windowMoves,
    quoteShare: quoteShareOf(widths, scale),
    ...(chain.morning ? { morning: true } : {}),
  };
}

/* ---- sources ---- */

export interface OptionWant {
  symbol: string;
  /** option roots that settle at the 4 PM close, preferred where a date has more than one */
  pmRoots: string[];
  /** the instants the Kalshi ladders settle */
  settleMs: number[];
}

export interface OptionSource {
  kind: "tradier" | "feed";
  /** who the quotes come from, in words, for the page */
  label: string;
  read(want: OptionWant, nowMs: number): Promise<OptionChain[]>;
}

/**
 * Which expiries to read: for each ladder, the one whose time left is nearest the ladder's own
 * (nearest as a ratio, so a week against a month is not "close"). At most `max`.
 */
export function pickExpiries(expiryMs: number[], settleMs: number[], nowMs: number, max = 6): number[] {
  const open = [...new Set(expiryMs)].filter((e) => e > nowMs).sort((a, b) => a - b);
  const picked: number[] = [];
  for (const w of [...new Set(settleMs)].filter((s) => s > nowMs).sort((a, b) => a - b)) {
    let best: number | null = null;
    let bestD = Infinity;
    for (const e of open) {
      const d = Math.abs(Math.log((e - nowMs) / (w - nowMs)));
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    if (best !== null && !picked.includes(best)) picked.push(best);
    if (picked.length >= max) break;
  }
  return picked.sort((a, b) => a - b);
}

const asArray = <T>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);

interface TradierOption {
  strike?: number;
  option_type?: string;
  bid?: number | null;
  ask?: number | null;
  root_symbol?: string;
  bid_date?: number;
  ask_date?: number;
  bidsize?: number | null;
  asksize?: number | null;
}

/** "2026-12-31" as the instant of a New York wall-clock time on that day. */
function dateAtEt(date: string, hh: number, mm: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? etToUtcMs(Number(m[1]), Number(m[2]), Number(m[3]), hh, mm) : null;
}

/** stamps this close together across a chain are one batch, not quoting */
const BATCH_SPREAD_MS = 2_000;
/** and a batch this old, outside option hours, is taken as the last close's quotes */
const BATCH_MIN_AGE_MS = 30 * 60_000;
/** outside option hours, a chain with size on fewer of its two-sided quotes than this is not being quoted */
export const MIN_SIZED_SHARE = 0.5;

/** True inside the hours listed options quote, 9:30 AM to 4:15 PM New York on a weekday. Holidays are not known. */
function optionHours(ms: number): boolean {
  const p = etParts(ms);
  const min = p.hh * 60 + p.mm;
  return p.dow >= 1 && p.dow <= 5 && min >= 9 * 60 + 30 && min < 16 * 60 + 15;
}

/** The last 4 PM New York close on a weekday at or before `ms`. Holidays and early closes are not known. */
export function lastClose(ms: number): number {
  for (let back = 0; back < 8; back += 1) {
    const p = etParts(ms - back * 86_400_000);
    const close = etToUtcMs(p.y, p.m, p.d, 16, 0);
    if (p.dow >= 1 && p.dow <= 5 && close <= ms) return close;
  }
  return ms;
}

/**
 * When a chain's quotes were made, from the time stamped on each two-sided quote.
 *
 * The middle stamp, not the newest: one quote refreshed a second ago does not make the rest of
 * the chain current.
 *
 * A chain whose stamps all fall within two seconds of each other, more than half an hour ago
 * and outside option hours, was stamped in one batch by the exchange's feed and has not been
 * quoted since. Measured on 30 November 2026 before the New York open: every Nasdaq-100 quote
 * carried one 3 AM stamp and every oil-fund quote one 6:30 AM stamp, and in both the forward
 * the prices implied was the last session's close, not that morning's market. Such a chain is
 * taken as quoted at the last 4 PM close before its stamp, so its swing is spread over the
 * whole time since and its age is counted from then.
 *
 * The half hour is there because live quoting also stamps a whole chain inside a second, and
 * it leaves a hole: a batch is read as live for its first half hour. Measured the same morning
 * at 8:15 AM New York: the feed stamped every Nasdaq-100 quote again, the swing read off them
 * went from 0.25 to 0.76 for that half hour, and 144 contracts were listed outside a band that
 * was wrong. What told the two apart was size: every quote of that batch carried no size on
 * either side, and every live quote (S&P 500 in its night session, the gold fund before the
 * open) carried size on both. So where the source says how many of the quotes carry size
 * (`sized`, a share from 0 to 1), a chain with size on under half of them outside option hours
 * is the last close's quotes at once, whatever its stamps say.
 */
export function quotedAt(stamps: number[], nowMs: number, sized?: number): number {
  const s = stamps.filter((x) => x > 0).map((x) => Math.min(x, nowMs)).sort((x, y) => x - y);
  if (!s.length) return nowMs;
  const mid = s[Math.floor(s.length / 2)];
  if (optionHours(mid)) return mid;
  if (sized !== undefined && sized < MIN_SIZED_SHARE) return lastClose(mid);
  const batch = s[Math.floor((3 * s.length) / 4)] - s[Math.floor(s.length / 4)] <= BATCH_SPREAD_MS;
  return batch && nowMs - mid > BATCH_MIN_AGE_MS ? lastClose(mid) : mid;
}

/**
 * Tradier's market data API (https://documentation.tradier.com/brokerage-api/markets): the
 * expiry dates of an underlying, then the chain of each date wanted. GET only; the token is
 * sent as a header and is never logged. Written to Tradier's published format and since run
 * against the live service.
 */
export class TradierSource implements OptionSource {
  readonly kind = "tradier" as const;
  readonly label: string;
  private readonly token: string;
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly dates = new Map<string, { at: number; dates: string[] }>();

  constructor(opts: { token: string; base?: string; fetchImpl?: typeof fetch }) {
    this.token = opts.token;
    this.base = (opts.base || "https://sandbox.tradier.com/v1").replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.label = this.base.includes("sandbox") ? "Tradier, delayed 15 minutes (developer token)" : "Tradier";
  }

  private async get(path: string): Promise<unknown> {
    const res = await this.fetchImpl(`${this.base}${path}`, { headers: { accept: "application/json", authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 401 || res.status === 403) throw new Error("the option source refused the token");
    if (!res.ok) throw new Error(`the option source answered ${res.status}`);
    return res.json();
  }

  private async expiryDates(symbol: string, nowMs: number): Promise<string[]> {
    const hit = this.dates.get(symbol);
    if (hit && nowMs - hit.at < 6 * 3_600_000) return hit.dates;
    const data = (await this.get(`/markets/options/expirations?symbol=${encodeURIComponent(symbol)}&includeAllRoots=true`)) as {
      expirations?: { date?: string | string[]; expiration?: Array<{ date?: string }> | { date?: string } } | null;
    };
    const e = data.expirations ?? {};
    const dates = [...asArray(e.date), ...asArray(e.expiration).flatMap((x) => (x?.date ? [x.date] : []))].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    this.dates.set(symbol, { at: nowMs, dates });
    return dates;
  }

  async read(want: OptionWant, nowMs: number): Promise<OptionChain[]> {
    const dates = await this.expiryDates(want.symbol, nowMs);
    // every date is taken as settling at the 4 PM close to choose which to read; the chain itself says which root it is
    const at = new Map<number, string>();
    for (const d of dates) {
      const ms = dateAtEt(d, 16, 0);
      if (ms !== null) at.set(ms, d);
    }
    const chains: OptionChain[] = [];
    for (const ms of pickExpiries([...at.keys()], want.settleMs, nowMs)) {
      const date = at.get(ms) as string;
      const data = (await this.get(`/markets/options/chains?symbol=${encodeURIComponent(want.symbol)}&expiration=${date}&greeks=false`)) as { options?: { option?: TradierOption | TradierOption[] } | null };
      const all = asArray(data.options?.option);
      const pm = all.filter((o) => want.pmRoots.includes(String(o.root_symbol ?? "")));
      // an index date can list a morning-settled root beside the 4 PM one: the 4 PM one is the one Kalshi's close matches
      const use = pm.length ? pm : all;
      const morning = want.pmRoots.length > 0 && pm.length === 0;
      const expiryMs = morning ? (dateAtEt(date, 9, 30) as number) : ms;
      const rows: ChainRow[] = [];
      const stamps: number[] = [];
      // a quote somebody stands behind has size on both sides; one the feed only stamped again has none
      let sized = 0;
      let sizesTold = false;
      for (const o of use) {
        const strike = Number(o.strike);
        const type = o.option_type === "call" ? "C" : o.option_type === "put" ? "P" : null;
        if (!(strike > 0) || !type) continue;
        const row: ChainRow = { strike, type, bid: Number(o.bid ?? 0) || 0, ask: Number(o.ask ?? 0) || 0 };
        rows.push(row);
        // only a quote with both sides is used for the swing, so only those say when the chain was quoted
        if (row.bid > 0 && row.ask >= row.bid) {
          stamps.push(Math.max(Number(o.bid_date ?? 0) || 0, Number(o.ask_date ?? 0) || 0));
          if (typeof o.bidsize === "number" || typeof o.asksize === "number") sizesTold = true;
          if (Number(o.bidsize) > 0 && Number(o.asksize) > 0) sized += 1;
        }
      }
      // a source that sends no sizes at all says nothing either way, and the stamps alone decide
      const sizedShare = sizesTold && stamps.length ? sized / stamps.length : undefined;
      if (rows.length) chains.push({ symbol: want.symbol, expiryMs, asOfMs: quotedAt(stamps, nowMs, sizedShare), rows, ...(morning ? { morning: true } : {}) });
    }
    return chains;
  }
}

/** A feed document as chains. Throws in plain words when it holds none that can be read. */
export function parseFeed(doc: unknown, nowMs: number): { source: string; chains: OptionChain[] } {
  const d = (doc ?? {}) as { source?: unknown; asOf?: unknown; chains?: unknown };
  const top = Date.parse(String(d.asOf ?? ""));
  const chains: OptionChain[] = [];
  for (const c of asArray(d.chains as unknown[])) {
    const ch = (c ?? {}) as { symbol?: unknown; expiry?: unknown; asOf?: unknown; rows?: unknown; morning?: unknown };
    const expiryMs = Date.parse(String(ch.expiry ?? ""));
    const own = Date.parse(String(ch.asOf ?? ""));
    const asOfMs = Number.isFinite(own) ? own : Number.isFinite(top) ? top : nowMs;
    if (typeof ch.symbol !== "string" || !Number.isFinite(expiryMs)) continue;
    const rows: ChainRow[] = [];
    for (const r of asArray(ch.rows as unknown[])) {
      const [strike, type, bid, ask] = Array.isArray(r) ? r : [(r as ChainRow)?.strike, (r as ChainRow)?.type, (r as ChainRow)?.bid, (r as ChainRow)?.ask];
      const t = String(type ?? "").toUpperCase().slice(0, 1);
      if (!(Number(strike) > 0) || (t !== "C" && t !== "P") || !Number.isFinite(Number(bid)) || !Number.isFinite(Number(ask))) continue;
      rows.push({ strike: Number(strike), type: t, bid: Number(bid), ask: Number(ask) });
    }
    if (rows.length) chains.push({ symbol: ch.symbol.toUpperCase(), expiryMs, asOfMs, rows, ...(ch.morning === true ? { morning: true } : {}) });
  }
  if (!chains.length) throw new Error("the option feed holds no chain that can be read");
  return { source: typeof d.source === "string" && d.source.trim() ? d.source.trim().slice(0, 160) : "a connected option feed", chains };
}

/** Chains from an address or a file in the feed format. Read at most once every 30 seconds. */
export class FeedSource implements OptionSource {
  readonly kind = "feed" as const;
  label = "a connected option feed";
  private readonly url: string;
  private readonly file: string;
  private readonly fetchImpl: typeof fetch;
  private held: { at: number; chains: OptionChain[] } | null = null;

  constructor(opts: { url?: string; file?: string; fetchImpl?: typeof fetch }) {
    this.url = opts.url ?? "";
    this.file = opts.file ?? "";
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async load(nowMs: number): Promise<OptionChain[]> {
    if (this.held && nowMs - this.held.at < 30_000) return this.held.chains;
    let doc: unknown;
    if (this.file) {
      doc = JSON.parse(await readFile(this.file, "utf8"));
    } else {
      const res = await this.fetchImpl(this.url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`the option feed answered ${res.status}`);
      doc = await res.json();
    }
    const parsed = parseFeed(doc, nowMs);
    this.label = parsed.source;
    this.held = { at: nowMs, chains: parsed.chains };
    return parsed.chains;
  }

  async read(want: OptionWant, nowMs: number): Promise<OptionChain[]> {
    const mine = (await this.load(nowMs)).filter((c) => c.symbol === want.symbol.toUpperCase());
    const keep = new Set(pickExpiries(mine.map((c) => c.expiryMs), want.settleMs, nowMs));
    return mine.filter((c) => keep.has(c.expiryMs));
  }
}

/** The source the settings connect, or null with none. A token wins over a feed. */
export function optionSourceFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): OptionSource | null {
  const token = (env.MACRO_OPTIONS_TRADIER_TOKEN ?? "").trim();
  if (token) return new TradierSource({ token, base: env.MACRO_OPTIONS_TRADIER_BASE, fetchImpl });
  const url = (env.MACRO_OPTIONS_FEED_URL ?? "").trim();
  const file = (env.MACRO_OPTIONS_FEED_FILE ?? "").trim();
  if (file) return new FeedSource({ file, fetchImpl });
  if (/^https:\/\//.test(url)) return new FeedSource({ url, fetchImpl });
  return null;
}
