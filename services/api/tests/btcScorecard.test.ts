/**
 * The edge scorecard (src/btcCurve/scorecard.ts, scorecardHtml.ts): the pairs replay and the
 * sports crossings replay on one card, the job that builds it off the request, the page, and
 * the addresses on the curve service.
 *
 * The stored books are the hand-made ones of btcPairsReplay.test.ts and
 * sportsCrossReplay.test.ts, where every figure is worked. In short, for ten contracts:
 *
 *   Bitcoin pairs, a cycle every 10 seconds: no lock at t = 0, then 59 cents at t = 10,
 *   18 at t = 20, -12 at t = 30, -32 at t = 40. At the 100 contracts on the book the first
 *   two are 593 and 189 cents.
 *
 *   Game winners, a snapshot every 60 seconds: no cross at t = 0, then 59 cents at t = 60,
 *   19 at t = 120, -21 at t = 180, -60 at t = 240. At the 100 contracts on the book the first
 *   two are 594 and 196 cents.
 *
 * Two days of each are stored, so every count below is twice one day's.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StoredCycle, StoredLeg, StoredPair } from "../src/btcCurve/pairsCycles";
import { NOT_COUNTED, PAIRS_LAGS, SCORECARD_DAYS, SPORTS_LAGS, Scorecard, buildScorecard, daysProblem, routingFrom, type CutRow, type ScorePath, type ScorecardData, type ScorecardView } from "../src/btcCurve/scorecard";
import { renderScorecardHtml, usd } from "../src/btcCurve/scorecardHtml";
import { pageLinks } from "../src/btcCurve/pageLinks";
import type { WindowTally } from "../src/sportsVenues/analytics";
import { byVenue, type Snapshot, type Venue, type VenueListing } from "../src/sportsVenues/types";

const DAY1 = Date.parse("2026-11-20T18:00:00Z");
const DAY2 = Date.parse("2026-11-21T18:00:00Z");
const NOW = Date.parse("2026-11-21T20:00:00Z");

const leg = (id: string, feeTheta: number, bid: number, ask: number): StoredLeg => ({ id, bidCents: bid, askCents: ask, bidQty: 100, askQty: 100, feeTheta, ageSec: 2, fetchAgeSec: 1, cacheAgeSec: 1, venueAgeSec: null });
const book = (t0: number, kAsk: number): StoredPair => ({ horizon: "hourly", place: "atm", strike: 74000, key: "above:74000", settlesAt: new Date(t0 + 3_600_000).toISOString(), staleAfterSec: 30, kalshi: leg("K74000", 0.07, kAsk - 2, kAsk), poly: leg("P74000", 0.095, 50, 52) });
const cycleAt = (t0: number, sec: number, kAsk: number): StoredCycle => ({ at: t0 + sec * 1000, rows: [], v: 2, pricedAt: t0 + sec * 1000, intervalSec: 10, spotUsd: 73_700, pairs: [book(t0, kAsk)] });
const pairsDay = (t0: number): string => [cycleAt(t0, 0, 52), cycleAt(t0, 10, 40), cycleAt(t0, 20, 44), cycleAt(t0, 30, 47), cycleAt(t0, 40, 49)].map((c) => JSON.stringify(c)).join("\n") + "\n";

const quote = (bid: number, ask: number) => ({ bidCents: bid, askCents: ask, bidQty: 100, askQty: 100 });
const listing = (venue: Venue, awayAsk: number, homeAsk: number, feeTheta: number): VenueListing => ({ venue, id: `${venue}-1`, away: quote(awayAsk - 2, awayAsk), home: quote(homeAsk - 2, homeAsk), feeTheta, awayName: "Boston", homeName: "Washington" });
const snapshotAt = (t0: number, sec: number, polyHomeAsk: number): Snapshot => ({
  at: new Date(t0 + sec * 1000).toISOString(),
  games: [
    {
      key: "nba:BOS:WAS:2026-11-20",
      league: "nba",
      awayCode: "BOS",
      homeCode: "WAS",
      awayName: "Boston Celtics",
      homeName: "Washington Wizards",
      startsAt: new Date(t0 + 6 * 3_600_000).toISOString(),
      startSource: "venue",
      listings: [listing("kalshi", 40, 62, 0.07), listing("polymarket_us", 102 - polyHomeAsk, polyHomeAsk, 0.095)],
    },
  ],
  health: { kalshi: { ok: true, ms: 900 }, polymarket_us: { ok: true, ms: 1_600 } },
});
const sportsDay = (t0: number): string => [snapshotAt(t0, 0, 62), snapshotAt(t0, 60, 50), snapshotAt(t0, 120, 54), snapshotAt(t0, 180, 58), snapshotAt(t0, 240, 62)].map((s) => JSON.stringify(s)).join("\n") + "\n";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** A data dir with two days of each family, laid out as the curve service lays them out. */
function stored(t1 = DAY1, t2 = DAY2): { pairs: string; sports: string } {
  const dir = mkdtempSync(join(tmpdir(), "btc-scorecard-"));
  const pairs = join(dir, "pairs");
  const sports = join(dir, "sports");
  mkdirSync(pairs);
  mkdirSync(sports);
  for (const t of [t1, t2]) {
    writeFileSync(join(pairs, `gaps-${day(t)}.jsonl`), pairsDay(t), { flag: "a" });
    writeFileSync(join(sports, `snapshots-${day(t)}.jsonl`), sportsDay(t), { flag: "a" });
  }
  return { pairs, sports };
}
const sourcesOf = (dirs: { pairs: string; sports: string }) => ({ pairs: { dir: dirs.pairs, intervalSec: 10 }, sports: { dir: dirs.sports, intervalSec: 60 } });
const pathOf = (card: ScorecardData, id: ScorePath["id"]): ScorePath => card.paths.find((p) => p.id === id) as ScorePath;
/** what a reader sees: no stylesheet, no tags */
const words = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the card: both replays at their default rule and four delays, the same figures the replays give, and a rate a day from the hours the stored books span", async () => {
  const card = await buildScorecard(sourcesOf(stored()), 2, { nowMs: NOW });
  assert.deepEqual([card.days, card.fromDay, card.toDay, card.builtAt], [2, "2026-11-20", "2026-11-21", "2026-11-21T20:00:00.000Z"]);
  assert.deepEqual(card.paths.map((p) => p.id), ["btc_pairs", "sports_crossings"]);
  assert.equal(card.routing, null, "no board window was given");
  assert.equal(card.notCounted, NOT_COUNTED);

  const pairs = pathOf(card, "btc_pairs");
  assert.equal(pairs.error, undefined);
  assert.deepEqual([pairs.sizeContracts, pairs.everySec, pairs.stored, pairs.signals], [10, 10, 10, 2]);
  assert.deepEqual([pairs.firstAt, pairs.lastAt], ["2026-11-20T18:00:00.000Z", "2026-11-21T18:00:40.000Z"]);
  // 24 hours and 40 seconds between the first and the last cycle: 24.01 hours; 2 signals in that is 2 a day
  assert.deepEqual([pairs.hoursCovered, pairs.signalsPerDay], [24.01, 2]);
  // what the two signal cycles showed: 2 x 59 at ten contracts, 2 x 593 at the 100 on the book
  assert.deepEqual([pairs.shownMc, pairs.shownAtBookMc], [118_000, 1_186_000]);
  assert.deepEqual(pairs.rows.map((r) => r.lagSec), [...PAIRS_LAGS]);
  assert.deepEqual(pairs.rows, [
    // at once: both captured at 59; at the size on the book 593 each
    { lagSec: 0, signals: 2, captured: 2, gone: 0, unknown: 0, survivedShare: 1, capturedMc: 118_000, sentAnywayMc: 118_000, sentAnywayNotPriced: 0, capturedAtBookMc: 1_186_000, largestAtBookMc: 593_000, fillDelaySec: { median: 0, max: 0 }, unknownShare: 0 },
    // 10 seconds later the cycle at t = 20 shows 18; at the size on the book 189
    { lagSec: 10, signals: 2, captured: 2, gone: 0, unknown: 0, survivedShare: 1, capturedMc: 36_000, sentAnywayMc: 36_000, sentAnywayNotPriced: 0, capturedAtBookMc: 378_000, largestAtBookMc: 189_000, fillDelaySec: { median: 10, max: 10 }, unknownShare: 0 },
    // 30 seconds later the cycle at t = 40 shows -32: gone, and sent at market it is the -32
    { lagSec: 30, signals: 2, captured: 0, gone: 2, unknown: 0, survivedShare: 0, capturedMc: 0, sentAnywayMc: -64_000, sentAnywayNotPriced: 0, capturedAtBookMc: 0, largestAtBookMc: null, fillDelaySec: { median: 30, max: 30 }, unknownShare: 0 },
    // 60 seconds later there is no cycle (the day's cycles end at t = 40): not known, and in no sum
    { lagSec: 60, signals: 2, captured: 0, gone: 0, unknown: 2, survivedShare: null, capturedMc: 0, sentAnywayMc: 0, sentAnywayNotPriced: 0, capturedAtBookMc: 0, largestAtBookMc: null, fillDelaySec: null, unknownShare: 1 },
  ]);
  assert.match(pairs.rule, /at least 1¢ per \$1 pair after both venues' fees at 10 contracts/);
  assert.ok(pairs.assumptions.length > 0);
  // the cuts are of the 10 second row: the same two signals, each in one line of each cut
  const hourly: CutRow = { label: "Contracts on the hour", signals: 2, captured: 2, gone: 0, unknown: 0, survivedShare: 1, capturedMc: 36_000 };
  assert.equal(pairs.cutLagSec, 10);
  assert.deepEqual(pairs.cuts.map((c) => [c.by, c.rows]), [
    ["By contract", [hourly]],
    // both reads were 2 seconds old, and the contract closed an hour after the day's first cycle
    ["By the age of the older of the two reads when the signal fired", [{ ...hourly, label: "2 to 5 seconds" }]],
    ["By which venue's read was the older", [{ ...hourly, label: "the two reads were the same age" }]],
    ["By the time left to the close when the signal fired", [{ ...hourly, label: "10 to 60 minutes" }]],
  ]);
  assert.equal(card.indexes, null, "no index dir was given");

  const sports = pathOf(card, "sports_crossings");
  assert.equal(sports.error, undefined);
  assert.deepEqual([sports.sizeContracts, sports.everySec, sports.stored, sports.signals], [10, 60, 10, 2]);
  // 24 hours and 4 minutes: 24.07 hours; 2 signals in that is 1.99 a day, shown as 2
  assert.deepEqual([sports.hoursCovered, sports.signalsPerDay], [24.07, 2]);
  assert.deepEqual([sports.shownMc, sports.shownAtBookMc], [118_000, 1_188_000]);
  assert.deepEqual(sports.rows.map((r) => r.lagSec), [...SPORTS_LAGS]);
  assert.deepEqual(sports.rows, [
    { lagSec: 0, signals: 2, captured: 2, gone: 0, unknown: 0, survivedShare: 1, capturedMc: 118_000, sentAnywayMc: 118_000, sentAnywayNotPriced: 0, capturedAtBookMc: 1_188_000, largestAtBookMc: 594_000, fillDelaySec: { median: 0, max: 0 }, unknownShare: 0 },
    // a minute later the snapshot at t = 120 shows 19; at the size on the book 196
    { lagSec: 60, signals: 2, captured: 2, gone: 0, unknown: 0, survivedShare: 1, capturedMc: 38_000, sentAnywayMc: 38_000, sentAnywayNotPriced: 0, capturedAtBookMc: 392_000, largestAtBookMc: 196_000, fillDelaySec: { median: 60, max: 60 }, unknownShare: 0 },
    // two minutes later the snapshot at t = 180 shows -21
    { lagSec: 120, signals: 2, captured: 0, gone: 2, unknown: 0, survivedShare: 0, capturedMc: 0, sentAnywayMc: -42_000, sentAnywayNotPriced: 0, capturedAtBookMc: 0, largestAtBookMc: null, fillDelaySec: { median: 120, max: 120 }, unknownShare: 0 },
    // five minutes later the day's snapshots have ended
    { lagSec: 300, signals: 2, captured: 0, gone: 0, unknown: 2, survivedShare: null, capturedMc: 0, sentAnywayMc: 0, sentAnywayNotPriced: 0, capturedAtBookMc: 0, largestAtBookMc: null, fillDelaySec: null, unknownShare: 1 },
  ]);
  assert.match(sports.rule, /no more than 15 seconds apart\. One trade per game at a time\./);
  // the cuts are of the one minute row; the game starts six hours on, and the pair is Kalshi with Polymarket US
  const before: CutRow = { label: "Before the start", signals: 2, captured: 2, gone: 0, unknown: 0, survivedShare: 1, capturedMc: 38_000 };
  assert.equal(sports.cutLagSec, 60);
  assert.deepEqual(sports.cuts.map((c) => [c.by, c.rows]), [
    ["Before the start and in play", [before]],
    ["By the two venues of the pair", [{ ...before, label: "Kalshi and Polymarket US" }, { ...before, label: "Every pair with a Kalshi leg" }, { ...before, label: "Every pair with no Novig leg" }]],
  ]);

  // one day only: 40 seconds of cycles is too little to give a rate a day
  const one = await buildScorecard(sourcesOf(stored()), 1, { nowMs: NOW });
  assert.deepEqual([one.fromDay, one.toDay], ["2026-11-21", "2026-11-21"]);
  assert.deepEqual([pathOf(one, "btc_pairs").signals, pathOf(one, "btc_pairs").hoursCovered, pathOf(one, "btc_pairs").signalsPerDay], [1, 0.01, null]);
  assert.deepEqual([pathOf(one, "sports_crossings").signals, pathOf(one, "sports_crossings").signalsPerDay], [1, null]);
});

