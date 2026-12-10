/**
 * The quoting piece: what a contract is worth, the band around that, how many futures offset
 * it, and the bid and offer to leave on Kalshi. Inputs in, quotes out.
 *
 * Nothing here reads a clock, a file or the network, and nothing here keeps anything between
 * two calls. That is on purpose. The same function prices the replay (replay.ts), will fill
 * the table an engine reads at its own speed, and is small enough to be written again in that
 * engine's language and held to this one by a shared file of inputs and expected outputs.
 *
 * WHAT IT IS GIVEN
 *   the contract      pays above a level, below a level, or between two
 *   the index price   and how far it can have moved since it was known (its age, the engine's
 *                     own delay, half the future's spread), as one standard move
 *   the swing         one standard move of the index from now to the settlement
 *   Kalshi's book     the best bid and offer, when they are known
 *   the position      contracts held on this contract (over 0 owns Yes), and whether its
 *                     ladder still has room under its loss limit
 *
 * WHAT IT ANSWERS
 *   the fair price    the chance the contract pays
 *   the band          that chance with the swing a share either way and the index one standard
 *                     move of its own age either way
 *   the offset        how far the chance moves for one index point
 *   a bid, an offer   whole cents at least `minPastCents` outside the band, or none and why
 *
 * THE RULES OF A QUOTE, in the order they are applied
 *   1. Far from the money (a fair price under `minFairCents` or over its mirror) there is no
 *      quote: the flat curve prices thinner there than it should.
 *   2. Lean. A position moves both prices towards getting rid of it: `leanCentsPer100` cents
 *      for each 100 contracts held. Owning Yes lowers the bid and the offer; owing it raises
 *      both. The side that reduces the position never crosses the fair price.
 *   3. With `improve` off, an order never betters Kalshi's best price on its side: it joins
 *      the best price or sits behind it, and with nothing there to join there is no order.
 *      That is the cautious reading of a book that would react to a better price.
 *   4. An order that would trade at once is not a resting order, and is not placed.
 *   5. Limits. A side that adds to the position is cut to what is left under `maxContracts`,
 *      and is not placed at all once the ladder is at its loss limit. A side that reduces the
 *      position is always allowed.
 */

import { normCdf } from "../model";

export interface QuoteTerms {
  kind: "above" | "below" | "range";
  lower: number | null;
  upper: number | null;
}

/** Kalshi's best bid and offer for Yes, cents; a side with nothing on it has a size under 1. */
export interface QuoteTop {
  bidCents: number;
  bidQty: number;
  askCents: number;
  askQty: number;
}

export interface FairBand {
  p: number;
  lo: number;
  hi: number;
}

const chanceAbove = (price: number, level: number, sd: number): number => (sd > 0 ? normCdf(Math.log(price / level) / sd) : price >= level ? 1 : 0);

/** The chance a contract pays with the index at `price` and one standard move to settlement of `sd` (of the log price). */
export function chanceOf(row: QuoteTerms, price: number, sd: number): number {
  if (row.kind === "above") return chanceAbove(price, row.lower as number, sd);
  if (row.kind === "below") return 1 - chanceAbove(price, row.upper as number, sd);
  return Math.max(0, chanceAbove(price, row.lower as number, sd) - chanceAbove(price, row.upper as number, sd));
}

/** The fair price and its band: the swing `swingShare` either way and the price one standard move of its own age either way. */
export function bandOf(row: QuoteTerms, price: number, sd: number, ageMove: number, swingShare: number): FairBand {
  const p = chanceOf(row, price, sd);
  let lo = p;
  let hi = p;
  for (const step of [-1, -0.5, 0, 0.5, 1]) {
    for (const scale of [1 - swingShare, 1, 1 + swingShare]) {
      const q = chanceOf(row, price * Math.exp(step * ageMove), sd * scale);
      if (q < lo) lo = q;
      if (q > hi) hi = q;
    }
  }
  return { p, lo, hi };
}

/** How far the chance moves for one index point: the size of the futures offset. */
export function deltaOf(row: QuoteTerms, price: number, sd: number): number {
  if (!(sd > 0) || !(price > 0)) return 0;
  const h = Math.min(1e-5, sd / 20);
  return (chanceOf(row, price * Math.exp(h), sd) - chanceOf(row, price * Math.exp(-h), sd)) / (price * (Math.exp(h) - Math.exp(-h)));
}

