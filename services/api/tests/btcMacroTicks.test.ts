/**
 * A firm's futures ticks under the replay (src/btcCurve/macro/ticks.ts and replay.ts): the
 * file as it is read, what is kept and what is refused, a future brought to the index, the
 * trade tape and the recorded stream priced off the ticks, the trade trigger, and the calls
 * that take a file in and hand the recorded stream out, for the operator only.
 */

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { MacroCollector, STREAM_RETAIN_DAYS } from "../src/btcCurve/macro/collector";
import { etToUtcMs } from "../src/btcCurve/macro/contracts";
import { MinuteIndex, minuteMove, type MinuteBars } from "../src/btcCurve/macro/minutes";
import { clockUnits } from "../src/btcCurve/macro/model";
import { buildReplay, deltaOf, fairBand, keepTickFile, replayStream, replayTape, ticksDir, type StreamTerms, type TapeEvent } from "../src/btcCurve/macro/replay";
import { renderReplayHtml } from "../src/btcCurve/macro/replayHtml";
import type { StreamLine } from "../src/btcCurve/macro/stream";
import { ETF_PRINT_MAX, ETF_PRINT_OVER, GAP_TICKS, TICK_SOURCES, TickBook, TickStore, gapCheck, indexSeries, lastAt, marketOfSymbol, parseTickTime, parseTicks } from "../src/btcCurve/macro/ticks";
import { readTradierTicks } from "../src/btcCurve/macro/tradierTicks";

const MIN = 60_000;
const RATE = 5e-7;
const THETA = 0.07;
const et = (d: number, hh: number, mm = 0, ss = 0): number => etToUtcMs(2026, 12, d, hh, mm) + ss * 1000;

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
const SETTLE = et(8, 11);
const EVENT = "KXINXU-26DEC08H1100";
const LAST = (INDEX.last(SETTLE) as { price: number }).price;
const LEVEL = Math.round(LAST * 0.99995 * 100) / 100;
const TICKER = `${EVENT}-T${LEVEL}`;
/** the future stands 0.4% over the index all day */
const CARRY = 1.004;
const T0 = SETTLE - 29 * MIN + 20_000;
const BAR_PRICE = (INDEX.last(T0) as { price: number }).price;
/** the close of the minute under way at T0: the first price after it */
const NEXT = (INDEX.next(T0) as { price: number }).price;
/** the index a tenth of a percent lower: what the future says before the next bar does */
const DROPPED = BAR_PRICE * 0.999;

/** A day of the future's quotes: one at each close of an index bar on 8 December, and whatever is added. */
function tickFile(extra: string[] = [], opts: { times?: (ms: number) => string; scale?: number; shiftMin?: number; symbol?: string } = {}): string {
  const rows: Array<[number, string]> = [];
  const time = opts.times ?? ((ms: number) => String(ms));
  for (let i = 0; i < BARS.t.length; i += 1) {
    const close = BARS.t[i] + MIN;
    if (close < et(8, 9, 30) || close > et(8, 16)) continue;
    const mid = BARS.c[i] * CARRY * (opts.scale ?? 1);
    rows.push([close, `${time(close + (opts.shiftMin ?? 0) * MIN)},${opts.symbol ?? "ESZ6"},${(mid - 0.125).toFixed(6)},${(mid + 0.125).toFixed(6)},,,`]);
  }
  return ["ts_event,symbol,bid_px_00,ask_px_00,price,size,side", ...rows.map((r) => r[1]), ...extra].join("\n");
}
const quoteAt = (ms: number, index: number): string => `${ms},ESZ6,${(index * CARRY - 0.125).toFixed(6)},${(index * CARRY + 0.125).toFixed(6)},,,`;
const tradeAt = (ms: number, index: number, size = 3, side = "A"): string => `${ms},ESZ6,,,${(index * CARRY).toFixed(6)},${size},${side}`;

/** Kalshi's public listing and the price source, as far as the replay asks of them. */
function recordFetch(over: { down?: boolean } = {}): typeof fetch {
  return (async (input: string) => {
    const url = String(input);
    if (url.includes("/v8/finance/chart/")) {
      if (over.down) return new Response("no", { status: 503 });
      const symbol = decodeURIComponent(/chart\/([^?]+)/.exec(url)?.[1] ?? "");
      const from = Number(/period1=(\d+)/.exec(url)?.[1]) * 1000;
      const to = Number(/period2=(\d+)/.exec(url)?.[1]) * 1000;
      const bars = symbol === "^GSPC" ? BARS : sessions(DAYS, "^NDX", 26_000);
      const keep = bars.t.map((t, i) => [t, bars.c[i]]).filter(([t]) => t >= from && t <= to);
      return new Response(JSON.stringify({ chart: { result: [{ timestamp: keep.map(([t]) => t / 1000), indicators: { quote: [{ close: keep.map(([, c]) => c) }] } }] } }), { status: 200 });
    }
    const series = /\/series\/([^/?]+)/.exec(url);
    if (series) return new Response(JSON.stringify({ series: { ticker: series[1], fee_type: "quadratic", fee_multiplier: 1 } }), { status: 200 });
    const list = /\/markets\?event_ticker=([^&]+)/.exec(url);
    if (list && decodeURIComponent(list[1]) === EVENT) return new Response(JSON.stringify({ markets: [{ ticker: TICKER, strike_type: "greater", floor_strike: LEVEL, result: "yes", expiration_value: String(LAST), close_time: new Date(SETTLE).toISOString(), volume_fp: "500.00" }], cursor: "" }), { status: 200 });
    if (list) return new Response(JSON.stringify({ markets: [], cursor: "" }), { status: 200 });
    if (url.includes("/markets/trades")) return new Response(JSON.stringify({ trades: [{ created_time: new Date(T0 + 4000).toISOString(), yes_price_dollars: "0.5000", count_fp: "40.00", taker_side: "yes" }], cursor: "" }), { status: 200 });
    throw new Error(`unexpected address ${url}`);
  }) as unknown as typeof fetch;
}

