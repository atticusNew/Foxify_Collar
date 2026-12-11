/**
 * Novig from its public trade files and its history: the rows read, a market's game and result,
 * a taker's buy read as a ticket on its team and a price on the other, the two signed reads,
 * the record that ships with the code, and the page made for Novig with its key.
 *
 * Run: npx tsx --test tests/sportsNovig.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { generateKeyPairSync, verify } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonicalString, signerFromPem } from "../src/eventCollar/crossVenue/venuePositions";
import { AUDIENCES } from "../src/sportsVenues/audiences";
import { SportsCollector, sportsCollectorFromEnv } from "../src/sportsVenues/collector";
import { DKEX_STORIES_KEPT } from "../src/sportsVenues/dkexRecord";
import { EXCHANGE_OPTIONS, EXCHANGE_SCRIPT, exchangeRows } from "../src/sportsVenues/draftkingsHtml";
import { NOVIG_FEE, NOVIG_LEAGUES, NovigAssembler, capsuleOfNovig, factsOfGamesFile, gamesFileOf, novigFactsOf, novigSides, novigTakeOf, takeLine, takeOfLine, type NovigGame, type NovigGameFacts, type NovigTake } from "../src/sportsVenues/novig";
import { NovigHistory } from "../src/sportsVenues/novigHistory";
import { NOVIG_DEFAULTS } from "../src/sportsVenues/novigHtml";
import { NOVIG_GAMES_PATH, loadNovigRecord, novigRecordOf, novigStepsBack, replayNovigGame, sameNovigRecord, type NovigRecord } from "../src/sportsVenues/novigRecord";
import type { BrokerBase } from "../src/sportsVenues/prospectHtml";
import { REPLAY_VERSION, lockTallyOf, openTallyOf } from "../src/sportsVenues/tapeReplay";
import { pageDom } from "./sportsPageDom";

const KEY = "novig-key-0123456789";
const READER = "reader-key-0123456789";
const INTERNAL = "internal-key-0123456789";
const DK = "draftkings-key-0123456789";
const MIN = 60_000;
/** Nov 12, 2026, 8:15 PM EST */
const START = Date.UTC(2026, 10, 13, 1, 15);
const LEAGUES = new Set(NOVIG_LEAGUES);
const HOME = "01a1e6f7-be2a-7881-9f19-d0233647cd53";
const AWAY = "01a1e6f7-be2a-7881-9f19-d0323c88e014";
const MARKET = "01a1e6f7-be2a-7881-9f19-d01843a095ae";
const EVENT = "01a1dd6b-63e3-7993-a589-105ac0535c20";

const row = (iso: string, outcome: string, cost: string, qty: string, side = "TAKER", league = "NBA", type = "MONEY", trade = "STRAIGHT", market = MARKET) =>
  `${iso},${outcome},${market},Basketball Moneyline,${league},${type},${trade},1,${cost},${qty},${side}`;

const facts = (over: Partial<NovigGameFacts> = {}): NovigGameFacts => ({
  marketId: MARKET,
  eventId: EVENT,
  league: "NBA",
  game: "Charlotte Hornets @ Los Angeles Lakers",
  startMs: START,
  settledMs: START + 160 * MIN,
  outcomes: [
    { id: HOME, name: "LAL", status: "LOSS" },
    { id: AWAY, name: "CHA", status: "WIN" },
  ],
  ...over,
});

const take = (minutes: number, outcomeId: string, cents: number, contracts: number, marketId = MARKET): NovigTake => ({ t: START + minutes * MIN, marketId, outcomeId, league: "NBA", price: Math.round(cents * 100), qty: Math.round(contracts * 100) });

/**
 * One game, the Lakers at home and losing. A $50 ticket on them before the start at 48 cents;
 * 40 minutes in someone pays 34 cents for the Hornets, so the Lakers are at 66; later someone
 * pays 80 for the Hornets, so the Lakers are at 20; the Hornets win. Seven trades, 510 contracts.
 */
const lakersLose = (): NovigGame => ({
  facts: facts(),
  takes: [take(-30, HOME, 48, 100), take(-20, AWAY, 53, 40), take(40, AWAY, 34, 250), take(55, HOME, 67, 30), take(60, AWAY, 40, 20), take(90, AWAY, 80, 60), take(150, AWAY, 97, 10)],
});

