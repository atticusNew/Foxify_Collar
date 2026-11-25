/**
 * The sports crossings replay on hand-made snapshots. Every expected figure is worked by hand
 * in the comment above its assertion, in cents, then written as integer milli-cents
 * (1000 = 1 cent).
 *
 * The books used throughout, size 10 traded. Kalshi's coefficient is 0.07, Polymarket US's
 * 0.095; Novig charges nothing before the start; ProphetX takes 2% of the winnings, counted in
 * full on the buy; Crypto.com charges 2 cents a contract. Each leg's fee for the order is
 * rounded up to the next whole cent.
 *
 *   Away on Kalshi at 40, home on Polymarket US at 50:
 *     Kalshi fee     0.07 x .40 x .60 = 1.68 a contract, 16.8 for ten, charged as 17
 *     Polymarket fee 0.095 x .50 x .50 = 2.375 a contract, 23.75 for ten, charged as 24
 *     net for ten    10 x (100 - 40 - 50) - 17 - 24 = 100 - 41 = 59 cents, 5.9 a pair
 *   Home on Polymarket US at 54:  fee 2.3598 -> 2.360 a contract, 23.6 -> 24.  net 10 x 6 - 41 =  19 cents, 1.9 a pair
 *   Home on Polymarket US at 58:  fee 2.3142 -> 2.315 a contract, 23.15 -> 24. net 10 x 2 - 41 = -21 cents, -2.1 a pair
 *   Home on Polymarket US at 62:  fee 2.2382 -> 2.239 a contract, 22.39 -> 23. net 10 x -2 - 17 - 23 = -60 cents, -6 a pair
 */

import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compressDayFile } from "../src/btcCurve/dayFiles";
import { ReplayRefused } from "../src/btcCurve/pairsReplayLoader";
import { crossesOf, allIn } from "../src/sportsVenues/analytics";
import { CROSSINGS_CAPS, SportsCollector } from "../src/sportsVenues/collector";
import { CROSS_ASSUMPTIONS, DEFAULT_CROSS_RULE, createCrossReplay, crossRuleProblem, parseSnapshotLine, priceCross, replayCrosses, type CrossRule, type StoredSnapshot } from "../src/sportsVenues/crossReplay";
import { crossReplayDays, crossReplayText, crossRequestFrom, type CrossRun } from "../src/sportsVenues/crossReplayLoader";
import type { HistoryCell } from "../src/sportsVenues/store";
import { byVenue, type Game, type Snapshot, type Venue, type VenueListing } from "../src/sportsVenues/types";

const T0 = Date.parse("2026-11-20T18:00:00Z");
const GAME = "nba:BOS:WAS:2026-11-20";
const iso = (sec: number) => new Date(T0 + sec * 1000).toISOString();

interface Fee {
  theta?: number;
  gain?: number;
  flat?: number;
}
/** A venue's row for a game: both asks (each bid 2 below), its fee, and the size at every level. */
const cell = (awayAsk: number, homeAsk: number, fee: Fee, qty: { away?: number; home?: number } = {}): HistoryCell => {
  const a = qty.away ?? 100;
  const h = qty.home ?? 100;
  const tail = fee.flat ? [fee.gain ?? 0, fee.flat] : fee.gain ? [fee.gain] : [];
  return [awayAsk - 2, awayAsk, homeAsk - 2, homeAsk, fee.theta ?? 0, a, a, h, h, ...tail] as HistoryCell;
};
const KALSHI = cell(40, 62, { theta: 0.07 });
/** Polymarket US with the home side at `homeAsk`; its away ask sits where the two sides sum to 102, so it never crosses Kalshi's home ask. */
const poly = (homeAsk: number, qty: { away?: number; home?: number } = {}) => cell(102 - homeAsk, homeAsk, { theta: 0.095 }, qty);
const READS = byVenue(() => ({ ok: true, ms: 1000 }));
const snap = (sec: number, row: Partial<Record<Venue, HistoryCell>> | null, over: Partial<StoredSnapshot> = {}): StoredSnapshot => ({ atMs: T0 + sec * 1000, games: row ? { [GAME]: row } : {}, starts: {}, reads: READS, ...over });
const board = (sec: number, polyHomeAsk: number, over: Partial<StoredSnapshot> = {}) => snap(sec, { kalshi: KALSHI, polymarket_us: poly(polyHomeAsk) }, over);
const rule = (over: Partial<CrossRule> = {}): CrossRule => ({ ...DEFAULT_CROSS_RULE, lagSec: 0, ...over });

/** No cross, a cross of 5.9, then it shrinks to 1.9, goes to -2.1 and to -6. One snapshot a minute. */
const FADING = [board(0, 62), board(60, 50), board(120, 54), board(180, 58), board(240, 62)];

