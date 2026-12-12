/**
 * PLAY HISTORY: Kalshi's game-winner markets by the minute, two seasons of the NFL and one of
 * the other leagues, and what they say about three things the engine in play (play*.ts) has
 * had no history for.
 *
 * WHAT IS READ. Kalshi's public one-minute bars for the two markets of each settled game (one
 * market a club; kalshiTape.ts), no key, GET only. A bar is one minute of one market: the best
 * bid and the best offer when the minute ended, the highest the bid was and the lowest the
 * offer was inside it, and the highest and lowest price traded in it. These are the exchange's
 * own quotes, kept by it; nothing here is worked out from trades. The game's start and result
 * are the ones already in the two games files (kalshiSeed/games.jsonl, and
 * playHistorySeed/olderGames.jsonl for the games from before it begins; playHistoryGames.ts):
 * the start is the SCHEDULED one, from the public schedule, and the winner is the market
 * Kalshi paid $1 on.
 *
 * THE SEASONS. The NFL has two: the one that began in September 2025, with its playoffs as far
 * as Kalshi's game-winner markets traded them (to the divisional round), and the one that
 * began in September 2026. One season of the NFL is under three hundred games, and what it
 * says of favourites is that season's luck as much as the price: the two here lean opposite
 * ways, and together neither. The other leagues have the autumn of 2026 only. The tables take
 * a league's games together, the NFL's two seasons as one. A game keeps its own scheduled
 * start in the bars, so a reader can part the seasons: no NFL game is played from March to
 * August.
 *
 * THE BARS (playHistorySeed/bars.json.gz, written by scripts/sportsPlayHistoryBuild.ts). For
 * each game and each club, one row a minute from 60 minutes before the scheduled start to the
 * market's last bar. A minute is named by where it ENDS, counted from the scheduled start:
 * minute 0 ends at the start, so it is the last bar before the game; minute 30 ends half an
 * hour in. Prices are whole cents, which is what these markets trade in (not one bar read had
 * another price; one that did would be rounded). No bid is 0 and no offer is 100, as the
 * exchange writes them. The exchange gives no bar for some minutes: on this record 2 rows in
 * 100 (3 in 100 in the autumn of 2026, next to none in the NFL season before it), and nine
 * times in ten the bid and offer after such a gap are the ones before it, so a minute in which
 * nothing moved. Such a minute is a HOLE. It is filled with the bid and offer of the minute
 * before and no trade, and its place is kept in `holes`: every figure below reads a hole as
 * "nothing changed", and a reader who would rather not can leave them out.
 *
 * THE MID is half way between the bid and the offer at a minute's end. It is read only when the
 * offer is no more than HISTORY_SPREAD_MAX cents over the bid: wider than that, the middle of
 * the book is not a price anybody would trade at. In play, 98 minutes in 100 that have both a
 * bid and an offer are inside that limit.
 *
 * THE TABLES (playHistoryTables.json, small, made from the bars by `playHistoryTablesOf`). They
 * sit beside the code and not with the bars: the recorder reads them, so a change to them has
 * to redeploy it, and what is under a *Seed directory does not (render-play-recorder.yaml).
 * Each is given for every league and for all of them together ("ALL").
 *
 *   A. CALIBRATION: IS THE PRICE A FAIR CHANCE. At 60 minutes before the scheduled start, at
 *   the scheduled start, and at a few fixed minutes after it (CALIBRATION_MINUTES), the HOME
 *   club's mid is set against whether the home club won. A game's two clubs are mirror images
 *   (one at 60 is the other at 40), so a game is counted once, by its home club: counting both
 *   would double the games and make every standard error look better than it is. The mid is
 *   read only with a real bid and a real offer, so a game already decided (99 bid, nothing
 *   offered) or already over is not in the later minutes: those hold the games still open.
 *   In buckets of 10 cents of the mid:
 *     games      how many
 *     meanPrice  their mean mid, cents
 *     won        the share of them the home club won
 *     se         the standard error that share would have if each price were the true chance:
 *                the root of the sum of p(1 - p), over the games. It is the yardstick for "is
 *                this off by more than luck", and unlike the share's own it is not 0 when a
 *                small bucket happened to go all one way
 *     z          (won less the mean price) in those standard errors. Past 2 either way is
 *                worth a look; with ten buckets one of them near 2 is to be expected
 *   And for the moment as a whole:
 *     brier        the mean squared miss of the mid, as a chance, against the result (0 is
 *                  perfect, 0.25 is what saying 50 every time scores)
 *     shrink       the one factor k that would have scored best had every price been pulled
 *                  toward 50 by it, price' = 50 + k x (price - 50): the slope of result on
 *                  price through the middle. 1 is fair. Under 1, favourites were priced too
 *                  high; over 1, too low
 *     shrinkSe     its standard error if the prices were fair
 *     brierShrunk  the score that best factor would have had. It is fitted to the same games,
 *                  so it is never worse than `brier`; the gap is the most that knowing the
 *                  factor beforehand could have been worth
 *
 *   B. REACH: HOW OFTEN A LEVEL IS REACHED. A position is bought at the offer and an order to
 *   sell rests at a higher level. There are two kinds of entry:
 *     pre   at minute 0, the last bar before the scheduled start;
 *     play  every 10 minutes after the scheduled start (10, 20, 30 ...) while the market is
 *           still open and the offer is from 5 to 95, which is to say the game is not decided.
 *   Either way the price paid is the offer at the minute's end, and the entry is only taken
 *   when there is a mid (a bid within the limit of the offer): an offer alone in an empty book
 *   is not a price. The level is set from the price paid, p, by six rules (`reachLevel`):
 *     keep75, keep50, keep25   the level at which selling enough to get the WHOLE STAKE back
 *                              leaves that share of the win still riding: p / (1 - s x (1 - p))
 *                              with prices as parts of $1, up to the next whole cent. keep50 is
 *                              2p / (1 + p), the two-for-one. The more of the win is kept the
 *                              further off the level: from 50 cents, keep25 is 58, keep50 is
 *                              67 and keep75 is 80
 *     plus5, plus10, plus20    p and that many cents
 *   A level over 99 cannot be rested and is not counted. In the minutes AFTER the entry, to the
 *   market's last bar, the level is
 *     REACHED THROUGH  when the bid's high was at or over it, or a trade printed over it. An
 *                      order resting there was filled for certain;
 *     TOUCHED          when it was not reached through, but a trade printed at exactly the
 *                      level, or for a whole minute the lowest offer in the book was at the
 *                      level or over it. An order resting there was at the front of the offers;
 *                      whether it was filled depends on the queue and on a buyer turning up;
 *     neither          otherwise.
 *   By league, entry, bucket of 10 cents of the price paid, and rule:
 *     games      games with an entry in the bucket. A GAME COUNTS ONCE, BY ITS FIRST ENTRY
 *                THERE: the first minute sampled at which a club of it was offered in the
 *                bucket. With both clubs in the bucket at that minute (a game near 50) each
 *                is half the game. So every share below is a share of games, and its
 *                standard error is that of so many games. The later entries of the game in
 *                the same bucket are not used: they are the same game again, and weighting
 *                them (each one over their number) reads wrong, because how many there are
 *                is known only afterwards: a club that stays in the 40s for an hour did not
 *                run away, and on this record that weighting put `through` some nine points
 *                under what the entries themselves show
 *     entries    the entries behind them: the games, and one more for each game with both
 *                clubs in
 *     price, level   the mean price paid and the mean level, cents
 *     through    the share reached through
 *     touched    the share touched and no more
 *     fair       the mean of p / level: what a fair price that moved WITHOUT JUMPS would give
 *                for `through` (such a price gets from p to L before it gets to 0 with chance
 *                p / L). Three things put `through` under it. The spread: p is the offer, which
 *                is over the mid, and the level is reached on the bid, which is under it;
 *                bought at 7 with the level at 10 and a cent between bid and offer, the mid
 *                has to get from 6.5 to 10.5, which is 62 in 100 where 7 / 10 is 70. It tells
 *                most where the price is low. Jumps: a fair price that jumps lands past the
 *                level when it gets there, and so gets there less often. And a price that was
 *                too high. `through` over `fair` is a price that was too low
 *     minutes    the middle number of minutes from the entry to the reaching
 *     thenLost   of those reached through, the share whose club went on to LOSE: the stake
 *                was back in hand and would have been lost
 *     restWon    of those not reached through, the share whose club won. It is 0 or next to
 *                it, as it must be: a club that wins is bid at 99 before its market closes,
 *                and so passes every level on the way. Not reached is, all but always, lost
 *   `reachOf` answers one question from these; `reachOfBars` asks the bars themselves for an
 *   exact price and level.
 *
 *   The tables' file writes a bucket of A and of B as a row of numbers, in the order its
 *   `calibrationColumns` and `reachColumns` name, which keeps it to some tens of KB;
 *   `loadPlayHistoryTables` gives them back by name.
 *
 *   C. MOVES: HOW PRICES MOVE IN PLAY. The home club's mid, minute to minute, from the
 *   scheduled start, counted while the mid before the change was from 5 to 95:
 *     abs        the 50th, 90th and 99th percentile of the size of a one-minute change, cents
 *     five, ten  how many changes of 5 cents or more, and of 10 or more, a game has: the
 *                middle game and the 90th percentile
 *     after1, after5   after a change of 5 cents or more, the mean further change IN THE SAME
 *                DIRECTION over the next minute and the next five, cents, with its standard
 *                error and how many. Over zero, prices keep going; under zero, they come back,
 *                which is when selling into a jump is paid. Past the market's last mid the
 *                price is what the club paid (100 or 0). The standard error takes a game's
 *                moves as one draw, since they are not independent of each other
 *
 * WHAT IT DOES NOT KNOW.
 *   When a game really began. Minutes are from the scheduled start; the first few "in play"
 *   are before the tip or the kick, and a game that started late is read as if it had not.
 *   The score, the clock and the period. A minute is a minute after the scheduled start, not
 *   a point in the game.
 *   The size behind a quote and the queue at a level: that is why "touched" is kept apart.
 *   Anything inside a minute but its high, its low and its end. A level reached and a result
 *   are set a minute apart at the finest.
 *   Fees. Every price here is before Kalshi's fee.
 *   One exchange, and not much of it: some weeks of three leagues and two seasons of a fourth.
 *   A bucket with few games says little, and `reachOf` says nothing under REACH_MIN_GAMES.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { KalshiLeague } from "./kalshiTape";
import { PAYOUT, priceOfDollars } from "./lockMath";
import { SIDES, type Side } from "./types";

export const PLAY_HISTORY_VERSION = 1;
export const PLAY_HISTORY_DIR = fileURLToPath(new URL("./playHistorySeed", import.meta.url));
export const PLAY_HISTORY_BARS_PATH = join(PLAY_HISTORY_DIR, "bars.json.gz");
export const PLAY_HISTORY_TABLES_PATH = fileURLToPath(new URL("./playHistoryTables.json", import.meta.url));

/** minutes before the scheduled start the bars begin */
export const HISTORY_LEAD_MIN = 60;
/** a market still trading this long after its scheduled start was not played when the schedule says: the game is left out */
export const HISTORY_RUN_MAX_MIN = 12 * 60;
/** the most the offer may be over the bid, cents, for the mid to be read */
export const HISTORY_SPREAD_MAX = 4;
/** the width of a bucket of price, cents */
export const HISTORY_BUCKET = 10;
/** a game is not decided while the price is from this to this, cents */
export const HISTORY_LIVE_LOW = 5;
export const HISTORY_LIVE_HIGH = 95;
/** an entry in play is taken every this many minutes after the scheduled start */
export const PLAY_ENTRY_EVERY_MIN = 10;
/** `reachOf` gives no answer from fewer games than this */
export const REACH_MIN_GAMES = 30;
/** a one-minute change of the mid this large, cents, is a move, and this large a big one */
export const MOVE_CENTS = 5;
export const BIG_MOVE_CENTS = 10;
/** a game's moves are counted when this many of its minutes in play were */
export const MOVES_MIN_MINUTES = 30;

