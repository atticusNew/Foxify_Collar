/**
 * The index, gold and oil ladders end to end with no network: Kalshi's listing turned into
 * ladders, the price each is set against, a whole reading graded and confirmed against the
 * order book, the runs counted and written, the page, and the addresses it is served at.
 *
 * Kalshi's answers here are in the shape its public API gave on 29 November 2026.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { black76Call, normCdf } from "../src/btcCurve/model";
import { ACTIVE_ROLL_DAYS, ASSETS, NOT_LISTED, activeFuture, assetSpec, etToUtcMs } from "../src/btcCurve/macro/contracts";
import { joinBrackets, laddersFromMarkets, rowFromMarket, type RawMacroMarket } from "../src/btcCurve/macro/kalshi";
import { PriceBook, READER_NAME, carriedClose, cashIsLive, forwardAt, gapRatioAt, readPrice, referenceFor } from "../src/btcCurve/macro/prices";
import { GAP_MAX_AGE_MS, GAP_MIN, GAP_WANT, GapKeeper, gapAllowance, gapFrom, priceAtMinute, readMinutes, readSettlements, type GapSample } from "../src/btcCurve/macro/settlementGap";
import { CLEAN_MIN_PICK, GRADE_MAX_OPTION_AGE_SEC, GRADE_MAX_PRICE_AGE_SEC, LEVEL_CHECK_AGE_SEC, ROOM_MIN_CENTS, cleanScore, gradeLadder, kalshiMiddle, moneyRateOf, nearRows, quoteRoom, rowPayload, standoutsOf, stepRuns, summariseEpisodes, type AssetView, type LadderView, type MacroReport, type OpenRun, type RowView } from "../src/btcCurve/macro/report";
import { MacroCollector, macroCollectorFromEnv, storedReading } from "../src/btcCurve/macro/collector";
import { et as etWords, offsetWords, openMarkets, rankLadders, renderMacroBody, sizeWords, span, ungraded } from "../src/btcCurve/macro/html";
import { FOCUS_ASSETS, FOCUS_MIN_DOLLARS, FOCUS_STEPS, focusLadders, focusReport, renderFocusBody } from "../src/btcCurve/macro/focusHtml";
import { CERIOUS, brandState, type BrandState } from "../src/btcCurve/brand";
import { serveBrand, type BrandHost } from "../src/btcCurve/brandRoutes";
import { BrandFeed, FEED_MAX_PER_MINUTE, FILLS_MAX_PER_MINUTE, FILLS_MAX_PER_REQUEST, brandFeedFromEnv, checkFill, headerKey, type StoredFill } from "../src/btcCurve/brandFeed";
import { OUTSIDE_LISTED, READING_GOOD_FOR_INTERVALS, READING_GOOD_FOR_MIN_SEC, TABLE_MIN_POINTS, indexesFeed, ladderFeed, partnerReason, partnerRow, readingGoodUntilMs, HEDGE_MAX_POSITIONS, HEDGE_POINTS, HEDGE_USE, parsePositions } from "../src/btcCurve/macro/feed";
import { Readable } from "node:stream";
import { seriesOf } from "../src/btcCurve/macro/grade";
import { KillBook } from "../src/btcCurve/macro/rules";
import { SHEET_DEFAULT, SHEET_EVERYTHING, SHEET_LIMITS, indexSheet, sheetAsk, sheetDefaultsFromEnv, sheetKey, type SheetAsk } from "../src/btcCurve/macro/sheet";
import { buildSmile, type OptionSource } from "../src/btcCurve/macro/options";
import type { ChainRow, LadderRow, MacroLadder, MacroSmile, OptionChain, PriceRead, Reference, SettlementGap, Standout } from "../src/btcCurve/macro/types";

const et = (y: number, m: number, d: number, hh: number, mm = 0): number => etToUtcMs(y, m, d, hh, mm);
/** Monday 30 November 2026, 11:00 AM in New York: the index is printing */
const NOW = et(2026, 11, 30, 11);
const CLOSE = et(2026, 11, 30, 16);
const iso = (ms: number): string => new Date(ms).toISOString();

function market(event: string, suffix: string, over: Partial<RawMacroMarket> & Record<string, unknown>): RawMacroMarket {
  return {
    ticker: `${event}-${suffix}`,
    event_ticker: event,
    status: "active",
    close_time: iso(CLOSE),
    yes_bid_dollars: "0.0000",
    yes_ask_dollars: "1.0000",
    yes_bid_size_fp: "0.00",
    yes_ask_size_fp: "0.00",
    volume_24h_fp: "0.00",
    open_interest_fp: "0.00",
    title: "Will the S&P 500 be above or between these values on Nov 30, 2026 at 4pm EST?",
    rules_primary: "If the S&P 500 index value on November 30, 2026 at 4:00 PM EST is between the values, then the market resolves to Yes.",
    ...over,
  } as RawMacroMarket;
}

const bracket = (event: string, lo: number, bid: string, ask: string, bidQty = "120.00", askQty = "150.00"): RawMacroMarket =>
  market(event, `B${lo + 12}`, { strike_type: "between", floor_strike: lo, cap_strike: lo + 24.99, yes_sub_title: `${lo.toLocaleString("en-US")} to ${(lo + 24.99).toLocaleString("en-US")}`, yes_bid_dollars: bid, yes_ask_dollars: ask, yes_bid_size_fp: bidQty, yes_ask_size_fp: askQty });

test("Kalshi listing: a bracket, a level above, a level below, and what cannot be read", () => {
  const b = rowFromMarket(bracket("KXINX-26NOV30H1600", 7300, "0.2600", "0.2700", "412.50", "88.00"));
  assert.deepEqual(b, { ticker: "KXINX-26NOV30H1600-B7312", kind: "range", lower: 7300, upper: 7324.99, label: "7,300 to 7,324.99", bidCents: 26, askCents: 27, bidQty: 412.5, askQty: 88, volume24h: 0, openInterest: 0 });
  const above = rowFromMarket(market("KXINXU-26NOV30H1200", "T7299.99", { strike_type: "greater", floor_strike: 7299.99, yes_sub_title: "7,300 or above", yes_bid_dollars: "0.6100", yes_ask_dollars: "0.6400", yes_bid_size_fp: "30.00", yes_ask_size_fp: "45.00", volume_24h_fp: "1200.00", open_interest_fp: "800.00" }));
  assert.deepEqual([above?.kind, above?.lower, above?.upper, above?.bidCents, above?.askCents, above?.volume24h, above?.openInterest], ["above", 7299.99, undefined, 61, 64, 1200, 800]);
  const below = rowFromMarket(market("KXINX-26NOV30H1600", "T6800", { strike_type: "less", cap_strike: 6800, yes_bid_dollars: "0.0000", yes_ask_dollars: "0.0100", yes_ask_size_fp: "5000.00" }));
  assert.deepEqual([below?.kind, below?.upper, below?.bidCents, below?.bidQty, below?.askCents, below?.askQty], ["below", 6800, 0, 0, 1, 5000]);
  // nothing bid and nothing offered: no price and no size on either side
  const empty = rowFromMarket(market("KXINX-26NOV30H1600", "B1", { strike_type: "between", floor_strike: 1, cap_strike: 2, yes_bid_size_fp: "9.00", yes_ask_size_fp: "9.00" }));
  assert.deepEqual([empty?.bidCents, empty?.askCents, empty?.bidQty, empty?.askQty], [0, 100, 0, 0]);
  assert.equal(rowFromMarket(market("E", "X", { strike_type: "structured" })), null);
  assert.equal(rowFromMarket(market("E", "X", { strike_type: "between", floor_strike: 7300 })), null);
  assert.equal(rowFromMarket(market("E", "X", { strike_type: "between", floor_strike: 7300, cap_strike: 7200 })), null);
});

test("Kalshi listing: brackets written a cent apart are joined, so one ladder covers every value once", () => {
  const sp = assetSpec("sp500");
  const event = "KXINX-26NOV30H1600";
  const markets = [
    bracket(event, 7325, "0.2000", "0.2200"),
    bracket(event, 7300, "0.2600", "0.2700"),
    market(event, "T7349.99", { strike_type: "greater", floor_strike: 7349.99, yes_bid_dollars: "0.3000", yes_ask_dollars: "0.3300" }),
    market(event, "T7300", { strike_type: "less", cap_strike: 7300, yes_bid_dollars: "0.2400", yes_ask_dollars: "0.2600" }),
    // already settled, and closed: neither is on the ladder
    bracket("KXINX-26NOV27H1600", 7300, "0.9900", "1.0000"),
    { ...bracket(event, 7400, "0.0100", "0.0200"), status: "closed" },
  ];
  markets[4].close_time = iso(NOW - 1000);
  const ladders = laddersFromMarkets(sp, sp.series[1], markets, 0.07, NOW);
  assert.equal(ladders.length, 1);
  const l = ladders[0];
  assert.deepEqual([l.asset, l.series, l.tenor, l.event, l.settlesAt, l.feeTheta, l.exclusive], ["sp500", "KXINX", sp.series[1].tenor, event, iso(CLOSE), 0.07, true]);
  assert.deepEqual(l.rows.map((r) => [r.kind, r.lower, r.upper]), [["below", undefined, 7300], ["range", 7300, 7325], ["range", 7325, 7349.99], ["above", 7349.99, undefined]]);
  // a real gap between two brackets is left alone
  const gap = [{ kind: "range" as const, lower: 100, upper: 149.99 }, { kind: "range" as const, lower: 200, upper: 249.99 }].map((r) => ({ ...l.rows[1], ...r }));
  joinBrackets(gap);
  assert.deepEqual(gap.map((r) => r.upper), [149.99, 249.99]);
});

/* ---- the price a ladder is set against ---- */

/**
 * Kalshi's own hourly gold settlements and the February 2027 COMEX future at each of those
 * minutes, as both stood on 27 and 29 November 2026: the contract, when it settled, the value
 * it settled on, the close of the future's minute before and the open of the minute that
 * starts there. The 2 PM contract on the 27th settled in a minute the future did not trade.
 */
const GOLD_SETTLED: Array<{ event: string; atMs: number; value: number; before: number | null; at: number | null }> = [
  { event: "KXGOLDH-26NOV2710", atMs: Date.UTC(2026, 10, 27, 15), value: 3637.09, before: 3664.4, at: 3663.2 },
  { event: "KXGOLDH-26NOV2711", atMs: Date.UTC(2026, 10, 27, 16), value: 3627.84, before: 3654.1, at: 3654.1 },
  { event: "KXGOLDH-26NOV2712", atMs: Date.UTC(2026, 10, 27, 17), value: 3634.55, before: 3661.0, at: 3661.0 },
  { event: "KXGOLDH-26NOV2713", atMs: Date.UTC(2026, 10, 27, 18), value: 3649.21, before: 3674.6, at: 3674.6 },
  { event: "KXGOLDH-26NOV2714", atMs: Date.UTC(2026, 10, 27, 19), value: 3641.98, before: null, at: null },
  { event: "KXGOLDH-26NOV2919", atMs: Date.UTC(2026, 10, 30, 0), value: 3694.44, before: 3720.4, at: 3719.8 },
  { event: "KXGOLDH-26NOV2920", atMs: Date.UTC(2026, 10, 30, 1), value: 3690.5, before: 3717.4, at: 3716.3 },
];
/** the future's one-minute history around those settlements: [start of the minute, open, close] */
const GOLD_MINUTES: Array<[number, number, number]> = GOLD_SETTLED.flatMap((g) => [...(g.before !== null ? [[g.atMs - 60_000, g.before - 0.4, g.before] as [number, number, number]] : []), ...(g.at !== null ? [[g.atMs, g.at, g.at - 1.1] as [number, number, number]] : [])]);
const GOLD_FUTURE = "GCG27.CMX";
/** the February future's own month begins, in New York */
const FEB = et(2027, 2, 1, 0);
/** One contract of a settled event as Kalshi's settled listing gives it. */
const settledMarket = (g: { event: string; atMs: number; value: number }): Record<string, unknown> => ({ ticker: `${g.event}-T3717.99`, event_ticker: g.event, status: "finalized", close_time: iso(g.atMs), expiration_value: g.value.toFixed(2), result: "no" });
/** Kalshi's settled listing for a series, asked the way the gap reader asks: the newest one closing between two instants. */
function settledAnswer(url: string, settled: Record<string, Array<{ event: string; atMs: number; value: number }>>): Response | null {
  const m = /\/markets\?series_ticker=([^&]+)&status=settled&min_close_ts=(\d+)&max_close_ts=(\d+)&limit=1$/.exec(url);
  if (!m) return null;
  const hit = (settled[decodeURIComponent(m[1])] ?? []).filter((g) => g.atMs >= Number(m[2]) * 1000 && g.atMs <= Number(m[3]) * 1000).sort((a, b) => b.atMs - a.atMs)[0];
  return new Response(JSON.stringify({ markets: hit ? [settledMarket(hit)] : [], cursor: "" }), { status: 200 });
}

const read = (symbol: string, price: number, atMs: number): PriceRead => ({ symbol, name: symbol, price, atMs, fetchedAtMs: atMs });

/** A price as the source gives it: the price and its time, and where a test needs them the session's low and high and the last close. */
type TestPrice = { price: number; atMs: number; lo?: number; hi?: number; last?: number; minutes?: Array<[number, number, number]> };

function chartFetch(prices: Record<string, TestPrice | number>, asked: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const m = /\/v8\/finance\/chart\/([^?]+)/.exec(String(url));
    if (!m) throw new Error(`unexpected address ${url}`);
    const symbol = decodeURIComponent(m[1]);
    asked.push(`${symbol} as ${new Headers(init?.headers).get("user-agent")}`);
    const p = prices[symbol];
    if (p === undefined) return new Response("{}", { status: 404 });
    if (typeof p === "number") return new Response("no", { status: p });
    if (String(url).includes("interval=1m")) {
      // the one-minute history between the two instants asked for: [start of the minute, open, close]
      const from = Number(/period1=(\d+)/.exec(String(url))?.[1]) * 1000;
      const to = Number(/period2=(\d+)/.exec(String(url))?.[1]) * 1000;
      const rows = (p.minutes ?? []).filter(([ms]) => ms >= from && ms <= to);
      return new Response(JSON.stringify({ chart: { result: [{ meta: {}, timestamp: rows.map(([ms]) => ms / 1000), indicators: { quote: [{ open: rows.map((r) => r[1]), close: rows.map((r) => r[2]) }] } }] } }), { status: 200 });
    }
    return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: p.price, regularMarketTime: Math.round(p.atMs / 1000), regularMarketDayLow: p.lo, regularMarketDayHigh: p.hi, chartPreviousClose: p.last } }] } }), { status: 200 });
  }) as unknown as typeof fetch;
}

