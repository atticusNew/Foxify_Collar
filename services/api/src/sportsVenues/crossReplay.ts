/**
 * The replay over the stored sports snapshots: what would a rule that buys both sides of one
 * game on two different venues have captured, after fees, if the trader were N seconds slow?
 * No I/O here; crossReplayLoader.ts reads the day files and feeds the lines in. Paper only:
 * nothing is sent anywhere. It is the sports twin of src/btcCurve/pairsReplay.ts and keeps to
 * its words (signal, fill, captured, gone, unknown) so the two can sit in one table.
 *
 * THE TRADE. A cross is the away side bought on one venue and the home side on another, both
 * at the best ask. One of the two pays $1 when the game settles, so the pair locks $1 minus
 * both prices minus both fees. Fees are each venue's own, as stored with the snapshot (the
 * same three shapes as analytics.ts): c·p·(1−p) a contract; a share of the winnings, counted
 * in full as if that leg wins; a fixed number of cents a contract. Each leg's fee for the
 * whole order is rounded up to the next whole cent (Kalshi publishes that rounding; for the
 * others it is the rounding that goes against the trader). The board's cross is the same
 * arithmetic for one contract without the per-order rounding, so the replay's edge is never
 * above the board's.
 *
 * MONEY is integer milli-cents (1000 = 1 cent) from the stored prices onward. Sums are integer
 * sums. Where a figure must be rounded it goes against the trader: a price is rounded up, a
 * fee up, an edge per pair down, a size down to whole contracts, the median of an even count
 * is the lower middle.
 *
 * SIGNAL. The first stored snapshot at which a game shows a cross that meets the rule, judged
 * on that snapshot's reads alone: both venues answered and list the game; their two books were
 * read no more than `maxReadSpanSec` apart (Kalshi is read first and the other venues together
 * after it, and each read's duration is stored); the best level of both asks holds at least
 * `minSizeContracts` and at least `sizeContracts`; the edge at `sizeContracts` is at least
 * `minEdgeCents` a pair; and the game is in a phase the rule names (before its venue-published
 * start, or in play). When a game shows more than one such cross, the widest at the size
 * traded is the signal. A snapshot's time is the start of its read.
 *
 * FILL. The first stored snapshot at or after signal time plus `lagSec`. A lag of 0 is the
 * signal snapshot itself: an upper bound nobody achieves. If no stored snapshot lands within
 * one collector interval plus `gapToleranceSec` after signal time plus lag (a data gap, or the
 * data ends), the outcome is `unknown`. At the fill snapshot, the same venues the same way
 * round as the signal:
 *   - the game or a leg is not there, or a venue did not answer: `unknown` (noRead);
 *   - the two books were read more than `maxReadSpanSec` apart: `unknown` (slowRead);
 *   - an ask is not there or its best level holds less than `sizeContracts`: `gone` (size).
 *     What a market order would have paid deeper in the book is not stored, so this trade has
 *     no "sent anyway" figure and is counted as not priced;
 *   - the edge at `sizeContracts` is zero or more: `captured`, at the fill snapshot's edge,
 *     not the signal's;
 *   - the edge is below zero: `gone` (edge), nothing captured: a limit at break even does not
 *     fill. "Sent anyway" is the same trade sent at market: the fill snapshot's edge, negative.
 * `unknown` is never counted as captured, as gone, or as zero.
 *
 * ONE TRADE PER GAME AT A TIME. Two crosses on one game share a leg more often than not (the
 * same cheap ask against two other venues), and that ask can be bought once. So a game gives
 * one signal, and no new one until a stored snapshot shows no cross on it that meets the rule,
 * judged on reads that can be acted on for the venues last seen crossing, or the game is no
 * longer on the board. A snapshot that cannot be judged (a venue down, the board not read,
 * reads too far apart) does not re-arm it, and neither does a stretch with no stored snapshot.
 *
 * AT THE SIZE ON THE BOOK. Beside the fixed size, each captured trade is priced again at the
 * whole of the thinner best level at its fill snapshot, in whole contracts, with the fees for
 * that order. One large resting order can make most of that figure, so the largest single
 * trade is given beside it, and so is the money paid for those pairs.
 *
 * WHAT IS NOT MODELLED is in `CROSS_ASSUMPTIONS`, printed with every result.
 */

import { takerFeeCents } from "./analytics";
import { toHistoryPoint, type HistoryCell } from "./store";
import { VENUES, type Side, type Snapshot, type Venue } from "./types";

export type Phase = "before" | "live";
export const PHASES: readonly Phase[] = ["before", "live"];

