/**
 * Kalshi's index, gold and oil contracts against futures and options (src/btcCurve/macro): the
 * rule table's dates and futures months, the swing read off option quotes, the market clock,
 * the fair price of a row, its band, and what stands outside the band after the fee.
 *
 * No network. The option chains are made here from a swing curve that is known, so what the
 * code reads back can be checked against it, with quotes as wide, as noisy and as lopsided as
 * index options show after a close; the Tradier answers are in the shape its documentation
 * publishes.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { black76Call, normCdf } from "../src/btcCurve/model";
import { takerFeeCents } from "../src/btcCurve/analytics";
import { ASSETS, assetSpec, etParts, etToUtcMs, quarterlyFutures, ruleMonth, ruleMonthSymbol, thirdFridayMs } from "../src/btcCurve/macro/contracts";
import { FeedSource, MAX_QUOTE_SHARE, MAX_RATE, SLOPE_TOLERANCE, TradierSource, MIN_SIZED_SHARE, lastClose, quoteShareOf, quotedAt, WINDOW_MAX, WINDOW_MIN, atmIv, buildSmile, impliedForward, impliedVol, ivAt, optionSourceFromEnv, parseFeed, pickExpiries, smileYears, smoothSmile, smoothSwings, soundSwings, UNSOUND } from "../src/btcCurve/macro/options";
import { CLOSE_LAST_TEN_SHARE, DAY_UNITS, dayUnits, sessionShare, MAX_BAND, MAX_LIFE_RATIO, MAX_LIFE_STRETCH, MAX_SWING_SHARE, MIN_QTY, SWING_BASE, SWING_PER_DAY_OLD, SWING_PER_DOUBLING, bandShare, clockUnits, fairRow, impliedRate, movementYears, nextSession, nextTrading, probAbove, sessionOpen, smileFor, standoutOf, swingShare } from "../src/btcCurve/macro/model";
import type { ChainRow, LadderRow, MacroSmile, OptionChain } from "../src/btcCurve/macro/types";

const YEAR_MS = 365 * 86_400_000;
const AS_OF = Date.parse("2026-11-27T18:15:00Z");
const EXPIRY = Date.parse("2026-12-31T21:00:00Z");
const T = (EXPIRY - AS_OF) / YEAR_MS;
const F = 7321.24;
const D = 0.99552;
/** the swing curve the test chains are priced on: about what S&P 500 options showed that day */
const skew = (k: number): number => 0.1928 - 0.62 * k + 1.9 * k * k;

/** Calls and puts at every strike, priced on a known forward, discount and swing curve; `noise` wiggles the swing strike by strike. */
function chainOf(opts: { forward?: number; discount?: number; t?: number; iv?: (k: number) => number; from?: number; to?: number; step?: number; spread?: number; noise?: number } = {}): ChainRow[] {
  const fwd = opts.forward ?? F;
  const dsc = opts.discount ?? D;
  const t = opts.t ?? T;
  const iv = opts.iv ?? skew;
  const rows: ChainRow[] = [];
  let i = 0;
  for (let k = opts.from ?? 5600; k <= (opts.to ?? 8600); k += opts.step ?? 25) {
    const wiggle = 1 + (opts.noise ?? 0) * (i % 2 === 0 ? 1 : -1);
    i += 1;
    const call = black76Call(fwd, k, iv(Math.log(k / fwd)) * wiggle, t) * dsc;
    const put = call - dsc * (fwd - k);
    const half = (opts.spread ?? 0) / 2;
    rows.push({ strike: k, type: "C", bid: Math.max(0, call - half), ask: call + half });
    rows.push({ strike: k, type: "P", bid: Math.max(0, put - half), ask: put + half });
  }
  return rows;
}

const chain = (rows: ChainRow[], over: Partial<OptionChain> = {}): OptionChain => ({ symbol: "SPX", expiryMs: EXPIRY, asOfMs: AS_OF, rows, ...over });

/** The chance of finishing above a level under the known curve: the slope of the call price against the strike. */
function trueAbove(level: number, fwd = F, t = T, iv = skew): number {
  const h = 0.01;
  const c = (k: number): number => black76Call(fwd, k, iv(Math.log(k / fwd)), t);
  return (c(level - h) - c(level + h)) / (2 * h);
}

test("rule table: four markets, each with its Kalshi series, what it settles on, and a futures contract that offsets it", () => {
  assert.deepEqual(ASSETS.map((a) => a.id), ["sp500", "nasdaq100", "gold", "oil"]);
  assert.deepEqual(assetSpec("sp500").series.map((s) => [s.ticker, s.tenor]), [["KXINXY", "yearly"], ["KXINX", "daily"], ["KXINXU", "hourly"], ["KXINX15M", "fifteen"]]);
  assert.deepEqual(assetSpec("nasdaq100").series.map((s) => s.ticker), ["KXNASDAQ100Y", "KXNASDAQ100", "KXNASDAQ100U"]);
  assert.deepEqual(assetSpec("oil").series.map((s) => s.ticker), ["KXWTI", "KXWTIW"]);
  assert.deepEqual(ASSETS.map((a) => [a.offset.short, a.offset.dollarsPerUnit]), [["MES", 5], ["MNQ", 2], ["MGC", 10], ["MCL", 100]]);
  // the two that are easy to get wrong: the indexes settle on the index and not a future; oil on ICE's settlement, not CME's
  assert.match(assetSpec("sp500").settlesOn, /Not a futures price/);
  assert.match(assetSpec("oil").settlesOn, /ICE/);
  assert.match(assetSpec("gold").settlesOn, /Pyth/);
  for (const a of ASSETS) assert.ok(a.basisBand > 0 && a.basisBand < 0.01, a.id);
  assert.throws(() => assetSpec("silver" as never));
});

test("New York time: the instant of a wall-clock time, in winter and in summer", () => {
  assert.equal(etToUtcMs(2026, 11, 30, 16), Date.parse("2026-11-30T21:00:00Z"));
  assert.equal(etToUtcMs(2026, 7, 1, 16), Date.parse("2026-07-01T20:00:00Z"));
  assert.equal(etToUtcMs(2026, 12, 18, 9, 30), Date.parse("2026-12-18T14:30:00Z"));
  // the Sunday the clocks go back (1 Nov 2026): 4 PM is still found
  assert.equal(etToUtcMs(2026, 11, 1, 16), Date.parse("2026-11-01T21:00:00Z"));
  const sunday = etParts(Date.parse("2026-11-29T06:15:00Z"));
  assert.deepEqual([sunday.dow, sunday.hh, sunday.mm, sunday.d], [0, 1, 15, 29]);
});

test("futures months: the two nearest quarterly index futures, and the month an oil contract's rule names", () => {
  assert.equal(thirdFridayMs(2026, 12), Date.parse("2026-12-18T14:30:00Z"));
  assert.equal(thirdFridayMs(2027, 3), Date.parse("2027-03-19T13:30:00Z"));
  assert.deepEqual(quarterlyFutures("ES", ".CME", Date.parse("2026-11-29T06:00:00Z")).map((m) => m.symbol), ["ESZ26.CME", "ESH27.CME"]);
  assert.deepEqual(quarterlyFutures("NQ", ".CME", Date.parse("2026-11-29T06:00:00Z")).map((m) => m.label), ["Dec 26", "Mar 27"]);
  // once December has stopped trading the next two are read
  assert.deepEqual(quarterlyFutures("ES", ".CME", Date.parse("2026-12-18T15:00:00Z")).map((m) => m.symbol), ["ESH27.CME", "ESM27.CME"]);

  const rule = "If the daily settlement price for WTI crude oil(January 2027 contract) on November 30, 2026 is above 90.99 USD/Bbl, then the market resolves to Yes.";
  assert.deepEqual(ruleMonth(rule), { month: 1, year: 2027 });
  assert.deepEqual(ruleMonthSymbol("CL", ".NYM", rule), { symbol: "CLF27.NYM", label: "Jan 27" });
  assert.equal(ruleMonthSymbol("CL", ".NYM", "If the S&P 500 index value is above 7245, then the market resolves to Yes."), null);
  assert.equal(ruleMonth("WTI crude oil(Smarch 2027 contract)"), null);
});

test("forward and discount: both come back out of call minus put", () => {
  const got = impliedForward(chainOf());
  assert.ok(got);
  assert.ok(Math.abs(got.forward - F) < 0.01, `forward ${got.forward}`);
  assert.ok(Math.abs(got.discount - D) < 1e-5, `discount ${got.discount}`);
  // quotes with a bid and an offer: the middles carry the same line
  const wide = impliedForward(chainOf({ spread: 1.2 }));
  assert.ok(wide && Math.abs(wide.forward - F) < 0.05);
  // one side only, or nothing bid: no forward, and no guess
  assert.equal(impliedForward(chainOf().filter((r) => r.type === "C")), null);
  assert.equal(impliedForward(chainOf().map((r) => ({ ...r, bid: 0, ask: 0 }))), null);
});

test("forward and discount: tight quotes set them, a wide quote does not move them, and the interest rate stays between nothing and 10% a year", () => {
  // three days of life, quotes at the money a few cents wide; the calls deep in the money quoted 60 wide with their middles 25 too high
  const t = 3 / 365;
  const d = Math.exp(-0.04 * t);
  const rows = chainOf({ t, discount: d, spread: 0.3 }).map((r) => (r.type === "C" && r.strike < F - 150 ? { ...r, bid: r.bid - 5, ask: r.ask + 55 } : r));
  const got = impliedForward(rows, t);
  assert.ok(got && Math.abs(got.forward - F) < 0.15, `forward ${got?.forward}`);
  // the same quotes with every strike counting alike: the wide ones pull the line, and the rate it gives is not one
  const flatRate = -Math.log(got.discount) / t;
  assert.ok(flatRate >= 0 && flatRate <= MAX_RATE + 1e-12, `rate ${flatRate}`);
  // a first guess off to one side: one strike far below the money whose call and put are quoted the same, wide
  const fooled = [...chainOf({ t, discount: d, spread: 0.3 }).filter((r) => r.strike !== 6800), { strike: 6800, type: "C" as const, bid: 300, ask: 700 }, { strike: 6800, type: "P" as const, bid: 300, ask: 700 }];
  const still = impliedForward(fooled, t);
  assert.ok(still && Math.abs(still.forward - F) < 0.15, `forward ${still?.forward}`);
  // over three days the quotes cannot tell 3% from 6%: whatever the line says, the rate is kept inside the range and the forward does not move with it
  for (const rate of [-0.5, 0.9]) {
    const off = impliedForward(chainOf({ t, discount: Math.exp(-rate * t), spread: 0.3 }), t);
    assert.ok(off && Math.abs(off.forward - F) < 0.05, `forward ${off?.forward} with the quotes implying ${rate}`);
    const r = -Math.log(off.discount) / t;
    assert.ok(r >= -1e-12 && r <= MAX_RATE + 1e-12, `rate ${r}`);
  }
  assert.equal(MAX_RATE, 0.1);
});