test("price read: the price and the time it printed, under this program's own name; a failed read is named once and the cycle goes on", async () => {
  const asked: string[] = [];
  const fetchImpl = chartFetch({ "^GSPC": { price: 7310.4, atMs: NOW - 60_000 }, "GC=F": 503 }, asked);
  const got = await readPrice("^GSPC", "S&P 500 index", { fetchImpl, clock: () => NOW, base: "https://prices.test" });
  assert.deepEqual(got, { symbol: "^GSPC", name: "S&P 500 index", price: 7310.4, atMs: NOW - 60_000, fetchedAtMs: NOW });
  assert.deepEqual(asked, [`^GSPC as ${READER_NAME}`]);
  assert.match(READER_NAME, /^atticus-index-read\//, "it does not pose as a browser");
  await assert.rejects(readPrice("GC=F", "gold", { fetchImpl, base: "https://prices.test" }), /GC=F: the price source answered 503/);
  await assert.rejects(readPrice("NOPE", "x", { fetchImpl: (async () => new Response(JSON.stringify({ chart: { result: [{ meta: {} }] } }))) as unknown as typeof fetch, base: "https://prices.test" }), /gave no price/);

  const book = new PriceBook({ fetchImpl, base: "https://prices.test" });
  const [a, b, c, d] = await Promise.all([book.get("GC=F", "gold"), book.get("GC=F", "gold"), book.get("^GSPC", "S&P"), book.get("^GSPC", "S&P")]);
  assert.ok(a === null && b === null && c?.price === 7310.4 && d === c);
  assert.equal(book.failed.length, 1);
  assert.equal(asked.length, 4, "each symbol is asked for once in a cycle");
});

test("index price: the index itself while New York is open and it is printing, the near future otherwise, with the carry between two futures months", async () => {
  assert.ok(cashIsLive(read("^GSPC", 7310, NOW - 60_000), NOW));
  assert.ok(!cashIsLive(read("^GSPC", 7310, NOW - 21 * 60_000), NOW), "a holiday or a halt: not printed in 20 minutes");
  assert.ok(!cashIsLive(read("^GSPC", 7310, et(2026, 11, 30, 16)), et(2026, 11, 30, 16, 1)), "after the close");
  assert.ok(!cashIsLive(read("^GSPC", 7310, et(2026, 11, 30, 9, 29)), et(2026, 11, 30, 9, 29)), "before the open");
  assert.ok(!cashIsLive(read("^GSPC", 7310, et(2026, 11, 28, 11)), et(2026, 11, 28, 11)), "a Saturday");

  const sp = assetSpec("sp500");
  // December and March futures 91 days apart: a March price 1% over December is a carry of 4% a year
  const dec = 7325;
  const mar = dec * Math.exp(0.04 * (91 / 365));
  const prices = { "^GSPC": { price: 7310, atMs: NOW - 60_000 }, "ESZ26.CME": { price: dec, atMs: NOW - 600_000 }, "ESH27.CME": { price: mar, atMs: NOW - 600_000 } };
  const open = await referenceFor(sp, null, new PriceBook({ fetchImpl: chartFetch(prices) }), NOW);
  assert.ok(open);
  assert.equal(open.read.symbol, "^GSPC");
  assert.ok(Math.abs(open.carryPerYear - 0.04) < 1e-4, `carry ${open.carryPerYear}`);
  assert.match(open.carryNote, /Carry 4\.00% a year, measured between the Dec 26 and Mar 27 futures/);
  assert.equal(open.reads.length, 3);
  // the index value expected at a settlement a year out grows at the carry; at the close today it has barely moved
  assert.ok(Math.abs(forwardAt(open, NOW + 365 * 86_400_000, NOW) - 7310 * Math.exp(open.carryPerYear)) < 1e-6);
  assert.ok(Math.abs(forwardAt(open, CLOSE, NOW) - 7310) < 0.2);

  // Sunday evening: the index is not printing, the December future is read and walked back to the settlement
  const sunday = et(2026, 11, 29, 20);
  const night = await referenceFor(sp, null, new PriceBook({ fetchImpl: chartFetch({ ...prices, "^GSPC": { price: 7300, atMs: et(2026, 11, 27, 13) } }) }), sunday);
  assert.ok(night);
  assert.equal(night.read.symbol, "ESZ26.CME");
  assert.match(night.what, /with the index out of hours/);
  const decExpiry = Date.parse("2026-12-18T14:30:00Z");
  const monday4pm = et(2026, 11, 30, 16);
  assert.ok(Math.abs(forwardAt(night, monday4pm, sunday) - dec * Math.exp((night.carryPerYear * (monday4pm - decExpiry)) / (365 * 86_400_000))) < 1e-6);
  assert.ok(forwardAt(night, monday4pm, sunday) < dec, "a contract settling before the future expires sits under the future while carry is positive");

  // a March print that is plainly wrong is not turned into a financing rate
  const bad = await referenceFor(sp, null, new PriceBook({ fetchImpl: chartFetch({ ...prices, "ESH27.CME": { price: dec * 1.2, atMs: NOW } }) }), NOW);
  assert.equal(bad?.carryPerYear, 0);
  assert.match(bad?.carryNote ?? "", /no carry is applied/);
  // no index and no future: nothing to set the ladders against
  assert.equal(await referenceFor(sp, null, new PriceBook({ fetchImpl: chartFetch({}) }), NOW), null);
});

test("price read: the last session's close under a fresh time is not taken for a trade", async () => {
  // as the source gave them at the Sunday open on 29 November 2026, a quarter of an hour after the futures started
  const es = { regularMarketPrice: 7308.25, regularMarketDayLow: 7309.5, regularMarketDayHigh: 7324.25, chartPreviousClose: 7308.25 };
  const gold = { regularMarketPrice: 3668.5, regularMarketDayLow: 3675.699951171875, regularMarketDayHigh: 3694.2, chartPreviousClose: 3668.5 };
  const oil = { regularMarketPrice: 83.08, regularMarketDayLow: 82.9, regularMarketDayHigh: 83.47, chartPreviousClose: 83.08 };
  const SUN = et(2026, 11, 29, 18, 15);
  assert.equal(carriedClose(es, SUN), "price 7308.25 is outside its session's range, 7309.5 to 7324.25: the last close, not a trade");
  assert.match(carriedClose(gold, SUN) ?? "", /^price 3668\.5 is outside its session's range, 3675\.7 to 3694\.2/);
  // oil's range took in Friday's close, so the range alone does not show it: the price is the last close to the cent while the session has traded at others
  assert.equal(carriedClose(oil, SUN), "price 83.08 is the last close to the cent while the session has traded 82.9 to 83.47: not a trade yet");
  // a trade is a trade
  assert.equal(carriedClose({ ...es, regularMarketPrice: 7315.5 }, SUN), null);
  assert.equal(carriedClose({ ...oil, regularMarketPrice: 83.09 }, SUN), null);
  assert.equal(carriedClose({ regularMarketPrice: 7324.25, regularMarketDayLow: 7309.5, regularMarketDayHigh: 7324.25, chartPreviousClose: 7308.25 }, SUN), null, "at the session's high");
  // the first trade of a session at the last close, the one price it has traded at
  assert.equal(carriedClose({ regularMarketPrice: 83.08, regularMarketDayLow: 83.08, regularMarketDayHigh: 83.08, chartPreviousClose: 83.08 }, SUN), null);
  // a market does trade back to its last close: past the start of the session that is taken for the trade it is
  assert.equal(carriedClose(oil, et(2026, 11, 29, 18, 45)), null);
  assert.equal(carriedClose(oil, NOW), null, "a Monday morning");
  assert.equal(carriedClose(oil, et(2026, 11, 27, 18, 10)), null, "a Friday evening: the futures do not start");
  assert.match(carriedClose(oil, et(2026, 12, 1, 18, 44)) ?? "", /not a trade yet/, "a weekday start");
  // a price outside its own session's range is no trade at any hour
  assert.match(carriedClose(es, NOW) ?? "", /outside its session's range/);
  // a shut market: Friday's close inside Friday's range, set against Thursday's close, is what it says it is, and its time says how old
  assert.equal(carriedClose({ regularMarketPrice: 7297.49, regularMarketDayLow: 7211.46, regularMarketDayHigh: 7304.1, chartPreviousClose: 7182.78 }, SUN), null);
  // a source that gives no range or no last close is taken at its word
  assert.equal(carriedClose({ regularMarketPrice: 7308.25 }, SUN), null);
  assert.equal(carriedClose({ regularMarketPrice: 83.08, regularMarketDayLow: 82.9, regularMarketDayHigh: 83.47 }, SUN), null);
  assert.equal(carriedClose({}, SUN), null);

  const fresh = SUN - 600_000;
  const FRI = et(2026, 11, 27, 13, 38);
  const carried: Record<string, TestPrice> = {
    "^GSPC": { price: 7297.49, atMs: FRI, lo: 7211.46, hi: 7304.1, last: 7182.78 },
    "ESZ26.CME": { price: 7308.25, atMs: fresh, lo: 7309.5, hi: 7324.25, last: 7308.25 },
    "ESH27.CME": { price: 7376, atMs: fresh, lo: 7378.5, hi: 7390.25, last: 7376 },
    "GCG27.CMX": { price: 3668.5, atMs: fresh, lo: 3675.7, hi: 3694.2, last: 3668.5 },
    "CLF27.NYM": { price: 83.08, atMs: fresh, lo: 82.9, hi: 83.47, last: 83.08 },
  };
  await assert.rejects(readPrice("ESZ26.CME", "E-mini", { fetchImpl: chartFetch(carried), base: "https://prices.test" }), /^Error: ESZ26\.CME: price 7308\.25 is outside its session's range, 7309\.5 to 7324\.25: the last close, not a trade$/);
  // the S&P 500 falls back to the index's own last print, which says how old it is; gold and oil have nothing to be set against
  const book = new PriceBook({ fetchImpl: chartFetch(carried) });
  const sp = await referenceFor(assetSpec("sp500"), null, book, SUN);
  assert.deepEqual([sp?.read.symbol, sp?.read.atMs, sp?.carryPerYear], ["^GSPC", FRI, 0]);
  assert.equal(await referenceFor(assetSpec("gold"), null, book, SUN), null);
  const oilBook = new PriceBook({ fetchImpl: chartFetch(carried), clock: () => SUN });
  const oilRule = { rule: "If the daily settlement price for WTI crude oil(January 2027 contract) on November 30, 2026 is above 82.99 USD/Bbl, then the market resolves to Yes." } as MacroLadder;
  assert.equal(await referenceFor(assetSpec("oil"), oilRule, oilBook, SUN), null);
  assert.deepEqual(oilBook.failed, [{ symbol: "CLF27.NYM", detail: "CLF27.NYM: price 83.08 is the last close to the cent while the session has traded 82.9 to 83.47: not a trade yet" }]);
  assert.deepEqual(book.failed.map((f) => f.symbol).sort(), ["ESH27.CME", "ESZ26.CME", "GCG27.CMX"]);
  assert.match(book.failed.find((f) => f.symbol === "GCG27.CMX")?.detail ?? "", /^GCG27\.CMX: price 3668\.5 is outside its session's range, 3675\.7 to 3694\.2: the last close, not a trade$/);

  // a whole reading at that moment: nothing is graded against Friday's close, and the page says the prices are old, not that anything stands outside a band
  const w = world();
  w.prices = { ...carried };
  const d = await collectorOf(w, { clock: () => SUN }).collectOnce();
  assert.equal(d.standouts.length, 0);
  assert.deepEqual(d.assets.filter((a) => a.ladders.length).map((a) => [a.id, a.reference?.read.symbol ?? null, a.ladders.every((l) => l.notGraded !== null || l.swingFrom === null)]), [["sp500", "^GSPC", true], ["gold", null, true]]);
  assert.equal(ungraded(d), "price");
  const t = text(renderMacroBody(d, { operator: false }));
  assert.match(t, /The prices read are too old, so nothing is graded right now\./);
  assert.match(t, /Prices not read on this reading: ESZ26\.CME, ESH27\.CME, GCG27\.CMX\./);
  assert.match(t, /Price not read the price source gave no trade price on this reading/);

  // the next reading, with the first trades through: the same symbols are read and graded against
  w.prices = { ...carried, "ESZ26.CME": { price: 7316.5, atMs: SUN + 60_000 - 600_000, lo: 7309.5, hi: 7324.25, last: 7308.25 }, "ESH27.CME": { price: 7384, atMs: SUN + 60_000 - 600_000, lo: 7378.5, hi: 7390.25, last: 7376 } };
  const d2 = await collectorOf(w, { clock: () => SUN + 60_000 }).collectOnce();
  assert.equal(d2.assets[0].reference?.read.symbol, "ESZ26.CME");
  assert.equal(d2.assets[0].reference?.read.price, 7316.5);
});

test("gold and oil prices: gold against the active future less its measured gap, oil against the month its own rule names", async () => {
  const goldBook = () => new PriceBook({ fetchImpl: chartFetch({ [GOLD_FUTURE]: { price: 3668.5, atMs: NOW - 600_000 } }) });
  const measured: SettlementGap = { symbol: GOLD_FUTURE, ratio: 0.9931, samples: 5, newestAt: iso(NOW - 3_600_000), spread: 0.0002, closesAtMs: FEB };
  const gold = await referenceFor(assetSpec("gold"), null, goldBook(), NOW, { current: (symbol) => (symbol === GOLD_FUTURE ? measured : null), why: () => "unused" });
  assert.ok(gold && gold.read.symbol === GOLD_FUTURE && gold.carryPerYear === 0 && gold.noForward === undefined);
  assert.match(gold.what, /^the COMEX gold future for Feb 27, the active month$/);
  assert.deepEqual(gold.gap, measured);
  // the value expected at a settlement: the future less the gap as it will stand then. Settling now, the whole gap; a month on, about half; once the future's own month begins, none
  assert.ok(Math.abs(forwardAt(gold, NOW, NOW) - 3668.5 * 0.9931) < 1e-9);
  const month = forwardAt(gold, NOW + 31 * 86_400_000, NOW);
  assert.ok(month > 3655.5 && month < 3656.5, `a month on ${month}`);
  assert.equal(forwardAt(gold, FEB + 86_400_000, NOW), 3668.5);
  // with nothing measured the price is still returned, with why no value at settlement is worked from it: the future is never used on its own
  const blind = await referenceFor(assetSpec("gold"), null, goldBook(), NOW, { current: () => null, why: () => "the gap has not been measured" });
  assert.deepEqual([blind?.read.price, blind?.gap, blind?.noForward], [3668.5, null, "the gap has not been measured"]);
  const none = await referenceFor(assetSpec("gold"), null, goldBook(), NOW);
  assert.deepEqual([none?.read.price, none?.gap], [3668.5, null]);
  assert.match(gradeLadder(assetSpec("gold"), goldLadder(3668.5), none, [gldSmile], NOW).noFair ?? "", /^Kalshi settles gold on an index that is not the future read here, and the gap between the two has not been measured\. No fair price is given until it is measured\.$/);
  // the month read is the nearest active one whose own month is more than ten days off: December stops being it on 21 November
  const g = assetSpec("gold").reference;
  assert.ok(g.kind === "measured" && ACTIVE_ROLL_DAYS === 10);
  const active = (ms: number): string | undefined => activeFuture(g.root, g.suffix, g.months, ms)?.symbol;
  assert.deepEqual([active(et(2026, 11, 20, 12)), active(et(2026, 11, 21, 12)), active(NOW), active(et(2027, 1, 21, 12)), active(et(2027, 1, 22, 12)), active(et(2027, 8, 30, 12))], ["GCZ26.CMX", "GCG27.CMX", "GCG27.CMX", "GCG27.CMX", "GCJ27.CMX", "GCZ27.CMX"]);
  assert.deepEqual([activeFuture(g.root, g.suffix, g.months, NOW)?.expiryMs, activeFuture(g.root, g.suffix, g.months, NOW)?.label], [FEB, "Feb 27"]);
  const oilLadder = { rule: "If the daily settlement price for WTI crude oil(January 2027 contract) on November 30, 2026 is above 82.99 USD/Bbl, then the market resolves to Yes." } as MacroLadder;
  const asked: string[] = [];
  const oil = await referenceFor(assetSpec("oil"), oilLadder, new PriceBook({ fetchImpl: chartFetch({ "CLF27.NYM": { price: 83.08, atMs: NOW - 600_000 } }, asked) }), NOW);
  assert.ok(oil && oil.read.symbol === "CLF27.NYM");
  assert.match(oil.what, /Jan 27, the month the contract's rule names/);
  assert.equal(asked.length, 1);
  // a rule that names no month gets no price rather than the wrong month's
  assert.equal(await referenceFor(assetSpec("oil"), { rule: "If WTI is above 82.99, then Yes." } as MacroLadder, new PriceBook({ fetchImpl: chartFetch({}) }), NOW), null);
  assert.equal(await referenceFor(assetSpec("oil"), null, new PriceBook({ fetchImpl: chartFetch({}) }), NOW), null);
});

/* ---- a ladder graded ---- */

const FWD = 7310;
/** S&P options for today's close, quoted ten minutes ago, 14% a year at the money and leaning the usual way */
function todayChain(asOfMs = NOW - 600_000, forward = FWD): OptionChain {
  const t = (CLOSE - asOfMs) / (365 * 86_400_000);
  const rows: ChainRow[] = [];
  for (let k = 7100; k <= 7500; k += 5) {
    const x = Math.log(k / forward);
    const call = black76Call(forward, k, 0.14 - 0.9 * x, t);
    const put = call - (forward - k);
    rows.push({ strike: k, type: "C", bid: Math.max(0, call - 0.01), ask: call + 0.01 });
    rows.push({ strike: k, type: "P", bid: Math.max(0, put - 0.01), ask: put + 0.01 });
  }
  return { symbol: "SPX", expiryMs: CLOSE, asOfMs, rows };
}

function smileOf(c: OptionChain): MacroSmile {
  const s = buildSmile(c);
  assert.ok(s, "the chain carries a swing curve");
  return s;
}

const EVENT = "KXINX-26NOV30H1600";
/**
 * Today's 4 PM ladder: 25-point brackets from 7,200 to 7,400 around an index at 7,310, priced
 * near fair except where a test moves one. Fair on these options is about 7.0, 25.6, 39.1 and
 * 22.7 cents for the four brackets from 7,250 to 7,350; the option quotes run out past those.
 */
function todayMarkets(over: Record<number, [string, string, string?, string?]> = {}): RawMacroMarket[] {
  const quotes: Record<number, [string, string]> = { 7200: ["0.0000", "0.0100"], 7225: ["0.0000", "0.0200"], 7250: ["0.0600", "0.0800"], 7275: ["0.2500", "0.2700"], 7300: ["0.3800", "0.4000"], 7325: ["0.2200", "0.2400"], 7350: ["0.0400", "0.0600"], 7375: ["0.0000", "0.0100"] };
  return Object.entries(quotes).map(([lo, q]) => {
    const o = over[Number(lo)];
    return bracket(EVENT, Number(lo), (o ?? q)[0], (o ?? q)[1], o?.[2] ?? "120.00", o?.[3] ?? "150.00");
  });
}

const spLadder = (over: Record<number, [string, string, string?, string?]> = {}): MacroLadder => laddersFromMarkets(assetSpec("sp500"), assetSpec("sp500").series[1], todayMarkets(over), 0.07, NOW)[0];
const spRef = (atMs = NOW - 60_000) => ({ asset: "sp500" as const, read: read("^GSPC", FWD, atMs), what: "the S&P 500 index itself", carryPerYear: 0, carryNote: "", reads: [] });

test("a ladder graded: fair prices that add up, a band, and only a price outside the whole band after the fee stands out", () => {
  const sp = assetSpec("sp500");
  const smile = smileOf(todayChain());
  const fairView = gradeLadder(sp, spLadder(), spRef(), [smile], NOW);
  assert.equal(fairView.notGraded, null);
  assert.equal(fairView.noFair, null);
  assert.equal(fairView.forward, FWD);
  assert.equal(fairView.swingFrom, iso(CLOSE));
  assert.ok(fairView.band !== null && fairView.band > sp.basisBand && fairView.band < 0.002, `band ${fairView.band}`);
  // options for the ladder's own close, quoted ten minutes ago: 3%, a little for the ten minutes' difference in life, and 0.8% for the age of the quotes
  assert.ok(fairView.swingBand !== null && Math.abs(fairView.swingBand - 0.043) < 0.003, `about 4% of the swing, got ${fairView.swingBand}`);
  assert.deepEqual([fairView.optionsAsOf, fairView.optionsMorning, fairView.kalshiMiddle], [iso(NOW - 600_000), false, null]);
  // the four brackets from 7,250 to 7,350 hold nearly all of the chance five hours out at 14% a year
  const priced = fairView.rows.filter((r) => r.fair);
  assert.deepEqual(priced.map((r) => r.lower), [7250, 7275, 7300, 7325]);
  assert.ok(priced.every((r) => r.fair!.lo < r.fair!.p && r.fair!.p < r.fair!.hi));
  const sum = priced.reduce((a, r) => a + r.fair!.p, 0);
  assert.ok(sum > 0.92 && sum < 0.97, `sum ${sum}`);
  const at = fairView.rows.find((r) => r.lower === 7300);
  assert.ok(at?.fair && Math.abs(at.fair.p - 0.391) < 0.01, `the bracket the index is in: ${at?.fair?.p}`);
  // where the option quotes run out there is no fair price, and so nothing to grade
  assert.ok(fairView.rows.filter((r) => !r.fair).every((r) => (r.lower as number) < 7250 || (r.lower as number) > 7325));
  assert.equal(fairView.rows.filter((r) => r.buy || r.sell).length, 0, "prices near fair: nothing stands out");

  // the 7,325 bracket offered at 12 cents for 400, and the 7,250 bracket bid at 19 cents for 60
  const view = gradeLadder(sp, spLadder({ 7325: ["0.1000", "0.1200", "120.00", "400.00"], 7250: ["0.1900", "0.2200", "60.00", "150.00"] }), spRef(), [smile], NOW);
  const cheap = view.rows.find((r) => r.lower === 7325);
  const rich = view.rows.find((r) => r.lower === 7250);
  assert.ok(cheap?.buy && !cheap.sell && rich?.sell && !rich.buy);
  assert.ok(Math.abs(cheap.buy.pastBandCents - (cheap.fair!.lo * 100 - 12 - cheap.buy.feeCents)) < 1e-9);
  assert.ok(Math.abs(cheap.buy.dollarsAtSize - (cheap.buy.pastBandCents * 400) / 100) < 1e-9);
  assert.ok(Math.abs(rich.sell.pastBandCents - (19 - rich.sell.feeCents - rich.fair!.hi * 100)) < 1e-9);
  // bought, the bracket above the index gains as the index rises: futures are sold against it. Sold, the bracket below it gains as the index rises too: futures are sold again.
  assert.ok(cheap.buy.offsetPer1000 < 0 && rich.sell.offsetPer1000 < 0, `${cheap.buy.offsetPer1000}, ${rich.sell.offsetPer1000}`);
  assert.equal(view.rows.filter((r) => r.buy || r.sell).length, 2);
  // the rows either side of the money, with a standout always kept
  assert.deepEqual(nearRows(view, 1).map((r) => r.lower), [7250, 7275, 7300, 7325]);
});

test("a ladder is shown and not graded: a price too old, or minutes from settling; and no fair price without options near its life", () => {
  const sp = assetSpec("sp500");
  const smile = smileOf(todayChain());
  const cheap = { 7325: ["0.1000", "0.1200", "120.00", "400.00"] as [string, string, string, string] };
  // the same cheap offer against a price printed 31 minutes ago
  const old = gradeLadder(sp, spLadder(cheap), spRef(NOW - 31 * 60_000), [smile], NOW);
  assert.match(old.notGraded ?? "", /printed 31 minutes ago\. Past 30 minutes a price is not graded against/);
  assert.ok(old.rows.every((r) => !r.buy && !r.sell) && old.rows.filter((r) => r.fair).length === 4, "fair prices are still shown");
  assert.equal(GRADE_MAX_PRICE_AGE_SEC, 1800);
  // the limit can be moved by a setting
  assert.notEqual(gradeLadder(sp, spLadder(cheap), spRef(NOW - 31 * 60_000), [smile], NOW, { maxPriceAgeSec: 3600 }).notGradedFor, "price");
  // four minutes from settling, with options quoted ten minutes before
  const late = CLOSE - 240_000;
  const lateSmile: MacroSmile = { symbol: "SPX", expiryMs: CLOSE, asOfMs: late - 600_000, forward: FWD, discount: 1, points: [-0.02, -0.01, 0, 0.01, 0.02].map((k) => ({ k, iv: 0.14 })) };
  const closing = gradeLadder(sp, spLadder({ 7300: ["0.1000", "0.1200", "120.00", "400.00"] }), spRef(late - 30_000), [lateSmile], late);
  assert.equal(closing.notGraded, "Within five minutes of settling: shown, not graded.");
  assert.ok(closing.rows.some((r) => r.fair) && closing.rows.every((r) => !r.buy && !r.sell));
  // only a year-end option expiry read: today's ladder gets no fair price, and says so
  const far = { ...smile, expiryMs: Date.parse("2027-12-17T21:00:00Z") };
  const none = gradeLadder(sp, spLadder(cheap), spRef(), [far], NOW);
  assert.match(none.noFair ?? "", /No option expiry that was read has a life near this contract's own/);
  assert.ok(none.rows.every((r) => r.fair === null) && none.forward === FWD);
  // no option quotes at all: the ladder and the forward, and nothing else
  const bare = gradeLadder(sp, spLadder(cheap), spRef(), [], NOW);
  assert.ok(bare.forward === FWD && bare.swingFrom === null && bare.noFair === null && bare.rows.every((r) => r.fair === null));
  // no price read
  assert.match(gradeLadder(sp, spLadder(cheap), null, [smile], NOW).noFair ?? "", /No price for this market was read/);
});

test("option quotes too old to grade against: in New York hours past 45 minutes the ladder is shown and not graded; out of hours the band widens with their age instead", () => {
  const sp = assetSpec("sp500");
  const cheap = { 7325: ["0.1000", "0.1200", "120.00", "400.00"] as [string, string, string, string] };
  // 11 AM on a Monday, the price a minute old, the option quotes made 46 minutes ago
  const stale = gradeLadder(sp, spLadder(cheap), spRef(), [smileOf(todayChain(NOW - 46 * 60_000))], NOW);
  assert.match(stale.notGraded ?? "", /^The option quotes these fair prices are built on were made 46 minutes ago\. In New York trading hours option quotes older than 45 minutes are not graded against/);
  assert.ok(stale.rows.filter((r) => r.fair).length === 4 && stale.rows.every((r) => !r.buy && !r.sell && r.clean === null), "fair prices are still shown, and nothing is graded or scored");
  assert.deepEqual([stale.cleanest, stale.pick], [null, null]);
  // a minute inside the limit the same offer stands out
  const inside = gradeLadder(sp, spLadder(cheap), spRef(), [smileOf(todayChain(NOW - 44 * 60_000))], NOW);
  assert.ok(inside.notGraded === null && inside.rows.some((r) => r.buy));
  // the limit can be moved by a setting
  assert.equal(gradeLadder(sp, spLadder(cheap), spRef(), [smileOf(todayChain(NOW - 46 * 60_000))], NOW, { maxOptionAgeSec: 3600 }).notGraded, null);
  // 8 AM the same Monday, before New York opens: Friday's closing quotes are all there is. They are graded against, with a wider band.
  const early = et(2026, 11, 30, 8);
  const friday = smileOf(todayChain(et(2026, 11, 27, 16)));
  const before = gradeLadder(sp, spLadder(), spRef(early - 60_000), [friday], early);
  const fresh = gradeLadder(sp, spLadder(), spRef(early - 60_000), [smileOf(todayChain(early - 600_000))], early);
  assert.equal(before.notGraded, null);
  assert.ok(before.swingBand !== null && fresh.swingBand !== null && before.swingBand > fresh.swingBand + 0.02, `the swing band ${fresh.swingBand} on fresh quotes, ${before.swingBand} on Friday's`);
  const width = (v: typeof before): number => {
    const r = v.rows.find((x) => x.lower === 7300);
    return r?.fair ? r.fair.hi - r.fair.lo : NaN;
  };
  assert.ok(width(before) > width(fresh), `band ${width(fresh)} then ${width(before)}`);
  // the price-age rule comes first and still holds out of hours
  assert.match(gradeLadder(sp, spLadder(), spRef(early - 31 * 60_000), [friday], early).notGraded ?? "", /printed 31 minutes ago/);
});

test("an hourly contract near its time: the day's options still give it a fair price, with a wide band, until five minutes before it settles", () => {
  const sp = assetSpec("sp500");
  const eleven = et(2026, 11, 30, 11);
  const event = "KXINXU-26NOV30H1100";
  // Kalshi's hourly ladder as it lists it: one contract every 5 points that pays above its level, here priced two cents wide around fair
  const hourly = (nowMs: number, over: Record<number, [number, number]> = {}): MacroLadder => {
    const markets: RawMacroMarket[] = [];
    for (let level = 7280; level <= 7340; level += 5) {
      const mid = Math.round(100 * normCdf((FWD - level) / 4.6));
      const [bid, offer] = over[level] ?? [Math.max(0, mid - 1), Math.min(100, mid + 1)];
      markets.push(market(event, `T${level - 0.01}`, { strike_type: "greater", floor_strike: level - 0.01, close_time: iso(eleven), yes_sub_title: `${level.toLocaleString("en-US")} or above`, yes_bid_dollars: (bid / 100).toFixed(4), yes_ask_dollars: (offer / 100).toFixed(4), yes_bid_size_fp: "80.00", yes_ask_size_fp: "80.00" }));
    }
    return laddersFromMarkets(sp, sp.series[2], markets, 0.07, nowMs)[0];
  };
  assert.equal(sp.series[2].tenor, "hourly");
  // 10:50 AM, ten minutes to go, against the options for the 4 PM close: 31 times the life
  const now = et(2026, 11, 30, 10, 50);
  const smile = smileOf(todayChain(now - 600_000));
  const view = gradeLadder(sp, hourly(now), spRef(now - 30_000), [smile], now);
  assert.deepEqual([view.noFair, view.notGraded, view.swingFrom], [null, null, iso(CLOSE)]);
  assert.ok(view.swingBand !== null && view.swingBand > 0.4 && view.swingBand <= 0.75, `swing band ${view.swingBand}`);
  const at = (level: number) => view.rows.find((r) => r.lower === level - 0.01);
  // the index is at 7,310: an even chance there, about one in seven of finishing 5 points higher, and nothing stands out against prices near fair
  const money = at(7310)?.fair;
  const next = at(7315)?.fair;
  assert.ok(money && Math.abs(money.p - 0.5) < 0.03, `at the money ${money?.p}`);
  assert.ok(next && next.p > 0.08 && next.p < 0.2, `one level up ${next?.p}`);
  // the band there is wide, because ten minutes of swing is read off five hours of options
  assert.ok(next.hi - next.lo > 0.1, `band ${next.lo} to ${next.hi}`);
  assert.equal(view.rows.filter((r) => r.buy || r.sell).length, 0);
  // levels more than a few standard moves from the index are past the option strikes on this clock, and say so
  assert.ok(view.rows.filter((r) => r.fair).length >= 3 && at(7280)?.fair === null && at(7340)?.fair === null);
  // and at the money it is wider still: the price read may be 3 points from where the index settles, which is most of a standard move ten minutes out.
  // The fair price there is a guide: an offer 20 cents under it is inside the band.
  assert.ok(money.lo < 0.2 && money.hi > 0.8, `band at the money ${money.lo} to ${money.hi}`);
  const guide = gradeLadder(sp, hourly(now, { 7310: [28, 30] }), spRef(now - 30_000), [smile], now);
  assert.equal(guide.rows.filter((r) => r.buy || r.sell).length, 0);
  // 45 minutes out the same contract's band is narrower, and an offer 25 cents under fair stands outside it
  const earlier = et(2026, 11, 30, 10, 15);
  const earlySmile = smileOf(todayChain(earlier - 600_000));
  const early = gradeLadder(sp, hourly(earlier, { 7310: [23, 25] }), spRef(earlier - 30_000), [earlySmile], earlier);
  const earlyMoney = early.rows.find((r) => r.lower === 7309.99)?.fair;
  assert.ok(earlyMoney && Math.abs(earlyMoney.p - 0.5) < 0.03 && earlyMoney.lo > 0.25 && earlyMoney.hi < 0.75, `band at the money ${earlyMoney?.lo} to ${earlyMoney?.hi}`);
  assert.ok(early.swingBand !== null && view.swingBand !== null && early.swingBand < view.swingBand);
  assert.deepEqual(early.rows.filter((r) => r.buy || r.sell).map((r) => [r.lower, Boolean(r.buy)]), [[7309.99, true]]);
  // four minutes out it is shown and not graded
  const late = et(2026, 11, 30, 10, 56);
  const closing = gradeLadder(sp, hourly(late, { 7310: [28, 30] }), spRef(late - 30_000), [smileOf(todayChain(late - 600_000))], late);
  assert.equal(closing.notGraded, "Within five minutes of settling: shown, not graded.");
  assert.ok(closing.rows.some((r) => r.fair) && closing.rows.every((r) => !r.buy && !r.sell), "the fair price is still there");
});

test("interest rate: one for the whole reading, read off the longest index options with a month or more to run", () => {
  const points = [-0.02, 0, 0.02].map((k) => ({ k, iv: 0.15 }));
  const of = (symbol: string, days: number, rate: number): MacroSmile => ({ symbol, expiryMs: NOW + days * 86_400_000, asOfMs: NOW, forward: 7300, discount: Math.exp((-rate * days) / 365), points });
  const reads = new Map<"sp500" | "nasdaq100" | "gold" | "oil", { smiles: MacroSmile[] }>([
    // one day of S&P options says 9%, which one day cannot know; the year-end ones say 3.8%
    ["sp500", { smiles: [of("SPX", 1, 0.09), of("SPX", 31, 0.041), of("SPX", 200, 0.038)] }],
    ["nasdaq100", { smiles: [of("NDX", 300, 0.07)] }],
  ]);
  const got = moneyRateOf(reads);
  assert.ok(got && Math.abs(got.perYear - 0.038) < 1e-4, JSON.stringify(got));
  assert.deepEqual([got.market, got.expiry], ["S&P 500", iso(NOW + 200 * 86_400_000)]);
  // no S&P options with a month to run: the Nasdaq 100's
  reads.set("sp500", { smiles: [of("SPX", 1, 0.09), of("SPX", 29, 0.02)] });
  const ndx = moneyRateOf(reads);
  assert.ok(ndx && Math.abs(ndx.perYear - 0.07) < 1e-4 && ndx.market === "Nasdaq 100");
  // none at all: each ladder falls back on its own options
  reads.delete("nasdaq100");
  assert.equal(moneyRateOf(reads), null);
  assert.equal(moneyRateOf(new Map()), null);

  // the cost of money in a ladder is worked out at the reading's rate, not at what its own short options say
  const sp = assetSpec("sp500");
  const smile = { ...smileOf(todayChain()), discount: 0.9 };
  const hours = (CLOSE - NOW) / 3_600_000;
  const cost = (rate: number | null | undefined): number => gradeLadder(sp, spLadder(), spRef(), [smile], NOW, { moneyRate: rate }).moneyCostCents as number;
  assert.ok(Math.abs(cost(0.04) - (0.04 * hours * 100) / 8760) < 1e-5, `at 4%: ${cost(0.04)}`);
  assert.ok(Math.abs(cost(0.08) - 2 * cost(0.04)) < 1e-5);
  assert.equal(cost(0), 0);
  // with no rate for the reading the ladder's own options are used, and they are kept under 10% a year whatever they say
  assert.ok(cost(null) > 0 && cost(null) <= (0.1 * hours * 100) / 8760 + 1e-9, `own options: ${cost(null)}`);
});

/** Kalshi rows by hand: [kind, lower, upper, bid, offer, bid size, offer size] */
const rowsOf = (rows: Array<["above" | "below" | "range", number | undefined, number | undefined, number, number, number?, number?]>): LadderRow[] =>
  rows.map(([kind, lower, upper, bidCents, askCents, bidQty = 50, askQty = 50], i) => ({ ticker: `T${i}`, kind, lower, upper, label: `${kind} ${lower ?? ""} ${upper ?? ""}`, bidCents, askCents, bidQty, askQty, volume24h: 0, openInterest: 0 }));

test("where Kalshi's own prices put the middle: the level its Yes prices cross an even chance, and no answer when they do not say", () => {
  // contracts that pay above a level: 69 to 71 at 100, 39 to 41 at 110. An even chance sits two thirds of the way from 100 to 110.
  const above = kalshiMiddle(rowsOf([["above", 90, undefined, 88, 90], ["above", 100, undefined, 69, 71], ["above", 110, undefined, 39, 41], ["above", 120, undefined, 9, 11]]));
  assert.ok(above !== null && Math.abs(above - 106.667) < 0.01, `${above}`);
  // the same market written as contracts that pay below a level
  const below = kalshiMiddle(rowsOf([["below", undefined, 100, 29, 31], ["below", undefined, 110, 59, 61]]));
  assert.ok(below !== null && Math.abs(below - 106.667) < 0.01, `${below}`);
  // brackets: 20 below 100, 50 from 100 to 110, 30 above. Half the chance is reached three fifths of the way through the middle bracket.
  const brackets = kalshiMiddle(rowsOf([["range", 90, 100, 19, 21], ["range", 100, 110, 49, 51], ["range", 110, 120, 29, 31]]));
  assert.ok(brackets !== null && Math.abs(brackets - 106) < 0.01, `${brackets}`);
  // what does not say: one side missing at the middle, a book 20 cents wide, less than one contract behind a price, every level on one side
  assert.equal(kalshiMiddle(rowsOf([["above", 100, undefined, 0, 71], ["above", 110, undefined, 39, 41]])), null);
  assert.equal(kalshiMiddle(rowsOf([["above", 100, undefined, 60, 80], ["above", 110, undefined, 39, 41]])), null);
  assert.equal(kalshiMiddle(rowsOf([["above", 100, undefined, 69, 71, 0.3, 50], ["above", 110, undefined, 39, 41]])), null);
  assert.equal(kalshiMiddle(rowsOf([["above", 100, undefined, 29, 31], ["above", 110, undefined, 9, 11]])), null);
  assert.equal(kalshiMiddle(rowsOf([["range", 90, 100, 19, 21], ["range", 100, 110, 0, 100], ["range", 110, 120, 29, 31]])), null, "brackets that do not add up to a whole");
  assert.equal(kalshiMiddle([]), null);
});

const GOLD_EVENT = "KXGOLDD-26NOV30";
/** Kalshi's daily gold ladder for 5 PM, every $10 from 3,600 to 3,740, priced two cents wide around `centre` */
function goldLadder(centre: number): MacroLadder {
  const g = assetSpec("gold");
  const settle = et(2026, 11, 30, 17);
  const sd = centre * 0.16 * Math.sqrt(6 / 8760);
  const markets: RawMacroMarket[] = [];
  for (let level = 3600; level <= 3740; level += 10) {
    const mid = Math.round(100 * normCdf((centre - level) / sd));
    const bid = Math.max(0, mid - 1);
    const offer = Math.min(100, mid + 1);
    markets.push(market(GOLD_EVENT, `T${level}`, { strike_type: "greater", floor_strike: level, close_time: iso(settle), yes_sub_title: `$${level.toLocaleString("en-US")} or above`, yes_bid_dollars: (bid / 100).toFixed(4), yes_ask_dollars: (offer / 100).toFixed(4), yes_bid_size_fp: "40.00", yes_ask_size_fp: "40.00", rules_primary: `If the price of gold is above ${level}, then the market resolves to Yes.` }));
  }
  return laddersFromMarkets(g, g.series.find((x) => x.ticker === "KXGOLDD") ?? g.series[0], markets, 0.07, NOW)[0];
}
/** the gap as measured on 29 November 2026: the index 0.69% under the February future */
const GOLD_GAP: SettlementGap = { symbol: GOLD_FUTURE, ratio: 0.9931, samples: 5, newestAt: iso(NOW - 3_600_000), spread: 0.0002, closesAtMs: FEB };
const goldRef = (price = 3668.5, gap: SettlementGap | null = GOLD_GAP): Reference => ({ asset: "gold" as const, read: read(GOLD_FUTURE, price, NOW - 600_000), what: "the COMEX gold future for Feb 27, the active month", carryPerYear: 0, carryNote: "", reads: [], gap });
/** options on the gold fund for today's close, quoted ten minutes ago: 16% a year at every strike */
const gldSmile: MacroSmile = { symbol: "GLD", expiryMs: CLOSE, asOfMs: NOW - 600_000, forward: 338.2, discount: 1, points: [-0.05, -0.025, 0, 0.025, 0.05].map((k) => ({ k, iv: 0.16 })) };

test("gold is set against the future less its measured gap: graded while Kalshi's own prices agree with that, shown ungraded when they sit apart, and given no fair price with no gap", () => {
  const gold = assetSpec("gold");
  assert.equal(gold.standIn, true);
  assert.ok(!assetSpec("sp500").standIn && !assetSpec("nasdaq100").standIn);
  // the future at 3,668.50 and the index 0.69% under it: 3,643.29 expected at 5 PM, and Kalshi's ladder centred there
  const agree = gradeLadder(gold, goldLadder(3643.3), goldRef(), [gldSmile], NOW);
  assert.ok(agree.forward !== null && Math.abs(agree.forward - 3643.29) < 0.01, `forward ${agree.forward}`);
  assert.ok(agree.kalshiMiddle !== null && Math.abs(agree.kalshiMiddle - 3643.3) < 1.5, `Kalshi's middle ${agree.kalshiMiddle}`);
  assert.deepEqual([agree.notGraded, agree.noFair, agree.gap], [null, null, GOLD_GAP]);
  assert.ok(agree.rows.filter((r) => r.fair).length >= 10 && agree.rows.some((r) => r.clean !== null), "graded, and its rows scored");
  // the band: 0.1% of the price, ten minutes of movement, and how far the settlements sat from their middle (0.02%); six hours of the gap closing adds next to nothing
  const noSpread = gradeLadder(gold, goldLadder(3643.3), goldRef(3668.5, { ...GOLD_GAP, spread: 0 }), [gldSmile], NOW);
  assert.ok(agree.band !== null && noSpread.band !== null && Math.abs(agree.band - noSpread.band - 0.0002) < 2e-6, `${agree.band} against ${noSpread.band}`);
  // Kalshi's ladder centred on the future itself, $25 over the index: what this page did before the gap was measured
  const apart = gradeLadder(gold, goldLadder(3668.5), goldRef(), [gldSmile], NOW);
  assert.ok(apart.kalshiMiddle !== null && Math.abs(apart.kalshiMiddle - 3668.5) < 1.5, `Kalshi's middle ${apart.kalshiMiddle}`);
  assert.match(apart.notGraded ?? "", /^Kalshi's own prices put the middle of this market at 3,6(67|68|69)\.\d\d, and the price read puts it at 3,643\.29\. That is further apart than a stand-in price is allowed to sit \(\d\.\d\d\), so the price read may not be following what these contracts settle on: shown, not graded\.$/);
  assert.ok(apart.rows.some((r) => r.fair) && apart.rows.every((r) => !r.buy && !r.sell && r.clean === null), "every row would stand out; none is listed");
  assert.deepEqual([apart.cleanest, apart.pick], [null, null]);
  // the allowance: 0.1% of the price, and a tenth of one standard move to settlement. $4 apart is inside it; $8 is not.
  assert.equal(gradeLadder(gold, goldLadder(3639.3), goldRef(), [gldSmile], NOW).notGraded, null);
  assert.match(gradeLadder(gold, goldLadder(3635.3), goldRef(), [gldSmile], NOW).notGraded ?? "", /further apart than a stand-in price is allowed to sit/);
  // a ladder whose prices do not say where the middle is gets graded as before
  const oneSided = goldLadder(3643.3);
  for (const r of oneSided.rows) r.bidQty = 0.4;
  const blind = gradeLadder(gold, oneSided, goldRef(), [gldSmile], NOW);
  assert.deepEqual([blind.kalshiMiddle, blind.notGraded], [null, null]);
  // no gap measured: the future is shown and nothing is set against it, whoever built the reference
  for (const refr of [goldRef(3668.5, null), { ...goldRef(3668.5, null), noForward: "Kalshi settles gold on an index that is not the future read here, and the gap between the two has not been measured: none of Kalshi's settlements in the last 4 days could be set against the future's price at the same minute, and 3 are needed. No fair price is given until it is measured." }]) {
    const bare = gradeLadder(gold, goldLadder(3668.5), refr, [gldSmile], NOW);
    assert.deepEqual([bare.forward, bare.swingFrom, bare.pick, bare.rows.filter((r) => r.fair || r.buy || r.sell).length], [null, null, null, 0]);
    assert.match(bare.noFair ?? "", /^Kalshi settles gold on an index that is not the future read here, and the gap between the two has not been measured.* No fair price is given until it is measured\.$/);
    assert.equal(bare.read?.price, 3668.5);
  }
});

/* ---- gold: the gap between Kalshi's settlement index and the future, measured ---- */

/** A fetch that answers Kalshi's settled listing and the future's one-minute history, and notes every request. */
function gapFetch(settled: Array<{ event: string; atMs: number; value: number }>, minutes: Array<[number, number, number]>, asked: string[], broken: { kalshi?: number; minutes?: number } = {}): typeof fetch {
  const chart = chartFetch({ [GOLD_FUTURE]: { price: 3668.5, atMs: NOW - 600_000, minutes }, "GCJ27.CMX": { price: 3700, atMs: NOW - 600_000, minutes: [] } });
  return (async (input: string, init?: RequestInit) => {
    const url = String(input);
    asked.push(`${init?.method ?? "GET"} ${url.replace(/^https:\/\/[^/]+/, "")}`);
    if (url.includes("/v8/finance/chart/")) return broken.minutes ? new Response("no", { status: broken.minutes }) : chart(url, init);
    if (broken.kalshi) return new Response("no", { status: broken.kalshi });
    const hit = settledAnswer(url, { KXGOLDH: settled.filter((g) => g.event.startsWith("KXGOLDH")), KXGOLDD: settled.filter((g) => g.event.startsWith("KXGOLDD")) });
    if (!hit) throw new Error(`unexpected address ${url}`);
    return hit;
  }) as unknown as typeof fetch;
}

test("gold gap: Kalshi's settlements are read newest first, one small request each, and each is set against the future at the minute it settled", async () => {
  const asked: string[] = [];
  const fetchImpl = gapFetch(GOLD_SETTLED, GOLD_MINUTES, asked);
  // the three newest that closed after Friday 11 AM New York, as of Monday 11 AM
  const three = await readSettlements("KXGOLDH", { afterMs: Date.UTC(2026, 10, 27, 16), beforeMs: NOW, max: 3, fetchImpl });
  assert.deepEqual(three.settled, [
    { event: "KXGOLDH-26NOV2920", atMs: Date.UTC(2026, 10, 30, 1), value: 3690.5 },
    { event: "KXGOLDH-26NOV2919", atMs: Date.UTC(2026, 10, 30, 0), value: 3694.44 },
    { event: "KXGOLDH-26NOV2714", atMs: Date.UTC(2026, 10, 27, 19), value: 3641.98 },
  ]);
  // it stopped at the three asked for, with more to walk below 2 PM on Friday
  assert.deepEqual([three.ended, three.reachedMs, three.error], [false, Date.UTC(2026, 10, 27, 19), undefined]);
  const sec = (ms: number): number => ms / 1000;
  assert.deepEqual(asked, [
    `GET /trade-api/v2/markets?series_ticker=KXGOLDH&status=settled&min_close_ts=${sec(Date.UTC(2026, 10, 27, 16)) + 1}&max_close_ts=${sec(NOW)}&limit=1`,
    `GET /trade-api/v2/markets?series_ticker=KXGOLDH&status=settled&min_close_ts=${sec(Date.UTC(2026, 10, 27, 16)) + 1}&max_close_ts=${sec(Date.UTC(2026, 10, 30, 1)) - 1}&limit=1`,
    `GET /trade-api/v2/markets?series_ticker=KXGOLDH&status=settled&min_close_ts=${sec(Date.UTC(2026, 10, 27, 16)) + 1}&max_close_ts=${sec(Date.UTC(2026, 10, 30, 0)) - 1}&limit=1`,
  ]);
  // it stops where the listing has no more, and at what it was told is already in hand
  const all = await readSettlements("KXGOLDH", { afterMs: Date.UTC(2026, 10, 27, 16), beforeMs: NOW, max: 20, fetchImpl });
  assert.deepEqual([all.settled.length, all.ended, all.reachedMs], [5, true, Date.UTC(2026, 10, 27, 17)]);
  assert.deepEqual(await readSettlements("KXGOLDH", { afterMs: Date.UTC(2026, 10, 30, 1), beforeMs: NOW, max: 20, fetchImpl }), { settled: [], ended: true, reachedMs: NOW });
  assert.deepEqual((await readSettlements("KXGOLDD", { afterMs: 0, beforeMs: NOW, max: 2, fetchImpl })).settled, []);
  // a listing that answers with something other than what was asked for is not walked: a contract that closed after the instant asked about, or one with no value
  const wrong = (async () => new Response(JSON.stringify({ markets: [settledMarket({ event: "KXGOLDH-27JAN0110", atMs: NOW + 3_600_000, value: 3700 })] }), { status: 200 })) as unknown as typeof fetch;
  assert.deepEqual(await readSettlements("KXGOLDH", { afterMs: 0, beforeMs: NOW, max: 5, fetchImpl: wrong }), { settled: [], ended: true, reachedMs: NOW });
  const blank = (async () => new Response(JSON.stringify({ markets: [{ ...settledMarket({ event: "KXGOLDH-26NOV3010", atMs: NOW - 3_600_000, value: 1 }), expiration_value: "" }] }), { status: 200 })) as unknown as typeof fetch;
  assert.deepEqual((await readSettlements("KXGOLDH", { afterMs: NOW - 2 * 3_600_000, beforeMs: NOW, max: 5, fetchImpl: blank })).settled, []);
  // a request that fails ends the walk with what it has and says why; nothing is thrown
  assert.deepEqual(await readSettlements("KXGOLDH", { afterMs: 0, beforeMs: NOW, max: 5, fetchImpl: gapFetch([], [], [], { kalshi: 502 }) }), { settled: [], ended: false, reachedMs: NOW, error: "Kalshi answered 502 for the settled KXGOLDH contracts" });
  let n = 0;
  const twoThenDown = (async (u: string, i?: RequestInit) => ((n += 1) > 2 ? new Response("no", { status: 500 }) : fetchImpl(u, i))) as unknown as typeof fetch;
  const part = await readSettlements("KXGOLDH", { afterMs: 0, beforeMs: NOW, max: 5, fetchImpl: twoThenDown });
  assert.deepEqual([part.settled.map((x) => x.event), part.ended, part.reachedMs, part.error], [["KXGOLDH-26NOV2920", "KXGOLDH-26NOV2919"], false, Date.UTC(2026, 10, 30, 0), "Kalshi answered 500 for the settled KXGOLDH contracts"]);
  // turned away for asking too fast (as on 30 November 2026, with three copies of the service starting at once): the same request is put once more
  let turned = 0;
  const busyOnce = (async (u: string, i?: RequestInit) => ((turned += 1) === 1 ? new Response("slow down", { status: 429 }) : fetchImpl(u, i))) as unknown as typeof fetch;
  assert.equal((await readSettlements("KXGOLDH", { afterMs: 0, beforeMs: NOW, max: 2, fetchImpl: busyOnce, pauseMs: 1 })).settled.length, 2);
  const busy = (async () => new Response("slow down", { status: 429 })) as unknown as typeof fetch;
  assert.equal((await readSettlements("KXGOLDH", { afterMs: 0, beforeMs: NOW, max: 2, fetchImpl: busy, pauseMs: 1 })).error, "Kalshi answered 429 for the settled KXGOLDH contracts");

  // the future's one-minute history: finished minutes only, under this program's name
  asked.length = 0;
  const seven = Date.UTC(2026, 10, 30, 0);
  const live: Array<[number, number, number]> = [...GOLD_MINUTES, [seven + 60_000 + 37_000, 3712.4, 3712.9]];
  const minutes = await readMinutes(GOLD_FUTURE, seven - 180_000, seven + 120_000, { fetchImpl: gapFetch([], live, asked), base: "https://prices.test" });
  assert.deepEqual(asked, [`GET /v8/finance/chart/GCG27.CMX?interval=1m&period1=${sec(seven) - 180}&period2=${sec(seven) + 120}`]);
  assert.deepEqual([...minutes.keys()], [seven - 60_000, seven], "the minute still trading, stamped off the minute, is left out");
  // Kalshi's rule: the candle stamped 6:59 closes at 7:00:00. The 7 PM contract settled on 3,694.44 with the future at 3,720.40 and 3,719.80 either side of that instant
  assert.equal(priceAtMinute(minutes, seven), (3720.4 + 3719.8) / 2);
  assert.equal(priceAtMinute(new Map([[seven - 60_000, { open: 3719.2, close: 3720.4 }]]), seven), 3720.4);
  assert.equal(priceAtMinute(new Map([[seven, { open: 3719.8, close: 3709.7 }]]), seven), 3719.8);
  assert.equal(priceAtMinute(minutes, seven + 3_600_000 * 5), null, "a minute that did not trade gives no price");
  await assert.rejects(readMinutes(GOLD_FUTURE, seven, seven, { fetchImpl: gapFetch([], [], [], { minutes: 429 }), base: "https://prices.test" }), /^Error: GCG27\.CMX: the price source answered 429 for its one-minute prices$/);
});

test("gold gap: the middle of the last five settlements, brought to now along the line it closes on; none on fewer than three or on old ones", () => {
  const month = { symbol: GOLD_FUTURE, expiryMs: FEB };
  const sample = (hoursAgo: number, ratio: number): GapSample => ({ event: `E${hoursAgo}`, atMs: NOW - hoursAgo * 3_600_000, value: 3690 * ratio, future: 3690, ratio });
  // five an hour apart: the middle one, and how far the furthest sits from it
  const five = gapFrom([sample(1, 0.99291), sample(2, 0.9931), sample(3, 0.99309), sample(4, 0.99278), sample(5, 0.99281), sample(6, 0.97)], month, NOW);
  assert.ok(five && five.samples === GAP_WANT && five.symbol === GOLD_FUTURE && five.closesAtMs === FEB && five.newestAt === iso(NOW - 3_600_000));
  assert.ok(Math.abs(five.ratio - 0.99291) < 0.00001 && Math.abs(five.spread - 0.00019) < 0.00002, `${five.ratio} ± ${five.spread}`);
  // the sixth, older and far off, is not among the five; one bad print among them moves the middle by nothing much
  const bad = gapFrom([sample(1, 0.99291), sample(2, 0.9931), sample(3, 0.975), sample(4, 0.99278), sample(5, 0.99281)], month, NOW);
  assert.ok(bad && Math.abs(bad.ratio - 0.99281) < 0.00004 && bad.spread > 0.017, "the band widens by how far the samples sit apart");
  // the gap closes with time: Friday's 0.72% under is 0.69% under by Sunday evening, which is what Sunday's own settlements said (0.69%)
  assert.ok(Math.abs(gapRatioAt(0.99279, Date.UTC(2026, 10, 27, 17), Date.UTC(2026, 10, 30, 0), FEB) - 0.99304) < 0.00001);
  assert.equal(gapRatioAt(0.9931, NOW, FEB, FEB), 1);
  assert.equal(gapRatioAt(0.9931, NOW, FEB + 86_400_000, FEB), 1);
  assert.equal(gapRatioAt(0.9931, NOW, NOW, FEB), 0.9931);
  assert.equal(gapRatioAt(0.9931, FEB + 1, FEB + 2, FEB), 0.9931, "past the future's own month nothing is moved");
  // fewer than three, or three that are too old, give no gap
  assert.equal(GAP_MIN, 3);
  assert.equal(gapFrom([sample(1, 0.993), sample(2, 0.993)], month, NOW), null);
  assert.ok(gapFrom([sample(94, 0.993), sample(95, 0.993), sample(96, 0.993)], month, NOW));
  assert.equal(gapFrom([sample(95, 0.993), sample(96, 0.993), sample(97, 0.993)], month, NOW), null);
  assert.equal(GAP_MAX_AGE_MS, 96 * 3_600_000);
  assert.equal(gapFrom([sample(-1, 0.993), sample(1, 0.993), sample(2, 0.993)], month, NOW), null, "a settlement stamped after now is not one");
  // what the gap adds to the band: how far the samples sat from their middle, and half of what the closing rule moves the price by to settlement
  assert.equal(gapAllowance({ gap: null }, NOW + 86_400_000, NOW), 0);
  assert.equal(gapAllowance({}, NOW + 86_400_000, NOW), 0);
  assert.ok(Math.abs(gapAllowance({ gap: GOLD_GAP }, NOW, NOW) - 0.0002) < 1e-12);
  const monthOn = gapAllowance({ gap: GOLD_GAP }, NOW + 31 * 86_400_000, NOW);
  assert.ok(monthOn > 0.0002 + 0.0016 && monthOn < 0.0002 + 0.0018, `a month on ${monthOn}`);
});

test("gold gap kept up: measured on the first reading, asked for again only when a settlement can be new, and started again when the futures month changes", async () => {
  const asked: string[] = [];
  const settled = [...GOLD_SETTLED];
  const minutes = [...GOLD_MINUTES];
  const gold = assetSpec("gold");
  const keeper = new GapKeeper(gold, { fetchImpl: gapFetch(settled, minutes, asked), prices: { base: "https://prices.test" } });
  const hits = (needle: string): number => asked.filter((a) => a.includes(needle)).length;
  assert.equal(keeper.current(GOLD_FUTURE, NOW), null);
  assert.match(keeper.why(NOW), /^Kalshi settles gold on an index that is not the future read here, and the gap between the two has not been measured: none of Kalshi's settlements in the last 4 days could be set against the future's price at the same minute, and 3 are needed\. No fair price is given until it is measured\.$/);

  // Monday 11 AM: seven settlements in the last four days, one in a minute the future did not trade; the five newest of the rest are used
  await keeper.refresh(NOW);
  const gap = keeper.current(GOLD_FUTURE, NOW);
  assert.ok(gap && gap.samples === 5 && gap.newestAt === "2026-11-30T01:00:00.000Z" && gap.closesAtMs === FEB);
  // 0.9929 to 0.9931 as measured, each brought to Monday 11 AM: the index 0.69% under the future, $25.16 on 3,668.50
  assert.ok(Math.abs(gap.ratio - 0.993142) < 0.000005, `ratio ${gap.ratio}`);
  assert.ok(Math.abs(3668.5 * (1 - gap.ratio) - 25.16) < 0.02);
  assert.ok(Math.abs(gap.spread - 0.000255) < 0.00001, `spread ${gap.spread}`);
  assert.equal(keeper.current("GCZ26.CMX", NOW), null, "a gap is against the month it was measured on, and no other");
  assert.ok(asked.every((a) => a.startsWith("GET ")));
  assert.deepEqual([hits("KXGOLDH"), hits("KXGOLDD"), hits("interval=1m")], [8, 1, 1]);
  assert.deepEqual(keeper.state(NOW), { future: GOLD_FUTURE, measured: true, indexOverFuture: 0.993141, settlementsUsed: 5, newestSettlement: "2026-11-30T01:00:00.000Z", newest: { event: "KXGOLDH-26NOV2920", settledOn: 3690.5, future: 3716.85 }, widestFromMiddle: 0.000256, reads: 1, lastError: undefined });

  // the next readings ask nothing: no settlement can be new until a quarter past the hour
  asked.length = 0;
  for (const min of [1, 5, 14]) await keeper.refresh(NOW + min * 60_000);
  assert.deepEqual(asked, []);
  // a quarter past: asked, and the 11 AM contract is not there yet (its minute's futures price runs ten minutes behind), so it is asked for again five minutes on
  const eleven = NOW;
  settled.push({ event: "KXGOLDH-26NOV3011", atMs: eleven, value: 3646.91, before: null, at: null });
  await keeper.refresh(NOW + 15 * 60_000);
  assert.deepEqual([hits("KXGOLDH"), hits("interval=1m")], [2, 1]);
  assert.equal(keeper.current(GOLD_FUTURE, NOW + 15 * 60_000)?.newestAt, "2026-11-30T01:00:00.000Z");
  await keeper.refresh(NOW + 17 * 60_000);
  assert.equal(hits("KXGOLDH"), 2, "not before five minutes are up");
  minutes.push([eleven - 60_000, 3672.0, 3672.4], [eleven, 3672.2, 3671.0]);
  await keeper.refresh(NOW + 20 * 60_000);
  const next = keeper.current(GOLD_FUTURE, NOW + 20 * 60_000);
  assert.deepEqual([next?.samples, next?.newestAt], [5, iso(eleven)]);
  assert.ok(next && Math.abs(next.ratio - 0.99314) < 0.00006, `ratio ${next?.ratio}`);
  // with the newest in hand nothing is asked until a quarter past the next hour
  asked.length = 0;
  for (const min of [21, 40, 59, 74]) await keeper.refresh(NOW + min * 60_000);
  assert.deepEqual(asked, []);
  await keeper.refresh(NOW + 75 * 60_000);
  assert.ok(hits("KXGOLDH") > 0);

  // a read that fails: said, tried again in five minutes, and the gap in hand goes on serving
  const failing = new GapKeeper(gold, { fetchImpl: gapFetch(settled, minutes, [], { kalshi: 503 }) });
  await failing.refresh(NOW);
  assert.equal(failing.lastError, "Kalshi answered 503 for the settled KXGOLDH contracts");
  assert.equal(failing.current(GOLD_FUTURE, NOW), null);
  assert.match(failing.why(NOW), /has not been measured: the last read of Kalshi's settlement values and of the future's one-minute prices failed\. No fair price is given until it is measured\.$/);
  const noMinutes = new GapKeeper(gold, { fetchImpl: gapFetch(settled, minutes, [], { minutes: 500 }), prices: { base: "https://prices.test" } });
  await noMinutes.refresh(NOW);
  assert.equal(noMinutes.lastError, "GCG27.CMX: the price source answered 500 for its one-minute prices");
  assert.equal(noMinutes.current(GOLD_FUTURE, NOW), null);

  // a read cut short after two settlements: the two are kept, a minute on the walk goes on below them, and the gap is measured without starting again
  const cut: string[] = [];
  let left = 2;
  const inner = gapFetch(GOLD_SETTLED, GOLD_MINUTES, cut);
  const short = new GapKeeper(gold, { fetchImpl: (async (u: string, i?: RequestInit) => (String(u).includes("status=settled") && (left -= 1) === -1 ? new Response("no", { status: 500 }) : inner(u, i))) as unknown as typeof fetch, prices: { base: "https://prices.test" } });
  await short.refresh(NOW);
  assert.deepEqual([short.current(GOLD_FUTURE, NOW), short.lastError, short.state(NOW).newest], [null, "Kalshi answered 500 for the settled KXGOLDH contracts", { event: "KXGOLDH-26NOV2920", settledOn: 3690.5, future: 3716.85 }]);
  assert.match(short.why(NOW), /the last read of Kalshi's settlement values and of the future's one-minute prices failed/);
  cut.length = 0;
  await short.refresh(NOW + 30_000);
  assert.equal(cut.length, 0, "not before a minute is up");
  await short.refresh(NOW + 60_000);
  // one request finds nothing newer than the two in hand; the rest walk on from Sunday 7 PM downwards
  assert.ok(cut[0].endsWith(`min_close_ts=${Date.UTC(2026, 10, 30, 1) / 1000 + 1}&max_close_ts=${(NOW + 60_000) / 1000}&limit=1`), cut[0]);
  assert.ok(cut[1].endsWith(`max_close_ts=${Date.UTC(2026, 10, 30, 0) / 1000 - 1}&limit=1`), cut[1]);
  assert.deepEqual([short.current(GOLD_FUTURE, NOW + 60_000)?.samples, short.lastError], [5, ""]);
  assert.ok(Math.abs((short.current(GOLD_FUTURE, NOW)?.ratio ?? 0) - 0.993141) < 0.000002);

  // a print 5% from the future is the wrong minute or a bad print, not a gap
  const wild = new GapKeeper(gold, { fetchImpl: gapFetch([...GOLD_SETTLED.slice(0, 4), { event: "KXGOLDH-26NOV2920", atMs: Date.UTC(2026, 10, 30, 1), value: 3530.5 }], GOLD_MINUTES, []), prices: { base: "https://prices.test" } });
  await wild.refresh(NOW);
  assert.deepEqual([wild.current(GOLD_FUTURE, NOW)?.samples, wild.current(GOLD_FUTURE, NOW)?.newestAt], [4, "2026-11-27T18:00:00.000Z"]);

  // the samples age out: with nothing settled since Monday 1 AM UTC, Friday's are gone by Tuesday afternoon and the gap with them
  const idle = new GapKeeper(gold, { fetchImpl: gapFetch(GOLD_SETTLED, GOLD_MINUTES, []), prices: { base: "https://prices.test" } });
  await idle.refresh(NOW);
  assert.ok(idle.current(GOLD_FUTURE, NOW + 24 * 3_600_000));
  assert.equal(idle.current(GOLD_FUTURE, NOW + 30 * 3_600_000), null);
  assert.match(idle.why(NOW + 30 * 3_600_000), /: only 2 of Kalshi's settlements in the last 4 days could be set against the future's price at the same minute, and 3 are needed\./);

  // 22 January 2027: the active month is April. What was measured against February is dropped and measured again against April
  const JAN22 = et(2027, 1, 22, 11);
  const later = [3, 2, 1].map((h) => ({ event: `KXGOLDH-27JAN22${String(11 - h).padStart(2, "0")}`, atMs: JAN22 - h * 3_600_000, value: 3900 - h }));
  const rolled: string[] = [];
  const both = new GapKeeper(gold, {
    fetchImpl: (async (input: string, init?: RequestInit) => {
      const url = String(input);
      rolled.push(url);
      const hit = settledAnswer(url, { KXGOLDH: [...GOLD_SETTLED, ...later] });
      if (hit) return hit;
      const symbol = decodeURIComponent(/chart\/([^?]+)/.exec(url)?.[1] ?? "");
      const rows: Array<[number, number, number]> = symbol === "GCJ27.CMX" ? later.map((g) => [g.atMs, g.value / 0.985, g.value / 0.985]) : symbol === GOLD_FUTURE ? GOLD_MINUTES : [];
      return chartFetch({ [symbol]: { price: 1, atMs: 1, minutes: rows } })(url, init);
    }) as unknown as typeof fetch,
    prices: { base: "https://prices.test" },
  });
  await both.refresh(NOW);
  assert.equal(both.current(GOLD_FUTURE, NOW)?.samples, 5);
  await both.refresh(JAN22);
  assert.equal(both.current(GOLD_FUTURE, JAN22), null);
  const april = both.current("GCJ27.CMX", JAN22);
  assert.ok(april && april.samples === 3 && april.closesAtMs === et(2027, 4, 1, 0) && Math.abs(april.ratio - 0.985) < 0.0001, JSON.stringify(april));
  assert.ok(rolled.some((u) => u.includes("/chart/GCJ27.CMX?interval=1m")));
});

test("gold on a reading and on the page: the gap is shown with the price, and with no gap measured gold is listed with no fair price and the reason", async () => {
  // a GLD option feed as well, so gold is graded end to end
  const source: OptionSource = { kind: "feed", label: "a test feed", read: async (want) => (want.symbol === "SPX" ? [todayChain(NOW - 600_000)] : want.symbol === "GLD" ? [{ symbol: "GLD", root: "GLD", expiryMs: CLOSE, asOfMs: NOW - 600_000, spot: 338.2, rows: [300, 310, 320, 325, 330, 335, 340, 345, 350, 360, 370].flatMap((k) => { const c = black76Call(338.2, k, 0.16, 5 / 8760); const pp = c - 338.2 + k; return [{ strike: k, type: "C" as const, bid: Math.max(0.01, c - 0.02), ask: c + 0.02 }, { strike: k, type: "P" as const, bid: Math.max(0.01, pp - 0.02), ask: pp + 0.02 }]; }) }] : []) };
  const w = world(false);
  const level = (k: number, bid: string, ask: string) => market("KXGOLDD-26NOV30", `T${k}`, { strike_type: "greater", floor_strike: k, close_time: iso(et(2026, 11, 30, 17)), yes_sub_title: `$${k.toLocaleString("en-US")} or above`, yes_bid_dollars: bid, yes_ask_dollars: ask, yes_bid_size_fp: "200.00", yes_ask_size_fp: "200.00", rules_primary: `If the close price of the 1-minute candlestick for gold on November 30, 2026 at 5:00 PM EST is above ${k} USD/t.oz, then the market resolves to Yes.` });
  // Kalshi's ladder centred on 3,643, where the index stands; the future is at 3,668.50
  w.markets.KXGOLDD = [level(3620, "0.7600", "0.7900"), level(3630, "0.6600", "0.6800"), level(3640, "0.5400", "0.5600"), level(3650, "0.4100", "0.4300"), level(3660, "0.2900", "0.3100"), level(3670, "0.1900", "0.2100")];
  const c = collectorOf(w, { source });
  const d = await c.collectOnce();
  const gold = d.assets[2];
  const l = gold.ladders[0];
  assert.ok(l.forward !== null && Math.abs(l.forward - 3643.3) < 0.15, `forward ${l.forward}`);
  assert.ok(l.kalshiMiddle !== null && Math.abs(l.kalshiMiddle - 3642.5) < 2, `Kalshi's middle ${l.kalshiMiddle}`);
  assert.deepEqual([l.noFair, l.notGraded, l.gap?.samples], [null, null, 5]);
  const at3640 = l.rows.find((r) => r.lower === 3640);
  // against the index the 3,640 level is a little better than even, as Kalshi has it, and nothing on the ladder stands outside its band
  assert.ok(at3640?.fair && at3640.fair.p > 0.5 && at3640.fair.p < 0.6, `fair ${at3640?.fair?.p}`);
  assert.ok(l.rows.every((r) => r.fair && !r.buy && !r.sell) && l.score !== null);
  assert.equal(d.standouts.filter((s) => s.asset === "gold").length, 0);
  // the same ladder against the future on its own, as it was before the gap was measured: 3,640 would be worth over 75 cents, and the ladder is not graded because Kalshi's own middle is $25 away
  const bare = gradeLadder(assetSpec("gold"), w.markets.KXGOLDD && laddersFromMarkets(assetSpec("gold"), assetSpec("gold").series[2], w.markets.KXGOLDD, 0.07, NOW)[0], goldRef(3668.5, { ...GOLD_GAP, ratio: 1, spread: 0 }), [gldSmile], NOW);
  assert.ok((bare.rows.find((r) => r.lower === 3640)?.fair?.p ?? 0) > 0.75);
  assert.equal(bare.notGradedFor, "standIn");
  const body = renderMacroBody(d);
  const t = text(body);
  assert.match(t, /Price 3,668\.50 the COMEX gold future for Feb 27, the active month · printed/);
  assert.match(t, /Kalshi's index 25\.16 under \(0\.69%\) against this future, measured · the middle of Kalshi's last 5 settlements, newest Sun, Nov 29, 8:00 PM ET · none more than 0\.03% from it/);
  assert.match(t, /Expected at settlement 3,643\.\d\d · Kalshi's own prices put the middle at 3,64\d\.\d\d/);
  assert.match(t, /The expected value is worked from COMEX gold future, Feb 27, moved by the measured gap to Kalshi's index as it will stand at settlement: 25\.06 under \(0\.68%\)/);
  // the page's own account of gold says what was measured, and no longer says the index follows the future
  const help = text(c.page({ operator: true }) ?? "");
  assert.match(help, /Gold\. Kalshi settles on Pyth(&#39;|')s 1-ounce gold index, which is not a futures price: over the week of 23 November 2026 it sat 0\.7% to 0\.8% under the active COMEX gold future/);
  assert.match(help, /With fewer than 3 settlements in the last 4 days to measure it from, gold gets no fair price\./);
  assert.ok(!/follows the active COMEX gold future/.test(help));
  // the stored line carries the gap beside the price
  const stored = storedReading(d) as { markets: Array<{ id: string; price: { symbol: string; gap?: number } | null }> };
  assert.deepEqual(stored.markets.map((m) => [m.id, m.price?.symbol ?? null, m.price?.gap ?? null]), [["sp500", "^GSPC", null], ["nasdaq100", null, null], ["gold", GOLD_FUTURE, 0.993141], ["oil", null, null]]);

  // Kalshi's settled listing answers nothing: the future is still shown, and gold has no fair price, with the reason once on its line and under its ladder
  const w2 = world(false);
  w2.markets.KXGOLDD = w.markets.KXGOLDD;
  w2.settled = {};
  const log: string[] = [];
  const c2 = collectorOf(w2, { source, log });
  const d2 = await c2.collectOnce();
  const g2 = d2.assets[2];
  assert.deepEqual([g2.reference?.read.price, g2.reference?.gap, g2.ladders[0].forward, g2.ladders[0].swingFrom, g2.ladders[0].rows.filter((r) => r.fair).length], [3668.5, null, null, null, 0]);
  assert.equal(d2.standouts.filter((s) => s.asset === "gold").length, 0);
  const body2 = renderMacroBody(d2);
  const t2 = text(body2).replace(/&#39;/g, "'");
  assert.match(t2, /Gold 3,668\.50 no fair price: the gap to Kalshi's index is not measured · 1 ladder/);
  assert.match(t2, /Kalshi's index gap not measured the index is not this future, so no fair price is given until it is/);
  assert.match(t2, /Kalshi settles gold on an index that is not the future read here, and the gap between the two has not been measured: none of Kalshi's settlements in the last 4 days could be set against the future's price at the same minute, and 3 are needed\. No fair price is given until it is measured\./);
  const row2 = rowPayload(d2, "KXGOLDD-26NOV30-T3640");
  assert.deepEqual([row2?.reference, row2?.fair, row2?.graded], [null, null, false]);
  assert.match(row2?.notGraded ?? "", /the gap between the two has not been measured/);
  assert.deepEqual(log.filter((x) => /the gap between/.test(x)), ["[indexes] Gold: the gap between Kalshi's settlement index and the future is not measured; no fair price until it is"]);
  const health = (c2.health().markets as Record<string, { settlementGap?: Record<string, unknown> }>).gold.settlementGap;
  assert.deepEqual([health?.future, health?.measured, health?.settlementsUsed], [GOLD_FUTURE, false, 0]);
  // and the log says once when it is measured
  const log1: string[] = [];
  const c3 = collectorOf(w, { source, log: log1 });
  await c3.collectOnce();
  await c3.collectOnce();
  assert.deepEqual(log1.filter((x) => /the gap between/.test(x)), ["[indexes] Gold: the gap between Kalshi's settlement index and the future is measured against GCG27.CMX (index 0.993141 of the future over 5 settlements, newest 2026-11-30T01:00:00.000Z)"]);
});

test("clean score: how tight and deep Kalshi's book is and how well the fair price is pinned; the cleanest row, and what Launch sends by default", () => {
  const fair = (p: number, lo: number, hi: number, beyond = false) => ({ p, lo, hi, beyond });
  // 38 bid, 40 offered: 2 cents wide of 10 (0.8); 120 at the thinner side of 500 (0.24); a band 6 cents wide of 10 (0.4)
  assert.equal(cleanScore({ bidCents: 38, askCents: 40, bidQty: 120, askQty: 150 }, fair(0.39, 0.36, 0.42)), 49);
  assert.equal(cleanScore({ bidCents: 49, askCents: 50, bidQty: 900, askQty: 600 }, fair(0.5, 0.495, 0.505)), 93);
  assert.equal(cleanScore({ bidCents: 30, askCents: 45, bidQty: 2, askQty: 3 }, fair(0.4, 0.3, 0.5)), 0);
  // not scored: one side missing, less than one contract on a side, a fair price within 5 cents of an end, past the option strikes, no fair price
  assert.equal(cleanScore({ bidCents: 0, askCents: 40, bidQty: 0, askQty: 150 }, fair(0.39, 0.36, 0.42)), null);
  assert.equal(cleanScore({ bidCents: 38, askCents: 100, bidQty: 120, askQty: 0 }, fair(0.39, 0.36, 0.42)), null);
  assert.equal(cleanScore({ bidCents: 38, askCents: 40, bidQty: 0.3, askQty: 150 }, fair(0.39, 0.36, 0.42)), null);
  assert.equal(cleanScore({ bidCents: 2, askCents: 4, bidQty: 120, askQty: 150 }, fair(0.03, 0.02, 0.04)), null);
  assert.equal(cleanScore({ bidCents: 96, askCents: 98, bidQty: 120, askQty: 150 }, fair(0.97, 0.96, 0.98)), null);
  assert.equal(cleanScore({ bidCents: 38, askCents: 40, bidQty: 120, askQty: 150 }, fair(0.39, 0.36, 0.42, true)), null);
  assert.equal(cleanScore({ bidCents: 38, askCents: 40, bidQty: 120, askQty: 150 }, null), null);

  const sp = assetSpec("sp500");
  const smile = smileOf(todayChain());
  // prices near fair: the row with the most pinned fair price and the same book as its neighbours is the cleanest, and it is what Launch sends
  const quiet = gradeLadder(sp, spLadder(), spRef(), [smile], NOW);
  const scored = quiet.rows.filter((r) => r.clean !== null);
  assert.deepEqual(scored.map((r) => r.lower), [7250, 7275, 7300, 7325], "the four rows with a fair price over 5 cents");
  const top = scored.reduce((x, r) => ((r.clean as number) > (x.clean as number) ? r : x));
  assert.deepEqual([quiet.cleanest, quiet.pick], [top.ticker, top.ticker]);
  for (const r of scored) assert.equal(r.clean, cleanScore(r, r.fair));
  // a row outside its band is what Launch sends, whatever its score; the cleanest is still marked
  const moved = gradeLadder(sp, spLadder({ 7325: ["0.1000", "0.1200", "120.00", "400.00"] }), spRef(), [smile], NOW);
  assert.equal(moved.pick, `${EVENT}-B7337`);
  assert.notEqual(moved.cleanest, null);
  // unless it is outside by less than the page lists
  const strict = gradeLadder(sp, spLadder({ 7325: ["0.1000", "0.1200", "120.00", "400.00"] }), spRef(), [smile], NOW, { minPastBandCents: 50 });
  assert.equal(strict.pick, strict.cleanest);
  // a ladder where every book is wide: its rows are scored, none is called the cleanest, and Launch has nothing to send until a row is picked by hand
  const wide: Record<number, [string, string, string, string]> = { 7250: ["0.0100", "0.4000", "120.00", "150.00"], 7275: ["0.0500", "0.6000", "120.00", "150.00"], 7300: ["0.1500", "0.7000", "120.00", "150.00"], 7325: ["0.0500", "0.6000", "120.00", "150.00"] };
  const loose = gradeLadder(sp, spLadder(wide), spRef(), [smile], NOW);
  const looseScores = loose.rows.map((r) => r.clean).filter((x): x is number => x !== null);
  assert.ok(loose.notGraded === null && looseScores.length === 4 && looseScores.every((x) => x < CLEAN_MIN_PICK), `scores ${looseScores.join(" ")}`);
  assert.deepEqual([loose.cleanest, loose.pick], [null, null]);
  assert.ok(scored.every((r) => (r.clean as number) >= CLEAN_MIN_PICK) && CLEAN_MIN_PICK === 40);
  // with two rows outside, the one worth more dollars at its size
  const two = gradeLadder(sp, spLadder({ 7325: ["0.1000", "0.1200", "120.00", "400.00"], 7250: ["0.1900", "0.2200", "60.00", "150.00"] }), spRef(), [smile], NOW);
  const dollars = two.rows.flatMap((r) => [r.buy, r.sell]).filter((x): x is Standout => x !== null).sort((x, y) => y.dollarsAtSize - x.dollarsAtSize);
  assert.equal(two.pick, dollars[0].ticker);
});

test("a price with less than one contract behind it is not a price: not a standout, not scored, shown dimmed and marked", async () => {
  const sp = assetSpec("sp500");
  const smile = smileOf(todayChain());
  // the 7,325 bracket offered at 12 cents, eleven under fair, for three tenths of a contract
  const thin = gradeLadder(sp, spLadder({ 7325: ["0.1000", "0.1200", "120.00", "0.30"] }), spRef(), [smile], NOW);
  const row = thin.rows.find((r) => r.lower === 7325);
  assert.ok(row?.fair && row.askQty === 0.3 && row.buy === null && row.clean === null);
  assert.equal(thin.rows.filter((r) => r.buy || r.sell).length, 0);
  // one whole contract is a price
  assert.ok(gradeLadder(sp, spLadder({ 7325: ["0.1000", "0.1200", "120.00", "1.00"] }), spRef(), [smile], NOW).rows.find((r) => r.lower === 7325)?.buy);

  const w = world(false);
  w.markets.KXINX = todayMarkets({ 7325: ["0.1000", "0.1200", "120.00", "0.30"] });
  const c = collectorOf(w);
  const d = await c.collectOnce();
  assert.equal(d.standouts.length, 0);
  const page = c.page({ operator: true }) ?? "";
  assert.ok(page.includes('<b>10</b> / <span class="dim">12</span><small>120 × no size</small>'), "the offer is dimmed and its size is not written as 0");
  assert.match(page, new RegExp(`data-id="${EVENT}-B7337"[^>]*>(?:(?!</tr>).)*?no offer on the book(?:(?!</tr>).)*?no size on one side`), "it is not a price to quote inside, and the score says why");
  assert.ok(!new RegExp(`data-id="${EVENT}-B7337"[^>]*>(?:(?!</tr>).)*?under the band`).test(page), "and it is not marked outside the band");
  assert.ok(!/ × 0</.test(page), "no size is written as 0 beside a price");
});

test("a ladder with nothing clean enough: no row is marked cleanest, Launch waits for a row to be picked, and the strip says why", async () => {
  const w = world(false);
  w.markets.KXINX = todayMarkets({ 7250: ["0.0100", "0.4000"], 7275: ["0.0500", "0.6000"], 7300: ["0.1500", "0.7000"], 7325: ["0.0500", "0.6000"] });
  const c = collectorOf(w);
  const d = await c.collectOnce();
  assert.deepEqual([d.cleanest, d.standouts.length, d.assets[0].ladders[0].pick], [null, 0, null]);
  const page = c.page({ operator: true }) ?? "";
  assert.ok(page.includes(`<section data-ladder="${EVENT}" data-pick="">`));
  assert.ok(page.includes(`<button type="button" class="go" data-ladder="${EVENT}" disabled>Launch</button><span class="picklabel">no contract scores 40 or more: pick a row to send it</span>`));
  assert.equal(page.split(/<tr class="[^"]*\bbest\b/).length - 1, 0);
  assert.equal(page.split(`class="use" data-id="`).length - 1, 4, "every row with a fair price can still be picked by hand");
  assert.match(text(page), /Cleanest now – no contract scores 40 or more/);
  assert.equal(rowPayload(d, `${EVENT}-B7312`)?.clean, d.assets[0].ladders[0].rows.find((r) => r.lower === 7300)?.clean, "the score itself is still handed over");
});

test("options that settle in the morning: the ladder, the page and what an engine is handed all say so", async () => {
  const sp = assetSpec("sp500");
  const view = gradeLadder(sp, spLadder(), spRef(), [{ ...smileOf(todayChain()), morning: true }], NOW);
  assert.equal(view.optionsMorning, true);
  const c = collectorOf(world());
  const d = await c.collectOnce();
  assert.ok(!renderMacroBody(d).includes("opening prices"));
  const morning = { ...d, assets: d.assets.map((a) => ({ ...a, ladders: a.ladders.map((l) => (l.event === EVENT ? { ...l, optionsMorning: true } : l)) })) };
  const body = text(renderMacroBody(morning));
  assert.match(body, /swing is from the options settling Mon, Nov 30, 4:00 PM ET, which settle on that morning's opening prices and not at the close this contract names, quoted Mon, Nov 30, 10:50 AM ET/);
  assert.equal(rowPayload(morning, TICKER)?.fair?.optionsSettleInTheMorning, true);
  assert.equal(rowPayload(d, TICKER)?.fair?.optionsSettleInTheMorning, false);
});

/* ---- how long a price outside its band lasts ---- */

const standout = (ticker: string, side: "buy" | "sell", past: number, qty: number): Standout => ({ asset: "sp500", event: EVENT, settlesAt: iso(CLOSE), ticker, label: ticker, side, priceCents: 12, qty, fairCents: 20, bandLoCents: 18, bandHiCents: 22, feeCents: 0.74, pastBandCents: past, pastFairCents: past + 2, dollarsAtSize: (past * qty) / 100, offsetPer1000: -1, confirmed: true });

test("runs: one contract outside its band on one side, reading after reading; a single reading is not counted", () => {
  const open = new Map<string, OpenRun>();
  const t0 = NOW;
  assert.deepEqual(stepRuns(open, [standout("A", "buy", 1.2, 400), standout("B", "sell", 0.8, 50)], t0), []);
  assert.deepEqual(stepRuns(open, [standout("A", "buy", 2.5, 300)], t0 + 60_000), [], "B stood out once: dropped, not counted");
  assert.deepEqual([...open.keys()], ["A|buy"]);
  assert.equal(summariseEpisodes([], open, t0 + 60_000).open, 1);
  assert.deepEqual(stepRuns(open, [standout("A", "buy", 0.9, 350), standout("A", "sell", 0.6, 10)], t0 + 120_000), [], "the other side of the same contract is its own run");
  const ended = stepRuns(open, [], t0 + 180_000);
  assert.deepEqual(ended, [{ ticker: "A", asset: "sp500", label: "A", side: "buy", startedAt: iso(t0), endedAt: iso(t0 + 120_000), cycles: 3, seconds: 120, peakPastBandCents: 2.5, minQty: 300 }]);
  assert.equal(open.size, 0);

  const more = [...ended, { ...ended[0], ticker: "C", seconds: 600, endedAt: iso(t0 + 900_000) }, { ...ended[0], ticker: "D", seconds: 60, endedAt: iso(t0 - 2 * 86_400_000) }];
  const sum = summariseEpisodes(more, open, t0 + 1_000_000);
  assert.deepEqual([sum.count, sum.medianSeconds, sum.longestSeconds, sum.open], [2, 120, 600, 0], "the last 24 hours only");
  assert.equal(sum.latest[0].ticker, "C");
  assert.deepEqual(summariseEpisodes([], open, t0), { count: 0, medianSeconds: null, longestSeconds: null, open: 0, latest: [] });
});

/* ---- a whole reading ---- */

interface World {
  markets: Record<string, RawMacroMarket[]>;
  books: Record<string, { yes: Array<[string, string]>; no: Array<[string, string]> }>;
  prices: Record<string, TestPrice | number>;
  /** Kalshi's settled contracts by series, for the gap between its gold index and the future */
  settled?: Record<string, Array<{ event: string; atMs: number; value: number }>>;
  asked: string[];
}

function worldFetch(w: World): typeof fetch {
  const chart = chartFetch(w.prices);
  return (async (input: string, init?: RequestInit) => {
    const url = String(input);
    w.asked.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/v8/finance/chart/")) return chart(url, init);
    const book = /\/markets\/([^/?]+)\/orderbook/.exec(url);
    if (book) {
      const b = w.books[decodeURIComponent(book[1])];
      return b ? new Response(JSON.stringify({ orderbook_fp: { yes_dollars: b.yes, no_dollars: b.no } }), { status: 200 }) : new Response("{}", { status: 404 });
    }
    const series = /\/series\/([^/?]+)/.exec(url);
    if (series) return new Response(JSON.stringify({ series: { ticker: series[1], fee_type: "quadratic", fee_multiplier: 1 } }), { status: 200 });
    const settled = settledAnswer(url, w.settled ?? {});
    if (settled) return settled;
    const list = /\/markets\?series_ticker=([^&]+)/.exec(url);
    if (list) return new Response(JSON.stringify({ markets: w.markets[decodeURIComponent(list[1])] ?? [], cursor: "" }), { status: 200 });
    throw new Error(`unexpected address ${url}`);
  }) as unknown as typeof fetch;
}

function spxSource(seen: Array<{ symbol: string; settles: string[] }> = [], clock: () => number = () => NOW): OptionSource {
  return {
    kind: "feed",
    label: "a test feed of S&P 500 options",
    read: async (want) => {
      seen.push({ symbol: want.symbol, settles: want.settleMs.map(iso) });
      if (want.symbol !== "SPX") return [];
      return [todayChain(clock() - 600_000)];
    },
  };
}

function collectorOf(w: World, over: { source?: OptionSource | null; clock?: () => number; written?: Array<{ path: string; data: string }>; log?: string[]; focusMinDollars?: number } = {}): MacroCollector {
  const dir = mkdtempSync(join(tmpdir(), "macro-collector-"));
  const written = over.written ?? [];
  return new MacroCollector({
    dataDir: dir,
    intervalSec: 60,
    storeEverySec: 120,
    // the worlds here are read at 11 AM with hours to go: the sheet is asked for every contract, not only the final hour's
    sheet: SHEET_EVERYTHING,
    optionSource: over.source === undefined ? spxSource([], over.clock) : over.source,
    fetchImpl: worldFetch(w),
    prices: { base: "https://prices.test" },
    clock: over.clock ?? (() => NOW),
    focusMinDollars: over.focusMinDollars,
    log: (line) => over.log?.push(line),
    keeper: { appendImpl: (path, data) => written.push({ path, data }) },
  });
}

const TICKER = `${EVENT}-B7337`;
function world(cheap = true): World {
  return {
    markets: {
      KXINX: todayMarkets(cheap ? { 7325: ["0.1000", "0.1200", "120.00", "400.00"] } : {}),
      KXGOLDD: [market("KXGOLDD-26NOV30", "T3700", { strike_type: "greater", floor_strike: 3700, yes_sub_title: "$3,700 or above", yes_bid_dollars: "0.3000", yes_ask_dollars: "0.3400", yes_bid_size_fp: "10.00", yes_ask_size_fp: "12.00", rules_primary: "If the price of gold is above 3700, then the market resolves to Yes." })],
    },
    // the live book: the offer the listing showed at 12 cents is 13 cents for 250 by the time it is read
    books: { [TICKER]: { yes: [["0.1000", "120.00"], ["0.0900", "300.00"]], no: [["0.8700", "250.00"], ["0.8500", "900.00"]] } },
    prices: { "^GSPC": { price: FWD, atMs: NOW - 60_000 }, "ESZ26.CME": { price: 7325, atMs: NOW - 600_000 }, "ESH27.CME": { price: 7398, atMs: NOW - 600_000 }, [GOLD_FUTURE]: { price: 3668.5, atMs: NOW - 600_000, minutes: GOLD_MINUTES } },
    settled: { KXGOLDH: GOLD_SETTLED },
    asked: [],
  };
}

test("a reading: every market read, the standout confirmed on the live order book, and only GET requests made", async () => {
  const w = world();
  const seen: Array<{ symbol: string; settles: string[] }> = [];
  const c = collectorOf(w, { source: spxSource(seen) });
  const d = await c.collectOnce();

  assert.deepEqual(d.assets.map((a) => [a.id, a.ladders.length, a.options.state]), [["sp500", 1, "read"], ["nasdaq100", 0, "none"], ["gold", 1, "failed"], ["oil", 0, "none"]]);
  assert.deepEqual(d.optionSource, { kind: "feed", label: "a test feed of S&P 500 options" });
  assert.deepEqual(seen.map((s) => s.symbol).sort(), ["GLD", "SPX"], "options are asked for only where Kalshi has a ladder open");
  assert.deepEqual(seen.find((s) => s.symbol === "SPX")?.settles, [iso(CLOSE)]);
  const sp = d.assets[0];
  assert.equal(sp.reference?.read.symbol, "^GSPC");
  assert.equal(sp.referenceAgeSec, 60);
  const gold = d.assets[2];
  // gold: the February future, and the value expected at settlement 0.69% under it, by Kalshi's last five settlements that had a futures price
  assert.deepEqual([gold.reference?.read.symbol, gold.reference?.read.price, gold.reference?.gap?.samples, gold.reference?.gap?.newestAt, gold.reference?.noForward], [GOLD_FUTURE, 3668.5, 5, "2026-11-30T01:00:00.000Z", undefined]);
  assert.ok(Math.abs((gold.reference?.gap?.ratio ?? 0) - 0.99314) < 0.00002, `ratio ${gold.reference?.gap?.ratio}`);
  assert.ok(Math.abs((gold.ladders[0].forward ?? 0) - 3668.5 * 0.99314) < 0.1 && gold.ladders[0].noFair === null && gold.ladders[0].rows[0].fair === null, "gold shows its ladder and the value expected at settlement, and no fair price without its options");

  assert.equal(d.standouts.length, 1);
  const s = d.standouts[0];
  assert.deepEqual([s.ticker, s.side, s.priceCents, s.qty, s.confirmed], [TICKER, "buy", 13, 250, true], "the price and size are the order book's, not the listing's");
  assert.ok(s.pastBandCents > 0.5 && Math.abs(s.dollarsAtSize - s.pastBandCents * 2.5) < 1e-9);
  assert.ok(w.asked.every((a) => a.startsWith("GET ")), "nothing is ever sent but reads");
  assert.equal(w.asked.filter((a) => a.includes("/orderbook")).length, 1);
  assert.ok(w.asked.filter((a) => a.includes("/v8/finance/chart/")).every((a) => a.includes("https://prices.test/")));

  // what an engine is handed for one contract
  const p = rowPayload(d, TICKER);
  assert.ok(p);
  assert.deepEqual([p.type, p.version, p.market, p.event, p.settlesAt], ["atticus.kalshi_fair", 1, "S&P 500", EVENT, iso(CLOSE)]);
  assert.deepEqual(p.kalshi, { bidCents: 10, askCents: 13, bidQty: 120, askQty: 250, feeTheta: 0.07, fromOrderBook: true });
  assert.deepEqual([p.reference?.symbol, p.reference?.price, p.reference?.forward], ["^GSPC", FWD, d.assets[0].ladders[0].forward]);
  assert.ok(p.fair && p.fair.bandLowCents <= p.fair.cents && p.fair.cents <= p.fair.bandHighCents && p.fair.optionsExpiry === iso(CLOSE) && !p.fair.beyondStrikes);
  assert.deepEqual([p.fair.optionsQuotedAt, p.fair.optionsSettleInTheMorning, p.graded, p.notGraded], [iso(NOW - 600_000), false, true, null]);
  assert.ok(typeof p.clean === "number" && p.clean > 0 && p.clean <= 100, `clean ${p.clean}`);
  assert.deepEqual(p.outside.map((o) => [o.side, o.priceCents, o.qty]), [["buy", 13, 250]]);
  assert.ok(p.offset && p.offset.contract === "Micro E-mini S&P 500 future (MES)" && p.offset.dollarsPerUnit === 5 && p.offset.per1000IfBought < 0);
  assert.equal(rowPayload(d, "KXINX-NOPE"), null);
  const other = rowPayload(d, `${EVENT}-B7312`);
  assert.ok(other && other.outside.length === 0 && !other.kalshi.fromOrderBook);
  // a contract with no fair price is handed over as not graded
  const goldRow = rowPayload(d, "KXGOLDD-26NOV30-T3700");
  assert.ok(goldRow && goldRow.fair === null && goldRow.graded === false && goldRow.clean === null);
  // the gap is handed over with the price, so an engine can see what the forward was worked through; the indexes carry none
  assert.deepEqual([goldRow.reference?.symbol, goldRow.reference?.price, goldRow.reference?.forward, goldRow.reference?.settlementGap?.settlementsUsed, goldRow.reference?.settlementGap?.newestSettlement], [GOLD_FUTURE, 3668.5, gold.ladders[0].forward, 5, "2026-11-30T01:00:00.000Z"]);
  assert.ok(Math.abs((goldRow.reference?.settlementGap?.indexOverPrice ?? 0) - 0.99314) < 0.00002 && Math.abs((goldRow.reference?.settlementGap?.widestFromMiddle ?? 0) - 0.00026) < 0.00002);
  assert.equal(p.reference?.settlementGap, null);
  // the reading as a whole: the cleanest contract on it, the limits it was graded under, and no reading-wide interest rate from one day of options
  assert.deepEqual([d.cleanest?.asset, d.cleanest?.event, d.cleanest?.ticker, d.cleanest?.settlesAt], ["sp500", EVENT, d.assets[0].ladders[0].cleanest, iso(CLOSE)]);
  assert.equal(d.cleanest?.score, d.assets[0].ladders[0].rows.find((r) => r.ticker === d.cleanest?.ticker)?.clean);
  assert.deepEqual([d.maxOptionAgeSec, d.maxPriceAgeSec, d.moneyRate], [2700, 1800, null]);
  assert.equal(d.assets[0].ladders[0].pick, TICKER, "Launch sends the contract outside its band");

  const h = c.health();
  assert.deepEqual([h.warm, h.cycles, h.optionSource, h.outsideBand, h.pricesNotAnswering], [true, 1, "feed", 1, 0]);
  assert.deepEqual((h.markets as Record<string, unknown>).sp500, { ladders: 1, price: "read", options: "read", seriesNotAnswering: 0 });
  // the health line carries gold's gap, so it can be checked on a deployed service with no key
  const goldHealth = (h.markets as Record<string, { settlementGap?: Record<string, unknown> }>).gold.settlementGap;
  assert.deepEqual([goldHealth?.future, goldHealth?.measured, goldHealth?.settlementsUsed, goldHealth?.newestSettlement, goldHealth?.reads, goldHealth?.lastError], [GOLD_FUTURE, true, 5, "2026-11-30T01:00:00.000Z", 1, undefined]);
  assert.deepEqual(goldHealth?.newest, { event: "KXGOLDH-26NOV2920", settledOn: 3690.5, future: 3716.85 });
});

test("a reading over time: the run is counted while it lasts, written when it ends, and the ladders are stored every few minutes", async () => {
  const w = world();
  let now = NOW;
  const written: Array<{ path: string; data: string }> = [];
  const c = collectorOf(w, { clock: () => now, written });
  const tick = async (ms: number) => {
    now += ms;
    for (const p of Object.values(w.prices)) if (typeof p !== "number") p.atMs += ms;
    return c.collectOnce();
  };
  await c.collectOnce();
  const second = await tick(60_000);
  assert.deepEqual([second.standouts.length, second.episodes.open, second.episodes.count], [1, 1, 0]);
  // the offer is lifted: the listing and the book both go back to 24 cents
  w.markets.KXINX = todayMarkets();
  w.books[TICKER] = { yes: [["0.2200", "120.00"]], no: [["0.7600", "150.00"]] };
  const third = await tick(60_000);
  assert.deepEqual([third.standouts.length, third.episodes.open, third.episodes.count, third.episodes.medianSeconds], [0, 0, 1, 60]);
  assert.deepEqual([third.episodes.latest[0].ticker, third.episodes.latest[0].cycles, third.episodes.latest[0].minQty], [TICKER, 2, 250]);

  const episodes = written.filter((x) => /episodes/.test(x.path));
  assert.equal(episodes.length, 1);
  assert.match(episodes[0].path, /2026-11-30/);
  const e = JSON.parse(episodes[0].data);
  assert.deepEqual([e.ticker, e.side, e.startedAt, e.endedAt, e.seconds], [TICKER, "buy", iso(NOW), iso(NOW + 60_000), 60]);

  // stored on the first reading and again two minutes on, not every minute
  const ladders = written.filter((x) => /ladders/.test(x.path));
  assert.equal(ladders.length, 2);
  const line = JSON.parse(ladders[0].data);
  assert.deepEqual([line.at, line.v, line.markets.length], [iso(NOW), 1, 4]);
  assert.deepEqual(line.markets[0].price, { symbol: "^GSPC", px: FWD, printedAt: iso(NOW - 60_000), carry: line.markets[0].price.carry });
  assert.equal(line.outside[0][0], TICKER);
  const stored = line.ladders.find((l: { e: string }) => l.e === EVENT);
  assert.equal(stored.rows.length, 8);
  // the line says for itself whether this reading graded the ladder, and the fee it was graded at: what the grading against settlements reads
  assert.deepEqual([stored.g, stored.fee], [1, 0.07]);
  const shown: MacroReport = { ...second, assets: second.assets.map((a) => ({ ...a, ladders: a.ladders.map((l) => ({ ...l, notGraded: "Within five minutes of settling: shown, not graded." })) })) };
  assert.ok(JSON.parse(JSON.stringify(storedReading(shown))).ladders.every((l: { g: number }) => l.g === 0), "a ladder shown and not graded is stored as not graded");
  const row = stored.rows.find((r: unknown[]) => r[0] === "B7337");
  assert.deepEqual(row.slice(0, 5), ["B7337", 10, 13, 120, 250]);
  assert.ok(row[6] < row[5] && row[5] < row[7]);
  assert.deepEqual(stored.rows[0].slice(5), [null, null, null], "a row past the option strikes is stored with no fair price");
  assert.deepEqual(JSON.parse(JSON.stringify(storedReading(third))).outside, []);
});

test("a reading with a source down: the markets that answer are still shown, and what failed is named", async () => {
  const w = world();
  w.prices["^GSPC"] = 503;
  w.prices["ESZ26.CME"] = 503;
  w.prices["ESH27.CME"] = 503;
  const failing: OptionSource = { kind: "tradier", label: "Tradier", read: async () => { throw new Error("the option source refused the token"); } };
  const c = collectorOf(w, { source: failing });
  const d = await c.collectOnce();
  assert.equal(d.assets[0].reference, null);
  assert.equal(d.assets[0].ladders.length, 1, "Kalshi's ladder is still shown");
  assert.match(d.assets[0].ladders[0].noFair ?? "", /No price for this market was read/);
  assert.deepEqual(d.assets[0].options, { state: "failed", label: "Tradier", detail: "the option source refused the token" });
  assert.equal(d.pricesFailed.length, 3);
  assert.equal(d.standouts.length, 0);
  assert.equal(d.assets[2].reference?.read.price, 3668.5);
});

test("option quotes are held between reads, and stop giving fair prices once they are too old", async () => {
  const w = world(false);
  let now = NOW;
  let reads = 0;
  const frozen = todayChain(NOW - 600_000);
  const source: OptionSource = { kind: "feed", label: "a file", read: async (want) => { reads += 1; return want.symbol === "SPX" ? [frozen] : []; } };
  const dir = mkdtempSync(join(tmpdir(), "macro-old-"));
  const c = new MacroCollector({ dataDir: dir, optionSource: source, optionsEverySec: 300, optionsMaxAgeHours: 1, fetchImpl: worldFetch(w), prices: { base: "https://prices.test" }, clock: () => now, log: () => undefined, keeper: { appendImpl: () => undefined } });
  const first = await c.collectOnce();
  assert.equal(first.assets[0].options.state, "read");
  assert.equal(reads, 2, "one read for the S&P and one for gold");
  now += 60_000;
  await c.collectOnce();
  assert.equal(reads, 3, "the S&P read is held for five minutes; gold, which had none, is asked for again");
  now += 55 * 60_000;
  const later = await c.collectOnce();
  const state = later.assets[0].options;
  assert.ok(state.state === "old" && state.hours === 1, JSON.stringify(state));
  assert.ok(later.assets[0].ladders[0].rows.every((r) => r.fair === null), "no fair price from quotes past their age limit");
});

/* ---- the page and its addresses ---- */

type Answer = { status: number; headers: Record<string, string>; body: string };
function respond(): { res: ServerResponse; out: Answer } {
  const out: Answer = { status: 0, headers: {}, body: "" };
  const res = {
    writeHead(status: number, headers: Record<string, string> = {}) {
      out.status = status;
      out.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
      return this;
    },
    end(body?: string) {
      out.body = body ?? "";
    },
  } as unknown as ServerResponse;
  return { res, out };
}
function ask(c: MacroCollector, path: string, opts: Parameters<MacroCollector["handle"]>[4] = {}): { served: boolean } & Answer {
  const { res, out } = respond();
  const url = new URL(path, "http://localhost");
  const served = c.handle({ method: "GET" } as IncomingMessage, res, url.pathname, url, opts);
  return { served, ...out };
}

const text = (html: string): string => html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

test("page: the standout with its size, fee and offset, the ladders, and what it leaves out, in plain words", async () => {
  const c = collectorOf(world());
  assert.equal(c.page({ operator: true }), null, "nothing to show before the first reading");
  const cold = ask(c, "/");
  assert.deepEqual([cold.served, cold.status], [true, 503]);
  assert.match(cold.body, /First reading in progress/);
  assert.equal(ask(c, "/api/report").status, 503);
  const d = await c.collectOnce();

  const page = ask(c, "/");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-type"], /text\/html/);
  assert.deepEqual([page.headers["cache-control"], page.headers["referrer-policy"], page.headers["x-robots-tag"]], ["no-store", "no-referrer", "noindex, nofollow"]);
  const t = text(page.body);
  assert.match(t, /Kalshi against futures and options/);
  assert.match(t, /Outside the fair band after fees/);
  assert.match(t, /Yes offered at 13\.0¢/);
  assert.match(t, /live order book/);
  assert.match(t, /Sell \d+(\.\d)? MES/, "the offsetting futures trade, in micro contracts");
  assert.match(t, /How long they last/);
  for (const name of ["S&P 500", "Nasdaq 100", "Gold", "WTI oil"]) assert.ok(t.includes(name), name);
  assert.match(t, /a test feed of S&P 500 options/);
  assert.match(t, /The message Launch sends, the API, and how to read this/);
  // the pairs page's shape: a strip, one Launch per ladder with its picked contract, one beside each contract outside its band
  assert.match(t, /Cleanest now 7,300 to 7,324\.99 S&P 500 · settles Mon, Nov 30, 4:00 PM ET · score \d+/);
  assert.match(t, /Outside the band 1 after fees/);
  assert.ok(page.body.includes(`<section data-ladder="${EVENT}" data-pick="${TICKER}">`), "the contract outside its band is the one Launch sends");
  assert.ok(page.body.includes(`<button type="button" class="go" data-ladder="${EVENT}">Launch</button>`));
  assert.ok(page.body.includes(`class="go sm" data-ticker="${TICKER}"`), "and it has its own Launch in the list at the top");
  assert.equal(page.body.split(`class="use" data-id="`).length - 1, 4, "every contract with a fair price can be picked");
  assert.equal(page.body.split(/<tr class="[^"]*\bbest\b/).length - 1, 1, "one contract on the page is marked cleanest");
  assert.match(page.body, /<tr class="atm best" data-id="KXINX-26NOV30H1600-B7312"/);
  // gold has no fair price on this reading: its ladder is shown with no Launch
  assert.ok(page.body.includes('<section data-ladder="KXGOLDD-26NOV30" data-pick="">') && !page.body.includes('data-ladder="KXGOLDD-26NOV30">Launch'));
  // the body refreshes itself from its own address, and Launch reads the contract from this page
  assert.ok(!/http-equiv/i.test(page.body), "the page is not reloaded whole");
  assert.ok(page.body.includes(`fetch(BASE+'/fragment'+Q`) && page.body.includes(`fetch(BASE+'/api/row'+Q+'ticker='`));
  assert.ok(page.body.includes('var BASE="",Q="?"'));
  assert.ok(page.body.includes("type:'atticus.kalshi_fair.ping'") && page.body.includes("atticus:'kalshi_fair'"));
  const fragment = ask(c, "/fragment");
  assert.equal(fragment.status, 200);
  assert.ok(fragment.body.startsWith('<div class="strip">') && page.body.includes(fragment.body), "the fragment is the part of the page that changes");
  assert.ok(!fragment.body.includes("<script"));
  // a row is marked outside its band by the same least amount the list at the top uses
  assert.ok(page.body.includes('<td class="hot">Offer under the band<small>by ') && page.body.includes(`data-label="7,325 to 7,349.99 · outside the band"`));
  assert.ok(!renderMacroBody({ ...d, minPastBandCents: 50 }).includes('<td class="hot">Offer under the band'));
  // mounted under a path with a key: the page's own calls carry both
  const keyed = c.page({ operator: true, base: "/indexes/", token: "tok en" }) ?? "";
  assert.ok(keyed.includes('var BASE="/indexes",Q="?k=tok%20en&"') && keyed.includes("<code>GET /indexes/api/outside</code>"));
  // the rules the wording keeps
  assert.ok(!page.body.includes("—") && !page.body.includes("&mdash;"), "no em dash");
  assert.ok(!/guarantee|risk-free|riskless|arbitrage/i.test(t), "no promise of a sure thing");
  assert.ok(!/Lock in|take cash out|stake back|stop loss/i.test(t), "the Lock in product is not on this page");
});

test("page with no option source: ladders and prices only, no fair price, no gap, and it says what to connect", async () => {
  const c = collectorOf(world(), { source: null });
  const d = await c.collectOnce();
  assert.equal(d.optionSource, null);
  assert.equal(d.standouts.length, 0);
  assert.ok(d.assets.every((a) => a.options.state === "none"));
  const operator = text(c.page({ operator: true }) ?? "");
  assert.match(operator, /MACRO_OPTIONS_TRADIER_TOKEN/);
  assert.ok((c.page({ operator: true, base: "/indexes", token: "abc" }) ?? "").includes('<a href="/indexes/desk?k=abc">Operator view</a>'), "the operator's page links to the operator's view");
  assert.ok(!(c.page({ operator: true }) ?? "").includes('data-part="runs"'), "no runs to count without fair prices");
  assert.ok(!/Fair price<\/th>/.test(c.page({ operator: true }) ?? ""), "no fair price column without option quotes");
  // the same reading for a reader who is not the operator: no setting names, no failure detail
  const guest = c.page({ operator: false }) ?? "";
  assert.ok(!/MACRO_|BTC_CURVE_|render\.com|Tradier/i.test(guest), "no setting or supplier names");
  assert.match(text(guest), /No fair prices yet, so nothing is graded\. What shows below is real and live/);
  assert.match(text(guest), /Fair prices none yet they appear on the first reading that has them/);
  assert.ok(!/option/i.test(text(guest)), "and it is not told what a fair price is made from");
  assert.match(guest, /<b>10<\/b> \/ <b>12<\/b><small>120 × 400<\/small>/, "Kalshi's own prices and sizes are still shown");
  assert.ok(!guest.includes('class="go"') && !guest.includes('class="use"') && guest.includes('<section data-ladder='), "nothing to launch without a fair price");
  assert.match(text(guest), /Cleanest now – scored once fair prices show/);
});

test("addresses: the page, the report, the rows outside the band, one row, the runs; and a list that limits which calls are open", async () => {
  const c = collectorOf(world());
  await c.collectOnce();
  const report = ask(c, "/api/report");
  assert.equal(report.status, 200);
  assert.match(report.headers["content-type"], /application\/json/);
  assert.equal(JSON.parse(report.body).assets.length, 4);
  const outside = JSON.parse(ask(c, "/api/outside").body);
  assert.deepEqual([outside.outside.length, outside.outside[0].ticker, outside.outside[0].type, outside.minPastBandCents], [1, TICKER, "atticus.kalshi_fair", 0.5]);
  assert.equal(JSON.parse(ask(c, `/api/row?ticker=${TICKER}`).body).kalshi.askCents, 13);
  assert.equal(ask(c, "/api/row?ticker=NOPE").status, 404);
  assert.equal(ask(c, "/api/row").status, 404);
  assert.deepEqual(JSON.parse(ask(c, "/api/episodes").body), { minCycles: 2, open: [], episodes: [] });
  assert.equal(ask(c, "/api/unknown").served, false);
  assert.equal(ask(c, "/other").served, false);
  assert.equal(ask(c, "/fragment/x").served, false);
  // a host that opens two calls only
  const open = ["/api/outside", "/api/row"] as const;
  assert.equal(ask(c, "/api/report", { api: open }).served, false);
  assert.equal(ask(c, "/api/episodes", { api: open }).served, false);
  assert.equal(ask(c, "/api/outside", { api: open }).status, 200);
  assert.equal(ask(c, `/api/row?ticker=${TICKER}`, { api: open }).status, 200);
  // links are placed on the page when given
  assert.ok(ask(c, "/", { links: [{ label: "BTC pairs", href: "/pairs?t=x" }, { label: "Indexes, gold, oil", href: "/indexes?t=x" }] }).body.includes('<a href="/pairs?t=x">BTC pairs</a> · <b>Indexes, gold, oil</b>'));
});

test("under a firm's name: the page and two calls under the firm's key, with no setting names; nothing else, and nothing without the key", async () => {
  const KEY = "a-cerious-key-0123456789";
  const brand = brandState(CERIOUS, KEY, []) as BrandState;
  const c = collectorOf(world());
  const hostOf = (indexes: BrandHost["indexes"]): BrandHost => ({ brand, pairs: null, sports: null, indexes, curve: () => null, refreshSec: 60 });
  const get = (h: BrandHost, path: string, method = "GET"): { served: boolean } & Answer => {
    const { res, out } = respond();
    const served = serveBrand({ url: path, method, headers: {} } as IncomingMessage, res, new URL(path, "http://localhost"), h);
    return { served, ...out };
  };
  const h = hostOf(c);
  // before the first reading the tab says so and refreshes itself
  const cold = get(h, `/cerious/indexes?k=${KEY}`);
  assert.equal(cold.status, 503);
  assert.match(cold.body, /First reading in progress/);
  await c.collectOnce();

  const page = get(h, `/cerious/indexes?k=${KEY}`);
  assert.deepEqual([page.served, page.status], [true, 200]);
  assert.match(page.body, /<h1>Indexes, gold, oil <small>Kalshi against fair prices/);
  assert.ok(page.body.includes(`var BASE="/cerious/indexes",Q="?k=${KEY}&"`), "Launch and the refresh call this firm's own address with its key");
  assert.ok(page.body.includes(`class="go sm" data-ticker="${TICKER}"`) && page.body.includes(`<button type="button" class="go" data-ladder="${EVENT}">Launch</button>`));
  assert.ok(page.body.includes("<code>GET /cerious/indexes/api/outside</code>") && !page.body.includes("/api/report") && !page.body.includes("/api/episodes"), "only the two calls that are open are named");
  assert.ok(page.body.includes("Analytics by") && page.body.includes(`href="/cerious/indexes?k=${KEY}"`) && page.body.includes(`href="/cerious/pairs?k=${KEY}"`), "the firm's header, the credit and the tabs");
  assert.match(text(page.body), /Yes offered at 13\.0¢/);
  assert.ok(!/MACRO_|BTC_CURVE_|CERIOUS_PAGE_KEY/.test(page.body), "no setting names under a firm's name");
  assert.ok(!/Lock in|A holder on each venue/.test(page.body));
  assert.ok(!("x-frame-options" in page.headers) && !("content-security-policy" in page.headers), "made to sit in a frame");
  const framed = get(h, `/cerious/indexes?k=${KEY}&embed=1`);
  assert.ok(framed.status === 200 && framed.body.includes(`/cerious/indexes?k=${KEY}&amp;embed=1`));

  const fragment = get(h, `/cerious/indexes/fragment?k=${KEY}`);
  assert.equal(fragment.status, 200);
  assert.ok(fragment.body.startsWith('<div class="strip">') && page.body.includes(fragment.body));
  assert.ok(!/MACRO_|BTC_CURVE_|CERIOUS_PAGE_KEY/.test(fragment.body));
  const outside = get(h, `/cerious/indexes/api/outside?k=${KEY}`);
  assert.equal(outside.status, 200);
  assert.equal(JSON.parse(outside.body).outside[0].ticker, TICKER);
  assert.equal(JSON.parse(get(h, `/cerious/indexes/api/row?k=${KEY}&ticker=${TICKER}`).body).type, "atticus.kalshi_fair");
  // the operator's view (desk.ts) is not under a firm's name: no screen, no list, no file, and no link to any of them
  for (const path of ["/cerious/indexes/desk", "/cerious/indexes/desk/now", "/cerious/indexes/desk/record", "/cerious/indexes/desk/taken", "/cerious/indexes/desk/rules", "/cerious/indexes/api/desk/trades", "/cerious/indexes/api/desk/trades.csv"]) {
    const r = get(h, `${path}?k=${KEY}`);
    assert.deepEqual([r.served, r.status, r.body], [true, 404, "not found"], path);
  }
  assert.ok(!/\/desk|Operator view/.test(page.body));
  assert.equal(c.replay.peek(), null, "and asking for one starts no read");
  for (const path of ["/cerious/indexes/api/report", "/cerious/indexes/api/episodes", "/cerious/indexes/api", "/cerious/indexes/x"]) {
    const r = get(h, `${path}?k=${KEY}`);
    assert.deepEqual([r.served, r.status, r.body], [true, 404, "not found"], path);
  }
  for (const path of ["/cerious/indexes", "/cerious/indexes?k=wrong", "/cerious/indexes/fragment", "/cerious/indexes/api/outside", `/cerious/indexes/api/row?ticker=${TICKER}`]) {
    const r = get(h, path);
    assert.deepEqual([r.status, r.body], [404, "not found"], path);
  }
  assert.equal(get(h, `/cerious/indexes?k=${KEY}`, "POST").status, 404);
  // a service running without this part: the address does not exist
  assert.equal(get(hostOf(null), `/cerious/indexes?k=${KEY}`).status, 404);
  assert.equal(get(hostOf(undefined), `/cerious/indexes/api/outside?k=${KEY}`).status, 404);
});

test("settings: on unless switched off, with its own data folder inside the service's", () => {
  for (const off of ["off", "0", "false", "no", " OFF "]) assert.equal(macroCollectorFromEnv({ BTC_CURVE_INDEXES: off }, { dataDir: "/tmp/x" }), null, off);
  const c = macroCollectorFromEnv({}, { dataDir: "/data/curve/indexes" });
  assert.ok(c);
  assert.deepEqual([c.intervalSec, c.dataDir, c.minPastBandCents, c.maxPriceAgeSec, c.maxOptionAgeSec, c.launchUrl, c.launchMode], [60, "/data/curve/indexes", 0.5, 1800, 2700, "", "send"]);
  assert.equal(c.health().optionSource, "none connected: no fair prices are shown");
  const set = macroCollectorFromEnv({ MACRO_INTERVAL_SEC: "5", MACRO_DATA_DIR: "/tmp/elsewhere", MACRO_MIN_PAST_BAND_CENTS: "1.5", MACRO_MAX_PRICE_AGE_SEC: "900", MACRO_MAX_OPTION_AGE_SEC: "60", MACRO_LAUNCH_URL: " https://engine.example/kalshi-fair ", MACRO_LAUNCH_MODE: "OPEN", MACRO_OPTIONS_FEED_FILE: "/tmp/chains.json" }, { dataDir: "/data/curve/indexes" });
  assert.ok(set);
  assert.deepEqual([set.intervalSec, set.dataDir, set.minPastBandCents, set.maxPriceAgeSec, set.health().optionSource], [20, "/tmp/elsewhere", 1.5, 900, "feed"], "no faster than every 20 seconds");
  assert.deepEqual([set.maxOptionAgeSec, set.launchUrl, set.launchMode], [300, "https://engine.example/kalshi-fair", "open"], "option quotes are given five minutes at the least");
  assert.equal(GRADE_MAX_OPTION_AGE_SEC, 2700);
  assert.deepEqual([macroCollectorFromEnv({ MACRO_INTERVAL_SEC: "abc", MACRO_MIN_PAST_BAND_CENTS: "" }, { dataDir: "/tmp/x" })?.intervalSec], [60]);
  // each market's measured clock unless the flat one is asked for by name
  assert.deepEqual([c.marketClock, set.marketClock, macroCollectorFromEnv({ MACRO_CLOCK: " Flat " }, { dataDir: "/tmp/x" })?.marketClock, macroCollectorFromEnv({ MACRO_CLOCK: "other" }, { dataDir: "/tmp/x" })?.marketClock], ["measured", "measured", "flat", "measured"]);
});

test("a reading carries each market's own clock and the width of its option quotes into the record", async () => {
  const measured = await collectorOf(world()).collectOnce();
  const sp = measured.assets[0];
  assert.ok(sp.options.state === "read" && (sp.options.quoteShare ?? -1) >= 0 && (sp.options.quoteShare ?? 1) < 0.01, JSON.stringify(sp.options));
  const stored = JSON.parse(JSON.stringify(storedReading(measured))) as { markets: Array<{ id: string; options: { asOf: string; atm: number; width: number } }> };
  assert.deepEqual(Object.keys(stored.markets[0].options), ["asOf", "atm", "width"]);
  assert.equal(stored.markets[0].options.width, Math.round((sp.options.state === "read" ? sp.options.quoteShare ?? 0 : 0) * 10000) / 10000);
  // the same world on the flat clock: the same ladder, and the fair prices differ because the afternoon is not worth the same share of the day
  const w = world();
  const flatOne = new MacroCollector({ dataDir: mkdtempSync(join(tmpdir(), "macro-flat-")), intervalSec: 60, optionSource: spxSource([]), fetchImpl: worldFetch(w), prices: { base: "https://prices.test" }, clock: () => NOW, log: () => undefined, keeper: { appendImpl: () => undefined }, marketClock: "flat" });
  const flatRead = await flatOne.collectOnce();
  const a = sp.ladders[0].rows.filter((r) => r.fair).map((r) => r.fair!.p);
  const b = flatRead.assets[0].ladders[0].rows.filter((r) => r.fair).map((r) => r.fair!.p);
  assert.ok(a.length > 0 && a.length === b.length);
  // options for the ladder's own close, quoted ten minutes before: the clocks differ only over those ten minutes, so the fair prices differ by a hair and no more
  assert.ok(a.some((p, i) => p !== b[i]) && a.every((p, i) => Math.abs(p - b[i]) < 0.01), `${a} against ${b}`);
});

test("page words: a span of time, a size that may be a fraction, a date with its year when it is not this one, and the offsetting trade", () => {
  assert.deepEqual([span(45), span(600), span(3 * 3600), span(3 * 86400)], ["45 seconds", "10 minutes", "3.0 hours", "3.0 days"]);
  // Kalshi sizes can be a fraction of a contract: 0.3 is not written as 0
  assert.deepEqual([sizeWords(0), sizeWords(0.3), sizeWords(1), sizeWords(2.5), sizeWords(9), sizeWords(12.4), sizeWords(1500)], ["0", "under 1", "1", "2.5", "9", "12", "1,500"]);
  // a contract settling at the end of next year does not read as this year's
  assert.equal(etWords(et(2026, 12, 31, 16), NOW), "Thu, Dec 31, 4:00 PM ET");
  assert.equal(etWords(et(2027, 12, 31, 16), NOW), "Fri, Dec 31, 2027, 4:00 PM ET");
  assert.equal(etWords(et(2027, 1, 4, 10), et(2026, 12, 31, 23)), "Mon, Jan 4, 2027, 10:00 AM ET");
  assert.deepEqual([offsetWords(-1.44, "MES"), offsetWords(0.31, "MGC"), offsetWords(-24.6, "MNQ"), offsetWords(0.02, "MCL")], ["Sell 1.4 MES", "Buy 0.3 MGC", "Sell 25 MNQ", "under 0.1 MCL"]);
});

/* ---- room to quote, and what a ladder says of itself ---- */

test("room to quote: the highest bid still under the band and the lowest offer still over it, each only when it would be the best price on its side", () => {
  const fair = { p: 0.39, lo: 0.371, hi: 0.407, beyond: false };
  const row = (bidCents: number, askCents: number, bidQty = 120, askQty = 150) => ({ bidCents, askCents, bidQty, askQty });
  const near = (got: number | null | undefined, want: number) => assert.ok(got !== null && got !== undefined && Math.abs(got - want) < 1e-9, `${got} against ${want}`);
  // a wide book round the band: room on both sides, at the band's own edges
  const wide = quoteRoom(row(15, 70), fair);
  near(wide?.bidUpToCents, 37.1);
  near(wide?.offerFromCents, 40.7);
  // Kalshi's best prices already at the band: none
  assert.deepEqual(quoteRoom(row(38, 40), fair), { bidUpToCents: null, offerFromCents: null });
  // a bid must be over Kalshi's best by a cent to count: 36 leaves 1.1, 36.5 leaves 0.6
  near(quoteRoom(row(36, 45), fair)?.bidUpToCents, 37.1);
  assert.equal(quoteRoom(row(36.5, 45), fair)?.bidUpToCents, null);
  near(quoteRoom(row(30, 42), fair)?.offerFromCents, 40.7);
  assert.equal(quoteRoom(row(30, 41.5), fair)?.offerFromCents, null);
  assert.equal(ROOM_MIN_CENTS, 1);
  // an offer sitting under the band: a bid can go up to a cent under that offer and no further, and there is no room to offer
  const under = quoteRoom(row(20, 36), fair);
  near(under?.bidUpToCents, 35);
  assert.equal(under?.offerFromCents, null);
  // a bid sitting over the band: the mirror of it
  const over = quoteRoom(row(42, 60), fair);
  assert.equal(over?.bidUpToCents, null);
  near(over?.offerFromCents, 43);
  // a side with no price, or with less than one contract behind it, is an empty side
  near(quoteRoom(row(0, 45, 0), fair)?.bidUpToCents, 37.1);
  near(quoteRoom(row(38, 100, 120, 0), fair)?.offerFromCents, 40.7);
  near(quoteRoom(row(38, 40, 0.4, 150), fair)?.bidUpToCents, 37.1);
  near(quoteRoom(row(38, 40, 120, 0.4), fair)?.offerFromCents, 40.7);
  // no fair price, or one past the option strikes: no room is worked out
  assert.equal(quoteRoom(row(15, 70), null), null);
  assert.equal(quoteRoom(row(15, 70), { ...fair, beyond: true }), null);
  // a fair price within 5 cents of an end: none either, as with the score
  assert.equal(quoteRoom(row(0, 40, 0), { p: 0.03, lo: 0.02, hi: 0.045, beyond: false }), null);
  assert.equal(quoteRoom(row(60, 100, 120, 0), { p: 0.97, lo: 0.955, hi: 0.98, beyond: false }), null);
  assert.ok(quoteRoom(row(0, 40, 0), { p: 0.05, lo: 0.04, hi: 0.065, beyond: false }));
});

const WIDE: Record<number, [string, string, string, string]> = { 7250: ["0.0100", "0.4000", "120.00", "150.00"], 7275: ["0.0500", "0.6000", "120.00", "150.00"], 7300: ["0.1500", "0.7000", "120.00", "150.00"], 7325: ["0.0500", "0.6000", "120.00", "150.00"] };

test("what a ladder says of itself: its best score, how wide Kalshi's books are near the money, how many rows have room, and why it is not graded in one word", () => {
  const sp = assetSpec("sp500");
  const smile = smileOf(todayChain());
  // books two cents wide round fair: scored, tight, and no room left outside the band
  const quiet = gradeLadder(sp, spLadder(), spRef(), [smile], NOW);
  const top = Math.max(...quiet.rows.flatMap((r) => (r.clean === null ? [] : [r.clean])));
  assert.deepEqual([quiet.score, quiet.spreadCents, quiet.roomBoth, quiet.notGradedFor], [top, 2, 0, null]);
  assert.ok(quiet.rows.filter((r) => r.fair).every((r) => r.room && r.room.bidUpToCents === null && r.room.offerFromCents === null));
  assert.ok(quiet.rows.filter((r) => !r.fair).every((r) => r.room === null));
  assert.ok(quiet.rows.filter((r) => r.room).every((r) => r.clean !== null), "room is given where a score is");
  // the same ladder with books 39 to 55 cents wide: a score that does not reach 40 is still its score, and every priced row has room on both sides
  const loose = gradeLadder(sp, spLadder(WIDE), spRef(), [smile], NOW);
  assert.ok(loose.score !== null && loose.score < CLEAN_MIN_PICK && loose.cleanest === null, `score ${loose.score}`);
  assert.deepEqual([loose.spreadCents, loose.roomBoth], [55, 4]);
  for (const r of loose.rows.filter((x) => x.fair)) {
    assert.ok(r.room && Math.abs((r.room.bidUpToCents as number) - r.fair!.lo * 100) < 1e-9 && Math.abs((r.room.offerFromCents as number) - r.fair!.hi * 100) < 1e-9, r.label);
  }
  // not graded: no score and no room, and the books are still measured, since they need no fair price
  const old = gradeLadder(sp, spLadder(), spRef(NOW - 31 * 60_000), [smile], NOW);
  assert.deepEqual([old.notGradedFor, old.score, old.roomBoth, old.spreadCents], ["price", null, 0, 2]);
  assert.ok(old.rows.every((r) => r.room === null));
  const late = CLOSE - 240_000;
  const lateSmile: MacroSmile = { symbol: "SPX", expiryMs: CLOSE, asOfMs: late - 600_000, forward: FWD, discount: 1, points: [-0.02, -0.01, 0, 0.01, 0.02].map((k) => ({ k, iv: 0.14 })) };
  assert.equal(gradeLadder(sp, spLadder(), spRef(late - 30_000), [lateSmile], late).notGradedFor, "settling");
  assert.equal(gradeLadder(sp, spLadder(), spRef(), [smileOf(todayChain(NOW - 50 * 60_000))], NOW).notGradedFor, "options");
  assert.equal(gradeLadder(assetSpec("gold"), goldLadder(3668.5), goldRef(), [gldSmile], NOW).notGradedFor, "standIn");
  // no fair price at all: nothing but the books
  const bare = gradeLadder(sp, spLadder(), spRef(), [], NOW);
  assert.deepEqual([bare.notGradedFor, bare.score, bare.roomBoth, bare.spreadCents], [null, null, 0, 2]);
  assert.equal(gradeLadder(sp, spLadder(), null, [smile], NOW).spreadCents, 2);
  // the middle spread, so one tight row in a ladder of wide ones does not make the ladder look tight
  assert.equal(gradeLadder(sp, spLadder({ ...WIDE, 7350: ["0.0400", "0.0600", "120.00", "150.00"] }), spRef(), [smile], NOW).spreadCents, 55);
  // a ladder with no two-sided book near the money says so with nulls
  const empty = spLadder();
  for (const r of empty.rows) r.bidQty = 0;
  const hollow = gradeLadder(sp, empty, spRef(), [smile], NOW);
  assert.deepEqual([hollow.spreadCents, hollow.score], [null, null]);
});

test("what an engine is handed: the room to quote with the rest, and none on a ladder that is not graded", async () => {
  const w = world(false);
  w.markets.KXINX = todayMarkets(WIDE);
  const c = collectorOf(w);
  const d = await c.collectOnce();
  const at = d.assets[0].ladders[0].rows.find((r) => r.lower === 7300);
  assert.ok(at?.room && at.room.bidUpToCents !== null && at.room.offerFromCents !== null);
  assert.deepEqual(rowPayload(d, `${EVENT}-B7312`)?.room, at.room);
  assert.deepEqual(JSON.parse(ask(c, `/api/row?ticker=${EVENT}-B7312`).body).room, at.room);
  assert.equal(rowPayload(d, `${EVENT}-B7212`)?.room, null, "a row with no fair price has none");
  // every price two hours old: shown, not graded, no room
  const stale = world(false);
  for (const k of Object.keys(stale.prices)) (stale.prices[k] as { atMs: number }).atMs = NOW - 2 * 3600_000;
  const d2 = await collectorOf(stale).collectOnce();
  const p = rowPayload(d2, `${EVENT}-B7312`);
  assert.deepEqual([p?.graded, p?.room, p?.clean], [false, null, null]);
});

/* ---- the page: what can be acted on first ---- */

test("page layout: a line saying what it is, the engine box above the ladders, the help at the foot, and what a reader opened stays open", async () => {
  const c = collectorOf(world());
  await c.collectOnce();
  const page = c.page({ operator: true }) ?? "";
  const lead = page.indexOf('<p class="lead">');
  const box = page.indexOf('<details class="enginebox" id="engine-box">');
  const body = page.indexOf('<div id="body">');
  const how = page.indexOf('<details id="how">');
  assert.ok(lead > 0 && lead < box && box < body && body < how, `${lead} ${box} ${body} ${how}`);
  assert.match(text(page), /Each Kalshi contract is a yes or no on where a market will finish\. Its fair price here is worked out from option prices/);
  // the engine address: one box, at the top, saying what is set; Launch with none set opens that box
  assert.equal(page.split('id="engine"').length - 1, 1);
  assert.ok(page.includes('<summary>Engine: <b id="engine-shown">not set</b>') && page.includes("box.open=true;input.focus()"));
  assert.ok(page.indexOf('id="engine"') < body, "above the ladders, not under them");
  assert.ok(page.includes(`<a href="#how" id="how-link">How to read this</a>`) && page.includes("document.getElementById('how').open=true"));
  // the part that refreshes holds no engine box, so a refresh cannot shut it or clear what is typed
  const fragment = ask(c, "/fragment").body;
  assert.ok(!fragment.includes("engine-box") && !fragment.includes('id="engine"'));
  // each ladder and each "how it is read" can be opened and shut, and the script puts them back the way the reader left them after a refresh
  assert.ok(fragment.includes(`<details class="ladder" data-keep="l:${EVENT}" open>`) && fragment.includes(`<details class="more" data-keep="f:${EVENT}">`));
  assert.ok(page.includes("function applyKept(was)") && page.includes("applyKept(was);applyPicks();") && page.includes("kept[dt.getAttribute('data-keep')]=dt.open"));
  // Launch sits inside the ladder, never in the line that folds it
  const summary = /<summary>(?:(?!<\/summary>).)*<\/summary>/gs;
  for (const m of fragment.match(summary) ?? []) assert.ok(!m.includes("<button"), m.slice(0, 80));
  // the help says what the new column is and what it is not
  const help = text(page.slice(how));
  assert.match(help, /Room to quote\. For someone who makes prices on Kalshi and offsets in futures\./);
  assert.match(help, /It is where a quote can start, not a result/);
  assert.match(help, /No maker fee is counted\./);
  assert.match(help, /What is open and what is folded\. Each market is one line that opens and shuts on a click\./);
  assert.match(help, /How long they last\. A run is one contract outside its band on the same side/);
  assert.ok(page.includes("the row whose <code>pick</code> you pressed") && !/press use|<code>use<\/code>/.test(page));
  assert.ok(!page.includes("—") && !/guarantee|risk-free|riskless|arbitrage|protect/i.test(text(page)));
});

test("page: one Room to quote column in place of the two against the offer and the bid, a pick button on every priced row, and a low score in grey", async () => {
  const w = world(false);
  w.markets.KXINX = todayMarkets(WIDE);
  const c = collectorOf(w);
  const d = await c.collectOnce();
  const page = c.page({ operator: true }) ?? "";
  assert.ok(page.includes("<th>Room to quote<br><small>outside the band, best on its side</small></th>"));
  assert.ok(!/Buy at the offer|Sell at the bid|against fair, after fee/.test(page));
  const l = d.assets[0].ladders[0];
  const at = l.rows.find((r) => r.lower === 7300)!;
  const c1 = (v: number): string => `${v.toFixed(1)}¢`;
  assert.ok(
    page.includes(`<td class="both">Bid up to <b>${c1(at.fair!.lo * 100)}</b> · offer from <b>${c1(at.fair!.hi * 100)}</b><small>${c1(at.fair!.lo * 100 - 15)} over the best bid · ${c1(70 - at.fair!.hi * 100)} under the best offer</small></td>`),
    "the same tenth of a cent the band is written to, and how far inside Kalshi's own prices",
  );
  assert.equal(page.split('<td class="both">').length - 1, 4);
  assert.match(text(page), /Room to quote 4 contracts with room on both sides of the band/);
  assert.match(text(page), /Nothing stands outside its band after fees on this reading\. 4 contracts have room to quote on both sides of the band: the Room to quote column in each ladder says where\./);
  assert.equal(page.split('data-ladder="KXINX-26NOV30H1600" title="make this the contract the Launch button sends">pick</button>').length - 1, 4);
  assert.ok(page.includes("u.textContent='picked'"), "the picked row's button says so");
  // scores under 40 are grey, not red: thin books are not a fault
  assert.match(page, new RegExp(`<b class="dim big">${at.clean}</b>`));
  assert.ok(!/<b class="hot big">|<b class="warm big">/.test(page));
  // the ladder's heading says what there is: its best score, the room, and how wide the books are
  assert.match(text(page), new RegExp(`Daily · settles Mon, Nov 30, 4:00 PM ET in 5\\.0 hours best score ${l.score} · room to quote both sides on 4 · Kalshi's books about 55¢ wide near the money`));
  // books tight round fair: no room, said with a dash and no sentence on every row
  const quiet = collectorOf(world(false));
  await quiet.collectOnce();
  const tight = quiet.page({ operator: true }) ?? "";
  assert.equal(tight.split('<td class="both">').length - 1, 0);
  assert.equal(tight.split(`<td class="dim" title="Kalshi's best bid and offer are within 1¢ of the band or inside it: no room to rest a better price outside it">–</td>`).length - 1, 4);
  assert.match(text(tight), /Room to quote 0 contracts with room on both sides of the band/);
});

/** Every price in a world as it last printed on Friday at the futures close. */
function shutWorld(): World {
  const w = world(false);
  for (const k of Object.keys(w.prices)) (w.prices[k] as { atMs: number }).atMs = et(2026, 11, 27, 16, 59);
  return w;
}
const count = (hay: string, needle: string): number => hay.split(needle).length - 1;

test("page with the markets shut: it says so once at the top, with when trading starts again, and not under every ladder", async () => {
  const SUNDAY = et(2026, 11, 29, 15);
  const c = collectorOf(shutWorld(), { clock: () => SUNDAY });
  const d = await c.collectOnce();
  assert.equal(ungraded(d), "price");
  const body = renderMacroBody(d);
  const t = text(body);
  assert.equal(count(body, 'data-part="shut"'), 1);
  assert.match(t, /The markets are shut, so nothing is graded right now\. The prices these ladders are set against last printed 46\.0 hours ago, and a price older than 30 minutes is not graded against: a gap to a last print says nothing\. Fair prices below are as of that print\./);
  assert.match(t, /Futures trade again Sun, Nov 29, 6:00 PM ET , and grading starts on the first reading with a fresh price after that\./);
  assert.match(t, /The tightest bands are in New York hours, from Mon, Nov 30, 9:30 AM ET , when the option quotes are live too\. Holidays are not known to this page\./);
  // nothing repeats it: no warning under a ladder, no empty list, no empty count of runs, and the strip counts nothing
  assert.equal(count(body, 'class="warn"'), 0);
  assert.ok(!body.includes('data-part="outside"') && !body.includes('data-part="runs"'));
  assert.ok(!/not graded on this reading|Past 30 minutes a price is not graded against/.test(t));
  assert.match(t, /Cleanest now – nothing is graded on this reading Outside the band – nothing is graded on this reading Room to quote – counted once a reading is graded/);
  // the ladder is still there with its fair prices, Kalshi's books, and a pick on every priced row
  assert.match(t, /Daily · settles Mon, Nov 30, 4:00 PM ET in 25\.0 hours Kalshi's books about 2¢ wide near the money/);
  assert.ok(body.includes(`<button type="button" class="go" data-ladder="${EVENT}" disabled>Launch</button><span class="picklabel">not graded now: pick a row to send it as it stands</span>`));
  assert.ok(count(body, 'class="use" data-id="') >= 4);
  assert.ok(body.includes(`data-label="7,300 to 7,324.99 · not graded"`));

  // the same old prices in the middle of a trading day: the source has stopped, and the page does not call the market shut
  const stale = world(false);
  for (const k of Object.keys(stale.prices)) (stale.prices[k] as { atMs: number }).atMs = NOW - 2 * 3600_000;
  const d2 = await collectorOf(stale).collectOnce();
  const t2 = text(renderMacroBody(d2));
  assert.match(t2, /The prices read are too old, so nothing is graded right now\. The prices these ladders are set against last printed 2\.0 hours ago/);
  assert.match(t2, /Grading starts again on the first reading with a price under 30 minutes old\./);
  assert.ok(!/Futures trade again|The markets are shut|The tightest bands/.test(t2));

  // a ladder with a reason of its own keeps it, in its heading and under it, and the notice at the top points there
  const own: MacroReport = { ...d, assets: d.assets.map((a) => ({ ...a, ladders: a.ladders.map((l) => (l.event === EVENT ? { ...l, notGradedFor: "settling" as const, notGraded: "Within five minutes of settling: shown, not graded." } : l)) })) };
  assert.equal(ungraded(own), "mixed");
  const b3 = renderMacroBody(own);
  assert.match(text(b3), /Nothing is graded on this reading\. Each ladder says why in its heading\./);
  assert.ok(b3.includes('<p class="warn">Within five minutes of settling: shown, not graded.</p>'));
  assert.match(text(b3), /not graded: within five minutes of settling · Kalshi's books about 2¢ wide near the money/);
  assert.ok(!/The markets are shut/.test(text(b3)));

  // a reading with something graded carries no notice
  const live = await collectorOf(world()).collectOnce();
  assert.equal(ungraded(live), null);
  assert.ok(!renderMacroBody(live).includes('data-part="shut"'));
  // and a reading with no fair prices at all is not "shut": there is nothing to grade against yet
  const bare = await collectorOf(world(), { source: null }).collectOnce();
  assert.equal(ungraded(bare), null);
});

test("page order: within a market the ladder with something to act on comes first and is open; one with nothing to send is folded to a line that says why", async () => {
  // tomorrow's ladder beside today's, both priced off today's options
  const tomorrow = (over: Record<number, [string, string, string?, string?]> = {}): RawMacroMarket[] =>
    todayMarkets(over).map((m) => ({ ...m, ticker: m.ticker.replace("26NOV30", "26DEC01"), event_ticker: "KXINX-26DEC01H1600", close_time: iso(et(2026, 12, 1, 16)) }));
  const LATER = "KXINX-26DEC01H1600";
  const w = world(false);
  w.markets.KXINX = [...todayMarkets(), ...tomorrow(WIDE)];
  const d = await collectorOf(w).collectOnce();
  const [today, later] = d.assets[0].ladders;
  assert.deepEqual([today.event, later.event], [EVENT, LATER], "as read: the soonest first");
  const order = (b: string): string[] => [...b.matchAll(/<section data-ladder="(KXINX[^"]*)"/g)].map((m) => m[1]);
  const opened = (b: string, event: string): boolean => b.includes(`<details class="ladder" data-keep="l:${event}" open>`);
  const folded = (b: string, event: string): boolean => b.includes(`<details class="ladder" data-keep="l:${event}">`);

  // tomorrow's wide books sit outside tomorrow's band: a price outside the band goes first, whatever the scores
  assert.ok(later.rows.some((r) => r.buy || r.sell) && !today.rows.some((r) => r.buy || r.sell));
  const body = renderMacroBody(d);
  assert.deepEqual(order(body), [LATER, EVENT]);
  assert.ok(opened(body, LATER) && opened(body, EVENT), "both have a contract to send, so both are open");

  // rankLadders on its own: outside the band, then score, then the books, then the order they came in
  const make = (event: string, over: Partial<LadderView>): LadderView => ({ ...today, event, rows: today.rows.map((r) => ({ ...r, buy: null, sell: null })), ...over });
  const names = (ls: LadderView[]): string => rankLadders(ls, 0.5).map((l) => l.event).join(" ");
  assert.equal(names([make("a", { score: 49 }), make("b", { score: 58 })]), "b a");
  assert.equal(names([make("a", { score: 52 }), make("b", { score: 58 })]), "a b", "scores in the same ten do not change places from reading to reading");
  assert.equal(names([make("a", { score: null, spreadCents: 51 }), make("b", { score: null, spreadCents: 18 })]), "b a", "with nothing scored, as with the markets shut, the tighter books first");
  assert.equal(names([make("a", { score: null, spreadCents: 3 }), make("b", { score: null, spreadCents: 2 })]), "a b", "spreads within a doubling of each other do not change places");
  assert.equal(names([make("a", { score: null, spreadCents: null }), make("b", { score: null, spreadCents: 40 })]), "b a", "a ladder with no two-sided book near the money goes last");
  assert.equal(names([make("a", { score: 30, spreadCents: 40 }), make("b", { score: null, spreadCents: 1 })]), "a b", "a score counts before the books alone");
  assert.equal(names([make("a", { score: null, spreadCents: null }), make("b", { score: null, spreadCents: null })]), "a b");
  assert.equal(names([make("a", { score: 90 }), later]), `${LATER} a`, "a price outside the band comes before any score");
  // a standout smaller than the page lists does not count as one
  assert.equal(rankLadders([make("a", { score: 90 }), later], 50).map((l) => l.event).join(" "), `a ${LATER}`);

  // today's ladder with nothing clean enough to send and tomorrow's quiet: tomorrow's first and open, today's folded with the reason on its line
  const w2 = world(false);
  w2.markets.KXINX = [...todayMarkets(WIDE), ...tomorrow()];
  const d2 = await collectorOf(w2).collectOnce();
  const [t2, l2] = d2.assets[0].ladders;
  // tomorrow's fair prices are off today's options, so its two-cent books may sit outside its band; the fold is checked on a report with tomorrow's standouts taken out
  const calm: MacroReport = { ...d2, standouts: [], assets: d2.assets.map((a) => ({ ...a, ladders: a.ladders.map((l) => (l.event === LATER ? { ...l, score: 60, pick: l.rows.find((r) => r.fair)!.ticker, rows: l.rows.map((r) => ({ ...r, buy: null, sell: null })) } : l)) })) };
  assert.ok(t2.pick === null && t2.score !== null && t2.score < CLEAN_MIN_PICK && l2.event === LATER);
  const b2 = renderMacroBody(calm);
  assert.deepEqual(order(b2), [LATER, EVENT]);
  assert.ok(opened(b2, LATER) && folded(b2, EVENT));
  assert.match(text(b2), new RegExp(`Daily · settles Mon, Nov 30, 4:00 PM ET in 5\\.0 hours best score ${t2.score} · room to quote both sides on 4 · Kalshi's books about 55¢ wide near the money`));
  // folded is not gone: its table and its picks are in the page for the click that opens it
  assert.ok(b2.includes(`class="use" data-id="${EVENT}-B7312" data-ladder="${EVENT}"`));
  // how the folding works is said once for the page, not in every market, and a market's only ladder is open whatever it holds
  assert.equal(count(b2, 'class="order"'), 1);
  assert.match(text(b2), /Markets and ladders fold to one line: click a line to open or shut it\. What there is to act on starts open, the most tradable ladder first\./);
  assert.ok(opened(b2, "KXGOLDD-26NOV30"));
});

test("markets fold: each is one line saying what it holds; one with a price outside its band starts open, or the best scored when there is none; what is open stays open through the refresh", async () => {
  const c = collectorOf(world());
  const d = await c.collectOnce();
  const ids = d.assets.map((a) => a.id);
  assert.deepEqual(ids.slice(0, 2), ["sp500", "nasdaq100"], "the markets keep the order they are listed in");
  const sp = d.assets[0];
  const out = sp.ladders[0].rows.filter((r) => r.buy || r.sell).length;
  assert.ok(out > 0, "the cheap world has a price outside its band on the S&P 500");
  const marketOpen = (b: string, id: string): boolean => b.includes(`<details class="market" data-keep="m:${id}" open>`);
  const marketShut = (b: string, id: string): boolean => b.includes(`<details class="market" data-keep="m:${id}">`);

  // a price outside the band on the S&P 500 only: it is open and every other market is one line
  assert.deepEqual([...openMarkets(d)], ["sp500"]);
  const body = renderMacroBody(d);
  assert.ok(marketOpen(body, "sp500"));
  for (const id of ids.slice(1)) assert.ok(marketShut(body, id), id);
  assert.equal(count(body, '<details class="market"'), ids.length);
  // its line: the name, the price, and what there is to act on
  const line = (b: string, id: string): string => text(b.slice(b.indexOf(`data-keep="m:${id}"`)).match(/<summary>.*?<\/summary>/s)?.[0] ?? "");
  assert.match(line(body, "sp500"), new RegExp(`^ ?S&P 500 7,3\\d\\d\\.\\d\\d ${out} outside the band · best score ${sp.ladders[0].score}( · room to quote both sides on \\d+)? · 1 ladder ?$`));
  // gold has a ladder and no option quotes in this world: its line says why there is nothing, and folded is not gone
  assert.match(line(body, "gold"), /^ ?Gold [\d,.]+ no fair price: (no option quotes connected|option quotes not read) · 1 ladder ?$/);
  assert.ok(body.includes('<section data-ladder="KXGOLDD-26NOV30"'), "a folded market's ladders are in the page for the click that opens it");
  // a market with nothing listed says so and is never the one opened for want of another
  const empty = d.assets.find((a) => !a.ladders.length && !a.failed.length);
  if (empty) assert.match(line(body, empty.id), /no open contract listed/);
  // what a market settles on moved under its line, and no button sits in a line that folds
  assert.match(text(body), /Settles on: The S&P 500 index value at the stated time/);
  for (const m of body.match(/<summary>(?:(?!<\/summary>).)*<\/summary>/gs) ?? []) assert.ok(!m.includes("<button"), m.slice(0, 80));

  // openMarkets on its own
  const withLadders = (a: AssetView, over: Partial<LadderView>, rows?: (r: RowView) => RowView): AssetView => ({ ...a, ladders: a.ladders.map((l) => ({ ...l, ...over, rows: rows ? l.rows.map(rows) : l.rows })) });
  const quiet = (r: RowView): RowView => ({ ...r, buy: null, sell: null });
  const gold = d.assets.find((a) => a.id === "gold")!;
  const set = (assets: AssetView[]): string => [...openMarkets({ ...d, assets })].join(" ");
  assert.equal(set([withLadders(sp, { score: 80 }, quiet), withLadders(gold, { score: 45 })]), "sp500", "nothing outside a band anywhere: the best scored");
  assert.equal(set([withLadders(sp, { score: 45 }, quiet), withLadders(gold, { score: 80 })]), "gold");
  assert.equal(set([withLadders(sp, { score: 60 }, quiet), withLadders(gold, { score: 60 })]), "sp500", "the first listed of two scored the same");
  assert.equal(set([sp, withLadders(gold, { score: 99 })]), "sp500", "a price outside the band comes before any score");
  const goldOut = withLadders(gold, {}, (r) => ({ ...r, buy: sp.ladders[0].rows.find((x) => x.buy || x.sell)!.buy, sell: sp.ladders[0].rows.find((x) => x.buy || x.sell)!.sell }));
  assert.equal(set([sp, goldOut]), "sp500 gold", "every market with a price outside its band");
  assert.equal(set([{ ...sp, ladders: [] }, withLadders(gold, { score: null })]), "gold", "nothing scored: the first that has a ladder");
  assert.equal(set([withLadders(sp, { score: null }, quiet), withLadders(gold, { score: null })]), "sp500");

  // the markets shut: the first market open, the rest one line each, and no line repeats what the notice at the top says
  const shut = await collectorOf(shutWorld(), { clock: () => et(2026, 11, 29, 15) }).collectOnce();
  const sb = renderMacroBody(shut);
  assert.deepEqual([...openMarkets(shut)], ["sp500"]);
  assert.match(line(sb, "sp500"), /^ ?S&P 500 [\d,.]+ 1 ladder ?$/);

  // the page's script: what is open stays open through the refresh unless the reader shut it, and every market can be opened or folded at once
  const page = c.page({ operator: true }) ?? "";
  assert.ok(page.includes("if(x.open)was[x.getAttribute('data-keep')]=1") && page.includes("if(kept.hasOwnProperty(k))x.open=kept[k];else if(was&&was[k])x.open=true"));
  assert.ok(body.includes('<button type="button" class="lnk" data-all="open">open every market</button>') && body.includes('data-all="fold">fold every market</button>'));
  assert.ok(page.includes("body.querySelectorAll('details.market').forEach(function(x){x.open=on;kept[x.getAttribute('data-keep')]=on})"));
  // a market shut from its bar while scrolled down inside it comes back into view
  assert.ok(page.includes("dt.getBoundingClientRect().top<0)dt.scrollIntoView()") && page.includes("details.market[open]>summary{position:sticky;top:0"));
});

/* ---- what a partner's platform reads: results only, the table against the futures price, the key in a header, and its fills ---- */

/** what must never reach a partner: any word for what a fair price is made from, a supplier's name, a setting name */
const METHOD_WORDS = /swing|smile|option|strike|slope|smooth|carry|gapRatio|"iv"|"sd"|tradier|yahoo|MACRO_|BTC_CURVE_|allowance|standard move/i;

test("the message for a partner: version 2 carries the prices and no input to the fair price; the operator's own call is unchanged", async () => {
  const c = collectorOf(world());
  await c.collectOnce();
  const v1 = JSON.parse(ask(c, `/api/row?ticker=${TICKER}`).body);
  assert.deepEqual([v1.version, typeof v1.fair.swing, typeof v1.fair.optionsExpiry], [1, "number", "string"], "the operator still sees what the fair price came from");
  const got = ask(c, `/api/row?ticker=${TICKER}`, { operator: false });
  const v2 = JSON.parse(got.body);
  assert.deepEqual([v2.type, v2.version, v2.ticker, v2.event], ["atticus.kalshi_fair", 2, TICKER, EVENT]);
  assert.deepEqual(Object.keys(v2), ["type", "version", "at", "market", "ticker", "event", "label", "settlesAt", "kalshi", "reference", "fair", "graded", "notGraded", "clean", "room", "outside", "offset"]);
  assert.deepEqual(Object.keys(v2.fair), ["cents", "bandLowCents", "bandHighCents"]);
  assert.deepEqual([v2.fair.cents, v2.fair.bandLowCents, v2.fair.bandHighCents], [Math.round(v1.fair.cents * 100) / 100, Math.round(v1.fair.bandLowCents * 100) / 100, Math.round(v1.fair.bandHighCents * 100) / 100], "the same figures, to the hundredth of a cent");
  assert.deepEqual(Object.keys(v2.reference), ["symbol", "name", "price", "printedAt", "forward"]);
  assert.deepEqual([v2.graded, v2.notGraded, v2.kalshi.askCents, v2.outside[0].side, v2.outside[0].priceCents], [true, null, 13, "buy", 13]);
  assert.ok(!METHOD_WORDS.test(got.body), "nothing of the method");
  const outside = JSON.parse(ask(c, "/api/outside", { operator: false }).body);
  assert.deepEqual(outside.outside.map((r: { ticker: string; version: number }) => [r.ticker, r.version]), [[TICKER, 2]]);
  assert.equal(JSON.parse(ask(c, "/api/outside").body).outside[0].version, 1);
  // a room to quote is rounded away from the band: a bid down, an offer up
  assert.ok(v2.room.bidUpToCents <= v1.room.bidUpToCents && v2.room.bidUpToCents > v1.room.bidUpToCents - 0.01);
  // the reasons a partner is given name no input
  for (const why of ["settling", "price", "options", "standIn", "level"] as const) assert.ok(!METHOD_WORDS.test(partnerReason({ noFair: null, notGraded: "x", notGradedFor: why }, true) ?? ""), why);
  assert.equal(partnerReason({ noFair: "the option quotes at the far ends do not make sense", notGraded: null, notGradedFor: null }, false), "No fair price is given for this ladder on this reading.");
  assert.equal(partnerReason({ noFair: null, notGraded: null, notGradedFor: null }, true), null);
});

test("the feed counts a contract as outside its band by one rule: a ladder's count, a contract's own list and the list of all agree", async () => {
  const c = collectorOf(world());
  const d = (await c.collectOnce())!;
  const all = indexesFeed(d);
  const past = partnerRow(d, TICKER)!.outside[0].pastBandCents;
  assert.ok(past >= d.minPastBandCents);
  assert.deepEqual([all.minPastBandCents, all.outsideTotal, all.outside.length, all.ladders[0].outside], [0.5, 1, 1, 1]);
  assert.equal(all.ladders.reduce((n, l) => n + l.outside, 0), all.outsideTotal, "the ladders' counts add up to the list");
  // the same reading with the least amount set just over what this contract is past its band by: it is outside nowhere
  const least = past + 0.01;
  const strict: MacroReport = { ...d, minPastBandCents: least, standouts: standoutsOf(d.assets.flatMap((a) => a.ladders), least) };
  const none = indexesFeed(strict);
  assert.deepEqual([none.minPastBandCents, none.outsideTotal, none.outside.length, none.ladders[0].outside], [least, 0, 0, 0]);
  assert.deepEqual(partnerRow(strict, TICKER)!.outside, []);
  const one = ladderFeed(strict, null, EVENT, NOW)!;
  assert.ok(one.rows.every((r) => r.outside.length === 0), "and on the ladder's own message");
  // a contract outside on both sides is listed once
  const row = d.assets[0].ladders[0].rows.find((r) => r.ticker === TICKER)!;
  const both: MacroReport = { ...d, standouts: [row.buy!, { ...row.buy!, side: "sell" }] };
  assert.deepEqual([indexesFeed(both).outsideTotal, indexesFeed(both).outside.length], [1, 1]);
});

test("the table: a ladder's fair prices against the futures price, good for a named time, worked out when asked and held three seconds; none for a ladder that is not graded", async () => {
  let now = NOW;
  const w = world();
  const c = collectorOf(w, { clock: () => now });
  const feed = (path: string): { status: number; body: any } => {
    const url = new URL(path, "http://localhost");
    return c.feed(url.pathname, url) as { status: number; body: any };
  };
  assert.equal(feed("/indexes").status, 503, "before the first reading");
  assert.equal(c.feed("/other", new URL("http://localhost/other")), null, "not the feed's address");
  await c.collectOnce();

  const all = feed("/indexes");
  assert.deepEqual([all.status, all.body.type, all.body.version, all.body.everySec, all.body.outsideTotal], [200, "atticus.kalshi_ladders", 1, 60, 1]);
  assert.deepEqual(all.body.ladders.map((l: { event: string; graded: boolean; outside: number }) => [l.event, l.graded, l.outside]), [[EVENT, true, 1], [GOLD_EVENT, false, 0]]);
  assert.equal(all.body.ladders[1].notGraded, "No fair price is given for this ladder on this reading.");
  assert.deepEqual(all.body.outside.map((r: { ticker: string }) => r.ticker), [TICKER]);

  const one = feed(`/indexes/ladder?event=${EVENT}`);
  const t = one.body.table;
  assert.deepEqual([one.status, one.body.type, one.body.graded, one.body.secondsLeft], [200, "atticus.kalshi_ladder", true, 18_000]);
  // the index ladder is laid out against the near quarterly future, which is what a platform has a live price of
  assert.deepEqual([t.future.symbol, t.count >= TABLE_MIN_POINTS && t.count % 2, t.computedAt, t.validUntil], ["ESZ26.CME", 1, new Date(NOW).toISOString(), new Date(NOW + 60_000).toISOString()]);
  assert.ok(Math.abs(t.from + (t.step * (t.count - 1)) / 2 - t.center) <= t.step / 2, "the table is centred on where this service has the future");
  const rows = one.body.rows.filter((r: { fairAt?: unknown }) => r.fairAt);
  assert.equal(rows.length, t.rows);
  const mid = (t.count - 1) / 2;
  for (const r of rows) {
    assert.deepEqual([r.fairAt.length, r.lowAt.length, r.highAt.length], [t.count, t.count, t.count], r.ticker);
    // at the middle of the table the fair price is the reading's own, and the band is no wider: the partner's futures price is live, so the age of a price read is not in it
    assert.equal(r.fairAt[mid], r.fair.cents, r.ticker);
    // (to a tenth of a cent: a bracket's band is searched at five prices, and a narrower search lands nearer its peak)
    assert.ok(r.lowAt[mid] >= r.fair.bandLowCents - 0.1 && r.highAt[mid] <= r.fair.bandHighCents + 0.1, `${r.ticker} band`);
    assert.ok(r.highAt[mid] - r.lowAt[mid] <= r.fair.bandHighCents - r.fair.bandLowCents + 0.011, `${r.ticker} band width`);
    for (let i = 0; i < t.count; i += 1) {
      if (r.fairAt[i] === null) {
        assert.deepEqual([r.lowAt[i], r.highAt[i]], [null, null], "no fair price at an entry is no band there either");
        continue;
      }
      assert.ok(r.lowAt[i] <= r.fairAt[i] && r.fairAt[i] <= r.highAt[i], `${r.ticker} at ${i}`);
      // a straight line between two entries is the curve to well under a cent
      if (i > 0 && i < t.count - 1 && r.fairAt[i - 1] !== null && r.fairAt[i + 1] !== null) assert.ok(Math.abs(r.fairAt[i - 1] - 2 * r.fairAt[i] + r.fairAt[i + 1]) < 1, `${r.ticker} bends too far at ${i}`);
    }
  }
  // "7,350 or above" is worth more the higher the future
  const above = rows.find((r: { kind: string }) => r.kind === "above");
  if (above) {
    const known = above.fairAt.filter((v: number | null) => v !== null);
    assert.ok(known.every((v: number, i: number) => i === 0 || v >= known[i - 1]), "an above contract rises with the future");
  }
  assert.ok(!METHOD_WORDS.test(JSON.stringify(one.body)) && !METHOD_WORDS.test(JSON.stringify(all.body)), "nothing of the method in the feed");

  // one contract carries its own row of the same table
  const row = feed(`/indexes/contract?ticker=${TICKER}`);
  const own = rows.find((r: { ticker: string }) => r.ticker === TICKER);
  assert.deepEqual([row.status, row.body.version, row.body.table.future.symbol, row.body.table.fairAt, row.body.table.validUntil], [200, 2, "ESZ26.CME", own.fairAt, t.validUntil]);
  assert.deepEqual([feed("/indexes/contract?ticker=NOPE").status, feed("/indexes/ladder?event=NOPE").status, feed("/indexes/ladder").status], [404, 404, 404]);

  // a ladder with no fair price is listed with its Kalshi books and no table
  const gold = feed(`/indexes/ladder?event=${GOLD_EVENT}`);
  assert.deepEqual([gold.status, gold.body.graded, gold.body.table, gold.body.rows.some((r: { fairAt?: unknown }) => r.fairAt)], [200, false, null, false]);
  assert.ok(gold.body.rows.length > 0 && gold.body.rows.every((r: { fair: unknown; kalshi: { askCents: number } }) => r.fair === null && r.kalshi.askCents > 0));

  // asked again within three seconds the same table is handed back; after that it is worked out as of the new moment, with less time left
  now = NOW + 30_000;
  const later = feed(`/indexes/ladder?event=${EVENT}`).body;
  assert.deepEqual([later.table.computedAt, later.secondsLeft], [new Date(NOW + 30_000).toISOString(), 17_970]);
  now = NOW + 31_000;
  assert.equal(feed(`/indexes/ladder?event=${EVENT}`).body, later, "held");
  now = NOW + 33_000;
  assert.equal(feed(`/indexes/ladder?event=${EVENT}`).body.table.computedAt, new Date(NOW + 33_000).toISOString());
  // close to settlement a table is good for seconds, and inside five minutes there is none
  // (a new reading each time, with prices that printed as long before it: a reading that is not renewed is not handed on)
  const printed = { ...w.prices };
  const readAt = async (ms: number): Promise<void> => {
    now = ms;
    for (const [symbol, v] of Object.entries(printed)) if (typeof v !== "number") w.prices[symbol] = { ...v, atMs: v.atMs + (ms - NOW) };
    await c.collectOnce();
  };
  await readAt(CLOSE - 30 * 60_000);
  const near = feed(`/indexes/ladder?event=${EVENT}`).body.table;
  assert.equal(Date.parse(near.validUntil) - Date.parse(near.computedAt), 30_000);
  await readAt(CLOSE - 4 * 60_000);
  assert.equal(feed(`/indexes/ladder?event=${EVENT}`).body.table, null);
});

test("a reading that has stopped being renewed: the list says how long it is current, a table does not outlive it, and past it the feed gives nothing", async () => {
  let now = NOW;
  const c = collectorOf(world(), { clock: () => now });
  const feed = (path: string): { status: number; body: any } => {
    const url = new URL(path, "http://localhost");
    return c.feed(url.pathname, url) as { status: number; body: any };
  };
  const d = (await c.collectOnce())!;
  // three of its own intervals, and never less than three minutes
  const end = NOW + 180_000;
  assert.equal(readingGoodUntilMs(d), end);
  assert.equal(readingGoodUntilMs({ at: d.at, intervalSec: 20 }), NOW + READING_GOOD_FOR_MIN_SEC * 1000);
  assert.equal(readingGoodUntilMs({ at: d.at, intervalSec: 300 }), NOW + READING_GOOD_FOR_INTERVALS * 300_000);
  const all = feed("/indexes").body;
  assert.deepEqual([all.at, all.goodUntil], [new Date(NOW).toISOString(), new Date(end).toISOString()]);
  // the ladder says what its fair prices were set against and when that printed
  const one = feed(`/indexes/ladder?event=${EVENT}`).body;
  assert.deepEqual(Object.keys(one.reference), ["symbol", "name", "price", "printedAt", "forward"]);
  assert.deepEqual(one.reference, feed(`/indexes/contract?ticker=${TICKER}`).body.reference);

  // no new reading comes. A table asked for late is good to the end of the reading, not a minute past it
  now = NOW + 150_000;
  const late = feed(`/indexes/ladder?event=${EVENT}`);
  assert.deepEqual([late.status, late.body.table.computedAt, late.body.table.validUntil], [200, new Date(now).toISOString(), new Date(end).toISOString()]);
  now = end;
  assert.equal(feed("/indexes").status, 200, "to the end, and no further");
  now = end + 1;
  for (const path of ["/indexes", `/indexes/ladder?event=${EVENT}`, `/indexes/contract?ticker=${TICKER}`]) {
    const got = feed(path);
    assert.deepEqual([got.status, got.body.ok, got.body.lastReadingAt], [503, false, new Date(NOW).toISOString()], path);
    assert.match(got.body.error, /nothing here is current/);
    assert.ok(!("table" in got.body) && !("ladders" in got.body), "nothing of the old reading is handed on");
  }
  // the next reading that succeeds brings it back
  await c.collectOnce();
  assert.deepEqual([feed("/indexes").status, feed("/indexes").body.at], [200, new Date(now).toISOString()]);
  assert.equal(feed(`/indexes/ladder?event=${EVENT}`).body.table.computedAt, new Date(now).toISOString());
});

const HOURLY = "KXINXU-26NOV30H1600";
/** Levels ten points apart for today's 4 PM, each two cents wide, with Kalshi's own prices putting an even chance at `centre`. */
function levelMarkets(centre: number, over: Record<number, [number, number]> = {}): RawMacroMarket[] {
  const sd = FWD * 0.14 * Math.sqrt(5 / 8760);
  const markets: RawMacroMarket[] = [];
  for (let level = 7240; level <= 7380; level += 10) {
    const mid = Math.round(100 * normCdf((centre - level) / sd));
    const [bid, offer] = over[level] ?? [Math.max(0, mid - 1), Math.min(100, mid + 1)];
    markets.push(market(HOURLY, `T${(level - 0.01).toFixed(2)}`, { strike_type: "greater", floor_strike: level - 0.01, yes_sub_title: `${level.toLocaleString("en-US")} or above`, yes_bid_dollars: (bid / 100).toFixed(4), yes_ask_dollars: (offer / 100).toFixed(4), yes_bid_size_fp: "200.00", yes_ask_size_fp: "200.00" }));
  }
  return markets;
}
const levelLadder = (centre: number, over: Record<number, [number, number]> = {}): MacroLadder => laddersFromMarkets(assetSpec("sp500"), assetSpec("sp500").series[2], levelMarkets(centre, over), 0.07, NOW)[0];

test("a delayed price that the market has left behind: Kalshi's whole ladder to one side of the fair prices is shown and not graded, and one contract off on its own still stands out", () => {
  const sp = assetSpec("sp500");
  const smile = smileOf(todayChain());
  const tenMinutes = spRef(NOW - 600_000);
  const outside = (l: LadderView): number => l.rows.filter((r) => r.buy || r.sell).length;
  assert.equal(LEVEL_CHECK_AGE_SEC, 120);

  // the price printed ten minutes ago and Kalshi's ladder is centred where it was: graded, and the two middles are both worked out
  const agree = gradeLadder(sp, levelLadder(FWD), tenMinutes, [smile], NOW);
  assert.deepEqual([agree.notGradedFor, agree.notGraded], [null, null]);
  assert.ok(agree.kalshiMiddle !== null && Math.abs(agree.kalshiMiddle - FWD) < 1.5, `Kalshi's middle ${agree.kalshiMiddle}`);
  assert.ok(agree.fairMiddle !== null && Math.abs(agree.fairMiddle - FWD) < 5, `the fair prices' middle ${agree.fairMiddle}`);
  // the level the fair prices cross an even chance at is the one read off them contract by contract
  const cross = agree.rows.filter((r) => r.fair).map((r) => ({ level: r.lower as number, p: r.fair!.p }));
  const i = cross.findIndex((r, n) => n + 1 < cross.length && r.p >= 0.5 && cross[n + 1].p < 0.5);
  const read = cross[i].level + ((cross[i].p - 0.5) / (cross[i].p - cross[i + 1].p)) * (cross[i + 1].level - cross[i].level);
  assert.ok(Math.abs(read - (agree.fairMiddle as number)) < 0.5, `${read} against ${agree.fairMiddle}`);

  // the market has fallen 0.6% in those ten minutes and Kalshi's prices show it: ungraded, the fair prices are still on the page, and nothing is marked
  const moved = gradeLadder(sp, levelLadder(FWD * 0.994), tenMinutes, [smile], NOW);
  assert.equal(moved.notGradedFor, "level");
  assert.match(moved.notGraded ?? "", /^Kalshi's own prices put the middle of this market at 7,26\d\.\d\d\. The fair prices, worked from a price that printed 10 minutes ago, put it at 7,3\d\d\.\d\d\. That is further apart than a price that old allows for \(\d+\.\d\d\), so the market has most likely moved since the print and the whole ladder would read as outside its band: shown, not graded\.$/);
  assert.deepEqual([outside(moved), moved.roomBoth, moved.score, moved.pick], [0, 0, null, null]);
  assert.ok(moved.rows.filter((r) => r.fair).length >= 10 && moved.rows.every((r) => r.room === null && r.clean === null));
  // the same on the way up
  assert.equal(gradeLadder(sp, levelLadder(FWD * 1.006), tenMinutes, [smile], NOW).notGradedFor, "level");

  // the same ladder against a price a minute old is a real disagreement, and is graded: rows stand outside the band
  const live = gradeLadder(sp, levelLadder(FWD * 0.994), spRef(), [smile], NOW);
  assert.deepEqual([live.notGradedFor, live.kalshiMiddle, live.fairMiddle], [null, null, null]);
  assert.ok(outside(live) >= 3, `${outside(live)} outside`);
  // just inside two minutes old it is still a live price; just past, it is checked
  assert.equal(gradeLadder(sp, levelLadder(FWD * 0.994), spRef(NOW - 119_000), [smile], NOW).notGradedFor, null);
  assert.equal(gradeLadder(sp, levelLadder(FWD * 0.994), spRef(NOW - 121_000), [smile], NOW).notGradedFor, "level");

  // a delayed price with the ladder where it was and one contract offered far under the rest: that one stands out
  const one = gradeLadder(sp, levelLadder(FWD, { 7330: [2, 4] }), tenMinutes, [smile], NOW);
  assert.equal(one.notGradedFor, null);
  assert.deepEqual(one.rows.filter((r) => r.buy).map((r) => r.label), ["7,330 or above"]);

  // books too wide to say where Kalshi has the market, and nothing outside a band: graded, with both middles unread
  const wide: Record<number, [number, number]> = {};
  for (let level = 7240; level <= 7380; level += 10) wide[level] = [1, 99];
  const blind = gradeLadder(sp, levelLadder(FWD * 0.994, wide), tenMinutes, [smile], NOW);
  assert.deepEqual([blind.notGradedFor, blind.kalshiMiddle, blind.fairMiddle, outside(blind)], [null, null, null, 0]);

  // The same wide books with bids left resting on three levels above the money, as when the market has just risen.
  // Against the price ten minutes old each reads as a bid to sell to. One move of the market fits all three: not graded.
  const fairAt = (level: number): number => (agree.rows.find((r) => r.lower === level - 0.01)?.fair?.p ?? 0) * 100;
  const risen = { ...wide };
  for (const level of [7320, 7330, 7340]) risen[level] = [Math.round(fairAt(level - 10)), 99];
  const before = gradeLadder(sp, levelLadder(FWD, risen), spRef(), [smile], NOW);
  assert.deepEqual([before.notGradedFor, before.rows.filter((r) => r.sell).length], [null, 3], "against a live price the three are marked");
  const after = gradeLadder(sp, levelLadder(FWD, risen), tenMinutes, [smile], NOW);
  assert.equal(after.notGradedFor, "level");
  assert.match(after.notGraded ?? "", /^All \d contracts on this ladder that read as outside the band come back inside it with the market 0\.\d\d% higher than the price read, which printed 10 minutes ago\. A market moves that far in that time often enough that this is the likelier reading: shown, not graded\.$/);
  assert.deepEqual([outside(after), after.roomBoth, after.score, after.pick], [0, 0, null, null]);
  // a bid no move of that size explains stays marked: 60 cents for a level the fair price puts under 10
  const far = gradeLadder(sp, levelLadder(FWD, { ...wide, 7350: [60, 99] }), tenMinutes, [smile], NOW);
  assert.ok(fairAt(7350) < 10, `${fairAt(7350)}`);
  assert.deepEqual([far.notGradedFor, far.rows.filter((r) => r.sell).map((r) => r.label)], [null, ["7,350 or above"]]);
  // a ladder of brackets is not put to the test of the two middles: the sum of many middles is not a level
  const brackets = gradeLadder(sp, spLadder(), tenMinutes, [smile], NOW);
  assert.deepEqual([brackets.notGradedFor, brackets.kalshiMiddle, brackets.fairMiddle], [null, null, null]);
  // gold keeps its own check against the price read
  assert.equal(gradeLadder(assetSpec("gold"), goldLadder(3668.5), goldRef(), [gldSmile], NOW).notGradedFor, "standIn");
});

test("the feed for a ladder our delayed price has fallen behind: nothing marked, the reason in words that name no input, and its table still given", async () => {
  const w = world(false);
  // the index printed ten minutes ago, and Kalshi's ladder sits 0.3% under it: three standard moves of those ten minutes
  w.markets.KXINXU = levelMarkets(FWD * 0.997);
  w.prices["^GSPC"] = { price: FWD, atMs: NOW - 600_000 };
  const c = collectorOf(w);
  await c.collectOnce();
  const feed = (path: string): { status: number; body: any } => {
    const url = new URL(path, "http://localhost");
    return c.feed(url.pathname, url) as { status: number; body: any };
  };
  const all = feed("/indexes").body;
  const line = all.ladders.find((l: { event: string }) => l.event === HOURLY);
  assert.deepEqual([line.graded, line.outside, line.roomBothSides], [false, 0, 0]);
  assert.match(line.notGraded, /^Our price for this market is delayed and Kalshi's own prices have moved away from it: nothing is marked on this reading\./);
  assert.ok(all.outside.every((r: { event: string }) => r.event !== HOURLY));
  const one = feed(`/indexes/ladder?event=${HOURLY}`).body;
  assert.deepEqual([one.graded, one.notGraded, one.table.future.symbol], [false, line.notGraded, "ESZ26.CME"]);
  const rows = one.rows.filter((r: { fairAt?: unknown }) => r.fairAt);
  assert.ok(rows.length >= 10 && rows.every((r: { outside: unknown[]; room: unknown }) => r.outside.length === 0));
  // read with a live future 0.3% under where this service has it, the table gives prices nearer Kalshi's own on every contract
  const t = one.table;
  const at = (t.center * 0.997 - t.from) / t.step;
  assert.ok(at > 0 && at < t.count - 1, "the move is inside the table");
  const lo = Math.floor(at);
  let near = 0;
  let priced = 0;
  for (const r of rows) {
    if (r.fairAt[lo] === null || r.fairAt[lo + 1] === null) continue;
    const fair = r.fairAt[lo] + (at - lo) * (r.fairAt[lo + 1] - r.fairAt[lo]);
    priced += 1;
    if (Math.abs(fair - (r.kalshi.bidCents + r.kalshi.askCents) / 2) < Math.abs(r.fair.cents - (r.kalshi.bidCents + r.kalshi.askCents) / 2) + 0.5) near += 1;
  }
  assert.ok(priced >= 10 && near === priced, `${near} of ${priced} nearer Kalshi with the live price`);
  assert.ok(!METHOD_WORDS.test(JSON.stringify(one)) && !METHOD_WORDS.test(JSON.stringify(all)), "nothing of the method in the feed");
  // the page a partner is shown says the same and no more
  assert.equal(partnerReason({ noFair: null, notGraded: "x", notGradedFor: "level" }, true), line.notGraded);
});

const FEED_KEY = "a-cerious-key-0123456789";
const FILLS_KEY = "a-fills-only-key-0123456789";

/** a request with headers and, for a POST, a body, as the server hands one over */
function requestOf(path: string, opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): IncomingMessage {
  const body = opts.body === undefined ? [] : [Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body)];
  const req = Readable.from(body) as unknown as IncomingMessage;
  Object.assign(req, { url: path, method: opts.method ?? "GET", headers: { ...(opts.headers ?? {}), ...(opts.body !== undefined ? { "content-length": String(Buffer.byteLength(opts.body)) } : {}) } });
  return req;
}

async function brandAsk(h: BrandHost, path: string, opts: Parameters<typeof requestOf>[1] = {}): Promise<{ served: boolean } & Answer> {
  const { res, out } = respond();
  const served = serveBrand(requestOf(path, opts), res, new URL(path, "http://localhost"), h);
  // a POST is answered once its body has been read
  for (let i = 0; i < 20 && served && out.status === 0; i += 1) await new Promise((r) => setImmediate(r));
  return { served, ...out };
}

test("the feed has a limit of calls a minute: past it a 429 that says when to come back, counted on the health check, and a caller without the key cannot use it up", async () => {
  let now = NOW;
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const c = collectorOf(world(), { clock: () => now });
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), fillsKey: FILLS_KEY, otherKeys: [FEED_KEY], now: () => now, log: () => undefined });
  const h: BrandHost = { brand, pairs: null, sports: null, indexes: c, feed, curve: () => null, refreshSec: 60 };
  const bearer = { authorization: `Bearer ${FEED_KEY}` };
  await c.collectOnce();
  // calls with no key or the wrong one are not counted against the holder of the key
  for (let i = 0; i < FEED_MAX_PER_MINUTE + 50; i += 1) assert.equal((await brandAsk(h, "/cerious/feed/indexes", i % 2 ? {} : { headers: { authorization: "Bearer not-the-key-0123456789" } })).status, 404);
  for (let i = 0; i < FEED_MAX_PER_MINUTE; i += 1) {
    now = NOW + i * 50;
    assert.equal((await brandAsk(h, i % 3 ? "/cerious/feed/indexes" : `/cerious/feed/indexes/ladder?event=${EVENT}`, { headers: bearer })).status, 200, `call ${i + 1}`);
  }
  now = NOW + 40_000;
  const over = await brandAsk(h, "/cerious/feed/indexes", { headers: bearer });
  assert.deepEqual([over.status, over.headers["retry-after"], JSON.parse(over.body).ok], [429, "20", false]);
  assert.match(JSON.parse(over.body).error, /more than 600 calls in a minute/);
  assert.ok(!METHOD_WORDS.test(over.body) && !over.body.includes(FEED_KEY));
  assert.deepEqual([feed.health().feed.calls, feed.health().feed.refusedOverTheLimit], [FEED_MAX_PER_MINUTE, 1]);
  // the fills have their own count, and the next minute starts clean
  assert.equal((await brandAsk(h, "/cerious/fills", { headers: { authorization: `Bearer ${FILLS_KEY}` } })).status, 200);
  now = NOW + 60_000;
  assert.equal((await brandAsk(h, "/cerious/feed/indexes", { headers: bearer })).status, 200);
  const notes = JSON.parse((await brandAsk(h, "/cerious/feed", { headers: bearer })).body).notes.join(" ");
  assert.ok(notes.includes("goodUntil") && notes.includes("validUntil") && notes.includes(`No more than ${FEED_MAX_PER_MINUTE} calls a minute`));
});

test("the feed under a firm's name: the key in a header and refused in the address, the same 404 for anyone else, counted on the health check with no name", async () => {
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const c = collectorOf(world());
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), fillsKey: FILLS_KEY, otherKeys: [FEED_KEY], now: () => NOW, log: () => undefined });
  const h: BrandHost = { brand, pairs: null, sports: null, indexes: c, feed, curve: () => null, refreshSec: 60 };
  const bearer = { authorization: `Bearer ${FEED_KEY}` };
  assert.equal(headerKey({ headers: bearer }), FEED_KEY);
  assert.equal(headerKey({ headers: { "x-api-key": ` ${FEED_KEY} ` } }), FEED_KEY);
  assert.equal(headerKey({ headers: { authorization: "Basic abc" } }), null);

  assert.equal((await brandAsk(h, "/cerious/feed/indexes", { headers: bearer })).status, 503, "before the first reading");
  await c.collectOnce();
  const index = await brandAsk(h, "/cerious/feed", { headers: bearer });
  const doc = JSON.parse(index.body);
  assert.deepEqual([index.served, index.status, doc.type, doc.version], [true, 200, "atticus.feed", 1]);
  assert.deepEqual(doc.calls.map((x: { get: string }) => x.get), ["/cerious/feed/indexes", "/cerious/feed/indexes/ladder?event=<Kalshi event ticker>", "/cerious/feed/indexes/contract?ticker=<Kalshi ticker>", "/cerious/feed/indexes/grade", "/cerious/feed/indexes/hedge?positions=<Kalshi ticker>:<contracts of Yes held>,...", "/cerious/feed/indexes/sheet"], "the pairs are not offered where they are not running");
  assert.equal(doc.fills.post, "/cerious/fills");
  assert.equal(index.headers["cache-control"], "no-store");

  const ladders = await brandAsk(h, "/cerious/feed/indexes", { headers: { "x-api-key": FEED_KEY } });
  assert.deepEqual([ladders.status, JSON.parse(ladders.body).type], [200, "atticus.kalshi_ladders"]);
  const ladder = await brandAsk(h, `/cerious/feed/indexes/ladder?event=${EVENT}`, { headers: bearer });
  assert.deepEqual([ladder.status, JSON.parse(ladder.body).table.future.symbol], [200, "ESZ26.CME"]);
  assert.equal(JSON.parse((await brandAsk(h, `/cerious/feed/indexes/contract?ticker=${TICKER}`, { headers: bearer })).body).version, 2);
  const sheetCall = await brandAsk(h, "/cerious/feed/indexes/sheet?rows=7", { headers: bearer });
  assert.deepEqual([sheetCall.status, JSON.parse(sheetCall.body).type, JSON.parse(sheetCall.body).asked], [200, "atticus.kalshi_sheet", { contracts: 10, rows: 7, perLadder: 3, markets: null, kinds: null, withinMin: null }]);
  assert.equal((await brandAsk(h, "/cerious/feed/indexes/sheet?rows=1", { headers: bearer })).status, 400);
  for (const body of [index.body, ladders.body, ladder.body, sheetCall.body]) assert.ok(!METHOD_WORDS.test(body) && !body.includes(FEED_KEY) && !/Lock in|scorecard|replay/i.test(body));

  // the key in the address: refused in words when it is the right key, and never echoed
  const inAddress = await brandAsk(h, `/cerious/feed/indexes?k=${FEED_KEY}`);
  assert.equal(inAddress.status, 400);
  assert.match(JSON.parse(inAddress.body).error, /send the key in a header, not in the address/);
  assert.ok(!inAddress.body.includes(FEED_KEY));
  // anyone else: the 404 of an address that does not exist
  for (const [path, headers] of [
    ["/cerious/feed", {}],
    ["/cerious/feed/indexes", { authorization: "Bearer wrong-key-0123456789" }],
    ["/cerious/feed/indexes?k=wrong-key-0123456789", {}],
    ["/cerious/feed/indexes", { authorization: `Bearer ${FILLS_KEY}` }],
    ["/cerious/feed/pairs", bearer],
    ["/cerious/feed/indexes/other", bearer],
    ["/cerious/feed/report", bearer],
  ] as Array<[string, Record<string, string>]>) {
    const r = await brandAsk(h, path, { headers });
    assert.deepEqual([r.served, r.status, r.body], [true, 404, "not found"], path);
  }
  assert.equal((await brandAsk(h, "/cerious/feed/indexes", { method: "POST", headers: bearer, body: "{}" })).status, 405);
  // without the feed mounted the addresses do not exist, and the pages are as they were
  assert.equal((await brandAsk({ ...h, feed: null }, "/cerious/feed", { headers: bearer })).status, 404);
  assert.equal((await brandAsk({ ...h, feed: null }, `/cerious/indexes?k=${FEED_KEY}`)).status, 200);

  // the key's end ends the feed with it
  const ended: BrandHost = { ...h, brand: brandState(CERIOUS, FEED_KEY, [], new Date(NOW - 1000).toISOString()) as BrandState };
  const gone = await brandAsk(ended, "/cerious/feed/indexes", { headers: bearer });
  assert.deepEqual([gone.status, JSON.parse(gone.body).error], [410, "this key has expired"]);

  const health = feed.health();
  assert.deepEqual([(health.feed as { calls: number }).calls, (health.feed as { keySentInAddress: number }).keySentInAddress], [7, 1]);
  assert.ok(!/cerious/i.test(JSON.stringify(health)) && !JSON.stringify(health).includes(FEED_KEY) && !JSON.stringify(health).includes(FILLS_KEY));

  // the page a person opens names the feed, shows results, and says nothing of how a fair price is made
  const page = (await brandAsk(h, `/cerious/indexes?k=${FEED_KEY}`)).body;
  assert.ok(page.includes("<code>GET /cerious/feed/indexes/ladder?event=&lt;Kalshi event&gt;</code>") && page.includes("version: 2"));
  const words = text(page);
  assert.match(words, /Fair price\. The chance the market finishes above a level, in cents on the dollar\./);
  assert.match(words, /Fair prices as of /);
  assert.ok(!/option|swing|smooth|strike|slope|Yahoo|Tradier|interest rate|standard move|how it is read|judgment/i.test(words), "no method on the partner's page");
  assert.ok(!page.includes("—") && !/guarantee|risk-free|protect/i.test(words));
  const fragment = (await brandAsk(h, `/cerious/indexes/fragment?k=${FEED_KEY}`)).body;
  assert.ok(page.includes(fragment) && !/option|swing/i.test(text(fragment)));
  // the operator's own page still says how
  assert.match(text(c.page({ operator: true }) ?? ""), /Reading the option quotes\./);
});

test("fills: a key of its own for the one address that takes anything in; each fill checked, written once, and nothing else kept", async () => {
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const written: Array<{ path: string; data: string }> = [];
  let now = NOW;
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), fillsKey: FILLS_KEY, otherKeys: [FEED_KEY], now: () => now, log: () => undefined, keeper: { appendImpl: (path, data) => written.push({ path, data }) } });
  const h: BrandHost = { brand, pairs: null, sports: null, indexes: null, feed, curve: () => null, refreshSec: 60 };
  const key = { authorization: `Bearer ${FILLS_KEY}` };
  const at = new Date(NOW - 5_000).toISOString();
  const good = { id: "ord-1:1", ticker: TICKER, side: "buy", priceCents: 13, qty: 250, at, feeCents: 197.5, quoteAt: new Date(NOW - 6_000).toISOString(), note: "not kept", account: "not kept" };
  const post = (fills: unknown, headers: Record<string, string> = key) => brandAsk(h, "/cerious/fills", { method: "POST", headers, body: typeof fills === "string" ? fills : JSON.stringify(fills) });

  const first = await post({ fills: [good, { ...good, id: "ord-2", side: "sell", contract: "no", priceCents: 86.5, qty: 10 }] });
  assert.deepEqual([first.status, JSON.parse(first.body)], [200, { ok: true, accepted: 2, duplicates: 0, rejected: [], notWritten: 0 }]);
  assert.equal(written.length, 2);
  assert.match(written[0].path, /fills-2026-11-30\.jsonl$/);
  const kept = JSON.parse(written[0].data) as StoredFill;
  assert.deepEqual(kept, { v: 1, receivedAt: new Date(NOW).toISOString(), id: "ord-1:1", ticker: TICKER, side: "buy", contract: "yes", priceCents: 13, qty: 250, at, feeCents: 197.5, quoteAt: new Date(NOW - 6_000).toISOString() }, "only the fields asked for are kept");
  // sent again: counted, not written; a bare list is taken too
  const again = await post([good, { ...good, id: "ord-3" }]);
  assert.deepEqual(JSON.parse(again.body), { ok: true, accepted: 1, duplicates: 1, rejected: [], notWritten: 0 });
  assert.equal(written.length, 3);

  // each fill is checked and a bad one says why; the good ones beside it are still kept
  const mixed = await post({ fills: [{ ...good, id: "ord-4" }, { ...good, id: "bad id!" }, { ...good, id: "ord-5", ticker: "lowercase" }, { ...good, id: "ord-6", side: "long" }, { ...good, id: "ord-7", priceCents: 100 }, { ...good, id: "ord-8", qty: 0 }, { ...good, id: "ord-9", at: "yesterday" }, { ...good, id: "ord-10", at: new Date(NOW + 3_600_000).toISOString() }, { ...good, id: "ord-11", contract: "maybe" }, "text"] });
  const said = JSON.parse(mixed.body);
  assert.deepEqual([mixed.status, said.accepted, said.rejected.length], [200, 1, 9]);
  assert.deepEqual(said.rejected.map((r: { index: number; why: string }) => [r.index, r.why.split(":")[0]]), [[1, "id"], [2, "ticker"], [3, "side"], [4, "priceCents"], [5, "qty"], [6, "at"], [7, "at"], [8, "contract"], [9, "not an object"]]);
  assert.equal(typeof checkFill({ ...good, feeCents: -1 }, NOW), "string");
  assert.equal(typeof checkFill({ ...good, quoteAt: 5 }, NOW), "string");
  assert.equal(typeof checkFill({ ...good, at: new Date(NOW - 8 * 86_400_000).toISOString() }, NOW), "string");

  // what is not a list of fills, too many, or too large
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post({ orders: [] })).status, 400);
  assert.equal((await post({ fills: Array.from({ length: FILLS_MAX_PER_REQUEST + 1 }, (_, i) => ({ ...good, id: `many-${i}` })) })).status, 413);
  assert.equal((await post({ fills: [{ ...good, id: "big", note: "x".repeat(70_000) }] })).status, 413);
  assert.equal(written.length, 4, "nothing of those was written");

  // the count a sender checks against
  const count = await brandAsk(h, "/cerious/fills", { headers: key });
  assert.deepEqual([count.status, JSON.parse(count.body)], [200, { ok: true, day: "2026-11-30", acceptedToday: 4, lastAt: new Date(NOW).toISOString() }]);
  assert.equal((await brandAsk(h, "/cerious/fills", { method: "DELETE", headers: key })).status, 405);

  // the feed's key does not open the fills, nor the fills' key in the address, nor no key: the address does not exist
  for (const [path, headers] of [
    ["/cerious/fills", { authorization: `Bearer ${FEED_KEY}` }],
    [`/cerious/fills?k=${FILLS_KEY}`, {}],
    [`/cerious/fills?k=${FEED_KEY}`, {}],
    ["/cerious/fills", {}],
  ] as Array<[string, Record<string, string>]>) {
    const r = await brandAsk(h, path, { method: "POST", headers, body: JSON.stringify({ fills: [{ ...good, id: "nope" }] }) });
    assert.deepEqual([r.status, r.body], [404, "not found"], path);
  }
  assert.equal(written.length, 4);

  // more requests in a minute than one sender needs are turned away, and taken again the next minute
  now = NOW + 120_000;
  let last = 0;
  for (let i = 0; i <= FILLS_MAX_PER_MINUTE; i += 1) last = (await post({ fills: [] })).status;
  assert.equal(last, 429);
  now += 61_000;
  assert.equal((await post({ fills: [] })).status, 200);

  const health = feed.health().fills as { accepted: number; duplicates: number; rejected: number };
  assert.deepEqual([health.accepted, health.duplicates, health.rejected], [4, 1, 9]);

  // off unless its key is set, long enough, and no other key of the service
  const off = (fillsKey: string | undefined, otherKeys: string[] = [FEED_KEY]): string | null => new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), fillsKey, otherKeys, log: () => undefined }).fillsOff;
  assert.deepEqual([off(undefined), off("short"), off(FEED_KEY), off(FILLS_KEY)], ["its key is not set", "its key is shorter than 16 characters", "its key is the same as another key of this service", null]);
  const none = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), log: () => undefined });
  assert.equal((await brandAsk({ ...h, feed: none }, "/cerious/fills", { method: "POST", headers: key, body: "{}" })).status, 404);
  assert.equal(none.health().fills, "off: its key is not set");
  const env = { CERIOUS_PAGE_KEY: FEED_KEY, BTC_CURVE_TOKEN: "the-curve-key-0123456789" } as NodeJS.ProcessEnv;
  const dir = mkdtempSync(join(tmpdir(), "partner-"));
  assert.equal(brandFeedFromEnv(brand, { ...env, CERIOUS_FILLS_KEY: FEED_KEY }, dir).fillsOff, "its key is the same as another key of this service");
  assert.equal(brandFeedFromEnv(brand, { ...env, CERIOUS_FILLS_KEY: "the-curve-key-0123456789" }, dir).fillsOff, "its key is the same as another key of this service");
  assert.equal(brandFeedFromEnv(brand, { ...env, CERIOUS_FILLS_KEY: FILLS_KEY }, dir).fillsOff, null);
});

