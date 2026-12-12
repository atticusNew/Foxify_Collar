/**
 * The play history: Kalshi's one-minute bars as they are read, a game laid out by the minute,
 * the three tables (is the price a fair chance, how often a level is reached, how prices move
 * in play) on small games made by hand where the right answer is plain, the two files the
 * record ships as, and the shipped tables against the shipped bars.
 *
 * Run: npx tsx --test tests/sportsPlayHistory.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { KALSHI_GAMES_PATH } from "../src/sportsVenues/kalshiRecord";
import { KALSHI_LEAGUES, kalshiFactsOfGamesFile, kalshiGamesFileOf, kalshiWinner, type KalshiGameFacts, type KalshiLeague, type KalshiMarket } from "../src/sportsVenues/kalshiTape";
import {
  CALIBRATION_MINUTES,
  HISTORY_LEAGUES,
  HISTORY_RUN_MAX_MIN,
  PLAY_HISTORY_BARS_PATH,
  PLAY_HISTORY_TABLES_PATH,
  PLAY_HISTORY_VERSION,
  REACH_ENTRIES,
  REACH_MIN_GAMES,
  REACH_RULES,
  barLine,
  barOfLine,
  calibrationOf,
  clubBarsOf,
  entryRows,
  kalshiBarOf,
  loadPlayHistoryBars,
  loadPlayHistoryTables,
  midAt,
  movesOf,
  playHistoryBarsFile,
  playHistoryBarsOfFile,
  playHistoryStepsBack,
  playHistoryTablesFile,
  playHistoryTablesOf,
  playHistoryTablesOfFile,
  reachFrom,
  reachLevel,
  reachOf,
  reachOfBars,
  reachTableOf,
  samePlayHistory,
  type ClubBars,
  type HistoryGame,
  type KalshiBar,
  type PlayHistoryBars,
} from "../src/sportsVenues/playHistory";
import { PLAY_HISTORY_OLDER_GAMES_PATH, historyFactsOf, historyGameOf, historyStanding, olderEventsOf } from "../src/sportsVenues/playHistoryGames";
import type { Side } from "../src/sportsVenues/types";

/** Nov 16, 2026, 8:00 PM EST, in seconds */
const START_S = Date.UTC(2026, 10, 17, 1, 0) / 1000;
const EVENT = "KXNBAGAME-26NOV16LALBOS";

/** a row of a club: bid and offer at the minute's end, and what was different inside it */
type Row = [bid: number, ask: number, inside?: { bidHigh?: number; askLow?: number; hi?: number; lo?: number }];
/** a club's market from a minute on, a row a minute, with no hole */
const club = (from: number, rows: Row[]): ClubBars => ({
  from,
  bid: rows.map((r) => r[0]),
  bidHigh: rows.map((r) => r[2]?.bidHigh ?? r[0]),
  ask: rows.map((r) => r[1]),
  askLow: rows.map((r) => r[2]?.askLow ?? r[1]),
  tradeHigh: rows.map((r) => r[2]?.hi ?? 0),
  tradeLow: rows.map((r) => r[2]?.lo ?? 0),
  holes: [],
});
const steady = (n: number, bid: number, ask: number): Row[] => Array.from({ length: n }, (): Row => [bid, ask]);
/** a market with an empty book throughout: it has no mid, so nothing is counted on it */
const dark = (from: number, n: number): ClubBars => club(from, steady(n, 0, 100));
let made = 0;
const game = (winner: Side | null, home: ClubBars, away: ClubBars = dark(home.from, home.bid.length), league: KalshiLeague = "NBA"): HistoryGame => ({ key: `${EVENT}-${(made += 1)}`, league, startMs: START_S * 1000, winner, clubs: { away, home } });

const dollars = (cents: number): string => (cents / 100).toFixed(4);
/** a bar as the list of recent markets writes it, or as the list of older ones does */
const raw = (minute: number, bid: number, ask: number, inside: { bidHigh?: number; askLow?: number; hi?: number; lo?: number } = {}, older = false): unknown => {
  const name = (field: string): string => (older ? field : `${field}_dollars`);
  const side = (close: number, high: number, low: number): Record<string, string> => ({ [name("open")]: dollars(close), [name("high")]: dollars(high), [name("low")]: dollars(low), [name("close")]: dollars(close) });
  return {
    end_period_ts: START_S + minute * 60,
    yes_bid: side(bid, inside.bidHigh ?? bid, bid),
    yes_ask: side(ask, ask, inside.askLow ?? ask),
    price: inside.hi ? { ...side(inside.hi, inside.hi, inside.lo ?? inside.hi), [name("previous")]: dollars(inside.hi) } : { [name("previous")]: dollars(ask) },
    [older ? "volume" : "volume_fp"]: inside.hi ? "12.00" : "0.00",
  };
};
const bar = (minute: number, bid: number, ask: number, inside: { bidHigh?: number; askLow?: number; hi?: number; lo?: number } = {}): KalshiBar => kalshiBarOf(raw(minute, bid, ask, inside)) as KalshiBar;