export interface CrossRule {
  /** the least edge that is a signal: net of both venues' fees, per $1 pair, at the size traded; cents */
  minEdgeCents: number;
  /** the least size showing at the best level of both asks for a signal, contracts */
  minSizeContracts: number;
  /** the size traded, contracts */
  sizeContracts: number;
  /** seconds from the signal to the trader's orders reaching the books */
  lagSec: number;
  /** the two books of a cross must have been read no more than this many seconds apart */
  maxReadSpanSec: number;
  /** signals are taken before the start, in play, or both */
  phases: Phase[];
  /** how late past one collector interval the fill snapshot may be before the outcome is unknown, seconds */
  gapToleranceSec: number;
}

export const DEFAULT_CROSS_RULE: CrossRule = { minEdgeCents: 1, minSizeContracts: 10, sizeContracts: 10, lagSec: 60, maxReadSpanSec: 15, phases: ["before", "live"], gapToleranceSec: 30 };

export const CROSS_ASSUMPTIONS: readonly string[] = [
  "Paper only. No order was sent; these are prices the public books showed.",
  "Both legs are assumed to fill together, at the fill snapshot's prices. The legs are on two different venues: a real pair of orders can fill one and miss the other, and that risk is not priced here.",
  "Snapshots are stored about once a minute (the collector's interval plus the time its reads take), so a lag is only resolved to the next stored snapshot at or after signal time plus lag. A lag of 0 fills at the signal snapshot itself: an upper bound nobody achieves. A cross that opens and closes between two snapshots is never seen.",
  "The two books of a cross are not read at the same instant: Kalshi is read first and the other venues together after it. A snapshot whose two reads were further apart than the rule allows is not acted on, but inside that bound a gap can still be one venue's quote a few seconds behind the other's. The Polymarket US public book is a cached copy that can be up to about 30 seconds old, and its age is not stored with a sports snapshot.",
  "No queue position and no partial fills. Size is the best level as stored, the thinner of the two taken, in whole contracts; depth below the best level is not stored, so a trade larger than that level is not priced.",
  "Fees are each venue's taker fee as it applied at the snapshot, for the whole order, each leg rounded up to the next whole cent. Kalshi publishes that rounding; for the other venues it is the rounding that goes against the trader. A fee on winnings is counted in full, as if that leg wins. Crypto.com's fee is the one a broker's customer pays on its exchange; a broker's own commission is not counted.",
  "A cross pays $1 a pair when the game settles, not before. The money paid for both legs stays put until then, on two venues, each needing an account and funds of its own. That cost of money is not priced, and whether one trader can hold an account on both venues is not checked.",
  "A cross locks only if both venues settle the game the same way. Their rules for a game that is postponed, cut short or tied are not compared here.",
  "A fill whose edge is below zero counts as gone and captures nothing (a limit at break even). Sent anyway is the same trades sent at market, so it includes the negative fills; fills where the size was not on the book are left out of it and counted as not priced.",
  "Unknown is never counted as captured, as gone, or as zero: no stored snapshot in time, a venue that did not answer, a game or a leg not there, or two reads too far apart.",
  "One trade per game at a time, on the widest cross that meets the rule: after a signal, no new signal on that game until a stored snapshot that can be judged shows no such cross, or the game is no longer on the board.",
  "At the size on the book is each captured trade priced again at the whole of the thinner best level at its fill snapshot. One large resting order can make most of that figure; the largest single trade is given beside it.",
];

export const CROSS_UNITS = "Fields ending in Mc are integer milli-cents: 1000 is 1 cent, 100000 is $1. Edges are per $1 pair; totals are for the size traded, or for the size on the book where the field says so.";

const whole = (x: number): boolean => Number.isSafeInteger(x);
/** A figure with at most three decimals, as integer thousandths; null otherwise. */
function thousandths(x: number): number | null {
  if (!Number.isFinite(x)) return null;
  const t = Math.round(x * 1000);
  return Math.abs(x * 1000 - t) < 1e-6 && whole(t) ? t : null;
}

