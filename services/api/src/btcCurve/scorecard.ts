/**
 * The edge scorecard: every path where the stored public books can be replayed as a trade, on
 * one page with the same three figures for each: signals a day, the share that is still
 * there after a delay, and dollars (at a fixed size, and at the size on the book). It adds no
 * measurement of its own: the Bitcoin row is pairsReplay.ts over the pairs cycles and the
 * sports row is sportsVenues/crossReplay.ts over the sports snapshots, each at its default
 * rule, at four delays, over the last N UTC days. Beside them it carries the grading of the
 * index, gold and oil fair prices against Kalshi's settlements (macro/grade.ts), which is not
 * a replay of a trade and is laid out on its own.
 *
 * Paper only. Nothing here loads a credential or sends an order: it reads the day files this
 * service already writes. The one thing it asks of a venue is Kalshi's public result for each
 * index ladder that has settled, once. A path with no replay is listed as not counted, in
 * words, and never given a number.
 *
 * What a row is honest about. The delay in a row's name is the delay asked for; the fill is
 * the first stored reading at or after it, so each row also carries the delay that was really
 * replayed. "Not known" is given as a share of the signals beside the share still there of
 * those known, because a high share still there over few known outcomes says little. Each
 * path is also cut by what a trader can know when the signal fires (how old the reads were,
 * how long to the close, in play or not, which two venues), at one delay.
 *
 * Reading a week of sports snapshots is hundreds of megabytes of JSON, so the card is built
 * off the request: the first view starts the read and is told to come back, the card is kept
 * for a while, and a view after that is served the kept card while a new one is built.
 */

import { utcDay } from "./dayFiles";
import { gradeIndexes, type IndexGrade } from "./macro/grade";
import { DEFAULT_RULE, type ReplayResult, type ReplaySummary } from "./pairsReplay";
import { firstDayOf, replayDays, type ReplayRun } from "./pairsReplayLoader";
import { DEFAULT_CROSS_RULE, type CrossResult, type CrossSummary } from "../sportsVenues/crossReplay";
import { VENUE_NAME } from "../sportsVenues/types";
import { crossReplayDays, type CrossRun } from "../sportsVenues/crossReplayLoader";
import type { WindowTally } from "../sportsVenues/analytics";

export const SCORECARD_DAYS = { fallback: 7, max: 14 } as const;
/** Seconds from signal to fill, per path. The pairs cycles are 10 seconds apart and the sports snapshots a minute, so the delays differ. */
export const PAIRS_LAGS = [0, 10, 30, 60] as const;
export const SPORTS_LAGS = [0, 60, 120, 300] as const;
/** The delay each path's cuts are given at: the shortest one a person or a program could meet. */
export const PAIRS_CUT_LAG = 10;
export const SPORTS_CUT_LAG = 60;
/** How long one read may take before it is stopped and the path says so. */
const READ_MAX_MS = 10 * 60_000;
/** A kept card is served as it is for this long; after that the next view starts a new one. */
const KEEP_MS = 15 * 60_000;
/** After a read that failed, the next one is not started sooner than this. */
const RETRY_MS = 60_000;

export interface ScoreRow {
  lagSec: number;
  signals: number;
  captured: number;
  gone: number;
  unknown: number;
  /** of the signals whose outcome is known, the share captured; null when none is known */
  survivedShare: number | null;
  /** milli-cents, for the fixed size traded */
  capturedMc: number;
  sentAnywayMc: number;
  sentAnywayNotPriced: number;
  /** milli-cents, the captured trades at the whole of the thinner best level */
  capturedAtBookMc: number;
  largestAtBookMc: number | null;
  /** seconds from the signal to the stored reading the fill was judged on, over the signals that reached one; null with none */
  fillDelaySec: { median: number; max: number } | null;
  /** the share of the signals whose outcome is not known; null with no signal */
  unknownShare: number | null;
}

/** One line of a cut: the same counts as a row, for the signals that fall in it. */
export interface CutRow {
  label: string;
  signals: number;
  captured: number;
  gone: number;
  unknown: number;
  survivedShare: number | null;
  capturedMc: number;
}