test("the rows: a taker's buy on a game-winner market of a league read, its price the stake over the contracts and up, and nothing else", () => {
  assert.deepEqual(novigTakeOf(row("2026-11-13T01:15:00.250Z", HOME, "45.5", "100"), LEAGUES), { t: START + 250, marketId: MARKET, outcomeId: HOME, league: "NBA", price: 4550, qty: 10_000 });
  // a price that does not land on a hundredth of a cent goes against the buyer; a size with a fraction is kept to the hundredth
  assert.deepEqual(novigTakeOf(row("2026-11-13T01:15:00Z", HOME, "362.5841", "472.72"), LEAGUES), { t: START, marketId: MARKET, outcomeId: HOME, league: "NBA", price: 7671, qty: 47_272 });
  // the files may end a row with a carriage return
  assert.equal(novigTakeOf(`${row("2026-11-13T01:15:00Z", HOME, "45.5", "100")}\r`, LEAGUES)?.price, 4550);
  const not: Array<[string, string]> = [
    ["the header", "timestamp,outcomeId,marketId,contractSeries,league,marketType,tradeType,legs,cost,qty,side"],
    ["the maker's side of the same trade", row("2026-11-13T01:15:00Z", AWAY, "54.5", "100", "MAKER")],
    ["a spread", row("2026-11-13T01:15:00Z", HOME, "45.5", "100", "TAKER", "NBA", "SPREAD")],
    ["a league that is not read", row("2026-11-13T01:15:00Z", HOME, "45.5", "100", "TAKER", "ATP")],
    ["a combo", "2026-11-13T01:15:00Z,9d8c,9d8c,Parlay,,,COMBO,3,50,200,TAKER"],
    ["nothing staked", row("2026-11-13T01:15:00Z", HOME, "0", "100")],
    ["no contracts", row("2026-11-13T01:15:00Z", HOME, "45.5", "0")],
    ["a stake as large as the payout", row("2026-11-13T01:15:00Z", HOME, "100", "100")],
    ["no time", row("yesterday", HOME, "45.5", "100")],
  ];
  for (const [what, line] of not) assert.equal(novigTakeOf(line, LEAGUES), null, what);
  // the line kept of a take reads back as the take
  const k = novigTakeOf(row("2026-11-13T01:15:00.250Z", HOME, "362.5841", "472.72", "TAKER", "NFL"), LEAGUES)!;
  assert.equal(takeLine(k), `${START + 250},${MARKET},${HOME},NFL,7671,47272`);
  assert.deepEqual(takeOfLine(takeLine(k)), k);
  for (const bad of ["", "1,2,3", `${START},${MARKET},${HOME},NBA,0,100`, `${START},${MARKET},${HOME},NBA,10000,100`, `x,${MARKET},${HOME},NBA,5000,100`]) assert.equal(takeOfLine(bad), null, bad);
});

test("a market's game: settled with two graded outcomes and a start, the home team listed first unless the short names say otherwise, and a result only with a winner and a loser", () => {
  const market = { marketId: MARKET, eventId: EVENT, status: "SETTLED", settledTs: START + 160 * MIN, marketType: "MONEY", outcomes: [{ outcomeId: HOME, name: "LAL", status: "LOSS" }, { outcomeId: AWAY, name: "CHA", status: "WIN" }] };
  const event = { eventId: EVENT, description: "Charlotte Hornets @ Los Angeles Lakers", league: "NBA", startsTs: START, status: "FINAL" };
  assert.deepEqual(novigFactsOf(market, event), facts());
  // not settled, not graded, three outcomes, no start, no event: asked for again another day
  assert.equal(novigFactsOf({ ...market, status: "CLOSED" }, event), null);
  assert.equal(novigFactsOf({ ...market, settledTs: undefined }, event), null);
  assert.equal(novigFactsOf({ ...market, outcomes: [market.outcomes[0], { ...market.outcomes[1], status: "TBD" }] }, event), null);
  assert.equal(novigFactsOf({ ...market, outcomes: [...market.outcomes, { outcomeId: "x", name: "Draw", status: "LOSS" }] }, event), null);
  assert.equal(novigFactsOf(market, { ...event, startsTs: undefined }), null);
  assert.equal(novigFactsOf(market, null), null);

  assert.deepEqual(novigSides(facts()), { ids: { away: AWAY, home: HOME }, names: { away: "Charlotte Hornets", home: "Los Angeles Lakers" }, winner: "away" });
  // a short name that is not the club's letters (JAX) leaves the venue's order as it is
  assert.deepEqual(novigSides(facts({ game: "Jacksonville Jaguars @ New York Giants", outcomes: [{ id: HOME, name: "NYG", status: "WIN" }, { id: AWAY, name: "JAX", status: "LOSS" }] })).ids, { away: AWAY, home: HOME });
  // the away club listed first, plainly: turned round
  assert.deepEqual(novigSides(facts({ outcomes: [{ id: AWAY, name: "CHA", status: "WIN" }, { id: HOME, name: "LAL", status: "LOSS" }] })), { ids: { away: AWAY, home: HOME }, names: { away: "Charlotte Hornets", home: "Los Angeles Lakers" }, winner: "away" });
  // no "@": the venue's order and its short names
  assert.deepEqual(novigSides(facts({ game: "Lakers v Hornets" })).names, { away: "CHA", home: "LAL" });
  // a push, and a market voided at a price: no result
  assert.equal(novigSides(facts({ outcomes: [{ id: HOME, name: "LAL", status: "PUSH" }, { id: AWAY, name: "CHA", status: "PUSH" }] })).winner, null);
  assert.equal(novigSides(facts({ outcomes: [{ id: HOME, name: "LAL", status: "0.450" }, { id: AWAY, name: "CHA", status: "0.550" }] })).winner, null);
  assert.equal(novigSides(facts({ outcomes: [{ id: HOME, name: "LAL", status: "WIN" }, { id: AWAY, name: "CHA", status: "WIN" }] })).winner, null);

  // the games file: a line a market, by start, and back
  const later = facts({ marketId: "m2", startMs: START + 1 });
  const file = gamesFileOf([later, facts()]);
  assert.deepEqual(file.split("\n").filter(Boolean).map((l) => (JSON.parse(l) as NovigGameFacts).marketId), [MARKET, "m2"]);
  assert.deepEqual([...factsOfGamesFile(`${file}{"torn":`).values()], [facts(), later]);
  assert.equal(gamesFileOf([]), "");
});

