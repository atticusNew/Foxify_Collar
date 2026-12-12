/**
 * The hedge policy (playPolicy.ts): the plan of a position, its chances at a fair price, and
 * the plan run on a market's bars, each figure worked by hand beside it.
 *
 * Units: hundredths of a contract, hundredths of a cent, micro-dollars; a season's bars are
 * whole cents. Polymarket US is given nothing to rest and, through the API, 2.085% of p(1 - p)
 * to take; Kalshi 7% to take and 1.75% to rest, each up to a hundredth of a cent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { loadPlayHistoryBars, type ClubBars, type HistoryGame } from "../src/sportsVenues/playHistory";
import {
  POLICY_HOLD,
  POLICY_LADDER,
  POLICY_LADDER_STOP,
  outcomesOf,
  outcomesSum,
  planOf,
  policySeason,
  polyUsApiTaker,
  runPlan,
  seasonPositions,
  sheetFeesOf,
  tickOf,
  type SheetFees,
} from "../src/sportsVenues/playPolicy";

const DOLLAR = 1_000_000;
/** Polymarket US through the API, and Kalshi as published */
const POLY: SheetFees = { taker: { theta: 0.02085 }, live: { theta: 0.02085 }, maker: { theta: 0 } };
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

test("fees and the step: the account's own fee in place of the published one, the API's rebate until the year ends, and a market's own step before a whole cent", () => {
  assert.deepEqual(sheetFeesOf("polymarket_us", 0.11, undefined), { taker: { theta: 0.11 }, live: { theta: 0.11 }, maker: { theta: 0 } });
  assert.deepEqual(sheetFeesOf("polymarket_us", 0.11, undefined, { polymarket_us: { taker: 0.02085 } }), POLY);
  assert.deepEqual(sheetFeesOf("kalshi", 0.07, 0.07, { kalshi: { maker: 0 } }).maker, { theta: 0 });
  // 6.95% with 70% of it given back is 2.085%, and 6.95% once the rebate has ended
  assert.equal(polyUsApiTaker(Date.parse("2026-12-13T18:00:00Z")), 0.02085);
  assert.equal(polyUsApiTaker(Date.parse("2027-01-01T00:00:00Z")), 0.0695);
  assert.deepEqual([tickOf({ tick: 25 }), tickOf({}), tickOf({ tick: 25 }, 100)], [25, 100, 100]);
});

