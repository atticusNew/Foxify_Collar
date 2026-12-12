/**
 * THE PLAY REPLAY: what the play record (playRecord.ts) says about a game in play, in the three
 * questions speed is bought to answer.
 *
 *   WHO MOVES FIRST. A jump is the middle price across the venues moving by `jumpCents` or more
 *   inside `jumpWithinMs` and staying moved. For each jump, each venue's time is the first
 *   reading at which its own middle was past the halfway point of the move. The venue with the
 *   earliest time led; the others' waits are how long their old price stood. One move is one
 *   jump. The next is measured from no earlier than where the last one's measure ended, not
 *   from a price in the middle of it. A move that goes on the same way, with its first venue
 *   inside the look-back of the last venue of the one before, is that one's next leg (a goal
 *   moves the venues at once on wide quotes and again some ten seconds on as their books
 *   re-form): the jump's end price is carried on, and who was first stays who was first. A
 *   venue's middle here leaves out a quote pulled: one whose two sides both went apart by more
 *   than a cent about where it stood (at a whistle), or that is crossed, has not moved, and
 *   moves neither the venues' middle nor the venue's time (playStood). Whether there was a
 *   move at all is asked once more, more strictly: a jump must also be a move in the venues'
 *   middle read with a side taken away left out (the other side left about where it was),
 *   which is how a goal reaches a venue and also how nothing does. The move that closes the market
 *   (a winner in overtime) has no middle to end at, the venues showing 99 bid and nothing
 *   offered: its end is made of the sides they show (`closed`). The scoreboard's change is
 *   put beside the first jump after which it came that went the scorer's way. A
 *   venue's time is its middle's first reading past halfway, unless it took the move back:
 *   within `jumpHoldMs` its whole quote was on the old side of halfway again (in a fall its bid
 *   above halfway, in a rise its ask below) and its middle was not past halfway again before
 *   that time was up. A bid pulled for three seconds and put back takes the middle past halfway
 *   and is not the move. A middle that swings back across halfway is not a move taken back: for
 *   some ten seconds after a goal a venue's quote is wide (a bid at 17 under an ask at 39) and
 *   its middle goes where the far side is put, while the side the news took away stays gone.
 *   Nor is one step back in a climb (69 / 71, then 67 / 69, then 70 / 71 a second on). A venue
 *   is looked at from fifteen seconds before the measure opens, so that one well ahead of the
 *   rest is timed where it went; but one whose middle was on the old side of halfway then and
 *   again as the measure opened is timed from the opening on: what it did between and took back
 *   (in basketball, a basket answered by a basket) was not this move.
 *
 *   HOW LONG A GAP LIVES. A gap is one club bought on one venue and the other club on another
 *   for less than the $1 the pair pays, after both venues' taker fees in play: the lock the
 *   board's crossings replay counts, read here seconds apart instead of a minute apart. Each
 *   gap has the moment it opened, how long it stood, what it was worth, and what was left of it
 *   a quarter second, a second, two and five seconds after it opened.
 *
 *   WHAT A STALE PRICE IS WORTH. A signal is one venue offering a club for `signalCents` or
 *   more under the middle of the other venues, after its taker fee. There are two ways to get
 *   there and they mean opposite things, so they are kept apart:
 *     stale  the others moved up and this venue's offer stayed where it was: the price a fast
 *            order is after;
 *     moved  this venue's own offer came down into it inside the last `lookbackMs`: it is the
 *            venue that moved, and the others that are behind.
 *   Each signal is followed at each delay: an order at the price seen, arriving that much
 *   later, is filled only if the offer is still there, and what it bought is marked 1, 10 and
 *   60 seconds after the fill against the middle of every venue and against that venue's own
 *   bid less its fee.
 *
 * WHAT A TIME MEANS. A venue read by stream that stamps its changes (Kalshi, and Polymarket US
 * when its stream is on) is timed by the venue's own clock, set against this machine's by the
 * fastest arrival of the game: a change's time is its own stamp plus the least any change took
 * to get here. That least is the road and the difference of the two clocks together, so the
 * time is "when it would have arrived with nothing in its way", and a moment this machine was
 * slow to read a change (a busy process, a slow packet) is not written into who moved first.
 * It is never later than the arrival. A venue whose stamps usually trail their arrival by
 * seconds is not stamping the change of its book: its clock is left alone, and the coverage
 * says so (`clockLeft`). A change with no stamp, and every change of a file written before stamps were kept apart
 * (version 1), is timed when it arrived. A venue read by poll is timed at the read that first
 * saw the change, so its change happened up to one read gap earlier: its time is late by up to
 * that gap, never early. Nothing here is counted on a price that was not read again:
 *   - a lead is only called when it is longer than the read gap that could explain it; the rest
 *     are "too close to call";
 *   - a gap counts as having STOOD only when it outlasted the read gap of both its venues, so
 *     each was read again and still showed it. Two polls a few milliseconds apart each seeing
 *     the same move look like a gap of a few milliseconds; that is the polls, not the market.
 *     Such a gap is counted as seen once and is in no dollar figure;
 *   - a gap or a signal is followed at a delay only when its venues had been read again by
 *     then (the delay is at least the read gap, or it went on standing for a read gap past
 *     it). Otherwise that row says not known, and is in no average.
 * So a venue polled every second can say what an order a second or more late would have found,
 * and nothing about a quarter of a second. Only a stream can.
 *
 * A venue is used at a moment only if it was being read then at least every `liveGapMs`
 * (its "k" lines). A venue read less often than that (Polymarket US's 30-second copy) is in the
 * coverage table and left out of every timed figure: a price that old would look like a gap.
 *
 * WHAT WAS SENT. With the live engine on (playLive.ts) the record also holds each stale price
 * and each gap as it was said at the time. Those are graded here by the same following as the
 * replay's own, from the moment each was sent: an order that many milliseconds after the
 * message, at the price in the message. Two marks are added that only a sent signal has a use
 * for. THE CLOSE: for a signal sent before the game began, the middle of every venue when the
 * scoreboard first showed the game under way, less what was paid: was the price beaten by the
 * time the game started. THE RESULT: what the contract paid when the game ended, less what was
 * paid. One game's result is a coin; it is given with its standard error and means little
 * under some hundreds of signals. The close says the same thing sooner.
 *
 * Paper only: what the books showed, after published fees. No order was placed, no queue is
 * modelled, and a size shown is the size at the best price when it was read.
 *
 * Units inside: hundredths of a cent, hundredths of a contract, micro-dollars (lockMath.ts).
 * Figures in a result are cents and dollars.
 */

import type { FeeTerms } from "./analytics";
import { buyFee, sellFee } from "./lockMath";
import type { PlayFairParts } from "./playFair";
import { PLAY_SEEN_EVERY_MS, playFeeAt, type PlayGame, type PlayHead, type PlayQuote, type PlayScore } from "./playRecord";
import type { PlayRefParts } from "./playRef";

/** changes a stream must have stamped in a game before its clock is set against this machine's */
export const PLAY_CLOCK_MIN_STAMPS = 20;
/** a stamp that would move a change earlier than this is not believed, and the arrival stands */
export const PLAY_CLOCK_MAX_LATE_MS = 10_000;
/**
 * A venue whose changes usually arrive this much later than its fastest is not stamping the
 * moment its book changed (the stamp may be its last trade's, or its last full snapshot's):
 * its clock is not used, and it is timed by arrival.
 */
export const PLAY_CLOCK_USUAL_MAX_MS = 2_000;
import { SIDES, VENUES, VENUE_NAME, type Side, type Venue } from "./types";

export interface PlayRules {
  /** a jump is the middle moving this far, cents */
  jumpCents: number;
  /** inside this long */
  jumpWithinMs: number;
  /** and still at least half as far this long after */
  settleMs: number;
  /** a venue past halfway of a move whose whole quote is back on the old side of halfway within this long, and is still short of halfway when it is up, took the move back: that reading was not its move */
  jumpHoldMs: number;
  /** a gap is a lock worth at least this after fees, cents a contract */
  lockEdgeCents: number;
  /** a signal is an offer this far under the others' middle after its fee, cents */
  signalCents: number;
  /** how late an order arrives */
  delaysMs: number[];
  /** how long after the fill a signal is marked */
  horizonsMs: number[];
  /** a venue read less often than this is left out of the timed figures */
  liveGapMs: number;
  /** contracts a trade is counted at, when the book held them */
  size: number;
  /** a signal needs this many other venues to make a middle */
  minOthers: number;
  /** a signal that goes and comes back inside this long is the same signal */
  rearmMs: number;
  /** a signal whose own offer came down inside this long is the venue moving, not a stale price */
  lookbackMs: number;
}

export const PLAY_RULES: PlayRules = {
  jumpCents: 3,
  jumpWithinMs: 30_000,
  settleMs: 20_000,
  jumpHoldMs: 5_000,
  lockEdgeCents: 0.5,
  signalCents: 1,
  delaysMs: [0, 250, 1_000, 2_000, 5_000],
  horizonsMs: [1_000, 10_000, 60_000],
  liveGapMs: 5_000,
  size: 100,
  minOthers: 2,
  rearmMs: 5_000,
  lookbackMs: 5_000,
};

