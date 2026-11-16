/**
 * WHAT COMES AFTER THE FIRST LOCK: the rules a holder could set in advance (a loss limit, stake
 * back or the limit, stake back on the way down, a stake and a half, everything), how the
 * stake-back chance ends, the tickets that can never have it, the choices in play named by
 * what comes back, and the section of each page that says it.
 *
 * Every expected figure was worked out by hand from the trades and bids of the game below.
 * Money is micro-dollars, quantities hundredths of a contract, prices hundredths of a cent.
 *
 * Run: npx tsx --test tests/sportsLockNext.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SportsCollector } from "../src/sportsVenues/collector";
import { DKEX_FEE, dkexRecordOf } from "../src/sportsVenues/dkexRecord";
import { EXCHANGE_OPTIONS } from "../src/sportsVenues/draftkingsHtml";
import { backNet, backSold, limitNet, lockTerms, stakeBackNet, stakeBackSold } from "../src/sportsVenues/lockMath";
import { lockAtPrice, lockPast, planOf } from "../src/sportsVenues/lockNow";
import { BROKER_OPTIONS, brokerBase, nextFigures, pairToTell, type BrokerBase } from "../src/sportsVenues/prospectHtml";
import { lockQuoteHtml } from "../src/sportsVenues/replayHtml";
import { NEXT_OPTIONS, OPTION_IDS, REPLAY_VERSION, SLIP_PERCENT, backStories, limitStories, lockTallyOf, openTallyOf, parseCapsule, replayGame, slipIndex, sumReplays, type LockTally } from "../src/sportsVenues/tapeReplay";
import type { Side } from "../src/sportsVenues/types";

const FEE = { theta: 0, flat: 2 };
const S = Date.parse("2026-11-12T00:00:00Z");
const MIN = 60_000;
const EVENT = "NBA-00009-261111-M";
const KEY = "reader-key-0123456789";
const DK_KEY = "draftkings-key-0123456789";
const INTERNAL = "internal-key-0123456789";
const SYMBOLS: Record<Side, string> = { away: `NX.F.OPT.${EVENT}.O.1.1.20270731`, home: `NX.F.OPT.${EVENT}.O.1.2.20270731` };
let nextId = 0;
const trade = (side: "a" | "h", atMs: number, qty: string, price: string, buy: 0 | 1) => JSON.stringify(["t", side, atMs, qty, price, buy, String(1_794_000_000_000_000_000n + BigInt((nextId += 1)))]);
const book = (side: "a" | "h", atMs: number, bidCents: number, qty = 1000) => JSON.stringify(["b", side, atMs, bidCents, qty]);

/**
 * One game, the home side winning. With the 2¢ fee a bid of b¢ leaves b - 2.
 *
 * Away (loses). Bids in play: 60¢ at 5 min, 68¢ at 15, 62¢ at 16, 70¢ at 30, 40¢ at 33, 25¢ at
 * 60, 10¢ at 90.
 *   A1  100 at 50¢ before the start: $52.00. Stake back from 80% or less needs 65¢ after the fee.
 *   A2  20 at 52¢ before the start: $10.80. Needs 67.5¢ after the fee.
 *   A3  50 at 70¢, 31 minutes in: $36.00. Needs 90¢ after the fee: never there.
 * Home (wins). Bids in play: 38¢ at 5 min, 30¢ at 10, 36¢ at 11, 22¢ at 20, 28¢ at 30, 74¢ at
 * 60, 88¢ at 90.
 *   H1  100 at 40¢ before the start: $42.00. Needs 52.5¢ after the fee.
 *   H2  30 at 30¢ before the start: $9.60. Needs 40¢ after the fee.
 *   H3  10 at 90¢, 95 minutes in: $9.20. Needs $1.15 a contract: it can never take its stake back.
 */