test("the card: a path that is off is left out, one with nothing stored says so with no figure, and one whose read fails is named with the reason while the other still counts", async () => {
  const dirs = stored();
  const onlyPairs = await buildScorecard({ pairs: { dir: dirs.pairs, intervalSec: 10 }, sports: null }, 2, { nowMs: NOW });
  assert.deepEqual(onlyPairs.paths.map((p) => p.id), ["btc_pairs"]);

  // days with nothing stored: the path is there, empty
  const empty = await buildScorecard(sourcesOf(dirs), 1, { nowMs: Date.parse("2026-11-25T12:00:00Z") });
  for (const p of empty.paths) {
    assert.deepEqual([p.stored, p.signals, p.hoursCovered, p.signalsPerDay, p.shownMc, p.error], [0, 0, null, null, 0, undefined], p.id);
    assert.deepEqual(p.rows.map((r) => [r.signals, r.capturedMc, r.survivedShare]), [0, 1, 2, 3].map(() => [0, 0, null]), p.id);
  }

  // a read stopped for time: the sports loader looks at the clock every 8 lines, the pairs loader every 250, so with ten lines
  // of each and no time allowed the sports path fails and the pairs path is whole
  const told: string[] = [];
  const cut = await buildScorecard(sourcesOf(dirs), 2, { nowMs: NOW, maxMs: -1, progress: (w) => told.push(w) });
  assert.equal(pathOf(cut, "btc_pairs").signals, 2);
  const failed = pathOf(cut, "sports_crossings");
  assert.match(failed.error ?? "", /took longer than/);
  assert.deepEqual([failed.rows.length, failed.signals, failed.signalsPerDay, failed.stored], [0, 0, null, 0]);
  // how far the read is, is told each time a loader hands the loop back: the sports loader's eighth line is the third of the
  // second day, where it was stopped; ten cycles are under the pairs loader's 250
  assert.deepEqual(told, ["Game winners: reading snapshots-2026-11-21.jsonl"]);

  // the board's window faulting leaves the routing section out and nothing else
  const thrown = await buildScorecard({ ...sourcesOf(dirs), routing: () => { throw new Error("no board"); } }, 2, { nowMs: NOW });
  assert.equal(thrown.routing, null);
  assert.equal(thrown.paths.length, 2);
});

