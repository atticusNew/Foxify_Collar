/**
 * The final hour replay (src/btcCurve/macro/replay.ts): which ladders and days it runs over,
 * the fair price and band it holds each price against, the trade tape and the recorded stream
 * replayed, Kalshi's public record read and kept, and the page and call that serve it to the
 * operator only.
 */

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { takerFeeCents } from "../src/btcCurve/analytics";
import { MacroCollector } from "../src/btcCurve/macro/collector";
import { etToUtcMs } from "../src/btcCurve/macro/contracts";
import { MinuteIndex, minuteMove, type MinuteBars } from "../src/btcCurve/macro/minutes";
import { clockUnits } from "../src/btcCurve/macro/model";
import {
  REPLAY_CLIP,
  REST_DELAYS_MS,
  REST_QUEUE_GRACE_MS,
  ReplayKeeper,
  TapeCache,
  buildReplay,
  chanceOf,
  daysBefore,
  deltaOf,
  eventsOfDay,
  fairBand,
  readTapeEvent,
  replayStream,
  replayTape,
  restPrices,
  type QuoteBookLine,
  type StreamTerms,
  type TapeEvent,
} from "../src/btcCurve/macro/replay";
import { TAKEN_DEFAULT } from "../src/btcCurve/macro/desk";
import { renderDeskRecord } from "../src/btcCurve/macro/deskHtml";
import { bookWords, fairWords, hedgedWords, renderReplayHtml, takeWords } from "../src/btcCurve/macro/replayHtml";
import type { StreamLine } from "../src/btcCurve/macro/stream";

const MIN = 60_000;
const RATE = 5e-7;
const THETA = 0.07;
const et = (d: number, hh: number, mm = 0): number => etToUtcMs(2026, 12, d, hh, mm);

/** Sessions of one-minute bars, each minute one standard move of its share of the clock, up then down. */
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

const DAYS = [1, 2, 3, 4, 7, 8];
const BARS = sessions(DAYS);
const INDEX = new MinuteIndex(BARS, "sp500");
const INPUTS = { bars: new Map([["sp500" as const, INDEX]]), feeOf: () => THETA };
const SETTLE = et(8, 11);
const EVENT = "KXINXU-26DEC08H1100";
/** the index's last minute before the settlement */
const LAST = (INDEX.last(SETTLE) as { price: number }).price;

/** The fair price and band the replay should hold a contract against at `ms`, off the newest bar closed by then. */
function bandAt(level: number, ms: number): { p: number; lo: number; hi: number } {
  const bar = INDEX.last(ms) as { price: number; atMs: number };
  const rate = INDEX.rate(bar.atMs);
  assert.ok(rate, "the sessions before give a rate");
  return fairBand({ kind: "above", lower: level, upper: null }, bar.price, minuteMove(rate, ms, SETTLE, "sp500"), minuteMove(rate, bar.atMs, ms, "sp500"));
}

test("replay: the ladders of a day, and the days replayed", () => {
  const day = eventsOfDay(2026, 12, 8);
  assert.equal(day.length, 40, "seven hourly ladders of each index and 26 of the S&P's 15 minute ones");
  assert.deepEqual(day[0], { event: "KXINXU-26DEC08H1000", market: "sp500", tenor: "hourly", settleMs: et(8, 10) });
  assert.deepEqual(day[6], { event: "KXINXU-26DEC08H1600", market: "sp500", tenor: "hourly", settleMs: et(8, 16) });
  assert.deepEqual(day[7], { event: "KXNASDAQ100U-26DEC08H1000", market: "nasdaq100", tenor: "hourly", settleMs: et(8, 10) });
  assert.deepEqual(day[14], { event: "KXINX15M-26DEC080945", market: "sp500", tenor: "fifteen", settleMs: et(8, 9, 45) });
  assert.deepEqual(day[39], { event: "KXINX15M-26DEC081600", market: "sp500", tenor: "fifteen", settleMs: et(8, 16) });

  const names = (ms: number, n: number): string[] => daysBefore(ms, n).map((d) => d.day);
  // Tuesday 8 Dec, mid-session: today is not over, so the three days before it
  assert.deepEqual(names(et(8, 15), 3), ["2026-12-03", "2026-12-04", "2026-12-07"]);
  // half an hour after the close today counts, and still does late in the evening (9 Dec in UTC)
  assert.deepEqual(names(et(8, 16, 29), 3), ["2026-12-03", "2026-12-04", "2026-12-07"]);
  assert.deepEqual(names(et(8, 16, 30), 3), ["2026-12-04", "2026-12-07", "2026-12-08"]);
  assert.deepEqual(names(et(8, 21, 33), 3), ["2026-12-04", "2026-12-07", "2026-12-08"]);
  // a Sunday evening: the weekend is skipped
  assert.deepEqual(names(et(6, 20), 2), ["2026-12-03", "2026-12-04"]);
});

test("replay: a contract's chance and the band around it", () => {
  const above = { kind: "above" as const, lower: 7000, upper: null };
  assert.ok(Math.abs(chanceOf(above, 7000, 0.001) - 0.5) < 1e-6);
  assert.ok(chanceOf(above, 7010, 0.001) > 0.9 && chanceOf(above, 6990, 0.001) < 0.1);
  assert.equal(chanceOf(above, 7001, 0), 1, "with no time left it is where the index stands");
  assert.equal(chanceOf(above, 6999, 0), 0);
  const below = { kind: "below" as const, lower: null, upper: 7000 };
  const range = { kind: "range" as const, lower: 7000, upper: 7010 };
  const over = { kind: "above" as const, lower: 7010, upper: null };
  // under, in, and over the bracket are the whole of it
  assert.ok(Math.abs(chanceOf(below, 7003, 0.001) + chanceOf(range, 7003, 0.001) + chanceOf(over, 7003, 0.001) - 1) < 1e-12);

  const fresh = fairBand(over, 7003, 0.001, 0);
  const aged = fairBand(over, 7003, 0.001, 0.0005);
  assert.ok(fresh.lo <= fresh.p && fresh.p <= fresh.hi && fresh.hi - fresh.lo > 0, "the swing a quarter either way is in the band");
  assert.equal(aged.p, fresh.p);
  assert.ok(aged.lo < fresh.lo && aged.hi > fresh.hi, "an older index price widens the band");
});

/**
 * What the futures offset of one contract made, in cents: sized on the price the trade was judged
 * on, put on at the close of the minute under way (the first price after the trade), held to the
 * settlement.
 */
