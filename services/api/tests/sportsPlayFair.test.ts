/**
 * The sportsbooks beside the venues (playRef.ts) and the fair price tested (playFair.ts): the
 * margin taken out three ways, a book's prices set out with what is not known left out, each
 * book timed in a jump by its own move, a spell off the board, the test of each way of making a
 * fair price against what a venue's price did next, the same as a trade, and the live engine
 * taking a way by name. Every figure asserted is worked by hand in the comment above it.
 *
 * No test here reaches a venue or the feed: each game is written by hand.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { FAIR_RULES, fairFrom, fairOf, fairView, fairWayFrom, fairWeightsFrom, playWhole, summariseFair, type FairInput } from "../src/sportsVenues/playFair";
import { booksSection, fairSection } from "../src/sportsVenues/playFairHtml";
import { liveSendsFrom } from "../src/sportsVenues/playKeeper";
import { PlayLive, type LiveEvent, type LiveSignal } from "../src/sportsVenues/playLive";
import { parsePlay, type PlayHead } from "../src/sportsVenues/playRecord";
import { REF_BACK_WAIT_MS, REF_GAP_LEAST_MS, REF_GAP_UNKNOWN_MS, REF_OFF_LATE_MS, REF_RULES, bookLines, noVig, refOf, refView, refWordMs, summariseRef } from "../src/sportsVenues/playRef";
import { PLAY_PULLED, PLAY_RULES, analysePlay, playBooks, playStood } from "../src/sportsVenues/playReplay";
import type { Venue } from "../src/sportsVenues/types";

const T0 = Date.parse("2026-12-12T01:00:00Z");
const KEY = "nba:DEN:GSW:2026-12-11";
const S = 1000;
const at = (sec: number): number => T0 + sec * S;
const HEAD: PlayHead = {
  key: KEY,
  league: "nba",
  awayCode: "DEN",
  homeCode: "GSW",
  awayName: "Denver Nuggets",
  homeName: "Golden State Warriors",
  startMs: T0,
  // no fee anywhere, to keep the sums short: the fee's part in a signal is in the replay's own tests
  venues: { kalshi: { id: "k", fee: { theta: 0 } }, novig: { id: "n", fee: { theta: 0 } }, prophetx: { id: "x", fee: { theta: 0 } }, polymarket_us: { id: "p", fee: { theta: 0 } } },
};
// half the margin off each price: a book at 57 and 45 is a club at 56, by hand
const ADDITIVE = { ...REF_RULES, how: "additive" as const };

/**
 * One game, the away club's price in cents, 500 contracts at every price. Kalshi by stream,
 * Novig and ProphetX by poll every second, Polymarket US every 30 seconds (in no timed figure).
 * The game is under way from the first second and Denver wins it. Seconds from the start:
 *
 *     0.0  every venue 49 / 51. Pinnacle 51 and 51 (a 2 cent margin: the club is 50).
 *          DraftKings 52 and 52 by the stream. FanDuel 52 and 52, found by a read of the prices.
 *    57.0  Pinnacle takes the game off its board
 *    58.0  Pinnacle is back at 57 and 45: the club is 56
 *    60.0  Kalshi   55 / 57
 *    60.6  ProphetX 55 / 57
 *    62.5  Novig    55 / 57
 *    66.0  DraftKings 58 and 46: the club is 56
 *    75.0  FanDuel 58 and 46, found by a read of the prices: when it moved is not known
 *   185.0  the scoreboard says FINAL, Denver ahead
 *   190.0  Kalshi's size changes (so the record runs past every mark)
 */
function game(more: unknown[] = []): string {
  const QTY = 50_000;
  const lines: unknown[] = [{ k: "g", v: 1, ...HEAD }];
  const both = (v: string, sec: number, bid: number, ask: number, qty = QTY): void => {
    lines.push(["q", v, "a", at(sec), 0, bid * 100, qty, ask * 100, qty]);
    lines.push(["q", v, "h", at(sec), 0, (100 - ask) * 100, qty, (100 - bid) * 100, qty]);
  };
  const book = (name: string, sec: number, away: number, home: number, read = false): void => {
    lines.push(["r", name, "a", at(sec), at(sec) - 80, away * 100, ...(read ? [1] : [])]);
    lines.push(["r", name, "h", at(sec), at(sec) - 80, home * 100, ...(read ? [1] : [])]);
  };
  for (const v of ["k", "n", "x", "p"]) both(v, 0, 49, 51);
  both("k", 60, 55, 57);
  both("x", 60.6, 55, 57);
  both("n", 62.5, 55, 57);
  both("k", 190, 55, 57, 40_000);
  for (let sec = 10; sec <= 200; sec += 10) {
    lines.push(["k", "k", at(sec), 10, 1000, 0, "s"]);
    lines.push(["k", "n", at(sec), 10, 1000, 40, "p"]);
    lines.push(["k", "x", at(sec), 10, 1000, 35, "p"]);
    lines.push(["rk", at(sec), 4, 5000]);
  }
  for (let sec = 30; sec <= 200; sec += 30) lines.push(["k", "p", at(sec), 1, 30_000, 30, "p"]);
  lines.push({ k: "r", ms: at(0), fixture: "fx-1", away: "Denver Nuggets", home: "Golden State Warriors", startMs: T0 });
  book("pinnacle", 0, 51, 51);
  book("draftkings", 0, 52, 52);
  book("fanduel", 0, 52, 52, true);
  book("pinnacle", 57, 0, 0);
  book("pinnacle", 58, 57, 45);
  book("draftkings", 66, 58, 46);
  book("fanduel", 75, 58, 46, true);
  lines.push(["s", at(0), 0, 0, 1, "12:00", "IN_PROGRESS", "", ""]);
  lines.push(["s", at(185), 101, 99, 4, "0:00", "FINAL", "", ""]);
  lines.push(...more);
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

test("a book's margin is taken out three ways: each divided by their sum, half the margin off each, and both raised to the power that makes them add to a dollar", () => {
  // 55 and 50 add to 105. Divided by the sum: 55 / 105 = 52.381. Half the 5 off each: 52.5
  assert.equal(Math.round(noVig(5500, 5000, "proportional")! * 100) / 100, 5238.1);
  assert.equal(noVig(5500, 5000, "additive"), 5250);
  // the power way: whatever the power, the two clubs add to a dollar
  assert.ok(Math.abs(noVig(5500, 5000, "power")! + noVig(5000, 5500, "power")! - 10_000) < 1e-6);
  // a longshot at 10 with the favourite at 94: by their sum 9.62, half the 4 off 8.00, and the power way takes the
  // most off it (10^k + 94^k = 1 at k near 1.16: 6.9), as a book puts the most of its margin on it
  const [prop, add, pow] = (["proportional", "additive", "power"] as const).map((how) => noVig(1000, 9400, how)!);
  assert.deepEqual([Math.round(prop), add], [962, 800]);
  assert.ok(pow > 680 && pow < 700 && pow < add && add < prop);
  // a deep longshot: half the margin off would leave less than nothing, and is held at the least a price can be
  assert.equal(noVig(100, 9990, "additive"), 55);
  assert.equal(noVig(30, 9990, "additive"), 20);
  assert.equal(noVig(5, 9999, "additive"), 3);
  assert.equal(noVig(1, 9999 + 0.5, "additive"), 1);
  assert.ok(noVig(5, 9999, "power")! > 0);
  // not a price: off the board, not known, or a sure thing
  assert.deepEqual([noVig(0, 5000), noVig(5000, -1), noVig(10_000, 200)], [null, null, null]);
  // with no margin every way gives the price back
  for (const how of ["proportional", "additive", "power"] as const) assert.ok(Math.abs(noVig(6000, 4000, how)! - 6000) < 1e-6);
});

test("a game's books set out: a price while both clubs are on the board, nothing while a club is off it, after a hole, or once the stream has gone quiet", () => {
  const g = parsePlay(game([["rh", at(120), "the stream closed"], ["r", "pinnacle", "a", at(130), at(130) - 80, 5700], ["r", "pinnacle", "h", at(131), at(131) - 80, 4500]]));
  const set = bookLines(g, ADDITIVE);
  assert.deepEqual([set.books, set.sharp], [["draftkings", "fanduel", "pinnacle"], "pinnacle"]);
  const pin = (sec: number): number | null => set.fairAt("pinnacle", "away", at(sec));
  // 50 until it comes off the board at 57, nothing for that second, 56 from 58
  assert.deepEqual([pin(-1), pin(0), pin(56.9), pin(57), pin(57.9), pin(58), pin(119.9)], [null, 5000, 5000, null, null, 5600, 5600]);
  // the home club is the rest of the dollar
  assert.equal(set.fairAt("pinnacle", "home", at(58)), 4400);
  // a hole at 120: not known until both clubs are given again (the away club at 130, the home club at 131)
  assert.deepEqual([pin(120), pin(130), pin(131)], [null, null, 5600]);
  // the hole is every book's: DraftKings is not given again, and is not known from there on
  assert.deepEqual([set.fairAt("draftkings", "away", at(119)), set.fairAt("draftkings", "away", at(150))], [5600, null]);
  // the stream was last heard at 200: its prices stand for the ten seconds a line covers and the twenty it may be quiet
  assert.deepEqual([pin(229.9), pin(230)], [5600, null]);
  // a price found by a read moves the book's price, and is marked as no measure of when
  const fd = set.lines.get("fanduel")!;
  assert.deepEqual([fd.heard.slice(0, 2), fd.stream, fd.read, fd.gapKnown, fd.gapMs], [[false, false], 0, 4, false, REF_GAP_UNKNOWN_MS]);
  // no book at all: nothing to say, and the game's replay is the same without them
  const none = parsePlay(game().split("\n").filter((l) => !l.startsWith('["r') && !l.startsWith('{"k":"r"')).join("\n"));
  assert.equal(refOf(none, playBooks(none), analysePlay(none), PLAY_RULES), null);
  assert.deepEqual(analysePlay(none), analysePlay(parsePlay(game())));
});

test("how finely the feed reads a book is the least spacing but one between its stamps, however seldom its price changes, and without enough of them it is not measured", () => {
  // Pinnacle stamped every second for 30 seconds, each club a few ms apart (one reading); then every 4 seconds
  const more: unknown[] = [];
  for (let i = 0; i < 30; i += 1) {
    more.push(["r", "pinnacle", "a", at(100 + i), at(100 + i) - 80, 5700 + (i % 2) * 10]);
    more.push(["r", "pinnacle", "h", at(100 + i) + 3, at(100 + i) - 77, 4500 - (i % 2) * 10]);
  }
  for (let i = 0; i < 5; i += 1) more.push(["r", "pinnacle", "a", at(140 + 4 * i), at(140 + 4 * i) - 80, 5750 + i]);
  const set = bookLines(parsePlay(game(more)), ADDITIVE);
  const pin = set.lines.get("pinnacle")!;
  // the two clubs of one reading, 3 ms apart, are one stamp; the least spacing is the second between readings
  assert.deepEqual([pin.gapKnown, pin.gapMs], [true, 1000]);
  assert.deepEqual([set.lines.get("draftkings")!.gapKnown, set.lines.get("draftkings")!.gapMs], [false, REF_GAP_UNKNOWN_MS]);

  // a price that changes seldom beside how often the feed looks (as in hockey, scaled down to fit this game):
  // twenty-three stamps four seconds apart, and three times a second stamp 1.2, 1.5 and 1.7 s after one. The feed read
  // the book twice inside each of those, so it reads it at least that often. The least spacing is the second between
  // the game's own two stamps at 57 and 58; the least but one, safe against one odd pair, is 1.2 s. The tenth in a
  // hundred of the spacings, as it was measured, is over 1.5 s here and in a real game the time between changes:
  // how seldom the price changes, not how often the feed looks
  const stamps = (list: number[]): unknown[] => list.map((sec, i) => ["r", "pinnacle", "a", at(sec), at(sec) - 80, 5700 + (i % 2) * 10]);
  const every = (n: number, step: number): number[] => Array.from({ length: n }, (_, i) => 100 + step * i);
  const seldom = bookLines(parsePlay(game(stamps([...every(23, 4), 109.2, 129.5, 149.7].sort((a, b) => a - b)))), ADDITIVE).lines.get("pinnacle")!;
  assert.deepEqual([seldom.gapKnown, seldom.gapMs], [true, 1200]);
  // stamps 0.3 s apart (Pinnacle in basketball) show the feed looking that often, not seeing that fast: how long it
  // takes to see a change is in no stamp, and the figure is never taken as under a second
  const fast = bookLines(parsePlay(game(stamps(every(60, 0.3)))), ADDITIVE).lines.get("pinnacle")!;
  assert.deepEqual([REF_GAP_LEAST_MS, fast.gapKnown, fast.gapMs], [1000, true, 1000]);
});

test("each book is timed in a jump by the first thing it said of the move: Pinnacle off its board three seconds ahead of Kalshi and back with its price two ahead, DraftKings too close to call, FanDuel with no time", () => {
  const g = parsePlay(game());
  const parts = playWhole(g, PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  const ref = parts.ref!;
  // the one jump of the game: 50 to 56, Kalshi at 60.0, ProphetX at 60.6, Novig at 62.5
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.fromCents, j.toCents, j.order.map((o) => o.venue)]), [[at(60), 50, 56, ["kalshi", "prophetx", "novig"]]]);
  assert.deepEqual(ref.jumps[0].seen, ["draftkings", "fanduel", "pinnacle"]);
  // Pinnacle: off its board at 57, back past halfway of its own move (50 to 56) at 58. DraftKings at 66. FanDuel made
  // the move, but its new price was found by a read: no time
  assert.deepEqual(ref.jumps[0].made, [
    { book: "draftkings", ms: at(66), offMs: null, gapMs: REF_GAP_UNKNOWN_MS },
    { book: "fanduel", ms: null, offMs: null, gapMs: REF_GAP_UNKNOWN_MS },
    { book: "pinnacle", ms: at(58), offMs: at(57), gapMs: REF_GAP_UNKNOWN_MS, spell: true },
  ]);
  // a book's first word of a move: when it came off its board for it, else when its price was past halfway
  assert.deepEqual(ref.jumps[0].made.map(refWordMs), [at(66), null, at(57)]);
  const sum = summariseRef([parts], ADDITIVE);
  assert.deepEqual([sum.games, sum.of, sum.how, sum.books.map((b) => b.book)], [1, 1, "additive", ["pinnacle", "draftkings", "fanduel"]]);
  const [pin, dk, fd] = sum.books;
  // Pinnacle was ahead of every venue, and by more than the first venue's read gap (Kalshi is a stream: none)
  // it came off its board for the move, 3 s before the first venue moved: its own spell, not one it was in already.
  // That is its first word, and what it is timed by; it was then off its board for a second
  assert.deepEqual(pin.jumps, { seen: 1, made: 1, timed: 1, first: 1, firstClear: 1, offFirst: 1, offTimed: 1, offAlready: 0, owed: 0, behindFirstMs: -3000, offAheadMs: 3000, offBehindFirstMs: -3000, offForMs: 1000 });
  // Kalshi moved 3 s after Pinnacle came off its board: more than Kalshi's read gap, so the book led
  assert.deepEqual(pin.pairs, [{ venue: "kalshi", both: 1, bookFirst: 1, venueFirst: 0, tooClose: 0, venueBehindMs: 3000 }]);
  // DraftKings 6 s after Kalshi. The feed's reading of it was not measured (taken as 10 s), so 6 s proves nothing
  assert.deepEqual(dk.jumps, { seen: 1, made: 1, timed: 1, first: 0, firstClear: 0, offFirst: 0, offTimed: 0, offAlready: 0, owed: 0, behindFirstMs: 6000, offAheadMs: null, offBehindFirstMs: null, offForMs: null });
  assert.deepEqual(dk.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 0, tooClose: 1, venueBehindMs: -6000 }]);
  assert.deepEqual([fd.jumps.seen, fd.jumps.made, fd.jumps.timed, fd.pairs], [1, 1, 0, []]);
  // each book's row. Pinnacle: on its board all but one of 190 seconds; its margin 2 cents at both prices; set beside
  // the venues' middle at its two prices, 50 against 50 and 56 against 50: the middle one +3
  assert.deepEqual([pin.games, pin.prices, pin.stream, pin.gapMs, pin.onBoardShare, pin.marginCents, pin.vsVenuesCents, pin.vsVenuesAbsCents], [1, 6, 6, null, 0.995, 2, 3, 3]);
  assert.deepEqual([dk.marginCents, fd.stream, fd.prices], [4, 0, 4]);
  // the three ways stand furthest apart at Pinnacle's 57 and 45: half the margin off is 56.00, by the sum 55.88
  assert.ok(pin.waysApartCents! > 0.1 && pin.waysApartCents! < 0.2);

  // the spell off the board: in play, a second long, back 6 cents from where it left. Kalshi had not moved in the ten
  // seconds before it (50 at 47 and at 57) and moved 6 cents in the ten after (56 at 67)
  assert.deepEqual(ref.offs, [{ book: "pinnacle", ms: at(57), lifeMs: 1000, inPlay: true, moved: 600, venues: [{ venue: "kalshi", before: 0, after: 600 }] }]);
  // what Kalshi does in any ten seconds: nineteen windows from 0 to 190, and it moved in the one from 50 to 60
  assert.deepEqual(ref.usual, [{ venue: "kalshi", windows: 19, moved: 1 }]);
  assert.deepEqual(pin.off, { count: 1, lifeMs: 1000, cameBack: 1, cameBackMoved: 1, venues: [{ venue: "kalshi", known: 1, movedBefore: 0, movedAfter: 1, usualShare: 0.053 }] });

  // for a reader
  const view = refView(parts) as { sharpBook: string; jumps: Array<{ books: Array<Record<string, unknown>>; pricedButDidNotMove: string[] }>; offTheBoard: Array<Record<string, unknown>> };
  assert.equal(view.sharpBook, "pinnacle");
  assert.deepEqual(view.jumps[0].books.find((x) => x.book === "pinnacle"), { book: "pinnacle", firstWordAfterFirstVenueMs: -3000, pricedAfterFirstVenueMs: -2000, offTheBoardBeforeFirstVenueMs: 3000, feedReadsItEveryMs: REF_GAP_UNKNOWN_MS });
  assert.deepEqual([view.jumps[0].pricedButDidNotMove, view.offTheBoard[0].cameBackMovedCents], [[], 6]);
  assert.equal(refView({ jumps: [], ref: null }), null);
  // a book that sat still through the jump was priced across it and did not make it
  const still = playWhole(parsePlay(game().split("\n").filter((l) => !l.includes(`"draftkings","a",${at(66)}`) && !l.includes(`"draftkings","h",${at(66)}`)).join("\n")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual([still.ref!.jumps[0].seen.includes("draftkings"), still.ref!.jumps[0].made.some((m) => m.book === "draftkings")], [true, false]);
});

