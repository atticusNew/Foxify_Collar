/**
 * The replay of Rothera's finished game-winner contracts (rothera.ts), as one file that ships
 * with the code: rotheraSeed/record.json. It is derived, not collected:
 * scripts/sportsRotheraBuild.ts reads the exchange's public daily files and the games file
 * beside the record, and writes it. The service only reads it: nothing here calls the exchange
 * or the schedule while the service runs.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FeeTerms } from "./analytics";
import { DKEX_RUNS_KEPT, DKEX_RUN_MIN_PRICES, DKEX_RUN_SEASON_MS, runOfCapsule, storiesKept, type DkexGameRun } from "./dkexRecord";
import { ROTHERA_SALE_UNDER, capsuleOfRothera, pairWidths, type RotheraGame } from "./rothera";
import { REPLAY_VERSION, replayGame, sumReplays, type GameReplay, type ReplayReport } from "./tapeReplay";

/**
 * What a Robinhood customer pays per contract, to buy and again to sell. Robinhood's own
 * commission is a share of price times one minus price (a tenth, or a twentieth with Gold),
 * and no more than 1 cent a contract. It gives the exchange's fee as up to 1 cent a contract;
 * the fee schedule Rothera filed (May 20, 2026) charges nothing. The flat 2 cents is counted
 * at every price, which is the most the two can come to.
 */
export const ROTHERA_FEE: FeeTerms = { theta: 0, flat: 2 };
export const ROTHERA_FEE_WORDS = "2¢ a contract";

export const ROTHERA_RECORD_VERSION = 1;
export const ROTHERA_RECORD_PATH = fileURLToPath(new URL("./rotheraSeed/record.json", import.meta.url));
/** the games' starts, names and results as the schedule gave them, a line a game */
export const ROTHERA_GAMES_PATH = fileURLToPath(new URL("./rotheraSeed/games.jsonl", import.meta.url));

export interface RotheraRecord {
  v: number;
  /** the replay's own version: a file of another is not read */
  replay: number;
  builtAt: string;
  /** the first and last day's file read, YYYY-MM-DD, and how many */
  firstDay: string;
  lastDay: string;
  days: number;
  /** the leagues read, as the exchange names them */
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
   * Every trade on the exchange in those days, the part of it that is game-winner contracts of
   * any league, and of that the part that is the leagues read; contracts are whole.
   */
  exchange: { prints: number; contracts: number; gamePrints: number; gameContracts: number; winnerPrints: number; winnerContracts: number };
  /** games of those leagues seen with two contracts; the report counts the ones that finished with a result */
  listed: number;
  /** of those, not settled by the end of the last day read: counted once their day is */
  unfinished: number;
  /** settled, and the schedule has no one game for it, so it has no start */
  noStart: number;
  /** settled with a result the schedule does not bear out */
  notBorneOut: number;
  /** settled with no result to count: a tie, a void, a game with no settlement price */
  noResult: number;
  /** the totals and the latest stories; the per-game rows are not kept */
  report: ReplayReport;
  /** the latest games of each league with their prices, latest first */
  runs: DkexGameRun[];
}

/** One game replayed, named "Away at Home". */
export function replayRotheraGame(g: RotheraGame, fee: FeeTerms = ROTHERA_FEE): GameReplay {
  return replayGame(capsuleOfRothera(g), fee);
}

/**
 * The record of a set of games, earliest start first: the totals, the latest stories of each
 * league, no per-game rows, and the latest games of each league with their prices.
 */
export function rotheraRecordOf(games: Iterable<RotheraGame>, given: Omit<RotheraRecord, "v" | "replay" | "fee" | "saleUnderCents" | "pairs" | "report" | "noResult" | "runs">, fee: FeeTerms = ROTHERA_FEE): RotheraRecord {
  const latest = new Map<string, DkexGameRun[]>();
  let lastStart = 0;
  const pairs = { over: 0, within: 0 };
  function* replays(): Iterable<GameReplay> {
    for (const g of games) {
      const c = capsuleOfRothera(g);
      if (c.winner) {
        const w = pairWidths(g);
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
    v: ROTHERA_RECORD_VERSION,
    replay: REPLAY_VERSION,
    ...given,
    noResult: report.noResult.length,
    fee,
    saleUnderCents: ROTHERA_SALE_UNDER / 100,
    pairs,
    report: { ...report, stories: storiesKept(report.stories), games: [], noResult: [] },
    runs,
  };
}

/** The same record, whenever each was built. */
export const sameRotheraRecord = (a: RotheraRecord, b: RotheraRecord): boolean => JSON.stringify({ ...a, builtAt: "" }) === JSON.stringify({ ...b, builtAt: "" });

/**
 * Why `next` should not take the place of `prev`, or null when it may: it ends earlier, starts
 * later, reads fewer days or counts fewer games, which means files went missing on the way.
 */
export function rotheraStepsBack(prev: RotheraRecord | null, next: RotheraRecord): string | null {
  if (!prev) return null;
  if (next.lastDay < prev.lastDay) return `it ends on ${next.lastDay} and the record in place ends on ${prev.lastDay}`;
  if (next.firstDay > prev.firstDay) return `it starts on ${next.firstDay} and the record in place starts on ${prev.firstDay}`;
  if (next.days < prev.days) return `it reads ${next.days} days and the record in place reads ${prev.days}`;
  if (next.report.all.games < prev.report.all.games) return `it counts ${next.report.all.games} finished games and the record in place counts ${prev.report.all.games}`;
  return null;
}

/** The file, or null when there is none or it is of another version. */
export function loadRotheraRecord(path: string = ROTHERA_RECORD_PATH): RotheraRecord | null {
  try {
    if (!existsSync(path)) return null;
    const r = JSON.parse(readFileSync(path, "utf8")) as RotheraRecord;
    return r && r.v === ROTHERA_RECORD_VERSION && r.replay === REPLAY_VERSION && r.report?.all ? r : null;
  } catch {
    return null;
  }
}
