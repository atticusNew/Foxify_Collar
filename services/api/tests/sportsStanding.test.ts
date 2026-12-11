/**
 * The standing engine: a rule set once on a ticket, watched on the exchange's price, and the
 * partner told when to sell. Every figure asserted here is worked by hand in the comment above
 * it, with the 2¢ fee: a bid of b¢ leaves b - 2.
 *
 * The engine decides and never trades, so what is tested is the decision (the same one the
 * replay counts, bid for bid), the signal on the wire, and that one decision is never acted on
 * twice: by a retry, a slow answer, a partner that reads its signals instead, or a restart.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { FineRecord, PolledBooks, type BookTick, type PriceSource } from "../src/sportsVenues/bookWatch";
import { STANDING_BASE, SportsCollector, sportsCollectorFromEnv } from "../src/sportsVenues/collector";
import { lockTerms, netBid } from "../src/sportsVenues/lockMath";
import { FACTS_MIN_GAMES, LIMIT_LEVELS, LOCK_MAX_BID, LOCK_MIN_BID, PAID_BANDS, limitFactsOf, lockPoints, lockTallyOf, paidBandOf, parseCapsule, replayGame, sumReplays } from "../src/sportsVenues/tapeReplay";
import { INSTRUCTION_LIFE_MS, MAX_LOSS_SHARE, PICK_LIMIT_FROM, SIGNAL_SLACK, instructionView, maxLossLimit, newInstruction, runOnPoints, signalBody, step, type Instruction, type Picked } from "../src/sportsVenues/standing";
import { DEMO_PARTNER, MAX_SIGNALS, RESULT_TTL_MS, SEND_WAITS_MS, SIGNAL_TTL_MS, StandingEngine, partnersFromEnv, type PartnerConfig } from "../src/sportsVenues/standingEngine";
import { recordWords, waitWords } from "../src/sportsVenues/standingHtml";
import type { Game, Side, VenueListing } from "../src/sportsVenues/types";

const FEE = { theta: 0, flat: 2 };
const S = Date.parse("2026-11-12T00:00:00Z");
const MIN = 60_000;
const EVENT = "NBA-00009-261111-M";
const SYMBOLS: Record<Side, string> = { away: `NX.F.OPT.${EVENT}.O.1.1.20270731`, home: `NX.F.OPT.${EVENT}.O.1.2.20270731` };
const AWAY = SYMBOLS.away;
let nextId = 0;
const trade = (side: "a" | "h", atMs: number, qty: string, price: string, buy: 0 | 1) => JSON.stringify(["t", side, atMs, qty, price, buy, String(1_794_000_000_000_000_000n + BigInt((nextId += 1)))]);
const book = (side: "a" | "h", atMs: number, bidCents: number, qty = 1000) => JSON.stringify(["b", side, atMs, bidCents, qty]);

/**
 * One game, the home side winning. Away bids in play: 60¢ at 5 min, 68¢ at 15, 62¢ at 16, 70¢ at
 * 30, 40¢ at 33, 25¢ at 60, 10¢ at 90. Home: 38¢ at 5, 30¢ at 10, 36¢ at 11, 22¢ at 20, 28¢ at
 * 30, 74¢ at 60, 88¢ at 90.
 */
