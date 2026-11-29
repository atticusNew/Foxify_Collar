/**
 * The index, gold and oil ladders end to end with no network: Kalshi's listing turned into
 * ladders, the price each is set against, a whole reading graded and confirmed against the
 * order book, the runs counted and written, the page, and the addresses it is served at.
 *
 * Kalshi's answers here are in the shape its public API gave on 29 November 2026.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { black76Call, normCdf } from "../src/btcCurve/model";
import { assetSpec, etToUtcMs } from "../src/btcCurve/macro/contracts";
import { joinBrackets, laddersFromMarkets, rowFromMarket, type RawMacroMarket } from "../src/btcCurve/macro/kalshi";
import { PriceBook, READER_NAME, cashIsLive, forwardAt, readPrice, referenceFor } from "../src/btcCurve/macro/prices";
import { CLEAN_MIN_PICK, GRADE_MAX_OPTION_AGE_SEC, GRADE_MAX_PRICE_AGE_SEC, cleanScore, gradeLadder, kalshiMiddle, moneyRateOf, nearRows, rowPayload, stepRuns, summariseEpisodes, type OpenRun } from "../src/btcCurve/macro/report";
import { MacroCollector, macroCollectorFromEnv, storedReading } from "../src/btcCurve/macro/collector";
import { et as etWords, offsetWords, renderMacroBody, sizeWords, span } from "../src/btcCurve/macro/html";
import { CERIOUS, brandState, type BrandState } from "../src/btcCurve/brand";
import { serveBrand, type BrandHost } from "../src/btcCurve/brandRoutes";
import { buildSmile, type OptionSource } from "../src/btcCurve/macro/options";
import type { ChainRow, LadderRow, MacroLadder, MacroSmile, OptionChain, PriceRead, Standout } from "../src/btcCurve/macro/types";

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

const read = (symbol: string, price: number, atMs: number): PriceRead => ({ symbol, name: symbol, price, atMs, fetchedAtMs: atMs });

function chartFetch(prices: Record<string, { price: number; atMs: number } | number>, asked: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const m = /\/v8\/finance\/chart\/([^?]+)/.exec(String(url));
    if (!m) throw new Error(`unexpected address ${url}`);
    const symbol = decodeURIComponent(m[1]);
    asked.push(`${symbol} as ${new Headers(init?.headers).get("user-agent")}`);
    const p = prices[symbol];
    if (p === undefined) return new Response("{}", { status: 404 });
    if (typeof p === "number") return new Response("no", { status: p });
    return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: p.price, regularMarketTime: Math.round(p.atMs / 1000) } }] } }), { status: 200 });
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

test("gold and oil prices: gold against the active future, oil against the month its own rule names", async () => {
  const gold = await referenceFor(assetSpec("gold"), null, new PriceBook({ fetchImpl: chartFetch({ "GC=F": { price: 3668.5, atMs: NOW - 600_000 } }) }), NOW);
  assert.ok(gold && gold.read.symbol === "GC=F" && gold.carryPerYear === 0);
  assert.equal(forwardAt(gold, NOW + 30 * 86_400_000, NOW), 3668.5);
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
  assert.equal(gradeLadder(sp, spLadder(cheap), spRef(NOW - 31 * 60_000), [smile], NOW, { maxPriceAgeSec: 3600 }).notGraded, null);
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
const goldRef = (price = 3668.5) => ({ asset: "gold" as const, read: read("GC=F", price, NOW - 600_000), what: "active COMEX gold future", carryPerYear: 0, carryNote: "", reads: [] });
/** options on the gold fund for today's close, quoted ten minutes ago: 16% a year at every strike */
const gldSmile: MacroSmile = { symbol: "GLD", expiryMs: CLOSE, asOfMs: NOW - 600_000, forward: 338.2, discount: 1, points: [-0.05, -0.025, 0, 0.025, 0.05].map((k) => ({ k, iv: 0.16 })) };

