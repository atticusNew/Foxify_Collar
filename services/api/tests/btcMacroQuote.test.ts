/**
 * Quoting both sides around the fair price (src/btcCurve/macro/quote.ts, quoteLedger.ts, and
 * the books the replay runs with them): where a bid and an offer go, the lean and the limits,
 * the book a set of fills builds up, its one futures hedge and what that costs, and a recorded
 * day replayed once, kept, and summed again to the same figures.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { etToUtcMs } from "../src/btcCurve/macro/contracts";
import { MinuteIndex, minuteMove, type MinuteBars } from "../src/btcCurve/macro/minutes";
import { clockUnits } from "../src/btcCurve/macro/model";
import { quoteOf, worstLossCents, type QuoteRules } from "../src/btcCurve/macro/quote";
import { QuoteLedger, type LedgerTerms } from "../src/btcCurve/macro/quoteLedger";
import {
  QUOTE_BOOKS,
  QUOTE_FUTURES,
  QUOTE_FUTURES_FEE_DOLLARS,
  QUOTE_HALF_TICK_POINTS,
  QUOTE_LEAN_CENTS_PER_100,
  QUOTE_MAX_CONTRACTS,
  QUOTE_RULES,
  REPLAY_CLIP,
  REPLAY_MIN_FAIR_CENTS,
  REPLAY_MIN_PAST_CENTS,
  STREAM_DAY_VERSION,
  StreamSum,
  deltaOf,
  fairBand,
  replayStream,
  replayStreamDay,
  restPrices,
  type StreamDay,
  type StreamTerms,
} from "../src/btcCurve/macro/replay";
import type { StreamLine } from "../src/btcCurve/macro/stream";

const BAND = { p: 0.5, lo: 0.46, hi: 0.54 };
const WIDE = { bidCents: 30, bidQty: 80, askCents: 70, askQty: 90 };
const PLAIN: QuoteRules = { minPastCents: 0.5, minFairCents: 5, size: 100, maxContracts: Infinity, leanCentsPer100: 0, improve: true };
const BOOK: QuoteRules = { ...PLAIN, maxContracts: 300, leanCentsPer100: 1 };

test("quote: a bid and an offer outside the band; the lean, the fair price as its stop, joining only, and the limits", () => {
  // the plain rules: the edge of the band and no more, which is where the replay's resting orders go
  assert.deepEqual(quoteOf(BAND, WIDE, PLAIN), { bid: { cents: 45, size: 100 }, offer: { cents: 55, size: 100 }, bidOff: null, offerOff: null });
  for (const top of [WIDE, { ...WIDE, askCents: 45 }, { ...WIDE, bidCents: 55 }, undefined]) {
    const q = quoteOf(BAND, top, PLAIN);
    assert.deepEqual(restPrices(BAND, top), { bid: q.bid?.cents ?? null, offer: q.offer?.cents ?? null });
  }
  assert.deepEqual([quoteOf(BAND, { ...WIDE, askCents: 45 }, PLAIN).bidOff, quoteOf(BAND, { ...WIDE, bidCents: 55 }, PLAIN).offerOff], ["would trade at once", "would trade at once"]);
  assert.deepEqual(quoteOf({ p: 0.04, lo: 0.03, hi: 0.05 }, WIDE, PLAIN), { bid: null, offer: null, bidOff: "far from the money", offerOff: "far from the money" });

  // lean: owning 200 moves both prices two cents down, owing 200 two cents up
  assert.deepEqual([quoteOf(BAND, WIDE, BOOK, 200).bid, quoteOf(BAND, WIDE, BOOK, 200).offer], [{ cents: 43, size: 100 }, { cents: 53, size: 100 }]);
  assert.deepEqual([quoteOf(BAND, WIDE, BOOK, -200).bid, quoteOf(BAND, WIDE, BOOK, -200).offer], [{ cents: 47, size: 100 }, { cents: 57, size: 100 }]);
  // the side that gets rid of a position comes in as far as the fair price and no further, however large the position
  const steep = { ...BOOK, leanCentsPer100: 4, maxContracts: Infinity };
  assert.deepEqual([quoteOf(BAND, WIDE, steep, 200).offer?.cents, quoteOf(BAND, WIDE, steep, -200).bid?.cents], [50, 50]);
  assert.deepEqual([quoteOf(BAND, WIDE, steep, 200).bid?.cents, quoteOf(BAND, WIDE, steep, -200).offer?.cents], [37, 63]);

  // the position limit: the side that adds is cut to what is left, then gone; the side that reduces is always there
  assert.deepEqual([quoteOf(BAND, WIDE, BOOK, 250).bid, quoteOf(BAND, WIDE, BOOK, 250).offer?.size], [{ cents: 43, size: 50 }, 100]);
  assert.deepEqual([quoteOf(BAND, WIDE, BOOK, 300).bid, quoteOf(BAND, WIDE, BOOK, 300).bidOff, quoteOf(BAND, WIDE, BOOK, 300).offer], [null, "position limit", { cents: 52, size: 100 }]);
  assert.deepEqual([quoteOf(BAND, WIDE, BOOK, -300).offerOff, quoteOf(BAND, WIDE, BOOK, -300).bid], ["position limit", { cents: 48, size: 100 }]);

  // a ladder at its loss limit takes no new risk: flat, nothing; with a position, only the side that reduces it
  assert.deepEqual(quoteOf(BAND, WIDE, BOOK, 0, false), { bid: null, offer: null, bidOff: "ladder limit", offerOff: "ladder limit" });
  assert.deepEqual([quoteOf(BAND, WIDE, BOOK, 50, false).bidOff, quoteOf(BAND, WIDE, BOOK, 50, false).offer], ["ladder limit", { cents: 54, size: 100 }]);
  assert.deepEqual([quoteOf(BAND, WIDE, BOOK, -50, false).offerOff, quoteOf(BAND, WIDE, BOOK, -50, false).bid], ["ladder limit", { cents: 46, size: 100 }]);

  // joining only: never better than Kalshi's best price on its side, and nothing where there is no price to join
  const join = { ...BOOK, improve: false };
  assert.deepEqual([quoteOf(BAND, WIDE, join).bid?.cents, quoteOf(BAND, WIDE, join).offer?.cents], [30, 70]);
  assert.deepEqual([quoteOf(BAND, { ...WIDE, bidCents: 48, askCents: 52 }, join).bid?.cents, quoteOf(BAND, { ...WIDE, bidCents: 48, askCents: 52 }, join).offer?.cents], [45, 55], "behind a tighter book it sits at its own price");
  assert.deepEqual([quoteOf(BAND, { ...WIDE, bidQty: 0 }, join).bidOff, quoteOf(BAND, undefined, join).offerOff], ["nothing to join", "nothing to join"]);
  // a price can run out: a lean past a cent leaves no order
  assert.equal(quoteOf({ p: 0.06, lo: 0.05, hi: 0.07 }, WIDE, { ...BOOK, leanCentsPer100: 3 }, 200).bidOff, "no price left");
});

test("quote: the most a ladder can lose at its settlement", () => {
  const above = (lower: number) => ({ kind: "above" as const, lower, upper: null });
  assert.equal(worstLossCents(0, []), 0);
  // 100 bought at 40: lost whole under the level
  assert.equal(worstLossCents(-4000, [{ terms: above(7000), position: 100 }]), 4000);
  // and 100 of the next level up sold at 30: a spread, which loses its cost under the lower level and over the higher one
  assert.equal(worstLossCents(-1000, [{ terms: above(7000), position: 100 }, { terms: above(7010), position: -100 }]), 1000);
  // a bracket sold at 20: its worst is the index landing in it
  assert.equal(worstLossCents(2000, [{ terms: { kind: "range", lower: 7000, upper: 7010 }, position: -100 }]), 8000);
  // a below sold and an above sold on one level: one of the two always pays
  assert.equal(worstLossCents(9000, [{ terms: { kind: "below", lower: null, upper: 7000 }, position: -100 }, { terms: above(7000), position: -100 }]), 1000);
  assert.equal(worstLossCents(500, [{ terms: above(7000), position: 0 }]), 0, "cash in hand and nothing held loses nothing");
});

const TERMS: Record<string, LedgerTerms> = {
  A: { event: "E1", market: "sp500", name: "S&P 500, hourly", kind: "above", lower: 7000, upper: null, result: 0 },
  B: { event: "E2", market: "sp500", name: "S&P 500, hourly", kind: "above", lower: 7000, upper: null, result: 1 },
};
const FUTURES = { sp500: { name: "Micro E-mini S&P 500", dollarsPerPoint: 5, halfSpreadPoints: 0.125, feeDollars: 0.62 } };
const ledger = (over: Partial<{ delayMs: number; maxLadderLossCents: number; hedgeStep: number }> = {}): QuoteLedger => new QuoteLedger((t) => TERMS[t], { delayMs: 100, maxLadderLossCents: 100_000, hedgeStep: 0.75, futures: FUTURES, ...over });
const near = (a: number, b: number, what: string): void => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} against ${b}`);

test("quote ledger: a fill is covered from the first price after it, never at one already known; whole futures, what they cost, and the settlement", () => {
  const l = ledger();
  l.price("sp500", 7000, 1000);
  l.delta("A", 0.04);
  l.fill("A", true, 40, 100, 2000);
  assert.deepEqual([l.position("A"), l.room("E1")], [100, true]);
  // the index drops five points at the fill's own instant, and again inside the engine's delay: that move is the one that
  // picked the order off, and no hedge was on for it
  l.price("sp500", 6995, 2000);
  l.hedge("sp500");
  l.price("sp500", 6995, 2100);
  l.hedge("sp500");
  assert.deepEqual(l.day().markets, [{ market: "sp500", futuresCents: 0, costCents: 0, traded: 0, most: 0 }]);
  // the first price after the delay: from here the fill is covered. 100 contracts moving 4 cents a point want 0.8 of a micro
  // future sold, which is one whole future
  l.price("sp500", 6995, 2101);
  l.hedge("sp500");
  let m = l.day().markets[0];
  near(m.costCents, 100 * (0.125 * 5 + 0.62), "one future pays half a tick and its fee");
  assert.deepEqual([m.traded, m.most, m.futuresCents], [1, 1, 0]);
  // five more points down: the future sold makes $25, and the ladder's own hedge (0.8 of a future) $20
  l.price("sp500", 6990, 3000);
  l.hedge("sp500");
  // the ladder settles there and pays nothing: the contracts lose what was paid, and the hedge comes off for another fee
  l.settle("E1", 6990, 4000);
  const day = l.day();
  m = day.markets[0];
  near(m.futuresCents, 2500, "the future");
  near(m.costCents, 2 * 100 * (0.125 * 5 + 0.62), "on and off");
  assert.deepEqual([m.traded, m.most, day.mostHeld], [2, 1, 100]);
  assert.equal(day.ladders.length, 1);
  const lad = day.ladders[0];
  assert.deepEqual([lad.event, lad.name, lad.fills, lad.bought, lad.sold, lad.kalshiCents, lad.worstCents], ["E1", "S&P 500, hourly", 1, 100, 0, -4000, 4000]);
  near(lad.hedgeCents as number, 2000, "the hedge of exactly its size");
  // settled: its position is gone, and a late fill on it is not taken
  l.fill("A", true, 40, 10, 5000);
  assert.deepEqual([l.position("A"), l.day().ladders[0].fills], [0, 1]);
});

test("quote ledger: a future's own spread where it is known, small positions left unhedged, the ladder limit, and a ladder with no settlement value", () => {
  // the price is a future's own quote: half its spread is what is paid, here a tenth of a point
  const own = ledger({ delayMs: 0 });
  own.price("sp500", 7000, 1000, 0.1 / 7000);
  own.delta("B", 0.1);
  own.fill("B", false, 60, 100, 1500);
  own.price("sp500", 7000, 2000, 0.1 / 7000);
  own.hedge("sp500");
  // 100 sold moving 10 cents a point want two futures bought
  near(own.day().markets[0].costCents, 2 * 100 * (0.1 * 5 + 0.62), "the measured spread");
  own.price("sp500", 7004, 3000, 0.1 / 7000);
  own.settle("E2", 7004, 4000);
  const d = own.day();
  near(d.markets[0].futuresCents, 2 * 5 * 4 * 100, "two futures up four points");
  assert.deepEqual([d.ladders[0].kalshiCents, d.ladders[0].sold], [6000 - 10_000, 100]);
  near(d.ladders[0].hedgeCents as number, 100 * 100 * 0.1 * 4, "ten dollars a point for four points");

  // 0.6 of a future wanted is under the step: nothing is traded, and the ladder's own hedge still counts in full
  const small = ledger({ delayMs: 0 });
  small.price("sp500", 7000, 1000);
  small.delta("A", 0.03);
  small.fill("A", true, 40, 100, 1500);
  small.price("sp500", 7001, 2000);
  small.hedge("sp500");
  small.price("sp500", 6991, 3000);
  small.settle("E1", 6991, 4000);
  assert.deepEqual([small.day().markets[0].traded, small.day().markets[0].costCents], [0, 0]);
  near(small.day().ladders[0].hedgeCents as number, 100 * 100 * 0.03 * 10, "three dollars a point for ten points");

  // a ladder that could lose its limit has no room for new risk
  const tight = ledger({ maxLadderLossCents: 5000 });
  tight.fill("A", true, 40, 100, 1000);
  assert.equal(tight.room("E1"), true);
  tight.fill("A", true, 45, 30, 1100);
  assert.deepEqual([tight.room("E1"), tight.room("E2")], [false, true]);
  // selling some back makes room again
  tight.fill("A", false, 44, 60, 1200);
  assert.equal(tight.room("E1"), true);
  // no settlement value: the contracts still pay, the ladder's hedge is not known, and the day says so
  tight.settle("E1", null, 2000);
  assert.deepEqual([tight.day().ladders[0].kalshiCents, tight.day().ladders[0].hedgeCents, tight.day().ladders[0].worstCents], [-4000 - 1350 + 2640, null, 5350]);
});

/* ---- the books the replay runs ---- */