/** A venue's readings of one side, in time order, as columns. */
export interface PlayTrack {
  ms: number[];
  bid: number[];
  bidQty: number[];
  ask: number[];
  askQty: number[];
}
type Track = PlayTrack;

/** The index of the last entry at or before `t`; -1 with none. */
export function lastAt(ms: number[], t: number): number {
  let lo = 0;
  let hi = ms.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ms[mid] <= t) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return at;
}

export const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const quantile = (xs: number[], q: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const cents = (units: number): number => Math.round(units) / 100;
const usd = (micro: number): number => Math.round(micro / 10_000) / 100;

export interface PlayCoverage {
  venue: Venue;
  /** "stream", "poll", or "none" when the venue was never read for this game */
  how: "stream" | "poll" | "none";
  /** lines of a changed book kept */
  quotes: number;
  trades: number;
  /** the usual longest wait between two reads, ms; 0 for a stream */
  readGapMs: number;
  /** the share of the game's record in which the venue was being read often enough to be used */
  usedShare: number;
  /** why it is left out of the timed figures, when it is */
  leftOut?: string;
  /**
   * A stream timed by the venue's own clock: how many changes carried its stamp, the least one
   * took to arrive (the road and the difference of the two clocks together), and how much
   * later than that the others arrived. Not there when the venue is timed by arrival.
   */
  clock?: {
    stamped: number;
    leastMs: number;
    /** the venue's stamps come in steps of this many ms (absent for a millisecond): each time is put at the end of its step */
    stepMs?: number;
    /** the least of the game's later half less that of its earlier half: the two clocks moving apart, or the road changing */
    driftMs?: number;
    lateMs: { median: number; p99: number; max: number };
  };
  /** why a stream that stamps its changes is timed by arrival all the same */
  clockLeft?: string;
}

export interface PlayJump {
  key: string;
  ms: number;
  fromCents: number;
  toCents: number;
  /** each venue that made the move, earliest first: when its middle was past halfway, and its read gap */
  order: Array<{ venue: Venue; ms: number; readGapMs: number }>;
  /** when the move went on in a further leg: the last venue of the last leg. `toCents` is then where that leg ended */
  untilMs?: number;
  /** the moment `fromCents` is the middle of: where the measure of this move opened. Not kept in a card */
  sinceMs?: number;
  /** its measure opened where the last jump's ended: the two moves were back to back. Not kept in a card */
  follows?: true;
  /** the venues had stopped quoting both sides when its measure ended: the move that closed the market (a winner in overtime). `toCents` is then made of the sides they still showed. Not kept in a card */
  closed?: true;
  /** the scoreboard's change that is this move's: by the club the move went to, within three minutes after it, with no later jump that club's way before the change. `boardLagMs` is the change less the jump, and is under zero for a board that was ahead */
  score?: { away: number; home: number; note: string; boardLagMs: number };
}

export interface PlayLock {
  key: string;
  /** the venue the away club is bought on, and the venue the home club is bought on */
  away: Venue;
  home: Venue;
  openMs: number;
  lifeMs: number;
  /** still open when the record ended */
  openEnded: boolean;
  /** hundredths of a cent a contract at the open, and at its widest */
  edge: number;
  peak: number;
  /** hundredths of a contract both books held at the open */
  qty: number;
  /** the longer read gap of its two venues, ms: how long it had to last for both to have been read again */
  needMs: number;
  /** it outlasted that: both venues were read again and still showed it */
  stood: boolean;
  /** by delay: the edge then and the size then; null when not known (a venue not read again by then, not being read, or with no offer) */
  after: Array<{ edge: number; qty: number } | null>;
}

export interface PlayFill {
  /** the price paid with its fee, hundredths of a cent, and the size there */
  cost: number;
  qty: number;
  /** by horizon: against every venue's middle, and against this venue's own bid less its fee; null with none to mark against */
  toFair: Array<number | null>;
  toExit: Array<number | null>;
}

export interface PlaySignal {
  key: string;
  venue: Venue;
  side: Side;
  ms: number;
  ask: number;
  /** ask and fee, the others' middle, and the difference, hundredths of a cent */
  cost: number;
  fair: number;
  edge: number;
  askQty: number;
  /** stale: the others moved and this offer stayed. moved: this venue's own offer came down into it. */
  kind: "stale" | "moved";
  /** the venue's read gap, ms, and how long the signal went on */
  needMs: number;
  lifeMs: number;
  /** by delay: the fill, "gone" when the offer was no longer there, "unknown" when the venue had not been read again by then */
  fills: Array<PlayFill | "gone" | "unknown">;
}

/** A stale price that was sent as it was seen, followed from the moment it was sent. */
export interface PlayGradedSignal extends PlaySignal {
  id: string;
  /** how long before it was sent its venue's book was last read */
  ageMs: number;
  /** listeners it was handed to */
  heardBy: number;
  /**
   * What was there to take when it was sent: the contracts at prices still under the middle,
   * down to `toAsk`, their average cost with the fee, and the micro-dollars under the middle
   * of buying them all; `book` when that was counted down the venue's book. For a line written
   * before this was kept it is the best price alone.
   */
  take: { qty: number; toAsk: number; avgCost: number; usd: number; levels: number; book: boolean };
  /**
   * Bought at the soonest delay the record can speak for, when the offer was still there: what
   * was paid, the close less that (null when it was sent after the game began, or the close is
   * not known), and the result less that (null until the game is over).
   */
  held: { delayMs: number; cost: number; qty: number; close: number | null; result: number | null } | null;
}

/** A gap that was sent as it was seen, followed from the moment it was sent. */
export interface PlayGradedGap extends PlayLock {
  id: string;
  heardBy: number;
}

/** One game's findings, as lists the summary adds up. */
export interface PlayParts {
  key: string;
  label: string;
  startMs: number;
  fromMs: number;
  toMs: number;
  coverage: PlayCoverage[];
  scoreChanges: number;
  lastScore: { away: number; home: number; status: string } | null;
  jumps: PlayJump[];
  locks: PlayLock[];
  signals: PlaySignal[];
  /** what the live engine sent while the game was read, graded; empty lists when it was off */
  sent: { signals: PlayGradedSignal[]; locks: PlayGradedGap[]; closeAtMs: number | null; winner: Side | null };
  /** the sportsbooks beside the venues (playRef.ts): null when the record holds no price of theirs; not there when the game was not worked whole (playFair.ts playWhole) */
  ref?: PlayRefParts | null;
  /** the fair prices tested (playFair.ts); not there when the game was not worked whole */
  fair?: PlayFairParts;
  notes: string[];
}

/** the scoreboard's words for a game that has not begun */
const NOT_BEGUN = /^(SCHEDULED|PRE|POSTPONED|CANCELED|CANCELLED|DELAYED|SUSPENDED|TBD)/;

/**
 * The time of each change of one side of a stamped stream's book, in the file's order: the
 * venue's own stamp plus `leastMs`, the least a change took to arrive. Never later than the
 * arrival; the arrival itself for a change with no stamp or with a stamp not to be believed;
 * and never before the change ahead of it, since the file's order is the order they were made in.
 * `stepMs` is how finely the venue stamps (1 for a millisecond).
 */
export function playOwnTimes(list: PlayQuote[], leastMs: number, stepMs = 1): number[] {
  let before = -Infinity;
  return list.map((q) => {
    let ms = q.ms;
    if (q.venueMs > 0) {
      // a stamp kept in steps says the change was made somewhere in that step: its end, so the time is never early
      const own = q.venueMs + (stepMs - 1) + leastMs;
      if (own < ms && ms - own <= PLAY_CLOCK_MAX_LATE_MS) ms = own;
    }
    ms = Math.max(ms, before);
    before = ms;
    return ms;
  });
}

/** One reading of a side of a venue's book: hundredths of a cent and of a contract, 0 for an empty side. */
export interface PlayReading {
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
}

/** The middle of a reading's bid and ask; null when either side is empty. */
export const playMid = (q: { bid: number; ask: number } | null): number | null => (q && q.bid > 0 && q.ask > 0 ? (q.bid + q.ask) / 2 : null);

/**
 * A game's record set out to be asked about: each timed venue's readings in the order they
 * were made, when each was being read often enough to be used, and what a taker paid there.
 * The replay's own three questions and the others asked of the same record (the sportsbooks
 * beside the venues, playRef.ts; which fair price says most, playFair.ts) all read the game
 * through this, so that a venue counts, and a time means, the same thing in each of them.
 */
export interface PlayBooks {
  key: string;
  head: PlayHead | null;
  /** the first and the last reading of any venue; Infinity and -Infinity with none */
  fromMs: number;
  toMs: number;
  /** the venues read often enough to be timed */
  venues: Venue[];
  /** each timed venue's readings of a side as columns, in time order; a hole is an empty reading */
  tracks: Map<Venue, Record<Side, PlayTrack>>;
  coverage: PlayCoverage[];
  notes: string[];
  /** every moment a reading of a timed venue changed, in order */
  times: number[];
  /** was the venue being read at `t` at least every `liveGapMs` */
  isLive(v: Venue, t: number): boolean;
  /** a venue's reading of a side at `t`: null when it was not being read then or had read nothing yet */
  quoteAt(v: Venue, side: Side, t: number): PlayReading | null;
  /** the middle of the venues' middles of a side at `t`, leaving `but` out; null with fewer than `least` */
  middleAt(side: Side, t: number, least: number, but?: Venue): number | null;
  /** the longest a read of a venue can have been in coming around `t`, ms; 0 for a stream */
  gapAt(v: Venue, t: number): number;
  /** the fee a taker pays on a venue at `t` */
  feeOf(v: Venue, t: number): FeeTerms;
}

/** Set one game's record out for its questions (PlayBooks). */
export function playBooks(game: PlayGame, rules: Pick<PlayRules, "liveGapMs"> = PLAY_RULES): PlayBooks {
  const head = game.head;
  const key = head?.key ?? "";
  const notes: string[] = [];

  // ---- each venue: its readings as columns, when it was being read, and how finely ----
  const tracks = new Map<Venue, Record<Side, Track>>();
  const liveOf = new Map<Venue, Array<[number, number]>>();
  const gapOf = new Map<Venue, number>();
  const coverage: PlayCoverage[] = [];
  let fromMs = Infinity;
  let toMs = -Infinity;
  for (const v of VENUES) {
    for (const side of SIDES) for (const q of game.quotes[v]?.[side] ?? []) {
      if (q.ms < fromMs) fromMs = q.ms;
      if (q.ms > toMs) toMs = q.ms;
    }
  }
  for (const v of VENUES) {
    const seen = [...(game.seen[v] ?? [])].sort((a, b) => a.ms - b.ms);
    const raw = game.quotes[v];
    const quotes = (raw?.away.length ?? 0) + (raw?.home.length ?? 0);
    const trades = game.trades.filter((t) => t.venue === v).length;
    if (!raw || !quotes) {
      coverage.push({ venue: v, how: "none", quotes: 0, trades, readGapMs: 0, usedShare: 0, leftOut: "not read for this game" });
      continue;
    }
    const stream = seen.length > 0 && seen.filter((s) => s.how === "s").length * 2 > seen.length;
    const typical = median(seen.map((s) => s.maxGapMs)) ?? 0;
    const readGapMs = stream ? 0 : Math.round(typical);
    // the stretches it was read often enough. A "k" line speaks for the time since the line before
    // it, and its longest wait counts the wait across that line too. After a longer silence than a
    // venue read that often can leave (the service restarted, the file was cut), a line speaks only
    // for the ten seconds it was summed over.
    const live: Array<[number, number]> = [];
    let prev = -Infinity;
    for (const s of seen) {
      const from = s.ms - prev > PLAY_SEEN_EVERY_MS + rules.liveGapMs ? s.ms - PLAY_SEEN_EVERY_MS : prev;
      prev = s.ms;
      if (s.maxGapMs > rules.liveGapMs) continue;
      const last = live[live.length - 1];
      if (last && from <= last[1]) last[1] = s.ms;
      else live.push([from, s.ms]);
    }
    const holes = game.holes.filter((h) => h.venue === v).map((h) => h.ms);
    // a stream that stamps its changes: its clock against this machine's, by the fastest arrivals of the game
    let clock: PlayCoverage["clock"];
    let clockLeft: string | undefined;
    let least = 0;
    let step = 1;
    if (stream && game.version >= 2) {
      const took: number[] = [];
      for (const s of SIDES) for (const q of raw[s]) if (q.venueMs > 0) took.push(q.ms - q.venueMs);
      if (took.length >= PLAY_CLOCK_MIN_STAMPS) {
        // the hundredth fastest in a hundred, not the very fastest: one stamp that is wrong must not set the clock
        least = quantile(took, 0.01) as number;
        const late = took.map((t) => Math.max(0, t - least)).filter((t) => t <= PLAY_CLOCK_MAX_LATE_MS);
        // how finely the venue stamps: twenty stamps that all end in 0 are not chance
        const stamps = SIDES.flatMap((s) => raw[s].filter((q) => q.venueMs > 0));
        step = [1000, 100, 10].find((n) => stamps.every((q) => q.venueMs % n === 0)) ?? 1;
        // the two clocks moving apart over the game would show as the least of its later half differing from its earlier half's
        stamps.sort((a, b) => a.ms - b.ms);
        const half = Math.floor(stamps.length / 2);
        const leastOf = (part: PlayQuote[]): number => quantile(part.map((q) => q.ms - q.venueMs), 0.01) as number;
        // a venue whose changes usually arrive seconds after their stamps is stamping something else than the change
        const usual = median(took.map((t) => Math.max(0, t - least))) ?? 0;
        if (usual > PLAY_CLOCK_USUAL_MAX_MS) clockLeft = `its stamps are usually ${(usual / 1000).toFixed(1)}s older than the fastest arrival: not the time its book changed`;
        else clock = {
          stamped: took.length,
          leastMs: least,
          ...(step > 1 ? { stepMs: step } : {}),
          ...(half >= PLAY_CLOCK_MIN_STAMPS ? { driftMs: leastOf(stamps.slice(half)) - leastOf(stamps.slice(0, half)) } : {}),
          lateMs: { median: Math.round(median(late) ?? 0), p99: Math.round(quantile(late, 0.99) ?? 0), max: late.reduce((m, t) => Math.max(m, t), 0) },
        };
      }
    }
    const side = (list: PlayQuote[]): Track => {
      const times = clock ? playOwnTimes(list, least, step) : null;
      const timed = times ? list.map((q, i) => (times[i] === q.ms ? q : { ...q, ms: times[i] })) : list;
      // a hole is a book not known: an empty reading at that moment, until the next real one
      const rows = [...timed, ...holes.map((ms) => ({ ms, venueMs: 0, bid: 0, bidQty: 0, ask: 0, askQty: 0 }))].sort((a, b) => a.ms - b.ms);
      return { ms: rows.map((q) => q.ms), bid: rows.map((q) => q.bid), bidQty: rows.map((q) => q.bidQty), ask: rows.map((q) => q.ask), askQty: rows.map((q) => q.askQty) };
    };
    const span = toMs - fromMs;
    const used = live.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, toMs) - Math.max(a, fromMs)), 0);
    const cov: PlayCoverage = { venue: v, how: stream ? "stream" : "poll", quotes, trades, readGapMs, usedShare: span > 0 ? Math.round((used / span) * 1000) / 1000 : 0, ...(clock ? { clock } : {}), ...(clockLeft ? { clockLeft } : {}) };
    if (!seen.length) cov.leftOut = "no record of when it was read";
    else if (!live.length) cov.leftOut = `read every ${Math.round(typical / 1000)}s at best, too seldom to time anything in play`;
    coverage.push(cov);
    if (!live.length) continue;
    tracks.set(v, { away: side(raw.away), home: side(raw.home) });
    liveOf.set(v, live);
    gapOf.set(v, readGapMs);
  }
  const venues = [...tracks.keys()];
  const seenOf = new Map<Venue, Array<{ ms: number; gap: number }>>();
  for (const v of venues) seenOf.set(v, [...(game.seen[v] ?? [])].sort((a, b) => a.ms - b.ms).map((s) => ({ ms: s.ms, gap: s.how === "s" ? 0 : s.maxGapMs })));
  /**
   * The longest a read of a venue can have been in coming around a moment: the longest wait of
   * the "k" line that covers it and of the line after. 0 for a stream.
   */
  const gapAt = (v: Venue, t: number): number => {
    const seen = seenOf.get(v) as Array<{ ms: number; gap: number }>;
    let lo = 0;
    let hi = seen.length - 1;
    let at = seen.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (seen[mid].ms >= t) {
        at = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    if (at >= seen.length) return gapOf.get(v) ?? 0;
    return Math.max(seen[at].gap, seen[at + 1]?.gap ?? 0);
  };
  /** the fee a taker pays on a venue at a moment: its fee before the start until the scheduled start, where it has one */
  const feeOf = (v: Venue, t: number): FeeTerms => playFeeAt(head, v, t);
  for (const v of venues) if (!head?.venues[v]) notes.push(`${VENUE_NAME[v]}: its fee is not in the record; counted as none`);

  const isLive = (v: Venue, t: number): boolean => {
    const live = liveOf.get(v) as Array<[number, number]>;
    let lo = 0;
    let hi = live.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (live[mid][1] < t) lo = mid + 1;
      else if (live[mid][0] > t) hi = mid - 1;
      else return true;
    }
    return false;
  };
  /** a venue's reading of a side at `t`: null when it was not being read then or had read nothing yet */
  const quoteAt = (v: Venue, side: Side, t: number): PlayReading | null => {
    if (!isLive(v, t)) return null;
    const tr = (tracks.get(v) as Record<Side, Track>)[side];
    const i = lastAt(tr.ms, t);
    return i < 0 ? null : { bid: tr.bid[i], bidQty: tr.bidQty[i], ask: tr.ask[i], askQty: tr.askQty[i] };
  };
  const midOf = playMid;
  /** the middle of the venues' middles of a side at `t`, leaving `but` out; null with fewer than `least` */
  const middleAt = (side: Side, t: number, least: number, but?: Venue): number | null => {
    const mids: number[] = [];
    for (const v of venues) {
      if (v === but) continue;
      const m = midOf(quoteAt(v, side, t));
      if (m !== null) mids.push(m);
    }
    return mids.length >= least ? (median(mids) as number) : null;
  };

  // ---- every moment a reading changed, in order ----
  const all: number[] = [];
  for (const v of venues) for (const side of SIDES) for (const ms of (tracks.get(v) as Record<Side, Track>)[side].ms) all.push(ms);
  all.sort((a, b) => a - b);
  const times = all.filter((t, i) => i === 0 || t !== all[i - 1]);
  return { key, head, fromMs, toMs, venues, tracks, coverage, notes, times, isLive, quoteAt, middleAt, gapAt, feeOf };
}