test("ticks: which market a symbol is, and a time read by its form", () => {
  assert.deepEqual(marketOfSymbol("ESZ6"), { market: "sp500", source: "future" });
  for (const s of ["ESZ26", "ESH2027", "ES.c.0", "ES 12-26", "/ES", "MESZ6", "es"]) assert.deepEqual(marketOfSymbol(s), { market: "sp500", source: "future" }, s);
  for (const s of ["NQZ6", "MNQH7", "NQ.FUT"]) assert.deepEqual(marketOfSymbol(s), { market: "nasdaq100", source: "future" }, s);
  for (const s of ["SPX", "^GSPC", "$SPX", "I:SPX", "INX"]) assert.deepEqual(marketOfSymbol(s), { market: "sp500", source: "index" }, s);
  for (const s of ["NDX", "^NDX"]) assert.deepEqual(marketOfSymbol(s), { market: "nasdaq100", source: "index" }, s);
  // the fund that tracks each index is its own kind of price
  assert.deepEqual([marketOfSymbol("SPY"), marketOfSymbol("qqq")], [{ market: "sp500", source: "etf" }, { market: "nasdaq100", source: "etf" }]);
  // near names that are something else: not guessed at
  for (const s of ["ESTC", "SPYG", "IVV", "RTYZ6", "VIX", ""]) assert.equal(marketOfSymbol(s), null, s);

  const at = Date.UTC(2026, 11, 8, 15, 31, 20);
  assert.equal(parseTickTime(String(at / 1000)), at);
  assert.equal(parseTickTime(String(at)), at);
  // finer than a millisecond is kept as a fraction: two ticks a microsecond apart stay in order
  assert.equal(parseTickTime(`${at}250`), at + 0.25);
  assert.equal(parseTickTime(`${at}250999`), at + 0.25, "nanoseconds are cut to the microsecond");
  assert.equal(parseTickTime("2026-12-08T15:31:20.000250Z"), at + 0.25);
  assert.equal(parseTickTime("2026-12-08 10:31:20.5-05:00"), at + 500);
  assert.equal(parseTickTime("2026-12-08 10:31:20-0500"), at);
  // a written time with no zone is not guessed: the sender says which it is
  assert.equal(parseTickTime("2026-12-08 10:31:20"), null);
  assert.equal(parseTickTime("2026-12-08 10:31:20", "newyork"), at);
  assert.equal(parseTickTime("2026-12-08 15:31:20", "utc"), at);
  assert.equal(parseTickTime("10:31:20"), null);
});

test("ticks: a file read: quotes and trades, what repeats dropped, the front month kept, and what cannot be read said", () => {
  const t = et(8, 10);
  const read = parseTicks(
    [
      "ts_recv,ts_event,action,side,price,size,bid_px_00,ask_px_00,symbol",
      `${t + 5},${t},A,B,,,7000.25,7000.50,ESZ6`,
      `${t + 6},${t + 1},A,B,,,7000.25,7000.50,ESZ6`, // the size alone changed: nothing new about the price
      `${t + 7},${t + 2},T,A,7000.25,4,7000.25,7000.50,ESZ6`, // a trade, sold into the bid
      `${t + 8},${t + 3},T,B,7000.50,2,7000.25,7000.50,ESZ6`,
      `${t + 9},${t + 4},A,A,,,7000.50,7000.75,ESZ6`,
      `${t + 9},${t + 4},A,A,,,7031.00,7031.25,ESH7`, // the next month: fewer rows, left out
      `${t + 9},${t + 4},A,A,,,26000.00,26000.50,NQZ6`,
      `${t + 9},${et(8, 8, 59)},A,A,,,6990.00,6990.25,ESZ6`, // before 9 AM New York: never looked at
      `${t + 9},${t + 5},A,A,,,7001.00,7000.00,ESZ6`, // crossed
      `${t + 9},${t + 5},A,A,,,450.00,450.01,IWM`,
      `${t + 9},yesterday,A,A,,,7000.00,7000.25,ESZ6`,
      "",
    ].join("\r\n"),
  );
  assert.equal(read.problem, null);
  assert.deepEqual([read.rows, read.quotes, read.trades, read.unchanged, read.outside, read.skipped], [11, 4, 2, 1, 1, 3]);
  assert.deepEqual(read.reasons.map((r) => r.slice(0, 34)), ["a quote's offer is under its bid", "a symbol is not the index, its fut", "a time could not be read (yesterda"]);
  assert.deepEqual(read.days.map((d) => [d.day, d.market, d.source, d.symbol, d.qt.length, d.tt.length]), [["2026-12-08", "nasdaq100", "future", "NQZ6", 1, 0], ["2026-12-08", "sp500", "future", "ESZ6", 2, 2]]);
  const es = read.days[1];
  // the exchange's own time is the one kept, not the time it was received
  assert.deepEqual([[...es.qt], [...es.bid], [...es.ask]], [[t, t + 4], [7000.25, 7000.5], [7000.5, 7000.75]]);
  assert.deepEqual([[...es.tt], [...es.price], [...es.size], [...es.side]], [[t + 2, t + 3], [7000.25, 7000.5], [4, 2], [-1, 1]]);

  // one JSON object a line, times written with their zone, prices in billionths, rows out of order
  const json = parseTicks([`{"time":"2026-12-08T15:00:01Z","symbol":"NQZ6","bid":26000250000000,"ask":26000500000000}`, `{"time":"2026-12-08T15:00:00Z","symbol":"NQZ6","price":26000250000000,"size":1}`, `{"time":"2026-12-08T15:00:00.5Z","symbol":"NQZ6","bid":26000000000000,"ask":26000250000000}`, "not json"].join("\n"));
  assert.deepEqual([json.quotes, json.trades, json.skipped, json.reasons], [2, 1, 1, ["a line is not JSON"]]);
  assert.deepEqual([[...json.days[0].qt], [...json.days[0].bid], [...json.days[0].price], [...json.days[0].side]], [[et(8, 10, 0, 0) + 500, et(8, 10, 0, 1)], [26000, 26000.25], [26000.25], [0]]);

  // a file with no symbol column says what it holds, or is refused; so is one with no zone
  const bare = `time,bid,ask\n${t},7000.25,7000.50\n`;
  assert.match(parseTicks(bare).problem ?? "", /no symbol column: say what it holds with market=sp500\|nasdaq100 and source=future\|etf\|index/);
  assert.deepEqual(parseTicks(bare, { market: "sp500", source: "index" }).days.map((d) => [d.market, d.source, d.symbol, d.qt.length]), [["sp500", "index", "", 1]]);
  assert.match(parseTicks("when,bid,ask\n1,2,3\n").problem ?? "", /the first line must name the columns/);
  assert.match(parseTicks("time,symbol,size\n1,ESZ6,3\n").problem ?? "", /no price column was found/);
  assert.equal(parseTicks("").problem, "the file is empty");
  const noZone = `time,symbol,bid,ask\n2026-12-08 10:00:00,ESZ6,7000.25,7000.50\n`;
  assert.match(parseTicks(noZone).problem ?? "", /for times with no zone say assume=utc or assume=newyork/);
  assert.deepEqual([...parseTicks(noZone, { assume: "newyork" }).days[0].qt], [t]);
  // New York times read as UTC land outside the session: said, not kept
  assert.match(parseTicks(`time,symbol,bid,ask\n2026-12-08 03:00:00,ESZ6,7000.25,7000.50\n`, { assume: "utc" }).problem ?? "", /every row is outside 9:00 AM to 4:15 PM New York: check the zone of the times/);
});