test("a cross at a size is priced in whole milli-cents with each leg's fee rounded up to the cent, for each of the three fee shapes, and is never above the board's cross", () => {
  // ten: 10 x (100 - 40 - 50) = 100, fees 17 + 24 = 41, net 59 cents, 5.9 a pair; paid 10 x 90 + 41 = 941 cents
  assert.deepEqual(priceCross(KALSHI, poly(50), 10), { awayAtMc: 40_000, homeAtMc: 50_000, feesMc: 41_000, netMc: 59_000, edgeMc: 5_900, paidMc: 941_000, qty: 100 });
  // one: fees 1.68 -> 2 and 2.375 -> 3, net 10 - 5 = 5 cents
  assert.deepEqual(priceCross(KALSHI, poly(50), 1), { awayAtMc: 40_000, homeAtMc: 50_000, feesMc: 5_000, netMc: 5_000, edgeMc: 5_000, paidMc: 95_000, qty: 100 });
  // three: fees 5.04 -> 6 and 7.125 -> 8, net 30 - 14 = 16 cents; a pair is 16 / 3 = 5.333..., reported down as 5.333
  assert.deepEqual(priceCross(KALSHI, poly(50), 3), { awayAtMc: 40_000, homeAtMc: 50_000, feesMc: 14_000, netMc: 16_000, edgeMc: 5_333, paidMc: 284_000, qty: 100 });
  // a negative edge a pair is rounded down too, away from zero. Three with the home side at 62:
  // 3 x (100 - 40 - 62) = -6; fees 5.04 -> 6 and 2.239 x 3 = 6.717 -> 7; net -19 cents; a pair is -6.333..., reported as -6.334
  assert.deepEqual(priceCross(KALSHI, poly(62), 3), { awayAtMc: 40_000, homeAtMc: 62_000, feesMc: 13_000, netMc: -19_000, edgeMc: -6_334, paidMc: 319_000, qty: 100 });

  // a share of the winnings (ProphetX, 2%), counted in full as if that leg wins, against a fixed fee (Crypto.com, 2 cents):
  // away on ProphetX at 30: 0.02 x 70 = 1.4 a contract, 14 for ten; home on Crypto.com at 60: 2 a contract, 20 for ten;
  // net 10 x (100 - 30 - 60) - 14 - 20 = 66 cents, 6.6 a pair; paid 10 x 90 + 34 = 934 cents
  const prophetx = cell(30, 72, { gain: 0.02 });
  const cryptocom = cell(42, 60, { flat: 2 });
  assert.deepEqual(priceCross(prophetx, cryptocom, 10), { awayAtMc: 30_000, homeAtMc: 60_000, feesMc: 34_000, netMc: 66_000, edgeMc: 6_600, paidMc: 934_000, qty: 100 });

  // a half cent price (Novig, no fee before the start) against Kalshi's home side at 55:
  // Kalshi fee 0.07 x .55 x .45 = 1.7325 -> 1.733 a contract, 17.33 for ten, charged as 18; net 10 x (100 - 39.5 - 55) - 18 = 37 cents
  const novig = cell(39.5, 62.5, {});
  assert.deepEqual(priceCross(novig, cell(47, 55, { theta: 0.07 }), 10), { awayAtMc: 39_500, homeAtMc: 55_000, feesMc: 18_000, netMc: 37_000, edgeMc: 3_700, paidMc: 963_000, qty: 100 });

  // sizes are whole contracts, the thinner of the two: 80.6 and 141.98 is 80
  assert.equal(priceCross(cell(40, 62, { theta: 0.07 }, { away: 80.6 }), poly(50, { home: 141.98 }), 10)?.qty, 80);
  // an ask that is not there has no price
  assert.equal(priceCross(cell(0, 62, { theta: 0.07 }), poly(50), 10), null);
  assert.equal(priceCross(KALSHI, cell(52, 100, { theta: 0.095 }), 10), null);

  // the board's cross for one contract carries the fees unrounded (1.68 + 2.375 = 4.055 -> 5.94 a pair, the two all-in asks
  // each rounded to a hundredth); the replay's 5.9 is below it
  const quote = (bid: number, ask: number) => ({ bidCents: bid, askCents: ask, bidQty: 100, askQty: 100 });
  const listing = (venue: Venue, awayAsk: number, homeAsk: number, feeTheta: number): VenueListing => ({ venue, id: venue, away: quote(awayAsk - 2, awayAsk), home: quote(homeAsk - 2, homeAsk), feeTheta, awayName: "a", homeName: "h" });
  const k = listing("kalshi", 40, 62, 0.07);
  const p = listing("polymarket_us", 52, 50, 0.095);
  const page = crossesOf({ ...byVenue(() => null), kalshi: { away: allIn(k, "away"), home: allIn(k, "home") }, polymarket_us: { away: allIn(p, "away"), home: allIn(p, "home") } });
  assert.equal(page.length, 1);
  assert.equal(page[0].edgeCents, 5.94);
  assert.ok((priceCross(KALSHI, poly(50), 10) as { edgeMc: number }).edgeMc <= Math.round(page[0].edgeCents * 1000));
});

test("lag 0: the signal is the first snapshot whose own reads show the cross, and it is captured at that snapshot's edge; this is the upper bound", () => {
  const r = replayCrosses(FADING, rule({ lagSec: 0 }));
  assert.equal(r.total.signals, 1);
  assert.equal(r.total.captured, 1);
  assert.deepEqual(r.total.gone, { total: 0, edge: 0, size: 0 });
  assert.equal(r.total.unknown.total, 0);
  // 59 cents for ten, 5.9 a pair
  assert.equal(r.total.capturedMc, 59_000);
  assert.equal(r.total.medianCapturedEdgeMc, 5_900);
  assert.equal(r.total.worstCapturedEdgeMc, 5_900);
  assert.equal(r.total.sentAnywayMc, 59_000);
  assert.equal(r.total.shownAtSignalMc, 59_000);
  assert.equal(r.total.survivedShare, 1);
  assert.deepEqual(r.total.fillDelaySec, { median: 0, max: 0 });
  // at the size on the book, a hundred: 100 x 10 = 1000; fees 1.68 x 100 = 168 exactly and 2.375 x 100 = 237.5 -> 238;
  // net 1000 - 406 = 594 cents; paid 100 x 90 + 406 = 9406 cents
  assert.equal(r.total.capturedAtBookMc, 594_000);
  assert.equal(r.total.capturedAtBookContracts, 100);
  assert.equal(r.total.capturedAtBookPaidMc, 9_406_000);
  assert.equal(r.total.largestAtBookMc, 594_000);
  assert.equal(r.total.shownAtBookMc, 594_000);
  assert.match(r.lagLabel, /upper bound nobody achieves/);
  // the snapshot before the cross (t = 0) is not the signal: nothing of the next snapshot is seen from it
  assert.deepEqual(r.trades, [
    { game: GAME, league: "nba", label: "BOS @ WAS", phase: "before", awayOn: "kalshi", homeOn: "polymarket_us", signalAt: iso(60), signalEdgeMc: 5_900, signalBookContracts: 100, outcome: "captured", why: null, fillAt: iso(60), fillEdgeMc: 5_900, capturedMc: 59_000, capturedAtBookMc: 594_000 },
  ]);
  assert.equal(r.snapshotsRead, 5);
  // the cross meets the rule at t = 60 (5.9) and t = 120 (1.9), and at no other snapshot
  assert.equal(r.snapshotsWithCross, 2);
  assert.equal(r.daysCovered, 1);
  assert.equal(r.intervalSec, 60);
  assert.deepEqual(r.rule, rule({ lagSec: 0 }));
  assert.equal(r.assumptions, CROSS_ASSUMPTIONS);
  assert.deepEqual(r.byVenues.map((v) => [v.venues, v.summary.signals]), [[["kalshi", "polymarket_us"], 1]]);
  assert.deepEqual(Object.keys(r.byLeague), ["nba"]);
});

