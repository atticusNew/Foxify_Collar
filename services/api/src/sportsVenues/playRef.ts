/**
 * THE BOOKS BESIDE THE VENUES: what the sportsbooks' prices in the play record (the "r" lines of
 * playRecord.ts, read by opticOdds.ts) say when they are set next to the venues' own books. It
 * answers the one question those prices are recorded for: does a sharp book move before Kalshi
 * and Polymarket US do, and by how long.
 *
 * A SPORTSBOOK IS STILL NOT A VENUE. Nothing here reaches the live engine, a signal that is
 * sent, or the middle price the venues are marked against. This is the replay, after the game.
 *
 *   THE MARGIN OUT. A book's two prices of a game add to more than $1; the rest is its margin.
 *   Three ways of taking it out are given, because no one of them is right for every book:
 *     proportional  each price divided by their sum. The simplest, and it leaves a longshot too
 *                   dear, since books load more of their margin on the longshot;
 *     additive      half the margin off each price. For a game of two outcomes this is also what
 *                   Shin's method gives. It can push a deep longshot to nothing or below;
 *     power         both prices raised to the one power that makes them add to $1. It takes more
 *                   off the longshot, as books put more on it, and never leaves the range.
 *   The power way is used unless another is asked for, and each book's row says how far apart
 *   the three were, so the choice can be seen to matter or not.
 *
 *   WHO MOVES FIRST, THE BOOKS INCLUDED. For each jump the replay found in the venues' middle
 *   (playReplay.ts), each book is timed by the same rule as a venue: the first of its prices,
 *   margin out, past the halfway point of its OWN move across the window. Its own move, because
 *   a book can sit a cent from the venues all game and that is a difference of level, not of
 *   time. A book that did not move at least half the jump's size did not make the move.
 *   A book that is off its board when the window ends, or comes off it just after (a slow
 *   book: `REF_OFF_LATE_MS`), has not said its new price yet: its next price is waited for
 *   (`REF_BACK_WAIT_MS`), and its move is taken to that. In hockey a book is back half a minute
 *   to a minute and a half after a goal (seen 11 Dec 2026), well after the window. One that is
 *   not back by then is not counted as priced across the jump: what it did is not known.
 *   The one case in which it is known is the move that closed the market (a winner in
 *   overtime: the venues stopped quoting both sides, `closed`): a book that took the game
 *   off its board for it and never put it back made the move, and is timed by that moment.
 *   When a book came off its board on the way to the move, the moment is kept, and it is the
 *   spell it came back from with the move that counts: a spell it came back from at its old
 *   price was for something else. A spell that began long before the first venue moved
 *   (`REF_OFF_OWN_MS`) was not for this move either, and is marked as off its board already.
 *
 *   A BOOK'S OWN MOVE is measured from the moment the venues' is (the jump's `sinceMs`), to
 *   the price it has at the window's end, and its time is where it went past halfway of that
 *   and stayed. In basketball a book's price goes three cents and back between readings: a
 *   price that went past and came back short was not its move, and a price from before the
 *   venues' measure opens belongs to the play before.
 *
 *   WHO WAS FIRST. A book is first of a venue only when its first word came before that venue
 *   BEGAN to move, not before the venue was past halfway. A venue that hears first and climbs
 *   in steps (a cent, then the rest eight seconds on) is past halfway late, and set against
 *   that a book that moved at once, or came off its board, read as leading a venue that had
 *   moved before it. A venue began at the first reading from which its middle stood a cent or
 *   more the jump's way from where it was when the measure opened, up to its halfway time.
 *   (A cent it went that way for something else inside the look-back, and kept, counts as its
 *   beginning too: in hockey a penalty's cent before the goal. That can hide a true lead.)
 *   A venue that went the other way first has not begun: first means first toward the price
 *   the move ended at. "Ahead of every venue" is ahead of every venue's beginning.
 *   The other way it is like with like, at both ends: a venue is first of a book when it was
 *   past halfway before the book's first word AND began before the book began, each by more
 *   than the feed's reading of the book. A book that came off its board began when it came
 *   off. One that moved on its board began at the first of its prices that stood a cent or
 *   more the jump's way from the price it had as the first venue began (less the feed's
 *   reading of it), and stayed so to its word. From that price, not from the window's opening:
 *   a book prints every 3 to 30 seconds, and a drift of a cent before any venue moved, or the
 *   tail of its answer to the play before, is not its beginning of this move. (Setting the
 *   venue's halfway against the book's beginning, as was tried, withheld sound calls on a move
 *   made in two steps: the book's answer to the first step comes before the venue's halfway at
 *   the second.) A venue is read every second and its beginning sits close to its halfway;
 *   that is why the two ways are not asked alike. Both rules can only withhold a lead.
 *
 *   A BOOK THAT OWES THE MOVE BEFORE. When a jump's measure opens where the last one's ended
 *   (two moves back to back, the same way) and a book priced across the last one had not made
 *   it, the book's move in this window cannot be told from its late answer to the last: a book
 *   some twenty seconds behind the venues, in a game with a play every twenty seconds, would
 *   read as ahead of the next play. It is counted as making the move and is not timed.
 *
 *   A BOOK'S FIRST WORD. What is set against a venue's time is the first thing the book said of
 *   the move: the moment it came off its board when it came off for the move, and otherwise
 *   the moment its price was past halfway. The price it came back with says how long it was
 *   off, which is given apart: set against a venue it would read as the venue leading by the
 *   length of the spell. A book that was off its board already has no first word for the move.
 *
 *   OFF THE BOARD. A book takes a bet off its board when something is happening and puts it
 *   back at the new price. The moment it comes off says nothing of which way, but it is the
 *   earliest thing a book says, so each spell is kept: how long it lasted, how far the price
 *   came back from where it left, and what each venue an order can be placed on did in the ten
 *   seconds before it and the ten after, set against what that venue does in any ten seconds.
 *
 * WHAT A BOOK'S TIME MEANS. The time of a book's price is when the feed's stream brought it
 * here. That is late by the feed's own reading of the book (a second or so for Pinnacle in
 * play, five for the books the feed reads on a beat: `gapMs`) and by the road, and it is never
 * early. `gapMs` is measured in each game as the least spacing but one between two of the
 * feed's stamps: the feed cannot read a book less often than two of its stamps stand apart,
 * and the least but one is safe against one odd pair. (It was the tenth in a hundred of the
 * spacings. In hockey a book's price changes some sixty times a game, and that measured how
 * seldom the price changes: six to eight seconds for Pinnacle, whose closest stamps were under
 * a second apart, so that a venue two seconds ahead of it was too close to call.) The stamps
 * show how often the feed looks at a book, not how long it takes to see a change: that is not
 * known, and `gapMs` is never taken as less than a second (`REF_GAP_LEAST_MS`; Pinnacle's
 * stamps in basketball stand 0.2 s apart). So:
 *   - a book is said to have led a venue only when it was ahead by more than that venue's read
 *     gap, and a venue to have led a book only when ahead by more than the book's `gapMs`;
 *     the rest are too close to call;
 *   - a price that came from the read of the prices as they stand (not from the stream) says
 *     what the price was, never when it changed: it moves the book's price and times nothing;
 *   - where the stream was not being heard, or a hole was said, the book's price is not known
 *     until it is given again, and nothing is counted on it. One thing proves a price stood
 *     through a hole: the book's first price after it carrying the very stamp of its last
 *     price before it. For that book the hole is no hole.
 *
 * Units inside: hundredths of a cent. Figures in a view are cents and milliseconds.
 *
 * Read-only: this reads a file. Nothing here can place an order or a bet.
 */