test("ticks: kept a day a file, read back as they were, and let go after 45 days", () => {
  const dir = mkdtempSync(join(tmpdir(), "ticks-store-"));
  const store = new TickStore(dir);
  assert.deepEqual([store.list(), store.load("2026-12-08", "sp500"), store.has("2026-12-08")], [[], null, false]);
  const t = et(8, 10);
  const day = parseTicks(tickFile([tradeAt(t + 1500.25, 7001, 3, "B"), tradeAt(t + 2500, 7002, 0, "")])).days[0];
  store.put(day);
  const back = store.load("2026-12-08", "sp500");
  assert.ok(back);
  assert.deepEqual([back.symbol, back.qt.length, [...back.tt], [...back.size], [...back.side]], ["ESZ6", 390, [t + 1500.25, t + 2500], [3, 0], [1, 0]]);
  assert.deepEqual([[...back.qt], [...back.bid], [...back.ask], [...back.price]], [[...day.qt], [...day.bid], [...day.ask], [...day.price]]);
  assert.deepEqual(store.list().map((f) => [f.day, f.market, f.source, f.symbol, f.quotes, f.trades, f.from, f.to, f.bytes > 0]), [["2026-12-08", "sp500", "future", "ESZ6", 390, 2, new Date(et(8, 9, 31)).toISOString(), new Date(et(8, 16)).toISOString(), true]]);
  assert.equal(store.has("2026-12-08"), true);
  // the index's own ticks are kept apart, and the future's are the ones used when both are there
  store.put({ ...parseTicks(`time,bid,ask\n${t},7000,7000\n`, { market: "sp500", source: "index" }).days[0] });
  assert.equal(store.load("2026-12-08", "sp500")?.source, "future");
  // each with a few lines beside it saying what it holds, so a list opens no ticks
  assert.deepEqual(readdirSync(dir).sort(), ["ticks-sp500-future-2026-12-08.bin.gz", "ticks-sp500-future-2026-12-08.json", "ticks-sp500-index-2026-12-08.bin.gz", "ticks-sp500-index-2026-12-08.json"]);
  assert.equal(store.count(), 2);
  appendFileSync(join(dir, "ticks-sp500-future-2026-12-07.bin.gz"), "torn");
  assert.equal(store.load("2026-12-07", "sp500"), null, "a file that cannot be read is no file");
  store.prune(Date.parse("2027-01-22T00:00:00Z"));
  assert.equal(store.list().length, 2);
  store.prune(Date.parse("2027-01-23T00:00:01Z"));
  assert.deepEqual(readdirSync(dir), []);
});

test("ticks: a future brought to the index by the gap at each bar's close, and a file checked against the index's own minutes", () => {
  const early = et(8, 9, 30, 30);
  const day = parseTicks(tickFile([quoteAt(early, 7000), quoteAt(T0 - 2000.5, DROPPED), tradeAt(T0 - 1000, DROPPED)])).days[0];
  const quotes = indexSeries(day, "quotes", INDEX);
  assert.ok(quotes);
  // the tick before the first bar closed has no gap to take off, and is left out
  assert.deepEqual([quotes.t.length, quotes.t[0], quotes.source, quotes.symbol], [391, et(8, 9, 31), "future", "ESZ6"]);
  const at = lastAt(quotes.t, T0);
  assert.equal(quotes.t[at], T0 - 2000.5);
  assert.ok(Math.abs(quotes.p[at] - DROPPED) < 1e-4, "the carry is taken off: what is left is the index the future implies");
  assert.ok(Math.abs(quotes.p[lastAt(quotes.t, et(8, 12))] - (INDEX.last(et(8, 12)) as { price: number }).price) < 1e-4);
  const trades = indexSeries(day, "trades", INDEX);
  assert.ok(trades);
  assert.deepEqual([trades.t.length, trades.t[0]], [1, T0 - 1000]);
  assert.ok(Math.abs(trades.p[0] - DROPPED) < 1e-4);
  assert.deepEqual([lastAt(quotes.t, et(8, 9)), indexSeries({ ...day, tt: new Float64Array(0) }, "trades", INDEX), indexSeries(day, "quotes", undefined)], [-1, null, null]);
  // the index's own ticks are used as they are
  const own = indexSeries(parseTicks(`time,bid,ask\n${early},7000,7001\n`, { market: "sp500", source: "index" }).days[0], "quotes", undefined);
  assert.deepEqual([own?.t.length, own?.p[0]], [1, 7000.5]);

  const check = gapCheck(day, INDEX);
  assert.deepEqual([check.bars, check.medianPct], [390, 0.4]);
  assert.ok((check.moveMatch ?? 0) > 0.99, `the two move together: ${check.moveMatch}`);
  // the same prices on a clock 61 minutes out, and prices in another unit
  const late = gapCheck(parseTicks(tickFile([], { shiftMin: 61 })).days[0], INDEX);
  assert.ok((late.moveMatch ?? 1) < 0, `the minutes do not match: ${late.moveMatch}`);
  assert.ok(Math.abs((gapCheck(parseTicks(tickFile([], { scale: 10 })).days[0], INDEX).medianPct ?? 0) - 904) < 0.1);
  assert.deepEqual(gapCheck(day, undefined), { bars: 0, medianPct: null, moveMatch: null });
});