/** What the scoreboard's lines say of a game: each change of the score, when it was first shown under way, and who won. */
export interface PlayScoreFacts {
  /** the scoreboard's readings in time order */
  scores: PlayScore[];
  /** each reading whose score was not the one before it, and the club that scored (null when both scores changed, or one went down) */
  changes: Array<{ ms: number; away: number; home: number; note: string; by: Side | null }>;
  /** when the scoreboard first showed the game under way; null when it never did */
  begunMs: number | null;
  /** the club ahead when the scoreboard said FINAL; null until then, and for a tie */
  winner: Side | null;
}

export function playScoreFacts(game: PlayGame): PlayScoreFacts {
  const scores = [...game.scores].sort((a, b) => a.ms - b.ms);
  const changes: PlayScoreFacts["changes"] = [];
  for (let i = 1; i < scores.length; i += 1) {
    const da = scores[i].away - scores[i - 1].away;
    const dh = scores[i].home - scores[i - 1].home;
    if (da !== 0 || dh !== 0) changes.push({ ms: scores[i].ms, away: scores[i].away, home: scores[i].home, note: scores[i].note, by: da > 0 && dh === 0 ? "away" : dh > 0 && da === 0 ? "home" : null });
  }
  const begun = scores.find((x) => x.status === "IN_PROGRESS" || (x.period >= 1 && !NOT_BEGUN.test(x.status)));
  const ended = scores[scores.length - 1];
  const winner: Side | null = ended && ended.status.startsWith("FINAL") && ended.away !== ended.home ? (ended.away > ended.home ? "away" : "home") : null;
  return { scores, changes, begunMs: begun ? begun.ms : null, winner };
}