test("a game as the replay reads it: a taker's buy is a ticket on its team and a price on the other at one minus it, with no book", () => {
  const c = capsuleOfNovig(lakersLose());
  assert.deepEqual([c.event, c.league, c.awayName, c.homeName, c.startMs, c.winner], [MARKET, "nba", "Charlotte Hornets", "Los Angeles Lakers", START, "away"]);
  assert.deepEqual(c.book, { away: [], home: [] });
  // the Lakers: their own two buys, and a price each time someone bought the Hornets
  assert.deepEqual(
    c.trades.home.map((t) => [(t.t - START) / MIN, t.buy, t.price, t.qty]),
    [[-30, true, 4800, 10_000], [-20, false, 4700, 4000], [40, false, 6600, 25_000], [55, true, 6700, 3000], [60, false, 6000, 2000], [90, false, 2000, 6000], [150, false, 300, 1000]],
  );
  assert.deepEqual(
    c.trades.away.map((t) => [(t.t - START) / MIN, t.buy, t.price, t.qty]),
    [[-30, false, 5200, 10_000], [-20, true, 5300, 4000], [40, true, 3400, 25_000], [55, false, 3300, 3000], [60, true, 4000, 2000], [90, true, 8000, 6000], [150, true, 9700, 1000]],
  );
  // a trade on an outcome that is not one of the market's two is passed over
  assert.equal(capsuleOfNovig({ facts: facts(), takes: [take(1, "someone-else", 50, 10)] }).trades.home.length, 0);

  const g = replayNovigGame(lakersLose());
  assert.deepEqual([g.label, g.winnerName, g.bookPoints], ["Charlotte Hornets at Los Angeles Lakers", "Charlotte Hornets", 0]);
  // six tickets between 5 and 95 cents (the Hornets at 97 is past it); the two on the Lakers lost
  const all = openTallyOf(g);
  assert.deepEqual([all.n, all.lost, all.won, g.outside], [6, 2, 4, 1]);
  // the $50 ticket: 48 cents and the fee of 0.06 x 0.48 x 0.52, 1.5 cents, on 100 contracts
  assert.equal(openTallyOf(g, "pre").stake, 100 * 49.5 * 10_000 + 40 * (53 + 1.5) * 10_000);
  // at 66 cents its stake could come back, and it then lost; the Lakers bought at 67 in play never could
  const back = lockTallyOf(g, "live_back80");
  assert.deepEqual([back.n, back.lost, back.won], [1, 1, 0]);
  assert.ok(back.lostCash >= back.lostStake && back.lostCash < back.lostStake + 66 * 100);
  // the limit at half: the two Lakers tickets fell to 20 cents; the Hornets bought at 53 were never below 33
  const limit = lockTallyOf(g, "live_limit50");
  assert.deepEqual([limit.n, limit.lost, limit.won], [2, 2, 0]);
});

