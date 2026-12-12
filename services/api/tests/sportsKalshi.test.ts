/**
 * Kalshi's game-winner markets from its public trade data: the tickers and rows read, the fills
 * of one order taken as one, a game matched to the public schedule, a game replayed, the record
 * that ships with the code, and the first look made for Kalshi with its key.
 *
 * Run: npx tsx --test tests/sportsKalshi.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AUDIENCES } from "../src/sportsVenues/audiences";
import { SportsCollector } from "../src/sportsVenues/collector";
import { FIRST_LOOK_HELD, firstFigures, kalshiFirst, renderFirstLookHtml } from "../src/sportsVenues/firstLookHtml";
import {
  KALSHI_LEAGUES,
  KALSHI_SERIES,
  capsuleOfKalshi,
  fillLine,
  fillOfLine,
  kalshiEventsOf,
  kalshiFactsOfGamesFile,
  kalshiFillOf,
  kalshiGamesFileOf,
  kalshiMarketOf,
  kalshiMicros,
  kalshiOrdersOf,
  kalshiScheduleDays,
  kalshiScheduleMatch,
  kalshiStanding,
  kalshiSymbol,
  kalshiWinner,
  type KalshiGame,
  type KalshiGameFacts,
  type KalshiMarket,
} from "../src/sportsVenues/kalshiTape";
import { KALSHI_FEES, KALSHI_GAMES_PATH, kalshiFeeOf, kalshiFeeWords, kalshiRecordOf, kalshiStepsBack, loadKalshiRecord, replayKalshiGame, sameKalshiRecord, type KalshiRecord } from "../src/sportsVenues/kalshiRecord";
import { num, pct, usd } from "../src/sportsVenues/replayHtml";
import type { ScheduleGame } from "../src/sportsVenues/rothera";
import { REPLAY_VERSION, lockTallyOf, openTallyOf } from "../src/sportsVenues/tapeReplay";

const KEY = "kalshi-first-key-0123456789";
const MIN = 60_000;
/** Nov 16, 2026, 8:15 PM EST */
const START = Date.UTC(2026, 10, 17, 1, 15);
const EVENT = "KXNFLGAME-26NOV16LACBAL";

const market = (ticker: string, result: string, volume: string): unknown => ({ ticker, event_ticker: ticker.slice(0, ticker.lastIndexOf("-")), result, volume_fp: volume, status: "finalized" });
const on = (startMs: number, away: string, home: string, winner: "away" | "home" | null, id = "401", final = true): ScheduleGame => ({ id, startMs, codes: { away, home }, names: { away: `${away} club`, home: `${home} club` }, final, winner });
let nextId = 0;
/** a row of the trade feed, the time given as ms from the start and microseconds on top */
const row = (ticker: string, atMs: number, micros: number, side: "yes" | "no", yes: string, count: string, block = false): unknown => ({
  trade_id: `t-${(nextId += 1)}`,
  ticker,
  created_time: `${new Date(START + atMs).toISOString().slice(0, 23)}${String(micros).padStart(3, "0")}Z`,
  taker_side: side,
  taker_outcome_side: side,
  taker_book_side: side === "yes" ? "bid" : "ask",
  yes_price_dollars: yes,
  no_price_dollars: (1 - Number(yes)).toFixed(4),
  count_fp: count,
  is_block_trade: block,
});

test("a ticker: the league, the Eastern day, the two clubs in its order, the start and the game of a doubleheader when it carries them", () => {
  assert.deepEqual(kalshiSymbol(`${EVENT}-LAC`), { league: "NFL", day: "2026-11-16", minutes: null, event: EVENT, clubs: ["LAC", "BAL"], club: "LAC", nth: 0 });
  assert.deepEqual(kalshiSymbol(`${EVENT}-BAL`), { league: "NFL", day: "2026-11-16", minutes: null, event: EVENT, clubs: ["LAC", "BAL"], club: "BAL", nth: 0 });
  assert.deepEqual(kalshiSymbol("KXMLBGAME-26OCT282000MILTB-TB"), { league: "MLB", day: "2026-10-28", minutes: 20 * 60, event: "KXMLBGAME-26OCT282000MILTB", clubs: ["MIL", "TB"], club: "TB", nth: 0 });
  assert.deepEqual(kalshiSymbol("KXMLBGAME-26SEP221305TBNYYG1-NYY"), { league: "MLB", day: "2026-09-22", minutes: 13 * 60 + 5, event: "KXMLBGAME-26SEP221305TBNYYG1", clubs: ["TB", "NYY"], club: "NYY", nth: 1 });
  assert.equal(kalshiSymbol("KXMLBGAME-26SEP221905TBNYYG2-TB")?.nth, 2);
  assert.deepEqual(kalshiSymbol("KXNHLGAME-26NOV18COLUTA-UTA")?.clubs, ["COL", "UTA"]);
  // a club that is neither end of the pair, one that is the whole of it, another series, a day or an hour there is none of
  for (const not of [`${EVENT}-DEN`, "KXNFLGAME-26NOV16LAC-LAC", "KXNCAAFGAME-26NOV14OSUMICH-OSU", "KXNFLGAME-26NOV32LACBAL-LAC", "KXMLBGAME-26OCT282460MILTB-TB", "KXNFLSPREAD-26NOV16LACBAL-LAC3", ""]) assert.equal(kalshiSymbol(not), null, not);
  assert.deepEqual(Object.values(KALSHI_SERIES), ["KXNFLGAME", "KXNBAGAME", "KXNHLGAME", "KXMLBGAME"]);
});

