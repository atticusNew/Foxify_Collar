/**
 * Lock in, replayed on combos that were really bought.
 *
 * Crypto.com's exchange makes a contract for each combo a customer asks for and prints every
 * trade in it with the taker's side (combosRecord.ts keeps them while they can be read). A
 * taker's buy on a combo is a real ticket: that many contracts, at that price, at that moment.
 * This file follows each one to its settlement and works out what the two standing rules would
 * have done. It is a pure function of the record.
 *
 * WHAT IS REAL AND WHAT IS ESTIMATED. The ticket, its picks, how each pick and the combo itself
 * settled, and every sale a holder really made are the exchange's own. What a holder would have
 * been offered for the ticket at a moment nobody asked is not on any record: a combo has no
 * resting book, it is sold by asking for a quote. So that price is estimated, the same way for
 * every ticket:
 *
 *   the quote = the picks' own best bids at that reading, multiplied together.
 *
 * A pick taken against (side SELL) counts for one dollar less its best offer; a pick that has
 * settled counts for what it settled at. A pick with no bid means no quote at that reading.
 *
 * That product is what the makers quote when the picks are in different games: across thousands
 * of real trades, purchases sit at the product of the picks' offers and sales at the product of
 * their bids. When picks share a game it is not: what happens to one says something about
 * another, the makers price that, and a real combo trades well away from the product (a player
 * to score 20 and the same player to score 25 is worth the second pick, not the two multiplied).
 * Real sales of such combos were far from the product once the games were on, by a factor of two
 * or more for tickets worth a few cents, and carrying a ticket's own purchase ratio forward did
 * no better. So:
 *
 *   the rules are replayed only on tickets whose picks are all in different games.
 *
 * Tickets whose picks share a game are counted for what happened to them (how they settled,
 * what their holders sold), and the report carries the check of the product for both kinds:
 * every real purchase over the product of its picks' offers at that minute, every real sale
 * over the product of their bids.
 *
 * THE TICKETS. Every taker buy on a combo, fills of one purchase (within a second) taken
 * together, held to settlement. Counted: a ticket bought after the record began, read within
 * three minutes of its purchase, whose last pick's game started at least five hours before the
 * record ends, and that has settled. That rule looks only at the schedule, never at how the
 * ticket did: a combo that lost on its first pick settles early, and counting whatever has
 * settled so far would count the losers first. For the same reason a ticket with a pick on a
 * season-long market (a future) is not counted: it would only ever settle early, as a loss.
 *
 * BREAKS IN THE RECORD. The keeper of Crypto.com's record (combosRecord.ts) has not always been
 * running: the machine it ran on stopped for minutes or hours at a time. Two readings more than
 * five minutes apart are a break. What a break does, and what is done about it:
 *
 *   A ticket bought during a break is not counted. Either its combo settled before the keeper
 *   came back and was never seen, or it was seen with no prices read at its purchase.
 *
 *   A ticket bought while the keeper ran is counted for how it settled whatever came after: the
 *   exchange's feed of settlements is read from where it was left, so nothing in it is missed.
 *   To keep the count blind to how a ticket did, the keeper must also have run for two minutes
 *   after the purchase: a ticket bought in the last seconds before a break is on the record only
 *   if its combo was still open when the keeper came back, which the losers less often are.
 *
 *   What needs the ticket followed minute by minute (what it could have been sold for, the two
 *   rules, and what its holder sold by hand) is worked out ONLY on tickets followed without a
 *   break, from the purchase to five hours after the last pick's game started. That, too, looks
 *   only at the schedule. A ticket followed across a break would have its rules act late, at
 *   whatever the price was when the keeper came back: stake back taken later is taken at a
 *   better price than a standing rule would have had, which flatters it. And a sale its holder
 *   made during the break is not on the record at all.
 *
 * NOT TICKETS. A purchase sold again within a minute for more than was paid. The tape has
 * hundreds, the same size both ways, seconds apart, a steady tenth or so higher, over and over on
 * the same combos: an automated account working between two prices, not a customer holding a
 * ticket. The purchase and the sale are both left out.
 *
 * THE RULES, the same as on a single contract (tapeReplay.ts), each set at purchase, on tickets
 * whose picks are all in different games:
 *   stake back   the fewest contracts whose sale returns everything the ticket cost, at the
 *                first quote where that is no more than 80% of the ticket; the rest rides.
 *   the limit    the whole ticket sold at the first quote at which it is worth half of what it
 *                cost or less.
 *   both         whichever comes first.
 * A quote counts from 1 cent to 99 cents. Stake back sells part of a ticket. The tape shows
 * holders doing that by hand (the report counts them), so it is something the exchange fills.
 *
 * FEES. The exchange's published fee on a combo, 0.07 x price x (1 - price) a contract, on the
 * purchase and on a sale before settlement; nothing at settlement.
 *
 * Money is whole micro-dollars (lockMath.ts): quantities in hundredths of a contract, prices in
 * hundredths of a cent.
 */