/** Was what opened at a moment known at `d` after it: its venues read again by then, or it went on standing a read gap past it. */
export const playKnownAt = (d: number, needMs: number, lifeMs: number): boolean => d >= needMs || d + needMs < lifeMs;

/**
 * Follow one signal at each delay: an order at the price seen, arriving that much later, is
 * filled only if the offer is still there, and what it bought is marked at each horizon against
 * the middle of every venue and against that venue's own bid less its fee. Fills `s.fills`.
 */
export function playFollow(b: PlayBooks, rules: Pick<PlayRules, "delaysMs" | "horizonsMs">, s: PlaySignal): void {
  s.fills = rules.delaysMs.map((d): PlayFill | "gone" | "unknown" => {
    const at = s.ms + d;
    if (!b.tracks.has(s.venue) || !playKnownAt(d, s.needMs, s.lifeMs) || at > b.toMs || !b.isLive(s.venue, at)) return "unknown";
    const q = b.quoteAt(s.venue, s.side, at);
    // an order at the price seen: filled only if the offer is still at that price or better
    if (!q || q.ask <= 0 || q.ask > s.ask) return "gone";
    const cost = q.ask + buyFee(b.feeOf(s.venue, at), q.ask);
    const toFair: Array<number | null> = [];
    const toExit: Array<number | null> = [];
    for (const h of rules.horizonsMs) {
      const later = at + h;
      const fair = later > b.toMs ? null : b.middleAt(s.side, later, 2);
      toFair.push(fair === null ? null : fair - cost);
      const out = later > b.toMs ? null : b.quoteAt(s.venue, s.side, later);
      toExit.push(out && out.bid > 0 ? out.bid - sellFee(b.feeOf(s.venue, later), out.bid) - cost : null);
    }
    return { cost, qty: q.askQty, toFair, toExit };
  });
}

/** both sides of a quote going apart by more than this, hundredths of a cent, is a quote pulled and not a move */
export const PLAY_PULLED = 100;

/**
 * A venue's middle as a jump reads it, one for each reading of the track. A venue has a STANDING
 * quote, and a reading whose bid is lower than the standing bid and whose ask is higher has
 * widened about where the venue stood. Two things do that, and they are told apart by the side
 * that gave least:
 *   - a quote pulled, at a whistle: 32 / 33, then 27.5 / 60. Both sides went apart by more than
 *     a cent (`PLAY_PULLED`). That is not a move: the middle stays the standing quote's, and the
 *     venue is pulled until a reading that does not contain the standing quote (27.5 / 57 and
 *     30.8 / 60.6 are still the pull; 33.5 / 40 is its new quote);
 *   - a goal's first tick: 11.5 / 12, then 10.5 / 27. One side was taken away and the other
 *     gave a cent or less. That is a move: the reading's own middle counts. The standing quote
 *     stays, so that what comes after is still measured from where the venue stood.
 * A reading whose bid is above its ask, or the same as it, says nothing: the standing middle.
 * (One venue gives hundreds of such readings a game.) Any other reading with both sides is the
 * new standing quote. Null where the venue was not being read or a side
 * was missing, and the standing quote is then lost.
 *
 * Seen 12 Dec 2026 (Islanders at Hurricanes, a penalty): two venues of four pulled their quotes,
 * their middles rose 7 and 11 cents, the venues' middle with them, and a jump was found 29.6 s
 * before any venue moved. Holding every widened reading, as was tried first, timed 6 of 28 venues
 * 1 to 5 s late at goals, and one goal 9 s late. A venue that does pull its quote at a goal
 * (Novig: 63 / 70.5 to 42 / 80) is timed when its quote re-forms, a second or two after its
 * still pulled middle happens to pass halfway.
 *
 * WHETHER THERE WAS A MOVE AT ALL is asked once more, more strictly (`oneSide`). A first tick
 * is how a venue's move begins, and it is also how nothing begins: a bid taken away for two
 * seconds and put back (89.69 / 91.67, then 46.51 / 91.67) has the same shape. Read this way a
 * venue stays at its standing quote through any reading in which one side went away by more
 * than a cent and the other did not come after it by more than a cent (46.51 / 90.91 against
 * 87.65 / 91.30 is still the bid taken away; 6 / 20 against 40 / 41 is a move), and every other
 * reading is its new quote. A jump found in the venues' middle must also have gone half the
 * least jump in the middle of these, from where its measure opened to where it ended; when it
 * did not, there was no move. This reading takes jumps away and does nothing else: where a jump
 * is, what it went from and to, and each venue's time in it are read as before. (Finding jumps
 * in it, tried first, moved the halfway of every jump by a fraction of a cent and with it one
 * venue time in eight.) Seen 12 Dec 2026 (Rangers at Red Wings, four minutes left, nothing
 * happening): two venues each had one side taken away within ten seconds of the other, and a
 * jump was found.
 */
export function playStood(tr: PlayTrack, live: (t: number) => boolean, oneSide = false): Array<number | null> {
  const out: Array<number | null> = [];
  let bid = 0;
  let ask = 0;
  let has = false;
  let pulled = false;
  for (let i = 0; i < tr.ms.length; i += 1) {
    const m = playMid({ bid: tr.bid[i], ask: tr.ask[i] });
    if (m === null || !live(tr.ms[i])) {
      has = false;
      pulled = false;
      out.push(null);
      continue;
    }
    // crossed, or locked (bid and ask the same): no quote to stand on. Were a locked reading the standing quote,
    // every ordinary quote after it would be a widening of it
    if (tr.bid[i] >= tr.ask[i]) {
      out.push(has ? (bid + ask) / 2 : null);
      continue;
    }
    // how far each side went away from the standing quote (less than nothing: it came in)
    const down = bid - tr.bid[i];
    const up = tr.ask[i] - ask;
    if (oneSide) {
      if (has && ((down > PLAY_PULLED && up > -PLAY_PULLED) || (up > PLAY_PULLED && down > -PLAY_PULLED))) {
        out.push((bid + ask) / 2);
        continue;
      }
    } else if (has && down > 0 && up > 0) {
      if (!pulled && down > PLAY_PULLED && up > PLAY_PULLED) pulled = true;
      out.push(pulled ? (bid + ask) / 2 : m);
      continue;
    }
    bid = tr.bid[i];
    ask = tr.ask[i];
    has = true;
    pulled = false;
    out.push(m);
  }
  return out;
}

/** a scoreboard's change is looked for a jump in the three minutes before it, and failing that in the 15 s after */
export const SCORE_BEFORE_MS = 180_000;
export const SCORE_AFTER_MS = 15_000;

