/**
 * THE PLAY RECORD: what every venue's book showed of a game while it was being played, as often
 * as each venue can be read, with the score beside it.
 *
 * The board reads every venue once a minute. In play a price is wrong for seconds, not minutes,
 * so a minute's reading cannot say which venue moved first, how long a gap between two venues
 * stood, or what a signal was worth to someone who can act on it in a quarter of a second. This
 * record can: it is what the play replay (playReplay.ts) reads.
 *
 * One append-only file per game, `<league>_<AWAY>_<HOME>_<date>.play.jsonl`, a line at a time.
 * Prices are hundredths of a cent, sizes hundredths of a contract, times milliseconds; 0 is an
 * empty side of a book. `v` is the venue (k Kalshi, p Polymarket US, n Novig, x ProphetX,
 * c Crypto.com), `s` the side (a away, h home).
 *
 *   {"k":"g",...}                               the game: its key, clubs, scheduled start, and for
 *                                               each venue its own id of the market, the fee a
 *                                               taker pays in play, and the fee before the start
 *                                               where that is another. Written again when it
 *                                               changes.
 *   ["q",v,s,ms,venueMs,bid,bidQty,ask,askQty]  the best bid and ask of that side on that venue as
 *                                               read here at `ms`. `venueMs` is the venue's own
 *                                               stamp of that book when it gives one, else 0.
 *                                               On Kalshi's stream it is the change's own time,
 *                                               or the time its message was sent where that is
 *                                               all there is, and the replay times Kalshi by it.
 *                                               (In a file of version 1, a change on Kalshi's
 *                                               stream that came with no stamp carries this
 *                                               machine's time there; from version 2 it is 0.)
 *                                               Written when a price changes; a change of size
 *                                               alone at the same prices is written at most every
 *                                               `sizeEveryMs` for each venue and side.
 *   ["t",v,s,venueMs,price,qty,buy]             a trade as the venue stamped it: the order that
 *                                               took the price bought (1) or sold (0) that side.
 *                                               Kalshi has a market for each club, and a trade
 *                                               is on the side of the club whose market it was
 *                                               made in. Polymarket US has one market a game,
 *                                               priced in the club that is its long side (the
 *                                               away club as a rule): every trade of it is on
 *                                               that club's side at that club's price, and a
 *                                               trade of the other club is the same line seen
 *                                               from there (bought there is sold here, at a
 *                                               dollar less the price). Kalshi's trades come
 *                                               with its stream; Polymarket US's with its
 *                                               stream, from version 3. No "t" line of a venue
 *                                               in a file does not say none was made: a stream
 *                                               that was down, or was not giving trades, leaves
 *                                               none either.
 *   ["s",ms,away,home,period,clock,status,note,situation]
 *                                               the score as the public scoreboard showed it at
 *                                               `ms`. The scoreboard runs behind the game; the
 *                                               time is when it was readable, not when it happened.
 *                                               Written when anything but the clock changes.
 *   ["k",v,ms,reads,maxGapMs,rtMs,how]          the venue's book of this game was read `reads`
 *                                               times since its last such line, the longest wait
 *                                               between two reads, the middle round trip of a
 *                                               read; `how` is "p" for a poll and "s" for a
 *                                               stream. A venue with no such line for a stretch
 *                                               was not being read then: its last "q" is not
 *                                               known to have stood.
 *   ["h",v,ms,why]                              the venue's book is not known from here to its
 *                                               next "q" (a stream that dropped).
 *   {"k":"x","t":"s","id",ms,v,s,ask,qty,cost,fair,edge,kind,gap,age,n,by,to,tq,tto,tavg,tusd,tn,tbk}
 *                                               a stale price sent as it was seen (playLive.ts):
 *                                               the offer, its cost with the fee, the middle of
 *                                               the `n` other venues, the venue's usual wait
 *                                               between reads and the age of its book then, the
 *                                               venue whose reading set it off, and how many
 *                                               listeners it was handed `to`. Then what was
 *                                               there to take: `tq` contracts at prices still
 *                                               under the middle, down to `tto`, `tavg` each
 *                                               with the fee, `tusd` micro-dollars under the
 *                                               middle in all, over `tn` prices; `tbk` 1 when
 *                                               counted down the book, 0 at the best price only.
 *   {"k":"x","t":"g","id",ms,a,h,edge,qty,gap,to}
 *                                               a gap sent as it was seen: away bought on `a`,
 *                                               home on `h`.
 *   {"k":"x","t":"se"|"ge","id",ms}             that signal or gap ended.
 *                                               These lines are what was SAID at the time; the
 *                                               replay grades them against the "q" lines after.
 *   ["r",book,s,ms,bookMs,price(,1)]            a sportsbook's price of that club as the
 *                                               reference feed gave it (opticOdds.ts): what $1
 *                                               paid on the club costs at that book, the book's
 *                                               margin in it; 0 while the book has the bet off
 *                                               its board. `book` is the feed's id of the book
 *                                               ("pinnacle"), `bookMs` the feed's stamp of when
 *                                               it took the price in (not the book's clock; it
 *                                               reads some books only every 5 to 10 seconds).
 *                                               Written when the price changes. A seventh
 *                                               element, 1, says the price came from the read
 *                                               of the prices as they stand and not from the
 *                                               stream: `ms` is then when it was read, up to a
 *                                               minute after it changed, and no measure of
 *                                               when the book moved.
 *                                               After an "rh" the feed's stream is opened again
 *                                               and the prices are read as they stand. The
 *                                               first such read that holds the game and lists
 *                                               some price writes a row for each club's price
 *                                               at a book the recorder has written a row of
 *                                               for this game since it was started: its price,
 *                                               or 0 (with the 1) when the read does not list
 *                                               it, which is the book off its board. A book
 *                                               the recorder has had no price of for the game
 *                                               gets no row: it is not known ever to have had
 *                                               the bet on its board. (In a file of version 1
 *                                               or 2 a book off its board when the stream came
 *                                               back has no row until its next price.)
 *                                               A sportsbook is NOT a venue here: it is in no
 *                                               signal, gap or fair price. It is kept so that
 *                                               the replay can ask whether it moved first.
 *   ["rk",ms,heard,maxGapMs]                    the reference feed's stream of this game was
 *                                               heard from `heard` times since its last such
 *                                               line, the longest silence between two.
 *   ["rh",ms,why]                               the books' prices of this game are not known
 *                                               from here to their next "r".
 *   {"k":"r","ms","fixture","away","home","startMs"}
 *                                               the game as the reference feed lists it, which
 *                                               the "r" lines are prices of: its id there, the
 *                                               two clubs in its words, and its start.
 *
 * THE TIME AHEAD. For a league it is switched on for (playRecorder.ts), a game's file begins
 * hours before its start and not minutes, with the two venues an order can be placed on and
 * nothing else: Kalshi's and Polymarket US's best bid and ask with their sizes, and their
 * trades. No other venue, no score, no sportsbook's price and no line of what was sent is
 * written of that time. A "q", "t", "k" or "h" line written then carries one more element at
 * its end, 1:
 *
 *   ["q",v,s,ms,venueMs,bid,bidQty,ask,askQty,1]
 *   ["t",v,s,venueMs,price,qty,buy,1]
 *   ["k",v,ms,reads,maxGapMs,rtMs,how,1]
 *   ["h",v,ms,why,1]
 *
 * and a line without it is of the game as it has always been read, from `leadMs` before the
 * start. The mark is on every line and not on one line between the two times, so a line lost
 * (the day's ceiling, a restart, a disk that refused a write) cannot put another line in the
 * wrong time. Read back, the lines of the time ahead are kept apart (`ahead` of PlayGame):
 * `quotes`, `trades`, `seen` and `holes` hold the same lines whether or not the file has a
 * time ahead, so the replay, the cards and every other reader of a game give the same answers
 * for it. The time ahead is written more sparingly: a change of size alone at most every
 * `aheadSizeEveryMs`, a "k" line every `aheadSeenEveryMs`, its lines put on the disk every
 * `aheadFlushMs` and not every second, and no more of it in a day than `aheadMaxMbADay`, past
 * which the time ahead stops being written until the next UTC day and the games being played
 * are written as before. When the game's own reading begins every book is written again, as
 * the first lines of a file that began there would be.
 * (A file of version 1 or 2 has no such lines; from version 3 it may. The mark is read
 * whatever the version says: a file begun under version 2 and gone on under version 3 is read
 * as version 2 for its stamps and its marked lines are still of the time ahead.)
 *
 * A read that finds the book as it was writes no "q": the "k" lines say the venue was read, so a
 * quiet book and a venue that was not read are told apart.
 *
 * Lines are held in memory and written about once a second, a file at a time, so a busy game is
 * a few appends a second and not hundreds. A day's writing has a ceiling (`maxMbADay`); past it
 * nothing more is written until the next UTC day, and /healthz says so. A game that is over is
 * gzipped by the hourly pass, read back before the original goes (dayFiles.compressDayFile),
 * and removed after `keepDays`. A game whose start is still to come is not over, however long
 * its file has been quiet: a file that holds a time ahead is left as it is until the game has
 * started, so the game is never in two files.
 *
 * Read-only market data: nothing here can place an order.
 */

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { compressDayFile, utcDay } from "../btcCurve/dayFiles";
import type { FeeTerms } from "./analytics";
import { VENUES, type Side, type Venue } from "./types";