test("the plan of a price: whole contracts for the stake, each rung at the first step that leaves cost / (1 - rung) and sized to bring a third of the stake back, the stop at two thirds of the price", () => {
  // $500 at 42.25 with nothing to rest: 1,183 contracts, $499.8175
  const p = planOf(4225, 4225, POLY, POLICY_LADDER_STOP, 500 * DOLLAR, 25)!;
  assert.deepEqual([p.qty, p.spent], [118_300, 118_300 * 4225]);
  // 42.25 / 0.9 = 46.94, up to 47; / 0.8 = 52.81, up to 53; / 0.7 = 60.36, up to 60.5
  // a third of $499.8175 is $166.6058: 354.48 contracts at 47, 314.35 at 53, 275.38 at 60.5, each to the nearest whole one
  assert.deepEqual(p.sales, [{ price: 4700, net: 4700, qty: 35_400 }, { price: 5300, net: 5300, qty: 31_400 }, { price: 6050, net: 6050, qty: 27_500 }]);
  assert.equal(p.whole, true);
  // two thirds of 42.25 is 28.17, down to the step: 28
  assert.equal(p.stop, 2800);
  // the sales bring $499.175 and 240 contracts ride: $239.3575 if it wins
  assert.equal(p.win, 35_400 * 4700 + 31_400 * 5300 + 27_500 * 6050 + 24_000 * 10_000 - 118_300 * 4225);
  assert.equal(p.win, 239_357_500);
  // on a whole cent the same rungs sit at 47, 53 and 61
  assert.deepEqual(planOf(4225, 4225, POLY, POLICY_LADDER, 500 * DOLLAR, 100)!.sales.map((s) => s.price), [4700, 5300, 6100]);
  // Kalshi charges an order left resting: bought at 42 for 42 + 1.75% x 0.42 x 0.58 = 0.4263, up to 0.43: 42.43.
  // The first rung needs 47.14 after the fee: 47 leaves 47 - 0.44 = 46.56, 48 leaves 48 - 0.44 = 47.56.
  const k = planOf(4200, 4243, KALSHI, POLICY_LADDER, 500 * DOLLAR)!;
  assert.deepEqual([k.sales[0].price, k.sales[0].net, k.stop], [4800, 4756, null]);
  // a rung over 97 cents is left off, and the others still bring back a third each: at 80, 88.89 and 100 and 114 leave one rung
  const dear = planOf(8000, 8000, POLY, POLICY_LADDER_STOP, 500 * DOLLAR, 25)!;
  assert.deepEqual([dear.sales.map((s) => s.price), dear.whole, dear.sales[0].qty], [[8900], false, 18_700]);
  // held: no sale, no stop, and the win is the whole position's
  const held = planOf(4225, 4225, POLY, POLICY_HOLD, 500 * DOLLAR, 25)!;
  assert.deepEqual([held.sales, held.stop, held.whole, held.win], [[], null, false, 118_300 * (10_000 - 4225)]);
  // a stop is not set within 3 cents of the price: at 7 it would be 4.5
  assert.equal(planOf(700, 700, POLY, POLICY_LADDER_STOP, 500 * DOLLAR, 25)!.stop, null);
  // on a coarse step rungs can land on one price: they are one order. At 2 cents 2.22, 2.5 and 2.86 are all 3,
  // and a third of $300 is 3,333 contracts at 3 cents, three times
  const low = planOf(200, 200, POLY, POLICY_LADDER, 300 * DOLLAR, 100)!;
  assert.deepEqual(low.sales.map((s) => [s.price, s.qty]), [[300, 999_900]]);
  assert.equal(low.whole, true);
  // a stake that buys no whole contract has no plan
  assert.equal(planOf(4225, 4225, POLY, POLICY_LADDER, 400_000, 25), null);
});

test("the chances of a plan at a fair price: held, a loser fills the sales it got to; with a stop each sale races it", () => {
  const hand = planOf(4225, 4225, POLY, POLICY_LADDER, 500 * DOLLAR, 25)!;
  // a club worth 43 reaches 47 with chance 43 / 47 = 0.9149, 53 with 0.8113, 60.5 with 0.7107
  const o = outcomesOf(hand, 4300);
  assert.deepEqual(
    o.map((x) => [x.what, x.sales, x.chance, x.made]),
    [
      ["won", 3, 0.43, 239_357_500],
      // never got to 47: everything
      ["lost", 0, 0.0851, -499_817_500],
      // one sale of $166.38, two of $332.80
      ["lost", 1, 0.1036, 166_380_000 - 499_817_500],
      ["lost", 2, 0.1006, 332_800_000 - 499_817_500],
      // all three and then lost: 64 cents short of even
      ["back", 3, 0.2807, -642_500],
    ],
  );
  assert.ok(Math.abs(o.reduce((a, x) => a + x.chance, 0) - 1) < 1e-3);
  // on average it is worth what the price check says: 1,183 x (43 - 42.25) = $8.87, give or take what the steps round
  const sum = outcomesSum(o);
  assert.ok(Math.abs(sum.mean - 118_300 * 75) < 1_000_000, `mean ${sum.mean}`);
  assert.equal(sum.worst, -499_817_500);

  // with the stop at 28, sold at 28 less 2.085% x 0.28 x 0.72 = 0.4203, up to 0.43: 27.57
  const ted = planOf(4225, 4225, POLY, POLICY_LADDER_STOP, 500 * DOLLAR, 25)!;
  const t = outcomesOf(ted, 4300);
  assert.deepEqual(
    t.map((x) => [x.what, x.sales, x.chance, x.made]),
    [
      // 47 before 28 from 43: 15 / 19 = 0.7895
      ["stopped", 0, 0.2105, 118_300 * 2757 - 499_817_500],
      // 53 before 28 from 47: 19 / 25 = 0.76, so 0.7895 x 0.24
      ["stopped", 1, 0.1895, 166_380_000 + 82_900 * 2757 - 499_817_500],
      // 60.5 before 28 from 53: 25 / 32.5 = 0.7692, so 0.6 x 0.2308
      ["stopped", 2, 0.1385, 332_800_000 + 51_500 * 2757 - 499_817_500],
      // the stake is back and the stop comes down: from 60.5 it wins 60.5 in 100
      ["won", 3, 0.2792, 239_357_500],
      ["back", 3, 0.1823, -642_500],
    ],
  );
  // the worst is the stop before any sale: $173.66, and a stop changes the average only by its fees
  assert.equal(outcomesSum(t).worst, -173_664_400);
  assert.ok(outcomesSum(t).mean < sum.mean && sum.mean - outcomesSum(t).mean < 4 * DOLLAR);
  // a price already over the first sale fills it for certain, and one under the stop is stopped for certain
  assert.deepEqual(outcomesOf(hand, 5000).filter((x) => x.sales === 0), []);
  assert.deepEqual(outcomesOf(ted, 2500).map((x) => [x.what, x.chance]), [["stopped", 1]]);
  // with a rung left off the stop stays to the end
  const dear = planOf(8000, 8000, POLY, POLICY_LADDER_STOP, 500 * DOLLAR, 25)!;
  assert.deepEqual(outcomesOf(dear, 8000).map((x) => [x.what, x.sales]), [["stopped", 0], ["won", 1], ["stopped", 1]]);
});