const MIN = 60_000;
const RATE = 5e-7;
const THETA = 0.07;
const et = (d: number, hh: number, mm = 0): number => etToUtcMs(2026, 12, d, hh, mm);

function sessions(days: number[], symbol = "^GSPC", start = 7000): MinuteBars {
  const bars: MinuteBars = { symbol, t: [], c: [] };
  for (const d of days) {
    let px = start;
    const open = et(d, 9, 30);
    for (let i = 0; i < 390; i += 1) {
      const at = open + i * MIN;
      if (i > 0) px *= Math.exp((i % 2 ? 1 : -1) * Math.sqrt(RATE * clockUnits(at, at + MIN, "sp500")));
      bars.t.push(at);
      bars.c.push(px);
    }
  }
  return bars;
}

const INDEX = new MinuteIndex(sessions([1, 2, 3, 4, 7, 8]), "sp500");
const INPUTS = { bars: new Map([["sp500" as const, INDEX]]), feeOf: () => THETA };

/** A ladder of one contract settling at 11 AM on day `d`, a little in the money, and the first moment of its replay used here. */
function ladder(d: number, result: 0 | 1 = 1) {
  const settle = et(d, 11);
  const event = `KXINXU-26DEC0${d}H1100`;
  const last = (INDEX.last(settle) as { price: number }).price;
  const level = Math.round(last * 0.99995 * 100) / 100;
  const ticker = `${event}-T${level}`;
  const row = { kind: "above" as const, lower: level, upper: null };
  const terms = new Map<string, StreamTerms>([[ticker, { event, market: "sp500", tenor: "hourly", settleMs: settle, ...row, result, value: last }]]);
  const t0 = settle - 30 * MIN + 20_000;
  /** the band and the offset as the replay works them at `ms` off a price known at `knownMs` */
  const at = (ms: number, price?: number, knownMs?: number) => {
    const bar = INDEX.last(ms) as { price: number; atMs: number };
    const rate = INDEX.rate(Math.floor(ms / MIN) * MIN);
    assert.ok(rate);
    const px = price ?? bar.price;
    const sd = minuteMove(rate, ms, settle, "sp500");
    return { band: fairBand(row, px, sd, minuteMove(rate, knownMs ?? bar.atMs, ms, "sp500")), delta: deltaOf(row, px, sd) };
  };
  return { settle, event, last, level, ticker, terms, t0, at, bar: INDEX.last(t0) as { price: number; atMs: number } };
}