test("the takes of the days read: a game is counted once its market settled inside them, and its trades keep the files' order within a millisecond", () => {
  const a = new NovigAssembler();
  const other = "01a1e208-8ec3-7763-b7f8-152d247c3486";
  const unknown = "01a1c9ea-d960-7d51-a35a-3c9d1bedaae1";
  // a quarter of a contract at 53 cents is 15 cents: counted, and not kept as a ticket or a price
  for (const k of [take(40, AWAY, 34, 250), take(-30, HOME, 48, 100), take(40, HOME, 66.5, 5), take(-25, HOME, 53, 0.28), take(-25, HOME, 53, 0.28), take(10, "o1", 50, 2, other), take(10, "o2", 50, 2, unknown)]) a.take({ ...k, league: "NHL" });
  assert.deepEqual([a.takes, a.qty, a.underTakes, a.underQty, a.marketIds()], [7, 35_956, 2, 56, [MARKET, other, unknown]]);
  // exactly a dollar is read
  const edge = new NovigAssembler();
  for (const k of [take(1, HOME, 50, 2), take(2, HOME, 50, 1.99)]) edge.take(k);
  assert.deepEqual([edge.takes, edge.underTakes], [2, 1]);
  const known = new Map([
    [MARKET, facts({ league: "" })],
    [other, facts({ marketId: other, startMs: START + 300 * MIN, settledMs: START + 500 * MIN })],
  ]);
  const { games, unfinished, unknown: left } = a.games(known, START + 200 * MIN);
  assert.deepEqual([games.length, unfinished, left], [1, 1, [unknown]]);
  // by time, and the two of minute 40 as they were read; the league is the files' when the history leaves it off
  assert.deepEqual(games[0].takes.map((k) => [(k.t - START) / MIN, k.outcomeId, k.price]), [[-30, HOME, 4800], [40, AWAY, 3400], [40, HOME, 6650]]);
  assert.equal(games[0].facts.league, "NHL");
  // read a day further, the second game is whole too, and the earlier start comes first
  assert.deepEqual(a.games(known, START + 500 * MIN).games.map((g) => g.facts.marketId), [MARKET, other]);
});

test("the history: two signed GETs and nothing else, a wait when the venue says so, a market that is not there, and a refusal in the venue's own words", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signer = signerFromPem("2c9a7e1d-5b3f-4e8a-a6d0-9f1b3c5e7a24", privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body: unknown }> = [];
  const slept: number[] = [];
  let answers: Array<() => Response> = [];
  const fetchImpl = (async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body });
    return (answers.shift() as () => Response)();
  }) as unknown as typeof fetch;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers });
  const history = new NovigHistory({ signer, host: "https://api.example/", fetchImpl, sleep: async (ms) => void slept.push(ms) });

  const market = { marketId: MARKET, eventId: EVENT, status: "SETTLED", settledTs: START + 160 * MIN, outcomes: [{ outcomeId: HOME, name: "LAL", status: "LOSS" }, { outcomeId: AWAY, name: "CHA", status: "WIN" }] };
  const event = { eventId: EVENT, description: "Charlotte Hornets @ Los Angeles Lakers", league: "NBA", startsTs: START, status: "FINAL" };
  answers = [json({ code: "RATE_LIMIT_EXCEEDED", message: "wait" }, 429, { "retry-after": "3" }), json(market), json(event)];
  assert.deepEqual(await history.facts(MARKET), facts());
  assert.deepEqual(slept, [3000]);
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [
    ["GET", `https://api.example/v3/history/markets/${MARKET}`, undefined],
    ["GET", `https://api.example/v3/history/markets/${MARKET}`, undefined],
    ["GET", `https://api.example/v3/history/events/${EVENT}`, undefined],
  ]);
  assert.equal(history.requests, 3);
  // each read is signed over its own path with an empty query and body, as the venue checks it
  for (const c of calls) {
    const path = new URL(c.url).pathname;
    const canonical = canonicalString({ timestampMs: c.headers["Novig-Timestamp"], method: "GET", path, query: "", body: "" });
    assert.ok(verify(null, Buffer.from(canonical), publicKey, Buffer.from(c.headers["Novig-Signature"], "base64")), path);
    assert.equal(c.headers["Novig-Key-Id"], signer.keyId);
  }

  // not settled yet: the event is not asked for; not in the history at all: null
  calls.length = 0;
  answers = [json({ ...market, status: "CLOSED" }), json({ code: "MARKET_NOT_FOUND", message: "no" }, 404)];
  assert.equal(await history.facts(MARKET), null);
  assert.equal(await history.facts(MARKET), null);
  assert.equal(calls.length, 2);
  // a key the venue refuses is an error with its code, and the id asked for is not in the message
  answers = [json({ code: "SIGNATURE_REJECTED", message: "api key not found" }, 401)];
  await assert.rejects(history.facts(MARKET), (err: Error & { status?: number; code?: string }) => err.status === 401 && err.code === "SIGNATURE_REJECTED" && err.message === "novig history 401 on /v3/history/markets/{id}: api key not found");
  // a server that keeps failing is tried a set number of times and no more
  const few = new NovigHistory({ signer, fetchImpl, sleep: async () => {}, tries: 2 });
  calls.length = 0;
  answers = [json({}, 503), json({}, 503), json(market)];
  await assert.rejects(few.market(MARKET), /novig history 503/);
  assert.equal(calls.length, 2);
});