test("ticks: the index's own ticks beside a future or a fund: the gap is measured against them, a fund's stray print is left out, and the index's tick is the price of choice", () => {
  const from = et(8, 10);
  // the index prints once a second for five minutes, a tenth of a point up each second
  const index = (i: number): number => 7000 + i * 0.1;
  const seconds = Array.from({ length: 300 }, (_, i) => i);
  const own = parseTicks(["timestamp,symbol,price,size", ...seconds.map((i) => `${from + i * 1000 + 30},SPX,${index(i).toFixed(2)},0`)].join("\n")).days[0];
  assert.deepEqual([own.source, own.tt.length, own.qt.length], ["index", 300, 0]);
  // the fund trades four times a second at a tenth of the index, less a little that the minute bars know nothing of
  const share = (i: number): number => index(i) * 0.1 * 0.9995;
  const rows: string[] = [];
  for (const i of seconds) for (let k = 0; k < 4; k += 1) rows.push(`${from + i * 1000 + k * 250},SPY,${share(i).toFixed(4)},100`);
  // one print far from the price of its moment, as a late report is
  const strayAt = from + 200_000 + 100;
  rows.splice(rows.findIndex((r) => r.startsWith(String(from + 200_000 + 250))), 0, `${strayAt},SPY,${(share(200) * (1 + 3 * ETF_PRINT_MAX)).toFixed(4)},5`);
  const fund = parseTicks(["timestamp,symbol,price,size", ...rows].join("\n")).days[0];
  assert.deepEqual([fund.source, fund.symbol, fund.tt.length], ["etf", "SPY", 1201]);

  const s = indexSeries(fund, "trades", INDEX, own);
  assert.ok(s);
  assert.equal(s.source, "etf");
  // the first gap is known at the index's first tick: the fund's one print before it is left out, and so is the stray one
  assert.deepEqual([s.t[0], s.t.length, lastAt(s.t, strayAt) >= 0 && s.t[lastAt(s.t, strayAt)] === strayAt], [from + 250, 1199, false]);
  assert.ok(ETF_PRINT_OVER === 9 && GAP_TICKS === 60);
  // brought to the index by the gap to the index's own ticks: within a hundredth of a point of it
  for (const i of [5, 120, 200, 299]) {
    const at = lastAt(s.t, from + i * 1000 + 800);
    assert.ok(Math.abs(s.p[at] - index(i)) < 0.011, `second ${i}: ${s.p[at]} against ${index(i)}`);
  }
  // known to half a cent of the fund at the least
  assert.ok(Math.abs(s.u[10] - 0.005 / share(2)) < 1e-9);
  // without the index's ticks the gap comes from the minute bars, which stand somewhere else on this made-up day
  const byBars = indexSeries(fund, "trades", INDEX);
  assert.ok(byBars && Math.abs(byBars.p[byBars.p.length - 1] - index(299)) > 1);
  // the index's own ticks do not help measure themselves, nor another day's or market's fund
  assert.deepEqual([indexSeries(own, "trades", INDEX, own)?.p[0], indexSeries(fund, "trades", undefined, { ...own, market: "nasdaq100" })], [7000, null]);

  // kept side by side: a future first, then the index's own ticks, then the fund's; or the one kind asked for
  const dir = mkdtempSync(join(tmpdir(), "ticks-kinds-"));
  const store = new TickStore(dir);
  store.put(fund);
  assert.deepEqual([TICK_SOURCES, store.load("2026-12-08", "sp500")?.source, store.has("2026-12-08")], [["future", "index", "etf"], "etf", true]);
  store.put(own);
  assert.deepEqual([store.load("2026-12-08", "sp500")?.source, store.load("2026-12-08", "sp500", "etf")?.source, store.load("2026-12-08", "sp500", "future")], ["index", "etf", null]);
  assert.deepEqual(store.list().map((f) => [f.source, f.symbol, f.trades]), [["etf", "SPY", 1201], ["index", "SPX", 300]]);
  const bars = new Map([["sp500", INDEX]]);
  assert.equal(new TickBook(store, bars).series("sp500", "2026-12-08", "trades")?.source, "index");
  // asked for the fund, the book prices off it and measures its gap against the index ticks held beside it
  const asked = new TickBook(store, bars, "etf").series("sp500", "2026-12-08", "trades");
  assert.deepEqual([asked?.source, asked?.t.length], ["etf", 1199]);
  assert.equal(new TickBook(store, bars, "future").series("sp500", "2026-12-08", "trades"), null);
});

test("ticks: a day read from Tradier: the session in pieces, one request at a time, a tick on the line counted once, a refusal said", async () => {
  const asked: string[] = [];
  const day = "2026-12-08";
  const at = (hh: number, mm: number, ms = 0): number => et(8, hh, mm) + ms;
  let busy = 1;
  const fetchImpl = (async (input: string, init?: { headers?: Record<string, string> }) => {
    const url = new URL(String(input));
    asked.push(`${url.pathname}?${url.searchParams.get("symbol")}&${url.searchParams.get("interval")}&${url.searchParams.get("start")}&${url.searchParams.get("end")}`);
    assert.equal(init?.headers?.authorization, "Bearer made-up-token");
    if (url.searchParams.get("symbol") === "NDX") return new Response("Invalid parameter, start: must be on or after 2026-12-09 00:00:00.", { status: 400 });
    // a busy server is asked again
    if (busy > 0) {
      busy -= 1;
      return new Response("slow down", { status: 429 });
    }
    const start = url.searchParams.get("start") as string;
    // one tick a request comes back as an object, not a list; an empty stretch as no series at all
    if (start.endsWith("09:30")) return new Response(JSON.stringify({ series: { data: { time: "x", timestamp: at(9, 30, 139), price: 7000.5, volume: 0 } } }), { status: 200 });
    if (start.endsWith("10:30")) return new Response(JSON.stringify({ series: { data: [{ timestamp: at(10, 30, 5), price: 7001.25, volume: 0 }, { timestamp: at(11, 30), price: 7002, volume: 0 }] } }), { status: 200 });
    if (start.endsWith("11:30")) return new Response(JSON.stringify({ series: { data: [{ timestamp: at(11, 30), price: 7002, volume: 0 }, { timestamp: at(11, 30, 999), price: 0, volume: 0 }] } }), { status: 200 });
    return new Response(JSON.stringify({ series: null }), { status: 200 });
  }) as unknown as typeof fetch;
  const read = await readTradierTicks("SPX", day, { token: "made-up-token", base: "https://tradier.test/v1/", fetchImpl, pauseMs: 0, retryMs: 0 });
  // 9:30 AM to 4:15 PM New York, an hour a request for an index, and the first one asked twice
  assert.deepEqual([read.rows, read.requests, asked.length, asked[0], asked[asked.length - 1]], [3, 8, 8, "/v1/markets/timesales?SPX&tick&2026-12-08 09:30&2026-12-08 10:30", "/v1/markets/timesales?SPX&tick&2026-12-08 15:30&2026-12-08 16:15"]);
  assert.equal(read.csv, `timestamp,symbol,price,size\n${at(9, 30, 139)},SPX,7000.5,0\n${at(10, 30, 5)},SPX,7001.25,0\n${at(11, 30)},SPX,7002,0\n`);
  // what it hands over is what the tick reader takes
  assert.deepEqual(parseTicks(read.csv).days.map((d) => [d.day, d.market, d.source, d.tt.length]), [[day, "sp500", "index", 3]]);
  // a fund is asked for a quarter of an hour at a time
  asked.length = 0;
  await readTradierTicks("SPY", day, { token: "made-up-token", base: "https://tradier.test/v1", fetchImpl, pauseMs: 0 });
  assert.deepEqual([asked.length, asked[1]], [27, "/v1/markets/timesales?SPY&tick&2026-12-08 09:45&2026-12-08 10:00"]);
  // a day still trading is read as far as it has got: a stretch that has not begun is not asked for
  asked.length = 0;
  const part = await readTradierTicks("SPX", day, { token: "made-up-token", base: "https://tradier.test/v1", fetchImpl, pauseMs: 0, nowMs: at(11, 0) });
  assert.deepEqual([part.rows, asked.length, asked[1]], [2, 2, "/v1/markets/timesales?SPX&tick&2026-12-08 10:30&2026-12-08 11:30"]);
  // a day Tradier no longer keeps is refused in its own words, and the token is not in them
  await assert.rejects(readTradierTicks("NDX", day, { token: "made-up-token", base: "https://tradier.test/v1", fetchImpl, pauseMs: 0 }), (err: Error) => /Tradier answered 400 for NDX 2026-12-08 09:30: Invalid parameter, start: must be on or after/.test(err.message) && !err.message.includes("made-up-token"));
  await assert.rejects(readTradierTicks("SPX", "8 Dec", { token: "t", fetchImpl }), /YYYY-MM-DD/);
});