test("implied swing: a price goes in and its swing comes out, for a call and for a put", () => {
  for (const [k, iv] of [[7000, 0.2345], [7400, 0.1822], [7800, 0.1414], [6200, 0.34]] as const) {
    const call = black76Call(F, k, iv, T);
    const type = k < F ? "P" : "C";
    const price = type === "C" ? call : call - (F - k);
    const got = impliedVol(F, k, T, price, type);
    assert.ok(got !== null && Math.abs(got - iv) < 1e-4, `${k}: ${got}`);
  }
  // at or under what the option is worth if nothing moves there is no swing to solve
  assert.equal(impliedVol(F, 7000, T, F - 7000, "C"), null);
  assert.equal(impliedVol(F, 7600, T, 0, "C"), null);
  assert.equal(impliedVol(F, 7600, 0, 12, "C"), null);
});

test("smile: the lean of the option market is read back off the quotes", () => {
  const smile = buildSmile(chain(chainOf({ spread: 0.4 })));
  assert.ok(smile);
  assert.ok(Math.abs(smile.forward - F) < 0.05 && Math.abs(smile.discount - D) < 1e-4);
  assert.ok(Math.abs(atmIv(smile) - skew(0)) < 0.001, `at the money ${atmIv(smile)}`);
  for (const k of [6600, 7000, 7200, 7400, 7600, 7800, 8000]) {
    const got = ivAt(smile, Math.log(k / smile.forward));
    assert.ok(!got.beyond && Math.abs(got.iv - skew(Math.log(k / F))) < 0.0015, `${k}: ${got.iv} against ${skew(Math.log(k / F))}`);
  }
  // past the last strike read the curve is not trusted
  assert.ok(ivAt(smile, Math.log(3000 / smile.forward)).beyond);
  assert.ok(ivAt(smile, Math.log(12000 / smile.forward)).beyond);
  assert.ok(Math.abs(smileYears(smile) - T) < 1e-12);
  assert.ok(Math.abs(impliedRate(smile) - -Math.log(D) / T) < 0.002);
});

test("smile: what cannot carry a curve gives none", () => {
  assert.equal(buildSmile(chain(chainOf(), { asOfMs: EXPIRY + 1 })), null, "quotes made after the options settled");
  assert.equal(buildSmile(chain(chainOf().map((r) => ({ ...r, bid: 0, ask: 0 })))), null, "nothing bid");
  assert.equal(buildSmile(chain(chainOf({ from: 7325, to: 7500 }))), null, "strikes on one side of the forward only");
  assert.equal(buildSmile(chain(chainOf({ from: 7300, to: 7350, step: 25 }))), null, "too few strikes");
  // a quote wider than 70% of its own middle is left out; with every quote that wide there is no curve
  assert.equal(buildSmile(chain(chainOf().map((r) => ({ ...r, bid: r.ask * 0.2 })))), null);
});

test("smile: noise between neighbouring strikes does not reach the fair price", () => {
  // every other strike's swing 1.5% high, the ones between 1.5% low: about a third of a point each way
  const noisy = buildSmile(chain(chainOf({ noise: 0.015, spread: 0.4 })));
  assert.ok(noisy);
  let worst = 0;
  for (let level = 6800; level <= 7900; level += 50) {
    const got = probAbove(noisy, noisy.forward, level, T).p;
    worst = Math.max(worst, Math.abs(got - trueAbove(level)));
  }
  assert.ok(worst < 0.006, `worst miss ${(worst * 100).toFixed(2)} cents`);
  // the same quotes joined strike to strike with no smoothing miss by several cents: the slope magnifies the wiggle
  const raw = { ...noisy, points: chainOf({ noise: 0.015 }).filter((r) => r.type === "C").map((r) => ({ k: Math.log(r.strike / F), iv: skew(Math.log(r.strike / F)) * (((r.strike - 5600) / 25) % 2 === 0 ? 1.015 : 0.985) })) };
  let rawWorst = 0;
  for (let level = 6800; level <= 7900; level += 50) rawWorst = Math.max(rawWorst, Math.abs(probAbove(raw, F, level + 12.5, T).p - trueAbove(level + 12.5)));
  assert.ok(rawWorst > 0.03, `unsmoothed worst miss ${(rawWorst * 100).toFixed(2)} cents`);
  // smoothing leaves a clean curve where it was
  const clean = smoothSmile([-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2].map((k) => ({ k, iv: skew(k) })), 0.06);
  for (const p of clean) assert.ok(Math.abs(p.iv - skew(p.k)) < 0.004, `${p.k}`);
});

/* ---- quotes as an index shows them after a close ---- */

/** A fixed stream of numbers: the tests below are the same on every run. */
function rng(seed: number): { uniform: () => number; normal: () => number } {
  let s = seed >>> 0;
  const uniform = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return { uniform, normal: () => Math.sqrt(-2 * Math.log(uniform() + 1e-12)) * Math.cos(2 * Math.PI * uniform()) };
}

interface Market {
  forward: number;
  days: number;
  atm: number;
  /** strikes: [how far each way, step] */
  steps: Array<[number, number]>;
  /** a quote's width given its price */
  width: (price: number) => number;
  /** how far a quote's middle sits from the price, as a share of its width (one standard deviation) */
  noise: number;
  /** the share of offers pulled three widths away, and in-the-money quotes three times as wide: a chain read after the close */
  blown?: number;
}

/** A swing curve like a short-dated index's: higher below the money, flattening above it, in standard moves. */
function indexCurve(m: Market): { t: number; scale: number; iv: (k: number) => number; above: (level: number) => number } {
  const t = m.days / 365;
  const scale = m.atm * Math.sqrt(t);
  const iv = (k: number): number => {
    const x = k / scale;
    return m.atm * Math.max(0.35, 1 - 0.09 * x + (0.03 * x * x) / (1 + 0.15 * x * x));
  };
  const call = (strike: number): number => black76Call(m.forward, strike, iv(Math.log(strike / m.forward)), t);
  return { t, scale, iv, above: (level) => (call(level - 0.01) - call(level + 0.01)) / 0.02 };
}

function noisyChain(m: Market, seed: number): OptionChain {
  const r = rng(seed);
  const c = indexCurve(m);
  const d = Math.exp(-0.04 * c.t);
  const strikes = new Set<number>();
  for (const [reach, step] of m.steps) for (let k = Math.ceil((m.forward - reach) / step) * step; k <= m.forward + reach; k += step) strikes.add(k);
  const rows: ChainRow[] = [];
  for (const k of [...strikes].sort((a, b) => a - b)) {
    const call = black76Call(m.forward, k, c.iv(Math.log(k / m.forward)), c.t) * d;
    for (const [type, value] of [["C", call], ["P", call - d * (m.forward - k)]] as const) {
      const inTheMoney = (type === "C") === (k < m.forward);
      const w = m.width(value) * (m.blown && inTheMoney ? 3 : 1);
      const mid = value + m.noise * w * r.normal();
      const bid = Math.max(0, Math.floor((mid - w / 2) * 10) / 10);
      const ask = Math.ceil((mid + w / 2 + (m.blown && r.uniform() < m.blown ? 3 * w : 0)) * 10) / 10;
      if (ask > 0) rows.push({ strike: k, type, bid, ask });
    }
  }
  const asOfMs = Date.parse("2026-12-01T18:00:00Z");
  return { symbol: "NDX", expiryMs: asOfMs + m.days * 86_400_000, asOfMs, rows };
}

/** How far the fair prices read back off a chain sit from the truth, on brackets `bracket` wide across two standard moves each way. */
function misses(m: Market, seeds: number[], bracket: number): { typicalAbove: number; worstAbove: number; typicalBracket: number; worstBracket: number; holes: number; windows: number[]; forwardOff: number; rates: number[] } {
  const c = indexCurve(m);
  const above: number[] = [];
  const brackets: number[] = [];
  const windows: number[] = [];
  const rates: number[] = [];
  let holes = 0;
  let forwardOff = 0;
  for (const seed of seeds) {
    const smile = buildSmile(noisyChain(m, seed));
    assert.ok(smile, `seed ${seed}: the quotes carry a curve`);
    windows.push(smile.windowMoves as number);
    rates.push(impliedRate(smile));
    forwardOff = Math.max(forwardOff, Math.abs(smile.forward - m.forward));
    // priced at the true forward: what is measured is the curve, not the forward read
    const at = { ...smile, forward: m.forward };
    const lo = Math.ceil((m.forward * (1 - 2 * c.scale)) / bracket) * bracket;
    const ps: number[] = [];
    for (let level = lo; level <= m.forward * (1 + 2 * c.scale); level += bracket) {
      const p = probAbove(at, m.forward, level, c.t).p;
      ps.push(p);
      above.push(p - c.above(level));
    }
    for (let i = 1; i < ps.length; i += 1) {
      const want = c.above(lo + (i - 1) * bracket) - c.above(lo + i * bracket);
      brackets.push(ps[i - 1] - ps[i] - want);
      // a hole: a bracket that should hold two cents or more reads under a quarter of it
      if (want >= 0.02 && ps[i - 1] - ps[i] < 0.25 * want) holes += 1;
    }
  }
  const rms = (x: number[]): number => Math.sqrt(x.reduce((a, b) => a + b * b, 0) / x.length);
  const worst = (x: number[]): number => x.reduce((a, b) => Math.max(a, Math.abs(b)), 0);
  return { typicalAbove: rms(above), worstAbove: worst(above), typicalBracket: rms(brackets), worstBracket: worst(brackets), holes, windows, forwardOff, rates };
}

const SEEDS = Array.from({ length: 20 }, (_, i) => 1000 + 37 * i);
const NDX_STEPS: Array<[number, number]> = [[600, 10], [1500, 25], [3500, 50]];
const NASDAQ: Market = { forward: 26709, days: 1.1, atm: 0.19, steps: NDX_STEPS, width: (p) => 1.5 + 0.06 * p, noise: 0.2 };