/** A record of the one game, as the build script writes one. */
const oneGameRecord = (): NovigRecord =>
  novigRecordOf([lakersLose()], { builtAt: "2026-11-14T00:00:00.000Z", firstDay: "2026-11-12", lastDay: "2026-11-12", days: 1, leagues: [...NOVIG_LEAGUES], exchange: { takes: 60, contracts: 5000, comboTakes: 20, comboContracts: 1000, winnerTakes: 9, winnerContracts: 511, underTakes: 2, underContracts: 1 }, listed: 3, unfinished: 2 });

test("the record that ships with the code: of this replay's version, whole, and its counts add up", () => {
  const rec = loadNovigRecord();
  assert.ok(rec, "src/sportsVenues/novigSeed/record.json is there and of this version");
  assert.deepEqual([rec.v, rec.replay, rec.fee, rec.leagues], [1, REPLAY_VERSION, NOVIG_FEE, [...NOVIG_LEAGUES]]);
  assert.match(rec.firstDay, /^2026-\d\d-\d\d$/);
  assert.ok(rec.lastDay >= "2026-11-16" && rec.days >= 100);
  const t = rec.report.all;
  assert.ok(t.games >= 500 && t.games + rec.noResult + rec.unfinished <= rec.listed);
  assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + l.games, 0), t.games);
  assert.deepEqual(Object.keys(rec.report.byLeague), ["nba", "nfl", "nhl"]);
  const all = openTallyOf(t);
  const retail = openTallyOf(t, "all", "small");
  assert.equal(all.lost + all.won, all.n);
  assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + openTallyOf(l).n, 0), all.n);
  assert.ok(retail.n > 1_000_000 && retail.n <= all.n && retail.lostAheadEver <= retail.lost);
  const back = lockTallyOf(t, "live_back80", "all", "small");
  assert.equal(back.lost + back.won, back.n);
  assert.ok(back.n <= back.eligible && back.eligible === retail.n);
  // stake back returns the stake, to within a contract's price on each ticket
  assert.ok(back.lostCash >= back.lostStake && back.lostCash < back.lostStake * 1.01);
  // every ticket is one of the takers' trades on these markets, which are some of the venue's, and combos are not among them
  const x = rec.exchange;
  assert.ok(all.n <= x.winnerTakes - x.underTakes && x.winnerTakes < x.takes && x.winnerContracts + x.comboContracts < x.contracts);
  // the trades under $1: many, and next to nothing of the contracts
  assert.ok(x.underTakes > 0 && x.underTakes < x.winnerTakes / 2 && x.underContracts * 100 < x.winnerContracts);
  // nothing priced at a book: the files carry none
  assert.equal(t.gamesWithBook, 0);
  assert.equal(back.atBook, 0);
  // a few stories of each league, and no per-game rows
  assert.deepEqual([rec.report.games, rec.report.noResult], [[], []]);
  const perLeague = new Map<string, number>();
  for (const s of rec.report.stories) perLeague.set(`${s.league}|${s.kind ?? ""}`, (perLeague.get(`${s.league}|${s.kind ?? ""}`) ?? 0) + 1);
  assert.ok([...perLeague.values()].every((n) => n <= DKEX_STORIES_KEPT) && (perLeague.get("nba|") ?? 0) >= 2 && (perLeague.get("nba|limit") ?? 0) >= 2);
  const limit = lockTallyOf(t, "live_limit50", "all", "small");
  const both = lockTallyOf(t, "live_back_or_limit", "all", "small");
  assert.ok(limit.eligible === retail.n && both.n > limit.n && both.n > back.n && both.n <= back.n + limit.n);
  assert.ok(limit.lostCash * 2 <= limit.lostStake && retail.noBack > 0 && back.gone20 <= back.n);
  // the latest games of each league, each whole enough to run a rule over
  assert.ok(rec.runs.length >= 6 && rec.runs.every((r) => r.prices.away.length >= 40 && r.prices.home.length >= 40));

  // the games file beside it: every game counted is in it, with a start and a result
  const games = factsOfGamesFile(readFileSync(NOVIG_GAMES_PATH, "utf8"));
  assert.ok(games.size >= t.games + rec.noResult);
  assert.ok([...games.values()].every((g) => g.startMs > 0 && g.settledMs > g.startMs && g.outcomes.every((o) => o.id && o.status && o.status !== "TBD")));
  for (const r of rec.runs) assert.ok(games.has(r.event), r.event);

  assert.equal(loadNovigRecord(join(tmpdir(), "no-such-record.json")), null);
  const other = join(mkdtempSync(join(tmpdir(), "novig-rec-")), "record.json");
  writeFileSync(other, JSON.stringify({ ...rec, replay: REPLAY_VERSION + 1 }));
  assert.equal(loadNovigRecord(other), null);
});