/** A tick book over one stored day, as the replay is handed it. */
function bookOf(extra: string[]): { book: TickBook; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "ticks-replay-"));
  const store = new TickStore(dir);
  for (const d of parseTicks(tickFile(extra)).days) store.put(d);
  return { book: new TickBook(store, new Map([["sp500", INDEX]])), dir };
}

const TERMS = new Map<string, StreamTerms>([[TICKER, { event: EVENT, market: "sp500", tenor: "hourly", settleMs: SETTLE, kind: "above", lower: LEVEL, upper: null, result: 1, value: LAST }]]);
const ROW = { kind: "above" as const, lower: LEVEL, upper: null };
const rateAt = (ms: number) => {
  const rate = INDEX.rate(Math.floor(ms / MIN) * MIN);
  assert.ok(rate);
  return rate;
};
/** The band the replay should hold the contract against at `ms`, off an index price `price` known since `sinceMs`. */
const bandOff = (price: number, sinceMs: number, ms: number) => fairBand(ROW, price, minuteMove(rateAt(ms), ms, SETTLE, "sp500"), minuteMove(rateAt(ms), sinceMs, ms, "sp500"));

test("ticks under the trade tape: the fair price is worked off the newest tick, and the result says how often", async () => {
  // the future says the index fell two seconds before a trade the minute bar still prices at the old level
  const { book } = bookOf([quoteAt(T0 - 2000, DROPPED)]);
  const stale = bandOff(BAR_PRICE, Math.floor(T0 / MIN) * MIN, T0);
  const live = bandOff(DROPPED, T0 - 2000, T0);
  assert.ok(live.p < stale.p - 0.2, `the drop moves the fair price: ${stale.p} to ${live.p}`);
  const price = Math.round(stale.p * 100);
  const events: TapeEvent[] = [{ event: EVENT, market: "sp500", tenor: "hourly", settleMs: SETTLE, value: LAST, rows: [{ ticker: TICKER, kind: "above", lower: LEVEL, upper: null, result: 1, volume: 500, trades: [[T0, price, 40, "no"]] }] }];
  const inputs = { bars: new Map([["sp500" as const, INDEX]]), feeOf: () => THETA };

  // on the minute bar the trade is at the fair price and nothing is taken
  const onBars = await replayTape(events, inputs);
  assert.deepEqual([onBars.priceFrom, onBars.taken.all], [{ ticks: 0, minuteBar: 1 }, null]);
  // on the tick the same bid is well over the band: sold
  const onTicks = await replayTape(events, { ...inputs, ticks: book });
  assert.deepEqual(onTicks.priceFrom, { ticks: 1, minuteBar: 0 });
  assert.deepEqual(onTicks.list.map((x) => [x.side, x.priceCents, x.fairCents, x.priceAgeSec]), [["sell", price, Math.round(live.p * 10_000) / 100, 2]]);
  // what an older price costs now starts with the tick, on the trades that had one
  assert.deepEqual(onTicks.priceAge.map((a) => [a.price, a.olderBySec, a.byKind[0]?.trades]), [["tick", 0, 1], ["bar", 0, 1], ["bar", 60, 1], ["bar", 180, 1], ["bar", 600, 1]]);
  assert.ok(onTicks.priceAge[0].byKind[0].fairError !== onTicks.priceAge[1].byKind[0].fairError);
  // the offset is sized on the tick the trade was judged on and put on at the next one (the quote at the close of
  // the minute), half the future's spread paid: never at the price that made the bid look dear
  const sd = minuteMove(rateAt(T0), T0, SETTLE, "sp500");
  const cents = onTicks.list[0].cents;
  const delta = deltaOf(ROW, DROPPED, sd);
  const withOffset = cents + 100 * delta * (LAST - NEXT) - (100 * Math.abs(delta) * 0.125) / CARRY;
  assert.ok(Math.abs((onTicks.list[0].hedgedCents ?? 0) - withOffset) < 0.02, `${onTicks.list[0].hedgedCents} against ${withOffset}`);
  assert.ok(Math.abs(withOffset - (cents + 100 * delta * (LAST - DROPPED))) > 1, "booked at the price judged on it would have read better than it was");

  // a tick more than a minute old is not live: the bar is used, and counted as the bar
  const { book: old } = bookOf([]);
  const idle = await replayTape([{ ...events[0], rows: [{ ...events[0].rows[0], trades: [[T0 + 30_000, price, 40, "no"]] }] }], { ...inputs, ticks: { series: (m, d, t) => ((s) => (s ? { ...s, t: s.t.filter((x) => x < T0 - 60_000), p: s.p.slice(0, s.t.filter((x) => x < T0 - 60_000).length) } : null))(old.series(m, d, t)) } });
  assert.deepEqual(idle.priceFrom, { ticks: 0, minuteBar: 1 });
});