test("fills on the disk: read back by day, and one sent again after a restart is still written once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "partner-"));
  const make = (): BrandFeed => new BrandFeed({ dataDir: dir, fillsKey: FILLS_KEY, otherKeys: [FEED_KEY], now: () => NOW, log: () => undefined });
  const fill = (id: string) => ({ id, ticker: TICKER, side: "buy", priceCents: 13, qty: 1, at: new Date(NOW - 1000).toISOString() });
  const a = make();
  assert.deepEqual([a.keep([fill("a"), fill("b")], NOW).accepted, a.keep([fill("a")], NOW).duplicates], [2, 1]);
  assert.deepEqual((await a.day("2026-11-30")).map((f) => [f.id, f.contract, f.priceCents]), [["a", "yes", 13], ["b", "yes", 13]]);
  assert.deepEqual(await a.day("2026-11-29"), []);
  const b = make();
  await b.reload();
  assert.deepEqual(b.keep([fill("a"), fill("b"), fill("c")], NOW), { ok: true, accepted: 1, duplicates: 2, rejected: [], notWritten: 0 });
  assert.equal((await b.day("2026-11-30")).length, 3);
});

/* ---- the manual a partner is sent ---- */

const MANUAL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "btcCurve", "partner", "atticus-feed-manual.html"), "utf8");