export const PLAY_VERSION = 3;
export const VENUE_CODE: Record<Venue, string> = { kalshi: "k", polymarket_us: "p", novig: "n", prophetx: "x", cryptocom: "c" };
const VENUE_OF_CODE = new Map<string, Venue>(VENUES.map((v) => [VENUE_CODE[v], v]));
const sideCode = (s: Side): "a" | "h" => (s === "away" ? "a" : "h");
const sideOf = (c: unknown): Side | null => (c === "a" ? "away" : c === "h" ? "home" : null);

/** a change of size alone at unchanged prices is written this often at the most, for each venue and side */
export const PLAY_SIZE_EVERY_MS = 2_000;
/** how often a venue's reads of a game are summed into a "k" line */
export const PLAY_SEEN_EVERY_MS = 10_000;
/** a day's writing stops here unless set otherwise */
export const PLAY_MAX_MB_A_DAY = 250;
/** a finished game's file is kept this long unless set otherwise */
export const PLAY_KEEP_DAYS = 14;
/** a file not written for this long is over: it is gzipped by the next hourly pass */
export const PLAY_CLOSED_AFTER_MS = 3_600_000;
/** in the time ahead of a game: a change of size alone at unchanged prices is written this often at the most */
export const PLAY_AHEAD_SIZE_EVERY_MS = 30_000;
/** in the time ahead: how often a venue's reads of a game are summed into a "k" line */
export const PLAY_AHEAD_SEEN_EVERY_MS = 60_000;
/** in the time ahead: how often a game's waiting lines are put on the disk */
export const PLAY_AHEAD_FLUSH_MS = 10_000;
/** the time ahead of every game together writes no more than this in a UTC day unless set otherwise */
export const PLAY_AHEAD_MAX_MB_A_DAY = 100;

/** The game as the head line holds it. */
export interface PlayHead {
  key: string;
  league: string;
  awayCode: string;
  homeCode: string;
  awayName: string;
  homeName: string;
  startMs: number;
  /**
   * For each venue that lists the game: its own id of the market, the fee a taker pays in play,
   * and the fee before the start when the venue charges another then (Novig's rate before the start is half its rate in play).
   */
  venues: Partial<Record<Venue, { id: string; fee: FeeTerms; feePre?: FeeTerms }>>;
}

/**
 * The fee a taker pays on a venue at a moment: its fee before the start until the game's
 * scheduled start, when it has one, and its fee in play from then. A game seldom starts on
 * the minute, so between the scheduled start and the real one a venue that charges less
 * before the start is counted at the dearer fee: never too cheap.
 */