export interface ScoreCut {
  /** what the signals are cut by, in words */
  by: string;
  rows: CutRow[];
  note?: string;
}

export interface ScorePath {
  id: "btc_pairs" | "sports_crossings";
  name: string;
  /** the trade, in one sentence */
  what: string;
  /** the rule the replay ran, in words */
  rule: string;
  /** the fixed size traded, contracts */
  sizeContracts: number;
  /** how far apart the stored books are, seconds */
  everySec: number;
  /** cycles or snapshots replayed */
  stored: number;
  firstAt: string | null;
  lastAt: string | null;
  /** hours between the first and the last stored books replayed; null with fewer than two */
  hoursCovered: number | null;
  signals: number;
  /** signals over the hours covered, as a rate per 24 hours; null with under an hour of books */
  signalsPerDay: number | null;
  /** what the signal readings showed, all signals: at the fixed size, and at the size on the book */
  shownMc: number;
  shownAtBookMc: number;
  rows: ScoreRow[];
  /** the signals cut by what was known when they fired, at `cutLagSec`; empty when that delay was not replayed */
  cutLagSec: number | null;
  cuts: ScoreCut[];
  notes: string[];
  assumptions: readonly string[];
  /** set when the path could not be read; the rows are then empty */
  error?: string;
}

/** The best price on the other side, from the sports board's window: measured, but not a trade with a delay. */
export interface RoutingRead {
  windowHours: number | null;
  snapshots: number;
  /** one side of one game in one snapshot where two or more venues quoted the other side */
  readings: number;
  /** of those, readings where a venue other than Kalshi was the cheapest */
  awayFromKalshi: number;
  /** the mean saving against Kalshi's own price on those, cents per $1 after fees; null with none */
  meanSavingCents: number | null;
  snapshotsWithCross: number;
}

export interface NotCounted {
  name: string;
  status: string;
}

/** Paths with no replay behind them. They are named so the page does not read as the whole of what can be measured; none carries a figure. */
export const NOT_COUNTED: readonly NotCounted[] = [
  { name: "Bitcoin contracts against Deribit options", status: "On the BTC curve page as prices beside a model. Not replayed as a trade, so no count here." },
  { name: "On-chain event venues (Polymarket International, SX Bet, Limitless)", status: "The board is built on another service. No replay of its stored books yet." },
  { name: "ETH and BTC options, Deribit against Derive", status: "Started. No result to quote." },
  { name: "Index, gold and oil contracts on Kalshi: a quote resting beside the fair price", status: "The index page says where a quote could rest outside the fair band. Whether such a quote is filled, and what it makes, needs a trader's own fills. None are stored yet, so no count here." },
  { name: "Tokenized assets on regulated venues", status: "Not built." },
];

export interface ScorecardData {
  builtAt: string;
  days: number;
  fromDay: string;
  toDay: string;
  tookMs: number;
  paths: ScorePath[];
  /** the index, gold and oil fair prices against Kalshi's settlements; null when that page is off; an error when it could not be read */
  indexes: IndexGrade | { error: string } | null;
  routing: RoutingRead | null;
  notCounted: readonly NotCounted[];
}

const hoursBetween = (first: string | null, last: string | null): number | null => {
  if (!first || !last) return null;
  const h = (Date.parse(last) - Date.parse(first)) / 3_600_000;
  return Number.isFinite(h) && h > 0 ? Math.round(h * 100) / 100 : null;
};
const perDay = (signals: number, hours: number | null): number | null => (hours !== null && hours >= 1 ? Math.round((signals / hours) * 24) : null);

type AnySummary = Pick<ReplaySummary | CrossSummary, "signals" | "captured" | "capturedMc" | "survivedShare"> & { gone: { total: number }; unknown: { total: number } };

const cutRow = (label: string, s: AnySummary): CutRow => ({ label, signals: s.signals, captured: s.captured, gone: s.gone.total, unknown: s.unknown.total, survivedShare: s.survivedShare, capturedMc: s.capturedMc });

