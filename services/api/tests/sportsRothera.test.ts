/**
 * Rothera (the exchange Robinhood owns with Susquehanna) from its public daily files: the rows
 * read, a game matched to the public schedule, a game assembled, how far reading a trade's side
 * from its price is off where the truth is published, the record that ships with the code, and
 * the page made for Robinhood with its key.
 *
 * Run: npx tsx --test tests/sportsRothera.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AUDIENCES } from "../src/sportsVenues/audiences";
import { SportsCollector, sportsCollectorFromEnv } from "../src/sportsVenues/collector";
import { EXCHANGE_OPTIONS, exchangeRows } from "../src/sportsVenues/draftkingsHtml";
import type { BrokerBase } from "../src/sportsVenues/prospectHtml";
import { ROBINHOOD_DEFAULTS, underWords } from "../src/sportsVenues/robinhoodHtml";
import {
  ROTHERA_ANY_GAME_ROW,
  ROTHERA_GAME_ROW,
  ROTHERA_READING,
  ROTHERA_SALE_UNDER,
  RotheraAssembler,
  capsuleOfRothera,
  dayPlus,
  pairWidths,
  rotheraFactsOfGamesFile,
  rotheraGamesFileOf,
  rotheraMarketReader,
  rotheraMs,
  rotheraPrintLine,
  rotheraPrintOf,
  rotheraPrintOfLine,
  rotheraSymbol,
  scheduleDaysOf,
  scheduleGamesOf,
  scheduleMatch,
  scheduleUrl,
  type RotheraGame,
  type RotheraGameFacts,
  type RotheraSymbol,
  type ScheduleGame,
} from "../src/sportsVenues/rothera";
import { ROTHERA_FEE, ROTHERA_GAMES_PATH, loadRotheraRecord, replayRotheraGame, rotheraRecordOf, rotheraStepsBack, sameRotheraRecord, type RotheraRecord } from "../src/sportsVenues/rotheraRecord";
import { pageDom } from "./sportsPageDom";
import { TAPE_SEED_DIR } from "../src/sportsVenues/tape";
import { REPLAY_VERSION, backStories, limitStories, lockTallyOf, openTallyOf, parseCapsule, replayGame, sumReplays, type Capsule, type GameReplay } from "../src/sportsVenues/tapeReplay";

const KEY = "robinhood-key-0123456789";
const READER = "reader-key-0123456789";
const INTERNAL = "internal-key-0123456789";
const MIN = 60_000;
/** Nov 12, 2026, 8:15 PM EST */
const START = Date.UTC(2026, 10, 13, 1, 15);
const HEADER = '"date","product","symbol","expiration_date","trade_count","volume","oi","block_volume","settlement_price","open","high","low","close","contracts_delivered"';

test("the rows: a time to the nanosecond, a price in dollars, quoted or not, and a contract that is a club to win a game", () => {
  assert.equal(rotheraMs("2026-11-16T00:51:07.5473285Z"), Date.UTC(2026, 10, 16, 0, 51, 7, 547));
  assert.equal(rotheraMs("2026-07-31T21:00:01.159424498Z"), Date.UTC(2026, 6, 31, 21, 0, 1, 159));
  assert.equal(rotheraMs("2026-11-16T00:51:07Z"), Date.UTC(2026, 10, 16, 0, 51, 7));
  assert.equal(rotheraMs("2026-11-16T00:51:07.5Z"), Date.UTC(2026, 10, 16, 0, 51, 7, 500));
  for (const bad of ["", "timestamp", "2026-11-16 00:51:07", "11/16/26 08:15 PM EST"]) assert.equal(rotheraMs(bad), null, bad);

  // the pair is the away club and then the home club; the club after the dash is the one the contract pays on
  const lv: RotheraSymbol = { league: "NFL", day: "2026-11-15", event: "NFLGAME-26NOV15SEALV", away: "SEA", home: "LV", club: "LV", side: "home", nth: 0 };
  assert.deepEqual(rotheraSymbol("NFLGAME-26NOV15SEALV-LV"), lv);
  assert.deepEqual(rotheraSymbol("NFLGAME-26NOV15SEALV-SEA"), { ...lv, club: "SEA", side: "away" });
  // a day of one digit, and the games of a doubleheader
  assert.deepEqual(rotheraSymbol("MLBGAME-26AUG4CWSBOS-CWS"), { league: "MLB", day: "2026-08-04", event: "MLBGAME-26AUG4CWSBOS", away: "CWS", home: "BOS", club: "CWS", side: "away", nth: 0 });
  assert.deepEqual([rotheraSymbol("MLBGAME-26SEP02NYYBOS2-BOS")?.nth, rotheraSymbol("MLBGAME-26SEP02NYYBOS2-BOS")?.home, rotheraSymbol("MLBGAME-26SEP02NYYBOS1-NYY")?.nth], [2, "BOS", 1]);
  // not a game of the leagues read: college football, a spread, a season's winner, a club that is neither of the pair
  for (const other of ["CFBGAME-26NOV14OSUMICH-OSU", "NFLSPREAD-26NOV15SFDAL-SF3", "NFL-27WINNER-BUF", "NCAAFB10-26WINNER-WASH", "NFLGAME-26NOV15SEALV-DAL", "NFLGAME-26XXX15SEALV-LV", "NFLGAME-26NOV15SEASEA-SEA"]) assert.equal(rotheraSymbol(other), null, other);
  assert.ok(ROTHERA_GAME_ROW.test("NHLGAME-26NOV12EDMCGY-CGY") && !ROTHERA_GAME_ROW.test("CFBGAME-26NOV14OSUMICH-OSU") && ROTHERA_ANY_GAME_ROW.test("CFBGAME-26NOV14OSUMICH-OSU") && !ROTHERA_ANY_GAME_ROW.test("NFLSPREAD-26NOV15SFDAL-SF3"));

  // the older files are bare, the newer ones quote every field
  const print = { symbol: "NFLGAME-26NOV15SEALV-LV", t: Date.UTC(2026, 10, 15, 22, 0, 0, 366), price: 4400, qty: 1000 };
  assert.deepEqual(rotheraPrintOf('"2026-11-15T22:00:00.366143469Z","NFLGAME-26NOV15SEALV-LV","0.44","10"\r'), print);
  assert.deepEqual(rotheraPrintOf("2026-11-15T22:00:00.366143469Z,NFLGAME-26NOV15SEALV-LV,0.44,10"), print);
  for (const bad of ['"timestamp","contract","price","quantity"', "timestamp,contract,price,quantity", "2026-11-15T22:00:00Z,X,0,10", "2026-11-15T22:00:00Z,X,0.44,0", "2026-11-15T22:00:00Z,X,0.44"]) assert.equal(rotheraPrintOf(bad), null, bad);
  assert.equal(rotheraPrintLine(print), `${print.t},NFLGAME-26NOV15SEALV-LV,4400,1000`);
  assert.deepEqual(rotheraPrintOfLine(rotheraPrintLine(print)), print);
  assert.equal(rotheraPrintOfLine("x,NFLGAME-26NOV15SEALV-LV,4400,1000"), null);

  // the market file: columns by name, the settlement on the day the contracts are delivered
  const read = rotheraMarketReader(HEADER)!;
  assert.deepEqual(read('"2026-11-16","NFLGAME","NFLGAME-26NOV15SEALV-LV","2026-11-17","9","700","0","0","1","0.44","0.99","0.40","0.99","52000"'), { symbol: "NFLGAME-26NOV15SEALV-LV", volume: 700, delivered: 52_000, won: true });
  assert.equal(read('"2026-11-16","NFLGAME","NFLGAME-26NOV15SEALV-SEA","2026-11-17","9","700","0","0","0","0.56","0.60","0.01","0.01","48000"')?.won, false);
  // a tie or a void pays half, and a blank is no result; a contract still open has nothing delivered
  assert.equal(read('"2026-10-12","NFLGAME","NFLGAME-26OCT11NYGWAS-NYG","2026-10-13","9","700","0","0","0.5","","","","","100"')?.won, null);
  assert.equal(read('"2026-08-04","MLBGAME","MLBGAME-26AUG4CWSBOS-CWS","2026-08-05","9","700","0","0","","","","","","100"')?.won, null);
  assert.deepEqual(read('"2026-11-16","NFL-27WINNER","NFL-27WINNER-BUF","2027-02-16","117","25906","1940318","0","0.16","0.16","0.16","0.14","0.16","0"'), { symbol: "NFL-27WINNER-BUF", volume: 25_906, delivered: 0, won: null });
  // the same columns in another order read the same; a header without them is not a market file
  const other = rotheraMarketReader("symbol,contracts_delivered,settlement_price,volume")!;
  assert.deepEqual(other("NFLGAME-26NOV15SEALV-LV,52000,1,700"), { symbol: "NFLGAME-26NOV15SEALV-LV", volume: 700, delivered: 52_000, won: true });
  assert.equal(rotheraMarketReader("timestamp,contract,price,quantity"), null);
});