import type { FeeTerms } from "./analytics";
import { CRYPTOCOM_WEIGHTED_THETA } from "./cryptocomPublic";
import { PAYOUT, buyFee, limitNet, lockTerms, netBid, stakeBackNet, stakeBackSold, stakeCharged } from "./lockMath";

/** Raised whenever the arithmetic below changes: a shipped record of another version is not read. */
export const COMBO_REPLAY_VERSION = 2;

export const COMBO_FEE: FeeTerms = { theta: CRYPTOCOM_WEIGHTED_THETA };
export const COMBO_FEE_WORDS = "0.07 × price × (1 − price) a contract";
/** a quote counts between these, hundredths of a cent */
export const COMBO_MIN_QUOTE = 100;
export const COMBO_MAX_QUOTE = 9900;
/** stake back sells no more than this share of the ticket */
export const COMBO_BACK_SHARE = 80;
/** the limit: the ticket worth this share of its cost or less */
export const COMBO_LIMIT_PERCENT = 50;
/** fills this close together on one combo are one purchase, or one sale */
export const COMBO_FILL_GAP_MS = 1_000;
/** a ticket is followed when the picks were read this soon after it was bought */
export const COMBO_FOLLOW_WITHIN_MS = 3 * 60_000;
/** a ticket is over when its last pick's game started this long before the record ends */
export const COMBO_OVER_AFTER_MS = 5 * 3_600_000;
/** a purchase or a sale is set against the picks' prices of a reading no older than this */
export const COMBO_CHECK_WITHIN_MS = 2 * 60_000;
/** how long after stake back was first within reach it is looked at again, to see whether the chance was still there */
export const COMBO_BACK_OPEN_MS = 5 * 60_000;
/** a purchase sold again this soon, for more than was paid, is an automated round trip and not a ticket */
export const COMBO_TRIP_WITHIN_MS = 60_000;
/** two readings further apart than this are a break in the record: the keeper was not running */
export const COMBO_BREAK_MS = 5 * 60_000;
/** a ticket is counted when the keeper ran on, unbroken, this long after it was bought */
export const COMBO_SEEN_FOR_MS = 2 * 60_000;

export interface ComboLeg {
  symbol: string;
  /** taken against: it comes in when its contract settles at $0 */
  sell: boolean;
}
export interface ComboFill {
  atMs: number;
  /** hundredths of a cent */
  price: number;
  /** hundredths of a contract */
  qty: number;
  sell: boolean;
}
/** One pick's book as it was read: the reading each change was seen at, and the best bid and offer from then on, hundredths of a cent, 0 for none. */
export interface PickTicks {
  at: number[];
  bid: number[];
  ask: number[];
}
export interface PickName {
  name: string;
  /** the game it belongs to, as the exchange names it */
  event: string;
  league: string;
  /** the exchange's kind of market: "Game Line", "Player Prop", "Team Future" */
  market: string;
  startMs: number;
}
/** The record as the replay reads it. */
export interface ComboData {
  /** when each reading of the picks' books was taken, ms, ascending */
  readings: number[];
  ticks: Map<string, PickTicks>;
  combos: Map<string, ComboLeg[]>;
  /** each combo's trades, oldest first */
  trades: Map<string, ComboFill[]>;
  /** what a contract settled at, hundredths of a cent of the dollar it can pay, and when */
  settled: Map<string, { value: number; atMs: number }>;
  names: Map<string, PickName>;
}

export interface ComboTicket {
  combo: string;
  atMs: number;
  qty: number;
  /** what was paid a contract over its fills, hundredths of a cent, up */
  price: number;
}

/** A combo's taker buys as tickets: fills within `gapMs` of each other (a second), with no sale between, are one purchase. Exported for tests. */
export function ticketsOf(combo: string, fills: ComboFill[], gapMs = COMBO_FILL_GAP_MS): ComboTicket[] {
  const out: ComboTicket[] = [];
  let open: { atMs: number; lastMs: number; qty: number; cost: number } | null = null;
  const close = () => {
    if (open && open.qty > 0) out.push({ combo, atMs: open.atMs, qty: open.qty, price: Math.ceil(open.cost / open.qty - 1e-9) });
    open = null;
  };
  for (const f of fills) {
    if (f.sell || !(f.qty > 0) || !(f.price > 0)) {
      close();
      continue;
    }
    if (open && f.atMs - open.lastMs > gapMs) close();
    if (!open) open = { atMs: f.atMs, lastMs: f.atMs, qty: 0, cost: 0 };
    open.qty += f.qty;
    open.cost += f.qty * f.price;
    open.lastMs = f.atMs;
  }
  close();
  return out;
}

export interface ComboSale {
  atMs: number;
  qty: number;
  /** hundredths of a cent, over its fills, down */
  price: number;
  /** the ticket it is the size of, when there is one bought before it and not sold yet */
  ticket: ComboTicket | null;
}

/**
 * A combo's taker sales, fills within a second together, each set against the tickets bought
 * before it: a sale of exactly a ticket's contracts is that ticket sold whole. The tape names no
 * account, so the match is by size. Exported for tests.
 */