test("the routing read: the board's window as counts, with the readings where a venue other than Kalshi was the cheapest", () => {
  const window: WindowTally = {
    snapshots: 1_230,
    snapshotsWithCross: 158,
    widestCrossCents: 3.2,
    widestCross: null,
    readings: 2_000,
    cheapest: { ...byVenue(() => 0), kalshi: 1_400, novig: 450, polymarket_us: 150 },
    meanSavingRoutedCents: 0.84,
    liveReadings: 0,
    liveCheapest: byVenue(() => 0),
    meanSavingRoutedLiveCents: null,
  } as unknown as WindowTally;
  // 2,000 readings, Kalshi the cheapest on 1,400: 600 where another venue was
  assert.deepEqual(routingFrom(window, 24), { windowHours: 24, snapshots: 1_230, readings: 2_000, awayFromKalshi: 600, meanSavingCents: 0.84, snapshotsWithCross: 158 });
  assert.equal(routingFrom(window, undefined)?.windowHours, null);
  assert.equal(routingFrom(null, 24), null);
  assert.equal(routingFrom({ ...window, snapshots: 0 }, 24), null, "a board with nothing in its window has nothing to say");
});

test("days: none asked is the default, a whole number from 1 to the most is taken, anything else is refused in words", () => {
  assert.deepEqual(daysProblem(null), { days: SCORECARD_DAYS.fallback });
  assert.deepEqual(daysProblem(" "), { days: 7 });
  assert.deepEqual(daysProblem("1"), { days: 1 });
  assert.deepEqual(daysProblem(" 14 "), { days: 14 });
  for (const [raw, why] of [["0", /from 1 to 14 days; 0 were asked for/], ["15", /from 1 to 14 days; 15 were asked for/], ["two", /not a whole number/], ["1.5", /not a whole number/], ["-1", /not a whole number/], ["1e1", /not a whole number/]] as const) {
    const r = daysProblem(raw);
    assert.ok("error" in r, raw);
    assert.match((r as { error: string }).error, why, raw);
  }
});

