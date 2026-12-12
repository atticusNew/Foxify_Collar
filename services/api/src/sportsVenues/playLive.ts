/**
 * THE PLAY RECORD, LIVE: the same gaps and stale prices the replay finds afterwards
 * (playReplay.ts), found as each reading arrives and handed on at once, so that speed can be
 * pointed at them while they are still there.
 *
 * The rules are the replay's own (PLAY_RULES), so what is sent here is what the replay would
 * count, and what is sent is written into the game's record ("x" lines, playRecord.ts) for the
 * replay to grade afterwards against what the books went on to show:
 *
 *   signal  one venue offering a club for `signalCents` or more under the middle of the other
 *           venues, after its taker fee. `kind` says how it came about: "stale", the others
 *           moved and this offer stayed (the price a fast order is after), or "moved", this
 *           venue's own offer came down into it inside the last `lookbackMs`.
 *   gap     one club bought on one venue and the other club on another for less than the $1 the
 *           pair pays, after both taker fees, worth `lockEdgeCents` a contract or more.
 *   fair    the middle of the venues' middles of one club, sent when it has moved half a cent.
 *           A club at a time: a venue's two contracts are two books, and are not read in the
 *           same instant.
 *
 * WHAT IS KNOWN AT THE MOMENT. A replay knows afterwards how often each venue was read; here
 * only the past is known. A venue counts at a moment when its last two reads were no more than
 * `liveGapMs` apart and the last was no longer ago than that. A venue read every 30 seconds
 * never counts, nor does any venue after a hole until it has been read twice again (a stream
 * that drops says a hole before its venue is asked the old way, so a copy many seconds old is
 * not sent on on the strength of the stream's last second); one whose reads stop drops out
 * five seconds later and what rested on it ends.
 * One thing is done differently from the replay. A signal that goes and is back inside
 * `rearmMs` is not said again at once (a price at the edge would be said many times a second);
 * if it is still there when that time is up, it is said then. The replay leaves it out.
 *
 * WHAT IS SENT. The middle is made of every venue being read. A signal or a gap is sent only
 * for venues an order can be placed on (`tradable`: Kalshi and Polymarket US unless set
 * otherwise): an offer nobody here can take is not a signal, and the venues it stands on are
 * still worth reading, for the middle. And only when it is worth sending: `take` is every
 * contract offered at a price still `signalCents` under the middle after the fee, down the
 * book where the source gives more than its best price (Kalshi), with the dollars under the
 * middle of buying them all. One worth less than `minUsd` is held back, and said when the size
 * has come; a gap is counted at the size both books hold at their best.
 *
 * Every signal carries how old each price in it is: `ageMs` is how long ago that venue's book
 * was last read (for a stream, last heard from), and `readGapMs` the usual wait between its
 * reads, so a polled venue's offer may have gone up to that long before it was seen.
 *
 * Nothing here waits on anything: a reading is worked into its game in the call that brings
 * it, in microseconds, on the recorder's own thread.
 *
 * Paper only, and read-only: an event says what the books showed. Nothing here can place an
 * order, and no queue is modelled.
 *
 * Units inside: hundredths of a cent and hundredths of a contract (lockMath.ts). An event's
 * figures are cents and contracts.
 */

import type { FeeTerms } from "./analytics";
import { buyFee } from "./lockMath";
import { fairFrom, type FairWay, type FairWeights } from "./playFair";
import { HEDGE_MAKER, type HedgeBook, type HedgeGame } from "./playHedge";
import { PLAY_SEEN_EVERY_MS, VENUE_CODE, playFeeAt, type PlayGame, type PlayHead, type PlayScore } from "./playRecord";
import { PLAY_RULES, type PlayRules } from "./playReplay";
import { SIDES, VENUES, type Side, type Venue } from "./types";

export interface LiveQuote {
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
}

/** the venues an order can be placed on, unless set otherwise: a signal or a gap is sent for these alone */
export const PLAY_TRADABLE: readonly Venue[] = ["kalshi", "polymarket_us"];
/** the least a signal or a gap must be worth to be sent, dollars under the middle at the size offered */
export const PLAY_MIN_USD = 10;
/** prices of a book looked at below the best */
export const LIVE_DEPTH_LEVELS = 10;
/** the middle is sent again when it has moved this far, hundredths of a cent */
export const LIVE_FAIR_STEP = 50;
/** events kept for a listener that was away a moment */
export const LIVE_RING = 1_000;

interface LiveBase {
  /** this run's count of events; with `boot` it is the event's place in the stream */
  seq: number;
  /** when it was made here, ms */
  at: number;
  /** the game's key, `league:AWAY:HOME:date` */
  game: string;
}