test("a rebuilt record: the same but for its date is no change, and one that reads less than the record in place does not take its place", () => {
  const rec = oneGameRecord();
  assert.deepEqual([rec.noResult, rec.report.all.games, rec.report.games, rec.unfinished, rec.listed], [0, 1, [], 2, 3]);
  const games = (n: number): NovigRecord => ({ ...rec, report: { ...rec.report, all: { ...rec.report.all, games: n } } });
  assert.ok(sameNovigRecord(rec, { ...rec, builtAt: "2030-01-01T00:00:00.000Z" }));
  assert.ok(!sameNovigRecord(rec, { ...rec, lastDay: "2030-01-01" }));
  assert.equal(novigStepsBack(rec, { ...games(40), lastDay: "2030-01-01", days: 2 }), null);
  assert.equal(novigStepsBack(null, rec), null);
  assert.equal(novigStepsBack({ ...rec, lastDay: "2026-11-13" }, { ...rec, lastDay: "2026-11-10" }), "it ends on 2026-11-10 and the record in place ends on 2026-11-13");
  assert.equal(novigStepsBack({ ...rec, firstDay: "2026-08-03" }, { ...rec, firstDay: "2026-11-08" }), "it starts on 2026-11-08 and the record in place starts on 2026-08-03");
  assert.equal(novigStepsBack({ ...rec, days: 106 }, { ...rec, days: 100 }), "it reads 100 days and the record in place reads 106");
  assert.equal(novigStepsBack(games(800), games(799)), "it counts 799 finished games and the record in place counts 800");
  // a game with no result is counted apart and adds nothing to the figures
  const pushed = novigRecordOf([lakersLose(), { facts: facts({ marketId: "m2", outcomes: [{ id: HOME, name: "LAL", status: "PUSH" }, { id: AWAY, name: "CHA", status: "PUSH" }] }), takes: [take(-5, HOME, 50, 10, "m2")] }], { builtAt: "", firstDay: "2026-11-12", lastDay: "2026-11-12", days: 1, leagues: [...NOVIG_LEAGUES], exchange: rec.exchange, listed: 2, unfinished: 0 });
  assert.deepEqual([pushed.noResult, pushed.report.all.games, openTallyOf(pushed.report.all).n], [1, 1, openTallyOf(rec.report.all).n]);
});

interface Out {
  status: number;
  body: string;
  headers: Record<string, string>;
}

