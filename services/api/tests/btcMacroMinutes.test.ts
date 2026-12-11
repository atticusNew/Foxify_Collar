/**
 * The swing built for minutes (src/btcCurve/macro/minutes.ts): measured from the index's own
 * one-minute moves on the market clock, mixed from the sessions before today and today's
 * minutes, and handed to the fair price as a flat curve whose life is the contract's own.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ASSETS, etToUtcMs } from "../src/btcCurve/macro/contracts";
import { MINUTE_SWING_SHARE, MinuteBook, PRIOR_WEIGHT_MIN, mergeBars, minuteMove, minuteRate, minuteSmile, minuteSwingFor, readMinuteBars, type MinuteBars } from "../src/btcCurve/macro/minutes";
import { clockUnits, fairRow, movementYears, smileFor, swingShare } from "../src/btcCurve/macro/model";
import { gradeLadder, smilesOf } from "../src/btcCurve/macro/report";
import type { MacroLadder, MacroSmile, Reference } from "../src/btcCurve/macro/types";

const sp = ASSETS[0];
const MIN = 60_000;

/** Sessions of one-minute bars where every minute moves by exactly `rate(day)` standard moves of its own share of the clock, up then down. */
function sessions(days: number[], rate: (day: number) => number, untilMs = Infinity): MinuteBars {
  const bars: MinuteBars = { symbol: "^GSPC", t: [], c: [] };
  for (const d of days) {
    let px = 7000;
    const open = etToUtcMs(2026, 12, d, 9, 30);
    for (let i = 0; i < 390; i += 1) {
      const at = open + i * MIN;
      if (at >= untilMs) break;
      if (i > 0) px *= Math.exp((i % 2 ? 1 : -1) * Math.sqrt(rate(d) * clockUnits(at, at + MIN, "sp500")));
      bars.t.push(at);
      bars.c.push(px);
    }
  }
  return bars;
}

const normCdf = (x: number): number => {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
};

test("the rate is the minutes' own: the sessions before today early on, today's minutes by the afternoon", () => {
  const quiet = 1e-8;
  // 1 to 4 December and the 7th at one rate, the 8th four times as lively
  const now = etToUtcMs(2026, 12, 8, 15, 0);
  const bars = sessions([1, 2, 3, 4, 7, 8], (d) => (d === 8 ? 4 * quiet : quiet), now);
  const flat = minuteRate(sessions([1, 2, 3, 4, 7, 8], () => quiet, now), now, "sp500");
  assert.ok(flat && Math.abs(flat.perUnit / quiet - 1) < 1e-9, "every minute at one rate gives that rate");
  assert.deepEqual([flat.priorDays, flat.todayMoves, flat.asOfMs], [5, 329, now]);

  const early = minuteRate(bars, etToUtcMs(2026, 12, 8, 9, 40), "sp500");
  const late = minuteRate(bars, now, "sp500");
  assert.ok(early && late);
  // nine minutes of today against the hour the sessions before count for
  assert.ok(early.perUnit > quiet * 1.2 && early.perUnit < quiet * 1.6, `early ${early.perUnit / quiet}`);
  assert.ok(late.perUnit > quiet * 2.5 && late.perUnit < quiet * 4, `late ${late.perUnit / quiet}`);
  assert.equal(PRIOR_WEIGHT_MIN, 60);

  // a minute that has not closed is not known yet
  const mid = minuteRate(bars, now - 30_000, "sp500");
  assert.equal(mid?.asOfMs, now - MIN);
  // too little before today: no swing is given
  assert.equal(minuteRate(sessions([8], () => quiet, now), now, "sp500"), null);
});