/** Several cuts as one line: the counts add, and the share still there is worked out again from the sums. */
function cutSum(label: string, parts: AnySummary[]): CutRow {
  const sum = (f: (s: AnySummary) => number) => parts.reduce((a, s) => a + f(s), 0);
  const captured = sum((s) => s.captured);
  const gone = sum((s) => s.gone.total);
  return { label, signals: sum((s) => s.signals), captured, gone, unknown: sum((s) => s.unknown.total), survivedShare: captured + gone ? Math.round((captured / (captured + gone)) * 10_000) / 10_000 : null, capturedMc: sum((s) => s.capturedMc) };
}

const unknownShareOf = (signals: number, unknown: number): number | null => (signals ? Math.round((unknown / signals) * 10_000) / 10_000 : null);

const HORIZON_WORDS: Record<string, string> = { fifteen: "15-minute contracts", hourly: "Contracts on the hour", daily: "Contracts on the day" };

function pairsCuts(r: ReplayResult | undefined): ScoreCut[] {
  if (!r || !r.total.signals) return [];
  const some = (rows: CutRow[]): CutRow[] => rows.filter((x) => x.signals > 0);
  return [
    { by: "By contract", rows: some(Object.entries(r.byHorizon).map(([h, s]) => cutRow(HORIZON_WORDS[h] ?? h, s as ReplaySummary))) },
    {
      by: "By the age of the older of the two reads when the signal fired",
      rows: r.bySignal.readAge.map((c) => cutRow(c.cut, c.summary)),
      note: "A gap seen on an old read is more often a quote that has already moved than a price anyone could trade.",
    },
    { by: "By which venue's read was the older", rows: r.bySignal.olderRead.map((c) => cutRow(c.cut, c.summary)) },
    { by: "By the time left to the close when the signal fired", rows: r.bySignal.toClose.map((c) => cutRow(c.cut, c.summary)) },
  ].filter((c) => c.rows.length > 0);
}

function sportsCuts(r: CrossResult | undefined): ScoreCut[] {
  if (!r || !r.total.signals) return [];
  const phases: CutRow[] = [];
  if (r.byPhase.before?.signals) phases.push(cutRow("Before the start", r.byPhase.before));
  if (r.byPhase.live?.signals) phases.push(cutRow("In play", r.byPhase.live));
  const venues = r.byVenues.filter((v) => v.summary.signals > 0);
  const without = (venue: string) => venues.filter((v) => !v.venues.includes(venue as (typeof v.venues)[number])).map((v) => v.summary);
  const withVenue = (venue: string) => venues.filter((v) => v.venues.includes(venue as (typeof v.venues)[number])).map((v) => v.summary);
  const pairs: CutRow[] = venues.map((v) => cutRow(`${VENUE_NAME[v.venues[0]]} and ${VENUE_NAME[v.venues[1]]}`, v.summary));
  if (venues.length) {
    pairs.push(cutSum("Every pair with a Kalshi leg", withVenue("kalshi")));
    pairs.push(cutSum("Every pair with no Novig leg", without("novig")));
  }
  return [
    { by: "Before the start and in play", rows: phases, note: "In play a price moves with every score, so a pair seen a minute ago is more often gone, and a leg that fills alone is left open to the game." },
    { by: "By the two venues of the pair", rows: pairs, note: "A pair needs an account on both of its venues. The last two lines add the pairs up by what an account on Kalshi opens, and by what is left with no Novig account." },
  ].filter((c) => c.rows.length > 0);
}

const PAIRS_BASE = {
  id: "btc_pairs" as const,
  name: "Bitcoin contracts, Kalshi against Polymarket US",
  what: "Yes bought on one venue and No on the other for the same Bitcoin contract (15 minutes, the hour, the day). One of the two pays $1 at the close.",
};
const SPORTS_BASE = {
  id: "sports_crossings" as const,
  name: "Game winners across Kalshi, Polymarket US, Novig, ProphetX and Crypto.com",
  what: "One team bought on one venue and the other team on another venue for the same game. One of the two pays $1 when the game settles.",
};

