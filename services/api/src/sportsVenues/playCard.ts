/**
 * THE PLAY SCORECARD: what the signals of each finished game went on to be worth, kept for good
 * in a small file of its own, and added up over as many nights as there are.
 *
 * The replay (playReplay.ts) grades a game from its file, again at every request, and only
 * while the file is on this disk: fourteen days, sixty games. Nothing adds up over a season,
 * nothing is split by the state of the game, and nothing sets a return against its swings. So
 * a game that is over is given A CARD: everything a later sum needs of it, a few kilobytes
 * for a quiet game and a couple of hundred for one with hundreds of signals, where the game's
 * file is megabytes, written once and kept after the file has gone. The scorecard is read
 * from cards and from nothing else.
 *
 * A CARD (PlayCard) holds the game (its key, league, Eastern date, scheduled start, when the
 * record began and ended, when the scoreboard first showed it under way, the winner, the last
 * score, how each venue was read), the rules it was graded under, the game's sportsbooks set
 * beside its venues and its fair prices tested, and three lists.
 *
 *   signals  every stale price, of both origins. SENT: what the live engine said at the time
 *            (playLive.ts), followed from the moment it was sent. FOUND: what the replay finds
 *            afterwards, over every venue. Each row is the offer, its cost with the fee, the
 *            middle of the other venues, the dollars on offer under that middle (for a sent
 *            one what the message said was there to take; for a found one the edge times the
 *            size at the best price), whether its venue is one an order can be placed on, how
 *            long it lived, and at each delay whether an order was filled and what the fill
 *            was worth at each horizon. And the state of the game at that moment, so results
 *            can be split by it:
 *              inPlay        before the start or in play, by the scoreboard's first showing of
 *                            the game under way (where its first line already had the game
 *                            under way, by the scheduled start);
 *              period        the period the scoreboard showed;
 *              margin        the signal's own club's score less the other's, as shown then;
 *              sinceScoreMs  how long before it the scoreboard last changed score;
 *              scoreSoon     whether the scoreboard changed score again within the next 30
 *                            seconds. The scoreboard runs behind the game, so a signal just
 *                            ahead of a score being shown was probably caused by that score;
 *              fair          the price itself: a longshot at 8 cents and a favourite at 92 are
 *                            different bets.
 *   gaps     those sent, and those found that stood through a later read of both venues.
 *   jumps    each with every venue's time, as the replay made them: who moved first has to
 *            add up over a season too.
 *
 * THE BOOKS AND THE FAIR PRICE. A game is worked whole (playFair.ts), and the card keeps what
 * that made of it beside the lists: `ref`, the sportsbooks beside the venues (playRef.ts: each
 * book's row, each book's time in each jump, its spells off the board), null when the record
 * holds no sportsbook price; and `fair`, the fair prices tested (the sums of each way against
 * what each venue's price did next, against the result, and as a trade). Both are sums of the
 * game and not its moments: some tens of kilobytes. Whether a book leads a venue is a question
 * of hundreds of jumps, and whether a fair price says the result better is one of hundreds of
 * games; the summary of the games on the disk (fourteen days, sixty games) can answer neither.
 * The cards can. They are tested under the rules as shipped: a set of weights given to the
 * running service to try (PLAY_FAIR_WEIGHTS) is in the summary's test and not in a card.
 *
 * THE FILE. `<play dir>/cards/<file key>.card.json`: one JSON object, written whole to a
 * temporary file and renamed, so a reader never finds half a card. The three lists are rows
 * of plain values in the order PACKED below names, a row a line, which is half the size of
 * naming every field in every row. A card carries the stamp of the game file it was made from
 * (how many bytes of lines it held, when it was last written, whether it was gzipped) and the
 * rules. It is made again only when one of those is no longer so. A game's file is only ever
 * added to, so the same file gzipped holds the same bytes of lines and its card stands, and
 * a file holding fewer is a piece written after the rest was gzipped, which does not take the
 * place of the card of the whole game. A game whose file has left the disk keeps its card.
 *
 * WHEN A CARD IS MADE. A game is over when it is no longer being read and either its
 * scoreboard said FINAL or its file has not been written for an hour. Making a card is a
 * whole replay of the game, seconds of work, so it is done where a summary is worked
 * (playWork.ts, on the replay's thread for the recorder that runs alone): a few games at each
 * pass of the keeper's housekeeping, and when the scorecard is asked for, inside a time
 * budget. What is left is said, and done by the next pass or request.
 *
 * THE SUM (summariseCards). Every figure counts a signal ONE way: bought at the soonest delay
 * the record can speak for (the first delay whose fill is known, as `held` is in the replay),
 * if the offer was still there at the price seen; marked against the middle of every venue at
 * the second horizon (10 seconds) after the fill; a contract, and in dollars on `size`
 * contracts or on what the offer held, whichever is less. Beside it, what leaving on the
 * venue's own bid less its fee would have fetched at the last horizon (60 seconds).
 *   - A cell is: signals, those known, those filled, the share filled, the mean mark, its
 *     standard deviation, its standard error (the deviation over the root of the fills), the
 *     mean over that error, the share ahead, dollars. With under 30 marked fills it says
 *     "too few to read" and gives its numbers all the same.
 *   - By night: one row for each Eastern date. Then over the nights the mean night, the
 *     standard deviation of a night, and THE MEAN NIGHT OVER THE STANDARD DEVIATION OF A
 *     NIGHT: return against its swings. That is what finance calls a Sharpe ratio, here a
 *     night at a time and not put on a yearly footing. A night with games and no fill is a
 *     night of nothing, and counts. Under 20 nights it is marked too few.
 *   - What the thresholds should be: taking only signals with at least so much edge, or so
 *     many dollars on offer, the fills and their mean mark, and a line of advice in words.
 *     ADVICE FOR A PERSON TO READ. Nothing here changes the live engine's rules, and nothing
 *     reads this table but a page.
 *   - Who moves first: the table the replay's summary makes of jumps, made of the cards'.
 *   - The books beside the venues, and the fair price tested: the tables the summary makes
 *     (summariseRef, summariseFair), made of the cards' a card at a time (RefAdder, FairAdder).
 *     Of every card in the sum, whichever count is shown: neither is of signals sent.
 *
 * WHAT IT CANNOT KNOW.
 *   - What a real order would have done. Paper only: what the books showed after published
 *     fees, no queue, and a size that is the size at the best price when it was read.
 *   - When a score happened. The scoreboard's time is when it was readable here, seconds
 *     after the play. `scoreSoon` says the board changed after the signal, not that the
 *     signal came after the play.
 *   - The state of a game with no scoreboard line in its record: before the start and in play
 *     are then told apart by the scheduled start, and the card says so in its notes.
 *   - Whether a score followed a signal made in the record's last 30 seconds: not known,
 *     and kept apart.
 *   - A card of a game whose file has gone cannot be made again. Should the rules change, it
 *     stays as it was graded, and the sum says how many such cards it holds.
 *
 * Units: as the replay keeps them inside. A card holds hundredths of a cent, hundredths of a
 * contract and micro-dollars (lockMath.ts); money is added up in those. A figure of the sum
 * is cents and dollars, rounded once, on the way out.
 *
 * Read-only: nothing here can place an order.
 */

import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FairAdder, playWhole, type PlayFairParts, type PlayFairSum } from "./playFair";
import { PLAY_TRADABLE } from "./playLive";
import { PLAY_CLOSED_AFTER_MS, VENUE_CODE, readPlayFile, type PlayFile, type PlayGame } from "./playRecord";
import { RefAdder, type PlayRefParts, type PlayRefSum } from "./playRef";
import { PLAY_RULES, lastAt, playScoreFacts, type PlayCoverage, type PlayFill, type PlayGradedSignal, type PlayJump, type PlayParts, type PlayRules, type PlaySignal, type PlaySummary } from "./playReplay";
import { VENUES, VENUE_NAME, type Side, type Venue } from "./types";

export const PLAY_CARD_VERSION = 1;
/** a score shown this soon after a signal is counted as the score the signal was ahead of */
export const CARD_SCORE_SOON_MS = 30_000;
/** under this many marked fills a cell's averages are a handful of games' luck */
export const CARD_FEW_FILLS = 30;
/** under this many nights the mean night over its deviation says little */
export const CARD_FEW_NIGHTS = 20;
/** a threshold is advised only on this many marked fills, and a mean mark this many standard errors above nothing */
export const CARD_ADVICE_FILLS = 100;
export const CARD_ADVICE_ERRORS = 2;
/** the edges a signal is sorted by, and tried as thresholds, cents */
export const CARD_EDGE_STEPS = [1, 1.5, 2, 3, 5] as const;
/** the dollars on offer tried as thresholds */
export const CARD_USD_STEPS = [10, 25, 50, 100] as const;
/** the fair prices a signal is sorted by, cents */
export const CARD_FAIR_STEPS = [20, 40, 60, 80] as const;
/**
 * The least margin that is "a lot", by league: a lead of two figures in basketball, more than
 * one score in football (9 points), two goals in hockey, three runs in baseball. Anything
 * less, down to 1, is "a little". A league not named here is cut at 2.
 */
