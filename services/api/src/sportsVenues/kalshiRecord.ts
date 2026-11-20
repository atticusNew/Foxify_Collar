/**
 * The replay of Kalshi's finished game-winner markets (kalshiTape.ts), as one file that ships
 * with the code: kalshiSeed/record.json. It is derived, not collected:
 * scripts/sportsKalshiBuild.ts reads Kalshi's public market data and the games file beside the
 * record, and writes it. The service only reads it: nothing here calls Kalshi or the schedule
 * while the service runs.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FeeTerms } from "./analytics";
import { storiesKept } from "./dkexRecord";
import { KALSHI_LEAGUES, capsuleOfKalshi, type KalshiGame, type KalshiLeague } from "./kalshiTape";
import { REPLAY_VERSION, replayGame, sumReplays, type GameReplay, type ReplayReport } from "./tapeReplay";

/**
 * Kalshi's fee on an order that takes the price: 0.07 × contracts × price × (1 − price), times
 * the multiplier its series gives. The build reads the multiplier of each series; these are
 * what they were when the record was first built, used when a series does not answer.
 */
export const KALSHI_FEE_BASE = 0.07;
export const KALSHI_FEES: Record<KalshiLeague, FeeTerms> = { NFL: { theta: 0.07 }, NBA: { theta: 0.07 }, NHL: { theta: 0.07 }, MLB: { theta: 0.035 } };

/** The fee of a series as it answers: the base times its multiplier. Null when it does not say. */
export function kalshiFeeOf(series: unknown): FeeTerms | null {
  const s = ((series ?? {}) as { series?: { fee_type?: unknown; fee_multiplier?: unknown } }).series;
  if (!s || typeof s.fee_type !== "string" || !s.fee_type.startsWith("quadratic")) return null;
  const mult = typeof s.fee_multiplier === "number" && s.fee_multiplier >= 0 ? s.fee_multiplier : null;
  return mult === null ? null : { theta: Math.round(KALSHI_FEE_BASE * mult * 1e6) / 1e6 };
}

/** The most the fee comes to a contract, in cents: at an even price. */
const feeTop = (f: FeeTerms): string => `${Math.round(f.theta * 2500) / 100}¢`;
/** The fees of a record's leagues, in words: "at most 1.75¢ a contract (0.88¢ on MLB games)". */
export function kalshiFeeWords(fees: Record<string, FeeTerms>): string {
  const byTop = new Map<string, string[]>();
  for (const [league, f] of Object.entries(fees)) byTop.set(feeTop(f), [...(byTop.get(feeTop(f)) ?? []), league]);
  const groups = [...byTop].sort((a, b) => b[1].length - a[1].length);
  if (!groups.length) return "";
  const rest = groups.slice(1).map(([top, leagues]) => `${top} on ${leagues.join(" and ")} games`);
  return `at most ${groups[0][0]} a contract${rest.length ? ` (${rest.join(", ")})` : ""}`;
}

export const KALSHI_RECORD_VERSION = 1;
export const KALSHI_RECORD_PATH = fileURLToPath(new URL("./kalshiSeed/record.json", import.meta.url));
/** each game's two markets as Kalshi settled them, and its start, names and result as the schedule gave them: a line a game */
export const KALSHI_GAMES_PATH = fileURLToPath(new URL("./kalshiSeed/games.jsonl", import.meta.url));

export interface KalshiRecord {
  v: number;
  /** the replay's own version: a file of another is not read */
  replay: number;
  builtAt: string;
  /** the Eastern day of the first and last game counted, YYYY-MM-DD */
  firstDay: string;
  lastDay: string;
  /** the leagues read */
  leagues: string[];
  /** the fee counted in each league, by the league as the report names it */
  fees: Record<string, FeeTerms>;
  /**
   * What was read of the games given. `fills` are the feed's rows and `contracts` the contracts
   * in them, whole; `blocks` are the block trades left out, not among the fills; `orders` are
   * the fills of one instant on one side taken as one; `yesOrders` of those took the price on
   * the Yes side.
   */
  exchange: { fills: number; contracts: number; blocks: number; blockContracts: number; orders: number; yesOrders: number; yesContracts: number };
  /** games of those leagues Kalshi has settled, both markets seen */
  listed: number;
  /** the schedule has no one game for it, so it has no start */
  noStart: number;
  /** settled with a result the schedule does not bear out */
  notBorneOut: number;
  /** settled with no winner: a tie */
  noResult: number;
  /** markets whose trades do not add to the contracts Kalshi gives for them; their games are not counted */
  short: number;
  /** the totals and the latest stories; the per-game rows are not kept */
  report: ReplayReport;
}

