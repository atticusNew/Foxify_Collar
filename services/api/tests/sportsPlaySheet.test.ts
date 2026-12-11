/**
 * The play sheet (playSheet.ts), each figure worked by hand beside it.
 *
 * Units: hundredths of a contract, hundredths of a cent, micro-dollars; a season's bars are
 * whole cents. Kalshi's taker fee is 7% of p(1 - p) and its maker's 1.75%, each up to a
 * hundredth of a cent; Polymarket US is given 11% to take and nothing to rest.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { loadPlayHistoryBars, type ClubBars, type HistoryGame } from "../src/sportsVenues/playHistory";
import {
  SHEET_RULE,
  bracketOf,
  forecastOf,
  gradeRow,
  runBracket,
  seasonCell,
  seasonPositions,
  sheetOf,
  sheetRowsOf,
  sheetTable,
  sheetText,
  type SheetFees,
} from "../src/sportsVenues/playSheet";
import type { Game, SideQuote } from "../src/sportsVenues/types";

const KALSHI: SheetFees = { taker: { theta: 0.07 }, live: { theta: 0.07 }, maker: { theta: 0.0175 } };

/** A club's market from rows of [bid, bid's high, offer, trades' high], the first row ending at the scheduled start. */
const club = (rows: [number, number, number, number][], from = 0): ClubBars => ({
  from,
  bid: rows.map((r) => r[0]),
  bidHigh: rows.map((r) => r[1]),
  ask: rows.map((r) => r[2]),
  askLow: rows.map((r) => r[2]),
  tradeHigh: rows.map((r) => r[3]),
  tradeLow: rows.map((r) => r[3]),
  holes: [],
});

test("the bracket of a price: the second order rests at the first price whose maker's fee still brings the stake back, and the stop at the lowest whose sale loses no more than the share", () => {
  // bought at 40: the fee is 7% x 0.40 x 0.60 = 1.68, so a contract costs 41.68
  const b = bracketOf(4000, KALSHI, SHEET_RULE);
  assert.equal(b.cost, 4168);
  // a quarter of the win riding needs 41.68 / (1 - 0.25 x 0.5832) = 48.79 a contract sold.
  // At 49 the maker's fee is 1.75% x 0.49 x 0.51 = 0.4373, up to 0.44: 48.56, short. At 50 it is 0.4375, up to 0.44: 49.56.
  assert.deepEqual([b.sell, b.sellNet], [5000, 4956]);
  assert.equal(b.sold, 4168 / 4956);
  // a quarter of the stake gone leaves 31.26. Sold at 32 the taker's fee is 1.5232, up to 1.53: 30.47, short. At 33 it is 1.5477, up to 1.55: 31.45.
  assert.deepEqual([b.stop, b.stopNet], [3300, 3145]);
  // the stop is brought down to sit clear of the bid, and is none when that leaves no price
  assert.equal(bracketOf(4000, KALSHI, SHEET_RULE, 100, 3050).stop, 3000);
  assert.equal(bracketOf(4000, KALSHI, SHEET_RULE, 100, 3600).stop, 3300);
  assert.equal(bracketOf(800, KALSHI, SHEET_RULE, 100, 50).stop, null);
  // no stop asked for, and nothing kept: no orders at all
  assert.deepEqual([bracketOf(4000, KALSHI, { keep: 0.25, stop: 0 }).stop, bracketOf(4000, KALSHI, { keep: 0, stop: 0 }).sell], [null, null]);
  // at 97 no price under $1 brings the stake back with three quarters of the win riding
  assert.equal(bracketOf(9700, KALSHI, { keep: 0.75, stop: 0 }).sell, null);
});