function offsetAt(level: number, ms: number): number {
  const bar = INDEX.last(ms) as { price: number; atMs: number };
  const entry = INDEX.next(ms) as { price: number; atMs: number };
  const rate = INDEX.rate(bar.atMs);
  assert.ok(rate);
  assert.ok(entry.atMs > ms && entry.atMs - ms <= MIN && entry.price !== bar.price, "the offset goes on after the trade, at another price");
  return 100 * deltaOf({ kind: "above", lower: level, upper: null }, bar.price, minuteMove(rate, ms, SETTLE, "sp500")) * (LAST - entry.price);
}

test("replay: the trade tape: every trade against the fair price, and the ones outside the band taken, with and without the futures offset", async () => {
  const level = Math.round(LAST * 0.99995 * 100) / 100;
  // an even number of minutes before the settlement, so the minute under way closes one move away from where the index settles
  const at = SETTLE - 30 * MIN + 20_000;
  const b = bandAt(level, at);
  assert.ok(b.p > 0.2 && b.p < 0.8, `a contract near the money: ${b.p}`);
  const cheap = Math.round(b.lo * 100) - 6;
  const dear = Math.round(bandAt(level, at + 1000).hi * 100) + 6;
  const inside = Math.round(bandAt(level, at + 2000).p * 100);
  const paid = LAST >= level ? 1 : 0;
  assert.equal(paid, 1);
  const events: TapeEvent[] = [
    {
      event: EVENT,
      market: "sp500",
      tenor: "hourly",
      settleMs: SETTLE,
      value: LAST,
      rows: [
        {
          ticker: `${EVENT}-T${level}`,
          kind: "above",
          lower: level,
          upper: null,
          result: paid,
          volume: 500,
          trades: [
            [SETTLE - 2 * 60 * MIN, 5, 99, "yes"], // before the final hour: not replayed
            [at, cheap, 40, "yes"], // the taker bought under the band
            [at + 1000, dear, 250, "no"], // the taker sold over it
            [at + 2000, inside, 10, "yes"], // inside the band: priced, not taken
            [SETTLE - 30_000, 5, 99, "yes"], // the last minute: not replayed
          ],
        },
      ],
    },
    // settled 1% away from the index's last minute: left out, and said
    { event: "KXINXU-26DEC08H1200", market: "sp500", tenor: "hourly", settleMs: et(8, 12), value: (INDEX.last(et(8, 12)) as { price: number }).price * 1.01, rows: [{ ticker: "KXINXU-26DEC08H1200-T1", kind: "above", lower: level, upper: null, result: 1, volume: 500, trades: [[et(8, 11, 40), 1, 10, "yes"]] }] },
    // a day with no bars
    { event: "KXINXU-26DEC09H1100", market: "sp500", tenor: "hourly", settleMs: et(9, 11), value: 7000, rows: [] },
  ];
  const r = await replayTape(events, INPUTS, 5);
  assert.deepEqual({ ...r.ladders, leftOut: r.ladders.leftOut.map((x) => [x.event, x.why]) }, { asked: 5, settled: 3, used: 1, leftOut: [["KXINXU-26DEC08H1200", "Kalshi settled it 1.00% away from the index's last minute"], ["KXINXU-26DEC09H1100", "no index bar for its last minute was read"]] });
  assert.deepEqual([r.trades, r.contracts], [3, 300]);

  const buyCents = 100 * paid - cheap - takerFeeCents(THETA, cheap);
  const sellCents = dear - takerFeeCents(THETA, dear) - 100 * paid;
  assert.ok(buyCents > 0 && sellCents < 0, "on a ladder that paid, the buy made money and the sell lost it");
  const round = (v: number): number => Math.round(v * 100) / 100;
  // with the offset on: a contract bought has the future sold against it, a contract sold has it bought
  const buyHedged = buyCents - offsetAt(level, at);
  const sellHedged = sellCents + offsetAt(level, at + 1000);
  assert.ok(Math.abs(offsetAt(level, at)) > 1, "the index moved between the offset going on and the settlement");
  assert.deepEqual(r.taken.buy, { taken: 1, ladders: 1, won: 1, centsEach: round(buyCents), centsSe: null, days: 1, centsSeByDay: null, dollarsAtClip: Math.round((buyCents * 40) / 100), dollarsSe: null, hedged: { centsEach: round(buyHedged), centsSe: null, centsSeByDay: null, dollarsAtClip: Math.round((buyHedged * 40) / 100), dollarsSe: null } });
  // 250 contracts went; dollars are at 100 a price at the most
  assert.deepEqual(r.taken.sell, { taken: 1, ladders: 1, won: 0, centsEach: round(sellCents), centsSe: null, days: 1, centsSeByDay: null, dollarsAtClip: Math.round((sellCents * REPLAY_CLIP) / 100), dollarsSe: null, hedged: { centsEach: round(sellHedged), centsSe: null, centsSeByDay: null, dollarsAtClip: Math.round((sellHedged * REPLAY_CLIP) / 100), dollarsSe: null } });
  assert.deepEqual(r.list.map((x) => x.hedgedCents), [round(sellHedged), round(buyHedged)]);
  assert.equal(r.taken.all?.taken, 2);
  assert.deepEqual(r.taken.byKind.map((c) => [c.name, c.taken]), [["S&P 500, hourly", 2]]);
  assert.deepEqual(r.taken.byTimeLeft.map((c) => [c.timeLeft, c.taken]), [["15 to 30 minutes", 2]]);
  assert.deepEqual(r.list.map((x) => [x.at, x.side, x.priceCents, x.contracts, x.paid]), [[new Date(at + 1000).toISOString(), "sell", dear, 250, 1], [new Date(at).toISOString(), "buy", cheap, 40, 1]]);
  assert.deepEqual([r.list[1].fairCents, r.list[1].lowCents, r.list[1].highCents, r.list[1].priceAgeSec, r.list[1].secondsLeft], [round(b.p * 100), round(b.lo * 100), round(b.hi * 100), 20, 30 * 60 - 20]);

  // every trade is held against the settlement, the fair price beside the price traded
  const sq = (p: number): number => (p - paid) ** 2;
  const fairs = [b.p, bandAt(level, at + 1000).p, bandAt(level, at + 2000).p];
  const traded = [cheap, dear, inside].map((c) => c / 100);
  const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;
  assert.equal(r.fair.all?.trades, 3);
  assert.ok(Math.abs((r.fair.all?.fairError ?? 0) - mean(fairs.map(sq))) < 1e-4);
  assert.ok(Math.abs((r.fair.all?.tradedError ?? 0) - mean(traded.map(sq))) < 1e-4);
  // no tick file: every fair price is off the minute bar, and the page will say so
  assert.deepEqual(r.priceFrom, { ticks: 0, minuteBar: 3 });
  assert.deepEqual(r.priceAge.map((a) => [a.price, a.olderBySec]), [["bar", 0], ["bar", 60], ["bar", 180], ["bar", 600]]);
  assert.ok(r.priceAge.every((a) => a.byKind[0].trades === 3));
  assert.deepEqual(r.lean, { trades: 3, meanPriceCents: round((cheap + dear + inside) / 3), paidPct: 100 });

  // a ladder with no settlement value has no offset to work: the column is left out, not guessed
  const noValue = await replayTape([{ ...events[0], value: null }], INPUTS);
  assert.equal(noValue.trades, 0, "and with no value it cannot be checked against the index, so it is left out");

  // the error over days beside the one over ladders: two ladders of one day, one of another
  const one = (event: string, settleMs: number, price: number): TapeEvent => {
    const last = (INDEX.last(settleMs) as { price: number }).price;
    const lv = Math.round(last * 0.99995 * 100) / 100;
    return { event, market: "sp500", tenor: "hourly", settleMs, value: last, rows: [{ ticker: `${event}-T${lv}`, kind: "above", lower: lv, upper: null, result: 1, volume: 500, trades: [[settleMs - 30 * MIN + 20_000, price, 10, "yes"]] }] };
  };
  const days = await replayTape([one("KXINXU-26DEC07H1100", et(7, 11), 20), one("KXINXU-26DEC07H1200", et(7, 12), 22), one("KXINXU-26DEC08H1100", SETTLE, 24)], INPUTS);
  assert.deepEqual([days.taken.all?.taken, days.taken.all?.ladders, days.taken.all?.days], [3, 3, 2]);
  assert.ok((days.taken.all?.centsSe ?? 0) > 0 && (days.taken.all?.centsSeByDay ?? 0) > 0);
  // the same takings by the day each ladder settled, how Kalshi settled them against the minute's close, and each row named for its kind
  assert.deepEqual(days.taken.byDay.map((d) => [d.day, d.taken, d.ladders]), [["2026-12-07", 2, 2], ["2026-12-08", 1, 1]]);
  assert.deepEqual(days.settlement, [{ name: "S&P 500, hourly", ladders: 3, exact: 1, withinHalfPoint: 1, medianOffPoints: 0, worstOffPoints: 0 }]);
  assert.deepEqual([days.list.map((x) => x.kind), days.listIsAll], [["S&P 500, hourly", "S&P 500, hourly", "S&P 500, hourly"], true]);
  // a list asked to keep fewer keeps the newest and says it is not all of them; the sums are of every taking all the same
  const short = await replayTape([one("KXINXU-26DEC07H1100", et(7, 11), 20), one("KXINXU-26DEC07H1200", et(7, 12), 22), one("KXINXU-26DEC08H1100", SETTLE, 24)], INPUTS, undefined, 2);
  assert.deepEqual([short.list.map((x) => x.priceCents), short.listIsAll, short.taken.all?.taken], [[24, 22], false, 3]);
  // a settlement off the minute's close is measured on every ladder, the ones left out for it among them
  const off = await replayTape([{ ...one("KXINXU-26DEC08H1100", SETTLE, 24), value: LAST + 0.4 }, { ...one("KXINXU-26DEC07H1100", et(7, 11), 20), value: (INDEX.last(et(7, 11)) as { price: number }).price * 1.01 }], INPUTS);
  assert.deepEqual([off.ladders.used, off.settlement[0].ladders, off.settlement[0].exact, off.settlement[0].withinHalfPoint, off.settlement[0].worstOffPoints > 60], [1, 2, 0, 0.5, true]);
});