import { PLAY_SEEN_EVERY_MS, type PlayGame, type PlayRefPrice } from "./playRecord";
import { lastAt, median, playMid, playScoreFacts, playStood, type PlayBooks, type PlayJump, type PlayParts, type PlayRules } from "./playReplay";
import { SIDES, type Side, type Venue } from "./types";

export type NoVig = "proportional" | "additive" | "power";
export const NO_VIG_WAYS: readonly NoVig[] = ["proportional", "additive", "power"];

/** the books taken as sharp, the sharpest first: the first of them a game holds prices of is "the sharp book" */
export const REF_SHARP: readonly string[] = ["pinnacle", "circa_sports", "bookmaker"];
/** the feed pings every 5 seconds: not heard from for this long, a book's price is no longer known */
export const REF_QUIET_MS = 20_000;
/** the feed's reading of a book, where a game holds too few stamps to measure it */
export const REF_GAP_UNKNOWN_MS = 10_000;
/** the feed is taken to be at least this far behind a book however close its stamps: they show how often it looks, not how long it takes to see */
export const REF_GAP_LEAST_MS = 1000;
/** stamps this close together are one reading of the book */
const SAME_READ_MS = 200;
/** stamps a game must hold before the feed's reading of a book is measured from them */
const GAP_MIN_STAMPS = 20;
/** a book off its board when a jump's window ends is waited this long for its next price */
export const REF_BACK_WAIT_MS = 120_000;
/** a book that comes off its board within this long after a jump's window ends is waited for as well: a slow book's spell for the move */
export const REF_OFF_LATE_MS = 15_000;
/** a spell off the board is a jump's own when it began no more than this before the first venue moved */
export const REF_OFF_OWN_MS = 15_000;
/** what a venue did around a book going off the board is looked at this long before and after */
export const REF_OFF_WINDOW_MS = 10_000;
/** a venue has "moved" in that window when its middle is this far from where it was, hundredths of a cent */
export const REF_OFF_MOVE = 100;

export interface RefRules {
  /** how a book's margin is taken out */
  how: NoVig;
  /** the books taken as sharp, the sharpest first */
  sharp: readonly string[];
  /** the venues an order can be placed on: what a book is set against */
  tradable: readonly Venue[];
}
export const REF_RULES: RefRules = { how: "power", sharp: REF_SHARP, tradable: ["kalshi", "polymarket_us"] };

/**
 * The away club's chance with the book's margin out, hundredths of a cent, from what $1 paid on
 * each club costs at the book (its margin in both). Null when either price is not a price.
 */
export function noVig(away: number, home: number, how: NoVig = "power"): number | null {
  if (!(away > 0) || !(home > 0) || away >= 10_000 || home >= 10_000) return null;
  if (how === "proportional") return (away / (away + home)) * 10_000;
  if (how === "additive") return Math.min(9_999, Math.max(1, away - (away + home - 10_000) / 2));
  const a = away / 10_000;
  const b = home / 10_000;
  // a^k + b^k falls as k rises: the one k at which it is 1, by halving
  let lo = 0.01;
  let hi = 200;
  for (let i = 0; i < 60; i += 1) {
    const k = (lo + hi) / 2;
    if (Math.pow(a, k) + Math.pow(b, k) > 1) lo = k;
    else hi = k;
  }
  return Math.pow(a, (lo + hi) / 2) * 10_000;
}

/** One book's prices of a game in time order, as columns: a row for each moment something changed. */
export interface BookLine {
  book: string;
  ms: number[];
  /** each club's price with the margin in it; 0 while off the board, -1 while not known */
  away: number[];
  home: number[];
  /** the away club's chance with the margin out; NaN while either price is not there */
  fair: number[];
  /** the row's moment is when the stream brought the change (false: a read of the prices as they stand found it) */
  heard: boolean[];
  /** how finely the feed reads this book, ms, and whether that was measured in this game */
  gapMs: number;
  gapKnown: boolean;
  /** prices kept: brought by the stream, and found by the read of the prices as they stand */
  stream: number;
  read: number;
}

/** A game's books set out for their questions. */
export interface PlayBookLines {
  /** the books the record holds prices of, by name */
  books: string[];
  lines: Map<string, BookLine>;
  /** the first of the sharp books that is here; null with none */
  sharp: string | null;
  /** a club's chance at a book at `t`, margin out; null when the book had no price of both clubs then */
  fairAt(book: string, side: Side, t: number): number | null;
}