export interface LiveSignal extends LiveBase {
  type: "signal";
  id: string;
  league: string;
  venue: Venue;
  /** the venue's own name for the market; on Kalshi the ticker of this club's contract */
  market: string;
  side: Side;
  /** the club the offer is for */
  team: string;
  kind: "stale" | "moved";
  askCents: number;
  /** contracts offered at that price when it was read */
  contracts: number;
  /** the ask with the venue's taker fee */
  costCents: number;
  /** the fair price the offer is under: the middle of the other venues' middles, unless `fairBy` names another way */
  fairCents: number;
  /** the way the fair price was made of the other venues' middles (playFair.ts), when it is not their middle */
  fairBy?: FairWay;
  edgeCents: number;
  /**
   * What is there to take: every contract offered at a price still `signalCents` under the
   * middle after the fee. `depth` "book": counted down the venue's book, `levels` prices deep
   * to `toAskCents`. "best": only the best price is known. `usd` is the dollars under the
   * middle of buying them all, `avgCostCents` what one costs on average with the fee.
   */
  take: { contracts: number; toAskCents: number; avgCostCents: number; usd: number; levels: number; depth: "book" | "best" };
  how: "stream" | "poll";
  /** the usual wait between two reads of this venue: its offer may have gone that long before it was seen */
  readGapMs: number;
  /** how long ago this venue's book was last read, or its stream last heard from */
  ageMs: number;
  /** the venues the middle was made of: each one's middle, how long ago it was read, and how long ago that middle last moved */
  others: Array<{ venue: Venue; midCents: number; ageMs: number; movedAgoMs: number }>;
  /** the reading that set it off: its venue, when it arrived here, and the venue's own time for it when it gave one */
  by: { venue: Venue; at: number; venueAt?: number } | null;
  score?: { away: number; home: number; period: number; clock: string; status: string; ageMs: number };
  /** listeners it was handed to */
  listeners: number;
}

export interface LiveSignalEnd extends LiveBase {
  type: "signal_end";
  id: string;
  venue: Venue;
  side: Side;
  lifeMs: number;
  why: string;
}

export interface LiveGap extends LiveBase {
  type: "gap";
  id: string;
  league: string;
  buyAwayOn: Venue;
  awayMarket: string;
  awayAskCents: number;
  awayCostCents: number;
  awayAgeMs: number;
  buyHomeOn: Venue;
  homeMarket: string;
  homeAskCents: number;
  homeCostCents: number;
  homeAgeMs: number;
  /** what $1 of the pair is bought under, after both fees */
  edgeCents: number;
  /** contracts both books held */
  contracts: number;
  /** dollars of buying that many of the pair: what it is bought under $1, times the size */
  usd: number;
  /** the longer usual wait between reads of its two venues */
  readGapMs: number;
  by: { venue: Venue; at: number; venueAt?: number } | null;
  listeners: number;
}

export interface LiveGapEnd extends LiveBase {
  type: "gap_end";
  id: string;
  buyAwayOn: Venue;
  buyHomeOn: Venue;
  lifeMs: number;
  peakCents: number;
  why: string;
}

export interface LiveFair extends LiveBase {
  type: "fair";
  side: Side;
  team: string;
  /** the middle of the venues' middles of that club; null with fewer than two venues being read */
  cents: number | null;
  /** the venues it was made of */
  venues: number;
}

export type LiveEvent = LiveSignal | LiveSignalEnd | LiveGap | LiveGapEnd | LiveFair;

/** What goes into the game's record for each signal and gap sent and ended (playRecord.ts, "x" lines). */
export type LiveLine = Record<string, string | number | null>;

export interface PlayLiveOptions {
  rules?: PlayRules;
  now?: () => number;
  /** a signal or a gap sent or ended, for the game's record */
  record?: (key: string, line: LiveLine) => void;
  ring?: number;
  /** the venues a signal or a gap is sent for; PLAY_TRADABLE when not given. The middle is made of every venue. */
  tradable?: readonly Venue[];
  /** the least a signal or a gap must be worth to be sent, dollars; PLAY_MIN_USD when not given */
  minUsd?: number;
  /**
   * The offers of one club of a game on a venue from the best price up, as they stand now, in
   * hundredths of a cent and of a contract; null when no more than the best price is known.
   */
  depth?: (venue: Venue, key: string, side: Side) => Array<{ ask: number; qty: number }> | null;
  /**
   * How the fair price an offer is set against is made of the other venues' middles
   * (playFair.ts): their middle when not given, which is what every game on file was sent
   * under. Another way is for when the record's test of them has shown it foretells more.
   */
  fair?: LiveFairWay;
}

/** A way of making the fair price, and the weight of each venue by name where the way is "weights". */
export interface LiveFairWay {
  way: FairWay;
  weights?: FairWeights;
}

/** What is sent for, and from what size. */
export interface LiveSends {
  tradable: Venue[];
  minUsd: number;
  /** not there: the middle of the other venues' middles */
  fair?: LiveFairWay;
}

interface VenueNow {
  how: "p" | "s";
  /** 0 before the first read */
  lastReadMs: number;
  /** the wait before the last read; Infinity before the second */
  waitMs: number;
  /** the last few waits between reads that were close enough to count */
  waits: number[];
  /** when its book was last read or a change of it last heard */
  heardMs: number;
  /** when it came to count; 0 while it does not */
  liveSinceMs: number;
  quote: Record<Side, LiveQuote | null>;
  /** when each side's middle last changed */
  movedMs: Record<Side, number>;
  /** each side's asks as they changed, for where its offer was a little before */
  asks: Record<Side, Array<{ ms: number; ask: number }>>;
}

