/**
 * MEMBER RULES: what a member sets once on a position in their own venue account, and the two
 * rules the service then runs for them (the standing instructions of sportsVenues/standing.ts,
 * on the member-app venue's own book and in its own units).
 *
 *   stake back   the first bid at which closing four fifths of the position or less returns
 *                everything it cost. What is left rides at no cost.
 *   stop loss    the first bid at which the whole position is worth a set share of what it cost
 *                or less (two thirds, half, a third): all of it is closed, so the ticket does not
 *                ride to $0.
 * Whichever runs first ends the rule: once the stake is back nothing is at risk, so the stop goes
 * with it.
 *
 * WHO DOES WHAT. This file decides and keeps the record; it never trades. The worker reads the
 * venue's book for each watched market every few seconds, as the member, and when a rule is met
 * it places the same order a tap places (memberSale.executeLimitOrder): one limit order in the
 * member's own account, a short wait, a cancel of whatever is left, the record written from the
 * venue's fills. So a rule runs with the page closed. The venue has no stop or trigger order of
 * its own, and an order resting on the book would hold the contracts the member may still want to
 * lock by hand, so neither rule rests anything at the venue.
 *
 * THE IDENTITY, at each end. N contracts cost S. Nobody of ours is in it: no counterparty, no
 * hedge, no capital, no take. The other side of every fill is whoever was bidding on the venue.
 *   stake back ran, k closed for cash C >= S, venue fee f on the fills:
 *     side wins    member  C + (N - k) x payout - S - f      bidders  k x payout - C      venue  f
 *     side loses   member  C - S - f                         bidders  -C                  venue  f
 *   stop ran, N closed for cash C:
 *     either way   member  C - S - f                         bidders  N x payout - C or -C    venue  f
 *   ours, always   0
 * In each line the member, the bidders and the venue sum to what the contracts themselves pay
 * less what they cost, exactly as with no rule at all: the rule moves the member's money between
 * the two ends and adds nothing and takes nothing (the test holds every line to it).
 *
 * WHAT "RETURNS THE STAKE" MEANS HERE. S is what the venue says the position cost (its average
 * open premium times the size). The order closes the fewest contracts k whose cash at the order's
 * own limit price covers S, so an order that fills whole returns S or more whatever the book did
 * in between. The venue's own fee on the fills, if it charges one, comes off that cash, as it
 * does on a lock by hand, and is written beside it when the fills carry it.
 *
 * THE RULE, read by read (`ruleStep`):
 *   - only a best bid from 5 to 95 cents of $1 counts; outside that the result is all but known;
 *   - stake back is met when some depth of the bids, at one limit price, covers S with no more
 *     than four fifths of the position;
 *   - the stop is met when the best bid is at or under its level AND the best offer is within
 *     10 cents of that bid. A one-sided or gapped book is not a price: a lone low bid on a thin
 *     market does not close a position;
 *   - the stop must stay met for `holdMs` without a break before the order goes (30 s unless set).
 * A stop is a level, not a promise: a price that jumps past it closes for less, and bids that
 * hold less than the position close only what they hold (the order asks for all of it).
 *
 * ONE RULE PER POSITION, set on the position as it stood. A lock by hand, a change of the
 * position's size, the game ending, a disconnect or three orders that filled nothing end it, and
 * the page says which. A fill of any size ends it too: the record is one lock per market.
 *
 * THE RECORD is an append-only file of events beside the lock ledgers (set, try, ran, ended);
 * the rules standing now are its replay. It carries the member's alias, the market and the
 * levels, never a token.
 *
 * THE NUMBERS ARE INTEGERS: whole venue contracts, whole cents, micro-dollars per contract. A
 * level that does not land on a cent goes against the member's figure: the stake-back price up,
 * the stop's price and what it keeps down.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { MICRO_PER_CENT, MILLI_PER_CONTRACT, divInt, mulDiv } from "./exactDecimal";
import { centsPerDollarOf, walkLevels, type VenueLevel } from "./memberSale";

/** the most of a position stake back closes, whole percent (tapeReplay.BACK_SHARE.live_back80) */
export const RULE_BACK_SHARE = 80;
/** the shares of the stake a stop may be set at, whole percent (tapeReplay.LIMIT_LEVELS) */
export const RULE_STOP_LEVELS = [67, 50, 33] as const;
export type RuleStopLevel = (typeof RULE_STOP_LEVELS)[number];
/** only a best bid in this range counts, cents of $1 (tapeReplay.LOCK_MIN_BID, LOCK_MAX_BID) */
export const RULE_MIN_CENTS = 5;
export const RULE_MAX_CENTS = 95;
/** how far under the bids seen a stop's order may fill, venue cents (standing.SIGNAL_SLACK) */
export const RULE_STOP_SLACK_CENTS = 2;
/** a stop needs the best offer within this of the best bid, cents of $1 */
export const RULE_STOP_MAX_SPREAD_CENTS = 10;
/** orders a rule may send that fill nothing before it ends */
export const RULE_MAX_TRIES = 3;
/** a rule stops watching this long after the scheduled start (standing.INSTRUCTION_LIFE_MS) */
export const RULE_LIFE_MS = 30 * 3_600_000;