test("the bracket on a market's bars: the second order when the bid got there or a trade printed over it, the stop at the bid a minute ends on and only on a real book, the stop when one minute holds both", () => {
  const b = bracketOf(4000, KALSHI, SHEET_RULE);
  const start: [number, number, number, number] = [39, 39, 40, 40];
  // the bid's high reaches 50 in the second minute after the start: the stake is back, and 1 - 41.68 / 49.56 of each contract rides
  const fired = runBracket(club([start, [45, 46, 46, 46], [48, 50, 49, 49]]), 0, b, KALSHI, true);
  assert.deepEqual([fired.end, fired.minutes], ["fired", 2]);
  assert.equal(fired.made, ((1 - 4168 / 4956) * 10_000) / 4168);
  assert.equal(runBracket(club([start, [48, 50, 49, 49]]), 0, b, KALSHI, false).made, 0);
  assert.equal(runBracket(club([start, [48, 50, 49, 49]]), 0, b, KALSHI, null).made, null);
  // a trade over the level counts, one at it does not
  assert.equal(runBracket(club([start, [48, 49, 50, 51]]), 0, b, KALSHI, true).end, "fired");
  assert.equal(runBracket(club([start, [48, 49, 50, 50]]), 0, b, KALSHI, true).end, "neither");
  // the minute ends with the bid at 30, under the stop of 33: sold at 30, whose fee is 7% x 0.30 x 0.70 = 1.47, so 28.53 of 41.68 comes back
  const stopped = runBracket(club([start, [36, 39, 37, 37], [30, 36, 31, 31]]), 0, b, KALSHI, true);
  assert.deepEqual([stopped.end, stopped.minutes, stopped.made], ["stopped", 2, 2853 / 4168 - 1]);
  // a book with the offer 7 over the bid is not one to sell into: the stop waits for the next real one
  const waited = runBracket(club([start, [30, 36, 37, 0], [28, 30, 29, 29]]), 0, b, KALSHI, false);
  assert.deepEqual([waited.end, waited.minutes], ["stopped", 2]);
  // no bid at all is not a bid under the stop
  assert.equal(runBracket(club([start, [0, 0, 100, 0]]), 0, b, KALSHI, false).end, "neither");
  // one minute with the bid's high at 50 and its end at 30 is counted as the stop
  assert.equal(runBracket(club([start, [30, 50, 31, 50]]), 0, b, KALSHI, true).end, "stopped");
  // neither reached: the whole win, or the whole stake
  assert.deepEqual([runBracket(club([start, [41, 41, 42, 42]]), 0, b, KALSHI, true).made, runBracket(club([start, [41, 41, 42, 42]]), 0, b, KALSHI, false).made], [10_000 / 4168 - 1, -1]);
});

/** A season of `n` games: the away club offered at 40 and the home at 61, each with the rows given after its start. */
function season(n: number, away: (i: number) => [number, number, number, number][], home: (i: number) => [number, number, number, number][], winner: (i: number) => "away" | "home"): HistoryGame[] {
  return Array.from({ length: n }, (_, i) => ({
    key: `KXNFLGAME-G${i}`,
    league: "NFL" as const,
    startMs: 1_760_000_000_000 + i * 86_400_000,
    winner: winner(i),
    clubs: { away: club([[39, 39, 40, 40], ...away(i)]), home: club([[60, 60, 61, 61], ...home(i)]) },
  }));
}