/**
 * Kalshi's leagues, as kalshiTape.ts lists them. Written out here and only its type taken from
 * there: the recorder loads this file for the history's tables (playHedgeHistory.ts), and
 * kalshiTape.ts and what it imports are files a change to which does not redeploy the
 * recorder (render-play-recorder.yaml). What is made of a game of the games file is in
 * playHistoryGames.ts, which only the build and the tests load.
 */
const LEAGUES = ["NFL", "NBA", "NHL", "MLB"] as const satisfies readonly KalshiLeague[];
export type HistoryLeague = KalshiLeague | "ALL";
export const HISTORY_LEAGUES: readonly HistoryLeague[] = [...LEAGUES, "ALL"];

/**
 * The minutes the calibration is read at, from the scheduled start. The ones in play sit inside
 * a game of usual length: basketball and hockey run some two and a half hours from the
 * scheduled start, football over three.
 */
export const CALIBRATION_MINUTES: Record<HistoryLeague, readonly number[]> = {
  NFL: [-60, 0, 30, 60, 90, 120, 150],
  NBA: [-60, 0, 30, 60, 90, 120],
  NHL: [-60, 0, 30, 60, 90, 120],
  MLB: [-60, 0, 30, 60, 90, 120],
  ALL: [-60, 0, 30, 60, 90, 120],
};