/** Set a game's sportsbook prices out (PlayBookLines). `endMs` is where the record ends. */
export function bookLines(game: PlayGame, rules: Pick<RefRules, "how" | "sharp"> = REF_RULES): PlayBookLines {
  const ref = game.ref;
  // where the stream was being heard: outside it a price is not known until it is given again
  const quiet: number[] = [];
  const seen = [...ref.seen].sort((a, b) => a.ms - b.ms);
  let heardTo = -Infinity;
  for (const s of seen) {
    const from = s.ms - heardTo > PLAY_SEEN_EVERY_MS + REF_QUIET_MS ? s.ms - PLAY_SEEN_EVERY_MS : heardTo;
    if (s.maxGapMs > REF_QUIET_MS) {
      // a silence inside the line: not known from where the last line ended
      if (Number.isFinite(heardTo)) quiet.push(heardTo);
      heardTo = s.ms;
      continue;
    }
    if (Number.isFinite(heardTo) && from > heardTo) quiet.push(heardTo + REF_QUIET_MS);
    heardTo = s.ms;
  }
  if (Number.isFinite(heardTo)) quiet.push(heardTo + PLAY_SEEN_EVERY_MS + REF_QUIET_MS);
  const holes = [...ref.holes.map((h) => h.ms), ...quiet];

  const lines = new Map<string, BookLine>();
  for (const book of Object.keys(ref.prices).sort()) {
    const per = ref.prices[book];
    type Row = { ms: number; side: Side | null; price: number; read: boolean; n: number };
    const rows: Row[] = [];
    let n = 0;
    for (const side of SIDES) for (const p of per[side] ?? []) rows.push({ ms: p.ms, side, price: p.price, read: p.read === true, n: (n += 1) });
    if (!rows.length) continue;
    const first = rows.reduce((m, r) => Math.min(m, r.ms), Infinity);
    // a hole this book's price stood through: its first price after the hole carries the very stamp of its last
    // price before it, on both clubs. The book had not changed its price, so for this book the hole is no hole
    const stood = (hole: number): boolean =>
      SIDES.every((side) => {
        let before: PlayRefPrice | null = null;
        let after: PlayRefPrice | null = null;
        for (const p of per[side] ?? []) {
          if (p.ms < hole) {
            if (!before || p.ms >= before.ms) before = p;
          } else if (!after || p.ms < after.ms) after = p;
        }
        return before !== null && after !== null && before.bookMs > 0 && after.bookMs === before.bookMs && after.price === before.price;
      });
    for (const ms of holes) if (ms >= first && !stood(ms)) rows.push({ ms, side: null, price: -1, read: false, n: -1 });
    // a hole at the same moment as a price comes first: the price after it is the price given again
    rows.sort((a, b) => a.ms - b.ms || a.n - b.n);
    const line: BookLine = { book, ms: [], away: [], home: [], fair: [], heard: [], gapMs: REF_GAP_UNKNOWN_MS, gapKnown: false, stream: 0, read: 0 };
    let away = -1;
    let home = -1;
    for (let i = 0; i < rows.length; ) {
      const ms = rows[i].ms;
      let heard = true;
      for (; i < rows.length && rows[i].ms === ms; i += 1) {
        const r = rows[i];
        if (r.side === null) {
          away = -1;
          home = -1;
          continue;
        }
        if (r.side === "away") away = r.price;
        else home = r.price;
        if (r.read) {
          heard = false;
          line.read += 1;
        } else line.stream += 1;
      }
      const last = line.ms.length - 1;
      if (last >= 0 && line.away[last] === away && line.home[last] === home) continue;
      line.ms.push(ms);
      line.away.push(away);
      line.home.push(home);
      line.fair.push(noVig(away, home, rules.how) ?? NaN);
      line.heard.push(heard);
    }
    // how finely the feed reads this book: the least spacing but one between two of its stamps
    const stamps = [...new Set(SIDES.flatMap((s) => (per[s] ?? []).filter((p) => !p.read && p.bookMs > 0).map((p) => p.bookMs)))].sort((a, b) => a - b);
    const apart: number[] = [];
    for (let i = 1; i < stamps.length; i += 1) if (stamps[i] - stamps[i - 1] >= SAME_READ_MS) apart.push(stamps[i] - stamps[i - 1]);
    if (apart.length >= GAP_MIN_STAMPS) {
      line.gapMs = Math.max(REF_GAP_LEAST_MS, Math.round(apart.sort((a, b) => a - b)[1] / 100) * 100);
      line.gapKnown = true;
    }
    lines.set(book, line);
  }
  const books = [...lines.keys()];
  const sharp = rules.sharp.find((b) => lines.has(b)) ?? null;
  const fairAt = (book: string, side: Side, t: number): number | null => {
    const line = lines.get(book);
    if (!line) return null;
    const i = lastAt(line.ms, t);
    if (i < 0 || Number.isNaN(line.fair[i])) return null;
    return side === "away" ? line.fair[i] : 10_000 - line.fair[i];
  };
  return { books, lines, sharp, fairAt };
}

/** One book in one jump. */
export interface RefJumpBook {
  book: string;
  /** when its price, margin out, was past halfway of its own move; null when it made the move but came back onto the board with it by a read, so no time is known, or never came back (the move closed the market) */
  ms: number | null;
  /** when it took the bet off its board, for the spell it came back from with the move; null when it made the move with no such spell, or the spell's start was found by a read */
  offMs: number | null;
  gapMs: number;
  /** it came back from a spell off its board with the move: its first word is `offMs`, and `ms` is when it was back */
  spell?: true;
  /** that spell began more than REF_OFF_OWN_MS before the first venue moved: it was off its board already, for something else */
  already?: true;
  /**
   * when its price began to move, where that was before `ms`: the first of its prices from which it stood a cent or
   * more the jump's way from the price it had as the first venue began (less its gap). Null when that price came by a
   * read, so no time is known
   */
  begMs?: number | null;
  /** the jump was back to back with one the same way that the book had not made: its move may be its answer to that one */
  owed?: true;
}