test("the move to settlement follows the market clock, and the curve prices a contract as a plain chance", () => {
  const now = etToUtcMs(2026, 12, 8, 15, 30);
  const settle = etToUtcMs(2026, 12, 8, 16, 0);
  const rate = minuteRate(sessions([1, 2, 3, 4, 7, 8], () => 5e-7, now), now, "sp500");
  assert.ok(rate);
  const sd = minuteMove(rate, now, settle, "sp500");
  assert.ok(Math.abs(sd - Math.sqrt(5e-7 * clockUnits(now, settle, "sp500"))) < 1e-12);
  // the last half hour is busier than the one before it on the S&P's clock
  assert.ok(sd > minuteMove(rate, now - 30 * MIN, now, "sp500"));
  // and its last ten minutes carry half of it: with ten minutes left, the move still to come is the half hour's over the root of 2, not of 3
  assert.ok(Math.abs(minuteMove(rate, settle - 10 * MIN, settle, "sp500") / sd - Math.sqrt(0.5)) < 1e-9);
  assert.ok(Math.abs(minuteMove(rate, settle - 5 * MIN, settle, "sp500") / sd - Math.sqrt(0.25)) < 1e-9);

  const smile = minuteSmile("^GSPC", rate, 7250, now, settle, "sp500") as MacroSmile;
  assert.equal(smileFor([smile], now, settle), smile);
  const years = movementYears(smile, now, settle);
  for (const level of [7240, 7250, 7255, 7262.5]) {
    const fair = fairRow(smile, { kind: "above", lower: level }, 7250, years, 0, 1, 0);
    assert.equal(fair.beyond, false);
    assert.ok(Math.abs(fair.p - normCdf(Math.log(7250 / level) / sd)) < 0.004, `level ${level}: ${fair.p}`);
  }
  // how far it may be off is one figure, with nothing added for stretching a life that was never stretched
  assert.ok(Math.abs(swingShare(smile, now, settle) - MINUTE_SWING_SHARE) < 1e-6);
  // ten minutes on, the same curve gives the smaller move that is left
  const later = now + 10 * MIN;
  const left = fairRow(smile, { kind: "above", lower: 7255 }, 7250, movementYears(smile, later, settle), 0, 1, 0);
  assert.ok(Math.abs(left.p - normCdf(Math.log(7250 / 7255) / minuteMove(rate, later, settle, "sp500"))) < 0.004);
  assert.equal(minuteSmile("^GSPC", rate, 7250, settle, settle, "sp500"), null);
});

test("which ladders it is for: the two indexes, 15 minute and hourly, inside the hour, in the New York session", () => {
  const now = etToUtcMs(2026, 12, 8, 15, 30);
  const at = (hh: number, mm: number): number => etToUtcMs(2026, 12, 8, hh, mm);
  assert.equal(minuteSwingFor("sp500", "hourly", now, at(16, 0)), true);
  assert.equal(minuteSwingFor("nasdaq100", "hourly", now, at(16, 0)), true);
  assert.equal(minuteSwingFor("sp500", "fifteen", now, at(15, 45)), true);
  assert.equal(minuteSwingFor("sp500", "daily", now, at(16, 0)), false);
  assert.equal(minuteSwingFor("gold", "hourly", now, at(16, 0)), false);
  assert.equal(minuteSwingFor("sp500", "hourly", at(14, 0), at(16, 0)), false, "two hours out it is the options'");
  assert.equal(minuteSwingFor("sp500", "hourly", at(8, 30), at(9, 0)), false, "before the open there are no minutes to measure");
  assert.equal(minuteSwingFor("sp500", "hourly", at(16, 30), at(17, 0)), false);
});