test("a fair price is made of the other venues' middles by the way named, and a setting that does not read is refused", () => {
  const from: FairInput[] = [
    { venue: "kalshi", mid: 5000, spread: 100, ageMs: 0 },
    { venue: "novig", mid: 5600, spread: 600, ageMs: 10_000 },
    { venue: "prophetx", mid: 5200, spread: 200, ageMs: 5_000 },
  ];
  const to = (x: number | null): number => Math.round((x as number) * 100) / 100;
  assert.equal(fairFrom("median", from, 2), 5200);
  // (5000 + 5600 + 5200) / 3
  assert.equal(to(fairFrom("mean", from, 2)), 5266.67);
  // by one over the width: 1/100, 1/600, 1/200. (50 + 9.3333 + 26) / 0.0166667 = 5120
  assert.equal(to(fairFrom("tight", from, 2)), 5120);
  // halved for every 5 s older than the latest: 1, 1/4, 1/2. (5000 + 1400 + 2600) / 1.75 = 5142.86
  assert.equal(to(fairFrom("fresh", from, 2)), 5142.86);
  // both: 1/100, 1/2400, 1/400. (50 + 2.3333 + 13) / 0.0129167 = 5058.06
  assert.equal(to(fairFrom("keen", from, 2)), 5058.06);
  // by name: Kalshi 3, Novig left out, ProphetX 1 when not named. (15000 + 5200) / 4
  assert.equal(fairFrom("weights", from, 2, { kalshi: 3, novig: 0 }), 5050);
  assert.equal(fairFrom("weights", from, 2), fairFrom("mean", from, 2));
  // too few venues, or nothing weighed
  assert.deepEqual([fairFrom("median", from, 4), fairFrom("tight", [], 0), fairFrom("weights", from, 2, { kalshi: 0, novig: 0, prophetx: 0 })], [null, null, null]);
  // every age is counted from the latest, so three old prices are not three weightless ones
  assert.equal(to(fairFrom("fresh", from.map((x) => ({ ...x, ageMs: x.ageMs + 3_600_000 })), 2)), 5142.86);
  // a locked book is weighed as half a cent wide, not as worth the world
  assert.equal(to(fairFrom("tight", [{ venue: "kalshi", mid: 5000, spread: 0, ageMs: 0 }, { venue: "novig", mid: 6000, spread: 50, ageMs: 0 }], 2)), 5500);

  assert.deepEqual([fairWayFrom(undefined), fairWayFrom(""), fairWayFrom(" Tight "), fairWayFrom("sharpest")], ["median", "median", "tight", null]);
  assert.deepEqual(fairWeightsFrom("kalshi:3, novig:1,prophetx:0"), { kalshi: 3, novig: 1, prophetx: 0 });
  assert.deepEqual([fairWeightsFrom(""), fairWeightsFrom("pinnacle:1"), fairWeightsFrom("kalshi:-1"), fairWeightsFrom("kalshi"), fairWeightsFrom("kalshi:x")], [{}, null, null, null, null]);
});

test("a book's own move is measured from where the venues' is and timed where its price stays: a price that went past halfway and came back, and a price from the play before, are not its move", () => {
  // the game above (the venues 50 to 56, Kalshi first at 60.0, found at 60.6 and so measured from 30.6), and two books
  // more, in the shape of a basketball game of 11 Dec 2026, where a book's price goes three cents and back between
  // readings. Both worth 50 at the start.
  //   BookMaker: 54 at 40 s (a basket), 50 again at 50 s (answered), 56 at 62 s for the move. Halfway of its own move
  //     is 53: it was past at 40 s and came back, and past to stay at 62 s, two seconds after Kalshi. Timed at its
  //     first price past halfway it read as 20 s ahead of every venue
  //   Circa Sports: 56 at 20 s, and there still at the end. That was the play before the venues' measure opens: across
  //     this jump it is priced and did not move. Measured from 45 s before the first venue it read as 40 s ahead
  const book = (name: string, sec: number, away: number, home: number): unknown[] => [
    ["r", name, "a", at(sec), at(sec) - 80, away * 100],
    ["r", name, "h", at(sec), at(sec) - 80, home * 100],
  ];
  const more = [...book("bookmaker", 0, 51, 51), ...book("circa_sports", 0, 51, 51), ...book("circa_sports", 20, 57, 45), ...book("bookmaker", 40, 55, 47), ...book("bookmaker", 50, 51, 51), ...book("bookmaker", 62, 57, 45)];
  const parts = playWhole(parsePlay(game(more)), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.sinceMs, j.fromCents, j.toCents]), [[at(60), at(30.6), 50, 56]]);
  const jump = parts.ref!.jumps[0];
  assert.deepEqual(jump.seen, ["bookmaker", "circa_sports", "draftkings", "fanduel", "pinnacle"]);
  assert.deepEqual(jump.made.map((m) => [m.book, m.ms]), [["bookmaker", at(62)], ["draftkings", at(66)], ["fanduel", null], ["pinnacle", at(58)]]);
  const [bm, circa] = ["bookmaker", "circa_sports"].map((name) => summariseRef([parts], ADDITIVE).books.find((b) => b.book === name)!);
  assert.deepEqual([bm.jumps.seen, bm.jumps.made, bm.jumps.first, bm.jumps.behindFirstMs], [1, 1, 0, 2000]);
  assert.deepEqual([circa.jumps.seen, circa.jumps.made, circa.jumps.timed, circa.jumps.first], [1, 0, 0, 0]);
  const view = refView(parts) as { jumps: Array<{ pricedButDidNotMove: string[] }> };
  assert.deepEqual(view.jumps[0].pricedButDidNotMove, ["circa_sports"]);
});