test("smile from wide, noisy quotes (Nasdaq 100 options a day out): the fair prices stay within a cent or so, and no bracket loses its chance", () => {
  const got = misses(NASDAQ, SEEDS, 50);
  const line = `above a level: typically ${(got.typicalAbove * 100).toFixed(2)}c, worst ${(got.worstAbove * 100).toFixed(2)}c; brackets: typically ${(got.typicalBracket * 100).toFixed(2)}c, worst ${(got.worstBracket * 100).toFixed(2)}c; holes ${got.holes}`;
  // the code this replaced, on quotes made the same way: 0.9c typical and 4.1c worst above a level, 1.5c and 6.4c on brackets, 30 brackets under a quarter of their chance
  assert.ok(got.typicalAbove < 0.004 && got.worstAbove < 0.015, line);
  assert.ok(got.typicalBracket < 0.005 && got.worstBracket < 0.018, line);
  assert.ok(got.holes <= 1, line);
  assert.ok(got.forwardOff < 1.5, `forward off by ${got.forwardOff} index points at most`);
  // quotes this wide are smoothed over more strikes than the least, and never past the most
  assert.ok(got.windows.every((w) => w > WINDOW_MIN + 0.05 && w <= WINDOW_MAX + 1e-9), `windows ${got.windows.map((w) => w.toFixed(2)).join(" ")}`);
});

test("smile from quotes read after the close: offers pulled away and wide in-the-money quotes do not put a step in the curve at the forward", () => {
  const got = misses({ ...NASDAQ, days: 3.1, blown: 0.25 }, SEEDS, 50);
  const line = `above a level: typically ${(got.typicalAbove * 100).toFixed(2)}c, worst ${(got.worstAbove * 100).toFixed(2)}c; brackets: typically ${(got.typicalBracket * 100).toFixed(2)}c, worst ${(got.worstBracket * 100).toFixed(2)}c; holes ${got.holes}; forward off ${got.forwardOff.toFixed(2)}`;
  // the code this replaced lost the curve altogether on 30 of 40 such chains and missed by 13c on the rest
  assert.ok(got.typicalAbove < 0.005 && got.worstAbove < 0.02, line);
  assert.ok(got.typicalBracket < 0.004 && got.worstBracket < 0.02, line);
  assert.equal(got.holes, 0, line);
  assert.ok(got.forwardOff < 4, line);
  assert.ok(got.rates.every((r) => r >= 0 && r <= MAX_RATE + 1e-12), "a rate read off three days of options is kept in range, whatever the quotes say");
});

test("smile from tight quotes (S&P 500 options): the narrow window is kept, so the curve's own shape is", () => {
  const sp: Market = { forward: 7321, days: 32, atm: 0.155, steps: [[600, 5], [1200, 25], [2400, 50]], width: (p) => 0.3 + 0.01 * p, noise: 0.2 };
  const got = misses(sp, SEEDS.slice(0, 8), 200);
  const line = `above a level: typically ${(got.typicalAbove * 100).toFixed(2)}c, worst ${(got.worstAbove * 100).toFixed(2)}c; brackets: typically ${(got.typicalBracket * 100).toFixed(2)}c, worst ${(got.worstBracket * 100).toFixed(2)}c`;
  assert.ok(got.typicalAbove < 0.002 && got.worstAbove < 0.008, line);
  assert.ok(got.typicalBracket < 0.003 && got.worstBracket < 0.01, line);
  assert.ok(got.windows.every((w) => Math.abs(w - WINDOW_MIN) < 0.2), `windows ${got.windows.map((w) => w.toFixed(2)).join(" ")}`);
  // a month of options pins the interest rate: every read within a point of the 4% the quotes were made at
  assert.ok(got.rates.every((r) => Math.abs(r - 0.04) < 0.01), `rates ${got.rates.map((r) => (r * 100).toFixed(2)).join(" ")}`);
});

test("smoothing: the window widens with the noise measured, a strike far off the curve is left out, and the curve read back has no corners", () => {
  const scale = 0.012;
  const curve = (k: number): number => 0.19 * (1 - 0.09 * (k / scale) + 0.03 * (k / scale) ** 2);
  const r = rng(7);
  const strikes = Array.from({ length: 161 }, (_, i) => -0.03 + (0.06 * i) / 160);
  const quiet = smoothSwings(strikes.map((k) => ({ k, iv: curve(k) + 0.00005 * r.normal(), sd: 0.0002 })), scale);
  const loud = smoothSwings(strikes.map((k) => ({ k, iv: curve(k) + 0.004 * r.normal(), sd: 0.0002 })), scale);
  assert.ok(Math.abs(quiet.windowMoves - WINDOW_MIN) < 1e-9 && quiet.noise < 1, `quiet: window ${quiet.windowMoves}, noise ${quiet.noise}`);
  // quotes that sit twenty times their own width off the curve: the noise is what is measured, not what the widths say
  assert.ok(loud.windowMoves > 1 && loud.windowMoves <= WINDOW_MAX + 1e-9 && loud.noise > 10, `loud: window ${loud.windowMoves}, noise ${loud.noise}`);
  assert.deepEqual([WINDOW_MIN, WINDOW_MAX, SLOPE_TOLERANCE], [0.35, 1.5, 0.0025]);
  // one strike printed four swing points too high
  const withBad = strikes.map((k, i) => ({ k, iv: curve(k) + (i === 85 ? 0.04 : 0), sd: 0.0002 }));
  const cleaned = smoothSwings(withBad, scale);
  assert.equal(cleaned.leftOut, 1);
  const smile = { points: cleaned.points };
  assert.ok(Math.abs(ivAt(smile, strikes[85]).iv - curve(strikes[85])) < 0.0005, "the curve goes where its neighbours put it");
  // between two points the slope changes smoothly: no jump across a point, which a straight line between points would have
  const pts = [-0.02, -0.01, 0, 0.01, 0.02].map((k) => ({ k, iv: curve(k) }));
  const s = { points: pts };
  const slope = (k: number): number => (ivAt(s, k + 1e-6).iv - ivAt(s, k - 1e-6).iv) / 2e-6;
  for (const node of [-0.01, 0, 0.01]) {
    assert.ok(Math.abs(slope(node + 1e-5) - slope(node - 1e-5)) < 0.01 * Math.abs(slope(node)) + 1e-3, `slope across ${node}: ${slope(node - 1e-5)} then ${slope(node + 1e-5)}`);
  }
  const line = (k: number): number => pts[2].iv + ((k - 0) / 0.01) * (pts[3].iv - pts[2].iv);
  assert.ok(Math.abs(ivAt(s, 0.005).iv - curve(0.005)) < Math.abs(line(0.005) - curve(0.005)) / 3, "and it follows the bend between them");
  // points carried in a stored reading (no widths) still read
  assert.equal(smoothSmile([{ k: -0.01, iv: 0.2 }, { k: 0.01, iv: 0.18 }], scale).length, 2);
});

test("feed: chains in the written format, rows as lists or as named fields, and words when there are none", () => {
  const doc = {
    source: "  a desk's own feed  ",
    asOf: "2026-11-27T18:15:00Z",
    chains: [
      { symbol: "spx", expiry: "2026-12-31T21:00:00Z", rows: [[7400, "C", 151.2, 152.0], [7400, "p", 228.1, 229.3], [0, "C", 1, 2], [7400, "X", 1, 2], ["bad"]] },
      { symbol: "SPX", expiry: "2026-12-04T21:00:00Z", asOf: "2026-11-27T18:00:00Z", rows: [{ strike: 7300, type: "C", bid: 40, ask: 41 }] },
      { symbol: "SPX", expiry: "not a date", rows: [[7400, "C", 1, 2]] },
      { symbol: 7, expiry: "2026-12-31T21:00:00Z", rows: [[7400, "C", 1, 2]] },
    ],
  };
  const got = parseFeed(doc, AS_OF + 5);
  assert.equal(got.source, "a desk's own feed");
  assert.equal(got.chains.length, 2);
  assert.deepEqual(got.chains[0], { symbol: "SPX", expiryMs: EXPIRY, asOfMs: AS_OF, rows: [{ strike: 7400, type: "C", bid: 151.2, ask: 152.0 }, { strike: 7400, type: "P", bid: 228.1, ask: 229.3 }] });
  assert.equal(got.chains[1].asOfMs, Date.parse("2026-11-27T18:00:00Z"), "a chain's own time wins over the document's");
  // a chain that settles on the morning's opening prices says so, and the curve made from it carries the word
  const morning = parseFeed({ chains: [{ symbol: "SPX", expiry: "2026-12-31T14:30:00Z", morning: true, rows: [[7400, "C", 1, 2]] }, { symbol: "SPX", expiry: "2026-12-31T21:00:00Z", morning: "yes", rows: [[7400, "C", 1, 2]] }] }, 1);
  assert.deepEqual(morning.chains.map((c) => c.morning), [true, undefined]);
  assert.equal(buildSmile(chain(chainOf(), { morning: true }))?.morning, true);
  assert.equal(buildSmile(chain(chainOf()))?.morning, undefined);
  assert.equal(parseFeed({ chains: [{ symbol: "SPX", expiry: "2026-12-31T21:00:00Z", rows: [[7400, "C", 1, 2]] }] }, 123).chains[0].asOfMs, 123, "with no time given the quotes are taken as made now");
  assert.equal(parseFeed({ chains: [{ symbol: "SPX", expiry: "2026-12-31T21:00:00Z", rows: [[7400, "C", 1, 2]] }] }, 1).source, "a connected option feed");
  for (const bad of [null, {}, { chains: [] }, { chains: [{ symbol: "SPX", expiry: "2026-12-31T21:00:00Z", rows: [] }] }, "text"]) {
    assert.throws(() => parseFeed(bad, 1), /holds no chain that can be read/);
  }
});

