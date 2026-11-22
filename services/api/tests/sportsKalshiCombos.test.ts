/**
 * SPORTS VENUES, COMBOS ON KALSHI: a day of Kalshi's public market data read as the replay of
 * combos reads a record (combosReplay.ts).
 *
 * A trade of the feed as a ticket or a sale, the sample chosen by a hash of the ticker, a combo
 * and a pick as their markets give them, a pick's book by the minute, the day handed to the
 * replay with a ticket counted by the time the exchange expected its picks to be decided, the
 * record as a file, and the view of it on the internal Combos page.
 *
 * The trade, market and candlestick shapes are the exchange's own, read on 21 November 2026.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SportsCollector } from "../src/sportsVenues/collector";
import { renderCombosHtml } from "../src/sportsVenues/combosHtml";
import { COMBO_REPLAY_VERSION, replayCombos } from "../src/sportsVenues/combosReplay";
import {
  candleRowsOf,
  comboFillLine,
  comboFillOfLine,
  comboSampled,
  isKalshiCombo,
  kalshiComboData,
  kalshiComboFillOf,
  kalshiComboOf,
  KALSHI_NOT_A_GAME,
  kalshiGameOf,
  kalshiPickOf,
  tickerHash,
  type CandleRow,
  type KalshiCombo,
  type KalshiComboFill,
  type KalshiPick,
} from "../src/sportsVenues/kalshiCombos";
import { kalshiMostBought, kalshiPicksCameIn, loadKalshiComboRecord, type KalshiComboRecord, type KalshiComboTotals } from "../src/sportsVenues/kalshiCombosRecord";
import { kalshiFeeOf } from "../src/sportsVenues/kalshiRecord";
import { PAYOUT, stakeCharged } from "../src/sportsVenues/lockMath";

const COMBO = "KXMVECROSSCATEGORY0-S20265VFMGRG3GVCPDJGC-BTQNEVZ2Z";
const BUF = "KXNFLGAME-26NOV15BUFNYJ-BUF";
const CLE = "KXNFLGAME-26NOV15HOUCLE-CLE";
const BUF_SPREAD = "KXNFLSPREAD-26NOV15BUFNYJ-BUF3";

// the trade feed's own lines: a taker buying the combo, and a taker selling it back hours later
const BOUGHT = { count_fp: "333.33", created_time: "2026-11-15T16:17:12.619846Z", is_block_trade: false, no_price_dollars: "0.9860", taker_book_side: "bid", taker_outcome_side: "yes", taker_side: "yes", ticker: COMBO, trade_id: "0726a001-ca41-bb4d-f42c-7a415f8091d7", yes_price_dollars: "0.0140" };
const SOLD = { count_fp: "320.51", created_time: "2026-11-15T20:10:20.737321Z", is_block_trade: false, no_price_dollars: "0.9919", taker_book_side: "ask", taker_outcome_side: "no", taker_side: "no", ticker: COMBO, trade_id: "07266381-1861-8299-8f21-803194adb6cf", yes_price_dollars: "0.0081" };

test("a trade of the feed on a combo: a taker on the Yes side bought it, a taker on the No side sold it, and anything else is not one", () => {
  const us = Date.UTC(2026, 10, 15, 16, 17, 12) * 1000 + 619_846;
  assert.deepEqual(kalshiComboFillOf(BOUGHT), { ticker: COMBO, tUs: us, buy: true, price: 140, qty: 33_333 });
  const sold = kalshiComboFillOf(SOLD);
  assert.deepEqual([sold?.buy, sold?.price, sold?.qty], [false, 81, 32_051], "the combo's own price, whichever side took");
  assert.equal(kalshiComboFillOf({ ...BOUGHT, ticker: BUF }), null, "a single market is not a combo");
  assert.equal(kalshiComboFillOf({ ...BOUGHT, is_block_trade: true }), null);
  for (const bad of [{ taker_side: "" }, { created_time: "yesterday" }, { yes_price_dollars: "1.0000" }, { yes_price_dollars: "0" }, { count_fp: "0" }]) assert.equal(kalshiComboFillOf({ ...BOUGHT, ...bad }), null);
  assert.ok(isKalshiCombo(COMBO) && !isKalshiCombo(BUF));
  // kept as a line and read back the same
  const fill = kalshiComboFillOf(BOUGHT) as KalshiComboFill;
  assert.equal(comboFillLine(fill), `${COMBO},${us},y,140,33333`);
  assert.deepEqual(comboFillOfLine(comboFillLine(fill)), fill);
  assert.deepEqual(comboFillOfLine(comboFillLine(sold as KalshiComboFill)), sold);
  for (const bad of ["", "a,b", `${COMBO},0,y,140,1`, `${COMBO},5,x,140,1`, `${COMBO},5,y,10000,1`, `${COMBO},5,y,140,0`]) assert.equal(comboFillOfLine(bad), null);
});

test("the sample: one combo in so many by a hash of its ticker, the same every time and blind to anything but the ticker", () => {
  assert.equal(tickerHash(""), 0x811c9dc5);
  assert.equal(tickerHash("a"), 0xe40c292c, "FNV-1a, 32 bits");
  assert.equal(tickerHash(COMBO), tickerHash(COMBO));
  assert.ok(comboSampled(COMBO, 1) && comboSampled(COMBO, 0), "one in one is every combo");
  const names = Array.from({ length: 20_000 }, (_, i) => `KXMVECROSSCATEGORY0-S2026${(i * 2654435761).toString(36).toUpperCase()}-${i.toString(36).toUpperCase()}`);
  const kept = names.filter((n) => comboSampled(n, 10)).length;
  assert.ok(kept > 1_800 && kept < 2_200, `about a tenth: ${kept}`);
  assert.deepEqual(names.filter((n) => comboSampled(n, 10)), names.filter((n) => tickerHash(n) % 10 === 0));
});

const comboMarket = {
  ticker: COMBO,
  event_ticker: "KXMVECROSSCATEGORY0-S20265VFMGRG3GVCPDJGC",
  created_time: "2026-11-09T11:09:00.153524Z",
  expected_expiration_time: "2026-11-16T03:25:00Z",
  status: "finalized",
  result: "no",
  settlement_value_dollars: "0.0000",
  settlement_ts: "2026-11-15T21:04:35.371758Z",
  volume_fp: "653.84",
  mve_selected_legs: [
    { event_ticker: "KXNFLGAME-26NOV15BUFNYJ", market_ticker: BUF, side: "yes" },
    { event_ticker: "KXNFLGAME-26NOV15HOUCLE", market_ticker: CLE, side: "no" },
  ],
};
const pickMarket = { ticker: BUF, event_ticker: "KXNFLGAME-26NOV15BUFNYJ", created_time: "2026-11-03T05:03:43.648343Z", expected_expiration_time: "2026-11-15T21:00:00Z", status: "finalized", result: "yes", settlement_value_dollars: "1.0000", settlement_ts: "2026-11-15T21:11:29.778992Z", title: "Buffalo wins", yes_sub_title: "Buffalo" };

test("a combo and a pick as their markets give them: the picks with the side each was taken on, how it settled and when, and the game a pick is of", () => {
  const c = kalshiComboOf(comboMarket) as KalshiCombo;
  assert.deepEqual(c, {
    ticker: COMBO,
    createdMs: Date.UTC(2026, 10, 9, 11, 9, 0, 153),
    expectedMs: Date.UTC(2026, 10, 16, 3, 25),
    value: 0,
    settledMs: Date.UTC(2026, 10, 15, 21, 4, 35, 371),
    volume: 65_384,
    legs: [[BUF, "KXNFLGAME-26NOV15BUFNYJ", false], [CLE, "KXNFLGAME-26NOV15HOUCLE", true]],
  });
  assert.equal(kalshiComboOf({ ...comboMarket, status: "active", result: "", settlement_value_dollars: "" })?.value, null, "not settled yet");
  assert.equal(kalshiComboOf({ ...comboMarket, settlement_value_dollars: "", result: "yes" })?.value, PAYOUT, "the result where the value is not given");
  assert.equal(kalshiComboOf({ ...comboMarket, settlement_value_dollars: "0.5000" })?.value, PAYOUT / 2, "a pick tied or cancelled: a part of $1");
  assert.equal(kalshiComboOf({ ...comboMarket, ticker: BUF }), null);
  assert.equal(kalshiComboOf({ ...comboMarket, mve_selected_legs: [comboMarket.mve_selected_legs[0]] }), null, "one pick is not a combo");
  assert.equal(kalshiComboOf({ ...comboMarket, mve_selected_legs: [comboMarket.mve_selected_legs[0], { market_ticker: CLE, side: "maybe" }] }), null);

  const p = kalshiPickOf(pickMarket) as KalshiPick;
  assert.deepEqual(p, { ticker: BUF, event: "KXNFLGAME-26NOV15BUFNYJ", name: "Buffalo wins", expectedMs: Date.UTC(2026, 10, 15, 21), value: PAYOUT, settledMs: Date.UTC(2026, 10, 15, 21, 11, 29, 778) });
  assert.equal(kalshiPickOf({ ...pickMarket, title: "Bills at Jets Winner?", yes_sub_title: "Buffalo" })?.name, "Buffalo (Bills at Jets Winner?)");
  assert.equal(kalshiPickOf({ ...pickMarket, ticker: COMBO }), null);
  // a game's winner and its spread are one game; a market of another shape is its own
  assert.equal(kalshiGameOf("KXNFLGAME-26NOV15BUFNYJ"), "KXNFL 26NOV15BUFNYJ");
  assert.equal(kalshiGameOf("KXNFLSPREAD-26NOV15BUFNYJ"), "KXNFL 26NOV15BUFNYJ");
  assert.notEqual(kalshiGameOf("KXNFLGAME-26NOV15HOUCLE"), kalshiGameOf("KXNFLGAME-26NOV15BUFNYJ"));
  // a time before the sides, and sides with a figure in them, are still a game
  assert.equal(kalshiGameOf("KXBSLGAME-26NOV150500BAHESE"), "KXBSL 26NOV150500BAHESE");
  assert.equal(kalshiGameOf("KXBUNDESLIGATOTAL-26NOV22FCAM05"), kalshiGameOf("KXBUNDESLIGAGAME-26NOV22FCAM05"));
  // not a game between two sides: a price at a time, a day's weather, a tournament, an election. All filed under one name
  for (const event of ["KXBTC15M-26NOV150200", "KXETH15M-26NOV150200", "KXINXU-26NOV16H1000", "KXHIGHNY-26NOV15", "KXPGATOP20-RSM26", "SENATEAK-26", "FED"]) assert.equal(kalshiGameOf(event), KALSHI_NOT_A_GAME, event);
});

test("a pick's book by the minute: the best bid and offer at each minute's end, none where the exchange gives none", () => {
  const raw = [
    { end_period_ts: 1794718860, yes_bid: { close_dollars: "0.7900" }, yes_ask: { close_dollars: "0.8000" }, price: { close_dollars: "0.8000" } },
    { end_period_ts: 1794718800, yes_bid: { close_dollars: "0.7800" }, yes_ask: { close_dollars: "0.8100" } },
    { end_period_ts: 1794718920, yes_bid: { close_dollars: "0.0000" }, yes_ask: { close_dollars: "1.0000" } },
    { yes_bid: { close_dollars: "0.5" } },
  ];
  assert.deepEqual(candleRowsOf(raw), [
    { t: 1794718800_000, bid: 7_800, ask: 8_100 },
    { t: 1794718860_000, bid: 7_900, ask: 8_000 },
    { t: 1794718920_000, bid: 0, ask: 0 },
  ]);
  assert.deepEqual(candleRowsOf(undefined), []);
});

const T = Date.UTC(2026, 10, 15, 5);
const MIN = 60_000;
const HOUR = 60 * MIN;
const totals = (purchases: number): KalshiComboTotals => ({ trades: 1_000, comboTrades: 300, purchases, buyQty: 500_000, buyMicro: 2_000_000_000, sales: 20, sellQty: 40_000, sellMicro: 150_000_000 });

/** A day of three combos: one whose picks are in two games, one whose picks share a game, one with a pick due after the record ends. */
function day(): { fromMs: number; toMs: number; combos: KalshiCombo[]; fills: KalshiComboFill[]; picks: Map<string, KalshiPick>; candles: Map<string, CandleRow[]> } {
  const LATE = "KXNFLGAME-26NOV16DALPHI-DAL";
  const combo = (ticker: string, legs: Array<[string, string, boolean]>, value: number | null, settledMs: number): KalshiCombo => ({ ticker, createdMs: T - HOUR, expectedMs: T + 10 * HOUR, value, settledMs, volume: 0, legs });
  const pick = (ticker: string, expectedMs: number, value: number | null, settledMs: number): KalshiPick => ({ ticker, event: ticker.slice(0, ticker.lastIndexOf("-")), name: ticker, expectedMs, value, settledMs });
  const fill = (ticker: string, atMs: number, buy: boolean, price: number, qty: number, us = 0): KalshiComboFill => ({ ticker, tUs: atMs * 1000 + us, buy, price, qty });
  const rows = (...r: Array<[number, number, number]>): CandleRow[] => r.map(([minute, bid, ask]) => ({ t: T + minute * MIN, bid: bid * 100, ask: ask * 100 }));
  return {
    fromMs: T - 6 * HOUR,
    toMs: T + 12 * HOUR,
    combos: [
      combo("KXMVE-APART", [[BUF, "KXNFLGAME-26NOV15BUFNYJ", false], [CLE, "KXNFLGAME-26NOV15HOUCLE", false]], 0, T + 9 * HOUR),
      combo("KXMVE-SAME", [[BUF, "KXNFLGAME-26NOV15BUFNYJ", false], [BUF_SPREAD, "KXNFLSPREAD-26NOV15BUFNYJ", false]], PAYOUT, T + 8 * HOUR),
      combo("KXMVE-LATE", [[BUF, "KXNFLGAME-26NOV15BUFNYJ", false], [LATE, "KXNFLGAME-26NOV16DALPHI", false]], 0, T + 9 * HOUR),
    ],
    fills: [
      // one order filled in two parts at one microsecond: one ticket of 100 contracts at 20 cents
      fill("KXMVE-APART", T + 30 * MIN + 5_000, true, 2_000, 6_000, 123),
      fill("KXMVE-APART", T + 30 * MIN + 5_000, true, 2_000, 4_000, 123),
      // another buyer half a second later: a second ticket
      fill("KXMVE-APART", T + 30 * MIN + 5_500, true, 2_100, 2_000),
      fill("KXMVE-SAME", T + 40 * MIN + 1, true, 3_000, 1_000),
      // sold back by its holder two hours on, for less
      fill("KXMVE-SAME", T + 160 * MIN, false, 2_500, 1_000),
      fill("KXMVE-LATE", T + 40 * MIN + 1, true, 1_000, 1_000),
    ],
    picks: new Map([
      [BUF, pick(BUF, T + 8 * HOUR, PAYOUT, T + 8 * HOUR)],
      [CLE, pick(CLE, T + 9 * HOUR, 0, T + 9 * HOUR)],
      [BUF_SPREAD, pick(BUF_SPREAD, T + 8 * HOUR, PAYOUT, T + 8 * HOUR)],
      // a Monday game: the exchange expects it decided after the record ends
      [LATE, pick(LATE, T + 30 * HOUR, null, 0)],
    ]),
    candles: new Map([
      // Buffalo goes from 40 to 90 cents while Cleveland holds at 50: the 20 cent ticket is quoted at 45, then Cleveland fades
      [BUF, rows([-300, 40, 42], [200, 90, 92])],
      [CLE, rows([-300, 50, 52], [400, 5, 7])],
      [BUF_SPREAD, rows([-300, 60, 62])],
      [LATE, rows([-300, 50, 52])],
    ]),
  };
}