const lines = (league = "nba", event = EVENT) => [
  JSON.stringify({ k: "g", v: 1, event, league, key: `${league}:WAS:IND:2026-11-11`, awayName: "Washington Wizards", homeName: "Indiana Pacers", startMs: S, symbols: SYMBOLS }),
  trade("a", S - 120 * MIN, "100", "0.50", 1),
  trade("a", S - 100 * MIN, "20", "0.52", 1),
  trade("a", S + 31 * MIN, "50", "0.70", 1),
  trade("h", S - 120 * MIN, "100", "0.40", 1),
  trade("h", S - 90 * MIN, "30", "0.30", 1),
  trade("h", S + 95 * MIN, "10", "0.90", 1),
  book("a", S + 5 * MIN, 60),
  book("a", S + 15 * MIN, 68),
  book("a", S + 16 * MIN, 62),
  book("a", S + 30 * MIN, 70),
  book("a", S + 33 * MIN, 40),
  book("a", S + 60 * MIN, 25),
  book("a", S + 90 * MIN, 10),
  book("h", S + 5 * MIN, 38),
  book("h", S + 10 * MIN, 30),
  book("h", S + 11 * MIN, 36),
  book("h", S + 20 * MIN, 22),
  book("h", S + 30 * MIN, 28),
  book("h", S + 60 * MIN, 74),
  book("h", S + 90 * MIN, 88),
  JSON.stringify({ k: "r", atMs: S + 300 * MIN, winner: "home", why: "test" }),
];
const GAME_LINES = lines();

const of = (t: LockTally) => ({ eligible: t.eligible, n: t.n, sold: t.sold, cash: t.cash, lost: t.lost, lostStake: t.lostStake, lostCash: t.lostCash, won: t.won, wonGaveUp: t.wonGaveUp, minutes: t.minutesSum });

test("the arithmetic of the next choices: the fewest contracts that return a share of the stake, the bid that does it from a share of the position, and the bid a limit closes at", () => {
  // 20 contracts at 40¢ with 2¢ to open: $8.40
  const pos = { qty: 2000, price: 4000 };
  // the whole stake is stake back
  assert.equal(backSold(pos, 5900, FEE, 100), stakeBackSold(pos, 5900, FEE));
  assert.equal(backNet(pos, FEE, 100, 80), stakeBackNet(pos, FEE, 80));
  // half of it, $4.20, at 59¢ after the fee: 7.12 contracts ($4.2008; 7.11 leaves $4.1949)
  assert.equal(backSold(pos, 5900, FEE, 50), 712);
  assert.equal(lockTerms(pos, 712, 6100, FEE)!.cash, 4_200_800);
  // a stake and a half, $12.60, takes 21.36 contracts of the 20 there: not possible; twice the stake at 90¢ after the fee is 18.67
  assert.equal(backSold(pos, 5900, FEE, 150), null);
  assert.equal(backSold(pos, 9000, FEE, 200), 1867);
  assert.equal(backSold(pos, 0, FEE, 50), null);
  // the lowest bid after the fee at which 80% or less (16 contracts) returns it: $12.60 / 16, $8.40 / 16, $4.20 / 16
  assert.deepEqual([backNet(pos, FEE, 150, 80), backNet(pos, FEE, 100, 80), backNet(pos, FEE, 50, 80)], [7875, 5250, 2625]);
  assert.equal(backNet({ qty: 1, price: 4000 }, FEE, 150, 80), null);
  // the limit: the whole position is worth half of $8.40 at 21¢ after the fee, a third at 13.86¢
  assert.deepEqual([limitNet(pos, FEE, 50), limitNet(pos, FEE, 33)], [2100, 1386]);
  // a stake charged up to the cent: 94.34 at 51¢ is $50.0002, charged $50.01; half of that over 94.34 contracts is 26.505¢, kept down
  assert.equal(limitNet({ qty: 9434, price: 5100 }, FEE, 50), 2650);
  assert.equal(limitNet({ qty: 0, price: 5100 }, FEE, 50), 0);
});

test("stake back on the way down: taken at the first bid 5% under the best seen, or at the next bid that returns the stake when that one is too low", () => {
  assert.equal(SLIP_PERCENT, 5);
  const nets = (net: number[]) => ({ find: (from: number, min: number) => net.findIndex((v, i) => i >= from && v >= min) });
  // 66¢, then 60¢ (more than 5% under, and under the 65¢ needed), then 68¢: taken at the 68¢
  assert.equal(slipIndex([6600, 6000, 6800], 0, 6500, nets([6600, 6000, 6800])), 2);
  // 66¢ up to 70¢, 67¢ (4.3% under: held), 66.5¢ (exactly 5% under, still enough): taken there
  assert.equal(slipIndex([6600, 7000, 6700, 6650], 0, 6500, nets([6600, 7000, 6700, 6650])), 3);
  // it only rises: never taken, the holder rode
  assert.equal(slipIndex([6600, 7000, 9000], 0, 6500, nets([6600, 7000, 9000])), -1);
  // it turns and never comes back
  assert.equal(slipIndex([6600, 3000, 2000], 0, 6500, nets([6600, 3000, 2000])), -1);
  // counted from the first chance, not from the start of the list
  assert.equal(slipIndex([9000, 6600, 6500, 6200, 6600], 1, 6500, nets([9000, 6600, 6500, 6200, 6600])), 4);
});