test("ticks under the stream: a window the index opened, how long Kalshi's quote stood, and the trade trigger a second behind the quote", async () => {
  const fair = Math.round(bandOff(BAR_PRICE, Math.floor(T0 / MIN) * MIN, T0).p * 100);
  // the future's quote drops at +3 s, it trades there at +4 s, and Kalshi's bid is pulled at +9 s
  const { book } = bookOf([quoteAt(T0 + 3000.25, DROPPED), tradeAt(T0 + 4000, DROPPED)]);
  const lines: StreamLine[] = [
    ["o", T0 - 5000],
    ["b", T0 - 4000, TICKER, fair - 2, 80, fair + 2, 90],
    ["p", T0 + 3500, "sp500", BAR_PRICE, T0 + 3400], // the stand-in price, still at the old level: not put over a fresh tick
    ["b", T0 + 9000, TICKER, 1, 80, 99, 90],
  ];
  const inputs = { bars: new Map([["sp500" as const, INDEX]]), feeOf: () => THETA, ticks: book };

  const quotes = await replayStream(lines, TERMS, inputs);
  assert.deepEqual([quotes.trigger, quotes.windows, quotes.priceFrom], ["quotes", 1, { ticks: 1, recorded: 0, minuteBar: 0, medianAgeSec: 0 }]);
  const w = quotes.list[0];
  assert.deepEqual([w.from, w.side, w.openedBy, w.seconds, w.cutShort, w.priceCents, w.contracts], [new Date(T0 + 3000.25).toISOString(), "sell", "price", 6, false, fair - 2, 80]);
  assert.deepEqual(quotes.byOpener.map((o) => [o.openedBy, o.taken?.taken ?? 0, o.stood?.medianSec ?? null, o.medianContracts]), [["price", 1, 6, 80], ["book", 0, null, null]]);
  // the offset is sized on the tick that opened the window and put on at the next one, half the future's spread paid
  const sd = minuteMove(rateAt(T0), T0 + 3000.25, SETTLE, "sp500");
  const delta = deltaOf(ROW, DROPPED, sd);
  assert.ok(Math.abs((w.hedgedCents ?? 0) - (w.cents + 100 * delta * (LAST - NEXT) - (100 * Math.abs(delta) * 0.125) / CARRY)) < 0.02);
  assert.ok(quotes.taken.all?.hedged && Math.abs(quotes.taken.all.hedged.centsEach - (w.hedgedCents ?? 0)) < 0.011);

  // moving on trades alone the same window opens a second later: what waiting for the print costs
  const trades = await replayStream(lines, TERMS, inputs, { trigger: "trades" });
  assert.deepEqual([trades.trigger, trades.windows, trades.list[0].from, trades.list[0].openedBy, trades.list[0].seconds], ["trades", 1, new Date(T0 + 4000).toISOString(), "price", 5]);

  // without the ticks the stand-in says the index has not moved, and the window is never seen
  const blind = await replayStream(lines, TERMS, { bars: inputs.bars, feeOf: inputs.feeOf });
  assert.deepEqual([blind.trigger, blind.windows], [null, 0]);

  // could it still be taken: the price went six seconds after the window opened
  const share = (r: typeof quotes) => r.still.map((x) => [x.afterMs, x.known, x.share]);
  assert.deepEqual(share(quotes), [[1, 1, 1], [10, 1, 1], [100, 1, 1], [1000, 1, 1], [10_000, 1, 0]]);
  assert.deepEqual(quotes.byOpener[1].still.map((x) => x.share), [null, null, null, null, null]);

  // the index crosses back inside the band and out again under one resting price: one window, taken once,
  // its spells outside added up, and at one second it could not be taken
  const { book: wavering } = bookOf([quoteAt(T0 + 3000, DROPPED), quoteAt(T0 + 3500, BAR_PRICE), quoteAt(T0 + 4500, DROPPED)]);
  const waver = await replayStream(lines, TERMS, { ...inputs, ticks: wavering });
  assert.deepEqual([waver.windows, waver.taken.all?.taken, waver.list[0].seconds, waver.list[0].quoteSeconds, waver.stood?.medianSec], [1, 1, 5, 6, 5]);
  assert.deepEqual(share(waver), [[1, 1, 1], [10, 1, 1], [100, 1, 1], [1000, 1, 0], [10_000, 1, 0]]);

  // a hole under an open window: the moments after it are not on the record, and the same price seen again after it is not taken twice
  const holed = await replayStream([lines[0], lines[1], ["h", T0 + 3600, "the stream went quiet"], ["o", T0 + 5000], ["b", T0 + 5000, TICKER, fair - 2, 80, fair + 2, 90], ["b", T0 + 9000, TICKER, 1, 80, 99, 90]], TERMS, inputs);
  assert.deepEqual([holed.windows, holed.list[0].cutShort, holed.list[0].seconds, holed.stood], [1, true, 0.6, null]);
  assert.deepEqual(share(holed), [[1, 1, 1], [10, 1, 1], [100, 1, 1], [1000, 0, null], [10_000, 0, null]]);
  // a new price on that side after the hole is a new window
  const fresh = await replayStream([lines[0], lines[1], ["h", T0 + 3600, "the stream went quiet"], ["o", T0 + 5000], ["b", T0 + 5000, TICKER, fair - 3, 80, fair + 2, 90], ["b", T0 + 9000, TICKER, 1, 80, 99, 90]], TERMS, inputs);
  assert.deepEqual([fresh.windows, fresh.list.map((x) => [x.priceCents, x.cutShort, x.openedBy])], [2, [[fresh.list[0].priceCents, false, "book"], [fair - 2, true, "price"]]]);
  assert.equal(fresh.list[0].priceCents, fair - 3);

  // A change of size alone is written up to a second late with its own time, so the record can step back in time.
  // Here Kalshi has followed the drop, the index has ticked again, and then a held size is written with a time before
  // that tick. It is replayed when it was written, off the tick: off its own time it would find no tick it may use,
  // fall back on the minute bar, and call Kalshi's new offer cheap.
  const fairDropped = Math.round(bandOff(DROPPED, T0 + 4500, T0 + 5000).p * 100);
  assert.ok(fairDropped >= 8 && fairDropped <= fair - 20, `the drop moves the fair price well away: ${fair} to ${fairDropped}`);
  const { book: stepping } = bookOf([quoteAt(T0 + 1000, BAR_PRICE), quoteAt(T0 + 4500, DROPPED), quoteAt(T0 + 6500, DROPPED * 1.000001)]);
  const steppedBack: StreamLine[] = [
    ["o", T0 - 5000],
    ["b", T0 - 4000, TICKER, fair - 2, 80, fair + 2, 90],
    ["b", T0 + 5000, TICKER, fairDropped - 2, 80, fairDropped + 2, 90],
    ["p", T0 + 7000, "sp500", BAR_PRICE, T0 + 6900],
    ["b", T0 + 6000, TICKER, fairDropped - 2, 70, fairDropped + 2, 90],
    ["b", T0 + 9000, TICKER, 1, 80, 99, 90],
  ];
  const stepped = await replayStream(steppedBack, TERMS, { ...inputs, ticks: stepping });
  assert.deepEqual([stepped.windows, stepped.priceFrom, stepped.list.map((x) => [x.side, x.openedBy, x.seconds])], [1, { ticks: 1, recorded: 0, minuteBar: 0, medianAgeSec: 0 }, [["sell", "price", 0.5]]]);

  // a future's own spread is in the band: the same drop quoted two points wide does not put the bid outside it
  const wideQuote = `${T0 + 3000},ESZ6,${(DROPPED * CARRY - 12).toFixed(6)},${(DROPPED * CARRY + 12).toFixed(6)},,,`;
  const { book: wide } = bookOf([wideQuote]);
  assert.equal((await replayStream(lines, TERMS, { ...inputs, ticks: wide })).windows, 0);
});