/**
 * The first thing a book said of a jump it made, as a time: when it came off its board, when it
 * came off for the move; when its price was past halfway, when it made the move on its board.
 * Null when no time is known, or it was off its board already and said nothing of this move, or
 * it owed the move before and what it said cannot be told from its answer to that.
 */
export function refWordMs(m: RefJumpBook): number | null {
  if (m.already || m.owed) return null;
  return m.spell ? m.offMs : m.ms;
}

/**
 * When a book began to make a jump it made: when it came off its board for it, or the first of
 * its prices that stood a cent its way. Null when no time is known.
 */
export function refBeganMs(m: RefJumpBook): number | null {
  if (m.already || m.owed) return null;
  if (m.spell) return m.offMs;
  return m.begMs === undefined ? m.ms : m.begMs;
}

/** A spell a book had a game off its board. */
export interface RefOff {
  book: string;
  ms: number;
  /** how long it was off; null when it had not come back by the end of the record or of what is known */
  lifeMs: number | null;
  /** the game was under way */
  inPlay: boolean;
  /** how far from where it left the price came back, margin out, hundredths of a cent; null when not known */
  moved: number | null;
  /** each venue an order can be placed on: how far its middle moved in the window before the spell began, and in the window after (signed, away's price); null when not being read */
  venues: Array<{ venue: Venue; before: number | null; after: number | null }>;
}

/** What one game's books say beside its venues. */
export interface PlayRefParts {
  how: NoVig;
  sharp: string | null;
  holes: number;
  books: Array<{
    book: string;
    stream: number;
    read: number;
    gapMs: number;
    gapKnown: boolean;
    /** the share of the record's span the book had a price of both clubs on its board, and was being heard */
    onBoardShare: number;
    /** its margin, the two prices together less $1: the middle one, hundredths of a cent; null with no price of both */
    margin: number | null;
    /** the widest the three ways of taking the margin out stood apart, hundredths of a cent */
    waysApart: number | null;
    /** its price of the away club, margin out, less the venues' middle, where both were there: the middle one, and the middle one's size whichever way */
    vsVenues: { n: number; median: number | null; medianAbs: number | null };
  }>;
  /**
   * for each jump of the game, in the order of `PlayParts.jumps`: the books that were priced across its window and made
   * the move, and when each venue of the jump's order began to move (in that order; a card made before this has none,
   * and a venue's halfway time is then used)
   */
  jumps: Array<{ seen: string[]; made: RefJumpBook[]; began?: number[] }>;
  offs: RefOff[];
  /** what a venue does in any window that long, in play: how many windows, and how many moved */
  usual: Array<{ venue: Venue; windows: number; moved: number }>;
  notes: string[];
}

/** The last row at or before `i` with a price of both clubs, going back over rows off the board; -1 when a row not known comes first. */
function lastPriced(line: BookLine, i: number): number {
  for (let j = i; j >= 0; j -= 1) {
    if (!Number.isNaN(line.fair[j])) return j;
    if (line.away[j] < 0 || line.home[j] < 0) return -1;
  }
  return -1;
}

/**
 * One game's books beside its venues. Null when the record holds no sportsbook price of it.
 * `parts` is the game's replay: its jumps are the moves the books are timed in.
 */