test("replay: the recorded stream: how long a price outside the band stood, how many contracts were on it, and what taking it made", async () => {
  const level = Math.round(LAST * 0.99995 * 100) / 100;
  const ticker = `${EVENT}-T${level}`;
  const terms = new Map<string, StreamTerms>([[ticker, { event: EVENT, market: "sp500", tenor: "hourly", settleMs: SETTLE, kind: "above", lower: level, upper: null, result: 1 }]]);
  const t0 = SETTLE - 30 * MIN + 20_000;
  const b = bandAt(level, t0);
  const fair = Math.round(b.p * 100);
  const cheap = Math.round(b.lo * 100) - 6;
  // a minute on the index has moved, and the band with it
  const cheapLater = Math.round(bandAt(level, t0 + 60_000).lo * 100) - 6;
  const lines: StreamLine[] = [
    ["o", t0 - 5000],
    ["b", t0 - 4000, ticker, fair - 2, 80, fair + 2, 90], // inside the band on both sides
    ["b", t0, ticker, fair - 2, 80, cheap, 50], // an offer under the band: a window opens with 50 on it
    ["t", t0 + 1000, ticker, cheap, 20, "yes"], // 20 of them trade
    ["b", t0 + 1500, ticker, fair - 2, 80, cheap, 30], // 30 left at the price
    ["b", t0 + 4000, ticker, fair - 2, 80, fair + 2, 90], // gone: it stood four seconds
    ["b", t0 + 60_000, ticker, 1, 80, cheapLater, 10], // again, and the connection is lost under it
    ["h", t0 + 62_000, "the stream went quiet"],
    ["o", t0 + 70_000],
    ["b", t0 + 71_000, "KXINXU-26DEC08H1100-T1", 1, 5, 2, 5], // a contract with no terms: counted, not replayed
  ];
  const r = await replayStream(lines, terms, INPUTS);
  assert.deepEqual([r.lines, r.bookChanges, r.tradesSeen, r.holes, r.contractsWatched, r.windows], [10, 6, 1, 1, 2, 2]);
  assert.deepEqual(r.ladders, { seen: 1, used: 1, leftOut: [] });
  // only the window seen to end counts towards how long a price stood
  assert.deepEqual(r.stood, { ended: 1, medianSec: 4, p90Sec: 4, under1Sec: 0, from1To10Sec: 1, from10To60Sec: 0, over60Sec: 0 });
  assert.equal(r.medianContracts, 10);
  const made = (price: number): number => 100 - price - takerFeeCents(THETA, price);
  // these terms carry no settlement value, so no offset is worked
  assert.deepEqual(r.taken.all, { taken: 2, ladders: 1, won: 1, centsEach: Math.round(((made(cheap) + made(cheapLater)) / 2) * 100) / 100, centsSe: null, days: 1, centsSeByDay: null, dollarsAtClip: Math.round((made(cheap) * 50 + made(cheapLater) * 10) / 100), dollarsSe: null, hedged: null });
  // both were put there by Kalshi's own quote
  assert.deepEqual(r.byOpener.map((o) => [o.openedBy, o.taken?.taken ?? 0, o.stood?.ended ?? 0]), [["price", 0, 0], ["book", 2, 1]]);
  assert.equal(r.trigger, null, "no tick file was used");
  assert.deepEqual([r.taken.buy?.taken, r.taken.sell], [2, null]);
  const [cut, whole] = r.list;
  assert.deepEqual([whole.from, whole.side, whole.openedBy, whole.seconds, whole.cutShort, whole.priceCents, whole.contracts, whole.fewest, whole.traded, whole.paid, whole.hedgedCents], [new Date(t0).toISOString(), "buy", "book", 4, false, cheap, 50, 30, 20, 1, null]);
  assert.deepEqual([cut.seconds, cut.cutShort, cut.contracts], [2, true, 10]);
  // no index price was recorded with the stream, so the minute bar is under each fair price
  assert.deepEqual([r.priceFrom.recorded > 0, r.priceFrom.minuteBar > 0], [false, true]);

  // an index price recorded with the stream is used while it is fresh, and moves the fair price between book changes
  const drop = (INDEX.last(t0) as { price: number }).price * 0.999;
  const moved = await replayStream(
    [
      ["b", t0, ticker, fair - 2, 80, fair + 2, 90],
      ["p", t0 + 3000, "sp500", drop, t0 + 2000], // the index falls: the resting bid is now over the band
      ["b", t0 + 9000, ticker, 1, 80, 99, 90], // Kalshi's bid is pulled six seconds later
    ],
    terms,
    INPUTS,
  );
  assert.equal(moved.windows, 1);
  assert.deepEqual([moved.list[0].side, moved.list[0].openedBy, moved.list[0].seconds, moved.list[0].priceCents, moved.list[0].contracts, moved.list[0].priceAgeSec], ["sell", "price", 6, fair - 2, 80, 1]);
  // the index moved and Kalshi's quote stayed: that is the window a faster engine is for
  assert.deepEqual(moved.byOpener.map((o) => [o.openedBy, o.taken?.taken ?? 0, o.stood?.medianSec ?? null]), [["price", 1, 6], ["book", 0, null]]);
  assert.ok(moved.priceFrom.recorded >= 1);
  assert.equal(moved.priceFrom.medianAgeSec, 1);
});