export const MEMBER_RULES_ENV = "MEMBER_APP_RULES";

export interface MemberRuleSettings {
  on: boolean;
  /** how often the watched books are read, ms */
  tickMs: number;
  /** how long a stop must stay met before its order goes, ms */
  holdMs: number;
  /** rules one member may have standing at once */
  maxPerMember: number;
  notes: string[];
}

/**
 * On the venue's demo the rules are on unless MEMBER_APP_RULES says off. With real money they are
 * off until MEMBER_APP_RULES=1: an order placed with nobody at the page is switched on by name.
 * MEMBER_APP_RULES_TICK_MS (3000, at least 1000) and MEMBER_APP_RULES_HOLD_S (30) tune the watch.
 */
export function memberRulesFromEnv(env: NodeJS.ProcessEnv, demo: boolean): MemberRuleSettings {
  const raw = (env[MEMBER_RULES_ENV] ?? "").trim();
  const yes = /^(1|true|yes|on)$/i.test(raw);
  const no = /^(0|false|no|off)$/i.test(raw);
  const num = (v: string | undefined, dflt: number, min: number): number => {
    const n = Number(v);
    return v !== undefined && v.trim() !== "" && Number.isFinite(n) && n >= min ? Math.round(n) : dflt;
  };
  const notes: string[] = [];
  if (!yes && !no && !demo) notes.push(`rules (stake back, stop loss) are off on a real-money venue until ${MEMBER_RULES_ENV}=1`);
  return { on: yes || (!no && demo), tickMs: num(env.MEMBER_APP_RULES_TICK_MS, 3000, 1000), holdMs: num(env.MEMBER_APP_RULES_HOLD_S, 30, 0) * 1000, maxPerMember: 20, notes };
}

/** A position as a rule reads it: whole venue contracts, what they cost, what one pays. */
export interface RulePosition {
  venueContracts: number;
  costCents: number;
  maxPriceMicro: number;
}

export interface BackPlan {
  /** the most contracts the rule closes: four fifths of the position, down */
  mostContracts: number;
  /** the lowest price at which that many return the cost: venue cents a contract, and cents of $1 (both up) */
  atPriceCents: number;
  atCents: number;
  /** what comes back: the cost */
  backCents: number;
  /** contracts left riding when it runs at that price; more at a better one */
  rideContracts: number;
}

export interface StopPlan {
  percent: RuleStopLevel;
  /** the highest price at which the whole position is worth that share of the cost or less: micro-dollars a contract, and cents of $1 (down) */
  atPriceMicro: number;
  atCents: number;
  /** what closing all of it at that price returns, cents, down */
  aboutCents: number;
}

/** Stake back on this position, or null when no price up to 95 cents returns the cost with a fifth left riding. */
export function backPlanOf(p: RulePosition): BackPlan | null {
  const n = Math.floor(p.venueContracts);
  if (!(n >= 1) || !Number.isSafeInteger(p.costCents) || p.costCents <= 0 || !(p.maxPriceMicro > 0)) return null;
  const most = divInt(n * RULE_BACK_SHARE, 100, "down");
  if (most < 1) return null;
  const atPriceCents = divInt(p.costCents + most - 1, most, "down");
  const atCents = Math.max(RULE_MIN_CENTS, centsPerDollarOf(atPriceCents * MICRO_PER_CENT, p.maxPriceMicro, "up"));
  if (atCents > RULE_MAX_CENTS) return null;
  return { mostContracts: most, atPriceCents, atCents, backCents: p.costCents, rideContracts: n - most };
}