/** The pairs replay's results (one per lag, one rule) as a path of the card. */
export function pathFromPairs(run: ReplayRun, everySec: number): ScorePath {
  const first: ReplayResult | undefined = run.results[0];
  const cutAt = run.results.find((r) => r.rule.lagSec === PAIRS_CUT_LAG);
  const rule = first?.rule ?? DEFAULT_RULE;
  const hours = hoursBetween(first?.firstCycleAt ?? null, first?.lastCycleAt ?? null);
  const signals = first?.total.signals ?? 0;
  return {
    ...PAIRS_BASE,
    rule: `A signal is a lock of at least ${rule.minEdgeCents}¢ per $1 pair after both venues' fees at ${rule.sizeContracts} contracts, with at least ${Math.max(rule.minSizeContracts, rule.sizeContracts)} contracts at the top of both books and both reads fresh.`,
    sizeContracts: rule.sizeContracts,
    everySec,
    stored: first?.cyclesRead ?? 0,
    firstAt: first?.firstCycleAt ?? null,
    lastAt: first?.lastCycleAt ?? null,
    hoursCovered: hours,
    signals,
    signalsPerDay: perDay(signals, hours),
    shownMc: first?.total.shownAtSignalMc ?? 0,
    shownAtBookMc: first?.total.shownAtBookMc ?? 0,
    rows: run.results.map((r) => ({
      lagSec: r.rule.lagSec,
      signals: r.total.signals,
      captured: r.total.captured,
      gone: r.total.gone.total,
      unknown: r.total.unknown.total,
      survivedShare: r.total.survivedShare,
      capturedMc: r.total.capturedMc,
      sentAnywayMc: r.total.sentAnywayMc,
      sentAnywayNotPriced: r.total.sentAnywayNotPriced,
      capturedAtBookMc: r.total.capturedAtBookMc,
      largestAtBookMc: r.total.largestAtBookMc,
      fillDelaySec: r.total.fillDelaySec,
      unknownShare: unknownShareOf(r.total.signals, r.total.unknown.total),
    })),
    cutLagSec: cutAt ? cutAt.rule.lagSec : null,
    cuts: pairsCuts(cutAt),
    notes: [...run.notes, ...(first?.notes ?? [])],
    assumptions: first?.assumptions ?? [],
  };
}

/** The sports crossings replay's results (one per lag, one rule) as a path of the card. */
export function pathFromCrosses(run: CrossRun, everySec: number): ScorePath {
  const first: CrossResult | undefined = run.results[0];
  const cutAt = run.results.find((r) => r.rule.lagSec === SPORTS_CUT_LAG);
  const rule = first?.rule ?? DEFAULT_CROSS_RULE;
  const hours = hoursBetween(first?.firstSnapshotAt ?? null, first?.lastSnapshotAt ?? null);
  const signals = first?.total.signals ?? 0;
  return {
    ...SPORTS_BASE,
    rule: `A signal is both teams for at least ${rule.minEdgeCents}¢ under $1 a pair after both venues' fees at ${rule.sizeContracts} contracts, with at least ${Math.max(rule.minSizeContracts, rule.sizeContracts)} contracts at the best level of both asks and the two books read no more than ${rule.maxReadSpanSec} seconds apart. One trade per game at a time.`,
    sizeContracts: rule.sizeContracts,
    everySec,
    stored: first?.snapshotsRead ?? 0,
    firstAt: first?.firstSnapshotAt ?? null,
    lastAt: first?.lastSnapshotAt ?? null,
    hoursCovered: hours,
    signals,
    signalsPerDay: perDay(signals, hours),
    shownMc: first?.total.shownAtSignalMc ?? 0,
    shownAtBookMc: first?.total.shownAtBookMc ?? 0,
    rows: run.results.map((r) => ({
      lagSec: r.rule.lagSec,
      signals: r.total.signals,
      captured: r.total.captured,
      gone: r.total.gone.total,
      unknown: r.total.unknown.total,
      survivedShare: r.total.survivedShare,
      capturedMc: r.total.capturedMc,
      sentAnywayMc: r.total.sentAnywayMc,
      sentAnywayNotPriced: r.total.sentAnywayNotPriced,
      capturedAtBookMc: r.total.capturedAtBookMc,
      largestAtBookMc: r.total.largestAtBookMc,
      fillDelaySec: r.total.fillDelaySec,
      unknownShare: unknownShareOf(r.total.signals, r.total.unknown.total),
    })),
    cutLagSec: cutAt ? cutAt.rule.lagSec : null,
    cuts: sportsCuts(cutAt),
    notes: [...run.notes, ...(first?.notes ?? [])],
    assumptions: first?.assumptions ?? [],
  };
}