test("feed: read from a file or an address, one underlying at a time, only the expiries the ladders need", async () => {
  const dir = mkdtempSync(join(tmpdir(), "macro-feed-"));
  const file = join(dir, "feed.json");
  const expiries = ["2026-11-30T21:00:00Z", "2026-12-04T21:00:00Z", "2026-12-31T21:00:00Z", "2027-12-17T14:30:00Z"];
  const doc = { source: "test feed", asOf: "2026-11-27T18:15:00Z", chains: [...expiries.map((expiry) => ({ symbol: "SPX", expiry, rows: [[7300, "C", 10, 11]] })), { symbol: "GLD", expiry: expiries[1], rows: [[340, "C", 2, 2.1]] }] };
  writeFileSync(file, JSON.stringify(doc));
  const now = Date.parse("2026-11-29T06:00:00Z");
  const fromFile = new FeedSource({ file });
  const got = await fromFile.read({ symbol: "SPX", pmRoots: ["SPXW"], settleMs: [Date.parse("2026-11-30T21:00:00Z"), Date.parse("2026-12-31T21:00:00Z")] }, now);
  assert.deepEqual(got.map((c) => new Date(c.expiryMs).toISOString().slice(0, 10)), ["2026-11-30", "2026-12-31"]);
  assert.equal(fromFile.label, "test feed");
  assert.deepEqual((await fromFile.read({ symbol: "GLD", pmRoots: [], settleMs: [Date.parse("2026-12-04T22:00:00Z")] }, now)).map((c) => c.symbol), ["GLD"]);
  assert.deepEqual(await fromFile.read({ symbol: "NDX", pmRoots: [], settleMs: [EXPIRY] }, now), []);

  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(String(url));
    return new Response(JSON.stringify(doc), { status: 200 });
  }) as unknown as typeof fetch;
  const fromUrl = new FeedSource({ url: "https://desk.example/chains", fetchImpl });
  assert.equal((await fromUrl.read({ symbol: "SPX", pmRoots: [], settleMs: [EXPIRY] }, now)).length, 1);
  await fromUrl.read({ symbol: "GLD", pmRoots: [], settleMs: [EXPIRY] }, now + 1000);
  assert.deepEqual(asked, ["https://desk.example/chains"], "four markets in one reading are one request");
  const down = new FeedSource({ url: "https://desk.example/chains", fetchImpl: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch });
  await assert.rejects(down.read({ symbol: "SPX", pmRoots: [], settleMs: [EXPIRY] }, now), /answered 503/);
});

test("which expiries are read: for each ladder the one whose time left is nearest, as a ratio", () => {
  const now = Date.parse("2026-11-29T06:00:00Z");
  const day = 86_400_000;
  const e = [1, 2, 5, 33, 180, 383].map((d) => now + d * day);
  assert.deepEqual(pickExpiries(e, [now + 1.3 * day], now), [e[0]], "1.3 days is nearer one day than two");
  assert.deepEqual(pickExpiries(e, [now + 1.5 * day], now), [e[1]], "a day and a half is nearer two days than one as a ratio");
  assert.deepEqual(pickExpiries(e, [now + 33 * day, now + 5 * day, now + 400 * day], now), [e[2], e[3], e[5]]);
  assert.deepEqual(pickExpiries(e, [now - day], now), [], "a ladder already settled asks for nothing");
  assert.deepEqual(pickExpiries([now - day], [now + day], now), [], "an expiry already past is never picked");
  assert.equal(pickExpiries(e, e.map((x) => x + 1000), now, 3).length, 3);
});

test("Tradier: the token as a header, the 4 PM root where a date has two, and both shapes its answers come in", async () => {
  const asked: Array<{ url: string; auth: string | null }> = [];
  const now = Date.parse("2026-12-14T15:00:00Z");
  const option = (root: string, strike: number, type: "call" | "put", bid: number, ask: number) => ({ symbol: `${root}261218${type === "call" ? "C" : "P"}0${strike}000`, root_symbol: root, strike, option_type: type, bid, ask, bid_date: now - 900_000, ask_date: now - 890_000, expiration_date: "2026-12-18" });
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
    if (String(url).includes("/markets/options/expirations")) {
      return new Response(JSON.stringify(String(url).includes("symbol=SPX") ? { expirations: { date: ["2026-12-14", "2026-12-18", "2026-12-31"] } } : { expirations: { expiration: { date: "2026-12-18" } } }), { status: 200 });
    }
    if (String(url).includes("symbol=SPX") && String(url).includes("expiration=2026-12-18")) {
      return new Response(JSON.stringify({ options: { option: [option("SPX", 7300, "call", 60, 61), option("SPXW", 7300, "call", 55, 56), option("SPXW", 7300, "put", 50, 51), { strike: 7300, option_type: "straddle" }] } }), { status: 200 });
    }
    if (String(url).includes("symbol=NDX")) return new Response(JSON.stringify({ options: { option: option("NDX", 26700, "call", 200, 204) } }), { status: 200 });
    return new Response(JSON.stringify({ options: null }), { status: 200 });
  }) as unknown as typeof fetch;
  const src = new TradierSource({ token: "tok-123", fetchImpl });
  assert.match(src.label, /delayed 15 minutes/);
  const friday = Date.parse("2026-12-18T21:00:00Z");
  const spx = await src.read({ symbol: "SPX", pmRoots: ["SPXW"], settleMs: [friday] }, now);
  assert.equal(spx.length, 1);
  assert.equal(spx[0].expiryMs, friday, "the weekly root settles at the 4 PM close");
  assert.deepEqual(spx[0].rows, [{ strike: 7300, type: "C", bid: 55, ask: 56 }, { strike: 7300, type: "P", bid: 50, ask: 51 }], "the morning-settled root on the same date is left out");
  assert.equal(spx[0].asOfMs, now - 890_000, "the middle quote time in the chain");
  // a date with only the morning-settled root settles at the open; one option comes back as an object, not a list
  const ndx = await src.read({ symbol: "NDX", pmRoots: ["NDXP"], settleMs: [friday] }, now);
  assert.equal(ndx[0].expiryMs, Date.parse("2026-12-18T14:30:00Z"));
  assert.deepEqual([ndx[0].morning, spx[0].morning], [true, undefined], "and the chain says it settles in the morning");
  assert.deepEqual(ndx[0].rows, [{ strike: 26700, type: "C", bid: 200, ask: 204 }]);
  assert.ok(asked.every((a) => a.auth === "Bearer tok-123"));
  assert.ok(asked.every((a) => a.url.startsWith("https://sandbox.tradier.com/v1/markets/options/") && !a.url.includes("tok-123")), "the token is never in an address");
  assert.equal(asked.filter((a) => a.url.includes("expirations?symbol=SPX")).length, 1);
  await src.read({ symbol: "SPX", pmRoots: ["SPXW"], settleMs: [friday] }, now + 60_000);
  assert.equal(asked.filter((a) => a.url.includes("expirations?symbol=SPX")).length, 1, "the list of dates is read once in six hours");

  const refused = new TradierSource({ token: "bad", base: "https://api.tradier.com/v1/", fetchImpl: (async () => new Response("no", { status: 401 })) as unknown as typeof fetch });
  assert.equal(refused.label, "Tradier");
  await assert.rejects(refused.read({ symbol: "SPX", pmRoots: [], settleMs: [friday] }, now), (err: Error) => /refused the token/.test(err.message) && !err.message.includes("bad"));
});

test("option source from the settings: a token, a feed, or none", () => {
  assert.equal(optionSourceFromEnv({}), null);
  assert.equal(optionSourceFromEnv({ MACRO_OPTIONS_TRADIER_TOKEN: "   " }), null);
  assert.equal(optionSourceFromEnv({ MACRO_OPTIONS_FEED_URL: "http://plain.example/chains" }), null, "a feed address must be https");
  assert.equal(optionSourceFromEnv({ MACRO_OPTIONS_TRADIER_TOKEN: "t", MACRO_OPTIONS_FEED_URL: "https://desk.example/chains" })?.kind, "tradier");
  assert.equal(optionSourceFromEnv({ MACRO_OPTIONS_FEED_URL: "https://desk.example/chains" })?.kind, "feed");
  assert.equal(optionSourceFromEnv({ MACRO_OPTIONS_FEED_FILE: "/data/chains.json" })?.kind, "feed");
});

/* ---- the market clock ---- */

const et = (y: number, m: number, d: number, hh: number, mm = 0): number => etToUtcMs(y, m, d, hh, mm);

test("market clock: an hour of the New York session counts 8, an hour outside it 1, an hour with the futures shut a tenth", () => {
  const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < 0.02, `${what}: ${got} against ${want}`);
  // 30 November 2026 is a Monday
  near(clockUnits(et(2026, 11, 30, 10), et(2026, 11, 30, 11)), 8, "Monday 10 to 11 AM");
  near(clockUnits(et(2026, 11, 30, 20), et(2026, 11, 30, 21)), 1, "Monday 8 to 9 PM");
  near(clockUnits(et(2026, 11, 30, 17), et(2026, 11, 30, 18)), 0.1, "the daily break");
  near(clockUnits(et(2026, 11, 28, 10), et(2026, 11, 28, 11)), 0.1, "Saturday");
  near(clockUnits(et(2026, 11, 29, 17), et(2026, 11, 29, 19)), 1.1, "Sunday across the 6 PM open");
  near(clockUnits(et(2026, 11, 30, 9), et(2026, 11, 30, 10)), 4.5, "across the 9:30 open");
  // Friday 5 PM to Sunday 6 PM is shut: 49 hours count 4.9
  near(clockUnits(et(2026, 11, 27, 17), et(2026, 11, 29, 18)), 4.9, "the weekend");
  // a whole week, from any start: four full weekdays, a Friday that shuts at 5 PM, a Saturday, a Sunday that opens at 6 PM
  const week = 4 * (6.5 * 8 + 16.5 + 0.1) + (6.5 * 8 + 10.5 + 0.7) + 2.4 + (1.8 + 6);
  near(clockUnits(et(2026, 11, 30, 3, 17), et(2026, 12, 7, 3, 17)), week, "a week");
  near(clockUnits(et(2026, 11, 28, 13), et(2026, 12, 19, 13)), 3 * week, "three weeks");
  near(clockUnits(et(2026, 11, 27, 13, 15), et(2026, 11, 30, 16)) + clockUnits(et(2026, 11, 30, 16), et(2026, 12, 4, 16)), clockUnits(et(2026, 11, 27, 13, 15), et(2026, 12, 4, 16)), "spans add up");
  assert.equal(clockUnits(et(2026, 11, 30, 11), et(2026, 11, 30, 10)), 0);
});

/** A smile with one swing at every level: the fair price has a closed form to check against. */
function flat(iv: number, over: Partial<MacroSmile> = {}): MacroSmile {
  return { symbol: "SPX", expiryMs: EXPIRY, asOfMs: AS_OF, forward: F, discount: 1, points: [-0.6, -0.3, 0, 0.3, 0.6].map((k) => ({ k, iv })), ...over };
}

test("carrying the swing: quotes made now for the row's own settlement are used as quoted; an older quote gives the share of its life that is left", () => {
  const s = flat(0.2);
  assert.ok(Math.abs(movementYears(s, AS_OF, EXPIRY) - smileYears(s)) < 1e-12);
  // from Sunday 1 AM the weekend is mostly behind and almost none of the movement is: far more than the calendar share is left
  const sunday = Date.parse("2026-11-29T06:00:00Z");
  const share = movementYears(s, sunday, EXPIRY) / smileYears(s);
  const calendar = (EXPIRY - sunday) / (EXPIRY - AS_OF);
  assert.ok(share > calendar + 0.01 && share < 1, `${share} against calendar ${calendar}`);
  assert.equal(movementYears(s, EXPIRY, EXPIRY), 0);
});

