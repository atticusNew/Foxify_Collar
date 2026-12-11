/**
 * STANDING INSTRUCTIONS: what a holder sets once on a ticket, and the rule that acts on it.
 *
 * Two things can be set, and both are the rules the replay measures on every ticket
 * (tapeReplay.ts, "what comes after the first lock"):
 *   stake back   the first bid at which selling four fifths of the position or less returns
 *                everything it cost. What is left rides at no cost.
 *   loss limit   the first bid at which the whole position is worth a set share of what it cost
 *                or less: all of it is sold and the ticket does not ride to $0.
 * Whichever comes first ends the instruction: once the stake is back nothing is at risk, so the
 * limit goes with it.
 *
 * WHAT TO SET is the customer's, and two asks make it easy to say. `protect` leaves the choice
 * to the ticket (`pickFor`): stake back wherever it can be reached, and a loss limit at half
 * from 20¢ paid. Under 20¢ a ticket falls to half of what it cost in most games (79 to 93 in
 * 100 on DraftKings' record of 4.9 million retail tickets, 74 to 87 on our own of Crypto.com's)
 * and the fee is a large part of what is left, so a limit there is the customer's to ask for.
 * `maxLossCents` or `maxLossPercent` is the most the customer will lose on the ticket: the
 * limit is put at the lowest price that still leaves the stake less that amount
 * (`maxLossLimit`). It is a level, not a promise: a price that jumps past it closes for less.
 *
 * WHO DOES WHAT. This file decides; it never trades. The partner (a broker's app, or the
 * exchange) holds the customer's account and sends every order.
 *   - Stake back is an ordinary sell order resting on the book (`mode: "rest"`): the partner
 *     places it when the instruction is set, at the price and size returned, and nobody has to
 *     watch for it. A partner that cannot rest an order asks for `mode: "signal"` and is told
 *     when to sell, the same way as for the limit.
 *   - The loss limit has no resting order behind it: something has to see the price fall. That
 *     is the one thing watched here. When the rule is met the partner is sent a signal (sell
 *     this many, now, at no less than this), executes it, and answers with what filled.
 *
 * THE RULE, bid by bid (`step`), is the replay's: only bids from 5¢ to 95¢ count (outside that
 * the result is all but known), only bids after the instruction was set and from the scheduled
 * start, and the first one that meets a rule is taken. `holdMs` is the one setting: how long the
 * bid must stay at or under the limit before the close is sent. At 0 the engine does exactly
 * what the replay counts.
 *
 * Units as lockMath.ts: quantities in hundredths of a contract, prices in hundredths of a cent.
 */

import type { FeeTerms } from "./analytics";
import { centsOf, limitNet, netBid, priceOf, quantityOf, stakeBackNet, stakeBackSold, stakeCharged, type Position } from "./lockMath";
import { planOf, type LockQuote, type PlanRecord } from "./lockNow";
import { BACK_SHARE, LIMIT_LEVELS, LIMIT_WITH_BACK, LOCK_MAX_BID, LOCK_MIN_BID } from "./tapeReplay";

export type BackMode = "rest" | "signal";
export type InstructionState = "armed" | "signalled" | "done" | "stopped";

export interface Instruction {
  id: string;
  partner: string;
  /** the partner's own name for the position: carried back on every signal, never read here */
  ticket: string;
  /** the exchange's symbol of the contract */
  contract: string;
  qty: number;
  price: number;
  setMs: number;
  /** bids count from here: the later of the moment after it was set and the scheduled start */
  fromMs: number;
  /** and to here: the game is over by then */
  untilMs: number;
  /** `net`: the least a bid must leave after the fee. `atBid` and `sold`: the resting order, the lowest whole-cent bid that meets it and what is sold there */
  back: { mode: BackMode; net: number; atBid: number; sold: number } | null;
  /**
   * `net`: the most a bid may leave after the fee. `atBid`: the highest whole-cent bid that meets
   * it. `percent`: the share of the stake the position is worth there. `maxLoss`: whole cents,
   * when the level is the most the customer said they would lose and not one of LIMIT_LEVELS
   */
  limit: { percent: number; net: number; atBid: number; maxLoss?: number } | null;
  holdMs: number;
  state: InstructionState;
  /** since when the bid has been at or under the limit without a break; null when it is not */
  underSinceMs: number | null;
  /** signals sent on it so far */
  signals: number;
  /** how it ended, in words */
  why?: string;
  endedMs?: number;
  /** the last bid acted on or passed over, for the page */
  lastBid?: number;
  lastMs?: number;
}