const RULES: QuoteRules = { minPastCents: REPLAY_MIN_PAST_CENTS, minFairCents: REPLAY_MIN_FAIR_CENTS, size: REPLAY_CLIP, maxContracts: QUOTE_MAX_CONTRACTS, leanCentsPer100: QUOTE_LEAN_CENTS_PER_100, improve: true };
const COST = QUOTE_HALF_TICK_POINTS * 5 + QUOTE_FUTURES_FEE_DOLLARS;

test("replay: the same orders run as one book: each fill leans the next quote, one futures hedge follows the book, and its cost is counted", async () => {
  assert.deepEqual(QUOTE_BOOKS, [{ delayMs: 0, improve: true }, { delayMs: 100, improve: true }, { delayMs: 1000, improve: true }, { delayMs: 100, improve: false }]);
  assert.deepEqual([QUOTE_FUTURES.sp500?.dollarsPerPoint, QUOTE_FUTURES.nasdaq100?.dollarsPerPoint, Object.keys(QUOTE_FUTURES).sort()], [5, 2, ["nasdaq100", "sp500"]]);
  const L = ladder(8);
  const { t0, ticker } = L;
  const top = (bid: number, offer: number) => ({ bidCents: bid, bidQty: 80, askCents: offer, askQty: 90 });
  const first = quoteOf(L.at(t0).band, top(1, 99), RULES);
  const bid = (first.bid as { cents: number }).cents;
  const offer = (first.offer as { cents: number }).cents;
  const up = L.bar.price * 1.0002;
  const upMore = L.bar.price * 1.0004;
  const lines: StreamLine[] = [
    ["b", t0, ticker, bid - 3, 80, offer + 3, 90],
    ["t", t0 + 500, ticker, bid - 3, 30, "no"], // 30 sold through our bid: we own 30
    ["t", t0 + 2000, ticker, offer + 3, 250, "yes"], // 250 bought through our offer: 100 of ours, and we owe 70
    ["t", t0 + 3000, ticker, offer + 3, 50, "yes"], // 50 more: we owe 120
    ["p", t0 + 4000, "sp500", up, t0 + 3990], // the first index price after those fills: the hedge goes on here
    ["t", t0 + 5000, ticker, 99, 500, "yes"], // the index moved up and someone buys through the new offer: we owe 220
    ["p", t0 + 6000, "sp500", upMore, t0 + 5990],
    ["o", t0 + 7000],
  ];
  const r = await replayStream(lines, L.terms, INPUTS);
  const [fast, tenth, slow, join] = r.quoting;
  assert.deepEqual(r.quoting.map((q) => [q.delayMs, q.improve]), [[0, true], [100, true], [1000, true], [100, false]]);

  // the quotes the fills were made at: the band of that moment, leaned by what was held
  const lean1 = quoteOf(L.at(t0 + 500).band, top(bid - 3, offer + 3), RULES, 30);
  const lean2 = quoteOf(L.at(t0 + 2000).band, top(bid - 3, offer + 3), RULES, -70);
  const lean3 = quoteOf(L.at(t0 + 4000, up, t0 + 3990).band, top(bid - 3, offer + 3), RULES, -120);
  const sold = [lean1.offer?.cents, lean2.offer?.cents, lean3.offer?.cents] as number[];
  assert.ok(sold[0] <= offer && sold[1] > sold[0], `owning 30 brings the offer in, owing 70 puts it out: ${offer}, ${sold.join(", ")}`);
  assert.ok((lean2.bid?.cents as number) > bid, "owing 70 raises the bid");
  // the plain orders do not lean: the same record fills them at the first prices, three orders for 230 contracts
  assert.deepEqual([r.resting[0].filled, r.resting[0].contracts], [3, 230]);
  assert.deepEqual([fast.placed > r.resting[0].placed, fast.filled, fast.contracts, fast.buy?.taken, fast.sell?.taken, fast.throughShare], [true, 4, 280, 1, 3, 1]);
  assert.equal(fast.buy?.centsEach, 100 - bid);
  assert.equal(fast.sell?.centsEach, Math.round(((sold[0] + sold[1] + sold[2]) / 3 - 100) * 100) / 100);

  // the book: what the contracts made, the futures, and what moving them cost
  const b = fast.book;
  assert.ok(b);
  const kalshi = (30 * (100 - bid) + 100 * (sold[0] - 100) + 50 * (sold[1] - 100) + 100 * (sold[2] - 100)) / 100;
  assert.equal(b.kalshiDollars, Math.round(kalshi * 100) / 100);
  // owing 120 at the first price after the fills: one future bought. Owing 220 at the next: two. Then off at the settlement
  const d1 = L.at(t0 + 4000, up, t0 + 3990).delta;
  const d2 = L.at(t0 + 6000, upMore, t0 + 5990).delta;
  assert.deepEqual([Math.round((120 * d1) / 5), Math.round((220 * d2) / 5)], [1, 2], "the test's own sizes");
  const futures = 1 * 5 * (upMore - up) + 2 * 5 * (L.last - upMore);
  assert.ok(Math.abs(b.futuresDollars - futures) < 0.011, `${b.futuresDollars} against ${futures}`);
  assert.deepEqual([b.futuresTraded, b.mostFutures, b.costDollars], [4, 2, Math.round(4 * COST * 100) / 100]);
  assert.ok(Math.abs(b.netDollars - (b.kalshiDollars + b.futuresDollars - b.costDollars)) < 0.011);
  assert.deepEqual([b.days, b.ladders, b.mostHeld, b.aDay, b.byDay.length, b.byDay[0].filled, b.byDay[0].contracts], [1, 1, 220, { mean: b.netDollars, se: null }, 1, 4, 280]);
  // a day is counted as the line is: orders filled and their contracts, so the days add up to the line
  assert.deepEqual([b.byDay[0].filled, b.byDay[0].contracts], [fast.filled, fast.contracts]);
  // the ladder's own hedge has no rounding and no cost: 120 covered over the first move, 220 over the second
  const exact = (-(-120) * d1 * (upMore - up) * 100 + -(-220) * d2 * (L.last - upMore) * 100) / 100;
  assert.ok(Math.abs((b.aLadder as { mean: number }).mean - (kalshi + exact)) < 0.011, `${b.aLadder?.mean} against ${kalshi + exact}`);
  // all it could have lost: every contract owed pays
  assert.equal(b.worstLadderDollars, Math.round(-kalshi * 100) / 100);

  // a tenth of a second behind changes nothing here; a second behind misses the first trade
  assert.deepEqual([tenth.filled, tenth.contracts, tenth.book?.kalshiDollars], [4, 280, b.kalshiDollars]);
  assert.deepEqual([slow.buy, slow.sell?.taken], [null, 3]);
  // the book that only joins sits at Kalshi's own prices, behind the 80 and the 90 already there
  assert.deepEqual([join.improvedShare, join.buy], [0, null], "30 sold at Kalshi's bid were 30 of the 80 ahead");
  // its offer was lifted once, after the 90 ahead of it; owing 100 it stays at Kalshi's offer, already filled there, until the band passes it
  assert.deepEqual([join.sell?.taken, join.contracts, join.sell?.centsEach], [1, 100, offer + 3 - 100]);
  for (const rule of QUOTE_RULES) assert.ok(!/[\u2013\u2014]/.test(rule) && !/guarantee|risk-free/i.test(rule), rule);
});