test("which options a row takes its swing from: the nearest life on the market clock; an hourly contract keeps the day's options to its last minutes, and a month is not stretched over a year", () => {
  const now = et(2026, 11, 30, 10);
  const today = flat(0.16, { asOfMs: now - 600_000, expiryMs: et(2026, 11, 30, 16) });
  const friday = flat(0.18, { asOfMs: now - 600_000, expiryMs: et(2026, 12, 4, 16) });
  const yearEnd = flat(0.19, { asOfMs: now - 600_000, expiryMs: EXPIRY });
  const all = [today, friday, yearEnd];
  assert.equal(smileFor(all, now, et(2026, 11, 30, 15)), today);
  assert.equal(smileFor(all, now, et(2026, 12, 4, 16)), friday);
  assert.equal(smileFor(all, now, EXPIRY), yearEnd);
  assert.equal(smileFor(all, now, et(2027, 12, 31, 16)), null, "thirteen months against one: no fair price");
  assert.equal(smileFor(all, now, et(2027, 3, 31, 16)), yearEnd, "four months against one is within reach");
  // the hourly contracts: there is no option expiry on the hour, so the day's options serve
  assert.equal(smileFor(all, now, et(2026, 11, 30, 10, 20)), today, "twenty minutes against six hours");
  assert.equal(smileFor(all, now, et(2026, 11, 30, 10, 5)), today, "five minutes against six hours: the last reading that is graded");
  assert.equal(smileFor(all, now, et(2026, 11, 30, 10, 2)), null, "two minutes against six hours is past 128 times");
  assert.deepEqual([MAX_LIFE_RATIO, MAX_LIFE_STRETCH], [128, 4]);
  assert.equal(smileFor([], now, EXPIRY), null);
  assert.equal(smileFor(all, now, now - 1), null);
});

test("fair price: with one swing at every level it is the textbook figure, and the brackets of a ladder add to one", () => {
  const s = flat(0.2);
  const sd = 0.2 * Math.sqrt(T);
  for (const level of [6600, 7000, 7321.24, 7600, 8000]) {
    const d2 = Math.log(F / level) / sd - sd / 2;
    const got = probAbove(s, F, level, T);
    assert.ok(Math.abs(got.p - normCdf(d2)) < 2e-4, `${level}: ${got.p} against ${normCdf(d2)}`);
    assert.ok(!got.beyond && Math.abs(got.iv - 0.2) < 1e-12);
  }
  const rows: Array<Pick<LadderRow, "kind" | "lower" | "upper">> = [{ kind: "below", upper: 6400 }];
  for (let lo = 6400; lo < 8200; lo += 200) rows.push({ kind: "range", lower: lo, upper: lo + 200 });
  rows.push({ kind: "above", lower: 8200 });
  const sum = rows.reduce((a, r) => a + fairRow(s, r, F, T, 0).p, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `sum ${sum}`);
  // a level past the last strike read is marked, and a bracket with one edge past it too
  assert.ok(fairRow(s, { kind: "above", lower: 20000 }, F, T, 0).beyond);
  assert.ok(fairRow(s, { kind: "range", lower: 3000, upper: 6000 }, F, T, 0).beyond);
});

test("fair price: the lean of the option market moves it by cents, which is why one swing figure is not used", () => {
  const smile = buildSmile(chain(chainOf()));
  assert.ok(smile);
  const one = flat(atmIv(smile));
  const bracket = { kind: "range" as const, lower: 7400, upper: 7600 };
  const leaned = fairRow(smile, bracket, F, T, 0).p;
  const plain = fairRow(one, bracket, F, T, 0).p;
  assert.ok(Math.abs(leaned - (trueAbove(7400) - trueAbove(7600))) < 0.003, `from the quotes ${leaned}`);
  // the made-up curve leans the way the real one did on 27 November 2026: lower swing above the price, so more chance just above it
  assert.ok(leaned - plain > 0.03, `leaned ${leaned}, one figure ${plain}`);
});

test("band: the price moved down and up by what it may have moved, and the cost of money on both ends", () => {
  const s = flat(0.2);
  const above = { kind: "above" as const, lower: 7400 };
  const tight = fairRow(s, above, F, T, 0);
  assert.ok(tight.lo === tight.p && tight.hi === tight.p);
  const wide = fairRow(s, above, F, T, 0.01);
  assert.ok(Math.abs(wide.lo - probAbove(s, F * 0.99, 7400, T).p) < 1e-12 && Math.abs(wide.hi - probAbove(s, F * 1.01, 7400, T).p) < 1e-12);
  assert.ok(wide.lo < wide.p && wide.p < wide.hi);
  // a bracket's chance peaks with the price inside it: the top of the band is the peak, not either end
  const bracket = { kind: "range" as const, lower: 7300, upper: 7350 };
  const b = fairRow(s, bracket, 7310, T, 0.01);
  assert.ok(b.hi >= b.p && b.hi > Math.max(fairRow(s, bracket, 7310 * 0.99, T, 0).p, fairRow(s, bracket, 7310 * 1.01, T, 0).p) - 1e-12);
  // a dollar at settlement worth 95 cents now: a buyer pays at most 95% of the chance, a seller needs the chance at 95% plus the 5 cents tied up
  const far = fairRow(s, above, F, T, 0.01, 0.95);
  assert.ok(Math.abs(far.lo - wide.lo * 0.95) < 1e-12 && Math.abs(far.hi - (wide.hi * 0.95 + 0.05)) < 1e-12);
  assert.equal(far.p, wide.p, "the fair price itself stays the chance");

  // the allowance: the market's basis plus one standard move over the age of the print, on the market clock
  const sp = assetSpec("sp500");
  const now = et(2026, 11, 30, 11);
  const live = flat(0.2, { asOfMs: now - 600_000, expiryMs: et(2026, 11, 30, 16) });
  assert.equal(bandShare(sp, live, now, now), sp.basisBand);
  const tenMinutes = bandShare(sp, live, now - 600_000, now);
  const hour = bandShare(sp, live, now - 3_600_000, now);
  assert.ok(tenMinutes > sp.basisBand && hour > tenMinutes && hour < 0.01, `${tenMinutes}, ${hour}`);
  assert.equal(bandShare(sp, flat(3), AS_OF - 300 * 86_400_000, EXPIRY), MAX_BAND, "the band stops at 5% of the price");
});

test("swing allowance: 3% with options for the row's own time, 10% more for each doubling of the difference, and it widens the band", () => {
  const now = et(2026, 11, 30, 10);
  const today = flat(0.16, { asOfMs: now, expiryMs: et(2026, 11, 30, 16) });
  assert.ok(Math.abs(swingShare(today, now, et(2026, 11, 30, 16)) - SWING_BASE) < 1e-12);
  // six session hours of options against a contract settling in an hour and a half: two doublings
  assert.ok(Math.abs(swingShare(today, now, et(2026, 11, 30, 11, 30)) - (SWING_BASE + 2 * SWING_PER_DOUBLING)) < 1e-9);
  // the same the other way: options for an hour and a half against a contract six hours out
  const short = flat(0.16, { asOfMs: now, expiryMs: et(2026, 11, 30, 11, 30) });
  assert.ok(Math.abs(swingShare(short, now, et(2026, 11, 30, 16)) - (SWING_BASE + 2 * SWING_PER_DOUBLING)) < 1e-9);
  assert.deepEqual([SWING_BASE, SWING_PER_DOUBLING, SWING_PER_DAY_OLD, MAX_SWING_SHARE], [0.03, 0.1, 0.06, 0.75]);
  // the age of the quotes: Friday's 4 PM quotes for Monday's close, read Monday at 9:30 AM, are 22.4 clock units old against a full weekday's 68.6
  const fridayClose = et(2026, 11, 27, 16);
  const monday = flat(0.16, { asOfMs: fridayClose, expiryMs: et(2026, 11, 30, 16) });
  const open = et(2026, 11, 30, 9, 30);
  const aged = SWING_PER_DAY_OLD * Math.sqrt(clockUnits(fridayClose, open) / DAY_UNITS);
  assert.ok(Math.abs(DAY_UNITS - 68.6) < 1e-9 && aged > 0.03 && aged < 0.04, `aged ${aged}`);
  assert.ok(Math.abs(swingShare(monday, open, et(2026, 11, 30, 16)) - (SWING_BASE + SWING_PER_DOUBLING * Math.log2(clockUnits(fridayClose, et(2026, 11, 30, 16)) / 52) + aged)) < 1e-9);
  // an hourly contract five minutes from settling against the day's options: seven doublings would be 73%, and the allowance stops at 75%
  const late = swingShare(today, et(2026, 11, 30, 10, 55), et(2026, 11, 30, 11));
  assert.ok(late > 0.6 && late <= MAX_SWING_SHARE, `late ${late}`);
  assert.equal(swingShare(flat(0.16, { asOfMs: now - 30 * 86_400_000, expiryMs: et(2026, 11, 30, 16) }), et(2026, 11, 30, 15, 58), et(2026, 11, 30, 16)), MAX_SWING_SHARE);
  // New York trading hours, which decide whether old option quotes are graded against
  assert.deepEqual([sessionOpen(et(2026, 11, 30, 9, 29)), sessionOpen(et(2026, 11, 30, 9, 30)), sessionOpen(et(2026, 11, 30, 15, 59)), sessionOpen(et(2026, 11, 30, 16)), sessionOpen(et(2026, 11, 28, 11)), sessionOpen(et(2026, 11, 29, 20))], [false, true, true, false, false, false]);

  // the bracket the price sits in barely moves with the price and moves most with the swing: without this its band would be a fraction of a cent
  const s = flat(0.2);
  const at = { kind: "range" as const, lower: 7250, upper: 7400 };
  const priceOnly = fairRow(s, at, F, T, 0.0005);
  const withSwing = fairRow(s, at, F, T, 0.0005, 1, 0.03);
  assert.ok(priceOnly.hi - priceOnly.lo < 0.001, `price only ${priceOnly.hi - priceOnly.lo}`);
  assert.ok(withSwing.hi - withSwing.lo > 0.006 && withSwing.lo < priceOnly.lo && withSwing.hi > priceOnly.hi, `with the swing ${withSwing.hi - withSwing.lo}`);
  assert.equal(withSwing.p, priceOnly.p, "the fair price itself is not moved");
  // more swing, less chance of finishing in the bracket the price is in, and more chance of finishing far above
  const less = fairRow(s, at, F, T, 0, 1, 0.2);
  assert.ok(Math.abs(less.lo - (probAbove(s, F, 7250, T, 1.2).p - probAbove(s, F, 7400, T, 1.2).p)) < 1e-12);
  const far = fairRow(s, { kind: "above", lower: 7800 }, F, T, 0, 1, 0.2);
  assert.ok(Math.abs(far.hi - probAbove(s, F, 7800, T, 1.2).p) < 1e-12 && Math.abs(far.lo - probAbove(s, F, 7800, T, 0.8).p) < 1e-12);
});