export interface Tick {
  t: number;
  bid: number;
  bidQty: number;
}

export interface Action {
  kind: "back" | "close";
  /** hundredths of a contract to sell */
  sell: number;
  /** the least to take for one contract, hundredths of a cent */
  minPrice: number;
  bid: number;
  bidQty: number;
  atMs: number;
  /** the bid after the fee the rule needed: at least this for stake back, at most this for the limit */
  level: number;
}

/** how far under the bid seen the partner may fill: a moving book should not leave the order unfilled for a cent or two */
export const SIGNAL_SLACK = 200;
/** `protect` sets a loss limit on a ticket bought at this price or more, hundredths of a cent */
export const PICK_LIMIT_FROM = 2_000;
/** the most a customer may say they will lose on a ticket, as a share of what it cost, percent */
export const MAX_LOSS_SHARE = { from: 10, to: 90 } as const;
const MICRO_PER_CENT = 10_000;
/** an instruction stops watching this long after the scheduled start (or after it was set, when the start is not known) */
export const INSTRUCTION_LIFE_MS = 30 * 3_600_000;

export interface InstructionAsk {
  ticket?: unknown;
  contract?: unknown;
  contracts?: unknown;
  paidCents?: unknown;
  /** true or "rest": the partner rests the order. "signal": the engine says when. Absent or false: not set */
  stakeBack?: unknown;
  /** true: half the stake. A number: one of LIMIT_LEVELS. Absent or false: not set */
  lossLimit?: unknown;
  /** true: what fits the ticket is chosen for it (`pickFor`). `stakeBack` may still name the mode; `lossLimit` is left out */
  protect?: unknown;
  /** the most the customer will lose on the ticket, in whole cents or as a share of what it cost: one of the two, in place of `lossLimit` */
  maxLossCents?: unknown;
  maxLossPercent?: unknown;
}

/** What `protect` chose for a ticket, and why, in words a customer can be shown. */
export interface Picked {
  stakeBack: boolean;
  /** the share of the stake the limit closes at, percent; null when no limit is set */
  lossLimit: number | null;
  why: string;
}

export interface InstructionContext {
  id: string;
  partner: string;
  nowMs: number;
  fee: FeeTerms;
  /** the game's scheduled start when it is known */
  startMs?: number | null;
  holdMs?: number;
  /** how the partner takes stake back when the ask says only `true` */
  backMode?: BackMode;
  record?: PlanRecord;
  /** the best bid just seen on the contract, when the game is in play and the feed has one */
  bidNow?: number | null;
}

/** Hundredths of a cent as cents, in words. */
const centsWords = (p: number): string => `${Math.round(p) / 100}¢`;

const CONTRACT = /^[A-Za-z0-9._-]{1,120}$/;
const given = (v: unknown): boolean => v !== undefined && v !== null && v !== false && v !== "";

/**
 * What `protect` sets on a ticket with no more said: stake back when a price up to 95¢ returns
 * the stake with a fifth of the position left, and a loss limit at half from PICK_LIMIT_FROM
 * paid, or at any price when stake back is out of reach.
 */
export function pickFor(pos: Position, plan: NonNullable<LockQuote["plan"]>): { back: boolean; limit: number | null } {
  const back = plan.back !== null;
  return { back, limit: plan.limit && (pos.price >= PICK_LIMIT_FROM || !back) ? plan.limit.percent : null };
}

/**
 * The loss limit for "lose no more than this": the lowest whole-cent bid from 5¢ that leaves
 * the whole position worth the stake less `lossMicro` or more. Closed at that bid the ticket
 * loses the amount named or a little less; a bid that jumps under it loses more. "under": the
 * level is under 5¢. "over": it is at or over the price paid, because the fee to open and to
 * close already costs that much, and a limit there would close the ticket at once.
 */