export const CARD_MARGIN_A_LOT: Record<string, number> = { nba: 10, nfl: 9, nhl: 2, mlb: 3 };
export const CARD_MARGIN_A_LOT_ELSE = 2;
/** what one /api/play/scorecard request may ask: the last `maxDays` Eastern dates at the most, 30 when it does not say */
export const PLAY_CARD_CAPS = { maxDays: 366, days: 30, gamesListed: 60 } as const;
/** games carded in one pass of the keeper's housekeeping */
export const PLAY_CARDS_A_PASS = 4;
/** one request or pass makes cards for at most this long, then says how many are left */
export const PLAY_CARD_BUDGET_MS = 20_000;
export const PLAY_CARD_PATHS = { scorecard: "/api/play/scorecard", build: "/api/play/cards/build" } as const;
export const PLAY_CARD_LABEL = "paper only: what the venues' books showed, after published taker fees, of the games that are over; no orders placed, no queue modelled. Each signal is counted once, bought at the soonest delay its venue's reads can speak for.";

// ---------------------------------------------------------------------------
// the card
// ---------------------------------------------------------------------------

/** The game file a card was made from: the bytes of lines it held (the same gzipped or not), when it was last written, and its form. */
export interface CardStamp {
  bytes: number;
  mtimeMs: number;
  gz: boolean;
}

export interface CardSignal {
  origin: "sent" | "found";
  /** the live engine's id of it; null for a found one */
  id: string | null;
  ms: number;
  venue: Venue;
  side: Side;
  kind: "stale" | "moved";
  /** its venue is one an order can be placed on */
  tradable: boolean;
  /** the offer, the offer with its fee, the middle of the other venues, and the difference: hundredths of a cent */
  ask: number;
  cost: number;
  fair: number;
  edge: number;
  /** micro-dollars on offer under the middle: for a sent one what was there to take (`book`: counted down the venue's book), for a found one the edge times the size at the best price */
  usd: number;
  book: boolean;
  /** listeners a sent one was handed to; null for a found one */
  heardBy: number | null;
  lifeMs: number;
  /** the venue's read gap then, ms */
  gapMs: number;
  /** by delay (rules.delaysMs): the fill, "gone" when the offer was no longer there, "unknown" when the venue had not been read again by then */
  fills: Array<PlayFill | "gone" | "unknown">;
  /** a sent one bought at the soonest delay known: the close and the result less what was paid; null for a found one, and when it was not filled */
  held: { delayMs: number; cost: number; qty: number; close: number | null; result: number | null } | null;
  /** the scoreboard had shown the game under way by then */
  inPlay: boolean;
  /** the period the scoreboard showed then; null with no reading of it by then */
  period: number | null;
  /** the signal's own club's score less the other's, as the scoreboard showed then; null with no reading */
  margin: number | null;
  /** how long before it the scoreboard last changed score; null when it had not yet */
  sinceScoreMs: number | null;
  /** the scoreboard changed score again within CARD_SCORE_SOON_MS after it; null when the record ended before that could be known */
  scoreSoon: boolean | null;
}

export interface CardGap {
  origin: "sent" | "found";
  id: string | null;
  ms: number;
  /** the venue the away club is bought on, and the venue the home club is bought on */
  away: Venue;
  home: Venue;
  /** both are venues an order can be placed on */
  tradable: boolean;
  /** hundredths of a cent a contract at the open and at its widest, and hundredths of a contract both books held */
  edge: number;
  peak: number;
  qty: number;
  lifeMs: number;
  gapMs: number;
  stood: boolean;
  openEnded: boolean;
  heardBy: number | null;
  /** by delay: the edge and the size then; null when not known */
  after: Array<{ edge: number; qty: number } | null>;
}

/** A jump as the replay made it, without the game's key: the card says that once. */
export type CardJump = Omit<PlayJump, "key">;

export interface PlayCard {
  v: number;
  key: string;
  league: string;
  /** the game's Eastern date, as its key has it */
  date: string;
  game: string;
  away: string;
  home: string;
  startMs: number;
  /** the first and the last reading of any venue */
  fromMs: number;
  toMs: number;
  /** when the scoreboard first showed the game under way; null when it never did */
  begunMs: number | null;
  /**
   * The scoreboard's first line already had it under way, so the record cannot say when it
   * began: a signal from before that line is in play if the scheduled start had passed (a game
   * picked up part way through), and is given the score of that first line.
   */
  begunBefore: boolean;
  winner: Side | null;
  /** the scoreboard said FINAL */
  final: boolean;
  score: { away: number; home: number; period: number; status: string } | null;
  rules: PlayRules;
  /** the venues counted as ones an order can be placed on */
  tradable: Venue[];
  /** null for a card made of no file (a test's, or one made by hand) */
  file: CardStamp | null;
  coverage: Array<Pick<PlayCoverage, "venue" | "how" | "readGapMs" | "usedShare" | "leftOut">>;
  /** what the lists were cut from: every gap found, of which only those that stood are listed */
  counts: { sent: number; found: number; gapsSent: number; gapsFound: number; gapsStood: number; jumps: number; scoreChanges: number };
  notes: string[];
  /** the sportsbooks beside the venues (playRef.ts); null when the record holds no sportsbook price, or the game was not worked whole */
  ref: PlayRefParts | null;
  /** the fair prices tested (playFair.ts); null when the game was not worked whole */
  fair: PlayFairParts | null;
  signals: CardSignal[];
  gaps: CardGap[];
  jumps: CardJump[];
}

const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** the Eastern date of an instant, YYYY-MM-DD */
export const cardDate = (ms: number): string => ET_DAY.format(new Date(ms));
const A_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One game's card, from its record and the replay's findings of it. `tradable`: the venues an
 * order can be placed on (PLAY_TRADABLE when not given). `file`: the stamp of the file the
 * game was read from, for the store.
 */
export function cardOf(game: PlayGame, parts: PlayParts, rules: PlayRules = PLAY_RULES, more: { tradable?: readonly Venue[]; file?: CardStamp | null } = {}): PlayCard {
  const head = game.head;
  const tradable = VENUES.filter((v) => (more.tradable ?? PLAY_TRADABLE).includes(v));
  const can = new Set<Venue>(tradable);
  const { scores, changes, begunMs, winner } = playScoreFacts(game);
  const notes = [...parts.notes];
  const begunBefore = begunMs !== null && scores[0].ms === begunMs;
  // in play from when the scoreboard first showed it so; where its first line already did, from the scheduled start if that came sooner
  const playFromMs = begunMs === null ? null : begunBefore && parts.startMs > 0 ? Math.min(begunMs, parts.startMs) : begunMs;
  if (!scores.length) notes.push("The scoreboard has no line in this record: before the start and in play are told apart by the scheduled start.");
  const scoreMs = scores.map((x) => x.ms);
  const changeMs = changes.map((c) => c.ms);
  const last = scores[scores.length - 1];
  // how far the record can say what the scoreboard went on to show
  const endMs = Math.max(parts.toMs, last ? last.ms : 0);
  const stateAt = (ms: number, side: Side): Pick<CardSignal, "inPlay" | "period" | "margin" | "sinceScoreMs" | "scoreSoon"> => {
    const i = lastAt(scoreMs, ms);
    const inPlay = playFromMs !== null ? ms >= playFromMs : scores.length ? false : parts.startMs > 0 && ms >= parts.startMs;
    const at = i >= 0 ? scores[i] : begunBefore && inPlay ? scores[0] : null;
    const c = lastAt(changeMs, ms);
    const next = changeMs[c + 1];
    return {
      inPlay,
      period: at ? at.period : null,
      margin: at ? (side === "away" ? at.away - at.home : at.home - at.away) : null,
      sinceScoreMs: c >= 0 ? ms - changeMs[c] : null,
      scoreSoon: next !== undefined && next - ms <= CARD_SCORE_SOON_MS ? true : ms + CARD_SCORE_SOON_MS <= endMs ? false : null,
    };
  };
  const fillOf = (f: PlayFill | "gone" | "unknown"): PlayFill | "gone" | "unknown" => (typeof f === "object" ? { cost: f.cost, qty: f.qty, toFair: [...f.toFair], toExit: [...f.toExit] } : f);
  const rowOf = (s: PlaySignal, sent: PlayGradedSignal | null): CardSignal => ({
    origin: sent ? "sent" : "found",
    id: sent ? sent.id : null,
    ms: s.ms,
    venue: s.venue,
    side: s.side,
    kind: s.kind,
    tradable: can.has(s.venue),
    ask: s.ask,
    cost: s.cost,
    fair: s.fair,
    edge: s.edge,
    usd: sent ? sent.take.usd : s.edge * s.askQty,
    book: sent ? sent.take.book : false,
    heardBy: sent ? sent.heardBy : null,
    lifeMs: s.lifeMs,
    gapMs: s.needMs,
    fills: s.fills.map(fillOf),
    held: sent?.held ? { ...sent.held } : null,
    ...stateAt(s.ms, s.side),
  });
  const stood = parts.locks.filter((l) => l.stood);
  const keyDate = (head?.key ?? "").split(":")[3] ?? "";
  return {
    v: PLAY_CARD_VERSION,
    key: parts.key,
    league: head?.league || parts.key.split(":")[0] || "",
    date: A_DATE.test(keyDate) ? keyDate : cardDate(parts.startMs || parts.fromMs),
    game: parts.label,
    away: head?.awayCode ?? "",
    home: head?.homeCode ?? "",
    startMs: parts.startMs,
    fromMs: parts.fromMs,
    toMs: parts.toMs,
    begunMs,
    begunBefore,
    winner,
    final: Boolean(last && last.status.startsWith("FINAL")),
    score: last ? { away: last.away, home: last.home, period: last.period, status: last.status } : null,
    rules: { ...rules, delaysMs: [...rules.delaysMs], horizonsMs: [...rules.horizonsMs] },
    tradable,
    file: more.file ? { bytes: more.file.bytes, mtimeMs: more.file.mtimeMs, gz: more.file.gz } : null,
    coverage: parts.coverage.map((c) => ({ venue: c.venue, how: c.how, readGapMs: c.readGapMs, usedShare: c.usedShare, ...(c.leftOut ? { leftOut: c.leftOut } : {}) })),
    counts: { sent: parts.sent.signals.length, found: parts.signals.length, gapsSent: parts.sent.locks.length, gapsFound: parts.locks.length, gapsStood: stood.length, jumps: parts.jumps.length, scoreChanges: parts.scoreChanges },
    notes,
    ref: parts.ref ?? null,
    fair: parts.fair ?? null,
    signals: [...parts.sent.signals.map((s) => rowOf(s, s)), ...parts.signals.map((s) => rowOf(s, null))],
    gaps: [
      ...parts.sent.locks.map((l): CardGap => ({ origin: "sent", id: l.id, ms: l.openMs, away: l.away, home: l.home, tradable: can.has(l.away) && can.has(l.home), edge: l.edge, peak: l.peak, qty: l.qty, lifeMs: l.lifeMs, gapMs: l.needMs, stood: l.stood, openEnded: l.openEnded, heardBy: l.heardBy, after: l.after.map((a) => (a ? { edge: a.edge, qty: a.qty } : null)) })),
      ...stood.map((l): CardGap => ({ origin: "found", id: null, ms: l.openMs, away: l.away, home: l.home, tradable: can.has(l.away) && can.has(l.home), edge: l.edge, peak: l.peak, qty: l.qty, lifeMs: l.lifeMs, gapMs: l.needMs, stood: l.stood, openEnded: l.openEnded, heardBy: null, after: l.after.map((a) => (a ? { edge: a.edge, qty: a.qty } : null)) })),
    ],
    jumps: parts.jumps.map((j): CardJump => ({ ms: j.ms, fromCents: j.fromCents, toCents: j.toCents, order: j.order.map((o) => ({ venue: o.venue, ms: o.ms, readGapMs: o.readGapMs })), ...(j.score ? { score: { ...j.score } } : {}) })),
  };
}