const text = (x: unknown): string => (typeof x === "string" ? x : "");
/** To so many places. The 0 added makes a rounded -0 a plain 0, which is what the file gives back. */
const round = (x: number, places: number): number => Math.round(x * 10 ** places) / 10 ** places + 0;
/** The value a share `q` of the way up a sorted list: the smallest with at least that share at or under it. */
const quantile = (sorted: readonly number[], q: number): number | null => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] : null);
const easternDay = (ms: number): string => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// ---------------------------------------------------------------------------
// a bar as the exchange gives it
// ---------------------------------------------------------------------------

/** One minute of one market as the exchange gives it. Prices in hundredths of a cent. */
export interface KalshiBar {
  /** the minute's end, seconds since 1970 */
  t: number;
  /** the best bid when the minute ended and the highest it was in the minute; 0 for none */
  bid: number;
  bidHigh: number;
  /** the best offer when the minute ended and the lowest it was in the minute; a whole dollar for none */
  ask: number;
  askLow: number;
  /** the highest and the lowest price traded in the minute; 0 when nothing traded */
  tradeHigh: number;
  tradeLow: number;
}

/**
 * A line of either list of bars, or null when it has no time. The list of recent markets
 * writes a price as `close_dollars` and the list of older ones as `close`; both are read.
 */
export function kalshiBarOf(raw: unknown): KalshiBar | null {
  const r = (raw ?? {}) as { end_period_ts?: unknown; yes_bid?: unknown; yes_ask?: unknown; price?: unknown };
  const t = Number(r.end_period_ts);
  if (!Number.isInteger(t) || t <= 0) return null;
  const at = (side: unknown, name: string): number => {
    const s = (side ?? {}) as Record<string, unknown>;
    const p = priceOfDollars(text(s[`${name}_dollars`]) || text(s[name]));
    return p <= PAYOUT ? p : 0;
  };
  const bid = at(r.yes_bid, "close");
  const ask = at(r.yes_ask, "close") || PAYOUT;
  return { t, bid, bidHigh: Math.max(bid, at(r.yes_bid, "high")), ask, askLow: Math.min(ask, at(r.yes_ask, "low") || PAYOUT), tradeHigh: at(r.price, "high"), tradeLow: at(r.price, "low") };
}

/** A bar as the line kept of it in the build's cache, and back. */
export const barLine = (b: KalshiBar): string => `${b.t},${b.bid},${b.bidHigh},${b.ask},${b.askLow},${b.tradeHigh},${b.tradeLow}`;
export function barOfLine(line: string): KalshiBar | null {
  const f = line.split(",").map(Number);
  const [t, bid, bidHigh, ask, askLow, tradeHigh, tradeLow] = f;
  const price = (x: number): boolean => Number.isInteger(x) && x >= 0 && x <= PAYOUT;
  return f.length === 7 && Number.isInteger(t) && t > 0 && f.slice(1).every(price) ? { t, bid, bidHigh, ask, askLow, tradeHigh, tradeLow } : null;
}

// ---------------------------------------------------------------------------
// a game by the minute
// ---------------------------------------------------------------------------

/** One club's market, a row a minute, as columns. Whole cents. */
export interface ClubBars {
  /** the minute the first row ends at, from the scheduled start: -60 when the market was open by then */
  from: number;
  /** the bid when each minute ended and the highest it was in it; 0 for none */
  bid: number[];
  bidHigh: number[];
  /** the offer when each minute ended and the lowest it was in it; 100 for none */
  ask: number[];
  askLow: number[];
  /** the highest and lowest price traded in each minute; 0 when nothing traded */
  tradeHigh: number[];
  tradeLow: number[];
  /** the rows the exchange gave no bar for, by their place in the columns: filled with the bid and offer of the row before, no trade */
  holes: number[];
}

export interface HistoryGame {
  /** Kalshi's event: "KXNBAGAME-26NOV19LALBOS" */
  key: string;
  league: KalshiLeague;
  /** the scheduled start */
  startMs: number;
  /** the side Kalshi paid; null for a game that ended with no winner */
  winner: Side | null;
  clubs: Record<Side, ClubBars>;
}

const cents = (hundredths: number): number => Math.round(hundredths / 100);

/**
 * A market's bars as rows a minute from the first of them, or null with none from the lead
 * before the start on. `startS` is the scheduled start in seconds, a whole minute. Two bars of
 * one minute: the later given stands.
 */
export function clubBarsOf(bars: readonly KalshiBar[], startS: number): ClubBars | null {
  const byMinute = new Map<number, KalshiBar>();
  for (const b of bars) {
    const m = Math.round((b.t - startS) / 60);
    if (m >= -HISTORY_LEAD_MIN) byMinute.set(m, b);
  }
  if (!byMinute.size) return null;
  const minutes = [...byMinute.keys()];
  const from = Math.min(...minutes);
  const to = Math.max(...minutes);
  const c: ClubBars = { from, bid: [], bidHigh: [], ask: [], askLow: [], tradeHigh: [], tradeLow: [], holes: [] };
  for (let m = from; m <= to; m += 1) {
    const b = byMinute.get(m);
    const i = m - from;
    if (b) {
      c.bid.push(cents(b.bid));
      c.bidHigh.push(cents(b.bidHigh));
      c.ask.push(cents(b.ask));
      c.askLow.push(cents(b.askLow));
      c.tradeHigh.push(cents(b.tradeHigh));
      c.tradeLow.push(cents(b.tradeLow));
    } else {
      c.holes.push(i);
      c.bid.push(c.bid[i - 1]);
      c.bidHigh.push(c.bid[i - 1]);
      c.ask.push(c.ask[i - 1]);
      c.askLow.push(c.ask[i - 1]);
      c.tradeHigh.push(0);
      c.tradeLow.push(0);
    }
  }
  return c;
}

/** The games of the games file the bars are not asked for, and the ones asked for that are left out, by why. */
export interface HistoryLeft {
  /** the schedule has no one game for it, so it has no start */
  noStart: number;
  /** the schedule does not have it as final, or has another result than Kalshi paid: its start cannot be gone by */
  notBorneOut: number;
  /** one of its markets has no bars on either of Kalshi's lists */
  noBars: number;
  /** a market of it was still trading HISTORY_RUN_MAX_MIN after the scheduled start: it was not played when the schedule says */
  ranOn: number;
  /** a market of it has no bar after the scheduled start */
  thin: number;
}

// ---------------------------------------------------------------------------
// the bars' file
// ---------------------------------------------------------------------------

export interface PlayHistoryBars {
  v: number;
  builtAt: string;
  /** games of the leagues read that the games file holds */
  listed: number;
  left: HistoryLeft;
  /** by their start */
  games: HistoryGame[];
}