test("a bar of either list: the bid and offer at the minute's end, the bid's high, the offer's low, the trades' high and low, and what stands for none", () => {
  const want = { t: START_S + 60, bid: 5600, bidHigh: 5800, ask: 5700, askLow: 5500, tradeHigh: 5800, tradeLow: 5500 };
  assert.deepEqual(kalshiBarOf(raw(1, 56, 57, { bidHigh: 58, askLow: 55, hi: 58, lo: 55 })), want);
  // the list of older markets writes `close` where the recent one writes `close_dollars`
  assert.deepEqual(kalshiBarOf(raw(1, 56, 57, { bidHigh: 58, askLow: 55, hi: 58, lo: 55 }, true)), want);
  // a minute with no trade, and a book with nothing on either side: no bid is 0, no offer is a whole dollar
  assert.deepEqual(kalshiBarOf(raw(2, 56, 57)), { t: START_S + 120, bid: 5600, bidHigh: 5600, ask: 5700, askLow: 5700, tradeHigh: 0, tradeLow: 0 });
  assert.deepEqual(kalshiBarOf(raw(3, 0, 100, { bidHigh: 99, askLow: 1 })), { t: START_S + 180, bid: 0, bidHigh: 9900, ask: 10_000, askLow: 100, tradeHigh: 0, tradeLow: 0 });
  assert.deepEqual(kalshiBarOf({ end_period_ts: START_S }), { t: START_S, bid: 0, bidHigh: 0, ask: 10_000, askLow: 10_000, tradeHigh: 0, tradeLow: 0 });
  for (const bad of [null, {}, { end_period_ts: "soon" }, { end_period_ts: 0 }, { end_period_ts: 1.5 }]) assert.equal(kalshiBarOf(bad), null, JSON.stringify(bad));

  // the line the build keeps of a bar, and back
  assert.equal(barLine(want), `${START_S + 60},5600,5800,5700,5500,5800,5500`);
  assert.deepEqual(barOfLine(barLine(want)), want);
  for (const torn of ["", "1,2,3", `${START_S},5600,5800,5700,5500,5800`, `0,5600,5800,5700,5500,5800,5500`, `${START_S},5600,5800,5700,5500,5800,10001`, `${START_S},5600,x,5700,5500,5800,5500`]) assert.equal(barOfLine(torn), null, torn);
});

test("a market by the minute: minute 0 ends at the scheduled start, a minute with no bar is a hole filled from the minute before, and nothing is kept from before the lead", () => {
  const c = clubBarsOf(
    [
      bar(-61, 40, 41),
      bar(-60, 50, 51),
      bar(-59, 51, 52, { bidHigh: 53, askLow: 51, hi: 53, lo: 51 }),
      // no bar for minutes -58 and -57
      bar(-56, 54, 56),
      // two bars of one minute: the later given stands
      bar(-55, 1, 2),
      bar(-55, 55, 56),
    ],
    START_S,
  ) as ClubBars;
  assert.deepEqual(c, {
    from: -60,
    bid: [50, 51, 51, 51, 54, 55],
    bidHigh: [50, 53, 51, 51, 54, 55],
    ask: [51, 52, 52, 52, 56, 56],
    askLow: [51, 51, 52, 52, 56, 56],
    tradeHigh: [0, 53, 0, 0, 0, 0],
    tradeLow: [0, 51, 0, 0, 0, 0],
    holes: [2, 3],
  });
  assert.deepEqual([midAt(c, -60), midAt(c, -58), midAt(c, -56), midAt(c, -61), midAt(c, -54)], [50.5, 51.5, 55, null, null]);
  // a market that opened late starts where its bars do
  assert.equal(clubBarsOf([bar(-3, 50, 51), bar(0, 50, 51)], START_S)?.from, -3);
  assert.equal(clubBarsOf([], START_S), null);
  assert.equal(clubBarsOf([bar(-90, 50, 51)], START_S), null);
  // an offer too far over the bid has no mid
  assert.deepEqual([midAt(club(0, [[50, 54]]), 0), midAt(club(0, [[50, 55]]), 0), midAt(club(0, [[0, 100]]), 0), midAt(club(0, [[99, 100]]), 0)], [52, null, null, 99.5]);
});

const facts = (over: Partial<NonNullable<KalshiGameFacts["game"]>> = {}, won: [boolean | null, boolean | null] = [false, true]): KalshiGameFacts => ({
  event: EVENT,
  league: "NBA",
  markets: [
    { ticker: `${EVENT}-LAL`, won: won[0], qty: 100 },
    { ticker: `${EVENT}-BOS`, won: won[1], qty: 100 },
  ],
  game: { scheduleId: "401", startMs: START_S * 1000, tickers: { away: `${EVENT}-LAL`, home: `${EVENT}-BOS` }, names: { away: "Los Angeles Lakers", home: "Boston Celtics" }, final: true, winner: "home", ...over },
});

test("the leagues of the history are Kalshi's, with all of them together last", () => {
  assert.deepEqual(HISTORY_LEAGUES, [...KALSHI_LEAGUES, "ALL"]);
});

test("a game of the games file: read when the schedule bears it out, a tie read with no winner, and left out when a market has no bars, ran on, or has none after the start", () => {
  const bars: Record<string, KalshiBar[]> = { [`${EVENT}-LAL`]: [bar(-60, 39, 40), bar(0, 39, 40), bar(150, 0, 1)], [`${EVENT}-BOS`]: [bar(-60, 60, 61), bar(0, 60, 61), bar(150, 99, 100)] };
  const of = (ticker: string): KalshiBar[] => bars[ticker] ?? [];
  const g = historyGameOf(facts(), of) as HistoryGame;
  assert.deepEqual({ key: g.key, league: g.league, startMs: g.startMs, winner: g.winner }, { key: EVENT, league: "NBA", startMs: START_S * 1000, winner: "home" });
  assert.deepEqual([g.clubs.home.from, g.clubs.home.bid.length, g.clubs.home.holes.length, midAt(g.clubs.home, 0), midAt(g.clubs.away, 149), midAt(g.clubs.home, 150)], [-60, 211, 208, 60.5, 39.5, 99.5]);

  // a tie: the schedule has it as final with no winner and Kalshi paid neither club $1
  assert.equal(historyStanding(facts({ winner: null }, [null, null])), "asked");
  assert.equal((historyGameOf(facts({ winner: null }, [null, null]), of) as HistoryGame).winner, null);

  assert.equal(historyGameOf({ ...facts(), game: null }, of), "noStart");
  assert.equal(historyGameOf(facts({ final: false, winner: null }), of), "notBorneOut");
  assert.equal(historyGameOf(facts({ winner: "away" }), of), "notBorneOut");
  assert.equal(historyGameOf(facts({ winner: null }), of), "notBorneOut");
  assert.equal(historyGameOf(facts(), (t) => (t.endsWith("LAL") ? [] : of(t))), "noBars");
  // still trading twelve hours after the scheduled start: it was not played when the schedule says
  assert.equal(historyGameOf(facts(), (t) => (t.endsWith("LAL") ? [...of(t), bar(HISTORY_RUN_MAX_MIN, 0, 1)] : of(t))), "ranOn");
  assert.equal(historyGameOf(facts(), (t) => (t.endsWith("BOS") ? [bar(-60, 60, 61), bar(0, 60, 61)] : of(t))), "thin");
});