export function refOf(game: PlayGame, b: PlayBooks, parts: Pick<PlayParts, "jumps">, play: Pick<PlayRules, "jumpCents" | "jumpWithinMs" | "settleMs">, rules: RefRules = REF_RULES, set: PlayBookLines = bookLines(game, rules)): PlayRefParts | null {
  if (!set.books.length) return null;
  const { fromMs, toMs } = b;
  const span = Number.isFinite(fromMs) && toMs > fromMs ? toMs - fromMs : 0;
  const J = play.jumpCents * 100;
  const { begunMs } = playScoreFacts(game);
  const startMs = begunMs ?? (game.head?.startMs || null);
  const tradable = rules.tradable.filter((v) => b.tracks.has(v));
  const midAt = (v: Venue, t: number): number | null => playMid(b.quoteAt(v, "away", t));

  const books: PlayRefParts["books"] = [];
  const offs: RefOff[] = [];
  for (const book of set.books) {
    const line = set.lines.get(book) as BookLine;
    let on = 0;
    const margins: number[] = [];
    let waysApart: number | null = null;
    const diffs: number[] = [];
    for (let i = 0; i < line.ms.length; i += 1) {
      const from = Math.max(line.ms[i], fromMs);
      const to = Math.min(i + 1 < line.ms.length ? line.ms[i + 1] : toMs, toMs);
      const priced = !Number.isNaN(line.fair[i]);
      if (priced) {
        if (to > from) on += to - from;
        margins.push(line.away[i] + line.home[i] - 10_000);
        const ways = NO_VIG_WAYS.map((how) => noVig(line.away[i], line.home[i], how) as number);
        waysApart = Math.max(waysApart ?? 0, Math.max(...ways) - Math.min(...ways));
        const mid = line.ms[i] >= fromMs && line.ms[i] <= toMs ? b.middleAt("away", line.ms[i], 2) : null;
        if (mid !== null) diffs.push(line.fair[i] - mid);
      }
      // a spell off the board: from the first row with either club off it to the next with both on
      const off = line.away[i] === 0 || line.home[i] === 0;
      const wasOff = i > 0 && (line.away[i - 1] === 0 || line.home[i - 1] === 0);
      if (off && !wasOff && line.heard[i]) {
        let j = i + 1;
        while (j < line.ms.length && (line.away[j] === 0 || line.home[j] === 0)) j += 1;
        const back = j < line.ms.length && !Number.isNaN(line.fair[j]) ? j : -1;
        const left = i > 0 ? lastPriced(line, i - 1) : -1;
        const t = line.ms[i];
        offs.push({
          book,
          ms: t,
          lifeMs: back >= 0 ? line.ms[j] - t : null,
          inPlay: startMs !== null && t >= startMs,
          moved: back >= 0 && left >= 0 ? line.fair[back] - line.fair[left] : null,
          venues: tradable.map((venue) => {
            const at = midAt(venue, t);
            const was = t - REF_OFF_WINDOW_MS < fromMs ? null : midAt(venue, t - REF_OFF_WINDOW_MS);
            const then = t + REF_OFF_WINDOW_MS > toMs ? null : midAt(venue, t + REF_OFF_WINDOW_MS);
            return { venue, before: at === null || was === null ? null : at - was, after: at === null || then === null ? null : then - at };
          }),
        });
      }
    }
    books.push({
      book,
      stream: line.stream,
      read: line.read,
      gapMs: line.gapMs,
      gapKnown: line.gapKnown,
      onBoardShare: span > 0 ? Math.round((on / span) * 1000) / 1000 : 0,
      margin: median(margins),
      waysApart,
      vsVenues: { n: diffs.length, median: median(diffs), medianAbs: median(diffs.map(Math.abs)) },
    });
  }

  // ---- each jump: the books priced across its window, and when each was past halfway of its own move ----
  // each venue's middle as a jump reads it: of its standing quote, a quote pulled wide not being a move
  const stood = new Map<Venue, Array<number | null>>();
  for (const v of b.venues) {
    const tr = b.tracks.get(v)?.away;
    if (tr) stood.set(v, playStood(tr, (t) => b.isLive(v, t)));
  }
  // the jump before: which way it went, and the books priced across it that had not made it
  let last: { dir: number; owing: Set<string> } | null = null;
  const jumps: PlayRefParts["jumps"] = parts.jumps.map((j: PlayJump) => {
    const dir = j.toCents > j.fromCents ? 1 : -1;
    const owing = j.follows && last && last.dir === dir ? last.owing : null;
    // a book's move is measured from the moment the venues' is: an earlier price of its own is another move
    const from = j.sinceMs ?? j.ms - play.jumpWithinMs;
    const to = Math.min(toMs, (j.untilMs ?? j.order[j.order.length - 1].ms) + play.settleMs);
    const size = Math.abs(j.toCents - j.fromCents) * 100;
    // when each venue began: the first reading from which its middle stood a cent or more the jump's way from where
    // it was when the measure opened, up to its halfway time
    const began = j.order.map((o) => {
      const tr = b.tracks.get(o.venue)?.away;
      const st = stood.get(o.venue);
      const at0 = tr ? lastAt(tr.ms, from) : -1;
      const m0 = st && at0 >= 0 && b.isLive(o.venue, from) ? st[at0] : null;
      if (!tr || !st || m0 === null) return o.ms;
      let at: number | null = null;
      for (let i = at0 + 1; i < tr.ms.length && tr.ms[i] <= o.ms; i += 1) {
        const m = st[i];
        if (m === null) continue;
        if ((m - m0) * dir >= REF_OFF_MOVE) at ??= tr.ms[i];
        else at = null;
      }
      return at ?? o.ms;
    });
    const seen: string[] = [];
    const made: RefJumpBook[] = [];
    for (const book of set.books) {
      const line = set.lines.get(book) as BookLine;
      const i0 = lastPriced(line, lastAt(line.ms, from));
      let i1 = lastAt(line.ms, to);
      const offAt = (i: number): boolean => Number.isNaN(line.fair[i]) && line.away[i] >= 0 && line.home[i] >= 0;
      // off its board as the window ends, or coming off it just after (a slow book): its new price is the next one it
      // gives, if that comes in time
      let o = i1 >= 0 && offAt(i1) ? i1 : -1;
      for (let k = i1 + 1; i1 >= 0 && o < 0 && k < line.ms.length && line.ms[k] <= to + REF_OFF_LATE_MS; k += 1) if (offAt(k)) o = k;
      // at a move that closed the market the feed may have stopped saying before the window ended: a book off its
      // board when it stopped is off its board still, as far as is known
      if (j.closed && o < 0) {
        let k = i1;
        while (k >= 0 && Number.isNaN(line.fair[k]) && !offAt(k)) k -= 1;
        if (k >= 0 && k < i1 && offAt(k)) o = k;
      }
      if (o >= 0) {
        let k = o + 1;
        while (k < line.ms.length && offAt(k)) k += 1;
        i1 = k < line.ms.length && !Number.isNaN(line.fair[k]) && line.ms[k] <= Math.min(toMs, to + REF_BACK_WAIT_MS) ? k : -1;
      } else i1 = lastPriced(line, i1);
      // The move that closed the market: a book that took the game off its board for it and never put it back made
      // the move, and its first word is the moment it came off. There is no price to come back with
      if (j.closed && o >= 0 && i1 < 0) {
        // the spell it did not come back from: on its board at the reading before, and no price from it again for
        // as long as a book is waited for. What the feed did not say in that time (a hole) is not a return
        let s = o;
        while (s > 0 && offAt(s - 1)) s -= 1;
        let back = false;
        for (let k = o + 1; k < line.ms.length && line.ms[k] <= Math.min(toMs, to + REF_BACK_WAIT_MS); k += 1) if (!Number.isNaN(line.fair[k])) back = true;
        if (back || s === 0 || Number.isNaN(line.fair[s - 1])) continue;
        const offMs = line.heard[s] ? line.ms[s] : null;
        seen.push(book);
        made.push({
          book,
          ms: null,
          offMs,
          gapMs: line.gapMs,
          spell: true as const,
          ...(offMs !== null && j.ms - offMs > REF_OFF_OWN_MS ? { already: true as const } : {}),
          ...(owing?.has(book) ? { owed: true as const } : {}),
        });
        continue;
      }
      // priced as the window opened and again by its end (or once back on its board), with nothing not known between
      if (i0 < 0 || i1 < 0) continue;
      let known = true;
      for (let i = i0; i <= i1; i += 1) if (line.away[i] < 0 || line.home[i] < 0) known = false;
      if (!known) continue;
      seen.push(book);
      const f0 = line.fair[i0];
      const f1 = line.fair[i1];
      // it made the move when it went at least half as far as the venues did
      if ((f1 - f0) * dir < Math.max(J, size) / 2) continue;
      const half = (f0 + f1) / 2;
      let offMs: number | null = null;
      let off = false;
      let spell = false;
      // its time is where it went past halfway and stayed to the window's end: a price that went past and came back
      // short (a basket answered by a basket) was not its move, and nor was a spell it came back from short
      let word: RefJumpBook | null = null;
      // where its price began: the first from which it stood a cent or more its way from the price it had as the
      // first venue began (less the feed's reading of it: its stamp can be that late)
      const b0 = Math.max(i0, lastPriced(line, lastAt(line.ms, Math.min(...began) - line.gapMs)));
      let beg = -1;
      for (let i = i0 + 1; i <= i1; i += 1) {
        if (Number.isNaN(line.fair[i])) {
          // the start of a spell off the board; one found by a read has no time
          if (!off && word === null) {
            offMs = line.heard[i] ? line.ms[i] : null;
            spell = true;
          }
          off = true;
          continue;
        }
        off = false;
        if (i <= b0 || (line.fair[i] - line.fair[b0]) * dir < REF_OFF_MOVE) beg = -1;
        else if (beg < 0) beg = i;
        if ((line.fair[i] - half) * dir >= 0) {
          word ??= {
            book,
            ms: line.heard[i] ? line.ms[i] : null,
            offMs,
            gapMs: line.gapMs,
            ...(spell ? { spell: true as const } : {}),
            ...(offMs !== null && j.ms - offMs > REF_OFF_OWN_MS ? { already: true as const } : {}),
            ...(!spell && beg >= 0 && beg < i ? { begMs: line.heard[beg] ? line.ms[beg] : null } : {}),
            ...(owing?.has(book) ? { owed: true as const } : {}),
          };
          continue;
        }
        word = null;
        offMs = null;
        spell = false;
      }
      if (word) made.push(word);
    }
    last = { dir, owing: new Set(seen.filter((x) => !made.some((m) => m.book === x))) };
    return { seen, made, began };
  });

  // ---- what a venue does in any window that long, in play: the measure a spell off the board is set against ----
  const usual: PlayRefParts["usual"] = tradable.map((venue) => {
    let windows = 0;
    let moved = 0;
    const begin = Math.max(fromMs, startMs ?? fromMs);
    for (let t = begin; t + REF_OFF_WINDOW_MS <= toMs; t += REF_OFF_WINDOW_MS) {
      const a = midAt(venue, t);
      const z = midAt(venue, t + REF_OFF_WINDOW_MS);
      if (a === null || z === null) continue;
      windows += 1;
      if (Math.abs(z - a) >= REF_OFF_MOVE) moved += 1;
    }
    return { venue, windows, moved };
  });

  const notes: string[] = [];
  if (!set.sharp) notes.push(`None of the sharp books (${rules.sharp.join(", ")}) is in this game's record: only ${set.books.join(", ")}.`);
  return { how: rules.how, sharp: set.sharp, holes: game.ref.holes.length, books, jumps, offs, usual, notes };
}