/**
 * A goal in hockey, in the shape the record held on 11 Dec 2026 (Rangers at Red Wings): a penalty
 * a book came off its board for and came back from two cents on, then the goal, on which the
 * venues moved first and the books came off after them and stayed off for half a minute and more.
 * Seconds from the start, the away club's price, every venue 45 / 47 and every book worth 46 at 0:
 *
 *  1 to 25  Pinnacle stamped every second, its price the same: the feed reads it every second
 *    11.4  DraftKings takes the game off its board, and leaves it off
 *    42.5  Pinnacle off its board (the penalty)
 *    51.5  Novig 47 / 49; ProphetX at 52.5; Kalshi at 68.5: the middle 48, two cents and no jump
 *    51.6  Pinnacle back at 50 and 54: worth 48.    55.0  FanDuel 51 and 55: worth 48
 *    73.4  Kalshi 57 / 59 (the goal); Novig at 73.5; ProphetX at 74.5: the middle 58
 *    77.0  Pinnacle off its board; Circa Sports at 77.3; FanDuel at 79.9
 *    98.2  BookMaker off its board: 24.8 s after Kalshi, and 3.7 s after the jump's window ended
 *   109.6  FanDuel back at 61 and 45: worth 58.   117.8  Pinnacle back at 60 and 44: worth 58
 *   122.6  DraftKings back at 61 and 45.          178.2  BookMaker back at 60 and 44
 *   230.0  Circa Sports back at 60 and 44
 */
function goal(): string {
  const QTY = 50_000;
  const ms = (sec: number): number => T0 + Math.round(sec * S);
  const lines: unknown[] = [{ k: "g", v: 1, ...HEAD }];
  const both = (v: string, sec: number, bid: number, ask: number, qty = QTY): void => {
    lines.push(["q", v, "a", ms(sec), 0, bid * 100, qty, ask * 100, qty]);
    lines.push(["q", v, "h", ms(sec), 0, (100 - ask) * 100, qty, (100 - bid) * 100, qty]);
  };
  const book = (name: string, sec: number, away: number, home: number): void => {
    lines.push(["r", name, "a", ms(sec), ms(sec) - 80, away * 100]);
    lines.push(["r", name, "h", ms(sec), ms(sec) - 80, home * 100]);
  };
  for (const v of ["k", "n", "x"]) both(v, 0, 45, 47);
  both("n", 51.5, 47, 49);
  both("x", 52.5, 47, 49);
  both("k", 68.5, 47, 49);
  both("k", 73.4, 57, 59);
  both("n", 73.5, 57, 59);
  both("x", 74.5, 57, 59);
  both("k", 235, 57, 59, 40_000);
  for (let sec = 10; sec <= 240; sec += 10) {
    lines.push(["k", "k", ms(sec), 10, 1000, 0, "s"]);
    lines.push(["k", "n", ms(sec), 10, 1000, 40, "p"]);
    lines.push(["k", "x", ms(sec), 10, 1000, 35, "p"]);
    lines.push(["rk", ms(sec), 4, 5000]);
  }
  lines.push({ k: "r", ms: ms(0), fixture: "fx-2", away: "Denver Nuggets", home: "Golden State Warriors", startMs: T0 });
  for (const name of ["pinnacle", "circa_sports", "bookmaker"]) book(name, 0, 48, 56);
  for (const name of ["draftkings", "fanduel"]) book(name, 0, 49, 57);
  for (let sec = 1; sec <= 25; sec += 1) book("pinnacle", sec, 48, 56);
  book("draftkings", 11.4, 0, 0);
  book("pinnacle", 42.5, 0, 0);
  book("pinnacle", 51.6, 50, 54);
  book("fanduel", 55, 51, 55);
  book("pinnacle", 77, 0, 0);
  book("circa_sports", 77.3, 0, 0);
  book("fanduel", 79.9, 0, 0);
  book("bookmaker", 98.2, 0, 0);
  book("fanduel", 109.6, 61, 45);
  book("pinnacle", 117.8, 60, 44);
  book("draftkings", 122.6, 61, 45);
  book("bookmaker", 178.2, 60, 44);
  book("circa_sports", 230, 60, 44);
  lines.push(["s", ms(0), 0, 0, 1, "20:00", "IN_PROGRESS", "", ""]);
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

test("a goal the books come off their boards for: each is waited for and timed by the moment it came off, a slow book that comes off after the window is waited for too, a spell for something else is not the move's, and how long each stayed off is given apart", () => {
  const parts = playWhole(parsePlay(goal()), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  const ref = parts.ref!;
  // the one jump: 46 to 58, Kalshi first at 73.4. The penalty's two cents were no jump
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.fromCents, j.toCents, j.order.map((o) => o.venue)]), [[at(73.4), 46, 58, ["kalshi", "novig", "prophetx"]]]);
  // the window ends 20 s after the last venue, at 94.5, with three books off their boards and BookMaker to come
  // off 3.7 s later (it is looked for that long after: REF_OFF_LATE_MS). Each is waited for until 214.5
  // (REF_BACK_WAIT_MS). Circa Sports is back at 230 and is not counted as priced across the jump
  assert.deepEqual([REF_OFF_LATE_MS, REF_BACK_WAIT_MS], [15_000, 120_000]);
  assert.deepEqual(ref.jumps[0].seen, ["bookmaker", "draftkings", "fanduel", "pinnacle"]);
  assert.deepEqual(ref.jumps[0].made, [
    // BookMaker stood at its old price when the window ended. Read there it made no move (as it was before the mend)
    { book: "bookmaker", ms: at(178.2), offMs: at(98.2), gapMs: REF_GAP_UNKNOWN_MS, spell: true },
    // DraftKings was off its board from 11.4, a minute before the goal, for something else
    { book: "draftkings", ms: at(122.6), offMs: at(11.4), gapMs: REF_GAP_UNKNOWN_MS, spell: true, already: true },
    { book: "fanduel", ms: at(109.6), offMs: at(79.9), gapMs: REF_GAP_UNKNOWN_MS, spell: true },
    // Pinnacle went from 46 to 58, past halfway (52) only when it came back at 117.8. The spell it came back from
    // began at 77.0; the one at 42.5 ended at 48, short of the move, and is the penalty's. Stepping back from the
    // window's end to that 48, as was done, timed the book on the penalty: "ahead" by 21.8 s
    { book: "pinnacle", ms: at(117.8), offMs: at(77), gapMs: 1000, spell: true },
  ]);
  // each book's first word of the goal: the moment it came off its board. DraftKings, off already, has none
  assert.deepEqual(ref.jumps[0].made.map(refWordMs), [at(98.2), null, at(79.9), at(77)]);
  const sum = summariseRef([parts], ADDITIVE);
  assert.deepEqual(sum.books.map((b) => b.book), ["pinnacle", "circa_sports", "bookmaker", "draftkings", "fanduel"]);
  const [pin, circa, bm, dk, fd] = sum.books;
  // Pinnacle: off its board 3.6 s after Kalshi moved, and off for 40.8 s. Ahead of nothing
  assert.deepEqual(pin.jumps, { seen: 1, made: 1, timed: 1, first: 0, firstClear: 0, offFirst: 0, offTimed: 1, offAlready: 0, owed: 0, behindFirstMs: 3600, offAheadMs: null, offBehindFirstMs: 3600, offForMs: 40_800 });
  // 3.6 s is more than the feed's reading of Pinnacle (a second) could explain: the venue led. Timed by the price it
  // came back with, this read as Kalshi leading by 44.4 s, which is the length of the spell and not a lead
  assert.deepEqual(pin.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 1, tooClose: 0, venueBehindMs: -3600 }]);
  assert.deepEqual([circa.jumps.seen, circa.jumps.made], [0, 0]);
  // BookMaker: 24.8 s after Kalshi, more than the 10 s its unmeasured reading is taken as; off for 80 s
  assert.deepEqual(bm.jumps, { seen: 1, made: 1, timed: 1, first: 0, firstClear: 0, offFirst: 0, offTimed: 1, offAlready: 0, owed: 0, behindFirstMs: 24_800, offAheadMs: null, offBehindFirstMs: 24_800, offForMs: 80_000 });
  assert.deepEqual(bm.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 1, tooClose: 0, venueBehindMs: -24_800 }]);
  // DraftKings said nothing of this move: not timed, in no pair, and counted as off already
  assert.deepEqual(dk.jumps, { seen: 1, made: 1, timed: 0, first: 0, firstClear: 0, offFirst: 0, offTimed: 0, offAlready: 1, owed: 0, behindFirstMs: null, offAheadMs: null, offBehindFirstMs: null, offForMs: null });
  assert.deepEqual(dk.pairs, []);
  // FanDuel: 6.5 s after Kalshi, inside the 10 s its unmeasured reading is taken as: too close to call
  assert.deepEqual(fd.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 0, tooClose: 1, venueBehindMs: -6500 }]);
  // for a reader
  const view = refView(parts) as { jumps: Array<{ books: Array<Record<string, unknown>>; pricedButDidNotMove: string[] }> };
  assert.deepEqual(view.jumps[0].books.find((x) => x.book === "pinnacle"), { book: "pinnacle", firstWordAfterFirstVenueMs: 3600, pricedAfterFirstVenueMs: 44_400, offTheBoardBeforeFirstVenueMs: -3600, feedReadsItEveryMs: 1000 });
  assert.deepEqual(view.jumps[0].books.find((x) => x.book === "draftkings"), { book: "draftkings", firstWordAfterFirstVenueMs: null, pricedAfterFirstVenueMs: 49_200, offTheBoardBeforeFirstVenueMs: 62_000, offTheBoardAlready: true, feedReadsItEveryMs: REF_GAP_UNKNOWN_MS });
  assert.deepEqual(view.jumps[0].pricedButDidNotMove, []);
  assert.match(booksSection(sum), /<td class="lbl">Pinnacle<\/td><td>1<\/td><td>1<\/td><td>1<small>too few to read<\/small><\/td><td>0<\/td><td>0<\/td><td>behind by 3\.6 s<\/td><td>1<\/td><td>behind by 3\.6 s<\/td><td>0<\/td><td>40\.8 s<\/td><td>0<\/td>/);
});

/**
 * A move in two legs with a book that stays on its board and moves once, after the second.
 * Every venue 49 / 51, Pinnacle worth 50. Kalshi 55 / 57 at 60, Novig at 60.2, ProphetX at 61;
 * Kalshi 61 / 63 at 85, Novig at 85.5, ProphetX at 86; Pinnacle 63 and 39 (worth 62) at 87.
 */
test("a move that goes on in a second leg is one jump for the books as well: a book is priced across both legs, and counted once", () => {
  const QTY = 50_000;
  const lines: unknown[] = [{ k: "g", v: 1, ...HEAD }];
  const both = (v: string, sec: number, bid: number, ask: number, qty = QTY): void => {
    lines.push(["q", v, "a", at(sec), 0, bid * 100, qty, ask * 100, qty]);
    lines.push(["q", v, "h", at(sec), 0, (100 - ask) * 100, qty, (100 - bid) * 100, qty]);
  };
  const book = (name: string, sec: number, away: number, home: number): void => {
    lines.push(["r", name, "a", at(sec), at(sec) - 80, away * 100]);
    lines.push(["r", name, "h", at(sec), at(sec) - 80, home * 100]);
  };
  for (const v of ["k", "n", "x"]) both(v, 0, 49, 51);
  for (const [v, sec] of [["k", 60], ["n", 60.2], ["x", 61]] as Array<[string, number]>) both(v, sec, 55, 57);
  for (const [v, sec] of [["k", 85], ["n", 85.5], ["x", 86]] as Array<[string, number]>) both(v, sec, 61, 63);
  both("k", 190, 61, 63, 40_000);
  for (let sec = 10; sec <= 200; sec += 10) {
    lines.push(["k", "k", at(sec), 10, 1000, 0, "s"]);
    lines.push(["k", "n", at(sec), 10, 1000, 40, "p"]);
    lines.push(["k", "x", at(sec), 10, 1000, 35, "p"]);
    lines.push(["rk", at(sec), 4, 5000]);
  }
  lines.push({ k: "r", ms: at(0), fixture: "fx-3", away: "Denver Nuggets", home: "Golden State Warriors", startMs: T0 });
  book("pinnacle", 0, 51, 51);
  book("pinnacle", 87, 63, 39);
  lines.push(["s", at(0), 0, 0, 1, "12:00", "IN_PROGRESS", "", ""]);
  const parts = playWhole(parsePlay(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  // one jump, 50 to 62: the first leg's venues and times, and the last venue of the second leg
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.fromCents, j.toCents, j.order.map((o) => o.venue), j.untilMs]), [[at(60), 50, 62, ["kalshi", "novig", "prophetx"], at(86)]]);
  // Pinnacle is priced across it once, and its move (50 to 62, past halfway at 87) is made once. The window runs to
  // 20 s after the second leg; ended after the first, the book would still stand at 50 and have made no move
  // (each venue began where it was past halfway: it moved in one step)
  assert.deepEqual(parts.ref!.jumps, [{ seen: ["pinnacle"], made: [{ book: "pinnacle", ms: at(87), offMs: null, gapMs: REF_GAP_UNKNOWN_MS }], began: [at(60), at(60.2), at(61)] }]);
  const pin = summariseRef([parts], ADDITIVE).books[0];
  assert.deepEqual([pin.jumps.seen, pin.jumps.made, pin.jumps.timed, pin.jumps.behindFirstMs, pin.jumps.offTimed], [1, 1, 1, 27_000, 0]);
});

