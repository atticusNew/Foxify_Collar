/**
 * The grade (playGrade.ts): a price sheet written before the games against what the games then
 * did, each figure worked by hand beside it.
 *
 * Every shape here is made up: the games, the books' lines and the minute bars. No test reaches
 * a venue. Units: hundredths of a contract, hundredths of a cent, micro-dollars. Kalshi's taker
 * fee is 7% of p(1 - p) and its maker's 1.75%, each up to a hundredth of a cent; Polymarket US
 * is given 11% to take and nothing to rest.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { buyOnBars, playGradeOf, playGradeText } from "../src/sportsVenues/playGrade";
import { clubBarsOf, type KalshiBar } from "../src/sportsVenues/playHistory";
import type { BookLine } from "../src/sportsVenues/playLines";
import { priceSheetOf, type PriceOptions, type PriceSheet } from "../src/sportsVenues/playPrice";
import type { Game, SideQuote } from "../src/sportsVenues/types";

const quote = (bidCents: number, askCents: number, qty = 5000): SideQuote => ({ bidCents, askCents, bidQty: qty, askQty: qty });
const NOW = Date.parse("2026-12-11T23:00:00.000Z");
/** two hours after the sheet is read: a bid not filled by minute 90 is cancelled */
const START = "2026-12-12T01:00:00.000Z";
const OPTS: PriceOptions = { nowMs: NOW, league: "NFL", tradable: ["kalshi", "polymarket_us"], fixed: { stake: 500_000_000 } };

/** A game Kalshi lists with the away club bid 47 and offered 48, the home club 51 and 52. With `poly`, Polymarket US lists it too, a quarter of a cent under on each bid. */
const game = (away: string, home: string, poly = false): Game => ({
  key: `nfl:${away}:${home}:2026-12-11`,
  league: "nfl",
  awayCode: away,
  homeCode: home,
  awayName: `${away} club`,
  homeName: `${home} club`,
  startsAt: START,
  startSource: "venue",
  listings: [
    { venue: "kalshi", id: `KXNFLGAME-26DEC11${away}${home}-${away}|KXNFLGAME-26DEC11${away}${home}-${home}`, away: quote(47, 48), home: quote(51, 52), feeTheta: 0.07, awayName: away, homeName: home },
    ...(poly ? [{ venue: "polymarket_us" as const, id: `aec-nfl-${away}-${home}`, away: quote(46.75, 48.25), home: quote(50.75, 52.25), feeTheta: 0.11, tick: 25, awayName: away, homeName: home }] : []),
  ],
});
const GAMES = [game("AAA", "BBB"), game("CCC", "DDD"), game("EEE", "FFF"), game("GGG", "HHH", true), game("III", "JJJ")];
/** a book with no margin that has every away club at 50 */
const line = (away: number): BookLine => ({ book: "pinnacle", away, home: 10_000 - away, from: "opticodds" });
const linesAt = (away: number): Map<string, BookLine[]> => new Map(GAMES.map((g) => [g.key, [line(away)]]));
const SHEET: PriceSheet = priceSheetOf(GAMES, linesAt(5000), OPTS);

/** One minute of a market, `m` minutes after the sheet was read, in cents. */
const bar = (m: number, bid: number, ask: number, more: { bidHigh?: number; askLow?: number; trade?: [number, number] } = {}): KalshiBar => ({
  t: NOW / 1000 + m * 60,
  bid: bid * 100,
  bidHigh: (more.bidHigh ?? bid) * 100,
  ask: ask * 100,
  askLow: (more.askLow ?? ask) * 100,
  tradeLow: (more.trade?.[0] ?? 0) * 100,
  tradeHigh: (more.trade?.[1] ?? 0) * 100,
});
const ticker = (away: string, home: string): string => `KXNFLGAME-26DEC11${away}${home}-${away}`;

