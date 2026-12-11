/**
 * Grading the index, gold and oil fair prices against Kalshi's settlements
 * (src/btcCurve/macro/grade.ts), and its place on the edge scorecard.
 *
 * No network: Kalshi's listing is a function here. The stored lines are written by hand in the
 * shape the collector stores (collector.ts, storedReading), with prices chosen so every figure
 * below can be worked out on paper.
 *
 *   npx tsx --test tests/btcMacroGrade.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { takerFeeCents } from "../src/btcCurve/analytics";
import { FEW_LADDERS, ORDER_SIZES, ResultBook, gradeIndexes, orderSizeOf, readEventResult, seriesOf, timeLeftOf, verdictOf, type FillToGrade, type GradeCut, type IndexGrade } from "../src/btcCurve/macro/grade";
import { GRADE_NOTES, PAPER_WORDS, WeeklyGrade, partnerGrade, renderWeeklyHtml, weeklyAnswer, type PartnerGrade, type WeeklyView } from "../src/btcCurve/macro/weekly";
import { Scorecard, buildScorecard, type ScorecardView } from "../src/btcCurve/scorecard";
import { renderScorecardHtml } from "../src/btcCurve/scorecardHtml";

const DAY = "2026-11-20";
const at = (hhmm: string) => `${DAY}T${hhmm}:00.000Z`;
const NOW = Date.parse(at("23:00"));

/** the S&P 500 ladder on the hour that closes at 15:00 UTC, and gold's ladder on the day that closes at 22:00 UTC */
const A = "KXINXU-26NOV20H1000";
const B = "KXGOLDD-26NOV20";
/** past its close with no result on Kalshi yet, and not yet closed */
const WAITING = "KXINXU-26NOV20H1700";
const OPEN = "KXNASDAQ100-26NOV21";

type Row = [string, number, number, number, number, number | null, number | null, number | null];
const T1: Row = ["T1", 60, 64, 10, 10, 70, 66, 74];
const T2: Row = ["T2", 30, 34, 10, 10, 20, 16, 24];
const T3: Row = ["T3", 40, 44, 10, 10, 50, 45, 55];
const noFair = (r: Row): Row => [r[0], r[1], r[2], r[3], r[4], null, null, null];
const ladder = (e: string, s: string, rows: Row[], over: Record<string, unknown> = { g: 1, fee: 0.07 }) => ({ e, s, f: 100, sym: "X", band: 0.001, rows, ...over });
const markets = [
  { id: "sp500", price: { symbol: "ESZ26.CME", px: 7000, printedAt: at("13:59"), carry: 0 }, options: { asOf: at("13:59"), atm: 0.2 } },
  { id: "gold", price: { symbol: "GCG27.CMX", px: 3600, printedAt: at("13:59"), carry: 0 }, options: { asOf: at("13:59"), atm: 0.2 } },
];

/**
 * Three readings five minutes apart.
 *   14:00  both ladders graded, every row two-sided; T1 listed to buy at 64 and T2 to sell at 30
 *   14:05  both graded; gold's row is 5 bid, 95 offered, and a second gold row has no bid; T1 still listed, T2 not
 *   14:10  the S&P ladder shows no fair price; gold's ladder is shown and not graded; T2 listed again, at 31
 */
const LINES = [
  {
    at: at("14:00"),
    v: 1,
    markets,
    ladders: [ladder(A, at("15:00"), [T1, T2]), ladder(B, at("22:00"), [T3]), ladder(WAITING, at("22:00"), [T1]), ladder(OPEN, "2026-11-21T21:00:00.000Z", [T1]), ladder("KXOTHER-26NOV20", at("15:00"), [T1])],
    outside: [
      [`${A}-T1`, "buy", 64, 10, 2, 1],
      [`${A}-T2`, "sell", 30, 5, 6, 1],
    ],
  },
  { at: at("14:05"), v: 1, markets, ladders: [ladder(A, at("15:00"), [T1, T2]), ladder(B, at("22:00"), [["T3", 5, 95, 10, 10, 50, 45, 55], ["T4", 0, 14, 0, 10, 12, 8, 16]])], outside: [[`${A}-T1`, "buy", 64, 10, 2, 1]] },
  { at: at("14:10"), v: 1, markets, ladders: [ladder(A, at("15:00"), [noFair(T1), noFair(T2)]), ladder(B, at("22:00"), [T3], { g: 0, fee: 0.07 })], outside: [[`${A}-T2`, "sell", 31, 4, 7, 1]] },
];