interface GameNow {
  head: PlayHead;
  venues: Map<Venue, VenueNow>;
  score: PlayScore | null;
  sigOn: Map<string, boolean>;
  sigOffAt: Map<string, number>;
  /** signals and gaps there by price and held back for their size */
  small: Set<string>;
  sigOpen: Map<string, LiveSignal>;
  gapOpen: Map<string, { event: LiveGap; peak: number }>;
  fairSent: Record<Side, number | null>;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const cents = (units: number): number => Math.round(units) / 100;
const WAITS_KEPT = 8;

export class PlayLive {
  readonly rules: PlayRules;
  /** when this run began: with an event's `seq` it places the event, and tells a listener the count began again */
  readonly boot: number;
  /** the engine's clock. What reads the engine (the stream, the state, the hedge) reads it at this clock and no other */
  readonly now: () => number;
  private readonly record: (key: string, line: LiveLine) => void;
  private readonly ringSize: number;
  private readonly games_ = new Map<string, GameNow>();
  private readonly ring: LiveEvent[] = [];
  private readonly listeners = new Set<(e: LiveEvent) => void>();
  private seq = 0;
  private made = 0;
  private counts = { signals: 0, gaps: 0, fairs: 0 };
  private heldBack = 0;
  private readonly tradable: ReadonlySet<Venue>;
  private readonly minMicro: number;
  private readonly depth: NonNullable<PlayLiveOptions["depth"]>;
  private readonly fair: LiveFairWay;
  private lastSignalAt = 0;
  private work = { readings: 0, ns: 0, maxNs: 0 };

  constructor(opts: PlayLiveOptions = {}) {
    this.rules = opts.rules ?? PLAY_RULES;
    this.now = opts.now ?? Date.now;
    this.boot = this.now();
    this.record = opts.record ?? (() => {});
    this.ringSize = Math.max(1, opts.ring ?? LIVE_RING);
    this.tradable = new Set(opts.tradable ?? PLAY_TRADABLE);
    this.minMicro = Math.max(0, opts.minUsd ?? PLAY_MIN_USD) * 1_000_000;
    this.depth = opts.depth ?? (() => null);
    this.fair = opts.fair ?? { way: "median" };
  }

  /** What this engine sends for: the venues, and the least worth. */
  get sends(): LiveSends {
    return { tradable: VENUES.filter((v) => this.tradable.has(v)), minUsd: this.minMicro / 1_000_000, ...(this.fair.way === "median" ? {} : { fair: this.fair }) };
  }

  // ---- what it is told ----

  /** The games being read from now on. One no longer among them ends what was open on it. */
  games(heads: PlayHead[], nowMs = this.now()): void {
    const keys = new Set(heads.map((h) => h.key));
    for (const [key, g] of [...this.games_]) {
      if (keys.has(key)) continue;
      this.endAll(g, nowMs, "the game is no longer read");
      this.games_.delete(key);
    }
    for (const head of heads) {
      const had = this.games_.get(head.key);
      if (had) {
        // once a game is on, its venues stop saying what they charged before it: the earlier word is kept, as the record's reader keeps it
        for (const v of VENUES) {
          const now = head.venues[v];
          const pre = had.head.venues[v]?.feePre;
          if (now && pre && !now.feePre) head.venues[v] = { ...now, feePre: pre };
        }
        had.head = head;
      } else this.games_.set(head.key, { head, venues: new Map(), score: null, sigOn: new Map(), sigOffAt: new Map(), small: new Set(), sigOpen: new Map(), gapOpen: new Map(), fairSent: { away: null, home: null } });
    }
  }

  private venueOf(g: GameNow, venue: Venue): VenueNow {
    let v = g.venues.get(venue);
    if (!v) {
      v = { how: "p", lastReadMs: 0, waitMs: Infinity, waits: [], heardMs: 0, liveSinceMs: 0, quote: { away: null, home: null }, movedMs: { away: 0, home: 0 }, asks: { away: [], home: [] } };
      g.venues.set(venue, v);
    }
    return v;
  }

  /** One side of a venue's book of a game as just read. */
  quote(venue: Venue, key: string, side: Side, ms: number, venueMs: number, q: LiveQuote): void {
    const g = this.games_.get(key);
    if (!g) return;
    const v = this.venueOf(g, venue);
    const had = v.quote[side];
    if (had && had.bid === q.bid && had.ask === q.ask) {
      v.heardMs = Math.max(v.heardMs, ms);
      // the same prices: the size is kept for what is sent next, and nothing can have begun or ended
      had.bidQty = q.bidQty;
      had.askQty = q.askQty;
      return;
    }
    v.quote[side] = { bid: q.bid, bidQty: q.bidQty, ask: q.ask, askQty: q.askQty };
    v.movedMs[side] = ms;
    v.heardMs = Math.max(v.heardMs, ms);
    this.askWas(v, side, ms, q.ask);
    this.timed(() => this.evaluate(g, ms, { venue, at: ms, ...(venueMs > 0 ? { venueAt: venueMs } : {}) }));
  }