export function playFeeAt(head: PlayHead | null, venue: Venue, ms: number): FeeTerms {
  const of = head?.venues[venue];
  if (!of) return { theta: 0 };
  return of.feePre && ms < head.startMs ? of.feePre : of.fee;
}

export interface PlayQuote {
  /** when it was read here */
  ms: number;
  /** the venue's own stamp of the book, 0 when it gives none */
  venueMs: number;
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
}
export interface PlayTrade {
  venue: Venue;
  side: Side;
  ms: number;
  price: number;
  qty: number;
  /** the order that took the price bought the side */
  buy: boolean;
}
export interface PlayScore {
  ms: number;
  away: number;
  home: number;
  period: number;
  clock: string;
  /** the scoreboard's word for where the game is: SCHEDULED, IN_PROGRESS, HALFTIME, FINAL... */
  status: string;
  /** the last play as the scoreboard words it, cut short */
  note: string;
  /** football only: who has the ball, the down, the distance and the yard line */
  situation: string;
}
export interface PlaySeen {
  ms: number;
  reads: number;
  maxGapMs: number;
  rtMs: number;
  how: "p" | "s";
}

/** A stale price sent as it was seen (playLive.ts), as its "x" line holds it. Prices in hundredths of a cent, sizes in hundredths of a contract. */
export interface PlaySentSignal {
  id: string;
  ms: number;
  venue: Venue;
  side: Side;
  ask: number;
  askQty: number;
  /** the ask with its fee, the middle of the other venues, and the difference */
  cost: number;
  fair: number;
  edge: number;
  kind: "stale" | "moved";
  /** the venue's usual wait between reads when it was sent, and how long before that its book was last read */
  gapMs: number;
  ageMs: number;
  /** listeners it was handed to */
  to: number;
  /**
   * What was there to take when it was sent: the contracts at prices still under the middle,
   * down to `toAsk`, what one cost on average with the fee, the micro-dollars under the middle
   * of buying them all, over how many prices, and whether that was counted down the book or at
   * the best price alone. Null in a line written before this was kept.
   */
  take: { qty: number; toAsk: number; avgCost: number; usd: number; levels: number; book: boolean } | null;
  /** when it ended; null when the record has no end for it (the service stopped short) */
  endMs: number | null;
}

/** A gap sent as it was seen, as its "x" line holds it. */
export interface PlaySentGap {
  id: string;
  ms: number;
  /** the venue the away club is bought on, and the venue the home club is bought on */
  away: Venue;
  home: Venue;
  edge: number;
  qty: number;
  gapMs: number;
  to: number;
  endMs: number | null;
}

/** A sportsbook's price of one club as the reference feed gave it. */
export interface PlayRefPrice {
  /** when it arrived here */
  ms: number;
  /** the feed's own stamp of the price, 0 when it gave none */
  bookMs: number;
  /** what $1 paid on the club costs at the book, hundredths of a cent, its margin in it; 0 while the bet is off its board */
  price: number;
  /** from the read of the prices as they stand, not from the stream: `ms` is when it was read, not when it changed */
  read?: true;
}

/** What the record holds of the sportsbooks' prices of a game. They are a reference: no venue, in no signal, gap or fair price. */
export interface PlayRef {
  /** the game as the feed lists it; null when the record does not say */
  fixture: { ms: number; id: string; away: string; home: string; startMs: number } | null;
  /** by the feed's id of the book */
  prices: Record<string, Record<Side, PlayRefPrice[]>>;
  seen: Array<{ ms: number; heard: number; maxGapMs: number }>;
  holes: Array<{ ms: number; why: string }>;
}

/** a book's id as the record keeps it: the feed's own, lower case */
export const playBookId = (name: string): string | null => {
  const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return id && id.length <= 32 ? id : null;
};

/**
 * The lines of the time ahead of a game (the header above): the two venues an order can be
 * placed on, from hours before the start to where the game's own reading begins. Kept apart
 * from the game's own lines, which are what the replay and the cards read.
 */
export interface PlayAhead {
  quotes: Partial<Record<Venue, Record<Side, PlayQuote[]>>>;
  trades: PlayTrade[];
  seen: Partial<Record<Venue, PlaySeen[]>>;
  holes: Array<{ venue: Venue; ms: number; why: string }>;
}

/** One game's file read back. */
export interface PlayGame {
  /** the version its head was written under, the oldest when it has heads of more than one; 0 with no head */
  version: number;
  head: PlayHead | null;
  quotes: Partial<Record<Venue, Record<Side, PlayQuote[]>>>;
  trades: PlayTrade[];
  scores: PlayScore[];
  seen: Partial<Record<Venue, PlaySeen[]>>;
  holes: Array<{ venue: Venue; ms: number; why: string }>;
  /** the time ahead of the game, when it was recorded; empty lists when it was not. Nothing above holds a line of it */
  ahead: PlayAhead;
  /** what was sent as it happened, when the live engine was on */
  sent: { signals: PlaySentSignal[]; gaps: PlaySentGap[] };
  /** the sportsbooks' prices beside it, when the reference feed was on; empty lists when it was not */
  ref: PlayRef;
  /** lines that were not one of the kinds above: a line cut short by a full disk, or a later version's */
  unread: number;
}

const PLAY_FILE = /^([A-Za-z0-9._-]+)\.play\.jsonl(\.gz)?$/;
/** A game's key as a file name: the colons of `league:AWAY:HOME:date` are not safe everywhere. */
export const playFileKey = (key: string): string | null => {
  const name = key.replace(/:/g, "_");
  return /^[A-Za-z0-9._-]+$/.test(name) ? name : null;
};

const int = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? Math.round(x) : 0);