/**
 * A game written out line by line, for the shapes a basketball game gave on 11 Dec 2026: each
 * venue's quote of the away club as [venue, second, bid, ask], each book's two prices as
 * [book, second, away, home] (0 and 0: off its board). Kalshi by stream, Novig and ProphetX by
 * poll every second. Under way from the first second. A side given as 0 is a side not there
 * (99 bid and nothing offered). `board` is the scoreboard as [second, away, home]; 0-0 when left out.
 * `more` is lines as the record has them.
 */
function court(quotes: Array<[string, number, number, number]>, prices: Array<[string, number, number, number]>, fixture: string, board: Array<[number, number, number]> = [[0, 0, 0]], more: unknown[] = []): string {
  const QTY = 50_000;
  const lines: unknown[] = [{ k: "g", v: 1, ...HEAD }];
  for (const [v, sec, bid, ask] of quotes) {
    lines.push(["q", v, "a", at(sec), 0, Math.round(bid * 100), bid ? QTY : 0, Math.round(ask * 100), ask ? QTY : 0]);
    lines.push(["q", v, "h", at(sec), 0, ask ? Math.round((100 - ask) * 100) : 0, ask ? QTY : 0, bid ? Math.round((100 - bid) * 100) : 0, bid ? QTY : 0]);
  }
  for (let sec = 10; sec <= 300; sec += 10) {
    lines.push(["k", "k", at(sec), 10, 1000, 0, "s"]);
    lines.push(["k", "n", at(sec), 10, 1000, 40, "p"]);
    lines.push(["k", "x", at(sec), 10, 1000, 35, "p"]);
    lines.push(["rk", at(sec), 4, 5000]);
  }
  lines.push({ k: "r", ms: at(0), fixture, away: "Denver Nuggets", home: "Golden State Warriors", startMs: T0 });
  for (const [name, sec, away, home] of prices) {
    lines.push(["r", name, "a", at(sec), at(sec) - 80, Math.round(away * 100)]);
    lines.push(["r", name, "h", at(sec), at(sec) - 80, Math.round(home * 100)]);
  }
  for (const [sec, away, home] of board) lines.push(["s", at(sec), away, home, 1, "12:00", "IN_PROGRESS", "", ""]);
  lines.push(...more);
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

test("who was first is asked of beginnings: a book is first of a venue only before the venue began to move, a venue of a book only before the book began, and a book that went less than half as far as the venues did not make the move", () => {
  // The shape of Spurs at Celtics, 11 Dec 2026, 01:25:39: one basket, Kalshi a cent down at once and the rest nine
  // seconds on, Pinnacle the whole way 0.8 s after Kalshi's first cent. Every venue 57 / 59 (middle 58), every book
  // worth 58, at 0. Seconds from the start:
  //    60.0  Kalshi 56 / 58 (middle 57: a cent of the four)
  //    60.8  Pinnacle 55 and 47: worth 54
  //    62.0  DraftKings 58 and 44: worth 57 (a cent of its four)
  //    69.0  Kalshi 53 / 55 (middle 54).  69.5 Novig.  70.0 ProphetX
  //    75.0  BookMaker 57.2 and 44.8: worth 56.2, and no further
  //    80.0  FanDuel 56 and 48: worth 54, in one step
  //    85.0  DraftKings 55 and 47: worth 54
  // The jump is 58 to 54, halfway 56: Kalshi is past it at 69.0, which is the jump's time, and BEGAN at 60.0.
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 57, 59], ["n", 0, 57, 59], ["x", 0, 57, 59],
    ["k", 60, 56, 58], ["k", 69, 53, 55], ["n", 69.5, 53, 55], ["x", 70, 53, 55], ["k", 290, 53, 55],
  ];
  const prices: Array<[string, number, number, number]> = [
    ["pinnacle", 0, 59, 43], ["draftkings", 0, 59, 43], ["bookmaker", 0, 59, 43], ["fanduel", 0, 59, 43],
    ["pinnacle", 60.8, 55, 47], ["draftkings", 62, 58, 44], ["bookmaker", 75, 57.2, 44.8], ["fanduel", 80, 55, 47], ["draftkings", 85, 55, 47],
  ];
  const parts = playWhole(parsePlay(court(quotes, prices, "fx-4")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.fromCents, j.toCents, j.order.map((o) => [o.venue, o.ms])]), [[at(69), 58, 54, [["kalshi", at(69)], ["novig", at(69.5)], ["prophetx", at(70)]]]]);
  const jump = parts.ref!.jumps[0];
  assert.deepEqual(jump.began, [at(60), at(69.5), at(70)]);
  // BookMaker went 1.8 cents of the venues' four: under half. Against half of the least jump (1.5 cents), as it was,
  // it "made the move" at 75
  assert.deepEqual(jump.seen, ["bookmaker", "draftkings", "fanduel", "pinnacle"]);
  assert.deepEqual(jump.made, [
    // DraftKings was past its halfway at 85, and began at 62
    { book: "draftkings", ms: at(85), offMs: null, gapMs: REF_GAP_UNKNOWN_MS, begMs: at(62) },
    { book: "fanduel", ms: at(80), offMs: null, gapMs: REF_GAP_UNKNOWN_MS },
    { book: "pinnacle", ms: at(60.8), offMs: null, gapMs: REF_GAP_UNKNOWN_MS },
  ]);
  const sum = summariseRef([parts], ADDITIVE);
  const [pin, bm, dk, fd] = ["pinnacle", "bookmaker", "draftkings", "fanduel"].map((name) => sum.books.find((b) => b.book === name)!);
  // Pinnacle's price is 8.2 s before Kalshi was past halfway, and 0.8 s AFTER Kalshi began: it is not first of
  // Kalshi, nor ahead of every venue. Set against Kalshi's halfway it read as the book first by 8.2 s
  assert.deepEqual([pin.jumps.timed, pin.jumps.first, pin.jumps.firstClear, pin.jumps.behindFirstMs], [1, 0, 0, -8200]);
  assert.deepEqual(pin.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 0, tooClose: 1, venueBehindMs: 8200 }]);
  // DraftKings was past halfway 16 s after Kalshi, more than the 10 s its unmeasured reading is taken as; but it had
  // begun at 62, before Kalshi was past halfway. Too close, where it read as the venue first
  assert.deepEqual(dk.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 0, tooClose: 1, venueBehindMs: -16_000 }]);
  // FanDuel moved in one step 11 s after Kalshi was past halfway: the venue first
  assert.deepEqual(fd.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 1, tooClose: 0, venueBehindMs: -11_000 }]);
  assert.deepEqual([bm.jumps.seen, bm.jumps.made, bm.jumps.timed], [1, 0, 0]);
  assert.deepEqual(bm.pairs, []);
  const view = refView(parts) as { jumps: Array<{ venues: Array<Record<string, unknown>>; books: Array<Record<string, unknown>>; pricedButDidNotMove: string[] }> };
  assert.deepEqual(view.jumps[0].venues[0], { venue: "kalshi", afterFirstVenueMs: 0, beganAfterFirstVenueMs: -9000, readGapMs: 0 });
  assert.deepEqual(view.jumps[0].books.find((x) => x.book === "draftkings"), { book: "draftkings", firstWordAfterFirstVenueMs: 16_000, pricedAfterFirstVenueMs: 16_000, offTheBoardBeforeFirstVenueMs: null, priceBeganAfterFirstVenueMs: -7000, feedReadsItEveryMs: REF_GAP_UNKNOWN_MS });
  assert.deepEqual(view.jumps[0].pricedButDidNotMove, ["bookmaker"]);
});

test("a book ahead of every venue's beginning is still first: the rule withholds a lead from a venue that had begun, and no other", () => {
  // the same basket, and Pinnacle the whole way at 58.0, two seconds before Kalshi's first cent
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 57, 59], ["n", 0, 57, 59], ["x", 0, 57, 59],
    ["k", 60, 56, 58], ["k", 69, 53, 55], ["n", 69.5, 53, 55], ["x", 70, 53, 55], ["k", 290, 53, 55],
  ];
  const parts = playWhole(parsePlay(court(quotes, [["pinnacle", 0, 59, 43], ["pinnacle", 58, 55, 47]], "fx-5")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  const pin = summariseRef([parts], ADDITIVE).books[0];
  assert.deepEqual([pin.jumps.timed, pin.jumps.first, pin.jumps.firstClear, pin.jumps.behindFirstMs], [1, 1, 1, -11_000]);
  assert.deepEqual(pin.pairs, [{ venue: "kalshi", both: 1, bookFirst: 1, venueFirst: 0, tooClose: 0, venueBehindMs: 11_000 }]);
});

test("a venue is first of a book when it was ahead at both ends: a move in two steps that the venue led at each, and a book's drift before any venue moved, are still the venue first", () => {
  // The shape of Spurs at Celtics, 11 Dec 2026, 02:07:37 (two baskets). Every venue 54 / 56 (middle 55), DraftKings
  // worth 55, at 0. Seconds from the start:
  //    60.0  Kalshi 52 / 54 (middle 53).  60.5 Novig.  61.0 ProphetX        two cents: no jump of its own
  //    72.0  DraftKings 54 and 48: worth 53                                 its answer to the first step, 12 s on
  //    80.0  Kalshi 47 / 49 (middle 48).  80.5 Novig.  81.0 ProphetX        the jump, 55 to 48, halfway 51.5
  //    92.0  DraftKings 49 and 53: worth 48                                 its answer to the second, 12 s on
  // Kalshi began at 60 and was past halfway at 80; DraftKings began at 72 and was past halfway at 92. Kalshi led each
  // step by 12 s, more than the 10 s the feed's unmeasured reading of the book is taken as: the venue first. Set
  // against the book's BEGINNING alone (72, before Kalshi's halfway at 80) it read as too close to call
  const two: Array<[string, number, number, number]> = [
    ["k", 0, 54, 56], ["n", 0, 54, 56], ["x", 0, 54, 56],
    ["k", 60, 52, 54], ["n", 60.5, 52, 54], ["x", 61, 52, 54],
    ["k", 80, 47, 49], ["n", 80.5, 47, 49], ["x", 81, 47, 49], ["k", 290, 47, 49],
  ];
  const steps = playWhole(parsePlay(court(two, [["draftkings", 0, 56, 46], ["draftkings", 72, 54, 48], ["draftkings", 92, 49, 53]], "fx-7")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(steps.jumps.map((j) => [j.ms, j.fromCents, j.toCents]), [[at(80), 55, 48]]);
  assert.deepEqual(steps.ref!.jumps[0].began, [at(60), at(60.5), at(61)]);
  assert.deepEqual(steps.ref!.jumps[0].made, [{ book: "draftkings", ms: at(92), offMs: null, gapMs: REF_GAP_UNKNOWN_MS, begMs: at(72) }]);
  assert.deepEqual(summariseRef([steps], ADDITIVE).books[0].pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 1, tooClose: 0, venueBehindMs: -12_000 }]);

  // The shape of the same game at 01:29:39. Every venue 54 / 56, FanDuel worth 55, at 0:
  //    55.0  FanDuel 54.5 and 47.5: worth 53.5                              a drift, 25 s before any venue moved
  //    80.0  Kalshi 49 / 51 (middle 50).  80.5 Novig.  81.0 ProphetX        the jump, 55 to 50
  //    85.0  FanDuel 55 and 47: worth 54                                    back up
  //    92.0  FanDuel 51 and 51: worth 50                                    its answer, 12 s after Kalshi
  // The jump's measure opens at 50.5, so the drift is inside the book's window, and it stood a cent from the window's
  // opening price all the way to the word: measured from there the book "began" at 55 and the call was too close.
  // Its beginning is measured from the price it had as the first venue began, less the feed's reading (70 s: 53.5).
  // From that it first stood a cent the jump's way at 92: the venue first by 12 s at both ends
  const one: Array<[string, number, number, number]> = [
    ["k", 0, 54, 56], ["n", 0, 54, 56], ["x", 0, 54, 56],
    ["k", 80, 49, 51], ["n", 80.5, 49, 51], ["x", 81, 49, 51], ["k", 290, 49, 51],
  ];
  const drift = playWhole(parsePlay(court(one, [["fanduel", 0, 56, 46], ["fanduel", 55, 54.5, 47.5], ["fanduel", 85, 55, 47], ["fanduel", 92, 51, 51]], "fx-8")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(drift.jumps.map((j) => [j.ms, j.sinceMs, j.fromCents, j.toCents]), [[at(80), at(50.5), 55, 50]]);
  assert.deepEqual(drift.ref!.jumps[0].made, [{ book: "fanduel", ms: at(92), offMs: null, gapMs: REF_GAP_UNKNOWN_MS }]);
  assert.deepEqual(summariseRef([drift], ADDITIVE).books[0].pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 1, tooClose: 0, venueBehindMs: -12_000 }]);
});