/** the field names a table of the manual lists for one message, as `<td><code>a</code>, <code>b</code></td>` in its first column */
function manualFields(msg: string): string[] {
  const table = new RegExp(`<table class="fields" data-msg="${msg.replace(/\./g, "\\.")}">([\\s\\S]*?)</table>`).exec(MANUAL);
  assert.ok(table, `the manual has a table of fields for ${msg}`);
  const names: string[] = [];
  for (const row of table[1].matchAll(/<tr><td>([\s\S]*?)<\/td>/g)) for (const code of row[1].matchAll(/<code>([^<]+)<\/code>/g)) names.push(code[1]);
  return names;
}

test("the manual a partner is sent: every field it names is one the feed sends, every field the feed sends is in it, and nothing of the method or a key is", async () => {
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const c = collectorOf(world());
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), fillsKey: FILLS_KEY, otherKeys: [FEED_KEY], now: () => NOW, log: () => undefined });
  const h: BrandHost = { brand, pairs: null, sports: null, indexes: c, feed, curve: () => null, refreshSec: 60 };
  const bearer = { authorization: `Bearer ${FEED_KEY}` };
  await c.collectOnce();
  const get = async (path: string): Promise<any> => JSON.parse((await brandAsk(h, path, { headers: bearer })).body);
  const index = await get("/cerious/feed");
  const all = await get("/cerious/feed/indexes");
  const ladder = await get(`/cerious/feed/indexes/ladder?event=${EVENT}`);
  const contract = await get(`/cerious/feed/indexes/contract?ticker=${TICKER}`);
  const row = ladder.rows.find((r: { ticker: string }) => r.ticker === TICKER);
  assert.ok(row?.fairAt && row.outside.length === 1 && ladder.table && contract.table, "the reading has a contract outside its band, in the table");

  // both ways: a field in the manual that the feed does not send is a promise not kept, and one the feed sends that the manual leaves out is a field a partner has to guess at
  const same = (msg: string, sent: object): void => assert.deepEqual([...manualFields(msg)].sort(), Object.keys(sent).sort(), msg);
  same("feed", index);
  same("indexes", all);
  same("indexes.ladders", all.ladders[0]);
  same("indexes.markets.price", all.markets[0].price);
  same("ladder", ladder);
  same("ladder.table", ladder.table);
  same("ladder.rows", row);
  same("kalshi", row.kalshi);
  same("fair", row.fair);
  same("room", row.room);
  same("outside", row.outside[0]);
  same("offset", row.offset);
  same("reference", ladder.reference);
  same("contract", contract);
  assert.deepEqual(Object.keys(all.markets[0]), ["id", "name", "price"]);
  assert.deepEqual(Object.keys(contract.table).sort(), [...manualFields("ladder.table").filter((f) => f !== "rows"), "fairAt", "lowAt", "highAt"].sort());

  // the sheet and the weekly grade, held to the manual the same way; the grade with one fill sent, so its fills are a line and not null
  const wide = collectorOf(sheetWorld());
  const hw: BrandHost = { ...h, indexes: wide };
  wide.gradeFillsFrom(async () => [{ ticker: TICKER, side: "buy", contract: "yes", priceCents: 41, qty: 120, at: new Date(NOW).toISOString() }]);
  await wide.collectOnce();
  const getWide = async (path: string): Promise<any> => JSON.parse((await brandAsk(hw, path, { headers: bearer })).body);
  const sheet = await getWide("/cerious/feed/indexes/sheet");
  assert.ok(sheet.contracts.length > 0, "the sheet has a contract");
  same("sheet", sheet);
  same("sheet.contracts", sheet.contracts[0]);
  same("sheet.table", sheet.contracts[0].table);
  same("sheet.rules", sheet.contracts[0].rules);
  assert.deepEqual(Object.keys(sheet.asked), ["contracts", "rows", "perLadder", "markets", "kinds", "withinMin"]);
  // the hedge for a book: one position hedged, and one that is on no reading
  const hedge = await get(`/cerious/feed/indexes/hedge?positions=${TICKER}:1000,KXNOPE-1:5`);
  assert.ok(hedge.markets.length === 1 && hedge.unpriced.length === 1, "one market hedged, one position left out");
  same("hedge", hedge);
  same("hedge.markets", hedge.markets[0]);
  same("hedge.table", hedge.markets[0].table);
  same("hedge.ladders", hedge.markets[0].ladders[0]);
  same("hedge.unpriced", hedge.unpriced[0]);
  assert.deepEqual(Object.keys(hedge.positions), ["sent", "hedged", "contracts"]);
  assert.ok(MANUAL.includes(`up to ${HEDGE_MAX_POSITIONS} of them`));
  assert.equal((await brandAsk(hw, "/cerious/feed/indexes/grade", { headers: bearer })).status, 202);
  await wide.weekly.pending;
  const grade = await getWide("/cerious/feed/indexes/grade");
  same("grade", grade);
  same("grade.line", grade.listed.all);
  same("grade.line", grade.fills.all);
  same("grade.fair", grade.fairPrice.all);
  same("grade.fills", grade.fills);
  assert.deepEqual([Object.keys(grade.listed), Object.keys(grade.fairPrice), Object.keys(grade.ladders)], [["all", "buy", "sell", "byMarket", "byTimeLeft", "bySize"], ["all", "byMarket", "byKind", "byTimeLeft"], ["seen", "settled", "waiting", "open"]]);

  // the fill in its own example is one the intake takes, and the answer has the fields it lists
  const example = /-d '(\{"fills":[\s\S]*?\})'<\/code>/.exec(MANUAL);
  assert.ok(example, "the manual has an example of a fill");
  const sent = JSON.parse(example[1].replace(/<[^>]+>/g, "")) as { fills: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(sent.fills[0]), manualFields("fill"));
  const kept = checkFill(sent.fills[0], Date.parse(String(sent.fills[0].at)) + 60_000);
  assert.ok(typeof kept !== "string", `the example fill is taken: ${String(kept)}`);
  // its fee is Kalshi's on that fill, rounded up to the cent
  const { priceCents, qty, feeCents } = sent.fills[0] as { priceCents: number; qty: number; feeCents: number };
  assert.equal(feeCents, Math.ceil((0.07 * priceCents * (100 - priceCents) * qty) / 100));
  const answer = await brandAsk(h, "/cerious/fills", { method: "POST", headers: { authorization: `Bearer ${FILLS_KEY}` }, body: JSON.stringify({ fills: [{ ...sent.fills[0], at: new Date(NOW).toISOString(), quoteAt: new Date(NOW - 2000).toISOString() }] }) });
  assert.equal(answer.status, 200);
  same("fills.answer", JSON.parse(answer.body));
  assert.equal(JSON.parse(answer.body).accepted, 1);

  // every address it names is one the feed lists, and the limits it states are the service's
  const listed = new Set<string>([...index.calls.map((x: { get: string }) => x.get.split("?")[0]), "/cerious/feed", index.fills.post]);
  const named = new Set([...MANUAL.matchAll(/(?:GET|POST) (\/cerious\/[a-z/]+)/g)].map((m) => m[1]));
  assert.ok(named.size >= 5);
  for (const path of named) assert.ok(listed.has(path), path);
  assert.ok(MANUAL.includes(`More than ${FEED_MAX_PER_MINUTE} calls in a minute`));
  assert.ok(MANUAL.includes(`Up to ${FILLS_MAX_PER_REQUEST} fills a call, 64 KB a call, ${FILLS_MAX_PER_MINUTE} calls a minute.`));
  assert.ok(READING_GOOD_FOR_MIN_SEC === 180 && MANUAL.includes("has had no new reading for three minutes"));
  assert.ok(MANUAL.includes(`up to ${OUTSIDE_LISTED}`));
  // the reasons it quotes are the ones a partner is given, word for word
  for (const why of ["settling", "price", "options", "standIn", "level"] as const) {
    const said = partnerReason({ noFair: null, notGraded: "x", notGradedFor: why }, true) as string;
    assert.ok(MANUAL.includes(`"${said.replace(/'/g, "'")}"`), why);
  }
  assert.ok(MANUAL.includes(`"${partnerReason({ noFair: "x", notGraded: null, notGradedFor: null }, false)}"`));
  // the worked example is the straight line the feed tells a partner to read
  const at = (7372.5 - 7339.73) / 3.45;
  const line = (a: number, b: number): string => (a + (at - 9) * (b - a)).toFixed(2);
  assert.deepEqual([line(46.04, 51.15), line(42.58, 47.8), line(49.33, 54.62)], ["48.59", "45.18", "51.97"]);
  for (const figure of ["= 48.59", "= 45.18", "= 51.97"]) assert.ok(MANUAL.includes(figure), figure);

  // results only, in the words asked for, and no key in the file: the keys are typed into the page by whoever sends it
  const text = MANUAL.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "");
  assert.ok(!/swing|smile|\boptions?\b|strike|slope|smooth|\bcarry\b|gapRatio|tradier|yahoo|MACRO_|BTC_CURVE_|allowance|standard move|volatil|implied/i.test(text), "nothing of the method");
  assert.ok(!/guarantee|protect|risk-free|wallet|scorecard|replay|Lock in|Polymarket|\u2014|\u2013/i.test(text), "the wording rules");
  assert.ok(!MANUAL.includes(FEED_KEY) && !/Bearer [A-Za-z0-9_-]{12,}/.test(text) && !/value="[^"]+"/.test(text), "no key in the file");
  assert.ok(/Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"/.test(MANUAL), "the page can make no network call");
  assert.ok(!/https?:\/\/(?!atticus-btc-curve\.onrender\.com)/.test(MANUAL), "and names no other address");
});