  private askWas(v: VenueNow, side: Side, ms: number, ask: number): void {
    const list = v.asks[side];
    if (list.length && list[list.length - 1].ask === ask) return;
    list.push({ ms, ask });
    // all that is ever asked is where the offer stood `lookbackMs` ago: the last change before that, and those since
    const cut = ms - this.rules.lookbackMs;
    let drop = 0;
    while (drop + 1 < list.length && list[drop + 1].ms <= cut) drop += 1;
    if (drop) list.splice(0, drop);
  }

  /** One read of a game's book on a venue that answered, or a second of a stream that is up. */
  read(venue: Venue, key: string, ms: number, how: "p" | "s"): void {
    const g = this.games_.get(key);
    if (!g) return;
    const v = this.venueOf(g, venue);
    v.waitMs = v.lastReadMs ? ms - v.lastReadMs : Infinity;
    // a longer wait than a venue that counts can have is a stretch it was not read, not how often it is read
    if (v.waitMs <= this.rules.liveGapMs) {
      v.waits.push(v.waitMs);
      if (v.waits.length > WAITS_KEPT) v.waits.shift();
    }
    v.lastReadMs = ms;
    v.heardMs = Math.max(v.heardMs, ms);
    v.how = how;
    this.timed(() => this.evaluate(g, ms, null));
  }

  /** A venue's book of a game is not known from here until it is read again. */
  hole(venue: Venue, key: string, ms: number): void {
    const g = this.games_.get(key);
    const v = g?.venues.get(venue);
    if (!g || !v) return;
    for (const side of SIDES) {
      if (!v.quote[side]) continue;
      v.quote[side] = { bid: 0, bidQty: 0, ask: 0, askQty: 0 };
      v.movedMs[side] = ms;
      this.askWas(v, side, ms, 0);
    }
    this.timed(() => this.evaluate(g, ms, null));
    // what rested on it has ended as a book that is not known. How often it is read is known again from its next two
    // reads: a price that arrives before them (a stream's venue falling back to a copy up to 30 seconds old) is not
    // one to send on
    v.lastReadMs = 0;
    v.waitMs = Infinity;
  }

  score(key: string, s: PlayScore): void {
    const g = this.games_.get(key);
    if (g) g.score = s;
  }

  /** Time has passed: a venue whose reads have stopped no longer counts, and what rested on it ends. */
  tick(nowMs = this.now()): void {
    for (const g of this.games_.values()) this.timed(() => this.evaluate(g, nowMs, null));
  }

  /** The service is stopping: what is open is ended in the record. */
  stop(nowMs = this.now()): void {
    for (const g of this.games_.values()) this.endAll(g, nowMs, "the recorder stopped");
  }

  // ---- the work ----

  private timed(work: () => void): void {
    const t0 = process.hrtime.bigint();
    work();
    const ns = Number(process.hrtime.bigint() - t0);
    this.work.readings += 1;
    this.work.ns += ns;
    if (ns > this.work.maxNs) this.work.maxNs = ns;
  }

  private counts_(v: VenueNow, t: number): boolean {
    return v.lastReadMs > 0 && t - v.lastReadMs <= this.rules.liveGapMs && v.waitMs <= this.rules.liveGapMs;
  }

  private gapOf(v: VenueNow): number {
    return v.how === "s" ? 0 : v.waits.reduce((m, w) => Math.max(m, w), 0);
  }

  private marketOf(g: GameNow, venue: Venue, side: Side): string {
    const id = g.head.venues[venue]?.id ?? "";
    const two = id.split("|");
    return venue === "kalshi" && two.length === 2 ? two[side === "away" ? 0 : 1] : id;
  }

  /**
   * What is there to take of an offer under the middle: each price from the best up that is
   * still `signalCents` under it after the fee. The book is used when the source holds one and
   * its best price is the one this signal was made on; otherwise the best price alone.
   */
  private takeOf(g: GameNow, venue: Venue, side: Side, own: LiveQuote, middle: number, fee: FeeTerms): { qty: number; toAsk: number; avgCost: number; micro: number; levels: number; book: boolean } {
    const least = this.rules.signalCents * 100;
    let rows = this.depth(venue, g.head.key, side);
    const book = Boolean(rows && rows.length && rows[0].ask === own.ask);
    if (!book) rows = [{ ask: own.ask, qty: own.askQty }];
    let qty = 0;
    let paid = 0;
    let micro = 0;
    let toAsk = own.ask;
    let levels = 0;
    for (const row of (rows as Array<{ ask: number; qty: number }>).slice(0, LIVE_DEPTH_LEVELS)) {
      const cost = row.ask + buyFee(fee, row.ask);
      if (middle - cost < least) break;
      qty += row.qty;
      paid += cost * row.qty;
      micro += (middle - cost) * row.qty;
      toAsk = row.ask;
      levels += 1;
    }
    return { qty, toAsk, avgCost: qty > 0 ? paid / qty : own.ask + buyFee(fee, own.ask), micro: Math.round(micro), levels: Math.max(1, levels), book };
  }

