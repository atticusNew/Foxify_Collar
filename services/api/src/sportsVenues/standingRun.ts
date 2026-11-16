/**
 * An instruction run over the prices of a finished game: a ticket bought before the start, the
 * rules set at that moment, what the engine would have called for and when, and how the ticket
 * ended with and without them. The fill is taken at the price that was there, as the replay
 * takes it. One sum for every record a game can come from (our own of Crypto.com's games, and
 * DraftKings' daily files), so a page of either shows the same thing.
 */

import type { FeeTerms } from "./analytics";
import { centsOf, netBid, stakeCharged } from "./lockMath";
import { INSTRUCTION_LIFE_MS, newInstruction, runOnPoints } from "./standing";
import { limitFactsOf, type ReplayCounts } from "./tapeReplay";

/** An instruction run over the bids of a finished game. */
export interface EngineRun {
  error?: string;
  label: string;
  team: string;
  startMs: number;
  contracts: number;
  paidCents: number;
  stakeCents: number;
  /** what was set, in the plan's own figures */
  back: { atCents: number; contracts: string; returnsCents: number } | null;
  limit: { percent: number; atCents: number; keepsCents: number } | null;
  holdSec: number;
  /** tickets bought near this price, of 100: how many fell to the limit, and how many of those went on to win */
  record?: { fell: number; won: number; games: number } | null;
  /** with a wait asked for: what no wait would have done, when that is a close at another moment */
  noWait?: { atMs: number; bidCents: number; cashCents: number; withCents: number } | null;
  /** what the engine did, or null when the game ended with no rule met */
  hit: { kind: "back" | "close"; atMs: number; bidCents: number; contracts: number; minPriceCents: number; cashCents: number } | null;
  won: boolean;
  winnerName: string | null;
  /** how the ticket ended held to the end, and with the instruction */
  heldCents: number;
  withCents: number;
  /** bids of this side the run went over */
  points: number;
}

/** One side of a finished game, as a run needs it. */
export interface FinishedSide {
  label: string;
  team: string;
  startMs: number;
  won: boolean;
  winnerName: string | null;
  /** the side's bids, oldest first: hundredths of a cent, hundredths of a contract */
  points: { t: number[]; bid: number[]; qty: number[] };
  /** what the last ticket bought before the start paid, cents; 0 when none was */
  paidCents: number;
}

export interface RunAsk {
  /** contracts, and cents paid for one; "" for the last price paid before the start */
  n: string;
  paid: string;
  /** the loss limit's level, percent of the stake; "0" for none */
  limit: string;
  back: boolean;
  /** the wait before a close, seconds */
  hold: string;
}

const RUN_PARTNER = "run";

export function runTicket(game: FinishedSide, ask: RunAsk, fee: FeeTerms, counts: ReplayCounts | null): EngineRun {
  const points = game.points;
  const paidCents = Number(ask.paid) > 0 ? Number(ask.paid) : game.paidCents;
  const holdSec = Math.min(600, Math.max(0, Math.round(Number(ask.hold) || 0)));
  const base: EngineRun = { label: game.label, team: game.team, startMs: game.startMs, contracts: 0, paidCents, stakeCents: 0, back: null, limit: null, holdSec, hit: null, won: game.won, winnerName: game.winnerName, heldCents: 0, withCents: 0, points: points.t.length };
  const made = newInstruction(
    { ticket: "run", contract: "RUN", contracts: ask.n, paidCents, stakeBack: ask.back ? "signal" : false, lossLimit: Number(ask.limit) || false },
    { id: "run", partner: RUN_PARTNER, nowMs: game.startMs - 1, fee, startMs: game.startMs, holdMs: holdSec * 1000 },
  );
  if ("error" in made) return { ...base, error: made.error };
  const ins = { ...made.instruction, untilMs: game.startMs + INSTRUCTION_LIFE_MS };
  const hit = runOnPoints(ins, points, fee);
  const cashOf = (h: NonNullable<typeof hit>): number => centsOf(h.action.sell * netBid(fee, h.action.bid), "down");
  const cash = hit ? cashOf(hit) : 0;
  const heldCents = base.won ? ins.qty : 0;
  const endOf = (h: NonNullable<typeof hit>): number => cashOf(h) + (base.won ? ins.qty - h.action.sell : 0);
  // with a wait asked for, the same ticket with none beside it: that is the whole of what a wait is
  const quick = holdSec > 0 && ins.limit ? runOnPoints({ ...ins, holdMs: 0 }, points, fee) : null;
  const facts = ins.limit && counts ? limitFactsOf(counts, ins.price, ins.limit.percent) : null;
  return {
    ...base,
    record: facts ? { fell: Math.round((facts.reached / facts.tickets) * 100), won: Math.round((facts.won / facts.tickets) * 100), games: facts.games } : null,
    noWait: quick && quick.action.kind === "close" && quick.action.atMs !== hit?.action.atMs ? { atMs: quick.action.atMs, bidCents: quick.action.bid / 100, cashCents: cashOf(quick), withCents: endOf(quick) } : null,
    contracts: ins.qty / 100,
    paidCents: ins.price / 100,
    stakeCents: centsOf(stakeCharged({ qty: ins.qty, price: ins.price }, fee), "up"),
    back: ins.back ? { atCents: ins.back.atBid / 100, contracts: (ins.back.sold / 100).toFixed(2), returnsCents: centsOf(ins.back.sold * netBid(fee, ins.back.atBid), "down") } : null,
    limit: ins.limit ? { percent: ins.limit.percent, atCents: ins.limit.atBid / 100, keepsCents: centsOf(ins.qty * netBid(fee, ins.limit.atBid), "down") } : null,
    hit: hit ? { kind: hit.action.kind, atMs: hit.action.atMs, bidCents: hit.action.bid / 100, contracts: hit.action.sell / 100, minPriceCents: hit.action.minPrice / 100, cashCents: cash } : null,
    heldCents,
    withCents: hit ? endOf(hit) : heldCents,
  };
}