test("a settled market and a row of the trade feed: the result, the contracts, the side that took the price, and what does not read", () => {
  assert.deepEqual(kalshiMarketOf(market(`${EVENT}-LAC`, "yes", "36493099.00")), { ticker: `${EVENT}-LAC`, won: true, qty: 3_649_309_900 });
  assert.deepEqual(kalshiMarketOf(market(`${EVENT}-BAL`, "no", "69.50")), { ticker: `${EVENT}-BAL`, won: false, qty: 6950 });
  // a tie pays 50 cents on each club: no result
  assert.equal(kalshiMarketOf(market("KXNFLGAME-26OCT11NYGWAS-WAS", "scalar", "10"))?.won, null);
  assert.equal(kalshiMarketOf(market("KXNFLGAME-26OCT11NYGWAS-WAS", "", "10"))?.won, null);
  assert.equal(kalshiMarketOf(market("KXNFLSPREAD-26NOV16LACBAL-LAC3", "yes", "10")), null);

  assert.equal(kalshiMicros("2026-11-17T04:19:57.123456Z"), Date.UTC(2026, 10, 17, 4, 19, 57) * 1000 + 123_456);
  assert.equal(kalshiMicros("2026-11-17T04:19:57Z"), Date.UTC(2026, 10, 17, 4, 19, 57) * 1000);
  assert.equal(kalshiMicros("2026-11-17 04:19:57"), null);
  const f = kalshiFillOf(row(`${EVENT}-LAC`, 5 * MIN, 7, "yes", "0.3400", "69.50"))!;
  assert.deepEqual({ ...f, id: "" }, { id: "", tUs: (START + 5 * MIN) * 1000 + 7, yes: true, price: 3400, qty: 6950, block: false });
  assert.deepEqual([kalshiFillOf(row(`${EVENT}-LAC`, 0, 0, "no", "0.6600", "1"))?.yes, kalshiFillOf(row(`${EVENT}-LAC`, 0, 0, "yes", "0.5", "1", true))?.block], [false, true]);
  for (const bad of [{ ...(row("x", 0, 0, "yes", "0.5", "1") as object), taker_side: "" }, { ...(row("x", 0, 0, "yes", "0.5", "1") as object), trade_id: "" }, row("x", 0, 0, "yes", "1.0000", "1"), row("x", 0, 0, "yes", "0", "1"), row("x", 0, 0, "yes", "0.5", "0"), { ...(row("x", 0, 0, "yes", "0.5", "1") as object), created_time: "now" }, null])
    assert.equal(kalshiFillOf(bad), null, JSON.stringify(bad));
  // the line kept of a fill, and back
  assert.equal(fillLine(f), `${(START + 5 * MIN) * 1000 + 7},y,3400,6950`);
  assert.deepEqual(fillOfLine(fillLine(f)), { tUs: f.tUs, yes: true, price: 3400, qty: 6950 });
  for (const torn of ["", "1,y,3400", "1,x,3400,100", "0,y,3400,100", "1,y,10000,100", "1,y,3400,0"]) assert.equal(fillOfLine(torn), null, torn);
});

test("the fills of one microsecond on one side are one order: a ticket at its average price, up; a sale at the lowest price it was filled at", () => {
  const at = (ms: number, micros: number, yes: boolean, price: number, qty: number) => ({ tUs: (START + ms) * 1000 + micros, yes, price, qty });
  const orders = kalshiOrdersOf([
    // given newest first, as the feed gives them
    at(9 * MIN, 5, false, 6800, 1000),
    at(9 * MIN, 5, false, 7000, 3000),
    at(9 * MIN, 5, false, 6900, 500),
    // the same millisecond, another microsecond: another order
    at(4 * MIN, 31, true, 4000, 100),
    at(4 * MIN, 30, true, 4100, 100),
    at(4 * MIN, 30, true, 4000, 200),
    // one instant, both sides: two orders
    at(2 * MIN, 0, true, 5000, 100),
    at(2 * MIN, 0, false, 4900, 100),
  ]);
  assert.deepEqual(orders, [
    { t: START + 2 * MIN, yes: false, price: 4900, qty: 100, fills: 1 },
    { t: START + 2 * MIN, yes: true, price: 5000, qty: 100, fills: 1 },
    // 200 at 40 cents and 100 at 41: 40.33 cents, up
    { t: START + 4 * MIN, yes: true, price: 4034, qty: 300, fills: 2 },
    { t: START + 4 * MIN, yes: true, price: 4000, qty: 100, fills: 1 },
    { t: START + 9 * MIN, yes: false, price: 6800, qty: 4500, fills: 3 },
  ]);
  assert.equal(orders.reduce((n, o) => n + o.fills, 0), 8);
  assert.deepEqual(kalshiOrdersOf([]), []);
});

