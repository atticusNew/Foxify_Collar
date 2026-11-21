/**
 * UDX (the exchange Underdog runs) from its public daily files: the rows read, a file read as it
 * arrives, a game matched to the public schedule, a game assembled and why another is left out,
 * the record that ships with the code, and the page and the first look made for Underdog, each
 * with its own key.
 *
 * Run: npx tsx --test tests/sportsUnderdog.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AUDIENCES } from "../src/sportsVenues/audiences";
import { SportsCollector, sportsCollectorFromEnv } from "../src/sportsVenues/collector";
import { EXCHANGE_OPTIONS, exchangeRows } from "../src/sportsVenues/draftkingsHtml";
import { FIRST_LOOK_HELD, underdogFirst } from "../src/sportsVenues/firstLookHtml";
import type { BrokerBase } from "../src/sportsVenues/prospectHtml";
import { ROTHERA_READING, pairWidths, rotheraFactsOfGamesFile, scheduleGamesOf, type RotheraGameFacts, type ScheduleGame } from "../src/sportsVenues/rothera";
import {
  UNDERDOG_ANY_WINNER,
  UNDERDOG_COMBO,
  UNDERDOG_LEAGUES,
  UNDERDOG_SALE_UNDER,
  UnderdogAssembler,
  capsuleOfUnderdog,
  easternMinutes,
  flatObjectsOf,
  underdogMarketLine,
  underdogMarketOf,
  underdogMarketOfLine,
  underdogMs,
  underdogPrintOf,
  underdogScheduleMatch,
  underdogScheduleUrls,
  underdogSymbol,
  underdogTradeOf,
  type UnderdogSymbol,
} from "../src/sportsVenues/underdog";
import { UNDERDOG_DEFAULTS } from "../src/sportsVenues/underdogHtml";
import { UNDERDOG_FEE, UNDERDOG_GAMES_PATH, loadUnderdogRecord, replayUnderdogGame, sameUnderdogRecord, underdogRecordOf, underdogStepsBack, type UnderdogRecord } from "../src/sportsVenues/underdogRecord";
import { pageDom } from "./sportsPageDom";
import { REPLAY_VERSION, backStories, lockTallyOf, openTallyOf } from "../src/sportsVenues/tapeReplay";

const KEY = "underdog-key-0123456789";
const FIRST_KEY = "underdog-first-key-0123456789";
const READER = "reader-key-0123456789";
const INTERNAL = "internal-key-0123456789";
const MIN = 60_000;
/** Nov 12, 2026, 8:15 PM EST */
const START = Date.UTC(2026, 10, 13, 1, 15);
const NYG = "UDXNFLGAMEWIN_NYGWSH26NOV122015";

test("the rows: a ticker that is a club to win a game, a time to the nanosecond on the Eastern clock, a price in whole cents, contracts to a hundredth", () => {
  // away first, then home; the day and the scheduled start are Eastern; the club after the last underscore is the one the contract pays on
  const wsh: UnderdogSymbol = { league: "NFL", day: "2026-11-12", minutes: 20 * 60 + 15, event: NYG, away: "NYG", home: "WSH", club: "WSH", side: "home" };
  assert.deepEqual(underdogSymbol(`${NYG}_WSH`), wsh);
  assert.deepEqual(underdogSymbol(`${NYG}_NYG`), { ...wsh, club: "NYG", side: "away" });
  // college football under the exchange's own name for it, with codes of any length and case, and often no time
  assert.deepEqual(underdogSymbol("UDXNCAAMFBGAMEWIN_MercyhDUQ26NOV14_Mercyh"), { league: "CFB", day: "2026-11-14", minutes: null, event: "UDXNCAAMFBGAMEWIN_MercyhDUQ26NOV14", away: "Mercyh", home: "DUQ", club: "Mercyh", side: "away" });
  assert.deepEqual([underdogSymbol("UDXNCAAMFBGAMEWIN_TAMLSU26SEP261930_LSU")?.away, underdogSymbol("UDXNCAAMFBGAMEWIN_TAMLSU26SEP261930_LSU")?.minutes], ["TAM", 19 * 60 + 30]);
  // the WNBA's first tickers: a year of four digits and no time
  assert.deepEqual(underdogSymbol("UDXWNBAGAMEWIN_TORMIN2026JUL28_MIN"), { league: "WNBA", day: "2026-07-28", minutes: null, event: "UDXWNBAGAMEWIN_TORMIN2026JUL28", away: "TOR", home: "MIN", club: "MIN", side: "home" });
  assert.deepEqual(UNDERDOG_LEAGUES.map((l) => l), ["NFL", "CFB", "MLB", "NBA", "NHL", "WNBA"]);
  // not read: a part of a game, a league not read, a draw, a combo, a club that is neither of the pair or is both, a time that is no time
  for (const other of [
    "UDXNFLGAMEWIN1H_NYGWSH26NOV122015_NYG",
    "UDXEPLGAMEWIN_ARSCHE26NOV141000_ARS",
    "UDXEPLGAMEWIN_ARSCHE26NOV141000_DRAW",
    "UDXCOMBO-0123456789",
    "UDXNFLSPREAD_NYGWSH26NOV122015_NYG3",
    `${NYG}_DAL`,
    "UDXNFLGAMEWIN_SEASEA26NOV152015_SEA",
    "UDXNFLGAMEWIN_NYGWSH26XXX122015_NYG",
    "UDXNFLGAMEWIN_NYGWSH26NOV122515_NYG",
    "UDXNFLGAMEWIN_NYGWSH26NOV002015_NYG",
  ])
    assert.equal(underdogSymbol(other), null, other);
  // a whole game's winner in any league, a draw among them; not a part of a game, not a spread
  assert.ok(UNDERDOG_ANY_WINNER.test("UDXEPLGAMEWIN_ARSCHE26NOV141000_DRAW") && UNDERDOG_ANY_WINNER.test(`${NYG}_NYG`) && !UNDERDOG_ANY_WINNER.test("UDXNFLGAMEWIN1H_NYGWSH26NOV122015_NYG") && !UNDERDOG_ANY_WINNER.test("UDXNFLSPREAD_NYGWSH26NOV122015_NYG3"));
  assert.ok(UNDERDOG_COMBO.test("UDXCOMBO-0123456789") && !UNDERDOG_COMBO.test(`${NYG}_NYG`));

  // the stamp carries its own offset from UTC, standard time and daylight time
  assert.equal(underdogMs("2026-11-18T00:00:00.033700223-05:00"), Date.UTC(2026, 10, 18, 5, 0, 0, 33));
  assert.equal(underdogMs("2026-07-17T19:05:00.5-04:00"), Date.UTC(2026, 6, 17, 23, 5, 0, 500));
  assert.equal(underdogMs("2026-11-18T05:00:00Z"), Date.UTC(2026, 10, 18, 5));
  for (const bad of ["", "create_ts", "2026-11-18 00:00:00", "2026-11-18T00:00:00"]) assert.equal(underdogMs(bad), null, bad);

  const row = { ticker_name: `${NYG}_NYG`, report_ticker: "x", date: "2026-11-12", create_ts: "2026-11-12T19:15:00.200000001-05:00", contracts_traded: 100, price: 48 };
  const trade = { symbol: `${NYG}_NYG`, date: "2026-11-12", t: START - 60 * MIN + 200, qty: 10_000, cents: 48 };
  assert.deepEqual(underdogTradeOf(row), trade);
  // numbers as text read the same; a part of a contract is kept to the hundredth
  assert.deepEqual(underdogTradeOf({ ...row, contracts_traded: "176.18", price: "48" }), { ...trade, qty: 17_618 });
  for (const bad of [null, {}, { ...row, ticker_name: "" }, { ...row, create_ts: "x" }, { ...row, contracts_traded: 0 }, { ...row, price: 101 }, { ...row, price: -1 }, { ...row, price: "" }]) assert.equal(underdogTradeOf(bad), null);
  assert.deepEqual(underdogPrintOf(trade), { symbol: trade.symbol, t: trade.t, price: 4800, qty: 10_000 });
  // 0 and 100 cents are prices under half a cent from either end, rounded: not a price to read a ticket or a lock at
  assert.deepEqual([underdogPrintOf({ ...trade, cents: 0 }), underdogPrintOf({ ...trade, cents: 100 })], [null, null]);

  // the market file: the contracts traded in the day and the open interest at its end; there is no result in it
  const market = { date: "2026-11-12", ticker_name: `${NYG}_NYG`, report_ticker: "x", payout_type: "Binary Option", open_interest: 0, daily_volume: 160.5, block_volume: 0, high: 70, low: 4, status: "Finalized" };
  assert.deepEqual(underdogMarketOf(market), { symbol: `${NYG}_NYG`, date: "2026-11-12", volume: 16_050, open: 0 });
  for (const bad of [null, {}, { ...market, date: "Nov 12" }, { ...market, open_interest: "x" }, { ...market, daily_volume: -1 }]) assert.equal(underdogMarketOf(bad), null);
  const line = underdogMarketLine(underdogMarketOf(market)!);
  assert.equal(line, `2026-11-12,${NYG}_NYG,16050,0`);
  assert.deepEqual(underdogMarketOfLine(line), underdogMarketOf(market));
  assert.equal(underdogMarketOfLine("2026-11-12,X,1"), null);
});