test("the manual is handed out at the partner's own address: under the page key in the address and nothing else, whole, and as a page that can call nowhere and sits in no frame", async () => {
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), fillsKey: FILLS_KEY, otherKeys: [FEED_KEY], now: () => NOW, log: () => undefined });
  const h: BrandHost = { brand, pairs: null, sports: null, indexes: null, feed, curve: () => null, refreshSec: 60, now: () => NOW };
  const at = `/cerious/manual?k=${FEED_KEY}`;
  const got = await brandAsk(h, at);
  assert.deepEqual([got.served, got.status, got.headers["content-type"]], [true, 200, "text/html; charset=utf-8"]);
  // the whole file, byte for byte: a copy with its first part missing has no boxes and no styles
  assert.equal(got.body, MANUAL);
  assert.ok(got.body.startsWith("<!doctype html>") && got.body.trimEnd().endsWith("</html>") && got.body.includes('id="feedKey"') && got.body.includes('id="fillsKey"'));
  assert.ok(!got.body.includes(FEED_KEY) && !got.body.includes(FILLS_KEY), "the page as served holds no key: the feed key is read from the address by the page itself");
  const csp = got.headers["content-security-policy"];
  for (const rule of ["default-src 'none'", "frame-ancestors 'none'", "form-action 'none'", "base-uri 'none'"]) assert.ok(csp.includes(rule), rule);
  assert.ok(!/connect-src|img-src|https?:/.test(csp), "nothing is let out");
  assert.deepEqual([got.headers["x-frame-options"], got.headers["cache-control"], got.headers["referrer-policy"], got.headers["x-robots-tag"]], ["DENY", "no-store", "no-referrer", "noindex, nofollow"]);
  // the page takes the feed key from its own address and tells a reader when it cannot run, cannot print or is cut off
  for (const said of ["window.location.search", "is not running the page", "No print window opened", "This copy of the manual is cut off"]) assert.ok(MANUAL.includes(said), said);

  // no key, a wrong key, the key in a header alone, the fills key, another method: the 404 of an address that does not exist
  const refused: Array<[string, Parameters<typeof brandAsk>[2]]> = [
    ["/cerious/manual", {}],
    ["/cerious/manual?k=not-the-key-0123456789", {}],
    ["/cerious/manual", { headers: { authorization: `Bearer ${FEED_KEY}` } }],
    [`/cerious/manual?k=${FILLS_KEY}`, {}],
    [at, { method: "POST", body: "{}" }],
  ];
  for (const [path, opts] of refused) {
    const no = await brandAsk(h, path, opts);
    assert.deepEqual([no.status, no.body], [404, "not found"], `${opts?.method ?? "GET"} ${path.replace(FEED_KEY, "<key>")}`);
  }
  // it documents the feed, so without the feed it is not there; and a key past its end gets the line every page gets
  assert.equal((await brandAsk({ ...h, feed: null }, at)).status, 404);
  const ended = await brandAsk({ ...h, brand: brandState(CERIOUS, FEED_KEY, [], new Date(NOW - 1000).toISOString()) as BrandState }, at);
  assert.deepEqual([ended.status, ended.body.includes("feedKey")], [410, false]);
  // asking for the manual is not a call on the feed
  assert.equal((feed.health().feed as { calls: number }).calls, 0);
});