test("an event matched to the schedule: the same two clubs whichever is written first, home and away as the schedule has them, and none where it cannot be said", () => {
  const pair = (event: string, a: string, b: string, wonFirst: boolean | null = true): [KalshiMarket, KalshiMarket] => [
    { ticker: `${event}-${a}`, won: wonFirst, qty: 100 },
    { ticker: `${event}-${b}`, won: wonFirst === null ? null : !wonFirst, qty: 100 },
  ];
  const days = (map: Record<string, ScheduleGame[]>) => (day: string) => map[day] ?? [];

  // away first in the ticker, as the schedule has it
  const lac = kalshiScheduleMatch(pair(EVENT, "LAC", "BAL"), days({ "2026-11-16": [on(START, "DEN", "KC", "home", "400"), on(START, "LAC", "BAL", "away")] }));
  assert.deepEqual(lac, { scheduleId: "401", startMs: START, tickers: { away: `${EVENT}-LAC`, home: `${EVENT}-BAL` }, names: { away: "LAC club", home: "BAL club" }, final: true, winner: "away" });
  // the ticker the other way round: the schedule says who is at home
  assert.deepEqual(kalshiScheduleMatch(pair(EVENT, "LAC", "BAL"), days({ "2026-11-16": [on(START, "BAL", "LAC", "home")] }))?.tickers, { away: `${EVENT}-BAL`, home: `${EVENT}-LAC` });
  // a club the schedule writes another way, and one it writes either way
  assert.equal(kalshiScheduleMatch(pair("KXNFLGAME-26OCT11NYGWAS", "NYG", "WAS"), days({ "2026-10-11": [on(START, "NYG", "WSH", null)] }))?.names.home, "WSH club");
  assert.equal(kalshiScheduleMatch(pair("KXNBAGAME-26NOV18GSWNYK", "GSW", "NYK"), days({ "2026-11-18": [on(START, "GS", "NY", "home")] }))?.scheduleId, "401");
  for (const written of ["UTA", "UTAH"]) assert.equal(kalshiScheduleMatch(pair("KXNHLGAME-26NOV18COLUTA", "COL", "UTA"), days({ "2026-11-18": [on(START, "COL", written, "home")] }))?.tickers.home, "KXNHLGAME-26NOV18COLUTA-UTA");
  assert.equal(kalshiScheduleMatch(pair("KXMLBGAME-26OCT282000AZCWS", "AZ", "CWS"), days({ "2026-10-28": [on(START, "ARI", "CHW", "home")] }))?.names.away, "ARI club");
  // the Rams, LA in the tickers of one season and the schedule's LAR in the next; LA at the head of a pair is not the Chargers
  assert.equal(kalshiScheduleMatch(pair("KXNFLGAME-25OCT08KCLA", "KC", "LA"), days({ "2025-10-08": [on(START, "KC", "LAR", "home")] }))?.tickers.home, "KXNFLGAME-25OCT08KCLA-LA");
  assert.equal(kalshiScheduleMatch(pair("KXNFLGAME-26OCT07KCLAR", "KC", "LAR"), days({ "2026-10-07": [on(START, "KC", "LAR", "home")] }))?.tickers.home, "KXNFLGAME-26OCT07KCLAR-LAR");
  assert.deepEqual(kalshiScheduleMatch(pair("KXNFLGAME-25OCT08LACAR", "LA", "CAR"), days({ "2025-10-08": [on(START, "LAC", "CAR", "home", "7"), on(START, "LAR", "CAR", "away", "8")] }))?.scheduleId, "8");
  assert.deepEqual([kalshiSymbol("KXNFLGAME-25OCT08LACAR-LA")?.clubs, kalshiSymbol("KXNFLGAME-25OCT08LACNE-LAC")?.clubs], [["LA", "CAR"], ["LAC", "NE"]]);
  assert.equal(kalshiScheduleMatch(pair("KXNFLGAME-25OCT08LACNE", "LAC", "NE"), days({ "2025-10-08": [on(START, "LAR", "NE", "home")] })), null);
  // an NFL game abroad is on the day either side; the other leagues' games must be on the ticker's day
  assert.deepEqual(kalshiScheduleDays({ league: "NFL", day: "2026-11-16" }), ["2026-11-16", "2026-11-15", "2026-11-17"]);
  assert.deepEqual(kalshiScheduleDays({ league: "NHL", day: "2026-11-16" }), ["2026-11-16"]);
  assert.equal(kalshiScheduleMatch(pair(EVENT, "LAC", "BAL"), days({ "2026-11-17": [on(START, "LAC", "BAL", "away")] }))?.scheduleId, "401");
  assert.equal(kalshiScheduleMatch(pair("KXNBAGAME-26NOV16LACBOS", "LAC", "BOS"), days({ "2026-11-17": [on(START, "LAC", "BOS", "away")] })), null);
  assert.equal(kalshiScheduleMatch(pair(EVENT, "LAC", "BAL"), days({ "2026-11-16": [on(START, "LAC", "DEN", "away")] })), null);

  // a doubleheader: by the game's number, or by the start the ticker carries
  const one = Date.UTC(2026, 8, 22, 17, 5);
  const seven = Date.UTC(2026, 8, 22, 23, 5);
  const two = days({ "2026-09-22": [on(seven, "TB", "NYY", "home", "902"), on(one, "TB", "NYY", "away", "901"), on(one, "TB", "NYY", "away", "901")] });
  assert.equal(kalshiScheduleMatch(pair("KXMLBGAME-26SEP221305TBNYYG1", "TB", "NYY"), two)?.scheduleId, "901");
  assert.equal(kalshiScheduleMatch(pair("KXMLBGAME-26SEP221905TBNYYG2", "TB", "NYY"), two)?.scheduleId, "902");
  assert.equal(kalshiScheduleMatch(pair("KXMLBGAME-26SEP221905TBNYY", "TB", "NYY"), two)?.scheduleId, "902");
  assert.equal(kalshiScheduleMatch(pair("KXMLBGAME-26SEP221305TBNYY", "TB", "NYY"), two)?.startMs, one);
  // a start as far from one game as the other, a third game asked for, and two games with nothing to go by
  assert.equal(kalshiScheduleMatch(pair("KXMLBGAME-26SEP221605TBNYY", "TB", "NYY"), two), null);
  assert.equal(kalshiScheduleMatch(pair("KXNHLGAME-26SEP22TBNYR", "TB", "NYR"), days({ "2026-09-22": [on(one, "TB", "NYR", "away", "1"), on(seven, "TB", "NYR", "home", "2")] })), null);

  // the events of a list: both markets, in the ticker's order, each once
  const events = kalshiEventsOf([{ ticker: `${EVENT}-BAL`, won: false, qty: 2 }, { ticker: `${EVENT}-LAC`, won: true, qty: 1 }, { ticker: `${EVENT}-LAC`, won: true, qty: 1 }, { ticker: "KXNFLGAME-26NOV15SEALV-SEA", won: true, qty: 1 }]);
  assert.deepEqual([...events], [[EVENT, [{ ticker: `${EVENT}-LAC`, won: true, qty: 1 }, { ticker: `${EVENT}-BAL`, won: false, qty: 2 }]]]);

  // counted only when Kalshi paid one club and the schedule has the same game final with the same winner
  const facts = (markets: [KalshiMarket, KalshiMarket], game: KalshiGameFacts["game"]): KalshiGameFacts => ({ event: kalshiSymbol(markets[0].ticker)!.event, league: "NFL", markets, game });
  assert.deepEqual([kalshiWinner(facts(pair(EVENT, "LAC", "BAL"), lac)), kalshiStanding(facts(pair(EVENT, "LAC", "BAL"), lac))], ["away", "counted"]);
  assert.deepEqual([kalshiWinner(facts(pair(EVENT, "LAC", "BAL", false), lac)), kalshiStanding(facts(pair(EVENT, "LAC", "BAL", false), lac))], ["home", "notBorneOut"]);
  assert.equal(kalshiStanding(facts(pair(EVENT, "LAC", "BAL"), { ...lac!, final: false, winner: null })), "notBorneOut");
  assert.deepEqual([kalshiWinner(facts(pair(EVENT, "LAC", "BAL", null), lac)), kalshiStanding(facts(pair(EVENT, "LAC", "BAL", null), lac))], [null, "noResult"]);
  assert.equal(kalshiStanding(facts(pair(EVENT, "LAC", "BAL"), null)), "noStart");

  // the games file: a line a game, in the order of the events, and back
  const file = kalshiGamesFileOf([facts(pair(EVENT, "LAC", "BAL"), lac), facts(pair("KXNFLGAME-26NOV15SEALV", "SEA", "LV"), null)]);
  assert.deepEqual(file.trim().split("\n").map((l) => (JSON.parse(l) as KalshiGameFacts).event), ["KXNFLGAME-26NOV15SEALV", EVENT]);
  assert.deepEqual([...kalshiFactsOfGamesFile(`${file}{"torn\n\n`).values()].map((f) => [f.event, f.game?.scheduleId ?? null]), [["KXNFLGAME-26NOV15SEALV", null], [EVENT, "401"]]);
});