// ---------------------------------------------------------------------------
// the card as a file
// ---------------------------------------------------------------------------

/**
 * PACKED: the order of a row's values in the file. A venue is its letter in the record
 * (playRecord.ts: k p n x c), a side "a" or "h", a kind "s" or "m", an origin "s" or "f", yes
 * and no 1 and 0.
 *   signals  [origin, id, ms, venue, side, kind, tradable, ask, cost, fair, edge, usd, book,
 *             heardBy, lifeMs, gapMs, fills, held, inPlay, period, margin, sinceScoreMs,
 *             scoreSoon]
 *            fills: one for each delay. null not known, 0 gone, else
 *                   [cost, qty, toFair at each horizon..., toExit at each horizon...]
 *            held:  null, or [delayMs, cost, qty, close, result]
 *   gaps     [origin, id, ms, away, home, tradable, edge, peak, qty, lifeMs, gapMs, stood,
 *             openEnded, heardBy, after]     after: one for each delay, null or [edge, qty]
 *   jumps    [ms, fromCents, toCents, order, score]
 *            order: [venue, ms, readGapMs] for each venue, earliest first
 *            score: null, or [away, home, note, boardLagMs]
 */
type Packed = unknown[];
const VENUE_OF = new Map<string, Venue>(VENUES.map((v) => [VENUE_CODE[v], v]));
const bit = (x: boolean | null): number | null => (x === null ? null : x ? 1 : 0);

const packSignal = (s: CardSignal): Packed => [
  s.origin === "sent" ? "s" : "f",
  s.id,
  s.ms,
  VENUE_CODE[s.venue],
  s.side === "away" ? "a" : "h",
  s.kind === "stale" ? "s" : "m",
  bit(s.tradable),
  s.ask,
  s.cost,
  s.fair,
  s.edge,
  s.usd,
  bit(s.book),
  s.heardBy,
  s.lifeMs,
  s.gapMs,
  s.fills.map((f) => (f === "unknown" ? null : f === "gone" ? 0 : [f.cost, f.qty, ...f.toFair, ...f.toExit])),
  s.held ? [s.held.delayMs, s.held.cost, s.held.qty, s.held.close, s.held.result] : null,
  bit(s.inPlay),
  s.period,
  s.margin,
  s.sinceScoreMs,
  bit(s.scoreSoon),
];
const packGap = (g: CardGap): Packed => [g.origin === "sent" ? "s" : "f", g.id, g.ms, VENUE_CODE[g.away], VENUE_CODE[g.home], bit(g.tradable), g.edge, g.peak, g.qty, g.lifeMs, g.gapMs, bit(g.stood), bit(g.openEnded), g.heardBy, g.after.map((a) => (a ? [a.edge, a.qty] : null))];
const packJump = (j: CardJump): Packed => [j.ms, j.fromCents, j.toCents, j.order.map((o) => [VENUE_CODE[o.venue], o.ms, o.readGapMs]), j.score ? [j.score.away, j.score.home, j.score.note, j.score.boardLagMs] : null];

/** The card as its file holds it (PACKED): one JSON object, a row of each list a line. */
export function cardText(card: PlayCard): string {
  const { signals, gaps, jumps, ...head } = card;
  const rows = (list: Packed[]): string => (list.length ? `[\n${list.map((r) => JSON.stringify(r)).join(",\n")}\n]` : "[]");
  return `${JSON.stringify(head).slice(0, -1)},\n"signals":${rows(signals.map(packSignal))},\n"gaps":${rows(gaps.map(packGap))},\n"jumps":${rows(jumps.map(packJump))}}\n`;
}

/** A row that is not what PACKED says is the whole card unreadable: thrown here, null from cardFrom. */
function packedRow(x: unknown, length: number): Packed {
  if (!Array.isArray(x) || x.length !== length) throw new Error("a row of another shape");
  return x;
}
const num = (x: unknown): number => {
  if (typeof x !== "number" || !Number.isFinite(x)) throw new Error("not a number");
  return x;
};
const numOrNull = (x: unknown): number | null => (x === null ? null : num(x));
const venueOf = (x: unknown): Venue => {
  const v = VENUE_OF.get(String(x));
  if (!v) throw new Error("not a venue");
  return v;
};
const yes = (x: unknown): boolean => x === 1;
const lists = (x: unknown, names: string[]): boolean => !!x && typeof x === "object" && names.every((n) => Array.isArray((x as Record<string, unknown>)[n]));
/** the books of a card and its fair prices tested: none, or the lists and the rules the sums read */
const refOk = (x: unknown): boolean => x === null || x === undefined || lists(x, ["books", "jumps", "offs", "usual"]);
const fairOk = (x: unknown): boolean => x === null || x === undefined || (lists(x, ["cells", "results", "trades"]) && lists((x as PlayFairParts).rules, ["horizonsMs", "delaysMs", "markHorizonsMs"]) && typeof (x as PlayFairParts).moments?.play === "number" && typeof (x as PlayFairParts).moments?.before === "number");