const GAME_LINES = [
  JSON.stringify({ k: "g", v: 1, event: EVENT, league: "nba", key: "nba:WAS:IND:2026-11-11", awayName: "Washington Wizards", homeName: "Indiana Pacers", startMs: S, symbols: SYMBOLS }),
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

const ctx = (over: Partial<Parameters<typeof newInstruction>[1]> = {}) => ({ id: "in_1", partner: "acme", nowMs: S - 60 * MIN, fee: FEE, startMs: S, ...over });
const made = (ask: Record<string, unknown>, over: Partial<Parameters<typeof newInstruction>[1]> = {}): { instruction: Instruction; notes: string[]; picked?: Picked } => {
  const r = newInstruction({ ticket: "T-1", contract: AWAY, ...ask }, ctx(over));
  if ("error" in r) throw new Error(r.error);
  return r;
};
const tick = (t: number, bidCents: number, qty = 100_000) => ({ t, bid: bidCents * 100, bidQty: qty });

test("an instruction: stake back and a loss limit on one ticket, at the prices worked by hand, and what cannot be set is said", () => {
  // 100 at 50¢ with 2¢ to open: $52.00. Stake back from 80 contracts needs 65¢ after the fee, a 67¢ bid.
  // The limit at half: $26.00 over 100 contracts is 26¢ after the fee, a 28¢ bid.
  const { instruction: ins, notes } = made({ contracts: 100, paidCents: 50, stakeBack: true, lossLimit: true });
  assert.deepEqual(notes, []);
  assert.deepEqual(ins.back, { mode: "rest", net: 6500, atBid: 6700, sold: 8000 });
  assert.deepEqual(ins.limit, { percent: 50, net: 2600, atBid: 2800 });
  // set an hour before the start: prices count from the start, and for thirty hours after it
  assert.deepEqual([ins.fromMs, ins.untilMs, ins.state, ins.holdMs], [S, S + INSTRUCTION_LIFE_MS, "armed", 0]);
  // set in play, they count from the next instant
  assert.equal(made({ contracts: 100, paidCents: 50, lossLimit: 50 }, { nowMs: S + 10 * MIN }).instruction.fromMs, S + 10 * MIN + 1);
  // a third of $52.00 is $17.16: 17¢ after the fee, a 19¢ bid. Two thirds, $34.84: 34¢, a 36¢ bid
  assert.equal(made({ contracts: 100, paidCents: 50, lossLimit: 33 }).instruction.limit!.atBid, 1900);
  assert.equal(made({ contracts: 100, paidCents: 50, lossLimit: 67 }).instruction.limit!.atBid, 3600);
  // the partner's default way of taking stake back, and the ask's own
  assert.equal(made({ contracts: 100, paidCents: 50, stakeBack: true }, { backMode: "signal" }).instruction.back!.mode, "signal");
  assert.equal(made({ contracts: 100, paidCents: 50, stakeBack: "rest" }, { backMode: "signal" }).instruction.back!.mode, "rest");

  // bought at 90¢ ($9.20 for 10): no price up to 95¢ returns it from 8 contracts. The limit is set and the rest is said
  const high = made({ contracts: 10, paidCents: 90, stakeBack: true, lossLimit: true });
  assert.equal(high.instruction.back, null);
  assert.deepEqual(high.instruction.limit, { percent: 50, net: 4600, atBid: 4800 });
  assert.match(high.notes[0], /^Stake back is not set: no price up to 95¢ returns what was paid/);
  // bought at 6¢ (8¢ with the fee): a third is 2.64¢ after the fee, under any bid of 5¢ or more
  assert.match(made({ contracts: 10, paidCents: 6, stakeBack: true, lossLimit: 33 }).notes[0], /^The loss limit is not set: at 33% of what was paid the price would be under 5¢\./);

  // the price now is already under the level: the limit would close the ticket at once, well under what was shown
  const under = made({ contracts: 100, paidCents: 50, stakeBack: true, lossLimit: true }, { bidNow: 2000 });
  assert.equal(under.instruction.limit, null);
  assert.equal(under.notes[0], "The loss limit is not set: the price now, 20¢, is already at or under its level, 28¢.");
  // a cent above the level it is set; a price outside 5¢ to 95¢ is not a price to judge by
  assert.ok(made({ contracts: 100, paidCents: 50, lossLimit: true }, { bidNow: 2900 }).instruction.limit);
  assert.ok(made({ contracts: 100, paidCents: 50, lossLimit: true }, { bidNow: 300 }).instruction.limit);

  const refused = (ask: Record<string, unknown>, over = {}) => {
    const r = newInstruction({ ticket: "T-1", contract: AWAY, contracts: 100, paidCents: 50, ...ask }, ctx(over));
    return "error" in r ? r.error : "";
  };
  assert.match(refused({ ticket: "" , lossLimit: true }), /^ticket:/);
  assert.match(refused({ contract: "no spaces allowed", lossLimit: true }), /^contract:/);
  assert.match(refused({ contracts: 0, lossLimit: true }), /^contracts:/);
  assert.match(refused({ paidCents: 100, lossLimit: true }), /^paidCents:/);
  assert.match(refused({ stakeBack: "soon" }), /^stakeBack:/);
  assert.match(refused({ lossLimit: 40 }), /^lossLimit: true, or one of 33, 50, 67/);
  assert.match(refused({}), /^nothing to set/);
  // nothing that was asked for can be had: refused, in the same words
  assert.match(refused({ paidCents: 90, contracts: 10, stakeBack: true }), /^Stake back is not set/);
  assert.match(refused({ lossLimit: true }, { bidNow: 2800 }), /^The loss limit is not set: the price now, 28¢/);
});

test("chosen for the ticket: stake back where it can be reached, a limit at half from 20¢ paid, and the limit alone where the stake cannot come back", () => {
  assert.equal(PICK_LIMIT_FROM, 2000);
  // 100 at 50¢ ($52.00): both, at the prices of the test above, and the answer says what was chosen
  const mid = made({ contracts: 100, paidCents: 50, protect: true });
  assert.deepEqual([mid.instruction.back, mid.instruction.limit, mid.notes], [{ mode: "rest", net: 6500, atBid: 6700, sold: 8000 }, { percent: 50, net: 2600, atBid: 2800 }, []]);
  assert.deepEqual([mid.picked!.stakeBack, mid.picked!.lossLimit], [true, 50]);
  assert.match(mid.picked!.why, /^Stake back and a loss limit at half of what was paid: this ticket can have both/);
  // the mode is still the partner's to name
  assert.equal(made({ contracts: 100, paidCents: 50, protect: true, stakeBack: "signal" }).instruction.back!.mode, "signal");
  // 100 at 15¢ ($17.00): 80 contracts must leave 21.25¢ each, so a 24¢ bid (22¢ after the fee), where $17.00 takes 77.28. No limit
  const long = made({ contracts: 100, paidCents: 15, protect: true });
  assert.deepEqual([long.instruction.back, long.instruction.limit, long.notes], [{ mode: "rest", net: 2125, atBid: 2400, sold: 7728 }, null, []]);
  assert.deepEqual([long.picked!.stakeBack, long.picked!.lossLimit], [true, null]);
  assert.match(long.picked!.why, /^Stake back alone: a ticket bought under 20¢ falls to half of what was paid in most games/);
  // a cent under the line and on it: 19¢ has no limit; 20¢ ($22.00) has one at 11¢ after the fee, a 13¢ bid
  assert.equal(made({ contracts: 100, paidCents: 19, protect: true }).instruction.limit, null);
  assert.deepEqual(made({ contracts: 100, paidCents: 20, protect: true }).instruction.limit, { percent: 50, net: 1100, atBid: 1300 });
  // 10 at 80¢ ($8.20): the stake cannot come back from 8 contracts. The limit alone, at 41¢ after the fee, and nothing is said to be missing
  const high = made({ contracts: 10, paidCents: 80, protect: true });
  assert.deepEqual([high.instruction.back, high.instruction.limit, high.notes], [null, { percent: 50, net: 4100, atBid: 4300 }, []]);
  assert.deepEqual([high.picked!.stakeBack, high.picked!.lossLimit], [false, 50]);
  assert.match(high.picked!.why, /^A loss limit at half of what was paid alone: the stake cannot come back/);
  // an ask that names its own parts is told nothing of a choice
  assert.equal(made({ contracts: 100, paidCents: 50, stakeBack: true }).picked, undefined);
});

test("the most to lose: the limit at the lowest price that still leaves the stake less that amount, and an amount that cannot be a limit is refused in words", () => {
  assert.deepEqual(MAX_LOSS_SHARE, { from: 10, to: 90 });
  // 100 at 50¢ ($52.00), $15.00 at most: $37.00 must be left, 37¢ after the fee, a 39¢ bid. 37 / 52 is 71.2%
  const set = made({ contracts: 100, paidCents: 50, maxLossCents: 1500 });
  assert.deepEqual([set.instruction.back, set.instruction.limit], [null, { percent: 71.2, net: 3700, atBid: 3900, maxLoss: 1500 }]);
  // 40¢ leaves $38.00: not yet. 39¢ is the limit, the whole position
  assert.equal(step(set.instruction, tick(S + MIN, 40), FEE).action, null);
  assert.deepEqual(step(set.instruction, tick(S + MIN, 39), FEE).action, { kind: "close", sell: 10_000, minPrice: 3700, bid: 3900, bidQty: 100_000, atMs: S + MIN, level: 3700 });
  // the partner reads the amount back beside the level
  assert.deepEqual(instructionView(set.instruction, FEE).lossLimit, { percent: 71.2, atCents: 39, keepsCents: 3700, holdSeconds: 0, maxLossCents: 1500 });
  assert.equal((instructionView(made({ contracts: 100, paidCents: 50, lossLimit: true }).instruction, FEE).lossLimit as Record<string, unknown>).maxLossCents, undefined);
  // as a share: a quarter of $52.00 is $13.00, so $39.00 left, a 41¢ bid
  assert.deepEqual(made({ contracts: 100, paidCents: 50, maxLossPercent: 25 }).instruction.limit, { percent: 75, net: 3900, atBid: 4100, maxLoss: 1300 });
  // between two cents the price is the higher one, so the close loses the amount or less: 3 at 50¢ ($1.56), 40¢ at most.
  // $1.16 must be left: 38¢ a contract after the fee leaves $1.14, 39¢ leaves $1.17. A 41¢ bid, losing 39¢
  assert.deepEqual(made({ contracts: 3, paidCents: 50, maxLossCents: 40 }).instruction.limit, { percent: 75, net: 3900, atBid: 4100, maxLoss: 40 });
  // with stake back beside it, and with the choice left to the ticket: a long shot named an amount gets its limit
  // 100 at 15¢ ($17.00), $6.00 at most: $11.00 left, 11¢ after the fee, a 13¢ bid
  const both = made({ contracts: 100, paidCents: 15, protect: true, maxLossCents: 600 });
  assert.deepEqual([both.instruction.back!.atBid, both.instruction.limit], [2400, { percent: 64.7, net: 1100, atBid: 1300, maxLoss: 600 }]);
  assert.match(both.picked!.why, /^Stake back and a loss limit at the most the customer will lose/);
  assert.deepEqual(made({ contracts: 100, paidCents: 50, stakeBack: true, maxLossCents: 1500 }).instruction.limit!.atBid, 3900);

  // the level itself: at or over the price paid, or under 5¢, is no limit
  const pos = (contracts: number, cents: number) => ({ qty: contracts * 100, price: cents * 100 });
  // 100 at 10¢ ($12.00), $1.30: $10.70 left needs 10.7¢ after the fee, a 13¢ bid, over the 10¢ paid
  assert.equal(maxLossLimit(pos(100, 10), FEE, 1_300_000), "over");
  // 100 at 6¢ ($8.00), $7.20: 80¢ left, and a 4¢ bid already leaves $2.00
  assert.equal(maxLossLimit(pos(100, 6), FEE, 7_200_000), "under");
  const refused = (ask: Record<string, unknown>, over = {}) => {
    const r = newInstruction({ ticket: "T-1", contract: AWAY, contracts: 100, paidCents: 50, ...ask }, ctx(over));
    return "error" in r ? r.error : "";
  };
  assert.equal(refused({ contracts: 100, paidCents: 10, maxLossCents: 130 }), "The loss limit is not set: with the fee to open and to close, the ticket is already that far down at the price paid.");
  assert.equal(refused({ contracts: 100, paidCents: 6, maxLossPercent: 90 }), "The loss limit is not set: with that much to lose the price would be under 5¢.");
  // beside stake back it is said and the rest is set
  const noLimit = made({ contracts: 100, paidCents: 10, protect: true, maxLossCents: 130 });
  assert.deepEqual([noLimit.instruction.limit, noLimit.notes.length, noLimit.picked!.lossLimit], [null, 1, null]);
  assert.match(noLimit.picked!.why, /^Stake back alone: the loss limit could not be set on this ticket\.$/);
  // a tenth to nine tenths of what the ticket cost: $5.20 to $46.80 on $52.00
  assert.match(refused({ maxLossCents: 519 }), /^maxLossCents: the most to lose on this ticket, from 10% to 90% of the 5200 cents it cost \(520 to 4680 cents\)$/);
  assert.match(refused({ maxLossCents: 4681 }), /^maxLossCents:/);
  assert.equal(refused({ maxLossCents: 520 }), "");
  assert.match(refused({ maxLossPercent: 9.9 }), /^maxLossPercent:/);
  assert.match(refused({ maxLossPercent: 91 }), /^maxLossPercent:/);
  assert.match(refused({ maxLossCents: "a lot" }), /^maxLossCents:/);
  // a share is held to the range as given: 3 at 51¢ cost $1.59, and a tenth of that, 15.9¢, is not refused for being under 16¢.
  // $1.431 must be left: 48¢ a contract after the fee, a 50¢ bid
  assert.deepEqual(made({ contracts: 3, paidCents: 51, maxLossPercent: 10 }).instruction.limit, { percent: 90.6, net: 4800, atBid: 5000, maxLoss: 16 });
  assert.match(refused({ contracts: 3, paidCents: 51, maxLossCents: 15 }), /^maxLossCents:/);
  // one way of saying the level, and one way of leaving the choice
  assert.equal(refused({ maxLossCents: 1500, maxLossPercent: 25 }), "maxLossCents or maxLossPercent, not both");
  assert.match(refused({ maxLossCents: 1500, lossLimit: 50 }), /^lossLimit: leave it out with a most to lose/);
  assert.match(refused({ protect: true, lossLimit: true }), /^lossLimit: leave it out with protect/);
  assert.match(refused({ protect: true, stakeBack: false }), /^protect chooses stake back for the ticket/);
  assert.match(refused({ protect: "yes" }), /^protect: true/);
  // the price now already at the level: not set, as for any limit
  assert.match(refused({ maxLossCents: 1500 }, { bidNow: 3900 }), /^The loss limit is not set: the price now, 39¢, is already at or under its level, 39¢\.$/);
  assert.ok(made({ contracts: 100, paidCents: 50, maxLossCents: 1500 }, { bidNow: 4000 }).instruction.limit);
});

test("one bid against one instruction: what it calls for, the least price of the order, and a hold before a close", () => {
  const ins = made({ contracts: 100, paidCents: 50, stakeBack: "signal", lossLimit: true }).instruction;
  // before the start nothing counts, however low
  assert.equal(step(ins, tick(S - 1, 20), FEE).action, null);
  // 66¢ leaves 64¢: a cent short of the stake
  assert.equal(step(ins, tick(S + MIN, 66), FEE).action, null);
  // 67¢: 80 contracts at 65¢ are $52.00. The order is good down to 2¢ under the bid seen
  assert.equal(SIGNAL_SLACK, 200);
  assert.deepEqual(step(ins, tick(S + MIN, 67, 5000), FEE).action, { kind: "back", sell: 8000, minPrice: 6500, bid: 6700, bidQty: 5000, atMs: S + MIN, level: 6500 });
  // at 72¢, 70¢ after the fee, $52.00 takes 74.29 contracts
  assert.equal(step(ins, tick(S + MIN, 72), FEE).action!.sell, 7429);
  // an order resting with the partner fills by itself: the engine says nothing at that price
  const resting = made({ contracts: 100, paidCents: 50, stakeBack: "rest", lossLimit: true }).instruction;
  assert.equal(step(resting, tick(S + MIN, 72), FEE).action, null);

  // 29¢ leaves 27¢, above the 26¢ level; 28¢ is the limit: the whole position, at no less than 26¢
  assert.deepEqual(step(ins, tick(S + MIN, 29), FEE), { action: null, underSinceMs: null });
  assert.deepEqual(step(ins, tick(S + MIN, 28), FEE).action, { kind: "close", sell: 10_000, minPrice: 2600, bid: 2800, bidQty: 100_000, atMs: S + MIN, level: 2600 });
  // a price that jumps to 6¢ closes it there, and the order is never good under 5¢
  assert.equal(step(ins, tick(S + MIN, 6), FEE).action!.minPrice, 500);
  // under 5¢ or over 95¢ is not a price a lock is taken at; no bid at all is the same
  for (const cents of [4, 96, 0]) assert.deepEqual(step({ ...ins, underSinceMs: S }, tick(S + MIN, cents), FEE), { action: null, underSinceMs: S });
  // after its thirty hours, and once it is no longer armed, nothing
  assert.equal(step(ins, tick(ins.untilMs + 1, 20), FEE).action, null);
  assert.equal(step({ ...ins, state: "signalled" }, tick(S + MIN, 20), FEE).action, null);

  // a hold of ten seconds: under the level at 0s and 5s is not yet a close; back above it starts the count again
  const held = made({ contracts: 100, paidCents: 50, lossLimit: true }, { holdMs: 10_000 }).instruction;
  const t0 = S + MIN;
  let r = step(held, tick(t0, 27), FEE);
  assert.deepEqual(r, { action: null, underSinceMs: t0 });
  r = step({ ...held, underSinceMs: r.underSinceMs }, tick(t0 + 5000, 26), FEE);
  assert.deepEqual(r, { action: null, underSinceMs: t0 });
  r = step({ ...held, underSinceMs: r.underSinceMs }, tick(t0 + 6000, 30), FEE);
  assert.deepEqual(r, { action: null, underSinceMs: null });
  r = step({ ...held, underSinceMs: r.underSinceMs }, tick(t0 + 7000, 27), FEE);
  assert.equal(r.underSinceMs, t0 + 7000);
  r = step({ ...held, underSinceMs: r.underSinceMs }, tick(t0 + 16_999, 27), FEE);
  assert.equal(r.action, null);
  r = step({ ...held, underSinceMs: r.underSinceMs }, tick(t0 + 17_000, 24), FEE);
  // closed at the price of that moment, 24¢, not at the 27¢ that started the count
  assert.deepEqual({ kind: r.action!.kind, bid: r.action!.bid, minPrice: r.action!.minPrice }, { kind: "close", bid: 2400, minPrice: 2200 });
});

/** Every ticket of a game, each with stake back and the limit at half set when it was bought, run over the game's bids. */
function engineOver(lines: string[]): { n: number; sold: number; cash: number } {
  const game = parseCapsule(lines)!;
  const out = { n: 0, sold: 0, cash: 0 };
  for (const side of ["away", "home"] as Side[]) {
    const { points } = lockPoints(game.book[side], game.trades[side], FEE);
    for (const tr of game.trades[side]) {
      // the replay follows tickets bought between 5¢ and 95¢
      if (!tr.buy || tr.price < LOCK_MIN_BID || tr.price > LOCK_MAX_BID) continue;
      const r = newInstruction({ ticket: "t", contract: "X", contracts: tr.qty / 100, paidCents: tr.price / 100, stakeBack: "signal", lossLimit: 50 }, { id: "i", partner: "p", nowMs: tr.t, fee: FEE, startMs: game.startMs });
      if ("error" in r) continue;
      const hit = runOnPoints(r.instruction, points, FEE);
      if (!hit) continue;
      out.n += 1;
      out.sold += hit.action.sell;
      out.cash += lockTerms({ qty: tr.qty, price: tr.price }, hit.action.sell, hit.action.bid, FEE)!.cash;
    }
  }
  return out;
}

test("the engine and the replay are one rule: over a game's bids it acts on the same tickets, at the same bids, for the same money", () => {
  // by hand, the six tickets of the game above:
  //   A1 100 at 50¢: stake back at the 68¢ bid 15 min in (66¢ after the fee: $52.00 from 78.79)
  //   A2 20 at 52¢ ($10.80): needs 67.5¢ after the fee, the 70¢ bid at 30 min: 15.89 contracts
  //   A3 50 at 70¢, bought 31 min in ($36.00): half is 36¢ after the fee, never above it again: closed at the 25¢ bid? No:
  //      the 40¢ bid at 33 min leaves 38¢, above 36¢; the 25¢ bid at 60 min leaves 23¢: closed there, all 50
  //   H1 100 at 40¢ ($42.00): half is 21¢ after the fee; the 22¢ bid at 20 min leaves 20¢: closed, all 100
  //   H2 30 at 30¢ ($9.60): needs 40¢ after the fee for stake back, half is 16¢: the 74¢ bid at 60 min gives the stake back, 13.34
  //   H3 10 at 90¢, 95 min in: no bid after it
  const hand = engineOver(GAME_LINES);
  assert.deepEqual({ n: hand.n, sold: hand.sold }, { n: 5, sold: 7879 + 1589 + 5000 + 10_000 + 1334 });
  const tally = lockTallyOf(sumReplays([replayGame(parseCapsule(GAME_LINES)!, FEE)]).all, "live_back_or_limit");
  assert.deepEqual(hand, { n: tally.n, sold: tally.sold, cash: tally.cash });

  // and over every game that ships with the code
  const seedDir = join(dirname(fileURLToPath(import.meta.url)), "../src/sportsVenues/tapeSeed");
  const files = readdirSync(seedDir).filter((f) => f.endsWith(".tape.jsonl"));
  assert.ok(files.length >= 20, `${files.length} games shipped`);
  let games = 0;
  let tickets = 0;
  for (const f of files) {
    const lines = readFileSync(join(seedDir, f), "utf8").split("\n").filter(Boolean);
    const game = parseCapsule(lines);
    if (!game || !game.winner) continue;
    const t = lockTallyOf(sumReplays([replayGame(game, FEE)]).all, "live_back_or_limit");
    assert.deepEqual(engineOver(lines), { n: t.n, sold: t.sold, cash: t.cash }, f);
    games += 1;
    tickets += t.n;
  }
  assert.ok(games >= 20 && tickets > 1000, `${games} games, ${tickets} tickets`);
});

test("the record by the price paid: the bands, what a limit at each level does in them, and no rate from a few games", () => {
  assert.deepEqual(PAID_BANDS.map((b) => b.id), ["5-19", "20-39", "40-59", "60-79", "80-95"]);
  assert.deepEqual([paidBandOf(500), paidBandOf(1999), paidBandOf(2000), paidBandOf(5999), paidBandOf(9500), paidBandOf(499), paidBandOf(9501)], ["5-19", "5-19", "20-39", "40-59", "80-95", null, null]);
  assert.deepEqual([...LIMIT_LEVELS], [33, 50, 67]);
  const r = replayGame(parseCapsule(GAME_LINES)!, FEE);
  // 40¢ to 59¢: A1 (50¢), A2 (52¢) and H1 (40¢). At half: A1 falls to it at the 25¢ bid (23¢ after the fee, under 26¢),
  // A2 at 25¢ too (half of 54¢ is 27¢), H1 at the 22¢ bid. H1's side won. H1 fell before it could take its stake back.
  const mid = r.paid["40-59"];
  assert.deepEqual({ n: mid.n, lost: mid.lost, noBack: mid.noBack, back: mid.back, backLost: mid.backLost, games: mid.games }, { n: 3, lost: 2, noBack: 0, back: 3, backLost: 2, games: 1 });
  assert.deepEqual({ n: mid.limits["50"].n, won: mid.limits["50"].won, first: mid.limits["50"].first, firstWon: mid.limits["50"].firstWon, games: mid.limits["50"].games }, { n: 3, won: 1, first: 1, firstWon: 1, games: 1 });
  // at a third (17.16¢, 17.82¢ and 13.86¢ after the fee): the away tickets at the 10¢ bid; H1 never fell that far
  assert.deepEqual({ n: mid.limits["33"].n, won: mid.limits["33"].won }, { n: 2, won: 0 });
  // 80¢ to 95¢: H3 only, and nothing after it
  assert.deepEqual({ n: r.paid["80-95"].n, noBack: r.paid["80-95"].noBack, fell: r.paid["80-95"].limits["50"].n }, { n: 1, noBack: 1, fell: 0 });
  // the band's games add up over the games summed
  const two = sumReplays([r, { ...replayGame(parseCapsule(GAME_LINES)!, FEE), event: "other" }]).all;
  assert.deepEqual([two.paid["40-59"].n, two.paid["40-59"].games, two.paid["40-59"].limits["50"].games], [6, 2, 2]);
  // one game is not a rate: nothing is said of the ticket until fifty games back it
  assert.equal(FACTS_MIN_GAMES, 50);
  assert.equal(limitFactsOf(two, 5000, 50), null);
  assert.deepEqual(limitFactsOf(two, 5000, 50, 2), { band: "40-59", percent: 50, tickets: 6, reached: 6, won: 2, games: 2 });
  assert.equal(limitFactsOf(two, 300, 50, 1), null);
  assert.equal(limitFactsOf(null, 5000, 50, 1), null);
});

// ---------------------------------------------------------------------------
// the engine
// ---------------------------------------------------------------------------

const KEY = "acme-key-0123456789abcdefgh";
const SECRET = "acme-secret-0123456789abcdef";
const ACME: PartnerConfig = { id: "acme", key: KEY, signalUrl: "https://acme.test/hook", secret: SECRET };
const PULL: PartnerConfig = { id: "pull", key: "pull-key-0123456789abcdefgh" };

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}
function harness(partners: PartnerConfig[] = [ACME, PULL], answers: Array<() => Response | Promise<Response>> = [], dir = mkdtempSync(join(tmpdir(), "sv-standing-"))) {
  const clock = { t: S + 10 * MIN };
  const sent: Sent[] = [];
  const waits: number[] = [];
  let ids = 0;
  const engine = new StandingEngine({
    dir,
    fee: FEE,
    partners,
    now: () => clock.t,
    sleep: async (ms) => {
      waits.push(ms);
    },
    newId: (prefix) => `${prefix}_${(ids += 1)}`,
    startOf: () => S,
    fetchImpl: (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      sent.push({ url, headers: init.headers, body: init.body });
      const next = answers.shift();
      if (!next) throw new Error("connection refused");
      return next();
    }) as unknown as typeof fetch,
  });
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  };
  const bid = (cents: number, qty = 100_000, symbol = AWAY) => engine.onTick({ symbol, t: (clock.t += 1000), bid: cents * 100, bidQty: qty, ask: (cents + 1) * 100, askQty: qty });
  return { engine, clock, sent, waits, settle, bid, dir, acme: partners[0], answers };
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ASK = { ticket: "T-1", contract: AWAY, contracts: 100, paidCents: 50, stakeBack: true, lossLimit: true };
type View = { id: string; state: string; why?: string; stakeBack: { mode: string; order: { contracts: string; priceCents: number }; returnsCents: number; ridesContracts: number } | null; lossLimit: { percent: number; atCents: number; keepsCents: number; holdSeconds: number } | null };
const insOf = (a: { body: Record<string, unknown> }) => a.body.instruction as View;