test("the replay under rules set in advance: a limit sells everything at the first bid at or under it, stake back or the limit takes whichever comes first, and the chance is timed", () => {
  const r = replayGame(parseCapsule(GAME_LINES)!, FEE);
  assert.equal(r.v, REPLAY_VERSION);
  assert.deepEqual([r.winner, r.bookPoints, r.outside], ["home", 14, 0]);
  // six tickets: four before the start, two in play, all $500 or less; the 90¢ one is the one that can never take its stake back
  assert.deepEqual([r.open.pre.small.n, r.open.live.small.n, r.open.pre.small.lost, r.open.live.small.lost, r.open.pre.small.noBack, r.open.live.small.noBack], [4, 2, 2, 1, 0, 1]);
  for (const id of NEXT_OPTIONS) assert.deepEqual([r.locks[id].pre.small.eligible, r.locks[id].live.small.eligible], [4, 2], id);

  // stake back, the first time it is there:
  //   A1 at the 68¢ bid 15 min in: $52.00 / 66¢ is 78.79 contracts, $52.0014. Closed again a minute later (62¢); enough again at 30 min, gone from the 40¢ at 33: 18 minutes on
  //   A2 at the 70¢ bid 30 min in: $10.80 / 68¢ is 15.89, $10.8052. Gone three minutes later, for good
  //   H1 at the 74¢ bid 60 min in: $42.00 / 72¢ is 58.34, $42.0048; 41.66 kept, so $16.3352 less than riding. Still there at the last bid, 30 minutes on, and the side won
  //   H2 at the same bid: $9.60 / 72¢ is 13.34, $9.6048; 16.66 kept, $3.7352 less
  const back = r.locks.live_back80.pre.small;
  assert.deepEqual(of(back), { eligible: 4, n: 4, sold: 7879 + 1589 + 5834 + 1334, cash: 52_001_400 + 10_805_200 + 42_004_800 + 9_604_800, lost: 2, lostStake: 62_800_000, lostCash: 62_806_600, won: 2, wonGaveUp: 16_335_200 + 3_735_200, minutes: 15 + 30 + 60 + 60 });
  assert.deepEqual({ held: back.heldMinutesSum, held10: back.held10, under2: back.heldUnder2, under5: back.heldUnder5, gone5: back.gone5, gone20: back.gone20 }, { held: 1 + 3 + 30 + 30, held10: 2, under2: 1, under5: 2, gone5: 1, gone20: 2 });
  assert.equal(r.locks.live_back80.live.small.n, 0);

  // the limit at half of what was paid, the whole position at the first bid at or under it:
  //   A1 (26¢ after the fee) and A2 (27¢) at the 25¢ bid 60 min in: 100 and 20 contracts at 23¢, $23.00 and $4.60
  //   H1 (21¢) at the 22¢ bid 20 min in: 100 at 20¢, $20.00, and the side won: $80.00 less than the $100.00
  //   H2 (16¢): no bid that low. A3 (36¢) at the same 25¢ bid: 50 at 23¢, $11.50
  assert.deepEqual(of(r.locks.live_limit50.pre.small), { eligible: 4, n: 3, sold: 22_000, cash: 47_600_000, lost: 2, lostStake: 62_800_000, lostCash: 27_600_000, won: 1, wonGaveUp: 80_000_000, minutes: 60 + 60 + 20 });
  assert.deepEqual(of(r.locks.live_limit50.live.small), { eligible: 2, n: 1, sold: 5000, cash: 11_500_000, lost: 1, lostStake: 36_000_000, lostCash: 11_500_000, won: 0, wonGaveUp: 0, minutes: 60 });
  // at a third: A1 (17.16¢) and A2 (17.82¢) at the 10¢ bid 90 min in, 8¢ a contract; A3 (23.76¢) at the 25¢ bid; the home tickets never
  assert.deepEqual([r.locks.live_limit33.pre.small.n, r.locks.live_limit33.pre.small.cash, r.locks.live_limit33.live.small.cash], [2, 8_000_000 + 1_600_000, 11_500_000]);

  // stake back or the limit at half, whichever comes first: A1, A2 and H2 take the stake back; H1 fell to its limit forty minutes
  // before its stake could come back, and A3 never could
  assert.deepEqual(of(r.locks.live_back_or_limit.pre.small), { eligible: 4, n: 4, sold: 7879 + 1589 + 10_000 + 1334, cash: 52_001_400 + 10_805_200 + 20_000_000 + 9_604_800, lost: 2, lostStake: 62_800_000, lostCash: 62_806_600, won: 2, wonGaveUp: 80_000_000 + 3_735_200, minutes: 15 + 30 + 20 + 60 });
  assert.deepEqual([r.locks.live_back_or_limit.live.small.n, r.locks.live_back_or_limit.live.small.cash], [1, 11_500_000]);
  // with both, no retail ticket of this game finishes at $0: three lost, and the rule reached all three
  assert.equal(openTallyOf(r, "all", "small").lost - lockTallyOf(r, "live_back_or_limit", "all", "small").lost, 0);

  // stake back on the way down: A1's 68¢ turns to 62¢ (too low), so it is taken at the 70¢: 76.48 contracts at 68¢, $52.0064.
  // A2's 70¢ turns to 40¢ and never comes back; the home side only rises
  assert.deepEqual(of(r.locks.live_back_slip.pre.small), { eligible: 4, n: 1, sold: 7648, cash: 52_006_400, lost: 1, lostStake: 52_000_000, lostCash: 52_006_400, won: 0, wonGaveUp: 0, minutes: 30 });
  // a stake and a half from 80% or less: H1 needs 78.75¢ after the fee, there at the 88¢ bid (73.26 contracts at 86¢, $63.0036, 26.74 kept);
  // H2 needs 60¢, there at the 74¢ bid (exactly 20 at 72¢, $14.40, 10 kept). The away tickets would need more than 95¢
  assert.deepEqual(of(r.locks.live_plus50.pre.small), { eligible: 4, n: 2, sold: 7326 + 2000, cash: 63_003_600 + 14_400_000, lost: 0, lostStake: 0, lostCash: 0, won: 2, wonGaveUp: 10_256_400 + 5_600_000, minutes: 90 + 60 });
  // everything, the moment stake back first comes: 100 at 66¢, 20 at 68¢, 100 and 30 at 72¢
  assert.deepEqual(of(r.locks.live_all.pre.small), { eligible: 4, n: 4, sold: 25_000, cash: 66_000_000 + 13_600_000 + 72_000_000 + 21_600_000, lost: 2, lostStake: 62_800_000, lostCash: 79_600_000, won: 2, wonGaveUp: 28_000_000 + 8_400_000, minutes: 165 });
  // two of the four that could take the stake back could do it from 60% or less: the home ones, at the 74¢ bid
  assert.equal(lockTallyOf(r, "live_back60").n, 2);

  // the tickets told. Stake back: A1 and H1. The limit: only a ticket whose stake had not come back first, so A3 and not A1,
  // and H1 for the one that then won; A2 and H2 cost less than $20
  assert.deepEqual(r.stories, [
    { side: "away", team: "Washington Wizards", qty: 10_000, price: 5000, openedMs: S - 120 * MIN, atMs: S + 15 * MIN, bid: 6800, bidQty: 100_000, fromBook: true, won: false },
    { side: "home", team: "Indiana Pacers", qty: 10_000, price: 4000, openedMs: S - 120 * MIN, atMs: S + 60 * MIN, bid: 7400, bidQty: 100_000, fromBook: true, won: true },
    { side: "away", team: "Washington Wizards", qty: 5000, price: 7000, openedMs: S + 31 * MIN, atMs: S + 60 * MIN, bid: 2500, bidQty: 100_000, fromBook: true, won: false, kind: "limit" },
    { side: "home", team: "Indiana Pacers", qty: 10_000, price: 4000, openedMs: S - 120 * MIN, atMs: S + 20 * MIN, bid: 2200, bidQty: 100_000, fromBook: true, won: true, kind: "limit" },
  ]);
  const report = sumReplays([r]);
  assert.deepEqual([backStories(report.stories).map((s) => [s.team, s.won]), limitStories(report.stories).map((s) => [s.team, s.won])], [[["Washington Wizards", false], ["Indiana Pacers", true]], [["Washington Wizards", false], ["Indiana Pacers", true]]]);
  assert.deepEqual(pairToTell(limitStories(report.stories)).map((s) => s.bid), [2500, 2200]);
  assert.deepEqual(pairToTell([]), []);

  // what the pages read off it
  const f = nextFigures(report.all);
  assert.deepEqual({ tickets: f.retail.n, zeroHold: f.zeroHold, zeroBack: f.zeroBack, zeroBoth: f.zeroBoth, noBack: f.retail.noBack, limitCents: f.limitCentsOnDollar }, { tickets: 6, zeroHold: 3, zeroBack: 1, zeroBoth: 0, noBack: 1, limitCents: 40 });
  assert.equal(nextFigures(sumReplays([]).all).limitCentsOnDollar, null);
  // every rule is in the sum under its own name
  for (const id of OPTION_IDS) assert.ok(report.all.locks[id], id);
});