test("replay: a book picked off by a slow cancel is not rescued by its hedge, and the position limit holds", async () => {
  const L = ladder(8, 0);
  const { t0, ticker } = L;
  const bid = (quoteOf(L.at(t0).band, undefined, RULES).bid as { cents: number }).cents;
  const drop = L.bar.price * 0.999;
  // the index falls and the band with it. A second behind, the old bid is still there and is hit for 100
  const late = await replayStream(
    [
      ["b", t0, ticker, bid - 3, 80, 99, 90],
      ["p", t0 + 3000, "sp500", drop, t0 + 2990],
      ["t", t0 + 3500, ticker, bid - 3, 400, "no"],
      ["p", t0 + 5000, "sp500", drop, t0 + 4990],
      ["h", t0 + 9000, "the stream went quiet"],
    ],
    L.terms,
    INPUTS,
  );
  assert.deepEqual(late.quoting.map((q) => [q.delayMs, q.improve, q.buy?.taken ?? 0, q.contracts]), [[0, true, 0, 0], [100, true, 0, 0], [1000, true, 1, 100], [100, false, 0, 0]]);
  // a book that quoted all day and was never filled had a day at nothing: it counts as a day
  assert.deepEqual([late.quoting[0].book, late.quoting[1].book].map((k) => [k?.days, k?.ladders, k?.netDollars, k?.aLadder]), [[1, 0, 0, null], [1, 0, 0, null]]);
  const b = late.quoting[2].book;
  assert.ok(b);
  assert.equal(b.kalshiDollars, -bid);
  // its hedge went on at the price after the fill, which is the fallen one: the fall itself is not got back,
  // and the index coming back to its settlement costs the hedge on top
  const delta = L.at(t0 + 5000, drop, t0 + 4990).delta;
  const hedge = -100 * delta * (L.last - drop);
  assert.ok(hedge < 0);
  assert.ok(Math.abs((b.aLadder as { mean: number }).mean - (-bid + hedge)) < 0.011, `${b.aLadder?.mean} against ${-bid + hedge}`);
  assert.ok((b.aLadder as { mean: number }).mean < b.kalshiDollars);

  // sellers keep coming through the bid: the book takes 100, then 100, then 100 at lower and lower bids, and then has no bid
  const run: StreamLine[] = [["b", t0, ticker, 1, 80, 99, 90]];
  for (let i = 1; i <= 6; i += 1) run.push(["t", t0 + i * 500, ticker, 2, 100, "no"]);
  run.push(["o", t0 + 4000]);
  const held = await replayStream(run, L.terms, INPUTS);
  const fast = held.quoting[0];
  assert.deepEqual([fast.buy?.taken, fast.contracts, fast.book?.mostHeld], [3, QUOTE_MAX_CONTRACTS, QUOTE_MAX_CONTRACTS]);
  assert.equal(fast.book?.kalshiDollars, -(bid + (bid - 1) + (bid - 2)), "each hundred held lowers the next bid a cent");
  // the plain orders have no limit and no lean: one order at the edge, filled once, and not placed again at that price
  assert.deepEqual([held.resting[0].buy?.taken, held.resting[0].contracts], [1, 100]);
});