test("the older games: the events of the older list the games file does not hold, inside the days asked for, and two games files read as one", () => {
  const pair = (event: string, a: string, b: string): [KalshiMarket, KalshiMarket] => [
    { ticker: `${event}-${a}`, won: true, qty: 100 },
    { ticker: `${event}-${b}`, won: false, qty: 100 },
  ];
  const listed = new Map(
    [pair("KXNFLGAME-25AUG20KCDEN", "KC", "DEN"), pair("KXNFLGAME-25SEP03KCDEN", "KC", "DEN"), pair("KXNFLGAME-26JAN14KCDEN", "KC", "DEN"), pair("KXNFLGAME-26FEB11KCDEN", "KC", "DEN"), pair("KXNFLGAME-26SEP16KCDEN", "KC", "DEN"), pair("KXNFLGAME-26SEP23KCDEN", "KC", "DEN")].map((m) => [m[0].ticker.slice(0, m[0].ticker.lastIndexOf("-")), m] as const),
  );
  const inFile = (event: string): boolean => event === "KXNFLGAME-26SEP23KCDEN";
  // a day at either end is counted; a game the games file holds is its own, whatever its day
  const taken = olderEventsOf(listed, inFile, "2025-09-03", "2026-01-14");
  assert.deepEqual([[...taken.events.keys()], taken.inGamesFile, taken.outside], [["KXNFLGAME-25SEP03KCDEN", "KXNFLGAME-26JAN14KCDEN"], 1, 3]);
  assert.deepEqual(taken.events.get("KXNFLGAME-25SEP03KCDEN"), pair("KXNFLGAME-25SEP03KCDEN", "KC", "DEN"));
  // no limit at one end, at the other, and at neither
  assert.deepEqual([...olderEventsOf(listed, inFile, "2026-01-15").events.keys()], ["KXNFLGAME-26FEB11KCDEN", "KXNFLGAME-26SEP16KCDEN"]);
  assert.deepEqual([...olderEventsOf(listed, inFile, "", "2025-09-02").events.keys()], ["KXNFLGAME-25AUG20KCDEN"]);
  assert.deepEqual([olderEventsOf(listed, inFile).events.size, olderEventsOf(listed, () => true).events.size, olderEventsOf(new Map(), inFile).outside], [5, 0, 0]);

  // two games files as one: every game once, and an event both hold is the first file's
  const line = (event: string, scheduleId: string): KalshiGameFacts => ({ event, league: "NFL", markets: pair(event, "KC", "DEN"), game: { scheduleId, startMs: START_S * 1000, tickers: { away: `${event}-KC`, home: `${event}-DEN` }, names: { away: "Kansas City", home: "Denver" }, final: true, winner: "away" } });
  const games = kalshiGamesFileOf([line("KXNFLGAME-26SEP23KCDEN", "1"), line("KXNFLGAME-26SEP30KCDEN", "2")]);
  const older = kalshiGamesFileOf([line("KXNFLGAME-25SEP03KCDEN", "3"), line("KXNFLGAME-26SEP23KCDEN", "4")]);
  assert.deepEqual([...historyFactsOf([games, older]).values()].map((g) => [g.event, g.game?.scheduleId]), [["KXNFLGAME-26SEP23KCDEN", "1"], ["KXNFLGAME-26SEP30KCDEN", "2"], ["KXNFLGAME-25SEP03KCDEN", "3"]]);
  assert.deepEqual([historyFactsOf([]).size, historyFactsOf([games]).size, historyFactsOf([older, games]).get("KXNFLGAME-26SEP23KCDEN")?.game?.scheduleId], [0, 2, "4"]);
});

test("the level a rule sets: the lowest whole cent that brings the stake back and leaves the share, and none where an order cannot rest", () => {
  const levels = (p: number): Array<number | null> => REACH_RULES.map((rule) => reachLevel(rule, p));
  assert.deepEqual([...REACH_RULES], ["keep75", "keep50", "keep25", "plus5", "plus10", "plus20"]);
  // from 50 cents: keep three quarters of the win at 80, half at 2p / (1 + p) = 66.7, a quarter at 57.1
  assert.deepEqual(levels(50), [80, 67, 58, 55, 60, 70]);
  assert.deepEqual(levels(30), [64, 47, 37, 35, 40, 50]);
  assert.deepEqual(levels(90), [98, 95, 93, 95, null, null]);
  // from 98, three quarters of the win is only left at 99.5, which is not a price
  assert.deepEqual(levels(98), [null, 99, 99, null, null, null]);
  for (const p of [0, 99, 100, 12.5, -3]) assert.deepEqual(levels(p), [null, null, null, null, null, null], String(p));
  // selling p / L of the position at L brings the stake back; what is left is 1 - p / L of the 1 - p it stood to win
  const kept = (p: number, level: number): number => (1 - p / level) / (1 - p / 100);
  for (let p = 1; p <= 98; p += 1) {
    for (const [rule, share] of [["keep75", 0.75], ["keep50", 0.5], ["keep25", 0.25]] as const) {
      const level = reachLevel(rule, p);
      if (level === null) {
        assert.ok(kept(p, 99) < share, `${rule} from ${p}: 99 would do`);
        continue;
      }
      assert.ok(level > p && level <= 99, `${rule} from ${p}`);
      assert.ok(kept(p, level) >= share - 1e-9, `${rule} from ${p} leaves ${kept(p, level)}`);
      if (level > p + 1) assert.ok(kept(p, level - 1) < share, `${rule} from ${p}: ${level - 1} would do`);
    }
  }
});