/* ---- the sheet: the cleanest contracts, each with a short table ---- */

/** A world with today's brackets and an hourly ladder of fifteen levels, tight and near fair: enough clean contracts to fill a sheet. */
function sheetWorld(): World {
  const w = world(false);
  w.markets.KXINXU = levelMarkets(FWD);
  return w;
}

test("the sheet: the cleanest contracts in one answer, a set number of entries each, no more than three a ladder, and a short sheet says why", async () => {
  let now = NOW;
  const c = collectorOf(sheetWorld(), { clock: () => now });
  const feed = (path: string): { status: number; body: any } => {
    const url = new URL(path, "http://localhost");
    return c.feed(url.pathname, url) as { status: number; body: any };
  };
  assert.equal(feed("/indexes/sheet").status, 503, "before the first reading");
  const d = await c.collectOnce();

  const got = feed("/indexes/sheet");
  const sheet = got.body;
  assert.deepEqual([got.status, sheet.type, sheet.version, sheet.at, sheet.computedAt, sheet.everySec], [200, "atticus.kalshi_sheet", 1, d.at, iso(NOW), 60]);
  assert.deepEqual(sheet.asked, { contracts: 10, rows: 10, perLadder: 3, markets: null, kinds: null, withinMin: null });
  // two ladders are graded, so three from each is all there is: the sheet is short and says so, and is not padded
  const byLadder = new Map<string, number>();
  for (const x of sheet.contracts) byLadder.set(x.event, (byLadder.get(x.event) ?? 0) + 1);
  assert.ok(sheet.contracts.length >= 4 && sheet.contracts.length <= 6 && [...byLadder.values()].every((n) => n <= 3), JSON.stringify([...byLadder]));
  assert.match(sheet.short, new RegExp(`^${sheet.contracts.length} of the 10 asked for: ${sheet.cleanEnough} of the ${sheet.scored} contracts with a score on this reading score ${CLEAN_MIN_PICK} or more; \\d+ more (was|were) left out by the limit of 3 a ladder\\.$`));
  // ranked by the same clean score the rest of the feed carries, the cleanest first
  assert.deepEqual(sheet.contracts.map((x: { rank: number }) => x.rank), sheet.contracts.map((_: unknown, i: number) => i + 1));
  assert.ok(sheet.contracts.every((x: { clean: number }, i: number) => x.clean >= CLEAN_MIN_PICK && (i === 0 || x.clean <= sheet.contracts[i - 1].clean)));
  for (const x of sheet.contracts) {
    const row = partnerRow(d, x.ticker)!;
    assert.deepEqual([x.kalshi, x.fair, x.clean, x.room, x.offset, x.settlesAt], [row.kalshi, row.fair, row.clean, row.room, row.offset, row.settlesAt], `${x.ticker}: the same contract as the contract call gives`);
    assert.deepEqual([x.marketId, x.series, x.tenor, x.secondsLeft], ["sp500", x.event.split("-")[0], x.event === HOURLY ? "hourly" : "daily", 18_000]);
    const t = x.table;
    assert.deepEqual([t.future.symbol, t.count, t.computedAt, t.validUntil], ["ESZ26.CME", 10, iso(NOW), iso(NOW + 60_000)]);
    assert.deepEqual([x.fairAt.length, x.lowAt.length, x.highAt.length, x.offsetAt.length], [10, 10, 10, 10], x.ticker);
    assert.ok(t.from < t.center && t.center < t.from + 9 * t.step, "where this service has the future is inside the table");
    assert.ok(t.readErrorCents >= 0 && t.readErrorCents < 5, `${x.ticker} ${t.readErrorCents}`);
    for (let i = 0; i < 10; i += 1) {
      if (x.fairAt[i] === null) continue;
      assert.ok(x.lowAt[i] <= x.fairAt[i] && x.fairAt[i] <= x.highAt[i], `${x.ticker} at ${i}`);
      // bought Yes on a level gains as the future rises, so the offset against it is sold: under 0
      if (x.kind === "above") assert.ok(x.offsetAt[i] <= 0, `${x.ticker} offset at ${i}`);
    }
    // the platform's own stop numbers are blank until they are given
    assert.deepEqual(x.rules, { jump: null, within: null, levels: null, pulls: null, note: null, set: false });
  }
  assert.ok(sheet.standing.length >= 4 && sheet.standing.every((line: string) => typeof line === "string"));
  assert.ok(!METHOD_WORDS.test(JSON.stringify(sheet)), "nothing of the method on the sheet");

  // the counts are the caller's: more from one ladder fills the sheet, and every table has the entries asked for
  const full = feed("/indexes/sheet?contracts=8&rows=21&perLadder=8").body;
  assert.deepEqual([full.asked, full.contracts.length, full.short], [{ contracts: 8, rows: 21, perLadder: 8, markets: null, kinds: null, withinMin: null }, 8, null]);
  assert.ok(full.contracts.every((x: { table: { count: number }; fairAt: unknown[] }) => x.table.count === 21 && x.fairAt.length === 21));
  // more entries over the same reach: a straight line between two is nearer the curve, on every contract
  const wide = feed("/indexes/sheet?contracts=8&rows=5&perLadder=8").body;
  for (const x of full.contracts) {
    const coarse = wide.contracts.find((y: { ticker: string }) => y.ticker === x.ticker);
    assert.ok(coarse && coarse.table.readErrorCents >= x.table.readErrorCents, `${x.ticker}: ${coarse?.table.readErrorCents} with 5 entries, ${x.table.readErrorCents} with 21`);
    assert.ok(Math.abs(coarse.table.from - x.table.from) < x.table.step && Math.abs(coarse.table.from + 4 * coarse.table.step - (x.table.from + 20 * x.table.step)) < x.table.step, "the same reach either way");
  }
  assert.ok(wide.contracts.some((x: { table: { readErrorCents: number } }) => x.table.readErrorCents > 0));

  // what cannot be asked for is refused in words, and the service's own limits are named
  assert.deepEqual([feed("/indexes/sheet?rows=2").status, feed("/indexes/sheet?contracts=0").status, feed("/indexes/sheet?perLadder=x").status, feed(`/indexes/sheet?rows=${SHEET_LIMITS.rows.max + 1}`).status], [400, 400, 400, 400]);
  assert.match(feed("/indexes/sheet?rows=2").body.error, /^rows: from 3 to 81 \(entries in a table\); 2 was asked for$/);

  // held three seconds like a ladder's table, then worked out as of the new moment
  now = NOW + 1_000;
  assert.equal(feed("/indexes/sheet").body, sheet, "held");
  now = NOW + 4_000;
  assert.equal(feed("/indexes/sheet").body.computedAt, iso(NOW + 4_000));
  // a reading that has stopped being renewed gives no sheet
  now = NOW + (READING_GOOD_FOR_MIN_SEC + 1) * 1000;
  assert.equal(feed("/indexes/sheet").status, 503);
});