/** Why a rule cannot be replayed, in plain words; null when it can. Nothing is corrected silently. */
export function crossRuleProblem(rule: CrossRule): string | null {
  const edge = thousandths(rule.minEdgeCents);
  if (edge === null || edge < 0) return "The minimum edge must be zero or more cents, with at most three decimals.";
  if (!whole(rule.minSizeContracts) || rule.minSizeContracts < 1) return "The minimum size must be a whole number of contracts, 1 or more.";
  if (!whole(rule.sizeContracts) || rule.sizeContracts < 1 || rule.sizeContracts > 1_000_000) return "The size traded must be a whole number of contracts, from 1 to 1000000.";
  const lag = thousandths(rule.lagSec);
  if (lag === null || lag < 0) return "The lag must be zero or more seconds, with at most three decimals.";
  const span = thousandths(rule.maxReadSpanSec);
  if (span === null || span <= 0) return "The most two reads may be apart must be more than zero seconds, with at most three decimals.";
  const tol = thousandths(rule.gapToleranceSec);
  if (tol === null || tol < 0) return "The gap tolerance must be zero or more seconds, with at most three decimals.";
  if (!Array.isArray(rule.phases) || !rule.phases.length) return "Name at least one phase: before or live.";
  for (const p of rule.phases) if (!PHASES.includes(p)) return `"${String(p)}" is not a phase. The phases are before (the start) and live (in play).`;
  if (new Set(rule.phases).size !== rule.phases.length) return "A phase is named twice.";
  return null;
}

/* ---- a stored snapshot, as the replay reads it ---- */

export interface VenueRead {
  ok: boolean;
  /** how long the venue's read took, ms */
  ms: number;
}

export interface StoredSnapshot {
  /** the start of the snapshot's read, ms */
  atMs: number;
  /** game key → venue → [awayBid, awayAsk, homeBid, homeAsk, feeTheta, four sizes, feeGain?, feeFlatCents?] */
  games: Record<string, Partial<Record<Venue, HistoryCell>>>;
  /** game key → venue-published start, ms; absent for a game with only a date */
  starts: Record<string, number>;
  reads: Partial<Record<Venue, VenueRead>>;
}

export type ParsedSnapshotLine = { kind: "snapshot"; snapshot: StoredSnapshot } | { kind: "bad" };

/** One line of a snapshots day file. A line that is not a snapshot is `bad`: counted, and nothing is filled in for it. */
export function parseSnapshotLine(line: string): ParsedSnapshotLine {
  try {
    const s = JSON.parse(line) as Snapshot;
    if (!s || typeof s !== "object" || !Array.isArray(s.games)) return { kind: "bad" };
    const point = toHistoryPoint(s);
    if (!Number.isFinite(point.atMs)) return { kind: "bad" };
    const reads: StoredSnapshot["reads"] = {};
    for (const v of VENUES) {
      const h = s.health?.[v];
      if (h && typeof h.ok === "boolean" && Number.isFinite(h.ms)) reads[v] = { ok: h.ok, ms: h.ms };
    }
    return { kind: "snapshot", snapshot: { atMs: point.atMs, games: point.games, starts: point.starts, reads } };
  } catch {
    return { kind: "bad" };
  }
}

/* ---- the price of one trade, in integer milli-cents ---- */

/** Cents as milli-cents; anything finer than a milli-cent is rounded up, against the trader. */
function upMc(cents: number): number {
  const t = Math.round(cents * 1000);
  return Math.abs(cents * 1000 - t) < 1e-6 ? t : Math.ceil(cents * 1000);
}

interface Leg {
  askMc: number;
  /** everything the venue charges a taker on one contract bought at this ask */
  feeEachMc: number;
  /** whole contracts at the best ask */
  qty: number;
}

/** One side's best ask on one venue, with that venue's fee on it; null when the ask is not there. */
function legOf(cell: HistoryCell, side: Side): Leg | null {
  const ask = side === "away" ? cell[1] : cell[3];
  if (!(ask > 0 && ask < 100)) return null;
  const qty = side === "away" ? cell[6] : cell[8];
  const [theta, gain, flat] = [cell[4], cell[9], cell[10]];
  const feeEachMc = upMc(takerFeeCents(theta, ask)) + (gain ? upMc(gain * (100 - ask)) : 0) + (flat ? upMc(flat) : 0);
  return { askMc: upMc(ask), feeEachMc, qty: Number.isFinite(qty) && qty > 0 ? Math.floor(qty) : 0 };
}

/** One leg's fee for the whole order, rounded up to the next whole cent. */
function orderFeeMc(feeEachMc: number, size: number): number {
  const total = feeEachMc * size;
  const over = total % 1000;
  return over === 0 ? total : total - over + 1000;
}

export interface PricedCross {
  awayAtMc: number;
  homeAtMc: number;
  /** both legs' fees for the whole order */
  feesMc: number;
  /** $1 a pair minus both prices, times the size, minus both fees: what the trade locks, for the size traded */
  netMc: number;
  /** netMc over the size, rounded down */
  edgeMc: number;
  /** both prices times the size, plus both fees: the money paid for the pairs */
  paidMc: number;
  /** whole contracts at the best level of both asks: the thinner */
  qty: number;
}