test("a level after an entry: reached through when the bid got there or a trade printed over it, touched when a trade printed at it or the offers stood at it, neither otherwise", () => {
  const after = (...rows: Row[]) => reachFrom(club(0, [[50, 51], ...rows]), 0, 60);
  // never reached
  assert.deepEqual(after([52, 53], [58, 59, { bidHigh: 59, hi: 59 }], [40, 41]), { how: "none", minutes: 0 });
  // touched but not passed: a trade at exactly the level, the bid a cent under it
  assert.deepEqual(after([52, 53], [58, 60, { bidHigh: 59, hi: 60, lo: 58 }], [40, 41]), { how: "touched", minutes: 0 });
  // touched: for a whole minute no offer under the level, and nobody bid it
  assert.deepEqual(after([57, 60, { askLow: 60 }]), { how: "touched", minutes: 0 });
  assert.deepEqual(after([57, 62, { askLow: 62 }]), { how: "touched", minutes: 0 });
  // the offer dipped under the level inside the minute: not touched. No offer at all: not touched
  assert.deepEqual(after([57, 60, { askLow: 59 }]), { how: "none", minutes: 0 });
  assert.deepEqual(after([57, 100], [0, 100]), { how: "none", minutes: 0 });
  // reached through: the bid's high at the level, three minutes on
  assert.deepEqual(after([52, 53], [53, 54], [55, 56, { bidHigh: 60 }], [40, 41]), { how: "through", minutes: 3 });
  // reached through: a trade over the level though the bid never got there
  assert.deepEqual(after([55, 57, { hi: 61, lo: 56 }]), { how: "through", minutes: 1 });
  // touched and later reached through is reached through
  assert.deepEqual(after([58, 60, { hi: 60 }], [60, 61]), { how: "through", minutes: 2 });
  // the entry's own minute is not after it
  assert.deepEqual(reachFrom(club(0, [[50, 51, { bidHigh: 70, hi: 70 }], [50, 51]]), 0, 60), { how: "none", minutes: 0 });
  assert.deepEqual(reachFrom(club(0, [[50, 51]]), 0, 60), { how: "none", minutes: 0 });
});

test("calibration: the home club's mid against whether it won, a game counted once, and only a game with a result, a real bid and offer, and a row at that minute", () => {
  const at80 = (winner: Side | null, minutes = 91): HistoryGame => game(winner, club(-60, steady(minutes, 79, 81)));
  const at20 = (winner: Side): HistoryGame => game(winner, club(-60, steady(91, 19, 21)));
  // 80 that always wins and 20 that never does should have been 100 and 0
  const sure = [at80("home"), at80("home"), at80("home", 71), at20("away"), at20("away")];
  const noise = [
    at80(null),
    // an offer ten cents over the bid, a decided game with nothing offered, and an empty book: none has a mid to set against the result
    game("home", club(-60, steady(91, 70, 80))),
    game("home", club(-60, steady(91, 99, 100))),
    game("away", dark(-60, 91)),
  ];
  assert.deepEqual(calibrationOf([...sure, ...noise], 0), {
    minute: 0,
    games: 5,
    brier: 0.04,
    shrink: 1.667,
    shrinkSe: 0.596,
    brierShrunk: 0,
    buckets: [
      { bucket: 20, games: 2, meanPrice: 20, won: 0, se: 0.2828, z: -0.71 },
      { bucket: 80, games: 3, meanPrice: 80, won: 1, se: 0.2309, z: 0.87 },
    ],
  });
  // the game whose market closed ten minutes in is not in the half hour's row
  assert.deepEqual(calibrationOf(sure, 30).buckets.map((b) => [b.bucket, b.games]), [[20, 2], [80, 2]]);
  assert.deepEqual(calibrationOf(sure, -60).games, 5);
  assert.deepEqual(calibrationOf(sure, -61), { minute: -61, games: 0, brier: null, shrink: null, shrinkSe: null, brierShrunk: null, buckets: [] });

  // a fair price: four of five at 80 won. The away club's market is the same game again and is not counted
  const mirror = club(-60, steady(91, 19, 21));
  const fair = [1, 2, 3, 4, 5].map((i) => game(i < 5 ? "home" : "away", club(-60, steady(91, 79, 81)), mirror));
  assert.deepEqual(calibrationOf(fair, 0), { minute: 0, games: 5, brier: 0.16, shrink: 1, shrinkSe: 0.596, brierShrunk: 0.16, buckets: [{ bucket: 80, games: 5, meanPrice: 80, won: 0.8, se: 0.1789, z: 0 }] });
  // a mid of 50 is in the bucket from 50, one of 49.5 in the bucket from 40
  assert.deepEqual(calibrationOf([game("home", club(0, [[49, 51]])), game("home", club(0, [[49, 50]]))], 0).buckets.map((b) => [b.bucket, b.meanPrice]), [[40, 49.5], [50, 50]]);
});

/** minutes -1 to `last` of a club: `at` gives a minute's row, and the minutes it does not are the row before */
function path(last: number, at: Record<number, Row>, first: Row): ClubBars {
  const rows: Row[] = [];
  for (let m = -1; m <= last; m += 1) rows.push(at[m] ?? (rows.length ? [rows[rows.length - 1][0], rows[rows.length - 1][1]] : first));
  return club(-1, rows);
}