test("a day's file read as it arrives: each row the moment it closes, however the text is cut, and a piece that is no row passed over", async () => {
  const rows = [
    { ticker_name: `${NYG}_NYG`, date: "2026-11-12", create_ts: "2026-11-12T19:15:00.2-05:00", contracts_traded: 100, price: 48 },
    { ticker_name: `${NYG}_WSH`, date: "2026-11-12", create_ts: "2026-11-12T19:15:00.1-05:00", contracts_traded: 40, price: 53 },
    { ticker_name: "UDXCOMBO-1", date: "2026-11-12", create_ts: "2026-11-12T19:16:00-05:00", contracts_traded: 2.5, price: 7 },
  ];
  const body = JSON.stringify(rows, null, 2);
  const read = async (pieces: Array<string | Uint8Array>): Promise<unknown[]> => {
    const out: unknown[] = [];
    for await (const row of flatObjectsOf((async function* () { yield* pieces; })())) out.push(row);
    return out;
  };
  assert.deepEqual(await read([body]), rows);
  // cut every seven characters, and as bytes cut in the middle of a row
  assert.deepEqual(await read(body.match(/[\s\S]{1,7}/g)!), rows);
  const bytes = new TextEncoder().encode(body);
  assert.deepEqual(await read([bytes.slice(0, 90), bytes.slice(90, 91), bytes.slice(91)]), rows);
  assert.deepEqual(await read(["[]"]), []);
  assert.deepEqual(await read(['[{"a":1},{torn},{"b":2}', "]"]), [{ a: 1 }, { b: 2 }]);
  // a file that ends in the middle of a row gives the rows before it
  assert.deepEqual(await read(['[{"a":1},{"b":']), [{ a: 1 }]);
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

test("a game on the public schedule: the same two clubs the same way round, the schedule's own codes, a doubleheader by the ticker's time, and no guess where two games fit", () => {
  assert.deepEqual(underdogScheduleUrls("NFL", "2026-11-12"), [{ name: "NFL", url: "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=20261112&limit=400" }]);
  assert.deepEqual(underdogScheduleUrls("WNBA", "2026-07-28").map((u) => u.url), ["https://site.api.espn.com/apis/site/v2/sports/basketball/wnba/scoreboard?dates=20260728&limit=400"]);
  // college football is asked for once for each of its two divisions
  assert.deepEqual(underdogScheduleUrls("CFB", "2026-11-14"), [
    { name: "CFB-80", url: "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?dates=20261114&limit=400&groups=80" },
    { name: "CFB-81", url: "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?dates=20261114&limit=400&groups=81" },
  ]);
  assert.deepEqual([easternMinutes(START), easternMinutes(Date.UTC(2026, 6, 17, 23, 5))], [20 * 60 + 15, 19 * 60 + 5]);

  const nfl = scheduleGamesOf(scoreboard([{ id: "401", date: "2026-11-13T01:15Z", away: ["NYG", "New York Giants"], home: ["WSH", "Washington Commanders"], winner: "home" }]));
  const facts: RotheraGameFacts = { event: NYG, scheduleId: "401", startMs: START, names: { away: "New York Giants", home: "Washington Commanders" }, final: true, winner: "home" };
  assert.deepEqual(underdogScheduleMatch(underdogSymbol(`${NYG}_NYG`)!, nfl), facts);
  // the other way round is another game, and another pair is none
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXNFLGAMEWIN_WSHNYG26NOV122015_NYG")!, nfl), null);
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXNFLGAMEWIN_DALPHI26NOV122015_DAL")!, nfl), null);

  // where the exchange writes a club another way than the schedule: GSW is GS, and college's TAM is TA&M
  const g = (id: string, date: string, away: string, home: string): ScheduleGame => ({ id, startMs: Date.parse(date), codes: { away, home }, names: { away: `${away} club`, home: `${home} club` }, final: true, winner: "away" });
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXNBAGAMEWIN_GSWLAL26NOV132200_LAL")!, [g("7", "2026-11-14T03:00Z", "GS", "LAL")])?.scheduleId, "7");
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXNCAAMFBGAMEWIN_TAMLSU26SEP261930_TAM")!, [g("8", "2026-09-26T23:30Z", "TA&M", "LSU")])?.scheduleId, "8");
  // the map is a league's own: the NFL's WAS is not the schedule's WSH unless the exchange writes it so
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXNFLGAMEWIN_NYGWAS26NOV122015_NYG")!, nfl), null);

  // a doubleheader: the game nearest the ticker's time, the same game listed twice counted once
  const two = [g("4", "2026-08-04T22:10Z", "CHW", "BOS"), g("3", "2026-08-04T17:10Z", "CHW", "BOS"), g("3", "2026-08-04T17:10Z", "CHW", "BOS")];
  assert.deepEqual([underdogScheduleMatch(underdogSymbol("UDXMLBGAMEWIN_CWSBOS26AUG041310_CWS")!, two)?.scheduleId, underdogScheduleMatch(underdogSymbol("UDXMLBGAMEWIN_CWSBOS26AUG041810_BOS")!, two)?.scheduleId], ["3", "4"]);
  // a game listed twice by the schedule and no other: that game, whatever the ticker's time
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXMLBGAMEWIN_CWSBOS26AUG04_CWS")!, two.slice(1))?.scheduleId, "3");
  // two games and no time on the ticker, or a time as near to one as to the other: which one cannot be said
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXMLBGAMEWIN_CWSBOS26AUG04_CWS")!, two), null);
  assert.equal(underdogScheduleMatch(underdogSymbol("UDXMLBGAMEWIN_CWSBOS26AUG041540_CWS")!, two), null);
});

/**
 * Three days of the two files, Nov 12 to 14: NYG at WSH, paid out the day it was played with
 * WSH the winner; a game that tied, gone from the file after its day; one final and still open;
 * one still on and one not yet played; one the schedule does not have; one the exchange listed
 * twice; one that never traded; a lone contract; and rows that are not games of the leagues
 * read.
 */
function twoFiles(): { udx: UnderdogAssembler; facts: Map<string, RotheraGameFacts> } {
  const a = new UnderdogAssembler();
  const market = (date: string, symbol: string, open: number) => a.market(underdogMarketOf({ date, ticker_name: symbol, daily_volume: 100, open_interest: open })!);
  market("2026-11-12", `${NYG}_WSH`, 0);
  market("2026-11-12", `${NYG}_NYG`, 0);
  // the tie: open at the end of its day, and in no file after it
  market("2026-11-08", "UDXNFLGAMEWIN_DALPHI26NOV081300_DAL", 300);
  market("2026-11-08", "UDXNFLGAMEWIN_DALPHI26NOV081300_PHI", 300);
  // final on the schedule, one contract still open in the last file read
  market("2026-11-13", "UDXNBAGAMEWIN_GSWLAL26NOV132200_GSW", 900);
  market("2026-11-14", "UDXNBAGAMEWIN_GSWLAL26NOV132200_GSW", 0);
  market("2026-11-14", "UDXNBAGAMEWIN_GSWLAL26NOV132200_LAL", 900);
  market("2026-11-14", "UDXNHLGAMEWIN_EDMCGY26NOV141900_EDM", 500);
  market("2026-11-14", "UDXNHLGAMEWIN_EDMCGY26NOV141900_CGY", 500);
  market("2026-11-14", "UDXNFLGAMEWIN_SEALV26NOV151605_SEA", 500);
  market("2026-11-14", "UDXNFLGAMEWIN_SEALV26NOV151605_LV", 500);
  market("2026-11-14", "UDXNCAAMFBGAMEWIN_TAMLSU26NOV14_TAM", 0);
  market("2026-11-14", "UDXNCAAMFBGAMEWIN_TAMLSU26NOV14_LSU", 0);
  for (const event of ["UDXNCAAMFBGAMEWIN_OSUMICH26NOV141200", "UDXNCAAMFBGAMEWIN_OSUMICH26NOV14"]) for (const club of ["OSU", "MICH"]) market("2026-11-14", `${event}_${club}`, 0);
  market("2026-11-12", "UDXWNBAGAMEWIN_TORMIN2026JUL28_TOR", 0);
  market("2026-11-12", "UDXWNBAGAMEWIN_TORMIN2026JUL28_MIN", 0);
  market("2026-11-12", "UDXNBAGAMEWIN_MIAORL26NOV121900_MIA", 0);
  market("2026-11-12", "UDXCOMBO-1", 0);
  market("2026-11-12", "UDXNFLGAMEWIN1H_NYGWSH26NOV122015_NYG", 0);

  // times are Eastern: 19:15 is an hour before the start
  const trade = (symbol: string, time: string, cents: number, qty: number) => a.trade(underdogTradeOf({ ticker_name: symbol, date: `2026-11-${time.slice(0, 2)}`, create_ts: `2026-11-${time}-05:00`, contracts_traded: qty, price: cents })!);
  // 100 of NYG at 48 cents; WSH at 53 beside it, so both are buys
  trade(`${NYG}_WSH`, "12T19:15:00.100", 53, 40);
  trade(`${NYG}_NYG`, "12T19:15:00.200", 48, 100);
  // in play WSH falls to 31: with NYG last at 48 the two add to under $1, a sale
  trade(`${NYG}_WSH`, "12T20:54:30", 31, 20);
  // 40 minutes in: NYG at 70 and 69 in one minute, the 69 a sale
  trade(`${NYG}_NYG`, "12T20:55:01.000000001", 70, 10);
  trade(`${NYG}_NYG`, "12T20:55:02", 69, 30);
  trade(`${NYG}_NYG`, "12T20:55:03.5", 70, 10);
  // then it goes the other way: 4 cents and 97 add to $1.01, so both are read as buys; the last trades are at the ends and are passed over
  trade(`${NYG}_NYG`, "12T22:30:00", 4, 10);
  trade(`${NYG}_WSH`, "12T22:30:00", 97, 10);
  trade(`${NYG}_NYG`, "12T23:10:00", 0, 5);
  trade(`${NYG}_WSH`, "12T23:10:01", 100, 5);
  trade("UDXNFLGAMEWIN_DALPHI26NOV081300_DAL", "08T12:00:00", 50, 10);
  trade("UDXNBAGAMEWIN_GSWLAL26NOV132200_LAL", "13T21:00:00", 50, 10);
  trade("UDXNHLGAMEWIN_EDMCGY26NOV141900_EDM", "14T18:00:00", 50, 10);
  trade("UDXNFLGAMEWIN_SEALV26NOV151605_SEA", "14T18:00:00", 50, 10);
  trade("UDXNCAAMFBGAMEWIN_TAMLSU26NOV14_TAM", "14T11:00:00", 50, 10);
  trade("UDXNCAAMFBGAMEWIN_OSUMICH26NOV141200_OSU", "14T11:00:00", 50, 10);
  trade("UDXNCAAMFBGAMEWIN_OSUMICH26NOV14_MICH", "14T11:00:00", 50, 10);
  trade("UDXNBAGAMEWIN_MIAORL26NOV121900_MIA", "12T18:00:00", 50, 10);
  trade("UDXCOMBO-1", "12T19:15:00", 7, 5);
  trade("UDXNFLGAMEWIN1H_NYGWSH26NOV122015_NYG", "12T19:15:00", 47, 5);

  const days: Record<string, ScheduleGame[]> = {
    "NFL|2026-11-12": scheduleGamesOf(scoreboard([{ id: "401", date: "2026-11-13T01:15Z", away: ["NYG", "New York Giants"], home: ["WSH", "Washington Commanders"], winner: "home" }])),
    "NFL|2026-11-08": scheduleGamesOf(scoreboard([{ id: "402", date: "2026-11-08T18:00Z", away: ["DAL", "Dallas Cowboys"], home: ["PHI", "Philadelphia Eagles"] }])),
    "NBA|2026-11-13": scheduleGamesOf(scoreboard([{ id: "403", date: "2026-11-14T03:00Z", away: ["GS", "Golden State Warriors"], home: ["LAL", "Los Angeles Lakers"], winner: "home" }])),
    "NHL|2026-11-14": scheduleGamesOf(scoreboard([{ id: "404", date: "2026-11-15T00:00Z", away: ["EDM", "Edmonton Oilers"], home: ["CGY", "Calgary Flames"], status: "STATUS_IN_PROGRESS" }])),
    "CFB|2026-11-14": scheduleGamesOf(scoreboard([{ id: "405", date: "2026-11-14T17:00Z", away: ["OSU", "Ohio State Buckeyes"], home: ["MICH", "Michigan Wolverines"], winner: "away" }])),
  };
  const facts = new Map<string, RotheraGameFacts>();
  for (const s of a.played(LAST_DAY)) {
    const f = underdogScheduleMatch(s, days[`${s.league}|${s.day}`] ?? []);
    if (f) facts.set(f.event, f);
  }
  return { udx: a, facts };
}
const LAST_DAY = "2026-11-14";

function recordOf(udx: UnderdogAssembler, facts: ReadonlyMap<string, RotheraGameFacts>): UnderdogRecord {
  const read = udx.games(facts, LAST_DAY);
  return underdogRecordOf(read.games, {
    builtAt: "2026-11-15T00:00:00.000Z",
    firstDay: "2026-11-12",
    lastDay: LAST_DAY,
    days: 3,
    leagues: ["nfl", "cfb", "mlb", "nba", "nhl", "wnba"],
    exchange: { all: { prints: 20, contracts: 325, usd: 150 }, combos: { prints: 5, contracts: 100, usd: 30 }, games: { prints: 12, contracts: 200, usd: 100 }, winners: { prints: udx.prints, contracts: udx.qty / 100, usd: 90 } },
    whole: { rows: 20, agree: 19 },
    edge: udx.edge,
    listed: read.listed,
    untraded: read.untraded,
    unfinished: read.unfinished,
    unsettled: read.unsettled,
    noStart: read.noStart,
    twice: read.twice,
  });
}

test("a game out of the two files: two contracts both paid out, the start, the names and the result from the schedule, the trades by the exchange's clock, and why each of the rest is left out", () => {
  const { udx, facts } = twoFiles();
  // the games asked of the schedule have two contracts, a trade and a day no later than the last read: not the one to come, the one never traded, the lone contract
  assert.deepEqual(udx.played(LAST_DAY).map((s) => s.event).sort(), ["UDXNBAGAMEWIN_GSWLAL26NOV132200", "UDXNCAAMFBGAMEWIN_OSUMICH26NOV14", "UDXNCAAMFBGAMEWIN_OSUMICH26NOV141200", "UDXNCAAMFBGAMEWIN_TAMLSU26NOV14", "UDXNFLGAMEWIN_DALPHI26NOV081300", NYG, "UDXNHLGAMEWIN_EDMCGY26NOV141900"]);
  assert.deepEqual([...facts.keys()].sort(), ["UDXNBAGAMEWIN_GSWLAL26NOV132200", "UDXNCAAMFBGAMEWIN_OSUMICH26NOV14", "UDXNCAAMFBGAMEWIN_OSUMICH26NOV141200", "UDXNFLGAMEWIN_DALPHI26NOV081300", NYG, "UDXNHLGAMEWIN_EDMCGY26NOV141900"]);
  // every trade of a full-game winner of the leagues read is counted, the two at 0 and 100 cents among them; a combo's and a half's are not
  assert.deepEqual([udx.prints, udx.qty, udx.edge], [18, 32_000, 2]);

  const read = udx.games(facts, LAST_DAY);
  // nine games listed with two contracts; the lone Miami contract is not one
  assert.deepEqual([read.listed, read.untraded, read.unfinished, read.unsettled, read.noStart, read.twice], [9, 1, 2, 1, 1, 2]);
  assert.deepEqual(read.games.map((g) => [g.league, g.event, g.winner, g.startMs]), [["NFL", "UDXNFLGAMEWIN_DALPHI26NOV081300", null, Date.UTC(2026, 10, 8, 18, 0)], ["NFL", NYG, "home", START]]);
  const g = read.games[1];
  assert.deepEqual([g.symbols, g.names], [{ away: `${NYG}_NYG`, home: `${NYG}_WSH` }, { away: "New York Giants", home: "Washington Commanders" }]);
  assert.deepEqual(g.prints.map((p) => [p.symbol.slice(-3), p.t - START, p.price / 100, p.qty / 100]), [["WSH", -60 * MIN + 100, 53, 40], ["NYG", -60 * MIN + 200, 48, 100], ["WSH", 39.5 * MIN, 31, 20], ["NYG", 40 * MIN + 1000, 70, 10], ["NYG", 40 * MIN + 2000, 69, 30], ["NYG", 40 * MIN + 3500, 70, 10], ["NYG", 135 * MIN, 4, 10], ["WSH", 135 * MIN, 97, 10]]);

  // paid out reads two ways. The tie was open at the end of its day and is in no later file: counted. Were its day the last one read, it would not be
  const early = new UnderdogAssembler();
  for (const club of ["DAL", "PHI"]) early.market(underdogMarketOf({ date: "2026-11-08", ticker_name: `UDXNFLGAMEWIN_DALPHI26NOV081300_${club}`, daily_volume: 100, open_interest: 300 })!);
  early.trade(underdogTradeOf({ ticker_name: "UDXNFLGAMEWIN_DALPHI26NOV081300_DAL", date: "2026-11-08", create_ts: "2026-11-08T12:00:00-05:00", contracts_traded: 10, price: 50 })!);
  const tie = new Map([["UDXNFLGAMEWIN_DALPHI26NOV081300", facts.get("UDXNFLGAMEWIN_DALPHI26NOV081300")!]]);
  assert.deepEqual([early.games(tie, "2026-11-08").unsettled, early.games(tie, "2026-11-08").games.length], [1, 0]);
  // a later day's file with nothing of it in it: paid out on a day it did not trade
  early.market(underdogMarketOf({ date: "2026-11-09", ticker_name: `${NYG}_NYG`, daily_volume: 1, open_interest: 1 })!);
  assert.deepEqual([early.games(tie, "2026-11-09").unsettled, early.games(tie, "2026-11-09").games.length], [0, 1]);
  // a schedule that does not have the game as played to the end counts nothing
  assert.equal(udx.games(new Map([[NYG, { ...facts.get(NYG)!, final: false, winner: null }]]), LAST_DAY).games.length, 0);

  // as the replay reads it: a trade read as a sale is kept three cents under its price
  assert.equal(UNDERDOG_SALE_UNDER, 300);
  const c = capsuleOfUnderdog(g);
  assert.deepEqual([c.event, c.league, c.winner, c.book, c.awayName, c.homeName], [NYG, "nfl", "home", { away: [], home: [] }, "New York Giants", "Washington Commanders"]);
  assert.deepEqual(c.trades.away.map((t) => [t.t - START, t.price, t.buy]), [[-60 * MIN + 200, 4800, true], [40 * MIN + 1000, 7000, true], [40 * MIN + 2000, 6900 - UNDERDOG_SALE_UNDER, false], [40 * MIN + 3500, 7000, true], [135 * MIN, 400, true]]);
  assert.deepEqual(c.trades.home.map((t) => [t.t - START, t.price, t.buy]), [[-60 * MIN + 100, 5300, true], [39.5 * MIN, 3100 - UNDERDOG_SALE_UNDER, false], [135 * MIN, 9700, true]]);
  assert.equal(capsuleOfUnderdog({ ...g, league: "CFB" }).league, "cfb");
  // the book as the trades show it: 48 beside 53, 70 beside 31 twice and 97 beside 4 add to $1.01, within three cents of $1
  assert.deepEqual(pairWidths(g, UNDERDOG_SALE_UNDER), { over: 4, within: 4 });

  // the exchange's fee: 7% of the price times one minus the price. 100 at 48 cents is $48.00 and $1.75 of fee
  assert.deepEqual(UNDERDOG_FEE, { theta: 0.07 });
  const r = replayUnderdogGame(g);
  assert.equal(r.label, "New York Giants at Washington Commanders");
  const back = lockTallyOf(r, "live_back80", "pre", "small");
  assert.deepEqual([back.n, back.lost, back.lostStake, Math.round(back.minutesSum)], [1, 1, 49_750_000, 40]);
  // the whole stake back, to within a contract's price
  assert.ok(back.lostCash >= back.lostStake && back.lostCash < back.lostStake + 660_000);
  assert.deepEqual(backStories(r.stories ?? []).map((s) => [s.side, s.team, s.qty, s.price, s.atMs - START, s.bid, s.fromBook, s.won]), [["away", "New York Giants", 10_000, 4800, 40 * MIN + 2000, 6600, false, false]]);

  // the record: the game with a result counted, the tie not, the per-game rows not kept
  const rec = recordOf(udx, facts);
  assert.deepEqual([rec.v, rec.replay, rec.fee, rec.saleUnderCents, rec.pairs, rec.noResult, rec.report.all.games, rec.report.games, rec.report.noResult, Object.keys(rec.report.byLeague)], [1, REPLAY_VERSION, UNDERDOG_FEE, 3, { over: 4, within: 4 }, 1, 1, [], [], ["nfl"]]);
  assert.equal(rec.report.all.games + rec.noResult + rec.untraded + rec.unfinished + rec.unsettled + rec.noStart + rec.twice, rec.listed);
});

test("the record that ships with the code: of this replay's version, whole, its counts add up, and every game in it is one the schedule has", () => {
  const rec = loadUnderdogRecord();
  assert.ok(rec, "src/sportsVenues/underdogSeed/record.json is there and of this version");
  assert.deepEqual([rec.v, rec.replay, rec.fee, rec.saleUnderCents, rec.leagues], [1, REPLAY_VERSION, UNDERDOG_FEE, UNDERDOG_SALE_UNDER / 100, ["nfl", "cfb", "mlb", "nba", "nhl", "wnba"]]);
  assert.equal(rec.firstDay, "2026-07-17");
  assert.ok(rec.lastDay >= "2026-11-20" && rec.days >= 123);
  const t = rec.report.all;
  // every game listed is counted or is one of the six kinds left out
  assert.ok(t.games >= 2900);
  assert.equal(t.games + rec.noResult + rec.untraded + rec.unfinished + rec.unsettled + rec.noStart + rec.twice, rec.listed);
  assert.ok(rec.noStart + rec.twice < t.games / 100, "the schedule is missing or at odds on fewer than one game in a hundred");
  assert.ok(rec.unsettled < t.games / 100, "a game final on the schedule is paid out in the files but for the last day's");
  assert.deepEqual(Object.keys(rec.report.byLeague).sort(), ["cfb", "mlb", "nba", "nfl", "nhl", "wnba"]);
  assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + l.games, 0), t.games);
  const all = openTallyOf(t);
  const retail = openTallyOf(t, "all", "small");
  assert.equal(all.lost + all.won, all.n);
  assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + openTallyOf(l).n, 0), all.n);
  assert.ok(retail.n > 2_500_000 && retail.n <= all.n && retail.lostAheadEver <= retail.lost);
  const back = lockTallyOf(t, "live_back80", "all", "small");
  assert.equal(back.lost + back.won, back.n);
  assert.ok(back.n <= back.eligible && back.eligible === retail.n);
  // stake back returns the stake, to within a contract's price on each ticket
  assert.ok(back.lostCash >= back.lostStake && back.lostCash < back.lostStake * 1.01);
  // the trades: the leagues read are part of the game winners, which with the combos are part of the exchange
  const x = rec.exchange;
  for (const k of ["prints", "contracts", "usd"] as const) assert.ok(x.winners[k] < x.games[k] && x.games[k] + x.combos[k] < x.all[k], k);
  assert.ok(x.combos.prints > x.all.prints / 2, "more than half of the trades are combos");
  // the two files agree on all but a few of the days a contract traded
  assert.ok(rec.whole.rows > 16_000 && rec.whole.agree <= rec.whole.rows && rec.whole.agree / rec.whole.rows > 0.99);
  assert.ok(rec.edge < x.winners.prints / 1000);
  // the book is three cents wide or less on more than nine trades in ten: what the three cents under rest on
  assert.ok(rec.pairs.over > 1_000_000 && rec.pairs.within / rec.pairs.over > 0.93 && rec.pairs.within <= rec.pairs.over);
  // nothing priced at a book: the files carry none
  assert.equal(t.gamesWithBook, 0);
  assert.equal(back.atBook, 0);
  assert.deepEqual([rec.report.games, rec.report.noResult], [[], []]);
  assert.ok(rec.runs.length >= 6 && rec.runs.every((r) => rec.leagues.includes(r.league)));
  const limit = lockTallyOf(t, "live_limit50", "all", "small");
  const both = lockTallyOf(t, "live_back_or_limit", "all", "small");
  assert.ok(limit.eligible === retail.n && limit.n > back.n && both.n > limit.n && both.n <= back.n + limit.n);

  // the games file beside it: a game the schedule has as final is there once, and a game the record tells of is in it with the same start and result
  const facts = rotheraFactsOfGamesFile(readFileSync(UNDERDOG_GAMES_PATH, "utf8"));
  assert.ok(facts.size >= t.games + rec.noResult);
  const final = [...facts.values()].filter((f) => f.final);
  assert.equal(new Set(final.map((f) => f.scheduleId)).size, final.length - rec.twice);
  for (const f of facts.values()) assert.ok(/^UDX(NFL|NCAAMFB|MLB|NBA|NHL|WNBA)GAMEWIN_/.test(f.event) && f.scheduleId && f.startMs > Date.UTC(2026, 6, 16) && f.names.away && f.names.home, f.event);
  for (const run of rec.runs) assert.deepEqual([facts.get(run.event)?.startMs, facts.get(run.event)?.winner, facts.get(run.event)?.names], [run.startMs, run.winner, run.names], run.event);

  assert.equal(loadUnderdogRecord(join(tmpdir(), "no-such-record.json")), null);
  const other = join(mkdtempSync(join(tmpdir(), "underdog-rec-")), "record.json");
  writeFileSync(other, JSON.stringify({ ...rec, replay: REPLAY_VERSION + 1 }));
  assert.equal(loadUnderdogRecord(other), null);
});