test("the sheet's reading error is a ceiling: a straight line through ten entries is never further from the fine table than the figure given, and the band read off it still holds the band", async () => {
  const c = collectorOf(sheetWorld());
  const feed = (path: string): any => {
    const url = new URL(path, "http://localhost");
    return (c.feed(url.pathname, url) as { body: any }).body;
  };
  await c.collectOnce();
  const sheet = feed("/indexes/sheet?contracts=20&perLadder=20&rows=6");
  assert.ok(sheet.contracts.length >= 8);
  const line = (t: { from: number; step: number }, values: Array<number | null>, px: number): number | null => {
    const at = (px - t.from) / t.step;
    const lo = Math.floor(at);
    const a = values[lo];
    const b = values[lo + 1];
    return a === null || b === null || a === undefined || b === undefined ? null : a + (at - lo) * (b - a);
  };
  let checked = 0;
  for (const x of sheet.contracts) {
    const ladder = feed(`/indexes/ladder?event=${x.event}`);
    const fine = ladder.rows.find((r: { ticker: string }) => r.ticker === x.ticker);
    assert.ok(fine.fairAt && ladder.table.count >= 21);
    for (let i = 0; i + 1 < x.table.count; i += 1) {
      for (const part of [0.25, 0.5, 0.75]) {
        const px = x.table.from + (i + part) * x.table.step;
        const [coarse, truth] = [line(x.table, x.fairAt, px), line(ladder.table, fine.fairAt, px)];
        const [low, high, trueLow, trueHigh] = [line(x.table, x.lowAt, px), line(x.table, x.highAt, px), line(ladder.table, fine.lowAt, px), line(ladder.table, fine.highAt, px)];
        if (coarse === null || truth === null || low === null || high === null || trueLow === null || trueHigh === null) continue;
        checked += 1;
        // 0.3 cents is what the fine table's own straight line and the rounding to a hundredth leave
        assert.ok(Math.abs(coarse - truth) <= x.table.readErrorCents + 0.3, `${x.ticker} at ${px}: read ${coarse}, the curve ${truth}, error given ${x.table.readErrorCents}`);
        assert.ok(low <= trueLow + 0.3 && high >= trueHigh - 0.3, `${x.ticker} at ${px}: band read ${low} to ${high}, the band ${trueLow} to ${trueHigh}`);
      }
    }
  }
  assert.ok(checked > 60, `${checked} points checked`);
});

test("the sheet's counts and stop numbers are settings: the service's own defaults, a call's own counts over them, and stop numbers carried to each contract", async () => {
  assert.deepEqual(sheetDefaultsFromEnv({}), { ask: SHEET_DEFAULT, problems: [] });
  // with nothing set the sheet is pointed at the final hour of the S&P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour
  assert.deepEqual(SHEET_DEFAULT, { contracts: 10, rows: 10, perLadder: 3, markets: ["sp500", "nasdaq100"], kinds: ["fifteen", "hourly"], withinMin: 60 });
  assert.deepEqual(sheetDefaultsFromEnv({ MACRO_SHEET_CONTRACTS: "5", MACRO_SHEET_ROWS: "21", MACRO_SHEET_PER_LADDER: "2" }).ask, { ...SHEET_DEFAULT, contracts: 5, rows: 21, perLadder: 2 });
  // which markets and which kinds of contract are ranked: a list in the service's own order, every one when all are named, and a name that is not one refused without being said back
  assert.deepEqual(sheetDefaultsFromEnv({ MACRO_SHEET_MARKETS: "nasdaq100, SP500", MACRO_SHEET_KINDS: "hourly,fifteen,hourly" }).ask, { ...SHEET_DEFAULT, markets: ["sp500", "nasdaq100"], kinds: ["fifteen", "hourly"] });
  assert.deepEqual(sheetDefaultsFromEnv({ MACRO_SHEET_MARKETS: "all", MACRO_SHEET_KINDS: "fifteen,hourly,daily,weekly,monthly,yearly", MACRO_SHEET_WITHIN_MIN: "any" }).ask, SHEET_EVERYTHING);
  // how long a contract may have left: minutes, or any
  assert.deepEqual([sheetDefaultsFromEnv({ MACRO_SHEET_WITHIN_MIN: "30" }).ask.withinMin, (sheetAsk(new URLSearchParams("within=15")) as SheetAsk).withinMin, (sheetAsk(new URLSearchParams("within=any")) as SheetAsk).withinMin], [30, 15, null]);
  assert.equal(sheetAsk(new URLSearchParams("within=soon")), "within: a whole number of minutes from 1 to 10080 (contracts settling within that long), or any");
  assert.deepEqual(sheetDefaultsFromEnv({ MACRO_SHEET_WITHIN_MIN: "0" }).problems, ["MACRO_SHEET_WITHIN_MIN is not a whole number of minutes from 1 to 10080 (contracts settling within that long), or any: 60 is used"]);
  assert.notEqual(sheetKey(SHEET_DEFAULT), sheetKey({ ...SHEET_DEFAULT, withinMin: 30 }));
  const wrong = sheetDefaultsFromEnv({ MACRO_SHEET_MARKETS: "sp500,<russell>", MACRO_SHEET_KINDS: "," });
  assert.deepEqual(wrong.problems, ["MACRO_SHEET_MARKETS is not one or more of sp500, nasdaq100, gold, oil, with commas between, or all: sp500, nasdaq100 is used", "MACRO_SHEET_KINDS is not one or more of fifteen, hourly, daily, weekly, monthly, yearly, with commas between, or all: fifteen, hourly is used"]);
  assert.equal(sheetAsk(new URLSearchParams("kinds=hourly,minutely")), "kinds: one or more of fifteen, hourly, daily, weekly, monthly, yearly, with commas between, or all");
  const narrow = sheetAsk(new URLSearchParams("markets=gold&kinds=all"), { ...SHEET_DEFAULT, kinds: ["hourly"] }) as SheetAsk;
  assert.deepEqual([narrow.markets, narrow.kinds], [["gold"], null], "a call's own list is over the service's, and all is every one");
  assert.notEqual(sheetKey(narrow), sheetKey(SHEET_DEFAULT));
  const bad = sheetDefaultsFromEnv({ MACRO_SHEET_CONTRACTS: "ten", MACRO_SHEET_ROWS: "500" });
  assert.deepEqual([bad.ask, bad.problems.length], [SHEET_DEFAULT, 2]);
  assert.match(bad.problems[0], /^MACRO_SHEET_CONTRACTS is not a whole number from 1 to 40 \(contracts on the sheet\): 10 is used$/);
  assert.deepEqual(sheetAsk(new URLSearchParams("rows=21"), { ...SHEET_EVERYTHING, contracts: 5, perLadder: 2 }), { contracts: 5, rows: 21, perLadder: 2, markets: null, kinds: null, withinMin: null });

  const w = sheetWorld();
  const dir = mkdtempSync(join(tmpdir(), "macro-sheet-"));
  const c = new MacroCollector({
    dataDir: dir,
    optionSource: spxSource(),
    fetchImpl: worldFetch(w),
    prices: { base: "https://prices.test" },
    clock: () => NOW,
    log: () => undefined,
    keeper: { appendImpl: () => undefined },
    sheet: { contracts: 4, rows: 7, perLadder: 2, markets: null, kinds: null, withinMin: null },
    killRules: new KillBook(JSON.stringify({ default: { jump: "10 cents", within: "250 us", levels: "2 of 3", pulls: "both" }, "sp500.hourly": { within: "90 ns" }, KXINX: { pulls: "order", note: "no resting orders after 3:50 PM" } })),
  });
  const d = await c.collectOnce();
  const url = new URL("http://localhost/indexes/sheet");
  const sheet = (c.feed(url.pathname, url) as { body: any }).body;
  assert.deepEqual([sheet.asked, sheet.contracts.length, sheet.short], [{ contracts: 4, rows: 7, perLadder: 2, markets: null, kinds: null, withinMin: null }, 4, null]);
  assert.ok(sheet.contracts.every((x: { table: { count: number } }) => x.table.count === 7));
  const hourly = sheet.contracts.find((x: { event: string }) => x.event === HOURLY).rules;
  const daily = sheet.contracts.find((x: { event: string }) => x.event === EVENT).rules;
  assert.deepEqual(hourly, { jump: { value: 10, unit: "cents" }, within: { value: 90, unit: "ns" }, levels: { resting: 3, taken: 2 }, pulls: "both", note: null, set: true });
  assert.deepEqual(daily, { jump: { value: 10, unit: "cents" }, within: { value: 250, unit: "us" }, levels: { resting: 3, taken: 2 }, pulls: "order", note: "no resting orders after 3:50 PM", set: true });
  assert.deepEqual((c.health() as { sheet: unknown }).sheet, { contracts: 4, rows: 7, perLadder: 2, markets: null, kinds: null, withinMin: null, stopNumbers: "set for 3 keys" });

  // asked for by kind: only the hourly ladder's contracts are ranked, and a short sheet says among what
  const only = (query: string): any => {
    const at = new URL(`http://localhost/indexes/sheet?${query}`);
    return c.feed(at.pathname, at) as { status: number; body: any };
  };
  const hourlies = only("kinds=hourly").body;
  assert.deepEqual([hourlies.asked.kinds, hourlies.asked.markets], [["hourly"], null]);
  assert.ok(hourlies.contracts.length > 0 && hourlies.contracts.every((x: { tenor: string; event: string }) => x.tenor === "hourly" && x.event === HOURLY));
  assert.ok(hourlies.scored < sheet.scored);
  assert.match(hourlies.short, /contracts with a score on this reading among the markets and kinds asked for score 40 or more/);
  const gold = only("markets=gold").body;
  assert.deepEqual([gold.contracts.length, gold.scored], [0, 0]);
  assert.match(gold.short, /^0 of the 4 asked for: 0 of the 0 contracts with a score on this reading among the markets and kinds asked for score 40 or more\.$/);
  assert.deepEqual([only("markets=russell").status, only("markets=russell").body.error], [400, "markets: one or more of sp500, nasdaq100, gold, oil, with commas between, or all"]);

  // by time left: the ladders here settle in five hours, so they are on a sheet of the next six and on none of the next hour, which says why
  const sixHours = only("within=360").body;
  assert.deepEqual([sixHours.asked.withinMin, sixHours.contracts.length > 0, sixHours.contracts.every((x: { secondsLeft: number }) => x.secondsLeft <= 360 * 60)], [360, true, true]);
  assert.deepEqual([only("within=60").body.contracts.length, /settles within 60 minutes of this reading/.test(only("within=60").body.short)], [0, true]);
  // gold has a ladder inside six hours and none of its contracts is scored: that is a different reason, and it is the one given
  assert.equal(only("within=360&markets=gold").body.short, "0 of the 4 asked for: 0 of the 0 contracts with a score on this reading among the markets, kinds and time left asked for score 40 or more.");
  // the service's own default is the final hour of the S&P 500 and Nasdaq 100 contracts settling in 15 minutes or on the hour
  const pointed = indexSheet(d, (c as unknown as { latestReads: Parameters<typeof indexSheet>[1] }).latestReads, NOW, SHEET_DEFAULT);
  assert.deepEqual([pointed.contracts.length, pointed.scored], [0, 0]);
  assert.equal(pointed.short, "0 of the 10 asked for: no contract of the markets and kinds asked for settles within 60 minutes of this reading. The 15 minute and hourly index contracts settle in the New York session, 9:30 AM to 4 PM on a weekday. For any time left ask with within=any, and for every market and kind with markets=all and kinds=all.");
  const lastHour = indexSheet(d, (c as unknown as { latestReads: Parameters<typeof indexSheet>[1] }).latestReads, NOW, { ...SHEET_DEFAULT, withinMin: 300 });
  assert.ok(lastHour.contracts.length > 0 && lastHour.contracts.every((x) => x.tenor === "hourly" && x.marketId === "sp500"), "daily and year-end contracts are not on a sheet pointed at the short ones");

  // with the inputs of the reading not held there is no table to work out, and the sheet says so
  const bare = indexSheet(d, null, NOW, SHEET_EVERYTHING);
  assert.deepEqual([bare.contracts.length, bare.short], [0, "0 of the 10 asked for: the inputs of this reading are not held, so no table can be worked out."]);
});

/* ---- the S&P 500's 15-minute contract, and the series Kalshi lists nothing in ---- */

const QUARTER = "KXINX15M-26NOV301115";
/** The quarter hour that opened at 11:00 with the index at `level`, as Kalshi lists it: one contract, "at least the level it opened on". */
function quarterMarket(level: number, bid: string, ask: string, closesMs: number): RawMacroMarket {
  return market(QUARTER, "15", {
    close_time: iso(closesMs),
    title: "S&P 500 price up in the next 15 mins?",
    strike_type: "greater_or_equal",
    floor_strike: level,
    yes_sub_title: `Target price: $${level.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    yes_bid_dollars: bid,
    yes_ask_dollars: ask,
    yes_bid_size_fp: "800.00",
    yes_ask_size_fp: "900.00",
    rules_primary: "If the value of the S&P 500 index, as calculated by S&P Dow Jones Indices, on Nov 30, 2026 at 11:15 AM EST is at least the close price of the 1-minute candlestick for the S&P 500 at 11:00 AM EST on November 30, 2026, then the market resolves to Yes.",
  });
}

test("the S&P 500's 15-minute contract: a ladder of one level on the same index, graded and tabled until five minutes from settling", async () => {
  let now = NOW;
  const w = world(false);
  // twelve minutes left, the index two points over the level the quarter hour opened on
  w.markets.KXINX15M = [quarterMarket(FWD - 2, "0.5400", "0.5600", NOW + 12 * 60_000)];
  const c = collectorOf(w, { clock: () => now });
  const feed = (path: string): { status: number; body: any } => {
    const url = new URL(path, "http://localhost");
    return c.feed(url.pathname, url) as { status: number; body: any };
  };
  const d = await c.collectOnce();
  const l = d.assets[0].ladders.find((x) => x.event === QUARTER)!;
  assert.deepEqual([l.series, l.tenor, l.secondsLeft, l.rows.length, l.rows[0].kind, l.rows[0].lower, l.notGraded, l.noFair], ["KXINX15M", "fifteen", 720, 1, "above", FWD - 2, null, null]);
  // over the level with twelve minutes to run: better than an even chance, and nowhere near certain
  const fair = l.rows[0].fair!;
  assert.ok(fair.p > 0.5 && fair.p < 0.75 && fair.lo < fair.p && fair.p < fair.hi, `${fair.p} in ${fair.lo} to ${fair.hi}`);
  assert.equal(seriesOf(QUARTER)?.tenor, "fifteen");
  assert.match(renderMacroBody(d), /15 minutes · settles/);

  const one = feed(`/indexes/ladder?event=${QUARTER}`).body;
  assert.deepEqual([one.graded, one.table.future.symbol, one.table.rows, one.rows.length], [true, "ESZ26.CME", 1, 1]);
  // twelve minutes left: the table holds for twelve seconds
  assert.equal(Date.parse(one.table.validUntil) - Date.parse(one.table.computedAt), 12_000);
  const at = one.rows[0].fairAt.filter((v: number | null) => v !== null);
  assert.ok(at.length >= 20 && at[0] < 10 && at[at.length - 1] > 90 && at.every((v: number, i: number) => i === 0 || v >= at[i - 1]), "from near nothing to near a dollar across the table, rising with the future");
  // on the sheet beside the hourly and the daily when it is clean enough, under its own kind
  const listed = feed("/indexes").body.ladders.find((x: { event: string }) => x.event === QUARTER);
  assert.deepEqual([listed.tenor, listed.graded, listed.priced], ["fifteen", true, 1]);

  // inside five minutes of settling it is shown and not graded, and there is no table
  now = NOW + 8 * 60_000;
  for (const [symbol, v] of Object.entries(w.prices)) if (typeof v !== "number") w.prices[symbol] = { ...v, atMs: v.atMs + 8 * 60_000 };
  await c.collectOnce();
  const late = feed(`/indexes/ladder?event=${QUARTER}`).body;
  assert.deepEqual([late.graded, late.notGraded, late.table, late.secondsLeft], [false, "Within five minutes of settling: shown, not graded.", null, 240]);
});

test("the series Kalshi lists nothing in: looked at once an hour, on the health check, one line when one opens, and nothing priced from it", async () => {
  let now = NOW;
  const w = world(false);
  const log: string[] = [];
  const c = collectorOf(w, { clock: () => now, log });
  const waiting = (): Array<{ series: string; openContracts: number | null }> => (c.health() as { waitingOnKalshi: Array<{ series: string; openContracts: number | null }> }).waitingOnKalshi;
  assert.deepEqual(waiting().map((x) => [x.series, x.openContracts]), NOT_LISTED.map((s) => [s.ticker, null]), "before the first look");
  await c.collectOnce();
  assert.deepEqual(waiting().map((x) => x.openContracts), NOT_LISTED.map(() => 0));
  const looks = (): number => w.asked.filter((a) => a.includes("series_ticker=KXRUTD")).length;
  assert.equal(looks(), 1);

  // a minute later it is not asked again; Kalshi lists a Russell 2000 contract, and it is seen within the hour
  w.markets.KXRUTD = [market("KXRUTD-26NOV30", "T2500", { strike_type: "greater", floor_strike: 2500, yes_bid_dollars: "0.4000", yes_ask_dollars: "0.4400" })];
  now = NOW + 60_000;
  for (const [symbol, v] of Object.entries(w.prices)) if (typeof v !== "number") w.prices[symbol] = { ...v, atMs: v.atMs + 60_000 };
  await c.collectOnce();
  assert.deepEqual([looks(), waiting()[0].openContracts], [1, 0]);
  now = NOW + 3_600_000;
  for (const [symbol, v] of Object.entries(w.prices)) if (typeof v !== "number") w.prices[symbol] = { ...v, atMs: v.atMs + 3_540_000 };
  const d = await c.collectOnce();
  assert.deepEqual([looks(), waiting()[0]], [2, { series: "KXRUTD", name: "Russell 2000, daily close", openContracts: 1 }]);
  assert.equal(log.filter((line) => line.includes("KXRUTD")).length, 1);
  assert.match(log.find((line) => line.includes("KXRUTD")) ?? "", /Kalshi now lists 1 open contract\. It is not read or priced here/);
  assert.ok(d.assets.every((a) => a.ladders.every((x) => !x.event.startsWith("KXRUT"))), "seen, not priced");
});

/* ---- the rule sheets, to print ---- */

test("the rule sheets: one for each kind of contract, a blank line for every stop number not given, the numbers in words once they are, and nothing of the method", async () => {
  const sheets = ASSETS.reduce((n, a) => n + a.series.length, 0);
  const c = collectorOf(sheetWorld());
  // before the first reading the sheets are already there: they are the rules, not the reading
  const cold = ask(c, "/rules");
  assert.deepEqual([cold.served, cold.status, (cold.body.match(/<section class="sheet">/g) ?? []).length], [true, 200, sheets]);
  assert.match(text(cold.body), /On this reading No reading yet\./);
  await c.collectOnce();
  const blank = ask(c, "/rules").body;
  const words = text(blank);
  assert.match(words, /S&P 500, 15 minutes Kalshi series KXINX15M/);
  assert.match(words, /S&P 500, hourly Kalshi series KXINXU .*?Table against E-mini S&P 500 future, the nearest quarterly month\..*?Offset Micro E-mini S&P 500 future \(MES\): \$5 an index point\..*?On this reading 1 open, 1 graded\. The next settles Mon, Nov 30, 4:00 PM New York\. Cleanest contract scores \d+ out of 100\./);
  assert.match(words, /Gold, daily Kalshi series KXGOLDD .*?Table against COMEX gold future, the active month\./);
  assert.match(words, /WTI oil, weekly Kalshi series KXWTIW .*?On this reading No ladder of this kind is open on this reading\./);
  // every stop number is a line to write on: two in the first rule, two in the second, one in the third, the note, and two to sign
  assert.equal((blank.match(/class="blank/g) ?? []).length, sheets * 8);
  assert.equal((blank.match(/not given yet: write them in/g) ?? []).length, sheets);
  assert.ok(!METHOD_WORDS.test(words) && !/[\u2013\u2014]/.test(blank), "nothing of the method, and no long dash");

  const set = new MacroCollector({ dataDir: mkdtempSync(join(tmpdir(), "macro-rules-")), optionSource: null, fetchImpl: worldFetch(world()), clock: () => NOW, log: () => undefined, keeper: { appendImpl: () => undefined }, killRules: new KillBook(JSON.stringify({ "sp500.hourly": { jump: "10 cents", within: "250 us", levels: "2 of 3", pulls: "both", note: "<b>none</b>" } })) });
  const given = set.rulesPage();
  assert.match(text(given), /S&P 500, hourly Kalshi series KXINXU .*?Your stop numbers as given Pull when the price moves 10 cents of the Kalshi price inside 250 microseconds\. With orders resting at 3 prices, pull the rest once 2 have been taken\. What is pulled: the resting order and the offsetting future\. Notes: &lt;b&gt;none&lt;\/b&gt;/);
  assert.ok(!given.includes("<b>none</b>"), "a note is text, not markup");
  assert.equal((given.match(/as given/g) ?? []).length, 1, "the other sheets are still blank");

  // under a firm's name: the same sheets inside its shell, behind its key
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), otherKeys: [FEED_KEY], now: () => NOW, log: () => undefined });
  const h: BrandHost = { brand, pairs: null, sports: null, indexes: c, feed, curve: () => null, refreshSec: 60 };
  const page = await brandAsk(h, `/cerious/indexes/rules?k=${FEED_KEY}`);
  assert.deepEqual([page.status, (page.body.match(/<section class="sheet">/g) ?? []).length], [200, sheets]);
  assert.match(page.body, /GET \/cerious\/feed\/indexes\/sheet/);
  assert.ok(page.body.includes("bx-tabs") && !METHOD_WORDS.test(text(page.body)));
  assert.deepEqual([(await brandAsk(h, "/cerious/indexes/rules")).status, (await brandAsk(h, "/cerious/indexes/rules?k=wrong-key-0123456789")).status], [404, 404]);
  // and the index page under the brand points at both
  const index = await brandAsk(h, `/cerious/indexes?k=${FEED_KEY}`);
  assert.ok(index.body.includes(`/cerious/indexes/rules?k=${FEED_KEY}`) && index.body.includes("/cerious/feed/indexes/sheet"));
});

/* ---- the weekly grade, for the firm the feed is for ---- */

test("the weekly grade under a firm's name: a call on the feed and a page behind its key, read off the request, with the firm's own fills asked for when it is built", async () => {
  const c = collectorOf(world());
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "partner-")), fillsKey: FILLS_KEY, otherKeys: [FEED_KEY], now: () => NOW, log: () => undefined });
  const h: BrandHost = { brand, pairs: null, sports: null, indexes: c, feed, curve: () => null, refreshSec: 60 };
  const bearer = { authorization: `Bearer ${FEED_KEY}` };
  const askedFor: number[] = [];
  c.gradeFillsFrom(async (days) => {
    askedFor.push(days);
    return feed.recent(days);
  });
  // a fill sent today and one sent six days ago are both among the fills of the week; one sent eight days ago is not
  const fill = { id: "f-1", ticker: TICKER, side: "buy", contract: "yes", priceCents: 41, qty: 120, at: new Date(NOW - 60_000).toISOString(), feeCents: 180 };
  assert.equal((await brandAsk(h, "/cerious/fills", { method: "POST", headers: { authorization: `Bearer ${FILLS_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ fills: [fill] }) })).status, 200);
  assert.deepEqual((await feed.recent(7)).map((f) => f.id), ["f-1"]);
  assert.deepEqual(await feed.recent(1), await feed.recent(7));

  // the grade is of days that have settled: it is asked for before any reading, and the first ask starts the read
  const first = await brandAsk(h, "/cerious/feed/indexes/grade", { headers: bearer });
  assert.deepEqual([first.status, JSON.parse(first.body).state], [202, "reading"]);
  await c.weekly.pending;
  const ready = await brandAsk(h, "/cerious/feed/indexes/grade", { headers: bearer });
  const doc = JSON.parse(ready.body);
  assert.deepEqual([ready.status, doc.type, doc.version, doc.days, doc.readings, doc.listed.all.trades], [200, "atticus.kalshi_grade", 1, 7, 0, 0]);
  assert.deepEqual(askedFor, [7]);
  // the fill is on a contract no stored reading holds yet: counted, and not graded
  assert.deepEqual([doc.fills.sent, doc.fills.graded, doc.fills.notHere], [1, 0, 1]);
  assert.ok(!METHOD_WORDS.test(ready.body) && !/Lock in|scorecard|replay/i.test(ready.body) && !ready.body.includes(FEED_KEY));
  // the key in the address is refused on the feed, as on every feed call
  assert.equal((await brandAsk(h, `/cerious/feed/indexes/grade?k=${FEED_KEY}`)).status, 400);

  // the page: behind the key, inside the firm's shell; the operator's copy is the same page
  const page = await brandAsk(h, `/cerious/indexes/grade?k=${FEED_KEY}`);
  assert.equal(page.status, 200);
  assert.match(text(page.body), /Weekly grade .*?0 readings .*?Your fills 0 of 1 graded .*?What these figures are not/);
  assert.ok(page.body.includes("bx-tabs") && !METHOD_WORDS.test(text(page.body)) && !/[\u2013\u2014]/.test(page.body));
  assert.deepEqual([(await brandAsk(h, "/cerious/indexes/grade")).status, (await brandAsk(h, "/cerious/indexes/grade?k=wrong-key-0123456789")).status], [404, 404]);
  const own = ask(c, "/grade");
  assert.deepEqual([own.served, own.status], [true, 200]);
  assert.match(text(own.body), /Weekly grade/);
  // and the index page under the brand points at it
  await c.collectOnce();
  const index = await brandAsk(h, `/cerious/indexes?k=${FEED_KEY}`);
  assert.ok(index.body.includes(`/cerious/indexes/grade?k=${FEED_KEY}`) && index.body.includes("GET /cerious/feed/indexes/grade"));
});