test("reach: where an entry is taken, both clubs of one game landing in one bucket, and a game counted once by its first entry there", () => {
  // before the game: the home club offered at 50, the away club at 51, and the market shut nine minutes in so that nothing is entered in play
  const home = path(9, { 4: [60, 61, { bidHigh: 67, hi: 67 }], 8: [98, 99, { bidHigh: 99 }] }, [49, 50]);
  const away = path(9, { 4: [39, 40], 8: [0, 2] }, [50, 51]);
  const both = game("home", home, away);
  assert.deepEqual([entryRows(home, "pre"), entryRows(away, "pre"), entryRows(home, "play")], [[1], [1], []]);
  const t = reachTableOf([both]);
  // the home club got to its 67 in four minutes and won; the away club never got to its 68 and lost: half a game each
  assert.deepEqual(t.pre.keep50, [{ bucket: 50, games: 1, entries: 2, price: 50.5, level: 67.5, through: 0.5, touched: 0, fair: 0.7481, minutes: 4, thenLost: 0, restWon: 0 }]);
  // the home club's 80 was passed on the way to 99, at minute 8
  assert.deepEqual(t.pre.keep75, [{ bucket: 50, games: 1, entries: 2, price: 50.5, level: 80.5, through: 0.5, touched: 0, fair: 0.6273, minutes: 8, thenLost: 0, restWon: 0 }]);
  assert.deepEqual(REACH_ENTRIES.flatMap((e) => REACH_RULES.map((r) => t[e][r].length)), [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);

  // in play: offered at 45 at minute 10, at 46 at minute 20 and at 44 at minute 30, all one bucket. The first is the one counted:
  // its 63 was reached at minute 15, and the club lost. Weighted one third each it would read as reached one time in three.
  const swing = (): ClubBars => path(45, { 0: [40, 50], 10: [44, 45], 15: [50, 51, { bidHigh: 63, hi: 63 }], 16: [45, 46], 30: [43, 44], 40: [1, 2], 45: [0, 100] }, [40, 50]);
  assert.deepEqual([entryRows(swing(), "pre"), entryRows(swing(), "play")], [[], [11, 21, 31]]);
  const once = reachTableOf([game("away", swing())]);
  assert.deepEqual(once.play.keep50, [{ bucket: 40, games: 1, entries: 1, price: 45, level: 63, through: 1, touched: 0, fair: 0.7143, minutes: 5, thenLost: 1, restWon: null }]);
  assert.deepEqual(once.play.plus20, [{ bucket: 40, games: 1, entries: 1, price: 45, level: 65, through: 0, touched: 0, fair: 0.6923, minutes: null, thenLost: null, restWon: 0 }]);
  assert.deepEqual(once.pre.keep50, []);

  // a game with no result is in no cell
  assert.deepEqual(reachTableOf([game("away", swing()), game(null, swing())]), once);
  // an entry in play is not taken once the offer is under 5 or over 95, or with no bid near the offer
  assert.deepEqual(entryRows(path(40, { 10: [3, 4], 20: [95, 96], 30: [80, 95], 40: [94, 95] }, [50, 51]), "play"), [41]);
  // an entry at 90 has no level 10 or 20 cents up to rest at
  const high = reachTableOf([game("home", path(9, { 5: [98, 99] }, [89, 90]))]);
  assert.deepEqual([high.pre.plus5.length, high.pre.plus10.length, high.pre.plus20.length, high.pre.keep75[0].level], [1, 0, 0, 98]);
});

test("reach: a game with a hole in its bars is entered at the hole on the bid and offer carried into it", () => {
  const bars: KalshiBar[] = [];
  // no bar for minute 10 and none from 12 to 19; the bid gets to 80 at minute 25 and the market shuts at 29
  for (let m = -60; m <= 29; m += 1) if (m !== 10 && !(m >= 12 && m <= 19)) bars.push(bar(m, m < 9 ? 49 : m < 25 ? 55 : 80, m < 9 ? 50 : m < 25 ? 56 : 81, m === 25 ? { bidHigh: 80 } : {}));
  const c = clubBarsOf(bars, START_S) as ClubBars;
  assert.deepEqual(c.holes, [70, 72, 73, 74, 75, 76, 77, 78, 79]);
  assert.deepEqual(entryRows(c, "play"), [70, 80]);
  const t = reachTableOf([game("home", c)]);
  // the entry at minute 10 is at the offer carried from minute 9: 56, whose keep50 level is 72
  assert.deepEqual(t.play.keep50, [{ bucket: 50, games: 1, entries: 1, price: 56, level: 72, through: 1, touched: 0, fair: 0.7778, minutes: 15, thenLost: 0, restWon: null }]);
  assert.deepEqual(t.pre.plus5, [{ bucket: 50, games: 1, entries: 1, price: 50, level: 55, through: 1, touched: 0, fair: 0.9091, minutes: 9, thenLost: 0, restWon: null }]);
});

/** thirty games offered at 50 before the start: 12 reach 67 and win, 6 reach 67 and lose, 3 see a trade at 67 and no more, 9 never get near; none has an entry in play */
function thirty(): HistoryGame[] {
  const out: HistoryGame[] = [];
  for (let i = 0; i < 30; i += 1) {
    const at: Record<number, Row> = i < 12 ? { 5: [66, 68, { bidHigh: 67 }], 8: [98, 99, { bidHigh: 99 }] } : i < 18 ? { 5: [66, 68, { bidHigh: 67 }], 8: [1, 2] } : i < 21 ? { 5: [64, 67, { hi: 67 }], 8: [1, 2] } : { 8: [1, 2] };
    out.push(game(i < 12 ? "home" : "away", path(9, at, [49, 50])));
  }
  return out;
}

test("one question of the tables: the bucket the price is in and the rule whose level is nearest, and nothing said of fewer than thirty games", () => {
  const games = thirty();
  const tables = playHistoryTablesOf({ v: PLAY_HISTORY_VERSION, builtAt: "2026-12-11T00:00:00.000Z", listed: 30, left: { noStart: 0, notBorneOut: 0, noBars: 0, ranOn: 0, thin: 0 }, games });
  const keep50 = { games: 30, through: 0.6, touched: 0.1, thenLost: 0.3333, fairShare: 0.7463, minutes: 5, rule: "keep50", bucket: 50, price: 50, level: 67 };
  assert.deepEqual(reachOf(tables, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 67 }), keep50);
  assert.deepEqual(reachOf(tables, { league: "ALL", entry: "pre", priceCents: 50, levelCents: 67 }), keep50);
  // 66 is nearer the two-for-one's 67 than plus10's 60; 62 is nearer 60; 59 is as near keep25's 58 as plus10's 60 and the lower is taken
  assert.equal(reachOf(tables, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 66 })?.rule, "keep50");
  // 60 was passed by the 18 that got to 67 and by the 3 that traded there: 21 of 30, and 9 of those lost
  assert.deepEqual(reachOf(tables, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 62 }), { games: 30, through: 0.7, touched: 0, thenLost: 0.4286, fairShare: 0.8333, minutes: 5, rule: "plus10", bucket: 50, price: 50, level: 60 });
  assert.equal(reachOf(tables, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 59 })?.rule, "keep25");
  // only the winners went on past 67
  assert.deepEqual(reachOf(tables, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 99 }), { games: 30, through: 0.4, touched: 0, thenLost: 0, fairShare: 0.625, minutes: 8, rule: "keep75", bucket: 50, price: 50, level: 80 });
  // no game of that league, no entry in play, and a price or a level a position cannot have
  assert.equal(reachOf(tables, { league: "NFL", entry: "pre", priceCents: 50, levelCents: 67 }), null);
  assert.equal(reachOf(tables, { league: "NBA", entry: "play", priceCents: 50, levelCents: 67 }), null);
  assert.equal(reachOf(tables, { league: "NBA", entry: "pre", priceCents: 30, levelCents: 47 }), null);
  for (const [priceCents, levelCents] of [[0, 67], [99, 99], [50, 50], [50, 40], [50, 100], [Number.NaN, 67]]) assert.equal(reachOf(tables, { league: "NBA", entry: "pre", priceCents, levelCents }), null, `${priceCents} to ${levelCents}`);
  // one game fewer is too few to say
  assert.equal(REACH_MIN_GAMES, 30);
  const fewer = playHistoryTablesOf({ v: PLAY_HISTORY_VERSION, builtAt: "", listed: 29, left: tables.left, games: games.slice(1) });
  assert.equal(fewer.reach.NBA.pre.keep50[0].games, 29);
  assert.equal(reachOf(fewer, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 67 }), null);

  // the same question asked of the bars, for the level itself
  assert.deepEqual(reachOfBars(games, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 67 }), { ...keep50, rule: null });
  // a cent higher only the winners got through; the 6 that were bid 67 had the offer at 68 for the minute, which is a touch
  assert.deepEqual(reachOfBars(games, { league: "ALL", entry: "pre", priceCents: 53, levelCents: 68 }), { games: 30, through: 0.4, touched: 0.2, thenLost: 0, fairShare: 0.7353, minutes: 8, rule: null, bucket: 50, price: 50, level: 68 });
  assert.equal(reachOfBars(games, { league: "NBA", entry: "pre", priceCents: 56, levelCents: 67 }), null);
  assert.equal(reachOfBars(games, { league: "NBA", entry: "pre", priceCents: 56, levelCents: 67 }, 6)?.games, 30);
  assert.equal(reachOfBars(games.slice(1), { league: "NBA", entry: "pre", priceCents: 50, levelCents: 67 }), null);
  assert.equal(reachOfBars(games, { league: "MLB", entry: "pre", priceCents: 50, levelCents: 67 }), null);
  assert.equal(reachOfBars(games, { league: "NBA", entry: "pre", priceCents: 50, levelCents: 50 }), null);
});

