/**
 * THE PLAY RECORDER: which games are being played, the fast reads of them (playSources.ts), and
 * the file each game's readings go to (playRecord.ts).
 *
 * The collector hands it the board once a cycle. A game is read from `leadMs` before the start
 * a venue has published for it until the scoreboard has had it as over for `afterFinalMs`, or
 * `afterMs` past the start when the scoreboard never says, or until it is off the board. The
 * minutes before the start are kept because a venue's book changes hands there: Novig clears
 * every resting order as a game goes live.
 *
 * A game with no published start (Kalshi's tickers carry a date only) is not read: there is no
 * knowing when it is played.
 *
 * THE TIME AHEAD. For a league it is switched on for (`aheadMs`, by league; off for every
 * league unless set), a game is also read from that long before its start until its own
 * reading begins at `leadMs`: the two venues an order can be placed on, their best bid and ask
 * with sizes and their trades, and nothing else. In that time the game is not one of the
 * games being read: no score is asked for, the reference feed is not told of it, Crypto.com's
 * contracts are not read, and nothing of it reaches the live engine, which first hears of
 * the game when its own reading begins. Its lines are marked in the file (playRecord.ts) and
 * written sparingly, under a day's limit of their own. Three things keep it from costing the
 * games being played anything: it rides on the streams that are already open and adds no
 * connection; what must be asked for is asked seldom, apart from the reads of the games being
 * played and never ahead of them (playSources.ts); and no more than `aheadMaxGames` games are
 * read ahead at once, the soonest to start first. When the game's own reading begins, each
 * book held is written again, so the game's own lines begin as they would in a file that
 * began there.
 *
 * Read-only: nothing here can place an order.
 */

import type { StreamKey } from "../btcCurve/macro/stream";
import type { PolyUsMarket, PolyUsSigner } from "../eventCollar/crossVenue/polymarketUs";
import type { FeeTerms } from "./analytics";
import type { BookTick } from "./bookWatch";
import { priceOf, quantityOf } from "./lockMath";
import { OpticOddsPlay, type OpticSettings, type RefSink } from "./opticOdds";
import { PlayArchive, type ArchiveTarget } from "./playArchive";
import { listCardFiles } from "./playCard";
import { PlayLive, type LiveSends } from "./playLive";
import { PlayRecord, listPlayFiles, playFileKey, type PlayHead, type PlayRecordOptions } from "./playRecord";
import { KalshiPlay, NovigPlay, PolyUsPlay, ProphetXPlay, ScoreFeed, type PlaySink, type PlaySource } from "./playSources";
import type { Game, Side, SideQuote, Venue } from "./types";

export const PLAY_LEAD_MS = 10 * 60_000;
export const PLAY_AFTER_MS = 6 * 3_600_000;
export const PLAY_AFTER_FINAL_MS = 3 * 60_000;
/** the venues read in a game's time ahead: those an order can be placed on */
export const PLAY_AHEAD_VENUES: readonly Venue[] = ["kalshi", "polymarket_us"];
/** the longest a league's time ahead may be set to */
export const PLAY_AHEAD_MAX_MS = 72 * 3_600_000;
/** the most games read ahead at once unless set otherwise: more than a week of one league holds */
export const PLAY_AHEAD_MAX_GAMES = 24;
/** a game being read ahead that the board stops listing, or lists for a while with no start, is read on this long before it is let go */
export const PLAY_AHEAD_UNLISTED_MS = 10 * 60_000;
/** a pause of this process shorter than this leaves a polled venue's record as it is (stalled, below) */
export const PLAY_STALL_POLLED_MS = 1_000;

