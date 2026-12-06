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
 * WHILE THE GAME IS ON (the member app in play, MEMBER_APP_IN_PLAY). A rule set before the game
 * keeps watching through it, and one can be set during it, on a position held or with a buy. The
 * levels, the hold and the order are the same. What differs is the venue: it holds an order placed
 * during a game for the market's in-play delay before it can match, so the order rests that long
 * past the usual wait (the worker's memberOrderOptsFor), and a price that moved under it in those
 * seconds fills nothing through no fault of the level. So during a game a rule ends after six
 * orders that filled nothing, not three (`ruleMaxTries`); each is still one line on the record.
 * The watch does not wait on an order the venue is holding: the next read of every other rule
 * goes on while it rests, and the rule whose order is out is left alone until it comes back (the
 * worker's memberRulesTick). None of this moves who keeps a payoff: the same order, to the same
 * bidders, for the same cash, so every line of the identity below stands as written.
 *
 * THE RECORD is an append-only file of events beside the lock ledgers (set, try, ran, ended);
 * the rules standing now are its replay. It carries the member's alias, the market and the
 * levels, never a token.
 *
 * A COMBINATION TICKET has no book: nothing rests on it, and the venue's firms price it only when
 * asked (memberCombo.ts), for the whole of what is held. So the two rules take another shape on it:
 *   stop loss    the first time the firms' cash out for the whole ticket is a set share of what
 *                it cost or less (the same shares), and stays there for the hold: the ticket is
 *                cashed out whole. The level is cash for the ticket, not a price.
 *   stake back   at the last pick. Once one pick is left and every other one has won, the service
 *                buys the other club in that last game, in the member's own account and from
 *                their own balance (memberCover.ts): the fewest contracts whose pay, less what
 *                they cost at the order's limit, is what the ticket cost. The ticket is not
 *                touched and rides. It is a buy, so it needs the balance to be there.
 * The firms are not asked on every read. The legs' own bids multiplied (`comboWorthOf`) say
 * roughly what a ticket is worth; only when that is within half again of the stop's level, or
 * cannot be told (a pick with no market under it, or no bid), is a cash out request kept open,
 * and then the firms' amount alone decides. The estimate is read in the firms' terms: they can
 * pay under the picks' prices multiplied, so it is scaled by what they last paid against it
 * (`comboWorthScaled`), and a stop with no amount read since the service started asks once. The accept carries a floor a twentieth under the
 * amount read (`comboFloorOf`): a stop takes what is there, not a price that fell away under it.
 * When the venue will not take the request at all (it is not pricing the ticket, its desk is busy)
 * the stop asks again after a wait that doubles to a minute (`comboStopRetryMs`), and after
 * three such asks in a row the row says the stop is waiting on a price: a stop that cannot be
 * priced cannot run, and the member is told so.
 * They are also asked once when a stop is set with no amount standing: a ticket cashes out for
 * less than it cost from the moment it is bought, so a level it is already at is refused at the
 * set (as on a single pick) and is never run the second it is asked for.
 * A STOP RUNS ONLY ON A FALL IT SAW. It is armed by the firms' amount standing OVER its level:
 * at the set when they have answered by then, else at the first amount read afterwards, and until
 * it is armed the firms are asked on every read whatever the picks' prices say. If that first
 * amount is already at the level or under it, the stop ends there and says so, and the ticket is
 * not cashed out: a stop is an instruction to get out on the way down, and one set on a ticket
 * already down there was set on a price the member never saw. A rule that was only the stop ends
 * (`stop_met`); one that is also stake back keeps the stake back and drops the stop
 * (`rule_stop_off`), since the member asked for two things and one of them still stands. The
 * arming is on the record (`rule_armed`), so a restart does not ask a stop that has fallen to
 * prove itself again.
 *
 * THE IDENTITY ON A COMBO, at each end. The ticket cost S and pays P if every pick wins.
 *   stop ran, the whole ticket cashed out to a firm for C, venue fee f:
 *     every pick wins   member  C - S - f        the firm  P - C       venue  f
 *     a pick misses     member  C - S - f        the firm  -C          venue  f
 *   stake back ran at the last pick, k of the other club bought for B, each paying 1, fee f:
 *     last pick wins    member  P - S - B - f    the sellers  B        venue  f
 *     last pick misses  member  k - S - B - f    the sellers  B - k    venue  f
 *   ours, always        0
 * The stop's lines sum to P - S and -S, the stake back's to P - S and -S: what the ticket pays
 * less what it cost, as with no rule. And k is sized so that k - B >= S at the order's limit: a
 * whole fill returns the stake when the last pick misses, less the venue's fee.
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
/** the same while the game is on: the venue holds each order for its in-play delay before it can match, so a miss is likelier and says less */
export const RULE_MAX_TRIES_LIVE = 6;
/** How many orders that fill nothing end a rule: three, six while the game is on. */
export const ruleMaxTries = (live: boolean): number => (live ? RULE_MAX_TRIES_LIVE : RULE_MAX_TRIES);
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

// ---------------------------------------------------------------------------
// a combination ticket
// ---------------------------------------------------------------------------

/** the legs' own prices must put a ticket within this of its stop's level before the firms are asked, whole percent of the level */
export const COMBO_STOP_NEAR_PERCENT = 150;
/** the accept's floor, whole percent of the amount the stop read */
export const COMBO_STOP_FLOOR_PERCENT = 95;

export interface ComboStopPlan {
  percent: RuleStopLevel;
  /** the firms' cash out for the whole ticket at or under which the stop runs, cents (down) */
  atCashCents: number;
}

/** The stop levels a ticket can have: each share of the cost that is a cent a contract or more. */
export function comboStopPlansOf(p: RulePosition): ComboStopPlan[] {
  const n = Math.floor(p.venueContracts);
  if (!(n >= 1) || !Number.isSafeInteger(p.costCents) || p.costCents <= 0) return [];
  const out: ComboStopPlan[] = [];
  for (const percent of RULE_STOP_LEVELS) {
    const atCashCents = divInt(p.costCents * percent, 100, "down");
    if (atCashCents >= n) out.push({ percent, atCashCents });
  }
  return out;
}

/** One pick of a ticket as the watch reads it: where it stands, and its market's best bid when it is still open. */
export interface ComboLegRead {
  state: "pending" | "live" | "won" | "lost" | "void";
  bidMicro: number | null;
  maxPriceMicro: number | null;
}

/**
 * Roughly what a ticket is worth, cents: what it pays times each open pick's best bid. 0 when a
 * pick has missed; null when an open pick has no bid to read. An estimate, only ever used to
 * decide whether to ask the firms: picks in one game move together, and a firm prices that.
 */
export function comboWorthOf(payoutCents: number, legs: ComboLegRead[]): number | null {
  if (legs.length === 0) return null;
  let worth = payoutCents;
  for (const l of legs) {
    if (l.state === "lost") return 0;
    if (l.state === "won" || l.state === "void") continue;
    if (l.bidMicro === null || l.maxPriceMicro === null || !(l.maxPriceMicro > 0) || l.bidMicro <= 0) return null;
    worth = mulDiv(worth, Math.min(l.bidMicro, l.maxPriceMicro), l.maxPriceMicro, "down");
  }
  return worth;
}

/** The firms' amount for a ticket beside the estimate it was read at. */
export interface ComboStopSeen {
  cashCents: number;
  worthCents: number;
}

/**
 * The estimate in the firms' own terms: scaled by what they last paid against it. Where firms pay
 * under the picks' prices multiplied, an estimate read as it stands would have a stop asked about
 * late, after the cash out is already under its level. Only ever scaled down: asking sooner is
 * the safe side. With nothing seen yet the estimate stands as it is.
 */
export const comboWorthScaled = (worthCents: number | null, seen: ComboStopSeen | null): number | null =>
  worthCents === null || !seen || !(seen.worthCents > 0) || seen.cashCents >= seen.worthCents ? worthCents : mulDiv(worthCents, Math.max(0, seen.cashCents), seen.worthCents, "down");

/** Whether the firms are asked: the estimate is within half again of the level, or there is none. */
export const comboStopNear = (stop: ComboStopPlan, worthCents: number | null): boolean => worthCents === null || worthCents * 100 <= stop.atCashCents * COMBO_STOP_NEAR_PERCENT;

/** A stop's first read of the firms' amount: over the level arms it; at the level or under it the stop was never above, and ends unrun. */
export const comboStopFirstRead = (stop: ComboStopPlan, cashCents: number): "armed" | "already_met" => (cashCents > stop.atCashCents ? "armed" : "already_met");

/**
 * One read of the firms' cash out against a ticket's stop: whether it runs now, and since when it
 * has been met without a break. Pure, like `ruleStep`. Only an armed stop is stepped.
 */
export function comboStopStep(stop: ComboStopPlan, cashCents: number, nowMs: number, underSinceMs: number | null, holdMs: number): { fire: boolean; underSinceMs: number | null } {
  if (cashCents > stop.atCashCents) return { fire: false, underSinceMs: null };
  const since = underSinceMs ?? nowMs;
  return { fire: nowMs - since >= holdMs, underSinceMs: since };
}

/** how long a ticket's stop waits before it asks the venue again after the venue would not price the ticket: doubled each time, to a minute */
export const COMBO_STOP_RETRY_MS = { first: 5_000, most: 60_000 } as const;
/** after this many asks in a row the venue would not take, the row says the stop is waiting on a price */
export const COMBO_STOP_WAITING_AFTER = 3;
/**
 * The wait before a ticket's stop asks again, after `misses` asks in a row that the venue would
 * not take (it is not pricing the ticket, its desk is busy, the read failed): 5 s, 10, 20,
 * 40, then a minute each time. A pause at a score clears in seconds and is asked about again at
 * once; a ticket the venue has stopped pricing is not asked about on every read for the rest of
 * its life, and a stop is never more than a minute from seeing the venue price the ticket again.
 * Both ends are our own setting, not a measurement: the venue publishes no limit on requests.
 */
export const comboStopRetryMs = (misses: number, firstMs: number = COMBO_STOP_RETRY_MS.first): number => {
  const n = Math.max(1, Math.floor(misses));
  return n > 16 ? COMBO_STOP_RETRY_MS.most : Math.min(COMBO_STOP_RETRY_MS.most, firstMs * 2 ** (n - 1));
};

/** The least the stop's accept takes for the ticket, cents: a twentieth under the amount it read, never under a cent. */
export const comboFloorOf = (cashCents: number): number => Math.max(1, divInt(cashCents * COMBO_STOP_FLOOR_PERCENT, 100, "down"));

export interface CoverOrder {
  /** whole venue contracts of the other club */
  contracts: number;
  /** the order's limit, venue cents a contract (up) */
  limitPriceCents: number;
  /** the most the order can cost, and what the contracts pay if the last pick misses, cents */
  maxCostCents: number;
  paysCents: number;
}

/**
 * Stake back at the last pick, the order: the fewest contracts k of the other club, no more than
 * `cap` (one for each dollar the ticket pays, memberCover.coverCapVenueContracts), with a limit
 * price L on the offers such that the offers up to L hold k and what k pay less k x L is the
 * stake or more. Null when no depth of the offers does it: the other club costs too much for the
 * ticket to return its stake (the last pick is the long shot), or the offers are too thin.
 */
export function coverOrderOf(asks: VenueLevel[], stakeCents: number, maxPriceMicro: number, cap: number): CoverOrder | null {
  if (!Number.isSafeInteger(stakeCents) || stakeCents <= 0 || !(maxPriceMicro > 0) || !(cap >= 1)) return null;
  let depth = 0;
  for (const l of asks) {
    const q = divInt(l.quantityMilli, MILLI_PER_CONTRACT, "down");
    const limit = divInt(l.priceMicro, MICRO_PER_CENT, "up");
    if (q <= 0 || limit <= 0) continue;
    depth += q;
    const edgeMicro = maxPriceMicro - limit * MICRO_PER_CENT;
    if (edgeMicro <= 0 || centsPerDollarOf(limit * MICRO_PER_CENT, maxPriceMicro, "up") > RULE_MAX_CENTS) return null;
    const k = divInt(stakeCents * MICRO_PER_CENT + edgeMicro - 1, edgeMicro, "down");
    // a higher price only asks for more contracts
    if (k > cap) return null;
    if (k <= depth) return { contracts: k, limitPriceCents: limit, maxCostCents: k * limit, paysCents: mulDiv(k, maxPriceMicro, MICRO_PER_CENT, "down") };
  }
  return null;
}

/** `cover` is stake back at a combo's last pick: a buy of the other club, not a close. */
export type RuleKind = "back" | "stop" | "cover";
export type RuleState = "watching" | "done" | "ended";
/** why a rule ended without running */
export type RuleEndWhy = "cancelled" | "replaced" | "locked" | "position_changed" | "game_over" | "not_filled" | "disconnected" | "terms" | "expired" | "balance" | "over_cap" | "stop_met";

export interface RuleRan {
  kind: RuleKind;
  at: string;
  /** venue contracts asked for and filled, and what the fills paid, cents (0 on a cover: it is a buy) */
  requestedContracts: number;
  filledContracts: number;
  cashCents: number;
  orderId: string | null;
  /** a cover: the club bought, what the fills cost and what they pay if the last pick misses, cents */
  side?: string;
  spentCents?: number;
  paysCents?: number;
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
  /**
   * a combination ticket's rule: its stop in cash for the whole ticket, stake back at the last pick, and when its first game
   * starts. `back` and `stop` are null on one. `armed` is the stop having seen the firms' amount over its level; it runs only then.
   */
  combo?: { stop: ComboStopPlan | null; lastPick: boolean; legs: number; firstStartIso: string | null; armed?: boolean };
  /** a ticket's stop that came off on its first read (the ticket was already at its level, `cashCents`) while the stake back stays */
  stopOff?: { at: string; cashCents: number };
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

/**
 * The parts of a rule for a ticket and this ask, or why not. `stops` says the venue cashes combos
 * out here; `lastPick` that the last pick can be covered on this ticket (every open pick is a
 * game with another club to buy, and more than one is still open); `cashCents` is the firms'
 * amount standing now, when there is one: a stop already met is refused, as on a single.
 */
export function comboRuleTermsFor(pos: RulePosition, ask: RuleAsk, can: { stops: boolean; lastPick: boolean; cashCents: number | null }): { ok: true; stop: ComboStopPlan | null; lastPick: boolean } | { ok: false; code: RuleSetRefusal } {
  if (ask.stakeBack && !can.lastPick) return { ok: false, code: "back_unavailable" };
  const stop = ask.stop === null || !can.stops ? null : (comboStopPlansOf(pos).find((s) => s.percent === ask.stop) ?? null);
  if (ask.stop !== null && !stop) return { ok: false, code: "stop_unavailable" };
  if (stop && can.cashCents !== null && can.cashCents <= stop.atCashCents) return { ok: false, code: "stop_met" };
  return { ok: true, stop, lastPick: ask.stakeBack };
}

// ---------------------------------------------------------------------------
// the record: an append-only file of events, replayed
// ---------------------------------------------------------------------------

export type MemberRuleEvent =
  | { type: "rule_set"; at: string; rule: MemberRule }
  | { type: "rule_armed"; at: string; id: string; cashCents: number }
  | { type: "rule_stop_off"; at: string; id: string; cashCents: number }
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
    else if (e.type === "rule_armed") {
      if (r.combo) r.combo = { ...r.combo, armed: true };
    } else if (e.type === "rule_stop_off") {
      if (r.combo?.stop && r.combo.lastPick) dropComboStop(r, e.at, e.cashCents);
    } else if (e.type === "rule_ran") {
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

function dropComboStop(r: MemberRule, at: string, cashCents: number): void {
  const { armed: _armed, ...rest } = r.combo!;
  r.combo = { ...rest, stop: null };
  r.stopOff = { at, cashCents };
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
  /** a rule that could not act on its last look (a cover the offers do not fund) is not looked at again before this */
  readonly notBefore = new Map<string, number>();
  /** each ticket stop's last read of the firms' amount, beside the estimate then; not kept across a restart, so a restart reads once again */
  readonly seen = new Map<string, ComboStopSeen>();
  /** a ticket's stop the venue would not price: how many asks in a row it would not take, and when the next may go (comboStopRetryMs); not kept across a restart */
  readonly unpriced = new Map<string, { misses: number; notBeforeMs: number }>();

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
  /** a ticket's stop saw the firms' amount over its level: from here it can run */
  armed(id: string, at: string, cashCents: number): MemberRule | null {
    const r = this.byId.get(id);
    if (!r || r.state !== "watching" || !r.combo?.stop) return null;
    if (r.combo.armed) return r;
    this.write({ type: "rule_armed", at, id, cashCents });
    r.combo = { ...r.combo, armed: true };
    return r;
  }
  /** a ticket's stop read the firms' amount for the first time already at its level: the stop comes off, the stake back stays */
  stopOff(id: string, at: string, cashCents: number): MemberRule | null {
    const r = this.byId.get(id);
    if (!r || r.state !== "watching" || !r.combo?.stop || !r.combo.lastPick || r.combo.armed) return null;
    this.write({ type: "rule_stop_off", at, id, cashCents });
    dropComboStop(r, at, cashCents);
    this.under.delete(id);
    this.seen.delete(id);
    this.unpriced.delete(id);
    return r;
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
    this.notBefore.delete(id);
    this.seen.delete(id);
    this.unpriced.delete(id);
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
    this.notBefore.delete(id);
    this.seen.delete(id);
    this.unpriced.delete(id);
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

/**
 * What can be set on a combination ticket, as the page draws it: the stop's levels in cash for the whole ticket, stake back at
 * the last pick, and the firms' cash out standing now (`nowCents`) when there is one, so a level is read against where the ticket is.
 */
export function comboRulePlanView(pos: RulePosition, can: { stops: boolean; lastPick: boolean; cashCents: number | null }) {
  return {
    combo: true,
    back: can.lastPick ? { lastPick: true, backCents: pos.costCents } : null,
    stops: (can.stops ? comboStopPlansOf(pos) : []).map((s) => ({ percent: s.percent, cashCents: s.atCashCents, ...(can.cashCents !== null && can.cashCents <= s.atCashCents ? { met: true } : {}) })),
    ...(can.stops && can.cashCents !== null ? { nowCents: can.cashCents } : {}),
  };
}

/** A rule as the page draws it: what is set, where it stands, what it did. */
export function ruleView(r: MemberRule) {
  const parts = r.combo
    ? { combo: true, back: r.combo.lastPick ? { lastPick: true, backCents: r.costCents } : null, stop: r.combo.stop ? { percent: r.combo.stop.percent, cashCents: r.combo.stop.atCashCents } : null }
    : { back: r.back ? { atCents: r.back.atCents, backCents: r.costCents } : null, stop: r.stop ? { percent: r.stop.percent, atCents: r.stop.atCents, aboutCents: r.stop.aboutCents } : null };
  return {
    id: r.id,
    state: r.state,
    setAt: r.setAt,
    ...parts,
    ...(r.ran
      ? { ran: { kind: r.ran.kind, at: r.ran.at, cashCents: r.ran.cashCents, filledContracts: r.ran.filledContracts, requestedContracts: r.ran.requestedContracts, ...(r.ran.kind === "cover" ? { side: r.ran.side ?? null, spentCents: r.ran.spentCents ?? 0, paysCents: r.ran.paysCents ?? 0 } : {}) } }
      : {}),
    ...(r.why ? { why: r.why } : {}),
    ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    ...(r.stopOff ? { stopOff: true } : {}),
  };
}