/** LAC at BAL, LAC winning: the fills of each market as the feed gives them. */
const LAC = `${EVENT}-LAC`;
const BAL = `${EVENT}-BAL`;
const FEED: Record<string, unknown[]> = {
  [LAC]: [
    // a ticket before the start: 100 contracts at 40 cents
    row(LAC, -60 * MIN, 0, "yes", "0.4000", "100"),
    // one order filled against two resting ones: a ticket of 50 at 42.4 cents
    row(LAC, 10 * MIN, 100, "yes", "0.4200", "30"),
    row(LAC, 10 * MIN, 100, "yes", "0.4300", "20"),
    // a holder is paid 61 cents
    row(LAC, 30 * MIN, 0, "no", "0.6100", "40"),
    // a block trade: left out
    row(LAC, 40 * MIN, 0, "yes", "0.6000", "5000", true),
    row(LAC, 150 * MIN, 0, "no", "0.9800", "10"),
  ],
  [BAL]: [
    // a ticket on the club that lost, and the price it could have left at
    row(BAL, 5 * MIN, 0, "yes", "0.5800", "60"),
    row(BAL, 20 * MIN, 0, "no", "0.7800", "200"),
    row(BAL, 20 * MIN, 0, "no", "0.7700", "100"),
    row(BAL, 160 * MIN, 0, "no", "0.0200", "5"),
  ],
};
const gameOf = (league: KalshiGameFacts["league"] = "NFL"): KalshiGame => {
  const facts: KalshiGameFacts = {
    event: EVENT,
    league,
    markets: [
      { ticker: LAC, won: true, qty: 520_000 },
      { ticker: BAL, won: false, qty: 36_500 },
    ],
    game: { scheduleId: "401873065", startMs: START, tickers: { away: LAC, home: BAL }, names: { away: "Los Angeles Chargers", home: "Baltimore Ravens" }, final: true, winner: "away" },
  };
  const orders = (ticker: string) => kalshiOrdersOf(FEED[ticker].map((r) => kalshiFillOf(r)!).filter((f) => !f.block));
  return { facts, orders: { away: orders(LAC), home: orders(BAL) } };
};

