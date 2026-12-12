/**
 * The price sheet (playPrice.ts) and the books' lines it is set against (playLines.ts), each
 * figure worked by hand beside it.
 *
 * Units: hundredths of a contract, hundredths of a cent, micro-dollars. Kalshi's taker fee is
 * 7% of p(1 - p) and its maker's 1.75%, each up to a hundredth of a cent; Polymarket US is
 * given 11% to take and nothing to rest.
 *
 * No test here reaches ESPN or OpticOdds, and none holds a key: each is a function standing in
 * for the network, answering in the shape the feed was seen to give.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { espnLinesOf, mergeLines, readEspnLines, readOpticLines, type BookLine } from "../src/sportsVenues/playLines";
import type { ClubBars, HistoryGame } from "../src/sportsVenues/playHistory";
import { PRICE_RULE, fairOf, priceRowsOf, priceSheetOf, priceSheetText, stakeOf, type PriceOptions } from "../src/sportsVenues/playPrice";
import { seasonPositions } from "../src/sportsVenues/playSheet";
import type { Game, SideQuote } from "../src/sportsVenues/types";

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
    { venue: "kalshi", id: "KXNFLGAME-26DEC13DENNYJ-DEN|KXNFLGAME-26DEC13DENNYJ-NYJ", away: quote(47, 48), home: quote(51, 52), feeTheta: 0.07, awayName: "Denver", homeName: "New York J" },
    { venue: "polymarket_us", id: "aec-nfl-den-nyj-2026-12-13", away: quote(46.75, 48.25), home: quote(50.75, 52.25), feeTheta: 0.11, awayName: "Broncos", homeName: "Jets" },
    // a venue no order can be placed on is not looked at, however cheap
    { venue: "novig", id: "n", away: quote(30, 31), home: quote(40, 41), feeTheta: 0, awayName: "Broncos", homeName: "Jets" },
  ],
};
const NOW = Date.parse("2026-12-11T23:00:00.000Z");
const OPTS: PriceOptions = { nowMs: NOW, league: "NFL", tradable: ["kalshi", "polymarket_us"] };
/** a book that charges 52 cents for each club: 50 with the margin out, whichever way it is taken out */
const EVEN: BookLine = { book: "pinnacle", away: 5200, home: 5200, from: "opticodds" };

test("a fair price: the sharpest book that holds a line, its margin out by the power way and by shares, the lower of the two for a longshot being the power way's", () => {
  // 40 and 64 cents, 104 together. By shares: 40 / 104 = 38.46 and 64 / 104 = 61.54.
  // By the power way: 0.40^k + 0.64^k = 1 at k = 1.0627, which gives 37.77 and 62.23.
  const lines: BookLine[] = [
    { book: "draftkings", away: 4200, home: 6300, from: "espn" },
    { book: "pinnacle", away: 4000, home: 6400, from: "opticodds" },
    { book: "somebook", away: 3000, home: 7300, from: "opticodds" },
  ];
  const away = fairOf(lines, "away");
  const home = fairOf(lines, "home");
  assert.ok(away && home);
  assert.deepEqual([away.book, away.priced, away.both, away.shares, home.shares], ["pinnacle", 4000, 10_400, 3846, 6154]);
  assert.ok(Math.abs(away.power - 3777) <= 1, `the power way gave ${away.power}`);
  assert.equal(away.power + home.power, 10_000);
  // the longshot is worth less by the power way and the favourite more: each is held to the lower
  assert.deepEqual([away.low, away.high, home.low, home.high], [away.power, 3846, 6154, home.power]);
  // the retail book is beside it, and a book not on the list is not used at all
  assert.deepEqual(away.others.map((o) => o.book), ["draftkings"]);
  assert.equal(fairOf([lines[2]], "away"), null);
  assert.equal(fairOf([{ ...lines[1], home: 0 }], "away"), null);
  // a book that prices the two the same is 50 either way
  assert.deepEqual([fairOf([EVEN], "away")?.low, fairOf([EVEN], "home")?.high], [5000, 5000]);
});