  private evaluate(g: GameNow, t: number, by: LiveSignal["by"]): void {
    const rules = this.rules;
    const key = g.head.key;
    const feeOf = (v: Venue): FeeTerms => playFeeAt(g.head, v, t);
    const live = new Map<Venue, VenueNow>();
    for (const [venue, v] of g.venues) {
      if (this.counts_(v, t)) {
        if (!v.liveSinceMs) v.liveSinceMs = t;
        live.set(venue, v);
      } else v.liveSinceMs = 0;
    }
    const mids: Record<Side, Array<{ venue: Venue; m: number; v: VenueNow }>> = { away: [], home: [] };
    for (const [venue, v] of live) for (const side of SIDES) {
      const q = v.quote[side];
      if (q && q.bid > 0 && q.ask > 0) mids[side].push({ venue, m: (q.bid + q.ask) / 2, v });
    }

    // the middle of each club, when it has moved far enough to say again
    for (const side of SIDES) {
      const is = mids[side].length >= 2 ? median(mids[side].map((x) => x.m)) : null;
      const was = g.fairSent[side];
      if (was === null || is === null ? was === is : Math.abs(is - was) < LIVE_FAIR_STEP) continue;
      g.fairSent[side] = is;
      this.counts.fairs += 1;
      this.send({ type: "fair", seq: 0, at: t, game: key, side, team: side === "away" ? g.head.awayCode : g.head.homeCode, cents: is === null ? null : cents(is), venues: mids[side].length });
    }

    // gaps: away bought on one venue, home on another
    for (const a of g.venues.keys()) for (const b of g.venues.keys()) {
      if (a === b || !this.tradable.has(a) || !this.tradable.has(b)) continue;
      const id = `${a}|${b}`;
      const va = live.get(a);
      const vb = live.get(b);
      const qa = va?.quote.away;
      const qb = vb?.quote.home;
      const known = Boolean(va && vb && qa && qb && qa.ask > 0 && qb.ask > 0);
      const costA = known ? (qa as LiveQuote).ask + buyFee(feeOf(a), (qa as LiveQuote).ask) : 0;
      const costB = known ? (qb as LiveQuote).ask + buyFee(feeOf(b), (qb as LiveQuote).ask) : 0;
      const edge = known ? 10_000 - costA - costB : -Infinity;
      const open = g.gapOpen.get(id);
      if (edge >= rules.lockEdgeCents * 100) {
        const qty = Math.min((qa as LiveQuote).askQty, (qb as LiveQuote).askQty);
        if (open) open.peak = Math.max(open.peak, edge);
        // one too small to be worth sending is looked at again at the next reading
        else if (edge * qty >= this.minMicro) {
          const readGapMs = Math.max(this.gapOf(va as VenueNow), this.gapOf(vb as VenueNow));
          const event: LiveGap = {
            type: "gap",
            seq: 0,
            id: this.id(t),
            at: t,
            game: key,
            league: g.head.league,
            buyAwayOn: a,
            awayMarket: this.marketOf(g, a, "away"),
            awayAskCents: cents((qa as LiveQuote).ask),
            awayCostCents: cents(costA),
            awayAgeMs: t - (va as VenueNow).heardMs,
            buyHomeOn: b,
            homeMarket: this.marketOf(g, b, "home"),
            homeAskCents: cents((qb as LiveQuote).ask),
            homeCostCents: cents(costB),
            homeAgeMs: t - (vb as VenueNow).heardMs,
            edgeCents: cents(edge),
            contracts: qty / 100,
            usd: Math.round((edge * qty) / 10_000) / 100,
            readGapMs,
            by,
            listeners: this.listeners.size,
          };
          g.small.delete(id);
          g.gapOpen.set(id, { event, peak: edge });
          this.counts.gaps += 1;
          this.record(key, { t: "g", id: event.id, ms: t, a: VENUE_CODE[a], h: VENUE_CODE[b], edge, qty, gap: readGapMs, to: event.listeners });
          this.send(event);
        } else if (!g.small.has(id)) {
          g.small.add(id);
          this.heldBack += 1;
        }
      } else {
        g.small.delete(id);
        if (open) this.endGap(g, id, t, known ? "the prices moved" : "a venue of it is no longer being read");
      }
    }

    // signals: a venue's offer under the middle of the others
    for (const [venue, v] of g.venues) for (const side of SIDES) {
      if (!this.tradable.has(venue)) continue;
      const id = `${venue}|${side}`;
      const own = live.has(venue) ? v.quote[side] : null;
      const others = mids[side].filter((x) => x.venue !== venue);
      let on = false;
      let cost = 0;
      let middle = 0;
      if (own && own.ask > 0 && others.length >= rules.minOthers) {
        cost = own.ask + buyFee(feeOf(venue), own.ask);
        // the others' middle, as every game on file was sent under; another way only when one was asked for
        const fair = this.fair.way === "median" ? median(others.map((x) => x.m)) : fairFrom(this.fair.way, others.map((x) => ({ venue: x.venue, mid: x.m, spread: (x.v.quote[side] as LiveQuote).ask - (x.v.quote[side] as LiveQuote).bid, ageMs: t - x.v.movedMs[side] })), rules.minOthers, this.fair.weights);
        if (fair !== null) {
          middle = fair;
          on = middle - cost >= rules.signalCents * 100;
        }
      }
      const was = g.sigOn.get(id) ?? false;
      if (!on) g.small.delete(id);
      if (on && !was) {
        const off = g.sigOffAt.get(id);
        const due = off === undefined || t - off >= rules.rearmMs;
        const take = due ? this.takeOf(g, venue, side, own as LiveQuote, middle, feeOf(venue)) : null;
        if (take && take.micro >= this.minMicro) {
          g.small.delete(id);
          const ask = (own as LiveQuote).ask;
          // where its own offer was a little before: lower now means it is the venue that moved
          const cut = t - rules.lookbackMs;
          let before: number | null = null;
          if (v.liveSinceMs && v.liveSinceMs <= cut) for (const x of v.asks[side]) if (x.ms <= cut) before = x.ask;
          const kind = before !== null && before > ask ? "moved" : "stale";
          const readGapMs = this.gapOf(v);
          const event: LiveSignal = {
            type: "signal",
            seq: 0,
            id: this.id(t),
            at: t,
            game: key,
            league: g.head.league,
            venue,
            market: this.marketOf(g, venue, side),
            side,
            team: side === "away" ? g.head.awayCode : g.head.homeCode,
            kind,
            askCents: cents(ask),
            contracts: (own as LiveQuote).askQty / 100,
            costCents: cents(cost),
            fairCents: cents(middle),
            ...(this.fair.way === "median" ? {} : { fairBy: this.fair.way }),
            edgeCents: cents(middle - cost),
            take: { contracts: take.qty / 100, toAskCents: cents(take.toAsk), avgCostCents: cents(take.avgCost), usd: Math.round(take.micro / 10_000) / 100, levels: take.levels, depth: take.book ? "book" : "best" },
            how: v.how === "s" ? "stream" : "poll",
            readGapMs,
            ageMs: t - v.heardMs,
            others: others.map((x) => ({ venue: x.venue, midCents: cents(x.m), ageMs: t - x.v.heardMs, movedAgoMs: t - x.v.movedMs[side] })),
            by,
            ...(g.score ? { score: { away: g.score.away, home: g.score.home, period: g.score.period, clock: g.score.clock, status: g.score.status, ageMs: t - g.score.ms } } : {}),
            listeners: this.listeners.size,
          };
          g.sigOpen.set(id, event);
          this.counts.signals += 1;
          this.lastSignalAt = t;
          this.record(key, { t: "s", id: event.id, ms: t, v: VENUE_CODE[venue], s: side === "away" ? "a" : "h", ask, qty: (own as LiveQuote).askQty, cost, fair: middle, edge: middle - cost, kind, gap: readGapMs, age: event.ageMs, n: others.length, by: by ? VENUE_CODE[by.venue] : null, to: event.listeners, tq: take.qty, tto: take.toAsk, tavg: Math.round(take.avgCost), tusd: take.micro, tn: take.levels, tbk: take.book ? 1 : 0, ...(this.fair.way === "median" ? {} : { fw: this.fair.way }) });
          this.send(event);
        } else {
          // back inside the time it is taken as the same, or too small to be worth sending: nothing is said, and it
          // is looked at again at the next reading
          if (take && !g.small.has(id)) {
            g.small.add(id);
            this.heldBack += 1;
          }
          on = false;
        }
      } else if (!on && was) {
        g.sigOffAt.set(id, t);
        this.endSignal(g, id, t, !live.has(venue) ? "the venue is no longer being read" : !own || own.ask <= 0 ? "the venue's book is not known, or it has no offer" : others.length < rules.minOthers ? "too few other venues are being read to make a middle" : "the offer or the middle moved");
      }
      g.sigOn.set(id, on);
    }
  }