test("offset: a bought contract that gains when the market rises is offset by selling futures, and the size is the sensitivity", () => {
  const s = flat(0.2);
  const up = fairRow(s, { kind: "above", lower: 7400 }, F, T, 0);
  const down = fairRow(s, { kind: "below", upper: 7200 }, F, T, 0);
  assert.ok(up.deltaPerUnit > 0 && down.deltaPerUnit < 0);
  // the slope of the chance against the price, to within the step it is measured over
  const d = 0.5;
  const slope = (probAbove(s, F + d, 7400, T).p - probAbove(s, F - d, 7400, T).p) / (2 * d);
  assert.ok(Math.abs(up.deltaPerUnit - slope) / slope < 0.02, `${up.deltaPerUnit} against ${slope}`);
});

const ladderOf = { event: "KXINXY-26DEC31H1600", settlesAt: "2026-12-31T21:00:00.000Z", feeTheta: 0.07 };
const rowOf = (over: Partial<LadderRow>): LadderRow => ({ ticker: "KXINXY-26DEC31H1600-B7500", kind: "range", lower: 7400, upper: 7600, label: "7,400 to 7,599.99", bidCents: 0, askCents: 100, bidQty: 0, askQty: 0, volume24h: 0, openInterest: 0, ...over });

test("outside the band: an offer under it or a bid over it, after Kalshi's fee, in cents and in dollars at the size on the book", () => {
  const sp = assetSpec("sp500");
  const fair = { p: 0.2, lo: 0.18, hi: 0.22, iv: 0.19, deltaPerUnit: 0.0004, beyond: false };
  // offered at 14 cents, 500 contracts: the fee on 14 cents is 0.843
  assert.equal(takerFeeCents(0.07, 14), 0.843);
  const buy = standoutOf(sp, ladderOf, rowOf({ askCents: 14, askQty: 500 }), fair, "buy");
  assert.ok(buy);
  assert.ok(Math.abs(buy.pastBandCents - (18 - 14 - 0.843)) < 1e-9 && Math.abs(buy.pastFairCents - (20 - 14 - 0.843)) < 1e-9);
  assert.ok(Math.abs(buy.dollarsAtSize - ((18 - 14 - 0.843) * 500) / 100) < 1e-9);
  assert.deepEqual([buy.side, buy.priceCents, buy.qty, buy.feeCents, buy.confirmed], ["buy", 14, 500, 0.843, false]);
  assert.ok(Math.abs(buy.offsetPer1000 - (-1000 * 0.0004) / 5) < 1e-12, "bought, it gains as the market rises: 0.08 of a micro future sold per 1,000");
  // bid at 27 cents, 40 contracts: the fee on 27 cents is 1.38
  const sell = standoutOf(sp, ladderOf, rowOf({ bidCents: 27, bidQty: 40, bookAtMs: 5 }), fair, "sell");
  assert.ok(sell);
  assert.ok(Math.abs(sell.pastBandCents - (27 - 1.38 - 22)) < 1e-9 && sell.confirmed && sell.offsetPer1000 > 0);
  // inside the band, or outside it by less than the fee: nothing
  assert.equal(standoutOf(sp, ladderOf, rowOf({ askCents: 19, askQty: 500 }), fair, "buy"), null);
  assert.equal(standoutOf(sp, ladderOf, rowOf({ askCents: 17.5, askQty: 500 }), fair, "buy"), null, "half a cent under the band does not pay a 1 cent fee");
  assert.equal(standoutOf(sp, ladderOf, rowOf({ bidCents: 23, bidQty: 40 }), fair, "sell"), null);
  // no price, no size, or a level past the option strikes: nothing
  assert.equal(standoutOf(sp, ladderOf, rowOf({}), fair, "buy"), null);
  assert.equal(standoutOf(sp, ladderOf, rowOf({ askCents: 14, askQty: 0 }), fair, "buy"), null);
  // Kalshi sizes can be a fraction of a contract: a third of a contract at a price is not a price
  assert.equal(standoutOf(sp, ladderOf, rowOf({ askCents: 14, askQty: 0.3 }), fair, "buy"), null);
  assert.equal(standoutOf(sp, ladderOf, rowOf({ bidCents: 27, bidQty: 0.9 }), fair, "sell"), null);
  assert.ok(standoutOf(sp, ladderOf, rowOf({ askCents: 14, askQty: 1 }), fair, "buy"));
  assert.equal(MIN_QTY, 1);
  assert.equal(standoutOf(sp, ladderOf, rowOf({ askCents: 14, askQty: 500 }), { ...fair, beyond: true }, "buy"), null);
});

/* ---- a curve that makes sense as chances ---- */

/** Twenty-one strikes 0.3% apart either side of the money, five days out, with one swing at each. */
const SOUND_T = 5 / 365;
const SOUND_F = 25_000;
const soundKs = Array.from({ length: 21 }, (_, i) => -0.03 + i * 0.003);
const level20 = soundKs.map((k) => ({ k, iv: 0.2 }));
const soundSmile = (points: Array<{ k: number; iv: number }>): MacroSmile => ({ symbol: "NDX", asOfMs: AS_OF, expiryMs: AS_OF + SOUND_T * YEAR_MS, forward: SOUND_F, discount: 1, points });
/** The fair price of "this level or above" at every strike that has one, in cents. */
const aboveAt = (points: Array<{ k: number; iv: number }>): Array<number | null> =>
  soundKs.map((k) => {
    const r = probAbove(soundSmile(points), SOUND_F, SOUND_F * Math.exp(k), SOUND_T);
    return r.beyond ? null : r.p * 100;
  });
/** The largest rise in the fair price from one level to the next one up, in cents: nothing in a curve that makes sense. */
function worstRise(points: Array<{ k: number; iv: number }>): number {
  const p = aboveAt(points).filter((x): x is number => x !== null);
  let worst = 0;
  for (let i = 1; i < p.length; i += 1) worst = Math.max(worst, p[i] - p[i - 1]);
  return worst;
}
/** Whether the call prices at the strikes fall and bend upward, as they must for no chance to be negative. */
function soundAtStrikes(points: Array<{ k: number; iv: number }>): boolean {
  const K = points.map((x) => Math.exp(x.k));
  const c = points.map((x, i) => black76Call(1, K[i], x.iv, SOUND_T));
  const slope = (i: number): number => (c[i + 1] - c[i]) / (K[i + 1] - K[i]);
  for (let i = 0; i + 1 < points.length; i += 1) {
    if (slope(i) > 1e-9 || slope(i) < -1 - 1e-9) return false;
    if (i > 0 && slope(i) < slope(i - 1) - 1e-9) return false;
  }
  return true;
}

test("a curve that makes sense as chances: a sound curve is left as it is, whether level or leaning", () => {
  const same = soundSwings(level20, SOUND_T);
  assert.deepEqual([same.points === level20, same.mended, same.trimmed], [true, 0, 0]);
  const lean = soundKs.map((k) => ({ k, iv: 0.2 - 0.8 * k + 6 * k * k }));
  const kept = soundSwings(lean, SOUND_T);
  assert.deepEqual([kept.points === lean, kept.mended, kept.trimmed], [true, 0, 0], "a lean is not a fault");
  // a wobble at the far end too small to turn a chance round is left alone as well
  const wobble = level20.map((x, i) => (i === 19 ? { k: x.k, iv: 0.1985 } : x));
  assert.equal(soundSwings(wobble, SOUND_T).points, wobble);
  assert.ok(worstRise(wobble) <= 0);
  // too few points to judge, or no life left: handed back untouched
  assert.equal(soundSwings(level20.slice(0, 4), SOUND_T).points.length, 4);
  assert.equal(soundSwings(level20, 0).points, level20);
  assert.equal(UNSOUND, 0.0005);
});

test("a curve that makes sense as chances: an end that turns the wrong way is cut off, so a higher level never has the higher fair price", () => {
  // the swing falls away over the last four strikes on the way up, as the Nasdaq 100 curve did on 29 November 2026
  const up = level20.map((x, i) => (i >= 17 ? { k: x.k, iv: 0.2 - 0.035 * (i - 16) } : x));
  assert.ok(worstRise(up) > 9, `as quoted, one level up is worth ${worstRise(up).toFixed(1)} cents more`);
  const cutUp = soundSwings(up, SOUND_T);
  assert.deepEqual([cutUp.trimmed, cutUp.points.length, cutUp.points[0].k, cutUp.points[cutUp.points.length - 1].k], [4, 17, soundKs[0], soundKs[16]]);
  assert.ok(soundAtStrikes(cutUp.points));
  assert.ok(worstRise(cutUp.points) <= 0, "no level has a higher fair price than the one below it");
  // what is left is what was quoted there, and past the cut there is no fair price at all
  const before = aboveAt(level20);
  const after = aboveAt(cutUp.points);
  for (let i = 1; i <= 15; i += 1) assert.ok(Math.abs((after[i] as number) - (before[i] as number)) < 0.01, `strike ${i}`);
  assert.deepEqual(after.slice(16), [null, null, null, null, null], "the last strike kept is the edge, and an edge has no slope");
  // the same on the way down
  const down = level20.map((x, i) => (i <= 3 ? { k: x.k, iv: 0.2 - 0.035 * (4 - i) } : x));
  assert.ok(worstRise(down) > 9);
  const cutDown = soundSwings(down, SOUND_T);
  assert.deepEqual([cutDown.trimmed, cutDown.points.length, cutDown.points[0].k], [4, 17, soundKs[4]]);
  assert.ok(worstRise(cutDown.points) <= 0);
  assert.deepEqual(aboveAt(cutDown.points).slice(0, 5), [null, null, null, null, null]);
});

