/**
 * The replay of UDX's finished game-winner contracts (underdog.ts), as one file that ships with
 * the code: underdogSeed/record.json. It is derived, not collected:
 * scripts/sportsUnderdogBuild.ts reads the exchange's public daily files and the games file
 * beside the record, and writes it. The service only reads it: nothing here calls the exchange
 * or the schedule while the service runs.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FeeTerms } from "./analytics";
import { DKEX_RUNS_KEPT, DKEX_RUN_MIN_PRICES, DKEX_RUN_SEASON_MS, runOfCapsule, storiesKept, type DkexGameRun } from "./dkexRecord";
import { pairWidths } from "./rothera";
import { REPLAY_VERSION, replayGame, sumReplays, type GameReplay, type ReplayReport } from "./tapeReplay";
import { UNDERDOG_SALE_UNDER, capsuleOfUnderdog, type UnderdogGame } from "./underdog";

/**
 * What the exchange charges an order that takes the price: 0.07 × contracts × price ×
 * (1 − price), which is 1.75 cents a contract at 50 cents and less either side of it. An order
 * left resting pays a quarter of that. It is counted on the purchase and again on the lock, at
 * the taker's rate both times. Read from UDX's fee schedule as others report it (in effect
 * since September 11, 2026; four reviews give the same formula), not from the schedule itself.
 */
export const UNDERDOG_FEE: FeeTerms = { theta: 0.07 };
export const UNDERDOG_FEE_WORDS = "at most 1.75¢ a contract";

export const UNDERDOG_RECORD_VERSION = 1;
/** a league of the record as a sentence names it */
export const UNDERDOG_LEAGUE_WORDS: Record<string, string> = { nfl: "the NFL", cfb: "college football", mlb: "MLB", nba: "the NBA", nhl: "the NHL", wnba: "the WNBA" };
export const UNDERDOG_RECORD_PATH = fileURLToPath(new URL("./underdogSeed/record.json", import.meta.url));
/** the games' starts, names and results as the schedule gave them, a line a game */
export const UNDERDOG_GAMES_PATH = fileURLToPath(new URL("./underdogSeed/games.jsonl", import.meta.url));

/** Trades, the contracts in them (whole) and what was paid for them at the trade's price, dollars (whole). */
export interface UnderdogVolume {
  prints: number;
  contracts: number;
  usd: number;
}

export interface UnderdogRecord {
  v: number;
  /** the replay's own version: a file of another is not read */
  replay: number;
  builtAt: string;
  /** the first and last day with trades read, YYYY-MM-DD, and how many days had any */
  firstDay: string;
  lastDay: string;
  days: number;
  /** the leagues read, as the report names them */
  leagues: string[];
  fee: FeeTerms;
  /** what a trade read as a sale was kept under its price, cents */
  saleUnderCents: number;
  /**
   * How wide the book was, as the counted games' trades show it: the trades whose price and the
   * other contract's last price add to more than $1, and of those the ones that add to no more
   * than $1 and `saleUnderCents`.
   */
  pairs: { over: number; within: number };
  /**
   * Every trade on the exchange in those days; the part of it that is combos; the part that is
   * who wins a whole game, in any league; and of that the contracts of the leagues read.
   */
  exchange: { all: UnderdogVolume; combos: UnderdogVolume; games: UnderdogVolume; winners: UnderdogVolume };
  /**
   * The two files against each other, on the contracts read: the days a contract traded, and
   * of those the days its trades add to the contracts the market file gives for it.
   */
  whole: { rows: number; agree: number };
  /** trades of those contracts at 0 or 100 cents, passed over */
  edge: number;
  /** games of those leagues seen with two contracts; the report counts the ones that finished with a result */
  listed: number;
  /** of those, with no trade */
  untraded: number;
  /** dated after the last day read, or not final on the schedule */
  unfinished: number;
  /** final on the schedule, not yet paid out in the files read */
  unsettled: number;
  /** the schedule has no one game for it */
  noStart: number;
  /** two events of the exchange for one game of the schedule */
  twice: number;
  /** final with no winner: a tie */
  noResult: number;
  /** the totals and the latest stories; the per-game rows are not kept */
  report: ReplayReport;
  /** the latest games of each league with their prices, latest first */
  runs: DkexGameRun[];
}