test("a lag fills at the first stored snapshot at or after signal time plus lag, at that snapshot's edge: smaller, then gone", () => {
  // lag 60: the fill snapshot (t = 120) shows 19 cents for ten, 1.9 a pair; the signal's 59 is not what is captured.
  // At the size on the book: 100 x 6 = 600; fees 168 and 2.360 x 100 = 236; net 600 - 404 = 196 cents
  const one = replayCrosses(FADING, rule({ lagSec: 60 }));
  assert.equal(one.total.signals, 1);
  assert.equal(one.total.captured, 1);
  assert.equal(one.total.capturedMc, 19_000);
  assert.equal(one.total.medianCapturedEdgeMc, 1_900);
  assert.equal(one.total.capturedAtBookMc, 196_000);
  assert.equal(one.total.shownAtSignalMc, 59_000);
  assert.equal(one.total.shownAtBookMc, 594_000);
  assert.deepEqual(one.total.fillDelaySec, { median: 60, max: 60 });
  assert.equal(one.trades[0].fillAt, iso(120));

  // a lag between two snapshots resolves to the next one: 45 seconds after t = 60 is t = 105, and the first snapshot at or after it is t = 120
  const between = replayCrosses(FADING, rule({ lagSec: 45 }));
  assert.equal(between.trades[0].fillAt, iso(120));
  assert.equal(between.total.capturedMc, 19_000);

  // lag 120: the fill snapshot (t = 180) shows -21 cents: gone, nothing captured; sent at market it is the -21
  const two = replayCrosses(FADING, rule({ lagSec: 120 }));
  assert.equal(two.total.captured, 0);
  assert.deepEqual(two.total.gone, { total: 1, edge: 1, size: 0 });
  assert.equal(two.total.capturedMc, 0);
  assert.equal(two.total.capturedAtBookMc, 0);
  assert.equal(two.total.largestAtBookMc, null);
  assert.equal(two.total.sentAnywayMc, -21_000);
  assert.equal(two.total.survivedShare, 0);
  assert.equal(two.trades[0].fillEdgeMc, -2_100);
  assert.equal(two.trades[0].why, "edge");

  // lag 180: t = 240 shows -60 cents
  assert.equal(replayCrosses(FADING, rule({ lagSec: 180 })).total.sentAnywayMc, -60_000);

  // lag 240: the data ends before t = 300: unknown, not captured, not gone, not zero in any sum
  const open = replayCrosses(FADING, rule({ lagSec: 240 }));
  assert.equal(open.total.captured + open.total.gone.total, 0);
  assert.deepEqual(open.total.unknown, { total: 1, noSnapshot: 1, noRead: 0, slowRead: 0 });
  assert.equal(open.signalsOpenAtEnd, 1);
  assert.equal(open.total.survivedShare, null);
  assert.equal(open.total.sentAnywayMc, 0);
  assert.equal(open.days[0].unknown, 1);
});

test("at the fill: the size no longer on the book is gone and not priced; a venue down, a leg missing or two reads too far apart is unknown; a snapshot too late is unknown", () => {
  // 9.9 contracts at Polymarket US's home ask is 9 whole contracts: under the ten traded
  const thin = replayCrosses([board(0, 50), snap(60, { kalshi: KALSHI, polymarket_us: poly(50, { home: 9.9 }) })], rule({ lagSec: 60 }));
  assert.deepEqual(thin.total.gone, { total: 1, edge: 0, size: 1 });
  assert.equal(thin.total.sentAnywayMc, 0);
  assert.equal(thin.total.sentAnywayNotPriced, 1);
  assert.equal(thin.trades[0].fillEdgeMc, null);

  // Polymarket US did not answer at the fill: its leg is not there
  const down = replayCrosses([board(0, 50), snap(60, { kalshi: KALSHI }, { reads: { ...READS, polymarket_us: { ok: false, ms: 45_000 } } })], rule({ lagSec: 60 }));
  assert.deepEqual(down.total.unknown, { total: 1, noSnapshot: 0, noRead: 1, slowRead: 0 });
  // the game is not on the board at the fill
  const off = replayCrosses([board(0, 50), snap(60, null)], rule({ lagSec: 60 }));
  assert.deepEqual(off.total.unknown, { total: 1, noSnapshot: 0, noRead: 1, slowRead: 0 });
  // Kalshi's read took 9 seconds and Polymarket US's 7 after it: 16 seconds apart, over the 15 allowed
  const slow = replayCrosses([board(0, 50), board(60, 50, { reads: { ...READS, kalshi: { ok: true, ms: 9_000 }, polymarket_us: { ok: true, ms: 7_000 } } })], rule({ lagSec: 60 }));
  assert.deepEqual(slow.total.unknown, { total: 1, noSnapshot: 0, noRead: 0, slowRead: 1 });
  for (const r of [down, off, slow]) {
    assert.equal(r.total.captured + r.total.gone.total, 0);
    assert.equal(r.total.survivedShare, null);
  }

  // the fill window is signal + lag + one interval (60) + the tolerance (30): t = 150 is the last moment for a lag of 60
  const inTime = replayCrosses([board(0, 50), board(150, 54)], rule({ lagSec: 60 }));
  assert.equal(inTime.total.captured, 1);
  assert.equal(inTime.total.capturedMc, 19_000);
  const late = replayCrosses([board(0, 50), board(151, 54)], rule({ lagSec: 60 }));
  assert.deepEqual(late.total.unknown, { total: 1, noSnapshot: 1, noRead: 0, slowRead: 0 });
  assert.equal(late.trades[0].fillAt, null);
  // a collector on a two-minute interval widens the window with it
  assert.equal(replayCrosses([board(0, 50), board(151, 54)], rule({ lagSec: 60 }), { intervalSec: 120 }).total.captured, 1);
});