/** The away side on one venue and the home side on another at a size, or null when an ask is not there. Exported for tests. */
export function priceCross(away: HistoryCell, home: HistoryCell, size: number): PricedCross | null {
  const a = legOf(away, "away");
  const h = legOf(home, "home");
  if (!a || !h) return null;
  const feesMc = orderFeeMc(a.feeEachMc, size) + orderFeeMc(h.feeEachMc, size);
  const paidMc = size * (a.askMc + h.askMc) + feesMc;
  const netMc = size * 100_000 - paidMc;
  return { awayAtMc: a.askMc, homeAtMc: h.askMc, feesMc, netMc, edgeMc: Math.floor(netMc / size), paidMc, qty: Math.min(a.qty, h.qty) };
}

/**
 * The longest the two books of a cross can be apart, ms: Kalshi is read first and the others
 * together after it. Null when a venue's read is not stored or did not answer.
 */
function readSpanMs(reads: StoredSnapshot["reads"], a: Venue, h: Venue): number | null {
  const ra = reads[a];
  const rh = reads[h];
  if (!ra || !rh || !ra.ok || !rh.ok) return null;
  return a === "kalshi" || h === "kalshi" ? ra.ms + rh.ms : Math.max(ra.ms, rh.ms);
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const leagueOf = (key: string): string => key.split(":")[0] || "unknown";
const labelOf = (key: string): string => key.split(":").slice(1, 3).join(" @ ");
/** The two venues of a cross whichever way round, in the board's order. */
const venuesKey = (a: Venue, h: Venue): string => [a, h].sort((x, y) => VENUES.indexOf(x) - VENUES.indexOf(y)).join("+");

/* ---- outcomes ---- */

export type CrossOutcome = "captured" | "gone" | "unknown";
export type CrossWhy = "edge" | "size" | "noSnapshot" | "noRead" | "slowRead" | null;

export interface CrossTrade {
  game: string;
  league: string;
  label: string;
  phase: Phase;
  /** the venue the away side is bought on, and the venue the home side is bought on */
  awayOn: Venue;
  homeOn: Venue;
  signalAt: string;
  /** the edge per pair the signal snapshot showed at the size traded */
  signalEdgeMc: number;
  /** whole contracts at the thinner best level at the signal snapshot */
  signalBookContracts: number;
  outcome: CrossOutcome;
  /** why it is gone or unknown; null when captured */
  why: CrossWhy;
  /** the fill snapshot; null when no stored snapshot came in time */
  fillAt: string | null;
  /** the edge per pair at the fill snapshot, when both books could be priced there; negative when the cross had gone */
  fillEdgeMc: number | null;
  /** what was captured for the size traded; 0 unless captured */
  capturedMc: number;
  /** what the same trade captured at the whole of the thinner best level at the fill snapshot; 0 unless captured */
  capturedAtBookMc: number;
}

export interface CrossSummary {
  signals: number;
  captured: number;
  gone: { total: number; edge: number; size: number };
  unknown: { total: number; noSnapshot: number; noRead: number; slowRead: number };
  /** what the captured trades locked, for the size traded */
  capturedMc: number;
  /** median edge per pair of the captured trades (the lower middle of an even count); null with none */
  medianCapturedEdgeMc: number | null;
  /** smallest edge per pair of the captured trades; null with none */
  worstCapturedEdgeMc: number | null;
  /** the captured trades plus the trades whose edge had gone, at the fill snapshot's edge: what sending at market would have made */
  sentAnywayMc: number;
  /** trades left out of sentAnywayMc because the size was not on the book at the fill */
  sentAnywayNotPriced: number;
  /** what the signal snapshots showed for the size traded, all signals: the figure a lag of 0 captures */
  shownAtSignalMc: number;
  /** of the signals whose outcome is known (captured or gone), the share captured; null when none is known */
  survivedShare: number | null;
  /** seconds from signal to fill over the trades that reached a fill snapshot; null with none */
  fillDelaySec: { median: number; max: number } | null;
  /** the captured trades again, each at the whole of the thinner best level at its fill snapshot */
  capturedAtBookMc: number;
  /** the contracts those trades came to, and the money paid for them */
  capturedAtBookContracts: number;
  capturedAtBookPaidMc: number;
  /** the largest single trade inside capturedAtBookMc; null with none */
  largestAtBookMc: number | null;
  /** what the signal snapshots showed at the whole of the thinner best level, all signals */
  shownAtBookMc: number;
}

export interface CrossDay {
  day: string;
  snapshotsRead: number;
  /** lines that could not be read, or whose time ran backwards */
  linesSkipped: number;
  signals: number;
  captured: number;
  gone: number;
  unknown: number;
  capturedMc: number;
  capturedAtBookMc: number;
  sentAnywayMc: number;
}

export interface CrossResult {
  rule: CrossRule;
  /** what the lag means for this run */
  lagLabel: string;
  units: string;
  /** the collector's interval the fill window was measured with, seconds */
  intervalSec: number;
  total: CrossSummary;
  byPhase: Partial<Record<Phase, CrossSummary>>;
  byLeague: Record<string, CrossSummary>;
  /** by the two venues of the cross, whichever way round, most signals first */
  byVenues: Array<{ venues: [Venue, Venue]; summary: CrossSummary }>;
  /** days with at least one snapshot the replay could read */
  daysCovered: number;
  snapshotsRead: number;
  /** snapshots in which at least one game showed a cross that meets the rule */
  snapshotsWithCross: number;
  linesSkipped: number;
  firstSnapshotAt: string | null;
  lastSnapshotAt: string | null;
  days: CrossDay[];
  /** signals with no fill snapshot looked at when the data ended; they are in `unknown.noSnapshot` */
  signalsOpenAtEnd: number;
  /** the first trades in signal order, up to the number asked for */
  trades: CrossTrade[];
  tradesNotListed: number;
  /** what the stored lines could not give, in plain words */
  notes: string[];
  assumptions: readonly string[];
}

interface Tally {
  signals: number;
  captured: number;
  goneEdge: number;
  goneSize: number;
  noSnapshot: number;
  noRead: number;
  slowRead: number;
  capturedMc: number;
  sentAnywayMc: number;
  sentAnywayNotPriced: number;
  shownAtSignalMc: number;
  capturedAtBookMc: number;
  capturedAtBookContracts: number;
  capturedAtBookPaidMc: number;
  largestAtBookMc: number | null;
  shownAtBookMc: number;
  edgesMc: number[];
  delaysMs: number[];
}

const emptyTally = (): Tally => ({
  signals: 0,
  captured: 0,
  goneEdge: 0,
  goneSize: 0,
  noSnapshot: 0,
  noRead: 0,
  slowRead: 0,
  capturedMc: 0,
  sentAnywayMc: 0,
  sentAnywayNotPriced: 0,
  shownAtSignalMc: 0,
  capturedAtBookMc: 0,
  capturedAtBookContracts: 0,
  capturedAtBookPaidMc: 0,
  largestAtBookMc: null,
  shownAtBookMc: 0,
  edgesMc: [],
  delaysMs: [],
});
const cloneTally = (t: Tally): Tally => ({ ...t, edgesMc: [...t.edgesMc], delaysMs: [...t.delaysMs] });

/** The lower middle of an even count: of two middle edges the smaller is reported. */
function lowerMedian(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

function summaryOf(t: Tally): CrossSummary {
  const gone = t.goneEdge + t.goneSize;
  const unknown = t.noSnapshot + t.noRead + t.slowRead;
  const known = t.captured + gone;
  const medianDelay = lowerMedian(t.delaysMs);
  return {
    signals: t.signals,
    captured: t.captured,
    gone: { total: gone, edge: t.goneEdge, size: t.goneSize },
    unknown: { total: unknown, noSnapshot: t.noSnapshot, noRead: t.noRead, slowRead: t.slowRead },
    capturedMc: t.capturedMc,
    medianCapturedEdgeMc: lowerMedian(t.edgesMc),
    worstCapturedEdgeMc: t.edgesMc.length ? Math.min(...t.edgesMc) : null,
    sentAnywayMc: t.sentAnywayMc,
    sentAnywayNotPriced: t.sentAnywayNotPriced,
    shownAtSignalMc: t.shownAtSignalMc,
    survivedShare: known ? Math.round((t.captured / known) * 10_000) / 10_000 : null,
    fillDelaySec: medianDelay === null ? null : { median: medianDelay / 1000, max: Math.max(...t.delaysMs) / 1000 },
    capturedAtBookMc: t.capturedAtBookMc,
    capturedAtBookContracts: t.capturedAtBookContracts,
    capturedAtBookPaidMc: t.capturedAtBookPaidMc,
    largestAtBookMc: t.largestAtBookMc,
    shownAtBookMc: t.shownAtBookMc,
  };
}

interface Pending {
  trade: CrossTrade;
  signalMs: number;
  /** signal time plus lag: the fill snapshot is the first at or after this */
  dueMs: number;
  /** past this the next stored snapshot is too late to be the fill */
  lastMs: number;
  day: string;
}

/** A game that has signalled: the venues last seen crossing on it. */
interface Held {
  awayOn: Venue;
  homeOn: Venue;
}

type DayCount = Omit<CrossDay, "day">;

export interface CrossReplay {
  /** One line of the snapshots file, in file order. `fileDay` names the day for a line that carries no time of its own. */
  push(line: ParsedSnapshotLine, fileDay?: string): void;
  /** The result as of the lines pushed. Signals still waiting for their fill snapshot are `unknown`: the data ends before it. */
  result(): CrossResult;
}

export function crossLagLabelOf(rule: CrossRule): string {
  return rule.lagSec === 0
    ? "Lag 0: each trade fills at its own signal snapshot. An upper bound nobody achieves."
    : `Lag ${rule.lagSec} s: each trade fills at the first stored snapshot at or after its signal time plus ${rule.lagSec} seconds.`;
}

/**
 * A replay fed one line at a time, so a reader can stream day files through it and several
 * lags can share one pass. `intervalSec` is the collector's interval the files were written
 * at. Throws on a rule that `crossRuleProblem` refuses.
 */
export function createCrossReplay(rule: CrossRule, opts: { intervalSec?: number; keepTrades?: number } = {}): CrossReplay {
  const problem = crossRuleProblem(rule);
  if (problem) throw new Error(problem);
  const intervalSec = opts.intervalSec ?? 60;
  if (!(intervalSec > 0) || !Number.isFinite(intervalSec)) throw new Error("The collector interval must be more than zero seconds.");
  const keepTrades = opts.keepTrades ?? 100;
  const size = rule.sizeContracts;
  const needQty = Math.max(rule.minSizeContracts, size);
  const minNetMc = (thousandths(rule.minEdgeCents) as number) * size;
  const lagMs = thousandths(rule.lagSec) as number;
  const maxSpanMs = thousandths(rule.maxReadSpanSec) as number;
  const windowMs = Math.round(intervalSec * 1000) + (thousandths(rule.gapToleranceSec) as number);
  const wanted = new Set<Phase>(rule.phases);

  const total = emptyTally();
  const byPhase = new Map<Phase, Tally>(rule.phases.map((p) => [p, emptyTally()]));
  const byLeague = new Map<string, Tally>();
  const byVenues = new Map<string, Tally>();
  const days = new Map<string, DayCount>();
  /** games whose signal has fired and that no stored snapshot has since shown to be without a cross */
  let held = new Map<string, Held>();
  let pending: Pending[] = [];
  const trades: CrossTrade[] = [];
  let tradeCount = 0;
  let snapshotsWithCross = 0;
  let lastMs = Number.NEGATIVE_INFINITY;
  let firstMs: number | null = null;

  const dayOf = (day: string): DayCount => {
    let d = days.get(day);
    if (!d) {
      d = { snapshotsRead: 0, linesSkipped: 0, signals: 0, captured: 0, gone: 0, unknown: 0, capturedMc: 0, capturedAtBookMc: 0, sentAnywayMc: 0 };
      days.set(day, d);
    }
    return d;
  };
  const keyed = (map: Map<string, Tally>, key: string): Tally => {
    let t = map.get(key);
    if (!t) {
      t = emptyTally();
      map.set(key, t);
    }
    return t;
  };
  const talliesOf = (t: CrossTrade, from: { total: Tally; byPhase: Map<Phase, Tally>; byLeague: Map<string, Tally>; byVenues: Map<string, Tally> }): Tally[] => [
    from.total,
    from.byPhase.get(t.phase) as Tally,
    keyed(from.byLeague, t.league),
    keyed(from.byVenues, venuesKey(t.awayOn, t.homeOn)),
  ];
  const live = { total, byPhase, byLeague, byVenues };

  const settle = (p: Pending, outcome: CrossOutcome, why: CrossWhy, fillMs: number | null, fill: PricedCross | null, atBook: PricedCross | null): void => {
    const t = p.trade;
    t.outcome = outcome;
    t.why = why;
    t.fillAt = fillMs === null ? null : new Date(fillMs).toISOString();
    t.fillEdgeMc = fill ? fill.edgeMc : null;
    t.capturedMc = outcome === "captured" && fill ? fill.netMc : 0;
    t.capturedAtBookMc = outcome === "captured" && atBook ? atBook.netMc : 0;
    const day = dayOf(p.day);
    for (const tally of talliesOf(t, live)) {
      if (fillMs !== null) tally.delaysMs.push(fillMs - p.signalMs);
      if (outcome === "captured" && fill) {
        tally.captured += 1;
        tally.capturedMc += fill.netMc;
        tally.sentAnywayMc += fill.netMc;
        tally.edgesMc.push(fill.edgeMc);
        if (atBook) {
          tally.capturedAtBookMc += atBook.netMc;
          tally.capturedAtBookContracts += fill.qty;
          tally.capturedAtBookPaidMc += atBook.paidMc;
          if (tally.largestAtBookMc === null || atBook.netMc > tally.largestAtBookMc) tally.largestAtBookMc = atBook.netMc;
        }
      } else if (outcome === "gone") {
        if (why === "edge" && fill) {
          tally.goneEdge += 1;
          tally.sentAnywayMc += fill.netMc;
        } else {
          tally.goneSize += 1;
          tally.sentAnywayNotPriced += 1;
        }
      } else {
        tally[why as "noSnapshot" | "noRead" | "slowRead"] += 1;
      }
    }
    if (outcome === "captured" && fill) {
      day.captured += 1;
      day.capturedMc += fill.netMc;
      day.sentAnywayMc += fill.netMc;
      if (atBook) day.capturedAtBookMc += atBook.netMc;
    } else if (outcome === "gone") {
      day.gone += 1;
      if (why === "edge" && fill) day.sentAnywayMc += fill.netMc;
    } else day.unknown += 1;
  };

  /** The trade at its fill snapshot, judged on that snapshot's reads alone, the venues and the way round it was signalled. */
  const fillAt = (p: Pending, s: StoredSnapshot): void => {
    const t = p.trade;
    const row = s.games[t.game];
    const away = row?.[t.awayOn];
    const home = row?.[t.homeOn];
    const span = readSpanMs(s.reads, t.awayOn, t.homeOn);
    if (!away || !home || span === null) return settle(p, "unknown", "noRead", s.atMs, null, null);
    if (span > maxSpanMs) return settle(p, "unknown", "slowRead", s.atMs, null, null);
    const cross = priceCross(away, home, size);
    if (!cross || cross.qty < size) return settle(p, "gone", "size", s.atMs, null, null);
    if (cross.netMc >= 0) return settle(p, "captured", null, s.atMs, cross, priceCross(away, home, cross.qty));
    settle(p, "gone", "edge", s.atMs, cross, null);
  };

  /** The widest cross on a game that meets the rule in this snapshot, or null. */
  const widest = (row: Partial<Record<Venue, HistoryCell>>, reads: StoredSnapshot["reads"]): { awayOn: Venue; homeOn: Venue; cross: PricedCross } | null => {
    let best: { awayOn: Venue; homeOn: Venue; cross: PricedCross } | null = null;
    for (const a of VENUES) {
      const away = row[a];
      if (!away) continue;
      for (const h of VENUES) {
        const home = row[h];
        if (a === h || !home) continue;
        const span = readSpanMs(reads, a, h);
        if (span === null || span > maxSpanMs) continue;
        const cross = priceCross(away, home, size);
        if (!cross || cross.qty < needQty || cross.netMc < minNetMc) continue;
        if (!best || cross.netMc > best.cross.netMc) best = { awayOn: a, homeOn: h, cross };
      }
    }
    return best;
  };

  /**
   * Whether this snapshot can say the held venues no longer cross: both answered and were read
   * close enough together. A venue that answered and does not list the game has said so.
   */
  const judged = (reads: StoredSnapshot["reads"], h: Held): boolean => {
    const span = readSpanMs(reads, h.awayOn, h.homeOn);
    return span !== null && span <= maxSpanMs;
  };

  const snapshot = (s: StoredSnapshot): void => {
    const t = s.atMs;
    const dayName = utcDay(t);
    const day = dayOf(dayName);
    if (!(t > lastMs)) {
      day.linesSkipped += 1;
      return;
    }
    lastMs = t;
    if (firstMs === null) firstMs = t;
    day.snapshotsRead += 1;

    const holds = new Map<string, Held>();
    let anyCross = false;
    for (const [game, row] of Object.entries(s.games)) {
      const phase: Phase = s.starts[game] !== undefined && s.starts[game] <= t ? "live" : "before";
      if (!wanted.has(phase)) continue;
      const best = widest(row, s.reads);
      const was = held.get(game);
      if (!best) {
        // a held game is re-armed only by a snapshot that shows it without a cross: one that cannot be judged leaves it standing
        if (was && !judged(s.reads, was)) holds.set(game, was);
        continue;
      }
      anyCross = true;
      holds.set(game, { awayOn: best.awayOn, homeOn: best.homeOn });
      if (was) continue;
      const atBook = priceCross(row[best.awayOn] as HistoryCell, row[best.homeOn] as HistoryCell, best.cross.qty) as PricedCross;
      const trade: CrossTrade = {
        game,
        league: leagueOf(game),
        label: labelOf(game),
        phase,
        awayOn: best.awayOn,
        homeOn: best.homeOn,
        signalAt: new Date(t).toISOString(),
        signalEdgeMc: best.cross.edgeMc,
        signalBookContracts: best.cross.qty,
        outcome: "unknown",
        why: "noSnapshot",
        fillAt: null,
        fillEdgeMc: null,
        capturedMc: 0,
        capturedAtBookMc: 0,
      };
      tradeCount += 1;
      if (trades.length < keepTrades) trades.push(trade);
      for (const tally of talliesOf(trade, live)) {
        tally.signals += 1;
        tally.shownAtSignalMc += best.cross.netMc;
        tally.shownAtBookMc += atBook.netMc;
      }
      day.signals += 1;
      pending.push({ trade, signalMs: t, dueMs: t + lagMs, lastMs: t + lagMs + windowMs, day: dayName });
    }
    // a held game that is not in this snapshot stays held only when the board itself was not read
    if (!s.reads.kalshi?.ok) for (const [game, was] of held) if (!(game in s.games)) holds.set(game, was);
    held = holds;
    if (anyCross) snapshotsWithCross += 1;

    const waiting: Pending[] = [];
    for (const p of pending) {
      if (t < p.dueMs) waiting.push(p);
      else if (t > p.lastMs) settle(p, "unknown", "noSnapshot", null, null, null);
      else fillAt(p, s);
    }
    pending = waiting;
  };

  return {
    push(line, fileDay) {
      if (line.kind === "snapshot") snapshot(line.snapshot);
      else dayOf(fileDay ?? "unknown day").linesSkipped += 1;
    },
    result() {
      // the data ends before these signals' fill snapshots: they are unknown, without changing the replay's own state
      const now = {
        total: cloneTally(total),
        byPhase: new Map([...byPhase].map(([k, t]) => [k, cloneTally(t)] as const)),
        byLeague: new Map([...byLeague].map(([k, t]) => [k, cloneTally(t)] as const)),
        byVenues: new Map([...byVenues].map(([k, t]) => [k, cloneTally(t)] as const)),
      };
      const dayNow = new Map([...days].map(([k, d]) => [k, { ...d }] as const));
      for (const p of pending) {
        for (const tally of talliesOf(p.trade, now)) tally.noSnapshot += 1;
        (dayNow.get(p.day) as DayCount).unknown += 1;
      }
      const dayRows: CrossDay[] = [...dayNow.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([day, d]) => ({ day, ...d }));
      const sum = (f: (d: DayCount) => number) => [...dayNow.values()].reduce((a, d) => a + f(d), 0);
      const skipped = sum((d) => d.linesSkipped);
      const read = sum((d) => d.snapshotsRead);
      const notes: string[] = [];
      if (skipped) notes.push(`${skipped} line${skipped === 1 ? "" : "s"} could not be read or ran backwards in time and ${skipped === 1 ? "was" : "were"} skipped; nothing was filled in for ${skipped === 1 ? "it" : "them"}.`);
      if (!read) notes.push("No snapshot in the range could be replayed.");
      return {
        rule: { ...rule, phases: [...rule.phases] },
        lagLabel: crossLagLabelOf(rule),
        units: CROSS_UNITS,
        intervalSec,
        total: summaryOf(now.total),
        byPhase: Object.fromEntries(rule.phases.map((p) => [p, summaryOf(now.byPhase.get(p) as Tally)])) as Partial<Record<Phase, CrossSummary>>,
        byLeague: Object.fromEntries([...now.byLeague].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, t]) => [k, summaryOf(t)])),
        byVenues: [...now.byVenues]
          .sort(([a, x], [b, y]) => y.signals - x.signals || (a < b ? -1 : 1))
          .map(([k, t]) => ({ venues: k.split("+") as [Venue, Venue], summary: summaryOf(t) })),
        daysCovered: [...dayNow.values()].filter((d) => d.snapshotsRead > 0).length,
        snapshotsRead: read,
        snapshotsWithCross,
        linesSkipped: skipped,
        firstSnapshotAt: firstMs === null ? null : new Date(firstMs).toISOString(),
        lastSnapshotAt: firstMs === null ? null : new Date(lastMs).toISOString(),
        days: dayRows,
        signalsOpenAtEnd: pending.length,
        trades: trades.map((t) => ({ ...t })),
        tradesNotListed: tradeCount - trades.length,
        notes,
        assumptions: CROSS_ASSUMPTIONS,
      };
    },
  };
}

/** The replay of a whole run of snapshots, oldest first. */
export function replayCrosses(lines: Iterable<ParsedSnapshotLine | StoredSnapshot>, rule: CrossRule, opts: { intervalSec?: number; keepTrades?: number } = {}): CrossResult {
  const r = createCrossReplay(rule, opts);
  for (const l of lines) r.push("kind" in l ? l : { kind: "snapshot", snapshot: l });
  return r.result();
}