test("the job: the first view starts the read and is told to wait, the card is kept, a view after it is kept for is served the old card while a new one is read, and one read runs at a time", async () => {
  let now = NOW;
  const log: string[] = [];
  const job = new Scorecard(sourcesOf(stored()), { clock: () => now, keepMs: 60_000, log: (l) => log.push(l) });
  assert.equal(job.pending, null, "nothing is read until someone looks");

  const first = job.view(2);
  assert.deepEqual([first.state, (first as { days: number }).days, (first as { since: string }).since], ["reading", 2, "2026-11-21T20:00:00.000Z"]);
  const running = job.pending;
  assert.ok(running);
  assert.equal(job.view(2).state, "reading");
  assert.equal(job.pending, running, "a second view while one read runs starts no other");
  await running;
  assert.equal(job.pending, null);
  assert.equal(log.length, 1);
  assert.match(log[0], /^\[scorecard\] built over 2 days in \d+s$/);

  now += 30_000;
  const kept = job.view(2) as Extract<ScorecardView, { state: "ready" }>;
  assert.deepEqual([kept.state, kept.ageSec, kept.refreshing, kept.card.builtAt], ["ready", 30, false, "2026-11-21T20:00:00.000Z"]);
  assert.equal(job.pending, null, "a kept card is served as it is");
  assert.equal(pathOf(kept.card, "btc_pairs").signals, 2);

  // past the time it is kept for: the old card at once, and a new read behind it
  now += 31_000;
  const old = job.view(2) as Extract<ScorecardView, { state: "ready" }>;
  assert.deepEqual([old.state, old.ageSec, old.refreshing, old.card.builtAt], ["ready", 61, true, "2026-11-21T20:00:00.000Z"]);
  await job.pending;
  const fresh = job.view(2) as Extract<ScorecardView, { state: "ready" }>;
  assert.deepEqual([fresh.state, fresh.ageSec, fresh.refreshing, fresh.card.builtAt], ["ready", 0, false, "2026-11-21T20:01:01.000Z"]);

  // another number of days is another card: read, not answered from the one kept
  const other = job.view(1);
  assert.deepEqual([other.state, (other as { days: number }).days], ["reading", 1]);
  await job.pending;
  const oneDay = job.view(1) as Extract<ScorecardView, { state: "ready" }>;
  assert.deepEqual([oneDay.state, oneDay.card.days, pathOf(oneDay.card, "btc_pairs").signals], ["ready", 1, 1]);
  assert.equal(log.length, 3);
});