test("a signal needs both venues read close together, the size on both asks, the edge, and a phase the rule names", () => {
  const none = (snaps: StoredSnapshot[], over: Partial<CrossRule> = {}) => assert.equal(replayCrosses(snaps, rule(over)).total.signals, 0);
  // the edge: 1.9 a pair is under a rule that asks for 2
  none([board(0, 54)], { minEdgeCents: 2 });
  assert.equal(replayCrosses([board(0, 54)], rule({ minEdgeCents: 1.9 })).total.signals, 1);
  // the size: 100 on both asks is under a rule that asks for 101, and a trade of 101 is not on the book either
  none([board(0, 50)], { minSizeContracts: 101 });
  none([board(0, 50)], { sizeContracts: 101 });
  // a venue that did not answer is not acted on, whatever its row says
  none([board(0, 50, { reads: { ...READS, polymarket_us: { ok: false, ms: 1 } } })]);
  // nor one whose read is not stored
  none([board(0, 50, { reads: { kalshi: { ok: true, ms: 1 } } })]);
  // Kalshi is read first and the others after it: 9 + 7 seconds apart is over the 15 allowed, 8 + 7 is not
  none([board(0, 50, { reads: { ...READS, kalshi: { ok: true, ms: 9_000 }, polymarket_us: { ok: true, ms: 7_000 } } })]);
  assert.equal(replayCrosses([board(0, 50, { reads: { ...READS, kalshi: { ok: true, ms: 8_000 }, polymarket_us: { ok: true, ms: 7_000 } } })], rule()).total.signals, 1);

  // two venues read together after Kalshi are as far apart as the slower of them: Novig 14 s and Polymarket US 12 s is 14,
  // inside the bound, while Kalshi's 30 s puts every cross with Kalshi outside it.
  // Away on Novig at 39.5 (no fee), home on Polymarket US at 50: 10 x 10.5 - 24 = 81 cents
  const slowKalshi = { ...READS, kalshi: { ok: true, ms: 30_000 }, novig: { ok: true, ms: 14_000 }, polymarket_us: { ok: true, ms: 12_000 } };
  const r = replayCrosses([snap(0, { kalshi: KALSHI, novig: cell(39.5, 62.5, {}), polymarket_us: poly(50) }, { reads: slowKalshi })], rule());
  assert.equal(r.total.signals, 1);
  assert.deepEqual([r.trades[0].awayOn, r.trades[0].homeOn, r.trades[0].capturedMc], ["novig", "polymarket_us", 81_000]);

  // the phase: the venue's start is 90 seconds in, so t = 60 is before the start and t = 120 is in play
  const starts = { [GAME]: T0 + 90_000 };
  const game = [board(60, 50, { starts }), board(120, 50, { starts })];
  const both = replayCrosses(game, rule());
  assert.deepEqual([both.total.signals, both.trades[0].phase, both.trades[0].signalAt], [1, "before", iso(60)]);
  assert.deepEqual([both.byPhase.before?.signals, both.byPhase.live?.signals], [1, 0]);
  const live = replayCrosses(game, rule({ phases: ["live"] }));
  assert.deepEqual([live.total.signals, live.trades[0].phase, live.trades[0].signalAt], [1, "live", iso(120)]);
  assert.deepEqual(Object.keys(live.byPhase), ["live"]);
  const before = replayCrosses(game, rule({ phases: ["before"] }));
  assert.deepEqual([before.total.signals, before.trades[0].phase], [1, "before"]);
  // a game with only a date has no start to be past: it counts as before the start
  assert.equal(replayCrosses([board(60, 50)], rule({ phases: ["live"] })).total.signals, 0);
});