// ---------------------------------------------------------------------------
// the summary
// ---------------------------------------------------------------------------

export interface RefBookSum {
  book: string;
  games: number;
  /** prices kept, and how many of them the stream brought */
  prices: number;
  stream: number;
  /** how finely the feed read it, ms: the middle one of the games it was measured in; null when measured in none */
  gapMs: number | null;
  onBoardShare: number | null;
  marginCents: number | null;
  waysApartCents: number | null;
  /** its price, margin out, less the venues' middle: the middle game's figure, and its size whichever way */
  vsVenuesCents: number | null;
  vsVenuesAbsCents: number | null;
  jumps: {
    /** jumps it was priced across, those it made, and those it made with the time of its first word known */
    seen: number;
    made: number;
    timed: number;
    /** its first word before any venue began to move, and before that by more than that venue's read gap */
    first: number;
    firstClear: number;
    /** its first word less the first venue's time, ms, the middle one: below zero is ahead */
    behindFirstMs: number | null;
    /** it took the bet off its board before any venue began to move, and by how long, the middle one */
    offFirst: number;
    offAheadMs: number | null;
    /** jumps it came off its board for with a time known, and that time less the first venue's, the middle one: below zero is ahead */
    offTimed: number;
    offBehindFirstMs: number | null;
    /** how long it then stayed off its board before it gave the new price, the middle one */
    offForMs: number | null;
    /** jumps it was off its board already, for something else, when the first venue moved */
    offAlready: number;
    /** jumps back to back with one the same way that it had not made: its move may be its answer to that one, and is not timed */
    owed: number;
  };
  /** against each venue an order can be placed on, over the jumps both made */
  pairs: Array<{ venue: Venue; both: number; bookFirst: number; venueFirst: number; tooClose: number; venueBehindMs: number | null }>;
  off: {
    /** spells off the board in play, how long the middle one lasted, and how many came back a cent or more from where they left */
    count: number;
    lifeMs: number | null;
    cameBackMoved: number;
    cameBack: number;
    /** each venue: spells it was read across, those in which it had already moved in the window before, those in which it moved in the window after, and what share of any such window it moves in */
    venues: Array<{ venue: Venue; known: number; movedBefore: number; movedAfter: number; usualShare: number | null }>;
  };
}

export interface PlayRefSum {
  /** games with a sportsbook price in their record, of the games added up */
  games: number;
  of: number;
  how: NoVig;
  windowMs: number;
  books: RefBookSum[];
  notes: string[];
}

const round = (x: number | null, places = 2): number | null => (x === null ? null : Math.round(x * 10 ** places) / 10 ** places);
const cents = (units: number | null): number | null => (units === null ? null : Math.round(units) / 100);

/** What the sum reads of a game: its jumps (their times, and each venue's), and its books when its record held any. */
export interface RefGame {
  jumps: ReadonlyArray<Pick<PlayJump, "ms" | "order">>;
  ref?: PlayRefParts | null;
}