/** The stop levels this position can have: each share of the cost whose price is 5 cents of $1 or more. */
export function stopPlansOf(p: RulePosition): StopPlan[] {
  const n = Math.floor(p.venueContracts);
  if (!(n >= 1) || !Number.isSafeInteger(p.costCents) || p.costCents <= 0 || !(p.maxPriceMicro > 0)) return [];
  const out: StopPlan[] = [];
  for (const percent of RULE_STOP_LEVELS) {
    const keepCents = divInt(p.costCents * percent, 100, "down");
    const atPriceMicro = mulDiv(keepCents, MICRO_PER_CENT, n, "down");
    const atCents = centsPerDollarOf(atPriceMicro, p.maxPriceMicro, "down");
    if (atCents < RULE_MIN_CENTS || atCents > RULE_MAX_CENTS) continue;
    out.push({ percent, atPriceMicro, atCents, aboutCents: mulDiv(n, atPriceMicro, MICRO_PER_CENT, "down") });
  }
  return out;
}

export const rulePlanOf = (p: RulePosition): { back: BackPlan | null; stops: StopPlan[] } => ({ back: backPlanOf(p), stops: stopPlansOf(p) });

export type RuleKind = "back" | "stop";
export type RuleState = "watching" | "done" | "ended";
/** why a rule ended without running */
export type RuleEndWhy = "cancelled" | "replaced" | "locked" | "position_changed" | "game_over" | "not_filled" | "disconnected" | "terms" | "expired";

export interface RuleRan {
  kind: RuleKind;
  at: string;
  /** venue contracts asked for and filled, and what the fills paid, cents */
  requestedContracts: number;
  filledContracts: number;
  cashCents: number;
  orderId: string | null;
}

export interface MemberRule {
  id: string;
  /** the member's key on the service (their alias); never a token */
  member: string;
  /** the holder alias the lock ledger is kept under; null on the shared key */
  holder: string | null;
  ticker: string;
  marketId: string;
  sideName: string;
  eventTitle: string;
  eventTimeIso: string;
  /** the position as it stood when the rule was set: ours ($1 contracts), the venue's, what it cost, the entry */
  contracts: number;
  venueContracts: number;
  costCents: number;
  entryCents: number;
  maxPriceMicro: number;
  back: Pick<BackPlan, "mostContracts" | "atPriceCents" | "atCents"> | null;
  stop: StopPlan | null;
  state: RuleState;
  setAt: string;
  /** the watch ends here whatever happens */
  untilMs: number;
  /** orders sent that filled nothing */
  tries: number;
  ran?: RuleRan;
  why?: RuleEndWhy;
  endedAt?: string;
}

export interface RuleBook {
  /** best first, as memberSale.bidLevels and askLevels give them */
  bids: VenueLevel[];
  asks: VenueLevel[];
}

export interface RuleAction {
  kind: RuleKind;
  /** whole venue contracts the order asks for */
  contracts: number;
  /** the order's limit, venue cents a contract */
  limitPriceCents: number;
  /** the least a whole fill returns, cents */
  expectCents: number;
  /** the best bid the rule was met at, cents of $1 */
  bidCents: number;
}

/**
 * The stake-back order on these bids: the fewest contracts k, no more than `most`, with a limit
 * price L on the book such that the bids down to L hold k and k x L covers the cost. Null when no
 * depth of the book does it.
 */
export function backOrderOf(bids: VenueLevel[], costCents: number, most: number): Pick<RuleAction, "contracts" | "limitPriceCents" | "expectCents"> | null {
  let depth = 0;
  for (const l of bids) {
    const q = divInt(l.quantityMilli, MILLI_PER_CONTRACT, "down");
    const limit = divInt(l.priceMicro, MICRO_PER_CENT, "down");
    if (q <= 0 || limit <= 0) continue;
    depth += q;
    const k = divInt(costCents + limit - 1, limit, "down");
    // a lower price only asks for more contracts
    if (k > most) return null;
    if (k <= depth) return { contracts: k, limitPriceCents: limit, expectCents: k * limit };
  }
  return null;
}

/**
 * One read of the book against one rule: the order it calls for, if any, and since when the stop
 * has been met without a break. Pure: the caller keeps `underSinceMs` and sends the order.
 */