function dirWith(lines: unknown[], day = DAY): string {
  const dir = mkdtempSync(join(tmpdir(), "btc-macro-grade-"));
  writeFileSync(join(dir, `ladders-${day}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

const SETTLED: Record<string, Array<{ ticker: string; result: string; expiration_value?: string }>> = {
  [A]: [
    { ticker: `${A}-T1`, result: "yes", expiration_value: "7012.34" },
    { ticker: `${A}-T2`, result: "no", expiration_value: "7012.34" },
    // a contract of another ladder, and one with no result, are not this ladder's results
    { ticker: "KXINXU-26NOV20H1100-T1", result: "yes" },
    { ticker: `${A}-T9`, result: "" },
  ],
  [B]: [
    { ticker: `${B}-T3`, result: "yes", expiration_value: "3611.5" },
    { ticker: `${B}-T4`, result: "no", expiration_value: "3611.5" },
  ],
};

/** Kalshi's public listing as a function: what it was asked, and what it answers. */
function kalshi(answers = SETTLED, opts: { status?: (event: string, n: number) => number } = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(String(input));
    const event = url.searchParams.get("event_ticker") ?? "";
    asked.push(event);
    assert.equal(url.searchParams.get("status"), "settled");
    assert.ok(url.pathname.endsWith("/markets"));
    const status = opts.status?.(event, asked.filter((e) => e === event).length) ?? 200;
    if (status !== 200) return new Response("no", { status });
    return new Response(JSON.stringify({ markets: answers[event] ?? [], cursor: "" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { asked, fetchImpl };
}

const near = (a: number | null | undefined, b: number, tol = 1e-6) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= tol, `${a} is not ${b}`);

test("a ladder's result off Kalshi's listing: which contracts paid and the value it settled on; none listed yet is null; a refusal is retried once and then thrown", async () => {
  const k = kalshi();
  assert.deepEqual(await readEventResult(A, { fetchImpl: k.fetchImpl }), { e: A, value: 7012.34, rows: { T1: 1, T2: 0 } });
  assert.equal(await readEventResult(WAITING, { fetchImpl: k.fetchImpl }), null, "no result listed yet");

  // asked to slow down once: asked again after the pause, and the answer is read
  const slow = kalshi(SETTLED, { status: (_e, n) => (n === 1 ? 429 : 200) });
  assert.deepEqual((await readEventResult(B, { fetchImpl: slow.fetchImpl, pauseMs: 0 }))?.rows, { T3: 1, T4: 0 });
  assert.deepEqual(slow.asked, [B, B]);

  // still refused, or an error: thrown with the status, never read as no result
  const down = kalshi(SETTLED, { status: () => 503 });
  await assert.rejects(() => readEventResult(A, { fetchImpl: down.fetchImpl }), /Kalshi answered 503 for the settled KXINXU-26NOV20H1000 contracts/);
  const refused = kalshi(SETTLED, { status: () => 429 });
  await assert.rejects(() => readEventResult(A, { fetchImpl: refused.fetchImpl, pauseMs: 0 }), /Kalshi answered 429/);
  assert.equal(refused.asked.length, 2);

  // a listing longer than one page is read to its end
  let page = 0;
  const paged = (async () => {
    page += 1;
    return new Response(JSON.stringify(page === 1 ? { markets: [{ ticker: `${A}-T1`, result: "yes" }], cursor: "next" } : { markets: [{ ticker: `${A}-T2`, result: "no" }], cursor: "" }), { status: 200 });
  }) as typeof fetch;
  assert.deepEqual(await readEventResult(A, { fetchImpl: paged }), { e: A, value: null, rows: { T1: 1, T2: 0 } });
});

test("the results are asked for once: only ladders ten minutes past their close, kept on the disk, and never asked for again; a listing that is down stops the asking", async () => {
  const dir = mkdtempSync(join(tmpdir(), "btc-macro-results-"));
  const k = kalshi();
  const book = new ResultBook(dir, { fetchImpl: k.fetchImpl, pauseMs: 0 });
  const close = Date.parse(at("15:00"));
  const events = new Map([
    [A, close],
    [B, close],
    [WAITING, close],
  ]);
  // nine minutes after the close nothing is asked
  assert.deepEqual(await book.fill(events, close + 9 * 60_000), { asked: 0, read: 0, notYet: 0, failed: 0, left: 0 });
  assert.deepEqual(k.asked, []);
  assert.equal(book.get(A), null);

  assert.deepEqual(await book.fill(events, close + 10 * 60_000), { asked: 3, read: 2, notYet: 1, failed: 0, left: 0 });
  assert.deepEqual(book.get(A)?.rows, { T1: 1, T2: 0 });
  assert.deepEqual(readFileSync(join(dir, "settled.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).e), [A, B]);

  // the next read asks only for the one with no result; a new process reads the file and does the same
  assert.equal((await book.fill(events, close + 20 * 60_000)).asked, 1);
  const again = kalshi();
  const restarted = new ResultBook(dir, { fetchImpl: again.fetchImpl, pauseMs: 0 });
  assert.deepEqual(restarted.get(B)?.rows, { T3: 1, T4: 0 });
  await restarted.fill(events, close + 30 * 60_000);
  assert.deepEqual(again.asked, [WAITING]);

  // three days on with no result it is marked as having none and not asked for again; it is still no result
  await restarted.fill(events, close + 3 * 86_400_000 + 60_000);
  assert.equal(restarted.get(WAITING), null);
  again.asked.length = 0;
  await restarted.fill(events, close + 4 * 86_400_000);
  assert.deepEqual(again.asked, []);

  // a listing that does not answer: three failures and the rest wait for the next read; nothing is kept
  const downDir = mkdtempSync(join(tmpdir(), "btc-macro-results-"));
  const down = kalshi(SETTLED, { status: () => 500 });
  const five = new Map(["H1000", "H1100", "H1200", "H1300", "H1400"].map((h) => [`KXINXU-26NOV20${h}`, close] as const));
  const out = await new ResultBook(downDir, { fetchImpl: down.fetchImpl, pauseMs: 0 }).fill(five, close + 3_600_000);
  assert.deepEqual([out.asked, out.read, out.failed, out.left], [3, 0, 3, 2]);
  assert.match(out.error ?? "", /Kalshi answered 500/);
  assert.ok(!existsSync(join(downDir, "settled.jsonl")));

  // a disk that cannot be written: the result is still used for this read
  const dry = new ResultBook(dir, { fetchImpl: kalshi().fetchImpl, pauseMs: 0, writeImpl: () => { throw new Error("read-only"); } });
  await dry.fill(new Map([["KXINXU-26NOV20H1100", close]]), close + 3_600_000);
  assert.equal(dry.get(A)?.value, 7012.34);
});

test("the grade: squared error of the fair price and of Kalshi's middle on the same rows, the share of the gap the settlement gave the fair price, each with its error over ladders", async () => {
  const k = kalshi();
  const g = await gradeIndexes(dirWith(LINES), 2, { nowMs: NOW, fetchImpl: k.fetchImpl, pauseMs: 0 });

  assert.deepEqual([g.days, g.fromDay, g.toDay, g.readings, g.firstAt, g.lastAt], [2, "2026-11-19", DAY, 3, at("14:00"), at("14:10")]);
  // four ladders this page reads: two with a result, one past its close with none yet, one not closed. The fifth is not a series of this page.
  assert.deepEqual(g.ladders, { seen: 4, settled: 2, waiting: 1, open: 1 });
  assert.deepEqual(k.asked.sort(), [A, B, WAITING].sort(), "one request a ladder, and none for the open one");
  assert.deepEqual(g.results, { asked: 3, read: 2, notYet: 1, failed: 0, left: 0 });
  // priced: T1 and T2 twice, T3 twice (once on a book 90 cents wide), T4 once (no bid). Not graded: T3 at 14:10.
  // The rows with no fair price at 14:10 are in neither.
  assert.deepEqual([g.rowsPriced, g.rowsNotGraded, g.rowsWideBook, g.readingsGradedInferred], [7, 1, 2, 0]);

  // The five rows with a tight Kalshi book. The middle of 5 bid, 95 offered is 50 and says nothing: it is not one of them. T1 paid: fair 70, middle 62. T2 did not: fair 20, middle 32. T3 paid: fair 50, middle 42.
  //   fair:   2 x 0.30² + 2 x 0.20² + 0.50² = 0.51, over 5 = 0.102
  //   Kalshi: 2 x 0.38² + 2 x 0.32² + 0.58² = 0.83, over 5 = 0.166
  assert.deepEqual([g.all.rows, g.all.ladders, g.all.brierFair, g.all.brierKalshi, g.all.kalshiInsideBand], [5, 2, 0.102, 0.166, 0]);
  // difference -0.064. Over ladders: the S&P ladder's four rows sum to -0.2336, gold's one to -0.0864;
  // each is 0.0224 from four times and once the mean, so the error is sqrt(2 x 2 x 0.0224²) / 5 = 0.00896
  near(g.all.brierDiff?.mean, -0.064);
  near(g.all.brierDiff?.se, 0.00896);
  // slope: sum of (fair - middle)(result - middle) = 2 x 0.0304 + 2 x 0.0384 + 0.0464 = 0.184, over
  // sum of (fair - middle)² = 2 x 0.0064 + 2 x 0.0144 + 0.0064 = 0.048: 3.8333 (the settlements went further than the fair price did)
  near(g.all.slope?.beta, 3.8333, 1e-4);
  near(g.all.slope?.se, 0.9111, 1e-4);

  // by market, by the kind of ladder, by the day it settled: the same rows, each in one line
  assert.deepEqual(g.byMarket.map((c) => [c.id, c.name, c.rows, c.ladders, c.brierFair, c.brierKalshi]), [
    ["sp500", "S&P 500", 4, 1, 0.065, 0.1234],
    ["gold", "Gold", 1, 1, 0.25, 0.3364],
  ]);
  assert.equal(g.byMarket[0].brierDiff?.se, null, "one ladder gives no error");
  assert.deepEqual(g.byTenor.map((c) => [c.tenor, c.rows]), [["hourly", 4], ["daily", 1]]);
  assert.deepEqual(g.byDay.map((c) => [c.day, c.rows, c.ladders]), [[DAY, 5, 2]]);
  // by the time left: at 14:00 the hourly has an hour to go and gold eight; at 14:05 the hourly has 55 minutes
  assert.deepEqual(g.byTimeLeft.map((c) => [c.timeLeft, c.rows]), [["15 to 60 minutes", 2], ["1 to 6 hours", 2], ["6 to 24 hours", 1]]);
  assert.deepEqual([299, 300, 899, 900, 3599, 3600, 21_599, 21_600, 86_399, 86_400].map(timeLeftOf), ["5 to 15 minutes", "5 to 15 minutes", "5 to 15 minutes", "15 to 60 minutes", "15 to 60 minutes", "1 to 6 hours", "1 to 6 hours", "6 to 24 hours", "6 to 24 hours", "over a day"]);

  // calibration: every priced row, whatever its Kalshi book; Kalshi's mean is over the tight ones
  assert.deepEqual(g.calibration.filter((c) => c.rows > 0), [
    { from: 10, to: 20, rows: 1, ladders: 1, meanFairCents: 12, paidCents: 0, meanKalshiCents: null },
    { from: 20, to: 35, rows: 2, ladders: 1, meanFairCents: 20, paidCents: 0, meanKalshiCents: 32 },
    { from: 50, to: 65, rows: 2, ladders: 1, meanFairCents: 50, paidCents: 100, meanKalshiCents: 42 },
    { from: 65, to: 80, rows: 2, ladders: 1, meanFairCents: 70, paidCents: 100, meanKalshiCents: 62 },
  ]);
  assert.equal(g.calibration.length, 12);
  assert.deepEqual(g.notes, []);
});

test("the list: a contract listed outside its band is taken once when first listed, again only after a reading that did not list it, and held to the settlement after the fee", async () => {
  const g = await gradeIndexes(dirWith(LINES), 2, { nowMs: NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0 });
  // T1 bought at 64 and it paid; T2 sold at 30 and it did not pay; T2 sold again at 31 after a reading without it
  const buy = 100 - 64 - takerFeeCents(0.07, 64);
  const sell1 = 30 - takerFeeCents(0.07, 30);
  const sell2 = 31 - takerFeeCents(0.07, 31);
  near(takerFeeCents(0.07, 64), 1.613, 1e-9);
  const f = g.flagged;
  assert.deepEqual([f.all.trades, f.all.ladders, f.all.won, f.all.seCents, f.all.meanOutsideBandCents], [3, 1, 1, null, 5]);
  near(f.all.meanCents, (buy + sell1 + sell2) / 3, 0.005);
  // at the whole size listed: 10, 5 and 4 contracts
  near(f.all.atListedSizeDollars, (buy * 10 + sell1 * 5 + sell2 * 4) / 100, 0.005);
  assert.deepEqual([f.buy.trades, f.sell.trades], [1, 2]);
  near(f.buy.meanCents, buy, 0.005);
  near(f.sell.meanCents, (sell1 + sell2) / 2, 0.005);
  assert.deepEqual(f.byMarket.map((m) => [m.id, m.trades]), [["sp500", 3]]);
  assert.equal(f.storedEverySec, 300);
  // by the time left when first listed: an hour to the close at 14:00 (twice), fifty minutes at 14:10; and by the size listed
  assert.deepEqual(f.byTimeLeft.map((c) => [c.timeLeft, c.trades]), [["15 to 60 minutes", 1], ["1 to 6 hours", 2]]);
  near(f.byTimeLeft[0].meanCents, sell2, 0.005);
  near(f.byTimeLeft[1].meanCents, (buy + sell1) / 2, 0.005);
  assert.deepEqual(f.bySize.map((c) => [c.size, c.trades]), [["under 100", 3]]);
  assert.equal(g.fills, null, "no fills were handed in");

  // the other way: had T1 not paid, the buy loses its price and the fee, and a sale of a contract that paid loses the rest
  const lost = await gradeIndexes(dirWith(LINES), 2, {
    nowMs: NOW,
    fetchImpl: kalshi({ ...SETTLED, [A]: [{ ticker: `${A}-T1`, result: "no" }, { ticker: `${A}-T2`, result: "yes" }] }).fetchImpl,
    pauseMs: 0,
  });
  near(lost.flagged.buy.meanCents, -64 - takerFeeCents(0.07, 64), 0.005);
  near(lost.flagged.sell.meanCents, (30 - takerFeeCents(0.07, 30) - 100 + (31 - takerFeeCents(0.07, 31) - 100)) / 2, 0.005);
  assert.equal(lost.flagged.all.won, 0);
});

test("lines stored before a reading said what it graded: worked out from the ages on the line, and said so; the fee falls back to Kalshi's", async () => {
  const bare = (e: string, s: string, rows: Row[]) => ladder(e, s, rows, {});
  const lines = [
    // graded: the price printed a minute before and the options were read
    { at: at("14:00"), markets, ladders: [bare(A, at("15:00"), [T1])], outside: [[`${A}-T1`, "buy", 64, 10, 2, 1]] },
    // not graded: the price printed 31 minutes before
    { at: at("14:31"), markets, ladders: [bare(A, at("15:00"), [T1])] },
    // not graded: the options were not read (a state in words in their place)
    { at: at("14:40"), markets: [{ ...markets[0], price: { ...markets[0].price, printedAt: at("14:39") }, options: "the option source did not answer" }], ladders: [bare(A, at("15:00"), [T1])] },
    // not graded: under five minutes to the close
    { at: at("14:56"), markets: [{ ...markets[0], price: { ...markets[0].price, printedAt: at("14:55") } }], ladders: [bare(A, at("15:00"), [T1])] },
    // a line out of order and a torn line are skipped
    { at: at("14:10"), markets, ladders: [bare(A, at("15:00"), [T1])] },
  ];
  const dir = dirWith(lines);
  writeFileSync(join(dir, `ladders-${DAY}.jsonl`), '{"at":"2026-11-20T14:59', { flag: "a" });
  const g = await gradeIndexes(dir, 1, { nowMs: NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0 });
  assert.deepEqual([g.readings, g.rowsPriced, g.rowsNotGraded, g.readingsGradedInferred], [4, 1, 3, 4]);
  assert.deepEqual(g.notes, ["4 of the 4 readings were stored before a line said whether each ladder was graded. For those it is worked out from the ages stored with the line; the check of gold's price against Kalshi's own middle cannot be redone and is not applied to them."]);
  near(g.flagged.all.meanCents, 100 - 64 - takerFeeCents(0.07, 64), 0.005);

  // nothing stored, and nothing settled: no figure, in words
  const empty = await gradeIndexes(mkdtempSync(join(tmpdir(), "btc-macro-grade-")), 1, { nowMs: NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0 });
  assert.deepEqual([empty.readings, empty.all.rows, empty.all.brierFair, empty.all.slope, empty.flagged.all.trades, empty.flagged.all.meanCents], [0, 0, null, null, 0, null]);
  assert.deepEqual(empty.notes, ["No stored reading was found for these days."]);

  // a listing that is down is a note, and the readings are still counted
  const down = await gradeIndexes(dirWith(LINES), 1, { nowMs: NOW, fetchImpl: kalshi(SETTLED, { status: () => 502 }).fetchImpl, pauseMs: 0 });
  assert.deepEqual([down.readings, down.ladders.settled, down.ladders.waiting, down.all.rows], [3, 0, 3, 0]);
  assert.match(down.notes[0], /^Kalshi's listing did not answer for 3 ladders \(Kalshi answered 502 for the settled .* contracts\); they are asked for again on the next read\.$/);

  assert.deepEqual(seriesOf("KXGOLDH-26NOV2010"), { asset: "gold", name: "Gold", tenor: "hourly" });
  assert.equal(seriesOf("KXBTCD-26NOV2010"), null);
});

test("what a grade is said to mean: nothing under thirty ladders, and after that only what two errors allow", () => {
  const cut = (ladders: number, beta: number, se: number | null): GradeCut => ({ rows: 100, ladders, brierFair: 0.1, brierKalshi: 0.1, brierDiff: { mean: 0, se: 0.01 }, slope: { beta, se }, kalshiInsideBand: 0.5 });
  assert.equal(verdictOf({ ...cut(40, 1, 0.1), rows: 0 }), "Nothing to grade yet.");
  assert.equal(verdictOf({ ...cut(40, 1, 0.1), slope: null }), "Nothing to grade yet.");
  assert.equal(verdictOf(cut(FEW_LADDERS - 1, 3.8, 0.1)), "Too few ladders (29) to read anything into this yet: under 30 it is a count, not a result.");
  assert.equal(verdictOf(cut(1, 3.8, null)), "Too few ladders (1) to read anything into this yet: under 30 it is a count, not a result.");
  assert.equal(verdictOf(cut(40, 0.9, 0.1)), "Where the two disagreed the settlements sided with the fair price.");
  assert.equal(verdictOf(cut(40, 0.5, 0.1)), "Where the two disagreed the fair price had part of it right: the truth sat between the two prices.");
  assert.equal(verdictOf(cut(40, 0.1, 0.1)), "Where the two disagreed, Kalshi's own price was the better guide: the gap to the fair price was not information.");
  assert.equal(verdictOf(cut(40, 0.5, 0.4)), "Not settled either way: the error is too wide to tell the fair price from Kalshi's own.");
});

const words = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("on the scorecard: the grade is read with the card, laid out in its own section, and a fault in it is said and costs the card nothing", async () => {
  const dir = dirWith(LINES);
  const k = kalshi();
  const card = await buildScorecard({ pairs: null, sports: null, indexes: { dir } }, 2, { nowMs: NOW, fetchImpl: k.fetchImpl, pauseMs: 0 });
  assert.deepEqual(card.paths, []);
  const g = card.indexes as IndexGrade;
  assert.deepEqual([g.all.rows, g.all.ladders, g.all.brierFair], [5, 2, 0.102]);

  const html = renderScorecardHtml({ state: "ready", card, ageSec: 0, refreshing: false });
  const text = words(html);
  assert.ok(text.includes("Index, gold and oil: the fair prices against what Kalshi settled"));
  assert.ok(text.includes("2 ladders settled, of 4 seen on 3 stored readings (2026-11-20 14:00 UTC to 2026-11-20 14:10 UTC). 1 is past its close with no result read yet and 1 has not closed."));
  const cells = (...c: string[]) => `<tr><th>${c[0]}</th>${c.slice(1).map((x) => `<td>${x}</td>`).join("")}</tr>`;
  const pm = (v: string, se: string) => `${v} <span class="q">± ${se}</span>`;
  assert.ok(html.includes(cells("All", "2", "5", "0.1020", "0.1660", pm("-0.0640", "0.0090"), pm("3.83", "0.91"), "0.0%")), "the line for every row");
  assert.ok(html.includes(cells("S&amp;P 500", "1", "4", "0.0650", "0.1234", "-0.0584", "3.31", "0.0%")), "one ladder: no error is shown");
  assert.ok(html.includes(cells("On the hour", "1", "4", "0.0650", "0.1234", "-0.0584", "3.31", "0.0%")));
  assert.ok(html.includes(cells("15 to 60 minutes", "1", "2", "0.0650", "0.1234", "-0.0584", "3.31", "0.0%")));
  assert.ok(text.includes("So are rows where Kalshi's own book was wider than 10¢ or had one side only (2): the middle of a book that wide is not a price, and set against it any fair price looks good."));
  // two ladders say nothing, and the page says that in place of a verdict
  assert.ok(text.includes("Too few ladders (2) to read anything into this yet: under 30 it is a count, not a result."));
  assert.ok(html.includes(cells("65¢ to 80¢", "2", "1", "70.0¢", "100.0¢", "62.0¢")));
  assert.ok(text.includes("Each one taken once at the listed price when it was first listed, held to the settlement, after Kalshi's taker fee."));
  assert.ok(text.includes("Readings are stored about every 5.0 min, so a contract listed and gone between two of them is not here. Under 30 ladders this is a count, not a result."));
  assert.ok(html.includes(cells("Listed to buy", "1", "1", "100.0%", "+34.39¢", "2.00¢")));
  assert.ok(!html.includes("—") && !html.includes("–") && !/guarantee|protect|risk[- ]free/i.test(text));
  // the list of what is not counted no longer says the index contracts are not built
  assert.ok(!text.includes("Not built. Index") && text.includes("Index, gold and oil contracts on Kalshi: a quote resting beside the fair price."));

  // no settled ladder yet: the count, and no table
  const waiting = await buildScorecard({ pairs: null, sports: null, indexes: { dir: dirWith(LINES) } }, 2, { nowMs: NOW, fetchImpl: kalshi({}).fetchImpl, pauseMs: 0 });
  const none = renderScorecardHtml({ state: "ready", card: waiting, ageSec: 0, refreshing: false });
  assert.ok(words(none).includes("0 ladders settled, of 4 seen on 3 stored readings"));
  assert.ok(words(none).includes("Nothing to grade yet: no settled ladder has a stored reading with a fair price and a tight Kalshi book."));
  assert.ok(!none.includes("<table>"));

  // the service gives the dir as a question asked when the card is built: the index page is set up after the scorecard is
  const asked = await buildScorecard({ pairs: null, sports: null, indexes: () => ({ dir }) }, 2, { nowMs: NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0 });
  assert.equal((asked.indexes as IndexGrade).all.rows, 5);
  assert.equal((await buildScorecard({ pairs: null, sports: null, indexes: () => null }, 2, { nowMs: NOW })).indexes, null, "the page did not start: no section");
  assert.deepEqual((await buildScorecard({ pairs: null, sports: null, indexes: () => { throw new Error("no dir"); } }, 2, { nowMs: NOW })).indexes, { error: "no dir" });

  // a fault reading the grade is words in its section; with the page off there is no section
  assert.ok(words(renderScorecardHtml({ state: "ready", card: { ...card, indexes: { error: "the disk <could> not be read" } }, ageSec: 0, refreshing: false })).includes("The grading could not be read: the disk &lt;could&gt; not be read. No figure is shown for it."));
  assert.ok(!renderScorecardHtml({ state: "ready", card: { ...card, indexes: null }, ageSec: 0, refreshing: false }).includes("what Kalshi settled"));

  // the job that keeps the card: the same grade, and the results are not asked for twice
  let now = NOW;
  const job = new Scorecard({ pairs: null, sports: null, indexes: { dir } }, { clock: () => now, keepMs: 60_000, log: () => undefined, fetchImpl: k.fetchImpl, pauseMs: 0 });
  k.asked.length = 0;
  let view: ScorecardView = job.view(2);
  for (let i = 0; i < 100 && view.state !== "ready"; i++) {
    await new Promise((r) => setTimeout(r, 10));
    view = job.view(2);
  }
  assert.equal(view.state, "ready");
  assert.deepEqual(((view as Extract<ScorecardView, { state: "ready" }>).card.indexes as IndexGrade).all.rows, 5);
  assert.deepEqual(k.asked, [WAITING], "the two results kept on the disk are not asked for again");
  now += 1;
});

/**
 * Six fills. Four are on contracts that settled:
 *   T1 paid    bought Yes at 60, 200 contracts, 300 cents of fees     100 - 60 - 1.5 = +38.5
 *   T2 did not sold Yes at 25, 50 contracts, no fee sent               25             = +25
 *   T2 did not bought No at 70, 1,000 contracts, 1,000 cents of fees   100 - 70 - 1   = +29
 *   T4 did not sold No at 40, 10 contracts, a fee of nothing           40 - 100       = -60
 * One is on a ladder with no result yet, and one on a contract no stored reading holds.
 */
const FILLS: FillToGrade[] = [
  { ticker: `${A}-T1`, side: "buy", contract: "yes", priceCents: 60, qty: 200, at: at("14:20"), feeCents: 300 },
  { ticker: `${A}-T2`, side: "sell", contract: "yes", priceCents: 25, qty: 50, at: at("14:00") },
  { ticker: `${A}-T2`, side: "buy", contract: "no", priceCents: 70, qty: 1000, at: at("14:30"), feeCents: 1000 },
  { ticker: `${B}-T4`, side: "sell", contract: "no", priceCents: 40, qty: 10, at: at("14:00"), feeCents: 0 },
  { ticker: `${WAITING}-T1`, side: "buy", contract: "yes", priceCents: 50, qty: 10, at: at("14:00"), feeCents: 2 },
  { ticker: "KXBTCD-26NOV2017-T1", side: "buy", contract: "yes", priceCents: 50, qty: 10, at: at("14:00"), feeCents: 2 },
];

test("fills held to settlement: either side of either contract, after the fee sent, cut by market, time to the close and size; what cannot be graded is counted and said", async () => {
  assert.deepEqual([0, 99, 100, 499, 500, 1999, 2000].map(orderSizeOf), [ORDER_SIZES[0], ORDER_SIZES[0], ORDER_SIZES[1], ORDER_SIZES[1], ORDER_SIZES[2], ORDER_SIZES[2], ORDER_SIZES[3]]);
  const g = await gradeIndexes(dirWith(LINES), 2, { nowMs: NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0, fills: FILLS });
  const f = g.fills;
  assert.ok(f);
  assert.deepEqual([f.sent, f.graded, f.waiting, f.notHere, f.feeNotGiven], [6, 4, 1, 1, 1]);
  assert.deepEqual([f.all.trades, f.all.ladders, f.all.won, f.all.meanCents, f.all.meanOutsideBandCents], [4, 2, 0.75, 8.13, null]);
  // dollars at the size filled: 200, 50, 1,000 and 10 contracts
  near(f.all.atListedSizeDollars, (38.5 * 200 + 25 * 50 + 29 * 1000 - 60 * 10) / 100, 0.005);
  assert.deepEqual(f.byMarket.map((c) => [c.id, c.trades, c.meanCents]), [["sp500", 3, 30.83], ["gold", 1, -60]]);
  assert.deepEqual(f.byTimeLeft.map((c) => [c.timeLeft, c.trades, c.meanCents]), [["15 to 60 minutes", 2, 33.75], ["1 to 6 hours", 1, 25], ["6 to 24 hours", 1, -60]]);
  assert.deepEqual(f.bySize.map((c) => [c.size, c.trades, c.meanCents]), [["under 100", 2, -17.5], ["100 to 499", 1, 38.5], ["500 to 1,999", 1, 29]]);
  // the list is graded as it was: fills are beside it, never in it
  assert.equal(g.flagged.all.trades, 3);
});

const viewOf = async (job: WeeklyGrade): Promise<WeeklyView> => {
  let view = job.view();
  for (let i = 0; i < 200 && view.state === "reading"; i++) {
    await job.pending;
    view = job.view();
  }
  return view;
};

/** what a partner must not be handed: how a fair price is made, and the words kept off a brand's pages */
const METHOD = /swing|smile|option|strike|slope|smooth|carry|gapRatio|"iv"|"sd"|tradier|yahoo|MACRO_|BTC_CURVE_|allowance|standard move/i;

test("the weekly grade: built off the request and kept; the list three ways, the fair price against Kalshi's own with what it says, the fills, and results only", async () => {
  const k = kalshi();
  let now = NOW;
  const asked: number[] = [];
  const job = new WeeklyGrade(dirWith(LINES), { clock: () => now, keepMs: 60_000, fetchImpl: k.fetchImpl, pauseMs: 0, log: () => undefined });
  assert.equal(job.days, 7);
  job.fills = async (days) => {
    asked.push(days);
    return FILLS;
  };

  // the first view starts the read and is told to come back
  const first = job.view();
  assert.equal(first.state, "reading");
  assert.deepEqual([weeklyAnswer(first).status, (weeklyAnswer(first).body as { state: string }).state], [202, "reading"]);
  assert.ok(renderWeeklyHtml(first).includes('http-equiv="refresh"'));

  const view = await viewOf(job);
  assert.equal(view.state, "ready");
  assert.deepEqual(asked, [7], "the fills of the days graded are asked for once, when the grade is built");
  const answer = weeklyAnswer(view);
  assert.equal(answer.status, 200);
  const body = answer.body as PartnerGrade & { ageSec: number; refreshing: boolean };
  assert.deepEqual([body.type, body.version, body.days, body.toDay, body.readings], ["atticus.kalshi_grade", 1, 7, DAY, 3]);
  assert.deepEqual(body.ladders, { seen: 4, settled: 2, waiting: 1, open: 1 });
  assert.equal(body.paper, PAPER_WORDS);
  assert.deepEqual([body.listed.all.trades, body.listed.buy.trades, body.listed.sell.trades], [3, 1, 2]);
  assert.deepEqual(body.listed.byMarket.map((c) => [c.name, c.trades]), [["S&P 500", 3]]);
  assert.deepEqual(body.listed.byTimeLeft.map((c) => [c.timeLeft, c.trades]), [["15 to 60 minutes", 1], ["1 to 6 hours", 2]]);
  assert.deepEqual(body.listed.bySize.map((c) => [c.size, c.trades]), [["under 100", 3]]);
  // the fair price against Kalshi's middle, each line with what it is fair to say of it: two ladders say nothing
  assert.deepEqual([body.fairPrice.all.contracts, body.fairPrice.all.ladders, body.fairPrice.all.fairError, body.fairPrice.all.kalshiError], [5, 2, 0.102, 0.166]);
  assert.deepEqual(body.fairPrice.all.difference, { mean: -0.064, se: 0.00896 });
  assert.ok(body.fairPrice.all.gapShare && body.fairPrice.all.gapShare.share > 0);
  assert.equal(body.fairPrice.all.reading, "Too few ladders (2) to read anything into this yet: under 30 it is a count, not a result.");
  assert.deepEqual(body.fairPrice.byMarket.map((c) => c.id), ["sp500", "gold"]);
  assert.ok(body.fairPrice.byKind.every((c) => typeof c.reading === "string") && body.fairPrice.byTimeLeft.length > 0);
  assert.ok(body.calibration.length > 0 && body.calibration.every((c) => c.contracts > 0));
  assert.deepEqual([body.fills?.sent, body.fills?.graded, body.fills?.all.meanCents], [6, 4, 8.13]);
  for (const note of GRADE_NOTES) assert.ok(body.notes.includes(note));
  const raw = JSON.stringify(body);
  assert.ok(!METHOD.test(raw), `nothing of how a fair price is made: ${raw.match(METHOD)?.[0]}`);
  assert.ok(!/Lock in|scorecard|replay|guarantee|risk[- ]free|protect/i.test(raw) && !/[\u2013\u2014]/.test(raw));

  // the page: the same figures, each table, and the words that say what they are not
  const html = renderWeeklyHtml(view);
  const text = words(html);
  assert.ok(text.includes("3 readings") && text.includes("4 ladders seen: 2 settled, 1 waiting on a result, 1 still open."));
  assert.ok(text.includes(PAPER_WORDS.replace("'", "&#39;")) && text.includes("The readings graded are 5 minutes apart."));
  for (const head of ["By market", "By time to the close when listed", "By size listed at the price, contracts", "By time to the close when filled", "By size filled, contracts"]) assert.ok(html.includes(`<th>${head}</th>`), head);
  assert.ok(html.includes('<td>Listed to buy <small title="too few ladders to read anything into">count only</small></td><td>1</td><td>1</td><td>100%</td><td class="">+34.39¢</td><td>$3</td>'));
  assert.ok(html.includes("<td>1 to 6 hours to the close</td>") && html.includes("<td>Hourly</td>") && html.includes("<td>Gold</td>"));
  assert.ok(text.includes("Your fills 4 of 6 graded"));
  assert.ok(text.includes("Not graded: 1 on ladders that have not settled or whose result is not read yet; 1 on contracts no stored reading of these days holds."));
  assert.ok(text.includes("1 came with no fee and is counted with none, which flatters it by whatever was paid."));
  assert.ok(html.includes('+8.13¢ <span class="dim">± ') && html.includes("<td>$374</td>"), "cents a fill, and the dollars at the size filled");
  assert.ok(text.includes("Each fill as it was sent, held to settlement, after the fee sent with it.") && text.includes("it is not checked against Kalshi&#39;s own record. The list is paper. The two are never added together."));
  assert.ok(!METHOD.test(text), `the page: ${text.match(METHOD)?.[0]}`);
  assert.ok(!/Lock in|scorecard|replay|guarantee|risk[- ]free|protect/i.test(text) && !/[\u2013\u2014]/.test(html));

  // kept: a view inside the keep time reads nothing; one after it is served the kept grade while a new one is built
  k.asked.length = 0;
  now += 30_000;
  assert.deepEqual([job.view().state, job.pending, asked.length], ["ready", null, 1]);
  now += 60_000;
  const stale = job.view();
  assert.ok(stale.state === "ready" && stale.refreshing && stale.ageSec === 90);
  await job.pending;
  assert.deepEqual(asked, [7, 7]);
  assert.deepEqual(k.asked, [WAITING], "the results kept on the disk are not asked for again");
});

test("the weekly grade with nothing to grade or nothing sent: said in words, and a fault reading the fills costs the grade nothing", async () => {
  const quiet = new WeeklyGrade(dirWith(LINES), { clock: () => NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0, log: () => undefined });
  const view = await viewOf(quiet);
  assert.ok(view.state === "ready" && view.grade.fills === null);
  assert.equal((weeklyAnswer(view).body as PartnerGrade).fills, null);
  assert.ok(words(renderWeeklyHtml(view)).includes("Your fills None were sent in these days."));

  const broken = new WeeklyGrade(dirWith(LINES), { clock: () => NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0, log: () => undefined });
  broken.fills = async () => {
    throw new Error("the fills file <could> not be read");
  };
  const still = await viewOf(broken);
  assert.ok(still.state === "ready" && still.grade.flagged.all.trades === 3);
  assert.ok(partnerGrade((still as Extract<WeeklyView, { state: "ready" }>).grade).notes.some((n) => n.startsWith("The fills could not be read for this grade")));
  assert.ok(renderWeeklyHtml(still).includes("the fills file &lt;could&gt; not be read"));

  // no stored reading at all: counts of nothing, and no table of the list
  const empty = new WeeklyGrade(mkdtempSync(join(tmpdir(), "btc-macro-weekly-")), { clock: () => NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0, log: () => undefined });
  const none = await viewOf(empty);
  assert.ok(none.state === "ready");
  const page = renderWeeklyHtml(none);
  assert.ok(words(page).includes("0 readings") && !page.includes("By market"));

  // readings and a settled ladder, and nothing listed or priced on it: said in a line each, with no empty table
  const bare = new WeeklyGrade(dirWith([{ at: at("14:00"), v: 1, markets, ladders: [ladder(A, at("15:00"), [noFair(T1)])], outside: [] }]), { clock: () => NOW, fetchImpl: kalshi().fetchImpl, pauseMs: 0, log: () => undefined });
  const thin = renderWeeklyHtml(await viewOf(bare));
  assert.ok(words(thin).includes("1 ladders seen: 1 settled, 0 waiting on a result, 0 still open."));
  assert.ok(words(thin).includes("None yet: no contract was listed outside its band on a ladder that has settled in these days."));
  assert.ok(words(thin).includes("Nothing to grade yet: no settled ladder has a stored reading with a fair price and a Kalshi book tight enough to have a middle."));
  assert.ok(!thin.includes("<table>"));
  assert.equal((weeklyAnswer(none).body as PartnerGrade).listed.all.trades, 0);
});