test("the season beside a price: the clubs bought near it, each run at its own price, with what the bracket did for those that lost and those that won", () => {
  // 40 games. The away club, bought at 40: in the first 30 its second order at 50 is reached, in the last 10 it ends a minute at 30. It wins the even games.
  const games = season(
    40,
    (i) => (i < 30 ? [[48, 50, 49, 49]] : [[30, 36, 31, 31]]),
    () => [[60, 60, 61, 61]],
    (i) => (i % 2 === 0 ? "away" : "home"),
  );
  // a game of another league, one with no winner and one whose home club has no real offer at the start are left out
  const others: HistoryGame[] = [
    { ...games[0], key: "KXNBAGAME-X", league: "NBA" },
    { ...games[0], key: "KXNFLGAME-TIE", winner: null },
    { ...games[0], key: "KXNFLGAME-WIDE", clubs: { away: games[0].clubs.away, home: club([[60, 60, 66, 61]]) } },
  ];
  const positions = seasonPositions([...games, ...others], "NFL");
  assert.equal(positions.length, 80);
  const cell = seasonCell(positions, 41, KALSHI, SHEET_RULE);
  assert.ok(cell);
  // within 7 cents of 41 are the 40 away clubs alone
  assert.deepEqual([cell.clubs, cell.games, cell.fired, cell.stopped, cell.neither, cell.firedMinutes], [40, 40, 0.75, 0.25, 0, 1]);
  // the give or take of 0.75 over 40 games: the root of 0.75 x 0.25 / 40
  assert.equal(cell.firedSe, 0.0685);
  // each stop sold at 30 for 28.53 of 41.68: 31.55% of the stake
  assert.deepEqual([cell.stopLoss, cell.stopWorst, cell.worst], [0.3155, 0.3155, -0.3155]);
  // of the 20 that lost, 15 had the stake back and 5 were stopped: -0.3155 x 5 / 20. Of the 20 that won, 15 made 0.3815 and 5 lost 0.3155.
  const rode = ((1 - 4168 / 4956) * 10_000) / 4168;
  assert.equal(cell.whenLost, -0.0789);
  assert.equal(cell.whenWon, Math.round(((15 * rode - 5 * (1 - 2853 / 4168)) / 20) * 10_000) / 10_000);
  // held with no order: half win 58.32 on 41.68, half lose it all
  assert.equal(cell.heldMean, Math.round(((10_000 / 4168 - 1 - 1) / 2) * 10_000) / 10_000);
  // fewer than thirty games near a price: nothing is said
  assert.equal(seasonCell(positions.slice(0, 40), 41, KALSHI, SHEET_RULE), null);
  assert.equal(seasonCell(positions, 20, KALSHI, SHEET_RULE), null);
  // every club at once, and the same bought at the bid by an order left resting: 39 and the maker's fee of 1.75% x 0.39 x 0.61 = 0.42
  assert.equal(seasonCell(positions, null, KALSHI, SHEET_RULE)?.clubs, 80);
  const table = sheetTable(positions, [["kalshi", KALSHI]], SHEET_RULE);
  assert.deepEqual(table.map((t) => `${t.bought} ${t.rule.keep} ${t.rule.stop}`), ["offer 0.25 0.25", "offer 0.25 0.5", "offer 0.25 0", "offer 0.1 0.25", "offer 0.5 0.5", "offer 0 0", "bid 0.25 0.25"]);
  // with no order at all every club is held to the end
  assert.deepEqual([table[5].cell.fired, table[5].cell.neither], [0, 1]);
});

const quote = (bidCents: number, askCents: number, qty = 5000): SideQuote => ({ bidCents, askCents, bidQty: qty, askQty: qty });
const GAME: Game = {
  key: "nfl:DEN:NYJ:2026-12-13",
  league: "nfl",
  awayCode: "DEN",
  homeCode: "NYJ",
  awayName: "Denver Broncos",
  homeName: "New York Jets",
  startsAt: "2026-12-13T18:00:00.000Z",
  startSource: "venue",
  listings: [
    { venue: "kalshi", id: "KXNFLGAME-26DEC13DENNYJ-DEN|KXNFLGAME-26DEC13DENNYJ-NYJ", away: quote(39, 40), home: quote(60, 61, 3), feeTheta: 0.07, awayName: "Denver", homeName: "New York J" },
    { venue: "polymarket_us", id: "aec-nfl-den-nyj-2026-12-13", away: quote(39.5, 39.75), home: quote(60.25, 60.5), feeTheta: 0.11, awayName: "Broncos", homeName: "Jets" },
    // a venue no order can be placed on is not looked at, however cheap
    { venue: "novig", id: "n", away: quote(30, 31), home: quote(55, 56), feeTheta: 0, awayName: "Broncos", homeName: "Jets" },
  ],
};
const NOW = Date.parse("2026-12-11T23:00:00.000Z");
const OPTS = { nowMs: NOW, league: "NFL" as const, stake: 500_000_000, tradable: ["kalshi", "polymarket_us"] as const };