test("ticks under the book: the futures hedge pays a future's own spread off a future's ticks, and half a tick off the index's or a fund's", async () => {
  // sellers come through our bid three times, then the price ticks: the book holds 300 and puts its hedge on
  const lines: StreamLine[] = [["o", T0 - 5000], ["b", T0 - 4000, TICKER, 1, 80, 99, 90]];
  for (let i = 1; i <= 3; i += 1) lines.push(["t", T0 + i * 500, TICKER, 2, 100, "no"]);
  lines.push(["o", T0 + 50_000]);
  const base = { bars: new Map([["sp500" as const, INDEX]]), feeOf: () => THETA };
  const each = async (ticks: TickBook) => {
    const r = await replayStream(lines, TERMS, { ...base, ticks });
    const b = r.quoting[0].book;
    assert.ok(b && b.futuresTraded > 0, `filled and hedged: ${JSON.stringify([r.quoting[0].filled, r.quoting[0].contracts, b])}`);
    return b.costDollars / b.futuresTraded;
  };
  // a future quoted a point wide: half a point is paid on each future moved, $2.50 at $5 a point, and the fee
  const wide = (ms: number, index: number): string => `${ms},ESZ6,${(index * CARRY - 0.5).toFixed(6)},${(index * CARRY + 0.5).toFixed(6)},,,`;
  const { book: future } = bookOf([wide(T0 + 3000, BAR_PRICE), wide(T0 + 3200, BAR_PRICE)]);
  assert.equal(future.series("sp500", "2026-12-08", "quotes")?.source, "future");
  const onFuture = await each(future);
  assert.ok(onFuture > 0.62 + 0.125 * 5 + 0.5 && onFuture <= 0.62 + 0.5 * 5 + 0.01, `the future's own spread: ${onFuture}`);
  // the index's own prints step a cent at a time, which is not a spread anybody trades at: half a tick of the future, and the fee
  const dir = mkdtempSync(join(tmpdir(), "ticks-index-"));
  const store = new TickStore(dir);
  const rows = BARS.t.map((t, i) => [t + MIN, BARS.c[i]] as const).filter(([close]) => close >= et(8, 9, 30) && close <= et(8, 16));
  const prints = [...rows, [T0 + 3000, BAR_PRICE + 0.01] as const, [T0 + 3200, BAR_PRICE] as const].sort((a, b) => a[0] - b[0]);
  for (const d of parseTicks(`timestamp,symbol,price,size\n${prints.map(([ms, px]) => `${ms},SPX,${px.toFixed(2)},0`).join("\n")}\n`).days) store.put(d);
  const own = new TickBook(store, base.bars);
  const series = own.series("sp500", "2026-12-08", "trades");
  assert.ok(series && series.source === "index" && series.u[0] * series.p[0] < 0.01, "a cent between prints reads as half a cent of spread");
  assert.ok(Math.abs((await each(own)) - (0.62 + 0.125 * 5)) < 0.011, "half a tick, not half a cent");
});