export function ruleStep(rule: Pick<MemberRule, "venueContracts" | "costCents" | "maxPriceMicro" | "back" | "stop">, book: RuleBook, nowMs: number, underSinceMs: number | null, holdMs: number): { action: RuleAction | null; underSinceMs: number | null; bidCents: number | null } {
  const best = book.bids[0];
  if (!best) return { action: null, underSinceMs: null, bidCents: null };
  const bidCents = centsPerDollarOf(best.priceMicro, rule.maxPriceMicro, "down");
  if (bidCents < RULE_MIN_CENTS || bidCents > RULE_MAX_CENTS) return { action: null, underSinceMs: null, bidCents };
  if (rule.back) {
    const order = backOrderOf(book.bids, rule.costCents, rule.back.mostContracts);
    if (order) return { action: { kind: "back", ...order, bidCents }, underSinceMs: null, bidCents };
  }
  if (rule.stop && best.priceMicro <= rule.stop.atPriceMicro) {
    const offer = book.asks[0];
    const twoSided = Boolean(offer) && centsPerDollarOf(offer.priceMicro - best.priceMicro, rule.maxPriceMicro, "up") <= RULE_STOP_MAX_SPREAD_CENTS;
    if (!twoSided) return { action: null, underSinceMs: null, bidCents };
    const since = underSinceMs ?? nowMs;
    if (nowMs - since < holdMs) return { action: null, underSinceMs: since, bidCents };
    const n = Math.floor(rule.venueContracts);
    const walk = walkLevels(book.bids, n);
    if (!walk) return { action: null, underSinceMs: since, bidCents };
    const limitPriceCents = Math.max(1, divInt(walk.worstPriceMicro, MICRO_PER_CENT, "down") - RULE_STOP_SLACK_CENTS);
    return { action: { kind: "stop", contracts: n, limitPriceCents, expectCents: divInt(walk.grossMicro, MICRO_PER_CENT, "down"), bidCents }, underSinceMs: since, bidCents };
  }
  return { action: null, underSinceMs: null, bidCents };
}

/** What a member asks for on a position: stake back on or off, a stop level or none. */
export interface RuleAsk {
  stakeBack: boolean;
  stop: RuleStopLevel | null;
}

/** The ask as sent by the page: `stakeBack` a boolean, `stop` one of the levels or null. Null when it is neither. */
export function parseRuleAsk(body: unknown): RuleAsk | null {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.stakeBack !== "boolean") return null;
  const stop = b.stop === null || b.stop === undefined ? null : Number(b.stop);
  if (stop !== null && !(RULE_STOP_LEVELS as readonly number[]).includes(stop)) return null;
  return { stakeBack: b.stakeBack, stop: stop as RuleStopLevel | null };
}

export type RuleSetRefusal = "back_unavailable" | "stop_unavailable" | "stop_met";

/**
 * The parts of a rule for this position and this ask, or why not. A stop whose level the bid is
 * already at or under is refused: it would close the position at once, under the level shown.
 */
export function ruleTermsFor(pos: RulePosition, ask: RuleAsk, bestBidMicro: number | null): { ok: true; back: MemberRule["back"]; stop: StopPlan | null } | { ok: false; code: RuleSetRefusal } {
  const plan = rulePlanOf(pos);
  if (ask.stakeBack && !plan.back) return { ok: false, code: "back_unavailable" };
  const stop = ask.stop === null ? null : (plan.stops.find((s) => s.percent === ask.stop) ?? null);
  if (ask.stop !== null && !stop) return { ok: false, code: "stop_unavailable" };
  if (stop && bestBidMicro !== null && bestBidMicro <= stop.atPriceMicro) return { ok: false, code: "stop_met" };
  const back = ask.stakeBack && plan.back ? { mostContracts: plan.back.mostContracts, atPriceCents: plan.back.atPriceCents, atCents: plan.back.atCents } : null;
  return { ok: true, back, stop };
}

// ---------------------------------------------------------------------------
// the record: an append-only file of events, replayed
// ---------------------------------------------------------------------------

export type MemberRuleEvent =
  | { type: "rule_set"; at: string; rule: MemberRule }
  | { type: "rule_try"; at: string; id: string; kind: RuleKind; contracts: number; limitPriceCents: number; note: string }
  | { type: "rule_ran"; at: string; id: string; ran: RuleRan }
  | { type: "rule_ended"; at: string; id: string; why: RuleEndWhy };

/** The rules as the events leave them, in the order they were set. An event for a rule never set, or after it ended, changes nothing. */
export function replayRuleEvents(events: MemberRuleEvent[]): MemberRule[] {
  const rules = new Map<string, MemberRule>();
  for (const e of events) {
    if (e.type === "rule_set") {
      if (e.rule && typeof e.rule.id === "string" && !rules.has(e.rule.id)) rules.set(e.rule.id, { ...e.rule, state: "watching", tries: 0 });
      continue;
    }
    const r = rules.get(e.id);
    if (!r || r.state !== "watching") continue;
    if (e.type === "rule_try") r.tries += 1;
    else if (e.type === "rule_ran") {
      r.state = "done";
      r.ran = e.ran;
      r.endedAt = e.at;
    } else {
      r.state = "ended";
      r.why = e.why;
      r.endedAt = e.at;
    }
  }
  return [...rules.values()];
}