/** A day of the public scoreboard as it answers: only what is read from it. */
const scoreboard = (games: Array<{ id: string; date: string; away: [string, string]; home: [string, string]; status?: string; winner?: "away" | "home" }>) => ({
  events: games.map((g) => ({
    id: g.id,
    date: g.date,
    competitions: [
      {
        status: { type: { name: g.status ?? "STATUS_FINAL" } },
        competitors: [
          { homeAway: "home", winner: g.winner === "home", team: { abbreviation: g.home[0], displayName: g.home[1] } },
          { homeAway: "away", winner: g.winner === "away", team: { abbreviation: g.away[0], displayName: g.away[1] } },
        ],
      },
    ],
  })),
});

test("a game on the public schedule: the same two clubs the same way round on the symbol's day, the schedule's own codes, a doubleheader by its order, and no guess where two games fit", () => {
  assert.equal(scheduleUrl("NFL", "2026-11-12"), "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=20261112&limit=400");
  assert.equal(scheduleUrl("MLB", "2026-08-04"), "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard?dates=20260804&limit=400");
  assert.deepEqual([dayPlus("2026-11-01", -1), dayPlus("2026-12-31", 1)], ["2026-10-31", "2027-01-01"]);

  const nfl = scheduleGamesOf(scoreboard([{ id: "401", date: "2026-11-13T01:15Z", away: ["NYG", "New York Giants"], home: ["WSH", "Washington Commanders"], winner: "home" }]));
  assert.deepEqual(nfl, [{ id: "401", startMs: START, codes: { away: "NYG", home: "WSH" }, names: { away: "New York Giants", home: "Washington Commanders" }, final: true, winner: "home" }]);
  // a game not played to the end has no winner here, whatever the answer says
  assert.deepEqual(scheduleGamesOf(scoreboard([{ id: "9", date: "2026-11-13T01:15Z", away: ["A", "Aces"], home: ["B", "Bees"], status: "STATUS_POSTPONED", winner: "home" }])).map((g) => [g.final, g.winner]), [[false, null]]);
  for (const bad of [null, {}, { events: [{ id: "1" }] }, { events: [{ id: "1", date: "x", competitions: [{ competitors: [] }] }] }]) assert.deepEqual(scheduleGamesOf(bad), []);

  const on = (days: Record<string, ScheduleGame[]>) => (day: string) => days[day] ?? [];
  // the exchange writes WAS and the schedule WSH
  const was = rotheraSymbol("NFLGAME-26NOV12NYGWAS-NYG")!;
  const facts: RotheraGameFacts = { event: "NFLGAME-26NOV12NYGWAS", scheduleId: "401", startMs: START, names: { away: "New York Giants", home: "Washington Commanders" }, final: true, winner: "home" };
  assert.deepEqual(scheduleMatch(was, on({ "2026-11-12": nfl })), facts);
  // the other way round is another game
  assert.equal(scheduleMatch(rotheraSymbol("NFLGAME-26NOV12WASNYG-NYG")!, on({ "2026-11-12": nfl })), null);
  // an NFL game played abroad is dated a day off: the days either side are tried. In the other leagues they are not, since the same two clubs meet on them
  assert.deepEqual(scheduleDaysOf(was), ["2026-11-12", "2026-11-11", "2026-11-13"]);
  assert.deepEqual(scheduleMatch(was, on({ "2026-11-11": nfl }))?.scheduleId, "401");
  const g = (id: string, date: string): ScheduleGame => ({ id, startMs: Date.parse(date), codes: { away: "CHW", home: "BOS" }, names: { away: "Chicago White Sox", home: "Boston Red Sox" }, final: true, winner: "away" });
  const cws = rotheraSymbol("MLBGAME-26AUG4CWSBOS-CWS")!;
  assert.deepEqual(scheduleDaysOf(cws), ["2026-08-04"]);
  assert.equal(scheduleMatch(cws, on({ "2026-08-03": [g("1", "2026-08-03T23:10Z")] })), null);
  assert.equal(scheduleMatch(cws, on({ "2026-08-04": [g("2", "2026-08-04T23:10Z")] }))?.scheduleId, "2");
  // a doubleheader: the first and the second by their starts, the same game listed twice counted once
  const two = { "2026-08-04": [g("4", "2026-08-04T22:10Z"), g("3", "2026-08-04T17:10Z"), g("3", "2026-08-04T17:10Z")] };
  assert.deepEqual([scheduleMatch(rotheraSymbol("MLBGAME-26AUG4CWSBOS1-CWS")!, on(two))?.scheduleId, scheduleMatch(rotheraSymbol("MLBGAME-26AUG4CWSBOS2-CWS")!, on(two))?.scheduleId], ["3", "4"]);
  // two games that day and no number on the symbol: which one cannot be said. A second game asked for where there is one: none
  assert.equal(scheduleMatch(cws, on(two)), null);
  assert.equal(scheduleMatch(rotheraSymbol("MLBGAME-26AUG4CWSBOS2-CWS")!, on({ "2026-08-04": [g("2", "2026-08-04T23:10Z")] })), null);

  // the games file: a line a game, in order of start, and back
  const later = { ...facts, event: "NBAGAME-26NOV13LALBOS", startMs: START + 86_400_000 };
  const file = rotheraGamesFileOf([later, facts]);
  assert.deepEqual(file.split("\n").map((l) => (l ? (JSON.parse(l) as RotheraGameFacts).event : "")), [facts.event, later.event, ""]);
  assert.deepEqual([...rotheraFactsOfGamesFile(`${file}{"torn`).values()], [facts, later]);
});