export function maxLossLimit(pos: Position, fee: FeeTerms, lossMicro: number): { percent: number; net: number; atBid: number } | "under" | "over" {
  const stake = stakeCharged(pos, fee);
  const keep = stake - lossMicro;
  const worth = (bid: number): number => pos.qty * Math.max(0, netBid(fee, bid));
  if (worth(LOCK_MIN_BID - 100) >= keep) return "under";
  for (let bid = LOCK_MIN_BID; bid <= LOCK_MAX_BID && bid < pos.price; bid += 100) {
    if (worth(bid) >= keep) return { percent: Math.round((worth(bid) / stake) * 1000) / 10, net: netBid(fee, bid), atBid: bid };
  }
  return "over";
}

/**
 * An instruction from what a partner asks for, with the plan it answers: or what is wrong with
 * the ask, in words. A part that cannot be had on this ticket (stake back on one bought too
 * high) is left out and said in `notes`; an ask that leaves nothing set is refused.
 */
export function newInstruction(ask: InstructionAsk, ctx: InstructionContext): { instruction: Instruction; plan: NonNullable<LockQuote["plan"]>; notes: string[]; picked?: Picked } | { error: string } {
  const ticket = typeof ask.ticket === "string" ? ask.ticket.trim() : "";
  if (!ticket || ticket.length > 120) return { error: "ticket: the partner's own id for the position, 1 to 120 characters" };
  const contract = typeof ask.contract === "string" ? ask.contract.trim() : "";
  if (!CONTRACT.test(contract)) return { error: "contract: the exchange's symbol of the contract" };
  const qty = quantityOf(ask.contracts as number | string);
  if (!qty) return { error: "contracts: how many are held, more than 0" };
  const paid = Number(ask.paidCents);
  if (!(Number.isFinite(paid) && paid > 0 && paid < 100)) return { error: "paidCents: what was paid for one contract, in cents, between 0 and 100" };
  const pos: Position = { qty, price: priceOf(Math.round(paid * 100) / 100) };
  const protect = ask.protect === true;
  if (ask.protect !== undefined && typeof ask.protect !== "boolean") return { error: "protect: true to have what fits the ticket chosen for it" };
  const named = ask.stakeBack === true || ask.stakeBack === "rest" || ask.stakeBack === "signal";
  if (ask.stakeBack !== undefined && ask.stakeBack !== false && !named) return { error: 'stakeBack: true, "rest" or "signal"' };
  if (protect && ask.stakeBack === false) return { error: "protect chooses stake back for the ticket: leave stakeBack out, or name its mode" };
  if (given(ask.maxLossCents) && given(ask.maxLossPercent)) return { error: "maxLossCents or maxLossPercent, not both" };
  const most = given(ask.maxLossCents) || given(ask.maxLossPercent);
  if (given(ask.lossLimit) && (protect || most)) return { error: `lossLimit: leave it out with ${protect ? "protect" : "a most to lose"}. The level is ${most ? "the amount named" : "chosen for the ticket"}` };
  const percent = !given(ask.lossLimit) ? null : ask.lossLimit === true ? LIMIT_WITH_BACK : Number(ask.lossLimit);
  if (percent !== null && !LIMIT_LEVELS.includes(percent)) return { error: `lossLimit: true, or one of ${LIMIT_LEVELS.join(", ")} (the share of the stake, percent, at which the ticket is closed)` };
  const stake = stakeCharged(pos, ctx.fee);
  let lossMicro: number | null = null;
  if (most) {
    const raw = Number(given(ask.maxLossCents) ? ask.maxLossCents : ask.maxLossPercent);
    lossMicro = given(ask.maxLossCents) ? Math.round(raw) * MICRO_PER_CENT : Math.round((stake * raw) / 100);
    const from = centsOf((stake * MAX_LOSS_SHARE.from) / 100, "up");
    const to = centsOf((stake * MAX_LOSS_SHARE.to) / 100, "down");
    // a share is held to the range as it was given: rounded to money first, 10% of an odd stake would fall a hair short
    const inRange = given(ask.maxLossCents) ? lossMicro >= from * MICRO_PER_CENT && lossMicro <= to * MICRO_PER_CENT : raw >= MAX_LOSS_SHARE.from && raw <= MAX_LOSS_SHARE.to;
    if (!(Number.isFinite(raw) && inRange)) {
      return { error: `${given(ask.maxLossCents) ? "maxLossCents" : "maxLossPercent"}: the most to lose on this ticket, from ${MAX_LOSS_SHARE.from}% to ${MAX_LOSS_SHARE.to}% of the ${centsOf(stake, "up")} cents it cost (${from} to ${to} cents)` };
    }
  }
  if (!protect && !named && percent === null && lossMicro === null) return { error: "nothing to set: ask for protect, stakeBack, lossLimit or a most to lose" };

  const plan = planOf(pos, ctx.fee, ctx.record);
  const choice = protect ? pickFor(pos, plan) : null;
  const wantBack = choice ? choice.back : named;
  const level = lossMicro !== null ? null : choice ? choice.limit : percent;
  const notes: string[] = [];
  let back: Instruction["back"] = null;
  if (wantBack) {
    const net = stakeBackNet(pos, ctx.fee, BACK_SHARE.live_back80);
    const atBid = plan.back ? priceOf(plan.back.atCents) : 0;
    const sold = atBid ? stakeBackSold(pos, netBid(ctx.fee, atBid), ctx.fee) : null;
    if (net !== null && sold !== null) back = { mode: ask.stakeBack === "signal" || ask.stakeBack === "rest" ? ask.stakeBack : (ctx.backMode ?? "rest"), net, atBid, sold };
    else notes.push("Stake back is not set: no price up to 95¢ returns what was paid with a fifth of the position left.");
  }
  let limit: Instruction["limit"] = null;
  const bid = ctx.bidNow ?? 0;
  // A limit already met would close the ticket at once, well under the level the customer was shown.
  const metNow = (net: number): boolean => bid >= LOCK_MIN_BID && netBid(ctx.fee, bid) <= net;
  if (lossMicro !== null) {
    const at = maxLossLimit(pos, ctx.fee, lossMicro);
    if (at === "under") notes.push("The loss limit is not set: with that much to lose the price would be under 5¢.");
    else if (at === "over") notes.push("The loss limit is not set: with the fee to open and to close, the ticket is already that far down at the price paid.");
    else if (metNow(at.net)) notes.push(`The loss limit is not set: the price now, ${centsWords(bid)}, is already at or under its level, ${at.atBid / 100}¢.`);
    else limit = { ...at, maxLoss: Math.round(lossMicro / MICRO_PER_CENT) };
  } else if (level !== null) {
    const at = plan.limits.find((l) => l.percent === level);
    const net = at ? limitNet(pos, ctx.fee, level) : 0;
    if (at && metNow(net)) notes.push(`The loss limit is not set: the price now, ${centsWords(bid)}, is already at or under its level, ${at.atCents}¢.`);
    else if (at) limit = { percent: level, net, atBid: priceOf(at.atCents) };
    else notes.push(`The loss limit is not set: at ${level}% of what was paid the price would be under 5¢.`);
  }
  if (protect && !back && !limit && !notes.length) notes.push("Nothing fits this ticket: the stake cannot come back with part of the position left, and a loss limit's price would be under 5¢.");
  if (!back && !limit) return { error: notes.join(" ") };
  const start = Number.isFinite(ctx.startMs) ? (ctx.startMs as number) : null;
  return {
    instruction: {
      id: ctx.id,
      partner: ctx.partner,
      ticket,
      contract,
      qty,
      price: pos.price,
      setMs: ctx.nowMs,
      fromMs: Math.max(ctx.nowMs + 1, start ?? 0),
      untilMs: Math.max(ctx.nowMs, start ?? ctx.nowMs) + INSTRUCTION_LIFE_MS,
      back,
      limit,
      holdMs: Math.max(0, Math.round(ctx.holdMs ?? 0)),
      state: "armed",
      underSinceMs: null,
      signals: 0,
    },
    plan,
    notes,
    ...(protect ? { picked: pickedOf(pos, back, limit, lossMicro !== null) } : {}),
  };
}