/** One game replayed at its league's fee, named "Away at Home". Null while the schedule has no game for it. */
export function replayKalshiGame(g: KalshiGame, fees: Record<string, FeeTerms> = KALSHI_FEES): GameReplay | null {
  const c = capsuleOfKalshi(g);
  return c ? replayGame(c, fees[g.facts.league] ?? KALSHI_FEES[g.facts.league]) : null;
}

const easternDay = (ms: number): string => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

/** The record of a set of games: the totals, the latest stories of each league, no per-game rows. `blocks` are the block trades left out of them. */
export function kalshiRecordOf(
  games: Iterable<KalshiGame>,
  given: Pick<KalshiRecord, "builtAt" | "listed" | "noStart" | "notBorneOut" | "noResult" | "short"> & { blocks: number; blockContracts: number },
  fees: Record<string, FeeTerms> = KALSHI_FEES,
): KalshiRecord {
  const read = { fills: 0, qty: 0, orders: 0, yesOrders: 0, yesQty: 0 };
  function* replays(): Iterable<GameReplay> {
    for (const g of games) {
      const r = replayKalshiGame(g, fees);
      if (!r) continue;
      for (const o of [...g.orders.away, ...g.orders.home]) {
        read.fills += o.fills;
        read.qty += o.qty;
        read.orders += 1;
        if (o.yes) {
          read.yesOrders += 1;
          read.yesQty += o.qty;
        }
      }
      yield r;
    }
  }
  const report = sumReplays(replays());
  const leagues = KALSHI_LEAGUES.filter((l) => report.byLeague[l.toLowerCase()]?.games);
  return {
    v: KALSHI_RECORD_VERSION,
    replay: REPLAY_VERSION,
    builtAt: given.builtAt,
    firstDay: report.all.firstStartMs === null ? "" : easternDay(report.all.firstStartMs),
    lastDay: report.all.lastStartMs === null ? "" : easternDay(report.all.lastStartMs),
    leagues: [...leagues],
    fees: Object.fromEntries(leagues.map((l) => [l, fees[l] ?? KALSHI_FEES[l]])),
    exchange: {
      fills: read.fills,
      contracts: Math.round(read.qty / 100),
      blocks: given.blocks,
      blockContracts: given.blockContracts,
      orders: read.orders,
      yesOrders: read.yesOrders,
      yesContracts: Math.round(read.yesQty / 100),
    },
    listed: given.listed,
    noStart: given.noStart,
    notBorneOut: given.notBorneOut,
    noResult: given.noResult,
    short: given.short,
    report: { ...report, stories: storiesKept(report.stories), games: [], noResult: [] },
  };
}

/** The same record, whenever each was built. */
export const sameKalshiRecord = (a: KalshiRecord, b: KalshiRecord): boolean => JSON.stringify({ ...a, builtAt: "" }) === JSON.stringify({ ...b, builtAt: "" });

/**
 * Why `next` should not take the place of `prev`, or null when it may: it ends earlier, starts
 * later or counts fewer games, which means trades went missing on the way.
 */
export function kalshiStepsBack(prev: KalshiRecord | null, next: KalshiRecord): string | null {
  if (!prev) return null;
  if (next.lastDay < prev.lastDay) return `it ends on ${next.lastDay} and the record in place ends on ${prev.lastDay}`;
  if (next.firstDay > prev.firstDay) return `it starts on ${next.firstDay} and the record in place starts on ${prev.firstDay}`;
  if (next.report.all.games < prev.report.all.games) return `it counts ${next.report.all.games} finished games and the record in place counts ${prev.report.all.games}`;
  return null;
}

/** The file, or null when there is none or it is of another version. */
export function loadKalshiRecord(path: string = KALSHI_RECORD_PATH): KalshiRecord | null {
  try {
    if (!existsSync(path)) return null;
    const r = JSON.parse(readFileSync(path, "utf8")) as KalshiRecord;
    return r && r.v === KALSHI_RECORD_VERSION && r.replay === REPLAY_VERSION && r.report?.all ? r : null;
  } catch {
    return null;
  }
}