test("a club's row: bought where a contract costs least with the fee, the second order sized to bring back all that was spent, the stop's loss, and a resting bid where it is cheaper", () => {
  const [den, nyj] = sheetRowsOf(GAME, OPTS);
  // DEN: Kalshi 40 + 1.68 = 41.68. Polymarket US 39.75 + 11% x 0.3975 x 0.6025 = 39.75 + 2.6344, up to 2.64 = 42.39. Kalshi.
  assert.deepEqual([den.code, den.venue, den.ask, den.bracket.cost, den.ticker], ["DEN", "kalshi", 4000, 4168, "KXNFLGAME-26DEC13DENNYJ-DEN"]);
  // $500 buys 1,199 whole contracts at 41.68: $499.74
  assert.deepEqual([den.qty, den.spent], [119_900, 499_743_200]);
  // 499.7432 / 0.4956 = 1,008.4: 1,009 sold at 50 bring it all back, and 190 ride
  assert.deepEqual([den.sellQty, den.riding], [100_900, 19_000]);
  // 1,009 x 49.56 - 499.7432 + 190 x $1
  assert.equal(den.winAfterFired, 100_900 * 4956 - 499_743_200 + 19_000 * 10_000);
  // the stop at 33 sits clear of the bid of 39: 1,199 sold for 31.45 each
  assert.deepEqual([den.bracket.stop, den.lossAtStop], [3300, 499_743_200 - 119_900 * 3145]);
  assert.equal(den.winHeld, 119_900 * 10_000 - 499_743_200);
  // a bid left resting: Kalshi 39 + 1.75% x 0.39 x 0.61 = 0.4163, up to 0.42 = 39.42; Polymarket US 39.5 and nothing. Kalshi, 2.26 a contract less.
  assert.deepEqual([den.rest?.venue, den.rest?.bid, den.rest?.cost, den.rest?.saves], ["kalshi", 3900, 3942, 226]);
  // NYJ: Kalshi 61 + 7% x 0.61 x 0.39 = 1.6653, up to 1.67 = 62.67. Polymarket US 60.5 + 11% x 0.605 x 0.395 = 2.6287, up to 2.63 = 63.13. Kalshi, whose best offer shows 3 contracts.
  assert.deepEqual([nyj.code, nyj.venue, nyj.bracket.cost, nyj.shown, nyj.against], ["NYJ", "kalshi", 6267, 300, "Denver Broncos"]);
  // no season given: none beside the row
  assert.equal(den.season, null);
  // a stake too small for one contract, and a club nobody offers: no row
  assert.equal(sheetRowsOf(GAME, { ...OPTS, stake: 300_000 }).length, 0);
  assert.equal(sheetRowsOf({ ...GAME, listings: [{ ...GAME.listings[0], away: quote(39, 0) }] }, OPTS).map((r) => r.code).join(), "NYJ");
});

test("the forecast: what the chances of the second orders come to, and the chance that every one fills", () => {
  // two orders at a half each: 1 expected, the root of 0.25 + 0.25 = 0.7 either way, both in a quarter of weeks
  assert.deepEqual(forecastOf([0.5, 0.5]), { games: 2, expected: 1, giveOrTake: 0.7, all: 0.25 });
  assert.deepEqual(forecastOf([0.9, 0.8, 0.5]), { games: 3, expected: 2.2, giveOrTake: 0.7, all: 0.36 });
});

test("the sheet: the games still to start, every club ranked by the season's share of second orders first, a forecast of each game's surer club and of its other, and words with no pick in them", () => {
  // the away club's second order is reached in 30 of 40 games; the home club's, bought at 61, in 10 of 40 and stopped in the rest
  const games = season(
    40,
    (i) => (i < 30 ? [[48, 50, 49, 49]] : [[30, 36, 31, 31]]),
    (i) => (i < 10 ? [[70, 72, 71, 71]] : [[40, 55, 41, 41]]),
    (i) => (i % 2 === 0 ? "away" : "home"),
  );
  const positions = seasonPositions(games, "NFL");
  const begun: Game = { ...GAME, key: "nfl:KC:CIN:2026-12-11", startsAt: "2026-12-11T22:00:00.000Z" };
  const nba: Game = { ...GAME, key: "nba:DEN:NYK:2026-12-13", league: "nba" };
  const sheet = sheetOf([GAME, begun, nba], { ...OPTS, positions });
  // a game already started and a game of another league are not on it
  assert.deepEqual(sheet.rows.map((r) => `${r.game} ${r.code}`), ["nfl:DEN:NYJ:2026-12-13 DEN", "nfl:DEN:NYJ:2026-12-13 NYJ"]);
  assert.deepEqual(sheet.rows.map((r) => r.season?.fired), [0.75, 0.25]);
  assert.deepEqual(sheet.forecast, { surer: { games: 1, expected: 0.8, giveOrTake: 0.4, all: 0.75 }, other: { games: 1, expected: 0.3, giveOrTake: 0.4, all: 0.25 } });
  assert.deepEqual([sheet.season?.games, sheet.season?.clubs, sheet.season?.table.length], [40, 80, 8]);
  // the last two rows of the table are the rule bought by a resting bid on each venue an order can be placed on
  assert.deepEqual(sheet.season?.table.slice(-2).map((t) => `${t.bought} ${t.venue}`), ["bid kalshi", "bid polymarket_us"]);
  const text = sheetText(sheet);
  assert.match(text, /^THE PLAY SHEET: NFL, 1 game still to start, read 2026-12-11T23:00:00\.000Z$/m);
  assert.match(text, /No pick is given/);
  assert.match(text, /Taking in each of 1 games the club ranked higher here: 0\.8 second orders expected to fill, give or take 0\.4/);
  assert.match(text, /^ 1\. Denver Broncos \(DEN\) against New York Jets, Sun, Dec 13, 1:00 PM New York$/m);
  assert.match(text, /Buy {5}1199 contracts on Kalshi at 40c \(41\.68c each with the fee\): \$499\.74\./);
  assert.match(text, /Second {2}rest a sale of 1009 at 50c on Kalshi\. Filled, the \$499\.74 is back and 190 ride: \$190\.32 if DEN wins, nothing lost if not\./);
  assert.match(text, /Stop {4}if the bid is 33c or less, sell all 1199: -\$122\.66 at that price \(25% of the stake\)/);
  assert.match(text, /Season {2}of 40 clubs in 40 games bought within 7c of this: second order first 75% \(give or take 7%\)/);
  assert.match(text, /The best offer showed only 3: the rest costs more\./);
  assert.match(text, /Cheaper if it fills: a bid left resting at 39c on Kalshi costs 39\.42c, 2\.26c a contract less/);
  assert.doesNotMatch(text, /[\u2013\u2014]|undefined|NaN/);
  // with no season: the rows in the order of the games, and no forecast
  const bare = sheetOf([GAME], OPTS);
  assert.deepEqual([bare.season, bare.forecast, bare.rows.length], [null, null, 2]);
  assert.match(sheetText(bare), /Season {2}too few games like it to say\./);
});