test("replay: orders left resting at the edges of the band: filled only by what the record shows, first in line or behind Kalshi's size, and what a slow engine is filled on", async () => {
  const level = Math.round(LAST * 0.99995 * 100) / 100;
  const ticker = `${EVENT}-T${level}`;
  const term = (result: 0 | 1): Map<string, StreamTerms> => new Map([[ticker, { event: EVENT, market: "sp500", tenor: "hourly", settleMs: SETTLE, kind: "above", lower: level, upper: null, result }]]);
  const t0 = SETTLE - 30 * MIN + 20_000;
  const band = bandAt(level, t0);
  const wide = { bidCents: 1, bidQty: 80, askCents: 99, askQty: 90 };
  const { bid, offer } = restPrices(band, wide) as { bid: number; offer: number };
  assert.ok(bid <= band.lo * 100 - 0.5 && bid > band.lo * 100 - 1.5 && offer >= band.hi * 100 + 0.5 && offer < band.hi * 100 + 1.5, "a whole cent, at least half a cent outside the band");
  assert.deepEqual(REST_DELAYS_MS, [0, 100, 1000]);
  // an order that would trade at once is a taking, not a resting order; far from the money there is none
  assert.deepEqual(restPrices(band, { ...wide, askCents: bid }), { bid: null, offer });
  assert.deepEqual(restPrices(band, { ...wide, bidCents: offer }), { bid, offer: null });
  assert.deepEqual(restPrices({ p: 0.04, lo: 0.03, hi: 0.05 }, wide), { bid: null, offer: null });

  // Kalshi's book is wider than the band: both orders improve its best price and are first in line
  const first = await replayStream(
    [
      ["b", t0, ticker, bid - 3, 80, offer + 3, 90],
      ["t", t0 + 500, ticker, bid - 3, 30, "no"], // a taker sells 30 at Kalshi's bid, under ours: ours is hit first
      ["t", t0 + 2000, ticker, offer + 3, 250, "yes"], // a taker buys 250 at Kalshi's offer, over ours: ours is lifted first, 100 at the most
      ["t", t0 + 3000, ticker, offer + 3, 50, "yes"], // the offer was filled in full: it is not there again at the same price
      ["o", t0 + 4000],
    ],
    term(1),
    INPUTS,
  );
  const [fast, tenth, slow] = first.resting;
  assert.deepEqual([fast.delayMs, fast.placed, fast.filled, fast.contracts, fast.improvedShare, fast.throughShare, fast.waitMedianSec], [0, 2, 2, 130, 1, 1, 0.5]);
  // held to settlement with no fee: the bid paid `bid` for a dollar, the offer sold a dollar for `offer`
  assert.deepEqual(fast.all, { taken: 2, ladders: 1, won: 0.5, centsEach: (100 - bid + offer - 100) / 2, centsSe: null, days: 1, centsSeByDay: null, dollarsAtClip: Math.round(((100 - bid) * 30 + (offer - 100) * 100) / 100), dollarsSe: null, hedged: null });
  assert.deepEqual([fast.buy?.taken, fast.buy?.centsEach, fast.sell?.taken, fast.sell?.centsEach, fast.byKind.map((k) => k.name)], [1, 100 - bid, 1, offer - 100, ["S&P 500, hourly"]]);
  // a tenth of a second to place: there by the first trade. A second: not there until after it
  assert.deepEqual([tenth.placed, tenth.filled, tenth.contracts, tenth.waitMedianSec], [2, 2, 130, 0.4]);
  assert.deepEqual([slow.placed, slow.filled, slow.contracts, slow.buy, slow.sell?.taken], [2, 1, 100, null, 1]);

  // joining Kalshi's best bid: its 80 contracts are ahead, and nobody ahead is assumed to cancel
  const joined = await replayStream(
    [
      ["b", t0, ticker, bid, 80, offer + 3, 90],
      ["t", t0 + 500, ticker, bid, 50, "no"], // 50 of the 80 ahead
      ["b", t0 + 600, ticker, bid, 10, offer + 3, 90], // the size shown falls to 10: not taken as 20 cancelling
      ["t", t0 + 700, ticker, bid, 50, "no"], // the other 30 ahead, then 20 of ours
      ["o", t0 + 4000],
    ],
    term(0),
    INPUTS,
  );
  assert.deepEqual(restPrices(bandAt(level, t0 + 600), wide), { bid, offer }, "the band has not moved a cent in the test");
  assert.deepEqual([joined.resting[0].placed, joined.resting[0].filled, joined.resting[0].contracts, joined.resting[0].improvedShare, joined.resting[0].throughShare, joined.resting[0].buy?.centsEach], [2, 1, 20, 0, 0, -bid]);

  // Kalshi's bid falls away and the trade that emptied the level is written just after: still the contracts ahead, not ours
  const emptied = (afterMs: number) =>
    replayStream(
      [
        ["b", t0, ticker, bid, 80, offer + 3, 90],
        ["b", t0 + 500, ticker, bid - 2, 40, offer + 3, 90],
        ["t", t0 + 500 + afterMs, ticker, bid, 80, "no"],
        ["t", t0 + 500 + afterMs + 10, ticker, bid, 10, "no"],
        ["o", t0 + 4000],
      ],
      term(0),
      INPUTS,
    );
  assert.equal((await emptied(200)).resting[0].contracts, 10, "the 80 were the ones ahead; the next 10 are ours");
  assert.equal((await emptied(REST_QUEUE_GRACE_MS + 1)).resting[0].contracts, 90, "long after the level emptied nothing is ahead");

  // under Kalshi's best bid the queue is not on the record: only a trade past the order fills it
  const under = await replayStream(
    [
      ["b", t0, ticker, bid + 1, 80, offer + 3, 90],
      ["t", t0 + 500, ticker, bid + 1, 500, "no"],
      ["t", t0 + 600, ticker, bid, 500, "no"],
      ["t", t0 + 700, ticker, bid - 1, 7, "no"],
      ["o", t0 + 4000],
    ],
    term(0),
    INPUTS,
  );
  assert.deepEqual([under.resting[0].contracts, under.resting[0].throughShare], [7, 1]);

  // Kalshi's offer arrives at our bid: whoever put it there trades with us first, up to its size
  const crossed = await replayStream(
    [
      ["b", t0, ticker, bid - 3, 80, offer + 3, 90],
      ["b", t0 + 500, ticker, bid - 3, 80, bid - 1, 40],
      ["b", t0 + 900, ticker, bid - 3, 80, bid - 1, 60], // the same offer with another size is not a second arrival
      ["o", t0 + 4000],
    ],
    term(0),
    INPUTS,
  );
  assert.deepEqual([crossed.resting[0].contracts, crossed.resting[0].throughShare, crossed.resting[0].all?.centsEach], [40, 1, -bid]);

  // the index falls and the band with it. An engine that moves at once has pulled its bid; one a second behind is hit on it
  const drop = (INDEX.last(t0) as { price: number }).price * 0.999;
  const late = await replayStream(
    [
      ["b", t0, ticker, bid - 3, 80, offer + 3, 90],
      ["p", t0 + 3000, "sp500", drop, t0 + 2990],
      ["t", t0 + 3500, ticker, bid - 3, 25, "no"],
      ["h", t0 + 9000, "the stream went quiet"],
    ],
    term(0),
    INPUTS,
  );
  assert.deepEqual(late.resting.map((r) => [r.delayMs, r.buy?.taken ?? 0, r.contracts]), [[0, 0, 0], [100, 0, 0], [1000, 1, 25]]);
  assert.equal(late.resting[2].buy?.centsEach, -bid);
});