test("a bid on the bars: the offer down to its price or a trade under it is a fill, a trade at its price with the offer over it is a maybe, and only the minutes after the reading and up to the cancel time count", () => {
  const c = clubBarsOf([bar(0, 46, 47, { askLow: 46 }), bar(1, 47, 48), bar(5, 47, 48, { trade: [47, 48] }), bar(9, 47, 48, { askLow: 46 }), bar(12, 47, 48, { trade: [45, 48] })], NOW / 1000);
  assert.ok(c);
  // the minute that ended as the sheet was read is not after it: the first fill for certain is minute 9, where the offer came to 46
  assert.deepEqual(buyOnBars(c, 0, 20, 4700), { how: "through", row: 9 });
  // cancelled before then, the trade at 47 in minute 5 is all there was: a maybe
  assert.deepEqual(buyOnBars(c, 0, 8, 4700), { how: "touched", row: 5 });
  assert.deepEqual(buyOnBars(c, 0, 4, 4700), { how: "none", row: null });
  // a trade under the price fills as an offer down to it does
  assert.deepEqual(buyOnBars(c, 9, 20, 4700), { how: "through", row: 12 });
  // a bid on a quarter cent, on bars in whole cents: an offer at 46 is under 46.75, and a trade at 47 is not at it
  assert.deepEqual(buyOnBars(c, 0, 20, 4675), { how: "through", row: 9 });
  assert.deepEqual(buyOnBars(c, 0, 8, 4675), { how: "none", row: null });
  // a bid at 46: the offer came down to it in minute 9, which can only be once every bid at 46 was filled
  assert.deepEqual(buyOnBars(c, 0, 20, 4600), { how: "through", row: 9 });
  // a bid at 45: touched by the trade at 45 in minute 12 alone
  assert.deepEqual(buyOnBars(c, 0, 20, 4500), { how: "touched", row: 12 });
});