test("dollars: milli-cents as dollars and cents, never rounded in the reader's favour", () => {
  assert.equal(usd(0), "$0.00");
  assert.equal(usd(59_000), "$0.59");
  assert.equal(usd(593_000), "$5.93");
  // 12,345 dollars 67.89 cents: the part of a cent is dropped
  assert.equal(usd(1_234_567_890), "$12,345.67");
  assert.equal(usd(999), "$0.00");
  // a loss of 1.5 cents is shown as 2 cents lost, not 1
  assert.equal(usd(-1_500), "-$0.02");
  assert.equal(usd(-64_000), "-$0.64");
  assert.equal(usd(-100_000_000), "-$1,000.00");
});

test("the page: each path with its signals, the four delays, both dollar columns and what is not modelled; the routing read; what is not counted; plain words", async () => {
  const card = await buildScorecard({ ...sourcesOf(stored()), routing: () => ({ windowHours: 24, snapshots: 1_230, readings: 2_000, awayFromKalshi: 600, meanSavingCents: 0.84, snapshotsWithCross: 158 }) }, 2, { nowMs: NOW });
  const links = pageLinks("k 1", [{ label: "BTC pairs", base: "/pairs" }, { label: "Sports", base: "/sports" }, { label: "Scorecard", base: "/scorecard" }]);
  const html = renderScorecardHtml({ state: "ready", card, ageSec: 12, refreshing: false }, { links });
  const text = words(html);

  assert.ok(html.includes("<h1>Edge scorecard</h1>"));
  assert.ok(html.includes('<a href="/?k=k%201">BTC curve</a> · <a href="/pairs?k=k%201">BTC pairs</a> · <a href="/sports?k=k%201">Sports</a> · <b>Scorecard</b>'), "the other pages are linked with the key and this one is marked");
  assert.ok(!html.includes('http-equiv="refresh"'), "a card that is ready does not reload itself");
  assert.ok(html.includes('<meta name="robots" content="noindex,nofollow">'));
  assert.ok(text.includes("over the last 2 UTC days (2026-11-20 to 2026-11-21). Paper only: no order was sent. Read just now"));

  assert.ok(text.includes("Bitcoin contracts, Kalshi against Polymarket US"));
  assert.ok(text.includes("2 signals in 24.0 hours of stored books (10 readings, stored every 10 seconds). About 2 a day."));
  assert.ok(text.includes("Game winners across Kalshi, Polymarket US, Novig, ProphetX and Crypto.com"));
  assert.ok(text.includes("2 signals in 24.1 hours of stored books (10 readings, stored once a minute). About 2 a day."));
  // the rows, cell by cell: the delay really replayed, still there, gone, not known with its share, share of those known, dollars at ten, sent anyway
  const row = (...cells: string[]) => `<tr><th>${cells[0]}</th>${cells.slice(1).map((c) => `<td>${c}</td>`).join("")}</tr>`;
  const q = (w: string) => ` <span class="q">(${w})</span>`;
  for (const r of [
    row("At once (upper bound, nobody achieves it)", `0 s${q("longest 0 s")}`, "2", "0", `0${q("0.0% of the signals")}`, "100.0%", "$1.18", "the same"),
    row("10 seconds later", `10 s${q("longest 10 s")}`, "2", "0", `0${q("0.0% of the signals")}`, "100.0%", "$0.36", "$0.36"),
    row("30 seconds later", `30 s${q("longest 30 s")}`, "0", "2", `0${q("0.0% of the signals")}`, "0.0%", "$0.00", "-$0.64"),
    row("1 minute later", "none reached", "0", "0", `2${q("100.0% of the signals")}`, "none known", "$0.00", "$0.00"),
    row("1 minute later", `60 s${q("longest 60 s")}`, "2", "0", `0${q("0.0% of the signals")}`, "100.0%", "$0.38", "$0.38"),
    row("2 minutes later", `2.0 min${q("longest 2.0 min")}`, "0", "2", `0${q("0.0% of the signals")}`, "0.0%", "$0.00", "-$0.42"),
    row("5 minutes later", "none reached", "0", "0", `2${q("100.0% of the signals")}`, "none known", "$0.00", "$0.00"),
  ]) {
    assert.ok(html.includes(r), r);
  }
  assert.equal(text.split("What the signal readings showed, before any delay: $1.18 at 10 contracts a trade.").length, 3);
  // the sums at the whole size on the book are out of the table, in one sentence that says what they are
  assert.ok(!html.includes("<th>Dollars at the size on the book</th>") && !html.includes("<th>Largest single trade in that</th>"));
  assert.ok(text.includes("A ceiling, not a count of money that was there to take: at the whole size on the book in place of 10 contracts, the trades still there add up to $11.86 at once (largest single trade $5.93); $3.78 10 seconds later (largest single trade $1.89); $0.00 30 seconds later; $0.00 1 minute later."));
  assert.ok(text.includes("the trades still there add up to $11.88 at once (largest single trade $5.94); $3.92 1 minute later (largest single trade $1.96); $0.00 2 minutes later; $0.00 5 minutes later."));
  // the cuts: under the table, named for the delay they are of
  assert.ok(text.includes("The same signals, cut by what was known when they fired (10 seconds later)"));
  assert.ok(text.includes("The same signals, cut by what was known when they fired (1 minute later)"));
  for (const r of [row("2 to 5 seconds", "2", "2", "0", "0", "100.0%", "$0.36"), row("10 to 60 minutes", "2", "2", "0", "0", "100.0%", "$0.36"), row("Before the start", "2", "2", "0", "0", "100.0%", "$0.38"), row("Every pair with no Novig leg", "2", "2", "0", "0", "100.0%", "$0.38")]) assert.ok(html.includes(r), r);
  assert.ok(text.includes('"Delay really replayed" is the delay to the first stored reading at or after the one asked for'));
  assert.equal(html.split("<summary>What this replay does not model</summary>").length, 3, "each path carries its own limits");

  // 600 of 2,000 readings is 30.0%
  assert.ok(text.includes("Over the last 24 hours (1,230 snapshots), a venue other than Kalshi had the cheapest price on 600 of 2,000 readings (30.0%)."));
  assert.ok(text.includes("cheaper by a mean of 0.84¢ per $1 after fees"));
  assert.ok(text.includes("Not counted here"));
  for (const n of NOT_COUNTED) assert.ok(text.includes(n.name.replace(/&/g, "&amp;")), n.name);

  // a card being read again says so; an older one says how old
  assert.ok(words(renderScorecardHtml({ state: "ready", card, ageSec: 600, refreshing: true })).includes("Read 10 minutes ago, in 0 seconds. A new read is running; reload in a minute for it."));

  // the wording rules: no long dash, and none of the words kept out of outward pages
  for (const page of [html, renderScorecardHtml({ state: "reading", days: 7, since: "2026-11-21T20:00:00.000Z", progress: "Starting." }), renderScorecardHtml({ state: "failed", days: 7, error: "the disk could not be read" })]) {
    assert.ok(!page.includes("—") && !page.includes("–"), "no long dash");
    assert.ok(!/guarantee|protect|risk[- ]free|sell(ing)? part/i.test(words(page)));
  }
});