/** What was chosen for the ticket, as it stands once set, and the reason in a sentence. */
function pickedOf(pos: Position, back: Instruction["back"], limit: Instruction["limit"], named: boolean): Picked {
  const level = limit ? (limit.maxLoss !== undefined ? "a loss limit at the most the customer will lose" : "a loss limit at half of what was paid") : "";
  const why = back && limit
    ? `Stake back and ${level}: this ticket can have both, and whichever comes first ends it.`
    : back
      ? pos.price < PICK_LIMIT_FROM && !named
        ? `Stake back alone: a ticket bought under ${PICK_LIMIT_FROM / 100}¢ falls to half of what was paid in most games, and the fee takes a large part of what is left. A loss limit is set on it when the customer names the most to lose.`
        : "Stake back alone: the loss limit could not be set on this ticket."
      : `${level.charAt(0).toUpperCase()}${level.slice(1)} alone: the stake cannot come back on a ticket bought at this price with part of the position left riding.`;
  return { stakeBack: !!back, lossLimit: limit ? limit.percent : null, why };
}

/**
 * One bid against one instruction: the action it calls for, if any, and since when the bid has
 * been under the limit. Pure: the caller keeps `underSinceMs` and changes the state.
 */
export function step(ins: Instruction, tick: Tick, fee: FeeTerms): { action: Action | null; underSinceMs: number | null } {
  const idle = { action: null, underSinceMs: ins.underSinceMs };
  if (ins.state !== "armed" || tick.t < ins.fromMs || tick.t > ins.untilMs) return idle;
  if (tick.bid < LOCK_MIN_BID || tick.bid > LOCK_MAX_BID) return idle;
  const net = netBid(fee, tick.bid);
  const pos: Position = { qty: ins.qty, price: ins.price };
  const at = (kind: Action["kind"], sell: number, level: number): Action => ({ kind, sell, minPrice: Math.max(LOCK_MIN_BID, tick.bid - SIGNAL_SLACK), bid: tick.bid, bidQty: tick.bidQty, atMs: tick.t, level });
  if (ins.back && ins.back.mode === "signal" && net >= ins.back.net) {
    const sell = stakeBackSold(pos, net, fee);
    if (sell !== null) return { action: at("back", sell, ins.back.net), underSinceMs: null };
  }
  if (ins.limit && ins.limit.net > 0 && net <= ins.limit.net) {
    const since = ins.underSinceMs ?? tick.t;
    return { action: tick.t - since >= ins.holdMs ? at("close", ins.qty, ins.limit.net) : null, underSinceMs: since };
  }
  return { action: null, underSinceMs: null };
}