/** Work one game's record into its jumps, gaps and signals. `books` is the record set out already, when the caller has it. */
export function analysePlay(game: PlayGame, rules: PlayRules = PLAY_RULES, books: PlayBooks = playBooks(game, rules)): PlayParts {
  const { key, head, fromMs, toMs, venues, tracks, coverage, times, isLive, quoteAt, middleAt, gapAt, feeOf } = books;
  const notes = [...books.notes];
  const midOf = playMid;
  const J = rules.jumpCents * 100;
  const minEdge = rules.lockEdgeCents * 100;
  const theta = rules.signalCents * 100;

  // ---- one pass: the middle of the away side, the gaps, the signals ----
  // the middle a jump is found in is made of standing quotes: a quote pulled wide is not a move (`stood`). A jump
  // found there must also be a move in the venues' middle read more strictly, with a side taken away left out
  // (`held`): that reading only ever takes a jump away. It gives no jump its time, its ends or its venues' times
  const stood = new Map<Venue, Array<number | null>>();
  const held = new Map<Venue, Array<number | null>>();
  for (const v of venues) {
    const tr = (tracks.get(v) as Record<Side, Track>).away;
    stood.set(v, playStood(tr, (t) => isLive(v, t)));
    held.set(v, playStood(tr, (t) => isLive(v, t), true));
  }
  const readAt = (of: Map<Venue, Array<number | null>>, v: Venue, t: number): number | null => {
    if (!isLive(v, t)) return null;
    const i = lastAt((tracks.get(v) as Record<Side, Track>).away.ms, t);
    return i < 0 ? null : (of.get(v) as Array<number | null>)[i];
  };
  const stoodAt = (v: Venue, t: number): number | null => readAt(stood, v, t);
  /** the venues' middle at `t` with a side taken away left out; null with fewer than two venues */
  const heldAt = (t: number): number | null => {
    const ms = venues.map((v) => readAt(held, v, t)).filter((m): m is number => m !== null);
    return ms.length >= 2 ? (median(ms) as number) : null;
  };
  const consT: number[] = [];
  const consV: Array<number | null> = [];
  const locks: PlayLock[] = [];
  const openLocks = new Map<string, PlayLock>();
  const signals: PlaySignal[] = [];
  const sigOpen = new Map<string, PlaySignal>();
  const sigOn = new Map<string, boolean>();
  const sigOffAt = new Map<string, number>();
  for (const t of times) {
    const q = new Map<Venue, Record<Side, ReturnType<typeof quoteAt>>>();
    for (const v of venues) q.set(v, { away: quoteAt(v, "away", t), home: quoteAt(v, "home", t) });
    const mids: Record<Side, Array<{ v: Venue; m: number }>> = { away: [], home: [] };
    for (const v of venues) for (const side of SIDES) {
      const m = midOf((q.get(v) as Record<Side, ReturnType<typeof quoteAt>>)[side]);
      if (m !== null) mids[side].push({ v, m });
    }
    const standing = venues.map((v) => stoodAt(v, t)).filter((m): m is number => m !== null);
    const c = standing.length >= 2 ? (median(standing) as number) : null;
    if (!consV.length || consV[consV.length - 1] !== c) {
      consT.push(t);
      consV.push(c);
    }

    // gaps: away bought on one venue, home on another
    for (const a of venues) for (const b of venues) {
      if (a === b) continue;
      const id = `${a}|${b}`;
      const qa = (q.get(a) as Record<Side, ReturnType<typeof quoteAt>>).away;
      const qb = (q.get(b) as Record<Side, ReturnType<typeof quoteAt>>).home;
      const known = qa !== null && qb !== null && qa.ask > 0 && qb.ask > 0;
      const edge = known ? 10_000 - (qa.ask + buyFee(feeOf(a, t), qa.ask) + qb.ask + buyFee(feeOf(b, t), qb.ask)) : -Infinity;
      const open = openLocks.get(id);
      if (edge >= minEdge) {
        if (open) open.peak = Math.max(open.peak, edge);
        else {
          const lock: PlayLock = { key, away: a, home: b, openMs: t, lifeMs: 0, openEnded: true, edge, peak: edge, qty: Math.min((qa as { askQty: number }).askQty, (qb as { askQty: number }).askQty), needMs: Math.max(gapAt(a, t), gapAt(b, t)), stood: false, after: [] };
          openLocks.set(id, lock);
          locks.push(lock);
        }
      } else if (open) {
        open.lifeMs = t - open.openMs;
        open.openEnded = false;
        openLocks.delete(id);
      }
    }

    // signals: a venue's offer under the middle of the others
    for (const v of venues) for (const side of SIDES) {
      const id = `${v}|${side}`;
      const own = (q.get(v) as Record<Side, ReturnType<typeof quoteAt>>)[side];
      const others = mids[side].filter((x) => x.v !== v).map((x) => x.m);
      let on = false;
      let cost = 0;
      let fair = 0;
      if (own && own.ask > 0 && others.length >= rules.minOthers) {
        cost = own.ask + buyFee(feeOf(v, t), own.ask);
        fair = median(others) as number;
        on = fair - cost >= theta;
      }
      const was = sigOn.get(id) ?? false;
      if (on && !was) {
        const off = sigOffAt.get(id);
        if (off === undefined || t - off >= rules.rearmMs) {
          const ask = (own as { ask: number }).ask;
          // where its own offer was a little before: lower now means it is the venue that moved
          const was = quoteAt(v, side, t - rules.lookbackMs);
          const made: PlaySignal = { key, venue: v, side, ms: t, ask, cost, fair, edge: fair - cost, askQty: (own as { askQty: number }).askQty, kind: was && was.ask > ask ? "moved" : "stale", needMs: gapAt(v, t), lifeMs: 0, fills: [] };
          signals.push(made);
          sigOpen.set(id, made);
        }
      } else if (!on && was) {
        sigOffAt.set(id, t);
        const made = sigOpen.get(id);
        if (made) made.lifeMs = t - made.ms;
        sigOpen.delete(id);
      }
      sigOn.set(id, on);
    }
  }
  for (const lock of openLocks.values()) lock.lifeMs = Math.max(0, toMs - lock.openMs);
  for (const made of sigOpen.values()) made.lifeMs = Math.max(0, toMs - made.ms);
  // ---- what was left of each gap at each delay ----
  const followLock = (lock: PlayLock): void => {
    lock.stood = lock.lifeMs > lock.needMs;
    lock.after = rules.delaysMs.map((d) => {
      if (!playKnownAt(d, lock.needMs, lock.lifeMs) || !tracks.has(lock.away) || !tracks.has(lock.home)) return null;
      const qa = quoteAt(lock.away, "away", lock.openMs + d);
      const qb = quoteAt(lock.home, "home", lock.openMs + d);
      if (!qa || !qb || qa.ask <= 0 || qb.ask <= 0 || lock.openMs + d > toMs) return null;
      const at = lock.openMs + d;
      return { edge: 10_000 - (qa.ask + buyFee(feeOf(lock.away, at), qa.ask) + qb.ask + buyFee(feeOf(lock.home, at), qb.ask)), qty: Math.min(qa.askQty, qb.askQty) };
    });
  };
  for (const lock of locks) followLock(lock);

  // ---- each signal at each delay: filled or not, and where the price went ----
  const followSignal = (s: PlaySignal): void => playFollow(books, rules, s);
  for (const s of signals) followSignal(s);

  // ---- jumps: the middle moved and stayed moved; who was past halfway first ----
  const consAt = (t: number): number | null => {
    const i = lastAt(consT, t);
    return i < 0 ? null : consV[i];
  };
  const { scores, changes, begunMs, winner } = playScoreFacts(game);
  const jumps: PlayJump[] = [];
  let next = -Infinity;
  // where the last jump found was measured to: the next is measured from no earlier (one move is one jump)
  let measured = -Infinity;
  for (let j = 0; j < consT.length; j += 1) {
    const t = consT[j];
    const now = consV[j];
    if (now === null || t < next) continue;
    const since = Math.max(t - rules.jumpWithinMs, measured);
    const follows = since === measured;
    const ref = consAt(since);
    if (ref === null || Math.abs(now - ref) < J) continue;
    const dir = now > ref ? 1 : -1;
    let end = t + rules.settleMs > toMs ? null : consAt(t + rules.settleMs);
    // The move that closes the market (a winner in overtime) leaves no middle to end at: the venues are still being
    // read and show one side or none (99 bid and nothing offered). Its end is made of the sides they do show
    let closed = false;
    if (end === null && t + rules.settleMs <= toMs) {
      const sides: number[] = [];
      for (const v of venues) {
        const q = quoteAt(v, "away", t + rules.settleMs);
        if (!q) continue;
        if (q.bid > 0 && q.ask > q.bid) sides.push((q.bid + q.ask) / 2);
        else if (q.bid > 0 && q.ask <= 0) sides.push(q.bid);
        else if (q.ask > 0 && q.bid <= 0) sides.push(q.ask);
      }
      if (sides.length >= 2) {
        end = median(sides) as number;
        closed = true;
      }
    }
    // it must still be at least half as far: a price that went and came back is not a move anyone led
    if (end === null || (end - ref) * dir < J / 2) continue;
    // and it must be as far in quotes that stand. A side taken away for a few seconds on two venues at once moves
    // the venues' middle and is nothing; a goal's first tick has the same shape, and by now its quote has re-formed
    if (!closed) {
      const was = heldAt(since);
      const is = heldAt(t + rules.settleMs);
      if (was !== null && is !== null && (is - was) * dir < J / 2) continue;
    }
    next = t + rules.settleMs;
    const half = (ref + end) / 2;
    const from = Math.max(t - rules.jumpWithinMs - 15_000, measured);
    const order: PlayJump["order"] = [];
    for (const v of venues) {
      const tr = (tracks.get(v) as Record<Side, Track>).away;
      const st = stood.get(v) as Array<number | null>;
      let i = lastAt(tr.ms, from);
      // where it stood as the window opened: it must have been on the old side to be timed
      let before: boolean | null = null;
      if (i >= 0 && isLive(v, from)) {
        const m = st[i];
        if (m !== null) before = (m - half) * dir < 0;
      }
      // The move is measured from `since`. A venue on the old side of halfway when the look began and again as the
      // measure opened had not made this move, whatever it did between: a price that went past halfway and came
      // back (a basket answered by a basket) was something else, and the venue is timed from the opening on. One
      // that was past halfway when the look began stays untimed, as below: a dip of a few seconds, read half a
      // minute later as the price the venues came from, makes the way back look like a move, and with no venue
      // to time it is not one
      if (since > from && before === true) {
        const k = lastAt(tr.ms, since);
        const m = k > i ? st[k] : null;
        if (m !== null && (m - half) * dir < 0) {
          i = k;
          before = true;
        }
      }
      for (i += 1; i < tr.ms.length && tr.ms[i] <= t + rules.settleMs; i += 1) {
        const m = st[i];
        if (m === null) continue;
        const past = (m - half) * dir >= 0;
        if (past && before === true) {
          // past halfway, then its whole quote back on the old side and not past halfway again within the hold: a
          // quote pulled and put back, not its move. The middle alone coming back says nothing (on a wide quote it
          // goes where the far side is put), and a quote that is back for a reading and past again is a step in a climb
          let held = true;
          for (let k = i + 1; k < tr.ms.length && tr.ms[k] <= tr.ms[i] + rules.jumpHoldMs; k += 1) {
            const mk = st[k];
            if (mk === null) continue;
            if (dir < 0 ? tr.bid[k] > half : tr.ask[k] < half) held = false;
            else if ((mk - half) * dir >= 0) held = true;
          }
          if (!held) continue;
          order.push({ venue: v, ms: tr.ms[i], readGapMs: gapAt(v, tr.ms[i]) });
          break;
        }
        if (before === null) before = !past;
        // already there before the window: it moved earlier than this record can time
        if (past && before === false) break;
      }
    }
    if (order.length < 2) continue;
    order.sort((a, b) => a.ms - b.ms);
    const first = order[0].ms;
    measured = t + rules.settleMs;
    const before = jumps[jumps.length - 1];
    if (before) {
      const last = before.untilMs ?? before.order[before.order.length - 1].ms;
      // the same way, its first venue inside the look-back of the last venue of the one before: that move going on.
      // Its end is carried on; the venues' times stay those of the first leg, which is when the news reached them
      if (dir === (before.toCents > before.fromCents ? 1 : -1) && first <= last + rules.jumpWithinMs) {
        before.toCents = cents(end);
        before.untilMs = Math.max(last, order[order.length - 1].ms);
        continue;
      }
    }
    jumps.push({ key, ms: first, fromCents: cents(ref), toCents: cents(end), order, sinceMs: since, ...(follows ? { follows: true as const } : {}), ...(closed ? { closed: true as const } : {}) });
  }

  // ---- the scoreboard's changes, each given to one jump at the most ----
  // The board is behind the venues by seconds to minutes, so a change belongs to the LAST jump the scorer's way that
  // began in the three minutes before it: an earlier, smaller move the same way is not this score. With none, to the
  // first such jump in the 15 s after it (a board ahead of slow venues). A move made in legs, back to back the same
  // way, is one score: the change goes to the first leg that has none. A jump keeps the first change it is given.
  for (const c of changes) {
    const way = (j: PlayJump): boolean => c.by === null || (c.by === "away") === j.toCents > j.fromCents;
    let at = -1;
    for (let i = 0; i < jumps.length && jumps[i].ms <= c.ms; i += 1) if (jumps[i].ms >= c.ms - SCORE_BEFORE_MS && way(jumps[i])) at = i;
    if (at < 0) at = jumps.findIndex((j) => j.ms > c.ms && j.ms <= c.ms + SCORE_AFTER_MS && way(j));
    while (at > 0 && jumps[at].follows && !jumps[at - 1].score && way(jumps[at - 1])) at -= 1;
    if (at >= 0 && !jumps[at].score) jumps[at].score = { away: c.away, home: c.home, note: c.note, boardLagMs: c.ms - jumps[at].ms };
  }

  // ---- what was sent as it happened, followed from when it was sent ----
  const closeAtMs = begunMs !== null && begunMs <= toMs ? begunMs : null;
  const closeOf: Record<Side, number | null> = { away: closeAtMs === null ? null : middleAt("away", closeAtMs, 2), home: closeAtMs === null ? null : middleAt("home", closeAtMs, 2) };
  const sentSignals = game.sent.signals.map((x): PlayGradedSignal => {
    const lifeMs = Math.max(0, (x.endMs ?? toMs) - x.ms);
    const made: PlayGradedSignal = { key, venue: x.venue, side: x.side, ms: x.ms, ask: x.ask, cost: x.cost, fair: x.fair, edge: x.edge, askQty: x.askQty, kind: x.kind, needMs: tracks.has(x.venue) ? gapAt(x.venue, x.ms) : x.gapMs, lifeMs, fills: [], id: x.id, ageMs: x.ageMs, heardBy: x.to, take: x.take ?? { qty: x.askQty, toAsk: x.ask, avgCost: x.cost, usd: x.edge * x.askQty, levels: 1, book: false }, held: null };
    followSignal(made);
    const d = made.fills.findIndex((f) => f !== "unknown");
    const fill = d < 0 ? null : made.fills[d];
    if (fill && typeof fill === "object") {
      const close = closeAtMs !== null && x.ms < closeAtMs ? closeOf[x.side] : null;
      made.held = { delayMs: rules.delaysMs[d], cost: fill.cost, qty: fill.qty, close: close === null ? null : close - fill.cost, result: winner === null ? null : (winner === x.side ? 10_000 : 0) - fill.cost };
    }
    return made;
  });
  const sentLocks = game.sent.gaps.map((x): PlayGradedGap => {
    const known = tracks.has(x.away) && tracks.has(x.home);
    const made: PlayGradedGap = { key, away: x.away, home: x.home, openMs: x.ms, lifeMs: Math.max(0, (x.endMs ?? toMs) - x.ms), openEnded: x.endMs === null, edge: x.edge, peak: x.edge, qty: x.qty, needMs: known ? Math.max(gapAt(x.away, x.ms), gapAt(x.home, x.ms)) : x.gapMs, stood: false, after: [], id: x.id, heardBy: x.to };
    followLock(made);
    return made;
  });

  if (!venues.length) notes.push("No venue was read often enough in this record to time anything.");
  if (game.unread) notes.push(`${game.unread} line${game.unread === 1 ? "" : "s"} of the file could not be read and ${game.unread === 1 ? "was" : "were"} passed over.`);
  const last = scores[scores.length - 1];
  return {
    key,
    label: head ? `${head.awayName} at ${head.homeName}` : key,
    startMs: head?.startMs ?? 0,
    fromMs: Number.isFinite(fromMs) ? fromMs : 0,
    toMs: Number.isFinite(toMs) ? toMs : 0,
    coverage,
    scoreChanges: changes.length,
    lastScore: last ? { away: last.away, home: last.home, status: last.status } : null,
    jumps,
    locks,
    signals,
    sent: { signals: sentSignals, locks: sentLocks, closeAtMs, winner },
    notes,
  };
}

