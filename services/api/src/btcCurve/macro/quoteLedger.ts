/**
 * The book a set of resting orders builds up, and the one futures hedge held against it.
 *
 * The replay's plain resting orders (replay.ts, RestBook) are each judged alone: one order,
 * held to settlement, with an offset of its own. A firm that quotes for a living does not work
 * that way. Its fills add up to a position, the position limits what it quotes next, and one
 * futures position is held against the whole book and moved as the book and the index move.
 * This keeps that book for one set of orders over one recorded day:
 *
 *   the position on each contract, and the cash paid and taken in on each ladder;
 *   the most each ladder can lose at its settlement (quote.ts), which stops new risk at a limit;
 *   one futures position for each market, in whole micro futures, with what moving it costs.
 *
 * WHEN THE HEDGE MOVES. Never at a price that was already known when the fill happened. A fill
 * is covered from the first index price to come after it (and after the engine's own delay),
 * because the price before it may be the very move that caused the fill: an order that is
 * picked off is filled after the future has moved and before the price here shows it. Booking
 * its hedge at the old price would hide exactly the loss this is meant to measure.
 *
 * WHAT IS COUNTED. The futures are moved only once they are `hedgeStep` of a contract away
 * from what the book wants, and each contract moved pays half the future's spread and a fee.
 * Where the price is a future's own quote its spread is the one measured; otherwise a
 * one-tick market is assumed. The fee is an estimate until a firm gives its own. Margin is not
 * counted.
 *
 * WHAT A LADDER IS CREDITED WITH. Beside the whole futures actually held, each ladder is
 * credited with the hedge of exactly its own size, with no rounding and no cost, so a result
 * can be worked over ladders as well as over days. The difference between the two is what
 * rounding to whole futures and paying to move them cost the book.
 *
 * WHEN A CONTRACT STOPS BEING PRICED (its last minute, or the end of the record) its share of
 * the hedge stays as it was until the settlement, and comes off there at the settlement value.
 */

import { worstLossCents, type QuoteTerms } from "./quote";

export interface FuturesSpec {
  name: string;
  /** dollars for one index point on one contract */
  dollarsPerPoint: number;
  /** half the spread paid to trade one, index points, where the price is not a future's own quote */
  halfSpreadPoints: number;
  /** fee and commission for one contract, one way, dollars */
  feeDollars: number;
}

export interface LedgerRules {
  /** how long after a fill its hedge can first be put on, ms */
  delayMs: number;
  /** a ladder that can lose this much at its settlement takes no new risk, cents */
  maxLadderLossCents: number;
  /** the futures are moved once they are this far from what the book wants, contracts */
  hedgeStep: number;
  futures: Record<string, FuturesSpec | undefined>;
}

export interface LedgerTerms extends QuoteTerms {
  event: string;
  market: string;
  /** the market and kind of contract, as the tables name it */
  name: string;
  result: 0 | 1;
}

/** One ladder's day: what its fills made at the settlement, and what the hedge of exactly its size made. */
export interface LedgerLadder {
  event: string;
  name: string;
  fills: number;
  bought: number;
  sold: number;
  /** what the contracts paid less what was paid for them, cents */
  kalshiCents: number;
  /** the hedge of exactly this ladder's size, no rounding and no cost, cents; null when no settlement value is known */
  hedgeCents: number | null;
  /** the most it could have lost at its settlement at any moment, cents */
  worstCents: number;
}

export interface LedgerMarket {
  market: string;
  /** what the whole futures held made, cents */
  futuresCents: number;
  /** half the spread and the fee on every contract moved, cents */
  costCents: number;
  /** futures contracts bought and sold, and the most held either way */
  traded: number;
  most: number;
}

export interface LedgerDay {
  ladders: LedgerLadder[];
  markets: LedgerMarket[];
  /** the most contracts held on one contract, either way */
  mostHeld: number;
}

interface Held {
  terms: LedgerTerms;
  position: number;
  /** the part of the position the hedge covers: a fill joins it at the first price after it */
  covered: number;
}

interface Ladder {
  market: string;
  name: string;
  cashCents: number;
  fills: number;
  bought: number;
  sold: number;
  worstCents: number;
  worstSeenCents: number;
  hedgeCents: number;
  hedgeKnown: boolean;
  kalshiCents: number | null;
  held: Map<string, Held>;
}

interface Market {
  last: number | null;
  halfPoints: number;
  futures: number;
  futuresCents: number;
  costCents: number;
  traded: number;
  most: number;
}

export class QuoteLedger {
  private readonly ladders = new Map<string, Ladder>();
  private readonly markets = new Map<string, Market>();
  private readonly deltas = new Map<string, number>();
  private readonly held = new Map<string, Held>();
  private waiting: Array<{ ticker: string; market: string; qty: number; dueMs: number }> = [];
  private mostHeld = 0;

  constructor(
    private readonly terms: (ticker: string) => LedgerTerms | undefined,
    readonly rules: LedgerRules,
  ) {}

  /** Contracts held on a contract: over 0 owns Yes. */
  position(ticker: string): number {
    return this.held.get(ticker)?.position ?? 0;
  }

  /** False once the ladder can lose its limit: only orders that reduce a position are then allowed. */
  room(event: string): boolean {
    const l = this.ladders.get(event);
    return !l || l.worstCents < this.rules.maxLadderLossCents;
  }

  /** The contract's move for one index point, as of the last time it was priced. */
  delta(ticker: string, delta: number): void {
    this.deltas.set(ticker, delta);
  }