test("ticks: a file taken in: checked against the index, kept or refused with the reason, and the replay built on it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ticks-keep-"));
  const opts = { dataDir: dir, fetchImpl: recordFetch(), pricesBase: "https://prices.test", nowMs: et(8, 18) };
  const file = tickFile([quoteAt(T0 + 3000, DROPPED), tradeAt(T0 + 4000, DROPPED)]);

  // gzip is known by its first bytes, in whatever pieces the file arrives
  const gz = gzipSync(file);
  const kept = await keepTickFile(Readable.from([gz.subarray(0, 700), gz.subarray(700)]), {}, opts);
  assert.deepEqual([kept.status, kept.kept, kept.body.ok, kept.body.quotes, kept.body.trades, kept.body.refused], [200, 1, true, 391, 1, []]);
  assert.deepEqual(kept.body.kept, [{ day: "2026-12-08", market: "sp500", source: "future", symbol: "ESZ6", quotes: 391, trades: 1, againstTheIndex: { bars: 390, medianPct: 0.4, moveMatch: 1 } }]);
  assert.deepEqual(readdirSync(ticksDir(dir)).sort(), ["ticks-sp500-future-2026-12-08.bin.gz", "ticks-sp500-future-2026-12-08.json"]);

  // prices in another unit, and a clock in another zone: refused, and nothing is written over what is held
  const far = await keepTickFile(Readable.from([Buffer.from(tickFile([], { scale: 10 }))]), {}, opts);
  assert.deepEqual([far.status, far.kept, far.body.error], [400, 0, "nothing was kept"]);
  assert.match((far.body.refused as Array<{ why: string }>)[0].why, /^its prices sit 904(\.\d+)?% from the index: not this market's future, or prices in another unit$/);
  const late = await keepTickFile(Readable.from([Buffer.from(tickFile([], { shiftMin: 61 }))]), {}, opts);
  assert.match((late.body.refused as Array<{ why: string }>)[0].why, /^its minute moves do not follow the index's \(-\d\.\d+ where 1 is the same\): the times are in another zone, or it is another market$/);
  assert.equal(new TickStore(ticksDir(dir)).list()[0].quotes, 391);
  // said to be kept all the same, it is
  assert.equal((await keepTickFile(Readable.from([Buffer.from(tickFile([], { shiftMin: 61 }))]), { force: true }, { ...opts, dataDir: mkdtempSync(join(tmpdir(), "ticks-force-")) })).kept, 1);
  // with the price source down the file is kept and said not to have been checked
  const unchecked = await keepTickFile(Readable.from([file]), {}, { ...opts, dataDir: mkdtempSync(join(tmpdir(), "ticks-unchecked-")), fetchImpl: recordFetch({ down: true }) });
  assert.deepEqual([unchecked.kept, (unchecked.body.kept as Array<{ againstTheIndex: unknown }>)[0].againstTheIndex], [1, "not checked: the index's one-minute bars for that day could not be read"]);
  // what cannot be read is refused with how to send it
  for (const [body, ask, why] of [
    ["", {}, /the file is empty/],
    ["time,bid,ask\n1,2,3\n", {}, /no symbol column/],
    [file, { market: "gold" }, /market is sp500 or nasdaq100/],
    [file, { source: "fund" }, /source is future, etf or index/],
    [file, { assume: "london" }, /assume is utc or newyork/],
    [gz.subarray(0, 400), {}, /the file could not be read/],
  ] as const) {
    const r = await keepTickFile(Readable.from(body.length ? [body] : []), ask, opts);
    assert.deepEqual([r.status, r.kept], [400, 0]);
    assert.match(String(r.body.error), why);
    assert.match(String(r.body.how), /^Send the file as the body of a POST/);
  }

  // the replay over that day: the tape and the recorded stream are priced off the file, and the stream is run again on trades alone
  const fair = Math.round(bandOff(BAR_PRICE, Math.floor(T0 / MIN) * MIN, T0).p * 100);
  const recorded: StreamLine[] = [["o", T0 - 5000], ["b", T0 - 4000, TICKER, fair - 2, 80, fair + 2, 90], ["b", T0 + 9000, TICKER, 1, 80, 99, 90]];
  appendFileSync(join(dir, "stream-2026-12-08.jsonl"), `${recorded.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const r = await buildReplay({ nowMs: et(8, 18), days: 1, dataDir: dir, pricesBase: "https://prices.test", fetchImpl: recordFetch(), pauseMs: 0 });
  assert.deepEqual([r.ticksOff, r.ticks.map((f) => [f.day, f.market, f.quotes, f.trades])], [null, [["2026-12-08", "sp500", 391, 1]]]);
  assert.deepEqual(r.tape.priceFrom, { ticks: 1, minuteBar: 0 });
  assert.ok(r.stream && r.streamOnTrades);
  assert.deepEqual([r.stream.trigger, r.stream.windows, r.stream.list[0].openedBy, r.stream.list[0].seconds], ["quotes", 1, "price", 6]);
  assert.deepEqual([r.streamOnTrades.trigger, r.streamOnTrades.windows, r.streamOnTrades.list[0].seconds], ["trades", 1, 5]);
  assert.equal(r.stream.book[0].name, "S&P 500, hourly");
  const html = renderReplayHtml({ state: "ready", replay: r, ageSec: 0, refreshing: false });
  for (const want of ["1 tick file", "Every day replayed has one.", "ESZ6", "The trade trigger", "The future&#39;s quotes, windows the index opened", "The future&#39;s trades, windows the index opened", "Kalshi's own book near the money", "The index price moved and Kalshi&#39;s quote stayed", "off a tick 1 times", "a future's where one is held, then the index's own (once a second)", "Orders left resting", "Orders moved at once", "Orders moved 100 ms late", "Orders moved 1 s late", "nobody else reacts to our orders", "No fee is counted on a resting order"]) assert.ok(html.includes(want), want);
  // the orders left resting are worked on the same record, for each speed, and the rules are carried with the result
  assert.deepEqual([r.stream.resting.map((x) => x.delayMs), r.resting.length, r.tickSource], [[0, 100, 1000], 5, null]);
  assert.ok(r.stream.resting[0].placed > 0, "orders were placed at the edges of the band");
  // asked to price off one kind of tick that is not held, the replay says the stand-ins were used
  const noFund = await buildReplay({ nowMs: et(8, 18), days: 1, dataDir: dir, fetchImpl: recordFetch(), pricesBase: "https://prices.test", tickSource: "etf" });
  assert.deepEqual([noFund.tickSource, noFund.ticks.length, noFund.ticksOff !== null, noFund.tape.priceFrom.ticks, noFund.stream?.trigger ?? null], ["etf", 1, true, 0, null]);
  assert.ok(!html.includes("Waiting on"), "nothing is waited on");
  assert.ok(!/[\u2013\u2014]/.test(html), "no em or en dash on the page");
  assert.ok(!/guarantee|risk-free/i.test(html));
});

test("ticks through the service: a file is sent and listed, the recorded stream handed out, and none of it to a reader shown results", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ticks-service-"));
  const now = et(8, 18);
  const c = new MacroCollector({ dataDir: dir, replayDays: 1, fetchImpl: recordFetch(), prices: { base: "https://prices.test" }, clock: () => now, log: () => undefined, replay: { pauseMs: 0 } });
  const call = (method: string, path: string, operator: boolean, body?: Buffer): Promise<{ handled: boolean; status: number; type: string; body: Buffer }> =>
    new Promise((resolve) => {
      const got = { status: 0, type: "", chunks: [] as Buffer[] };
      const res = Object.assign(new Writable({ write: (chunk, _e, cb) => (got.chunks.push(Buffer.from(chunk)), cb()) }), { writeHead: (s: number, h: Record<string, string>) => ((got.status = s), (got.type = h["content-type"])) });
      const req = Object.assign(Readable.from(body ? [body] : []), { method });
      const done = (handled: boolean) => resolve({ handled, status: got.status, type: got.type, body: Buffer.concat(got.chunks) });
      res.on("finish", () => done(true));
      const [pathname, query = ""] = path.split("?");
      if (!c.handle(req as unknown as IncomingMessage, res as unknown as ServerResponse, pathname, new URL(`https://x.test${pathname}?${query}`), { operator })) done(false);
    });
  const json = (r: { body: Buffer }) => JSON.parse(r.body.toString("utf8"));

  for (const path of ["/api/ticks", "/api/stream-days", "/api/stream-day?day=2026-12-08"]) assert.equal((await call("GET", path, false)).handled, false, path);
  assert.equal((await call("POST", "/api/ticks", false, Buffer.from(tickFile()))).handled, false);

  const none = await call("GET", "/api/ticks", true);
  assert.deepEqual([none.status, json(none).ok, json(none).files], [200, true, []]);
  assert.match(json(none).how, /^Send the file as the body of a POST/);
  // a replay is kept; the file's arrival lets it go, so the next ask is built on the ticks
  c.replayView();
  await c.replay.pending;
  assert.equal(c.replayView().state, "ready");
  const sent = await call("POST", "/api/ticks", true, gzipSync(tickFile()));
  assert.deepEqual([sent.status, json(sent).ok, json(sent).kept.length, json(sent).quotes], [200, true, 1, 390]);
  assert.equal(c.replayView().state, "reading");
  await c.replay.pending;
  const listed = json(await call("GET", "/api/ticks", true)).files;
  assert.deepEqual(listed.map((f: { day: string; market: string; quotes: number }) => [f.day, f.market, f.quotes]), [["2026-12-08", "sp500", 390]]);
  assert.deepEqual((c.health() as { ticks: unknown }).ticks, { files: 1 });
  const refused = await call("POST", "/api/ticks?market=gold", true, Buffer.from(tickFile()));
  assert.deepEqual([refused.status, json(refused).error], [400, "market is sp500 or nasdaq100"]);
  // a file with no symbol column, said to be the Nasdaq's future: it does not sit on that index, and is refused
  const wrong = await call("POST", "/api/ticks?market=nasdaq100&source=future", true, Buffer.from(tickFile().replace(/,ESZ6/g, "").replace("ts_event,symbol,", "ts_event,")));
  assert.deepEqual([wrong.status, json(wrong).kept, /^its prices sit -7\d\.\d+% from the index/.test(json(wrong).refused[0].why)], [400, [], true]);

  // the recorded stream: listed by day, and handed out as it is on disk
  assert.deepEqual(json(await call("GET", "/api/stream-days", true)), { ok: true, on: false, retainDays: STREAM_RETAIN_DAYS, days: [] });
  assert.equal(STREAM_RETAIN_DAYS, 30);
  const lines = `${JSON.stringify(["o", T0])}\n${JSON.stringify(["b", T0, TICKER, 48, 80, 52, 90])}\n`;
  appendFileSync(join(dir, "stream-2026-12-08.jsonl"), lines);
  appendFileSync(join(dir, "stream-2026-12-07.jsonl.gz"), gzipSync(lines));
  assert.deepEqual(json(await call("GET", "/api/stream-days", true)).days, [{ day: "2026-12-07", bytes: gzipSync(lines).length, gzip: true }, { day: "2026-12-08", bytes: lines.length, gzip: false }]);
  const plain = await call("GET", "/api/stream-day?day=2026-12-08", true);
  assert.deepEqual([plain.status, plain.type, plain.body.toString("utf8")], [200, "application/x-ndjson", lines]);
  const zipped = await call("GET", "/api/stream-day?day=2026-12-07", true);
  assert.deepEqual([zipped.status, zipped.type, gunzipSync(zipped.body).toString("utf8")], [200, "application/gzip", lines]);
  const missing = await call("GET", "/api/stream-day?day=2026-12-01", true);
  assert.deepEqual([missing.status, json(missing).ok], [404, false]);
});