test("a quote pulled wide is not a venue's move: it moves neither the venues' middle nor the venue's time, and the jump is found where the venues did move", () => {
  // a venue's standing quote, reading by reading:
  //   32 / 33                 its quote: 32.5
  //   27.5 / 60               both sides apart by more than a cent: pulled, still 32.5
  //   31.5 / 60               the bid back within a cent, the quote still about where it stood: still pulled, 32.5
  //   30.3 / 22.47            crossed: says nothing, 32.5
  //   33.5 / 40               the bid is up: its new quote, 36.75
  //   33 / 55                 the ask taken away and the bid half a cent down: a first tick, and it counts, 44
  //   30 / 56                 against 33.5 / 40, which still stands: both sides apart, pulled, 36.75
  //   (not being read)        nothing, and the standing quote is lost
  //   20 / 60                 the first after that: its quote, 40
  //   19 / 75                 the bid down a cent and no more: a first tick, 47
  //   49.5 / 49.5             locked, bid and ask the same: says nothing, 40. Were it the standing quote, the
  //   49 / 51                 ordinary quote after it would be a widening of it; it is the new quote, 50
  const tr = { ms: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], bid: [3200, 2750, 3150, 3030, 3350, 3300, 3000, 3000, 2000, 1900, 4950, 4900], bidQty: [], ask: [3300, 6000, 6000, 2247, 4000, 5500, 5600, 5600, 6000, 7500, 4950, 5100], askQty: [] };
  assert.equal(PLAY_PULLED, 100);
  assert.deepEqual(playStood(tr, (t) => t !== 7), [3250, 3250, 3250, 3250, 3675, 4400, 3675, null, 4000, 4700, 4000, 5000]);
  // a venue locked at 49.5 and then quoting about it, 47.6 / 51 and 44.2 / 50.7: with the locked reading left out
  // those are its quotes. With it standing they were a pull, held at 49.5
  const locked = { ms: [0, 1, 2, 3], bid: [4900, 4950, 4760, 4420], bidQty: [], ask: [5000, 4950, 5100, 5070], askQty: [] };
  assert.deepEqual(playStood(locked, () => true), [4950, 4950, 4930, 4745]);

  // The shape of a penalty in Islanders at Hurricanes, 12 Dec 2026, 02:16:08. Every venue 32 / 33, every book worth
  // 32.5, at 0. Seconds from the start:
  //    60.0  Novig pulls its quote: 27.5 / 60 (middle 43.75), then 27.5 / 57 at 62
  //    60.4  DraftKings takes the game off its board
  //    61.0  ProphetX crossed, 30.3 / 22.47; then pulled, 19 / 61 (middle 40), at 64
  //    61.0  Kalshi 30 / 31, then 28 / 31 at 63: the wrong way
  //    80.0  ProphetX 31.5 / 61: its bid back within a cent of where it stood, its ask still away. Still the pull
  //    88.2  BookMaker takes the game off its board
  //    89.4  DraftKings back at 37.5 and 64.5: worth 36.5
  //    97.9  Kalshi 36 / 37.   98.0  Novig 33.5 / 40.   98.5  ProphetX 36 / 37
  //   130.0  BookMaker back at 37.5 and 64.5
  // By the middles as given, two pulled quotes of three lift the venues' middle to 40 at 64 and a jump is found there,
  // Novig "first" at 60.0: thirty-eight seconds before any venue moved; and when the venues do move, their middle
  // comes DOWN from 40. By standing quotes the venues' middle is 32.5 until 98.0, and the jump is 32.5 to 36.5 with
  // Kalshi first at 97.9
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 32, 33], ["n", 0, 32, 33], ["x", 0, 32, 33],
    ["n", 60, 27.5, 60], ["k", 61, 30, 31], ["x", 61, 30.3, 22.47], ["n", 62, 27.5, 57], ["k", 63, 28, 31], ["x", 64, 19, 61], ["x", 80, 31.5, 61],
    ["k", 97.9, 36, 37], ["n", 98, 33.5, 40], ["x", 98.5, 36, 37], ["k", 290, 36, 37],
  ];
  const prices: Array<[string, number, number, number]> = [
    ["draftkings", 0, 33.5, 68.5], ["bookmaker", 0, 33.5, 68.5],
    ["draftkings", 60.4, 0, 0], ["bookmaker", 88.2, 0, 0], ["draftkings", 89.4, 37.5, 64.5], ["bookmaker", 130, 37.5, 64.5],
  ];
  const parts = playWhole(parsePlay(court(quotes, prices, "fx-9")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.sinceMs, j.fromCents, j.toCents, j.order.map((o) => [o.venue, o.ms])]), [[at(97.9), at(68), 32.5, 36.5, [["kalshi", at(97.9)], ["novig", at(98)], ["prophetx", at(98.5)]]]]);
  // no venue began before it was past halfway: Kalshi's two cents the other way are not a beginning, nor is a pulled quote
  assert.deepEqual(parts.ref!.jumps[0].began, [at(97.9), at(98), at(98.5)]);
  // What this cannot show, and says so: DraftKings came off its board 37.5 s before the first venue, more than the
  // 15 s a spell may begin before it, so it is counted as off its board already and is not timed, though by the
  // lines it had the whistle first. BookMaker, off 9.7 s before, is the book first
  assert.deepEqual(parts.ref!.jumps[0].made, [
    { book: "bookmaker", ms: at(130), offMs: at(88.2), gapMs: REF_GAP_UNKNOWN_MS, spell: true },
    { book: "draftkings", ms: at(89.4), offMs: at(60.4), gapMs: REF_GAP_UNKNOWN_MS, spell: true, already: true },
  ]);
  const sum = summariseRef([parts], ADDITIVE);
  const [bm, dk] = ["bookmaker", "draftkings"].map((name) => sum.books.find((b) => b.book === name)!);
  assert.deepEqual(bm.pairs, [{ venue: "kalshi", both: 1, bookFirst: 1, venueFirst: 0, tooClose: 0, venueBehindMs: 9700 }]);
  assert.deepEqual([dk.jumps.made, dk.jumps.timed, dk.jumps.offAlready], [1, 0, 1]);

  // A goal's first tick has the same shape in small, and is a move. The shape of Islanders at Hurricanes, 00:26:01:
  // every venue 11 / 12 at 0.
  //    60.0  Kalshi 13 / 18
  //    60.5  Novig 10.5 / 27: its ask taken away, its bid half a cent down (middle 18.75)
  //    61.0  ProphetX 16 / 18
  //    65.5  Novig 12 / 39.   66.0  Kalshi 16 / 18.   70.0  Novig 16 / 18
  // Novig's time is its first tick, 60.5. With every widened reading held, as was tried, it was 65.5: five seconds late
  const goalQuotes: Array<[string, number, number, number]> = [
    ["k", 0, 11, 12], ["n", 0, 11, 12], ["x", 0, 11, 12],
    ["k", 60, 13, 18], ["n", 60.5, 10.5, 27], ["x", 61, 16, 18], ["n", 65.5, 12, 39], ["k", 66, 16, 18], ["n", 70, 16, 18], ["k", 290, 16, 18],
  ];
  const scored = playWhole(parsePlay(court(goalQuotes, [], "fx-10")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(scored.jumps.map((j) => [j.ms, j.fromCents, j.toCents, j.order.map((o) => [o.venue, o.ms])]), [[at(60), 11.5, 17, [["kalshi", at(60)], ["novig", at(60.5)], ["prophetx", at(61)]]]]);
});

test("a venue is not timed on a price it had taken back before the measure opened: a basket answered by a basket, and the move that came after", () => {
  // The shape of a basketball game, 12 Dec 2026, 02:36:00. Every venue 30 / 31 (middle 30.5), FanDuel worth 30.5,
  // at 0. Seconds from the start:
  //    60.0  Kalshi 32.5 / 33.5.   60.1  Novig 31 / 35.   61.0  ProphetX 32.5 / 33.5    2.5 cents up: no jump
  //    66.0  Kalshi 31 / 32, then 30 / 31 at 67, 29 / 30 at 70, 28 / 29 at 71           and back, and under
  //    68.0  Novig 29 / 32.        68.0  ProphetX 30 / 31
  //    74.0  Kalshi 31 / 32, then 32.5 / 33.5 at 75.   75.5  Novig 31 / 35.   76.0  ProphetX 32.5 / 33.5
  //    90.0  Kalshi 33 / 34, then 34 / 35 at 91.       91.2  Novig 33 / 36.   91.5  ProphetX 34 / 35
  //    92.0  FanDuel 35.5 and 66.5: worth 34.5
  //    99.5  Kalshi 34 / 36.      100.0  ProphetX 34 / 36
  // The venues' middle is 30.5 at 70 and 35 at 100: the jump, measured from 70, halfway 32.75. Kalshi's middle was
  // first at 33 at 60.0 and stood there six seconds, longer than the five a move taken back is looked for. Timed
  // from fifteen seconds before the measure, as a venue is so that one ahead of the rest is not missed, each venue's
  // time was that first price (60.0, 60.1, 61.0), ten seconds before the measure opened; the book's window then
  // closed at 81 and FanDuel "did not make" a move it made at 92. Each venue was on the old side of halfway at 70,
  // so each is timed from there: Kalshi 75.0, Novig 75.5, ProphetX 76.0
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 30, 31], ["n", 0, 30, 31], ["x", 0, 30, 31],
    ["k", 60, 32.5, 33.5], ["n", 60.1, 31, 35], ["x", 61, 32.5, 33.5],
    ["k", 66, 31, 32], ["k", 67, 30, 31], ["n", 68, 29, 32], ["x", 68, 30, 31], ["k", 70, 29, 30], ["k", 71, 28, 29],
    ["k", 74, 31, 32], ["k", 75, 32.5, 33.5], ["n", 75.5, 31, 35], ["x", 76, 32.5, 33.5],
    ["k", 90, 33, 34], ["k", 91, 34, 35], ["n", 91.2, 33, 36], ["x", 91.5, 34, 35], ["k", 99.5, 34, 36], ["x", 100, 34, 36], ["k", 290, 34, 36],
  ];
  const parts = playWhole(parsePlay(court(quotes, [["fanduel", 0, 31.5, 70.5], ["fanduel", 92, 35.5, 66.5]], "fx-11")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.sinceMs, j.fromCents, j.toCents, j.order.map((o) => [o.venue, o.ms])]), [[at(75), at(70), 30.5, 35, [["kalshi", at(75)], ["novig", at(75.5)], ["prophetx", at(76)]]]]);
  // Kalshi began at 74, a cent up from where it was as the measure opened and staying
  assert.deepEqual(parts.ref!.jumps[0].began, [at(74), at(75.5), at(76)]);
  assert.deepEqual(parts.ref!.jumps[0].made, [{ book: "fanduel", ms: at(92), offMs: null, gapMs: REF_GAP_UNKNOWN_MS }]);
  assert.deepEqual(summariseRef([parts], ADDITIVE).books[0].pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 1, tooClose: 0, venueBehindMs: -17_000 }]);

  // A venue that went past halfway before the measure opened and stayed there is still timed where it went: every
  // venue 30 / 31 at 0, Kalshi 34 / 35 at 60 and the other two forty seconds on. The measure opens at 70; Kalshi,
  // past halfway since 60, is first by 40 s
  const lead: Array<[string, number, number, number]> = [
    ["k", 0, 30, 31], ["n", 0, 30, 31], ["x", 0, 30, 31],
    ["k", 60, 34, 35], ["n", 100, 34, 35], ["x", 100.5, 34, 35], ["k", 290, 34, 35],
  ];
  const led = playWhole(parsePlay(court(lead, [], "fx-12")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(led.jumps.map((j) => [j.ms, j.sinceMs, j.order.map((o) => [o.venue, o.ms])]), [[at(60), at(70), [["kalshi", at(60)], ["novig", at(100)], ["prophetx", at(100.5)]]]]);

  // The way back from a dip is no jump. The shape of Islanders at Hurricanes, 12 Dec 2026, 01:27: every venue
  // 72 / 73 at 0, three cents down at 60 for four seconds and back, and half a cent up at 92. At 92 the venues'
  // middle is 3.5 cents from where it was thirty seconds before, which was in the dip. Every venue was at the new
  // price when the look began, so none is timed and there is no jump. Timed from the measure's opening whatever
  // it was before, each was "first" at 64 and the way back was a jump of 69.5 to 73
  const dip: Array<[string, number, number, number]> = [
    ["k", 0, 72, 73], ["n", 0, 72, 73], ["x", 0, 72, 73],
    ["k", 60, 69, 70], ["n", 60.2, 69, 70], ["x", 60.4, 69, 70], ["k", 64, 72, 73], ["n", 64.2, 72, 73], ["x", 64.4, 72, 73],
    ["k", 92, 72.5, 73.5], ["n", 92.2, 72.5, 73.5], ["k", 290, 72.5, 73.5],
  ];
  assert.deepEqual(playWhole(parsePlay(court(dip, [], "fx-17")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES }).jumps, []);
});