test("a game replayed: a Yes order on a club's market is a ticket, a No order on it is a price a holder was paid, and a block trade is neither", () => {
  const game = gameOf();
  const c = capsuleOfKalshi(game)!;
  assert.deepEqual([c.event, c.league, c.awayName, c.homeName, c.startMs, c.winner, c.symbols], [EVENT, "nfl", "Los Angeles Chargers", "Baltimore Ravens", START, "away", { away: LAC, home: BAL }]);
  assert.deepEqual(c.trades.away, [
    { t: START - 60 * MIN, qty: 10_000, price: 4000, buy: true },
    { t: START + 10 * MIN, qty: 5000, price: 4240, buy: true },
    { t: START + 30 * MIN, qty: 4000, price: 6100, buy: false },
    { t: START + 150 * MIN, qty: 1000, price: 9800, buy: false },
  ]);
  // the order that left the losing club swept two prices: kept at the lower
  assert.deepEqual(c.trades.home, [
    { t: START + 5 * MIN, qty: 6000, price: 5800, buy: true },
    { t: START + 20 * MIN, qty: 30_000, price: 7700, buy: false },
    { t: START + 160 * MIN, qty: 500, price: 200, buy: false },
  ]);
  assert.deepEqual(c.book, { away: [], home: [] });

  const r = replayKalshiGame(game)!;
  const open = openTallyOf(r);
  // three tickets: two on the club that won, one on the club that lost, which was ahead at 77 cents
  assert.deepEqual([r.winner, open.n, open.won, open.lost, open.lostAheadEver, open.qty], ["away", 3, 2, 1, 1, 21_000]);
  const both = lockTallyOf(r, "live_back_or_limit", "all", "small");
  // and at 77 cents it could take out what it had paid: it finishes with that and not with $0
  assert.deepEqual([both.lost, both.lostStake, both.lostCash >= both.lostStake], [1, 6000 * (5800 + 171), true]);

  // with no game on the schedule there is nothing to replay
  assert.equal(capsuleOfKalshi({ ...game, facts: { ...game.facts, game: null } }), null);
  assert.equal(replayKalshiGame({ ...game, facts: { ...game.facts, game: null } }), null);
  // a tie: the trades are counted and no ticket is followed
  const tie = replayKalshiGame({ ...game, facts: { ...game.facts, markets: [{ ticker: LAC, won: null, qty: 1 }, { ticker: BAL, won: null, qty: 1 }] } })!;
  assert.deepEqual([tie.winner, openTallyOf(tie).n], [null, 0]);
});