// ---------------------------------------------------------------------------
// the summary
// ---------------------------------------------------------------------------

export interface PlaySummary {
  games: number;
  rules: PlayRules;
  jumps: {
    count: number;
    /** jumps with a change of score on the scoreboard within three minutes after */
    withScore: number;
    /** how long after the first venue's move the scoreboard showed that score: the middle one, seconds */
    boardBehindSec: number | null;
    byVenue: Array<{
      venue: Venue;
      /** jumps this venue made */
      made: number;
      /** it was the first reading seen to move */
      firstSeen: number;
      /** and ahead of every other venue by more than a read gap could explain */
      firstClear: number;
      /** how long after the first venue this one moved: the middle wait, ms; null when it never moved second or later */
      behindFirstMs: number | null;
    }>;
    /** for each two venues: who moved first, by more than a read gap could explain */
    pairs: Array<{ a: Venue; b: Venue; both: number; aFirst: number; bFirst: number; tooClose: number; bBehindAMs: number | null }>;
  };
  locks: {
    /** every gap seen */
    count: number;
    /** those that outlasted the read gap of both venues: each was read again and still showed it */
    stood: number;
    /** the rest: seen in one reading, which two polls a moment apart can produce by themselves; in no figure below but `byDelay` */
    seenOnce: number;
    /** of those that stood */
    lifeMs: { median: number | null; p90: number | null };
    /** dollars at the open of those that stood, at the size both books held */
    atBookUsd: number;
    byDelay: Array<{
      delayMs: number;
      /** gaps whose two venues had both been read again by then */
      known: number;
      /** still worth the least edge */
      stillThere: number;
      /** dollars of sending `size` contracts (or what the books held) to every gap that late, whatever was left */
      sentAnywayUsd: number;
      /** dollars of sending only to those still there, at the size the books held then */
      stillThereAtBookUsd: number;
    }>;
    byPair: Array<{ away: Venue; home: Venue; count: number; stood: number; medianLifeMs: number | null; atBookUsd: number }>;
  };
  signals: {
    count: number;
    /** the others moved and this offer stayed: the price a fast order is after */
    stale: PlaySignalSum;
    /** this venue's own offer came down into it: the venue that moved */
    moved: PlaySignalSum;
  };
  /** what the live engine sent as it happened, graded from the moment each was sent */
  sent: PlaySentSum;
}