  private id(t: number): string {
    this.made += 1;
    return `${t.toString(36)}-${this.made.toString(36)}`;
  }

  private endSignal(g: GameNow, id: string, t: number, why: string): void {
    const made = g.sigOpen.get(id);
    if (!made) return;
    g.sigOpen.delete(id);
    this.record(g.head.key, { t: "se", id: made.id, ms: t });
    this.send({ type: "signal_end", seq: 0, id: made.id, at: t, game: g.head.key, venue: made.venue, side: made.side, lifeMs: t - made.at, why });
  }

  private endGap(g: GameNow, id: string, t: number, why: string): void {
    const open = g.gapOpen.get(id);
    if (!open) return;
    g.gapOpen.delete(id);
    this.record(g.head.key, { t: "ge", id: open.event.id, ms: t, peak: open.peak });
    this.send({ type: "gap_end", seq: 0, id: open.event.id, at: t, game: g.head.key, buyAwayOn: open.event.buyAwayOn, buyHomeOn: open.event.buyHomeOn, lifeMs: t - open.event.at, peakCents: cents(open.peak), why });
  }

  private endAll(g: GameNow, t: number, why: string): void {
    for (const id of [...g.sigOpen.keys()]) this.endSignal(g, id, t, why);
    for (const id of [...g.gapOpen.keys()]) this.endGap(g, id, t, why);
    g.sigOn.clear();
    g.small.clear();
  }

