/**
 * The I/O beside crossReplay.ts: reads the sports snapshot day files (plain or gzip) as a
 * stream and feeds the lines to one replay per rule, so several lags share one pass over the
 * disk. Also what the CLI and the /api/crossings route share: reading a request into rules,
 * the caps, and the plain-text table.
 *
 * Read-only. A day that exists in both forms is read from the `.jsonl` (dayFiles.ts). A
 * snapshot line is the whole board (about 80 KB with 58 games), so the read gives the event
 * loop back every few lines and a replay inside the collector's process does not hold up a
 * cycle. A request over its caps is refused in plain words, never trimmed to fit.
 */

import { basename } from "node:path";
import { listDayFiles, readLines, readablePath, utcDay } from "../btcCurve/dayFiles";
import { ReplayRefused, centsText } from "../btcCurve/pairsReplayLoader";
import { CROSS_ASSUMPTIONS, DEFAULT_CROSS_RULE, createCrossReplay, crossRuleProblem, parseSnapshotLine, type CrossResult, type CrossRule, type CrossSummary, type Phase } from "./crossReplay";
import { VENUE_NAME } from "./types";

/** The family name of the snapshot files in the sports data dir. */
export const SNAPSHOT_FAMILY = "snapshots";

export interface CrossDaysOptions {
  dir: string;
  /** first and last UTC day to read, YYYY-MM-DD, inclusive; unset is open-ended */
  fromDay?: string;
  toDay?: string;
  rules: CrossRule[];
  /** the collector's interval the files were written at, seconds */
  intervalSec?: number;
  /** trades listed per rule */
  keepTrades?: number;
  /** lines between handing the event loop back */
  yieldEveryLines?: number;
  /** refuse once more lines than this have been read */
  maxLines?: number;
  /** refuse once the read has taken longer than this */
  maxMs?: number;
  /** told as the read goes, for whoever shows how far it is */
  progress?: (at: { file: string; linesRead: number }) => void;
  /** test seam */
  clock?: () => number;
}

export interface CrossFileRead {
  file: string;
  day: string;
  lines: number;
  /** set when the file could not be read to its end; what was read before the break is kept */
  error?: string;
}