test("a rebuilt record: the same but for its date is no change, and one that reads less than the record in place does not take its place", () => {
  const rec = loadUnderdogRecord()!;
  const games = (n: number): UnderdogRecord => ({ ...rec, report: { ...rec.report, all: { ...rec.report.all, games: n } } });
  assert.ok(sameUnderdogRecord(rec, { ...rec, builtAt: "2030-01-01T00:00:00.000Z" }));
  assert.ok(!sameUnderdogRecord(rec, { ...rec, lastDay: "2030-01-01" }));
  assert.equal(underdogStepsBack(rec, { ...games(rec.report.all.games + 40), lastDay: "2030-01-01", days: rec.days + 1 }), null);
  assert.equal(underdogStepsBack(null, rec), null);
  assert.equal(underdogStepsBack({ ...rec, lastDay: "2026-11-20" }, { ...rec, lastDay: "2026-11-10" }), "it ends on 2026-11-10 and the record in place ends on 2026-11-20");
  assert.equal(underdogStepsBack({ ...rec, firstDay: "2026-07-17" }, { ...rec, firstDay: "2026-08-01" }), "it starts on 2026-08-01 and the record in place starts on 2026-07-17");
  assert.equal(underdogStepsBack({ ...rec, days: 123 }, { ...rec, days: 100 }), "it reads 100 days and the record in place reads 123");
  assert.equal(underdogStepsBack(games(2907), games(2906)), "it counts 2906 finished games and the record in place counts 2907");
});