export interface QuoteRules {
  /** an order is at least this far outside the band, cents */
  minPastCents: number;
  /** no order on a contract with a fair price under this or over its mirror, cents */
  minFairCents: number;
  /** contracts an order, at the most */
  size: number;
  /** the most contracts held either way on one contract; Infinity for no limit */
  maxContracts: number;
  /** cents both prices move for each 100 contracts held; 0 for no lean */
  leanCentsPer100: number;
  /** may an order better Kalshi's best price on its side */
  improve: boolean;
}

/** Why a side has no order. */
export type QuoteOff = "far from the money" | "nothing to join" | "would trade at once" | "position limit" | "ladder limit" | "no price left";

export interface QuoteSide {
  cents: number;
  size: number;
}

export interface Quote {
  bid: QuoteSide | null;
  offer: QuoteSide | null;
  bidOff: QuoteOff | null;
  offerOff: QuoteOff | null;
}

const liveBid = (top: QuoteTop | undefined): number | null => (top && top.bidQty >= 1 && top.bidCents > 0 && top.bidCents < 100 ? top.bidCents : null);
const liveAsk = (top: QuoteTop | undefined): number | null => (top && top.askQty >= 1 && top.askCents > 0 && top.askCents < 100 ? top.askCents : null);

/**
 * The bid and the offer to leave on a contract, by the rules in the header. `position` is the
 * contracts held on it (over 0 owns Yes) and `room` is false once its ladder is at its loss
 * limit.
 */
export function quoteOf(band: FairBand, top: QuoteTop | undefined, rules: QuoteRules, position = 0, room = true): Quote {
  const fair = band.p * 100;
  if (fair < rules.minFairCents || fair > 100 - rules.minFairCents) return { bid: null, offer: null, bidOff: "far from the money", offerOff: "far from the money" };
  const lean = (rules.leanCentsPer100 * position) / 100;
  const best = liveBid(top);
  const ask = liveAsk(top);
  const side = (buy: boolean): { order: QuoteSide | null; off: QuoteOff | null } => {
    const adds = buy ? position >= 0 : position <= 0;
    if (adds && !room) return { order: null, off: "ladder limit" };
    // the edge of the band, moved by the lean; the side that reduces the position stops at the fair price
    let cents = buy ? Math.floor(band.lo * 100 - rules.minPastCents - lean + 1e-9) : Math.ceil(band.hi * 100 + rules.minPastCents - lean - 1e-9);
    if (!adds) cents = buy ? Math.min(cents, Math.floor(fair + 1e-9)) : Math.max(cents, Math.ceil(fair - 1e-9));
    const own = buy ? best : ask;
    const other = buy ? ask : best;
    if (!rules.improve) {
      if (own === null) return { order: null, off: "nothing to join" };
      cents = buy ? Math.min(cents, own) : Math.max(cents, own);
    }
    if (cents < 1 || cents > 99) return { order: null, off: "no price left" };
    if (other !== null && (buy ? cents >= other : cents <= other)) return { order: null, off: "would trade at once" };
    const size = Math.floor(Math.min(rules.size, rules.maxContracts - (buy ? position : -position)));
    if (!(size >= 1)) return { order: null, off: "position limit" };
    return { order: { cents, size }, off: null };
  };
  const bid = side(true);
  const offer = side(false);
  return { bid: bid.order, offer: offer.order, bidOff: bid.off, offerOff: offer.off };
}

/**
 * The most a ladder can lose at its settlement, in cents: the cash paid and taken in so far,
 * and what the contracts held pay at the worst settlement value for them. Over 0 is a loss.
 * `held` is every contract of the ladder with a position (over 0 owns Yes).
 */
export function worstLossCents(cashCents: number, held: ReadonlyArray<{ terms: QuoteTerms; position: number }>): number {
  if (!held.length) return Math.max(0, -cashCents);
  // the payout changes only at a level: one value under the lowest, one between each two, one over the highest
  const levels = [...new Set(held.flatMap((h) => [h.terms.lower, h.terms.upper]).filter((v): v is number => v !== null))].sort((a, b) => a - b);
  const values = [levels[0] - 1, ...levels.slice(1).map((v, i) => (v + levels[i]) / 2), levels[levels.length - 1] + 1];
  let worst = Infinity;
  for (const v of values) {
    let pays = cashCents;
    for (const h of held) pays += 100 * h.position * chanceOf(h.terms, v, 0);
    if (pays < worst) worst = pays;
  }
  return Math.max(0, -worst);
}