test("a row graded on its game's bars: the row's own prices, from the first bar on, against the winner", () => {
  const [den] = sheetRowsOf(GAME, OPTS);
  // an hour before the start to ten minutes after: the bid's high reaches 50 in the fourth bar
  const up = club([[39, 39, 40, 40], [40, 41, 41, 41], [44, 45, 45, 45], [49, 50, 50, 50]], -60);
  const fired = gradeRow(den, up, false);
  assert.deepEqual([fired.end, fired.minutes, fired.made, fired.held, fired.said], ["fired", 4, 0, -499_743_200, null]);
  // the same and the club wins: the 190 left riding, less what the 1,199 sold to the exact stake would have left short
  assert.equal(gradeRow(den, up, true).made, Math.round((((1 - 4168 / 4956) * 10_000) / 4168) * 499_743_200));
  // the first bar already under the stop: sold at its bid of 30 for 28.53
  const down = gradeRow(den, club([[30, 31, 31, 31]], -60), null);
  assert.deepEqual([down.end, down.made, down.held], ["stopped", Math.round((2853 / 4168 - 1) * 499_743_200), null]);
  // nothing reached and the winner not known yet
  assert.deepEqual([gradeRow(den, club([[39, 39, 40, 40]], -60), null).end, gradeRow(den, club([[39, 39, 40, 40]], -60), null).made], ["neither", null]);
});

test("the season shipped with the code: every NFL club ends one of the three ways, and a nearer stop is reached first more often than a further one", () => {
  const bars = loadPlayHistoryBars();
  assert.ok(bars, "playHistorySeed/bars.json.gz");
  const positions = seasonPositions(bars.games, "NFL");
  assert.ok(positions.length >= 280 && positions.length % 2 === 0, `${positions.length} clubs`);
  const near = seasonCell(positions, null, KALSHI, { keep: 0.25, stop: 0.25 });
  const far = seasonCell(positions, null, KALSHI, { keep: 0.25, stop: 0.5 });
  const none = seasonCell(positions, null, KALSHI, { keep: 0.25, stop: 0 });
  assert.ok(near && far && none);
  for (const c of [near, far, none]) assert.ok(Math.abs(c.fired + c.stopped + c.neither - 1) < 0.001);
  assert.ok(near.stopped > far.stopped && far.stopped > none.stopped && none.stopped === 0);
  assert.ok(near.fired < far.fired && far.fired < none.fired);
  // a club that went on to lose loses less with the orders than the whole stake, and one that went on to win makes less than held
  assert.ok((near.whenLost as number) > -0.5 && (near.whenWon as number) < near.heldMean + 1);
});