export interface PlaySentSum {
  signals: number;
  /** of those, sent with at least one listener connected */
  heard: number;
  /**
   * What was on offer under the middle when each was sent, every price still under it counted:
   * the dollars of them all, the middle one, and how many were counted down the venue's book
   * and not at its best price alone. What was there to take, not what was made: the marks below say that.
   */
  atEdge: { usd: number; medianUsd: number | null; fromBook: number };
  stale: PlaySignalSum;
  moved: PlaySignalSum;
  /** each kind bought at the soonest delay the record can speak for, and held */
  held: Record<"stale" | "moved", PlayHeldSum>;
  gaps: { count: number; heard: number; stood: number; byDelay: PlaySummary["locks"]["byDelay"] };
}

export interface PlayHeldSum {
  /** signals whose offer was still there at the soonest delay known */
  bought: number;
  /** against the middle of every venue as the game began; only signals sent before then */
  close: { count: number; meanCents: number | null; aheadShare: number | null };
  /** against what the contract paid; only games that are over */
  result: { count: number; won: number; meanCents: number | null; seCents: number | null; usd: number };
}

export interface PlaySignalSum {
  count: number;
  byDelay: Array<{
    delayMs: number;
    /** signals whose venue had been read again by then */
    known: number;
    /** of those, the offer was still there at the price seen */
    filled: number;
    /** by horizon: cents a contract filled, against every venue's middle, and against the venue's own bid less its fee */
    toFairCents: Array<number | null>;
    toExitCents: Array<number | null>;
    /** the share of fills ahead against the middle at the second horizon */
    aheadShare: number | null;
    /** dollars against the middle at the second horizon, `size` contracts a fill or what the offer held */
    usd: number;
  }>;
  /** each venue at the shortest delay its read gap can speak for: the fills there, and their mark against the middle at the second horizon */
  byVenue: Array<{ venue: Venue; count: number; atDelayMs: number | null; filled: number; toFairCents: number | null }>;
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Add up the findings of one game or of many. */
export function summarisePlay(parts: PlayParts[], rules: PlayRules = PLAY_RULES): PlaySummary {
  const jumps = parts.flatMap((p) => p.jumps);
  const locks = parts.flatMap((p) => p.locks);
  const allSignals = parts.flatMap((p) => p.signals);
  const minEdge = rules.lockEdgeCents * 100;
  const sizeUnits = rules.size * 100;

  // who moved first
  const present = VENUES.filter((v) => jumps.some((j) => j.order.some((o) => o.venue === v)));
  /** a before b by more than b's read gap could explain: b's change was seen at its time and happened up to a gap earlier */
  const clearlyBefore = (a: { ms: number }, b: { ms: number; readGapMs: number }): boolean => a.ms < b.ms - b.readGapMs;
  const byVenue = present.map((venue) => {
    let made = 0;
    let firstSeen = 0;
    let firstClear = 0;
    const behind: number[] = [];
    for (const j of jumps) {
      const mine = j.order.find((o) => o.venue === venue);
      if (!mine) continue;
      made += 1;
      if (j.order[0].venue === venue) {
        firstSeen += 1;
        if (j.order.slice(1).every((o) => clearlyBefore(mine, o))) firstClear += 1;
      } else behind.push(mine.ms - j.order[0].ms);
    }
    return { venue, made, firstSeen, firstClear, behindFirstMs: median(behind) };
  });
  const pairs: PlaySummary["jumps"]["pairs"] = [];
  for (let i = 0; i < present.length; i += 1) for (let k = i + 1; k < present.length; k += 1) {
    const [a, b] = [present[i], present[k]];
    let both = 0;
    let aFirst = 0;
    let bFirst = 0;
    const lag: number[] = [];
    for (const j of jumps) {
      const oa = j.order.find((o) => o.venue === a);
      const ob = j.order.find((o) => o.venue === b);
      if (!oa || !ob) continue;
      both += 1;
      lag.push(ob.ms - oa.ms);
      if (clearlyBefore(oa, ob)) aFirst += 1;
      else if (clearlyBefore(ob, oa)) bFirst += 1;
    }
    if (both) pairs.push({ a, b, both, aFirst, bFirst, tooClose: both - aFirst - bFirst, bBehindAMs: median(lag) });
  }
  const board = jumps.flatMap((j) => (j.score ? [j.score.boardLagMs] : []));
  const boardMid = median(board);

  // gaps
  const pairIds = [...new Set(locks.map((l) => `${l.away}|${l.home}`))];
  const stood = locks.filter((l) => l.stood);
  const lockUsd = (l: PlayLock): number => l.edge * l.qty;
  const lockDelays = (locks: PlayLock[]): PlaySummary["locks"]["byDelay"] => rules.delaysMs.map((delayMs, d) => {
    let known = 0;
    let stillThere = 0;
    let sent = 0;
    let there = 0;
    for (const l of locks) {
      const a = l.after[d];
      if (!a) continue;
      known += 1;
      sent += a.edge * Math.min(sizeUnits, a.qty);
      if (a.edge >= minEdge) {
        stillThere += 1;
        there += a.edge * a.qty;
      }
    }
    return { delayMs, known, stillThere, sentAnywayUsd: usd(sent), stillThereAtBookUsd: usd(there) };
  });
  const byDelayLocks = lockDelays(locks);

  // signals
  const second = Math.min(1, rules.horizonsMs.length - 1);
  const signalSum = (signals: PlaySignal[]): PlaySignalSum => {
    const byDelaySignals = rules.delaysMs.map((delayMs, d) => {
      const fills = signals.flatMap((s) => (typeof s.fills[d] === "object" ? [s.fills[d] as PlayFill] : []));
      const known = signals.filter((s) => s.fills[d] !== "unknown").length;
      const col = (pick: (f: (typeof fills)[number]) => Array<number | null>): Array<number | null> =>
        rules.horizonsMs.map((_, h) => {
          const m = mean(fills.flatMap((f) => (pick(f)[h] === null ? [] : [pick(f)[h] as number])));
          return m === null ? null : cents(m);
        });
      const marked = fills.flatMap((f) => (f.toFair[second] === null ? [] : [f.toFair[second] as number]));
      const money = fills.reduce((sum, f) => sum + (f.toFair[second] === null ? 0 : (f.toFair[second] as number) * Math.min(sizeUnits, f.qty)), 0);
      return { delayMs, known, filled: fills.length, toFairCents: col((f) => f.toFair), toExitCents: col((f) => f.toExit), aheadShare: marked.length ? Math.round((marked.filter((x) => x > 0).length / marked.length) * 1000) / 1000 : null, usd: usd(money) };
    });
    const sigVenues = VENUES.filter((v) => signals.some((s) => s.venue === v));
    return {
      count: signals.length,
      byDelay: byDelaySignals,
      byVenue: sigVenues.map((venue) => {
        const mine = signals.filter((s) => s.venue === venue);
        // the shortest delay by which this venue has usually been read again
        const need = median(mine.map((s) => s.needMs)) as number;
        const d = rules.delaysMs.findIndex((delayMs) => delayMs >= need);
        const fills = d < 0 ? [] : mine.flatMap((s) => (typeof s.fills[d] === "object" ? [s.fills[d] as PlayFill] : []));
        const m = mean(fills.flatMap((f) => (f.toFair[second] === null ? [] : [f.toFair[second] as number])));
        return { venue, count: mine.length, atDelayMs: d < 0 ? null : rules.delaysMs[d], filled: fills.length, toFairCents: m === null ? null : cents(m) };
      }),
    };
  };

  // what was sent
  const sentSignals = parts.flatMap((p) => p.sent.signals);
  const sentLocks = parts.flatMap((p) => p.sent.locks);
  const heldSum = (signals: PlayGradedSignal[]): PlayHeldSum => {
    const held = signals.flatMap((x) => (x.held ? [x.held] : []));
    const close = held.flatMap((h) => (h.close === null ? [] : [h.close]));
    const result = held.filter((h) => h.result !== null);
    const marks = result.map((h) => h.result as number);
    const m = mean(marks);
    const sd = marks.length > 1 ? Math.sqrt(marks.reduce((sum, x) => sum + (x - (m as number)) ** 2, 0) / (marks.length - 1)) : null;
    return {
      bought: held.length,
      close: { count: close.length, meanCents: close.length ? cents(mean(close) as number) : null, aheadShare: close.length ? Math.round((close.filter((x) => x > 0).length / close.length) * 1000) / 1000 : null },
      result: { count: result.length, won: marks.filter((x) => x > 0).length, meanCents: m === null ? null : cents(m), seCents: sd === null ? null : cents(sd / Math.sqrt(marks.length)), usd: usd(result.reduce((sum, h) => sum + (h.result as number) * Math.min(sizeUnits, h.qty), 0)) },
    };
  };
  const sentOf = (kind: "stale" | "moved"): PlayGradedSignal[] => sentSignals.filter((x) => x.kind === kind);

  return {
    games: parts.length,
    rules,
    jumps: { count: jumps.length, withScore: board.length, boardBehindSec: boardMid === null ? null : Math.round(boardMid / 100) / 10, byVenue, pairs },
    locks: {
      count: locks.length,
      stood: stood.length,
      seenOnce: locks.length - stood.length,
      lifeMs: { median: median(stood.map((l) => l.lifeMs)), p90: quantile(stood.map((l) => l.lifeMs), 0.9) },
      atBookUsd: usd(stood.reduce((sum, l) => sum + lockUsd(l), 0)),
      byDelay: byDelayLocks,
      byPair: pairIds
        .map((id) => {
          const all = locks.filter((l) => `${l.away}|${l.home}` === id);
          const mine = all.filter((l) => l.stood);
          return { away: all[0].away, home: all[0].home, count: all.length, stood: mine.length, medianLifeMs: median(mine.map((l) => l.lifeMs)), atBookUsd: usd(mine.reduce((sum, l) => sum + lockUsd(l), 0)) };
        })
        .sort((a, b) => b.atBookUsd - a.atBookUsd || b.count - a.count),
    },
    signals: { count: allSignals.length, stale: signalSum(allSignals.filter((x) => x.kind === "stale")), moved: signalSum(allSignals.filter((x) => x.kind === "moved")) },
    sent: {
      signals: sentSignals.length,
      heard: sentSignals.filter((x) => x.heardBy > 0).length,
      atEdge: { usd: usd(sentSignals.reduce((sum, x) => sum + x.take.usd, 0)), medianUsd: sentSignals.length ? usd(median(sentSignals.map((x) => x.take.usd)) as number) : null, fromBook: sentSignals.filter((x) => x.take.book).length },
      stale: signalSum(sentOf("stale")),
      moved: signalSum(sentOf("moved")),
      held: { stale: heldSum(sentOf("stale")), moved: heldSum(sentOf("moved")) },
      gaps: { count: sentLocks.length, heard: sentLocks.filter((l) => l.heardBy > 0).length, stood: sentLocks.filter((l) => l.stood).length, byDelay: lockDelays(sentLocks) },
    },
  };
}

/** A signal's fills for a reader. `filled` null: the venue had not been read again by then, so it is not known. */
function fillsViewOf(rules: PlayRules, s: PlaySignal): Array<{ delayMs: number; filled: boolean | null; toFairCents: Array<number | null> | null }> {
  return rules.delaysMs.map((delayMs, d) => {
    const f = s.fills[d];
    return typeof f === "object" ? { delayMs, filled: true, toFairCents: f.toFair.map((x) => (x === null ? null : cents(x))) } : { delayMs, filled: f === "gone" ? false : null, toFairCents: null };
  });
}

/** One game for a reader: its coverage, its summary, and the largest of each list in cents and dollars. */
export function playView(p: PlayParts, rules: PlayRules = PLAY_RULES, most = 25): Record<string, unknown> {
  const iso = (ms: number): string => new Date(ms).toISOString();
  const fillsView = (s: PlaySignal): ReturnType<typeof fillsViewOf> => fillsViewOf(rules, s);
  return {
    key: p.key,
    game: p.label,
    scheduledStart: p.startMs ? iso(p.startMs) : null,
    recordedFrom: p.fromMs ? iso(p.fromMs) : null,
    recordedTo: p.toMs ? iso(p.toMs) : null,
    lastScore: p.lastScore,
    scoreChanges: p.scoreChanges,
    coverage: p.coverage,
    notes: p.notes,
    summary: summarisePlay([p], rules),
    jumps: p.jumps.slice(-most).map((j) => ({
      at: iso(j.ms),
      fromCents: j.fromCents,
      toCents: j.toCents,
      order: j.order.map((o) => ({ venue: o.venue, afterFirstMs: o.ms - j.ms, readGapMs: o.readGapMs })),
      ...(j.score ? { score: `${j.score.away}-${j.score.home}`, play: j.score.note, scoreboardBehindSec: Math.round(j.score.boardLagMs / 100) / 10 } : {}),
    })),
    locks: [...p.locks]
      .sort((a, b) => Number(b.stood) - Number(a.stood) || b.edge * b.qty - a.edge * a.qty)
      .slice(0, most)
      .map((l) => ({
        at: iso(l.openMs),
        buyAwayOn: l.away,
        buyHomeOn: l.home,
        edgeCents: cents(l.edge),
        peakCents: cents(l.peak),
        contracts: l.qty / 100,
        lifeMs: l.lifeMs,
        // false: seen in one reading only, shorter than the read gap of its venues
        stood: l.stood,
        readGapMs: l.needMs,
        ...(l.openEnded ? { openWhenTheRecordEnded: true } : {}),
        after: rules.delaysMs.map((delayMs, d) => ({ delayMs, edgeCents: l.after[d] ? cents((l.after[d] as { edge: number }).edge) : null })),
      })),
    signals: [...p.signals]
      .sort((a, b) => Number(b.kind === "stale") - Number(a.kind === "stale") || b.edge - a.edge)
      .slice(0, most)
      .map((s) => ({
        at: iso(s.ms),
        venue: s.venue,
        side: s.side,
        kind: s.kind,
        askCents: cents(s.ask),
        costCents: cents(s.cost),
        othersMiddleCents: cents(s.fair),
        underCents: cents(s.edge),
        contracts: s.askQty / 100,
        lifeMs: s.lifeMs,
        readGapMs: s.needMs,
        fills: fillsView(s),
      })),
    sent: {
      closeAt: p.sent.closeAtMs === null ? null : iso(p.sent.closeAtMs),
      winner: p.sent.winner,
      // the latest, as they were said: the time is when each was sent
      signals: p.sent.signals.slice(-most).map((s) => ({
        id: s.id,
        at: iso(s.ms),
        venue: s.venue,
        side: s.side,
        kind: s.kind,
        askCents: cents(s.ask),
        costCents: cents(s.cost),
        othersMiddleCents: cents(s.fair),
        underCents: cents(s.edge),
        contracts: s.askQty / 100,
        take: { contracts: s.take.qty / 100, toAskCents: cents(s.take.toAsk), avgCostCents: cents(s.take.avgCost), usd: usd(s.take.usd), levels: s.take.levels, depth: s.take.book ? "book" : "best" },
        bookAgeMs: s.ageMs,
        heardBy: s.heardBy,
        lifeMs: s.lifeMs,
        readGapMs: s.needMs,
        fills: fillsView(s),
        held: s.held ? { delayMs: s.held.delayMs, costCents: cents(s.held.cost), closeCents: s.held.close === null ? null : cents(s.held.close), resultCents: s.held.result === null ? null : cents(s.held.result) } : null,
      })),
      gaps: p.sent.locks.slice(-most).map((l) => ({
        id: l.id,
        at: iso(l.openMs),
        buyAwayOn: l.away,
        buyHomeOn: l.home,
        edgeCents: cents(l.edge),
        contracts: l.qty / 100,
        heardBy: l.heardBy,
        lifeMs: l.lifeMs,
        stood: l.stood,
        readGapMs: l.needMs,
        after: rules.delaysMs.map((delayMs, d) => ({ delayMs, edgeCents: l.after[d] ? cents((l.after[d] as { edge: number }).edge) : null })),
      })),
    },
  };
}

/** The rules a request asks for, over the defaults. Unreadable or out of range: an error in words. */
export function playRulesFrom(get: (name: string) => string | null): PlayRules {
  const rules = { ...PLAY_RULES };
  const take = (name: string, lo: number, hi: number, set: (n: number) => void): void => {
    const raw = get(name);
    if (raw === null || raw === "") return;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be a number from ${lo} to ${hi}; it was "${raw.slice(0, 20)}".`);
    set(n);
  };
  take("jump", 0.5, 50, (n) => (rules.jumpCents = n));
  take("edge", 0, 20, (n) => (rules.lockEdgeCents = n));
  take("signal", 0.1, 20, (n) => (rules.signalCents = n));
  take("size", 1, 100_000, (n) => (rules.size = n));
  return rules;
}