test("whether there was a move is asked of quotes that stand: a side taken away on two venues at once is no jump, though each venue's time in a jump is still its first tick", () => {
  // a venue's middle as a jump is FOUND in, reading by reading, and as its time in a jump is read:
  //   89.69 / 91.67           its quote: 90.68                                            and 90.68
  //   46.51 / 91.67           the bid taken away, the ask where it was: still 90.68        its ask not higher: its quote, 69.09
  //   87.65 / 91.30           the bid two cents off, the ask within a cent: still 90.68    its quote, 89.475
  //   46.51 / 90.91           the bid gone again, the ask a third of a cent in: 90.68      its quote, 68.71
  //   89 / 91                 both sides within a cent of where it stood: its quote, 90    90
  //   6 / 20                  both sides went down: a move, 13                             13
  const side = { ms: [0, 1, 2, 3, 4, 5], bid: [8969, 4651, 8765, 4651, 8900, 600], bidQty: [], ask: [9167, 9167, 9130, 9091, 9100, 2000], askQty: [] };
  assert.deepEqual(playStood(side, () => true, true), [9068, 9068, 9068, 9068, 9000, 1300]);
  assert.deepEqual(playStood(side, () => true), [9068, 6909, 8947.5, 6871, 9000, 1300]);
  // a goal's first tick, 11.5 / 12 to 10.5 / 27 and then 12 / 39, is held while a jump is looked for and counts in
  // the venue's time; 16 / 18 is its new quote either way
  const tick = { ms: [0, 1, 2, 3], bid: [1150, 1050, 1200, 1600], bidQty: [], ask: [1200, 2700, 3900, 1800], askQty: [] };
  assert.deepEqual(playStood(tick, () => true, true), [1175, 1175, 1175, 1700]);
  assert.deepEqual(playStood(tick, () => true), [1175, 1875, 2550, 1700]);

  // The shape of Rangers at Red Wings, 12 Dec 2026, 02:35:26: four minutes left, nothing happening. Every venue
  // 89 / 91 at 0. Seconds from the start:
  //    60.0  ProphetX 46.5 / 91: its bid taken away.   62.0  87.5 / 91.   68.0  46.5 / 91 again.   70.0  87.5 / 91
  //    69.0  Novig 55 / 91.5: its bid taken away.      71.0  86 / 91
  //    78.0  Kalshi 87 / 88
  // By the middles as given the venues' middle is 73.25 at 69 (two of three with a bid gone) and 88.5 at 89: a jump
  // of 90 to 88.5, ProphetX "first" at 60. By quotes that stand it never left 90: Kalshi alone went two cents
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 89, 91], ["n", 0, 89, 91], ["x", 0, 89, 91],
    ["x", 60, 46.5, 91], ["x", 62, 87.5, 91], ["x", 68, 46.5, 91], ["n", 69, 55, 91.5], ["x", 70, 87.5, 91], ["n", 71, 86, 91],
    ["k", 78, 87, 88], ["k", 290, 87, 88],
  ];
  const parts = playWhole(parsePlay(court(quotes, [], "fx-13")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps, []);
});

test("the move that closes the market is a jump: the venues stop quoting both sides, its end is made of the sides they still show, and a book that took the game off its board and never put it back made it", () => {
  // The shape of Rangers at Red Wings, 12 Dec 2026, 02:43:49: the winner in overtime. Every venue 49 / 50, DraftKings
  // and BookMaker worth 49.5, at 0. Seconds from the start:
  //   200.0  Kalshi 77 / 95.   200.1  Novig 51.5 / 99.9.   200.2  ProphetX 79 / 91
  //   202.8  DraftKings takes the game off its board, and does not put it back
  //   204.0  Kalshi 98 / 99
  //   213.0  Kalshi 99 bid and nothing offered.   213.1  ProphetX the same.   213.2  Novig 98 bid and nothing offered
  //   280.0  the feed's stream closes: the books are not known from here
  // Twenty seconds after the venues' middle moved there is no middle: no venue quotes both sides. The jump was
  // dropped for that, and with it the largest move of the game. Its end is the middle of the sides they show, 99
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 49, 50], ["n", 0, 49, 50], ["x", 0, 49, 50],
    ["k", 200, 77, 95], ["n", 200.1, 51.5, 99.9], ["x", 200.2, 79, 91], ["k", 204, 98, 99],
    ["k", 213, 99, 0], ["x", 213.1, 99, 0], ["n", 213.2, 98, 0], ["k", 290, 99, 0],
  ];
  const prices: Array<[string, number, number, number]> = [["draftkings", 0, 50.5, 51.5], ["bookmaker", 0, 50.5, 51.5], ["draftkings", 202.8, 0, 0]];
  const parts = playWhole(parsePlay(court(quotes, prices, "fx-14", undefined, [["rh", at(280), "the stream closed"]])), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.fromCents, j.toCents, j.closed, j.order.map((o) => [o.venue, o.ms])]), [[at(200), 49.5, 99, true, [["kalshi", at(200)], ["novig", at(200.1)], ["prophetx", at(200.2)]]]]);
  // DraftKings is timed by the moment it came off, with no time of return: it gave no price again, and what the
  // feed did not say after 280 is not a return. BookMaker never moved: seen, not made
  assert.deepEqual(parts.ref!.jumps[0].seen, ["bookmaker", "draftkings"]);
  assert.deepEqual(parts.ref!.jumps[0].made, [{ book: "draftkings", ms: null, offMs: at(202.8), gapMs: REF_GAP_UNKNOWN_MS, spell: true }]);
  const dk = summariseRef([parts], ADDITIVE).books.find((b) => b.book === "draftkings")!;
  assert.deepEqual(dk.pairs, [{ venue: "kalshi", both: 1, bookFirst: 0, venueFirst: 0, tooClose: 1, venueBehindMs: -2800 }]);

  // In a jump that did not close the market, a book off its board to the end of the record is still not counted:
  // the same game with the venues quoting both sides to the end
  const open: Array<[string, number, number, number]> = [
    ["k", 0, 49, 50], ["n", 0, 49, 50], ["x", 0, 49, 50],
    ["k", 200, 77, 95], ["n", 200.1, 51.5, 99.9], ["x", 200.2, 79, 91], ["k", 204, 97, 98], ["k", 290, 97, 98],
  ];
  const went = playWhole(parsePlay(court(open, prices, "fx-15")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(went.jumps.map((j) => [j.ms, j.closed]), [[at(200), undefined]]);
  assert.deepEqual([went.ref!.jumps[0].seen, went.ref!.jumps[0].made], [["bookmaker"], []]);

  // The shape of Islanders at Hurricanes, 02:45:41: the feed's stream broke a second before the goal. The same
  // venues; FanDuel and Pinnacle worth 49.5 at 0.
  //   199.0  the stream closes.   201.0  both books read as they stand, at their old prices
  //   201.6  FanDuel takes the game off its board.   202.0  Pinnacle does
  //   230.0  the stream closes again.   232.0  Pinnacle is read back on its board at its old price
  //   196.0  BookMaker, worth 49.5 at 0 too, takes the game off its board, and is not read again
  // FanDuel was on its board at 201 and off it at 201.6, for good: timed there, though what it did between 199 and
  // 201 is not known. Pinnacle gave a price again inside the wait: what it did is not known, and it is not counted.
  // BookMaker's last word before the feed stopped saying was that it was off its board: timed there
  const broke: Array<[string, number, number, number]> = [["fanduel", 0, 50.5, 51.5], ["pinnacle", 0, 50.5, 51.5], ["bookmaker", 0, 50.5, 51.5], ["bookmaker", 196, 0, 0], ["fanduel", 201.6, 0, 0], ["pinnacle", 202, 0, 0]];
  const read = (book: string, sec: number): unknown[] => [["r", book, "a", at(sec), at(sec) - 80, 5050, 1], ["r", book, "h", at(sec), at(sec) - 80, 5150, 1]];
  const lines = [["rh", at(199), "the stream closed"], ...read("fanduel", 201), ...read("pinnacle", 201), ["rh", at(230), "the stream closed"], ...read("pinnacle", 232)];
  const cut = playWhole(parsePlay(court(quotes, broke, "fx-18", undefined, lines)), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual([cut.ref!.jumps[0].seen, cut.ref!.jumps[0].made], [
    ["bookmaker", "fanduel"],
    [
      { book: "bookmaker", ms: null, offMs: at(196), gapMs: REF_GAP_UNKNOWN_MS, spell: true },
      { book: "fanduel", ms: null, offMs: at(201.6), gapMs: REF_GAP_UNKNOWN_MS, spell: true },
    ],
  ]);
});

test("a hole a book's price stood through is no hole for that book: its first price after it carries the stamp of its last price before it", () => {
  // The shape of Spurs at Celtics, 12 Dec 2026, 02:10:22: the feed's stream broke, and the read that followed gave
  // every book's price with the stamp it had before. Every venue 57 / 59, both books worth 58, at 0.
  //    55.0  the stream closes
  //    57.0  both books are read as they stand, at their old prices: Pinnacle with the stamp its price had at 0,
  //          DraftKings with a new one
  //    60.0  the venues go to 53 / 55
  //    61.0  Pinnacle 55 and 47: worth 54.   62.0  DraftKings the same
  // Pinnacle's price at 57 is the price it gave at 0, never changed: it is priced across the window and timed at 61.
  // DraftKings' new stamp says it gave a price again in the hole: what it did there is not known, and it is not counted
  const quotes: Array<[string, number, number, number]> = [["k", 0, 57, 59], ["n", 0, 57, 59], ["x", 0, 57, 59], ["k", 60, 53, 55], ["n", 60.5, 53, 55], ["x", 61, 53, 55], ["k", 290, 53, 55]];
  const prices: Array<[string, number, number, number]> = [["pinnacle", 0, 59, 43], ["draftkings", 0, 59, 43], ["pinnacle", 61, 55, 47], ["draftkings", 62, 55, 47]];
  const read = (book: string, sec: number, stamp: number): unknown[] => [["r", book, "a", at(sec), stamp, 5900, 1], ["r", book, "h", at(sec), stamp, 4300, 1]];
  const lines = [["rh", at(55), "the stream closed"], ...read("pinnacle", 57, at(0) - 80), ...read("draftkings", 57, at(57) - 80)];
  const parts = playWhole(parsePlay(court(quotes, prices, "fx-23", undefined, lines)), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.fromCents, j.toCents]), [[at(60), 58, 54]]);
  assert.deepEqual([parts.ref!.jumps[0].seen, parts.ref!.jumps[0].made.map((m) => [m.book, m.ms])], [["pinnacle"], [["pinnacle", at(61)]]]);
  // the same record with the stamp of Pinnacle's read a new one: it is not counted either
  const both = [["rh", at(55), "the stream closed"], ...read("pinnacle", 57, at(57) - 80), ...read("draftkings", 57, at(57) - 80)];
  assert.deepEqual(playWhole(parsePlay(court(quotes, prices, "fx-24", undefined, both)), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES }).ref!.jumps[0].seen, []);
});