/** the home club's mid by the minute, from minute 0: 50.5, up 6 at minute 2, down 12 at minute 9, down to 4 at minute 41 and then decided; it lost */
const moving = (winner: Side | null = "away"): HistoryGame => {
  const rows: Row[] = [];
  const bids: Record<number, number> = { 0: 50, 2: 56, 3: 57, 7: 54, 9: 42, 10: 40, 14: 44 };
  for (let m = 0, bid = 50; m <= 40; m += 1) rows.push([(bid = bids[m] ?? bid), bid + 1]);
  rows.push([3, 5], [0, 2], [0, 100]);
  return game(winner, club(0, rows));
};

test("moves: the size of a minute's change, the moves of 5 and of 10 cents a game has, and what the price did next in the move's own direction", () => {
  // 41 changes counted (the one into minute 42 starts under 5 cents): 34 of nothing, then 1, 2, 3, 4, 6, 12 and 40.5
  assert.deepEqual(movesOf([moving()]), {
    games: 1,
    minutes: 41,
    abs: { p50: 0, p90: 3, p99: 40.5 },
    five: { p50: 3, p90: 3 },
    ten: { p50: 2, p90: 2 },
    // after +6: +1 a minute on, 2 back five on. After -12: 2 further, then 2 back. After -40.5: 3 further, and past the last mid the club paid nothing: 4 further
    after1: { n: 3, mean: 2, se: null },
    after5: { n: 3, mean: 0, se: null },
  });
  // with no result there is nothing to follow the last move to
  assert.deepEqual(movesOf([moving(null)]).after5, { n: 2, mean: -2, se: null });
  // a game's moves are one draw: a second game with one move that came back by 1 moves the mean and gives it an error
  const back = game("home", club(0, [...steady(2, 50, 51), ...steady(40, 56, 57).map((r, i): Row => (i === 0 ? r : [55, 56]))]));
  const two = movesOf([moving(), back]);
  assert.deepEqual([two.games, two.minutes, two.five, two.after1, two.after5], [2, 82, { p50: 1, p90: 3 }, { n: 4, mean: 1.25, se: 1.13 }, { n: 4, mean: -0.25, se: 0.38 }]);
  // the away club's market is not read, a game with too few minutes counted is in no count of moves a game, and nothing gives nothing
  assert.deepEqual(movesOf([game("home", dark(0, 60), club(0, steady(60, 50, 51)))]).minutes, 0);
  assert.deepEqual(movesOf([game("home", club(0, steady(20, 50, 51)))]), { games: 0, minutes: 19, abs: { p50: 0, p90: 0, p99: 0 }, five: { p50: null, p90: null }, ten: { p50: null, p90: null }, after1: { n: 0, mean: null, se: null }, after5: { n: 0, mean: null, se: null } });
  // minutes before the scheduled start are not in play
  assert.equal(movesOf([game("home", club(-60, [...steady(30, 50, 51), ...steady(31, 70, 71), ...steady(40, 70, 71)]))]).five.p50, 0);
});