/** The lines of one game's file as a game. Lines it cannot read are counted, not thrown. */
export function parsePlay(text: string): PlayGame {
  const g: PlayGame = { version: 0, head: null, quotes: {}, trades: [], scores: [], seen: {}, holes: [], ahead: { quotes: {}, trades: [], seen: {}, holes: [] }, sent: { signals: [], gaps: [] }, ref: { fixture: null, prices: {}, seen: [], holes: [] }, unread: 0 };
  const sentById = new Map<string, { endMs: number | null }>();
  for (const raw of text.split("\n")) {
    if (!raw) continue;
    let line: unknown;
    try {
      line = JSON.parse(raw);
    } catch {
      g.unread += 1;
      continue;
    }
    if (!Array.isArray(line)) {
      const h = line as Partial<PlayHead> & { k?: string };
      if (h && h.k === "g" && typeof h.key === "string" && h.venues && typeof h.venues === "object") {
        const was = g.head;
        g.head = { key: h.key, league: String(h.league ?? ""), awayCode: String(h.awayCode ?? ""), homeCode: String(h.homeCode ?? ""), awayName: String(h.awayName ?? ""), homeName: String(h.homeName ?? ""), startMs: int(h.startMs), venues: h.venues };
        // once a game is on, its venues stop saying what they charged before it: the earlier head's word is kept
        for (const v of VENUES) {
          const now = g.head.venues[v];
          const pre = was?.venues[v]?.feePre;
          if (now && pre && !now.feePre) g.head.venues[v] = { ...now, feePre: pre };
        }
        // a file begun under one version and gone on under another is read as the older throughout
        const v = int((h as { v?: unknown }).v);
        g.version = g.version ? Math.min(g.version, v) : v;
      } else if (h && h.k === "r") {
        const r = line as Record<string, unknown>;
        if (typeof r.fixture === "string" && r.fixture) g.ref.fixture = { ms: int(r.ms), id: r.fixture, away: String(r.away ?? ""), home: String(r.home ?? ""), startMs: int(r.startMs) };
        else g.unread += 1;
      } else if (h && h.k === "x") {
        const x = line as Record<string, unknown>;
        const id = String(x.id ?? "");
        const venue = (c: unknown): Venue | undefined => VENUE_OF_CODE.get(String(c));
        const side = sideOf(x.s);
        if (x.t === "s" && id && venue(x.v) && side && !sentById.has(id)) {
          const made: PlaySentSignal = { id, ms: int(x.ms), venue: venue(x.v) as Venue, side, ask: int(x.ask), askQty: int(x.qty), cost: int(x.cost), fair: Number(x.fair) || 0, edge: Number(x.edge) || 0, kind: x.kind === "moved" ? "moved" : "stale", gapMs: int(x.gap), ageMs: int(x.age), to: int(x.to), take: x.tq === undefined ? null : { qty: int(x.tq), toAsk: int(x.tto), avgCost: int(x.tavg), usd: Number(x.tusd) || 0, levels: int(x.tn), book: x.tbk === 1 }, endMs: null };
          g.sent.signals.push(made);
          sentById.set(id, made);
        } else if (x.t === "g" && id && venue(x.a) && venue(x.h) && !sentById.has(id)) {
          const made: PlaySentGap = { id, ms: int(x.ms), away: venue(x.a) as Venue, home: venue(x.h) as Venue, edge: int(x.edge), qty: int(x.qty), gapMs: int(x.gap), to: int(x.to), endMs: null };
          g.sent.gaps.push(made);
          sentById.set(id, made);
        } else if ((x.t === "se" || x.t === "ge") && sentById.has(id)) {
          (sentById.get(id) as { endMs: number | null }).endMs = int(x.ms);
        } else g.unread += 1;
      } else g.unread += 1;
      continue;
    }
    const kind = line[0];
    if (kind === "s" && line.length >= 7) {
      g.scores.push({ ms: int(line[1]), away: int(line[2]), home: int(line[3]), period: int(line[4]), clock: String(line[5] ?? ""), status: String(line[6] ?? ""), note: String(line[7] ?? ""), situation: String(line[8] ?? "") });
      continue;
    }
    if (kind === "r" && line.length >= 6) {
      const book = typeof line[1] === "string" ? playBookId(line[1]) : null;
      const side = sideOf(line[2]);
      if (book && side) ((g.ref.prices[book] ??= { away: [], home: [] })[side]).push({ ms: int(line[3]), bookMs: int(line[4]), price: Math.max(0, int(line[5])), ...(line[6] === 1 ? { read: true as const } : {}) });
      else g.unread += 1;
      continue;
    }
    if (kind === "rk" && line.length >= 4) {
      g.ref.seen.push({ ms: int(line[1]), heard: int(line[2]), maxGapMs: int(line[3]) });
      continue;
    }
    if (kind === "rh" && line.length >= 3) {
      g.ref.holes.push({ ms: int(line[1]), why: String(line[2] ?? "") });
      continue;
    }
    const venue = VENUE_OF_CODE.get(String(line[1]));
    if (!venue) {
      g.unread += 1;
      continue;
    }
    // a line of the time ahead says so in the element after its last: it goes to `ahead` and to nothing else
    if (kind === "q" && line.length >= 9) {
      const side = sideOf(line[2]);
      if (!side) {
        g.unread += 1;
        continue;
      }
      const of = ((line[9] === 1 ? g.ahead : g).quotes[venue] ??= { away: [], home: [] });
      of[side].push({ ms: int(line[3]), venueMs: int(line[4]), bid: int(line[5]), bidQty: int(line[6]), ask: int(line[7]), askQty: int(line[8]) });
    } else if (kind === "t" && line.length >= 7) {
      const side = sideOf(line[2]);
      if (side) (line[7] === 1 ? g.ahead : g).trades.push({ venue, side, ms: int(line[3]), price: int(line[4]), qty: int(line[5]), buy: line[6] === 1 });
      else g.unread += 1;
    } else if (kind === "k" && line.length >= 7) {
      ((line[7] === 1 ? g.ahead : g).seen[venue] ??= []).push({ ms: int(line[2]), reads: int(line[3]), maxGapMs: int(line[4]), rtMs: int(line[5]), how: line[6] === "s" ? "s" : "p" });
    } else if (kind === "h" && line.length >= 4) {
      (line[4] === 1 ? g.ahead : g).holes.push({ venue, ms: int(line[2]), why: String(line[3] ?? "") });
    } else g.unread += 1;
  }
  return g;
}