export function salesOf(fills: ComboFill[], tickets: ComboTicket[], gapMs = COMBO_FILL_GAP_MS): ComboSale[] {
  const sales: Array<{ atMs: number; lastMs: number; qty: number; cash: number }> = [];
  let open: (typeof sales)[number] | null = null;
  for (const f of fills) {
    if (!f.sell) {
      open = null;
      continue;
    }
    if (!open || f.atMs - open.lastMs > gapMs) {
      open = { atMs: f.atMs, lastMs: f.atMs, qty: 0, cash: 0 };
      sales.push(open);
    }
    open.qty += f.qty;
    open.cash += f.qty * f.price;
    open.lastMs = f.atMs;
  }
  const sold = new Set<ComboTicket>();
  return sales.map((s) => {
    // the latest ticket of that size: a holder who sells is more often the one who just bought
    let ticket: ComboTicket | null = null;
    for (const t of tickets) if (t.atMs <= s.atMs && t.qty === s.qty && !sold.has(t)) ticket = t;
    if (ticket) sold.add(ticket);
    return { atMs: s.atMs, qty: s.qty, price: Math.floor(s.cash / s.qty + 1e-9), ticket };
  });
}

/** The first reading taken after `ms`; readings.length when there is none. */
export function readingAfter(readings: number[], ms: number): number {
  let lo = 0;
  let hi = readings.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (readings[mid] > ms) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * For each reading, the last reading that follows it with no break between: no two readings in
 * a row more than `breakMs` apart. Exported for tests.
 */
export function unbrokenTo(readings: number[], breakMs = COMBO_BREAK_MS): number[] {
  const out = new Array<number>(readings.length);
  for (let i = readings.length - 1; i >= 0; i -= 1) out[i] = i + 1 < readings.length && readings[i + 1] - readings[i] <= breakMs ? out[i + 1] : i;
  return out;
}

/** The last change of a pick seen at or before reading `r`; -1 when it had not been read yet. */
function tickAt(t: PickTicks, r: number): number {
  let lo = 0;
  let hi = t.at.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t.at[mid] > r) hi = mid;
    else lo = mid + 1;
  }
  return lo - 1;
}

/**
 * The picks' prices multiplied together at reading `r`, as a share of $1: their bids (what a
 * holder selling would be set against) or their offers (what a buyer would). 0 when a pick has
 * settled at nothing; null when a pick that is still open has no such price, or was not read yet.
 */
export function comboProduct(data: ComboData, legs: ComboLeg[], r: number, side: "bid" | "offer"): number | null {
  let product = 1;
  const at = data.readings[r];
  for (const leg of legs) {
    const done = data.settled.get(leg.symbol);
    if (done && done.atMs <= at) {
      product *= leg.sell ? 1 - done.value / PAYOUT : done.value / PAYOUT;
      continue;
    }
    const ticks = data.ticks.get(leg.symbol);
    const i = ticks ? tickAt(ticks, r) : -1;
    if (!ticks || i < 0) return null;
    // a pick taken against is bought at a dollar less the bid and sold at a dollar less the offer
    const price = (side === "bid") !== leg.sell ? ticks.bid[i] : ticks.ask[i];
    if (!(price > 0 && price < PAYOUT)) return null;
    product *= leg.sell ? 1 - price / PAYOUT : price / PAYOUT;
  }
  return product;
}

/** The product as a quote: hundredths of a cent, down to the combo's tick of a tenth of a cent; 0 when there is none. */
const quoteOf = (product: number | null, sharePercent: number): number => (product === null || !(product > 0) ? 0 : Math.floor(product * sharePercent * 10 + 1e-9) * 10);

/** The estimated quote at reading `r`, hundredths of a cent; 0 when there is none. */
export function comboQuote(data: ComboData, legs: ComboLeg[], r: number, sharePercent = 100): number {
  return quoteOf(comboProduct(data, legs, r, "bid"), sharePercent);
}

/**
 * comboQuote for readings asked in order, each no earlier than the one before: every pick keeps
 * its place in its own record, so following a ticket through an evening is one pass.
 */
function quoteWalk(data: ComboData, legs: ComboLeg[], sharePercent: number): (r: number) => number {
  const view = legs.map((l) => ({ sell: l.sell, ticks: data.ticks.get(l.symbol), done: data.settled.get(l.symbol), i: -1 }));
  return (r) => {
    const at = data.readings[r];
    let product = 1;
    for (const v of view) {
      if (v.done && v.done.atMs <= at) {
        product *= v.sell ? 1 - v.done.value / PAYOUT : v.done.value / PAYOUT;
        continue;
      }
      const t = v.ticks;
      if (!t) return 0;
      while (v.i + 1 < t.at.length && t.at[v.i + 1] <= r) v.i += 1;
      if (v.i < 0) return 0;
      const price = v.sell ? t.ask[v.i] : t.bid[v.i];
      if (!(price > 0 && price < PAYOUT)) return 0;
      product *= v.sell ? 1 - price / PAYOUT : price / PAYOUT;
    }
    return quoteOf(product, sharePercent);
  };
}