test("the page made for Novig: under its own key and no other, the record's figures, the ticket told, the card, the calculator's sum the same in the browser, and nothing of how a lock is made", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-novig-"));
  const rec = oneGameRecord();
  const recordPath = join(dir, "record.json");
  writeFileSync(recordPath, JSON.stringify(rec));
  const make = (novigRecordPath: string | null) => new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { prospect: READER, internal: INTERNAL, draftkings: DK, novig: KEY }, hostKeys: ["host-key"], dkexRecordPath: null, novigRecordPath });
  const collector = make(recordPath);
  const getFrom = (c: SportsCollector, path: string): Out | null => {
    const out: Out = { status: 0, body: "", headers: {} };
    const res = { writeHead: (status: number, headers: Record<string, string>) => ((out.status = status), (out.headers = headers), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    return c.audience({} as IncomingMessage, res, new URL(path, "http://localhost")) ? out : null;
  };
  const get = (path: string) => getFrom(collector, path);

  // the key: its own and long enough
  const at = AUDIENCES.findIndex((a) => a.id === "novig");
  assert.deepEqual([AUDIENCES[at].base, AUDIENCES[at].keyEnv, AUDIENCES[at].kind], ["/novig", "NOVIG_PAGE_KEY", "exchange"]);
  const state = (env: Record<string, string>) => (sportsCollectorFromEnv({ SPORTS_VENUES_DATA_DIR: join(dir, "env"), ...env }).health().audiencePages as string[])[at];
  assert.equal(state({}), "off: its key is not set");
  assert.equal(state({ NOVIG_PAGE_KEY: KEY }), "on");
  assert.equal(state({ NOVIG_PAGE_KEY: "short" }), "off: its key is shorter than 16 characters");
  for (const shared of ["PROSPECT_PAGE_KEY", "LOCK_IN_INTERNAL_KEY", "DRAFTKINGS_PAGE_KEY", "BTC_CURVE_TOKEN", "SPORTS_VENUES_TOKEN"]) assert.equal(state({ NOVIG_PAGE_KEY: KEY, [shared]: KEY }), "off: its key is the same as another key of this service", shared);
  // no other key opens it, it opens nothing else, and it is one address
  for (const path of ["/novig", "/novig?k=host-key", `/novig?k=${READER}`, `/novig?k=${INTERNAL}`, `/novig?k=${DK}`, `/novig?k=${KEY}x`, `/novig/api?k=${KEY}`, `/novig/more?k=${KEY}`, `/prospect?k=${KEY}`, `/draftkings?k=${KEY}`, `/lockin?k=${KEY}`]) assert.deepEqual([get(path)?.status, get(path)?.body], [404, "not found"], path);
  assert.equal(collector.health().novigThrough, "2026-11-12");
  // the page made for DraftKings is still its own: with no record of DKeX it says so, and says nothing of Novig
  const dk = get(`/draftkings?k=${DK}`)!.body;
  assert.ok(dk.includes("The record of DKeX's games is not on this service yet.") && !dk.includes("Novig"));

  const page = get(`/novig?k=${KEY}`)!;
  assert.equal(page.status, 200);
  assert.deepEqual([page.headers["referrer-policy"], page.headers["cache-control"], page.headers["x-robots-tag"]], ["no-referrer", "no-store", "noindex, nofollow"]);
  const html = page.body;
  assert.match(html, /<title>Lock in on Novig · Novig<\/title>/);
  assert.match(html, /Prepared for Novig by Atticus/);
  assert.ok(!html.includes("—") && !html.includes('http-equiv="refresh"'));
  assert.match(html, /Games counted <b>1<\/b> <small>1 leagues · files of Nov 12, 2026 to Nov 12, 2026<\/small>/);
  assert.match(html, /<span class="hl">2 of them, 33%, finished at \$0<\/span>/);
  assert.match(html, /<span class="hl">1 of those losing tickets \(50%\) were ahead at some point<\/span>/);
  // the ticket told: what it cost with the fee counted, the price it is taken at, how it ended
  assert.match(html, /someone buys 100 contracts of Los Angeles Lakers to win at 48¢\. That is <b>\$49\.50<\/b> with the fee counted\./);
  assert.match(html, /40 min into the game Los Angeles Lakers trades at 66¢\. Lock in there: <b>\$49\.50<\/b> back in cash, the whole stake, and \$23\.43 still to win\./);
  assert.match(html, /<b>Los Angeles Lakers lost\.<\/b> Held to the end as it was: <b class="bad">\$0\.00<\/b>\. With Lock in: <b class="ok">\$49\.50<\/b>\./);
  // with nothing asked for, the card is that ticket at that price
  assert.match(html, /name="n" type="number" min="0\.01" step="0\.01" value="100"/);
  assert.match(html, /name="paid" [^>]*value="48"/);
  assert.match(html, /name="price" [^>]*value="66"/);
  assert.match(html, /Position <b>100 contracts at 48¢<\/b> <small>paid \$49\.50 with the fee<\/small>/);
  assert.match(html, /<h3>Stake back<\/h3>.*?<small>Cash now<\/small><b>\$49\.50<\/b>.*?<small>Total if they win<\/small><b>\$72\.93<\/b>.*?<small>Stake returned<\/small><b>100%<\/b>/s);
  assert.match(html, /Cash figures are after the fee, at most 1\.5¢ a contract\./);
  // the story's link opens the same card, and the card follows the address
  const link = /href="(\/novig\?k=[^"]*)#lock"/.exec(html)![1].replace(/&amp;/g, "&");
  assert.equal(link, `/novig?k=${KEY}&n=100&paid=48&price=66`);
  assert.ok(get(link)!.body.includes("<small>Total if they win</small><b>$72.93</b>"));
  const out = get(`/novig?k=${KEY}&n=10&paid=48&price=98`)!.body;
  assert.match(out, /The price is 98¢\. Outside 5¢ to 95¢ the result is all but known and no lock is shown\./);
  // every link is to the page itself, and no other page or venue is named
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 1 && hrefs.every((h) => h.startsWith(`/novig?k=${KEY}&amp;n=`)), hrefs.join(" "));
  for (const view of [html, out]) {
    assert.equal(/Kalshi|Polymarket|DraftKings|DKeX|ProphetX|Crypto\.com|Prospect|ParlayX|\/sports|\/pairs|\/lockin|\/prospect|\/draftkings|BTC|host-key|internal/i.exec(view), null);
    // held back: the order behind a lock and how it is sized
    const held = /\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b|another exchange|other exchange|live_back|pre_wide|40%|80%/i.exec(view);
    assert.equal(held, null, held ? `the page says "${held[0]}"` : "");
    assert.equal(/\byou\b|\byour\b/i.exec(view.replace(/<script>[\s\S]*?<\/script>/g, "")), null);
    assert.equal(/guarantee|risk.free|protect/i.exec(view), null);
  }
  // what the files cannot say is said
  for (const told of [
    /<b>Whose trades\.<\/b> Every trader on the exchange\./,
    /a holder gets out by buying the other team/,
    /A team's price at a moment is one minus what was paid for the other team at that moment/,
    /Combos are 20% of the contracts and are not covered: the files do not name a combo's legs\./,
    /1 of the 3 that traded/,
    /9 of the 60 trades in those files and 10\.2% of the contracts/,
    /<b>Trades under \$1\.<\/b> Left out, as tickets and as prices: 2 trades, 22% of the trades on these markets and 0\.2% of the contracts\./,
    /a ticket larger than that trade would need more at that price than the files show/,
    /on trades in play\. Before the start it charged nothing until 30 November 2026 and has charged half that rate since\./,
    /Here the in-play rate is counted on every trade, on the purchase and again on the lock/,
    /Markets on a team to win a game in the NBA, NHL and NFL/,
  ])
    assert.match(html, told);
  assert.equal((html.match(/<aside class="why"><b>For Novig<\/b>/g) ?? []).length, 7);
  assert.match(html, /<h2><span class="n">6<\/span>What comes after the button<\/h2>/);
  assert.match(html, /<h2><span class="n">8<\/span>What Novig's own records would answer<\/h2>/);
  assert.ok(!/to close|closed at/.test(html));

  // the calculator: the table as rendered is exchangeRows at the page's defaults, and the script's sum is exchangeRows at any other
  const base = JSON.parse(/id="dk-calc" data-base="([^"]+)"/.exec(html)![1].replace(/&quot;/g, '"')) as Record<string, Record<string, BrokerBase> & { games: number }>;
  assert.deepEqual(Object.keys(base), ["all", "nba"]);
  assert.deepEqual(Object.keys(base.all), ["games", ...EXCHANGE_OPTIONS.map((o) => o.key)]);
  assert.equal(base.all.stake_back.orders, lockTallyOf(rec.report.all, "live_back80", "all", "small").n);
  const cell = (id: string) => new RegExp(`id="r-${id}">([^<]*)<`).exec(html)![1];
  const first = exchangeRows(base.all.stake_back, NOVIG_DEFAULTS.adoption, NOVIG_DEFAULTS.feeCents);
  assert.deepEqual([cell("orders"), cell("contracts"), cell("fees"), cell("saved"), cell("returned")], [String(first.orders), String(first.contracts), `$${first.fees}`, String(first.saved), `$${first.returned}`]);
  for (const [name, view] of Object.entries({ html, sum: get(`/novig?k=${KEY}&n=250&paid=40&price=70`)!.body })) assert.deepEqual(pageDom(view).duplicates(), [], `${name}: an id on two elements`);
  const dom = pageDom(html);
  const byId = (id: string) => dom.only(id);
  assert.deepEqual([byId("d-league").value, byId("d-option").value, byId("d-adoption").value, byId("d-fee").value], ["all", "stake_back", String(NOVIG_DEFAULTS.adoption), String(NOVIG_DEFAULTS.feeCents)]);
  const big: BrokerBase = { orders: 256_669, contracts: 12_705_788, fees: 254_116, saved: 89_691, returned: 2_341_759 };
  byId("dk-calc").setAttribute("data-base", JSON.stringify({ all: { games: 31, stake_back: big, half_back: big, before_start: big }, nba: { games: 4, stake_back: { ...big, orders: 100 }, half_back: big, before_start: big } }));
  vm.runInNewContext(EXCHANGE_SCRIPT, { document: { getElementById: dom.getElementById }, JSON, Number, Math, isFinite });
  dom.type("d-adoption", "25");
  dom.type("d-fee", "1.2");
  const want = exchangeRows(big, 25, 1.2);
  assert.deepEqual([byId("r-orders").textContent, byId("r-contracts").textContent, byId("r-fees").textContent], [want.orders.toLocaleString("en-US"), want.contracts.toLocaleString("en-US"), `$${want.fees.toLocaleString("en-US")}`]);
  dom.type("d-league", "nba");
  assert.deepEqual([byId("r-orders").textContent, byId("r-games").textContent], ["25", "4"]);

  // with no record the page says so and shows no figure
  const bare = getFrom(make(null), `/novig?k=${KEY}`)!;
  assert.equal(bare.status, 200);
  assert.match(bare.body, /The record of Novig's games is not on this service yet\./);
  assert.ok(!bare.body.includes('<div class="kpis'));
  collector.stop();
});
