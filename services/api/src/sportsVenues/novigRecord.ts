/**
 * The replay of Novig's finished game-winner markets (novig.ts), as one file that ships with
 * the code: novigSeed/record.json. It is derived, not collected: scripts/sportsNovigBuild.ts
 * reads the venue's public daily trade files and the games file beside the record, and writes
 * it. The service only reads it: nothing here calls the venue while the service runs.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FeeTerms } from "./analytics";
import { DKEX_RUNS_KEPT, DKEX_RUN_MIN_PRICES, DKEX_RUN_SEASON_MS, runOfCapsule, storiesKept, type DkexGameRun } from "./dkexRecord";
import { NOVIG_FEE, capsuleOfNovig, type NovigGame } from "./novig";
import { REPLAY_VERSION, replayGame, sumReplays, type GameReplay, type ReplayReport } from "./tapeReplay";

export const NOVIG_RECORD_VERSION = 1;
export const NOVIG_RECORD_PATH = fileURLToPath(new URL("./novigSeed/record.json", import.meta.url));
/** the games' names, starts and results as the venue's history gave them, a line a market */
export const NOVIG_GAMES_PATH = fileURLToPath(new URL("./novigSeed/games.jsonl", import.meta.url));

export interface NovigRecord {
  v: number;
  /** the replay's own version: a file of another is not read */
  replay: number;
  builtAt: string;
  /** the first and last day's file read, YYYY-MM-DD (Eastern days), and how many */
  firstDay: string;
  lastDay: string;
  days: number;
  /** the leagues read, as the venue names them */
  leagues: string[];
  fee: FeeTerms;
  /**
   * Every taker's trade on the venue in those days, the part of it that is combos, the part
   * that is game-winner markets of the leagues read, and of that part the trades of less than
   * $1, which are not read; contracts are whole.
   */
  exchange: { takes: number; contracts: number; comboTakes: number; comboContracts: number; winnerTakes: number; winnerContracts: number; underTakes: number; underContracts: number };
  /** game-winner markets of those leagues with a trade in the days read; the report counts the ones that finished with a result */
  listed: number;
  /** of those, not settled by the end of the last day read: counted once their day is */
  unfinished: number;
  /** settled with no result to count: a push, or voided at a price */
  noResult: number;
  /** the totals and the latest stories; the per-game rows are not kept */
  report: ReplayReport;
  /** the latest games of each league with their prices, latest first */
  runs: DkexGameRun[];
}

/** One game replayed, named as the venue writes it: "Away at Home". */
export function replayNovigGame(g: NovigGame, fee: FeeTerms = NOVIG_FEE): GameReplay {
  return replayGame(capsuleOfNovig(g), fee);
}

/**
 * The record of a set of games, earliest start first: the totals, the latest stories of each
 * league, no per-game rows, and the latest games of each league with their prices.
 */
export function novigRecordOf(games: Iterable<NovigGame>, given: Omit<NovigRecord, "v" | "replay" | "fee" | "report" | "noResult" | "runs">, fee: FeeTerms = NOVIG_FEE): NovigRecord {
  const latest = new Map<string, DkexGameRun[]>();
  let lastStart = 0;
  function* replays(): Iterable<GameReplay> {
    for (const g of games) {
      const c = capsuleOfNovig(g);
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
    v: NOVIG_RECORD_VERSION,
    replay: REPLAY_VERSION,
    ...given,
    noResult: report.noResult.length,
    fee,
    report: { ...report, stories: storiesKept(report.stories), games: [], noResult: [] },
    runs,
  };
}

/** The same record, whenever each was built. */
export const sameNovigRecord = (a: NovigRecord, b: NovigRecord): boolean => JSON.stringify({ ...a, builtAt: "" }) === JSON.stringify({ ...b, builtAt: "" });

/**
 * Why `next` should not take the place of `prev`, or null when it may: it ends earlier, starts
 * later, reads fewer days or counts fewer games, which means files went missing on the way.
 */
export function novigStepsBack(prev: NovigRecord | null, next: NovigRecord): string | null {
  if (!prev) return null;
  if (next.lastDay < prev.lastDay) return `it ends on ${next.lastDay} and the record in place ends on ${prev.lastDay}`;
  if (next.firstDay > prev.firstDay) return `it starts on ${next.firstDay} and the record in place starts on ${prev.firstDay}`;
  if (next.days < prev.days) return `it reads ${next.days} days and the record in place reads ${prev.days}`;
  if (next.report.all.games < prev.report.all.games) return `it counts ${next.report.all.games} finished games and the record in place counts ${prev.report.all.games}`;
  return null;
}

/** The file, or null when there is none or it is of another version. */
export function loadNovigRecord(path: string = NOVIG_RECORD_PATH): NovigRecord | null {
  try {
    if (!existsSync(path)) return null;
    const r = JSON.parse(readFileSync(path, "utf8")) as NovigRecord;
    return r && r.v === NOVIG_RECORD_VERSION && r.replay === REPLAY_VERSION && r.report?.all ? r : null;
  } catch {
    return null;
  }
}