test("set in advance on one position: the price stake back is taken at, the price the limit closes it at, and the choices in play by what comes back", () => {
  // A1: 100 at 50¢, $52.00. 80% or less returns it from 65¢ after the fee, a 67¢ bid: 80 contracts, $52.00, 20 kept.
  // Half of $52.00 over 100 contracts is 26¢ after the fee, a 28¢ bid. A third ($17.16) is 17¢ after the fee, a 19¢ bid;
  // two thirds ($34.84) is 34¢ after the fee, a 36¢ bid. The limit set with stake back is the one at half.
  assert.deepEqual(planOf({ qty: 10_000, price: 5000 }, FEE), {
    back: { atCents: 67, floorCents: 5200, capCents: 7200, kept: 20 },
    limit: { percent: 50, atCents: 28, floorCents: 2600 },
    limits: [{ percent: 33, atCents: 19, floorCents: 1700 }, { percent: 50, atCents: 28, floorCents: 2600 }, { percent: 67, atCents: 36, floorCents: 3400 }],
  });
  // H3: bought at 90¢ ($9.20), the stake can never come back from 80% or less; its limit is 46¢ after the fee, a 48¢ bid.
  // A third ($3.036) is 30¢ after the fee, a 32¢ bid; two thirds ($6.164) is 61¢ after the fee, a 63¢ bid
  assert.deepEqual(planOf({ qty: 1000, price: 9000 }, FEE), {
    back: null,
    limit: { percent: 50, atCents: 48, floorCents: 460 },
    limits: [{ percent: 33, atCents: 32, floorCents: 300 }, { percent: 50, atCents: 48, floorCents: 460 }, { percent: 67, atCents: 63, floorCents: 610 }],
  });
  // bought at 6¢: half of 8¢ is 4¢ after the fee, a 6¢ bid; at 5¢ paid it is 3.5¢, a 5¢ bid, the lowest there is
  assert.deepEqual([planOf({ qty: 1000, price: 600 }, FEE).limit?.atCents, planOf({ qty: 1000, price: 500 }, FEE).limit?.atCents], [6, 5]);
  // the quote carries it before the start too, and with no price paid there is nothing to set
  assert.deepEqual(lockAtPrice({ contracts: "100", paid: "50", price: "50" }, FEE).plan, planOf({ qty: 10_000, price: 5000 }, FEE));
  assert.equal(lockAtPrice({ contracts: "100", paid: "", price: "50" }, FEE).plan, undefined);

  // the same ticket at moments of its game
  const game = parseCapsule(GAME_LINES)!;
  const at = (minutes: number) => lockPast(game, { side: "away", atMs: S + minutes * MIN, contracts: "100", paid: "50" }, FEE)!;
  // at the 68¢ bid: the stake, half of it (39.4 contracts at 66¢ is $26.004), everything; more than the stake is not there
  assert.deepEqual(at(15).options.map((o) => [o.id, o.sold, o.floorCents, o.capCents]), [["back", 78.79, 5200, 7321], ["half", 39.4, 2600, 8660], ["all", 100, 6600, 6600]]);
  assert.equal(at(15).options[2].name, "Take it all: sells the whole position");
  // behind, at the 40¢ bid: the stake cannot come back; half of it takes 68.43 contracts at 38¢; or what is left
  assert.deepEqual(at(33).options.map((o) => [o.id, o.sold, o.floorCents, o.capCents]), [["half", 68.43, 2600, 5757], ["all", 100, 3800, 3800]]);
  assert.equal(at(33).options[1].name, "Take what is left: sells the whole position");
  // further behind, at the 25¢ bid: half would take more than the position, a quarter takes 56.53 contracts at 23¢
  assert.deepEqual(at(60).options.map((o) => [o.id, o.sold, o.floorCents, o.capCents]), [["quarter", 56.53, 1300, 5647], ["all", 100, 2300, 2300]]);
  // the home ticket well ahead at the 88¢ bid: a stake and a half is the choice over stake back (twice would take 97.68 of 100)
  const ahead = lockPast(game, { side: "home", atMs: S + 90 * MIN, contracts: "100", paid: "40" }, FEE)!;
  assert.deepEqual(ahead.options.map((o) => [o.id, o.sold, o.floorCents, o.capCents, o.backPercent]), [["back", 48.84, 4200, 9316, 100], ["half", 24.42, 2100, 9658, 50], ["plus50", 73.26, 6300, 8974, 150], ["all", 100, 8600, 8600, 204]]);
});