test("a sheet graded: each buy as the bars judge it, the price paid against the last reading before the start, the sales and the stop on the bars, and the totals against what the sheet expected", () => {
  // every game: the away club, 2.56 under a fair 50 by its bid on Kalshi (47 + 1.75% x 0.47 x 0.53 = 0.4359, up to 0.44: 47.44),
  // where the home club is 1.44 over by its own. $500 buys 1,053: $499.5432.
  const plan = SHEET.fixed?.plans.find((p) => p.code === "AAA");
  assert.ok(plan);
  assert.deepEqual([SHEET.fixed?.plans.map((p) => `${p.code} ${p.entry.venue} ${p.entry.price}`), plan.hand.plan.qty, plan.hand.plan.spent], [["GGG polymarket_us 4675", "AAA kalshi 4700", "CCC kalshi 4700", "EEE kalshi 4700", "III kalshi 4700"], 105_300, 105_300 * 4744]);
  // the sales on Kalshi, a whole cent a step and the maker's fee out: 47.44 / 0.9 = 52.71 is netted at 54 (53.56), 59.30 at 60 (59.58), 67.77 at 69 (68.62).
  // A third of the stake is $166.5144: 310.9 at 53.56, 279.5 at 59.58, 242.7 at 68.62
  assert.deepEqual(plan.hand.plan.sales, [{ price: 5400, net: 5356, qty: 31_100 }, { price: 6000, net: 5958, qty: 27_900 }, { price: 6900, net: 6862, qty: 24_300 }]);
  // the engine's stop: two thirds of 47 is 31.33, down to 31
  assert.equal(plan.engine.plan.stop, 3100);

  const bars = new Map<string, KalshiBar[]>([
    // AAA: the offer comes to 46 in minute 10, so the bid at 47 filled. In the game the bid runs to 60: two sales. Then it is bid 30 and offered 33, under the stop, and the club loses.
    [ticker("AAA", "BBB"), [bar(1, 47, 48), bar(10, 46, 47, { askLow: 46 }), bar(119, 48, 49), bar(130, 58, 59, { bidHigh: 60 }), bar(150, 30, 33), bar(200, 1, 2)]],
    // CCC: a trade at 47 and none under: a maybe. Then the club wins, bid to 99 on the way.
    [ticker("CCC", "DDD"), [bar(1, 47, 48), bar(30, 47, 48, { trade: [47, 48] }), bar(119, 50, 51), bar(180, 99, 100, { bidHigh: 99 })]],
    // EEE: the offer comes under the bid only in minute 95, after the bid was cancelled in minute 90
    [ticker("EEE", "FFF"), [bar(1, 47, 48), bar(95, 45, 46, { askLow: 45 }), bar(180, 99, 100, { bidHigh: 99 })]],
    // GGG, bid 46.75 on Polymarket US and judged on Kalshi's bars: a trade at 46 in minute 20. The club wins.
    [ticker("GGG", "HHH"), [bar(1, 47, 48), bar(20, 46, 47, { trade: [46, 47] }), bar(119, 52, 53), bar(180, 99, 100, { bidHigh: 99 })]],
    // III: no bars were read
  ]);
  const won = new Map<string, boolean | null>([[ticker("AAA", "BBB"), false], [ticker("CCC", "DDD"), true], [ticker("EEE", "FFF"), true], [ticker("GGG", "HHH"), true]]);
  // two later readings: an hour on the books have every away club at 48, ninety minutes on at 49. One written after the start is not a closing price.
  const at = (ms: number, away: number): PriceSheet => priceSheetOf(GAMES, linesAt(away), { ...OPTS, nowMs: ms });
  const closes = [at(NOW + 90 * 60_000, 4900), at(NOW + 60 * 60_000, 4800), { ...at(NOW + 100 * 60_000, 6000), at: "2026-12-12T01:30:00.000Z" }];
  const g = playGradeOf({ sheet: SHEET, closes, bars, won });
  assert.ok(g);
  assert.deepEqual([g.sheetAt, g.league, g.stake, g.cancelMin, g.told], ["2026-12-11T23:00:00.000Z", "nfl", 500_000_000, 30, false]);
  const of = (code: string) => g.games.find((x) => x.code === code)!;
  assert.deepEqual(g.games.map((x) => `${x.code} ${x.buy.how} ${x.buy.minute} ${x.filled} ${x.buy.standIn}`), ["GGG through 20 yes true", "AAA through 10 yes false", "CCC touched 30 maybe false", "EEE none null no false", "III no bars null no false"]);

  // AAA by hand: two sales bring 311 x 53.56 + 279 x 59.58, the 463 left pay nothing
  const a = of("AAA");
  const spent = 105_300 * 4744;
  assert.deepEqual([a.price, a.cost, a.qty, a.spent, a.won], [4700, 4744, 105_300, spent, false]);
  assert.deepEqual(a.hand?.run, { end: "held", sales: 2, saleMinutes: [120, 120], stopMinute: null, stopBid: null, made: 31_100 * 5356 + 27_900 * 5958 - spent });
  // with the engine: the same two sales, then the stop sells 463 at the bid of 30 with the taker's fee: 30 less 7% x 0.3 x 0.7 = 1.47: 28.53
  assert.deepEqual(a.engine?.run, { end: "stopped", sales: 2, saleMinutes: [120, 120], stopMinute: 140, stopBid: 3000, made: 31_100 * 5356 + 27_900 * 5958 + 46_300 * 2853 - spent });
  // the close: the reading ninety minutes on, where the club is worth 49: 1,053 x (49 - 47.44). Kalshi's own price in the last minute before the start: 48.5
  assert.deepEqual(a.close, { fair: { mid: 4900, low: 4900, high: 4900, at: "2026-12-12T00:30:00.000Z" }, market: 4850, under: 105_300 * 156, underLow: 105_300 * 156 });
  // what the sheet expected of it is what the sheet wrote
  assert.deepEqual([a.chance, a.hand?.mean, a.hand?.swing, a.engine?.mean], [5000, plan.hand.mean, plan.hand.swing, plan.engine.mean]);

  // GGG: 1,069 at 46.75 on Polymarket US and no fee. It won: every sale filled and the 215 left pay a dollar each
  const p = of("GGG");
  assert.deepEqual([p.venue, p.qty, p.cost, p.hand?.run.sales, p.hand?.run.made, p.engine?.run.end, p.engine?.run.made], ["polymarket_us", 106_900, 4675, 3, 215_197_500, "held", 215_197_500]);
  // CCC, a maybe, is run as if it filled; EEE and III are not run at all
  assert.deepEqual([of("CCC").hand?.run.sales, of("CCC").hand?.run.made, of("EEE").hand, of("EEE").engine, of("III").hand], [3, plan.hand.plan.win, null, null, null]);
  // a bid that did not fill still has its price set against the close
  assert.equal(of("EEE").close.under, 105_300 * 156);

  // the totals. For certain: GGG and AAA. One winner where two clubs worth 50 are expected to give one.
  assert.deepEqual([g.sure.games, g.sure.over, g.sure.wins, g.sure.winsExpected], [2, 2, 1, 1]);
  // each sale: both filled the first two, GGG alone the third
  assert.deepEqual(g.sure.sales.map((s) => s.filled), [2, 2, 1]);
  // a sale at 54 from a fair 50 fills with 50 / 54 = 0.9259 by hand, and GGG's at 52 with 0.9615: 1.89 expected
  assert.equal(g.sure.sales[0].expected, 1.89);
  assert.deepEqual([g.sure.lostAll, g.sure.stopped], [0, 1]);
  assert.deepEqual([g.sure.hand.made, g.sure.engine.made], [a.hand!.run.made! + 215_197_500, a.engine!.run.made! + 215_197_500]);
  assert.deepEqual([g.sure.hand.expected, g.sure.hand.swing], [a.hand!.mean + p.hand!.mean, Math.round(Math.hypot(a.hand!.swing, p.hand!.swing))]);
  // GGG paid 46.75 for a club worth 49 at the close: both under, 1,053 x 1.56 + 1,069 x 2.25 in all
  assert.deepEqual([g.sure.closed, g.sure.closedUnder, g.sure.closedBy], [2, 2, 105_300 * 156 + 106_900 * 225]);
  // with the maybe: three games, two winners
  assert.deepEqual([g.loose.games, g.loose.over, g.loose.wins, g.loose.sales.map((s) => s.filled)], [3, 3, 2, [3, 3, 2]]);

  const text = playGradeText(g);
  assert.match(text, /THE GRADE of the NFL sheet read 2026-12-11T23:00:00\.000Z: 5 games at \$500 a game/);
  assert.match(text, /No fills of the account's own were given: a bid left resting is judged on Kalshi's market, minute by minute, from the reading to 30 minutes before the start\./);
  assert.match(text, /The sales and the stop of every position are judged on Kalshi's bars for the club: for a position on another venue that is a stand-in/);
  assert.match(text, /Buys: 2 filled, 1 maybe, 2 not filled\./);
  assert.match(text, /The price: of 3 bought with a closing fair price, 3 paid under it; \$57 under in all\./);
  assert.match(text, /The buys that filled for certain: 2 games, 2 of them over\./);
  assert.match(text, /Winners {8}1 of 2; the sheet's fair prices expected 1\./);
  assert.match(text, /Sales filled {3}sale 1: 2 \(expected 1\.89\), sale 2: 2 \(expected \d\.\d+\), sale 3: 1 \(expected \d\.\d+\)\./);
  assert.match(text, /Whole stake {4}lost 0 times by hand \(expected 0\.\d+\); the engine's stop sold 1 \(expected \d\.\d+\)\./);
  assert.match(text, /By hand {8}\+\$48 made; \+\$\d+ expected, give or take \$\d+: inside what chance alone gives\./);
  assert.match(text, /With the maybes counted as filled: 3 games, 3 of them over\./);
  assert.match(text, / 2\. AAA club \(AAA\) against BBB club/);
  assert.match(text, /Buy {6}1,053 at 47c on Kalshi\. FILLED: the offer came down to the bid, or a trade printed under it, 10 min after the reading\./);
  assert.match(text, /Price {4}paid 47\.44c with the fee; the closing fair price was 49c: \$16 under it on the stake\. Kalshi's own price at the start: 48\.5c\./);
  assert.match(text, /By hand {2}2 of 3 sales filled, the club lost: -\$167\. The sheet expected \+\$\d+ on average\./);
  assert.match(text, /Engine {3}2 of 3 sales filled, then the stop sold the rest at 30c: -\$35\. The sheet expected \+\$\d+ on average\./);
  assert.match(text, /Buy {6}1,069 at 46\.75c on Polymarket US\. FILLED: the offer came down to the bid, or a trade printed under it, 20 min after the reading\. Judged on Kalshi's market for the club, a stand-in\./);
  assert.match(text, /By hand {2}3 of 3 sales filled, the club won: \+\$215\./);
  assert.match(text, /MAYBE: a trade printed at the bid's price and the offer stayed over it, 30 min after the reading\./);
  assert.match(text, /NOT FILLED: the price never came down to the bid\.\n {4}Price {4}the bid costs 47\.44c with the fee;/);
  assert.match(text, /NOT GRADED: no bars of this market were read\./);
  assert.doesNotMatch(text, /[\u2013\u2014]|undefined|NaN|null/);
  // made with no time given, no bid is said to have time left
  assert.deepEqual(g.games.map((x) => x.buy.open), [false, false, false, false, false]);

  // the same bars graded 40 minutes after the reading, 50 before the bids are cancelled: a bid not filled for certain still has time.
  // One that filled for certain does not, and at the cancel time none does.
  const early = playGradeOf({ sheet: SHEET, bars, won: new Map(), now: NOW + 40 * 60_000 });
  assert.ok(early);
  assert.deepEqual(early.games.map((x) => `${x.code} ${x.buy.how} ${x.buy.open}`), ["GGG through false", "AAA through false", "CCC touched true", "EEE none true", "III no bars true"]);
  const earlyText = playGradeText(early);
  assert.match(earlyText, /Buys: 2 filled, 1 maybe, 2 not filled\. 3 of the bids not filled for certain still have time\./);
  assert.match(earlyText, /NOT FILLED so far\. The bid still has time\./);
  assert.match(earlyText, /MAYBE: a trade printed at the bid's price and the offer stayed over it, 30 min after the reading\. The bid still has time\./);
  assert.deepEqual(playGradeOf({ sheet: SHEET, bars, won: new Map(), now: NOW + 90 * 60_000 })?.games.map((x) => x.buy.open), [false, false, false, false, false]);
});

test("the account's own fills, a game not yet over, a buy at the offer, and a sheet that cannot be graded", () => {
  const bars = new Map<string, KalshiBar[]>([[ticker("AAA", "BBB"), [bar(1, 47, 48), bar(119, 48, 49), bar(130, 55, 56, { bidHigh: 55 })]]]);
  // the account says it bought 1,000 of AAA at 46 fifty minutes after the reading: 46 + 1.75% x 0.46 x 0.54 = 0.4347, up to 0.44: 46.44
  const told = playGradeOf({ sheet: SHEET, fills: [{ code: "AAA", price: 4600, qty: 100_000, at: "2026-12-11T23:50:00.000Z" }], bars, won: new Map() });
  assert.ok(told);
  const a = told.games.find((x) => x.code === "AAA")!;
  assert.deepEqual([told.told, a.buy, a.filled, a.price, a.cost, a.qty, a.spent], [true, { how: "told", minute: 50, standIn: false, open: false }, "yes", 4600, 4644, 100_000, 100_000 * 4644]);
  // its sales are those of the price paid: 46.44 / 0.9 = 51.6 is netted at 53 (52.56). One filled, 80 minutes after the fill.
  assert.deepEqual([a.hand?.plan.sales[0].price, a.hand?.run.sales, a.hand?.run.saleMinutes], [5300, 1, [80]]);
  // the market has not paid: what was made is not known, and the game is in no total
  assert.deepEqual([a.won, a.hand?.run.made, told.sure.games, told.sure.over, told.sure.hand.made], [null, null, 1, 0, 0]);
  const text = playGradeText(told);
  assert.match(text, /The buys are the account's own fills where it gave them\./);
  assert.match(text, /Buy {6}1,000 at 46c on Kalshi\. FILLED, as the account's own fills say\./);
  assert.match(text, /By hand {2}1 of 3 sales filled so far; the game is not over\./);
  assert.match(text, /The price: no closing reading was given/);
  assert.doesNotMatch(text, /[\u2013\u2014]|undefined|NaN|null/);

  // a club with no bid anywhere is bought at the offer: taken when the sheet is read, and run from there.
  // 48 + 7% x 0.48 x 0.52 = 1.75: 49.75, so the first sale is at 56 (49.75 / 0.9 = 55.28), over the 55 the bid got to
  const noBid: Game = { ...GAMES[0], listings: [{ ...GAMES[0].listings[0], away: quote(0, 48) }] };
  const taken = playGradeOf({ sheet: priceSheetOf([noBid], linesAt(5500), OPTS), bars, won: new Map([[ticker("AAA", "BBB"), true]]) });
  const t = taken?.games[0];
  assert.deepEqual([t?.code, t?.buy, t?.filled, t?.cost, t?.hand?.plan.sales[0].price, t?.hand?.run.sales, t?.hand?.run.made], ["AAA", { how: "taken", minute: 0, standIn: false, open: false }, "yes", 4975, 5600, 0, t?.qty === undefined ? null : t.qty * (10_000 - 4975)]);

  // a sheet with no part at a set stake, or of another version, is not graded
  assert.equal(playGradeOf({ sheet: priceSheetOf(GAMES, linesAt(5000), { ...OPTS, fixed: undefined }), bars, won: new Map() }), null);
  assert.equal(playGradeOf({ sheet: { ...SHEET, v: 1 }, bars, won: new Map() }), null);
});