test("a day handed to the replay: a reading a minute, a ticket the fills of one moment, counted by when its picks were expected to be decided, and the rules on the ones in different games", () => {
  const d = day();
  const data = kalshiComboData(d);
  assert.equal(data.readings.length, 18 * 60 + 1);
  assert.deepEqual([data.readings[0], data.readings[data.readings.length - 1]], [d.fromMs, d.toMs]);
  assert.deepEqual(data.combos.get("KXMVE-APART"), [{ symbol: BUF, sell: false }, { symbol: CLE, sell: false }]);
  assert.deepEqual(data.settled.get("KXMVE-APART"), { value: 0, atMs: T + 9 * HOUR });
  assert.equal(data.settled.has("KXNFLGAME-26NOV16DALPHI-DAL"), false, "a pick not settled has no settlement");
  assert.deepEqual(data.names.get(BUF), { name: BUF, event: "KXNFL 26NOV15BUFNYJ", league: "KXNFLGAME", market: "", startMs: T + 8 * HOUR });
  // a pick's book stands from the minute it is given: 300 minutes before the day is the 60th reading
  assert.deepEqual(data.ticks.get(BUF), { at: [60, 560], bid: [4_000, 9_000], ask: [4_200, 9_200] });
  assert.equal(data.trades.get("KXMVE-APART")?.length, 3);

  const fee = kalshiFeeOf({ series: { fee_type: "quadratic_with_combo_maker_fees", fee_multiplier: 1 } });
  assert.deepEqual(fee, { theta: 0.07 });
  const r = replayCombos(data, { fee: fee!, overAfterMs: 0, fillGapMs: 0, builtAt: "2026-11-21T00:00:00.000Z" });
  // four purchases: the two on the combo with picks in two games, the one whose picks share a game, and one with a pick due after
  // the record ends, which is not counted
  assert.deepEqual(r.tickets, { all: 4, before: 0, trips: 0, unnamed: 0, futures: 0, open: 1, unread: 0, unsettled: 0, counted: 3, followed: 3 });
  assert.deepEqual([r.stretches, r.onMs], [1, 18 * HOUR], "a day read back has no hour missing");
  assert.deepEqual([r.all.n, r.all.zero, r.all.full, r.same.n, r.apartAll.n, r.apart.n], [3, 2, 1, 1, 2, 2]);
  assert.equal(r.apart.stake, stakeCharged({ qty: 10_000, price: 2_000 }, fee!) + stakeCharged({ qty: 2_000, price: 2_100 }, fee!));
  // both tickets could take their stake back once Buffalo was at 90 cents, and both then lost
  assert.deepEqual([r.apart.back, r.apart.backZero, r.apart.zero, r.apart.backNothing, r.apart.bothNothing], [2, 2, 2, 0, 0]);
  // the holder of the ticket whose picks share a game sold it whole, for less than was paid, and the combo then paid
  assert.deepEqual([r.sales.alone, r.sales.soldAll, r.sales.soldUp, r.sales.soldThenFull, r.sales.downPaid, r.sales.downSold], [1, 1, 0, 1, 3_000, 2_500]);
  // with fills a second apart taken together, as on Crypto.com's tape, the two buyers would be one ticket: here they are two
  assert.equal(replayCombos(data, { fee: fee!, overAfterMs: 0 }).tickets.all, 3);
});