interface Out {
  status: number;
  body: string;
}

test("the pages: the section on what comes after the button reads the replay's own figures, tells a ticket the limit closed, and holds back how any of it is done", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-next-"));
  const seedDir = join(dir, "seed");
  mkdirSync(seedDir);
  writeFileSync(join(seedDir, `${EVENT}.tape.jsonl`), `${GAME_LINES.join("\n")}\n`);
  // the same game as DKeX's record would carry it
  const report = sumReplays([replayGame(parseCapsule(lines("nfl", "NFL-E9"))!, DKEX_FEE)]);
  const rec = { ...dkexRecordOf([], { builtAt: "2026-11-14T00:00:00.000Z", firstDay: "2026-11-12", lastDay: "2026-11-12", days: 1, exchange: { prints: 20, contracts: 400, comboContracts: 5, winnerPrints: 6, winnerContracts: 310 }, listed: 1 }), report: { ...report, games: [], noResult: [] } };
  const recordPath = join(dir, "record.json");
  writeFileSync(recordPath, JSON.stringify(rec));
  const collector = new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir }, audienceKeys: { prospect: KEY, internal: INTERNAL, draftkings: DK_KEY }, hostKeys: ["host-key"], dkexRecordPath: recordPath });
  await collector.load();
  const get = (path: string): Out => {
    const out: Out = { status: 0, body: "" };
    const res = { writeHead: (status: number) => ((out.status = status), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    assert.equal(collector.audience({} as IncomingMessage, res, new URL(path, "http://localhost")), true, path);
    assert.equal(out.status, 200, path);
    return out;
  };
  const section = (html: string): string => /<section data-stop id="s-next">[\s\S]*?<\/section>/.exec(html)![0];

  // the broker's page
  const html = get(`/prospect?k=${KEY}`).body;
  const next = section(html);
  assert.match(next, /<h2><span class="n">5<\/span>What comes after the button<\/h2>/);
  // one of the three retail tickets that finished at $0 could never take its stake back
  assert.match(next, /The button reaches a ticket that could take its stake back\. 33% of the retail tickets that finished at \$0 never could\./);
  // the limit: four of six fell to half, three of those lost, and get $39.10 of the $98.80 they paid
  assert.match(next, /<span class="hl">67% of retail tickets fell that far during the game<\/span>, and 75% of those finished at \$0\./);
  assert.match(next, /With the limit, those 3 tickets finish with \$39 in all and not with \$0: 40¢ back on each dollar paid\./);
  assert.match(next, /<span class="hl">Retail tickets that finish at \$0: 50% as it is today, 17% with stake back, 0% with stake back and the loss limit together\.<\/span>/);
  assert.match(next, /1 of the 4 \(25%\) went on to win, and with the limit they collect \$80 less\./);
  // the two tickets told
  assert.match(next, /<h3>A ticket that fell, and lost<\/h3>/);
  assert.match(next, /someone buys 50 contracts of Washington Wizards to win at 70¢\. That is <b>\$36\.00<\/b> with the exchange fee\./);
  assert.match(next, /1 h 0 min into the game the price is 25¢\. The ticket is worth half of what was paid or less\. A loss limit closes it there: <b>\$11\.50<\/b> back in cash\./);
  assert.match(next, /<b>Washington Wizards lost\.<\/b> Held to the end as it was: <b class="bad">\$0\.00<\/b>\. With the limit: <b class="ok">\$11\.50<\/b>\./);
  assert.match(next, /<h3>A ticket that fell, and then won<\/h3>/);
  assert.match(next, /<b>Indiana Pacers came back and won\.<\/b> Held to the end as it was: \$100\.00\. With the limit: <b>\$20\.00<\/b>\. The limit cost \$80\.00 of the win\./);
  // set in advance: the chance came 41 minutes in on average, closed within two minutes on one of four, gone for good within twenty on two
  assert.match(next, /came 41 minutes after the scheduled start on average\. <span class="hl">25% of the time it closed again within two minutes, and for 50% of tickets it had gone for good twenty minutes after it came\.<\/span>/);
  // the choices: one ticket of six can never take its stake back; two of the four that could, could with more riding; two of six a stake and a half
  assert.match(next, /17% of retail tickets were bought at a price from which the whole stake can never come back/);
  assert.match(next, /50% of the tickets that could take their stake back could also have done it with two fifths or more of the position left riding/);
  assert.match(next, /33% of retail tickets could have taken back the stake and half as much again/);
  assert.match(next, /None of them is in any platform yet/);
  // the story's link opens that ticket at that moment, with what could be set on it
  const link = /href="(\/prospect\?k=[^"]*)#lock">See this ticket at that moment/.exec(next)![1].replace(/&amp;/g, "&");
  const card = get(link).body;
  assert.match(card, /Price then <b>25¢<\/b>/);
  assert.match(card, /<b>Set once, in advance\.<\/b> The customer does not have to be watching\. <b>Stake back:<\/b> taken for the customer the moment the price reaches 92¢\. \$36\.00 back in cash, \$10\.00 still to win\. <b>Loss limit:<\/b> if the price falls to 38¢, the ticket is closed for \$18\.00 and does not ride to \$0\.00\. A falling price can jump past it, and the ticket then closes for less\./);
  assert.deepEqual([...card.matchAll(/<div class="opt"><h3>([^<]+)<\/h3><p class="dim">/g)].map((m) => m[1]), ["A quarter back", "Take what is left"]);
  // the calculator has the two new rules, with the replay's own counts
  const base = JSON.parse(/data-base="([^"]+)"/.exec(html)![1].replace(/&quot;/g, '"')) as Record<string, BrokerBase>;
  assert.deepEqual(Object.keys(base), BROKER_OPTIONS.map((o) => o.key));
  assert.deepEqual(BROKER_OPTIONS.map((o) => o.id).slice(-2), ["live_limit50", "live_back_or_limit"]);
  const tapeReport = sumReplays([replayGame(parseCapsule(GAME_LINES)!, FEE)]);
  assert.deepEqual(base.loss_limit, brokerBase(lockTallyOf(tapeReport.all, "live_limit50", "all", "small")));
  assert.deepEqual([base.loss_limit.orders, base.loss_limit.saved, base.back_or_limit.orders, base.back_or_limit.saved], [4, 3, 5, 3]);

  // the exchange's page: the same figures, with five minutes where the files' times are to the minute, and the league's row
  const dk = get(`/draftkings?k=${DK_KEY}`).body;
  const dkNext = section(dk);
  assert.match(dkNext, /<h2><span class="n">6<\/span>What comes after the button<\/h2>/);
  assert.match(dkNext, /<span class="hl">Retail tickets that finish at \$0: 50% as it is today, 17% with stake back, 0% with stake back and the loss limit together\.<\/span>/);
  assert.match(dkNext, /<span class="hl">50% of the time it closed again within five minutes, and for 50% of tickets it had gone for good twenty minutes after it came\.<\/span>/);
  assert.match(dkNext, /<tr><td class="lbl">NFL<small>1 games<\/small><\/td><td>6<\/td><td><b>67%<\/b><\/td><td>75%<\/td><td><b class="ok">\$39<\/b><small>40¢ on each \$1 paid<\/small><\/td><td>50%<\/td><td>17%<\/td><td><b>0%<\/b><\/td><\/tr>/);
  assert.match(dkNext, /the contract trades at 26¢, counted a cent lower at 25¢\. The ticket is worth half of what was paid or less\. A loss limit closes it there: <b>\$11\.50<\/b> back in cash\./);
  const dkBase = JSON.parse(/id="dk-calc" data-base="([^"]+)"/.exec(dk)![1].replace(/&quot;/g, '"')) as Record<string, Record<string, BrokerBase>>;
  assert.deepEqual(Object.keys(dkBase.all).slice(1), EXCHANGE_OPTIONS.map((o) => o.key));
  assert.deepEqual([dkBase.all.loss_limit.orders, dkBase.nfl.back_or_limit.orders], [4, 5]);

  // held back on both, on the section and on the cards: the order behind any of it, how a level is worked out, the rule kept for ourselves
  for (const [name, view] of Object.entries({ html, card, dk })) {
    const held = /\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b|stop order|resting|way down|slip|live_|another exchange|other exchange|40%|80%/i.exec(view.replace(/Time &amp; Sales/g, ""));
    assert.equal(held, null, held ? `${name} says "${held[0]}"` : "");
    assert.ok(!view.includes("—") && !/NaN|undefined|Infinity/.test(view.replace(/<script>[\s\S]*?<\/script>/g, "")), name);
    assert.equal(/\byou\b|\byour\b/i.exec(view.replace(/<script>[\s\S]*?<\/script>/g, "")), null, name);
  }

  // the internal page: every rule in a table, by name, with the tickets it leaves at $0
  const internal = get(`/lockin?k=${INTERNAL}`).body;
  assert.match(internal, /What comes after the first lock/);
  for (const name of ["Loss limit at half the stake", "Loss limit at a third of the stake", "Stake back, or the loss limit at half", "Stake back, on the way down", "Stake and a half back, 20% or more rides", "Everything, when stake back first comes"]) assert.ok(internal.includes(name), name);
  assert.match(internal, /<td class="lbl">Stake back, or the loss limit at half<small>[^<]*<\/small><\/td><td><b>5<\/b> · 83%/);
  assert.match(internal, /<td class="lbl">Hold to the end<small>no lock: what happened<\/small><\/td>(<td>–<\/td>){6}<td><b>50%<\/b><small>3 of 6 positions<\/small><\/td>/);
  // the internal card says what could be set on the position, in the order's own words
  const own = lockQuoteHtml(lockPast(parseCapsule(GAME_LINES)!, { side: "away", atMs: S + 15 * MIN, contracts: "100", paid: "50" }, FEE)!);
  assert.match(own, /<b>Set in advance on this position\.<\/b> Stake back: from a bid of 67¢, where selling 80% or less returns \$52\.00 and 20 contracts ride to \$72\.00\. Loss limit at 50% of the stake: a bid of 28¢ or less sells everything, for \$26\.00 at that bid and less when the bid jumps past it\./);
  assert.match(lockQuoteHtml(lockAtPrice({ contracts: "10", paid: "90", price: "50" }, FEE)), /Stake back: no bid up to 95¢ returns what was paid with a fifth of the position left\./);

  // the brief: the table of rules, what each is on the exchange, and what is kept for ourselves
  const brief = get(`/lockin/brief?k=${INTERNAL}`).body;
  assert.match(brief, /<h2><span class="n">9<\/span>The next version: what to pitch after the button<\/h2>/);
  assert.match(brief, /<h2><span class="n">13<\/span>Do not say, and before Tuesday<\/h2>/);
  assert.match(brief, /<td class="lbl">Stake back or the loss limit, whichever comes first<\/td><td class="r">83%<\/td><td class="r"><b>0%<\/b><\/td><td class="r">3<\/td><td class="r">2<\/td><td class="r">258<\/td>/);
  assert.match(brief, /<td class="lbl">Loss limit at half the stake<\/td><td class="r">67%<\/td><td class="r"><b>0%<\/b><\/td><td class="r">3<\/td><td class="r">1<\/td><td class="r">270<\/td>/);
  assert.match(brief, /<td class="lbl">Stake back on the way down \(5% slip\)<\/td><td class="r">17%<\/td><td class="r"><b>33%<\/b><\/td><td class="r">1<\/td><td class="r">0<\/td><td class="r">76<\/td>/);
  assert.match(brief, /retail tickets that finish at \$0 go from 50% to 17% with stake back and to 0% with stake back and the limit/);
  assert.match(brief, /<b>A stake back set in advance is an ordinary resting order<\/b>/);
  assert.match(brief, /<b>A loss limit is a stop, and our engine is what watches it\.<\/b>/);
  assert.match(brief, /<b>It is built, and it is in no platform\.<\/b>/);
  assert.match(brief, /<b>Hold back before an NDA:<\/b> the way down rule and its 5%/);
  assert.match(brief, /<b>The engine can be shown, on your own screen\.<\/b>/);
  assert.match(brief, /It is the platform's setting, never a question for the customer\./);
  for (const bad of ["—", "NaN", "undefined", "Infinity"]) assert.ok(!brief.includes(bad), `the brief says "${bad}"`);
  collector.stop();
});