test("one trade per game at a time, on the widest cross: no second signal while a cross stands, and only a snapshot that can be judged re-arms the game", () => {
  // three venues: away on Kalshi at 40 against home on Polymarket US at 50 (59 cents) and against home on Crypto.com at 48:
  // 10 x 12 - 17 - 20 = 83 cents. Both share the Kalshi ask, which can be bought once: one signal, on the wider
  const three = { kalshi: KALSHI, polymarket_us: poly(50), cryptocom: cell(54, 48, { flat: 2 }) };
  const wide = replayCrosses([snap(0, three), snap(60, three)], rule());
  assert.equal(wide.total.signals, 1);
  assert.deepEqual([wide.trades[0].awayOn, wide.trades[0].homeOn, wide.trades[0].capturedMc], ["kalshi", "cryptocom", 83_000]);
  assert.deepEqual(wide.byVenues.map((v) => v.venues), [["kalshi", "cryptocom"]]);

  // a cross that stands for three snapshots is one trade
  assert.equal(replayCrosses([board(0, 50), board(60, 50), board(120, 54)], rule()).total.signals, 1);
  // gone on reads that can be judged, then back: two trades
  assert.equal(replayCrosses([board(0, 50), board(60, 62), board(120, 50)], rule()).total.signals, 2);
  // under the rule's edge counts as gone too: 1.9 is no cross for a rule that asks for 2
  assert.equal(replayCrosses([board(0, 50), board(60, 54), board(120, 50)], rule({ minEdgeCents: 2 })).total.signals, 2);

  // not re-armed by a venue that did not answer
  assert.equal(replayCrosses([board(0, 50), snap(60, { kalshi: KALSHI }, { reads: { ...READS, polymarket_us: { ok: false, ms: 45_000 } } }), board(120, 50)], rule()).total.signals, 1);
  // nor by reads too far apart, whatever prices they show
  assert.equal(replayCrosses([board(0, 50), board(60, 62, { reads: { ...READS, kalshi: { ok: true, ms: 9_000 }, polymarket_us: { ok: true, ms: 7_000 } } }), board(120, 50)], rule()).total.signals, 1);
  // nor by a snapshot in which the board itself was not read
  assert.equal(replayCrosses([board(0, 50), snap(60, null, { reads: { ...READS, kalshi: { ok: false, ms: 45_000 } } }), board(120, 50)], rule()).total.signals, 1);
  // a venue that answered and no longer lists the game has said so: re-armed
  assert.equal(replayCrosses([board(0, 50), snap(60, { kalshi: KALSHI }), board(120, 50)], rule()).total.signals, 2);
  // and so has a board that was read without the game
  assert.equal(replayCrosses([board(0, 50), snap(60, null), board(120, 50)], rule()).total.signals, 2);

  // two games are two trades
  const other = "nhl:NYR:BOS:2026-11-20";
  const two = replayCrosses([{ ...board(0, 50), games: { [GAME]: { kalshi: KALSHI, polymarket_us: poly(50) }, [other]: { kalshi: KALSHI, polymarket_us: poly(54) } } }], rule());
  assert.equal(two.total.signals, 2);
  // 59 + 19 cents; the median of two edges is the lower, 1.9
  assert.equal(two.total.capturedMc, 78_000);
  assert.equal(two.total.medianCapturedEdgeMc, 1_900);
  assert.deepEqual(Object.fromEntries(Object.entries(two.byLeague).map(([k, v]) => [k, v.capturedMc])), { nba: 59_000, nhl: 19_000 });
  // at the size on the book: 594 + 196 cents, the larger of them 594
  assert.equal(two.total.capturedAtBookMc, 790_000);
  assert.equal(two.total.largestAtBookMc, 594_000);
  assert.equal(two.total.capturedAtBookContracts, 200);
});

test("a rule that cannot be replayed is refused in words; lines that are not snapshots or run backwards are skipped and counted", () => {
  assert.equal(crossRuleProblem(DEFAULT_CROSS_RULE), null);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, minEdgeCents: -1 }) as string, /minimum edge/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, minEdgeCents: 0.0001 }) as string, /three decimals/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, minSizeContracts: 0 }) as string, /minimum size/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, sizeContracts: 1.5 }) as string, /size traded/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, lagSec: -5 }) as string, /lag/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, maxReadSpanSec: 0 }) as string, /apart/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, gapToleranceSec: -1 }) as string, /tolerance/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, phases: [] }) as string, /at least one phase/);
  assert.match(crossRuleProblem({ ...DEFAULT_CROSS_RULE, phases: ["before", "before"] }) as string, /twice/);
  assert.throws(() => createCrossReplay({ ...DEFAULT_CROSS_RULE, sizeContracts: 0 }), /size traded/);
  assert.throws(() => createCrossReplay(DEFAULT_CROSS_RULE, { intervalSec: 0 }), /interval/);

  const r = createCrossReplay(rule());
  r.push({ kind: "snapshot", snapshot: board(60, 50) });
  r.push({ kind: "bad" }, "2026-11-20");
  // an older snapshot after a newer one is not replayed: it would be a fill from the past
  r.push({ kind: "snapshot", snapshot: board(0, 50) });
  const out = r.result();
  assert.equal(out.snapshotsRead, 1);
  assert.equal(out.linesSkipped, 2);
  assert.equal(out.total.signals, 1);
  assert.match(out.notes.join(" "), /2 lines could not be read or ran backwards/);
  assert.match(replayCrosses([], rule()).notes.join(" "), /No snapshot in the range/);
  // asking for the result does not change the replay: a later snapshot still fills the trade waiting on it
  const waiting = createCrossReplay(rule({ lagSec: 60 }));
  waiting.push({ kind: "snapshot", snapshot: board(0, 50) });
  assert.equal(waiting.result().total.unknown.noSnapshot, 1);
  waiting.push({ kind: "snapshot", snapshot: board(60, 54) });
  assert.deepEqual([waiting.result().total.captured, waiting.result().total.unknown.total], [1, 0]);
});

/* ---- the stored line, the day files, the request, the table, the command line, the route ---- */