const NYG = "NFLGAME-26NOV12NYGWAS";
/**
 * Two days of the two files: NYG at WAS, WAS winning; a game that tied; one the schedule has
 * the other way; one it does not have; one not settled; a lone contract; and rows that are not
 * games of the leagues read.
 */
function twoFiles(): { rothera: RotheraAssembler; facts: Map<string, RotheraGameFacts> } {
  const a = new RotheraAssembler();
  const read = rotheraMarketReader(HEADER)!;
  const market = (symbol: string, settle: string, delivered: number) => a.market(read(`"2026-11-13","${symbol.split("-")[0]}","${symbol}","2026-11-14","5","100","0","0","${settle}","","","","","${delivered}"`)!);
  market(`${NYG}-WAS`, "1", 5000);
  market(`${NYG}-NYG`, "0", 5000);
  market("NFLGAME-26NOV08DALPHI-DAL", "0.5", 300);
  market("NFLGAME-26NOV08DALPHI-PHI", "0.5", 300);
  market("NBAGAME-26NOV11LALBOS-LAL", "1", 900);
  market("NBAGAME-26NOV11LALBOS-BOS", "0", 900);
  market("MLBGAME-26AUG4CWSBOS-CWS", "1", 100);
  market("MLBGAME-26AUG4CWSBOS-BOS", "0", 100);
  market("NHLGAME-26NOV13EDMCGY-EDM", "0.55", 0);
  market("NHLGAME-26NOV13EDMCGY-CGY", "0.46", 0);
  market("NBAGAME-26NOV12MIAORL-MIA", "0.5", 0);
  market("CFBGAME-26NOV14OSUMICH-OSU", "1", 100);
  market("NFLSPREAD-26NOV12NYGWAS-NYG3", "0", 100);
  const print = (symbol: string, time: string, price: string, qty: number) => a.print(rotheraPrintOf(`"2026-11-${time}Z","${symbol}","${price}","${qty}"`)!);
  // an hour before the start: 100 of NYG at 48 cents, $50.00 with the fee; WAS at 53 beside it, so both are buys
  print(`${NYG}-WAS`, "13T00:15:00.100", "0.53", 40);
  print(`${NYG}-NYG`, "13T00:15:00.200", "0.48", 100);
  // in play WAS falls to 31: with NYG last at 48 the two add to under $1, a sale
  print(`${NYG}-WAS`, "13T01:54:30", "0.31", 20);
  // 40 minutes in: NYG at 70 and 69 in one minute, the 69 a sale
  print(`${NYG}-NYG`, "13T01:55:01.000000001", "0.70", 10);
  print(`${NYG}-NYG`, "13T01:55:02", "0.69", 30);
  print(`${NYG}-NYG`, "13T01:55:03.5", "0.70", 10);
  // then it goes the other way: 4 cents and 97 add to $1.01, so both are read as buys
  print(`${NYG}-NYG`, "13T03:30:00", "0.04", 10);
  print(`${NYG}-WAS`, "13T03:30:00", "0.97", 10);
  print("NFLGAME-26NOV08DALPHI-DAL", "08T17:00:00", "0.50", 10);
  print("NBAGAME-26NOV11LALBOS-LAL", "12T00:00:00", "0.50", 10);
  print("CFBGAME-26NOV14OSUMICH-OSU", "14T17:00:00", "0.50", 10);
  print("NFLSPREAD-26NOV12NYGWAS-NYG3", "13T00:15:00", "0.47", 5);

  const days: Record<string, ScheduleGame[]> = {
    "NFL|2026-11-12": scheduleGamesOf(scoreboard([{ id: "401", date: "2026-11-13T01:15Z", away: ["NYG", "New York Giants"], home: ["WSH", "Washington Commanders"], winner: "home" }])),
    "NFL|2026-11-08": scheduleGamesOf(scoreboard([{ id: "402", date: "2026-11-08T18:00Z", away: ["DAL", "Dallas Cowboys"], home: ["PHI", "Philadelphia Eagles"] }])),
    // the exchange paid on the Lakers; the schedule has Boston as the winner
    "NBA|2026-11-11": scheduleGamesOf(scoreboard([{ id: "403", date: "2026-11-12T00:30Z", away: ["LAL", "Los Angeles Lakers"], home: ["BOS", "Boston Celtics"], winner: "home" }])),
  };
  const facts = new Map<string, RotheraGameFacts>();
  for (const s of a.finished()) {
    const f = scheduleMatch(s, (day) => days[`${s.league}|${day}`] ?? []);
    if (f) facts.set(f.event, f);
  }
  return { rothera: a, facts };
}

