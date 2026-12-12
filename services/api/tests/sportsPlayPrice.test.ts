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
import { POLICY_HOLD, seasonPositions } from "../src/sportsVenues/playPolicy";
import { PRICE_RULE, fairOf, gamePlanOf, inHundred, priceRowsOf, priceSheetOf, priceSheetText, stakeOf, type PriceOptions } from "../src/sportsVenues/playPrice";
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
const DOLLAR = 1_000_000;
const round4 = (x: number): number => Math.round(x * 10_000) / 10_000;
/** a book that charges 52 cents for each club: 50 with the margin out, whichever way it is taken out */
const EVEN: BookLine = { book: "pinnacle", away: 5200, home: 5200, from: "opticodds" };

test("a fair price: the middle of the sharp sources with the margin out, the least and the most any gives by either way, how far apart they stand, and a retail book only where no sharp one was read", () => {
  // 40 and 64 cents, 104 together. By shares: 40 / 104 = 38.46 and 64 / 104 = 61.54.
  // By the power way: 0.40^k + 0.64^k = 1 at k = 1.0627, which gives 37.77 and 62.23.
  const pinnacle: BookLine = { book: "pinnacle", away: 4000, home: 6400, from: "opticodds" };
  const one = fairOf([pinnacle, { book: "somebook", away: 3000, home: 7300, from: "opticodds" }], "away");
  const home = fairOf([pinnacle], "home");
  assert.ok(one && home);
  assert.deepEqual([one.sources.length, one.sources[0].book, one.sources[0].priced, one.sources[0].both, one.sources[0].shares, home.sources[0].shares], [1, "pinnacle", 4000, 10_400, 3846, 6154]);
  assert.ok(Math.abs(one.sources[0].power - 3777) <= 1, `the power way gave ${one.sources[0].power}`);
  assert.equal(one.sources[0].power + home.sources[0].power, 10_000);
  // one source: the middle is its power way, the range its two ways, and nothing stands apart. The longshot is worth less by the power way.
  assert.deepEqual([one.mid, one.low, one.high, one.spread, one.retail], [one.sources[0].power, one.sources[0].power, 3846, 0, false]);
  assert.deepEqual([home.low, home.high], [6154, home.sources[0].power]);

  // books with no margin are worth what they charge by either way: 40, 42, 41 and 46
  const flat = (book: string, away: number): BookLine => ({ book, away, home: 10_000 - away, from: "opticodds" });
  const four = [flat("pinnacle", 4000), flat("circa_sports", 4200), flat("bookmaker", 4100), flat("novig", 4600), flat("draftkings", 4500), flat("fanduel", 4400)];
  const mid = fairOf(four, "away");
  assert.ok(mid);
  // the middle of four is half way between the middle two; the range is the least and the most; a retail book beside them is not counted
  assert.deepEqual([mid.sources.map((s) => s.book), mid.mid, mid.low, mid.high, mid.spread, mid.retail], [["pinnacle", "circa_sports", "bookmaker", "novig"], 4150, 4000, 4600, 600, false]);
  assert.deepEqual(mid.others, [{ book: "draftkings", power: 4500 }, { book: "fanduel", power: 4400 }]);
  assert.deepEqual([fairOf(four, "home")?.mid, fairOf(four, "home")?.low, fairOf(four, "home")?.high], [5850, 5400, 6000]);
  // a source that is a venue an order is placed on is left out: three sources, and the middle one
  const three = fairOf(four, "away", { without: ["novig"] });
  assert.deepEqual([three?.sources.length, three?.mid, three?.high, three?.spread], [3, 4100, 4200, 200]);
  // with no sharp source the first retail book stands in, alone, and the sheet is told so
  const retail = fairOf(four.slice(4), "away");
  assert.deepEqual([retail?.sources.map((s) => s.book), retail?.mid, retail?.retail, retail?.others], [["draftkings"], 4500, true, [{ book: "fanduel", power: 4400 }]]);
  // a book not on either list is not used, nor one that prices only one club
  assert.equal(fairOf([{ book: "somebook", away: 3000, home: 7300, from: "opticodds" }], "away"), null);
  assert.equal(fairOf([{ ...pinnacle, home: 0 }], "away"), null);
});