export interface PlayRecorderOptions {
  dir: string;
  guard?: (what: string, write: () => void) => boolean;
  log?: (line: string) => void;
  now?: () => number;
  fetchImpl?: typeof fetch;
  /** Kalshi's stream key; with none its books are polled */
  kalshiKey?: StreamKey | null;
  /** how often each venue is read, ms; each source's own figure when not given */
  everyMs?: { kalshi?: number; novig?: number; prophetx?: number; scores?: number };
  /** read Polymarket US's book as it stands this often, past its 30-second copy; off when not given */
  polyFreshMs?: number;
  /** Polymarket US's key, as its signer: with it the venue's market stream is its book. `problem`: why there is none though a key was set. `trades` false: the stream is not asked for trades. */
  polyUs?: { signer: PolyUsSigner | null; problem: string | null; trades?: boolean };
  /** a game's market on Polymarket US when the host has looked it up already, by the game's key */
  polyUsMarketOf?: (key: string) => PolyUsMarket | null | undefined;
  leadMs?: number;
  afterMs?: number;
  afterFinalMs?: number;
  /**
   * The time ahead, by league ("nfl"): how long before a game's start the two venues an order
   * can be placed on are read of it, until its own reading begins at `leadMs`. A league not
   * named, or named with nothing more than `leadMs`, is read as it always was.
   */
  aheadMs?: Record<string, number>;
  /** the most games read ahead at once (PLAY_AHEAD_MAX_GAMES) */
  aheadMaxGames?: number;
  /** what could not be read of the time ahead as it was set, in words */
  aheadProblem?: string | null;
  record?: PlayRecordOptions;
  /** where each finished game's file is copied to (playArchive.ts); with none the files on this disk are the only copy */
  archive?: ArchiveTarget | null;
  /** why the archive is off though some of it was set */
  archiveProblem?: string | null;
  /**
   * Find gaps and stale prices as the readings arrive and hand them on (playLive.ts); off when
   * not given. `true`: for the venues an order can be placed on and from the least worth the
   * engine has by itself; or those two, set.
   */
  live?: boolean | Partial<LiveSends>;
  /**
   * The reference feed (opticOdds.ts): the sportsbooks' prices of each game, kept in the record
   * beside the venues' books and nowhere else. Off with no key. `base` is a test seam: the
   * feed's address.
   */
  optic?: OpticSettings & { base?: string };
  /** test seam: the sources, in place of the venues' own */
  sources?: PlaySource[];
}

/** The game as its file's head holds it: each venue's id of the market, the fee a taker pays in play, and before the start where that is another. */
export function playHeadOf(g: Game): PlayHead {
  const venues: PlayHead["venues"] = {};
  for (const l of g.listings) {
    const rest = { ...(l.feeGain ? { gain: l.feeGain } : {}), ...(l.feeFlatCents ? { flat: l.feeFlatCents } : {}) };
    const fee: FeeTerms = { theta: l.feeThetaLive ?? l.feeTheta, ...rest };
    // a venue that names a fee for play apart from the one it charges now is charging its fee before the start
    venues[l.venue] = { id: l.id, fee, ...(l.feeThetaLive !== undefined && l.feeThetaLive !== l.feeTheta ? { feePre: { theta: l.feeTheta, ...rest } } : {}) };
  }
  return { key: g.key, league: g.league, awayCode: g.awayCode, homeCode: g.homeCode, awayName: g.awayName, homeName: g.homeName, startMs: Date.parse(g.startsAt), venues };
}

/** A side of a book as the readers give it, in the record's whole numbers; an ask at or past $1 is no ask. */
const unitsOf = (q: SideQuote): { bid: number; bidQty: number; ask: number; askQty: number } => {
  const bid = q.bidCents > 0 && q.bidCents < 100 ? priceOf(q.bidCents) : 0;
  const ask = q.askCents > 0 && q.askCents < 100 ? priceOf(q.askCents) : 0;
  return { bid, bidQty: bid ? quantityOf(q.bidQty) : 0, ask, askQty: ask ? quantityOf(q.askQty) : 0 };
};