/** What happened to a set of tickets, with nothing estimated. */
export interface ComboFacts {
  /** tickets, their contracts (hundredths) and what they cost with the fee (micro-dollars) */
  n: number;
  qty: number;
  stake: number;
  /** settled at $0, at $1, at a part between (a pick cancelled or tied) */
  zero: number;
  full: number;
  part: number;
  /** what they paid at settlement, held */
  hold: number;
}
export const emptyComboFacts = (): ComboFacts => ({ n: 0, qty: 0, stake: 0, zero: 0, full: 0, part: 0, hold: 0 });

/** The same, with what the estimated quote and the two rules add. */
export interface ComboTally extends ComboFacts {
  /** tickets with a quote at the first reading after they were bought: what they would have sold for there after the fee, and what they had cost */
  soonN: number;
  soonWorth: number;
  soonStake: number;
  /** a quote after the fee was over what a contract cost at some reading; of those, settled at $0 */
  ahead: number;
  zeroAhead: number;
  /** settled at $0 after a quote of twice what a contract cost or more */
  zeroDouble: number;
  /** stake back needs a quote over the highest that counts */
  noBack: number;
  /** stake back was reached; of those, the combo then settled at $0, and at $1 */
  back: number;
  backZero: number;
  backFull: number;
  /** of those: within five minutes a reading no longer returned the stake, so a holder who was not watching had missed it */
  backShut: number;
  /** the cash of those sales, and the contracts sold */
  backCash: number;
  backSold: number;
  /** of the ones that then settled at $0: what they had cost and the cash the sale left them */
  backZeroStake: number;
  backZeroCash: number;
  /** of the ones that then settled at $1: what the contracts sold would have paid over what they sold for */
  backFullGave: number;
  /** what every ticket ends with under the rule (a ticket the rule never touched ends as held), and the tickets that end with nothing */
  backEnd: number;
  backNothing: number;
  /** the limit closed the ticket; of those, the combo then settled at $0, and at $1 */
  limit: number;
  limitZero: number;
  limitFull: number;
  limitCash: number;
  limitZeroStake: number;
  limitZeroCash: number;
  limitFullGave: number;
  limitEnd: number;
  limitNothing: number;
  /** both set: stake back came first, the limit came first */
  bothBack: number;
  bothLimit: number;
  bothEnd: number;
  bothNothing: number;
}
export const emptyComboTally = (): ComboTally => ({ n: 0, qty: 0, stake: 0, zero: 0, full: 0, part: 0, hold: 0, soonN: 0, soonWorth: 0, soonStake: 0, ahead: 0, zeroAhead: 0, zeroDouble: 0, noBack: 0, back: 0, backZero: 0, backFull: 0, backShut: 0, backCash: 0, backSold: 0, backZeroStake: 0, backZeroCash: 0, backFullGave: 0, backEnd: 0, backNothing: 0, limit: 0, limitZero: 0, limitFull: 0, limitCash: 0, limitZeroStake: 0, limitZeroCash: 0, limitFullGave: 0, limitEnd: 0, limitNothing: 0, bothBack: 0, bothLimit: 0, bothEnd: 0, bothNothing: 0 });

/** What one rule did to one ticket: the reading, the quote, the contracts sold and the cash after the fee. */
export interface ComboAction {
  kind: "back" | "limit";
  atMs: number;
  quote: number;
  sold: number;
  cash: number;
}
export interface TicketRun {
  stake: number;
  /** what the ticket pays at settlement, held */
  hold: number;
  /** the best quote after the fee over the ticket's life, hundredths of a cent; 0 with none */
  best: number;
  /** the quote after the fee at the first reading after the purchase; 0 with none there */
  soon: number;
  noBack: boolean;
  back: ComboAction | null;
  /** stake back was reached and, within five minutes, a reading no longer returned the stake */
  backShut: boolean;
  limit: ComboAction | null;
  /** with both set, the one that came first */
  first: ComboAction | null;
}

/**
 * One ticket under the rules, from the first reading after it was bought to the combo's
 * settlement. `value` is what a contract settled at, hundredths of a cent.
 */