test("the scoreboard's change is given to the jump that went the scorer's way, and to one jump only", () => {
  // The shape of Rangers at Red Wings, 12 Dec 2026, 02:37 to 02:40. The away club leads 4-3; every venue 88 / 90.
  //    60.0  the venues go to 92 / 93: the clock running down, no score
  //   130.0  the home club scores: the venues go to 50 / 51
  //   170.0  and on down to 45 / 47
  //   225.0  the scoreboard shows 4-4, 95 s after the goal
  // The board's change is within three minutes after all three. It was given to the first, a move UP at a goal
  // against, and to the goal as well. It is the goal's: the first jump the home club's way
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 88, 90], ["n", 0, 88, 90], ["x", 0, 88, 90],
    ["k", 60, 92, 93], ["n", 60.5, 92, 93], ["x", 61, 92, 93],
    ["k", 130, 50, 51], ["n", 130.5, 50, 51], ["x", 131, 50, 51],
    ["k", 170, 45, 47], ["n", 170.5, 45, 47], ["x", 171, 45, 47], ["k", 290, 45, 47],
  ];
  const parts = playWhole(parsePlay(court(quotes, [], "fx-16", [[0, 4, 3], [225, 4, 4]])), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  const tags = (p: typeof parts): unknown[] => p.jumps.map((j) => [j.ms, j.toCents, j.score ? [j.score.away, j.score.home, j.score.boardLagMs] : null]);
  // the move at 170 is the goal's second leg, back to back with the first: the score is the first leg's
  assert.deepEqual(tags(parts), [
    [at(60), 92.5, null],
    [at(130), 50.5, [4, 4, 95_000]],
    [at(170), 46, null],
  ]);

  // The shapes of Spurs at Celtics, 12 Dec 2026. Every venue 50 / 52, at 0. The home club scores at each move down.
  //    40.0  the venues go to 46 / 48: a basket. The board shows 0-2 at 52
  //   150.0  to 42 / 44: a second basket, 110 s after the first. The board shows 0-4 at 159, 9 s after it
  //   163.0  the board shows 0-6: a basket that moved no price enough to be a jump
  //   240.0  the board shows 0-8, ahead of the venues, which go to 37 / 39 at 248
  // The change at 159 is within three minutes of both moves down. It is the second's: the last move the home club's
  // way before it. The change at 163 finds the same jump, which has its score: it is given to none. So is the change
  // at 240: the last jump the home club's way in the three minutes before it has its score. A board ahead of the
  // venues is looked for only where no such jump came before
  const baskets: Array<[string, number, number, number]> = [
    ["k", 0, 50, 52], ["n", 0, 50, 52], ["x", 0, 50, 52],
    ["k", 40, 46, 48], ["n", 40.5, 46, 48], ["x", 41, 46, 48],
    ["k", 150, 42, 44], ["n", 150.5, 42, 44], ["x", 151, 42, 44],
    ["k", 248, 37, 39], ["n", 248.5, 37, 39], ["x", 249, 37, 39], ["k", 290, 37, 39],
  ];
  const run = playWhole(parsePlay(court(baskets, [], "fx-19", [[0, 0, 0], [52, 0, 2], [159, 0, 4], [163, 0, 6], [240, 0, 8]])), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(tags(run), [
    [at(40), 47, [0, 2, 12_000]],
    [at(150), 43, [0, 4, 9_000]],
    [at(248), 38, null],
  ]);
  // with no move before it, a board ahead of the venues by 8 s is the move's, and its lag is under zero; one ahead by 20 s is not
  const ahead: Array<[string, number, number, number]> = [["k", 0, 50, 52], ["n", 0, 50, 52], ["x", 0, 50, 52], ["k", 248, 45, 47], ["n", 248.5, 45, 47], ["x", 249, 45, 47], ["k", 290, 45, 47]];
  assert.deepEqual(tags(playWhole(parsePlay(court(ahead, [], "fx-20", [[0, 0, 0], [240, 0, 2]])), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES })), [[at(248), 46, [0, 2, -8_000]]]);
  assert.deepEqual(tags(playWhole(parsePlay(court(ahead, [], "fx-21", [[0, 0, 0], [228, 0, 2]])), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES })), [[at(248), 46, null]]);
  // the other club's score is no move's that went the home club's way
  assert.deepEqual(tags(playWhole(parsePlay(court(ahead, [], "fx-22", [[0, 0, 0], [255, 2, 0]])), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES })), [[at(248), 46, null]]);
});