/** A path that could not be read: named, with the reason, and no figure. */
function pathFailed(base: typeof PAIRS_BASE | typeof SPORTS_BASE, everySec: number, sizeContracts: number, error: string): ScorePath {
  return { ...base, rule: "", sizeContracts, everySec, stored: 0, firstAt: null, lastAt: null, hoursCovered: null, signals: 0, signalsPerDay: null, shownMc: 0, shownAtBookMc: 0, rows: [], cutLagSec: null, cuts: [], notes: [], assumptions: [], error };
}

/** The sports board's window tally as the routing read; null when the board has nothing yet. */
export function routingFrom(window: WindowTally | null | undefined, windowHours: number | null | undefined): RoutingRead | null {
  if (!window || !window.snapshots) return null;
  return {
    windowHours: windowHours ?? null,
    snapshots: window.snapshots,
    readings: window.readings,
    awayFromKalshi: window.readings - window.cheapest.kalshi,
    meanSavingCents: window.meanSavingRoutedCents,
    snapshotsWithCross: window.snapshotsWithCross,
  };
}

export interface ScorecardSources {
  /** the dir of the pairs cycle files and the collector's interval; null when the pairs page is off */
  pairs: { dir: string; intervalSec: number } | null;
  /** the dir of the sports snapshot files and the collector's interval; null when the sports page is off */
  sports: { dir: string; intervalSec: number } | null;
  /** the sports board's window, read when the card is built */
  routing?: () => RoutingRead | null;
  /** the dir of the index page's stored ladder lines, asked for when a card is built; null or absent when that page is off */
  indexes?: (() => { dir: string } | null) | { dir: string } | null;
}

const told = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 200);

/** Read both paths over the last `days` UTC days and assemble the card. A path that fails is on the card with its reason; the other still counts. */
export async function buildScorecard(sources: ScorecardSources, days: number, opts: { nowMs?: number; progress?: (words: string) => void; maxMs?: number; fetchImpl?: typeof fetch; pauseMs?: number } = {}): Promise<ScorecardData> {
  const nowMs = opts.nowMs ?? Date.now();
  const t0 = Date.now();
  const fromDay = firstDayOf(days, nowMs);
  const toDay = utcDay(nowMs);
  const maxMs = opts.maxMs ?? READ_MAX_MS;
  const paths: ScorePath[] = [];
  if (sources.pairs) {
    const { dir, intervalSec } = sources.pairs;
    try {
      const run = await replayDays({ dir, fromDay, toDay, rules: PAIRS_LAGS.map((lagSec) => ({ ...DEFAULT_RULE, lagSec })), keepTrades: 0, maxMs, progress: (at) => opts.progress?.(`Bitcoin contracts: reading ${at.file}`) });
      paths.push(pathFromPairs(run, intervalSec));
    } catch (err) {
      paths.push(pathFailed(PAIRS_BASE, intervalSec, DEFAULT_RULE.sizeContracts, told(err)));
    }
  }
  if (sources.sports) {
    const { dir, intervalSec } = sources.sports;
    try {
      const run = await crossReplayDays({ dir, fromDay, toDay, rules: SPORTS_LAGS.map((lagSec) => ({ ...DEFAULT_CROSS_RULE, lagSec })), intervalSec, keepTrades: 0, maxMs, progress: (at) => opts.progress?.(`Game winners: reading ${at.file}`) });
      paths.push(pathFromCrosses(run, intervalSec));
    } catch (err) {
      paths.push(pathFailed(SPORTS_BASE, intervalSec, DEFAULT_CROSS_RULE.sizeContracts, told(err)));
    }
  }
  let routing: RoutingRead | null = null;
  try {
    routing = sources.routing?.() ?? null;
  } catch {
    // the board's window is a nicety beside the replays: a fault there leaves the section out
  }
  let indexes: ScorecardData["indexes"] = null;
  try {
    const from = typeof sources.indexes === "function" ? sources.indexes() : sources.indexes;
    if (from) indexes = await gradeIndexes(from.dir, days, { nowMs, progress: opts.progress, fetchImpl: opts.fetchImpl, pauseMs: opts.pauseMs });
  } catch (err) {
    indexes = { error: told(err) };
  }
  return { builtAt: new Date(nowMs).toISOString(), days, fromDay, toDay, tookMs: Date.now() - t0, paths, indexes, routing, notCounted: NOT_COUNTED };
}