test("a club's row: the cheapest offer and the cheapest bid with their fees, the gap to the lower fair price, a bid left resting where the offer does not clear, and Kelly's share cut to a quarter", () => {
  const [den, nyj] = priceRowsOf(GAME, [EVEN], OPTS);
  // Denver at the offer: Kalshi 48 + 7% x 0.48 x 0.52 = 1.7472, up to 1.75: 49.75. Polymarket US 48.25 + 11% x 0.4825 x 0.5175 = 2.75: 51.
  assert.deepEqual([den.take?.venue, den.take?.price, den.take?.cost, den.take?.gap], ["kalshi", 4800, 4975, 25]);
  // by a bid: Kalshi 47 + 1.75% x 0.47 x 0.53 = 0.4359, up to 0.44: 47.44. Polymarket US 46.75 and no fee: 46.75, the cheaper.
  assert.deepEqual([den.rest?.venue, den.rest?.price, den.rest?.cost, den.rest?.gap, den.rest?.gapHigh], ["polymarket_us", 4675, 4675, 325, 325]);
  // 0.25 under fair at the offer is not a cent; 3.25 by the bid is
  assert.equal(den.action, "rest");
  // Kelly: 3.25 / (100 - 46.75) = 6.1033% of the bankroll, a quarter of it 1.5258%: $106.81 of $7,000, which buys 228 at 46.75
  assert.deepEqual(den.stake, { qty: 22_800, spent: 22_800 * 4675, share: 0.0153, capped: false });
  assert.equal(den.ticker, "KXNFLGAME-26DEC13DENNYJ-DEN");
  // the second order, half the win riding, the maker's fee paid to get in: 46.75 x 100 / (100 - 0.5 x 53.25) = 63.72 a contract.
  // Nothing to rest on Polymarket US, so 64 leaves 64. $106.59 / 0.64 = 166.55: 167 sold, 61 ride.
  assert.ok(den.second);
  assert.deepEqual([den.second.bracket.sell, den.second.bracket.sellNet, den.second.sellQty, den.second.riding], [6400, 6400, 16_700, 6100]);
  assert.equal(den.second.win, 16_700 * 6400 - 22_800 * 4675 + 6100 * 10_000);
  // a price worth 50 reaches 64 no more often than 50 / 64
  assert.equal(den.second.ceiling, 0.7813);
  assert.equal(den.second.season, null);
  // the Jets: 52 + 1.75 = 53.75 at the offer and 50.75 by a bid on Polymarket US: over fair both ways
  assert.deepEqual([nyj.take?.cost, nyj.rest?.cost, nyj.rest?.gap, nyj.action, nyj.stake, nyj.second], [5375, 5075, -75, "pass", null, null]);

  // an offer a cent or more under fair is bought, on the venue where it is cheapest with the fee
  const cheap: Game = { ...GAME, listings: [{ ...GAME.listings[0], away: quote(45, 46, 100) }, GAME.listings[1]] };
  const [bought] = priceRowsOf(cheap, [EVEN], OPTS);
  // 46 + 7% x 0.46 x 0.54 = 1.7388, up to 1.74: 47.74, 2.26 under. Kelly 2.26 / 52.26 = 4.3245%, a quarter 1.0811%: $75.68 buys 158.
  assert.deepEqual([bought.action, bought.take?.cost, bought.take?.gap, bought.stake?.qty, bought.stake?.spent], ["buy", 4774, 226, 15_800, 15_800 * 4774]);
  // the cap holds a stake under what the gap asks for
  assert.deepEqual(stakeOf(bought.take!, { ...PRICE_RULE, cap: 50_000_000 }), { qty: 10_400, spent: 10_400 * 4774, share: 0.0108, capped: true });
  // nothing is staked at no gap, and a bankroll too small for one contract buys none
  assert.equal(stakeOf({ ...bought.take!, gap: 0 }, PRICE_RULE), null);
  assert.equal(stakeOf(bought.take!, { ...PRICE_RULE, bankroll: 10_000_000 }), null);
  // with no line there is nothing to set a price against
  assert.deepEqual(priceRowsOf(GAME, [], OPTS).map((r) => [r.action, r.take?.gap, r.stake]), [["no line", null, null], ["no line", null, null]]);
  // a club no tradable venue quotes has no row
  assert.equal(priceRowsOf({ ...GAME, listings: [GAME.listings[2]] }, [EVEN], OPTS).length, 0);
});