  private send(e: LiveEvent): void {
    this.seq += 1;
    e.seq = this.seq;
    this.ring.push(e);
    if (this.ring.length > this.ringSize) this.ring.shift();
    for (const hear of this.listeners) {
      try {
        hear(e);
      } catch {
        // a listener that fails is its own affair
      }
    }
  }

  // ---- what it answers ----

  /** Hear every event from now on. Returns what stops it. */
  listen(hear: (e: LiveEvent) => void): () => void {
    this.listeners.add(hear);
    return () => void this.listeners.delete(hear);
  }

  get listening(): number {
    return this.listeners.size;
  }

  /**
   * The events kept that came after `seq` of the run `boot`. A listener that was last heard
   * under another run is given all that is kept: the count began again, and it missed them.
   */
  since(boot: number, seq: number): LiveEvent[] {
    return boot === this.boot ? this.ring.filter((e) => e.seq > seq) : [...this.ring];
  }

  /** Every event kept, oldest first. */
  kept(): LiveEvent[] {
    return [...this.ring];
  }

  /** The last `most` events of the kinds asked for, newest last. */
  recent(most = 50, types: ReadonlyArray<LiveEvent["type"]> = ["signal", "gap"]): LiveEvent[] {
    return this.ring.filter((e) => types.includes(e.type)).slice(-most);
  }

  /** Every signal and gap open now. */
  open(): Array<LiveSignal | LiveGap> {
    const out: Array<LiveSignal | LiveGap> = [];
    for (const g of this.games_.values()) {
      out.push(...g.sigOpen.values());
      for (const o of g.gapOpen.values()) out.push(o.event);
    }
    return out.sort((a, b) => a.seq - b.seq);
  }

  /** Each game as it stands: the middle, and each venue's book with its fee and its age. */
  board(nowMs = this.now()): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const g of this.games_.values()) {
      const side = (venue: Venue, q: LiveQuote | null): Record<string, number> | null =>
        q && (q.bid > 0 || q.ask > 0)
          ? { bidCents: cents(q.bid), askCents: cents(q.ask), ...(q.ask > 0 ? { costCents: cents(q.ask + buyFee(playFeeAt(g.head, venue, nowMs), q.ask)), contracts: q.askQty / 100 } : {}) }
          : null;
      const mid = (s: Side): number[] => [...g.venues.values()].flatMap((v) => (this.counts_(v, nowMs) && v.quote[s] && (v.quote[s] as LiveQuote).bid > 0 && (v.quote[s] as LiveQuote).ask > 0 ? [((v.quote[s] as LiveQuote).bid + (v.quote[s] as LiveQuote).ask) / 2] : []));
      const [away, home] = [mid("away"), mid("home")];
      out.push({
        game: g.head.key,
        league: g.head.league,
        away: g.head.awayCode,
        home: g.head.homeCode,
        scheduledStart: new Date(g.head.startMs).toISOString(),
        ...(g.score ? { score: { away: g.score.away, home: g.score.home, period: g.score.period, clock: g.score.clock, status: g.score.status, ageMs: nowMs - g.score.ms } } : {}),
        fair: { awayCents: away.length >= 2 ? cents(median(away)) : null, homeCents: home.length >= 2 ? cents(median(home)) : null, venues: Math.min(away.length, home.length) },
        venues: VENUES.filter((v) => g.venues.has(v)).map((venue) => {
          const v = g.venues.get(venue) as VenueNow;
          return { venue, tradable: this.tradable.has(venue), how: v.how === "s" ? "stream" : "poll", counted: this.counts_(v, nowMs), readGapMs: this.gapOf(v), ageMs: v.heardMs ? nowMs - v.heardMs : null, away: side(venue, v.quote.away), home: side(venue, v.quote.home) };
        }),
        open: { signals: g.sigOpen.size, gaps: g.gapOpen.size },
      });
    }
    return out;
  }

  /**
   * One game as a hedge of a position in it needs it (playHedge.ts): the fair price of each club
   * and the book of each venue an order can be placed on. The fair price is the one a signal is
   * measured against, made here from every venue that counts, the holder's own among them: he
   * is asking what the club is worth, not whether his venue is behind the others. Null when the
   * game is not being read.
   */
  hedgeGame(key: string, nowMs = this.now()): HedgeGame | null {
    const g = this.games_.get(key);
    if (!g) return null;
    const fair = (side: Side): number | null => {
      const from = [...g.venues.entries()].flatMap(([venue, v]) => {
        const q = v.quote[side];
        return this.counts_(v, nowMs) && q && q.bid > 0 && q.ask > 0 ? [{ venue, mid: (q.bid + q.ask) / 2, spread: q.ask - q.bid, ageMs: nowMs - v.movedMs[side] }] : [];
      });
      if (from.length < 2) return null;
      const f = this.fair.way === "median" ? median(from.map((x) => x.mid)) : fairFrom(this.fair.way, from, 2, this.fair.weights);
      return f === null ? null : Math.round(f);
    };
    const books: HedgeBook[] = [];
    for (const [venue, v] of g.venues) {
      if (!this.tradable.has(venue) || !this.counts_(v, nowMs)) continue;
      books.push({ venue, taker: playFeeAt(g.head, venue, nowMs), maker: HEDGE_MAKER[venue] ?? playFeeAt(g.head, venue, nowMs), quote: { away: v.quote.away, home: v.quote.home }, ageMs: v.heardMs ? nowMs - v.heardMs : null });
    }
    const begun = g.score ? g.score.status === "IN_PROGRESS" || (g.score.period >= 1 && !/^(SCHEDULED|PRE|POSTPONED|CANCELED|CANCELLED|DELAYED|SUSPENDED|TBD)/.test(g.score.status)) : nowMs >= g.head.startMs;
    return { key: g.head.key, league: g.head.league, awayCode: g.head.awayCode, homeCode: g.head.homeCode, begun, fair: { away: fair("away"), home: fair("home") }, books };
  }

  /** The games being read, for a reader choosing one. */
  gameKeys(): Array<{ key: string; away: string; home: string }> {
    return [...this.games_.values()].map((g) => ({ key: g.head.key, away: g.head.awayCode, home: g.head.homeCode }));
  }

  health(): Record<string, unknown> {
    const w = this.work;
    let open = 0;
    for (const g of this.games_.values()) open += g.sigOpen.size + g.gapOpen.size;
    return {
      games: this.games_.size,
      listeners: this.listeners.size,
      sends: this.sends,
      sinceStart: { ...this.counts, heldBackSmall: this.heldBack },
      openNow: open,
      lastSignalAt: this.lastSignalAt ? new Date(this.lastSignalAt).toISOString() : null,
      // what working a reading into its game costs this thread
      work: { readings: w.readings, meanMicros: w.readings ? Math.round(w.ns / w.readings / 100) / 10 : 0, maxMicros: Math.round(w.maxNs / 100) / 10 },
    };
  }
}