test("the fee: 0.07 × price × (1 − price) a contract times the multiplier of the series, each league at its own", () => {
  assert.deepEqual(kalshiFeeOf({ series: { fee_type: "quadratic_with_maker_fees", fee_multiplier: 1 } }), { theta: 0.07 });
  assert.deepEqual(kalshiFeeOf({ series: { fee_type: "quadratic", fee_multiplier: 0.5 } }), { theta: 0.035 });
  assert.deepEqual(kalshiFeeOf({ series: { fee_type: "quadratic", fee_multiplier: 0 } }), { theta: 0 });
  for (const not of [{ series: { fee_type: "flat", fee_multiplier: 1 } }, { series: { fee_type: "quadratic" } }, { series: { fee_type: "quadratic", fee_multiplier: -1 } }, {}, null]) assert.equal(kalshiFeeOf(not), null, JSON.stringify(not));
  assert.equal(kalshiFeeWords(KALSHI_FEES), "at most 1.75¢ a contract (0.88¢ on MLB games)");
  assert.equal(kalshiFeeWords({ NFL: { theta: 0.07 }, NBA: { theta: 0.07 } }), "at most 1.75¢ a contract");

  // the same trades in baseball cost the ticket half the fee
  const stake = (league: KalshiGameFacts["league"]) => openTallyOf(replayKalshiGame(gameOf(league))!).stake;
  const paid = (100 * 0.4 + 50 * 0.424 + 60 * 0.58) * 1_000_000;
  assert.ok(stake("NFL") > stake("MLB") && stake("MLB") > paid);
  assert.ok(Math.abs((stake("NFL") - paid) / (stake("MLB") - paid) - 2) < 0.01);
});

test("a record of games: the totals, what was read of them, the leagues in it and their fees", () => {
  const given = { builtAt: "2026-11-19T00:00:00.000Z", listed: 3, noStart: 1, notBorneOut: 0, noResult: 1, short: 0, blocks: 1, blockContracts: 5000 };
  const rec = kalshiRecordOf([gameOf(), { ...gameOf(), facts: { ...gameOf().facts, game: null } }], given);
  assert.deepEqual([rec.v, rec.replay, rec.firstDay, rec.lastDay, rec.leagues, rec.fees], [1, REPLAY_VERSION, "2026-11-16", "2026-11-16", ["NFL"], { NFL: { theta: 0.07 } }]);
  // nine fills kept of the ten in the feed, in seven orders, three of them tickets
  assert.deepEqual(rec.exchange, { fills: 9, contracts: 565, blocks: 1, blockContracts: 5000, orders: 7, yesOrders: 3, yesContracts: 210 });
  assert.deepEqual([rec.listed, rec.noStart, rec.noResult, rec.notBorneOut, rec.short], [3, 1, 1, 0, 0]);
  assert.deepEqual([rec.report.all.games, openTallyOf(rec.report.all).n, Object.keys(rec.report.byLeague), rec.report.games, rec.report.noResult], [1, 3, ["nfl"], [], []]);

  assert.ok(sameKalshiRecord(rec, { ...rec, builtAt: "2030-01-01T00:00:00.000Z" }));
  assert.ok(!sameKalshiRecord(rec, { ...rec, lastDay: "2030-01-01" }));
  const games = (n: number): KalshiRecord => ({ ...rec, report: { ...rec.report, all: { ...rec.report.all, games: n } } });
  assert.equal(kalshiStepsBack(null, rec), null);
  assert.equal(kalshiStepsBack(rec, { ...games(40), lastDay: "2026-12-01" }), null);
  assert.equal(kalshiStepsBack({ ...rec, lastDay: "2026-11-18" }, { ...rec, lastDay: "2026-11-10" }), "it ends on 2026-11-10 and the record in place ends on 2026-11-18");
  assert.equal(kalshiStepsBack({ ...rec, firstDay: "2026-09-12" }, { ...rec, firstDay: "2026-10-01" }), "it starts on 2026-10-01 and the record in place starts on 2026-09-12");
  assert.equal(kalshiStepsBack(games(1100), games(1099)), "it counts 1099 finished games and the record in place counts 1100");

  assert.equal(loadKalshiRecord(join(tmpdir(), "no-such-record.json")), null);
  const other = join(mkdtempSync(join(tmpdir(), "kalshi-rec-")), "record.json");
  writeFileSync(other, JSON.stringify({ ...rec, replay: REPLAY_VERSION + 1 }));
  assert.equal(loadKalshiRecord(other), null);
  writeFileSync(other, JSON.stringify(rec));
  assert.deepEqual(loadKalshiRecord(other), rec);
});