test("a game out of the two files: two contracts both delivered, the start and the names from the schedule, the result from the settlement, the trades by the exchange's clock", () => {
  const { rothera, facts } = twoFiles();
  // the games asked of the schedule are the settled ones: not the open one, not the lone contract, not college football
  assert.deepEqual(rothera.finished().map((s) => s.event).sort(), ["MLBGAME-26AUG4CWSBOS", "NBAGAME-26NOV11LALBOS", "NFLGAME-26NOV08DALPHI", NYG]);
  assert.deepEqual([...facts.keys()].sort(), ["NBAGAME-26NOV11LALBOS", "NFLGAME-26NOV08DALPHI", NYG]);
  // every trade of the leagues read is counted, a college game's and a spread's are not
  assert.deepEqual([rothera.prints, rothera.qty], [10, 25_000]);

  const read = rothera.games(facts);
  // five games listed with two contracts; the lone Miami contract is not one
  assert.deepEqual([read.listed, read.unfinished, read.noStart, read.notBorneOut], [5, 1, 1, 1]);
  assert.deepEqual(read.games.map((g) => [g.league, g.event, g.winner, g.startMs]), [["NFL", "NFLGAME-26NOV08DALPHI", null, Date.UTC(2026, 10, 8, 18, 0)], ["NFL", NYG, "home", START]]);
  const g = read.games[1];
  assert.deepEqual([g.symbols, g.names], [{ away: `${NYG}-NYG`, home: `${NYG}-WAS` }, { away: "New York Giants", home: "Washington Commanders" }]);
  assert.deepEqual(g.prints.map((p) => [p.symbol.slice(-3), p.t - START, p.price / 100, p.qty / 100]), [["WAS", -60 * MIN + 100, 53, 40], ["NYG", -60 * MIN + 200, 48, 100], ["WAS", 39.5 * MIN, 31, 20], ["NYG", 40 * MIN + 1000, 70, 10], ["NYG", 40 * MIN + 2000, 69, 30], ["NYG", 40 * MIN + 3500, 70, 10], ["NYG", 135 * MIN, 4, 10], ["WAS", 135 * MIN, 97, 10]]);
  // a schedule with the game not played to the end bears nothing out
  assert.equal(rothera.games(new Map([[NYG, { ...facts.get(NYG)!, final: false, winner: null }]])).notBorneOut, 1);

  // as the replay reads it: a trade read as a sale is kept three cents under its price
  assert.equal(ROTHERA_SALE_UNDER, 300);
  const c = capsuleOfRothera(g);
  assert.deepEqual([c.event, c.league, c.winner, c.book, c.awayName, c.homeName], [NYG, "nfl", "home", { away: [], home: [] }, "New York Giants", "Washington Commanders"]);
  assert.deepEqual(c.trades.away.map((t) => [t.t - START, t.price, t.buy]), [[-60 * MIN + 200, 4800, true], [40 * MIN + 1000, 7000, true], [40 * MIN + 2000, 6900 - ROTHERA_SALE_UNDER, false], [40 * MIN + 3500, 7000, true], [135 * MIN, 400, true]]);
  assert.deepEqual(c.trades.home.map((t) => [t.t - START, t.price, t.buy]), [[-60 * MIN + 100, 5300, true], [39.5 * MIN, 3100 - ROTHERA_SALE_UNDER, false], [135 * MIN, 9700, true]]);
  assert.deepEqual(capsuleOfRothera(g, 100).trades.away[2].price, 6800);
  // the book as the trades show it: 48 beside 53, 70 beside 31 twice and 97 beside 4 add to $1.01, within three cents of $1
  assert.deepEqual(pairWidths(g), { over: 4, within: 4 });
  assert.deepEqual(pairWidths({ ...g, prints: [{ ...g.prints[0], price: 5300 }, { ...g.prints[1], price: 5100 }] }), { over: 1, within: 0 });

  // the NYG ticket: $50.00 paid, the whole stake back 40 minutes in at 66 cents (three under the 69), and NYG lost
  const r = replayRotheraGame(g);
  assert.equal(r.label, "New York Giants at Washington Commanders");
  const back = lockTallyOf(r, "live_back80", "pre", "small");
  assert.deepEqual({ n: back.n, lost: back.lost, lostStake: back.lostStake, lostCash: back.lostCash, minutes: Math.round(back.minutesSum) }, { n: 1, lost: 1, lostStake: 50_000_000, lostCash: 50_003_200, minutes: 40 });
  assert.deepEqual(backStories(r.stories ?? []), [{ side: "away", team: "New York Giants", qty: 10_000, price: 4800, openedMs: START - 60 * MIN + 200, atMs: START + 40 * MIN + 2000, bid: 6600, bidQty: 3000, fromBook: false, won: false }]);
  // the WAS ticket: 55 cents paid with the fee, and WAS traded at 31, 28 as counted and 26 after the fee: under half. A limit closes it, and WAS went on to win
  assert.deepEqual(limitStories(r.stories ?? []), [{ side: "home", team: "Washington Commanders", qty: 4000, price: 5300, openedMs: START - 60 * MIN + 100, atMs: START + 39.5 * MIN, bid: 2800, bidQty: 2000, fromBook: false, won: true, kind: "limit" }]);
  const limit = lockTallyOf(r, "live_limit50", "all", "small");
  assert.deepEqual([limit.n, limit.won, limit.lost], [1, 1, 0]);

  // the record: the game with a result counted, the tie not, the per-game rows not kept
  const rec = recordOf(rothera, facts);
  assert.deepEqual([rec.v, rec.replay, rec.fee, rec.saleUnderCents, rec.pairs, rec.noResult, rec.report.all.games, rec.report.games, rec.report.noResult, Object.keys(rec.report.byLeague)], [1, REPLAY_VERSION, ROTHERA_FEE, 3, { over: 4, within: 4 }, 1, 1, [], [], ["nfl"]]);
  assert.equal(rec.report.stories.length, 2);
});