/** What a file holds of a game's time ahead, in counts: for a page to say it is there. */
export interface PlayAheadCounts {
  fromMs: number;
  toMs: number;
  venues: Array<{ venue: Venue; quotes: number; trades: number; holes: number }>;
  /** the file holds nothing else of the game yet: no line of its own reading */
  only: boolean;
}

/** The time ahead a game's file holds, counted; null when it holds none. */
export function playAheadCounts(g: PlayGame): PlayAheadCounts | null {
  let fromMs = Infinity;
  let toMs = 0;
  const venues: PlayAheadCounts["venues"] = [];
  for (const venue of VENUES) {
    const of = g.ahead.quotes[venue];
    const quotes = of ? [...of.away, ...of.home] : [];
    const trades = g.ahead.trades.filter((t) => t.venue === venue);
    const holes = g.ahead.holes.filter((h) => h.venue === venue);
    const seen = g.ahead.seen[venue] ?? [];
    if (!quotes.length && !trades.length && !holes.length && !seen.length) continue;
    for (const x of [...quotes, ...trades, ...holes, ...seen]) {
      fromMs = Math.min(fromMs, x.ms);
      toMs = Math.max(toMs, x.ms);
    }
    venues.push({ venue, quotes: quotes.length, trades: trades.length, holes: holes.length });
  }
  if (!venues.length) return null;
  const own = Object.keys(g.quotes).length || g.trades.length || g.scores.length || Object.keys(g.seen).length || g.holes.length || g.sent.signals.length || g.sent.gaps.length || g.ref.fixture || g.ref.seen.length || g.ref.holes.length || Object.keys(g.ref.prices).length;
  return { fromMs, toMs, venues, only: !own };
}

/**
 * The scheduled start a game's file names in its first line; null when the file does not
 * begin with a head. Only the start of the file is read: this is asked of a file before it is
 * gzipped, on the thread that keeps the record.
 */
export function playFileStartMs(path: string): number | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(4096);
    const text = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    const end = text.indexOf("\n");
    const head = JSON.parse(end < 0 ? text : text.slice(0, end)) as { k?: unknown; startMs?: unknown };
    return head && head.k === "g" && typeof head.startMs === "number" && Number.isFinite(head.startMs) ? head.startMs : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // already closed
      }
    }
  }
}

export interface PlayFile {
  /** the game's key as the file is named: underscores where the key has colons */
  name: string;
  path: string;
  gz: boolean;
  bytes: number;
  mtimeMs: number;
}