test("the sheet gives a picked contract its table wherever it stands on the ladder: a clean contract more than twenty levels from the money is not dropped for want of one", async () => {
  // 81 levels one point apart; the money is at the middle one, and the tightest book is 25 levels under it
  const sd = FWD * 0.14 * Math.sqrt(5 / 8760);
  const far = 7285;
  const w = world(false);
  w.markets.KXINXU = [];
  for (let level = 7270; level <= 7350; level += 1) {
    const mid = Math.round(100 * normCdf((FWD - level) / sd));
    const [bid, offer] = level === far ? [mid - 1, mid] : [Math.max(0, mid - 4), Math.min(100, mid + 4)];
    w.markets.KXINXU.push(market(HOURLY, `T${(level - 0.01).toFixed(2)}`, { strike_type: "greater", floor_strike: level - 0.01, yes_sub_title: `${level.toLocaleString("en-US")} or above`, yes_bid_dollars: (bid / 100).toFixed(4), yes_ask_dollars: (offer / 100).toFixed(4), yes_bid_size_fp: level === far ? "5000.00" : "200.00", yes_ask_size_fp: level === far ? "5000.00" : "200.00" }));
  }
  const c = collectorOf(w);
  const d = await c.collectOnce();
  const ticker = `${HOURLY}-T${(far - 0.01).toFixed(2)}`;
  const ladder = d.assets.flatMap((a) => a.ladders).find((l) => l.event === HOURLY)!;
  const at = ladder.rows.findIndex((r) => r.ticker === ticker);
  const money = ladder.rows.reduce((best, r, i) => (Math.abs((r.lower ?? 0) - FWD) < Math.abs((ladder.rows[best].lower ?? 0) - FWD) ? i : best), 0);
  assert.ok(Math.abs(at - money) > 20, `${Math.abs(at - money)} levels from the money`);
  // the ladder's own table is the twenty either side of the money, and does not hold it
  const whole = (c.feed("/indexes/ladder", new URL(`http://localhost/indexes/ladder?event=${HOURLY}`)) as { body: any }).body;
  assert.ok(whole.table && !whole.rows.some((r: { ticker: string }) => r.ticker === ticker));
  const url = new URL("http://localhost/indexes/sheet?kinds=hourly&perLadder=40&contracts=40");
  const sheet = (c.feed(url.pathname, url) as { body: any }).body;
  const picked = sheet.contracts.find((x: { ticker: string }) => x.ticker === ticker);
  assert.ok(picked, `the far contract is on the sheet: ${sheet.short}`);
  assert.equal(picked.rank, 1, "and it is the cleanest");
  assert.ok(picked.fairAt.length === 10 && picked.fairAt.some((v: number | null) => v !== null));
  // every clean contract of the ladder with a fair price somewhere in the table is on the sheet: none is short of a table for where it stands
  assert.ok(sheet.short === null || !/no table/.test(sheet.short), sheet.short);
});

test("the hedge for a whole book: one futures position a market, the sum of each contract's own, on one grid for every ladder; what cannot be hedged is listed and left out; the positions are answered and not kept", async () => {
  const w = world(false);
  w.markets.KXINXU = levelMarkets(FWD);
  const lines: string[] = [];
  const c = collectorOf(w, { log: lines });
  const d = await c.collectOnce();
  const A = `${HOURLY}-T7309.99`;
  const B = `${HOURLY}-T7329.99`;
  const GOLD = d.assets.find((a) => a.id === "gold")!.ladders[0].rows[0].ticker;
  const ask = (positions: string | null): { status: number; body: any } => {
    const url = new URL("http://localhost/indexes/hedge");
    if (positions !== null) url.searchParams.set("positions", positions);
    return c.feed(url.pathname, url) as { status: number; body: any };
  };
  const near = (a: number, b: number, by: number): boolean => Math.abs(a - b) <= by;

  // what was sent, read: a ticker named twice is added up, one that nets to nothing is dropped, and a list that cannot be read is said to be
  assert.deepEqual(parsePositions(`${A}:600, ${A}:400,${B}:-250.5`), [{ ticker: A, qty: 1000 }, { ticker: B, qty: -250.5 }]);
  assert.deepEqual(parsePositions(`${A}:5,${A}:-5`), []);
  for (const bad of [null, "", " , ", A, `${A}:`, `${A}:many`, `:5`, `${A}:1e3`, `${A}:99999999`, `a b:5`, Array.from({ length: HEDGE_MAX_POSITIONS + 1 }, (_, i) => `T${i}:1`).join(",")]) {
    assert.equal(typeof parsePositions(bad), "string", String(bad).slice(0, 30));
    assert.equal(ask(bad).status, 400);
  }
  assert.match(ask(`${A}:many`).body.error, /a position could not be read .*positions=<Kalshi ticker>:<contracts of Yes held>/);

  // one contract bought: futures sold, the figure its own row of the feed carries (within the financing between the index and its future), and the same again at each futures price of a table
  const one = ask(`${A}:1000`);
  assert.equal(one.status, 200);
  const h = one.body;
  assert.deepEqual([h.type, h.version, h.at, h.computedAt, h.use], ["atticus.kalshi_book_hedge", 1, d.at, new Date(NOW).toISOString(), HEDGE_USE]);
  assert.deepEqual([h.positions, h.unpriced, h.markets.length], [{ sent: 1, hedged: 1, contracts: 1000 }, [], 1]);
  const m = h.markets[0];
  assert.deepEqual([m.marketId, m.market, m.contract, m.dollarsPerUnit, m.positions, m.contracts], ["sp500", "S&P 500", "Micro E-mini S&P 500 future (MES)", 5, 1, 1000]);
  const own = partnerRow(d, A)!.offset!.per1000IfBought;
  assert.ok(m.futures < -1 && near(m.futures / own, 1, 0.01), `the book of one contract is hedged as its row says: ${m.futures} against ${own}`);
  assert.deepEqual(m.ladders, [{ event: HOURLY, settlesAt: iso(CLOSE), positions: 1, contracts: 1000, futures: m.futures }]);
  assert.deepEqual([m.table.future.symbol, m.table.count, m.futuresAt.length, m.table.computedAt], ["ESZ26.CME", HEDGE_POINTS, HEDGE_POINTS, new Date(NOW).toISOString()]);
  // the grid is the ladder's own reach, with our price of the future in the middle of it
  const mid = (HEDGE_POINTS - 1) / 2;
  assert.ok(near(m.table.from + mid * m.table.step, m.table.center, m.table.step / 2) && near(m.futuresAt[mid], m.futures, Math.abs(m.futures) * 0.03));
  const table = (c.feed("/indexes/ladder", new URL(`http://localhost/indexes/ladder?event=${HOURLY}`)) as { body: any }).body.table;
  assert.ok(near(m.table.from, table.from, table.step) && near(m.table.from + (HEDGE_POINTS - 1) * m.table.step, table.from + (table.count - 1) * table.step, table.step), "the same reach as the ladder's table");
  assert.ok(Date.parse(m.table.validUntil) > NOW && Date.parse(m.table.validUntil) <= Date.parse(table.validUntil));
  // a contract at the money needs the most futures where the future is at its level, and fewer either side
  const most = Math.min(...(m.futuresAt as number[]));
  assert.ok(most < m.futuresAt[0] && most < m.futuresAt[HEDGE_POINTS - 1] && (m.futuresAt as number[]).every((v) => v < 0));

  // it is a sum: twice the size is twice the hedge, sold is the reverse, and two contracts of one ladder are their two hedges added, entry by entry
  const twice = ask(`${A}:2000`).body.markets[0];
  const sold = ask(`${A}:-1000`).body.markets[0];
  assert.ok(near(twice.futures, 2 * m.futures, 0.002) && near(sold.futures, -m.futures, 0.002) && sold.futures > 0);
  const b = ask(`${B}:-500`).body.markets[0];
  const both = ask(`${A}:1000,${B}:-500`).body;
  const mb = both.markets[0];
  assert.deepEqual([both.positions, mb.positions, mb.contracts, mb.table], [{ sent: 2, hedged: 2, contracts: 1500 }, 2, 1500, m.table]);
  assert.ok(near(mb.futures, m.futures + b.futures, 0.002) && Math.abs(mb.futures) < Math.abs(m.futures), "the contract sold takes futures off the hedge of the one bought");
  for (let i = 0; i < HEDGE_POINTS; i += 1) assert.ok(near(mb.futuresAt[i], m.futuresAt[i] + b.futuresAt[i], 0.002), `entry ${i}`);
  assert.deepEqual(ask(`${A}:600,${B}:-500,${A}:400`).body.markets, both.markets);

  // two ladders of one market: one number, one grid that covers both, and each ladder's share beside it
  const day = ask(`${TICKER}:800`).body.markets[0];
  const two = ask(`${A}:1000,${TICKER}:800`).body;
  const mt = two.markets[0];
  assert.equal(two.markets.length, 1);
  assert.deepEqual(mt.ladders.map((l: { event: string; contracts: number }) => [l.event, l.contracts]).sort(), [[EVENT, 800], [HOURLY, 1000]].sort());
  assert.ok(near(mt.futures, m.futures + day.futures, 0.003) && near(mt.ladders.reduce((n: number, l: { futures: number }) => n + l.futures, 0), mt.futures, 0.003));
  const end = (t: { from: number; step: number }): number => t.from + (HEDGE_POINTS - 1) * t.step;
  assert.ok(near(mt.table.from, Math.min(m.table.from, day.table.from), 0.01) && near(end(mt.table), Math.max(end(m.table), end(day.table)), mt.table.step));
  assert.equal(Date.parse(mt.table.validUntil), Math.min(Date.parse(m.table.validUntil), Date.parse(day.table.validUntil)));

  // what cannot be hedged is listed with the reason, in no figure, and does not cost the rest their hedge
  const mixed = ask(`${A}:1000,${GOLD}:40,KXNOPE-26:7`).body;
  assert.deepEqual(mixed.markets, h.markets);
  assert.deepEqual(mixed.positions, { sent: 3, hedged: 1, contracts: 1000 });
  assert.deepEqual(mixed.unpriced, [{ ticker: GOLD, qty: 40, why: "No fair price is given for this ladder on this reading." }, { ticker: "KXNOPE-26", qty: 7, why: "No such contract on this reading." }]);
  assert.deepEqual(ask(`KXNOPE-26:7`).body.markets, []);
  // nothing of it is written anywhere: no line logged, and no table held for it
  assert.ok(!lines.some((l) => l.includes(A) || /hedge|position/i.test(l)));
  assert.ok(!METHOD_WORDS.test(JSON.stringify(mixed)));

  // a ladder that is not graded gives no hedge, in the words its line on the feed gives; with the markets shut that is every position
  const SUNDAY = et(2026, 11, 29, 15);
  const shut = shutWorld();
  shut.markets.KXINXU = levelMarkets(FWD);
  const cs = collectorOf(shut, { clock: () => SUNDAY });
  await cs.collectOnce();
  const closed = (cs.feed("/indexes/hedge", new URL(`http://localhost/indexes/hedge?positions=${A}:1000`)) as { status: number; body: any }).body;
  assert.deepEqual([closed.markets, closed.positions, closed.unpriced], [[], { sent: 1, hedged: 0, contracts: 0 }, [{ ticker: A, qty: 1000, why: partnerReason({ noFair: null, notGraded: "x", notGradedFor: "price" }, true) }]]);

  // through a firm's feed: under the key in a header, the positions in a header of their own or in the address, counted by path and nothing of them kept
  const brand = brandState(CERIOUS, FEED_KEY, []) as BrandState;
  const feed = new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "hedge-")), now: () => NOW, log: (l) => lines.push(l) });
  const host: BrandHost = { brand, pairs: null, sports: null, indexes: c, feed, curve: () => null, refreshSec: 60 };
  const bearer = { authorization: `Bearer ${FEED_KEY}` };
  const inHeader = await brandAsk(host, "/cerious/feed/indexes/hedge", { headers: { ...bearer, "x-positions": `${A}:1000,${B}:-500` } });
  const inAddress = await brandAsk(host, `/cerious/feed/indexes/hedge?positions=${A}:1000,${B}:-500`, { headers: bearer });
  assert.deepEqual([inHeader.status, inAddress.status], [200, 200]);
  assert.deepEqual(JSON.parse(inHeader.body), both);
  assert.deepEqual(JSON.parse(inAddress.body), both);
  assert.equal((await brandAsk(host, "/cerious/feed/indexes/hedge", { headers: bearer })).status, 400);
  assert.equal((await brandAsk(host, `/cerious/feed/indexes/hedge?positions=${A}:1000`)).status, 404, "no key, no hedge");
  assert.equal(feed.health().feed.byPath["/indexes/hedge"], 3);
  assert.ok(!JSON.stringify(feed.health()).includes(A) && !lines.some((l) => l.includes(A)));
});

test("the short page under a firm's name: the S&P 500 and the Nasdaq 100, the hourly and 15 minute contracts, five steps, and nothing else; the long page comes back when the view is full", async () => {
  const KEY = "a-cerious-key-0123456789";
  const brand = brandState(CERIOUS, KEY, []) as BrandState;
  const w = world(false);
  // an hourly ladder with one level offered well under its fair price, a 15 minute contract, and the daily ladder and gold the world already holds
  const CHEAP = `${HOURLY}-T7329.99`;
  w.markets.KXINXU = levelMarkets(FWD, { 7330: [6, 8] });
  w.books[CHEAP] = { yes: [["0.0600", "200.00"]], no: [["0.9200", "200.00"]] };
  w.markets.KXINX15M = [quarterMarket(FWD - 2, "0.5400", "0.5600", NOW + 12 * 60_000)];
  const c = collectorOf(w);
  const feed = new BrandFeed({ fillsKey: "a-fills-key-0123456789", dataDir: mkdtempSync(join(tmpdir(), "focus-fills-")), log: () => undefined });
  const hostOf = (over: Partial<BrandHost> = {}): BrandHost => ({ brand, pairs: null, sports: null, indexes: c, feed, curve: () => null, refreshSec: 60, view: "focus", ...over });
  const get = (h: BrandHost, path: string, method = "GET"): { served: boolean } & Answer => {
    const { res, out } = respond();
    const served = serveBrand({ url: path, method, headers: {} } as IncomingMessage, res, new URL(path, "http://localhost"), h);
    return { served, ...out };
  };
  const h = hostOf();
  assert.equal(get(h, `/cerious/indexes?k=${KEY}`).status, 503, "before the first reading the page says so");
  const d = await c.collectOnce();
  assert.ok(d.assets.some((a) => a.id === "gold") && d.assets.find((a) => a.id === "sp500")!.ladders.some((l) => l.tenor === "daily"), "the reading holds more than the page shows");

  // what the page is cut from: two markets, and of each only what settles on the hour or in 15 minutes
  const f = focusReport(d);
  assert.deepEqual(f.assets.map((a) => a.id), [...FOCUS_ASSETS]);
  assert.deepEqual(f.assets[0].ladders.map((l) => [l.event, l.tenor]), [[HOURLY, "hourly"], [QUARTER, "fifteen"]]);
  assert.deepEqual(focusLadders(d.assets.find((a) => a.id === "sp500")!).map((l) => l.event), [HOURLY, QUARTER]);
  assert.ok(f.standouts.length >= 1 && f.standouts.every((s) => s.event === HOURLY || s.event === QUARTER));
  assert.equal(d.assets.find((a) => a.id === "sp500")!.ladders.length, 3, "and the reading itself is left whole");

  const page = get(h, `/cerious/indexes?k=${KEY}`);
  assert.deepEqual([page.served, page.status], [true, 200]);
  const t = text(page.body);
  assert.match(page.body, /<h1>S&amp;P 500 and Nasdaq 100 on Kalshi <small>the contracts that settle on the hour or in 15 minutes/);
  assert.ok(page.body.includes("<title>Cerious Systems · S&amp;P 500 and Nasdaq 100</title>") || page.body.includes("<title>Cerious Systems · S&P 500 and Nasdaq 100</title>"));
  // the five steps, in order, once
  assert.deepEqual(FOCUS_STEPS.map((s) => s.title), ["The question", "Where the index is now", "What yes is worth", "Cheap or dear", "The hedge"]);
  let at = -1;
  for (const [i, s] of FOCUS_STEPS.entries()) {
    const here = page.body.indexOf(`<i>${i + 1}</i>${s.title}</b>`);
    assert.ok(here > at, s.title);
    at = here;
  }
  // the two markets and no other; the two kinds of contract and no other
  assert.deepEqual([...page.body.matchAll(/data-market="([^"]+)"/g)].map((m) => m[1]), ["sp500", "nasdaq100"]);
  assert.deepEqual([...page.body.matchAll(/data-keep="l:([^"]+)"/g)].map((m) => m[1]), [HOURLY, QUARTER]);
  assert.match(t, /Hourly · settles Mon, Nov 30, 4:00 PM ET/);
  assert.match(t, /15 minutes · settles Mon, Nov 30, 11:12 AM ET in 12 minutes/);
  // Kalshi words that contract's level as a target price: the page says it as it says every other level
  assert.match(t, /7,308\.00 or above nearest the index 54 \/ 56 800 × 900 \d+\.\d¢ band/);
  assert.ok(!/Target price/.test(t));
  assert.match(t, /Kalshi lists no hourly or 15 minute contract on the Nasdaq 100 right now\./);
  assert.ok(!page.body.includes(EVENT), "the daily ladder is not on it");
  assert.ok(!/gold|\boil\b|Daily ·|Weekly|Monthly|Yearly|BTC|Bitcoin|Sports|Overview/i.test(t), "no gold, no oil, no later contract, no other tab");
  assert.ok(!/Launch|Cleanest|clean score|Room to quote|\bruns\b|data-ticker=|class="go/i.test(page.body), "no engine box, no score, no room to quote, no count of runs");
  // step four on the row: the one level offered under its band is called cheap, with how far and how much, after the fee
  // step four on the row. The one level offered under its band is 6.3 cents past it on 200 contracts, $13: under the floor the page marks by, so it is named as too small, with no figure to act on, and counted apart at the top
  const gap = f.standouts.find((x) => x.ticker === CHEAP)!;
  assert.ok(gap.side === "buy" && gap.qty === 200 && Math.abs(gap.dollarsAtSize - (gap.pastBandCents * 200) / 100) < 1e-9 && gap.dollarsAtSize > 12 && gap.dollarsAtSize < FOCUS_MIN_DOLLARS);
  assert.match(t, /7,330 or above 6 \/ 8 200 × 200 \d+\.\d¢ band \d+\.\d¢ to \d+\.\d¢ outside the band, too small under \$25 at the size there 7,340 or above/);
  assert.match(t, /Worth \$25 or more 0 1 smaller gap not marked, \$13 together/);
  assert.match(t, /Hourly · settles Mon, Nov 30, 4:00 PM ET in 5\.0 hours nothing worth \$25 at the size there/);
  assert.ok(!/Cheap,|Dear,/.test(t));
  assert.match(t, /inside the band/);
  assert.match(t, /4 Cheap or dear A Kalshi price outside the whole band after Kalshi&#39;s fee, marked when the gap is worth \$25 or more at the size there\. Smaller ones are left unmarked\./);
  assert.match(t, /A price outside its band is marked when the gap times the size there is \$25 or more after that fee: the floor is a placeholder until you give us yours\./);
  // with the floor under it the same level is marked, and the mark leads with the dollars: the gap times the size, after the fee
  const low = text(renderFocusBody(d, { minDollars: 10 }));
  assert.match(low, /7,330 or above 6 \/ 8 200 × 200 \d+\.\d¢ band \d+\.\d¢ to \d+\.\d¢ Cheap, \$13 the offer is 6\.3¢ under the band after the fee, on 200 contracts 7,340 or above/);
  assert.match(low, /Worth \$10 or more 1 1 cheap, \$13 at the sizes there after Kalshi's fee S&P 500/);
  assert.match(low, /in 5\.0 hours 1 cheap · \$13 Each row asks/);
  // the floor is the collector's to set, on the page and on the part of it that is refreshed
  const set = collectorOf(w, { focusMinDollars: 10 });
  await set.collectOnce();
  const setPage = get(hostOf({ indexes: set }), `/cerious/indexes?k=${KEY}`).body;
  assert.ok(/Cheap, \$13/.test(text(setPage)) && /marked when the gap is worth \$10 or more/.test(text(setPage)) && setPage.includes(get(hostOf({ indexes: set }), `/cerious/indexes/fragment?k=${KEY}`).body));
  // step five: no row carries a hedge. A ladder says how many contracts one future covers, from the row that moves most, and the hedge itself is one position for the book
  assert.ok(!/futures per 1,000|Sell \d|Buy \d/.test(t) && !page.body.includes("<th>Hedge"));
  const atm = f.assets[0].ladders[0].rows.find((r) => r.label.startsWith("7,310"))!;
  const covers = 5 / atm.fair!.deltaPerUnit;
  assert.ok(covers > 250 && covers < 350, `one MES against the row nearest the index: ${covers}`);
  assert.match(t, /Hedge\. One MES sold covers about 300 contracts bought at the row nearest the index, and more at any other row\. 15 minutes/);
  assert.match(t, /Hedge\. One MES sold covers about \d+ contracts bought at the row nearest the index\. Nasdaq 100/);
  assert.match(t, /5 The hedge One futures position for the whole book, not one for each row, since a single future covers many contracts\./);
  assert.match(t, /Hedge with MES Micro E-mini S&P 500 future \(MES\) · \$5 an index point/);
  // one tab, the firm's shell, and the logo leads to this page
  assert.equal((page.body.match(/class="bx-tabs"[\s\S]*?<\/nav>/)?.[0].match(/<a /g) ?? []).length, 1);
  assert.ok(page.body.includes(`<a href="/cerious/indexes?k=${KEY}" aria-current="page">S&amp;P 500 and Nasdaq 100</a>`));
  assert.ok(page.body.includes("Analytics by") && !page.body.includes(`/cerious/pairs?k=`) && !page.body.includes(`/cerious/sports?k=`) && !page.body.includes(`/cerious/curve?k=`) && !page.body.includes(`href="/cerious?k=`));
  // how it reaches an engine: the feed, the fills, the manual; and what the page is not
  assert.ok(page.body.includes("<code>GET /cerious/feed/indexes/ladder?event=&lt;Kalshi event&gt;</code>") && page.body.includes("<code>POST /cerious/fills</code>") && page.body.includes(`<a href="/cerious/manual?k=${KEY}">The manual</a>`));
  assert.ok(page.body.includes("<code>GET /cerious/feed/indexes/hedge</code>, your positions in the header <code>x-positions</code>"));
  // what its own price is, said as it is: the index in New York hours, a delayed future at others, and each market's own print time beside it
  assert.match(t, /This page reads once a minute\. In New York trading hours its price is the index itself; at other hours it is a future delayed about ten minutes\. Each market says when its price printed\. So the page shows the method and not a price to trade on\./);
  assert.match(t, /S&P 500 7,310\.00 the S&P 500 index itself · printed Mon, Nov 30, 10:59 AM ET, 60 seconds ago/);
  assert.match(t, /Nothing here places an order or recommends one\./);
  // results only: no setting, no supplier, no input to a fair price, and no dash of either length
  assert.ok(!/MACRO_|BTC_CURVE_|CERIOUS_PAGE|CERIOUS_FILLS/.test(page.body), "no setting names");
  assert.ok(!/option|implied|volatil|swing|carry|Tradier|Yahoo|a test feed/i.test(t), "nothing of how a fair price is made");
  assert.ok(!/[\u2013\u2014]/.test(page.body), "no em dash and no en dash");
  assert.ok(!/guarantee|risk.free|profit/i.test(t));
  assert.ok(!("x-frame-options" in page.headers) && !("content-security-policy" in page.headers), "made to sit in a frame");

  // the part that is refreshed is the part between the steps and the engine lines
  const fragment = get(h, `/cerious/indexes/fragment?k=${KEY}`);
  assert.equal(fragment.status, 200);
  assert.equal(fragment.body, renderFocusBody(d));
  assert.equal(fragment.body, renderFocusBody(d, { minDollars: FOCUS_MIN_DOLLARS }));
  assert.ok(fragment.body.startsWith('<div class="strip">') && page.body.includes(fragment.body));
  assert.ok(page.body.includes(`var BASE="/cerious/indexes",Q="?k=${KEY}&"`));
  // the first ladder is open, and so is any other with a price marked; what a reader opened stays open through the refresh
  assert.ok(fragment.body.includes(`<details class="ladder" data-keep="l:${HOURLY}" open>`));
  assert.ok(page.body.includes("if(kept.hasOwnProperty(k))x.open=kept[k];else if(was[k])x.open=true"));

  // the overview and the three other tabs lead here, keeping the frame mark; nothing is opened without the key
  for (const path of ["/cerious", "/cerious/", "/cerious/pairs", "/cerious/curve", "/cerious/sports"]) {
    const r = get(h, `${path}?k=${KEY}`);
    assert.deepEqual([r.served, r.status, r.headers.location, r.body], [true, 302, `/cerious/indexes?k=${KEY}`, ""], path);
    assert.equal(get(h, `${path}?k=${KEY}&embed=1`).headers.location, `/cerious/indexes?k=${KEY}&embed=1`, path);
    assert.deepEqual([get(h, path).status, get(h, `${path}?k=wrong`).status], [404, 404], path);
  }
  const framed = get(h, `/cerious/indexes?k=${KEY}&embed=1`);
  assert.ok(framed.status === 200 && !framed.body.includes("<img") && framed.body.includes(`/cerious/indexes?k=${KEY}&amp;embed=1`));
  // what an engine asks is the same in both views
  assert.equal(JSON.parse(get(h, `/cerious/indexes/api/outside?k=${KEY}`).body).outside[0].ticker, CHEAP);
  assert.equal(get(h, `/cerious/indexes/rules?k=${KEY}`).status, 200);
  assert.equal(get(h, `/cerious/manual?k=${KEY}`).status, 200);
  assert.equal(get(h, `/cerious/indexes/desk?k=${KEY}`).status, 404);

  // without a key for the fills that line is not there, and without the feed none of the engine lines are
  const noFills = get(hostOf({ feed: new BrandFeed({ dataDir: mkdtempSync(join(tmpdir(), "focus-nofills-")), log: () => undefined }) }), `/cerious/indexes?k=${KEY}`).body;
  assert.ok(noFills.includes("/cerious/feed/indexes/ladder") && !noFills.includes("/cerious/fills"));
  assert.ok(!get(hostOf({ feed: null }), `/cerious/indexes?k=${KEY}`).body.includes("With your engine"));

  // the full view, and a host that names no view: the long page and every tab, as before
  for (const over of [{ view: "full" as const }, { view: undefined }]) {
    const full = get(hostOf(over), `/cerious/indexes?k=${KEY}`);
    assert.equal(full.status, 200);
    assert.match(full.body, /<h1>Indexes, gold, oil <small>Kalshi against fair prices/);
    assert.ok(full.body.includes(`href="/cerious/pairs?k=${KEY}"`) && full.body.includes(EVENT) && !full.body.includes('class="steps"'));
    assert.ok(get(hostOf(over), `/cerious/indexes/fragment?k=${KEY}`).body.includes(EVENT));
    assert.notEqual(get(hostOf(over), `/cerious?k=${KEY}`).status, 302);
  }
  // the focused view with no index part is the full one: the other tabs are not sent to a page that does not exist
  assert.notEqual(get(hostOf({ indexes: null }), `/cerious?k=${KEY}`).status, 302);
  assert.equal(get(hostOf({ indexes: null }), `/cerious/indexes?k=${KEY}`).status, 404);

  // the operator's own page is never the short one, whatever it is asked
  const own = ask(c, "/", { focus: true });
  assert.match(own.body, /<h1>Indexes, gold, oil/);
  assert.ok(c.page({ operator: true, focus: true })!.includes(EVENT));
});

test("the short page with the markets shut: one notice at the top with when trading starts again, and nothing marked", async () => {
  const SUNDAY = et(2026, 11, 29, 15);
  const w = shutWorld();
  w.markets.KXINXU = levelMarkets(FWD, { 7330: [6, 8] });
  const d = await collectorOf(w, { clock: () => SUNDAY }).collectOnce();
  const body = renderFocusBody(d);
  const t = text(body);
  assert.equal(count(body, 'data-part="shut"'), 1);
  assert.match(t, /The markets are shut, so nothing is marked right now\. Fair prices below are as of the last price read\. Futures trade again Sun, Nov 29, 6:00 PM ET , and marking starts on the first reading with a fresh price after that\./);
  assert.match(t, /Worth \$25 or more not marked nothing is marked on this reading/);
  assert.ok(!/Cheap|Dear/.test(t) && /not marked/.test(t));
  assert.equal(count(body, 'class="warn"'), 0, "the reason is said once, not under every ladder");
  assert.ok(!/[\u2013\u2014]/.test(body));

  // one ladder with a reason of its own, in the middle of a trading day: its line says why in a few words, the sentence under it says the rest, and the others are still marked
  const behind = world(false);
  behind.markets.KXINXU = levelMarkets(FWD * 0.997);
  behind.markets.KXINX15M = [quarterMarket(FWD - 2, "0.5400", "0.5600", NOW + 12 * 60_000)];
  behind.prices["^GSPC"] = { price: FWD, atMs: NOW - 600_000 };
  const d2 = await collectorOf(behind).collectOnce();
  const b2 = renderFocusBody(d2);
  const t2 = text(b2);
  assert.equal(focusReport(d2).assets[0].ladders.find((l) => l.event === HOURLY)!.notGradedFor, "level");
  assert.match(t2, /Hourly · settles Mon, Nov 30, 4:00 PM ET in 5\.0 hours not marked: our delayed price is behind Kalshi's own prices/);
  assert.ok(b2.includes(`<p class="warn">${partnerReason({ noFair: null, notGraded: "x", notGradedFor: "level" }, true)!.replace(/'/g, "&#39;")}</p>`));
  assert.ok(!b2.includes('data-part="shut"'), "no notice at the top while another ladder is marked");
  assert.match(t2, /15 minutes · settles Mon, Nov 30, 11:12 AM ET in 12 minutes every Kalshi price is inside its band/);
  assert.ok(!/[\u2013\u2014]|graded/.test(t2.replace(/shown, not graded\./g, "")));
});