test("replay: Kalshi's own book near the money, measured with no index price: spread, size, how often its prices change and how long a quote lives", async () => {
  const ticker = `${EVENT}-T7000`;
  const terms = new Map<string, StreamTerms>([[ticker, { event: EVENT, market: "sp500", tenor: "hourly", settleMs: SETTLE, kind: "above", lower: 7000, upper: null, result: 1 }]]);
  const at = (minLeft: number): number => SETTLE - minLeft * MIN;
  const r = await replayStream(
    [
      ["b", at(70), ticker, 48, 100, 52, 200], // before the final hour: counted from the hour on
      ["b", at(40), ticker, 48, 100, 52, 50], // the size at the offer alone changes: not a change of price
      ["b", at(30), ticker, 49, 300, 51, 400], // both prices move: the first pair stood from 70 minutes out
      ["b", at(20), ticker, 5, 10, 7, 10], // far from the money now
      ["b", at(10), ticker, 5, 10, 0, 0], // one-sided
      ["o", at(5)],
    ],
    terms,
    { bars: new Map(), feeOf: () => THETA },
  );
  assert.equal(r.windows, 0, "with no index price nothing is priced");
  // seen from 60 to 5 minutes left; near the money from 60 to 20
  assert.deepEqual(r.book, [{ name: "S&P 500, hourly", contracts: 1, hours: 0.92, nearShare: 0.7273, spreadMedianCents: 4, spreadMeanCents: 3.5, bidSizeMedian: 100, offerSizeMedian: 200, priceChangesAMinute: 0.05, quoteLifeMedianSec: 600 }]);

  // across a hole the book is not known: nothing is counted until it is seen again
  const holed = await replayStream(
    [
      ["b", at(50), ticker, 48, 100, 52, 200],
      ["h", at(40), "the stream went quiet"],
      ["b", at(20), ticker, 48, 100, 52, 200],
      ["o", at(10)],
    ],
    terms,
    { bars: new Map(), feeOf: () => THETA },
  );
  assert.deepEqual([holed.book[0].hours, holed.book[0].priceChangesAMinute], [0.17, 0]);
});

/** Kalshi's public listing and the price source, as far as the replay asks of them. */
function recordFetch(asked: string[], over: { markets?: Record<string, unknown[]>; trades?: Record<string, unknown[]>; down?: boolean } = {}): typeof fetch {
  return (async (input: string) => {
    const url = String(input);
    asked.push(url.replace(/^https?:\/\/[^/]+/, ""));
    if (url.includes("/v8/finance/chart/")) {
      const symbol = decodeURIComponent(/chart\/([^?]+)/.exec(url)?.[1] ?? "");
      const from = Number(/period1=(\d+)/.exec(url)?.[1]) * 1000;
      const to = Number(/period2=(\d+)/.exec(url)?.[1]) * 1000;
      const bars = symbol === "^GSPC" ? BARS : sessions(DAYS, "^NDX", 26_000);
      const keep = bars.t.map((t, i) => [t, bars.c[i]]).filter(([t]) => t >= from && t <= to);
      return new Response(JSON.stringify({ chart: { result: [{ timestamp: keep.map(([t]) => t / 1000), indicators: { quote: [{ close: keep.map(([, c]) => c) }] } }] } }), { status: 200 });
    }
    const series = /\/series\/([^/?]+)/.exec(url);
    if (series) return new Response(JSON.stringify({ series: { ticker: series[1], fee_type: "quadratic", fee_multiplier: 1 } }), { status: 200 });
    if (over.down) return new Response("no", { status: 503 });
    const trades = /\/markets\/trades\?ticker=([^&]+)/.exec(url);
    if (trades) return new Response(JSON.stringify({ trades: over.trades?.[decodeURIComponent(trades[1])] ?? [], cursor: "" }), { status: 200 });
    const list = /\/markets\?event_ticker=([^&]+)/.exec(url);
    if (list) return new Response(JSON.stringify({ markets: over.markets?.[decodeURIComponent(list[1])] ?? [], cursor: "" }), { status: 200 });
    throw new Error(`unexpected address ${url}`);
  }) as unknown as typeof fetch;
}