interface RefBookAcc {
  games: number;
  prices: number;
  stream: number;
  gaps: number[];
  onBoard: number[];
  margins: number[];
  waysApart: number | null;
  vs: number[];
  vsAbs: number[];
  j: { seen: number; made: number; timed: number; first: number; firstClear: number; offFirst: number; offTimed: number; offAlready: number; owed: number };
  behind: number[];
  offAhead: number[];
  offBehind: number[];
  offFor: number[];
  pair: Map<Venue, { both: number; bookFirst: number; venueFirst: number; tooClose: number; waits: number[] }>;
  offs: number;
  lives: number[];
  cameBack: number;
  cameBackMoved: number;
  venues: Map<Venue, { known: number; movedBefore: number; movedAfter: number }>;
}

/**
 * The games' books added up a game at a time: a game is handed in and let go, and what is
 * kept of it is a few counts and the numbers a middle is taken of. So a season of games can
 * be added up from the cards kept of them (playCard.ts) without being held.
 */
export class RefAdder {
  private of = 0;
  private games = 0;
  private how: NoVig | null = null;
  private readonly usual = new Map<Venue, { windows: number; moved: number }>();
  private readonly books = new Map<string, RefBookAcc>();

  constructor(private readonly rules: RefRules = REF_RULES) {}

  private book(name: string): RefBookAcc {
    let at = this.books.get(name);
    if (!at) {
      at = { games: 0, prices: 0, stream: 0, gaps: [], onBoard: [], margins: [], waysApart: null, vs: [], vsAbs: [], j: { seen: 0, made: 0, timed: 0, first: 0, firstClear: 0, offFirst: 0, offTimed: 0, offAlready: 0, owed: 0 }, behind: [], offAhead: [], offBehind: [], offFor: [], pair: new Map(), offs: 0, lives: [], cameBack: 0, cameBackMoved: 0, venues: new Map() };
      this.books.set(name, at);
    }
    return at;
  }

  add(p: RefGame): void {
    this.of += 1;
    const ref = p.ref;
    if (!ref) return;
    this.games += 1;
    this.how ??= ref.how;
    for (const u of ref.usual) {
      const at = this.usual.get(u.venue) ?? { windows: 0, moved: 0 };
      at.windows += u.windows;
      at.moved += u.moved;
      this.usual.set(u.venue, at);
    }
    for (const r of ref.books) {
      const at = this.book(r.book);
      at.games += 1;
      at.prices += r.stream + r.read;
      at.stream += r.stream;
      if (r.gapKnown) at.gaps.push(r.gapMs);
      at.onBoard.push(r.onBoardShare);
      if (r.margin !== null) at.margins.push(r.margin);
      if (r.waysApart !== null) at.waysApart = Math.max(at.waysApart ?? 0, r.waysApart);
      if (r.vsVenues.median !== null) at.vs.push(r.vsVenues.median);
      if (r.vsVenues.medianAbs !== null) at.vsAbs.push(r.vsVenues.medianAbs);
    }
    ref.jumps.forEach((rj, i) => {
      const jump = p.jumps[i];
      if (!jump) return;
      for (const name of new Set(rj.seen)) {
        const at = this.book(name);
        const j = at.j;
        j.seen += 1;
        const m = rj.made.find((x) => x.book === name);
        if (!m) continue;
        j.made += 1;
        // the first of the venues to begin to move: a book is ahead of every venue when it is ahead of that
        const began = (k: number): number => rj.began?.[k] ?? jump.order[k].ms;
        let lead = 0;
        for (let k = 1; k < jump.order.length; k += 1) if (began(k) < began(lead)) lead = k;
        if (m.owed) j.owed += 1;
        else if (m.already) j.offAlready += 1;
        else if (m.offMs !== null) {
          j.offTimed += 1;
          at.offBehind.push(m.offMs - jump.ms);
          if (m.ms !== null) at.offFor.push(m.ms - m.offMs);
          if (m.offMs < began(lead)) {
            j.offFirst += 1;
            at.offAhead.push(began(lead) - m.offMs);
          }
        }
        const word = refWordMs(m);
        if (word === null) continue;
        j.timed += 1;
        at.behind.push(word - jump.ms);
        if (word < began(lead)) {
          j.first += 1;
          if (began(lead) - word > jump.order[lead].readGapMs) j.firstClear += 1;
        }
        jump.order.forEach((o, k) => {
          if (!this.rules.tradable.includes(o.venue)) return;
          const pair = at.pair.get(o.venue) ?? { both: 0, bookFirst: 0, venueFirst: 0, tooClose: 0, waits: [] };
          pair.both += 1;
          const wait = o.ms - word;
          pair.waits.push(wait);
          // the book's time is late by up to its gap and the venue's by up to its own: a lead is one longer than the gap
          // that could explain it.
          // The book is first only of a venue that had not begun to move; the venue is first when it was ahead at
          // both ends, its beginning of the book's and its halfway of the book's word
          const mine = refBeganMs(m);
          if (began(k) - word > o.readGapMs) pair.bookFirst += 1;
          else if (-wait > m.gapMs && mine !== null && mine - began(k) > m.gapMs) pair.venueFirst += 1;
          else pair.tooClose += 1;
          at.pair.set(o.venue, pair);
        });
      }
    });
    for (const o of ref.offs) {
      if (!o.inPlay) continue;
      const at = this.book(o.book);
      at.offs += 1;
      if (o.lifeMs !== null) at.lives.push(o.lifeMs);
      if (o.moved !== null) {
        at.cameBack += 1;
        if (Math.abs(o.moved) >= REF_OFF_MOVE) at.cameBackMoved += 1;
      }
      for (const venue of this.rules.tradable) {
        const x = o.venues.find((v) => v.venue === venue);
        if (!x || x.before === null || x.after === null) continue;
        const v = at.venues.get(venue) ?? { known: 0, movedBefore: 0, movedAfter: 0 };
        v.known += 1;
        if (Math.abs(x.before) >= REF_OFF_MOVE) v.movedBefore += 1;
        if (Math.abs(x.after) >= REF_OFF_MOVE) v.movedAfter += 1;
        at.venues.set(venue, v);
      }
    }
  }