test("the record as a file, the view of it on the internal Combos page, and the page on the service", () => {
  const d = day();
  const fee = { theta: 0.07 };
  const data = kalshiComboData(d);
  const replay = (x: typeof data) => replayCombos(x, { fee, overAfterMs: 0, fillGapMs: 0, builtAt: "2026-11-21T00:00:00.000Z" });
  const report = replay(data);
  // the combo with the most purchases, and the day without it: here the one with picks in two games, bought twice (three fills)
  const most = kalshiMostBought(data, report, replay);
  assert.deepEqual([most?.picks, most?.group, most?.tickets, most?.value], [[BUF, CLE], "apart", 2, 0]);
  assert.equal(most?.stake, report.apart.stake);
  assert.deepEqual([most?.without.all.n, most?.without.same.n, most?.without.apartAll.n, most?.without.apart.n, most?.without.all.full], [1, 1, 0, 0, 1]);
  assert.equal(data.combos.size, 3, "the day itself is left as it was");
  assert.equal(kalshiMostBought({ ...data, trades: new Map() }, report, replay), null, "no purchase, no such combo");
  // the picks against their prices at the start of the day, once for each purchase that holds one: Buffalo (41 cents, came in)
  // five times, Cleveland (51 cents, did not) three times, Buffalo's spread (61 cents, came in) once; the Monday pick has not settled
  const cameIn = kalshiPicksCameIn(data, T);
  assert.equal(cameIn.picks, 9);
  assert.ok(Math.abs(cameIn.implied - (5 * 0.41 + 3 * 0.51 + 0.61)) < 1e-9);
  assert.equal(cameIn.won, 6);
  const record: KalshiComboRecord = { ...report, venue: "kalshi", buyFromMs: T, buyToMs: T + 24 * HOUR, oneIn: 10, day: totals(4_321), after: totals(12), most, cameIn };
  const dir = mkdtempSync(join(tmpdir(), "kalshi-combos-"));
  const path = join(dir, "record.json");
  writeFileSync(path, JSON.stringify(record));
  assert.deepEqual(loadKalshiComboRecord(path), record);
  writeFileSync(join(dir, "old.json"), JSON.stringify({ ...record, v: COMBO_REPLAY_VERSION + 1 }));
  assert.equal(loadKalshiComboRecord(join(dir, "old.json")), null, "a record of another version is not read");
  writeFileSync(join(dir, "other.json"), JSON.stringify(report));
  assert.equal(loadKalshiComboRecord(join(dir, "other.json")), null, "Crypto.com's record is not Kalshi's");
  assert.equal(loadKalshiComboRecord(join(dir, "none.json")), null);

  const html = renderCombosHtml(record, { nav: "<nav>NAV</nav>", views: "<nav>VIEWS</nav>", kalshi: record });
  assert.ok(html.includes("<nav>NAV</nav><h1>Lock in on combos, replayed on real tickets: Kalshi</h1>\n<nav>VIEWS</nav>"));
  assert.ok(html.includes("follows one in 10 to its settlement"), "the sample, in the lead");
  assert.ok(html.includes("Tickets counted <b>3</b> <small>on one combo in 10 · 4,321 purchases of combos that day in all</small>"));
  assert.ok(html.includes("<b>The day, and the sample.</b>") && html.includes("4,321 purchases of combos for $2,000 before fees"));
  assert.ok(html.includes("none missing") && !html.includes("The hours this record missed") && !html.includes("keeper"), "a day read back whole: no keeper, no hours missed");
  assert.ok(html.includes("0.07 × price × (1 − price) a contract"));
  assert.ok(html.includes("Kalshi's public market-data API") && !html.includes("Crypto.com"), "Kalshi's page names Kalshi only");
  assert.ok(html.includes("<li><b>A sample.</b> One combo in 10"));
  // the sample leans on its most-bought combo, and the page says by how much and what stands without it
  assert.ok(html.includes(`<b>One combo, counted many times.</b> A few combos are bought by thousands. The most bought in this sample, ${BUF} + ${CLE}, was bought 2 times`));
  assert.ok(html.includes("and it finished at $0. A sample of one combo in 10 holds such a combo at 10 times its weight, or not at all. Here it is 67% of the tickets counted"));
  assert.ok(html.includes("Without it, 0% of tickets finish at $0 (67% with it)."));
  assert.ok(html.includes("What holders sold by hand is counted only on combos with one ticket"));
  // what kind of day it was: said when the picks came in well above or below their prices
  assert.ok(html.includes("<b>The kind of day it was.</b> The picks people put in their combos came in more often than their prices said they would. Counting each pick once for every purchase that holds it, the prices at the start of the day expected 47% to come in and 67% did."));
  assert.ok(html.includes("Do not read one day's dollars as what the rules earn or cost."));
  const even = { ...record, cameIn: { picks: 100, implied: 60, won: 61 } };
  assert.ok(!renderCombosHtml(even, { kalshi: even }).includes("The kind of day it was"));
  const down = { ...record, cameIn: { picks: 100, implied: 60, won: 50 } };
  assert.ok(renderCombosHtml(down, { kalshi: down }).includes("came in less often than their prices said they would"));
  // a combo that is under a hundredth of the tickets is not worth the words, and a record built before this has none
  const small = { ...record, most: { ...most!, tickets: 0 } };
  assert.ok(!renderCombosHtml(small, { kalshi: small }).includes("counted many times"));
  const { most: _none, cameIn: _no, ...older } = record;
  assert.ok(!renderCombosHtml(older as KalshiComboRecord, { kalshi: older as KalshiComboRecord }).includes("counted many times"));
  assert.ok(!html.includes("—") && !html.includes("undefined") && !html.includes("NaN"));
  const none = renderCombosHtml(null, { nav: "", kalshi: null });
  assert.ok(none.includes("No record is shipped yet") && none.includes("sportsKalshiCombosBuild.ts") && !none.includes("—"));

  const INTERNAL = "internal-key-0123456789";
  const READER = "reader-key-0123456789";
  const collector = new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { internal: INTERNAL, prospect: READER }, dkexRecordPath: null, comboRecordPath: null, kalshiComboRecordPath: path });
  const get = (at: string): { status: number; body: string } => {
    const out = { status: 0, body: "" };
    const res = { writeHead: (status: number) => ((out.status = status), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    assert.ok(collector.audience({} as IncomingMessage, res, new URL(at, "http://localhost")), at);
    return out;
  };
  const page = get(`/lockin/combos/kalshi?k=${INTERNAL}`);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes("replayed on real tickets: Kalshi") && page.body.includes("Tickets counted <b>3</b>"));
  assert.ok(page.body.includes(`<a href="/lockin/combos?k=${INTERNAL}">Crypto.com's exchange</a> · <b>Kalshi</b>`), "the two views link to each other");
  assert.ok(get(`/lockin/combos?k=${INTERNAL}`).body.includes(`<b>Crypto.com's exchange</b> · <a href="/lockin/combos/kalshi?k=${INTERNAL}">Kalshi</a>`));
  assert.equal(get(`/prospect/combos/kalshi?k=${READER}`).status, 404, "a reader's key does not open it");
  assert.equal(get(`/lockin/combos/kalshi?k=${READER}`).status, 404);
});

test("the record of Kalshi's combos shipped with the code, when there is one: of this version, a sample of a whole day, with tickets counted", () => {
  const shipped = loadKalshiComboRecord();
  if (!shipped) return;
  assert.equal(shipped.v, COMBO_REPLAY_VERSION);
  assert.equal(shipped.stretches, 1, "no hour missing");
  assert.ok(shipped.tickets.counted > 0 && shipped.all.n === shipped.tickets.counted && shipped.tickets.followed === shipped.tickets.counted);
  assert.equal(shipped.apartAll.n + shipped.same.n, shipped.all.n);
  assert.equal(shipped.apart.n, shipped.apartAll.n);
  assert.ok(shipped.oneIn >= 1 && shipped.day.purchases >= shipped.tickets.all);
  const html = renderCombosHtml(shipped, { nav: "", kalshi: shipped });
  assert.ok(!html.includes("—") && !html.includes("undefined") && !html.includes("NaN"));
});