test("gold is set against a stand-in price: the ladder is graded while Kalshi's own prices agree with it, and shown ungraded when they sit apart", () => {
  const gold = assetSpec("gold");
  assert.equal(gold.standIn, true);
  assert.ok(!assetSpec("sp500").standIn && !assetSpec("nasdaq100").standIn);
  // Kalshi's ladder centred on the active future, as it was on 29 November 2026
  const agree = gradeLadder(gold, goldLadder(3668.5), goldRef(), [gldSmile], NOW);
  assert.ok(agree.kalshiMiddle !== null && Math.abs(agree.kalshiMiddle - 3668.5) < 1.5, `Kalshi's middle ${agree.kalshiMiddle}`);
  assert.deepEqual([agree.forward, agree.notGraded, agree.noFair], [3668.5, null, null]);
  assert.ok(agree.rows.filter((r) => r.fair).length >= 10 && agree.rows.some((r) => r.clean !== null), "graded, and its rows scored");
  // the same future with Kalshi's ladder centred $28.50 lower, as it would be if the index followed the month before
  const apart = gradeLadder(gold, goldLadder(3640), goldRef(), [gldSmile], NOW);
  assert.ok(apart.kalshiMiddle !== null && Math.abs(apart.kalshiMiddle - 3640) < 1.5, `Kalshi's middle ${apart.kalshiMiddle}`);
  assert.match(apart.notGraded ?? "", /^Kalshi's own prices put the middle of this market at 3,6(39|40|41)\.\d\d, and the price read puts it at 3,668\.50\. That is further apart than a stand-in price is allowed to sit \(\d\.\d\d\), so the price read may not be following what these contracts settle on: shown, not graded\.$/);
  assert.ok(apart.rows.some((r) => r.fair) && apart.rows.every((r) => !r.buy && !r.sell && r.clean === null), "every row would stand out; none is listed");
  assert.deepEqual([apart.cleanest, apart.pick], [null, null]);
  // the allowance: 0.1% of the price for the stand-in, and a tenth of one standard move to settlement. $4 apart is inside it; $8 is not.
  assert.equal(gradeLadder(gold, goldLadder(3664.5), goldRef(), [gldSmile], NOW).notGraded, null);
  assert.match(gradeLadder(gold, goldLadder(3660.5), goldRef(), [gldSmile], NOW).notGraded ?? "", /further apart than a stand-in price is allowed to sit/);
  // a ladder whose prices do not say where the middle is gets graded as before
  const oneSided = goldLadder(3668.5);
  for (const r of oneSided.rows) r.bidQty = 0.4;
  const blind = gradeLadder(gold, oneSided, goldRef(), [gldSmile], NOW);
  assert.deepEqual([blind.kalshiMiddle, blind.notGraded], [null, null]);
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
  assert.match(page, new RegExp(`data-id="${EVENT}-B7337"[^>]*>.*?<td>–</td>.*?no size on one side`), "no gap is worked out against it, and the score says why");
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
  assert.ok(page.includes(`<button type="button" class="go" data-ladder="${EVENT}" disabled>Launch</button><span class="picklabel">no contract scores 40 or more: press use on a row to send it</span>`));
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
  assert.match(body, /swing from the options settling Mon, Nov 30, 4:00 PM ET, which settle on that morning's opening prices and not at the close this contract names, quoted Mon, Nov 30, 10:50 AM ET/);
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
  prices: Record<string, { price: number; atMs: number } | number>;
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

function collectorOf(w: World, over: { source?: OptionSource | null; clock?: () => number; written?: Array<{ path: string; data: string }>; log?: string[] } = {}): MacroCollector {
  const dir = mkdtempSync(join(tmpdir(), "macro-collector-"));
  const written = over.written ?? [];
  return new MacroCollector({
    dataDir: dir,
    intervalSec: 60,
    storeEverySec: 120,
    optionSource: over.source === undefined ? spxSource([], over.clock) : over.source,
    fetchImpl: worldFetch(w),
    prices: { base: "https://prices.test" },
    clock: over.clock ?? (() => NOW),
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
    prices: { "^GSPC": { price: FWD, atMs: NOW - 60_000 }, "ESZ26.CME": { price: 7325, atMs: NOW - 600_000 }, "ESH27.CME": { price: 7398, atMs: NOW - 600_000 }, "GC=F": { price: 3668.5, atMs: NOW - 600_000 } },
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
  assert.ok(gold.reference?.read.price === 3668.5 && gold.ladders[0].forward === 3668.5 && gold.ladders[0].rows[0].fair === null, "gold shows its ladder and price, and no fair price without its options");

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
  // the reading as a whole: the cleanest contract on it, the limits it was graded under, and no reading-wide interest rate from one day of options
  assert.deepEqual([d.cleanest?.asset, d.cleanest?.event, d.cleanest?.ticker, d.cleanest?.settlesAt], ["sp500", EVENT, d.assets[0].ladders[0].cleanest, iso(CLOSE)]);
  assert.equal(d.cleanest?.score, d.assets[0].ladders[0].rows.find((r) => r.ticker === d.cleanest?.ticker)?.clean);
  assert.deepEqual([d.maxOptionAgeSec, d.maxPriceAgeSec, d.moneyRate], [2700, 1800, null]);
  assert.equal(d.assets[0].ladders[0].pick, TICKER, "Launch sends the contract outside its band");

  const h = c.health();
  assert.deepEqual([h.warm, h.cycles, h.optionSource, h.outsideBand, h.pricesNotAnswering], [true, 1, "feed", 1, 0]);
  assert.deepEqual((h.markets as Record<string, unknown>).sp500, { ladders: 1, price: "read", options: "read", seriesNotAnswering: 0 });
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
  assert.match(t, /Engine endpoint, the API, and how to read this/);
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
  assert.ok(page.body.includes("<small>under the band</small>") && page.body.includes(`data-label="7,325 to 7,349.99 · outside the band"`));
  assert.ok(!renderMacroBody({ ...d, minPastBandCents: 50 }).includes("<small>under the band</small>"));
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
  assert.ok(!/How long they last/.test(operator));
  assert.ok(!/Fair price<\/th>/.test(c.page({ operator: true }) ?? ""), "no fair price column without option quotes");
  // the same reading for a reader who is not the operator: no setting names, no failure detail
  const guest = c.page({ operator: false }) ?? "";
  assert.ok(!/MACRO_|BTC_CURVE_|render\.com|Tradier/i.test(guest), "no setting or supplier names");
  assert.match(text(guest), /no source of option quotes is connected/);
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
  assert.match(page.body, /<h1>Indexes, gold, oil <small>Kalshi against futures and options/);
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