test("a club's row: the cheapest offer and the cheapest bid with their fees, the gap to the lowest fair price, a bid left resting where the offer does not clear, and Kelly's share cut to a quarter", () => {
  const [den, nyj] = priceRowsOf(GAME, [EVEN], OPTS);
  // Denver at the offer: Kalshi 48 + 7% x 0.48 x 0.52 = 1.7472, up to 1.75: 49.75. Polymarket US 48.25 + 11% x 0.4825 x 0.5175 = 2.75: 51.
  assert.deepEqual([den.take?.venue, den.take?.price, den.take?.cost, den.take?.gap, den.take?.gapMid], ["kalshi", 4800, 4975, 25, 25]);
  // by a bid: Kalshi 47 + 1.75% x 0.47 x 0.53 = 0.4359, up to 0.44: 47.44. Polymarket US 46.75 and no fee: 46.75, the cheaper.
  assert.deepEqual([den.rest?.venue, den.rest?.price, den.rest?.cost, den.rest?.gap, den.rest?.gapHigh], ["polymarket_us", 4675, 4675, 325, 325]);
  // 0.25 under fair at the offer is not a cent; 3.25 by the bid is
  assert.equal(den.action, "rest");
  // Kelly: 3.25 / (100 - 46.75) = 6.1033% of the bankroll, a quarter of it 1.5258%: $106.81 of $7,000, which buys 228 at 46.75
  assert.deepEqual(den.stake, { qty: 22_800, spent: 22_800 * 4675, share: 0.0153, capped: false });
  assert.equal(den.ticker, "KXNFLGAME-26DEC13DENNYJ-DEN");
  // the Jets: 52 + 1.75 = 53.75 at the offer and 50.75 by a bid on Polymarket US: over fair both ways
  assert.deepEqual([nyj.take?.cost, nyj.rest?.cost, nyj.rest?.gap, nyj.action, nyj.stake], [5375, 5075, -75, "pass", null]);
  // the gap is against the LOWEST any source gives: a second source that has Denver at 47 leaves the bid 0.25 under, and the rule passes
  const low: BookLine = { book: "circa_sports", away: 4700, home: 5300, from: "opticodds" };
  const [held] = priceRowsOf(GAME, [EVEN, low], OPTS);
  assert.deepEqual([held.fair?.mid, held.fair?.low, held.rest?.gap, held.rest?.gapMid, held.action], [4850, 4700, 25, 175, "pass"]);
  // Novig's price counts as a source while no order is placed on Novig, and not when one is
  const novig: BookLine = { book: "novig", away: 5400, home: 4600, from: "opticodds" };
  assert.equal(priceRowsOf(GAME, [EVEN, novig], OPTS)[0].fair?.sources.length, 2);
  assert.deepEqual(priceRowsOf(GAME, [EVEN, novig], { ...OPTS, tradable: ["kalshi", "polymarket_us", "novig"] })[0].fair?.sources.map((s) => s.book), ["pinnacle"]);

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

/** Polymarket US says its market steps by a quarter of a cent. */
const QUARTER: Game = { ...GAME, listings: [GAME.listings[0], { ...GAME.listings[1], tick: 25 }, GAME.listings[2]] };

test("the step of a price and the account's own fee: an entry carries the step of its venue's market, and a fee the account is charged stands in place of the published one", () => {
  const [den] = priceRowsOf(QUARTER, [EVEN], OPTS);
  assert.deepEqual([den.rest?.venue, den.rest?.tick, den.take?.venue, den.take?.tick], ["polymarket_us", 25, "kalshi", 100]);
  // a step asked for stands in place of the venue's own
  assert.equal(priceRowsOf(QUARTER, [EVEN], { ...OPTS, tick: 100 })[0].rest?.tick, 100);
  // through the API the taker's fee is 6.95% with 70% of it given back, 2.085%: 48.25 + 2.085% x 0.4825 x 0.5175 = 0.5206, up to 0.53: 48.78,
  // under Kalshi's 49.75 and 1.22 under fair, so the offer is bought there. Kelly: 1.22 / 51.22 = 2.3819%, a quarter 0.5955%: $41.68 buys 85.
  const [api] = priceRowsOf(QUARTER, [EVEN], { ...OPTS, fees: { polymarket_us: { taker: 0.02085 } } });
  assert.deepEqual([api.action, api.take?.venue, api.take?.cost, api.take?.gap, api.stake?.qty], ["buy", "polymarket_us", 4878, 122, 8500]);
  // a maker's fee of the account's own: Kalshi charging nothing to rest makes its bid 47 flat.
  // Polymarket US at 1%: 46.75 + 1% x 0.4675 x 0.5325 = 0.2489, up to 0.25: 47 too, and of two that cost the same the first read stands
  const [free] = priceRowsOf(GAME, [EVEN], { ...OPTS, fees: { kalshi: { maker: 0 }, polymarket_us: { maker: 0.01 } } });
  assert.deepEqual([free.rest?.venue, free.rest?.cost], ["kalshi", 4700]);

  const text = priceSheetText(priceSheetOf([QUARTER], new Map([[GAME.key, [EVEN]]]), { ...OPTS, fees: { polymarket_us: { taker: 0.02085 } } }));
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
/** 40 games of a season with the away club bid 47 and offered 48: in 30 the bid runs to 67 after the start, in 10 it falls to 20. The away club wins every other game. */
const SEASON: HistoryGame[] = Array.from({ length: 40 }, (_, i) => ({
  key: `KXNFLGAME-G${i}`,
  league: "NFL" as const,
  startMs: 1_760_000_000_000 + i * 86_400_000,
  winner: i % 2 === 0 ? ("away" as const) : ("home" as const),
  clubs: { away: club([[47, 47, 48, 48], i < 30 ? [66, 67, 67, 67] : [20, 45, 21, 21]]), home: club([[51, 51, 52, 52], [51, 51, 52, 52]]) },
}));

test("a game at a set stake: the club whose price stands better against the middle, by its cheapest way in, with the ladder by hand, the ladder and a stop for an engine, and the underdog alone for an account with no view", () => {
  const rows = priceRowsOf(QUARTER, [EVEN], OPTS);
  const p = gamePlanOf(QUARTER, rows, { ...OPTS, fixed: { stake: 500 * DOLLAR } });
  assert.ok(p);
  // Denver by its bid is 3.25 under the middle and the Jets by theirs 0.75 over: Denver, by the bid resting on Polymarket US
  assert.deepEqual([p.code, p.entry.venue, p.entry.price, p.resting, p.take?.cost, p.rule, p.kelly?.qty, p.chance], ["DEN", "polymarket_us", 4675, true, 4975, "rest", 22_800, 5000]);
  // $500 at 46.75 buys 1,069: $499.7575. Worth 50, each is 3.25 under: $34.74, whichever source is taken
  assert.deepEqual([p.hand.plan.qty, p.hand.plan.spent, p.check], [106_900, 106_900 * 4675, { mid: 106_900 * 325, low: 106_900 * 325, high: 106_900 * 325 }]);
  // the sales on the quarter cent: 46.75 / 0.9 = 51.94, up to 52; / 0.8 = 58.44, up to 58.5; / 0.7 = 66.79, up to 67.
  // A third of the stake is $166.5858: 320.36 at 52, 284.76 at 58.5, 248.64 at 67
  assert.deepEqual(p.hand.plan.sales.map((s) => [s.price, s.qty]), [[5200, 32_000], [5850, 28_500], [6700, 24_900]]);
  // the sales bring $499.955 and 215 ride: $215.1975 if Denver wins
  assert.equal(p.hand.plan.win, 215_197_500);
  // by hand, a club worth 50: it reaches 52 with 50 / 52, 58.5 with 50 / 58.5, 67 with 50 / 67
  assert.deepEqual(p.hand.outcomes.map((o) => [o.what, o.sales, o.chance]), [["won", 3, 0.5], ["lost", 0, 0.0385], ["lost", 1, 0.1068], ["lost", 2, 0.1084], ["back", 3, 0.2463]]);
  assert.deepEqual([p.hand.plan.stop, p.hand.worst], [null, -106_900 * 4675]);
  // on average it is worth the price check, give or take what whole contracts and steps round
  assert.ok(Math.abs(p.hand.mean - 106_900 * 325) < 1_500_000, `mean ${p.hand.mean}`);
  // the engine: the same sales, a stop at two thirds of 46.75 down to the step, 31, and the API's fee on the stop's sale:
  // 31 less 2.085% x 0.31 x 0.69 = 0.446, up to 0.45: 30.55, so stopped before any sale loses 1,069 x (46.75 - 30.55) = $173.18
  assert.deepEqual([p.engine.plan.stop, p.engine.plan.sales.length, p.engine.plan.live, p.engine.worst], [3100, 3, { theta: 0.02085 }, -106_900 * (4675 - 3055)]);
  assert.deepEqual(p.engine.outcomes.map((o) => [o.what, o.sales]), [["stopped", 0], ["stopped", 1], ["stopped", 2], ["won", 3], ["back", 3]]);
  // 52 before 31 from 50: 19 / 21
  assert.equal(p.engine.outcomes[0].chance, round4(1 - 19 / 21));
  // no view: $250 on each club is 534.76 of Denver and 492.61 of the Jets, so 492.61 pairs and 42.15 of Denver alone:
  // $250 x (1 - 46.75 / 50.75) = $19.70, which buys 42 of Denver
  assert.deepEqual([p.dog?.code, p.dog?.stake, p.dog?.hand.plan.qty, p.dog?.hand.plan.sales.map((s) => s.qty)], ["DEN", 19_704_433, 4200, [1300, 1100, 1000]]);

  // with no line the club is the dearer one, the price is not checked, and the chances are those of the price paid
  const blind = gamePlanOf(QUARTER, priceRowsOf(QUARTER, [], OPTS), { ...OPTS, fixed: { stake: 500 * DOLLAR } });
  assert.deepEqual([blind?.code, blind?.entry.price, blind?.check, blind?.rule, blind?.kelly, blind?.chance], ["NYJ", 5075, null, "no line", null, 5075]);
  // policies and fees of the caller's own: held by hand, and an engine charged the app's fee
  const own = gamePlanOf(QUARTER, rows, { ...OPTS, fixed: { stake: 500 * DOLLAR, hand: POLICY_HOLD, engineFees: {} } });
  assert.deepEqual([own?.hand.plan.sales, own?.hand.outcomes.map((o) => o.what), own?.engine.plan.live], [[], ["won", "lost"], { theta: 0.11 }]);
  // a stake that buys nothing has no plan
  assert.equal(gamePlanOf(QUARTER, rows, { ...OPTS, fixed: { stake: 100_000 } }), null);
});

test("the sheet: the rule's rows by their gap, the games at a set stake by the price against the lowest fair price, what the record shows of each shape, and what both clubs cost together", () => {
  const other: Game = { ...QUARTER, key: "nfl:KC:CIN:2026-12-13", awayCode: "KC", homeCode: "CIN", awayName: "Kansas City Chiefs", homeName: "Cincinnati Bengals" };
  const begun: Game = { ...QUARTER, key: "nfl:MIN:NE:2026-12-10", startsAt: "2026-12-11T01:15:00.000Z" };
  const lines = new Map([[GAME.key, [EVEN]]]);
  const s = priceSheetOf([other, QUARTER, begun, { ...QUARTER, key: "nba:DEN:NYK:2026-12-13", league: "nba" }], lines, { ...OPTS, fixed: { stake: 500 * DOLLAR }, positions: seasonPositions(SEASON, "NFL") });
  // the two clubs with a line by their gap, then the game with none; a game that has started and one of another league are not on it
  assert.deepEqual(s.rows.map((r) => `${r.code} ${r.action}`), ["DEN rest", "NYJ pass", "KC no line", "CIN no line"]);
  // at the offer Denver is 0.25 under and the Jets 3.75 over: one under, -1.75 on average. One source: nothing to stand apart
  assert.deepEqual(s.summary, { clubs: 4, priced: 2, underAtOffer: 1, meanOfferGap: -175, buys: 0, rests: 1, staked: 22_800 * 4675, meanSpread: null, unsure: 0 });
  assert.deepEqual(s.books, [{ book: "pinnacle", from: "opticodds", games: 1 }]);
  // the pair at the offer is 49.75 + 53.75; by two bids 46.75 + 50.75 = 97.5, both on Polymarket US
  const pair = s.pairs.find((p) => p.game === GAME.key);
  assert.deepEqual([pair?.take, pair?.rest, pair?.bids.map((b) => `${b.code} ${b.venue} ${b.price}`)], [10_350, 9750, ["DEN polymarket_us 4675", "NYJ polymarket_us 5075"]]);

  // at a set stake: a game each, the one with a price check first and the one with no line last, where the club is the dearer one
  const f = s.fixed;
  assert.ok(f);
  assert.deepEqual(f.plans.map((p) => `${p.code} ${p.rule}`), ["DEN rest", "CIN no line"]);
  assert.deepEqual([f.stake, f.cancelMin, f.hand.name, f.engine.name, f.engineFees], [500 * DOLLAR, 30, "the ladder", "the ladder with a stop", { polymarket_us: { taker: 0.02085 } }]);
  // if both fill: the two means added, the two worsts added
  assert.deepEqual([f.sum.hand.mean, f.sum.hand.worst], [f.plans[0].hand.mean + f.plans[1].hand.mean, f.plans[0].hand.worst + f.plans[1].hand.worst]);
  assert.equal(f.sum.hand.swing, Math.round(Math.hypot(f.plans[0].hand.swing, f.plans[1].hand.swing)));
  // the record: 80 clubs of 40 games bought at their bid on Polymarket US's terms. Held, the 40 losers lose it all.
  // With the ladder the away club bid 47 sells at 52.25, 58.75 and 67.25: the 30 that ran to 67 fill two, so the 15 of them
  // that lost, lost a third. The 5 that fell to 20 and lost, and the 20 home clubs that lost, lose it all: 25 in 80.
  assert.deepEqual(f.season.map((r) => [r.policy, r.account, r.cell.clubs, r.cell.lostAll, r.cell.lostPart, r.cell.sales]), [
    ["held to the end", "hand", 80, 0.5, 0, []],
    ["the ladder", "hand", 80, 0.3125, 0.1875, [0.375, 0.375, 0]],
    // the stop sells all ten that fell to 20, the five that went on to win among them: part of the stake for each, and
    // only the 20 home clubs, which never moved, lose it all
    ["the ladder with a stop", "engine", 80, 0.25, 0.3125, [0.375, 0.375, 0]],
  ]);
  assert.equal(f.seasonGames, 40);
  // with no set stake the sheet is the rule's alone
  assert.equal(priceSheetOf([QUARTER], lines, OPTS).fixed, null);

  const text = priceSheetText(s);
  assert.match(text, /THE PRICE SHEET: NFL, 2 games still to start/);
  assert.match(text, /Books read: Pinnacle \(1 game, from OpticOdds\)\./);
  assert.match(text, /At the offer 1 costs less than the lowest fair price; on average a club costs 1\.75c over the lowest fair price\./);
  assert.match(text, /The rule: to buy at the offer 0, to leave a bid resting 1, to pass 1\. With no line: 2\. If every one of its orders fills: \$106\.59 in all/);
  assert.match(text, /AT \$500 A GAME: one club of each game by the cheapest way in/);
  assert.match(text, /3\. Not filled 30 minutes before the start: cancel it and skip the game\./);
  assert.match(text, /a stop that sells what is left when the bid is 67% of the price paid or less/);
  assert.match(text, /WHAT THE RECORD SHOWS of each shape: every club of 40 NFL games/);
  assert.match(text, /the ladder {23}31% {7}19% {5}50% {5}38% 38% 0%/);
  assert.match(text, / 1\. Denver Broncos \(DEN\) against New York Jets/);
  assert.match(text, /Buy {6}1,069 at 46\.75c on Polymarket US by a bid left resting: \$499\.76\. Taken now it costs 49\.75c on Kalshi with the fee\./);
  assert.match(text, /Price {4}fair 50c by Pinnacle\. The stake is \$35 under fair at the middle, \$35 under at the lowest, \$35 under at the highest\./);
  assert.match(text, /Rule {5}REST A BID\. Kelly's stake: \$107\./);
  assert.match(text, /Sales {4}320 at 52c, 285 at 58\.5c, 249 at 67c\. All filled, the stake is back and 215 ride for nothing\./);
  assert.match(text, /By hand {2}Wins \$215 \(50 in 100\)\. Loses: -\$500 \(4\), -\$333 \(11\), -\$167 \(11\)\. Stake back and no more \(24\)\./);
  assert.match(text, /Engine {3}stop at 31c\. Wins \$215 \(\d+ in 100\)\. Stopped: -\$173 \(\d+\), -\$\d+ \(\d+\), -\$\d+ \(\d+\)\. Stake back and no more \(\d+\)\. An estimate\./);
  assert.match(text, /No view {2}in place of \$250 on each club, which is this and a pair that pays only its fees: 42 of DEN at 46\.75c on Polymarket US, \$19\.64\./);
  assert.match(text, /Price {4}no book's line was read: the price is not checked/);
  assert.match(text, /Rule {5}NO LINE, nothing to set the price against\. Kelly's stake: nothing\./);
  assert.match(text, /THE RULE'S OWN SHEET: every club, the widest gap first/);
  assert.match(text, /Offer {3}48c on Kalshi, 49\.75c with the fee: 0\.25c under the lowest fair price, 0\.25c under the middle\./);
  assert.match(text, /Do {6}REST A BID for 228 at 46\.75c on Polymarket US: \$106\.59 if it fills \(1\.5% of the bankroll\)\. That is the most it can lose\./);
  assert.match(text, /Do {6}PASS\. Nothing here is 1c under the lowest fair price\./);
  assert.match(text, /Do {6}NO LINE\./);
  assert.match(text, /At the offer no pair costs under \$1: the cheapest is DEN at NYJ, 103\.5c with the fees\./);
  assert.match(text, /DEN at NYJ {5}97\.5c the pair: 2\.5c locked\. Bids: DEN 46\.75c on Polymarket US, NYJ 50\.75c on Polymarket US\./);
  // no retail-only warning when a sharp source was read, and one when none was
  assert.doesNotMatch(text, /None of the sharp sources/);
  assert.match(priceSheetText(priceSheetOf([GAME], new Map([[GAME.key, [{ ...EVEN, book: "draftkings", from: "espn" as const }]]]), OPTS)), /Books read: DraftKings \(1 game, from ESPN's scoreboard\)\. None of the sharp sources/);
  // several sources: the middle with each source beside it, how far apart they stand, and the mark on those that disagree
  const wide: BookLine[] = [EVEN, { book: "circa_sports", away: 4700, home: 5300, from: "opticodds" }, { book: "bookmaker", away: 5300, home: 4700, from: "opticodds" }];
  const many = priceSheetOf([QUARTER], new Map([[GAME.key, wide]]), { ...OPTS, fixed: { stake: 500 * DOLLAR } });
  assert.deepEqual([many.summary.meanSpread, many.summary.unsure], [600, 2]);
  const words = priceSheetText(many);
  assert.match(words, /Fair {4}50c, the middle of 3 sources \(Pinnacle 50c, Circa Sports 47c, BookMaker 53c\); 47c to 53c by either way of taking the margin out\. They stand 6c apart: this fair price is unsure\./);
  assert.match(words, /Between the sources: 6c apart on average, and more than 2\.4c apart on 2 clubs, marked unsure\. A gap smaller than that is not a gap\./);
  assert.match(words, /Price {4}fair 50c, 47c to 53c over 3 sources\. The stake is \$35 under fair at the middle, \$3 under at the lowest, \$67 under at the highest\. The sources disagree: unsure\./);
  assert.match(words, /Rule {5}PASS, no edge\. Kelly's stake: nothing\./);
  // plain words: no long dashes, and nothing unsaid
  for (const t of [text, words]) assert.doesNotMatch(t, /[\u2013\u2014]|undefined|NaN|null/);
});

test("chances as so many in a hundred: whole numbers that add to a hundred, the ones left over to the largest remainders", () => {
  assert.deepEqual(inHundred([0.5, 0.0385, 0.1068, 0.1084, 0.2463]), [50, 4, 11, 11, 24]);
  assert.deepEqual(inHundred([1 / 3, 1 / 3, 1 / 3]), [34, 33, 33]);
  assert.deepEqual(inHundred([0.2, 0.2]), [50, 50]);
  assert.deepEqual(inHundred([0, 0]), [0, 0]);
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