test("the page while the card is read, when a path failed, and when nothing is stored: it says so and shows no figure", async () => {
  const reading = renderScorecardHtml({ state: "reading", days: 7, since: "2026-11-21T20:00:00.000Z", progress: "Game winners: reading snapshots-2026-11-20.jsonl.gz" });
  assert.ok(reading.includes('<meta http-equiv="refresh" content="5">'), "it comes back by itself");
  assert.ok(words(reading).includes("Reading the stored books for the last 7 UTC days. This takes a minute or two the first time. Game winners: reading snapshots-2026-11-20.jsonl.gz"));
  assert.ok(!reading.includes("<table"));
  assert.ok(words(renderScorecardHtml({ state: "reading", days: 1, since: "x", progress: "<b>" })).includes("the last 1 UTC day."), "one day is not days");
  assert.ok(renderScorecardHtml({ state: "reading", days: 1, since: "x", progress: "<b>" }).includes("&lt;b&gt;"));

  const failed = renderScorecardHtml({ state: "failed", days: 7, error: "the disk <could> not be read" });
  assert.ok(failed.includes("The scorecard could not be read: the disk &lt;could&gt; not be read"));
  assert.ok(!failed.includes('http-equiv="refresh"'));

  const dirs = stored();
  const cut = await buildScorecard(sourcesOf(dirs), 2, { nowMs: NOW, maxMs: -1 });
  const html = renderScorecardHtml({ state: "ready", card: cut, ageSec: 0, refreshing: false });
  assert.ok(words(html).includes("Game winners across Kalshi, Polymarket US, Novig, ProphetX and Crypto.com This path could not be read: This range took longer than"));
  assert.ok(words(html).includes("No figure is shown for it."));
  assert.equal(html.split("<th>If the orders arrive</th>").length, 2, "the path that was read still has its table");

  const empty = await buildScorecard(sourcesOf(dirs), 1, { nowMs: Date.parse("2026-11-25T12:00:00Z") });
  const none = words(renderScorecardHtml({ state: "ready", card: empty, ageSec: 0, refreshing: false }));
  assert.ok(none.includes("0 signals in under an hour of stored books (0 readings, stored every 10 seconds). Too little stored yet to give a rate a day."));
  assert.equal(none.split("No stored books were found for these days.").length, 3);
  assert.ok(!none.includes("What the signal readings showed"), "nothing was shown, so no figure is given for it");
});