const quote = (bid: number, ask: number, qty = 100) => ({ bidCents: bid, askCents: ask, bidQty: qty, askQty: qty });
const listing = (venue: Venue, awayAsk: number, homeAsk: number, fee: Partial<VenueListing>): VenueListing => ({ venue, id: `${venue}-1`, away: quote(awayAsk - 2, awayAsk), home: quote(homeAsk - 2, homeAsk), feeTheta: 0, awayName: "Boston", homeName: "Washington", ...fee });
/** The snapshot as the collector writes it: the same two books as `board`, in full. */
const stored = (t0: number, sec: number, polyHomeAsk: number, over: Partial<Game> = {}): Snapshot => ({
  at: new Date(t0 + sec * 1000).toISOString(),
  games: [
    {
      key: GAME,
      league: "nba",
      awayCode: "BOS",
      homeCode: "WAS",
      awayName: "Boston Celtics",
      homeName: "Washington Wizards",
      startsAt: "2026-11-21T00:00:00.000Z",
      startSource: "venue",
      listings: [listing("kalshi", 40, 62, { feeTheta: 0.07 }), listing("polymarket_us", 102 - polyHomeAsk, polyHomeAsk, { feeTheta: 0.095 })],
      ...over,
    },
  ],
  health: { kalshi: { ok: true, ms: 900 }, polymarket_us: { ok: true, ms: 1_600 }, novig: { ok: false, ms: 45_000, detail: "no answer within 45s" } },
});
const fading = (t0: number): string => [stored(t0, 0, 62), stored(t0, 60, 50), stored(t0, 120, 54), stored(t0, 180, 58), stored(t0, 240, 62)].map((s) => JSON.stringify(s)).join("\n") + "\n";
const DAY1 = Date.parse("2026-11-20T18:00:00Z");
const DAY2 = Date.parse("2026-11-21T18:00:00Z");
const rules = (...lags: number[]): CrossRule[] => lags.map((lagSec) => ({ ...DEFAULT_CROSS_RULE, lagSec }));
const tmp = () => mkdtempSync(join(tmpdir(), "sports-cross-replay-"));
/** What the replay found, without how long the read took or which form the files were in. */
const found = (run: CrossRun) => ({ results: run.results, linesRead: run.linesRead, days: run.files.map((f) => [f.day, f.lines]), notes: run.notes });

test("a stored line is read into the books, the fees, the venue-published start and how each venue's read went; anything else is a bad line", () => {
  const full = stored(T0, 0, 50);
  full.games[0].listings.push(listing("prophetx", 30, 72, { feeGain: 0.02 }), listing("cryptocom", 42, 60, { feeFlatCents: 2 }));
  const parsed = parseSnapshotLine(JSON.stringify(full));
  assert.equal(parsed.kind, "snapshot");
  if (parsed.kind !== "snapshot") return;
  const s = parsed.snapshot;
  assert.equal(s.atMs, T0);
  assert.deepEqual(s.games[GAME].kalshi, [38, 40, 60, 62, 0.07, 100, 100, 100, 100]);
  assert.deepEqual(s.games[GAME].prophetx, [28, 30, 70, 72, 0, 100, 100, 100, 100, 0.02]);
  assert.deepEqual(s.games[GAME].cryptocom, [40, 42, 58, 60, 0, 100, 100, 100, 100, 0, 2]);
  assert.deepEqual(s.starts, { [GAME]: Date.parse("2026-11-21T00:00:00.000Z") });
  assert.deepEqual(s.reads, { kalshi: { ok: true, ms: 900 }, polymarket_us: { ok: true, ms: 1_600 }, novig: { ok: false, ms: 45_000 } });
  // the line prices as the hand-made cells do: ProphetX away and Crypto.com home is the 66 cents worked above
  assert.equal(priceCross(s.games[GAME].prophetx as HistoryCell, s.games[GAME].cryptocom as HistoryCell, 10)?.netMc, 66_000);
  // a start that is only a date is not a start
  const dated = parseSnapshotLine(JSON.stringify(stored(T0, 0, 50, { startSource: "date_only" })));
  assert.deepEqual(dated.kind === "snapshot" ? dated.snapshot.starts : null, {});

  for (const line of ["", "not json", "{}", '{"at":"2026-11-20T18:00:00Z"}', '{"at":"never","games":[]}', '{"at":"2026-11-20T18:00:00Z","games":[{"key":"x"}]}', "null", "[]"]) {
    assert.deepEqual(parseSnapshotLine(line), { kind: "bad" }, line);
  }
});

test("the loader reads plain and gzipped days and gives the same replay; files of other families are left alone", async () => {
  const plainDir = tmp();
  writeFileSync(join(plainDir, "snapshots-2026-11-20.jsonl"), fading(DAY1));
  writeFileSync(join(plainDir, "snapshots-2026-11-21.jsonl"), fading(DAY2));
  writeFileSync(join(plainDir, "holder-count.json"), "{}\n");
  writeFileSync(join(plainDir, "gaps-2026-11-20.jsonl"), '{"at":1}\n');
  const plain = await crossReplayDays({ dir: plainDir, rules: rules(0, 60, 120) });

  const gzDir = tmp();
  writeFileSync(join(gzDir, "snapshots-2026-11-20.jsonl"), fading(DAY1));
  writeFileSync(join(gzDir, "snapshots-2026-11-21.jsonl"), fading(DAY2));
  for (const name of ["snapshots-2026-11-20.jsonl", "snapshots-2026-11-21.jsonl"]) assert.equal((await compressDayFile(join(gzDir, name))).ok, true);
  assert.deepEqual(readdirSync(gzDir).sort(), ["snapshots-2026-11-20.jsonl.gz", "snapshots-2026-11-21.jsonl.gz"]);
  const gz = await crossReplayDays({ dir: gzDir, rules: rules(0, 60, 120) });

  assert.deepEqual(found(gz), found(plain));
  assert.deepEqual(plain.files.map((f) => f.file), ["snapshots-2026-11-20.jsonl", "snapshots-2026-11-21.jsonl"]);
  // two days of the same five snapshots: lag 0 captures 59 on each, lag 60 captures 19 on each, lag 120 is gone at -21 on each
  assert.deepEqual(plain.results.map((r) => [r.rule.lagSec, r.total.signals, r.total.captured, r.total.capturedMc, r.total.capturedAtBookMc, r.total.sentAnywayMc]), [
    [0, 2, 2, 118_000, 1_188_000, 118_000],
    [60, 2, 2, 38_000, 392_000, 38_000],
    [120, 2, 0, 0, 0, -42_000],
  ]);
  assert.equal(plain.linesRead, 10);
  assert.equal(plain.results[0].daysCovered, 2);
  assert.deepEqual(plain.results[0].days.map((d) => [d.day, d.snapshotsRead, d.signals, d.capturedMc]), [["2026-11-20", 5, 1, 59_000], ["2026-11-21", 5, 1, 59_000]]);

  // a range: the first day only
  const one = await crossReplayDays({ dir: plainDir, toDay: "2026-11-20", rules: rules(0) });
  assert.deepEqual([one.fromDay, one.toDay, one.linesRead, one.results[0].total.signals], ["2026-11-20", "2026-11-20", 5, 1]);
  // a range with nothing in it says so and counts nothing
  const none = await crossReplayDays({ dir: plainDir, fromDay: "2026-12-01", rules: rules(0) });
  assert.match(none.notes.join(" "), /No snapshot files .* for 2026-12-01 onward/);
  assert.equal(none.results[0].total.signals, 0);
});