const LEVEL = Math.round(LAST * 0.99995 * 100) / 100;
const TICKER = `${EVENT}-T${LEVEL}`;
const T0 = SETTLE - 30 * MIN + 20_000;
const CHEAP = Math.round(bandAt(LEVEL, T0).lo * 100) - 6;
const LISTING = {
  markets: {
    [EVENT]: [
      { ticker: TICKER, strike_type: "greater", floor_strike: LEVEL, result: "yes", expiration_value: String(LAST), close_time: new Date(SETTLE).toISOString(), volume_fp: "500.00" },
      { ticker: `${EVENT}-B6900`, strike_type: "between", floor_strike: 6900, cap_strike: 6924.99, result: "no", expiration_value: String(LAST), close_time: new Date(SETTLE).toISOString(), volume_fp: "5.00" },
      { ticker: `${EVENT}-T1`, strike_type: "greater", floor_strike: 1, result: "", close_time: new Date(SETTLE).toISOString(), volume_fp: "900.00" },
    ],
  },
  trades: {
    [TICKER]: [
      { created_time: new Date(T0 + 500).toISOString(), yes_price_dollars: "0.9900", count_fp: "3.00", taker_side: "no" },
      { created_time: new Date(T0).toISOString(), yes_price_dollars: (CHEAP / 100).toFixed(4), count_fp: "40.00", taker_side: "yes" },
      { created_time: new Date(T0).toISOString(), yes_price_dollars: "0.5000", count_fp: "0.00", taker_side: "yes" },
    ],
  },
};

test("replay: a settled ladder is read off Kalshi's public record, and kept once read", async () => {
  const asked: string[] = [];
  const spec = { event: EVENT, market: "sp500" as const, tenor: "hourly" as const, settleMs: SETTLE };
  const e = await readTapeEvent(spec, { fetchImpl: recordFetch(asked, LISTING), pauseMs: 0 });
  assert.ok(e);
  assert.deepEqual([e.settleMs, e.value], [SETTLE, LAST]);
  // a contract with no result is not a row; a bracket runs to a cent under the next one's floor
  assert.deepEqual(e.rows.map((r) => [r.ticker, r.kind, r.lower, r.upper, r.result, r.volume]), [[TICKER, "above", LEVEL, null, 1, 500], [`${EVENT}-B6900`, "range", 6900, 6925, 0, 5]]);
  // oldest first, a trade of no contracts dropped; a contract that barely traded is not asked about
  assert.deepEqual(e.rows[0].trades, [[T0, CHEAP, 40, "yes"], [T0 + 500, 99, 3, "no"]]);
  assert.deepEqual(asked, [`/trade-api/v2/markets?event_ticker=${EVENT}&limit=1000`, `/trade-api/v2/markets/trades?ticker=${encodeURIComponent(TICKER)}&limit=1000&min_ts=${(SETTLE - 3_600_000) / 1000}&max_ts=${SETTLE / 1000}`]);
  assert.equal(await readTapeEvent({ ...spec, event: "KXINXU-26DEC08H1300" }, { fetchImpl: recordFetch([], LISTING), pauseMs: 0 }), null, "a ladder that is not there");
  await assert.rejects(readTapeEvent(spec, { fetchImpl: recordFetch([], { down: true }), pauseMs: 0 }), /Kalshi answered 503 for \/markets/);

  const dir = mkdtempSync(join(tmpdir(), "replay-cache-"));
  const cache = new TapeCache(dir);
  assert.equal(cache.get(EVENT, true), null);
  cache.put(e, true);
  assert.deepEqual(cache.get(EVENT, true), e);
  assert.equal(cache.get(EVENT, false), null, "the terms alone are kept apart from the tape");
  cache.prune(Date.now() + 44 * 86_400_000);
  assert.deepEqual(cache.get(EVENT, true), e, "kept while the stream of its day may still be waiting for ticks");
  cache.prune(Date.now() + 46 * 86_400_000);
  assert.equal(cache.get(EVENT, true), null, "removed after 45 days");
});