/**
 * The instruction over the bids of a finished game, oldest first: the first action it calls
 * for and the index of its bid, or null when the game ends with none. What the engine would
 * have done, with the fill taken at the bid that was there, as the replay takes it.
 */
export function runOnPoints(ins: Instruction, points: { t: number[]; bid: number[]; qty: number[] }, fee: FeeTerms): { action: Action; index: number } | null {
  let under = ins.underSinceMs;
  for (let i = 0; i < points.t.length; i += 1) {
    const r = step({ ...ins, underSinceMs: under }, { t: points.t[i], bid: points.bid[i], bidQty: points.qty[i] }, fee);
    under = r.underSinceMs;
    if (r.action) return { action: r.action, index: i };
  }
  return null;
}

// ---------------------------------------------------------------------------
// the signal and its answer
// ---------------------------------------------------------------------------

export type SignalState = "pending" | "sent" | "done" | "rejected" | "unanswered";

export interface Signal {
  id: string;
  instruction: string;
  partner: string;
  ticket: string;
  contract: string;
  action: Action;
  /** a stake-back order rests with the partner and holds the contracts: it is cancelled before a close is sent */
  cancelResting: boolean;
  state: SignalState;
  createdMs: number;
  attempts: number;
  answeredMs?: number;
  /** what the partner said filled: hundredths of a contract, and the price of one, hundredths of a cent */
  filled?: number;
  price?: number;
  note?: string;
}