test("the loader refuses in words, tells how far it is, and hands the event loop back while it runs", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "snapshots-2026-11-20.jsonl"), fading(DAY1) + fading(DAY1 + 600_000));
  const refused = async (opts: Partial<Parameters<typeof crossReplayDays>[0]>, why: RegExp) => {
    await assert.rejects(crossReplayDays({ dir, rules: rules(0), ...opts }), (err: unknown) => err instanceof ReplayRefused && why.test((err as Error).message));
  };
  await refused({ fromDay: "20 Nov" }, /is not a day/);
  await refused({ fromDay: "2026-11-21", toDay: "2026-11-20" }, /is after the last day/);
  await refused({ rules: [] }, /No rule/);
  await refused({ rules: [{ ...DEFAULT_CROSS_RULE, sizeContracts: 0 }] }, /size traded/);
  await refused({ maxLines: 9 }, /more than 9 stored snapshots/);
  let now = 0;
  await refused({ maxMs: 1_000, yieldEveryLines: 2, clock: () => (now += 600) }, /longer than 1 seconds/);

  const seen: number[] = [];
  let ticks = 0;
  let done = false;
  const tick = () => {
    ticks += 1;
    if (!done) setImmediate(tick);
  };
  setImmediate(tick);
  const run = await crossReplayDays({ dir, rules: rules(0), yieldEveryLines: 2, progress: (at) => seen.push(at.linesRead) });
  done = true;
  assert.equal(run.linesRead, 10);
  assert.deepEqual(seen, [2, 4, 6, 8, 10]);
  // 10 lines, a hand-back every 2: the loop turned at least 5 times while the replay ran
  assert.ok(ticks >= 5, `the loop turned ${ticks} times`);
});

test("a request is read into one rule per lag; a value that cannot be read or is over a cap is refused, not replaced", () => {
  const caps = { maxLags: 4, maxLagSec: 3600, maxDays: 7 };
  const from = (q: Record<string, string>) => crossRequestFrom((name) => q[name], caps);
  assert.deepEqual(from({}), { rules: [DEFAULT_CROSS_RULE], days: null });
  const asked = from({ edge: "0.5", size: "20", trade: "5", lag: "0, 60,300", span: "10", phase: "live", tolerance: "20", days: "3" });
  assert.equal(asked.days, 3);
  assert.deepEqual(asked.rules.map((r) => r.lagSec), [0, 60, 300]);
  assert.deepEqual(asked.rules[0], { minEdgeCents: 0.5, minSizeContracts: 20, sizeContracts: 5, lagSec: 0, maxReadSpanSec: 10, phases: ["live"], gapToleranceSec: 20 });
  // the size traded follows the minimum size unless it is given
  assert.equal(from({ size: "25" }).rules[0].sizeContracts, 25);
  assert.deepEqual(from({ phase: "pregame,inplay" }).rules[0].phases, ["before", "live"]);
  const refused = (q: Record<string, string>, why: RegExp) => assert.throws(() => from(q), (err: unknown) => err instanceof ReplayRefused && why.test((err as Error).message));
  refused({ edge: "one" }, /not a number/);
  refused({ size: "1.5" }, /not a whole number/);
  refused({ lag: "0,x" }, /not a number of seconds/);
  refused({ lag: "0,1,2,3,4" }, /at most 4/);
  refused({ lag: "60,60" }, /given twice/);
  refused({ lag: "3601" }, /over the limit of 3600/);
  refused({ phase: "halftime" }, /not a phase/);
  refused({ phase: "live,live" }, /twice/);
  refused({ days: "0" }, /1 or more/);
  refused({ days: "8" }, /at most 7/);
  refused({ span: "0" }, /apart/);
});

test("the table: exact cents, every lag on one line, lag 0 marked as the upper bound, the venues, the days, the assumptions, plain words", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "snapshots-2026-11-20.jsonl"), fading(DAY1));
  const run = await crossReplayDays({ dir, rules: rules(0, 60, 120), keepTrades: 5 });
  const text = crossReplayText(run, { dir, trades: true });
  assert.match(text, /^Sports crossings replay\. Paper only: no order was sent\./);
  assert.match(text, /Snapshots replayed: 5, 2 of them with a cross that meets the rule\./);
  assert.match(text, /^0 s \*\s+1\s+1\s+0\s+\(0\/0\)\s+0\s+59\.000\s+594\.000\s+5\.900\s+59\.000\s+100\.0%$/m);
  assert.match(text, /^60 s\s+1\s+1\s+0\s+\(0\/0\)\s+0\s+19\.000\s+196\.000\s+1\.900\s+19\.000\s+100\.0%$/m);
  assert.match(text, /^120 s\s+1\s+0\s+1\s+\(1\/0\)\s+0\s+0\.000\s+0\.000\s+none\s+-21\.000\s+0\.0%$/m);
  assert.match(text, /\* lag 0 fills at the signal snapshot itself: an upper bound nobody achieves\./);
  assert.match(text, /Kalshi and Polymarket US/);
  assert.match(text, /At book size: 100 contracts over 1 trades, 9406\.000 c paid for them until the games settle; the largest single trade is 594\.000 c of the 594\.000 c\./);
  assert.match(text, /^2026-11-20\s+5\s+0\s+1\s+1\s+0\s+0\s+59\.000\s+594\.000\s+59\.000$/m);
  assert.match(text, /NBA BOS @ WAS/);
  for (const a of CROSS_ASSUMPTIONS) assert.ok(text.includes(a));
  assert.doesNotMatch(text, /\u2014|guarantee|risk-free|protect/i);
  for (const a of CROSS_ASSUMPTIONS) assert.doesNotMatch(a, /\u2014|guarantee|risk-free|protect/i);
});

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(API_DIR, "scripts/sportsCrossReplay.ts");
const cli = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], { encoding: "utf8", cwd: API_DIR, env: { ...process.env, SPORTS_VENUES_DATA_DIR: "", BTC_CURVE_DATA_DIR: "" } });

