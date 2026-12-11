/**
 * The hedge of a position (playHedge.ts), each figure worked by hand beside it.
 *
 * Units: hundredths of a contract, hundredths of a cent, micro-dollars. Kalshi's taker fee is
 * 7% of p(1 - p) and its maker's 1.75%, each up to a hundredth of a cent; Polymarket US is given
 * 2% here to keep the sums short, and nothing for an order left resting.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { HEDGE_MAKER, hedgeOf, hedgeRequestFrom, hedgeRoutes, hedgeSale, hedgeView, keepNet, restingPrice, type HedgeBook, type HedgePosition, type HedgeReach } from "../src/sportsVenues/playHedge";
import { HEDGE_REACH_NEAR_CENTS, hedgeHistory, hedgeHistoryOf } from "../src/sportsVenues/playHedgeHistory";
import { renderHedgeHtml } from "../src/sportsVenues/playHedgeHtml";
import { loadPlayHistoryTables, reachLevel, reachOf } from "../src/sportsVenues/playHistory";

const KALSHI = { theta: 0.07 };
const POLY = { theta: 0.02 };
const book = (venue: "kalshi" | "polymarket_us", own: [number, number, number, number] | null, opp: [number, number, number, number] | null, ageMs = 300): HedgeBook => ({
  venue,
  taker: venue === "kalshi" ? KALSHI : POLY,
  maker: HEDGE_MAKER[venue] ?? { theta: 0 },
  // the position's club is the away one throughout
  quote: { away: own ? { bid: own[0], bidQty: own[1], ask: own[2], askQty: own[3] } : null, home: opp ? { bid: opp[0], bidQty: opp[1], ask: opp[2], askQty: opp[3] } : null },
  ageMs,
});
// 100 contracts bought at 32¢ on Kalshi: its fee to buy is 7% x 0.32 x 0.68 = 1.5232¢, up to 1.53¢, so each cost 33.53¢ and the stake is $33.53
const NE: HedgePosition = { venue: "kalshi", side: "away", qty: 10_000, cost: 3353 };

test("the sheet worked by hand: half the win kept needs 2c / (1 + c), and an order rests at the first price whose maker's fee leaves that", () => {
  // bought at 32 and at 67.5 with no fee, as the sheet had them: 64 / 1.32 = 48.48, and 135 / 1.675 = 80.60
  assert.equal(Math.round(keepNet(3200, 0.5)), 4848);
  assert.equal(Math.round(keepNet(6750, 0.5)), 8060);
  // a quarter and three quarters of the win from 32: 32 / (1 - 0.25 x 0.68) = 38.55, and 32 / (1 - 0.75 x 0.68) = 65.31
  assert.deepEqual([Math.round(keepNet(3200, 0.25)), Math.round(keepNet(3200, 0.75))], [3855, 6531]);
  // Polymarket US charges the maker nothing: the net is the price, up to the cent
  assert.equal(restingPrice({ theta: 0 }, 4848.48), 4900);
  // Kalshi's maker pays 1.75% x 0.49 x 0.51 = 0.4373¢ at 49, up to 0.44¢: 48.56 is enough for 48.48, and not for 48.60
  assert.equal(restingPrice({ theta: 0.0175 }, 4848.48), 4900);
  assert.equal(restingPrice({ theta: 0.0175 }, 4860), 5000);
  // nothing under $1 fetches 99.9¢ after a fee
  assert.equal(restingPrice({ theta: 0.0175 }, 9990), null);
});

test("the routes are ranked by what a contract fetches, and the stake comes back by the least sold over them", () => {
  // Kalshi: the club 48 bid, the other club offered at 52. Polymarket US: the other club offered at 51, 30 contracts of it
  const books = [book("kalshi", [4800, 50_000, 4900, 50_000], [5100, 50_000, 5200, 50_000]), book("polymarket_us", [4700, 20_000, 4900, 20_000], [5000, 3_000, 5100, 3_000])];
  const routes = hedgeRoutes(NE, books);
  // buying the other club at 51 on Polymarket US: its fee is 2% x 0.51 x 0.49 = 0.4998¢, up to 0.50¢, so $1 - 51 - 0.50 = 48.50¢
  // selling at 48 on Kalshi: 7% x 0.48 x 0.52 = 1.7472¢, up to 1.75¢, so 46.25¢; buying the other club there at 52 comes to the same 46.25¢,
  // and of two the same the sale on the venue held is first. Polymarket US's own bid is no route for a position held on Kalshi
  assert.deepEqual(routes.map((r) => [r.how, r.venue, r.price, r.net, r.size]), [["buy_other", "polymarket_us", 5100, 4850, 3_000], ["sell", "kalshi", 4800, 4625, 50_000], ["buy_other", "kalshi", 5200, 4625, 50_000]]);

  const plan = hedgeOf({ position: NE, books, fair: 4900 });
  assert.deepEqual([plan.stake, plan.fullWin, plan.now], [33_530_000, 100_000_000, { bid: 4800, ask: 4900 }]);
  const s = plan.stakeBack!;
  // all 30 at 48.50 are $14.55; the $18.98 left at 46.25 needs 41.04 contracts, so 42: $19.425. $33.975 in all for 72 sold
  assert.deepEqual(s.legs.map((l) => [l.how, l.venue, l.qty, l.net]), [["buy_other", "polymarket_us", 3_000, 4850], ["sell", "kalshi", 4_200, 4625]]);
  assert.deepEqual([s.sold, s.cash, s.covers, s.short], [7_200, 33_975_000, true, false]);
  // if the club loses: $0.445 over the stake. If it wins: the 28 left pay $28 on top. The whole win was $66.47, so 42.8% of it is kept
  assert.deepEqual([s.ifLoses, s.ifWins, s.kept], [445_000, 28_445_000, 0.428]);
  // against a fair price of 49: 30 x 0.50¢ and 42 x 2.75¢ given up, $1.305
  assert.equal(s.underFair, 1_305_000);
  // one contract fewer on the last leg would not have covered it: the least
  assert.ok(s.cash - 100 * 4625 < plan.stake);

  // taking now is under fair, so the same sale is offered resting: Kalshi's maker pays 0.44¢ at 49 (48.56, under 49) and at 50 (49.56)
  // $33.53 / 49.56¢ = 67.66, so 68 contracts; 32 ride and the sale brings $33.7008: $32.1708 if it wins, 48.4% of the win
  assert.deepEqual([plan.rest?.price, plan.rest?.net, plan.rest?.sell, plan.rest?.ifWins, plan.rest?.keep, plan.rest?.atOrOverFair, plan.rest?.thereNow], [5000, 4956, 6_800, 32_170_800, 0.484, true, false]);
  // everything sold now: 30 at 48.50 and 70 at 46.25 are $46.925, $13.395 over the stake whoever wins
  assert.deepEqual([plan.out?.sold, plan.out?.ifLoses, plan.out?.ifWins, plan.out?.kept], [10_000, 13_395_000, 13_395_000, 0.202]);
  // held: worth 100 x (49 - 33.53)¢ = $15.47 on average, and the stake is lost 51% of the time
  assert.deepEqual(plan.hold, { worth: 15_470_000, loses: 0.51 });
  assert.match(plan.words.join(" "), /That is the least that does it\. 28 contracts ride at no cost/);
  assert.match(plan.words.join(" "), /under the fair price of 49¢ and gives up \$1\.31 against it/);
  assert.match(plan.words.join(" "), /A sharp rests it instead: 68 contracts offered at 50¢ on Kalshi fetch 49\.56¢/);
  // the other club bought is money put up, not money back: 30 x (51 + 0.50)¢ = $15.45, and it is on another venue
  assert.match(plan.words.join(" "), /Buying the other club puts up \$15\.45 more now and pays when the game is settled, on two venues that must settle it the same way; a sale returns the money now and fetches 46\.25¢ a contract\./);
  assert.doesNotMatch(plan.words.join(" "), /end level/);
  // football can end level
  assert.match(hedgeOf({ position: NE, books, fair: 4900, canTie: true }).words.join(" "), /Should the game end level, a contract of each club is not sure to pay \$1 between them: read the venue's rule for a tie first\./);
});

test("a sale at or over the fair price is one a sharp takes; under water no sale brings the loss to nothing", () => {
  const books = [book("kalshi", [4800, 50_000, 4900, 50_000], [5100, 50_000, 5200, 50_000])];
  // his own fair price is 46: the bid fetches 46.25 after the fee, over it
  const over = hedgeOf({ position: NE, books, fair: 4600 });
  // $33.53 / 46.25¢ = 72.5, so 73 contracts: $33.7625, $0.2325 over; 27 ride
  assert.deepEqual([over.stakeBack?.sold, over.stakeBack?.ifLoses, over.stakeBack?.ifWins, over.stakeBack?.underFair, over.rest], [7_300, 232_500, 27_232_500, -182_500, null]);
  assert.match(over.words.join(" "), /at or over the fair price of 46¢: it is paid for, not paid\. A sharp takes it\./);

  // the price has gone against him: 28 bid, 29 offered. The bid fetches 28 - 1.42 (7% x 0.28 x 0.72 = 1.4112, up) = 26.58¢
  const under = hedgeOf({ position: NE, books: [book("kalshi", [2800, 50_000, 2900, 50_000], [7100, 50_000, 7200, 50_000])], fair: 2850 });
  assert.equal(under.routes[0].net, 2658);
  // all 100 sold bring $26.58: $6.95 down whoever wins, and the stake is not covered
  assert.deepEqual([under.stakeBack?.covers, under.stakeBack?.sold, under.out?.ifLoses, under.out?.ifWins, under.out?.kept], [false, 10_000, -6_950_000, -6_950_000, 0]);
  // against a fair price of 28.5 the way out gives up 100 x 1.92¢
  assert.equal(under.out?.underFair, 1_920_000);
  assert.deepEqual(under.hold, { worth: -5_030_000, loses: 0.715 });
  const words = under.words.join(" ");
  assert.match(words, /fetches 26\.58¢ a contract and each cost 33\.53¢: no sale brings the loss to nothing\. Only the size of the position limits it\./);
  assert.match(words, /Selling all of it now leaves −\$6\.95 whoever wins/);
  assert.match(words, /that is cutting a position, not hedging it/);
  // an order can still rest where the whole stake would come back: 34¢ fetches 34 - 0.40 (1.75% x 0.34 x 0.66 = 0.3927, up) = 33.60¢,
  // and $33.53 / 33.60¢ = 99.8, so all 100. From a fair price of 28.5 a price without jumps gets to 34 with chance 28.5 / 34
  assert.deepEqual([under.rest?.price, under.rest?.net, under.rest?.sell, under.rest?.keep, under.rest?.fairChance], [3400, 3360, 10_000, 0.001, 0.838]);
  assert.match(words, /An order resting at 34¢ on Kalshi for 100 contracts would bring the whole stake back, if the price comes back to it: a fair price without jumps gets there 84% of the time\./);
});

test("the ladder: each rung brings the stake back and keeps its share, with the season's reach beside what a fair price would do", () => {
  const books = [book("kalshi", [3900, 50_000, 4000, 50_000], [6000, 50_000, 6100, 50_000])];
  const asked: Array<[number, number]> = [];
  const reach = (priceCents: number, levelCents: number): HedgeReach | null => {
    asked.push([priceCents, levelCents]);
    return levelCents >= 60 ? null : { games: 120, through: 0.55, touched: 0.03, thenLost: 0.4, minutes: 42, price: 44.6, level: levelCents };
  };
  const plan = hedgeOf({ position: NE, books, fair: 3950, reach });
  // a quarter of the win kept: 33.53 / (1 - 0.25 x 0.6647) = 40.21¢ net. At 40 the maker's fee is 0.42¢ (39.58); at 41, 0.4233 up to 0.43¢ (40.57): 41.
  //   $33.53 / 40.57¢ = 82.65, so 83 contracts; 17 ride: $17 + $33.6731 - $33.53 = $17.1431
  // half: 33.53 / 0.66765 = 50.22¢ net: 51 fetches 50.56. $33.53 / 50.56¢ = 66.32, so 67; 33 ride: $33 + $33.8752 - $33.53 = $33.3452
  // three quarters: 33.53 / 0.501475 = 66.86¢ net: 67 fetches 66.61, 68 fetches 67.61 (1.75% x 0.68 x 0.32 = 0.3808, up to 0.39). 50 contracts; 50 ride: $50 + $33.805 - $33.53
  assert.deepEqual(plan.ladder.map((r) => [r.keep, r.price, r.net, r.sell, r.ifWins, r.thereNow]), [[0.25, 4100, 4057, 8_300, 17_143_100, false], [0.5, 5100, 5056, 6_700, 33_345_200, false], [0.75, 6800, 6761, 5_000, 50_275_000, false]]);
  // the fair price is 39.5: a price without jumps reaches 41 with chance 39.5 / 41, 51 with 39.5 / 51 and 68 with 39.5 / 68
  assert.deepEqual(plan.ladder.map((r) => r.fairChance), [0.963, 0.775, 0.581]);
  // the season is asked from the offer to each rung; where it has too few games it says nothing
  assert.deepEqual(asked, [[40, 41], [40, 51], [40, 68]]);
  // taking the 39 bid fetches 37.33, under the fair price of 39.5: the least price not under it is the 40¢ offer itself (39.58 after the maker's fee),
  // $33.53 / 39.58¢ = 84.7, so 85 contracts, and 15 ride: $15 and the $0.113 over, of a whole win of $66.47, is 23%. An order there is the best offer now: it waits for a buyer, not for the price, and the season is not asked
  assert.deepEqual([plan.rest?.price, plan.rest?.net, plan.rest?.sell, plan.rest?.atOffer, plan.rest?.fairChance, plan.rest?.reach], [4000, 3958, 8_500, true, null, null]);
  assert.match(plan.words.join(" "), /A sharp rests it instead: 85 contracts offered at 40¢ on Kalshi fetch 39\.58¢ after the maker's fee, at or over fair, and leave 23% of the win\. It would be the best offer now, filled when a buyer takes it\./);
  assert.deepEqual(plan.ladder.map((r) => r.reach?.through ?? null), [0.55, 0.55, null]);
  // the first rung's net of 40.57 is over the fair price of 39.5
  assert.deepEqual(plan.ladder.map((r) => r.atOrOverFair), [true, true, true]);
  assert.match(plan.words.join(" "), /Orders to rest on Kalshi, each bringing the stake back when filled: 41¢ keeps 25% of the win \(83 contracts; reached in 55% of 120 games like it, and 40% of those then lost\); 51¢ keeps 50% of the win/);
  assert.match(plan.words.join(" "), /68¢ keeps 75% of the win \(50 contracts; a fair price without jumps gets there 58% of the time\)/);
  assert.match(plan.words.join(" "), /Kalshi cancels resting orders when a market it paused reopens: put them back\./);

  // a rung the bid has already passed is a sale to take, not one to wait for
  const up = hedgeOf({ position: NE, books: [book("kalshi", [5500, 50_000, 5600, 50_000], [4400, 50_000, 4500, 50_000])], fair: 5550 });
  assert.deepEqual(up.ladder.map((r) => r.thereNow), [true, true, false]);

  // an order that is to rest is put over the bid, however little it needs to fetch. 500 bought at 12¢, now 21 bid and 22 offered, and his own
  // fair price is 20: the bid fetches 19.83 (7% x 0.21 x 0.79 = 1.1613, up to 1.17), under it. 21 would fetch 20.70 resting, but an order at
  // the bid is a sale taken, at the taker's fee. So 22, the offer: 1.75% x 0.22 x 0.78 = 0.3003, up to 0.31, 21.69. $60 / 21.69¢ = 276.6: 277
  const cheap = hedgeOf({ position: { venue: "kalshi", side: "away", qty: 50_000, cost: 1200 }, books: [book("kalshi", [2100, 500_000, 2200, 500_000], [7800, 500_000, 7900, 500_000])], fair: 2000 });
  assert.deepEqual([cheap.routes[0].net, cheap.rest?.price, cheap.rest?.net, cheap.rest?.sell, cheap.rest?.thereNow, cheap.rest?.atOffer], [1983, 2200, 2169, 27_700, false, true]);
  // a quarter kept is 16¢, long passed, and under his fair price: it is on the ladder and not in the words
  assert.deepEqual(cheap.ladder.map((r) => [r.price, r.thereNow, r.atOffer]), [[1600, true, false], [2200, false, true], [3600, false, false]]);
  assert.match(cheap.words.join(" "), /Orders to rest on Kalshi, each bringing the stake back when filled: 22¢ keeps 50% of the win \(277 contracts; it would be the best offer now, filled when a buyer takes it\); 36¢ keeps 75% of the win/);
  // a position bought at 97: no price that can be rested keeps three quarters of a 3¢ win
  const dear = hedgeOf({ position: { ...NE, cost: 9700 }, books: [], fair: null });
  assert.deepEqual(dear.ladder.map((r) => r.price), [9800, 9900, null]);
});

test("what the books cannot give is said: too little at the best price, a reading gone old, a venue not read, no fair price", () => {
  // only 20 contracts bid at 48: $9.25 of the $33.53
  const thin = hedgeOf({ position: NE, books: [book("kalshi", [4800, 2_000, 4900, 2_000], null, 9_000)], fair: null });
  assert.deepEqual([thin.stakeBack?.sold, thin.stakeBack?.cash, thin.stakeBack?.covers, thin.stakeBack?.short, thin.stakeBack?.underFair, thin.hold], [2_000, 9_250_000, false, true, null, null]);
  const words = thin.words.join(" ");
  assert.match(words, /the books hold too little at their best prices to bring the whole stake back/);
  assert.match(words, /Kalshi was last read 9 seconds ago: its price may have gone\./);
  assert.match(words, /There is no fair price to set these against/);
  // the venue held is not being read: the other venue's offer of the other club is still a route, and the plan says what is missing
  const away = hedgeOf({ position: NE, books: [book("polymarket_us", [4700, 20_000, 4900, 20_000], [5000, 20_000, 5100, 20_000])], fair: 4900 });
  assert.deepEqual([away.now, away.routes.map((r) => r.how), away.stakeBack?.covers], [null, ["buy_other"], true]);
  assert.match(away.words.join(" "), /Kalshi is not being read now/);
  const none = hedgeOf({ position: NE, books: [], fair: 4900 });
  assert.deepEqual([none.stakeBack, none.out, none.routes], [null, null, []]);
  assert.match(none.words.join(" "), /nothing can be taken now/);
  // a sale never sells more than is held, and each leg is whole contracts
  const sale = hedgeSale(NE, [{ how: "sell", venue: "kalshi", price: 3400, net: 3355, size: 1_000_000, ageMs: 0 }], NE.qty * NE.cost);
  assert.deepEqual([sale.sold, sale.covers, sale.ifLoses], [10_000, true, 20_000]);
});

test("a request names the position in cents and contracts, and is refused in words when it does not read", () => {
  const ask = (q: string) => hedgeRequestFrom(new URLSearchParams(q), ["kalshi", "polymarket_us"], { away: "NE", home: "BUF" });
  assert.deepEqual(ask("key=nfl:NE:BUF:2026-12-10&venue=kalshi&side=ne&contracts=100&cost=33.53&fair=49&keep=50,80"), { key: "nfl:NE:BUF:2026-12-10", position: { venue: "kalshi", side: "away", qty: 10_000, cost: 3353 }, fair: 4900, keeps: [0.5, 0.8] });
  assert.deepEqual(ask("key=g&venue=polymarket_us&side=home&contracts=2.5&cost=67.5"), { key: "g", position: { venue: "polymarket_us", side: "home", qty: 250, cost: 6750 }, fair: null, keeps: null });
  const refused = (q: string): string => (ask(q) as { error: string }).error;
  assert.match(refused("venue=kalshi&side=NE&contracts=1&cost=30"), /key must name the game/);
  assert.match(refused("key=g&venue=novig&side=NE&contracts=1&cost=30"), /venue must be one an order can be placed on: kalshi or polymarket_us\./);
  assert.match(refused("key=g&venue=kalshi&side=KC&contracts=1&cost=30"), /side must be away, home, NE or BUF\./);
  assert.match(refused("key=g&venue=kalshi&side=NE&contracts=0&cost=30"), /contracts must be a number above 0/);
  assert.match(refused("key=g&venue=kalshi&side=NE&contracts=1&cost=100"), /cost must be what one contract cost in cents/);
  assert.match(refused("key=g&venue=kalshi&side=NE&contracts=1&cost=30&fair=0"), /fair must be your own fair price/);
  assert.match(refused("key=g&venue=kalshi&side=NE&contracts=1&cost=30&keep=50,100"), /keep must be shares of the win/);
});

test("the plan for a reader, and its page: cents, contracts and dollars, with the form kept as it was typed and nothing typed left unescaped", () => {
  const books = [book("kalshi", [4800, 50_000, 4900, 50_000], [5100, 50_000, 5200, 50_000]), book("polymarket_us", [4700, 20_000, 4900, 20_000], [5000, 3_000, 5100, 3_000])];
  const plan = hedgeOf({ position: NE, books, fair: 4900 });
  const view = hedgeView(plan) as { stakeUsd: number; fairCents: number; stakeBackNow: { legs: Array<Record<string, unknown>>; ifLosesUsd: number; ifWinsUsd: number; givenUpAgainstFairUsd: number }; restInstead: { restAtCents: number; contracts: number }; ladder: Array<{ restAtCents: number }> };
  assert.deepEqual([view.stakeUsd, view.fairCents, view.stakeBackNow.ifLosesUsd, view.stakeBackNow.ifWinsUsd, view.stakeBackNow.givenUpAgainstFairUsd], [33.53, 49, 0.45, 28.45, 1.31]);
  assert.deepEqual(view.stakeBackNow.legs[0], { how: "buy_other", venue: "polymarket_us", priceCents: 51, netCents: 48.5, contracts: 30 });
  assert.deepEqual([view.restInstead.restAtCents, view.restInstead.contracts, view.ladder.map((r) => r.restAtCents)], [50, 68, [41, 51, 68]]);
  const html = renderHedgeHtml({ key: "the-key", back: "../play?k=the-key", games: [{ key: "nfl:NE:BUF:2026-12-10", away: "NE", home: "BUF" }], tradable: ["kalshi", "polymarket_us"], asked: { key: "nfl:NE:BUF:2026-12-10", venue: "kalshi", side: "NE", contracts: "100", cost: "33.53", fair: "", keep: '"><script>' }, error: null, plan, game: { key: "nfl:NE:BUF:2026-12-10", away: "NE", home: "BUF", begun: true }, history: "2,100 games of this season" });
  assert.match(html, /<h2>100 of NE on Kalshi at 33\.53¢<\/h2>/);
  assert.match(html, /The least that brings the stake back/);
  assert.match(html, /buy the other club 30 at 51¢ on Polymarket US/);
  assert.match(html, /2,100 games of this season/);
  assert.doesNotMatch(html, /"><script>/);
  // nothing asked yet: the form alone
  const blank = renderHedgeHtml({ key: "k", back: "../play?k=k", games: [], tradable: ["kalshi", "polymarket_us"], asked: {}, error: null, plan: null, game: null, history: null });
  assert.match(blank, /no game is being read/);
  assert.doesNotMatch(blank, /What a sharp would do/);
});

test("the season as the hedge asks it: the league's own cell where it holds enough games, every league's otherwise, and nothing for a level the tables do not hold", () => {
  const tables = loadPlayHistoryTables();
  assert.ok(tables, "the tables ship with the code");
  const h = hedgeHistoryOf(tables)!;
  assert.match(h.note, /games of Kalshi's one-minute bars, \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d/);
  // an NBA game under way, the club offered at 44: half the win kept from 44 is 62, a level the tables hold for that price
  assert.equal(reachLevel("keep50", 44), 62);
  const own = reachOf(tables, { league: "NBA", entry: "play", priceCents: 44, levelCents: 62 })!;
  // the share that went on to win is the cell's own: those that got there and did not then lose, and those that won without getting there
  const cell = tables.reach.NBA.play.keep50.find((c) => c.bucket === 40)!;
  const won = Math.round((cell.through * (1 - (cell.thenLost ?? 0)) + (1 - cell.through) * (cell.restWon ?? 0)) * 10_000) / 10_000;
  assert.deepEqual(h.reach({ league: "nba", begun: true, priceCents: 44, levelCents: 62 }), { games: own.games, through: own.through, touched: own.touched, thenLost: own.thenLost, minutes: own.minutes, price: own.price, level: own.level, of: "NBA", won });
  // before the start it is the entry before the start that answers
  const pre = reachOf(tables, { league: "NBA", entry: "pre", priceCents: 44, levelCents: 62 })!;
  assert.equal(h.reach({ league: "NBA", begun: false, priceCents: 44, levelCents: 62 })?.games, pre.games);
  assert.notEqual(pre.games, own.games);
  // a league the season does not hold is answered from every league's games, and is not named
  const all = reachOf(tables, { league: "ALL", entry: "play", priceCents: 44, levelCents: 62 })!;
  const any = h.reach({ league: "wnba", begun: true, priceCents: 44, levelCents: 62 })!;
  assert.deepEqual([any.games, any.through, any.of], [all.games, all.through, undefined]);
  // the levels the tables hold from 44 are 49, 52 (44 / 0.86 = 51.2, up), 54, 62, 64 and 76: 58 is 4 from the nearest, which is over the limit
  assert.deepEqual((["plus5", "keep25", "plus10", "keep50", "plus20", "keep75"] as const).map((r) => reachLevel(r, 44)), [49, 52, 54, 62, 64, 76]);
  assert.equal(HEDGE_REACH_NEAR_CENTS, 3);
  assert.equal(h.reach({ league: "NBA", begun: true, priceCents: 44, levelCents: 58 }), null);
  assert.notEqual(h.reach({ league: "NBA", begun: true, priceCents: 44, levelCents: 57 }), null);
  // a level at or under the price, or over 99, is no question
  assert.deepEqual([h.reach({ league: "NBA", begun: true, priceCents: 44, levelCents: 44 }), h.reach({ league: "NBA", begun: true, priceCents: 97, levelCents: 100 })], [null, null]);
  assert.equal(hedgeHistoryOf(null), null);
  assert.ok(hedgeHistory());

  // in a plan: the rung's reach is the season's, named by its league
  const NBA: HedgePosition = { venue: "kalshi", side: "away", qty: 10_000, cost: 4400 };
  const plan = hedgeOf({ position: NBA, books: [book("kalshi", [4300, 50_000, 4400, 50_000], [5600, 50_000, 5700, 50_000])], fair: 4350, reach: (priceCents, levelCents) => h.reach({ league: "nba", begun: true, priceCents, levelCents }) });
  // half the win kept from 44 needs 61.11 net: 62 fetches 61.58 after the maker's 0.42 (1.75% x 0.62 x 0.38 = 0.4123, up)
  assert.deepEqual([plan.ladder[1].price, plan.ladder[1].net, plan.ladder[1].reach?.games, plan.ladder[1].reach?.of], [6200, 6158, own.games, "NBA"]);
  // with the order resting the stake is lost when the level is not reached; held to the end, when the club loses
  assert.deepEqual(plan.ladder[1].stakeLost, { resting: Math.round((1 - own.through) * 1000) / 1000, held: Math.round((1 - won) * 1000) / 1000 });
  assert.ok(plan.ladder[1].stakeLost!.resting < plan.ladder[1].stakeLost!.held);
  assert.match(plan.words.join(" "), new RegExp(`62¢ keeps 50% of the win \\(72 contracts; reached in ${Math.round(own.through * 100)}% of ${own.games} NBA games like it, so the stake was lost in ${Math.round((1 - own.through) * 100)}% with it resting against ${Math.round((1 - won) * 100)}% held to the end`));
});