test("the record shipped with the code: four leagues, every game in the games file and borne out by the schedule, and figures that hold together", () => {
  const rec = loadKalshiRecord();
  assert.ok(rec, "kalshiSeed/record.json");
  const t = rec.report.all;
  assert.deepEqual(rec.leagues, [...KALSHI_LEAGUES]);
  assert.deepEqual(Object.keys(rec.report.byLeague).sort(), ["mlb", "nba", "nfl", "nhl"]);
  assert.ok(t.games > 1000 && rec.firstDay >= "2026-09-01" && rec.lastDay >= "2026-11-18" && rec.firstDay < rec.lastDay);
  assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + l.games, 0), t.games);
  // every game listed is counted or is one of the four kinds that are not; a market that is not whole takes its game with it
  const notWhole = rec.listed - t.games - rec.noStart - rec.notBorneOut - rec.noResult;
  assert.ok(notWhole >= 0 && notWhole <= rec.short && rec.short <= 2 * notWhole);
  assert.ok(rec.noStart + rec.notBorneOut + rec.noResult + notWhole < rec.listed / 50);
  for (const l of KALSHI_LEAGUES) assert.ok(rec.fees[l].theta > 0 && rec.fees[l].theta <= 0.07, l);

  // what was read: fills merged into orders, most of them on the Yes side, and every Yes order a ticket or outside 5 to 95 cents
  const x = rec.exchange;
  assert.ok(x.fills > x.orders && x.orders > x.yesOrders && x.yesOrders > x.orders / 2 && x.contracts > x.yesContracts);
  const open = openTallyOf(t);
  assert.equal(open.n + t.outside, x.yesOrders);
  assert.equal(t.tape.pre.buys + t.tape.live.buys, x.yesOrders);
  assert.equal(t.tape.pre.buys + t.tape.live.buys + t.tape.pre.sells + t.tape.live.sells, x.orders);

  const f = firstFigures(t);
  assert.ok(f.retail.n > 1_000_000 && f.zero > f.retail.n * 0.4 && f.zero < f.retail.n * 0.7);
  assert.ok(f.retail.lostAheadEver > f.zero * 0.3 && f.retail.lostAheadEver < f.zero);
  assert.ok(f.zeroWith >= 0 && f.zeroWith < f.zero / 10 && f.kept > 0 && f.kept < f.retail.lostStake && f.lostUsed + f.wonUsed === f.used);

  // the games file beside it: every game once, each schedule game once, and the counted ones final with Kalshi's winner
  const facts = kalshiFactsOfGamesFile(readFileSync(KALSHI_GAMES_PATH, "utf8"));
  assert.equal(facts.size, rec.listed);
  const matched = [...facts.values()].filter((g) => g.game);
  assert.equal(new Set(matched.map((g) => g.game!.scheduleId)).size, matched.length);
  assert.equal(facts.size - matched.length, rec.noStart);
  const standings = [...facts.values()].map(kalshiStanding);
  assert.deepEqual(["notBorneOut", "noResult"].map((s) => standings.filter((x) => x === s).length), [rec.notBorneOut, rec.noResult]);
  assert.equal(standings.filter((s) => s === "counted").length, t.games + notWhole);
  for (const g of facts.values()) {
    const s = kalshiSymbol(g.markets[0].ticker)!;
    assert.ok(s.event === g.event && s.league === g.league && kalshiSymbol(g.markets[1].ticker)?.event === g.event, g.event);
    if (g.game) assert.deepEqual([g.game.tickers.away, g.game.tickers.home].sort(), g.markets.map((m) => m.ticker).sort(), g.event);
  }
});