export function runComboTicket(data: ComboData, legs: ComboLeg[], ticket: ComboTicket, settledAtMs: number, value: number, fee: FeeTerms = COMBO_FEE, sharePercent = 100): TicketRun {
  const pos = { qty: ticket.qty, price: ticket.price };
  const stake = stakeCharged(pos, fee);
  const backLevel = stakeBackNet(pos, fee, COMBO_BACK_SHARE);
  const limitLevel = limitNet(pos, fee, COMBO_LIMIT_PERCENT);
  const noBack = backLevel === null || backLevel > netBid(fee, COMBO_MAX_QUOTE);
  let best = 0;
  let soon = 0;
  let back: ComboAction | null = null;
  let limit: ComboAction | null = null;
  let first: ComboAction | null = null;
  const quoteAt = quoteWalk(data, legs, sharePercent);
  const from = readingAfter(data.readings, ticket.atMs);
  for (let r = from; r < data.readings.length && data.readings[r] < settledAtMs; r += 1) {
    const quote = quoteAt(r);
    if (quote < COMBO_MIN_QUOTE || quote > COMBO_MAX_QUOTE) continue;
    const net = netBid(fee, quote);
    if (!(net > 0)) continue;
    if (r === from) soon = net;
    best = Math.max(best, net);
    if (!back && backLevel !== null && net >= backLevel) {
      const sold = stakeBackSold(pos, net, fee);
      const terms = sold === null ? null : lockTerms(pos, sold, quote, fee);
      if (terms) back = { kind: "back", atMs: data.readings[r], quote, sold: terms.sold, cash: terms.cash };
    }
    if (!limit && limitLevel > 0 && net <= limitLevel) {
      const terms = lockTerms(pos, pos.qty, quote, fee);
      if (terms) limit = { kind: "limit", atMs: data.readings[r], quote, sold: terms.sold, cash: terms.cash };
    }
    first ??= back ?? limit;
    if (back && limit) break;
  }
  let backShut = false;
  if (back && backLevel !== null) {
    for (let r = readingAfter(data.readings, back.atMs); r < data.readings.length && data.readings[r] < settledAtMs && data.readings[r] - back.atMs <= COMBO_BACK_OPEN_MS; r += 1) {
      const quote = comboQuote(data, legs, r, sharePercent);
      if (quote < COMBO_MIN_QUOTE || quote > COMBO_MAX_QUOTE || netBid(fee, quote) < backLevel) backShut = true;
    }
  }
  return { stake, hold: ticket.qty * value, best, soon, noBack, back, backShut, limit, first };
}

/** What a ticket ends with when `action` was taken: the sale's cash and the settlement of what was kept. */
const endWith = (ticket: ComboTicket, value: number, action: ComboAction | null): number => (action ? action.cash + (ticket.qty - action.sold) * value : ticket.qty * value);

function addFacts(t: ComboFacts, ticket: ComboTicket, value: number, stake: number): void {
  t.n += 1;
  t.qty += ticket.qty;
  t.stake += stake;
  t.hold += ticket.qty * value;
  if (value === 0) t.zero += 1;
  else if (value === PAYOUT) t.full += 1;
  else t.part += 1;
}

function addRun(t: ComboTally, ticket: ComboTicket, value: number, run: TicketRun, fee: FeeTerms): void {
  addFacts(t, ticket, value, run.stake);
  const zero = value === 0;
  const full = value === PAYOUT;
  if (run.soon > 0) {
    t.soonN += 1;
    t.soonWorth += ticket.qty * run.soon;
    t.soonStake += run.stake;
  }
  const cost = ticket.price + buyFee(fee, ticket.price);
  if (run.best > cost) {
    t.ahead += 1;
    if (zero) t.zeroAhead += 1;
  }
  if (zero && run.best >= 2 * cost) t.zeroDouble += 1;
  if (run.noBack) t.noBack += 1;
  if (run.back) {
    t.back += 1;
    if (run.backShut) t.backShut += 1;
    t.backCash += run.back.cash;
    t.backSold += run.back.sold;
    if (zero) {
      t.backZero += 1;
      t.backZeroStake += run.stake;
      t.backZeroCash += run.back.cash;
    }
    if (full) {
      t.backFull += 1;
      t.backFullGave += run.back.sold * PAYOUT - run.back.cash;
    }
  }
  const backEnd = endWith(ticket, value, run.back);
  t.backEnd += backEnd;
  if (backEnd === 0) t.backNothing += 1;
  if (run.limit) {
    t.limit += 1;
    t.limitCash += run.limit.cash;
    if (zero) {
      t.limitZero += 1;
      t.limitZeroStake += run.stake;
      t.limitZeroCash += run.limit.cash;
    }
    if (full) {
      t.limitFull += 1;
      t.limitFullGave += run.limit.sold * PAYOUT - run.limit.cash;
    }
  }
  const limitEnd = endWith(ticket, value, run.limit);
  t.limitEnd += limitEnd;
  if (limitEnd === 0) t.limitNothing += 1;
  if (run.first?.kind === "back") t.bothBack += 1;
  if (run.first?.kind === "limit") t.bothLimit += 1;
  const bothEnd = endWith(ticket, value, run.first);
  t.bothEnd += bothEnd;
  if (bothEnd === 0) t.bothNothing += 1;
}

export interface Spread {
  n: number;
  /** a quarter are under, half are under, a quarter are over: in thousandths */
  low: number;
  mid: number;
  high: number;
}
/** Where a list of ratios sits: its quartiles, in thousandths. */
export function spreadOf(ratios: number[]): Spread {
  if (!ratios.length) return { n: 0, low: 0, mid: 0, high: 0 };
  const s = [...ratios].sort((a, b) => a - b);
  const at = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 1000);
  return { n: s.length, low: at(0.25), mid: at(0.5), high: at(0.75) };
}