test("the command line: the table, the JSON, the curve data dir with sports/ inside it, and a refusal with exit code 2", () => {
  const curveDir = tmp();
  const dir = join(curveDir, "sports");
  mkdirSync(dir);
  writeFileSync(join(dir, "snapshots-2026-11-20.jsonl"), fading(DAY1));
  // the curve data dir holds snapshot files of its own, of another shape: they are not the ones read
  writeFileSync(join(curveDir, "snapshots-2026-11-20.jsonl"), '{"at":"2026-11-20T18:00:00Z","spotUsd":90000,"ladders":[]}\n');

  const table = cli(["--dir", dir, "--lag", "0,60,120"]);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /^0 s \*\s+1\s+1\s+0\s+\(0\/0\)\s+0\s+59\.000/m);
  assert.match(table.stdout, /^120 s\s+1\s+0\s+1/m);

  const json = cli(["--dir", curveDir, "--lag=0,60", "--trades", "3", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  const body = JSON.parse(json.stdout) as { ok: boolean; dir: string; results: Array<{ total: { capturedMc: number }; trades: unknown[] }> };
  assert.equal(body.ok, true);
  assert.equal(body.dir, dir);
  assert.deepEqual(body.results.map((r) => [r.total.capturedMc, r.trades.length]), [[59_000, 1], [19_000, 1]]);

  // the collector's interval is a flag: at 30 seconds the window after a lag of 60 ends at t = 60 + 60 + 30 + 30 = 180, so t = 120 still fills
  assert.match(cli(["--dir", dir, "--lag", "60", "--interval", "30"]).stdout, /^60 s\s+1\s+1/m);

  for (const [args, why] of [
    [["--dir", dir, "--lag", "soon"], /Refused: A lag/],
    [["--dir", dir, "--what", "1"], /Refused: "--what" is not a flag/],
    [["--dir", dir, "--days", "2", "--from", "2026-11-20"], /Refused: Give --days or --from/],
    [["--dir", dir, "--interval", "0"], /Refused: --interval/],
    [["--dir", join(curveDir, "nowhere")], /Refused: .*does not exist/],
  ] as Array<[string[], RegExp]>) {
    const r = cli(args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, why);
    assert.equal(r.stdout, "");
  }
});

test("the collector's crossings route: a small request is answered from the day files, and anything over a cap, unreadable, unknown or a second request while one runs is refused in plain words", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "snapshots-2026-11-20.jsonl"), fading(DAY1));
  writeFileSync(join(dir, "snapshots-2026-11-21.jsonl"), fading(DAY2));
  const collector = new SportsCollector({ dataDir: dir, log: () => undefined, readGames: async () => [] });
  const now = Date.parse("2026-11-21T20:00:00Z");
  const ask = (q: string) => collector.crossings(new URLSearchParams(q), now);

  const day = await ask("lag=0,60,120");
  assert.equal(day.status, 200);
  const body = day.body as unknown as CrossRun & { ok: boolean; label: string; days: number; caps: typeof CROSSINGS_CAPS };
  assert.equal(body.ok, true);
  assert.match(body.label, /paper only/);
  // with no days named, today (UTC) only
  assert.deepEqual([body.days, body.fromDay, body.toDay, body.linesRead], [1, "2026-11-21", "2026-11-21", 5]);
  assert.deepEqual(body.results.map((r) => [r.rule.lagSec, r.total.capturedMc, r.total.sentAnywayMc]), [[0, 59_000, 59_000], [60, 19_000, 19_000], [120, 0, -21_000]]);
  assert.equal(body.results[0].intervalSec, 60);
  assert.deepEqual(body.caps, CROSSINGS_CAPS);
  const two = await ask("days=2&lag=0&k=whatever");
  assert.deepEqual([(two.body as unknown as CrossRun).linesRead, (two.body as unknown as CrossRun).results[0].total.signals], [10, 2]);
  // nothing was written beside the day files, and the collector's own state is as it was
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("snapshots-")).sort(), ["snapshots-2026-11-20.jsonl", "snapshots-2026-11-21.jsonl"]);
  assert.equal(collector.reportData(), null);

  const refused = async (q: string, status: number, why: RegExp) => {
    const r = await ask(q);
    assert.equal(r.status, status, q);
    assert.equal(r.body.refused, true, q);
    assert.match(String(r.body.error), why, q);
  };
  await refused("days=8", 400, /at most 7/);
  await refused("lag=0,1,2,3,4", 400, /at most 4/);
  await refused("edge=wide", 400, /not a number/);
  await refused("game=BOS", 400, /does not know "game"/);
  const first = ask("days=2");
  await refused("days=1", 429, /already running/);
  assert.equal((await first).status, 200);
  assert.equal((await ask("days=1")).status, 200, "the next request after one ends is taken");
});