test("the first look made for Kalshi: its own key, the record's figures, what the data says and does not, and no other exchange named", () => {
  const rec = loadKalshiRecord()!;
  const dir = mkdtempSync(join(tmpdir(), "sv-kalshi-"));
  const make = (kalshiRecordPath?: string | null) => new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { "kalshi-first": KEY, prospect: "reader-key-0123456789" }, hostKeys: ["host-key"], kalshiRecordPath });
  const get = (collector: SportsCollector, path: string): { status: number; body: string } | null => {
    const out = { status: 0, body: "" };
    const res = { writeHead: (status: number) => ((out.status = status), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    return collector.audience({} as IncomingMessage, res, new URL(path, "http://localhost")) ? out : null;
  };
  const words = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

  // a first look and nothing else: no full page for Kalshi
  assert.deepEqual(AUDIENCES.filter((a) => /kalshi/i.test(`${a.id}${a.base}${a.keyEnv}`)).map((a) => [a.id, a.base, a.keyEnv, a.name, a.kind]), [["kalshi-first", "/first/kalshi", "KALSHI_FIRST_KEY", "Kalshi", "first"]]);
  const collector = make();
  assert.equal(collector.health().kalshiThrough, rec.lastDay);
  for (const path of ["/first/kalshi", "/first/kalshi?k=host-key", "/first/kalshi?k=reader-key-0123456789", `/first/kalshi?k=${KEY}x`, `/first/kalshi/api?k=${KEY}`, `/prospect?k=${KEY}`, `/kalshi?k=${KEY}`]) assert.ok(get(collector, path) === null || get(collector, path)?.status === 404, path);

  const page = get(collector, `/first/kalshi?k=${KEY}`)!;
  assert.equal(page.status, 200);
  const text = words(page.body);
  const t = rec.report.all;
  const f = firstFigures(t);
  assert.ok(text.includes("From Kalshi's public trade data · Prepared for Kalshi by Atticus"));
  assert.ok(text.includes(`Across ${num(t.games)} games on Kalshi, ${pct(f.zero, f.retail.n)} of retail tickets on a team to win finished at $0, and ${pct(f.retail.lostAheadEver, f.zero)} of those were ahead at some point in the game. With Lock in on the same tickets, ${pct(f.zeroWith, f.retail.n)} finish at $0.`));
  assert.ok(text.includes("Every number here is worked out from Kalshi's own public trade data, Sep ") && text.includes("For Kalshi it is one more order on its own exchange") && text.includes("The same count on Kalshi's own records, where a customer can be told from every other trader."));
  // what the data says, what is not counted, and the fee of each league
  assert.ok(text.includes(`every trade of each game's two markets, ${num(rec.exchange.fills)} trades for ${num(rec.exchange.contracts)} contracts, and each market's result. Each game's start is from ESPN's public schedule.`));
  assert.ok(text.includes(`Markets on a team to win a game in NFL, NBA, NHL and MLB, preseason games among them: the ${num(rec.listed)} games Kalshi's public list had as finished, which reaches back about two months. ${num(rec.listed - t.games)} of them are not counted:`));
  assert.equal(text.includes("one the schedule has no match for, or one whose trades do not add up to the contracts Kalshi gives for it. College games"), rec.short > 0);
  assert.equal(text.includes("first scheduled, or one the schedule has no match for. College games"), rec.short === 0);
  assert.ok(text.includes("Kalshi's data says which order took the price, so it is not read from the price.") && text.includes("its fills of one instant are one ticket."));
  assert.ok(text.includes("A team backed by taking No on the other team's market. Those orders cannot be told from customers leaving a position, so the count of tickets is under the true one."));
  assert.ok(text.includes("Kalshi's fee is counted as at most 1.75¢ a contract (0.88¢ on MLB games), as its series give it."));
  assert.equal(text.includes("Block trades."), rec.exchange.blocks > 0);
  for (const l of ["NFL", "NBA", "NHL", "MLB"]) assert.ok(page.body.includes(`<td class="lbl">${l}<small>`), l);
  // an amount of nine figures is set smaller, so it stays inside its tile
  assert.ok(f.kept >= 100_000_000 * 1_000_000 && page.body.includes(`<small>Kept by customers whose team lost</small><b class="long">${usd(f.kept)}</b>`) && page.body.includes(".kpis.now b.long{font-size:23px"));
  assert.equal(text.match(FIRST_LOOK_HELD), null, text.match(FIRST_LOOK_HELD)?.[0]);
  assert.equal(page.body.match(FIRST_LOOK_HELD), null, page.body.match(FIRST_LOOK_HELD)?.[0]);
  assert.ok(!/Rothera|Robinhood|DraftKings|DKeX|Novig|Crypto\.com|Prospect|Polymarket/.test(text) && !page.body.includes("—") && !page.body.includes(KEY));
  const card = words(get(collector, `/first/kalshi/card?k=${KEY}`)!.body);
  assert.ok(card.includes(`Lock in on Kalshi ${num(t.games)} games · ${num(f.retail.n)} retail tickets on a team to win · `) && card.includes("Worked out from Kalshi's own public trade data, each ticket followed to the result. Nothing is simulated."));

  // with no record: said, and nothing else
  const none = make(null);
  assert.equal(none.health().kalshiThrough, null);
  assert.ok(words(get(none, `/first/kalshi?k=${KEY}`)!.body).includes("The record of these games is not on this service yet."));
  assert.equal(renderFirstLookHtml({ audience: { name: "Kalshi", short: "Kalshi", base: "/first/kalshi" }, key: "k", ...kalshiFirst(null) }).match(FIRST_LOOK_HELD), null);
});