/** A season-long market: it settles when it is decided, weeks or months on, so the day of its "game" says nothing about when. */
export const isFuture = (pick: PickName): boolean => /future/i.test(pick.market);

export type ComboGroup = "apart" | "same";
/** The picks of a combo are in different games, or at least two share one. A pick whose game is not named counts as its own. */
export function comboGroup(legs: ComboLeg[], names: Map<string, PickName>): ComboGroup {
  const events = legs.map((l) => names.get(l.symbol)?.event || l.symbol);
  return new Set(events).size === events.length ? "apart" : "same";
}

export const PICK_BANDS = ["2", "3", "4", "5", "6"] as const;
export type PickBand = (typeof PICK_BANDS)[number];
export const pickBandOf = (picks: number): PickBand => (picks >= 6 ? "6" : (String(Math.max(2, picks)) as PickBand));

export interface ComboStory {
  kind: "back" | "limit";
  picks: Array<{ name: string; against: boolean; came: boolean | null }>;
  qty: number;
  price: number;
  openedMs: number;
  atMs: number;
  quote: number;
  sold: number;
  /** the sale's cash after the fee, and what the ticket cost with the fee, micro-dollars */
  cash: number;
  stake: number;
  /** what a contract settled at, hundredths of a cent */
  value: number;
}
/** a story is a ticket of an ordinary size, of a few picks */
export const COMBO_STORY_MIN_STAKE = 10_000_000;
export const COMBO_STORY_MAX_STAKE = 100_000_000;
export const COMBO_STORY_NEAR_STAKE = 25_000_000;
export const COMBO_STORY_MAX_PICKS = 5;

/**
 * What holders did by hand. The tape names no account, so this looks only at tickets followed
 * without a break that are the one ticket on their combo: every sale on that combo after it is
 * that holder's.
 */
export interface ComboSalesFacts {
  /** tickets followed without a break that are the only ticket on their combo */
  alone: number;
  /** of those, sold before settlement: every whole contract of it, or a part with the rest kept */
  soldAll: number;
  soldPart: number;
  /** of the ones sold whole: the combo then settled at $0, at $1 */
  soldThenZero: number;
  soldThenFull: number;
  /** of the ones sold whole: sold for more a contract than was paid; the middle of what those paid and sold for, and the same of the rest, hundredths of a cent */
  soldUp: number;
  upPaid: number;
  upSold: number;
  downPaid: number;
  downSold: number;
  /** of the ones sold in part: the combo then settled at $0, at $1, and the share of the ticket sold in the middle one, percent */
  partThenZero: number;
  partThenFull: number;
  partShare: number;
}

export interface ComboReport {
  v: number;
  builtAt: string;
  /** the record: first and last reading, how many, and the longest wait between two */
  fromMs: number;
  toMs: number;
  readings: number;
  longestGapMs: number;
  /** the time the keeper was running (waits of five minutes or less between readings, added up), and the unbroken stretches it ran in */
  onMs: number;
  stretches: number;
  fee: FeeTerms;
  /** the share of the picks' bids multiplied together that is taken as the quote, percent */
  sharePercent: number;
  /** everything on the record, counted or not */
  seen: { combos: number; settled: number; buys: number; sells: number; buyQty: number; sellQty: number; buyMicro: number; sellMicro: number };
  /** purchases on the record and why some are not counted; `trips` were sold again within a minute for more than was paid; `followed` of the counted were followed without a break */
  tickets: { all: number; before: number; trips: number; unnamed: number; futures: number; open: number; unread: number; unsettled: number; counted: number; followed: number };
  /** counted tickets, what happened to them: all of them, the ones whose picks share a game, and the ones whose picks are all in different games */
  all: ComboFacts;
  same: ComboFacts;
  apartAll: ComboFacts;
  /** tickets followed without a break whose picks are all in different games, with the rules: together, and by how many picks */
  apart: ComboTally;
  bands: Record<PickBand, ComboTally>;
  sales: ComboSalesFacts;
  /** the estimate against the record: what was really paid over the product of the picks' offers, and really sold for over the product of their bids */
  check: Record<ComboGroup, { bought: Spread; sold: Spread }>;
  stories: ComboStory[];
}

const middle = (xs: number[]): number => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);

/**
 * The whole record replayed. `sharePercent` is the share of the picks' bids multiplied together taken as the quote.
 * `overAfterMs` is how long after its last pick's "start" a ticket is over: five hours where the
 * start is a game's (Crypto.com), nothing where it is the time the exchange expected the pick
 * to be decided (Kalshi). `fillGapMs` is how close together the fills of one purchase are: a
 * second where the tape's times are to the millisecond, nothing where one order's fills carry
 * one time.
 */