function recordOf(rothera: RotheraAssembler, facts: ReadonlyMap<string, RotheraGameFacts>): RotheraRecord {
  const read = rothera.games(facts);
  return rotheraRecordOf(read.games, {
    builtAt: "2026-11-14T00:00:00.000Z",
    firstDay: "2026-11-12",
    lastDay: "2026-11-13",
    days: 2,
    leagues: ["MLB", "NFL", "NBA", "NHL"],
    exchange: { prints: 12, contracts: 265, gamePrints: 11, gameContracts: 260, winnerPrints: rothera.prints, winnerContracts: rothera.qty / 100 },
    listed: read.listed,
    unfinished: read.unfinished,
    noStart: read.noStart,
    notBorneOut: read.notBorneOut,
  });
}

/** A game of a tape that publishes the side, as Rothera would publish it: the time, the price and the size. */
function asRotheraPublishes(c: Capsule): RotheraGame {
  const rows = [...c.trades.away.map((t) => ({ ...t, symbol: "A" })), ...c.trades.home.map((t) => ({ ...t, symbol: "H" }))].sort((x, y) => x.t - y.t);
  return { league: "NFL", event: c.event, symbols: { away: "A", home: "H" }, names: { away: c.awayName, home: c.homeName }, startMs: c.startMs, winner: c.winner ?? null, prints: rows.map((r) => ({ symbol: r.symbol, t: r.t, price: r.price, qty: r.qty })) };
}

test("against the truth: on the tapes that publish the side, the replay read Rothera's way is off by what the page says it is, and under the truth on every lock that returns the stake", () => {
  const games = readdirSync(TAPE_SEED_DIR)
    .filter((f) => f.endsWith(".tape.jsonl"))
    .map((f) => parseCapsule(readFileSync(join(TAPE_SEED_DIR, f), "utf8").split("\n")))
    .filter((c): c is Capsule => c !== null && (c.winner === "away" || c.winner === "home"));
  assert.ok(games.length >= ROTHERA_READING.games);

  const figures = (replays: GameReplay[]) => {
    const t = sumReplays(replays).all;
    const retail = openTallyOf(t, "all", "small");
    const back = lockTallyOf(t, "live_back80", "all", "small");
    const half = lockTallyOf(t, "live_half", "all", "small");
    const limit = lockTallyOf(t, "live_limit50", "all", "small");
    return { tickets: retail.n, lost: retail.lost / retail.n, ahead: retail.lostAheadEver / retail.lost, back: back.n / back.eligible, backLost: back.lost / retail.lost, returned: back.lostCash / retail.lostStake, half: half.n / half.eligible, limitCash: limit.lostCash / limit.lostStake };
  };
  const truth = figures(games.map((c) => replayGame(c, ROTHERA_FEE)));
  const read = figures(games.map((c) => replayRotheraGame(asRotheraPublishes(c))));
  // each figure the page gives, to the point it gives it
  const near = (what: string, measured: number, said: number) => assert.ok(Math.abs(measured - said) <= 1, `${what}: ${measured.toFixed(2)} measured, ${said} said`);
  near("tickets under, percent", (1 - read.tickets / truth.tickets) * 100, ROTHERA_READING.ticketsUnder);
  near("stake back under, points", (truth.back - read.back) * 100, ROTHERA_READING.backUnder);
  near("cash returned under, points", (truth.returned - read.returned) * 100, ROTHERA_READING.returnedUnder);
  near("ahead under, points", (truth.ahead - read.ahead) * 100, ROTHERA_READING.aheadUnder);
  near("a limit's cash over, points", (read.limitCash - truth.limitCash) * 100, ROTHERA_READING.limitCashOver);
  // and the direction of each: fewer tickets, and no more of anything that returns the stake
  assert.ok(read.tickets < truth.tickets);
  for (const k of ["back", "backLost", "returned", "half", "ahead"] as const) assert.ok(read[k] < truth[k], `${k}: ${read[k].toFixed(4)} read, ${truth[k].toFixed(4)} true`);
  assert.ok(Math.abs(read.lost - truth.lost) < 0.03, `lost: ${read.lost.toFixed(4)} read, ${truth.lost.toFixed(4)} true`);
  // three cents under is harder on the lock than one: that tape's book is a cent wide
  const one = figures(games.map((c) => replayGame(capsuleOfRothera(asRotheraPublishes(c), 100), ROTHERA_FEE)));
  assert.ok(read.back < one.back && read.returned < one.returned && read.ahead < one.ahead);
});