const record = (games: HistoryGame[]): PlayHistoryBars => ({ v: PLAY_HISTORY_VERSION, builtAt: "2026-12-11T21:00:00.000Z", listed: games.length + 2, left: { noStart: 1, notBorneOut: 0, noBars: 0, ranOn: 1, thin: 0 }, games });

test("the two files: the bars and the tables written and read back the same, another version not read, and a record that goes back on the one in place", () => {
  const rec = record([...thirty(), moving(), game("home", path(45, { 10: [44, 45], 15: [50, 51, { bidHigh: 63, hi: 63 }], 16: [45, 46], 40: [98, 99] }, [40, 41]), undefined, "NHL")]);
  assert.deepEqual(playHistoryBarsOfFile(playHistoryBarsFile(rec)), rec);
  assert.equal(playHistoryBarsOfFile(playHistoryBarsFile({ ...rec, v: PLAY_HISTORY_VERSION + 1 })), null);
  assert.equal(playHistoryBarsOfFile("{"), null);
  assert.equal(playHistoryBarsOfFile(playHistoryBarsFile(rec).replace('"bid","bidHigh"', '"bidHigh","bid"')), null);

  const tables = playHistoryTablesOf(rec);
  assert.deepEqual(tables.coverage.NBA, { games: 31, noResult: 0, firstDay: "2026-11-16", lastDay: "2026-11-16" });
  assert.deepEqual([tables.coverage.NHL.games, tables.coverage.MLB, tables.coverage.ALL.games], [1, { games: 0, noResult: 0, firstDay: "", lastDay: "" }, 32]);
  assert.deepEqual([tables.v, tables.builtAt, tables.listed, tables.left], [PLAY_HISTORY_VERSION, rec.builtAt, 34, rec.left]);
  for (const l of HISTORY_LEAGUES) assert.deepEqual(tables.calibration[l].map((c) => c.minute), [...CALIBRATION_MINUTES[l]], l);
  // its 40 minutes in play before it was decided
  assert.equal(tables.moves.NHL.minutes, 40);
  assert.equal(tables.reach.NHL.play.keep50[0].through, 1);
  // a bucket is a row of numbers in the file and comes back by name
  const body = playHistoryTablesFile(tables);
  assert.ok(body.includes('"reachColumns":["bucket","games","entries","price","level","through","touched","fair","minutes","thenLost","restWon"]') && body.includes("[40,1,1,45,63,1,0,0.7143,5,0,null]"));
  assert.deepEqual(playHistoryTablesOfFile(body), tables);
  assert.equal(playHistoryTablesOfFile(body.replace('"v":1', '"v":2')), null);
  assert.equal(playHistoryTablesOfFile(body.replace('"bucket","games","entries"', '"bucket","entries","games"')), null);
  assert.equal(playHistoryTablesOfFile("not it"), null);

  const dir = mkdtempSync(join(tmpdir(), "play-history-"));
  assert.equal(loadPlayHistoryBars(join(dir, "bars.json.gz")), null);
  assert.equal(loadPlayHistoryTables(join(dir, "tables.json")), null);
  writeFileSync(join(dir, "bars.json.gz"), gzipSync(playHistoryBarsFile(rec)));
  writeFileSync(join(dir, "tables.json"), body);
  assert.deepEqual(loadPlayHistoryBars(join(dir, "bars.json.gz")), rec);
  assert.deepEqual(loadPlayHistoryTables(join(dir, "tables.json")), tables);
  writeFileSync(join(dir, "bars.json.gz"), "not packed");
  assert.equal(loadPlayHistoryBars(join(dir, "bars.json.gz")), null);

  assert.ok(samePlayHistory(tables, { ...tables, builtAt: "later" }));
  assert.ok(!samePlayHistory(tables, playHistoryTablesOf(record(rec.games.slice(1)))));
  const cover = (games: number, firstDay: string, lastDay: string) => ({ ...tables, coverage: { ...tables.coverage, ALL: { ...tables.coverage.ALL, games, firstDay, lastDay } } });
  assert.equal(playHistoryStepsBack(null, tables), null);
  assert.equal(playHistoryStepsBack(cover(1100, "2026-09-11", "2026-11-19"), cover(1140, "2026-09-11", "2026-12-01")), null);
  assert.equal(playHistoryStepsBack(cover(1100, "2026-09-11", "2026-11-19"), cover(1100, "2026-09-11", "2026-11-10")), "it ends on 2026-11-10 and the record in place ends on 2026-11-19");
  assert.equal(playHistoryStepsBack(cover(1100, "2026-09-11", "2026-11-19"), cover(1100, "2026-10-01", "2026-11-19")), "it starts on 2026-10-01 and the record in place starts on 2026-09-11");
  assert.equal(playHistoryStepsBack(cover(1100, "2026-09-11", "2026-11-19"), cover(1099, "2026-09-11", "2026-11-19")), "it holds 1099 games and the record in place holds 1100");
});