/** The signal as the partner receives it: its own ticket id, the order to send, and what was seen. */
export function signalBody(s: Signal): Record<string, unknown> {
  const a = s.action;
  return {
    signal: s.id,
    instruction: s.instruction,
    ticket: s.ticket,
    contract: s.contract,
    action: a.kind === "close" ? "close" : "take_stake_back",
    order: { side: "sell", contracts: (a.sell / 100).toFixed(2), minPriceCents: a.minPrice / 100, timeInForce: "immediate" },
    cancelResting: s.cancelResting,
    seen: { bidCents: a.bid / 100, bidContracts: a.bidQty / 100, at: new Date(a.atMs).toISOString() },
    sentAt: new Date(s.createdMs).toISOString(),
  };
}

export interface SignalAnswer {
  filled?: unknown;
  priceCents?: unknown;
  rejected?: unknown;
  retry?: unknown;
}

/**
 * What a partner's answer does to the signal and its instruction. The engine works on the
 * position it was told: a fill of the whole order ends the instruction, no fill arms it again,
 * and a part fill stops it, to be set again on what is left.
 */
export function applyAnswer(ins: Instruction, sig: Signal, answer: SignalAnswer, nowMs: number, maxSignals: number): void {
  sig.answeredMs = nowMs;
  const end = (state: InstructionState, why: string): void => {
    ins.state = state;
    ins.why = why;
    ins.endedMs = nowMs;
  };
  const again = (why: string): void => {
    if (ins.signals >= maxSignals) end("stopped", `${why}; ${ins.signals} signals sent without a fill`);
    else {
      ins.state = "armed";
      ins.underSinceMs = null;
    }
  };
  if (typeof answer.rejected === "string" || answer.rejected === true) {
    sig.state = "rejected";
    sig.note = String(answer.rejected === true ? "rejected" : answer.rejected).slice(0, 200);
    if (answer.retry === true) again(`the partner could not send the order (${sig.note})`);
    else end("stopped", `the partner refused the order: ${sig.note}`);
    return;
  }
  const filled = quantityOf(answer.filled as number | string);
  const cents = Number(answer.priceCents);
  sig.state = "done";
  sig.filled = filled;
  if (Number.isFinite(cents) && cents > 0 && cents < 100) sig.price = priceOf(cents);
  if (filled >= sig.action.sell) end("done", sig.action.kind === "close" ? "closed at the loss limit" : "the stake came back");
  else if (filled > 0) end("stopped", `part filled: ${(filled / 100).toFixed(2)} of ${(sig.action.sell / 100).toFixed(2)} contracts. Set it again on what is left.`);
  else again("nothing filled");
}

/** What a fill left after the exchange fee, whole cents down; null when the partner gave no price. */
export function fillCashCents(sig: Signal, fee: FeeTerms): number | null {
  return sig.filled && sig.price ? centsOf(sig.filled * netBid(fee, sig.price), "down") : null;
}

/** The instruction as a partner (and the page) reads it: money and prices in cents, sizes in contracts. */
export function instructionView(ins: Instruction, fee: FeeTerms): Record<string, unknown> {
  const pos: Position = { qty: ins.qty, price: ins.price };
  return {
    id: ins.id,
    ticket: ins.ticket,
    contract: ins.contract,
    contracts: ins.qty / 100,
    paidCents: ins.price / 100,
    stakeCents: centsOf(stakeCharged(pos, fee), "up"),
    state: ins.state,
    ...(ins.why ? { why: ins.why } : {}),
    setAt: new Date(ins.setMs).toISOString(),
    watchedFrom: new Date(ins.fromMs).toISOString(),
    watchedUntil: new Date(ins.untilMs).toISOString(),
    stakeBack: ins.back
      ? {
          mode: ins.back.mode,
          // the order to rest when the mode is "rest"; the first price the engine signals at when it is "signal"
          order: { side: "sell", contracts: (ins.back.sold / 100).toFixed(2), priceCents: ins.back.atBid / 100 },
          returnsCents: centsOf(ins.back.sold * netBid(fee, ins.back.atBid), "down"),
          ridesContracts: (ins.qty - ins.back.sold) / 100,
        }
      : null,
    lossLimit: ins.limit
      ? { percent: ins.limit.percent, atCents: ins.limit.atBid / 100, keepsCents: centsOf(ins.qty * netBid(fee, ins.limit.atBid), "down"), holdSeconds: ins.holdMs / 1000, ...(ins.limit.maxLoss !== undefined ? { maxLossCents: ins.limit.maxLoss } : {}) }
      : null,
  };
}