/** A card from its file's text; null when it is not a card of this version or cannot be read. */
export function cardFrom(text: string): PlayCard | null {
  try {
    const raw = JSON.parse(text) as Partial<Omit<PlayCard, "signals" | "gaps" | "jumps">> & { signals?: unknown; gaps?: unknown; jumps?: unknown };
    if (!raw || typeof raw !== "object" || raw.v !== PLAY_CARD_VERSION || typeof raw.key !== "string" || !raw.rules || !Array.isArray(raw.rules.delaysMs) || !Array.isArray(raw.rules.horizonsMs) || !Array.isArray(raw.tradable) || !Array.isArray(raw.coverage) || !raw.counts) return null;
    if (!Array.isArray(raw.signals) || !Array.isArray(raw.gaps) || !Array.isArray(raw.jumps)) return null;
    if (!refOk(raw.ref) || !fairOk(raw.fair)) return null;
    // what the sum reads of the head without looking twice
    if (typeof raw.league !== "string" || typeof raw.date !== "string" || !A_DATE.test(raw.date) || (raw.winner !== null && raw.winner !== "away" && raw.winner !== "home") || typeof raw.rules.size !== "number" || typeof raw.counts.gapsSent !== "number" || typeof raw.counts.gapsStood !== "number") return null;
    const delays = raw.rules.delaysMs.length;
    const horizons = raw.rules.horizonsMs.length;
    const signals = raw.signals.map((x): CardSignal => {
      const r = packedRow(x, 23);
      const held = r[17] === null ? null : packedRow(r[17], 5);
      return {
        origin: r[0] === "s" ? "sent" : "found",
        id: r[1] === null ? null : String(r[1]),
        ms: num(r[2]),
        venue: venueOf(r[3]),
        side: r[4] === "a" ? "away" : "home",
        kind: r[5] === "s" ? "stale" : "moved",
        tradable: yes(r[6]),
        ask: num(r[7]),
        cost: num(r[8]),
        fair: num(r[9]),
        edge: num(r[10]),
        usd: num(r[11]),
        book: yes(r[12]),
        heardBy: numOrNull(r[13]),
        lifeMs: num(r[14]),
        gapMs: num(r[15]),
        fills: packedRow(r[16], delays).map((f): PlayFill | "gone" | "unknown" => {
          if (f === null) return "unknown";
          if (f === 0) return "gone";
          const p = packedRow(f, 2 + 2 * horizons);
          return { cost: num(p[0]), qty: num(p[1]), toFair: p.slice(2, 2 + horizons).map(numOrNull), toExit: p.slice(2 + horizons).map(numOrNull) };
        }),
        held: held ? { delayMs: num(held[0]), cost: num(held[1]), qty: num(held[2]), close: numOrNull(held[3]), result: numOrNull(held[4]) } : null,
        inPlay: yes(r[18]),
        period: numOrNull(r[19]),
        margin: numOrNull(r[20]),
        sinceScoreMs: numOrNull(r[21]),
        scoreSoon: r[22] === null ? null : yes(r[22]),
      };
    });
    const gaps = raw.gaps.map((x): CardGap => {
      const r = packedRow(x, 15);
      return {
        origin: r[0] === "s" ? "sent" : "found",
        id: r[1] === null ? null : String(r[1]),
        ms: num(r[2]),
        away: venueOf(r[3]),
        home: venueOf(r[4]),
        tradable: yes(r[5]),
        edge: num(r[6]),
        peak: num(r[7]),
        qty: num(r[8]),
        lifeMs: num(r[9]),
        gapMs: num(r[10]),
        stood: yes(r[11]),
        openEnded: yes(r[12]),
        heardBy: numOrNull(r[13]),
        after: packedRow(r[14], delays).map((a) => {
          if (a === null) return null;
          const p = packedRow(a, 2);
          return { edge: num(p[0]), qty: num(p[1]) };
        }),
      };
    });
    const jumps = raw.jumps.map((x): CardJump => {
      const r = packedRow(x, 5);
      if (!Array.isArray(r[3])) throw new Error("a jump with no order");
      const score = r[4] === null ? null : packedRow(r[4], 4);
      return {
        ms: num(r[0]),
        fromCents: num(r[1]),
        toCents: num(r[2]),
        order: r[3].map((o) => {
          const p = packedRow(o, 3);
          return { venue: venueOf(p[0]), ms: num(p[1]), readGapMs: num(p[2]) };
        }),
        ...(score ? { score: { away: num(score[0]), home: num(score[1]), note: String(score[2] ?? ""), boardLagMs: num(score[3]) } } : {}),
      };
    });
    return { ...(raw as Omit<PlayCard, "signals" | "gaps" | "jumps">), ref: raw.ref ?? null, fair: raw.fair ?? null, signals, gaps, jumps };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// the sum
// ---------------------------------------------------------------------------

/** What a cell stands on: whether there are enough marked fills (or nights) to read it. */
export type CardSample = "too few to read" | "enough to read";

/** One count of signals and what they were worth, at the one way of counting a signal the header states. */
export interface CardCell {
  signals: number;
  /** those whose venue had been read again by some delay */
  known: number;
  /** of those, the offer was still there at the soonest delay known */
  filled: number;
  /** filled over known */
  filledShare: number | null;
  /** fills with a mark at the second horizon: what the mean and its errors stand on */
  marked: number;
  /** the mean mark, its standard deviation and its standard error, cents a contract */
  meanCents: number | null;
  sdCents: number | null;
  seCents: number | null;
  /** the mean over its standard error; null when the error is nothing or not known */
  meanOverSe: number | null;
  /** the share of marked fills ahead */
  aheadShare: number | null;
  /** dollars at the mark, `size` contracts a fill or what the offer held */
  usd: number;
  /** leaving on the venue's own bid less its fee at the last horizon */
  exit: { count: number; meanCents: number | null; seCents: number | null };
  /** sent signals only: against the middle of every venue as the game began, for those sent before it */
  close?: { count: number; meanCents: number | null; seCents: number | null };
  /** against what the contract paid, in games with a winner */
  result: { count: number; meanCents: number | null; seCents: number | null; usd: number };
  /** "too few to read" under CARD_FEW_FILLS marked fills */
  sample: CardSample;
}

export interface CardRow extends CardCell {
  key: string;
  label: string;
}

export const CARD_SPLITS = ["league", "kind", "venue", "edge", "phase", "period", "margin", "fair", "scoreSoon", "kindByEdge"] as const;
export type CardSplit = (typeof CARD_SPLITS)[number];

export interface CardNight {
  date: string;
  games: number;
  signals: number;
  fills: number;
  /** dollars at the mark */
  usd: number;
  /** dollars at the result; null when no game of the night has a winner in its card */
  resultUsd: number | null;
}

/** The nights of a count: return against its swings, a night at a time. */
export interface CardNights {
  rows: CardNight[];
  count: number;
  /** dollars at the mark: the mean night, the standard deviation of a night, and the one over the other */
  meanNightUsd: number | null;
  sdOfANightUsd: number | null;
  meanNightOverSdOfANight: number | null;
  /** the same at the result, over the nights that have one */
  atResult: { nights: number; meanNightUsd: number | null; sdOfANightUsd: number | null; meanNightOverSdOfANight: number | null };
  /** "too few to read" under CARD_FEW_NIGHTS nights */
  sample: CardSample;
}

export interface CardThresholdRow {
  signals: number;
  /** marked fills */
  fills: number;
  meanCents: number | null;
  seCents: number | null;
}

/** What taking only the larger signals would have marked, and a line of advice for a person. */
export interface CardThresholds {
  byEdge: Array<CardThresholdRow & { atLeastCents: number }>;
  edgeAdvice: string;
  byUsd: Array<CardThresholdRow & { atLeastUsd: number }>;
  usdAdvice: string;
}

export interface CardGroup {
  total: CardCell;
  splits: Record<CardSplit, CardRow[]>;
  nights: CardNights;
  thresholds: Record<"stale" | "moved", CardThresholds>;
}

export type CardJumpTable = PlaySummary["jumps"];

export interface PlayScorecard {
  /** cards added up: one a game */
  games: number;
  nights: number;
  from: string | null;
  to: string | null;
  leagues: Array<{ league: string; games: number }>;
  /** the one way a signal is counted, and where a margin is cut, in words */
  counting: string;
  marginCuts: string;
  /** the rules most of the cards were graded under, and how many were graded under others */
  rules: PlayRules | null;
  tradable: Venue[];
  otherRules: number;
  signals: { sent: number; found: number };
  gaps: { sent: number; foundThatStood: number };
  /** what the live engine sent, and what the replay finds: on the venues an order can be placed on, and on every venue */
  sent: { tradable: CardGroup; all: CardGroup };
  found: { tradable: CardGroup; all: CardGroup };
  first: { all: CardJumpTable; byLeague: Array<{ league: string; games: number; jumps: CardJumpTable }> };
  /** the sportsbooks beside the venues, and the fair prices tested, over every card added up: the tables the replay's summary makes of the games on the disk */
  books: PlayRefSum;
  fair: PlayFairSum;
  notes: string[];
}

const centsOf = (units: number | null): number | null => (units === null ? null : Math.round(units) / 100);
const usdOf = (micro: number): number => Math.round(micro / 10_000) / 100;
const round = (x: number, digits: number): number => Math.round(x * 10 ** digits) / 10 ** digits;

/** A mean and a spread kept as the values go by, so a season is added up without being held. */
class Moments {
  n = 0;
  private at = 0;
  private spread = 0;
  add(x: number): void {
    this.n += 1;
    const d = x - this.at;
    this.at += d / this.n;
    this.spread += d * (x - this.at);
  }
  get mean(): number | null {
    return this.n ? this.at : null;
  }
  /** the standard deviation, of a sample: over one less than the count */
  get sd(): number | null {
    return this.n > 1 ? Math.sqrt(this.spread / (this.n - 1)) : null;
  }
  get se(): number | null {
    const sd = this.sd;
    return sd === null ? null : sd / Math.sqrt(this.n);
  }
}

/** The middle of many whole numbers without keeping each: how often each was seen. */
class Tally {
  private n = 0;
  private readonly seen = new Map<number, number>();
  add(x: number): void {
    this.n += 1;
    this.seen.set(x, (this.seen.get(x) ?? 0) + 1);
  }
  /** as playReplay's median: the middle one, or the mean of the middle two */
  median(): number | null {
    if (!this.n) return null;
    const values = [...this.seen.keys()].sort((a, b) => a - b);
    const want = [(this.n - 1) >> 1, this.n >> 1];
    const got: number[] = [];
    let before = 0;
    for (const v of values) {
      const upTo = before + (this.seen.get(v) as number);
      for (const w of want) if (w >= before && w < upTo) got.push(v);
      before = upTo;
      if (got.length === 2) break;
    }
    return (got[0] + got[1]) / 2;
  }
}

interface Acc {
  signals: number;
  known: number;
  filled: number;
  mark: Moments;
  ahead: number;
  micro: number;
  exit: Moments;
  close: Moments;
  result: Moments;
  resultMicro: number;
}
const newAcc = (): Acc => ({ signals: 0, known: 0, filled: 0, mark: new Moments(), ahead: 0, micro: 0, exit: new Moments(), close: new Moments(), result: new Moments(), resultMicro: 0 });

/** A signal as the sum counts it: bought at the soonest delay the record can speak for. */
export interface CardCounted {
  row: CardSignal;
  known: boolean;
  filled: boolean;
  /** hundredths of a contract the dollars are counted on */
  qty: number;
  mark: number | null;
  exit: number | null;
  close: number | null;
  result: number | null;
}

/** One signal counted the one way (the header's THE SUM). Exported for a reader that wants the same count of a single row. */
export function countSignal(card: Pick<PlayCard, "rules" | "winner">, row: CardSignal): CardCounted {
  const d = row.fills.findIndex((f) => f !== "unknown");
  const fill = d < 0 ? null : row.fills[d];
  if (!fill || typeof fill !== "object") return { row, known: d >= 0, filled: false, qty: 0, mark: null, exit: null, close: null, result: null };
  const horizons = card.rules.horizonsMs.length;
  return {
    row,
    known: true,
    filled: true,
    qty: Math.min(card.rules.size * 100, fill.qty),
    mark: fill.toFair[Math.min(1, horizons - 1)] ?? null,
    exit: fill.toExit[horizons - 1] ?? null,
    close: row.held ? row.held.close : null,
    result: card.winner === null ? null : (card.winner === row.side ? 10_000 : 0) - fill.cost,
  };
}

function addTo(a: Acc, c: CardCounted): void {
  a.signals += 1;
  if (c.known) a.known += 1;
  if (!c.filled) return;
  a.filled += 1;
  if (c.mark !== null) {
    a.mark.add(c.mark);
    if (c.mark > 0) a.ahead += 1;
    a.micro += c.mark * c.qty;
  }
  if (c.exit !== null) a.exit.add(c.exit);
  if (c.close !== null) a.close.add(c.close);
  if (c.result !== null) {
    a.result.add(c.result);
    a.resultMicro += c.result * c.qty;
  }
}

const marksOf = (m: Moments): { count: number; meanCents: number | null; seCents: number | null } => ({ count: m.n, meanCents: centsOf(m.mean), seCents: centsOf(m.se) });

function cellOf(a: Acc, sent: boolean): CardCell {
  const { mean, se } = a.mark;
  return {
    signals: a.signals,
    known: a.known,
    filled: a.filled,
    filledShare: a.known ? round(a.filled / a.known, 3) : null,
    marked: a.mark.n,
    meanCents: centsOf(mean),
    sdCents: centsOf(a.mark.sd),
    seCents: centsOf(se),
    meanOverSe: mean !== null && se !== null && se > 0 ? round(mean / se, 2) : null,
    aheadShare: a.mark.n ? round(a.ahead / a.mark.n, 3) : null,
    usd: usdOf(a.micro),
    exit: marksOf(a.exit),
    ...(sent ? { close: marksOf(a.close) } : {}),
    result: { ...marksOf(a.result), usd: usdOf(a.resultMicro) },
    sample: a.mark.n < CARD_FEW_FILLS ? "too few to read" : "enough to read",
  };
}

interface Bucket {
  key: string;
  label: string;
  /** where it stands among its split's rows */
  at: number;
}

const leagueName = (l: string): string => l.toUpperCase();
const stepOf = (steps: readonly number[], x: number): number => steps.filter((s) => x >= s).length;
const edgeBucket = (edge: number): Bucket => {
  const i = stepOf(CARD_EDGE_STEPS, edge / 100);
  const last = CARD_EDGE_STEPS.length;
  return { key: i === 0 ? `under${CARD_EDGE_STEPS[0]}` : `from${CARD_EDGE_STEPS[i - 1]}`, label: i === 0 ? `under ${CARD_EDGE_STEPS[0]} cent` : i === last ? `${CARD_EDGE_STEPS[last - 1]} cents and over` : `${CARD_EDGE_STEPS[i - 1]} to ${CARD_EDGE_STEPS[i]} cents`, at: i };
};
const fairBucket = (fair: number): Bucket => {
  const i = stepOf(CARD_FAIR_STEPS, fair / 100);
  const last = CARD_FAIR_STEPS.length;
  return { key: i === 0 ? `under${CARD_FAIR_STEPS[0]}` : `from${CARD_FAIR_STEPS[i - 1]}`, label: i === 0 ? `under ${CARD_FAIR_STEPS[0]} cents` : i === last ? `${CARD_FAIR_STEPS[last - 1]} cents and over` : `${CARD_FAIR_STEPS[i - 1]} to ${CARD_FAIR_STEPS[i]} cents`, at: i };
};
const BEFORE: Bucket = { key: "before", label: "before the start", at: -1 };
const KIND: Record<"stale" | "moved", Bucket> = { stale: { key: "stale", label: "stale: the others moved and this offer stayed", at: 0 }, moved: { key: "moved", label: "moved: its own offer came down", at: 1 } };

/** The least margin that is "a lot" in a league. */
export const marginALot = (league: string): number => CARD_MARGIN_A_LOT[league.toLowerCase()] ?? CARD_MARGIN_A_LOT_ELSE;

function marginBucket(league: string, row: CardSignal): Bucket {
  if (!row.inPlay) return BEFORE;
  const m = row.margin;
  if (m === null) return { key: "unknown", label: "not known: no score had been read", at: 9 };
  if (m === 0) return { key: "level", label: "level", at: 2 };
  const lot = Math.abs(m) >= marginALot(league);
  if (m > 0) return lot ? { key: "aheadLot", label: "ahead by a lot", at: 4 } : { key: "aheadLittle", label: "ahead by a little", at: 3 };
  return lot ? { key: "behindLot", label: "behind by a lot", at: 0 } : { key: "behindLittle", label: "behind by a little", at: 1 };
}

function bucketsOf(league: string, row: CardSignal): Record<CardSplit, Bucket> {
  const edge = edgeBucket(row.edge);
  return {
    league: { key: league, label: leagueName(league), at: 0 },
    kind: KIND[row.kind],
    venue: { key: row.venue, label: VENUE_NAME[row.venue], at: VENUES.indexOf(row.venue) },
    edge,
    phase: row.inPlay ? { key: "play", label: "in play", at: 0 } : BEFORE,
    period: !row.inPlay ? BEFORE : row.period === null ? { key: "unknown", label: "not known: no score had been read", at: 99 } : { key: `p${row.period}`, label: `period ${row.period}`, at: row.period },
    margin: marginBucket(league, row),
    fair: fairBucket(row.fair),
    scoreSoon: !row.inPlay
      ? BEFORE
      : row.scoreSoon === null
        ? { key: "unknown", label: "not known: the record ended first", at: 9 }
        : row.scoreSoon
          ? { key: "ahead", label: `a score was shown within ${CARD_SCORE_SOON_MS / 1000} seconds after`, at: 0 }
          : { key: "not", label: `no score was shown within ${CARD_SCORE_SOON_MS / 1000} seconds after`, at: 1 },
    kindByEdge: { key: `${row.kind}|${edge.key}`, label: `${row.kind}, ${edge.label}`, at: KIND[row.kind].at * 10 + edge.at },
  };
}

interface NightAcc {
  signals: number;
  fills: number;
  micro: number;
  resultMicro: number;
}
interface StepAcc {
  signals: number;
  mark: Moments;
}
interface GroupAcc {
  sent: boolean;
  total: Acc;
  splits: Record<CardSplit, Map<string, { bucket: Bucket; acc: Acc }>>;
  nights: Map<string, NightAcc>;
  steps: Record<"stale" | "moved", { edge: StepAcc[]; usd: StepAcc[] }>;
}
const newSteps = (n: number): StepAcc[] => Array.from({ length: n }, () => ({ signals: 0, mark: new Moments() }));
const newGroup = (sent: boolean): GroupAcc => ({
  sent,
  total: newAcc(),
  splits: Object.fromEntries(CARD_SPLITS.map((s) => [s, new Map()])) as GroupAcc["splits"],
  nights: new Map(),
  steps: { stale: { edge: newSteps(CARD_EDGE_STEPS.length), usd: newSteps(CARD_USD_STEPS.length) }, moved: { edge: newSteps(CARD_EDGE_STEPS.length), usd: newSteps(CARD_USD_STEPS.length) } },
});

function addToGroup(g: GroupAcc, date: string, buckets: Record<CardSplit, Bucket>, c: CardCounted): void {
  addTo(g.total, c);
  for (const split of CARD_SPLITS) {
    const b = buckets[split];
    let cell = g.splits[split].get(b.key);
    if (!cell) {
      cell = { bucket: b, acc: newAcc() };
      g.splits[split].set(b.key, cell);
    }
    addTo(cell.acc, c);
  }
  let night = g.nights.get(date);
  if (!night) {
    night = { signals: 0, fills: 0, micro: 0, resultMicro: 0 };
    g.nights.set(date, night);
  }
  night.signals += 1;
  if (c.filled) night.fills += 1;
  if (c.mark !== null) night.micro += c.mark * c.qty;
  if (c.result !== null) night.resultMicro += c.result * c.qty;
  const steps = g.steps[c.row.kind];
  const take = (list: StepAcc[], at: readonly number[], x: number): void => {
    for (let i = 0; i < at.length; i += 1) {
      if (x < at[i]) break;
      list[i].signals += 1;
      if (c.mark !== null) list[i].mark.add(c.mark);
    }
  };
  take(steps.edge, CARD_EDGE_STEPS, c.row.edge / 100);
  take(steps.usd, CARD_USD_STEPS, c.row.usd / 1_000_000);
}

/** The mean of a night, the deviation of a night, and the one over the other; of micro-dollars, given in dollars. */
function swingOf(micros: number[]): { nights: number; meanNightUsd: number | null; sdOfANightUsd: number | null; meanNightOverSdOfANight: number | null } {
  const m = new Moments();
  for (const x of micros) m.add(x);
  const { mean, sd } = m;
  return { nights: m.n, meanNightUsd: mean === null ? null : usdOf(mean), sdOfANightUsd: sd === null ? null : usdOf(sd), meanNightOverSdOfANight: mean !== null && sd !== null && sd > 0 ? round(mean / sd, 2) : null };
}

/**
 * The least threshold at which the mean mark is above nothing by CARD_ADVICE_ERRORS standard
 * errors on CARD_ADVICE_FILLS marked fills or more, in words; "not yet" and why when there is
 * none. Words for a person: nothing reads them to set a rule.
 */
function adviceOf(steps: StepAcc[], what: (i: number) => string, noun: string): string {
  const i = steps.findIndex((s) => s.mark.n >= CARD_ADVICE_FILLS && s.mark.mean !== null && s.mark.se !== null && s.mark.mean > CARD_ADVICE_ERRORS * s.mark.se);
  if (i >= 0) {
    const m = steps[i].mark;
    return `${what(i)}: the mean mark is +${(centsOf(m.mean) as number).toFixed(2)} cents on ${m.n} fills, standard error ${(centsOf(m.se) as number).toFixed(2)} cents`;
  }
  // the first step takes every signal the later ones do
  const most = steps[0]?.mark.n ?? 0;
  return most < CARD_ADVICE_FILLS ? `not yet: ${most} fill${most === 1 ? "" : "s"} so far, and ${CARD_ADVICE_FILLS} are needed` : `not yet: ${most} fills so far, and at no ${noun} is the mean mark above nothing by ${CARD_ADVICE_ERRORS} standard errors`;
}

function thresholdsOf(steps: { edge: StepAcc[]; usd: StepAcc[] }): CardThresholds {
  const row = (s: StepAcc): CardThresholdRow => ({ signals: s.signals, fills: s.mark.n, meanCents: centsOf(s.mark.mean), seCents: centsOf(s.mark.se) });
  return {
    byEdge: steps.edge.map((s, i) => ({ atLeastCents: CARD_EDGE_STEPS[i], ...row(s) })),
    edgeAdvice: adviceOf(steps.edge, (i) => `an edge of at least ${CARD_EDGE_STEPS[i]} cent${CARD_EDGE_STEPS[i] === 1 ? "" : "s"}`, "edge"),
    byUsd: steps.usd.map((s, i) => ({ atLeastUsd: CARD_USD_STEPS[i], ...row(s) })),
    usdAdvice: adviceOf(steps.usd, (i) => `at least $${CARD_USD_STEPS[i]} on offer`, "size"),
  };
}

function groupOf(g: GroupAcc, dates: Map<string, { games: number; winners: number }>): CardGroup {
  const rows: CardNight[] = [...dates.keys()].sort().map((date) => {
    const n = g.nights.get(date);
    const of = dates.get(date) as { games: number; winners: number };
    return { date, games: of.games, signals: n?.signals ?? 0, fills: n?.fills ?? 0, usd: usdOf(n?.micro ?? 0), resultUsd: of.winners ? usdOf(n?.resultMicro ?? 0) : null };
  });
  const dated = [...dates.keys()].sort();
  const mark = swingOf(dated.map((d) => g.nights.get(d)?.micro ?? 0));
  const result = swingOf(dated.filter((d) => (dates.get(d) as { winners: number }).winners > 0).map((d) => g.nights.get(d)?.resultMicro ?? 0));
  return {
    total: cellOf(g.total, g.sent),
    splits: Object.fromEntries(
      CARD_SPLITS.map((split) => [
        split,
        [...g.splits[split].values()].sort((a, b) => a.bucket.at - b.bucket.at || (a.bucket.key < b.bucket.key ? -1 : 1)).map(({ bucket, acc }): CardRow => ({ key: bucket.key, label: bucket.label, ...cellOf(acc, g.sent) })),
      ]),
    ) as CardGroup["splits"],
    nights: { rows, count: rows.length, meanNightUsd: mark.meanNightUsd, sdOfANightUsd: mark.sdOfANightUsd, meanNightOverSdOfANight: mark.meanNightOverSdOfANight, atResult: result, sample: rows.length < CARD_FEW_NIGHTS ? "too few to read" : "enough to read" },
    thresholds: { stale: thresholdsOf(g.steps.stale), moved: thresholdsOf(g.steps.moved) },
  };
}

/** Who moved first, kept as the jumps go by: the table playReplay's summary makes, to the figure. */
class JumpAcc {
  private count = 0;
  private withScore = 0;
  private readonly board = new Tally();
  private readonly venues = new Map<Venue, { made: number; firstSeen: number; firstClear: number; behind: Tally }>();
  private readonly pairs = new Map<string, { both: number; aFirst: number; bFirst: number; lag: Tally }>();

  add(j: CardJump): void {
    /** a before b by more than b's read gap could explain */
    const clearlyBefore = (a: { ms: number }, b: { ms: number; readGapMs: number }): boolean => a.ms < b.ms - b.readGapMs;
    this.count += 1;
    if (j.score) {
      this.withScore += 1;
      this.board.add(j.score.boardLagMs);
    }
    const first = j.order[0];
    for (const o of j.order) {
      let v = this.venues.get(o.venue);
      if (!v) {
        v = { made: 0, firstSeen: 0, firstClear: 0, behind: new Tally() };
        this.venues.set(o.venue, v);
      }
      v.made += 1;
      if (first.venue === o.venue) {
        v.firstSeen += 1;
        if (j.order.slice(1).every((x) => clearlyBefore(o, x))) v.firstClear += 1;
      } else v.behind.add(o.ms - first.ms);
    }
    for (let i = 0; i < VENUES.length; i += 1) for (let k = i + 1; k < VENUES.length; k += 1) {
      const oa = j.order.find((o) => o.venue === VENUES[i]);
      const ob = j.order.find((o) => o.venue === VENUES[k]);
      if (!oa || !ob) continue;
      const id = `${i}|${k}`;
      let p = this.pairs.get(id);
      if (!p) {
        p = { both: 0, aFirst: 0, bFirst: 0, lag: new Tally() };
        this.pairs.set(id, p);
      }
      p.both += 1;
      p.lag.add(ob.ms - oa.ms);
      if (clearlyBefore(oa, ob)) p.aFirst += 1;
      else if (clearlyBefore(ob, oa)) p.bFirst += 1;
    }
  }

  table(): CardJumpTable {
    const boardMid = this.board.median();
    const pairs: CardJumpTable["pairs"] = [];
    for (let i = 0; i < VENUES.length; i += 1) for (let k = i + 1; k < VENUES.length; k += 1) {
      const p = this.pairs.get(`${i}|${k}`);
      if (p) pairs.push({ a: VENUES[i], b: VENUES[k], both: p.both, aFirst: p.aFirst, bFirst: p.bFirst, tooClose: p.both - p.aFirst - p.bFirst, bBehindAMs: p.lag.median() });
    }
    return {
      count: this.count,
      withScore: this.withScore,
      boardBehindSec: boardMid === null ? null : Math.round(boardMid / 100) / 10,
      byVenue: VENUES.filter((v) => this.venues.has(v)).map((venue) => {
        const v = this.venues.get(venue) as { made: number; firstSeen: number; firstClear: number; behind: Tally };
        return { venue, made: v.made, firstSeen: v.firstSeen, firstClear: v.firstClear, behindFirstMs: v.behind.median() };
      }),
      pairs,
    };
  }
}

const secondsOf = (ms: number): string => (ms === 0 ? "at once" : ms < 1000 ? `${ms} ms late` : `${ms / 1000} s late`);

/** The one way a signal is counted, in words, under the rules the cards were graded with. */
export function cardCounting(rules: PlayRules): string {
  const h = rules.horizonsMs;
  return `Each signal is counted once: bought at the soonest delay its venue's reads can speak for (of ${rules.delaysMs.map(secondsOf).join(", ")}), and only if the offer was still there at the price seen. Its mark is the middle of every venue ${h[Math.min(1, h.length - 1)] / 1000} seconds after the fill, less what was paid with the fee, a contract. Dollars are that mark on ${rules.size} contracts, or on what the offer held when that was less. Beside it: what leaving on the venue's own bid less its fee would have fetched ${h[h.length - 1] / 1000} seconds after.`;
}

/** Where a margin is cut, in words. */
export function cardMarginCuts(): string {
  const named = Object.entries(CARD_MARGIN_A_LOT).map(([l, n]) => `${n} or more in the ${leagueName(l)}`);
  return `The margin is the signal's own club's score less the other's, as the scoreboard showed it then. Level is no margin. A lot is ${named.join(", ")}, and ${CARD_MARGIN_A_LOT_ELSE} or more in any other league. A little is anything less.`;
}

/**
 * Add up the cards of many games (the header's THE SUM). The cards are taken one at a time
 * and none is kept, so a season of them can be handed in as they are read. `league`: only
 * the cards of that league.
 */
export function summariseCards(cards: Iterable<PlayCard>, opts: { league?: string | null } = {}): PlayScorecard {
  const groups = { sent: { tradable: newGroup(true), all: newGroup(true) }, found: { tradable: newGroup(false), all: newGroup(false) } };
  const dates = new Map<string, { games: number; winners: number }>();
  const leagues = new Map<string, { games: number; jumps: JumpAcc }>();
  const everyJump = new JumpAcc();
  const books = new RefAdder();
  const fair = new FairAdder();
  const graded = new Map<string, { count: number; rules: PlayRules; tradable: Venue[] }>();
  const only = opts.league ? opts.league.toLowerCase() : null;
  let games = 0;
  let gapsSent = 0;
  let gapsStood = 0;
  let noBoard = 0;
  const signals = { sent: 0, found: 0 };
  for (const card of cards) {
    if (only && card.league.toLowerCase() !== only) continue;
    games += 1;
    const date = dates.get(card.date) ?? { games: 0, winners: 0 };
    date.games += 1;
    if (card.winner !== null) date.winners += 1;
    dates.set(card.date, date);
    const league = leagues.get(card.league) ?? { games: 0, jumps: new JumpAcc() };
    league.games += 1;
    leagues.set(card.league, league);
    const under = `${JSON.stringify(card.rules)}|${card.tradable.join(",")}`;
    const had = graded.get(under);
    if (had) had.count += 1;
    else graded.set(under, { count: 1, rules: card.rules, tradable: card.tradable });
    if (!card.score) noBoard += 1;
    for (const row of card.signals) {
      const c = countSignal(card, row);
      const buckets = bucketsOf(card.league, row);
      signals[row.origin] += 1;
      addToGroup(groups[row.origin].all, card.date, buckets, c);
      if (row.tradable) addToGroup(groups[row.origin].tradable, card.date, buckets, c);
    }
    for (const j of card.jumps) {
      league.jumps.add(j);
      everyJump.add(j);
    }
    books.add(card);
    fair.add(card.fair);
    gapsSent += card.counts.gapsSent;
    gapsStood += card.counts.gapsStood;
  }
  const most = [...graded.values()].sort((a, b) => b.count - a.count)[0];
  const days = [...dates.keys()].sort();
  const notes: string[] = [];
  if (most && games > most.count) notes.push(`${games - most.count} of the ${games} cards were graded under other rules or another list of venues an order can be placed on than the rest: a card of a game whose file has gone cannot be made again.`);
  if (noBoard) notes.push(`${noBoard} card${noBoard === 1 ? " has" : "s have"} no scoreboard line: before the start and in play are told apart there by the scheduled start.`);
  return {
    games,
    nights: days.length,
    from: days[0] ?? null,
    to: days[days.length - 1] ?? null,
    leagues: [...leagues.keys()].sort().map((league) => ({ league, games: (leagues.get(league) as { games: number }).games })),
    counting: cardCounting(most?.rules ?? PLAY_RULES),
    marginCuts: cardMarginCuts(),
    rules: most?.rules ?? null,
    tradable: most?.tradable ?? [],
    otherRules: most ? games - most.count : 0,
    signals,
    gaps: { sent: gapsSent, foundThatStood: gapsStood },
    sent: { tradable: groupOf(groups.sent.tradable, dates), all: groupOf(groups.sent.all, dates) },
    found: { tradable: groupOf(groups.found.tradable, dates), all: groupOf(groups.found.all, dates) },
    first: { all: everyJump.table(), byLeague: [...leagues.keys()].sort().map((league) => ({ league, games: (leagues.get(league) as { games: number }).games, jumps: (leagues.get(league) as { jumps: JumpAcc }).jumps.table() })) },
    books: books.sum(),
    fair: fair.sum(),
    notes,
  };
}

// ---------------------------------------------------------------------------
// the store
// ---------------------------------------------------------------------------

export interface CardFile {
  /** the game's key as its file is named */
  name: string;
  path: string;
  bytes: number;
  mtimeMs: number;
}

const CARD_FILE = /^([A-Za-z0-9._-]+)\.card\.json$/;
/** where the cards of a play folder are kept */
export const cardsDirOf = (playDir: string): string => join(playDir, "cards");
/** the Eastern date and the league a game's file name carries; "" for one that carries none */
const dateOfName = (name: string): string => /_(\d{4}-\d{2}-\d{2})$/.exec(name)?.[1] ?? "";
const leagueOfName = (name: string): string => name.split("_")[0].toLowerCase();

/** The cards on file under a play folder, newest written first. */
export function listCardFiles(playDir: string): CardFile[] {
  const dir = cardsDirOf(playDir);
  if (!existsSync(dir)) return [];
  const out: CardFile[] = [];
  for (const file of readdirSync(dir)) {
    const m = CARD_FILE.exec(file);
    if (!m) continue;
    try {
      const st = statSync(join(dir, file));
      out.push({ name: m[1], path: join(dir, file), bytes: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // gone between the listing and the look
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * How many bytes of lines a game's file holds. A gzipped file says in its last four bytes how
 * many it held before (RFC 1952), so it is not opened up to be asked; -1 when it is too short
 * to be one.
 */
export function playFileLineBytes(f: Pick<PlayFile, "path" | "gz" | "bytes">): number {
  if (!f.gz) return f.bytes;
  const fd = openSync(f.path, "r");
  try {
    const size = fstatSync(fd).size;
    if (size < 18) return -1;
    const tail = Buffer.alloc(4);
    readSync(fd, tail, 0, 4, size - 4);
    return tail.readUInt32LE(0);
  } finally {
    closeSync(fd);
  }
}

const told = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 160);
const namesOf = (raw: string | null): string[] => (raw ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export interface CardAnswer {
  status: number;
  body: Record<string, unknown>;
}

/** What one pass of making cards did, as the keeper is told it. */
export interface CardsBuilt {
  ok: true;
  /** the cards made by this pass: the game, how long its replay and its card took, and the card's size */
  built: Array<{ game: string; tookMs: number; bytes: number; signals: number }>;
  /** finished games still with no card: left for the next pass */
  waiting: number;
  onFile: number;
  latest: { game: string; at: string } | null;
  /** what could not be carded, in words */
  failures: string[];
  /** every card on file as it stands, for the copy elsewhere */
  cards: Array<Pick<CardFile, "name" | "bytes" | "mtimeMs">>;
}

export class PlayCards {
  readonly dir: string;
  /** each game file looked at, as it stood then: whether its card was good, or why it was passed over */
  private readonly looked = new Map<string, { file: string; card: string; ok: boolean }>();
  private readonly passed = new Map<string, { file: string; why: "not over" | "failed"; said: string }>();
  private lastSum: { stamp: string; sum: ReturnType<PlayCards["sum"]> } | null = null;

  /**
   * `playDir`: the record's folder; the cards are kept under it, in cards/. `budgetMs` and
   * `clock`: how long one pass or request makes cards for, and the clock that is read by
   * (a test's).
   */
  constructor(
    private readonly playDir: string,
    private readonly more: { budgetMs?: number; clock?: () => number } = {},
  ) {
    this.dir = cardsDirOf(playDir);
  }

  pathOf(name: string): string {
    return join(this.dir, `${name}.card.json`);
  }

  /** One game's card from its file; null when there is none or it cannot be read. */
  read(name: string): PlayCard | null {
    try {
      return cardFrom(readFileSync(this.pathOf(name), "utf8"));
    } catch {
      return null;
    }
  }

  /** A card written whole: to a temporary file first, then renamed over the old one. Its size in bytes. */
  write(name: string, card: PlayCard): number {
    mkdirSync(this.dir, { recursive: true });
    const text = cardText(card);
    const path = this.pathOf(name);
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
    // what was known of the card before is of another card
    this.looked.delete(name);
    return Buffer.byteLength(text);
  }

  /** Is there a card of this game made from its file as it stands, under today's rules and for these venues. */
  private upToDate(f: PlayFile, tradable: readonly Venue[]): boolean {
    let card = "";
    try {
      const st = statSync(this.pathOf(f.name));
      card = `${st.size}|${st.mtimeMs}|${tradable.join(",")}`;
    } catch {
      return false;
    }
    const file = `${f.gz ? 1 : 0}|${f.bytes}|${f.mtimeMs}`;
    const had = this.looked.get(f.name);
    if (had && had.file === file && had.card === card) return had.ok;
    const made = this.read(f.name);
    const stamp = made?.file;
    let ok = false;
    try {
      const lines = playFileLineBytes(f);
      // The same bytes of lines, and either the same file untouched or the same file since
      // gzipped. A file holding fewer lines than the card was made from is a piece of the
      // game written after the rest was gzipped: the card of the whole game stands.
      ok = Boolean(made && stamp && JSON.stringify(made.rules) === JSON.stringify(PLAY_RULES) && made.tradable.join(",") === tradable.join(",") && (stamp.bytes === lines ? (stamp.gz === f.gz ? stamp.mtimeMs === f.mtimeMs : f.gz) : lines >= 0 && stamp.bytes > lines));
    } catch {
      // the file went between the listing and the look: there is nothing to card
      return true;
    }
    this.looked.set(f.name, { file, card, ok });
    return ok;
  }

  /** The games not being read that have no card of them as they stand, oldest written first; those already looked at and passed over as they stand are left out. */
  private due(files: PlayFile[], open: ReadonlySet<string>, tradable: readonly Venue[], nowMs: number): PlayFile[] {
    return files
      .filter((f) => {
        if (open.has(f.name) || this.upToDate(f, tradable)) return false;
        const p = this.passed.get(f.name);
        if (!p || p.file !== `${f.gz ? 1 : 0}|${f.bytes}|${f.mtimeMs}`) return true;
        // not over when it was looked at: it is over once it has not been written for an hour
        return p.why === "not over" && nowMs - f.mtimeMs >= PLAY_CLOSED_AFTER_MS;
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
  }

  /**
   * Give each finished game that has none a card: `most` games at the most, and for no longer
   * than the budget (one game is always worked). `open`: the file names of the games being
   * read now, which are left. Never throws: a game that cannot be carded is said in words.
   */
  async build(files: PlayFile[], opts: { open?: ReadonlySet<string>; tradable?: readonly Venue[]; nowMs: number; most?: number }): Promise<CardsBuilt> {
    const clock = this.more.clock ?? Date.now;
    const budgetMs = this.more.budgetMs ?? PLAY_CARD_BUDGET_MS;
    const tradable = VENUES.filter((v) => (opts.tradable ?? PLAY_TRADABLE).includes(v));
    const most = opts.most ?? Infinity;
    const began = clock();
    // a game whose file has gone is not held on to: its card stands, and there is nothing more to say of it
    const names = new Set(files.map((f) => f.name));
    for (const name of [...this.passed.keys()]) if (!names.has(name)) this.passed.delete(name);
    for (const name of [...this.looked.keys()]) if (!names.has(name)) this.looked.delete(name);
    const built: CardsBuilt["built"] = [];
    let worked = 0;
    let waiting = 0;
    for (const f of this.due(files, opts.open ?? new Set(), tradable, opts.nowMs)) {
      if (built.length >= most || (worked > 0 && clock() - began >= budgetMs)) {
        waiting += 1;
        continue;
      }
      worked += 1;
      const file = `${f.gz ? 1 : 0}|${f.bytes}|${f.mtimeMs}`;
      const t0 = Date.now();
      try {
        const game = readPlayFile(f);
        if (!game) continue;
        if (!game.head) throw new Error("its file has no head line, so there is no saying which game it is");
        const board = game.scores.reduce<{ ms: number; status: string } | null>((at, s) => (at && at.ms > s.ms ? at : s), null);
        // not over: written inside the hour and not called final, or not yet started at all (a game let go in its
        // time ahead, whose file has been quiet since: it is added to when the game is played)
        if ((opts.nowMs - f.mtimeMs < PLAY_CLOSED_AFTER_MS && !board?.status.startsWith("FINAL")) || game.head.startMs > opts.nowMs) {
          this.passed.set(f.name, { file, why: "not over", said: "" });
          continue;
        }
        const card = cardOf(game, playWhole(game, PLAY_RULES), PLAY_RULES, { tradable, file: { bytes: playFileLineBytes(f), mtimeMs: f.mtimeMs, gz: f.gz } });
        const bytes = this.write(f.name, card);
        this.passed.delete(f.name);
        built.push({ game: f.name, tookMs: Date.now() - t0, bytes, signals: card.signals.length });
      } catch (err) {
        this.passed.set(f.name, { file, why: "failed", said: `${f.name}: ${told(err)}` });
      }
      // a game is megabytes of lines: the loop is given back between games
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const cards = listCardFiles(this.playDir);
    return {
      ok: true,
      built,
      waiting,
      onFile: cards.length,
      latest: cards.length ? { game: cards[0].name, at: new Date(cards[0].mtimeMs).toISOString() } : null,
      failures: [...this.passed.values()].filter((p) => p.why === "failed").map((p) => p.said),
      cards: cards.map((c) => ({ name: c.name, bytes: c.bytes, mtimeMs: c.mtimeMs })),
    };
  }

  /**
   * The cards of the last `days` Eastern dates, today's among them, added up; `league` for one
   * league's alone. Read from the cards and nothing else: each is read, added and let go.
   */
  sum(opts: { days: number; league?: string | null; nowMs: number }): { scorecard: PlayScorecard; games: Array<Record<string, unknown>>; unread: number } {
    const from = cardDate(opts.nowMs - (opts.days - 1) * 86_400_000);
    const league = opts.league ? opts.league.toLowerCase() : null;
    const files = listCardFiles(this.playDir).filter((c) => dateOfName(c.name) >= from && (!league || leagueOfName(c.name) === league));
    const games: Array<Record<string, unknown> & { toMs: number }> = [];
    let unread = 0;
    const read = this.read.bind(this);
    function* each(): Generator<PlayCard> {
      for (const f of files) {
        const card = read(f.name);
        if (!card) {
          unread += 1;
          continue;
        }
        games.push({ key: card.key, date: card.date, game: card.game, league: card.league, away: card.away, home: card.home, final: card.final, winner: card.winner, score: card.score, sent: card.counts.sent, found: card.counts.found, gapsThatStood: card.counts.gapsStood, jumps: card.counts.jumps, toMs: card.toMs });
        yield card;
      }
    }
    const scorecard = summariseCards(each(), { league });
    return { scorecard, games: games.sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.toMs - a.toMs).slice(0, PLAY_CARD_CAPS.gamesListed).map(({ toMs: _toMs, ...g }) => g), unread };
  }

  /**
   * `/api/play/cards/build`: one pass of making cards, for the keeper's housekeeping.
   * `/api/play/scorecard?days=&league=`: the cards added up, after the finished games that
   * have none are given one, inside the budget. `files` is the record's folder as just
   * listed. `open` names the games being read now and `tradable` the venues an order can be
   * placed on: both are the host's word, put there by the pages (playService.ts).
   */
  async answer(path: string, params: URLSearchParams, files: PlayFile[], nowMs: number): Promise<CardAnswer> {
    const refuse = (status: number, error: string): CardAnswer => ({ status, body: { ok: false, error } });
    const open = new Set(namesOf(params.get("open")));
    const named = namesOf(params.get("tradable"));
    const tradable = named.length ? VENUES.filter((v) => named.includes(v)) : [...PLAY_TRADABLE];
    if (path === PLAY_CARD_PATHS.build) {
      const most = Number(params.get("most"));
      return { status: 200, body: { ...(await this.build(files, { open, tradable, nowMs, most: Number.isInteger(most) && most > 0 ? most : PLAY_CARDS_A_PASS })) } };
    }
    const days = params.get("days") === null ? PLAY_CARD_CAPS.days : Number(params.get("days"));
    if (!Number.isInteger(days) || days <= 0 || days > PLAY_CARD_CAPS.maxDays) return refuse(400, `days must be a whole number above 0 and at most ${PLAY_CARD_CAPS.maxDays}.`);
    const league = params.get("league");
    if (league !== null && !/^[A-Za-z0-9]{1,12}$/.test(league)) return refuse(400, "league must be a league's short name, as nba or nhl.");
    const made = await this.build(files, { open, tradable, nowMs });
    const leftOut = [
      made.waiting ? `${made.waiting} finished ${made.waiting === 1 ? "game has" : "games have"} no card yet and ${made.waiting === 1 ? "is" : "are"} not in these figures: a request makes cards for ${Math.round((this.more.budgetMs ?? PLAY_CARD_BUDGET_MS) / 1000)} seconds and keeps what it made, so ask again and the rest are added` : "",
      made.failures.length ? `${made.failures.length} ${made.failures.length === 1 ? "game" : "games"} could not be given a card (${made.failures.slice(0, 3).join("; ")})` : "",
    ].filter(Boolean);
    // the same cards, asked for the same way, are the same sum
    const stamp = `${days}|${league ?? ""}|${cardDate(nowMs)}|${made.cards.map((c) => `${c.name}:${c.bytes}:${c.mtimeMs}`).join(",")}`;
    if (this.lastSum?.stamp !== stamp) this.lastSum = { stamp, sum: this.sum({ days, league, nowMs }) };
    const { scorecard, games, unread } = this.lastSum.sum;
    if (unread) leftOut.push(`${unread} ${unread === 1 ? "card" : "cards"} on file could not be read and ${unread === 1 ? "is" : "are"} not in these figures`);
    const body: Record<string, unknown> = {
      ok: true,
      label: PLAY_CARD_LABEL,
      days,
      ...(league ? { league: league.toLowerCase() } : {}),
      cards: { onFile: made.onFile, latest: made.latest, madeNow: made.built.length, beingRead: open.size },
      ...(leftOut.length ? { leftOut: leftOut.join(". ") } : {}),
      scorecard,
      games,
    };
    return { status: 200, body };
  }
}