test("the plan on a market's bars: a sale when the bid got there or a trade printed over it, the stop at the bid a minute ends on and only on a real book, none once the stake is back", () => {
  const ted = planOf(4225, 4225, POLY, POLICY_LADDER_STOP, 500 * DOLLAR, 25)!;
  const start: [number, number, number, number] = [42, 42, 43, 43];
  // the bid's high gets to 47 in the first minute; in the third a trade prints at 54, over 53
  const two = club([start, [46, 47, 47, 47], [50, 50, 51, 51], [52, 52, 53, 54]]);
  assert.deepEqual(runPlan(two, 0, ted, false), { end: "held", sales: 2, saleMinutes: [1, 3], stopMinute: null, stopBid: null, made: 332_800_000 - 499_817_500 });
  assert.equal(runPlan(two, 0, ted, true).made, 332_800_000 + 51_500 * 10_000 - 499_817_500);
  assert.equal(runPlan(two, 0, ted, null).made, null);
  // a trade at the level and no bid there is not a fill for certain
  assert.equal(runPlan(club([start, [46, 46, 47, 47]]), 0, ted, false).sales, 0);
  // the minute ends bid 27, under the stop: sold at 27 less 2.085% x 0.27 x 0.73 = 0.4110, up to 0.42: 26.58
  const stopped = runPlan(club([start, [40, 42, 41, 41], [27, 40, 28, 28]]), 0, ted, true);
  assert.deepEqual([stopped.end, stopped.stopMinute, stopped.stopBid, stopped.made], ["stopped", 2, 2700, 118_300 * 2658 - 499_817_500]);
  // a book 20 wide is no price to sell at, and a minute that holds a sale and the stop is the stop
  assert.equal(runPlan(club([start, [20, 42, 40, 0]]), 0, ted, false).end, "held");
  assert.deepEqual([runPlan(club([start, [28, 47, 29, 47]]), 0, ted, true).end, runPlan(club([start, [28, 47, 29, 47]]), 0, ted, true).sales], ["stopped", 0]);
  // all three sales, and then the bid falls to 10: the stop is down, and what is lost is the 64 cents
  const back = runPlan(club([start, [61, 61, 62, 62], [10, 61, 11, 11]]), 0, ted, false);
  assert.deepEqual([back.end, back.sales, back.saleMinutes, back.made], ["held", 3, [1, 1, 1], -642_500]);
  // by hand there is no stop to reach
  const hand = planOf(4225, 4225, POLY, POLICY_LADDER, 500 * DOLLAR, 25)!;
  assert.deepEqual([runPlan(club([start, [10, 42, 11, 11]]), 0, hand, false).end, runPlan(club([start, [10, 42, 11, 11]]), 0, hand, false).made], ["held", -499_817_500]);
  // watched from before the bars begin: every row counts
  assert.equal(runPlan(club([[46, 47, 47, 47]]), -1, hand, false).sales, 1);
});