/** The columns of a club as the file writes them, in this order. */
const COLUMNS = ["bid", "bidHigh", "ask", "askLow", "tradeHigh", "tradeLow"] as const;

interface ClubWire {
  /** the minute of the first row */
  f: number;
  /** the six columns, COLUMNS' order */
  c: number[][];
  /** the holes */
  h: number[];
}
interface GameWire {
  k: string;
  l: KalshiLeague;
  /** the scheduled start, minutes since 1970 */
  t: number;
  /** "a" for the away club, "h" for the home club, "" for no winner */
  w: string;
  a: ClubWire;
  h: ClubWire;
}

const clubWire = (c: ClubBars): ClubWire => ({ f: c.from, c: COLUMNS.map((name) => c[name]), h: c.holes });
function clubOfWire(w: ClubWire): ClubBars | null {
  if (!w || !Number.isInteger(w.f) || !Array.isArray(w.c) || w.c.length !== COLUMNS.length || !Array.isArray(w.h)) return null;
  const rows = w.c[0].length;
  if (!w.c.every((col) => Array.isArray(col) && col.length === rows && col.every((x) => Number.isInteger(x) && x >= 0 && x <= 100))) return null;
  const [bid, bidHigh, ask, askLow, tradeHigh, tradeLow] = w.c;
  return { from: w.f, bid, bidHigh, ask, askLow, tradeHigh, tradeLow, holes: w.h };
}

/** The record as the text the bars' file holds, before it is packed. */
export function playHistoryBarsFile(r: PlayHistoryBars): string {
  const games: GameWire[] = r.games.map((g) => ({ k: g.key, l: g.league, t: g.startMs / 60_000, w: g.winner === "away" ? "a" : g.winner === "home" ? "h" : "", a: clubWire(g.clubs.away), h: clubWire(g.clubs.home) }));
  return JSON.stringify({ v: r.v, builtAt: r.builtAt, listed: r.listed, left: r.left, columns: COLUMNS, games });
}

/** The record of that text, or null when it is of another version or does not read. */
export function playHistoryBarsOfFile(body: string): PlayHistoryBars | null {
  try {
    const r = JSON.parse(body) as { v?: number; builtAt?: string; listed?: number; left?: HistoryLeft; columns?: unknown; games?: GameWire[] };
    if (!r || r.v !== PLAY_HISTORY_VERSION || !Array.isArray(r.games) || !r.left) return null;
    // a file whose columns are in another order is not this version's, whatever it says
    if (JSON.stringify(r.columns) !== JSON.stringify(COLUMNS)) return null;
    const games: HistoryGame[] = [];
    for (const w of r.games) {
      const away = clubOfWire(w.a);
      const home = clubOfWire(w.h);
      if (!away || !home || !(LEAGUES as readonly string[]).includes(w.l)) return null;
      games.push({ key: w.k, league: w.l, startMs: w.t * 60_000, winner: w.w === "a" ? "away" : w.w === "h" ? "home" : null, clubs: { away, home } });
    }
    return { v: r.v, builtAt: String(r.builtAt ?? ""), listed: Number(r.listed) || 0, left: r.left, games };
  } catch {
    return null;
  }
}