test("the step of a price and the account's own fee: a sale rests on the quarter cent where the venue's market steps by one, and a fee the account is charged stands in place of the published one", () => {
  // Polymarket US says its market steps by a quarter of a cent: the sale that needs 63.72 rests at 63.75, not 64.
  const quarter: Game = { ...GAME, listings: [GAME.listings[0], { ...GAME.listings[1], tick: 25 }] };
  const [den] = priceRowsOf(quarter, [EVEN], OPTS);
  assert.deepEqual([den.rest?.venue, den.rest?.tick, den.take?.venue, den.take?.tick], ["polymarket_us", 25, "kalshi", 100]);
  // $106.59 / 0.6375 = 167.2: 168 sold, 60 ride
  assert.deepEqual([den.second?.bracket.sell, den.second?.sellQty, den.second?.riding], [6375, 16_800, 6000]);
  // a step asked for stands in place of the venue's own
  assert.equal(priceRowsOf(quarter, [EVEN], { ...OPTS, tick: 100 })[0].second?.bracket.sell, 6400);
  // through the API the taker's fee is 6.95% with 70% of it given back, 2.085%: 48.25 + 2.085% x 0.4825 x 0.5175 = 0.5206, up to 0.53: 48.78,
  // under Kalshi's 49.75 and 1.22 under fair, so the offer is bought there. Kelly: 1.22 / 51.22 = 2.3819%, a quarter 0.5955%: $41.68 buys 85.
  const [api] = priceRowsOf(quarter, [EVEN], { ...OPTS, fees: { polymarket_us: { taker: 0.02085 } } });
  assert.deepEqual([api.action, api.take?.venue, api.take?.cost, api.take?.gap, api.stake?.qty], ["buy", "polymarket_us", 4878, 122, 8500]);
  // a maker's fee of the account's own: Kalshi charging nothing to rest makes its bid 47 flat, still over Polymarket US's 46.75
  const [free] = priceRowsOf(GAME, [EVEN], { ...OPTS, fees: { kalshi: { maker: 0 }, polymarket_us: { maker: 0.01 } } });
  // Polymarket US at 1%: 46.75 + 1% x 0.4675 x 0.5325 = 0.2489, up to 0.25: 47; Kalshi 47 comes first of two that cost the same
  assert.deepEqual([free.rest?.venue, free.rest?.cost], ["kalshi", 4700]);

  const text = priceSheetText(priceSheetOf([quarter], new Map([[GAME.key, [EVEN]]]), { ...OPTS, fees: { polymarket_us: { taker: 0.02085 } } }));
  assert.match(text, /Fees: this account's own on Polymarket US 2\.085% of p\(1 - p\) to take; the published ones elsewhere\./);
  assert.match(text, /An order left resting on Kalshi is cancelled when a market it paused reopens/);
  assert.match(text, /Neither app takes a stop order\./);
  assert.match(priceSheetText(priceSheetOf([GAME], new Map([[GAME.key, [EVEN]]]), OPTS)), /Fees: as each venue publishes them\./);
});

const club = (rows: [number, number, number, number][]): ClubBars => ({
  from: 0,
  bid: rows.map((r) => r[0]),
  bidHigh: rows.map((r) => r[1]),
  ask: rows.map((r) => r[2]),
  askLow: rows.map((r) => r[2]),
  tradeHigh: rows.map((r) => r[3]),
  tradeLow: rows.map((r) => r[3]),
  holes: [],
});

test("the sheet: the widest gap first, the games with no line last, what both clubs cost together, and the season beside the second order", () => {
  // 40 games of a season with the away club offered at 48: in 30 the bid reaches 64 after the start
  const season: HistoryGame[] = Array.from({ length: 40 }, (_, i) => ({
    key: `KXNFLGAME-G${i}`,
    league: "NFL" as const,
    startMs: 1_760_000_000_000 + i * 86_400_000,
    winner: i % 2 === 0 ? ("away" as const) : ("home" as const),
    clubs: { away: club([[47, 47, 48, 48], i < 30 ? [60, 64, 61, 61] : [40, 45, 41, 41]]), home: club([[60, 60, 61, 61], [60, 60, 61, 61]]) },
  }));
  const other: Game = { ...GAME, key: "nfl:KC:CIN:2026-12-13", awayCode: "KC", homeCode: "CIN", awayName: "Kansas City Chiefs", homeName: "Cincinnati Bengals" };
  const begun: Game = { ...GAME, key: "nfl:MIN:NE:2026-12-10", startsAt: "2026-12-11T01:15:00.000Z" };
  const lines = new Map([[GAME.key, [EVEN]]]);
  const s = priceSheetOf([other, GAME, begun, { ...GAME, key: "nba:DEN:NYK:2026-12-13", league: "nba" }], lines, { ...OPTS, positions: seasonPositions(season, "NFL") });
  // the two clubs with a line by their gap, then the game with none; a game that has started and one of another league are not on it
  assert.deepEqual(s.rows.map((r) => `${r.code} ${r.action}`), ["DEN rest", "NYJ pass", "KC no line", "CIN no line"]);
  // at the offer Denver is 0.25 under and the Jets 3.75 over: one under, -1.75 on average
  assert.deepEqual(s.summary, { clubs: 4, priced: 2, underAtOffer: 1, meanOfferGap: -175, buys: 0, rests: 1, staked: 22_800 * 4675 });
  assert.deepEqual(s.books, [{ book: "pinnacle", from: "opticodds", games: 1 }]);
  // the pair at the offer is 49.75 + 53.75; by two bids 46.75 + 50.75 = 97.5, both on Polymarket US
  const pair = s.pairs.find((p) => p.game === GAME.key);
  assert.deepEqual([pair?.take, pair?.rest, pair?.bids.map((b) => `${b.code} ${b.venue} ${b.price}`)], [10_350, 9750, ["DEN polymarket_us 4675", "NYJ polymarket_us 5075"]]);
  // the season's 40 clubs offered within 7 cents of 48, bought at their bid: the sale at 64 filled for 30
  const cell = s.rows[0].second?.season;
  assert.deepEqual([cell?.clubs, cell?.fired, cell?.stopped], [40, 0.75, 0]);

  const text = priceSheetText(s);
  assert.match(text, /THE PRICE SHEET: NFL, 2 games still to start/);
  assert.match(text, /Books read: Pinnacle \(1 game, from OpticOdds\)\./);
  assert.match(text, /At the offer 1 costs less than the lower fair price; on average a club costs 1\.75c over the lower fair price\./);
  assert.match(text, /To buy at the offer: 0\. To leave a bid resting: 1\. To pass: 1\. With no line: 2\. If every order fills: \$106\.59 in all/);
  assert.match(text, / 1\. Denver Broncos \(DEN\) against New York Jets/);
  assert.match(text, /Offer {3}48c on Kalshi, 49\.75c with the fee: 0\.25c under the lower fair price, 0\.25c under the higher fair price\./);
  assert.match(text, /Do {6}REST A BID for 228 at 46\.75c on Polymarket US: \$106\.59 if it fills \(1\.5% of the bankroll\)\. That is the most it can lose\./);
  assert.match(text, /rest a sale of 167 at 64c on Polymarket US: filled, the \$106\.59 is back and 61 ride, \$61.29 if DEN wins and nothing lost if not\. At a fair price it fills 78% of the time at the most; it did for 75% of the season's 40 clubs bought near this price\./);
  assert.match(text, /Do {6}PASS\. Nothing here is 1c under the lower fair price\./);
  assert.match(text, /Do {6}NO LINE\./);
  assert.match(text, /At the offer no pair costs under \$1: the cheapest is DEN at NYJ, 103\.5c with the fees\./);
  assert.match(text, /DEN at NYJ {5}97\.5c the pair: 2\.5c locked\. Bids: DEN 46\.75c on Polymarket US, NYJ 50\.75c on Polymarket US\./);
  // no retail-only warning when a sharp book was read, and one when none was
  assert.doesNotMatch(text, /None of the sharp books/);
  assert.match(priceSheetText(priceSheetOf([GAME], new Map([[GAME.key, [{ ...EVEN, book: "draftkings", from: "espn" as const }]]]), OPTS)), /Books read: DraftKings \(1 game, from ESPN's scoreboard\)\. None of the sharp books/);
  // plain words: no long dashes, and nothing unsaid
  assert.doesNotMatch(text, /[\u2013\u2014]|undefined|NaN|null/);
});

/** ESPN's scoreboard, in the shape read on 11 Dec 2026: the line under `odds[0].moneyline`, American odds as words. */
const espnEvent = (away: string, home: string, date: string, awayOdds: string | null, homeOdds: string | null): Record<string, unknown> => ({
  date,
  competitions: [
    {
      competitors: [
        { homeAway: "home", team: { displayName: home } },
        { homeAway: "away", team: { displayName: away } },
      ],
      odds: awayOdds && homeOdds ? [{ provider: { id: "100", name: "DraftKings" }, details: "x", moneyline: { home: { close: { odds: homeOdds }, open: { odds: "-115" } }, away: { close: { odds: awayOdds }, open: { odds: "-105" } } } }] : undefined,
    },
  ],
});

test("ESPN's line: the price as it stands of both clubs, by the game's clubs and day, and nothing for a game that carries none", async () => {
  const body = { events: [espnEvent("Denver Broncos", "New York Jets", "2026-12-13T18:00Z", "-158", "+133"), espnEvent("Minnesota Vikings", "New England Patriots", "2026-12-11T01:15Z", null, null), { date: "x" }] };
  // -158 costs 158 / 258 = 61.24 cents for $1 paid; +133 costs 100 / 233 = 42.92
  assert.deepEqual(espnLinesOf(body), [{ startMs: Date.parse("2026-12-13T18:00Z"), names: { away: "Denver Broncos", home: "New York Jets" }, line: { book: "draftkings", away: 6124, home: 4292, from: "espn" } }]);
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(String(url));
    return new Response(JSON.stringify(String(url).includes("dates=20261213") ? body : { events: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const monday: Game = { ...GAME, key: "nfl:PIT:JAC:2026-12-14", awayName: "Pittsburgh Steelers", homeName: "Jacksonville Jaguars", startsAt: "2026-12-15T01:15:00.000Z" };
  const read = await readEspnLines([GAME, monday, { ...GAME, key: "nfl:KC:CIN:2026-12-13", awayName: "Kansas City Chiefs", homeName: "Cincinnati Bengals" }], fetchImpl, "http://espn.test/");
  // one read for each day the games are filed under
  assert.deepEqual(asked.sort(), ["http://espn.test/apis/site/v2/sports/football/nfl/scoreboard?dates=20261213&limit=100", "http://espn.test/apis/site/v2/sports/football/nfl/scoreboard?dates=20261214&limit=100"]);
  assert.deepEqual([...read.lines], [[GAME.key, [{ book: "draftkings", away: 6124, home: 4292, from: "espn" }]]]);
  assert.deepEqual(read.problems, []);
  // a read that fails is said, and the rest goes on
  const failing = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
  const bad = await readEspnLines([GAME], failing, "http://espn.test");
  assert.equal(bad.lines.size, 0);
  assert.match(bad.problems[0], /ESPN's scoreboard of nfl on 2026-12-13: HTTP 503/);
});

const SECRET = "oo-test-0123456789abcdef-not-a-real-key";
const DEN = "D0000000DEN1";
const NYJ = "N0000000NYJ1";

test("OpticOdds' lines: the key in a header and never in an address, the game matched by clubs and start, each book's price of both clubs, and a refusal said without the key", async () => {
  const asked: Array<{ url: string; key: string | null }> = [];
  const fixture = { id: "FIX1", start_date: "2026-12-13T18:00:00Z", home_competitors: [{ id: NYJ, name: "New York Jets" }], away_competitors: [{ id: DEN, name: "Denver Broncos" }], home_team_display: "New York Jets", away_team_display: "Denver Broncos", status: "unplayed" };
  const odd = (book: string, teamId: string, name: string, price: number, more: Record<string, unknown> = {}): Record<string, unknown> => ({ market: "Moneyline", is_main: true, sportsbook: book, team_id: teamId, name, price, timestamp: 1_797_000_000, ...more });
  const fetchImpl = (async (url: string, init?: { headers?: Record<string, string> }) => {
    const u = new URL(String(url));
    asked.push({ url: String(url), key: init?.headers?.["x-api-key"] ?? null });
    if (init?.headers?.["x-api-key"] !== SECRET) return new Response(JSON.stringify({ message: `Invalid API key ${init?.headers?.["x-api-key"]}` }), { status: 401 });
    if (u.pathname.endsWith("/fixtures/active")) return new Response(JSON.stringify({ data: [fixture], page: 1, has_more: false }), { status: 200 });
    return new Response(
      JSON.stringify({
        data: [
          {
            ...fixture,
            odds: [
              odd("Pinnacle", DEN, "Denver Broncos", -150),
              odd("Pinnacle", NYJ, "New York Jets", 135),
              // named and not numbered, as some books' prices come
              odd("Circa Sports", "", "Denver Broncos", -145),
              odd("Circa Sports", "", "New York Jets", 130),
              // one club only, another bet, and a price that is not one: none makes a line
              odd("DraftKings", DEN, "Denver Broncos", -155),
              odd("FanDuel", DEN, "Denver Broncos", -150, { market: "1st Half Moneyline" }),
              odd("BookMaker", DEN, "Denver Broncos", 0),
            ],
          },
        ],
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const read = await readOpticLines([GAME], { key: SECRET, base: "http://feed.test/api/v3/", fetchImpl });
  // -150 costs 60 cents and +135 costs 100 / 235 = 42.55; -145 costs 59.18 and +130 costs 43.48
  assert.deepEqual(read.lines.get(GAME.key), [
    { book: "pinnacle", away: 6000, home: 4255, from: "opticodds" },
    { book: "circa_sports", away: 5918, home: 4348, from: "opticodds" },
  ]);
  assert.deepEqual(read.problems, []);
  assert.deepEqual(asked.map((a) => new URL(a.url).pathname), ["/api/v3/fixtures/active", "/api/v3/fixtures/odds"]);
  assert.ok(asked.every((a) => a.key === SECRET && !a.url.includes(SECRET)));
  const q = new URL(asked[1].url).searchParams;
  assert.deepEqual([q.getAll("fixture_id"), q.getAll("sportsbook").length, q.get("market"), q.get("is_main"), q.get("odds_format")], [["FIX1"], 5, "Moneyline", "true", "AMERICAN"]);
  // a key the feed refuses: said, with the key out of the words even where the feed's own answer repeats it
  const refused = await readOpticLines([GAME], { key: "another-key-entirely-000", base: "http://feed.test/api/v3", fetchImpl });
  assert.equal(refused.lines.size, 0);
  assert.match(refused.problems[0], /OpticOdds, the lines of nfl: \/fixtures\/active answered 401/);
  assert.doesNotMatch(refused.problems.join(" "), /another-key-entirely-000/);

  // the two readings as one: OpticOdds' books first, and ESPN's only where it is a book not already held
  const espn = { lines: new Map([[GAME.key, [{ book: "pinnacle", away: 1, home: 1, from: "espn" as const }, { book: "draftkings", away: 6124, home: 4292, from: "espn" as const }]]]), problems: ["x"] };
  const both = mergeLines(read, espn);
  assert.deepEqual(both.lines.get(GAME.key)?.map((l) => `${l.book} ${l.from}`), ["pinnacle opticodds", "circa_sports opticodds", "draftkings espn"]);
  assert.deepEqual(both.problems, ["x"]);
});