test("a ladder priced with the minute swing says so, keeps the option price beside it, and is not held to the age of the option quotes", () => {
  const now = etToUtcMs(2026, 12, 8, 15, 30);
  const settle = etToUtcMs(2026, 12, 8, 16, 0);
  const rate = minuteRate(sessions([1, 2, 3, 4, 7, 8], () => 5e-7, now), now, "sp500");
  assert.ok(rate);
  const minute = minuteSmile("^GSPC", rate, 7250, now, settle, "sp500") as MacroSmile;
  // options for the same close, quoted two hours ago and twice as lively
  const optionIv = (2 * minuteMove(rate, now - 7_200_000, settle, "sp500")) / Math.sqrt((settle - (now - 7_200_000)) / (365 * 86_400_000));
  const option: MacroSmile = { symbol: "SPXW", expiryMs: settle, asOfMs: now - 7_200_000, forward: 7250, discount: 1, clock: "sp500", points: [-0.05, 0, 0.05].map((k) => ({ k, iv: optionIv })) };
  const ladder: MacroLadder = {
    asset: "sp500",
    series: "KXINXU",
    tenor: "hourly",
    event: "KXINXU-26DEC08H1600",
    title: "S&P 500 at 4 PM",
    settlesAt: new Date(settle).toISOString(),
    feeTheta: 0.07,
    rule: "",
    exclusive: false,
    rows: [7240, 7245, 7250, 7255, 7260].map((level) => ({ ticker: `KXINXU-26DEC08H1600-T${level - 0.01}`, label: `${level} or above`, kind: "above" as const, lower: level, bidCents: 40, askCents: 42, bidQty: 500, askQty: 500 })),
  };
  const refr: Reference = { asset: "sp500", read: { symbol: "^GSPC", name: "S&P 500 index", price: 7250, atMs: now - 5_000, fetchedAtMs: now }, what: "the S&P 500 index itself", carryPerYear: 0, carryNote: "", reads: [] };
  const read = { smiles: [option], minutes: new Map([[ladder.event, minute]]) };
  assert.deepEqual(smilesOf(read, ladder.event), [minute]);
  assert.deepEqual(smilesOf(read, "KXINX-26DEC08H1600"), [option]);

  const view = gradeLadder(sp, ladder, refr, smilesOf(read, ladder.event), now, { beside: read.smiles });
  assert.equal(view.swingKind, "minutes");
  assert.equal(view.notGraded, null, "option quotes two hours old do not stop a ladder that is not priced off them");
  assert.ok(Math.abs((view.swingBand as number) - MINUTE_SWING_SHARE) < 1e-6);
  const away = view.rows[4];
  assert.ok(away.fair && away.optionFair !== undefined);
  // further from the money the livelier option swing gives the larger chance
  assert.ok(away.optionFair > away.fair.p + 0.03, `${away.optionFair} against ${away.fair.p}`);

  const before = gradeLadder(sp, ladder, refr, [option], now);
  assert.equal(before.swingKind, "options");
  assert.equal(before.notGradedFor, "options");
  assert.equal(before.rows[4].optionFair, undefined);
});

test("the bars: whole minutes only, merged newest over oldest, and a rate only while they are fresh", async () => {
  const now = etToUtcMs(2026, 12, 8, 15, 30) + 20_000;
  const all = sessions([1, 2, 3, 4, 7, 8], () => 2e-8, now);
  const calls: string[] = [];
  let fail = false;
  const fetchImpl = (async (url: string) => {
    calls.push(url);
    if (fail) return { ok: false, status: 502, json: async () => ({}) };
    const from = Number(new URL(url).searchParams.get("period1")) * 1000;
    const keep = all.t.map((t, i) => [t, all.c[i]] as const).filter(([t]) => t >= from);
    // the source ends with the last trade itself, off the minute, and can hold a minute with no close
    return { ok: true, status: 200, json: async () => ({ chart: { result: [{ timestamp: [...keep.map(([t]) => t / 1000), Math.floor(now / 1000) - 3], indicators: { quote: [{ close: [...keep.slice(0, -1).map(([, c]) => c), null, 7251.5] }] } }] } }) };
  }) as unknown as typeof fetch;
  const opts = { fetchImpl, base: "https://prices.test", userAgent: "test" };
  const bars = await readMinuteBars("^GSPC", now - 86_400_000, now, opts);
  assert.ok(bars.t.every((t) => t % MIN === 0) && bars.t.length === bars.c.length);
  assert.ok(calls[0].startsWith("https://prices.test/v8/finance/chart/%5EGSPC?interval=1m&period1="));
  assert.deepEqual(mergeBars({ symbol: "x", t: [0, MIN], c: [1, 2] }, { symbol: "x", t: [MIN, 2 * MIN], c: [3, 4] }), { symbol: "x", t: [0, MIN, 2 * MIN], c: [1, 3, 4] });

  const book = new MinuteBook(opts);
  assert.equal(book.rate("^GSPC", now, "sp500"), null);
  await book.refresh("^GSPC", now);
  const rate = book.rate("^GSPC", now, "sp500");
  assert.ok(rate && Math.abs(rate.perUnit / 2e-8 - 1) < 1e-6);
  // the first read asks for a week, the ones after for a day
  const span = (u: string): number => Number(new URL(u).searchParams.get("period2")) - Number(new URL(u).searchParams.get("period1"));
  await book.refresh("^GSPC", now + MIN);
  assert.deepEqual([span(calls[1]), span(calls[2])], [7 * 86_400, 86_400]);
  // the source stops answering: what is held serves five minutes and no longer
  fail = true;
  await book.refresh("^GSPC", now + 4 * MIN);
  assert.ok(book.rate("^GSPC", now + 4 * MIN, "sp500"));
  assert.match(book.failed.get("^GSPC") ?? "", /answered 502/);
  assert.equal(book.rate("^GSPC", now + 7 * MIN, "sp500"), null);
});