interface Out {
  status: number;
  body: string;
  headers: Record<string, string>;
}
const words = (html: string): string =>
  html
    .replace(/<script>[\s\S]*?<\/script>/g, "")
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ");

test("the page made for Underdog: under its own key and no other, the record's figures, the ticket and its lock three cents under the trade, and nothing of how a lock is made", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-ud-"));
  const { udx, facts } = twoFiles();
  const rec = recordOf(udx, facts);
  const recordPath = join(dir, "record.json");
  writeFileSync(recordPath, JSON.stringify(rec));
  const make = (underdogRecordPath: string | null) => new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { prospect: READER, internal: INTERNAL, underdog: KEY, "underdog-first": FIRST_KEY }, hostKeys: ["host-key"], underdogRecordPath });
  const collector = make(recordPath);
  const getFrom = (c: SportsCollector, path: string): Out | null => {
    const out: Out = { status: 0, body: "", headers: {} };
    const res = { writeHead: (status: number, headers: Record<string, string>) => ((out.status = status), (out.headers = headers), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    return c.audience({} as IncomingMessage, res, new URL(path, "http://localhost")) ? out : null;
  };
  const get = (path: string) => getFrom(collector, path);

  // the keys: each its own and long enough
  assert.deepEqual(AUDIENCES.filter((a) => /underdog/i.test(`${a.id}${a.base}${a.keyEnv}`)).map((a) => [a.id, a.base, a.keyEnv, a.name, a.kind]), [["underdog", "/underdog", "UNDERDOG_PAGE_KEY", "Underdog", "exchange"], ["underdog-first", "/first/underdog", "UNDERDOG_FIRST_KEY", "Underdog", "first"]]);
  const at = AUDIENCES.findIndex((x) => x.id === "underdog");
  const state = (env: Record<string, string>) => (sportsCollectorFromEnv({ SPORTS_VENUES_DATA_DIR: join(dir, "env"), ...env }).health().audiencePages as string[])[at];
  assert.equal(state({}), "off: its key is not set");
  assert.equal(state({ UNDERDOG_PAGE_KEY: KEY }), "on");
  assert.equal(state({ UNDERDOG_PAGE_KEY: "short" }), "off: its key is shorter than 16 characters");
  for (const shared of ["PROSPECT_PAGE_KEY", "LOCK_IN_INTERNAL_KEY", "DRAFTKINGS_PAGE_KEY", "NOVIG_PAGE_KEY", "ROBINHOOD_PAGE_KEY", "UNDERDOG_FIRST_KEY", "BTC_CURVE_TOKEN", "SPORTS_VENUES_TOKEN"]) assert.equal(state({ UNDERDOG_PAGE_KEY: KEY, [shared]: KEY }), "off: its key is the same as another key of this service", shared);
  // no other key opens it, it opens nothing else, and it is one address
  for (const path of ["/underdog", "/underdog?k=host-key", `/underdog?k=${READER}`, `/underdog?k=${INTERNAL}`, `/underdog?k=${FIRST_KEY}`, `/underdog?k=${KEY}x`, `/underdog/api?k=${KEY}`, `/underdog/card?k=${KEY}`, `/prospect?k=${KEY}`, `/lockin?k=${KEY}`, `/draftkings?k=${KEY}`, `/robinhood?k=${KEY}`, `/first/underdog?k=${KEY}`, "/first/underdog"]) assert.deepEqual([get(path)?.status, get(path)?.body], [404, "not found"], path);
  assert.equal(collector.health().underdogThrough, LAST_DAY);

  const page = get(`/underdog?k=${KEY}`)!;
  assert.equal(page.status, 200);
  assert.deepEqual([page.headers["referrer-policy"], page.headers["cache-control"], page.headers["x-robots-tag"]], ["no-referrer", "no-store", "noindex, nofollow"]);
  const html = page.body;
  assert.match(html, /<title>Lock in on Underdog · Underdog<\/title>/);
  assert.match(html, /<p class="by">What UDX's public trade files show · Prepared for Underdog by Atticus</);
  assert.ok(!html.includes("—") && !html.includes('http-equiv="refresh"'));
  assert.match(html, /Games counted <b>1<\/b> <small>1 leagues · files of Nov 12, 2026 to Nov 14, 2026<\/small>/);
  // four tickets: NYG's before the start and its two in play at 70 cents, which lost, and WSH's at 53 (its 97 is past 95 cents)
  assert.match(html, /<span class="hl">3 of them, 75%, finished at \$0<\/span>/);
  assert.match(html, /<span class="hl">1 of those losing tickets \(33%\) were ahead at some point<\/span>/);
  assert.match(html, /The files do not say which way a trade went; that is read from its price, and the notes at the foot say how far that reading can be off\. A game's start and its result are read from a public schedule\./);
  // the ticket told: 100 at 48 cents is $48.00 and $1.75 of fee; the trade it is taken at and the three cents under it; how it ended
  assert.match(html, /<p class="dim">NFL · New York Giants at Washington Commanders<\/p>/);
  assert.match(html, /someone buys 100 contracts of New York Giants to win at 48¢\. That is <b>\$49\.75<\/b> with the fee counted\./);
  assert.match(html, /40 min into the game the contract trades at 69¢\. Lock in there, counted three cents lower at 66¢: <b>\$49\.75<\/b> back in cash, the whole stake, and \$22\.77 still to win\./);
  assert.match(html, /<b>New York Giants lost\.<\/b> Held to the end as it was: <b class="bad">\$0\.00<\/b>\. With Lock in: <b class="ok">\$49\.75<\/b>\./);
  // the ticket a limit closes: 40 at 53 cents is $21.20 and 70 cents of fee; closed at 28 cents less 57 cents of fee is $10.63, and it went on to win $40.00
  assert.match(html, /someone buys 40 contracts of Washington Commanders to win at 53¢\. That is <b>\$21\.90<\/b> with the fee counted\./);
  assert.match(html, /40 min into the game the contract trades at 31¢, counted three cents lower at 28¢\. The ticket is worth half of what was paid or less\. A loss limit closes it there: <b>\$10\.63<\/b> back in cash\./);
  assert.match(html, /<b>Washington Commanders came back and won\.<\/b> Held to the end as it was: \$40\.00\. With the limit: <b>\$10\.63<\/b>\. The limit cost \$29\.37 of the win\./);
  assert.match(html, /<span class="hl">Retail tickets that finish at \$0: 75% as it is today, 50% with stake back, 50% with stake back and the loss limit together\.<\/span>/);
  // with nothing asked for, the card is that ticket at that price: $49.75 comes from 77.23 contracts at 66 cents less $1.22 of fee, and 22.77 ride
  assert.match(html, /name="paid" [^>]*value="48"/);
  assert.match(html, /name="price" [^>]*value="66"/);
  assert.match(html, /Position <b>100 contracts at 48¢<\/b> <small>paid \$49\.75 with the fee<\/small>/);
  assert.match(html, /<h3>Stake back<\/h3>.*?<small>Cash now<\/small><b>\$49\.75<\/b>.*?<small>Total if they win<\/small><b>\$72\.52<\/b>.*?<small>Stake returned<\/small><b>100%<\/b>/s);
  assert.match(html, /Cash figures are after the fee, at most 1\.75¢ a contract\./);
  const link = /href="(\/underdog\?k=[^"]*)#lock"/.exec(html)![1].replace(/&amp;/g, "&");
  assert.equal(link, `/underdog?k=${KEY}&n=100&paid=48&price=66`);
  assert.ok(get(link)!.body.includes("<small>Total if they win</small><b>$72.52</b>"));
  assert.match(get(`/underdog?k=${KEY}&n=10&paid=48&price=98`)!.body, /The price is 98¢\. Outside 5¢ to 95¢ the result is all but known and no lock is shown\./);
  // every link is to the page itself, and no other page, venue or reader is named
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length === 2 && hrefs.every((h) => h.startsWith(`/underdog?k=${KEY}&amp;n=`)), hrefs.join(" "));
  const views = [html, get(`/underdog?k=${KEY}&n=10&paid=90&price=50`)!.body, get(`/underdog?k=${KEY}&n=10&paid=48&price=98`)!.body];
  for (const view of views) {
    assert.equal(/Kalshi|Polymarket|Novig|ProphetX|Crypto\.com|Prospect|ParlayX|DraftKings|DKeX|ForecastEx|Robinhood|Rothera|Susquehanna|\/sports|\/pairs|\/lockin|\/prospect|BTC|host-key|internal/i.exec(view), null);
    // held back: the order behind a lock, how it is sized, where the check of the reading was made
    const held = /\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b|another exchange|other exchange|live_back|pre_wide|40%|80%/i.exec(view);
    assert.equal(held, null, held ? `the page says "${held[0]}"` : "");
    assert.equal(/\byou\b|\byour\b|guarantee|risk-free|risk free|protect/i.exec(view.replace(/<script>[\s\S]*?<\/script>/g, "")), null);
  }
  // what the files cannot say is said, with the record's own counts
  const q = ROTHERA_READING;
  for (const told of [
    new RegExp(`<b>Which way a trade went\\.</b> The files give a trade's time, price and size, not which way it went\\. It is read from the price\\. Checked on ${q.games} games of a public tape that does say, read the way UDX is read here: the tickets counted came out ${q.ticketsUnder}% under the true count`),
    /<b>The result\.<\/b> The files give no result\. Each game's winner is the one ESPN's public schedule gives, with its start and its clubs' names, matched on the league, the day and the two clubs\. Nothing in the files can bear a result out: a game's last trade is often before its end\./,
    /<b>Whose trades\.<\/b> Every participant of the exchange\. The files do not say which trades are customers'\./,
    /Every lock is worked out three cents under a price that traded on that contract at that moment\..*they add to no more than \$1\.03 for 100% of them\./,
    /The two files were held against each other, a contract and a day at a time: the trades in one add to the contracts traded in the other on 19 of 20\./,
    /Contracts on a team to win a game in the NFL, college football, MLB, the NBA, the NHL and the WNBA: 18 of the 20 trades in those files and 60% of the money traded\. Combos are 25% of the trades and 20% of the money\. The files give a combo a number and not what it is made of, so combos are counted here and not replayed\./,
    /1 of 9 listed\. Of the rest, 2 were not played or not final on the schedule by the last day read, 1 were final and not yet paid out in the files read, 1 could not be matched to one game on the schedule, 2 were listed twice for one game, 1 never traded and 1 ended with no winner\./,
    /A game's start is its scheduled start; a game that began late is read as in play from the scheduled time\./,
    /UDX's fee on an order that takes the price is in every figure, on the purchase and again on the lock: 7% of the price times one minus the price, which is at most 1\.75¢ a contract\. An order left resting has paid a quarter of that since September 11, so a ticket filled that way is counted as costing more than it did\. The fee is read from UDX's fee schedule as others report it, not from the schedule itself\./,
    /<b>What a combo is made of\.<\/b> Combos are 25% of the trades on UDX, and the files give each one a number and nothing of the games in it\. Underdog's records say what each is made of, so the same count can be made on them\./,
  ])
    assert.match(html, told);
  assert.equal((html.match(/<aside class="why"><b>For Underdog<\/b>/g) ?? []).length, 7);
  assert.match(html, /<h2><span class="n">8<\/span>What Underdog's own records would answer<\/h2>/);
  assert.match(html, /Underdog stays the app and UDX the exchange\. Atticus takes no side of it\./);

  // the calculator: the table as rendered is exchangeRows at this page's defaults, a cent and a half a contract
  const base = JSON.parse(/id="dk-calc" data-base="([^"]+)"/.exec(html)![1].replace(/&quot;/g, '"')) as Record<string, Record<string, BrokerBase> & { games: number }>;
  assert.deepEqual(Object.keys(base), ["all", "nfl"]);
  assert.deepEqual(Object.keys(base.all), ["games", ...EXCHANGE_OPTIONS.map((o) => o.key)]);
  assert.equal(base.all.stake_back.orders, lockTallyOf(rec.report.all, "live_back80", "all", "small").n);
  assert.deepEqual(UNDERDOG_DEFAULTS, { adoption: 10, feeCents: 1.5 });
  const cell = (id: string) => new RegExp(`id="r-${id}">([^<]*)<`).exec(html)![1];
  const first = exchangeRows(base.all.stake_back, UNDERDOG_DEFAULTS.adoption, UNDERDOG_DEFAULTS.feeCents);
  assert.deepEqual([cell("orders"), cell("contracts"), cell("fees"), cell("saved"), cell("returned")], [String(first.orders), String(first.contracts), `$${first.fees}`, String(first.saved), `$${first.returned}`]);
  assert.match(html, /id="d-fee" type="number" min="0" step="0\.1" value="1\.5"/);
  assert.match(html, /The last box starts at 1\.5¢: the exchange's fee on an order that takes the price is 1\.75¢ a contract at 50¢ and less either side of it\./);
  // no id is on two elements of any view
  for (const [name, view] of Object.entries({ html, sum: get(`/underdog?k=${KEY}&n=250&paid=40&price=70`)!.body })) assert.deepEqual(pageDom(view).duplicates(), [], `${name}: an id on two elements`);

  // the first look: its own key, the same record, the results and not how
  for (const path of [`/first/underdog?k=${READER}`, `/first/underdog?k=host-key`, `/first/underdog/api?k=${FIRST_KEY}`, `/first/robinhood?k=${FIRST_KEY}`, `/first/kalshi?k=${FIRST_KEY}`]) assert.deepEqual([get(path)?.status, get(path)?.body], [404, "not found"], path);
  const look = get(`/first/underdog?k=${FIRST_KEY}`)!;
  assert.equal(look.status, 200);
  const said = words(look.body);
  assert.ok(said.includes("From UDX's public daily files · Prepared for Underdog by Atticus") && said.includes("Across 1 games on UDX") && said.includes("The files give no result: each game's winner and its start are from ESPN's public schedule."));
  assert.ok(said.includes("Contracts on a team to win a game in the NFL, college football, MLB, the NBA, the NHL and the WNBA: 60% of the money traded in those files. Combos are 25% of the trades and 20% of the money. The files give a combo a number and not what it is made of, so combos are counted and not followed. No other market is covered."));
  assert.ok(said.includes("The exchange's fee on an order that takes the price is counted, at most 1.75¢ a contract."));
  assert.ok(!look.body.includes("—"));
  assert.equal(FIRST_LOOK_HELD.exec(said), null);
  assert.equal(/Kalshi|Polymarket|Novig|ProphetX|Crypto\.com|Prospect|DraftKings|DKeX|Robinhood|Rothera/i.exec(said), null);
  // the full page is where the first look sends its reader only when that page is on, and never with its key
  assert.ok(!look.body.includes(KEY));
  assert.equal(get(`/first/underdog/card?k=${FIRST_KEY}`)!.status, 200);
  assert.deepEqual([underdogFirst(null).report, underdogFirst(null).venue.notes, underdogFirst(null).span], [null, [], ""]);

  // with no record the page says so and shows no figure
  const bare = getFrom(make(null), `/underdog?k=${KEY}`)!;
  assert.equal(bare.status, 200);
  assert.match(bare.body, /The record of UDX's games is not on this service yet\./);
  assert.ok(!bare.body.includes('<div class="kpis'));
  assert.equal(make(null).health().underdogThrough, null);
  collector.stop();
});

test("the page on the record that ships with the code: its own figures, one of the latest games set once, and the games named away at home", () => {
  const rec = loadUnderdogRecord()!;
  const collector = new SportsCollector({ dataDir: mkdtempSync(join(tmpdir(), "sv-ud-real-")), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { underdog: KEY, "underdog-first": FIRST_KEY }, hostKeys: [] });
  const get = (path: string): { status: number; body: string } => {
    const out = { status: 0, body: "" };
    const res = { writeHead: (status: number) => ((out.status = status), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    assert.ok(collector.audience({} as IncomingMessage, res, new URL(path, "http://localhost")));
    return out;
  };
  const out = get(`/underdog?k=${KEY}`);
  assert.equal(out.status, 200);
  const t = rec.report.all;
  const retail = openTallyOf(t, "all", "small");
  const pct = (a: number, b: number) => `${Math.round((a / b) * 100)}%`;
  const lead = `Across ${t.games.toLocaleString("en-US")} games on UDX, ${pct(retail.lost, retail.n)} of retail tickets on a team to win finished at $0, and ${pct(retail.lostAheadEver, retail.lost)} of those were ahead at some point in the game.`;
  assert.ok(out.body.includes(lead));
  // the game set once is the latest listed, told "Away at Home" in its list and on its card
  const run = rec.runs.find((r) => r.league === "nfl") ?? rec.runs[0];
  assert.ok(out.body.includes(`${run.names.away} at ${run.names.home} · started `) && !out.body.includes(`${run.names.away} v ${run.names.home}`));
  assert.match(out.body, /counted three cents lower at/);
  assert.match(out.body, /<small>6 leagues · files of Jul 17, 2026 to /);
  // every league of the record is in the league table, college football by its name
  for (const name of ["NFL", "College football", "MLB", "NBA", "NHL", "WNBA"]) assert.ok(out.body.includes(`<b>${name}</b>`) || out.body.includes(`>${name}<`), name);
  assert.ok(!out.body.includes("—"));
  assert.deepEqual(pageDom(out.body).duplicates(), []);
  const look = get(`/first/underdog?k=${FIRST_KEY}`);
  assert.equal(look.status, 200);
  assert.ok(words(look.body).includes(lead));
  assert.equal(FIRST_LOOK_HELD.exec(words(look.body)), null);
  collector.stop();
});