function readRuleEvents(path: string): MemberRuleEvent[] {
  if (!existsSync(path)) return [];
  const out: MemberRuleEvent[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as MemberRuleEvent;
      if (e && typeof e === "object" && typeof e.type === "string") out.push(e);
    } catch {
      // an unreadable line is skipped, never fatal
    }
  }
  return out;
}

/**
 * The rules, in memory and on file. Every change is one appended line, written before the change
 * is made in memory, so what is acted on is always on the record. With no path nothing is kept
 * across a restart (the tests).
 */
export class MemberRuleStore {
  private readonly byId = new Map<string, MemberRule>();
  /** since when each rule's stop has been met without a break; not kept across a restart, so a restart starts the hold again */
  readonly under = new Map<string, number>();

  constructor(private readonly path: string | null) {
    if (path) for (const r of replayRuleEvents(readRuleEvents(path))) this.byId.set(r.id, r);
  }

  private write(e: MemberRuleEvent): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(e)}\n`, "utf8");
  }

  all(): MemberRule[] {
    return [...this.byId.values()];
  }
  watching(): MemberRule[] {
    return this.all().filter((r) => r.state === "watching");
  }
  get(id: string): MemberRule | null {
    return this.byId.get(id) ?? null;
  }
  /** the rule standing on this position, if one is */
  watchingOn(member: string, ticker: string): MemberRule | null {
    return this.watching().find((r) => r.member === member && r.ticker === ticker) ?? null;
  }
  /** the newest rule ever set on this position, standing or not */
  latestOn(member: string, ticker: string): MemberRule | null {
    let out: MemberRule | null = null;
    for (const r of this.byId.values()) if (r.member === member && r.ticker === ticker && (!out || r.setAt >= out.setAt)) out = r;
    return out;
  }

  set(rule: MemberRule): void {
    this.write({ type: "rule_set", at: rule.setAt, rule });
    this.byId.set(rule.id, { ...rule, state: "watching", tries: 0 });
  }
  tried(id: string, at: string, t: { kind: RuleKind; contracts: number; limitPriceCents: number; note: string }): MemberRule | null {
    const r = this.byId.get(id);
    if (!r || r.state !== "watching") return null;
    this.write({ type: "rule_try", at, id, ...t });
    r.tries += 1;
    return r;
  }
  ran(id: string, ran: RuleRan): MemberRule | null {
    const r = this.byId.get(id);
    if (!r || r.state !== "watching") return null;
    this.write({ type: "rule_ran", at: ran.at, id, ran });
    r.state = "done";
    r.ran = ran;
    r.endedAt = ran.at;
    this.under.delete(id);
    return r;
  }
  end(id: string, at: string, why: RuleEndWhy): MemberRule | null {
    const r = this.byId.get(id);
    if (!r || r.state !== "watching") return null;
    this.write({ type: "rule_ended", at, id, why });
    r.state = "ended";
    r.why = why;
    r.endedAt = at;
    this.under.delete(id);
    return r;
  }
}

// ---------------------------------------------------------------------------
// what the page is told
// ---------------------------------------------------------------------------

/** What can be set on a position, as the page draws it: prices in cents of $1, money in cents. `met` marks a stop the bid is already at. */
export function rulePlanView(pos: RulePosition, bestBidMicro: number | null) {
  const plan = rulePlanOf(pos);
  return {
    back: plan.back ? { atCents: plan.back.atCents, backCents: plan.back.backCents, rideContracts: plan.back.rideContracts } : null,
    stops: plan.stops.map((s) => ({ percent: s.percent, atCents: s.atCents, aboutCents: s.aboutCents, ...(bestBidMicro !== null && bestBidMicro <= s.atPriceMicro ? { met: true } : {}) })),
  };
}

/** A rule as the page draws it: what is set, where it stands, what it did. */
export function ruleView(r: MemberRule) {
  return {
    id: r.id,
    state: r.state,
    setAt: r.setAt,
    back: r.back ? { atCents: r.back.atCents, backCents: r.costCents } : null,
    stop: r.stop ? { percent: r.stop.percent, atCents: r.stop.atCents, aboutCents: r.stop.aboutCents } : null,
    ...(r.ran ? { ran: { kind: r.ran.kind, at: r.ran.at, cashCents: r.ran.cashCents, filledContracts: r.ran.filledContracts, requestedContracts: r.ran.requestedContracts } } : {}),
    ...(r.why ? { why: r.why } : {}),
    ...(r.endedAt ? { endedAt: r.endedAt } : {}),
  };
}