test("a book that owes the move before is not timed: two jumps the same way back to back, and a slow book's answer to the first lands in the window of the second", () => {
  // The shape of Spurs at Celtics, 11 Dec 2026, 01:48:29 and 01:49:11. Every venue 35 / 37 (middle 36), both books
  // worth 36, at 0. Seconds from the start:
  //    60.0  Kalshi 43 / 45 (middle 44).  60.3 Novig.  61.0 ProphetX        the first jump, 36 to 44
  //    60.6  BookMaker 39 and 63: worth 38 (two cents of the eight)
  //    62.0  Pinnacle 45 and 57: worth 44
  //    85.5  BookMaker 44.5 and 57.5: worth 43.5                            its answer to the first, 25 s late
  //   102.0  Kalshi 48 / 50 (middle 49).  102.4 Novig.  103.0 ProphetX      the second jump, 44 to 49
  //   104.0  Pinnacle 50 and 52: worth 49
  //   105.6  BookMaker off its board.   140.0  back at 50 and 52: worth 49
  // The first jump is found at 60.3 and measured to 80.3, where the second's measure opens (it is found at 102.4, and
  // 30 s before that is inside the first): the second follows the first. BookMaker went 2 cents of 8 across the
  // first: priced across it, and it did not make it.
  const quotes: Array<[string, number, number, number]> = [
    ["k", 0, 35, 37], ["n", 0, 35, 37], ["x", 0, 35, 37],
    ["k", 60, 43, 45], ["n", 60.3, 43, 45], ["x", 61, 43, 45],
    ["k", 102, 48, 50], ["n", 102.4, 48, 50], ["x", 103, 48, 50], ["k", 290, 48, 50],
  ];
  const prices: Array<[string, number, number, number]> = [
    ["bookmaker", 0, 37, 65], ["pinnacle", 0, 37, 65],
    ["bookmaker", 60.6, 39, 63], ["pinnacle", 62, 45, 57], ["bookmaker", 85.5, 44.5, 57.5],
    ["pinnacle", 104, 50, 52], ["bookmaker", 105.6, 0, 0], ["bookmaker", 140, 50, 52],
  ];
  const parts = playWhole(parsePlay(court(quotes, prices, "fx-6")), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual(parts.jumps.map((j) => [j.ms, j.sinceMs, j.fromCents, j.toCents, j.follows ?? false]), [[at(60), at(30.3), 36, 44, false], [at(102), at(80.3), 44, 49, true]]);
  const [one, two] = parts.ref!.jumps;
  assert.deepEqual([one.seen, one.made.map((m) => m.book)], [["bookmaker", "pinnacle"], ["pinnacle"]]);
  // across the second BookMaker went 38 to 49, past halfway (43.5) at 85.5: 16.5 s before the first venue of the
  // second jump, and 25.5 s after the first venue of the first. Which it answered cannot be told: it is not timed.
  // Timed, it read as the book first of Kalshi by 16.5 s
  assert.deepEqual(two.made, [
    { book: "bookmaker", ms: at(85.5), offMs: null, gapMs: REF_GAP_UNKNOWN_MS, owed: true },
    { book: "pinnacle", ms: at(104), offMs: null, gapMs: REF_GAP_UNKNOWN_MS },
  ]);
  assert.deepEqual(two.made.map(refWordMs), [null, at(104)]);
  const sum = summariseRef([parts], ADDITIVE);
  const [pin, bm] = ["pinnacle", "bookmaker"].map((name) => sum.books.find((b) => b.book === name)!);
  assert.deepEqual([bm.jumps.seen, bm.jumps.made, bm.jumps.timed, bm.jumps.first, bm.jumps.owed], [2, 1, 0, 0, 1]);
  assert.deepEqual(bm.pairs, []);
  // Pinnacle made both, two seconds after Kalshi each time: inside the 10 s its unmeasured reading is taken as
  assert.deepEqual([pin.jumps.seen, pin.jumps.made, pin.jumps.timed, pin.jumps.owed], [2, 2, 2, 0]);
  assert.deepEqual(pin.pairs, [{ venue: "kalshi", both: 2, bookFirst: 0, venueFirst: 0, tooClose: 2, venueBehindMs: -2000 }]);
  const view = refView(parts) as { jumps: Array<{ books: Array<Record<string, unknown>> }> };
  assert.deepEqual(view.jumps[1].books.find((x) => x.book === "bookmaker"), { book: "bookmaker", firstWordAfterFirstVenueMs: null, pricedAfterFirstVenueMs: -16_500, offTheBoardBeforeFirstVenueMs: null, owedTheMoveBefore: true, feedReadsItEveryMs: REF_GAP_UNKNOWN_MS });
  assert.match(booksSection(sum), /Owing the move before, not timed/);
});

test("the test of a fair price: what a venue's middle did next, set against how far each price stood from it; turned round, who follows whom", () => {
  const g = parsePlay(game());
  const parts = playWhole(g, PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  const fair = parts.fair!;
  // a moment a second from 0 to 190, all in play: the scoreboard showed the game under way from the start
  assert.deepEqual(fair.moments, { before: 0, play: 191 });
  const cell = (source: string, target: string): (typeof fair.cells)[number] => fair.cells.find((c) => c.source === source && c.target === target && c.phase === "play")!;

  // Pinnacle against Kalshi, 10 seconds ahead. 180 moments: 0 to 180, but for 57 (off the board). Pinnacle stood 6
  // cents over Kalshi's middle at 58 and 59 and nowhere else: sx = 1200, sxx = 2 x 600^2. Kalshi's middle was 6
  // cents higher ten seconds on at every moment from 50 to 59 but 57: sy = 9 x 600. Both at 58 and 59: sxy = sxx.
  // The two moments Pinnacle stood apart, Kalshi moved all 6 cents toward it
  assert.deepEqual(cell("book:pinnacle", "kalshi").sums[1], { n: 180, sx: 1200, sy: 5400, sxx: 720_000, sxy: 720_000, syy: 9 * 360_000, tn: 2, ts: 1200, tss: 720_000 });
  // one second ahead only the moment at 59 is followed by the move: toward by 6 cents once and by nothing once
  assert.deepEqual([cell("book:pinnacle", "kalshi").sums[0].tn, cell("book:pinnacle", "kalshi").sums[0].ts], [2, 600]);
  // the other venues never stood ahead of Kalshi: their middle is 6 cents UNDER Kalshi's from 60 until they follow,
  // and Kalshi did not come back. Novig alone: under from 60 to 62 (three moments), and Kalshi stayed
  assert.deepEqual([cell("venue:novig", "kalshi").sums[1].tn, cell("venue:novig", "kalshi").sums[1].ts], [3, 0]);
  // the middle of the two others is 3 under at 61 and 62 (ProphetX has moved) and 6 under at 60
  assert.deepEqual([cell("median", "kalshi").sums[1].tn, cell("median", "kalshi").sums[1].sx], [3, -1200]);
  // turned round: Kalshi's middle as the price, Pinnacle's as the one that moves. Kalshi stood 6 under Pinnacle at 58
  // and 59, and Pinnacle did not come back to it
  assert.deepEqual([cell("venue:kalshi", "book:pinnacle").sums[1].tn, cell("venue:kalshi", "book:pinnacle").sums[1].ts], [2, 0]);

  const sum = summariseFair([parts]);
  const row = (source: string, target: string): (typeof sum.rows)[number] => sum.rows.find((r) => r.source === source && r.target === target && r.phase === "play")!;
  // inside the game: sxx about its mean 720000 - 1200^2/180 = 712000, sxy 720000 - 1200 x 5400/180 = 684000. 0.961
  const pin = row("book:pinnacle", "kalshi").at[1];
  assert.deepEqual([pin.horizonMs, pin.moments, pin.closed, pin.closedSe, pin.apart, pin.towardCents, pin.towardSe], [10_000, 180, 0.961, null, 2, 6, null]);
  // Kalshi did not move toward Novig's price: it was Novig that was behind. The share is worked about each game's
  // own means, so it is not exactly nothing: Novig was under only at moments Kalshi's middle was still, in a game
  // whose middle rose. sxy 1800 x 6000 / 181 over sxx 3 x 600^2 - 1800^2 / 181: 0.056, against Pinnacle's 0.961
  assert.equal(row("venue:novig", "kalshi").at[1].closed, 0.056);
  assert.ok(row("venue:kalshi", "book:pinnacle").at[1].closed! < 0.1);
  // one game has no give or take to set the two shares against: who follows whom is not said of it
  assert.ok(sum.reading.some((line) => line.includes("Kalshi covered 96% of the distance to Pinnacle") && line.includes("neither is shown to follow the other")), sum.reading.join(" | "));
  assert.ok(!sum.reading.some((line) => line.includes("more than")), sum.reading.join(" | "));
  assert.ok(sum.reading.some((line) => line.includes("1 game so far")));
  // over games that agree it is said
  const three = summariseFair([parts, parts, parts]);
  assert.ok(three.reading.some((line) => line.includes("Kalshi follows Pinnacle more than Pinnacle follows Kalshi")), three.reading.join(" | "));

  // against the result (Denver won): at the moments in play Pinnacle's price was at or nearer 1 than Kalshi's middle
  const result = sum.results.find((r) => r.source === "book:pinnacle" && r.target === "kalshi")!;
  assert.deepEqual([result.games, result.moments], [1, 190]);
  assert.ok(result.less! < 0 && result.way! < result.own!);
  // a game that is not over has no result to be set against
  const open = playWhole(parsePlay(game().replace('"FINAL"', '"IN_PROGRESS"')), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  assert.deepEqual([open.fair!.results, summariseFair([open]).results], [[], []]);

  // two games are two pieces of evidence: the give or take is worked game by game. The same game twice: none
  const twice = summariseFair([parts, parts]);
  const again = twice.rows.find((r) => r.source === "book:pinnacle" && r.target === "kalshi" && r.phase === "play")!.at[1];
  assert.deepEqual([twice.games, again.moments, again.closed, again.closedSe, again.towardSe], [2, 360, 0.961, 0, 0]);
  assert.deepEqual(summariseFair([]).reading, ["No game has been tested yet."]);
  assert.equal(fairView({}), null);
});

test("the same as a trade: an offer under Pinnacle's price before Kalshi moved is filled while it is there and marked like any signal; under the venues' own middle there was only the venue that had moved", () => {
  const parts = playWhole(parsePlay(game()), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  const fair = parts.fair!;
  const trade = (source: string, kind: string): (typeof fair.trades)[number] | undefined => fair.trades.find((t) => t.source === source && t.kind === kind);
  // Pinnacle is back at 56 at 58.0 with Kalshi still offering Denver at 51: 5 cents under. Kalshi's offer had not come
  // down and Pinnacle's price had gone up: stale. Still there at once, 250 ms and 1 s later; gone 2 s later (Kalshi
  // is at 57 from 60.0). Bought at 51: every venue's middle 10 s on is 56 (+5), and Kalshi's bid 60 s on is 55 (+4).
  // A second on, the others have not moved and their middle is still 50 (-1), and Kalshi's bid is 49 (-2).
  // Denver won: +49
  const led = trade("book:pinnacle", "stale")!;
  assert.deepEqual([led.venue, led.count, led.byDelay.map((d) => [d.known, d.filled])], ["kalshi", 1, [[1, 1], [1, 1], [1, 1], [1, 0], [1, 0]]]);
  assert.deepEqual([led.byDelay[0].toFair[1], led.byDelay[0].toExit[2], led.result], [{ n: 1, s: 500, ss: 250_000 }, { n: 1, s: 400, ss: 160_000 }, { n: 1, s: 4900, ss: 4900 * 4900 }]);
  // nothing under Pinnacle's price on Kalshi was a venue that had moved, or two prices that merely differ
  assert.deepEqual([trade("book:pinnacle", "moved"), trade("book:pinnacle", "level")], [undefined, undefined]);
  // under the middle of the other venues: only Kalshi's Golden State at 45 once Kalshi itself had moved, with the
  // others still at 50. Its own offer came down into it: moved. Bought at 45, the middle is 44 once all have moved
  const moved = trade("median", "moved")!;
  assert.deepEqual([moved.count, moved.byDelay[0].filled, moved.byDelay[0].toFair[1]], [1, 1, { n: 1, s: -100, ss: 10_000 }]);
  assert.equal(trade("median", "stale"), undefined);

  const sum = summariseFair([parts]);
  const row = sum.trades.find((t) => t.source === "book:pinnacle" && t.kind === "stale")!;
  assert.deepEqual([row.count, row.byDelay[0].filled, row.byDelay[0].toFairCents, row.byDelay[0].toExitCents, row.byDelay[3].filled, row.result], [1, 1, [-1, 5, 5], [-2, 4, 4], 0, { count: 1, meanCents: 49, seCents: null }]);

  // a price that stood apart all game and never moved is "level": two prices that differ, not one that is behind
  const apart = parsePlay(
    game()
      .split("\n")
      .filter((l) => !l.startsWith('["r","pinnacle"'))
      .concat([JSON.stringify(["r", "pinnacle", "a", at(0), at(0) - 80, 5400]), JSON.stringify(["r", "pinnacle", "h", at(0), at(0) - 80, 4800])])
      .join("\n"),
  );
  const level = playWhole(apart, PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES }).fair!.trades.filter((t) => t.source === "book:pinnacle");
  // Pinnacle at 53 from the start, Kalshi offering Denver at 51: 2 under, from the first reading, and neither moved
  // into it. Then Kalshi's own Golden State comes down to 45 against Pinnacle's 47: the venue that moved
  assert.deepEqual(level.map((t) => [t.kind, t.count]), [["level", 1], ["moved", 1]]);

  // the way "weights" is tested only when weights are given
  assert.equal(fair.cells.some((c) => c.source === "weights"), false);
  const weighed = fairOf(parsePlay(game()), playBooks(parsePlay(game())), PLAY_RULES, { ...FAIR_RULES, ways: [...FAIR_RULES.ways, "weights"], weights: { novig: 0 } });
  // Novig left out: the price Kalshi is set against is ProphetX's alone, 6 under at 60 and level from 60.6
  const w = weighed.cells.find((c) => c.source === "weights" && c.target === "kalshi" && c.phase === "play")!;
  assert.deepEqual([w.sums[1].tn, w.sums[1].sx], [1, -600]);
});

test("the two sections of the page: the books beside the venues and the fair price tested, each saying what it stands on", () => {
  const parts = playWhole(parsePlay(game()), PLAY_RULES, { ref: ADDITIVE, fair: FAIR_RULES });
  const books = booksSection(summariseRef([parts], ADDITIVE));
  assert.match(books, /<b>1<\/b> of 1 game in this window holds the sportsbooks' prices/);
  assert.match(books, /half the margin off each price/);
  assert.match(books, /<td class="lbl">Pinnacle<\/td><td>1<\/td><td>1<\/td><td>1<small>too few to read<\/small><\/td><td>1<\/td><td>1<\/td><td>ahead by 3 s<\/td><td>1<\/td><td>ahead by 3 s<\/td><td>1<small>by 3 s<\/small><\/td><td>1 s<\/td><td>0<\/td>/);
  assert.match(books, /<td class="lbl">Pinnacle and Kalshi<\/td><td>1<small>too few to read<\/small><\/td><td>1<\/td><td>0<\/td><td>0<\/td><td>3 s<\/td>/);
  assert.match(books, /Kalshi: moved before 0 of 1, after 1 of 1, in any such window 5%/);
  assert.match(booksSection(undefined), /No game in this window holds a sportsbook price/);
  assert.match(booksSection(summariseRef([{ jumps: [] }])), /No game in this window holds a sportsbook price/);
  const fair = fairSection(summariseFair([parts]));
  assert.match(fair, /<b>1<\/b> game, a moment every 1 s: 191 in play and 0 before the start/);
  assert.match(fair, /<h3>Kalshi's price, in play<\/h3>/);
  assert.match(fair, /<td class="lbl">Pinnacle, margin out<\/td><td>1<small>too few to read<\/small><\/td><td>180<\/td>/);
  assert.match(fair, /The test turned round: Pinnacle's price as the one that moves/);
  assert.match(fair, /<td class="lbl">Pinnacle, margin out<\/td><td>stale: the offer stayed<\/td><td>1<\/td><td>1 of 1<small>too few to read<\/small><\/td>/);
  assert.match(fair, /neither is shown to follow the other/);
  assert.match(fairSection(summariseFair([parts, parts, parts])), /Kalshi follows Pinnacle more than Pinnacle follows Kalshi/);
  assert.match(fairSection(undefined), /No game in this window has been tested yet/);
  // no dash a person would read as a pause anywhere in either
  assert.doesNotMatch(`${books}${fair}`.replace(/<[^>]+>/g, ""), /[–—]/);
});

test("the live engine makes its fair price by the way it is given: the others' middle unless another is named, and a signal says which", () => {
  const head: PlayHead = { ...HEAD, venues: { kalshi: { id: "KX-DEN|KX-GSW", fee: { theta: 0.07 } }, novig: { id: "n", fee: { theta: 0 } }, prophetx: { id: "x", fee: { theta: 0 } } } };
  const run = (fair?: { way: "tight" | "median" | "weights"; weights?: Partial<Record<Venue, number>> }): LiveSignal[] => {
    let now = T0;
    const live = new PlayLive({ now: () => now, minUsd: 0, ...(fair ? { fair } : {}) });
    const events: LiveEvent[] = [];
    live.listen((e) => void events.push(e));
    live.games([head], T0);
    // Kalshi offers Denver at 51. Novig's book is a cent wide around 56; ProphetX's is 12 cents wide around 50
    const books: Array<[Venue, number, number]> = [["kalshi", 4900, 5100], ["novig", 5550, 5650], ["prophetx", 4400, 5600]];
    for (let sec = 0; sec <= 2; sec += 1) {
      now = T0 + sec * S;
      for (const [venue, bid, ask] of books) {
        live.quote(venue, KEY, "away", now, 0, { bid, bidQty: 50_000, ask, askQty: 50_000 });
        live.quote(venue, KEY, "home", now, 0, { bid: 10_000 - ask, bidQty: 50_000, ask: 10_000 - bid, askQty: 50_000 });
        live.read(venue, KEY, now, "p");
      }
    }
    assert.deepEqual((live.health() as { sends: { fair?: unknown } }).sends.fair, fair && fair.way !== "median" ? fair : undefined);
    return events.filter((e): e is LiveSignal => e.type === "signal");
  };
  // the middle of the two others is 53: Kalshi's 51 costs 52.75 with its fee, a quarter of a cent under, and nothing
  // is sent. So it is with the way named as the middle
  assert.deepEqual([run(), run({ way: "median" })], [[], []]);
  // weighted to the tighter book: 1/100 for Novig, 1/1200 for ProphetX. (56/100 + 50/1200) / (1/100 + 1/1200) = 55.54:
  // 2.79 under
  const tight = run({ way: "tight" });
  assert.deepEqual(tight.map((s) => [s.venue, s.side, s.askCents, s.costCents, s.fairCents, s.fairBy, s.edgeCents]), [["kalshi", "away", 51, 52.75, 55.54, "tight", 2.79]]);
  // by name, ProphetX at a tenth of Novig: (56 + 5) / 1.1 = 55.45, 2.7 under
  assert.deepEqual(run({ way: "weights", weights: { prophetx: 0.1 } }).map((s) => [s.fairCents, s.fairBy, s.edgeCents]), [[55.45, "weights", 2.7]]);

  // the setting: unset is the middle, a way by name, and what does not read is said and the middle used
  assert.deepEqual([liveSendsFrom({}).fair, liveSendsFrom({}).note], [undefined, null]);
  assert.deepEqual(liveSendsFrom({ PLAY_FAIR: "keen" }).fair, { way: "keen" });
  assert.deepEqual(liveSendsFrom({ PLAY_FAIR: "median" }).fair, undefined);
  assert.deepEqual(liveSendsFrom({ PLAY_FAIR: "weights", PLAY_FAIR_WEIGHTS: "kalshi:3,novig:1" }).fair, { way: "weights", weights: { kalshi: 3, novig: 1 } });
  const wrong = liveSendsFrom({ PLAY_FAIR: "sharpest" });
  assert.deepEqual([wrong.fair, /PLAY_FAIR must be one of median, mean, tight, fresh, keen, weights: median is used/.test(wrong.note ?? "")], [undefined, true]);
  const none = liveSendsFrom({ PLAY_FAIR: "weights", PLAY_FAIR_WEIGHTS: "kalshi:0" });
  assert.deepEqual([none.fair, /PLAY_FAIR_WEIGHTS does not read/.test(none.note ?? "")], [undefined, true]);
});