test("the record that ships with the code: of this replay's version, whole, its counts add up, and every game in it is one the schedule bears out", () => {
  const rec = loadRotheraRecord();
  assert.ok(rec, "src/sportsVenues/rotheraSeed/record.json is there and of this version");
  assert.deepEqual([rec.v, rec.replay, rec.fee, rec.saleUnderCents, rec.leagues], [1, REPLAY_VERSION, ROTHERA_FEE, ROTHERA_SALE_UNDER / 100, ["MLB", "NFL", "NBA", "NHL"]]);
  assert.equal(rec.firstDay, "2026-07-28");
  assert.ok(rec.lastDay >= "2026-11-18" && rec.days >= 114);
  const t = rec.report.all;
  // every game listed is counted or is one of the four kinds left out
  assert.ok(t.games >= 1500);
  assert.equal(t.games + rec.noResult + rec.unfinished + rec.noStart + rec.notBorneOut, rec.listed);
  assert.ok(rec.noStart + rec.notBorneOut < t.games / 100, "the schedule is missing or at odds on fewer than one game in a hundred");
  assert.deepEqual(Object.keys(rec.report.byLeague).sort(), ["mlb", "nba", "nfl", "nhl"]);
  assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + l.games, 0), t.games);
  const all = openTallyOf(t);
  const retail = openTallyOf(t, "all", "small");
  assert.equal(all.lost + all.won, all.n);
  assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + openTallyOf(l).n, 0), all.n);
  assert.ok(retail.n > 5_000_000 && retail.n <= all.n && retail.lostAheadEver <= retail.lost);
  const back = lockTallyOf(t, "live_back80", "all", "small");
  assert.equal(back.lost + back.won, back.n);
  assert.ok(back.n <= back.eligible && back.eligible === retail.n);
  // stake back returns the stake, to within a contract's price on each ticket
  assert.ok(back.lostCash >= back.lostStake && back.lostCash < back.lostStake * 1.01);
  // the trades: the leagues read are part of the game winners, which are part of the exchange
  const x = rec.exchange;
  assert.ok(x.winnerPrints < x.gamePrints && x.gamePrints < x.prints && x.winnerContracts < x.gameContracts && x.gameContracts < x.contracts);
  // the book is three cents wide or less on more than nine trades in ten: what the three cents under rest on
  assert.ok(rec.pairs.over > 1_000_000 && rec.pairs.within / rec.pairs.over > 0.93 && rec.pairs.within <= rec.pairs.over);
  // nothing priced at a book: the files carry none
  assert.equal(t.gamesWithBook, 0);
  assert.equal(back.atBook, 0);
  assert.deepEqual([rec.report.games, rec.report.noResult], [[], []]);
  assert.ok(rec.runs.length >= 6 && rec.runs.every((r) => ["nfl", "nba", "nhl", "mlb"].includes(r.league)));
  const limit = lockTallyOf(t, "live_limit50", "all", "small");
  const both = lockTallyOf(t, "live_back_or_limit", "all", "small");
  assert.ok(limit.eligible === retail.n && limit.n > back.n && both.n > limit.n && both.n <= back.n + limit.n);

  // the games file beside it: every game is on the schedule once, and a game the record tells of is in it with the same start
  const facts = rotheraFactsOfGamesFile(readFileSync(ROTHERA_GAMES_PATH, "utf8"));
  assert.ok(facts.size >= t.games + rec.noResult);
  assert.equal(new Set([...facts.values()].map((f) => f.scheduleId)).size, facts.size);
  for (const f of facts.values()) assert.ok(ROTHERA_GAME_ROW.test(f.event) && f.scheduleId && f.startMs > Date.UTC(2026, 6, 27) && f.names.away && f.names.home, f.event);
  for (const run of rec.runs) assert.deepEqual([facts.get(run.event)?.startMs, facts.get(run.event)?.winner, facts.get(run.event)?.names], [run.startMs, run.winner, run.names], run.event);

  assert.equal(loadRotheraRecord(join(tmpdir(), "no-such-record.json")), null);
  const other = join(mkdtempSync(join(tmpdir(), "rothera-rec-")), "record.json");
  writeFileSync(other, JSON.stringify({ ...rec, replay: REPLAY_VERSION + 1 }));
  assert.equal(loadRotheraRecord(other), null);
});

test("a rebuilt record: the same but for its date is no change, and one that reads less than the record in place does not take its place", () => {
  const rec = loadRotheraRecord()!;
  const games = (n: number): RotheraRecord => ({ ...rec, report: { ...rec.report, all: { ...rec.report.all, games: n } } });
  assert.ok(sameRotheraRecord(rec, { ...rec, builtAt: "2030-01-01T00:00:00.000Z" }));
  assert.ok(!sameRotheraRecord(rec, { ...rec, lastDay: "2030-01-01" }));
  assert.equal(rotheraStepsBack(rec, { ...games(rec.report.all.games + 40), lastDay: "2030-01-01", days: rec.days + 1 }), null);
  assert.equal(rotheraStepsBack(null, rec), null);
  assert.equal(rotheraStepsBack({ ...rec, lastDay: "2026-11-18" }, { ...rec, lastDay: "2026-11-10" }), "it ends on 2026-11-10 and the record in place ends on 2026-11-18");
  assert.equal(rotheraStepsBack({ ...rec, firstDay: "2026-07-28" }, { ...rec, firstDay: "2026-08-01" }), "it starts on 2026-08-01 and the record in place starts on 2026-07-28");
  assert.equal(rotheraStepsBack({ ...rec, days: 114 }, { ...rec, days: 100 }), "it reads 100 days and the record in place reads 114");
  assert.equal(rotheraStepsBack(games(1505), games(1504)), "it counts 1504 finished games and the record in place counts 1505");
});

interface Out {
  status: number;
  body: string;
  headers: Record<string, string>;
}