  sum(): PlayRefSum {
    const rules = this.rules;
    // a book is named by a game that had it on its list; the sharp books first, then by name
    const names = [...this.books.keys()].filter((name) => (this.books.get(name) as RefBookAcc).games > 0);
    names.sort((a, b) => (rules.sharp.indexOf(a) < 0 ? 99 : rules.sharp.indexOf(a)) - (rules.sharp.indexOf(b) < 0 ? 99 : rules.sharp.indexOf(b)) || a.localeCompare(b));
    const books = names.map((book): RefBookSum => {
      const at = this.books.get(book) as RefBookAcc;
      return {
        book,
        games: at.games,
        prices: at.prices,
        stream: at.stream,
        gapMs: median(at.gaps),
        onBoardShare: round(median(at.onBoard), 3),
        marginCents: cents(median(at.margins)),
        waysApartCents: cents(at.waysApart),
        vsVenuesCents: cents(median(at.vs)),
        vsVenuesAbsCents: cents(median(at.vsAbs)),
        jumps: { ...at.j, behindFirstMs: round(median(at.behind), 0), offAheadMs: round(median(at.offAhead), 0), offBehindFirstMs: round(median(at.offBehind), 0), offForMs: round(median(at.offFor), 0) },
        pairs: [...at.pair.entries()].map(([venue, x]) => ({ venue, both: x.both, bookFirst: x.bookFirst, venueFirst: x.venueFirst, tooClose: x.tooClose, venueBehindMs: round(median(x.waits), 0) })),
        off: {
          count: at.offs,
          lifeMs: round(median(at.lives), 0),
          cameBack: at.cameBack,
          cameBackMoved: at.cameBackMoved,
          venues: rules.tradable
            .map((venue) => {
              const v = at.venues.get(venue) ?? { known: 0, movedBefore: 0, movedAfter: 0 };
              const u = this.usual.get(venue);
              return { venue, known: v.known, movedBefore: v.movedBefore, movedAfter: v.movedAfter, usualShare: u && u.windows ? round(u.moved / u.windows, 3) : null };
            })
            .filter((x) => x.known > 0),
        },
      };
    });
    const notes: string[] = [];
    if (!this.games) notes.push("No game in these holds a sportsbook price: the reference feed was off, or these games were recorded before it was on.");
    else notes.push("A book's time is when the feed's stream brought its price here: late by the feed's reading of the book, never early. A lead is called only when it is longer than the gap that could explain it. A book is timed by its first word of a move: coming off its board, or its price moving.");
    return { games: this.games, of: this.of, how: this.how ?? rules.how, windowMs: REF_OFF_WINDOW_MS, books, notes };
  }
}

/** Add the games' books up. `parts` are the games' replays, each with its `ref` when its record held one. */
export function summariseRef(parts: RefGame[], rules: RefRules = REF_RULES): PlayRefSum {
  const adder = new RefAdder(rules);
  for (const p of parts) adder.add(p);
  return adder.sum();
}

/** One game's books for a reader: each book's row, each jump with the books' times beside the venues', and the latest spells off the board. */
export function refView(p: Pick<PlayParts, "jumps"> & { ref?: PlayRefParts | null }, most = 25): Record<string, unknown> | null {
  const ref = p.ref;
  if (!ref) return null;
  const iso = (ms: number): string => new Date(ms).toISOString();
  return {
    marginTakenOutBy: ref.how,
    sharpBook: ref.sharp,
    holes: ref.holes,
    notes: ref.notes,
    books: ref.books.map((x) => ({
      book: x.book,
      pricesFromTheStream: x.stream,
      pricesReadAsTheyStood: x.read,
      feedReadsItEveryMs: x.gapKnown ? x.gapMs : null,
      onBoardShare: x.onBoardShare,
      marginCents: cents(x.margin),
      waysOfTakingItOutApartCents: cents(x.waysApart),
      lessTheVenuesMiddleCents: cents(x.vsVenues.median),
      apartFromTheVenuesMiddleCents: cents(x.vsVenues.medianAbs),
    })),
    jumps: ref.jumps
      .map((rj, i) => ({ rj, jump: p.jumps[i] }))
      .filter((x) => x.jump && x.rj.seen.length)
      .slice(-most)
      .map(({ rj, jump }) => ({
        at: iso(jump.ms),
        fromCents: jump.fromCents,
        toCents: jump.toCents,
        venues: jump.order.map((o, k) => ({ venue: o.venue, afterFirstVenueMs: o.ms - jump.ms, beganAfterFirstVenueMs: (rj.began?.[k] ?? o.ms) - jump.ms, readGapMs: o.readGapMs })),
        books: rj.made.map((m) => ({ book: m.book, firstWordAfterFirstVenueMs: refWordMs(m) === null ? null : (refWordMs(m) as number) - jump.ms, pricedAfterFirstVenueMs: m.ms === null ? null : m.ms - jump.ms, offTheBoardBeforeFirstVenueMs: m.offMs === null ? null : jump.ms - m.offMs, ...(m.already ? { offTheBoardAlready: true } : {}), ...(m.begMs != null && m.ms !== null && !m.spell ? { priceBeganAfterFirstVenueMs: m.begMs - jump.ms } : {}), ...(m.owed ? { owedTheMoveBefore: true } : {}), feedReadsItEveryMs: m.gapMs })),
        pricedButDidNotMove: rj.seen.filter((book) => !rj.made.some((m) => m.book === book)),
      })),
    offTheBoard: ref.offs.slice(-most).map((o) => ({
      at: iso(o.ms),
      book: o.book,
      inPlay: o.inPlay,
      lifeMs: o.lifeMs,
      cameBackMovedCents: cents(o.moved),
      venues: o.venues.map((v) => ({ venue: v.venue, movedBeforeCents: cents(v.before), movedAfterCents: cents(v.after) })),
    })),
  };
}