async function serve(handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>): Promise<{ server: Server; get: (path: string) => Promise<{ status: number; type: string; text: string }> }> {
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end("the host handler threw");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    get: async (path) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`);
      return { status: r.status, type: r.headers.get("content-type") ?? "", text: await r.text() };
    },
  };
}

test("on the curve service: /scorecard and its JSON open under the service's key only, the first view is told to wait and the next gets the card, and the crossings replay answers under /sports", async () => {
  // today's UTC day, from its first second, so the lines sit in today's files whenever this runs
  const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const dir = mkdtempSync(join(tmpdir(), "btc-scorecard-service-"));
  mkdirSync(join(dir, "pairs"));
  mkdirSync(join(dir, "sports"));
  writeFileSync(join(dir, "pairs", `gaps-${day(today)}.jsonl`), pairsDay(today));
  writeFileSync(join(dir, "sports", `snapshots-${day(today)}.jsonl`), sportsDay(today));
  const KEY = "k 1";
  const BRAND = "a-cerious-key-0123456789";
  Object.assign(process.env, { NODE_ENV: "test", BTC_CURVE_DATA_DIR: dir, BTC_CURVE_TOKEN: KEY, BTC_CURVE_COLLAR: "0", CERIOUS_PAGE_KEY: BRAND });
  for (const name of ["BTC_CURVE_SPORTS", "BTC_CURVE_PAIRS", "BTC_CURVE_SCORECARD", "BTC_PAIRS_DATA_DIR", "SPORTS_VENUES_DATA_DIR"]) delete process.env[name];
  const service = (await import("../scripts/btcCurveReportService")) as { handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> };
  const { server, get } = await serve(service.handle);
  const k = "k=k%201";
  try {
    assert.equal(JSON.parse((await get("/healthz")).text).scorecard, "on");

    // without the key, or with another one: the short "access link" answer and nothing of the card
    for (const path of ["/scorecard", "/scorecard/", "/api/scorecard", "/scorecard?k=wrong", `/scorecard?k=${BRAND}`, `/api/scorecard?k=${BRAND}`]) {
      const r = await get(path);
      assert.equal(r.status, 401, path);
      assert.match(r.text, /access link/i, path);
      assert.ok(!/Edge scorecard|signals|Kalshi|k%201/.test(r.text), path);
      assert.match(r.type, path.includes("/api") ? /application\/json/ : /text\/html/, path);
    }
    // the pages under another firm's name have no scorecard, under either key
    for (const path of [`/cerious/scorecard?k=${BRAND}`, `/cerious/api/scorecard?k=${BRAND}`, `/cerious/scorecard?${k}`]) assert.equal((await get(path)).status, 404, path);

    // days that cannot be read are refused before anything is started
    for (const bad of ["0", "15", "many"]) {
      const r = await get(`/api/scorecard?${k}&days=${bad}`);
      assert.equal(r.status, 400, bad);
      assert.equal(JSON.parse(r.text).refused, true, bad);
    }
    assert.equal((await get(`/scorecard?${k}&days=15`)).status, 400);

    // the first view starts the read: told to wait, with where it is
    const first = await get(`/api/scorecard?${k}&days=1`);
    assert.equal(first.status, 202);
    assert.deepEqual([JSON.parse(first.text).ok, JSON.parse(first.text).state, JSON.parse(first.text).days], [false, "reading", 1]);
    let ready: { status: number; text: string } = first;
    for (let i = 0; i < 100 && ready.status !== 200; i++) {
      await new Promise((r) => setTimeout(r, 50));
      ready = await get(`/api/scorecard?${k}&days=1`);
    }
    assert.equal(ready.status, 200, "the card is there within five seconds");
    const body = JSON.parse(ready.text) as { ok: boolean; state: string; refreshing: boolean; card: ScorecardData };
    assert.deepEqual([body.ok, body.state, body.refreshing, body.card.days, body.card.fromDay], [true, "ready", false, 1, day(today)]);
    // one day of each: one signal, 59 cents at once at ten contracts; at the book 593 for the pair and 594 for the game
    assert.deepEqual(body.card.paths.map((p) => [p.id, p.everySec, p.signals, p.rows[0].capturedMc, p.rows[0].capturedAtBookMc]), [
      ["btc_pairs", 10, 1, 59_000, 593_000],
      ["sports_crossings", 60, 1, 59_000, 594_000],
    ]);
    assert.equal(body.card.routing, null, "the sports board has read nothing in this test");

    const page = await get(`/scorecard?${k}&days=1`);
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
    assert.ok(page.text.includes("<h1>Edge scorecard</h1>") && page.text.includes("<td>100.0%</td><td>$0.59</td><td>the same</td>") && page.text.includes("add up to $5.93 at once") && page.text.includes("add up to $5.94 at once"));
    assert.ok(page.text.includes(`<a href="/?${k}">BTC curve</a> · <a href="/pairs?${k}">BTC pairs</a> · <a href="/sports?${k}">Sports</a> · <a href="/indexes?${k}">Indexes, gold, oil</a> · <a href="/indexes/desk?${k}">Operator view</a> · <b>Scorecard</b>`));
    assert.ok(!page.text.includes("—"));
    // with no days named it is the default week, which is another card: the page says it is reading and comes back by itself
    const week = await get(`/scorecard?${k}`);
    assert.equal(week.status, 200);
    assert.ok(week.text.includes("Reading the stored books for the last 7 UTC days") && week.text.includes('http-equiv="refresh"'));

    // the crossings replay itself, under the same key, beside the board
    const crossings = await get(`/sports/api/crossings?${k}&lag=0,60,120`);
    assert.equal(crossings.status, 200);
    assert.deepEqual((JSON.parse(crossings.text) as { results: Array<{ rule: { lagSec: number }; total: { capturedMc: number; sentAnywayMc: number } }> }).results.map((r) => [r.rule.lagSec, r.total.capturedMc, r.total.sentAnywayMc]), [[0, 59_000, 59_000], [60, 19_000, 19_000], [120, 0, -21_000]]);
    assert.equal((await get("/sports/api/crossings?lag=0")).status, 401);
    assert.equal((await get(`/sports/api/crossings?${k}&days=99`)).status, 400);

    // nothing was written beside the day files
    assert.deepEqual(readdirSync(join(dir, "sports")).filter((f) => f.startsWith("snapshots-")), [`snapshots-${day(today)}.jsonl`]);
    assert.deepEqual(readdirSync(join(dir, "pairs")).filter((f) => f.startsWith("gaps-")), [`gaps-${day(today)}.jsonl`]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