  private market(id: string): Market {
    let m = this.markets.get(id);
    if (!m) {
      m = { last: null, halfPoints: this.rules.futures[id]?.halfSpreadPoints ?? 0, futures: 0, futuresCents: 0, costCents: 0, traded: 0, most: 0 };
      this.markets.set(id, m);
    }
    return m;
  }

  /** An order of ours was filled: `buy` when it was our bid. */
  fill(ticker: string, buy: boolean, cents: number, qty: number, atMs: number): void {
    const t = this.terms(ticker);
    if (!t || !(qty > 0)) return;
    let l = this.ladders.get(t.event);
    if (!l) {
      l = { market: t.market, name: t.name, cashCents: 0, fills: 0, bought: 0, sold: 0, worstCents: 0, worstSeenCents: 0, hedgeCents: 0, hedgeKnown: true, kalshiCents: null, held: new Map() };
      this.ladders.set(t.event, l);
    }
    if (l.kalshiCents !== null) return;
    let h = l.held.get(ticker);
    if (!h) {
      h = { terms: t, position: 0, covered: 0 };
      l.held.set(ticker, h);
      this.held.set(ticker, h);
    }
    h.position += buy ? qty : -qty;
    l.cashCents += buy ? -cents * qty : cents * qty;
    l.fills += 1;
    if (buy) l.bought += qty;
    else l.sold += qty;
    l.worstCents = worstLossCents(l.cashCents, [...l.held.values()]);
    if (l.worstCents > l.worstSeenCents) l.worstSeenCents = l.worstCents;
    if (Math.abs(h.position) > this.mostHeld) this.mostHeld = Math.abs(h.position);
    this.waiting.push({ ticker, market: t.market, qty: buy ? qty : -qty, dueMs: atMs + this.rules.delayMs });
  }

  /**
   * A new index price for a market, known at `atMs`; `u` is half the future's spread as a share
   * of the price where the price is a future's own quote, else 0. What was held over the move
   * is credited first; then the fills old enough join what the hedge covers.
   */
  price(market: string, price: number, atMs: number, u = 0): void {
    if (!(price > 0)) return;
    const m = this.market(market);
    const spec = this.rules.futures[market];
    if (m.last !== null && price !== m.last) {
      const move = price - m.last;
      if (spec) m.futuresCents += 100 * m.futures * spec.dollarsPerPoint * move;
      for (const l of this.ladders.values()) {
        if (l.market !== market || l.kalshiCents !== null) continue;
        for (const [ticker, h] of l.held) if (h.covered !== 0) l.hedgeCents -= 100 * h.covered * (this.deltas.get(ticker) ?? 0) * move;
      }
    }
    m.last = price;
    m.halfPoints = u > 0 ? u * price : (spec?.halfSpreadPoints ?? 0);
    if (!this.waiting.length) return;
    const still: typeof this.waiting = [];
    for (const w of this.waiting) {
      // strictly after: a price stamped at the fill's own instant may be the move that caused it
      if (w.market !== market || !(w.dueMs < atMs)) still.push(w);
      else {
        const h = this.held.get(w.ticker);
        if (h) h.covered += w.qty;
      }
    }
    this.waiting = still;
  }

  /** The futures of a market are moved to what the book wants, once they are `hedgeStep` away from it. */
  hedge(market: string): void {
    const m = this.markets.get(market);
    const spec = this.rules.futures[market];
    if (!m || !spec || m.last === null) return;
    let dollarsPerPoint = 0;
    for (const l of this.ladders.values()) {
      if (l.market !== market || l.kalshiCents !== null) continue;
      for (const [ticker, h] of l.held) dollarsPerPoint += h.covered * (this.deltas.get(ticker) ?? 0);
    }
    const want = -dollarsPerPoint / spec.dollarsPerPoint;
    if (Math.abs(want - m.futures) < this.rules.hedgeStep) return;
    const to = Math.round(want);
    const moved = Math.abs(to - m.futures);
    if (!moved) return;
    m.costCents += 100 * moved * (m.halfPoints * spec.dollarsPerPoint + spec.feeDollars);
    m.traded += moved;
    m.futures = to;
    if (Math.abs(to) > m.most) m.most = Math.abs(to);
  }

  /** A ladder settles on `value`: its contracts pay, and its share of the hedge comes off at that value. */
  settle(event: string, value: number | null, atMs: number): void {
    const l = this.ladders.get(event);
    if (!l || l.kalshiCents !== null) return;
    if (value !== null) this.price(l.market, value, atMs);
    else l.hedgeKnown = false;
    let pays = l.cashCents;
    for (const [ticker, h] of l.held) {
      pays += 100 * h.position * h.terms.result;
      this.held.delete(ticker);
    }
    l.kalshiCents = pays;
    this.waiting = this.waiting.filter((w) => !l.held.has(w.ticker));
    this.hedge(l.market);
  }

  /** The day's book, once every ladder has settled. A ladder that has not is left out. */
  day(): LedgerDay {
    const ladders: LedgerLadder[] = [];
    for (const [event, l] of this.ladders) {
      if (l.kalshiCents === null) continue;
      ladders.push({ event, name: l.name, fills: l.fills, bought: l.bought, sold: l.sold, kalshiCents: l.kalshiCents, hedgeCents: l.hedgeKnown ? l.hedgeCents : null, worstCents: l.worstSeenCents });
    }
    return { ladders, markets: [...this.markets].map(([market, m]) => ({ market, futuresCents: m.futuresCents, costCents: m.costCents, traded: m.traded, most: m.most })), mostHeld: this.mostHeld };
  }
}