test("the record shipped with the code: two NFL seasons and one of the other leagues by the minute, small enough to ship, and tables that are the bars' own when made again", () => {
  const bars = loadPlayHistoryBars();
  const tables = loadPlayHistoryTables();
  assert.ok(bars && tables, "playHistorySeed/bars.json.gz and playHistoryTables.json");
  assert.ok(statSync(PLAY_HISTORY_BARS_PATH).size <= 3_000_000, "the bars are at most 3 MB");
  assert.ok(statSync(PLAY_HISTORY_TABLES_PATH).size <= 100_000, "the tables are some tens of KB");
  assert.deepEqual(playHistoryTablesOf(bars), tables);

  // the older games: none of them in the games file, each with the schedule's game, final, for its own two markets
  const inRecord = kalshiFactsOfGamesFile(readFileSync(KALSHI_GAMES_PATH, "utf8"));
  const older = kalshiFactsOfGamesFile(readFileSync(PLAY_HISTORY_OLDER_GAMES_PATH, "utf8"));
  assert.ok(older.size >= 250);
  for (const g of older.values()) {
    assert.ok(!inRecord.has(g.event) && g.game?.final && historyStanding(g) === "asked", g.event);
    assert.deepEqual([g.game.tickers.away, g.game.tickers.home].sort(), g.markets.map((m) => m.ticker).sort(), g.event);
  }

  // every game is one of the two games files, with its start and the winner Kalshi paid, once, in order of start, and no game of the schedule twice
  const listed = historyFactsOf([readFileSync(KALSHI_GAMES_PATH, "utf8"), readFileSync(PLAY_HISTORY_OLDER_GAMES_PATH, "utf8")]);
  assert.equal(listed.size, inRecord.size + older.size);
  assert.equal(new Set(bars.games.map((g) => g.key)).size, bars.games.length);
  assert.equal(new Set(bars.games.map((g) => `${g.league} ${listed.get(g.key)?.game?.scheduleId}`)).size, bars.games.length);
  for (const [i, g] of bars.games.entries()) {
    const f = listed.get(g.key);
    assert.ok(f?.game, g.key);
    assert.deepEqual([g.league, g.startMs, g.winner], [f.league, f.game.startMs, kalshiWinner(f)], g.key);
    assert.ok(i === 0 || bars.games[i - 1].startMs <= g.startMs, g.key);
    for (const side of ["away", "home"] as const) {
      const c = g.clubs[side];
      const rows = c.bid.length;
      assert.ok(c.from >= -60 && c.from + rows - 1 >= 1 && c.from + rows - 1 < HISTORY_RUN_MAX_MIN, `${g.key} ${side}`);
      assert.ok([c.bidHigh, c.ask, c.askLow, c.tradeHigh, c.tradeLow].every((col) => col.length === rows), `${g.key} ${side}`);
      assert.ok(c.holes.every((h) => h > 0 && h < rows && c.tradeHigh[h] === 0 && c.bid[h] === c.bid[h - 1] && c.ask[h] === c.ask[h - 1]), `${g.key} ${side}`);
    }
  }
  // all but a handful of the games files' games are there, and the ones that are not are counted by why
  const left = Object.values(bars.left).reduce((a, b) => a + b, 0);
  assert.equal(bars.listed, listed.size);
  assert.equal(bars.games.length + left, bars.listed);
  assert.ok(bars.games.length > 1000 && left < bars.listed / 50);
  assert.equal(KALSHI_LEAGUES.reduce((n, l) => n + tables.coverage[l].games, 0), tables.coverage.ALL.games);
  assert.equal(tables.coverage.ALL.games, bars.games.length);
  assert.ok(tables.coverage.ALL.firstDay >= "2025-09-01" && tables.coverage.ALL.lastDay >= "2026-11-18");
  for (const l of ["NBA", "NHL", "NFL"] as const) assert.ok(tables.coverage[l].games >= 100, l);
  // each game keeps its own start, so the NFL's two seasons can be told apart: the one that began in September 2025 and ended in
  // January 2026, and the one that began in September 2026. The other leagues have the one
  const nfl = bars.games.filter((g) => g.league === "NFL").map((g) => new Date(g.startMs).toISOString().slice(0, 10));
  const [first, second] = [nfl.filter((d) => d < "2026-03-01"), nfl.filter((d) => d >= "2026-09-01")];
  assert.equal(first.length + second.length, nfl.length);
  assert.ok(first.length >= 250 && first[0] >= "2025-09-01" && second.length >= 100, `${first.length} and ${second.length}`);
  assert.deepEqual([tables.coverage.NFL.firstDay < "2025-10-01", tables.coverage.ALL.firstDay], [true, tables.coverage.NFL.firstDay]);
  assert.ok(bars.games.every((g) => g.league === "NFL" || g.startMs >= Date.UTC(2026, 8, 1)));

  // the tables hold together: a moment's buckets add to its games, a price near 50 before the start wins about half the time,
  // and a level is reached less often the further off it is
  for (const l of HISTORY_LEAGUES) {
    for (const at of tables.calibration[l]) assert.equal(at.buckets.reduce((n, b) => n + b.games, 0), at.games, `${l} ${at.minute}`);
    for (const entry of REACH_ENTRIES) {
      for (const rule of REACH_RULES) for (const c of tables.reach[l][entry][rule]) assert.ok(c.games >= 1 && c.entries >= c.games && c.entries <= 2 * c.games && c.level > c.price && c.through >= 0 && c.through + c.touched <= 1.0001 && c.fair > 0 && c.fair < 1, `${l} ${entry} ${rule} ${c.bucket}`);
    }
  }
  const start = tables.calibration.ALL.find((c) => c.minute === 0);
  assert.ok(start && start.games > 1000 && start.brier !== null && start.brier > 0.15 && start.brier < 0.25 && start.shrink !== null && start.shrink > 0.7 && start.shrink < 1.5);
  const ask = (levelCents: number) => reachOf(tables, { league: "ALL", entry: "pre", priceCents: 50, levelCents });
  const [near, far] = [ask(58), ask(80)];
  assert.ok(near && far && near.rule === "keep25" && far.rule === "keep75" && near.games >= 300 && near.through > far.through && far.through > 0.4 && near.through < 1);
  assert.ok(far.thenLost !== null && near.thenLost !== null && far.thenLost < near.thenLost);
  const exact = reachOfBars(bars.games, { league: "ALL", entry: "pre", priceCents: 55, levelCents: 71 });
  assert.ok(exact && exact.games >= 300 && Math.abs(exact.through - (ask(71)?.through ?? 0)) < 0.1);
  assert.ok(tables.moves.ALL.games > 1000 && (tables.moves.ALL.abs.p99 ?? 0) >= 5 && tables.moves.ALL.after1.n > 1000);
});