export type ScorecardView =
  | { state: "ready"; card: ScorecardData; ageSec: number; refreshing: boolean }
  | { state: "reading"; days: number; since: string; progress: string }
  | { state: "failed"; days: number; error: string };

/** Why a number of days cannot be read, in plain words; null when it can. */
export function daysProblem(raw: string | null): { days: number } | { error: string } {
  if (raw === null || raw.trim() === "") return { days: SCORECARD_DAYS.fallback };
  if (!/^[0-9]+$/.test(raw.trim())) return { error: `The number of days (days) is "${raw}", which is not a whole number.` };
  const days = Number(raw.trim());
  if (days < 1 || days > SCORECARD_DAYS.max) return { error: `The scorecard reads from 1 to ${SCORECARD_DAYS.max} days; ${days} were asked for.` };
  return { days };
}

/**
 * The card, built off the request and kept. One read at a time: a view while one runs is told
 * how far it is; a view of a kept card gets it at once, and starts a new read when the card is
 * older than it is kept for or was built over a different number of days.
 */
export class Scorecard {
  private kept: { card: ScorecardData; atMs: number } | null = null;
  private running: { days: number; sinceMs: number; progress: string } | null = null;
  private failed: { days: number; error: string; atMs: number } | null = null;
  private readonly clock: () => number;
  private readonly keepMs: number;
  private readonly log: (line: string) => void;

  constructor(
    private readonly sources: ScorecardSources,
    private readonly opts: { clock?: () => number; keepMs?: number; log?: (line: string) => void; fetchImpl?: typeof fetch; pauseMs?: number } = {},
  ) {
    this.clock = opts.clock ?? Date.now;
    this.keepMs = opts.keepMs ?? KEEP_MS;
    this.log = opts.log ?? ((line) => console.log(line));
  }

  /** The read in progress, for a test or a caller that wants to wait on it; null when none runs. */
  pending: Promise<void> | null = null;

  private start(days: number): void {
    const nowMs = this.clock();
    this.running = { days, sinceMs: nowMs, progress: "Starting." };
    this.pending = buildScorecard(this.sources, days, {
      nowMs,
      fetchImpl: this.opts.fetchImpl,
      pauseMs: this.opts.pauseMs,
      progress: (words) => {
        if (this.running) this.running.progress = words;
      },
    })
      .then(
        (card) => {
          this.kept = { card, atMs: this.clock() };
          this.failed = null;
          this.log(`[scorecard] built over ${days} days in ${Math.round(card.tookMs / 1000)}s`);
        },
        (err) => {
          this.failed = { days, error: told(err), atMs: this.clock() };
          this.log(`[scorecard] the read failed: ${this.failed.error}`);
        },
      )
      .finally(() => {
        this.running = null;
        this.pending = null;
      });
  }

  view(days: number = SCORECARD_DAYS.fallback): ScorecardView {
    const nowMs = this.clock();
    const kept = this.kept && this.kept.card.days === days ? this.kept : null;
    const fresh = kept !== null && nowMs - kept.atMs <= this.keepMs;
    const failedNow = this.failed && this.failed.days === days && nowMs - this.failed.atMs < RETRY_MS ? this.failed : null;
    if (!this.running && !fresh && !failedNow) this.start(days);
    if (kept) return { state: "ready", card: kept.card, ageSec: Math.max(0, Math.round((nowMs - kept.atMs) / 1000)), refreshing: Boolean(this.running) };
    if (this.running) return { state: "reading", days: this.running.days, since: new Date(this.running.sinceMs).toISOString(), progress: this.running.progress };
    return { state: "failed", days, error: failedNow?.error ?? "The read did not start." };
  }
}