/** One game replayed, named "Away at Home". */
export function replayUnderdogGame(g: UnderdogGame, fee: FeeTerms = UNDERDOG_FEE): GameReplay {
  return replayGame(capsuleOfUnderdog(g), fee);
}

/**
 * The record of a set of games, earliest start first: the totals, the latest stories of each
 * league, no per-game rows, and the latest games of each league with their prices.
 */
export function underdogRecordOf(games: Iterable<UnderdogGame>, given: Omit<UnderdogRecord, "v" | "replay" | "fee" | "saleUnderCents" | "pairs" | "report" | "noResult" | "runs">, fee: FeeTerms = UNDERDOG_FEE): UnderdogRecord {
  const latest = new Map<string, DkexGameRun[]>();
  let lastStart = 0;
  const pairs = { over: 0, within: 0 };
  function* replays(): Iterable<GameReplay> {
    for (const g of games) {
      const c = capsuleOfUnderdog(g);
      if (c.winner) {
        const w = pairWidths(g, UNDERDOG_SALE_UNDER);
        pairs.over += w.over;
        pairs.within += w.within;
      }
      const run = runOfCapsule(c, fee, DKEX_RUN_MIN_PRICES);
      if (run) {
        const kept = latest.get(run.league) ?? [];
        kept.push(run);
        if (kept.length > DKEX_RUNS_KEPT) kept.shift();
        latest.set(run.league, kept);
      }
      lastStart = Math.max(lastStart, c.startMs);
      yield replayGame(c, fee);
    }
  }
  const report = sumReplays(replays());
  const runs = [...latest.values()]
    .flat()
    .filter((r) => r.startMs >= lastStart - DKEX_RUN_SEASON_MS)
    .sort((a, b) => b.startMs - a.startMs || (a.event < b.event ? -1 : 1));
  return {
    v: UNDERDOG_RECORD_VERSION,
    replay: REPLAY_VERSION,
    ...given,
    noResult: report.noResult.length,
    fee,
    saleUnderCents: UNDERDOG_SALE_UNDER / 100,
    pairs,
    report: { ...report, stories: storiesKept(report.stories), games: [], noResult: [] },
    runs,
  };
}

/** The same record, whenever each was built. */
export const sameUnderdogRecord = (a: UnderdogRecord, b: UnderdogRecord): boolean => JSON.stringify({ ...a, builtAt: "" }) === JSON.stringify({ ...b, builtAt: "" });

/**
 * Why `next` should not take the place of `prev`, or null when it may: it ends earlier, starts
 * later, reads fewer days or counts fewer games, which means files went missing on the way.
 */
export function underdogStepsBack(prev: UnderdogRecord | null, next: UnderdogRecord): string | null {
  if (!prev) return null;
  if (next.lastDay < prev.lastDay) return `it ends on ${next.lastDay} and the record in place ends on ${prev.lastDay}`;
  if (next.firstDay > prev.firstDay) return `it starts on ${next.firstDay} and the record in place starts on ${prev.firstDay}`;
  if (next.days < prev.days) return `it reads ${next.days} days and the record in place reads ${prev.days}`;
  if (next.report.all.games < prev.report.all.games) return `it counts ${next.report.all.games} finished games and the record in place counts ${prev.report.all.games}`;
  return null;
}

/** The file, or null when there is none or it is of another version. */
export function loadUnderdogRecord(path: string = UNDERDOG_RECORD_PATH): UnderdogRecord | null {
  try {
    if (!existsSync(path)) return null;
    const r = JSON.parse(readFileSync(path, "utf8")) as UnderdogRecord;
    return r && r.v === UNDERDOG_RECORD_VERSION && r.replay === REPLAY_VERSION && r.report?.all ? r : null;
  } catch {
    return null;
  }
}