test("the page made for Robinhood: under its own key and no other, the record's figures, the ticket and its lock three cents under the trade, and nothing of how a lock is made", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-rh-"));
  const { rothera, facts } = twoFiles();
  const rec = recordOf(rothera, facts);
  const recordPath = join(dir, "record.json");
  writeFileSync(recordPath, JSON.stringify(rec));
  const make = (rotheraRecordPath: string | null) => new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { prospect: READER, internal: INTERNAL, robinhood: KEY }, hostKeys: ["host-key"], rotheraRecordPath });
  const collector = make(recordPath);
  const getFrom = (c: SportsCollector, path: string): Out | null => {
    const out: Out = { status: 0, body: "", headers: {} };
    const res = { writeHead: (status: number, headers: Record<string, string>) => ((out.status = status), (out.headers = headers), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    return c.audience({} as IncomingMessage, res, new URL(path, "http://localhost")) ? out : null;
  };
  const get = (path: string) => getFrom(collector, path);

  // the key: its own and long enough
  const at = AUDIENCES.findIndex((x) => x.id === "robinhood");
  assert.deepEqual([AUDIENCES[at].base, AUDIENCES[at].keyEnv, AUDIENCES[at].kind, AUDIENCES[at].name], ["/robinhood", "ROBINHOOD_PAGE_KEY", "exchange", "Robinhood"]);
  const state = (env: Record<string, string>) => (sportsCollectorFromEnv({ SPORTS_VENUES_DATA_DIR: join(dir, "env"), ...env }).health().audiencePages as string[])[at];
  assert.equal(state({}), "off: its key is not set");
  assert.equal(state({ ROBINHOOD_PAGE_KEY: KEY }), "on");
  assert.equal(state({ ROBINHOOD_PAGE_KEY: "short" }), "off: its key is shorter than 16 characters");
  for (const shared of ["PROSPECT_PAGE_KEY", "LOCK_IN_INTERNAL_KEY", "DRAFTKINGS_PAGE_KEY", "NOVIG_PAGE_KEY", "ROBINHOOD_FIRST_KEY", "BTC_CURVE_TOKEN", "SPORTS_VENUES_TOKEN"]) assert.equal(state({ ROBINHOOD_PAGE_KEY: KEY, [shared]: KEY }), "off: its key is the same as another key of this service", shared);
  // no other key opens it, it opens nothing else, and it is one address
  for (const path of ["/robinhood", "/robinhood?k=host-key", `/robinhood?k=${READER}`, `/robinhood?k=${INTERNAL}`, `/robinhood?k=${KEY}x`, `/robinhood/api?k=${KEY}`, `/robinhood/card?k=${KEY}`, `/prospect?k=${KEY}`, `/lockin?k=${KEY}`, `/draftkings?k=${KEY}`, `/novig?k=${KEY}`, `/first/robinhood?k=${KEY}`]) assert.deepEqual([get(path)?.status, get(path)?.body], [404, "not found"], path);
  assert.equal(collector.health().rotheraThrough, "2026-11-13");

  const page = get(`/robinhood?k=${KEY}`)!;
  assert.equal(page.status, 200);
  assert.deepEqual([page.headers["referrer-policy"], page.headers["cache-control"], page.headers["x-robots-tag"]], ["no-referrer", "no-store", "noindex, nofollow"]);
  const html = page.body;
  assert.match(html, /<title>Lock in on Robinhood · Robinhood<\/title>/);
  assert.match(html, /<p class="by">What Rothera's public trade files show · Prepared for Robinhood by Atticus</);
  assert.ok(!html.includes("—") && !html.includes('http-equiv="refresh"'));
  assert.match(html, /Games counted <b>1<\/b> <small>1 leagues · files of Nov 12, 2026 to Nov 13, 2026<\/small>/);
  // four tickets: NYG's before the start and its two in play at 70 cents, which lost, and WAS's at 53 (its 97 is past 95 cents)
  assert.match(html, /<span class="hl">3 of them, 75%, finished at \$0<\/span>/);
  assert.match(html, /<span class="hl">1 of those losing tickets \(33%\) were ahead at some point<\/span>/);
  assert.match(html, /The files do not say which way a trade went; that is read from its price, and the notes at the foot say how far that reading can be off\. A game's start is read from a public schedule\./);
  // the ticket told: what it cost, the trade it is taken at and the three cents under it, how it ended
  assert.match(html, /<p class="dim">NFL · New York Giants at Washington Commanders<\/p>/);
  assert.match(html, /someone buys 100 contracts of New York Giants to win at 48¢\. That is <b>\$50\.00<\/b> with the fee counted\./);
  assert.match(html, /40 min into the game the contract trades at 69¢\. Lock in there, counted three cents lower at 66¢: <b>\$50\.00<\/b> back in cash, the whole stake, and \$21\.87 still to win\./);
  assert.match(html, /<b>New York Giants lost\.<\/b> Held to the end as it was: <b class="bad">\$0\.00<\/b>\. With Lock in: <b class="ok">\$50\.00<\/b>\./);
  // the ticket a limit closes: 40 at 55 cents with the fee is $22.00, closed at 28 less the fee is $10.40, and it went on to win $40.00
  assert.match(html, /<h3>A ticket that fell, and then won<\/h3>\s*<p class="dim">NFL · New York Giants at Washington Commanders<\/p>\s*<p>Nov 12, 7:15 PM ET: someone buys 40 contracts of Washington Commanders to win at 53¢\. That is <b>\$22\.00<\/b> with the fee counted\.<\/p>\s*<p>40 min into the game the contract trades at 31¢, counted three cents lower at 28¢\. The ticket is worth half of what was paid or less\. A loss limit closes it there: <b>\$10\.40<\/b> back in cash\.<\/p>/);
  assert.match(html, /<b>Washington Commanders came back and won\.<\/b> Held to the end as it was: \$40\.00\. With the limit: <b>\$10\.40<\/b>\. The limit cost \$29\.60 of the win\./);
  assert.match(html, /<span class="hl">Retail tickets that finish at \$0: 75% as it is today, 50% with stake back, 50% with stake back and the loss limit together\.<\/span>/);
  // with nothing asked for, the card is that ticket at that price: $50.00 comes from 78.13 contracts at 64 cents after the fee, and 21.87 ride
  assert.match(html, /name="paid" [^>]*value="48"/);
  assert.match(html, /name="price" [^>]*value="66"/);
  assert.match(html, /Position <b>100 contracts at 48¢<\/b> <small>paid \$50\.00 with the fee<\/small>/);
  assert.match(html, /<h3>Stake back<\/h3>.*?<small>Cash now<\/small><b>\$50\.00<\/b>.*?<small>Total if they win<\/small><b>\$71\.87<\/b>.*?<small>Stake returned<\/small><b>100%<\/b>/s);
  const link = /href="(\/robinhood\?k=[^"]*)#lock"/.exec(html)![1].replace(/&amp;/g, "&");
  assert.equal(link, `/robinhood?k=${KEY}&n=100&paid=48&price=66`);
  assert.ok(get(link)!.body.includes("<small>Total if they win</small><b>$71.87</b>"));
  assert.match(get(`/robinhood?k=${KEY}&n=10&paid=48&price=98`)!.body, /The price is 98¢\. Outside 5¢ to 95¢ the result is all but known and no lock is shown\./);
  // every link is to the page itself, and no other page, venue or reader is named
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length === 2 && hrefs.every((h) => h.startsWith(`/robinhood?k=${KEY}&amp;n=`)), hrefs.join(" "));
  const views = [html, get(`/robinhood?k=${KEY}&n=10&paid=90&price=50`)!.body, get(`/robinhood?k=${KEY}&n=10&paid=48&price=98`)!.body];
  for (const view of views) {
    assert.equal(/Kalshi|Polymarket|Novig|ProphetX|Crypto\.com|Prospect|ParlayX|DraftKings|DKeX|ForecastEx|Underdog|\/sports|\/pairs|\/lockin|\/prospect|BTC|host-key|internal/i.exec(view), null);
    // held back: the order behind a lock, how it is sized, where the check of the reading was made
    const held = /\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b|another exchange|other exchange|live_back|pre_wide|40%|80%/i.exec(view);
    assert.equal(held, null, held ? `the page says "${held[0]}"` : "");
    assert.equal(/\byou\b|\byour\b|guarantee|risk-free|risk free|protect/i.exec(view.replace(/<script>[\s\S]*?<\/script>/g, "")), null);
  }
  // what the files cannot say is said, with the record's own counts
  for (const told of [
    /<b>Which way a trade went\.<\/b> The files give a trade's time, price and size, not which way it went\. It is read from the price\. Checked on 31 games of a public tape that does say, read the way Rothera is read here: the tickets counted came out 11% under the true count, the share that could take the whole stake back 3 points under, the cash the lock returns to losing tickets 8 points under, and the share of losing tickets that had been ahead 2 points under\. The cash a loss limit at half returns came out 3 points over\./,
    /<b>Whose trades\.<\/b> Every member of the exchange\./,
    /Every lock is worked out three cents under a price that traded on that contract at that moment\..*they add to no more than \$1\.03 for 100% of them\./,
    /Each game's start and its clubs' names are from ESPN's public schedule\./,
    /Contracts on a team to win a game in MLB, the NFL, the NBA and the NHL: 10 of the 12 trades in those files and 94\.3% of the contracts\. College football games are another 1 trades and are not covered/,
    /1 of 5 listed\. Of the rest, 1 had not settled by the last day read, 1 could not be matched to one game on the schedule, 1 settled a way the schedule does not bear out and 1 settled with no winner\./,
    /A game's start is its scheduled start; a game that began late is read as in play from the scheduled time\./,
    /2¢ a contract is in every figure: on the purchase and again on the lock\. It is the most a customer pays: Robinhood's commission is no more than 1¢ a contract, and Robinhood gives the exchange's fee as up to 1¢\./,
  ])
    assert.match(html, told);
  assert.deepEqual([underWords(3), underWords(1)], ["three cents", "one cent"]);
  assert.equal((html.match(/<aside class="why"><b>For Robinhood<\/b>/g) ?? []).length, 7);
  assert.match(html, /<h2><span class="n">8<\/span>What Robinhood's own records would answer<\/h2>/);
  assert.match(html, /Robinhood stays the broker and Rothera the exchange\. Atticus takes no side of it\./);

  // the calculator: the table as rendered is exchangeRows at this page's defaults, a cent a contract
  const base = JSON.parse(/id="dk-calc" data-base="([^"]+)"/.exec(html)![1].replace(/&quot;/g, '"')) as Record<string, Record<string, BrokerBase> & { games: number }>;
  assert.deepEqual(Object.keys(base), ["all", "nfl"]);
  assert.deepEqual(Object.keys(base.all), ["games", ...EXCHANGE_OPTIONS.map((o) => o.key)]);
  assert.equal(base.all.stake_back.orders, lockTallyOf(rec.report.all, "live_back80", "all", "small").n);
  assert.deepEqual(ROBINHOOD_DEFAULTS, { adoption: 10, feeCents: 1 });
  const cell = (id: string) => new RegExp(`id="r-${id}">([^<]*)<`).exec(html)![1];
  const first = exchangeRows(base.all.stake_back, ROBINHOOD_DEFAULTS.adoption, ROBINHOOD_DEFAULTS.feeCents);
  assert.deepEqual([cell("orders"), cell("contracts"), cell("fees"), cell("saved"), cell("returned")], [String(first.orders), String(first.contracts), `$${first.fees}`, String(first.saved), `$${first.returned}`]);
  assert.match(html, /id="d-fee" type="number" min="0" step="0\.1" value="1"/);
  // no id is on two elements of any view
  for (const [name, view] of Object.entries({ html, sum: get(`/robinhood?k=${KEY}&n=250&paid=40&price=70`)!.body })) assert.deepEqual(pageDom(view).duplicates(), [], `${name}: an id on two elements`);

  // with no record the page says so and shows no figure
  const bare = getFrom(make(null), `/robinhood?k=${KEY}`)!;
  assert.equal(bare.status, 200);
  assert.match(bare.body, /The record of Rothera's games is not on this service yet\./);
  assert.ok(!bare.body.includes('<div class="kpis'));
  collector.stop();
});