export function replayCombos(data: ComboData, opts: { fee?: FeeTerms; sharePercent?: number; builtAt?: string; overAfterMs?: number; fillGapMs?: number } = {}): ComboReport {
  const fee = opts.fee ?? COMBO_FEE;
  const sharePercent = opts.sharePercent ?? 100;
  const overAfterMs = opts.overAfterMs ?? COMBO_OVER_AFTER_MS;
  const fillGapMs = opts.fillGapMs ?? COMBO_FILL_GAP_MS;
  const readings = data.readings;
  const fromMs = readings[0] ?? 0;
  const toMs = readings[readings.length - 1] ?? 0;
  let longestGapMs = 0;
  let onMs = 0;
  let stretches = readings.length ? 1 : 0;
  for (let i = 1; i < readings.length; i += 1) {
    const wait = readings[i] - readings[i - 1];
    longestGapMs = Math.max(longestGapMs, wait);
    if (wait <= COMBO_BREAK_MS) onMs += wait;
    else stretches += 1;
  }
  const runTo = unbrokenTo(readings);

  const seen = { combos: data.combos.size, settled: 0, buys: 0, sells: 0, buyQty: 0, sellQty: 0, buyMicro: 0, sellMicro: 0 };
  const tickets = { all: 0, before: 0, trips: 0, unnamed: 0, futures: 0, open: 0, unread: 0, unsettled: 0, counted: 0, followed: 0 };
  const all = emptyComboFacts();
  const same = emptyComboFacts();
  const apartAll = emptyComboFacts();
  const apart = emptyComboTally();
  const bands = Object.fromEntries(PICK_BANDS.map((b) => [b, emptyComboTally()])) as Record<PickBand, ComboTally>;
  const sales: ComboSalesFacts = { alone: 0, soldAll: 0, soldPart: 0, soldThenZero: 0, soldThenFull: 0, soldUp: 0, upPaid: 0, upSold: 0, downPaid: 0, downSold: 0, partThenZero: 0, partThenFull: 0, partShare: 0 };
  const ratios: Record<ComboGroup, { bought: number[]; sold: number[] }> = { apart: { bought: [], sold: [] }, same: { bought: [], sold: [] } };
  const up: Array<[number, number]> = [];
  const down: Array<[number, number]> = [];
  const partShares: number[] = [];
  const told = new Map<string, ComboStory>();
  const nearer = (a: number, b: number) => Math.abs(a - COMBO_STORY_NEAR_STAKE) < Math.abs(b - COMBO_STORY_NEAR_STAKE);

  /** the reading a purchase or a sale is set against: the last one before it, if recent enough */
  const readingBefore = (ms: number): number => {
    const r = readingAfter(readings, ms) - 1;
    return r >= 0 && ms - readings[r] <= COMBO_CHECK_WITHIN_MS ? r : -1;
  };

  for (const [symbol, legs] of data.combos) {
    const done = data.settled.get(symbol);
    if (done) seen.settled += 1;
    const fills = data.trades.get(symbol) ?? [];
    for (const f of fills) {
      if (f.sell) {
        seen.sells += 1;
        seen.sellQty += f.qty;
        seen.sellMicro += f.qty * f.price;
      } else {
        seen.buys += 1;
        seen.buyQty += f.qty;
        seen.buyMicro += f.qty * f.price;
      }
    }
    const bought = ticketsOf(symbol, fills, fillGapMs);
    if (!bought.length) continue;
    const group = comboGroup(legs, data.names);
    let lastStart = 0;
    let named = true;
    let future = false;
    for (const l of legs) {
      const n = data.names.get(l.symbol);
      if (!n || !(n.startMs > 0)) named = false;
      else lastStart = Math.max(lastStart, n.startMs);
      if (n && isFuture(n)) future = true;
    }
    const sold = salesOf(fills, bought, fillGapMs);
    // bought and sold again within a minute for more than was paid: an automated round trip, not a ticket
    const trips = new Set<ComboTicket>();
    const tripSales = new Set<ComboSale>();
    for (const s of sold) {
      if (!s.ticket || s.atMs - s.ticket.atMs > COMBO_TRIP_WITHIN_MS || s.price <= s.ticket.price) continue;
      trips.add(s.ticket);
      tripSales.add(s);
    }
    // the estimate against the record: every purchase and every sale since the record began, counted or not
    for (const ticket of bought) {
      if (trips.has(ticket)) continue;
      const before = readingBefore(ticket.atMs);
      const offers = before >= 0 ? comboProduct(data, legs, before, "offer") : null;
      if (offers !== null && offers > 0) ratios[group].bought.push(ticket.price / PAYOUT / offers);
    }
    for (const s of sold) {
      if (tripSales.has(s)) continue;
      const before = readingBefore(s.atMs);
      const bids = before >= 0 ? comboProduct(data, legs, before, "bid") : null;
      if (bids !== null && bids > 0) ratios[group].sold.push(s.price / PAYOUT / bids);
    }
    const counted: ComboTicket[] = [];
    const followed = new Set<ComboTicket>();
    for (const ticket of bought) {
      tickets.all += 1;
      if (ticket.atMs < fromMs) {
        tickets.before += 1;
        continue;
      }
      if (trips.has(ticket)) {
        tickets.trips += 1;
        continue;
      }
      if (!named) {
        tickets.unnamed += 1;
        continue;
      }
      if (future) {
        tickets.futures += 1;
        continue;
      }
      if (lastStart > toMs - overAfterMs) {
        tickets.open += 1;
        continue;
      }
      const r = readingAfter(readings, ticket.atMs);
      // read at its purchase, and the keeper ran on for two minutes: bought in the last seconds before a break, it is on the record only if its combo outlived the break
      if (r >= readings.length || readings[r] - ticket.atMs > COMBO_FOLLOW_WITHIN_MS || readings[runTo[r]] < Math.min(toMs, ticket.atMs + COMBO_SEEN_FOR_MS)) {
        tickets.unread += 1;
        continue;
      }
      if (!done) {
        tickets.unsettled += 1;
        continue;
      }
      tickets.counted += 1;
      counted.push(ticket);
      // followed without a break from its purchase to when it is over by the schedule
      const unbroken = readings[runTo[r]] >= lastStart + overAfterMs - COMBO_BREAK_MS;
      if (unbroken) {
        tickets.followed += 1;
        followed.add(ticket);
      }
      const stake = stakeCharged({ qty: ticket.qty, price: ticket.price }, fee);
      addFacts(all, ticket, done.value, stake);
      addFacts(group === "same" ? same : apartAll, ticket, done.value, stake);
      if (group === "same" || !unbroken) continue;
      const run = runComboTicket(data, legs, ticket, done.atMs, done.value, fee, sharePercent);
      addRun(apart, ticket, done.value, run, fee);
      addRun(bands[pickBandOf(legs.length)], ticket, done.value, run, fee);

      const action = run.first;
      if (action && legs.length <= COMBO_STORY_MAX_PICKS && run.stake >= COMBO_STORY_MIN_STAKE && run.stake <= COMBO_STORY_MAX_STAKE && (done.value === 0 || done.value === PAYOUT)) {
        const key = `${action.kind}:${done.value === 0 ? "lost" : "won"}`;
        const have = told.get(key);
        const better = !have || nearer(run.stake, have.stake) || (run.stake === have.stake && ticket.atMs < have.openedMs);
        if (better) {
          told.set(key, {
            kind: action.kind,
            picks: legs.map((l) => {
              const s = data.settled.get(l.symbol);
              return { name: data.names.get(l.symbol)?.name ?? l.symbol, against: l.sell, came: !s || (s.value !== 0 && s.value !== PAYOUT) ? null : (s.value === PAYOUT) !== l.sell };
            }),
            qty: ticket.qty,
            price: ticket.price,
            openedMs: ticket.atMs,
            atMs: action.atMs,
            quote: action.quote,
            sold: action.sold,
            cash: action.cash,
            stake: run.stake,
            value: done.value,
          });
        }
      }
    }
    // what the holder did by hand, where the tape can say whose sale it was: the one ticket on its combo, followed without a break
    if (counted.length !== 1 || bought.length - trips.size !== 1 || !done || !followed.has(counted[0])) continue;
    const ticket = counted[0];
    sales.alone += 1;
    let qty = 0;
    let cash = 0;
    for (const s of sold) {
      if (tripSales.has(s) || s.atMs < ticket.atMs) continue;
      qty += s.qty;
      cash += s.qty * s.price;
    }
    if (!(qty > 0)) continue;
    // a holder sells whole contracts and often leaves the fraction of one
    const whole = ticket.qty >= 100 ? ticket.qty - (ticket.qty % 100) : ticket.qty;
    if (qty >= whole) {
      const price = Math.floor(cash / qty + 1e-9);
      sales.soldAll += 1;
      if (done.value === 0) sales.soldThenZero += 1;
      if (done.value === PAYOUT) sales.soldThenFull += 1;
      if (price > ticket.price) {
        sales.soldUp += 1;
        up.push([ticket.price, price]);
      } else down.push([ticket.price, price]);
    } else {
      sales.soldPart += 1;
      if (done.value === 0) sales.partThenZero += 1;
      if (done.value === PAYOUT) sales.partThenFull += 1;
      partShares.push(Math.round((qty / ticket.qty) * 100));
    }
  }
  sales.upPaid = middle(up.map((x) => x[0]));
  sales.upSold = middle(up.map((x) => x[1]));
  sales.downPaid = middle(down.map((x) => x[0]));
  sales.downSold = middle(down.map((x) => x[1]));
  sales.partShare = middle(partShares);

  return {
    v: COMBO_REPLAY_VERSION,
    builtAt: opts.builtAt ?? new Date().toISOString(),
    fromMs,
    toMs,
    readings: readings.length,
    longestGapMs,
    onMs,
    stretches,
    fee,
    sharePercent,
    seen,
    tickets,
    all,
    same,
    apartAll,
    apart,
    bands,
    sales,
    check: { apart: { bought: spreadOf(ratios.apart.bought), sold: spreadOf(ratios.apart.sold) }, same: { bought: spreadOf(ratios.same.bought), sold: spreadOf(ratios.same.sold) } },
    stories: ["back:lost", "limit:lost", "back:won", "limit:won"].flatMap((k) => (told.has(k) ? [told.get(k) as ComboStory] : [])),
  };
}