export class PlayRecorder {
  readonly record: PlayRecord;
  readonly archive: PlayArchive | null;
  /** the gaps and stale prices of the games being read, as they open; null when it is off */
  readonly live: PlayLive | null;
  private readonly archiveProblem: string | null;
  private archiveSeen: { at: number; health: Record<string, unknown> } | null = null;
  private readonly sources: PlaySource[];
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly leadMs: number;
  private readonly afterMs: number;
  private readonly afterFinalMs: number;
  /** the games being read, by key */
  private open = new Map<string, Game>();
  /** the time ahead of each league that has one, ms before a start */
  private readonly aheadMs: Record<string, number>;
  private readonly aheadMaxGames: number;
  private readonly aheadProblem: string | null;
  /** the games in their time ahead, by key: never one of `open` */
  private ahead = new Map<string, Game>();
  /** since when a game being read ahead has not been on the board with a start */
  private readonly aheadUnlisted = new Map<string, number>();
  /** games in their time ahead that were left out at the last look because `aheadMaxGames` were already being read */
  private aheadLeftOut = 0;
  /** when the scoreboard first had a game as over */
  private readonly finalAt = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private resendDue = false;
  private readonly sink: PlaySink;
  /** why the reference feed is off; null when it is on */
  private readonly opticOff: string | null;