test("the page on the record that ships with the code: its own figures, one of the latest games set once, and the games named away at home", () => {
  const rec = loadRotheraRecord()!;
  const collector = new SportsCollector({ dataDir: mkdtempSync(join(tmpdir(), "sv-rh-real-")), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { robinhood: KEY }, hostKeys: [] });
  const out = { status: 0, body: "" };
  const res = { writeHead: (status: number) => ((out.status = status), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
  assert.ok(collector.audience({} as IncomingMessage, res, new URL(`/robinhood?k=${KEY}`, "http://localhost")));
  assert.equal(out.status, 200);
  const t = rec.report.all;
  const retail = openTallyOf(t, "all", "small");
  const pct = (a: number, b: number) => `${Math.round((a / b) * 100)}%`;
  assert.ok(out.body.includes(`Across ${t.games.toLocaleString("en-US")} games on Rothera, ${pct(retail.lost, retail.n)} of retail tickets on a team to win finished at $0, and ${pct(retail.lostAheadEver, retail.lost)} of those were ahead at some point in the game.`));
  // the game set once is the latest listed, told "Away at Home" in its list and on its card
  const run = rec.runs.find((r) => r.league === "nfl") ?? rec.runs[0];
  assert.ok(out.body.includes(`${run.names.away} at ${run.names.home} · started `) && !out.body.includes(`${run.names.away} v ${run.names.home}`));
  assert.match(out.body, /counted three cents lower at/);
  assert.ok(!out.body.includes("—"));
  collector.stop();
});