/** 40 games with the away club bid 42 and offered 43 at the start: 20 run to 61 and win, 10 get to 48 and lose, 10 fall to 20 and lose. The home club sits at 57 and wins the other 20. */
const SEASON: HistoryGame[] = Array.from({ length: 40 }, (_, i) => ({
  key: `KXNFLGAME-G${i}`,
  league: "NFL" as const,
  startMs: 1_760_000_000_000 + i * 86_400_000,
  winner: i < 20 ? ("away" as const) : ("home" as const),
  clubs: {
    away: club([[42, 42, 43, 43], i < 20 ? [61, 61, 62, 62] : i < 30 ? [47, 48, 48, 48] : [20, 42, 21, 21]]),
    home: club([[57, 57, 58, 58], [57, 57, 58, 58]]),
  },
}));

test("a season of a policy: each club at its own price, how many sales filled, and the shares that lost it all, lost part and lost nothing", () => {
  const positions = seasonPositions(SEASON, "NFL");
  assert.equal(positions.length, 80);
  const maker = { ...POLY, taker: POLY.maker };
  // bought at the bid of 42: the sales rest at 46.75, 52.5 and 60
  const ladder = policySeason(positions, null, 0, "bid", maker, POLICY_LADDER, 25)!;
  assert.deepEqual([ladder.clubs, ladder.games], [80, 40]);
  // the away club fills one sale in 30 games and all three in 20; the home club none
  assert.deepEqual(ladder.sales, [0.375, 0.25, 0.25]);
  // lost it all: 10 away clubs and the 20 home clubs that lost; lost part: the 10 that got to 48; the 40 winners are ahead
  assert.deepEqual([ladder.stopped, ladder.lostAll, ladder.lostPart, ladder.ahead], [0, 0.375, 0.125, 0.5]);
  assert.equal(ladder.worst, -1);
  // held: the 40 losers lose it all
  const held = policySeason(positions, null, 0, "bid", maker, POLICY_HOLD, 25)!;
  assert.deepEqual([held.sales, held.lostAll, held.lostPart, held.ahead], [[], 0.5, 0, 0.5]);
  // with the stop at 28 the ten that fell to 20 are sold there: part of the stake, not all of it
  const stop = policySeason(positions, null, 0, "bid", maker, POLICY_LADDER_STOP, 25)!;
  assert.deepEqual([stop.stopped, stop.lostAll, stop.lostPart], [0.125, 0.25, 0.25]);
  // near a price: the away clubs alone are within 3 cents of 43, and 10 games are too few to say anything of
  assert.equal(policySeason(positions, 43, 3, "offer", POLY, POLICY_LADDER, 25)!.clubs, 40);
  assert.equal(policySeason(positions.slice(0, 20), null, 0, "bid", maker, POLICY_LADDER, 25), null);
});

test("the season shipped with the code: the ladder leaves fewer full losses than holding, a stop fewer still, and no policy's average is told from another's", () => {
  const bars = loadPlayHistoryBars();
  assert.ok(bars, "the season's bars ship with the code");
  const positions = seasonPositions(bars.games, "NFL");
  const maker = { ...POLY, taker: POLY.maker };
  const held = policySeason(positions, null, 0, "bid", maker, POLICY_HOLD, 25)!;
  const ladder = policySeason(positions, null, 0, "bid", maker, POLICY_LADDER, 25)!;
  const stop = policySeason(positions, null, 0, "bid", maker, POLICY_LADDER_STOP, 25)!;
  assert.ok(held.games >= 100);
  assert.ok(ladder.lostAll < held.lostAll && stop.lostAll < ladder.lostAll, `${held.lostAll} ${ladder.lostAll} ${stop.lostAll}`);
  for (const s of [ladder, stop]) assert.ok(Math.abs(s.mean - held.mean) < 2 * Math.hypot(s.meanSe, held.meanSe), `${s.mean} against ${held.mean}`);
  // a nearer sale fills at least as often as a further one
  assert.ok(ladder.sales[0] >= ladder.sales[1] && ladder.sales[1] >= ladder.sales[2]);
});