/** The bars' file, or null when there is none or it is of another version. Some megabytes unpacked: not for a service's main thread. */
export function loadPlayHistoryBars(path: string = PLAY_HISTORY_BARS_PATH): PlayHistoryBars | null {
  try {
    return existsSync(path) ? playHistoryBarsOfFile(gunzipSync(readFileSync(path)).toString("utf8")) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// a minute's prices
// ---------------------------------------------------------------------------

/** The place in a club's columns of the minute that ends `minute` after the scheduled start; -1 when it has none. */
const rowAt = (c: ClubBars, minute: number): number => (minute >= c.from && minute < c.from + c.bid.length ? minute - c.from : -1);

/** Twice the mid of a row, so that it stays a whole number: null when the offer is more than the limit over the bid. */
const mid2 = (c: ClubBars, i: number): number | null => (i >= 0 && i < c.bid.length && c.ask[i] - c.bid[i] <= HISTORY_SPREAD_MAX ? c.bid[i] + c.ask[i] : null);
/** The same, only with a real bid and a real offer. */
const quoted2 = (c: ClubBars, i: number): number | null => (i >= 0 && i < c.bid.length && c.bid[i] >= 1 && c.ask[i] <= 99 ? mid2(c, i) : null);

/** The mid of a club at a minute from the scheduled start, cents, or null: no row, or an offer too far over the bid. */
export function midAt(c: ClubBars, minute: number): number | null {
  const m = mid2(c, rowAt(c, minute));
  return m === null ? null : m / 2;
}

// ---------------------------------------------------------------------------
// A. calibration
// ---------------------------------------------------------------------------

export interface CalibrationBucket {
  /** the bucket's low edge, cents: 40 is a mid from 40 to under 50 */
  bucket: number;
  games: number;
  /** cents */
  meanPrice: number;
  /** the share the home club won */
  won: number;
  /** the standard error of that share were each price the true chance */
  se: number;
  /** (won less the mean price) in those standard errors */
  z: number;
}

export interface CalibrationAt {
  /** from the scheduled start: -60, 0, or a minute in play */
  minute: number;
  games: number;
  /** null with no game */
  brier: number | null;
  shrink: number | null;
  shrinkSe: number | null;
  brierShrunk: number | null;
  /** the buckets that hold a game, lowest first */
  buckets: CalibrationBucket[];
}

/** The home club's mid at one minute against whether it won, over the games that have both. */
export function calibrationOf(games: Iterable<HistoryGame>, minute: number): CalibrationAt {
  /** by bucket: games, the sum of the price, wins, the sum of p(1 - p) */
  const sums = new Map<number, { n: number; price: number; won: number; spread: number }>();
  let n = 0;
  let miss = 0;
  // with x the price less a half and y the result less a half: the sums of x squared, of x times y, of y squared, and of x squared times p(1 - p)
  let xx = 0;
  let xy = 0;
  let yy = 0;
  let xxv = 0;
  for (const g of games) {
    if (!g.winner) continue;
    const m = quoted2(g.clubs.home, rowAt(g.clubs.home, minute));
    if (m === null) continue;
    const p = m / 200;
    const y = g.winner === "home" ? 1 : 0;
    const bucket = Math.min(100 - HISTORY_BUCKET, Math.floor(m / 2 / HISTORY_BUCKET) * HISTORY_BUCKET);
    const s = sums.get(bucket) ?? { n: 0, price: 0, won: 0, spread: 0 };
    s.n += 1;
    s.price += p;
    s.won += y;
    s.spread += p * (1 - p);
    sums.set(bucket, s);
    n += 1;
    miss += (p - y) ** 2;
    xx += (p - 0.5) ** 2;
    xy += (p - 0.5) * (y - 0.5);
    yy += (y - 0.5) ** 2;
    xxv += (p - 0.5) ** 2 * p * (1 - p);
  }
  const buckets = [...sums]
    .sort((a, b) => a[0] - b[0])
    .map(([bucket, s]): CalibrationBucket => {
      const se = Math.sqrt(s.spread) / s.n;
      return { bucket, games: s.n, meanPrice: round((s.price / s.n) * 100, 1), won: round(s.won / s.n, 4), se: round(se, 4), z: se > 0 ? round((s.won - s.price) / s.n / se, 2) : 0 };
    });
  const k = xx > 0 ? xy / xx : null;
  return {
    minute,
    games: n,
    brier: n ? round(miss / n, 4) : null,
    shrink: k === null ? null : round(k, 3),
    shrinkSe: k === null ? null : round(Math.sqrt(xxv) / xx, 3),
    // the squared miss of 50 + k x (price - 50): the sum of (k x - y) squared
    brierShrunk: k === null ? null : round((k * k * xx - 2 * k * xy + yy) / n, 4),
    buckets,
  };
}

// ---------------------------------------------------------------------------
// B. reach
// ---------------------------------------------------------------------------

export const REACH_ENTRIES = ["pre", "play"] as const;
export type ReachEntry = (typeof REACH_ENTRIES)[number];
export const REACH_RULES = ["keep75", "keep50", "keep25", "plus5", "plus10", "plus20"] as const;
export type ReachRule = (typeof REACH_RULES)[number];
/** the share of the win a keep rule leaves riding, whole percent, and the cents a plus rule adds */
const KEEP: Partial<Record<ReachRule, number>> = { keep75: 75, keep50: 50, keep25: 25 };
const PLUS: Partial<Record<ReachRule, number>> = { plus5: 5, plus10: 10, plus20: 20 };

/**
 * The level a rule sets from the price paid, whole cents, or null when it cannot be rested (over
 * 99) or the price is not one (under 1, over 98). For a keep rule: selling p / L of the
 * position at L brings the stake back, and the 1 - p / L left is the share s of the 1 - p the
 * whole position stood to win when L = p / (1 - s x (1 - p)). It is taken up to the next whole
 * cent: the lowest price an order can rest at that brings the stake back and leaves at least s.
 */
export function reachLevel(rule: ReachRule, priceCents: number): number | null {
  if (!Number.isInteger(priceCents) || priceCents < 1 || priceCents > 98) return null;
  const keep = KEEP[rule];
  const level = keep === undefined ? priceCents + (PLUS[rule] as number) : Math.max(priceCents + 1, Math.ceil((10_000 * priceCents) / (10_000 - keep * (100 - priceCents)) - 1e-9));
  return level <= 99 ? level : null;
}

/** What became of a level after an entry: reached through and in how many minutes, touched and no more, or neither. */
export interface Reached {
  how: "through" | "touched" | "none";
  /** minutes from the entry to the reaching; 0 when it was not reached through */
  minutes: number;
}

/** The rows after row `i` of a club, to its last, against a level in cents. */
export function reachFrom(c: ClubBars, i: number, level: number): Reached {
  let touched = false;
  for (let j = i + 1; j < c.bid.length; j += 1) {
    if (c.bidHigh[j] >= level || c.tradeHigh[j] > level) return { how: "through", minutes: j - i };
    // no offer at all (100) is not an offer at the level
    if (c.tradeHigh[j] === level || (c.askLow[j] >= level && c.askLow[j] <= 99)) touched = true;
  }
  return { how: touched ? "touched" : "none", minutes: 0 };
}

/** The rows of a club an entry of one kind is taken at: each has a mid, and in play an offer from 5 to 95. */
export function entryRows(c: ClubBars, entry: ReachEntry): number[] {
  const out: number[] = [];
  if (entry === "pre") {
    const i = rowAt(c, 0);
    if (quoted2(c, i) !== null) out.push(i);
    return out;
  }
  for (let m = PLAY_ENTRY_EVERY_MIN; m < c.from + c.bid.length; m += PLAY_ENTRY_EVERY_MIN) {
    const i = rowAt(c, m);
    if (i >= 0 && mid2(c, i) !== null && c.ask[i] >= HISTORY_LIVE_LOW && c.ask[i] <= HISTORY_LIVE_HIGH) out.push(i);
  }
  return out;
}

export interface ReachCell {
  /** the bucket's low edge, cents: 40 is a price paid from 40 to 49 */
  bucket: number;
  games: number;
  /** the entries they are counted by: one a game, two for a game with both clubs in the bucket at once */
  entries: number;
  /** the mean price paid and the mean level, cents */
  price: number;
  level: number;
  /** the share reached through, the share touched and no more, and what a fair price without jumps would give for the first */
  through: number;
  touched: number;
  fair: number;
  /** the middle minutes from entry to reaching; null when none was */
  minutes: number | null;
  /** of those reached through, the share that went on to lose; null when none was */
  thenLost: number | null;
  /** of those not reached through, the share that won; null when all were */
  restWon: number | null;
}

/** By entry and rule: the buckets that hold a game, lowest first. */
export type ReachTable = Record<ReachEntry, Record<ReachRule, ReachCell[]>>;

interface ReachSample {
  price: number;
  level: number;
  reached: Reached;
  won: boolean;
}

/** One cell's sums. Each game is added once, with its entries in the cell: one, or the two clubs' at one minute. */
class ReachSum {
  games = 0;
  entries = 0;
  private price = 0;
  private level = 0;
  private through = 0;
  private touched = 0;
  private fair = 0;
  private lost = 0;
  private restWon = 0;
  private readonly waits: Array<[number, number]> = [];

  add(samples: readonly ReachSample[]): void {
    if (!samples.length) return;
    const w = 1 / samples.length;
    this.games += 1;
    this.entries += samples.length;
    for (const s of samples) {
      this.price += w * s.price;
      this.level += w * s.level;
      this.fair += (w * s.price) / s.level;
      if (s.reached.how === "through") {
        this.through += w;
        this.waits.push([s.reached.minutes, w]);
        if (!s.won) this.lost += w;
      } else {
        if (s.reached.how === "touched") this.touched += w;
        if (s.won) this.restWon += w;
      }
    }
  }

  /** The minutes by which half of those reached through had been. */
  private middle(): number | null {
    if (!this.waits.length) return null;
    this.waits.sort((a, b) => a[0] - b[0]);
    let run = 0;
    for (const [minutes, w] of this.waits) {
      run += w;
      if (run >= this.through / 2 - 1e-9) return minutes;
    }
    return this.waits[this.waits.length - 1][0];
  }

  cell(bucket: number): ReachCell {
    const g = this.games;
    const rest = g - this.through;
    return {
      bucket,
      games: g,
      entries: this.entries,
      price: round(this.price / g, 1),
      level: round(this.level / g, 1),
      through: round(this.through / g, 4),
      touched: round(this.touched / g, 4),
      fair: round(this.fair / g, 4),
      minutes: this.middle(),
      thenLost: this.through > 1e-9 ? round(this.lost / this.through, 4) : null,
      restWon: rest > 1e-9 ? round(this.restWon / rest, 4) : null,
    };
  }
}

const bucketOf = (priceCents: number): number => Math.min(100 - HISTORY_BUCKET, Math.floor(priceCents / HISTORY_BUCKET) * HISTORY_BUCKET);

/** An entry of a game: the minute, the club, its row and the price paid, cents. */
interface Entry {
  minute: number;
  side: Side;
  row: number;
  price: number;
}

/** A game's entries of one kind, both clubs', earliest first. */
function entriesOf(g: HistoryGame, entry: ReachEntry): Entry[] {
  const out: Entry[] = [];
  for (const side of SIDES) {
    const c = g.clubs[side];
    for (const row of entryRows(c, entry)) out.push({ minute: c.from + row, side, row, price: c.ask[row] });
  }
  return out.sort((a, b) => a.minute - b.minute);
}

/**
 * The entries a game is counted by, by cell. `cellsOf` names the cells an entry is in, and its
 * level in each. A cell keeps the game's first entry in it, and the other club's too when it is
 * of the same minute.
 */
function firstEntries(entries: readonly Entry[], cellsOf: (e: Entry) => Array<[string, number]>): Map<string, Array<[Entry, number]>> {
  const first = new Map<string, Array<[Entry, number]>>();
  for (const e of entries) {
    for (const [key, level] of cellsOf(e)) {
      const have = first.get(key);
      if (!have) first.set(key, [[e, level]]);
      else if (have[0][0].minute === e.minute) have.push([e, level]);
    }
  }
  return first;
}

const sampleOf = (g: HistoryGame, e: Entry, level: number): ReachSample => ({ price: e.price, level, reached: reachFrom(g.clubs[e.side], e.row, level), won: g.winner === e.side });

/** The reach table of a set of games. A game with no winner is not in it. */
export function reachTableOf(games: Iterable<HistoryGame>): ReachTable {
  const sums = new Map<string, ReachSum>();
  for (const g of games) {
    if (!g.winner) continue;
    for (const entry of REACH_ENTRIES) {
      const first = firstEntries(entriesOf(g, entry), (e) => {
        const cells: Array<[string, number]> = [];
        for (const rule of REACH_RULES) {
          const level = reachLevel(rule, e.price);
          if (level !== null) cells.push([`${entry}|${rule}|${bucketOf(e.price)}`, level]);
        }
        return cells;
      });
      for (const [key, list] of first) {
        const sum = sums.get(key) ?? new ReachSum();
        sum.add(list.map(([e, level]) => sampleOf(g, e, level)));
        sums.set(key, sum);
      }
    }
  }
  const table = Object.fromEntries(REACH_ENTRIES.map((entry) => [entry, Object.fromEntries(REACH_RULES.map((rule) => [rule, [] as ReachCell[]]))])) as ReachTable;
  for (const entry of REACH_ENTRIES) {
    for (const rule of REACH_RULES) {
      for (let bucket = 0; bucket < 100; bucket += HISTORY_BUCKET) {
        const sum = sums.get(`${entry}|${rule}|${bucket}`);
        if (sum) table[entry][rule].push(sum.cell(bucket));
      }
    }
  }
  return table;
}

export interface ReachQuestion {
  league: HistoryLeague;
  entry: ReachEntry;
  /** the price paid, cents */
  priceCents: number;
  /** the level the sell order rests at, cents */
  levelCents: number;
}

export interface ReachAnswer {
  /** games behind the answer */
  games: number;
  /** the share reached through, and the share touched and no more */
  through: number;
  touched: number;
  /** of those reached through, the share that went on to lose; null when none was reached */
  thenLost: number | null;
  /** what a fair price moving without jumps would give for `through`: the mean of price over level in the games behind the answer */
  fairShare: number;
  /** the middle minutes from entry to reaching; null when none was reached */
  minutes: number | null;
  /** what answered: the rule (null when the bars were asked for the level itself), the bucket's low edge, and the mean price paid and level in it, cents */
  rule: ReachRule | null;
  bucket: number;
  price: number;
  level: number;
}

/**
 * One question of the tables: bought at this price, how often was this level reached. The
 * answer is the cell of the bucket the price is in and of the rule whose level FOR THAT PRICE is
 * nearest the level asked (the lower of two as near); `price` and `level` say how far that cell
 * is from the question. Null when the price or the level is not one a position can have, or
 * the cell holds fewer than REACH_MIN_GAMES games: too few to say.
 */
export function reachOf(tables: Pick<PlayHistoryTables, "reach">, q: ReachQuestion): ReachAnswer | null {
  const price = Math.round(q.priceCents);
  if (!(price >= 1 && price <= 98) || !(q.levelCents > q.priceCents) || !(q.levelCents <= 99)) return null;
  let best: { rule: ReachRule; level: number } | null = null;
  for (const rule of REACH_RULES) {
    const level = reachLevel(rule, price);
    if (level === null) continue;
    const nearer = !best || Math.abs(level - q.levelCents) < Math.abs(best.level - q.levelCents) || (Math.abs(level - q.levelCents) === Math.abs(best.level - q.levelCents) && level < best.level);
    if (nearer) best = { rule, level };
  }
  if (!best) return null;
  const cell = tables.reach[q.league]?.[q.entry]?.[best.rule]?.find((c) => c.bucket === bucketOf(price));
  if (!cell || cell.games < REACH_MIN_GAMES) return null;
  return { games: cell.games, through: cell.through, touched: cell.touched, thenLost: cell.thenLost, fairShare: cell.fair, minutes: cell.minutes, rule: best.rule, bucket: cell.bucket, price: cell.price, level: cell.level };
}

/**
 * The same question asked of the bars themselves: the level asked exactly, against each game's
 * first entry of that kind at a price within `withinCents` of the one asked (5 when not
 * given), a game counted once as in the table. Null under REACH_MIN_GAMES games.
 */
export function reachOfBars(games: Iterable<HistoryGame>, q: ReachQuestion, withinCents = HISTORY_BUCKET / 2): ReachAnswer | null {
  const level = Math.round(q.levelCents);
  if (!(level >= 2 && level <= 99) || !(q.priceCents < level)) return null;
  const sum = new ReachSum();
  for (const g of games) {
    if (!g.winner || (q.league !== "ALL" && g.league !== q.league)) continue;
    const first = firstEntries(entriesOf(g, q.entry), (e) => (Math.abs(e.price - q.priceCents) <= withinCents && e.price < level ? [["", level]] : []));
    sum.add((first.get("") ?? []).map(([e]) => sampleOf(g, e, level)));
  }
  if (sum.games < REACH_MIN_GAMES) return null;
  const cell = sum.cell(bucketOf(Math.round(q.priceCents)));
  return { games: cell.games, through: cell.through, touched: cell.touched, thenLost: cell.thenLost, fairShare: cell.fair, minutes: cell.minutes, rule: null, bucket: cell.bucket, price: cell.price, level: cell.level };
}

// ---------------------------------------------------------------------------
// C. moves
// ---------------------------------------------------------------------------

export interface MoveAfter {
  /** moves followed */
  n: number;
  /** the mean further change in the move's own direction, cents, and its standard error; null with none, or with one game */
  mean: number | null;
  se: number | null;
}

export interface MovesRow {
  /** games with MOVES_MIN_MINUTES counted, and the one-minute changes counted over every game */
  games: number;
  minutes: number;
  /** the size of a one-minute change of the mid, cents: the 50th, 90th and 99th percentile */
  abs: { p50: number | null; p90: number | null; p99: number | null };
  /** changes of MOVE_CENTS or more a game, and of BIG_MOVE_CENTS or more: the middle game and the 90th percentile */
  five: { p50: number | null; p90: number | null };
  ten: { p50: number | null; p90: number | null };
  /** after a change of MOVE_CENTS or more: the further change the same way over the next minute, and the next five */
  after1: MoveAfter;
  after5: MoveAfter;
}

/** A mean over moves, a game's moves taken as one draw: by game, how many and their sum. */
class GameMean {
  private readonly byGame: Array<[number, number]> = [];
  private n = 0;
  private sum = 0;
  private gameN = 0;
  private gameSum = 0;
  add(x: number): void {
    this.gameN += 1;
    this.gameSum += x;
  }
  endGame(): void {
    if (this.gameN) this.byGame.push([this.gameN, this.gameSum]);
    this.n += this.gameN;
    this.sum += this.gameSum;
    this.gameN = 0;
    this.gameSum = 0;
  }
  result(): MoveAfter {
    if (!this.n) return { n: 0, mean: null, se: null };
    const mean = this.sum / this.n;
    const g = this.byGame.length;
    if (g < 2) return { n: this.n, mean: round(mean, 2), se: null };
    // the mean is a ratio of two sums over games; its error is that of the games' sums about it
    let ss = 0;
    for (const [n, sum] of this.byGame) ss += (sum - mean * n) ** 2;
    return { n: this.n, mean: round(mean, 2), se: round(Math.sqrt((ss * g) / (g - 1)) / this.n, 2) };
  }
}

/** How the home club's mid moved in play, over a set of games. */
export function movesOf(games: Iterable<HistoryGame>): MovesRow {
  /** sizes of the changes, in half cents */
  const sizes: number[] = [];
  const fives: number[] = [];
  const tens: number[] = [];
  const after1 = new GameMean();
  const after5 = new GameMean();
  for (const g of games) {
    const c = g.clubs.home;
    let lastMid = -1;
    for (let i = c.bid.length - 1; i >= 0 && lastMid < 0; i -= 1) if (mid2(c, i) !== null) lastMid = i;
    /** twice the mid at a later row; past the last mid, what the club paid */
    const later = (j: number): number | null => (j <= lastMid ? mid2(c, j) : g.winner ? (g.winner === "home" ? 200 : 0) : null);
    let counted = 0;
    let five = 0;
    let ten = 0;
    // from the change into minute 1, the first minute after the scheduled start
    for (let i = Math.max(1, 1 - c.from); i < c.bid.length; i += 1) {
      const before = mid2(c, i - 1);
      const now = mid2(c, i);
      if (before === null || now === null || before < 2 * HISTORY_LIVE_LOW || before > 2 * HISTORY_LIVE_HIGH) continue;
      const d = now - before;
      counted += 1;
      sizes.push(Math.abs(d));
      if (Math.abs(d) < 2 * MOVE_CENTS) continue;
      five += 1;
      if (Math.abs(d) >= 2 * BIG_MOVE_CENTS) ten += 1;
      const next1 = later(i + 1);
      const next5 = later(i + 5);
      if (next1 !== null) after1.add((Math.sign(d) * (next1 - now)) / 2);
      if (next5 !== null) after5.add((Math.sign(d) * (next5 - now)) / 2);
    }
    after1.endGame();
    after5.endGame();
    if (counted >= MOVES_MIN_MINUTES) {
      fives.push(five);
      tens.push(ten);
    }
  }
  sizes.sort((a, b) => a - b);
  fives.sort((a, b) => a - b);
  tens.sort((a, b) => a - b);
  const half = (x: number | null): number | null => (x === null ? null : x / 2);
  return {
    games: fives.length,
    minutes: sizes.length,
    abs: { p50: half(quantile(sizes, 0.5)), p90: half(quantile(sizes, 0.9)), p99: half(quantile(sizes, 0.99)) },
    five: { p50: quantile(fives, 0.5), p90: quantile(fives, 0.9) },
    ten: { p50: quantile(tens, 0.5), p90: quantile(tens, 0.9) },
    after1: after1.result(),
    after5: after5.result(),
  };
}

// ---------------------------------------------------------------------------
// the tables' file
// ---------------------------------------------------------------------------

export interface HistoryCoverage {
  games: number;
  /** of them, with no winner: in the bars and the moves, in neither of the other tables */
  noResult: number;
  /** the Eastern day of the first and last game, YYYY-MM-DD; "" with none */
  firstDay: string;
  lastDay: string;
}

export interface PlayHistoryTables {
  v: number;
  /** when the bars they are made from were built */
  builtAt: string;
  listed: number;
  left: HistoryLeft;
  /** the limits the tables were made with, so that the file can be read alone */
  rules: { leadMin: number; spreadMaxCents: number; bucketCents: number; liveLowCents: number; liveHighCents: number; entryEveryMin: number; minGames: number; moveCents: number; bigMoveCents: number };
  coverage: Record<HistoryLeague, HistoryCoverage>;
  /** A: by league, a row for each of its minutes */
  calibration: Record<HistoryLeague, CalibrationAt[]>;
  /** B */
  reach: Record<HistoryLeague, ReachTable>;
  /** C */
  moves: Record<HistoryLeague, MovesRow>;
}

/** The tables of a record of bars: nothing in them comes from anywhere else. */
export function playHistoryTablesOf(r: PlayHistoryBars): PlayHistoryTables {
  const of = (league: HistoryLeague): HistoryGame[] => (league === "ALL" ? r.games : r.games.filter((g) => g.league === league));
  const by = <T>(make: (games: HistoryGame[], league: HistoryLeague) => T): Record<HistoryLeague, T> => Object.fromEntries(HISTORY_LEAGUES.map((l) => [l, make(of(l), l)])) as Record<HistoryLeague, T>;
  return {
    v: PLAY_HISTORY_VERSION,
    builtAt: r.builtAt,
    listed: r.listed,
    left: r.left,
    rules: {
      leadMin: HISTORY_LEAD_MIN,
      spreadMaxCents: HISTORY_SPREAD_MAX,
      bucketCents: HISTORY_BUCKET,
      liveLowCents: HISTORY_LIVE_LOW,
      liveHighCents: HISTORY_LIVE_HIGH,
      entryEveryMin: PLAY_ENTRY_EVERY_MIN,
      minGames: REACH_MIN_GAMES,
      moveCents: MOVE_CENTS,
      bigMoveCents: BIG_MOVE_CENTS,
    },
    coverage: by((games) => {
      const starts = games.map((g) => g.startMs);
      return { games: games.length, noResult: games.filter((g) => !g.winner).length, firstDay: starts.length ? easternDay(Math.min(...starts)) : "", lastDay: starts.length ? easternDay(Math.max(...starts)) : "" };
    }),
    calibration: by((games, league) => CALIBRATION_MINUTES[league].map((minute) => calibrationOf(games, minute))),
    reach: by((games) => reachTableOf(games)),
    moves: by((games) => movesOf(games)),
  };
}

/** The same tables, whenever each was built. */
export const samePlayHistory = (a: PlayHistoryTables, b: PlayHistoryTables): boolean => JSON.stringify({ ...a, builtAt: "" }) === JSON.stringify({ ...b, builtAt: "" });

/**
 * Why `next` should not take the place of `prev`, or null when it may: it ends earlier, starts
 * later or holds fewer games, which means bars went missing on the way.
 */
export function playHistoryStepsBack(prev: PlayHistoryTables | null, next: PlayHistoryTables): string | null {
  if (!prev) return null;
  const was = prev.coverage.ALL;
  const now = next.coverage.ALL;
  if (now.lastDay < was.lastDay) return `it ends on ${now.lastDay} and the record in place ends on ${was.lastDay}`;
  if (now.firstDay > was.firstDay) return `it starts on ${now.firstDay} and the record in place starts on ${was.firstDay}`;
  if (now.games < was.games) return `it holds ${now.games} games and the record in place holds ${was.games}`;
  return null;
}

/** A bucket of A and of B as the file writes it: its figures in this order, with no names. */
const CALIBRATION_COLUMNS = ["bucket", "games", "meanPrice", "won", "se", "z"] as const satisfies ReadonlyArray<keyof CalibrationBucket>;
const REACH_COLUMNS = ["bucket", "games", "entries", "price", "level", "through", "touched", "fair", "minutes", "thenLost", "restWon"] as const satisfies ReadonlyArray<keyof ReachCell>;
type Row = Array<number | null>;
const rowOf = <T extends object>(columns: ReadonlyArray<keyof T>, x: T): Row => columns.map((c) => x[c] as number | null);
function ofRow<T extends object>(columns: ReadonlyArray<keyof T>, row: Row): T {
  if (!Array.isArray(row) || row.length !== columns.length) throw new Error("a row of another shape");
  return Object.fromEntries(columns.map((c, i) => [c, row[i]])) as T;
}

/** The tables as the text their file holds. */
export function playHistoryTablesFile(t: PlayHistoryTables): string {
  const by = <A, B>(of: Record<HistoryLeague, A>, make: (a: A) => B): Record<HistoryLeague, B> => Object.fromEntries(HISTORY_LEAGUES.map((l) => [l, make(of[l])])) as Record<HistoryLeague, B>;
  return `${JSON.stringify({
    ...t,
    calibrationColumns: CALIBRATION_COLUMNS,
    calibration: by(t.calibration, (rows) => rows.map((at) => ({ ...at, buckets: at.buckets.map((b) => rowOf(CALIBRATION_COLUMNS, b)) }))),
    reachColumns: REACH_COLUMNS,
    reach: by(t.reach, (table) => Object.fromEntries(REACH_ENTRIES.map((entry) => [entry, Object.fromEntries(REACH_RULES.map((rule) => [rule, table[entry][rule].map((c) => rowOf(REACH_COLUMNS, c))]))]))),
  })}\n`;
}

/** The tables of that text, or null when it is of another version or does not read. */
export function playHistoryTablesOfFile(body: string): PlayHistoryTables | null {
  try {
    const f = JSON.parse(body) as Omit<PlayHistoryTables, "calibration" | "reach"> & {
      calibration: Record<HistoryLeague, Array<Omit<CalibrationAt, "buckets"> & { buckets: Row[] }>>;
      reach: Record<HistoryLeague, Record<ReachEntry, Record<ReachRule, Row[]>>>;
      calibrationColumns?: unknown;
      reachColumns?: unknown;
    };
    if (!f || f.v !== PLAY_HISTORY_VERSION || !f.coverage?.ALL || !f.moves?.ALL || !f.left || !f.rules) return null;
    // a file whose rows are in another order is not this version's, whatever it says
    if (JSON.stringify(f.calibrationColumns) !== JSON.stringify(CALIBRATION_COLUMNS) || JSON.stringify(f.reachColumns) !== JSON.stringify(REACH_COLUMNS)) return null;
    const by = <T>(make: (league: HistoryLeague) => T): Record<HistoryLeague, T> => Object.fromEntries(HISTORY_LEAGUES.map((l) => [l, make(l)])) as Record<HistoryLeague, T>;
    return {
      v: f.v,
      builtAt: String(f.builtAt ?? ""),
      listed: f.listed,
      left: f.left,
      rules: f.rules,
      coverage: f.coverage,
      calibration: by((l) => f.calibration[l].map((at) => ({ ...at, buckets: at.buckets.map((row) => ofRow<CalibrationBucket>(CALIBRATION_COLUMNS, row)) }))),
      reach: by((l) => Object.fromEntries(REACH_ENTRIES.map((entry) => [entry, Object.fromEntries(REACH_RULES.map((rule) => [rule, f.reach[l][entry][rule].map((row) => ofRow<ReachCell>(REACH_COLUMNS, row))]))])) as ReachTable),
      moves: f.moves,
    };
  } catch {
    return null;
  }
}

/** The tables' file, or null when there is none or it is of another version. Small: a service may read it where it stands. */
export function loadPlayHistoryTables(path: string = PLAY_HISTORY_TABLES_PATH): PlayHistoryTables | null {
  try {
    return existsSync(path) ? playHistoryTablesOfFile(readFileSync(path, "utf8")) : null;
  } catch {
    return null;
  }
}