  constructor(opts: PlayRecorderOptions) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.leadMs = Math.max(0, opts.leadMs ?? PLAY_LEAD_MS);
    this.afterMs = Math.max(60_000, opts.afterMs ?? PLAY_AFTER_MS);
    this.afterFinalMs = Math.max(0, opts.afterFinalMs ?? PLAY_AFTER_FINAL_MS);
    this.aheadMs = {};
    for (const [league, ms] of Object.entries(opts.aheadMs ?? {})) {
      if (Number.isFinite(ms) && ms > this.leadMs) this.aheadMs[league.toLowerCase()] = Math.min(PLAY_AHEAD_MAX_MS, Math.round(ms));
    }
    this.aheadMaxGames = Math.max(0, Math.round(opts.aheadMaxGames ?? PLAY_AHEAD_MAX_GAMES));
    this.aheadProblem = opts.aheadProblem ?? null;
    this.record = new PlayRecord(opts.dir, opts.guard, { now: this.now, log: this.log, ...(opts.record ?? {}) });
    this.archive = opts.archive ? new PlayArchive(opts.archive, opts.dir, { fetchImpl: opts.fetchImpl, now: this.now, log: this.log, guard: opts.guard }) : null;
    this.archiveProblem = opts.archiveProblem ?? null;
    this.live = opts.live
      ? new PlayLive({
          now: this.now,
          record: (key, line) => this.record.sent(key, line),
          ...(opts.live === true ? {} : opts.live),
          // what a source holds of a book below its best price, in the record's whole numbers
          depth: (venue, key, side) => {
            const rows = this.sources.find((s) => s.what === venue)?.asks?.(key, side);
            return rows ? rows.map((r) => ({ ask: priceOf(r.askCents), qty: quantityOf(r.qty) })) : null;
          },
        })
      : null;
    const each = { fetchImpl: opts.fetchImpl, now: this.now };
    // The sportsbooks' prices go to the record and to nothing else: this sink has no road to
    // the live engine, so a book's price cannot be in a signal, a gap or a fair price.
    const ref: RefSink = {
      game: (key, f) => {
        if (this.open.has(key)) this.record.refGame(key, f);
      },
      price: (key, book, side, p) => {
        if (this.open.has(key)) this.record.ref(key, book, side, p);
      },
      heard: (key, ms) => {
        if (this.open.has(key)) this.record.refHeard(key, ms);
      },
      hole: (key, ms, why) => {
        if (this.open.has(key)) this.record.refHole(key, ms, why);
      },
    };
    const optic = opts.optic?.key ? new OpticOddsPlay({ ...each, key: opts.optic.key, books: opts.optic.books, base: opts.optic.base, to: ref, log: this.log }) : null;
    this.opticOff = optic ? null : (opts.optic?.problem ?? "no OPTIC_ODDS_KEY is set");
    this.sources = [
      ...(opts.sources ?? [
        new KalshiPlay({ ...each, everyMs: opts.everyMs?.kalshi, key: opts.kalshiKey, log: this.log }),
        new NovigPlay({ ...each, everyMs: opts.everyMs?.novig }),
        new ProphetXPlay({ ...each, everyMs: opts.everyMs?.prophetx }),
        new PolyUsPlay({ ...each, freshMs: opts.polyFreshMs, marketOf: opts.polyUsMarketOf, signer: opts.polyUs?.signer, keyProblem: opts.polyUs?.problem, trades: opts.polyUs?.trades, log: this.log }),
        new ScoreFeed({ ...each, everyMs: opts.everyMs?.scores, onFinal: (key, ms) => this.final(key, ms) }),
      ]),
      ...(optic ? [optic] : []),
    ];
    // A game in its time ahead is written and nothing more: what is read of it goes to the
    // record (which marks each line) and never to the live engine, and only from the two
    // venues of that time.
    const inAhead = (venue: Venue, key: string): boolean => this.ahead.has(key) && PLAY_AHEAD_VENUES.includes(venue);
    this.sink = {
      quote: (venue, key, side, ms, venueMs, q) => {
        if (!this.open.has(key)) {
          if (inAhead(venue, key)) this.record.quote(venue, key, side, { ms, venueMs, ...unitsOf(q) });
          return;
        }
        const units = unitsOf(q);
        this.record.quote(venue, key, side, { ms, venueMs, ...units });
        this.live?.quote(venue, key, side, ms, venueMs, units);
      },
      read: (venue, key, ms, rtMs, how) => {
        if (!this.open.has(key)) {
          if (inAhead(venue, key)) this.record.read(venue, key, ms, rtMs, how);
          return;
        }
        this.record.read(venue, key, ms, rtMs, how);
        this.live?.read(venue, key, ms, how);
      },
      trade: (venue, key, side, ms, priceCents, qty, buy) => {
        if (this.open.has(key) || inAhead(venue, key)) this.record.trade(key, { venue, side, ms, price: priceOf(priceCents), qty: quantityOf(qty), buy });
      },
      hole: (venue, key, ms, why) => {
        if (!this.open.has(key)) {
          if (inAhead(venue, key)) this.record.hole(venue, key, ms, why);
          return;
        }
        this.record.hole(venue, key, ms, why);
        this.live?.hole(venue, key, ms);
      },
      score: (key, s) => {
        if (!this.open.has(key)) return;
        this.record.score(key, s);
        this.live?.score(key, s);
      },
    };
  }

  /** The scoreboard has a game as over: it is read a little longer and then let go. */
  final(key: string, ms: number): void {
    if (!this.finalAt.has(key)) this.finalAt.set(key, ms);
  }

  /** Is this game being read now. */
  watching(key: string): boolean {
    return this.open.has(key);
  }

  /** The games being read now, each as the board last listed it. A game in its time ahead is not one of them. */
  games(): Game[] {
    return [...this.open.values()];
  }

  /** The games in their time ahead now: the two venues an order can be placed on are read of them, and nothing else. */
  gamesAhead(): Game[] {
    return [...this.ahead.values()];
  }

  /** The keys of the games whose files are being written now: those being read, and those in their time ahead. */
  writing(): string[] {
    return [...this.open.keys(), ...this.ahead.keys()];
  }

  /** Is the game of this file name being written now: read, or in its time ahead. */
  watchingFile(name: string): boolean {
    for (const key of this.open.keys()) if (playFileKey(key) === name) return true;
    for (const key of this.ahead.keys()) if (playFileKey(key) === name) return true;
    return false;
  }

  /**
   * The games in their time ahead, of the board as it was just read: those of a league that
   * has one, between that long before the start and where the game's own reading begins,
   * the soonest to start first and no more than `aheadMaxGames`. One already being read ahead
   * that the board has stopped listing, or lists this once with no start, is read on for a
   * few minutes: a venue's list not answering once is not the game gone.
   */
  private aheadOf(games: Game[], reading: ReadonlyMap<string, Game>, nowMs: number): Map<string, Game> {
    const found = new Map<string, Game>();
    for (const g of games) {
      const aheadMs = this.aheadMs[g.league];
      const startMs = Date.parse(g.startsAt);
      if (!aheadMs || reading.has(g.key) || g.startSource !== "venue" || !Number.isFinite(startMs)) continue;
      if (nowMs < startMs - aheadMs || nowMs >= startMs - this.leadMs) continue;
      if (!g.listings.some((l) => PLAY_AHEAD_VENUES.includes(l.venue))) continue;
      found.set(g.key, g);
    }
    for (const [key, g] of this.ahead) {
      if (found.has(key) || reading.has(key)) {
        this.aheadUnlisted.delete(key);
        continue;
      }
      const since = this.aheadUnlisted.get(key) ?? nowMs;
      this.aheadUnlisted.set(key, since);
      if (nowMs - since <= PLAY_AHEAD_UNLISTED_MS && nowMs < Date.parse(g.startsAt) - this.leadMs) found.set(key, g);
    }
    for (const key of [...this.aheadUnlisted.keys()]) if (!found.has(key)) this.aheadUnlisted.delete(key);
    const soonest = [...found.values()].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.key.localeCompare(b.key));
    this.aheadLeftOut = Math.max(0, soonest.length - this.aheadMaxGames);
    return new Map(soonest.slice(0, this.aheadMaxGames).map((g) => [g.key, g]));
  }

  /** The board as the last cycle read it: the games being played are read from now on; a game is let go when it is over. */
  watch(games: Game[], nowMs = this.now()): void {
    const next = new Map<string, Game>();
    for (const g of games) {
      const startMs = Date.parse(g.startsAt);
      if (g.startSource !== "venue" || !Number.isFinite(startMs)) continue;
      if (nowMs < startMs - this.leadMs || nowMs > startMs + this.afterMs) continue;
      const over = this.finalAt.get(g.key);
      if (over !== undefined && nowMs - over > this.afterFinalMs) continue;
      next.set(g.key, g);
    }
    // A game being read that the board has stopped listing is read on, as it was last listed,
    // until it is over: the board lists a game by its Eastern date, and a late game is still
    // being played when that date has passed.
    const listed = new Set(games.map((g) => g.key));
    for (const [key, g] of this.open) {
      if (listed.has(key) || nowMs > Date.parse(g.startsAt) + this.afterMs) continue;
      const over = this.finalAt.get(key);
      if (over !== undefined && nowMs - over > this.afterFinalMs) continue;
      next.set(key, g);
    }
    const ahead = Object.keys(this.aheadMs).length ? this.aheadOf(games, next, nowMs) : new Map<string, Game>();
    // what was open on a game that is let go is ended in its record before the record forgets it
    this.live?.games([...next.values()].map(playHeadOf), nowMs);
    for (const key of this.open.keys()) if (!next.has(key)) this.record.forget(key);
    // a game whose own reading begins now: its time ahead is closed in the record, and the books held of it are written again below
    const begun = new Set<string>();
    for (const key of this.ahead.keys()) {
      if (next.has(key)) {
        this.record.ahead(key, false);
        begun.add(key);
      } else if (!ahead.has(key)) this.record.forget(key);
    }
    // a game off the board and no longer read is forgotten whole; one still on it stays known as over
    for (const key of [...this.finalAt.keys()]) if (!listed.has(key) && !next.has(key)) this.finalAt.delete(key);
    this.open = next;
    this.ahead = ahead;
    for (const g of next.values()) this.record.head(playHeadOf(g));
    for (const g of ahead.values()) {
      this.record.ahead(g.key, true);
      this.record.head(playHeadOf(g));
    }
    const list = [...next.values()];
    const aheadList = [...ahead.values()];
    for (const s of this.sources) {
      try {
        // only the two venues of the time ahead are told of those games: no other source, the score and the reference feed least of all
        s.watch(list, PLAY_AHEAD_VENUES.includes(s.what as Venue) ? aheadList : []);
      } catch (err) {
        this.log(`[sports-venues] play record: ${s.what} could not take the games (${(err as Error).message.slice(0, 120)})`);
      }
    }
    if (!begun.size) return;
    // A stream says nothing of a book until it changes: each book held of a game whose own
    // reading has just begun is written as it stands, for the record and the live engine both.
    // A venue that is asked reads again by itself, and that read is a line whatever it finds.
    for (const s of this.sources) {
      if (!s.streaming || !PLAY_AHEAD_VENUES.includes(s.what as Venue)) continue;
      try {
        s.resend?.(begun);
      } catch (err) {
        this.log(`[sports-venues] play record: ${s.what} could not write its books again (${(err as Error).message.slice(0, 120)})`);
      }
    }
  }

  /** A reading from a feed the collector already runs (Crypto.com's book): kept when its game is being read. */
  tick(venue: Venue, key: string, side: Side, tick: BookTick): void {
    if (!this.open.has(key)) return;
    this.record.quote(venue, key, side, { ms: tick.t, venueMs: 0, bid: tick.bid, bidQty: tick.bidQty, ask: tick.ask, askQty: tick.askQty });
    this.live?.quote(venue, key, side, tick.t, 0, tick);
    // one read of a game is both of its contracts: counted once, on the away side
    if (side === "away") {
      this.record.read(venue, key, tick.t, 0, "p");
      this.live?.read(venue, key, tick.t, "p");
    }
  }

  /**
   * This process did nothing for `lateMs` up to `nowMs`: what was read over it is stamped late.
   *
   * A venue heard on a stream is timed to the millisecond and taken as never late, so any
   * pause counted here is a hole in it: its book is unknown from the pause's start, and
   * `steady` writes it again once the process is answering in time.
   *
   * A venue that is asked is already taken as late by the gap between its reads, and a read
   * held up by the pause is on file with the longer gap and round trip it had. Its book gets
   * a hole only for a pause of a second or more, longer than any gap it is read at.
   */
  stalled(nowMs: number, lateMs: number): void {
    const fromMs = nowMs - lateMs;
    const why = `this recorder did nothing for ${(lateMs / 1000).toFixed(1)}s`;
    // the venues heard on a stream. The reference feed is no venue: a pause delays its prices' arrival and loses none, and each carries the feed's own time
    const heard = new Set<string>(this.sources.filter((s) => s.streaming && s.what !== "reference").map((s) => s.what));
    for (const g of this.open.values()) for (const l of g.listings) {
      if (!heard.has(l.venue) && lateMs < PLAY_STALL_POLLED_MS) continue;
      this.record.hole(l.venue, g.key, fromMs, why);
      // what was sent on a book this process was not reading is ended now, not at the moment it stopped looking
      this.live?.hole(l.venue, g.key, nowMs);
    }
    // the time ahead: the same of its two venues, in the record alone
    for (const g of this.ahead.values()) for (const l of g.listings) {
      if (!PLAY_AHEAD_VENUES.includes(l.venue) || (!heard.has(l.venue) && lateMs < PLAY_STALL_POLLED_MS)) continue;
      this.record.hole(l.venue, g.key, fromMs, why);
    }
    if (heard.size) this.resendDue = true;
  }

  /** The process is answering in time again: after a pause, each book that is heard is written as it stands now. */
  steady(): void {
    if (!this.resendDue) return;
    this.resendDue = false;
    for (const s of this.sources) {
      try {
        s.resend?.();
      } catch (err) {
        this.log(`[sports-venues] play record: ${s.what} could not write its books again (${(err as Error).message.slice(0, 120)})`);
      }
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const s of this.sources) s.start(this.sink);
    this.timer = setInterval(() => {
      // a venue whose reads have stopped drops out of what is sent, whether or not anything else arrives
      this.live?.tick();
      this.record.flush();
    }, 1_000);
    this.timer.unref();
  }

  stop(): void {
    this.started = false;
    for (const s of this.sources) s.stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.live?.stop();
    for (const key of this.open.keys()) this.record.forget(key);
    // a game forgotten is no longer one whose lines wait their turn: those of the time ahead are written here with the rest
    for (const key of this.ahead.keys()) this.record.forget(key);
    this.record.flush();
  }

  /**
   * The hourly pass: old files go, finished games are gzipped, and with an archive the gzipped
   * games it does not hold yet are sent. With an archive a file whose days are up goes only
   * once the archive holds it. Never throws.
   */
  async maintain(nowMs = this.now()): Promise<void> {
    const archive = this.archive;
    try {
      const r = await this.record.maintain(nowMs, new Set(this.writing()), 8, archive ? (f) => archive.holds(f) : undefined);
      if (r.removed || r.gzipped) this.log(`[sports-venues] play record: ${r.removed} file${r.removed === 1 ? "" : "s"} older than ${this.record.keepDays} days removed, ${r.gzipped} gzipped`);
      if (r.kept) this.log(`[sports-venues] play record: ${r.kept} file${r.kept === 1 ? "" : "s"} past ${this.record.keepDays} days kept, because the archive does not hold ${r.kept === 1 ? "it" : "them"} yet`);
    } catch (err) {
      this.log(`[sports-venues] play record: the hourly pass failed (${(err as Error).message.slice(0, 120)})`);
    }
    if (!archive) return;
    try {
      // at the start, and again while it fails: the key and the bucket proved before a game depends on them
      if (archive.unproven()) {
        await archive.prove();
        this.archiveSeen = null;
      }
      await archive.pass(listPlayFiles(this.record.dir));
      // and the card of each finished game (playCard.ts): what is left of a game once its file has gone
      await archive.passCards(listCardFiles(this.record.dir));
      this.archiveSeen = null;
    } catch (err) {
      this.log(`[sports-venues] play record: the archive pass failed (${(err as Error).message.slice(0, 120)})`);
    }
  }

  private archiveHealth(): unknown {
    if (this.archive) {
      // /healthz is asked every few seconds: the directory is read for this at most once in ten
      const nowMs = this.now();
      if (!this.archiveSeen || Math.abs(nowMs - this.archiveSeen.at) >= 10_000) {
        try {
          this.archiveSeen = { at: nowMs, health: this.archive.health(listPlayFiles(this.record.dir)) };
        } catch {
          this.archiveSeen = { at: nowMs, health: this.archive.health() };
        }
      }
      return this.archiveSeen.health;
    }
    return this.archiveProblem ? `off: ${this.archiveProblem}` : "off: no PLAY_ARCHIVE_* is set, so the files on this disk are the only copy";
  }

  /** The time ahead as /healthz tells it: off in words, or each league's hours, the games in it now, and what the record wrote of it. */
  private aheadHealth(written: unknown): unknown {
    const leagues = Object.entries(this.aheadMs);
    if (!leagues.length) return `off: no league is read ahead of its start (SPORTS_PLAY_AHEAD_HOURS)${this.aheadProblem ? `. ${this.aheadProblem}` : ""}`;
    return {
      hoursBeforeTheStart: Object.fromEntries(leagues.map(([league, ms]) => [league, Math.round((ms / 3_600_000) * 100) / 100])),
      venues: PLAY_AHEAD_VENUES,
      games: [...this.ahead.keys()],
      mostAtOnce: this.aheadMaxGames,
      ...(this.aheadLeftOut ? { leftOutAtTheLastLook: this.aheadLeftOut } : {}),
      ...(written && typeof written === "object" ? { written } : {}),
      ...(this.aheadProblem ? { note: this.aheadProblem } : {}),
    };
  }

  health(): Record<string, unknown> {
    const { ahead: written, ...record } = this.record.health();
    return {
      gamesBeingRead: this.open.size,
      games: [...this.open.keys()],
      gamesAhead: this.ahead.size,
      ahead: this.aheadHealth(written),
      ...record,
      archive: this.archiveHealth(),
      ...(this.live ? { live: this.live.health() } : {}),
      feeds: { ...Object.fromEntries(this.sources.map((s) => [s.what, s.health()])), ...(this.opticOff ? { reference: `off: ${this.opticOff}` } : {}) },
    };
  }
}