test("a curve that makes sense as chances: a dent between the ends is mended at the strikes and nothing is cut", () => {
  const dent = level20.map((x, i) => (i === 13 ? { k: x.k, iv: 0.193 } : x));
  assert.ok(!soundAtStrikes(dent));
  const got = soundSwings(dent, SOUND_T);
  assert.deepEqual([got.trimmed, got.points.length], [0, 21]);
  assert.ok(got.mended >= 1 && got.mended <= 3, `mended ${got.mended}`);
  assert.ok(soundAtStrikes(got.points), "the call prices at the strikes fall and bend upward again");
  // only the strikes round the dent moved, and by less than the dent
  got.points.forEach((x, i) => assert.ok(Math.abs(x.iv - 0.2) < (i >= 12 && i <= 15 ? 0.007 : 1e-9), `strike ${i}: ${x.iv}`));
  // between strikes the curve is read with a bend, so a dent this deep still leaves a wrinkle there: smaller than it was, not gone
  assert.ok(worstRise(got.points) < worstRise(dent));
});

test("a smile built from quotes is already sound: checking it again changes nothing", () => {
  for (const rows of [chainOf({ spread: 0.4 }), chainOf({ noise: 0.015, spread: 0.4 }), chainOf({ from: 6900, to: 7700, step: 5, spread: 0.6, noise: 0.01 })]) {
    const smile = buildSmile(chain(rows));
    assert.ok(smile);
    const again = soundSwings(smile.points, smileYears(smile));
    assert.deepEqual([again.points === smile.points, again.mended, again.trimmed], [true, 0, 0]);
  }
});

test("fair price at the edge of the curve: the last strike read has no slope, so it has no fair price", () => {
  const s = soundSmile(level20);
  const at = (k: number) => probAbove(s, SOUND_F, SOUND_F * Math.exp(k), SOUND_T);
  assert.equal(at(0.03).beyond, true, "the last strike itself");
  assert.equal(at(-0.03).beyond, true);
  assert.equal(at(0.0301).beyond, true);
  assert.equal(at(0.029).beyond, false, "one step in, the curve is on both sides");
  assert.equal(at(-0.029).beyond, false);
  assert.equal(at(0).beyond, false);
});

test("when trading starts again: the next minute the futures trade, and the next New York session", () => {
  // 29 November 2026 is a Sunday
  const sunday3pm = et(2026, 11, 29, 15);
  assert.equal(nextTrading(sunday3pm), et(2026, 11, 29, 18), "futures open at 6 PM on Sunday");
  assert.equal(nextSession(sunday3pm), et(2026, 11, 30, 9, 30));
  assert.equal(nextTrading(sunday3pm + 30_000), et(2026, 11, 29, 18), "from the middle of a minute, to the minute");
  assert.equal(nextTrading(et(2026, 11, 28, 10)), et(2026, 11, 29, 18), "Saturday");
  assert.equal(nextTrading(et(2026, 11, 27, 18)), et(2026, 11, 29, 18), "Friday after 5 PM");
  // trading now: the time asked is the answer
  const monday11 = et(2026, 11, 30, 11);
  assert.deepEqual([nextTrading(monday11), nextSession(monday11)], [monday11, monday11]);
  const monday8pm = et(2026, 11, 30, 20);
  assert.deepEqual([nextTrading(monday8pm), nextSession(monday8pm)], [monday8pm, et(2026, 12, 1, 9, 30)]);
  // the daily break
  assert.equal(nextTrading(et(2026, 11, 30, 17, 30)), et(2026, 11, 30, 18));
  assert.equal(nextSession(et(2026, 11, 30, 16)), et(2026, 12, 1, 9, 30), "at the close the next session is tomorrow's");
});

/* ---- when the option quotes were made, and how wide they were ---- */

test("when a chain was quoted: the middle stamp, not the newest; a chain stamped in one batch outside option hours is the last close's quotes", () => {
  const now = et(2026, 11, 30, 7, 45);
  // live quoting: stamps spread over the last minutes. One quote refreshed this second does not make the chain current
  const live = [now - 1_000, now - 40_000, now - 90_000, now - 300_000, now - 800_000];
  assert.equal(quotedAt(live, now), now - 90_000);
  assert.equal(quotedAt([now - 1_000, ...Array.from({ length: 9 }, (_, i) => now - 3_600_000 - i * 60_000)], now), now - 3_600_000 - 3 * 60_000, "one fresh stamp among old ones");
  // measured on 30 November 2026: every Nasdaq-100 quote stamped 3 AM, every oil-fund quote 6:30 AM, the prices the last session's
  const threeAm = et(2026, 11, 30, 3);
  assert.equal(quotedAt(Array.from({ length: 400 }, (_, i) => threeAm + (i % 3) * 100), now), et(2026, 11, 27, 16), "Monday's 3 AM batch is Friday's close");
  assert.equal(quotedAt(Array.from({ length: 100 }, () => et(2026, 12, 1, 6, 30)), et(2026, 12, 1, 7, 45)), et(2026, 11, 30, 16), "Tuesday's is Monday's");
  // the same batch read inside option hours is taken at its stamp: the read is old, and the grading says so
  const tenAm = et(2026, 11, 30, 10);
  assert.equal(quotedAt(Array.from({ length: 50 }, () => tenAm), et(2026, 11, 30, 11)), tenAm);
  // a burst of fresh quotes all in one second is live quoting, not a batch
  assert.equal(quotedAt(Array.from({ length: 50 }, () => now - 5_000), now), now - 5_000);
  // Measured the same morning at 8:15 AM: the feed stamped every Nasdaq-100 quote again, and for half an hour the
  // batch read as live. What told it from live quoting was size: none of its quotes carried any. Where the source
  // says so, a chain with size on under half its quotes outside option hours is the last close's at once.
  const quarterPast = et(2026, 11, 30, 8, 15);
  const restamped = Array.from({ length: 1010 }, (_, i) => quarterPast + 2_000 + (i % 2) * 1_000);
  assert.equal(quotedAt(restamped, quarterPast + 180_000), quarterPast + 3_000, "with nothing said about size the stamps alone decide, and three minutes is not old");
  assert.equal(quotedAt(restamped, quarterPast + 180_000, 0), et(2026, 11, 27, 16), "no size on any quote: Friday's close, three minutes after the stamp");
  assert.equal(quotedAt(restamped, quarterPast + 180_000, 0.49), et(2026, 11, 27, 16));
  // live quoting before the open (S&P 500 in its night session, the gold fund): size on every quote, taken at its stamp
  assert.equal(quotedAt(restamped, quarterPast + 180_000, 1), quarterPast + 3_000);
  assert.equal(quotedAt(restamped, quarterPast + 180_000, MIN_SIZED_SHARE), quarterPast + 3_000);
  // inside option hours a stamp is a stamp, whatever is said about size
  assert.equal(quotedAt(Array.from({ length: 50 }, () => tenAm), tenAm + 60_000, 0), tenAm);
  // stamps a little ahead of our own clock are taken as now; none at all, as now
  assert.equal(quotedAt([now + 400, now + 900, now - 100], now), now);
  assert.equal(quotedAt([], now), now);
  assert.equal(quotedAt([0, 0], now), now);
  assert.deepEqual([lastClose(et(2026, 11, 30, 16)), lastClose(et(2026, 11, 30, 15, 59)), lastClose(et(2026, 11, 28, 12))], [et(2026, 11, 30, 16), et(2026, 11, 27, 16), et(2026, 11, 27, 16)]);
});

test("Tradier: only two-sided quotes say when the chain was quoted", async () => {
  const now = et(2026, 12, 14, 10);
  const opt = (strike: number, type: "call" | "put", bid: number, ask: number, at: number) => ({ root_symbol: "GLD", strike, option_type: type, bid, ask, bid_date: at - 5_000, ask_date: at });
  const fetchImpl = (async (url: string) => {
    if (String(url).includes("/expirations")) return new Response(JSON.stringify({ expirations: { date: ["2026-12-18"] } }), { status: 200 });
    // three two-sided quotes from 2, 6 and 11 minutes ago, and two with no bid stamped this second
    return new Response(JSON.stringify({ options: { option: [opt(335, "call", 2, 2.1, now - 120_000), opt(335, "put", 1.9, 2, now - 360_000), opt(340, "call", 0.9, 1, now - 660_000), opt(380, "call", 0, 0.05, now), opt(290, "put", 0, 0.05, now)] } }), { status: 200 });
  }) as unknown as typeof fetch;
  const got = await new TradierSource({ token: "t", fetchImpl }).read({ symbol: "GLD", pmRoots: [], settleMs: [et(2026, 12, 18, 16)] }, now);
  assert.equal(got[0].rows.length, 5);
  assert.equal(got[0].asOfMs, now - 360_000);
});

test("Tradier: quotes with no size on either side before the open are the last close's quotes, however new their stamps", async () => {
  // 8:18 AM New York on Monday 30 November 2026; every quote stamped at 8:15:03
  const now = et(2026, 11, 30, 8, 18);
  const stamp = et(2026, 11, 30, 8, 15) + 3_000;
  const read = async (size: number | undefined) => {
    const opt = (strike: number, type: "call" | "put", bid: number, ask: number) => ({ root_symbol: "NDXP", strike, option_type: type, bid, ask, bid_date: stamp, ask_date: stamp, ...(size === undefined ? {} : { bidsize: size, asksize: size }) });
    const fetchImpl = (async (url: string) => {
      if (String(url).includes("/expirations")) return new Response(JSON.stringify({ expirations: { date: ["2026-11-30"] } }), { status: 200 });
      return new Response(JSON.stringify({ options: { option: [opt(26700, "call", 234, 267.4), opt(26700, "put", 216, 249.2), opt(26750, "call", 206.5, 239.9), opt(26750, "put", 237.5, 271.6)] } }), { status: 200 });
    }) as unknown as typeof fetch;
    return (await new TradierSource({ token: "t", fetchImpl }).read({ symbol: "NDX", pmRoots: ["NDXP"], settleMs: [et(2026, 11, 30, 16)] }, now))[0].asOfMs;
  };
  assert.equal(await read(0), et(2026, 11, 27, 16), "no size: Friday's close");
  assert.equal(await read(12), stamp, "size on both sides: quoted when stamped");
  assert.equal(await read(undefined), stamp, "a source that sends no sizes: the stamps decide, as before");
});