/**
 * A recorded game put through the engine as if it were being played now: its readings in the
 * order they arrived, a read of each venue where its "k" lines say there was one, and a tick a
 * second. What the engine would have sent, to try a rule on games already on file. The file
 * holds each book's best price alone, so a size here is the size at the best price.
 *
 * The record keeps how many times a venue was read in each ten seconds and the longest wait,
 * not when each read was: they are put evenly, after the longest wait, and ten seconds whose
 * longest wait is over `liveGapMs` are one read at their end. So a venue's dropping out and
 * coming back is placed to within a few seconds here, where a game being played is placed to
 * the read.
 */
export function playThrough(game: PlayGame, opts: Pick<PlayLiveOptions, "rules" | "record" | "tradable" | "minUsd" | "fair"> = {}): { live: PlayLive; events: LiveEvent[] } {
  let clock = 0;
  const live = new PlayLive({ ...opts, now: () => clock, ring: 1 });
  const events: LiveEvent[] = [];
  live.listen((e) => void events.push(e));
  const head = game.head;
  if (!head) return { live, events };
  const key = head.key;
  const gapMs = (opts.rules ?? PLAY_RULES).liveGapMs;
  const steps: Array<{ ms: number; order: number; run: () => void }> = [];
  let from = Infinity;
  let to = -Infinity;
  for (const venue of VENUES) {
    for (const side of SIDES) for (const q of game.quotes[venue]?.[side] ?? []) {
      steps.push({ ms: q.ms, order: 0, run: () => live.quote(venue, key, side, q.ms, q.venueMs, q) });
      if (q.ms < from) from = q.ms;
      if (q.ms > to) to = q.ms;
    }
    let prev = -Infinity;
    for (const s of [...(game.seen[venue] ?? [])].sort((a, b) => a.ms - b.ms)) {
      const start = s.ms - prev > PLAY_SEEN_EVERY_MS + gapMs ? s.ms - PLAY_SEEN_EVERY_MS : prev;
      prev = s.ms;
      // ten seconds with a wait in them longer than a venue that counts can have: where that wait fell is not on
      // file, so the venue is given the one read that ends them, and does not count through them (as in the replay)
      const n = s.maxGapMs > gapMs ? 1 : Math.max(1, s.reads);
      const even = (s.ms - start) / n;
      // the longest wait first when it was longer than an even spread, then the rest evenly
      const first = n > 1 && s.maxGapMs > even && s.maxGapMs < s.ms - start ? start + s.maxGapMs : start + even;
      for (let i = 0; i < n; i += 1) {
        const ms = Math.round(n === 1 ? s.ms : first + ((s.ms - first) * i) / (n - 1));
        steps.push({ ms, order: 1, run: () => live.read(venue, key, ms, s.how) });
      }
    }
  }
  for (const h of game.holes) steps.push({ ms: h.ms, order: 0, run: () => live.hole(h.venue, key, h.ms) });
  for (const x of game.scores) steps.push({ ms: x.ms, order: 0, run: () => live.score(key, x) });
  if (Number.isFinite(from)) for (let ms = from + 1_000; ms <= to; ms += 1_000) steps.push({ ms, order: 2, run: () => live.tick(ms) });
  steps.sort((a, b) => a.ms - b.ms || a.order - b.order);
  clock = steps.length ? steps[0].ms : 0;
  live.games([head], clock);
  for (const step of steps) {
    clock = step.ms;
    step.run();
  }
  live.stop(clock);
  return { live, events };
}