/** The play files in `dir`, newest written first. A game with both forms is listed once, by its plain file. */
export function listPlayFiles(dir: string): PlayFile[] {
  if (!existsSync(dir)) return [];
  const byName = new Map<string, PlayFile>();
  for (const file of readdirSync(dir)) {
    const m = PLAY_FILE.exec(file);
    if (!m) continue;
    const path = join(dir, file);
    try {
      const st = statSync(path);
      const had = byName.get(m[1]);
      if (!had || had.gz) byName.set(m[1], { name: m[1], path, gz: Boolean(m[2]), bytes: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // gone between the listing and the look
    }
  }
  return [...byName.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** One game's file as a game; null when there is no such file. */
export function readPlayFile(f: Pick<PlayFile, "path" | "gz">): PlayGame | null {
  if (!existsSync(f.path)) return null;
  const bytes = readFileSync(f.path);
  return parsePlay((f.gz ? gunzipSync(bytes) : bytes).toString("utf8"));
}

interface Written {
  ms: number;
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
}
interface Tally {
  reads: number;
  maxGapMs: number;
  lastReadMs: number;
  lastLineMs: number;
  rts: number[];
  how: "p" | "s";
}

export interface PlayRecordOptions {
  sizeEveryMs?: number;
  seenEveryMs?: number;
  maxMbADay?: number;
  /** the time ahead (the header): how sparingly it is written, and the most of it in a day */
  aheadSizeEveryMs?: number;
  aheadSeenEveryMs?: number;
  aheadFlushMs?: number;
  aheadMaxMbADay?: number;
  keepDays?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** test seam: the append itself */
  appendImpl?: (path: string, data: string) => void;
}

export class PlayRecord {
  private readonly sizeEveryMs: number;
  private readonly seenEveryMs: number;
  private readonly maxBytesADay: number;
  private readonly aheadSizeEveryMs: number;
  private readonly aheadSeenEveryMs: number;
  private readonly aheadFlushMs: number;
  private readonly aheadMaxBytesADay: number;
  readonly keepDays: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly appendImpl: (path: string, data: string) => void;
  /** lines waiting to be written, by game */
  private readonly waiting = new Map<string, string[]>();
  private readonly heads = new Map<string, string>();
  private readonly written = new Map<string, Written>();
  private readonly held = new Map<string, { venue: Venue; key: string; side: Side; q: PlayQuote }>();
  private readonly tallies = new Map<string, Tally>();
  private readonly scores = new Map<string, string>();
  /** the reference feed: each book's last written price of a club, the game as the feed lists it, and how often it was heard */
  private readonly refWritten = new Map<string, number>();
  private readonly refGames = new Map<string, string>();
  private readonly refTallies = new Map<string, { heard: number; maxGapMs: number; lastMs: number; lastLineMs: number }>();
  /** the games in their time ahead, each with when its waiting lines next go to the disk (0: not set yet) */
  private readonly aheadKeys = new Map<string, number>();
  private made = false;
  private day = { day: "", bytes: 0, full: false, aheadBytes: 0, aheadFull: false };
  private lines = 0;
  private lost = 0;
  private aheadLines = 0;
  private aheadLost = 0;
  private lastGz = "";
  private keptPastDays = 0;

  constructor(
    readonly dir: string,
    private readonly guard: (what: string, write: () => void) => boolean = (_what, write) => {
      write();
      return true;
    },
    opts: PlayRecordOptions = {},
  ) {
    this.sizeEveryMs = Math.max(0, opts.sizeEveryMs ?? PLAY_SIZE_EVERY_MS);
    this.seenEveryMs = Math.max(1_000, opts.seenEveryMs ?? PLAY_SEEN_EVERY_MS);
    this.maxBytesADay = Math.max(1, opts.maxMbADay ?? PLAY_MAX_MB_A_DAY) * 1_048_576;
    this.aheadSizeEveryMs = Math.max(this.sizeEveryMs, opts.aheadSizeEveryMs ?? PLAY_AHEAD_SIZE_EVERY_MS);
    this.aheadSeenEveryMs = Math.max(this.seenEveryMs, opts.aheadSeenEveryMs ?? PLAY_AHEAD_SEEN_EVERY_MS);
    this.aheadFlushMs = Math.max(1_000, opts.aheadFlushMs ?? PLAY_AHEAD_FLUSH_MS);
    this.aheadMaxBytesADay = Math.max(1, opts.aheadMaxMbADay ?? PLAY_AHEAD_MAX_MB_A_DAY) * 1_048_576;
    this.keepDays = Math.max(0, opts.keepDays ?? PLAY_KEEP_DAYS);
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.appendImpl = opts.appendImpl ?? ((path, data) => appendFileSync(path, data));
  }

  private put(key: string, line: unknown): void {
    if (!playFileKey(key)) return;
    const list = this.waiting.get(key);
    if (list) list.push(JSON.stringify(line));
    else this.waiting.set(key, [JSON.stringify(line)]);
  }

  /** The game's head: written when it is new to this run or is not what was last written. */
  head(h: PlayHead): void {
    const text = JSON.stringify({ k: "g", v: PLAY_VERSION, ...h });
    if (this.heads.get(h.key) === text || !playFileKey(h.key)) return;
    this.heads.set(h.key, text);
    const list = this.waiting.get(h.key);
    if (list) list.push(text);
    else this.waiting.set(h.key, [text]);
  }

  /**
   * A game is in its time ahead from here (`on`), or its own reading begins (`on` false): what
   * was held and counted of the time ahead is written as lines of it, and every book is
   * forgotten, so the first reading of each from here is a line whatever it is, as it would be
   * in a file that began here.
   */
  ahead(key: string, on: boolean): void {
    if (on) {
      if (!this.aheadKeys.has(key)) this.aheadKeys.set(key, 0);
      return;
    }
    if (!this.aheadKeys.has(key)) return;
    for (const [id, h] of [...this.held]) {
      if (h.key !== key) continue;
      this.held.delete(id);
      this.writeQuote(h.venue, h.key, h.side, h.q);
    }
    for (const venue of VENUES) {
      const t = this.tallies.get(`${venue}|${key}`);
      if (t) this.seenLine(venue, key, t, t.lastReadMs);
      this.tallies.delete(`${venue}|${key}`);
      for (const side of ["away", "home"] as Side[]) this.written.delete(`${venue}|${key}|${side}`);
    }
    // the lines still waiting are of the time ahead and say so themselves: they go to the disk with the game's next
    this.aheadKeys.delete(key);
  }

  /** the last element of a line of the time ahead */
  private mark(key: string): [] | [1] {
    return this.aheadKeys.has(key) ? [1] : [];
  }

  private writeQuote(venue: Venue, key: string, side: Side, q: PlayQuote): void {
    this.written.set(`${venue}|${key}|${side}`, { ms: q.ms, bid: q.bid, bidQty: q.bidQty, ask: q.ask, askQty: q.askQty });
    this.put(key, ["q", VENUE_CODE[venue], sideCode(side), q.ms, q.venueMs, q.bid, q.bidQty, q.ask, q.askQty, ...this.mark(key)]);
  }

  /** A reading of one side of a game's book on one venue. Written at once when a price changed; a size alone waits its turn. */
  quote(venue: Venue, key: string, side: Side, q: PlayQuote): void {
    const id = `${venue}|${key}|${side}`;
    const had = this.written.get(id);
    if (had && had.bid === q.bid && had.ask === q.ask) {
      if (had.bidQty === q.bidQty && had.askQty === q.askQty) {
        this.held.delete(id);
        return;
      }
      if (q.ms - had.ms < (this.aheadKeys.has(key) ? this.aheadSizeEveryMs : this.sizeEveryMs)) {
        this.held.set(id, { venue, key, side, q });
        return;
      }
    }
    this.held.delete(id);
    this.writeQuote(venue, key, side, q);
  }

  trade(key: string, t: PlayTrade): void {
    this.put(key, ["t", VENUE_CODE[t.venue], sideCode(t.side), t.ms, t.price, t.qty, t.buy ? 1 : 0, ...this.mark(key)]);
  }

  /** The scoreboard's reading of a game: written when anything but the clock is new. */
  score(key: string, s: PlayScore): void {
    const said = `${s.away}|${s.home}|${s.period}|${s.status}|${s.note}|${s.situation}`;
    if (this.scores.get(key) === said) return;
    this.scores.set(key, said);
    this.put(key, ["s", s.ms, s.away, s.home, s.period, s.clock, s.status, s.note, s.situation]);
  }

  /** One read of a game's book on a venue: a poll that answered, or a second of a stream that is up. */
  read(venue: Venue, key: string, ms: number, rtMs: number, how: "p" | "s"): void {
    const id = `${venue}|${key}`;
    let t = this.tallies.get(id);
    if (!t) {
      t = { reads: 0, maxGapMs: 0, lastReadMs: ms, lastLineMs: ms, rts: [], how };
      this.tallies.set(id, t);
    } else t.maxGapMs = Math.max(t.maxGapMs, ms - t.lastReadMs);
    t.reads += 1;
    t.lastReadMs = ms;
    t.how = how;
    if (t.rts.length < 64) t.rts.push(Math.max(0, Math.round(rtMs)));
    if (ms - t.lastLineMs >= (this.aheadKeys.has(key) ? this.aheadSeenEveryMs : this.seenEveryMs)) this.seenLine(venue, key, t, ms);
  }

  private seenLine(venue: Venue, key: string, t: Tally, ms: number): void {
    if (!t.reads) return;
    const rts = [...t.rts].sort((a, b) => a - b);
    this.put(key, ["k", VENUE_CODE[venue], ms, t.reads, t.maxGapMs, rts.length ? rts[Math.floor(rts.length / 2)] : 0, t.how, ...this.mark(key)]);
    t.reads = 0;
    t.maxGapMs = 0;
    t.rts = [];
    t.lastLineMs = ms;
  }

  /** A venue's book of a game is no longer known: said in the file, and the next reading is written whatever it is. */
  hole(venue: Venue, key: string, ms: number, why: string): void {
    for (const side of ["away", "home"] as Side[]) {
      this.written.delete(`${venue}|${key}|${side}`);
      this.held.delete(`${venue}|${key}|${side}`);
    }
    this.put(key, ["h", VENUE_CODE[venue], ms, why.slice(0, 80), ...this.mark(key)]);
  }

  /** The game as the reference feed lists it: written when it is new to this run or has changed. */
  refGame(key: string, f: { ms: number; id: string; away: string; home: string; startMs: number }): void {
    const said = `${f.id}|${f.away}|${f.home}|${f.startMs}`;
    if (this.refGames.get(key) === said) return;
    this.refGames.set(key, said);
    this.put(key, { k: "r", ms: f.ms, fixture: f.id, away: f.away.slice(0, 60), home: f.home.slice(0, 60), startMs: f.startMs });
  }

  /** A sportsbook's price of one club of a game (PlayRefPrice): written when it is not the price last written. */
  ref(key: string, book: string, side: Side, p: PlayRefPrice): void {
    const name = playBookId(book);
    if (!name) return;
    const id = `${key}|${name}|${side}`;
    const price = Math.max(0, Math.round(p.price));
    if (this.refWritten.get(id) === price) return;
    this.refWritten.set(id, price);
    this.put(key, p.read ? ["r", name, sideCode(side), p.ms, p.bookMs, price, 1] : ["r", name, sideCode(side), p.ms, p.bookMs, price]);
  }

  /** The reference feed's stream of a game was heard from: a frame of it, or its ping. */
  refHeard(key: string, ms: number): void {
    let t = this.refTallies.get(key);
    if (!t) {
      t = { heard: 0, maxGapMs: 0, lastMs: ms, lastLineMs: ms };
      this.refTallies.set(key, t);
    } else t.maxGapMs = Math.max(t.maxGapMs, ms - t.lastMs);
    t.heard += 1;
    t.lastMs = ms;
    if (ms - t.lastLineMs >= this.seenEveryMs) this.refSeenLine(key, t, ms);
  }

  private refSeenLine(key: string, t: { heard: number; maxGapMs: number; lastMs: number; lastLineMs: number }, ms: number): void {
    if (!t.heard) return;
    this.put(key, ["rk", ms, t.heard, t.maxGapMs]);
    t.heard = 0;
    t.maxGapMs = 0;
    t.lastLineMs = ms;
  }

  /** The books' prices of a game are no longer known: said in the file, and the next price of each is written whatever it is. */
  refHole(key: string, ms: number, why: string): void {
    for (const id of [...this.refWritten.keys()]) if (id.startsWith(`${key}|`)) this.refWritten.delete(id);
    this.put(key, ["rh", ms, why.slice(0, 80)]);
  }

  /** A signal or a gap sent as it was seen, or its end (playLive.ts): kept with the game so it can be graded against what followed. */
  sent(key: string, line: Record<string, string | number | null>): void {
    this.put(key, { k: "x", ...line });
  }

  /** A game no longer being read: what was held of it is written, and it is forgotten. */
  forget(key: string): void {
    for (const [id, h] of [...this.held]) {
      if (h.key !== key) continue;
      this.held.delete(id);
      this.writeQuote(h.venue, h.key, h.side, h.q);
    }
    for (const venue of VENUES) {
      const t = this.tallies.get(`${venue}|${key}`);
      if (t) this.seenLine(venue, key, t, t.lastReadMs);
      this.tallies.delete(`${venue}|${key}`);
      for (const side of ["away", "home"] as Side[]) this.written.delete(`${venue}|${key}|${side}`);
    }
    const heard = this.refTallies.get(key);
    if (heard) this.refSeenLine(key, heard, heard.lastMs);
    this.refTallies.delete(key);
    this.refGames.delete(key);
    for (const id of [...this.refWritten.keys()]) if (id.startsWith(`${key}|`)) this.refWritten.delete(id);
    this.heads.delete(key);
    this.scores.delete(key);
    // last: what was written above of a game in its time ahead says so
    this.aheadKeys.delete(key);
  }

  /**
   * Once a second: the sizes that have waited their turn become lines, and every game's waiting
   * lines go to its file. A game in its time ahead is written every `aheadFlushMs`, each at a
   * moment of its own, so that a week's games ahead are not as many more appends every second
   * beside the games being played. A game forgotten, or whose own reading has begun, is no
   * longer one of those: what waits of it is written by the next flush.
   */
  flush(nowMs = this.now()): void {
    for (const [id, h] of [...this.held]) {
      const had = this.written.get(id);
      if (had && nowMs - had.ms < (this.aheadKeys.has(h.key) ? this.aheadSizeEveryMs : this.sizeEveryMs)) continue;
      this.held.delete(id);
      this.writeQuote(h.venue, h.key, h.side, h.q);
    }
    const day = utcDay(nowMs);
    if (this.day.day !== day) this.day = { day, bytes: 0, full: false, aheadBytes: 0, aheadFull: false };
    for (const [key, list] of [...this.waiting]) {
      const due = this.aheadKeys.get(key);
      const ahead = due !== undefined;
      if (ahead) {
        if (!due) {
          // each game at its own place in the stretch, by its name: not all in the same second
          let at = 0;
          for (let i = 0; i < key.length; i += 1) at = (at * 31 + key.charCodeAt(i)) % this.aheadFlushMs;
          this.aheadKeys.set(key, nowMs + at);
          continue;
        }
        if (nowMs < due) continue;
        this.aheadKeys.set(key, nowMs + this.aheadFlushMs);
      }
      this.waiting.delete(key);
      if (!list.length) continue;
      if (ahead ? this.day.aheadFull || this.day.full : this.day.full) {
        if (ahead) this.aheadLost += list.length;
        else this.lost += list.length;
        continue;
      }
      const name = playFileKey(key) as string;
      const text = `${list.join("\n")}\n`;
      const ok = this.guard(`play/${name}.play.jsonl`, () => {
        if (!this.made) {
          mkdirSync(this.dir, { recursive: true });
          this.made = true;
        }
        this.appendImpl(join(this.dir, `${name}.play.jsonl`), text);
      });
      if (!ok) {
        if (ahead) this.aheadLost += list.length;
        else this.lost += list.length;
        // a head that did not land is written again with the next lines of the game
        this.heads.delete(key);
        continue;
      }
      this.lines += list.length;
      this.day.bytes += text.length;
      if (ahead) {
        this.aheadLines += list.length;
        this.day.aheadBytes += text.length;
        if (this.day.aheadBytes > this.aheadMaxBytesADay && !this.day.aheadFull) {
          this.day.aheadFull = true;
          this.log(`[sports-venues] play record: the time ahead has written its day's limit of ${Math.round(this.aheadMaxBytesADay / 1_048_576)} MB; no more of it is recorded until the next UTC day (SPORTS_PLAY_AHEAD_MAX_MB_A_DAY). The games being played are written as before`);
        }
      }
      // the games being played have the day's ceiling to themselves: what the time ahead wrote is not counted against it
      if (this.day.bytes - this.day.aheadBytes > this.maxBytesADay && !this.day.full) {
        this.day.full = true;
        this.log(`[sports-venues] play record: the day's limit of ${Math.round(this.maxBytesADay / 1_048_576)} MB is reached; nothing more is recorded until the next UTC day (SPORTS_PLAY_MAX_MB_A_DAY)`);
      }
    }
  }

  /**
   * The hourly pass: files older than `keepDays` go, and the files of games that are over
   * (not written for an hour, and not being read now) are gzipped, a few a pass.
   *
   * `mayRemove` is the host's word on a file whose days are up: with a copy kept elsewhere
   * (playArchive.ts) a file goes only once that copy holds it, and is counted as `kept` until then.
   */
  async maintain(nowMs = this.now(), open: ReadonlySet<string> = new Set(), most = 8, mayRemove: (f: PlayFile) => boolean = () => true): Promise<{ removed: number; gzipped: number; kept: number }> {
    let removed = 0;
    let gzipped = 0;
    let kept = 0;
    const openNames = new Set([...open].map((k) => playFileKey(k) ?? ""));
    for (const f of listPlayFiles(this.dir)) {
      if (this.keepDays > 0 && nowMs - f.mtimeMs > this.keepDays * 86_400_000) {
        if (mayRemove(f)) {
          if (this.guard(`play/${f.name}`, () => unlinkSync(f.path))) removed += 1;
          continue;
        }
        kept += 1;
      }
      if (f.gz || openNames.has(f.name) || nowMs - f.mtimeMs < PLAY_CLOSED_AFTER_MS || gzipped >= most) continue;
      // A game that has not started is not over, however long its file has been quiet: one let
      // go in its time ahead is added to when it is played, and gzipped before then the game
      // would be in two files that no pass could make one.
      if ((playFileStartMs(f.path) ?? 0) > nowMs) continue;
      const r = await compressDayFile(f.path);
      if (r.ok) {
        gzipped += 1;
        this.lastGz = `${r.file}: ${r.rawBytes} bytes to ${r.gzBytes}`;
      } else this.log(`[sports-venues] play record: ${r.reason}`);
    }
    this.keptPastDays = kept;
    return { removed, gzipped, kept };
  }

  health(): Record<string, unknown> {
    let files = 0;
    let bytes = 0;
    try {
      for (const f of listPlayFiles(this.dir)) {
        files += 1;
        bytes += f.bytes;
      }
    } catch {
      // the count is for the page only
    }
    return {
      files,
      mb: Math.round((bytes / 1_048_576) * 10) / 10,
      linesThisRun: this.lines,
      writtenTodayMb: Math.round((this.day.bytes / 1_048_576) * 10) / 10,
      maxMbADay: Math.round(this.maxBytesADay / 1_048_576),
      keepDays: this.keepDays,
      ...(this.day.full ? { stoppedForTheDay: true } : {}),
      ...(this.lost ? { linesNotWritten: this.lost } : {}),
      ...(this.aheadKeys.size || this.aheadLines || this.aheadLost
        ? {
            ahead: {
              games: this.aheadKeys.size,
              linesThisRun: this.aheadLines,
              writtenTodayMb: Math.round((this.day.aheadBytes / 1_048_576) * 10) / 10,
              maxMbADay: Math.round(this.aheadMaxBytesADay / 1_048_576),
              ...(this.day.aheadFull ? { stoppedForTheDay: true } : {}),
              ...(this.aheadLost ? { linesNotWritten: this.aheadLost } : {}),
            },
          }
        : {}),
      ...(this.lastGz ? { lastGzipped: this.lastGz } : {}),
      ...(this.keptPastDays ? { keptPastTheirDays: this.keptPastDays } : {}),
    };
  }
}