test("quote width: how far the swing may be off is read from the quotes themselves and widens the band", () => {
  // tight quotes, as with the option market open: a small fraction of the swing
  const tight = buildSmile(chain(chainOf({ spread: 0.4 })));
  const wide = buildSmile(chain(chainOf({ spread: 40 })));
  assert.ok(tight && wide);
  assert.ok((tight.quoteShare as number) > 0 && (tight.quoteShare as number) < 0.004, `tight ${tight.quoteShare}`);
  // quotes a hundred times wider leave the swing unknown by about a hundred times more, and the curve read is still about the same
  assert.ok((wide.quoteShare as number) > 50 * (tight.quoteShare as number) && (wide.quoteShare as number) < MAX_QUOTE_SHARE, `wide ${wide.quoteShare}`);
  assert.ok(Math.abs(atmIv(wide) - atmIv(tight)) < 0.004);
  // the lower quartile near the money, never under a third of the typical one, never past the cap
  const pts = (shares: number[]) => shares.map((x, i) => ({ k: (i - shares.length / 2) * 0.001, iv: 0.2, sd: 0.2 * x }));
  assert.ok(Math.abs(quoteShareOf(pts([0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.14, 0.16]), 0.05) - 0.06) < 1e-12);
  assert.ok(Math.abs(quoteShareOf(pts([0, 0, 0, 0.3, 0.3, 0.3, 0.3, 0.3]), 0.05) - 0.1) < 1e-12, "a few quotes with no width do not speak for the rest");
  assert.equal(quoteShareOf(pts([0.9, 0.9, 0.9, 0.9]), 0.05), MAX_QUOTE_SHARE);
  assert.equal(quoteShareOf([], 0.05), 0);
  // strikes far from the money are left out when there are enough near it
  assert.ok(Math.abs(quoteShareOf([...pts([0.02, 0.02, 0.02, 0.02]), { k: 0.4, iv: 0.2, sd: 0.2 }, { k: -0.4, iv: 0.2, sd: 0.2 }], 0.05) - 0.02) < 1e-12);

  // in the band: the same options, the same row, and the swing allowance is larger by exactly the quote share
  const now = et(2026, 11, 30, 10);
  const close = et(2026, 11, 30, 16);
  const known = flat(0.16, { asOfMs: now, expiryMs: close });
  const vague = { ...known, quoteShare: 0.3 };
  assert.ok(Math.abs(swingShare(vague, now, close) - (SWING_BASE + 0.3)) < 1e-12);
  assert.equal(swingShare({ ...known, quoteShare: 5 }, now, close), MAX_SWING_SHARE);
  const row = { kind: "above" as const, lower: F * 1.004, upper: null };
  const t = movementYears(known, now, close);
  const a = fairRow(known, row, F, t, 0.0003, 1, swingShare(known, now, close));
  const b = fairRow(vague, row, F, t, 0.0003, 1, swingShare(vague, now, close));
  assert.equal(a.p, b.p, "the fair price is the same");
  assert.ok(b.hi - b.lo > 3 * (a.hi - a.lo), `band ${b.hi - b.lo} against ${a.hi - a.lo}`);
});

/* ---- each market's own measured day ---- */

test("measured clock: each market's own day; the flat clock stays for a curve with no market named", () => {
  const near = (got: number, want: number, tol: number, what: string) => assert.ok(Math.abs(got - want) < tol, `${what}: ${got} against ${want}`);
  // the share of a weekday's movement inside the New York session, as measured over sixty days to 30 November 2026
  near(sessionShare("sp500"), 0.583, 0.005, "S&P 500");
  near(sessionShare("nasdaq100"), 0.505, 0.005, "Nasdaq-100");
  near(sessionShare("gold"), 0.302, 0.005, "gold");
  near(sessionShare("oil"), 0.399, 0.005, "oil");
  near(sessionShare(), 52 / 68.6, 1e-9, "the flat clock");
  near(dayUnits(), DAY_UNITS, 1e-9, "a flat weekday");
  near(dayUnits("sp500"), 56.02, 0.02, "an S&P weekday");
  near(dayUnits("gold"), 26.81, 0.02, "a gold weekday");
  // the first half hour of the session carries twice an average session half hour for the indexes, and the last hour of the morning less
  near(clockUnits(et(2026, 11, 30, 9, 30), et(2026, 11, 30, 10), "sp500"), 5.05, 0.01, "9:30 to 10");
  near(clockUnits(et(2026, 11, 30, 10), et(2026, 11, 30, 11), "sp500"), (6.85 + 7.42) / 2, 0.01, "10 to 11");
  near(clockUnits(et(2026, 11, 30, 14), et(2026, 11, 30, 15), "sp500"), 3, 0.01, "2 to 3 PM");
  near(clockUnits(et(2026, 11, 30, 8, 30), et(2026, 11, 30, 9), "sp500"), 3.705, 0.01, "the half hour the government's figures come out in");
  near(clockUnits(et(2026, 11, 30, 3), et(2026, 11, 30, 8), "oil"), 1.85 + 1.97 + 1.54 + 1.38 + 1.5, 0.01, "oil in the London morning");
  // shut hours are the same on every clock
  for (const m of ["sp500", "nasdaq100", "gold", "oil"] as const) {
    near(clockUnits(et(2026, 11, 27, 17), et(2026, 11, 29, 18), m), 4.9, 0.01, `${m}: the weekend`);
    near(clockUnits(et(2026, 11, 30, 17), et(2026, 11, 30, 18), m), 0.1, 0.01, `${m}: the daily break`);
    near(clockUnits(et(2026, 11, 30, 3, 17), et(2026, 12, 7, 3, 17), m), 4 * dayUnits(m) + clockUnits(et(2026, 11, 27, 0), et(2026, 11, 30, 0), m), 0.05, `${m}: a week from any start`);
  }
  // spans add up
  near(clockUnits(et(2026, 11, 27, 13, 15), et(2026, 11, 30, 16), "gold") + clockUnits(et(2026, 11, 30, 16), et(2026, 12, 4, 16), "gold"), clockUnits(et(2026, 11, 27, 13, 15), et(2026, 12, 4, 16), "gold"), 1e-6, "gold spans");

  // a curve that names its market is carried on that market's clock
  const now = et(2026, 11, 30, 10);
  const close = et(2026, 11, 30, 16);
  const flatClock = flat(0.16, { asOfMs: now, expiryMs: close });
  const sp = { ...flatClock, clock: "sp500" as const };
  const gold = { ...flatClock, clock: "gold" as const };
  // the hour from 10 to 11 AM: a sixth of what is left of the session on the flat clock, a quarter of it for the S&P, a third for gold
  const share = (s: MacroSmile) => movementYears(s, now, et(2026, 11, 30, 11)) / smileYears(s);
  near(share(flatClock), 1 / 6, 1e-9, "flat");
  near(share(sp), 7.135 / 27.59, 0.002, "S&P");
  near(share(gold), 2.25 / 6.85, 0.002, "gold");
  // so an hourly contract's standard move is larger in the morning than the flat clock had it, and its far rows are worth more
  const row = { kind: "above" as const, lower: F * 1.004, upper: null };
  const far = (s: MacroSmile) => fairRow(s, row, F, movementYears(s, now, et(2026, 11, 30, 11)), 0).p;
  assert.ok(far(sp) > far(flatClock) * 1.5, `${far(sp)} against ${far(flatClock)}`);
  // and the whole life of the options is still the whole of their movement
  near(movementYears(sp, now, close), smileYears(sp), 1e-12, "the whole life");
  // the life mismatch is counted on the same clock: one hour of six is under two doublings for the S&P's morning
  near(swingShare(sp, now, et(2026, 11, 30, 11)), SWING_BASE + SWING_PER_DOUBLING * Math.log2(27.59 / 7.135), 0.002, "swing allowance");
  // which options serve is decided on that clock too: before the open, gold's hourly contract is within reach of the day's options, where the flat clock put it out of reach
  const early = et(2026, 11, 30, 7, 45);
  const day = flat(0.16, { asOfMs: early, expiryMs: close });
  assert.equal(smileFor([day], early, et(2026, 11, 30, 8)), null, "215 times on the flat clock");
  const goldDay = { ...day, clock: "gold" as const };
  assert.equal(smileFor([goldDay], early, et(2026, 11, 30, 8)), goldDay);
  assert.equal(smileFor([goldDay], early, early), null);
});

test("measured clock: an index's last half hour puts half its movement in its last ten minutes, and its total stays as measured", () => {
  const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < 1e-9, `${what}: ${got} against ${want}`);
  const at = (hh: number, mm: number) => et(2026, 11, 30, hh, mm);
  assert.equal(CLOSE_LAST_TEN_SHARE, 0.5);
  for (const [m, halfHour] of [["sp500", 5.57], ["nasdaq100", 4.01]] as const) {
    const whole = clockUnits(at(15, 30), at(16, 0), m);
    near(whole, halfHour / 2, `${m}: 3:30 to 4 PM in all`);
    near(clockUnits(at(15, 50), at(16, 0), m) / whole, CLOSE_LAST_TEN_SHARE, `${m}: the last ten minutes`);
    near(clockUnits(at(15, 30), at(15, 50), m) / whole, 1 - CLOSE_LAST_TEN_SHARE, `${m}: the twenty before them`);
    // even inside each part, and it adds up from any minute
    near(clockUnits(at(15, 55), at(16, 0), m), clockUnits(at(15, 50), at(15, 55), m), `${m}: the last five against the five before`);
    near(clockUnits(at(15, 30), at(15, 40), m), clockUnits(at(15, 40), at(15, 50), m), `${m}: 3:30 to 3:40 against 3:40 to 3:50`);
    near(clockUnits(at(15, 43), at(15, 57), m), ((7 / 20) * (1 - CLOSE_LAST_TEN_SHARE) + (7 / 10) * CLOSE_LAST_TEN_SHARE) * whole, `${m}: across 3:50`);
    // a minute inside the last ten counts one and a half times what an even half hour gave it, and one in the twenty before three quarters
    near(clockUnits(at(15, 59), at(16, 0), m), (1.5 * whole) / 30, `${m}: the last minute`);
    near(clockUnits(at(15, 30), at(15, 31), m), (0.75 * whole) / 30, `${m}: the first minute`);
    // no other half hour is split, and the day is the day it was
    near(clockUnits(at(14, 50), at(15, 0), m) / clockUnits(at(14, 30), at(15, 0), m), 1 / 3, `${m}: 2:50 to 3 PM`);
    near(clockUnits(at(15, 20), at(15, 30), m) / clockUnits(at(15, 0), at(15, 30), m), 1 / 3, `${m}: 3:20 to 3:30 PM`);
    near(clockUnits(at(16, 0), at(16, 10), m) / clockUnits(at(16, 0), at(16, 30), m), 1 / 3, `${m}: after the close`);
  }
  // measured on the two indexes only: gold, oil and the flat clock are left even
  for (const m of ["gold", "oil", undefined] as const) near(clockUnits(at(15, 50), at(16, 0), m) / clockUnits(at(15, 30), at(16, 0), m), 1 / 3, `${m ?? "flat"}: left even`);
});