/** Numbers to nine places, so the hash does not hang on the last bit of a float. */
const hashOf = (v: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(v, (_k, x) => (typeof x === "number" && Number.isFinite(x) ? Number(x.toFixed(9)) : x)))
    .digest("hex")
    .slice(0, 16);

/** The hash of the small day below, for each way a day has been replayed. */
const DAY_PINNED: Record<number, string> = { 2: "44f72f109c511a07" };

test("replay: a recorded day is replayed once into a form that can be kept, and days summed give the replay of the whole record", async () => {
  const A = ladder(7);
  const B = ladder(8, 0);
  const day = (L: ReturnType<typeof ladder>, hole = false): StreamLine[] => {
    const q = quoteOf(L.at(L.t0).band, undefined, RULES);
    const bid = (q.bid as { cents: number }).cents;
    const offer = (q.offer as { cents: number }).cents;
    return [
      ["b", L.t0, L.ticker, bid - 3, 80, offer + 3, 90],
      ["t", L.t0 + 500, L.ticker, bid - 3, 30, "no"],
      ["b", L.t0 + 1000, L.ticker, bid - 3, 80, bid - 2, 40], // an offer under the band: a window, and it fills the bid
      ["b", L.t0 + 1500, L.ticker, bid - 3, 80, offer + 3, 90],
      ["t", L.t0 + 2000, L.ticker, offer + 3, 250, "yes"],
      ["p", L.t0 + 4000, "sp500", L.bar.price * 1.0002, L.t0 + 3990],
      ["t", L.t0 + 5000, L.ticker, 99, 500, "yes"],
      ["p", L.t0 + 6000, "sp500", L.bar.price * 1.0004, L.t0 + 5990],
      ...(hole ? ([["h", L.t0 + 8000, "the stream went quiet"], ["b", L.t0 + 9000, L.ticker, bid - 3, 80, offer + 3, 90]] as StreamLine[]) : []),
      // the record runs on past the settlement, as a day's does: what a book stood at is counted to the end of its hour
      ["o", L.settle + 1000],
    ];
  };
  const terms = new Map([...A.terms, ...B.terms]);
  const whole = await replayStream([...day(A, true), ...day(B)], terms, INPUTS);
  assert.ok(whole.windows >= 2 && (whole.resting[0].filled as number) >= 4 && whole.quoting[0].book, "the record has windows, fills and a book in it");

  // a day at a time, each through JSON as a kept day is, then summed
  const days: StreamDay[] = [];
  for (const [L, name] of [[A, "2026-12-07"], [B, "2026-12-08"]] as const) days.push(JSON.parse(JSON.stringify(await replayStreamDay(day(L, L === A), L.terms, INPUTS, { day: name }))) as StreamDay);
  const sum = new StreamSum();
  for (const d of days) sum.add(d);
  const summed = sum.result();
  const plain = ({ quoting, ...rest }: typeof whole) => ({ ...rest, quoting: quoting.map(({ book, ...q }) => q) });
  assert.deepEqual(plain(summed), plain(whole), "every figure of the record replayed in one piece");
  // the books are kept by day: two days, each with its own futures and its own ladder
  const b = summed.quoting[0].book;
  const w = whole.quoting[0].book;
  assert.ok(b && w);
  assert.deepEqual([b.days, b.byDay.map((d) => d.day), b.ladders, w.days], [2, ["2026-12-07", "2026-12-08"], 2, 1]);
  assert.ok(Math.abs(b.netDollars - w.netDollars) < 0.021 && Math.abs(b.kalshiDollars - w.kalshiDollars) < 0.011);
  assert.ok(b.aDay.se !== null && b.aLadder?.se !== null, "two days and two ladders give an error over each");
  assert.equal(b.aDay.mean, Math.round(((b.byDay[0].netDollars + b.byDay[1].netDollars) / 2) * 100) / 100);

  // one day summed alone is that day replayed alone
  const alone = new StreamSum();
  alone.add(days[1]);
  assert.deepEqual(alone.result(), await replayStream(day(B), B.terms, INPUTS).then((x) => ({ ...x, quoting: x.quoting.map((q) => ({ ...q, book: q.book && { ...q.book, byDay: q.book.byDay.map((d) => ({ ...d, day: "2026-12-08" })) } })) })));

  // a day kept on disk is only as good as the way it was replayed: a change to that way must raise the version
  assert.equal(days[1].version, STREAM_DAY_VERSION);
  assert.equal(
    hashOf(days[1]),
    DAY_PINNED[STREAM_DAY_VERSION],
    `the replay of a day changed (${hashOf(days[1])}). If that is meant, raise STREAM_DAY_VERSION in replay.ts and pin the new hash under it here: days kept on disk under the old way are then replayed again.`,
  );
});

test("a kept day is held to the bars its swing reaches: the five sessions before it, and no further back", () => {
  const noon = (d: number) => et(d, 12);
  assert.equal(INDEX.reach(noon(8)), et(1, 9, 30), "1, 2, 3, 4 and 7 December are the five sessions before the 8th");
  assert.equal(INDEX.reach(noon(9)), et(2, 9, 30), "a day later the 1st has dropped out");
  assert.equal(INDEX.reach(noon(4)), et(1, 9, 30), "three sessions before it, all of them");
  assert.equal(INDEX.reach(noon(1)), noon(1), "none before it: nothing older is used");
});