test("replay: built end to end over a day, with a recorded stream when one is on disk, and the second build asks Kalshi for nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "replay-build-"));
  const asked: string[] = [];
  const nowMs = et(8, 18);
  const first = await buildReplay({ nowMs, days: 1, dataDir: dir, pricesBase: "https://prices.test", fetchImpl: recordFetch(asked, LISTING), pauseMs: 0, streamOff: "No stream is recorded: no Kalshi key is set." });
  assert.deepEqual(first.days, ["2026-12-08"]);
  assert.deepEqual(first.tape.ladders, { asked: 40, settled: 1, used: 1, leftOut: [] });
  assert.deepEqual([first.tape.trades, first.tape.contracts, first.tape.taken.all?.taken, first.tape.taken.buy?.taken], [2, 43, 2, 1]);
  assert.deepEqual([first.stream, first.streamOff], [null, "No stream is recorded: no Kalshi key is set."]);
  assert.ok(first.paper.startsWith("Paper: no order was placed."));
  assert.equal(asked.filter((a) => a.includes("/markets?event_ticker=")).length, 40);
  // the settled ladder and the index's bars are kept: the price source lets a day go after a month
  assert.deepEqual(readdirSync(join(dir, "replay")).sort(), ["bars-nasdaq100.json.gz", "bars-sp500.json.gz", `tape-${EVENT}.json.gz`]);
  assert.deepEqual([first.ticks, first.streamOnTrades, /^No futures tick file is held for these days/.test(first.ticksOff ?? "")], [[], null, true]);

  // a stream recorded that day: its windows are replayed against the same settled ladder
  mkdirSync(dir, { recursive: true });
  const fair = Math.round(bandAt(LEVEL, T0).p * 100);
  const recorded: StreamLine[] = [["o", T0 - 1000], ["b", T0, TICKER, fair - 2, 80, CHEAP, 50], ["b", T0 + 2500, TICKER, fair - 2, 80, fair + 2, 90]];
  appendFileSync(join(dir, "stream-2026-12-08.jsonl"), `${recorded.map((l) => JSON.stringify(l)).join("\n")}\n{"torn`);
  const again: string[] = [];
  const second = await buildReplay({ nowMs, days: 1, dataDir: dir, pricesBase: "https://prices.test", fetchImpl: recordFetch(again, LISTING), pauseMs: 0 });
  assert.equal(again.filter((a) => a.includes(`event_ticker=${EVENT}`) || a.includes("/markets/trades")).length, 0, "the settled ladder is not read twice");
  assert.deepEqual(second.tape.taken, first.tape.taken);
  // the price source down on the second build: the bars kept from the first stand in
  const third = await buildReplay({ nowMs, days: 1, dataDir: dir, pricesBase: "https://prices.test", fetchImpl: (async (input: string) => (String(input).includes("/v8/finance/chart/") ? new Response("no", { status: 503 }) : recordFetch([], LISTING)(input))) as unknown as typeof fetch, pauseMs: 0 });
  assert.deepEqual(third.tape.taken, first.tape.taken);
  assert.ok(second.stream);
  assert.deepEqual([second.streamOff, second.stream.lines, second.stream.windows, second.stream.stood?.medianSec, second.stream.list[0].contracts, second.stream.taken.buy?.taken], [null, 3, 1, 2.5, 50, 1]);

  // a recorded day is replayed once and kept: the next build reads it back, and gets the same replay
  const keptFiles = ["stream-2026-12-08-file.json", "stream-2026-12-08-quotes-best.json.gz"];
  assert.deepEqual(readdirSync(join(dir, "replay")).filter((n) => n.startsWith("stream-")).sort(), keptFiles);
  assert.deepEqual([second.streamDays.map((d) => [d.day, d.lines, d.kept]), third.streamDays.map((d) => [d.day, d.lines, d.kept, d.tookMs])], [[["2026-12-08", 3, false]], [["2026-12-08", 3, true, 0]]]);
  assert.deepEqual(third.stream, second.stream);
  const build = (progress?: (words: string) => void) => buildReplay({ nowMs, days: 1, dataDir: dir, pricesBase: "https://prices.test", fetchImpl: recordFetch([], LISTING), pauseMs: 0, progress });
  const said: string[] = [];
  await build((words) => said.push(words));
  assert.ok(!said.some((w) => /^Replaying the recorded stream/.test(w)), said.join(" | "));
  // the day after, with the next session's bars read: nothing in this day is worked from them, so it is still read back
  const withNextDay = (async (input: string) => {
    const url = String(input);
    if (!url.includes("/v8/finance/chart/")) return recordFetch([], LISTING)(input);
    const from = Number(/period1=(\d+)/.exec(url)?.[1]) * 1000;
    const to = Number(/period2=(\d+)/.exec(url)?.[1]) * 1000;
    const bars = decodeURIComponent(/chart\/([^?]+)/.exec(url)?.[1] ?? "") === "^GSPC" ? sessions([...DAYS, 9]) : sessions([...DAYS, 9], "^NDX", 26_000);
    const keep = bars.t.map((t, i) => [t, bars.c[i]]).filter(([t]) => t >= from && t <= to);
    return new Response(JSON.stringify({ chart: { result: [{ timestamp: keep.map(([t]) => t / 1000), indicators: { quote: [{ close: keep.map(([, c]) => c) }] } }] } }), { status: 200 });
  }) as unknown as typeof fetch;
  const dayAfter = await buildReplay({ nowMs: et(9, 18), days: 2, dataDir: dir, pricesBase: "https://prices.test", fetchImpl: withNextDay, pauseMs: 0 });
  assert.deepEqual([dayAfter.days, dayAfter.streamDays.map((d) => [d.day, d.kept])], [["2026-12-08", "2026-12-09"], [["2026-12-08", true]]]);
  // the day's file compressed, as the service does once the day is over: the same lines, so the same day, and still kept
  const plainFile = join(dir, "stream-2026-12-08.jsonl");
  writeFileSync(`${plainFile}.gz`, gzipSync(readFileSync(plainFile)));
  renameSync(plainFile, join(dir, "was.txt"));
  assert.deepEqual((await build()).streamDays.map((d) => [d.lines, d.kept]), [[3, true]]);
  // one more line on the record: it is not the same day any more, and is replayed again
  writeFileSync(`${plainFile}.gz`, gzipSync(`${recorded.map((l) => JSON.stringify(l)).join("\n")}\n${JSON.stringify(["o", T0 + 5000])}\n`));
  const longer = await build((words) => said.push(words));
  assert.deepEqual([longer.streamDays.map((d) => [d.lines, d.kept]), longer.stream?.lines, longer.stream?.windows], [[[4, false]], 4, 1]);
  assert.ok(said.includes("Replaying the recorded stream: 2026-12-08, day 1 of 1."), said.join(" | "));
  // a different result for the ladder (Kalshi's own record changed under it): not the same day either
  const flipped = { ...LISTING, markets: { [EVENT]: LISTING.markets[EVENT].map((m) => (m.ticker === TICKER ? { ...m, result: "no" } : m)) } };
  const otherDir = mkdtempSync(join(tmpdir(), "replay-flip-"));
  writeFileSync(join(otherDir, "stream-2026-12-08.jsonl"), `${recorded.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const flip = (listing: typeof LISTING) => buildReplay({ nowMs, days: 1, dataDir: otherDir, pricesBase: "https://prices.test", fetchImpl: recordFetch([], listing), pauseMs: 0 });
  assert.deepEqual([(await flip(LISTING)).streamDays[0].kept, (await flip(LISTING)).streamDays[0].kept], [false, true]);
  for (const name of readdirSync(join(otherDir, "replay"))) if (/^(tape|terms)-/.test(name)) renameSync(join(otherDir, "replay", name), join(otherDir, `${name}.was`));
  const other = await flip(flipped);
  assert.deepEqual([other.streamDays[0].kept, other.stream?.list[0].paid], [false, 0]);
  // the page shows the books beside the orders, and says what they are
  const page = renderReplayHtml({ state: "ready", replay: second, ageSec: 0, refreshing: false });
  for (const want of ["Orders left resting", "Quoting both sides as one book", "Paper: no order was placed, and these are not earnings.", "only ever joining Kalshi&#39;s best price", "One futures position is held for each market against the whole book"]) assert.ok(page.includes(want), want);
  assert.ok(!/[\u2013\u2014]/.test(page) && !/guarantee|risk-free/i.test(page));
  // the operator's Record screen carries the same two sections, each folded under a line that says what it found
  const desk = renderDeskRecord({ state: "ready", replay: second, ageSec: 0, refreshing: false }, TAKEN_DEFAULT, { base: "/indexes" });
  const deskText = desk.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.deepEqual([second.stream.resting[0].filled, second.stream.quoting[1].filled], [0, 0]);
  for (const want of ["Orders left resting nothing filled", "Quoting both sides as one book nothing filled", "Paper: no order was placed, and these are not earnings.", "One futures position is held for each market against the whole book"]) assert.ok(deskText.includes(want), want);
  assert.equal((desk.match(/<h2>Quoting both sides as one book/g) ?? []).length, 0, "a fold's title stands in for the section's own heading");
  assert.ok(!/[\u2013\u2014]/.test(desk) && !/guarantee|risk-free/i.test(desk));
  assert.equal(bookWords({ days: 3, aDay: { mean: -12.5, se: 4 } } as QuoteBookLine), "Over 3 days the book lost $12.50 a day after the futures and their cost, give or take $4.00. Under 10 days that is a count, not a result.");
  assert.deepEqual([second.resting.length, second.quoting.length, second.stream.quoting.map((q) => [q.delayMs, q.improve])], [5, 6, [[0, true], [100, true], [1000, true], [100, false]]]);

  // Kalshi down: the replay says so and carries what it has
  const down = await buildReplay({ nowMs, days: 1, dataDir: mkdtempSync(join(tmpdir(), "replay-down-")), pricesBase: "https://prices.test", fetchImpl: recordFetch([], { down: true }), pauseMs: 0 });
  assert.equal(down.tape.trades, 0);
  assert.ok(down.notes.some((n) => /Kalshi's listing did not answer for 40 ladders \(Kalshi answered 503 for \/markets\)/.test(n)), down.notes.join(" | "));
});

test("replay: the page and the call: built off the first ask, kept, for the operator only, and no dashes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "replay-page-"));
  let now = et(8, 18);
  const log: string[] = [];
  const keeper = new ReplayKeeper({ dataDir: dir, days: 1, pricesBase: "https://prices.test", fetchImpl: recordFetch([], LISTING), pauseMs: 0, clock: () => now, log: (l) => log.push(l), streamOff: () => "No stream is recorded: no Kalshi key is set." });
  const reading = keeper.view();
  assert.equal(reading.state, "reading");
  assert.match(renderReplayHtml(reading), /being read/);
  await keeper.pending;
  const ready = keeper.view();
  assert.ok(ready.state === "ready" && !ready.refreshing);
  assert.match(log[0], /replay built over 1 days in \d+s: 2 trades on 1 ladders/);
  const html = renderReplayHtml(ready);
  for (const want of ["Final hour replay", "Paper: no order was placed.", "Kalshi's trade tape", "Bought: an offer under the band", "What an older price costs", "No stream is recorded: no Kalshi key is set.", "What these figures are not", "With the futures offset", "Waiting on the futures tick file.", "The trade trigger", TICKER]) assert.ok(html.includes(want), want);
  assert.ok(!/[\u2013\u2014]/.test(html), "no em or en dash on the page");
  assert.ok(!/guarantee|risk-free/i.test(html));
  // one ladder is a count, not a result, and the page says so
  assert.match(takeWords(ready.replay.tape.taken.all), /^2 prices taken on 1 ladder made \+\d+\.\d\d cents a contract\. Under 30 ladders that is a count, not a result\.$/);
  assert.equal(takeWords(null), "No price stood outside the band after the fee.");
  const line = { taken: 400, ladders: 30, won: 0.4, centsEach: 1.2, centsSe: 1.1, days: 1, centsSeByDay: null, dollarsAtClip: 300, dollarsSe: 280, hedged: null };
  assert.match(takeWords(line), /cannot be told from nothing/);
  assert.match(takeWords({ ...line, won: 0.6, centsEach: 4 }), /clear of nothing on these days, in favour of taking them/);
  // ladders of one day share its market: where the error over days is the wider, it is the one a result is held to
  assert.match(takeWords({ ...line, won: 0.6, centsEach: 4, days: 5, centsSeByDay: 2.6 }), /give or take 2\.60\. That cannot be told from nothing\.$/);
  assert.equal(hedgedWords(line), "");
  assert.match(hedgedWords({ ...line, hedged: { centsEach: -3, centsSe: 0.9, centsSeByDay: 1.2, dollarsAtClip: -700, dollarsSe: 200 } }), /^With the futures offset on they made -3\.00 cents a contract, give or take 1\.20\. That is clear of nothing on these days, against taking them\.$/);
  const fairLine = { trades: 900, ladders: 40, contracts: 9000, fairError: 0.19, tradedError: 0.18 };
  assert.match(fairWords({ ...fairLine, difference: { mean: 0.01, se: 0.003 } }), /the price traded was closer to the settlement than the fair price/);
  assert.match(fairWords({ ...fairLine, difference: { mean: -0.01, se: 0.003 } }), /the fair price was closer to the settlement than the price traded/);
  assert.match(fairWords({ ...fairLine, difference: { mean: 0.004, se: 0.003 } }), /cannot be told apart/);
  assert.match(fairWords({ ...fairLine, ladders: 12, difference: { mean: 0.02, se: 0.003 } }), /Under 30 ladders this is a count/);
  assert.equal(fairWords(null), "");
  // kept an hour, then read again while the old one still shows
  now += 30 * MIN;
  assert.equal((keeper.view() as { ageSec: number }).ageSec, 1800);
  now += 31 * MIN;
  const stale = keeper.view();
  assert.ok(stale.state === "ready" && stale.refreshing);
  await keeper.pending;

  // through the service: the operator gets the page and the call, a reader shown results gets neither
  const c = new MacroCollector({ dataDir: dir, replayDays: 1, fetchImpl: recordFetch([], LISTING), prices: { base: "https://prices.test" }, clock: () => now, log: () => undefined, replay: { pauseMs: 0 } });
  const ask = (path: string, operator: boolean): { handled: boolean; status: number; body: string } => {
    const got = { status: 0, body: "" };
    const res = { writeHead: (s: number) => void (got.status = s), end: (b?: string) => void (got.body = b ?? "") } as unknown as ServerResponse;
    const handled = c.handle({ method: "GET" } as IncomingMessage, res, path, new URL(`https://x.test${path}`), { operator });
    return { handled, ...got };
  };
  assert.deepEqual([ask("/replay", false).handled, ask("/api/replay", false).handled], [false, false]);
  const started = ask("/api/replay", true);
  assert.deepEqual([started.handled, started.status, JSON.parse(started.body).state], [true, 202, "reading"]);
  await c.replay.pending;
  const done = ask("/api/replay", true);
  const body = JSON.parse(done.body);
  assert.deepEqual([done.status, body.ok, body.days, body.tape.trades, body.streamOff], [200, true, ["2026-12-08"], 2, "No stream is recorded: no Kalshi key is set (KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM). A read-only key is enough."]);
  const page = ask("/replay", true);
  assert.deepEqual([page.status, page.body.includes("Final hour replay")], [200, true]);
});