export interface CrossRun {
  fromDay: string | null;
  toDay: string | null;
  files: CrossFileRead[];
  linesRead: number;
  ms: number;
  /** what the files could not give, in plain words */
  notes: string[];
  /** one result per rule, in the order given */
  results: CrossResult[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (s: string): boolean => DAY.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`)) && utcDay(Date.parse(`${s}T00:00:00Z`)) === s;
const COMMAND = "the command-line replay (scripts/sportsCrossReplay.ts)";

export async function crossReplayDays(opts: CrossDaysOptions): Promise<CrossRun> {
  for (const d of [opts.fromDay, opts.toDay]) if (d !== undefined && !isDay(d)) throw new ReplayRefused(`"${d}" is not a day. Write it as YYYY-MM-DD.`);
  if (opts.fromDay && opts.toDay && opts.fromDay > opts.toDay) throw new ReplayRefused(`The first day (${opts.fromDay}) is after the last day (${opts.toDay}).`);
  if (!opts.rules.length) throw new ReplayRefused("No rule was given.");
  for (const rule of opts.rules) {
    const problem = crossRuleProblem(rule);
    if (problem) throw new ReplayRefused(problem);
  }
  const clock = opts.clock ?? Date.now;
  const t0 = clock();
  const every = Math.max(1, opts.yieldEveryLines ?? 8);
  const replays = opts.rules.map((rule) => createCrossReplay(rule, { intervalSec: opts.intervalSec, keepTrades: opts.keepTrades }));
  const files: CrossFileRead[] = [];
  const notes: string[] = [];
  let linesRead = 0;

  const wanted = listDayFiles(opts.dir, [SNAPSHOT_FAMILY]).filter((f) => (!opts.fromDay || f.day >= opts.fromDay) && (!opts.toDay || f.day <= opts.toDay));
  for (const f of wanted) {
    const path = readablePath(f);
    const read: CrossFileRead = { file: basename(path), day: f.day, lines: 0 };
    files.push(read);
    try {
      for await (const line of readLines(path)) {
        linesRead += 1;
        read.lines += 1;
        if (opts.maxLines !== undefined && linesRead > opts.maxLines) {
          throw new ReplayRefused(`This range holds more than ${opts.maxLines} stored snapshots, which is more than one request reads. Ask for fewer days, or run ${COMMAND}, which has no such limit.`);
        }
        const parsed = parseSnapshotLine(line);
        for (const r of replays) r.push(parsed, f.day);
        if (linesRead % every === 0) {
          opts.progress?.({ file: read.file, linesRead });
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (opts.maxMs !== undefined && clock() - t0 > opts.maxMs) {
            throw new ReplayRefused(`This range took longer than ${Math.round(opts.maxMs / 1000)} seconds to read and was stopped. Ask for fewer days, or run ${COMMAND}.`);
          }
        }
      }
    } catch (err) {
      if (err instanceof ReplayRefused) throw err;
      read.error = (err as Error).message.slice(0, 160);
      notes.push(`${read.file} could not be read to its end (${read.error}). ${read.lines} lines were read before the break; the rest of that day is missing, and a trade waiting on it is unknown.`);
    }
  }
  if (!wanted.length) notes.push(`No snapshot files (${SNAPSHOT_FAMILY}-YYYY-MM-DD.jsonl or .jsonl.gz) for ${rangeWords(opts.fromDay, opts.toDay)} in the data dir.`);
  return { fromDay: opts.fromDay ?? wanted[0]?.day ?? null, toDay: opts.toDay ?? wanted[wanted.length - 1]?.day ?? null, files, linesRead, ms: clock() - t0, notes, results: replays.map((r) => r.result()) };
}

function rangeWords(from?: string, to?: string): string {
  if (from && to) return from === to ? from : `${from} to ${to}`;
  if (from) return `${from} onward`;
  if (to) return `days up to ${to}`;
  return "any day";
}

/* ---- a request, as the CLI flags and the route's query both give it ---- */

export interface CrossCaps {
  maxLags: number;
  maxLagSec: number;
  /** the route only: the most days back one request reads */
  maxDays?: number;
}

export interface CrossRequest {
  rules: CrossRule[];
  /** days back from today, today included; null when the caller gave none */
  days: number | null;
}

const NUMBER = /^[0-9]+(\.[0-9]+)?$/;
const WHOLE = /^[0-9]+$/;
const PHASE_NAMES: Record<string, Phase> = { before: "before", pregame: "before", live: "live", inplay: "live" };

/**
 * Read `edge`, `size`, `trade`, `lag`, `span`, `phase`, `tolerance` and `days` into one rule per
 * lag. A value that is there but cannot be read is refused, not replaced by the default; a
 * value over a cap is refused, not lowered to it.
 */
export function crossRequestFrom(get: (name: string) => string | null | undefined, caps: CrossCaps): CrossRequest {
  const text = (name: string): string | null => {
    const v = get(name);
    return v === null || v === undefined || v.trim() === "" ? null : v.trim();
  };
  const number = (name: string, what: string, fallback: number): number => {
    const v = text(name);
    if (v === null) return fallback;
    if (!NUMBER.test(v)) throw new ReplayRefused(`${what} (${name}) is "${v}", which is not a number.`);
    return Number(v);
  };
  const count = (name: string, what: string, fallback: number): number => {
    const v = text(name);
    if (v === null) return fallback;
    if (!WHOLE.test(v) || !Number.isSafeInteger(Number(v))) throw new ReplayRefused(`${what} (${name}) is "${v}", which is not a whole number.`);
    return Number(v);
  };

  const minEdgeCents = number("edge", "The minimum edge in cents", DEFAULT_CROSS_RULE.minEdgeCents);
  const minSizeContracts = count("size", "The size in contracts", DEFAULT_CROSS_RULE.minSizeContracts);
  const sizeContracts = count("trade", "The size traded in contracts", minSizeContracts);
  const maxReadSpanSec = number("span", "The most two reads may be apart in seconds", DEFAULT_CROSS_RULE.maxReadSpanSec);
  const gapToleranceSec = number("tolerance", "The gap tolerance in seconds", DEFAULT_CROSS_RULE.gapToleranceSec);

  const lagText = text("lag");
  const lagSecs = lagText === null ? [DEFAULT_CROSS_RULE.lagSec] : lagText.split(",").map((s) => {
    const l = s.trim();
    if (!NUMBER.test(l)) throw new ReplayRefused(`A lag (lag) is "${l}", which is not a number of seconds. Write lags as a list, for example 0,60,300.`);
    return Number(l);
  });
  if (lagSecs.length > caps.maxLags) throw new ReplayRefused(`${lagSecs.length} lags were asked for; one request takes at most ${caps.maxLags}.`);
  if (new Set(lagSecs).size !== lagSecs.length) throw new ReplayRefused("A lag is given twice.");
  for (const l of lagSecs) if (l > caps.maxLagSec) throw new ReplayRefused(`A lag of ${l} seconds is over the limit of ${caps.maxLagSec}.`);

  const phaseText = text("phase");
  const phases = phaseText === null ? [...DEFAULT_CROSS_RULE.phases] : phaseText.split(",").map((s) => {
    const p = PHASE_NAMES[s.trim().toLowerCase()];
    if (!p) throw new ReplayRefused(`"${s.trim()}" is not a phase. Use before (the start) or live (in play).`);
    return p;
  });

  let days: number | null = null;
  if (text("days") !== null) {
    days = count("days", "The number of days", 1);
    if (days < 1) throw new ReplayRefused("The number of days (days) must be 1 or more.");
    if (caps.maxDays !== undefined && days > caps.maxDays) throw new ReplayRefused(`${days} days were asked for; one request reads at most ${caps.maxDays}. Run ${COMMAND} for a longer range.`);
  }

  const rules = lagSecs.map((lagSec) => ({ minEdgeCents, minSizeContracts, sizeContracts, lagSec, maxReadSpanSec, phases, gapToleranceSec }));
  for (const rule of rules) {
    const problem = crossRuleProblem(rule);
    if (problem) throw new ReplayRefused(problem);
  }
  return { rules, days };
}

/* ---- the plain-text table ---- */

const PHASE_NAME: Record<Phase, string> = { before: "before the start", live: "in play" };

function table(head: string[], rows: string[][]): string[] {
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(width[i]) : c.padStart(width[i]))).join("  ").trimEnd();
  return [line(head), ...rows.map(line)];
}

const SUMMARY_HEAD = ["signals", "captured", "gone", "(edge/size)", "unknown", "captured c", "at book size c", "median edge c", "sent anyway c", "survived"];

function summaryCells(s: CrossSummary): string[] {
  return [
    String(s.signals),
    String(s.captured),
    String(s.gone.total),
    `(${s.gone.edge}/${s.gone.size})`,
    String(s.unknown.total),
    centsText(s.capturedMc),
    centsText(s.capturedAtBookMc),
    s.medianCapturedEdgeMc === null ? "none" : centsText(s.medianCapturedEdgeMc),
    centsText(s.sentAnywayMc) + (s.sentAnywayNotPriced ? ` (+${s.sentAnywayNotPriced} not priced)` : ""),
    s.survivedShare === null ? "no known outcome" : `${(s.survivedShare * 100).toFixed(1)}%`,
  ];
}

/** The run as text a person can read in a terminal or paste. */
export function crossReplayText(run: CrossRun, opts: { dir?: string; trades?: boolean } = {}): string {
  const out: string[] = [];
  const first = run.results[0];
  out.push("Sports crossings replay. Paper only: no order was sent.");
  if (opts.dir) out.push(`Data dir: ${opts.dir}`);
  out.push(`Days: ${rangeWords(run.fromDay ?? undefined, run.toDay ?? undefined)}. Files read: ${run.files.length}. Lines read: ${run.linesRead}, in ${run.ms} ms.`);
  if (first) {
    const r = first.rule;
    out.push(
      `Rule: the away side on one venue and the home side on another for at least ${r.minEdgeCents} c under $1 a pair after both venues' fees, at ${r.sizeContracts} contracts traded; at least ${Math.max(r.minSizeContracts, r.sizeContracts)} contracts at the best level of both asks; the two books read no more than ${r.maxReadSpanSec} s apart; games ${r.phases.map((p) => PHASE_NAME[p]).join(" and ")}; fill snapshot at most one interval (${first.intervalSec} s) plus ${r.gapToleranceSec} s late.`,
    );
    out.push(`Snapshots replayed: ${first.snapshotsRead}, ${first.snapshotsWithCross} of them with a cross that meets the rule. Lines skipped: ${first.linesSkipped}. Days covered: ${first.daysCovered}.${first.firstSnapshotAt ? ` From ${first.firstSnapshotAt} to ${first.lastSnapshotAt}.` : ""}`);
  }
  for (const n of run.notes) out.push(`Note: ${n}`);
  if (first) for (const n of first.notes) out.push(`Note: ${n}`);
  out.push("");
  out.push("Money is in cents (c). Captured is for the size traded; at book size is the same trades at the whole of the thinner best level. Edges are cents per $1 pair. Unknown is not captured, not gone and not zero.");
  out.push("");
  out.push("All games, by lag:");
  out.push(...table(["lag", ...SUMMARY_HEAD], run.results.map((r) => [`${r.rule.lagSec} s${r.rule.lagSec === 0 ? " *" : ""}`, ...summaryCells(r.total)])));
  if (run.results.some((r) => r.rule.lagSec === 0)) out.push("* lag 0 fills at the signal snapshot itself: an upper bound nobody achieves.");
  for (const r of run.results) {
    out.push("");
    out.push(`Lag ${r.rule.lagSec} s. ${r.lagLabel}`);
    const u = r.total.unknown;
    if (u.total) out.push(`Unknown ${u.total}: no stored snapshot in time ${u.noSnapshot}${r.signalsOpenAtEnd ? ` (${r.signalsOpenAtEnd} of them because the data ends first)` : ""}, a venue or a leg not read at the fill ${u.noRead}, the two reads too far apart at the fill ${u.slowRead}.`);
    if (r.total.fillDelaySec) out.push(`Signal to fill snapshot: median ${r.total.fillDelaySec.median} s, longest ${r.total.fillDelaySec.max} s. Shown at the signal snapshots: ${centsText(r.total.shownAtSignalMc)} c for the size traded, ${centsText(r.total.shownAtBookMc)} c at book size.`);
    if (r.total.captured) out.push(`At book size: ${r.total.capturedAtBookContracts} contracts over ${r.total.captured} trades, ${centsText(r.total.capturedAtBookPaidMc)} c paid for them until the games settle; the largest single trade is ${centsText(r.total.largestAtBookMc ?? 0)} c of the ${centsText(r.total.capturedAtBookMc)} c.`);
    out.push(...table(["phase", ...SUMMARY_HEAD], r.rule.phases.map((p) => [PHASE_NAME[p], ...summaryCells(r.byPhase[p] as CrossSummary)])));
    if (r.byVenues.length) {
      out.push("");
      out.push(...table(["venues", ...SUMMARY_HEAD], r.byVenues.map((v) => [v.venues.map((x) => VENUE_NAME[x]).join(" and "), ...summaryCells(v.summary)])));
    }
    const leagues = Object.entries(r.byLeague);
    if (leagues.length) {
      out.push("");
      out.push(...table(["league", ...SUMMARY_HEAD], leagues.map(([league, s]) => [league.toUpperCase(), ...summaryCells(s)])));
    }
    out.push("");
    out.push(...table(
      ["day", "snapshots", "skipped", "signals", "captured", "gone", "unknown", "captured c", "at book size c", "sent anyway c"],
      r.days.map((d) => [d.day, String(d.snapshotsRead), String(d.linesSkipped), String(d.signals), String(d.captured), String(d.gone), String(d.unknown), centsText(d.capturedMc), centsText(d.capturedAtBookMc), centsText(d.sentAnywayMc)]),
    ));
    if (opts.trades && r.trades.length) {
      out.push("");
      out.push(...table(
        ["signal at", "game", "phase", "away on", "home on", "signal edge c", "book size", "outcome", "why", "fill at", "fill edge c", "captured c", "at book size c"],
        r.trades.map((t) => [t.signalAt, `${t.league.toUpperCase()} ${t.label}`, PHASE_NAME[t.phase], VENUE_NAME[t.awayOn], VENUE_NAME[t.homeOn], centsText(t.signalEdgeMc), String(t.signalBookContracts), t.outcome, t.why ?? "", t.fillAt ?? "none", t.fillEdgeMc === null ? "" : centsText(t.fillEdgeMc), centsText(t.capturedMc), centsText(t.capturedAtBookMc)]),
      ));
      if (r.tradesNotListed) out.push(`  ${r.tradesNotListed} more trades not listed.`);
    }
  }
  out.push("");
  out.push("What this does not model:");
  for (const a of CROSS_ASSUMPTIONS) out.push(`- ${a}`);
  return out.join("\n") + "\n";
}