test("the engine and a partner with an address: the order to rest, one signed signal when the limit is met, the fill in the answer", async () => {
  const h = harness([ACME], [json({ filled: "100", priceCents: 27 })]);
  const set = h.engine.set(ACME, ASK);
  assert.equal(set.status, 201);
  // what the partner does at once: rest 80 contracts at 67¢, $52.00 back, 20 left riding. The limit: 28¢ or less, about $26.00
  assert.deepEqual(insOf(set).stakeBack, { mode: "rest", order: { side: "sell", contracts: "80.00", priceCents: 67 }, returnsCents: 5200, ridesContracts: 20 });
  assert.deepEqual(insOf(set).lossLimit, { percent: 50, atCents: 28, keepsCents: 2600, holdSeconds: 0 });
  assert.deepEqual((set.body.limits as Array<{ percent: number; atCents: number; keepsCents: number; record: unknown }>).map((l) => [l.percent, l.atCents, l.keepsCents, l.record]), [[33, 19, 1700, null], [50, 28, 2600, null], [67, 36, 3400, null]]);
  assert.deepEqual(h.engine.contracts(), [AWAY]);

  // the stake-back order is the partner's and fills by itself: nothing is said at 70¢. Nor at 29¢
  h.bid(70);
  h.bid(29);
  await h.settle();
  assert.equal(h.sent.length, 0);
  // 28¢: one signal
  h.bid(28, 250_000);
  await h.settle();
  assert.equal(h.sent.length, 1);
  const got = h.sent[0];
  assert.equal(got.url, "https://acme.test/hook");
  assert.equal(got.headers["x-atticus-signal"], "sg_2");
  assert.equal(got.headers["x-atticus-signature"], `sha256=${createHmac("sha256", SECRET).update(got.body).digest("hex")}`);
  assert.deepEqual(JSON.parse(got.body), {
    signal: "sg_2",
    instruction: "in_1",
    ticket: "T-1",
    contract: AWAY,
    action: "close",
    order: { side: "sell", contracts: "100.00", minPriceCents: 26, timeInForce: "immediate" },
    // the resting order holds 80 of the contracts: it is cancelled first
    cancelResting: true,
    seen: { bidCents: 28, bidContracts: 2500, at: new Date(h.clock.t).toISOString() },
    sentAt: new Date(h.clock.t).toISOString(),
  });
  // the partner sold all 100 at 27¢: 25¢ each after the fee, $25.00
  const after = h.engine.get(ACME, "in_1");
  assert.deepEqual([insOf(after).state, insOf(after).why], ["done", "closed at the loss limit"]);
  const sig = (after.body.signals as Array<Record<string, unknown>>)[0];
  assert.deepEqual([sig.state, sig.filled, sig.priceCents, sig.cashCents, sig.attempts], ["done", "100.00", 27, 2500, 1]);
  // done: nothing more is watched, and a later price is nothing
  assert.deepEqual(h.engine.contracts(), []);
  h.bid(10);
  await h.settle();
  assert.equal(h.sent.length, 1);
  // every step is on disk
  const log = readFileSync(join(h.dir, `log-${new Date(h.clock.t).toISOString().slice(0, 10)}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l).kind);
  assert.deepEqual(log, ["set", "signal", "answer", "ended"]);
});

test("a signal is one decision: retried under the same id, raised again only when nobody took it, and never after it was received", async () => {
  // refused, then a 503, then taken with nothing in the answer: three tries, one id, the waits of the schedule
  const h = harness([ACME], [() => Promise.reject(new Error("reset")), json({}, 503), json({})]);
  h.engine.set(ACME, { ...ASK, stakeBack: false });
  h.bid(27);
  await h.settle();
  assert.deepEqual(h.sent.map((s) => s.headers["x-atticus-signal"]), ["sg_2", "sg_2", "sg_2"]);
  assert.deepEqual(h.waits, [SEND_WAITS_MS[1], SEND_WAITS_MS[2]]);
  // no resting order was set: there is none to cancel
  assert.equal(JSON.parse(h.sent[0].body).cancelResting, false);
  assert.equal(insOf(h.engine.get(ACME, "in_1")).state, "signalled");
  // received: the price falling further raises nothing new
  h.bid(20);
  await h.settle();
  assert.equal(h.sent.length, 3);
  // the fill comes later, on its own call. Nothing filled: the instruction watches again
  assert.equal(h.engine.result(ACME, "sg_2", {}).status, 400);
  assert.equal(h.engine.result(PULL, "sg_2", { filled: 0 }).status, 404);
  assert.equal(h.engine.result(ACME, "sg_2", { filled: 0 }).status, 200);
  assert.equal(insOf(h.engine.get(ACME, "in_1")).state, "armed");
  assert.equal(h.engine.result(ACME, "sg_2", { filled: 100, priceCents: 20 }).status, 409);

  // the next bid under the level is a new signal. Part of it fills: the instruction stops, to be set again on what is left
  h.answers.push(json({ filled: "40.5", priceCents: 19 }));
  h.bid(19);
  await h.settle();
  assert.equal(h.sent[3].headers["x-atticus-signal"], "sg_3");
  const part = insOf(h.engine.get(ACME, "in_1"));
  assert.deepEqual([part.state, part.why], ["stopped", "part filled: 40.50 of 100.00 contracts. Set it again on what is left."]);

  // a partner that refuses the order ends it; one that says to try again does not
  const r = harness([ACME], [json({ rejected: "the ticket is closed" })]);
  r.engine.set(ACME, { ...ASK, stakeBack: false });
  r.bid(27);
  await r.settle();
  assert.deepEqual([insOf(r.engine.get(ACME, "in_1")).state, insOf(r.engine.get(ACME, "in_1")).why], ["stopped", "the partner refused the order: the ticket is closed"]);
  const again = harness([ACME], [json({ rejected: "exchange paused", retry: true })]);
  again.engine.set(ACME, { ...ASK, stakeBack: false });
  again.bid(27);
  await again.settle();
  assert.equal(insOf(again.engine.get(ACME, "in_1")).state, "armed");

  // an address that never answers: four tries, then it watches again, and after five signals with no fill it stops
  const dead = harness([ACME]);
  dead.engine.set(ACME, { ...ASK, stakeBack: false });
  for (let i = 1; i <= MAX_SIGNALS; i += 1) {
    dead.bid(27);
    await dead.settle();
    assert.equal(dead.sent.length, i * SEND_WAITS_MS.length);
    assert.equal(insOf(dead.engine.get(ACME, "in_1")).state, i < MAX_SIGNALS ? "armed" : "stopped");
  }
  assert.match(insOf(dead.engine.get(ACME, "in_1")).why!, /did not take it \(connection refused\); 5 signals sent without a fill$/);

  // taken, and no fill ever reported: after ten minutes it is stopped, never sent again
  const quiet = harness([ACME], [json({})]);
  quiet.engine.set(ACME, { ...ASK, stakeBack: false });
  quiet.bid(27);
  await quiet.settle();
  quiet.clock.t += RESULT_TTL_MS + 1;
  quiet.engine.sweep();
  assert.deepEqual([insOf(quiet.engine.get(ACME, "in_1")).state, insOf(quiet.engine.get(ACME, "in_1")).why], ["stopped", "the partner received the signal and reported no fill: it is not sent twice"]);
});

test("a partner without an address reads its signals: read is received, listed until answered, and stake back by signal sells only what returns the stake", async () => {
  const h = harness();
  // this partner cannot rest an order: the engine says when the stake can come back
  const set = h.engine.set(PULL, { ...ASK, stakeBack: "signal" });
  assert.equal(insOf(set).stakeBack!.mode, "signal");
  h.bid(72);
  await h.settle();
  assert.equal(h.sent.length, 0);
  const list = () => h.engine.pending(PULL).body.signals as Array<{ signal: string; action: string; order: { contracts: string; minPriceCents: number }; cancelResting: boolean }>;
  // 72¢ leaves 70¢: $52.00 takes 74.29 contracts, good down to 70¢
  assert.deepEqual(list().map((s) => [s.signal, s.action, s.order.contracts, s.order.minPriceCents, s.cancelResting]), [["sg_2", "take_stake_back", "74.29", 70, false]]);
  // read twice, the same signal; another partner sees none of it
  assert.equal(list()[0].signal, "sg_2");
  assert.deepEqual(h.engine.pending(ACME).body.signals, []);
  // read is received: two minutes on it is not raised again
  h.clock.t += SIGNAL_TTL_MS + 1;
  h.engine.sweep();
  assert.equal(insOf(h.engine.get(PULL, "in_1")).state, "signalled");
  assert.equal(h.engine.result(PULL, "sg_2", { filled: "74.29", priceCents: 72 }).status, 200);
  assert.deepEqual([insOf(h.engine.get(PULL, "in_1")).state, insOf(h.engine.get(PULL, "in_1")).why], ["done", "the stake came back"]);
  assert.deepEqual(list(), []);

  // never read: after two minutes nobody has it, and the instruction watches again
  const unread = harness();
  unread.engine.set(PULL, { ...ASK, stakeBack: false });
  unread.bid(27);
  unread.clock.t += SIGNAL_TTL_MS + 1;
  unread.engine.sweep();
  assert.equal(insOf(unread.engine.get(PULL, "in_1")).state, "armed");
  assert.deepEqual(unread.engine.pending(PULL).body.signals, []);
});

test("an instruction's life: set again, ended by the partner, checked against the price now, kept across a restart, and the keys that open it", async () => {
  const h = harness();
  h.engine.set(ACME, ASK);
  // the same ticket set again replaces the first
  const second = h.engine.set(ACME, { ...ASK, lossLimit: 67 });
  assert.deepEqual([insOf(h.engine.get(ACME, "in_1")).state, insOf(h.engine.get(ACME, "in_1")).why, insOf(second).id], ["stopped", "set again", "in_2"]);
  // another partner's instruction is not there for this one
  assert.equal(h.engine.get(PULL, "in_2").status, 404);
  assert.equal(h.engine.done(PULL, "in_2", { why: "cancelled" }).status, 404);
  assert.equal(h.engine.done(ACME, "in_2", { why: "because" }).status, 400);
  // the resting order filled: the stake is back and the limit is over
  assert.deepEqual([insOf(h.engine.done(ACME, "in_2", { why: "stake_back_filled" })).state, insOf(h.engine.get(ACME, "in_2")).why], ["done", "the stake came back"]);
  h.bid(10);
  await h.settle();
  assert.equal(h.sent.length, 0);
  h.engine.set(ACME, { ...ASK, ticket: "T-2" });
  assert.deepEqual([insOf(h.engine.done(ACME, "in_3", { why: "cancelled" })).state, insOf(h.engine.get(ACME, "in_3")).why], ["stopped", "cancelled by the customer"]);

  // the last bid seen was 10¢, a second ago: a limit at 28¢ is already met and is not set; with nothing else asked, refused
  const late = h.engine.set(ACME, { ...ASK, ticket: "T-3" });
  assert.equal(insOf(late).lossLimit, null);
  assert.deepEqual(late.body.notes, ["The loss limit is not set: the price now, 10¢, is already at or under its level, 28¢."]);
  assert.deepEqual([h.engine.set(ACME, { ...ASK, ticket: "T-4", stakeBack: false }).status], [400]);
  // a bid more than a minute old is not the price now
  h.clock.t += 61_000;
  assert.equal(h.engine.set(ACME, { ...ASK, ticket: "T-4", stakeBack: false }).status, 201);
  assert.equal(h.engine.set(ACME, { ...ASK, ticket: "T-5", lossLimit: 40 }).status, 400);

  // a contract the feed cannot watch is refused when the host says which it can
  const picky = new StandingEngine({ dir: mkdtempSync(join(tmpdir(), "sv-standing-")), fee: FEE, partners: [ACME], listed: (c) => c === AWAY });
  assert.equal(picky.set(ACME, { ...ASK, contract: "NOPE" }).status, 404);
  assert.equal(picky.set(ACME, ASK).status, 201);

  // keys: the partner's own and nothing else. The demonstration partner has no key
  assert.equal(h.engine.partnerOf(KEY)?.id, "acme");
  for (const bad of ["", null, undefined, `${KEY}x`, KEY.slice(1), "demo"]) assert.equal(h.engine.partnerOf(bad), null);
  assert.equal(h.engine.demoPartner().id, DEMO_PARTNER);

  // a restart with two signals out. The one a partner reads for itself was never read: its instruction watches again.
  // The one on its way to an address may have arrived: it counts as received, is never raised again, and its fill can still be reported
  const r = harness([ACME, PULL]);
  r.engine.set(PULL, { ...ASK, stakeBack: false });
  r.engine.set(ACME, { ...ASK, ticket: "T-9" });
  r.bid(27);
  assert.deepEqual([insOf(r.engine.get(PULL, "in_1")).state, insOf(r.engine.get(ACME, "in_2")).state], ["signalled", "signalled"]);
  const back = harness([ACME, PULL], [], r.dir);
  back.clock.t = r.clock.t + 5000;
  back.engine.boot();
  assert.deepEqual([insOf(back.engine.get(PULL, "in_1")).state, insOf(back.engine.get(ACME, "in_2")).state], ["armed", "signalled"]);
  assert.deepEqual((back.engine.get(PULL, "in_1").body.signals as Array<{ state: string; note: string }>).map((s) => [s.state, s.note]), [["unanswered", "the service restarted before it was read"]]);
  const out = back.engine.get(ACME, "in_2").body.signals as Array<{ signal: string; state: string; note: string }>;
  assert.deepEqual(out.map((s) => [s.state, s.note]), [["sent", "the service restarted while it was on its way: it may have been received"]]);
  back.bid(20);
  await back.settle();
  assert.equal(back.sent.length, 0);
  assert.equal(back.engine.result(ACME, out[0].signal, { filled: 100, priceCents: 26 }).status, 200);
  assert.equal(insOf(back.engine.get(ACME, "in_2")).state, "done");
  assert.deepEqual(back.engine.contracts(), [AWAY]);
  // a partner no longer configured: its instructions are not carried on
  const fewer = harness([ACME], [], r.dir);
  fewer.engine.boot();
  assert.equal((fewer.engine.health() as { watching: number }).watching, 0);
  assert.equal(fewer.engine.get(PULL, "in_1").status, 404);
  // a state file that is not one changes nothing and throws nothing
  const broken = mkdtempSync(join(tmpdir(), "sv-standing-"));
  writeFileSync(join(broken, "state.json"), "{not json");
  const none = harness([ACME], [], broken);
  none.engine.boot();
  assert.match(String((none.engine.health() as { lastError: string }).lastError), /^start-up:/);

  // the demonstration: the fill is the bid that was seen, up to its size, and nothing is sent anywhere
  const demo = harness();
  demo.engine.set(demo.engine.demoPartner(), { ...ASK, stakeBack: false });
  demo.bid(27, 100_000);
  const shown = demo.engine.view();
  assert.deepEqual([shown.instructions[0].state, shown.instructions[0].partner, shown.signals[0].note, shown.signals[0].cashCents], ["done", "demo", "simulated: no order was sent anywhere", 2500]);
  assert.equal(demo.sent.length, 0);
  // 30 contracts on the bid for a ticket of 100: a part fill, said
  const thin = harness();
  thin.engine.set(thin.engine.demoPartner(), { ...ASK, stakeBack: false });
  thin.bid(27, 3000);
  assert.match(String(thin.engine.view().instructions[0].why), /^part filled: 30\.00 of 100\.00 contracts/);
});

test("partners from the setting: a key and an address worth trusting, or the partner API is off and says why", () => {
  assert.deepEqual(partnersFromEnv(undefined), { partners: [], off: "SPORTS_STANDING_PARTNERS is not set" });
  assert.equal(partnersFromEnv("{").off, "SPORTS_STANDING_PARTNERS is not JSON");
  assert.equal(partnersFromEnv('{"id":"a"}').off, "SPORTS_STANDING_PARTNERS is not a list");
  assert.equal(partnersFromEnv("[]").off, "SPORTS_STANDING_PARTNERS lists no partner");
  const one = (x: Record<string, unknown>) => partnersFromEnv(JSON.stringify([x]));
  assert.match(one({ id: "Acme", key: KEY }).off!, /lower-case letters/);
  assert.match(one({ id: "demo", key: KEY }).off!, /not "demo"/);
  assert.match(one({ id: "acme", key: "short" }).off!, /shorter than 24 characters/);
  assert.match(one({ id: "acme", key: KEY, signalUrl: "http://acme.test/hook", secret: SECRET }).off!, /must start with https:\/\//);
  assert.match(one({ id: "acme", key: KEY, signalUrl: "https://acme.test/hook" }).off!, /needs a secret/);
  assert.match(partnersFromEnv(JSON.stringify([{ id: "acme", key: KEY }, { id: "other", key: KEY }])).off!, /used twice/);
  assert.deepEqual(one({ id: "acme", key: KEY, signalUrl: "https://acme.test/hook", secret: SECRET, holdSec: 5, backMode: "signal" }), { partners: [{ id: "acme", key: KEY, signalUrl: "https://acme.test/hook", secret: SECRET, holdSec: 5, backMode: "signal" }] });
  assert.deepEqual(one({ id: "acme", key: KEY, holdSec: 9999, backMode: "later" }).partners, [{ id: "acme", key: KEY, signalUrl: undefined, secret: undefined }]);
  // a partner's hold is the instruction's
  const h = harness([{ ...ACME, holdSec: 5 }]);
  assert.equal(insOf(h.engine.set({ ...ACME, holdSec: 5 }, ASK)).lossLimit!.holdSeconds, 5);
});

// ---------------------------------------------------------------------------
// the feed and the fine record
// ---------------------------------------------------------------------------

test("the price feed: the best bid and ask of each contract, a contract the exchange no longer lists, and a slower pace when it is refused", async () => {
  const asked: string[] = [];
  let answer: (symbol: string) => Response = () => new Response("{}", { status: 500 });
  const clock = { t: S };
  const feed = new PolledBooks({
    everyMs: 2000,
    host: "https://venue.test",
    now: () => clock.t,
    fetchImpl: (async (url: string) => {
      const symbol = new URL(url).searchParams.get("instrument_name")!;
      asked.push(symbol);
      return answer(symbol);
    }) as unknown as typeof fetch,
  });
  const ticks: BookTick[] = [];
  const gone: string[] = [];
  // not started: `pass` is called by hand, and nothing is asked until something is watched
  (feed as unknown as { onTick: (t: BookTick) => void }).onTick = (t) => ticks.push(t);
  (feed as unknown as { onGone: (s: string) => void }).onGone = (s) => gone.push(s);
  await feed.pass();
  assert.deepEqual(asked, []);

  const bookOf = (bid: [string, string][], ask: [string, string][]) => new Response(JSON.stringify({ code: 0, result: { data: [{ bids: bid, asks: ask }] } }), { status: 200 });
  feed.watch(["A", "B", "A"]);
  answer = (s) => (s === "A" ? bookOf([["0.41", "120.5"], ["0.40", "900"]], [["0.43", "75"]]) : bookOf([], [["0.99", "10"]]));
  await feed.pass();
  assert.deepEqual(asked, ["A", "B"]);
  // prices in hundredths of a cent, sizes in hundredths of a contract; no bid is 0
  assert.deepEqual(ticks, [
    { symbol: "A", t: S, bid: 4100, bidQty: 12_050, ask: 4300, askQty: 7500 },
    { symbol: "B", t: S, bid: 0, bidQty: 0, ask: 9900, askQty: 1000 },
  ]);
  assert.deepEqual([(feed.health() as { everySec: number }).everySec, (feed.health() as { failed: number }).failed], [2, 0]);

  // one contract failing is counted and changes nothing else
  answer = (s) => (s === "A" ? new Response("{}", { status: 500 }) : bookOf([["0.10", "5"]], []));
  await feed.pass();
  assert.deepEqual([(feed.health() as { everySec: number }).everySec, (feed.health() as { failed: number }).failed], [2, 1]);
  assert.match(String((feed.health() as { lastError: string }).lastError), /^A: HTTP 500/);
  // refused: the wait doubles, and doubles again; a clean pass halves it back, never under what was set
  answer = () => new Response("{}", { status: 429 });
  await feed.pass();
  await feed.pass();
  assert.deepEqual([(feed.health() as { everySec: number }).everySec, (feed.health() as { slowedFromSec: number }).slowedFromSec], [8, 2]);
  answer = () => bookOf([["0.10", "5"]], []);
  await feed.pass();
  await feed.pass();
  await feed.pass();
  assert.equal((feed.health() as { everySec: number }).everySec, 2);
  // nothing answering at all is treated as a refusal
  answer = () => {
    throw new Error("down");
  };
  await feed.pass();
  assert.equal((feed.health() as { everySec: number }).everySec, 4);
  // HTTP 400 is the exchange saying the contract names nothing: it is dropped and said
  answer = (s) => (s === "B" ? new Response("{}", { status: 400 }) : bookOf([["0.10", "5"]], []));
  await feed.pass();
  assert.deepEqual(gone, ["B"]);
  assert.equal((feed.health() as { contracts: number }).contracts, 1);
  feed.stop();
});

test("the fine record: a line when the price changes, a file for each game, old files removed, and a full disk is not a crash", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "sv-fine-")), "fine");
  const fine = new FineRecord(dir);
  const t = (ms: number, bid: number, ask = bid + 100): BookTick => ({ symbol: "X", t: ms, bid, bidQty: 500, ask, askQty: 700 });
  fine.add("NBA-1", "away", t(S, 4100));
  fine.add("NBA-1", "away", t(S + 3000, 4100));
  fine.add("NBA-1", "home", t(S + 3000, 5800));
  fine.add("NBA-1", "away", t(S + 6000, 4000));
  fine.add("NHL-2", "home", t(S + 6000, 2000));
  fine.add("../etc", "home", t(S, 2000));
  assert.deepEqual(readFileSync(join(dir, "NBA-1.fine.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)), [
    ["f", "a", S, 4100, 500, 4200, 700],
    ["f", "h", S + 3000, 5800, 500, 5900, 700],
    ["f", "a", S + 6000, 4000, 500, 4100, 700],
  ]);
  assert.deepEqual(fine.health(), { files: 2, linesThisRun: 4 });
  // a game that left play and came back is written from its first reading again
  fine.forget("NBA-1");
  fine.add("NBA-1", "away", t(S + 9000, 4000));
  assert.equal(readFileSync(join(dir, "NBA-1.fine.jsonl"), "utf8").trim().split("\n").length, 4);
  // thirty days: a file last written before that goes, the other stays; 0 keeps everything
  const old = new Date(Date.now() - 31 * 86_400_000);
  utimesSync(join(dir, "NHL-2.fine.jsonl"), old, old);
  assert.equal(fine.prune(0), 0);
  assert.equal(fine.prune(30), 1);
  assert.deepEqual(readdirSync(dir), ["NBA-1.fine.jsonl"]);
  // the disk's guard says no: nothing is written, nothing is counted, and the next reading is tried again
  const full = new FineRecord(join(dir, "full"), () => false);
  full.add("NBA-1", "away", t(S, 4100));
  assert.deepEqual([existsSync(join(dir, "full")), full.health()], [false, { files: 0, linesThisRun: 0 }]);
});

// ---------------------------------------------------------------------------
// the service
// ---------------------------------------------------------------------------

/** A feed the test drives by hand. */
function handFeed(): PriceSource & { watched: string[]; tick: (t: BookTick) => void; started: boolean } {
  const self = {
    name: "by hand",
    watched: [] as string[],
    started: false,
    tick: (_t: BookTick) => {},
    start(onTick: (t: BookTick) => void) {
      self.tick = onTick;
      self.started = true;
    },
    stop() {
      self.started = false;
    },
    watch(symbols: Iterable<string>) {
      self.watched = [...symbols].sort();
    },
    health: () => ({ feed: "by hand" }),
  };
  return self;
}

interface Out {
  status: number;
  body: string;
  headers: Record<string, string>;
}
function call(collector: SportsCollector, method: string, path: string, opts: { key?: string; header?: "bearer" | "x-api-key"; body?: unknown; form?: Record<string, string> } = {}): Promise<Out> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`${method} ${path}: no answer`)), 5000);
    const out: Out = { status: 0, body: "", headers: {} };
    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead: (status: number, headers: Record<string, string> = {}) => ((out.status = status), (out.headers = headers), res),
      end: (body = "") => {
        clearTimeout(late);
        out.body = body;
        resolve(out);
      },
    } as unknown as ServerResponse;
    const text = opts.form ? new URLSearchParams(opts.form).toString() : opts.body === undefined ? "" : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    const handlers: Record<string, (x?: unknown) => void> = {};
    const req = {
      method,
      headers: opts.key ? (opts.header === "x-api-key" ? { "x-api-key": opts.key } : { authorization: `Bearer ${opts.key}` }) : {},
      on: (name: string, fn: (x?: unknown) => void) => ((handlers[name] = fn), req),
      destroy: () => {},
    } as unknown as IncomingMessage;
    assert.equal(collector.audience(req, res, new URL(path, "http://localhost")), true, path);
    setImmediate(() => {
      if (text) handlers.data?.(Buffer.from(text));
      handlers.end?.();
    });
  });
}

const INTERNAL = "internal-key-0123456789";
const READER = "reader-key-0123456789";
const DK_KEY = "draftkings-key-0123456789";
const q = (bid: number, ask: number, qty = 1000) => ({ bidCents: bid, askCents: ask, bidQty: qty, askQty: qty });

test("the service: a partner's calls under its key in a header, the fine record of a game in play, and the engine's own page", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sv-standing-svc-"));
  const seedDir = join(dir, "seed");
  mkdirSync(seedDir);
  writeFileSync(join(seedDir, `${EVENT}.tape.jsonl`), `${GAME_LINES.join("\n")}\n`);
  const LIVE = "NBA-00002-261112-M";
  const pair: Record<Side, string> = { away: `NX.F.OPT.${LIVE}.O.1.1.20270731`, home: `NX.F.OPT.${LIVE}.O.1.2.20270731` };
  const LATER = "NBA-00003-261113-M";
  const laterPair: Record<Side, string> = { away: `NX.F.OPT.${LATER}.O.1.1.20270731`, home: `NX.F.OPT.${LATER}.O.1.2.20270731` };
  const started = Date.now() - 30 * MIN;
  const listing = (id: string, startMs: number, away: [number, number], home: [number, number]): VenueListing => ({ venue: "cryptocom", id, away: q(...away), home: q(...home), feeTheta: 0, feeFlatCents: 2, awayName: "Washington Wizards", homeName: "Indiana Pacers", startsAt: new Date(startMs).toISOString() });
  const game = (key: string, l: VenueListing): Game => ({ key, league: "nba", awayCode: "WAS", homeCode: "IND", awayName: "Washington Wizards", homeName: "Indiana Pacers", startsAt: l.startsAt!, startSource: "venue", listings: [l] });
  const games = [game("nba:WAS:IND:2026-11-12", listing(LIVE, started, [61, 62], [37, 38])), game("nba:WAS:IND:2026-11-13", listing(LATER, Date.now() + 20 * 60 * MIN, [45, 46], [53, 54]))];
  const feed = handFeed();
  let boardDown = false;
  const collector = new SportsCollector({
    dataDir: join(dir, "data"),
    log: () => {},
    readGames: async (_now, health) => {
      if (!boardDown) return games;
      health.kalshi = { ok: false, ms: 1, detail: "no answer within 45s" };
      return [];
    },
    tape: { seedDir },
    audienceKeys: { prospect: READER, internal: INTERNAL, draftkings: DK_KEY },
    standing: { partners: [PULL], source: feed, pairs: new Map([[LIVE, pair], [LATER, laterPair]]) },
  });
  collector.start();
  t.after(() => collector.stop());
  for (let i = 0; i < 200 && !(feed.started && feed.watched.length); i += 1) await new Promise((r) => setTimeout(r, 10));
  // only the game in play is read every few seconds, both its contracts
  assert.deepEqual(feed.watched, [pair.away, pair.home].sort());
  const api = (method: string, path: string, body?: unknown, key: string | null = PULL.key) => call(collector, method, `${STANDING_BASE}${path}`, { key: key ?? undefined, body });

  // the key opens it from a header and from nowhere else
  assert.equal((await api("GET", "/", undefined, null)).status, 401);
  assert.equal((await call(collector, "GET", `${STANDING_BASE}/?k=${PULL.key}`)).status, 401);
  assert.equal((await api("GET", "/", undefined, INTERNAL)).status, 401);
  assert.equal((await call(collector, "GET", `${STANDING_BASE}/`, { key: PULL.key, header: "x-api-key" })).status, 200);
  const root = await api("GET", "/");
  assert.deepEqual(JSON.parse(root.body), { ok: true, partner: "pull", signals: "pull", lossLimitLevels: [33, 50, 67], maxLossPercent: { from: 10, to: 90 }, feed: "by hand" });
  assert.equal(root.headers["cache-control"], "no-store");
  assert.equal((await api("PUT", "/instructions")).status, 405);
  assert.equal((await api("GET", "/nothing")).status, 404);
  assert.equal((await api("POST", "/instructions", "not json")).status, 400);
  assert.equal((await api("POST", "/instructions", "x".repeat(20_000))).status, 413);

  // the contracts it can watch
  const listed = JSON.parse((await api("GET", "/contracts")).body).contracts as Array<{ contract: string; wins: string; started: boolean }>;
  assert.deepEqual(listed.map((c) => [c.contract, c.wins, c.started]), [[pair.away, "Washington Wizards", true], [pair.home, "Indiana Pacers", true], [laterPair.away, "Washington Wizards", false], [laterPair.home, "Indiana Pacers", false]]);

  // the numbers for a position: at the bid on the board, or at a price the partner names
  const quote = JSON.parse((await api("POST", "/quote", { contract: pair.away, contracts: 100, paidCents: 50 })).body);
  assert.deepEqual([quote.quote.bidCents, quote.stakeBack.atCents, quote.lossLimits.map((l: { atCents: number }) => l.atCents)], [61, 67, [19, 28, 36]]);
  const named = JSON.parse((await api("POST", "/quote", { contracts: 100, paidCents: 50, priceCents: 70 })).body);
  assert.deepEqual([named.at, named.quote.options[0].id, named.stakeBack.atCents], [null, "back", 67]);
  assert.equal((await api("POST", "/quote", { contract: "NOPE", contracts: 100, paidCents: 50 })).status, 404);

  // set, and the contract is watched; a contract this service does not list is refused
  assert.equal((await api("POST", "/instructions", { ...ASK, contract: "NOPE" })).status, 404);
  const set = await api("POST", "/instructions", { ...ASK, contract: pair.away, stakeBack: "signal" });
  assert.equal(set.status, 201);
  const id = JSON.parse(set.body).instruction.id as string;
  // before the start: set, watched from the start, and its contract read from now
  const early = JSON.parse((await api("POST", "/instructions", { ...ASK, ticket: "T-early", contract: laterPair.home })).body);
  assert.equal(early.instruction.watchedFrom, games[1].startsAt);
  assert.deepEqual(feed.watched, [pair.away, pair.home, laterPair.home].sort());

  // the feed: 60¢ is nothing; 27¢ is the limit. The partner reads the signal and reports the fill
  const now = Date.now();
  feed.tick({ symbol: pair.away, t: now + 1000, bid: 6000, bidQty: 50_000, ask: 6100, askQty: 50_000 });
  feed.tick({ symbol: pair.home, t: now + 1000, bid: 3800, bidQty: 50_000, ask: 3900, askQty: 50_000 });
  feed.tick({ symbol: pair.away, t: now + 4000, bid: 2700, bidQty: 50_000, ask: 2800, askQty: 50_000 });
  const signals = JSON.parse((await api("GET", "/signals")).body).signals as Array<{ signal: string; action: string; order: { contracts: string; minPriceCents: number } }>;
  assert.deepEqual(signals.map((s) => [s.action, s.order.contracts, s.order.minPriceCents]), [["close", "100.00", 25]]);
  const result = JSON.parse((await api("POST", `/signals/${signals[0].signal}/result`, { filled: "100", priceCents: 27 })).body);
  assert.deepEqual([result.signal.state, result.signal.cashCents, result.instruction.state, result.instruction.why], ["done", 2500, "done", "closed at the loss limit"]);
  assert.equal(JSON.parse((await api("GET", `/instructions/${id}`)).body).signals.length, 1);
  assert.equal((await api("POST", `/instructions/${early.instruction.id}/done`, { why: "cancelled" })).status, 200);
  assert.deepEqual(feed.watched, [pair.away, pair.home].sort());
  // the choice left to the ticket, with the most to lose named: what was set and why come back in the answer
  const chosen = JSON.parse((await api("POST", "/instructions", { ticket: "T-chosen", contract: laterPair.home, contracts: 100, paidCents: 50, protect: true, maxLossCents: 1500 })).body);
  assert.deepEqual([chosen.picked.stakeBack, chosen.picked.lossLimit, chosen.instruction.stakeBack.order.priceCents, chosen.instruction.lossLimit.atCents, chosen.instruction.lossLimit.maxLossCents], [true, 71.2, 67, 39, 1500]);
  assert.match(chosen.picked.why, /^Stake back and a loss limit at the most the customer will lose/);
  const plain = JSON.parse((await api("POST", "/instructions", { ...ASK, ticket: "T-plain", contract: laterPair.home })).body);
  assert.equal(plain.picked, undefined);
  for (const made of [chosen.instruction.id, plain.instruction.id]) assert.equal((await api("POST", `/instructions/${made}/done`, { why: "cancelled" })).status, 200);
  assert.deepEqual(feed.watched, [pair.away, pair.home].sort());

  // the fine record: the game in play, a line for each change, in its own folder; the replay's files are untouched
  assert.deepEqual(readFileSync(join(dir, "data", "fine", `${LIVE}.fine.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l).slice(0, 4)), [["f", "a", now + 1000, 6000], ["f", "h", now + 1000, 3800], ["f", "a", now + 4000, 2700]]);
  assert.deepEqual(readdirSync(join(dir, "data", "tape")).filter((f) => f.includes("fine")), []);
  const health = collector.health().standing as { partners: string[]; partnerApi: string; ticks: number; feed: { feed: string }; fine: { files: number; gamesInPlay: number; keepDays: number } };
  assert.deepEqual([health.partners, health.partnerApi, health.ticks, health.feed.feed, health.fine], [["pull: pull"], "on", 3, "by hand", { files: 1, linesThisRun: 3, gamesInPlay: 1, keepDays: 30 }]);
  assert.ok(!JSON.stringify(collector.health()).includes(PULL.key));

  // the engine's page, internal: the reader's key does not open it
  const page = (await call(collector, "GET", `/lockin/engine?k=${INTERNAL}`)).body;
  assert.equal((await call(collector, "GET", `/prospect/engine?k=${READER}`)).status, 404);
  assert.match(page, /<h1>Standing engine<\/h1>/);
  assert.match(page, /It holds no account and sends no order\./);
  assert.match(page, /Close at the loss limit/);
  assert.match(page, /\$25\.00 after the fee/);
  // a rule run over a finished game: by default the ticket the reader's page tells, A1, 100 at 50¢. Stake back at the 68¢ bid
  assert.match(page, /<h2 id="run">2 · Run one over a finished game<\/h2>/);
  const run = (await call(collector, "GET", `/lockin/engine?k=${INTERNAL}&run=${EVENT}%7Caway&n=100&paid=50&limit=50&back=1&hold=0`)).body;
  assert.match(run, /68¢/);
  assert.match(run, /78\.79/);
  // the same ticket with the limit alone: closed at the 25¢ bid, 100 contracts at 23¢ after the fee
  const limitOnly = (await call(collector, "GET", `/lockin/engine?k=${INTERNAL}&run=${EVENT}%7Caway&n=100&paid=50&limit=50&back=0&hold=0`)).body;
  assert.match(limitOnly, /\$23\.00/);
  // the wait is a choice in words, none by default, and with none nothing is set beside the run
  assert.match(limitOnly, /<label>Wait before closing<select name="hold"><option value="0" selected>none: the moment the price is there<\/option><option value="60">1 minute<\/option><option value="300">5 minutes<\/option><\/select><\/label>/);
  assert.ok(!limitOnly.includes("Hold, seconds") && !limitOnly.includes("<b>With no wait</b>"));
  assert.match(limitOnly, /It is the platform's setting, one for all its customers, and never a question for the customer\./);
  // a wait of 5 minutes on the same ticket: under the limit from the 25¢ bid at 60 min, closed at the next price, 10¢ at 90 min,
  // 100 at 8¢ after the fee. With no wait it was $23.00
  const waited = (await call(collector, "GET", `/lockin/engine?k=${INTERNAL}&run=${EVENT}%7Caway&n=100&paid=50&limit=50&back=0&hold=300`)).body;
  assert.match(waited, /<option value="300" selected>5 minutes<\/option>/);
  assert.match(waited, /once the price has stayed there 5 minutes\./);
  assert.match(waited, /the price is 10¢\. The engine signals: <b>close<\/b>, sell 100 at no less than 8¢\. Filled at the price that was there: <b>\$8\.00<\/b>/);
  assert.match(waited, /<b>With no wait<\/b> the ticket closes [^<]* into the game at 25¢ for \$23\.00, and ends the night at \$23\.00\./);
  // a wait that lets a dip pass: the home ticket, 100 at 40¢, is under its limit at the 22¢ bid 20 min in and above it at the
  // next price. With a minute's wait nothing is sent and it rides to the win; with none it was closed for $20.00
  const spared = (await call(collector, "GET", `/lockin/engine?k=${INTERNAL}&run=${EVENT}%7Chome&n=100&paid=40&limit=50&back=0&hold=60`)).body;
  assert.match(spared, /No rule was met on any price of the game\./);
  assert.match(spared, /<b>With no wait<\/b> the ticket closes 20 min into the game at 22¢ for \$20\.00, and ends the night at \$20\.00\./);
  assert.match(spared, /With the instruction: <b>\$100\.00<\/b>/);
  // a wait asked for by the address that is not one of the three is still shown as what it is
  assert.match((await call(collector, "GET", `/lockin/engine?k=${INTERNAL}&run=${EVENT}%7Caway&n=100&paid=50&limit=50&back=0&hold=45`)).body, /<option value="45" selected>45 seconds<\/option>/);
  assert.equal(recordWords({ fell: 67, won: 14, games: 79 }), "Of 100 retail tickets bought near this price, 67 fell to this limit and 14 of those went on to win (79 games).");
  assert.deepEqual([1, 45, 60, 300].map(waitWords), ["1 second", "45 seconds", "1 minute", "5 minutes"]);
  for (const html of [page, run, limitOnly, waited, spared]) for (const bad of ["—", "NaN", "undefined", "Infinity", PULL.key]) assert.ok(!html.includes(bad), `the engine page says "${bad}"`);

  // the page's own form: a demonstration instruction on the game in play, then stopped. No partner key is involved
  feed.tick({ symbol: pair.home, t: Date.now(), bid: 3800, bidQty: 50_000, ask: 3900, askQty: 50_000 });
  const posted = await call(collector, "POST", `/lockin/engine/set?k=${INTERNAL}`, { form: { game: "nba:WAS:IND:2026-11-12|home", n: "50", paid: "40", back: "1", limit: "50" } });
  assert.equal(posted.status, 303);
  assert.match(decodeURIComponent(posted.headers.location), /^\/lockin\/engine\?k=internal-key-0123456789&msg=Set on Indiana Pacers: 50 contracts at 40¢\./);
  const shown = (await call(collector, "GET", `/lockin/engine?k=${INTERNAL}`)).body;
  assert.match(shown, /demo · ticket demo /);
  const demoId = /name="id" value="(in_[A-Za-z0-9_-]+)"/.exec(shown)![1];
  assert.equal((await call(collector, "POST", `/lockin/engine/stop?k=${INTERNAL}`, { form: { id: demoId } })).status, 303);
  assert.match((await call(collector, "GET", `/lockin/engine?k=${INTERNAL}`)).body, /cancelled by the customer/);
  // a wrong key gets nothing from the form either
  assert.equal((await call(collector, "POST", `/lockin/engine/set?k=wrong`, { form: { game: "x" } })).status, 404);

  // the pages that carry it: the card says the ticket's level and the others, the brief says how it is run
  const brief = (await call(collector, "GET", `/lockin/brief?k=${INTERNAL}`)).body;
  assert.match(brief, /<h3>The loss limit by the price paid<\/h3>/);
  assert.match(brief, /<h3 id="pilot-data">The data to ask for in a pilot<\/h3>/);
  assert.match(brief, /<h3>Prices: what we read today, and what live money needs<\/h3>/);
  assert.match(brief, /href="\/lockin\/engine\?k=internal-key-0123456789">Standing engine<\/a>/);
  for (const bad of ["—", "NaN", "undefined", "Infinity"]) assert.ok(!brief.includes(bad), `the brief says "${bad}"`);
  const reader = (await call(collector, "GET", `/prospect?k=${READER}&game=${encodeURIComponent("nba:WAS:IND:2026-11-12|away")}&n=100&paid=50`)).body;
  assert.match(reader, /<h3>It is not the same ticket at every price<\/h3>/);
  // one game on the record: the band is shown with its tickets and no rate
  assert.match(reader, /<td class="lbl">40¢ to 59¢<\/td><td>50%<small>3 tickets<\/small><\/td><td colspan="2" class="dim">too few games yet for a rate<\/td><td>0%<\/td>/);
  // H3, bought at 90¢, can never take its stake back with a fifth left: that is arithmetic, and is said whatever the games
  assert.match(reader, /<td class="lbl">80¢ to 95¢<\/td><td>17%<small>1 ticket<\/small><\/td><td colspan="2" class="dim">too few games yet for a rate<\/td><td>100%<\/td>/);
  assert.match(reader, /<b>Loss limit:<\/b> if the price falls to 28¢, the ticket is closed for \$26\.00 and does not ride to \$0\.00\. A falling price can jump past it, and the ticket then closes for less\. The level is the customer's to pick: a third of what was paid is 19¢ and leaves \$17\.00, two thirds of what was paid is 36¢ and leaves \$34\.00\./);
  // what the reader's page holds back still holds
  const text = reader.replace(/<script>[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");
  for (const bad of [/\bsell\b/i, /\bsold\b/i, /\bbid\b/i, /\bwebhook\b/i, /\bsignal/i, /\bengine\b/i, /—/]) assert.ok(!bad.test(text), `the reader's page says ${bad}`);

  // a minute in which the board's first read does not answer: no game is on the board, and the contracts known stay known.
  // The game in play goes on being read and kept, a partner can still set a rule on it, and the page says why its list is empty
  boardDown = true;
  await collector.collectOnce();
  assert.deepEqual(feed.watched.filter((c) => c === pair.away || c === pair.home), [pair.away, pair.home].sort());
  assert.equal((JSON.parse((await api("GET", "/contracts")).body) as { contracts: unknown[] }).contracts.length, 4);
  feed.tick({ symbol: pair.away, t: Date.now(), bid: 2600, bidQty: 50_000, ask: 2700, askQty: 50_000 });
  assert.equal(readFileSync(join(dir, "data", "fine", `${LIVE}.fine.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as unknown[]).pop()![3], 2600);
  assert.equal((await api("POST", "/instructions", { ticket: "T-down", contract: pair.home, contracts: 10, paidCents: 60, stakeBack: true })).status, 201);
  const quiet = (await call(collector, "GET", `/lockin/engine?k=${INTERNAL}`)).body;
  assert.match(quiet, /The board of games was not read this minute, so there is none to pick here\. It is read again within a minute\. Rules already set go on being watched\./);
  assert.match(quiet, /Indiana Pacers to win · Washington Wizards at Indiana Pacers<small>pull · ticket T-down/);
  boardDown = false;
  await collector.collectOnce();
  // the form for a game on the board starts from a round ticket at the price now
  assert.match((await call(collector, "GET", `/lockin/engine?k=${INTERNAL}`)).body, /<select name="game">.*<\/select><\/label><label>Contracts<input name="n" value="100" inputmode="decimal" size="6"><\/label><label>Paid per contract, cents<input name="paid" value="" /);

  collector.stop();
  assert.equal(feed.started, false);
});

test("the settings: the partner API is off until partners are named, and the feed and the fine record can be turned off", () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-standing-env-"));
  const standing = (env: Record<string, string>) => sportsCollectorFromEnv({ SPORTS_VENUES_DATA_DIR: join(dir, String(Object.keys(env).length)), ...env }).health().standing as { partners: string[]; partnerApi: string; feed: unknown; fine: unknown };
  const off = standing({});
  assert.deepEqual([off.partners, off.partnerApi], [[], "off: SPORTS_STANDING_PARTNERS is not set"]);
  assert.match(String((off.feed as { feed: string }).feed), /read every 3s$/);
  assert.equal((off.fine as { keepDays: number }).keepDays, 30);
  const on = standing({ SPORTS_STANDING_PARTNERS: JSON.stringify([{ id: "acme", key: KEY, signalUrl: "https://acme.test/hook", secret: SECRET }]), SPORTS_STANDING_POLL_SEC: "2", SPORTS_STANDING_FINE_KEEP_DAYS: "7" });
  assert.deepEqual([on.partners, on.partnerApi, (on.fine as { keepDays: number }).keepDays], [["acme: webhook"], "on", 7]);
  assert.match(String((on.feed as { feed: string }).feed), /read every 2s$/);
  const bad = standing({ SPORTS_STANDING_PARTNERS: "[{", SPORTS_STANDING_FINE: "off", SPORTS_STANDING_FEED: "off" });
  assert.deepEqual([bad.partnerApi, bad.feed, bad.fine], ["off: SPORTS_STANDING_PARTNERS is not JSON", "off", "off"]);
});

test("the signal on the wire names the order and nothing of how its level was reached", () => {
  const ins = made({ contracts: 100, paidCents: 50, stakeBack: "signal", lossLimit: true }).instruction;
  const action = step(ins, tick(S + MIN, 27, 40_000), FEE).action!;
  const body = signalBody({ id: "sg_1", instruction: ins.id, partner: "acme", ticket: ins.ticket, contract: ins.contract, action, cancelResting: false, state: "pending", createdMs: S + MIN + 5, attempts: 0 });
  assert.deepEqual(Object.keys(body), ["signal", "instruction", "ticket", "contract", "action", "order", "cancelResting", "seen", "sentAt"]);
  assert.deepEqual(body.order, { side: "sell", contracts: "100.00", minPriceCents: 25, timeInForce: "immediate" });
  assert.equal(netBid(FEE, 2700), 2500);
});
