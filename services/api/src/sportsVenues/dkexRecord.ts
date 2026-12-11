/**
 * The replay of DKeX's finished games (dkex.ts), as one file that ships with the code:
 * dkexSeed/record.json. It is derived, not collected: scripts/sportsDkexBuild.ts reads the
 * exchange's public daily files and writes it, and running that again brings it up to the
 * latest day published. The service only reads it. The daily files are some 200 MB a day and a
 * day late, so nothing here is fetched while the service runs.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FeeTerms } from "./analytics";
import { capsuleOfGame, type DkexGame } from "./dkex";
import type { FinishedSide } from "./standingRun";
import { REPLAY_VERSION, lockPoints, replayGame, sumReplays, type Capsule, type GameReplay, type ReplayReport, type StoryRow } from "./tapeReplay";
import type { Side } from "./types";

/**
 * What a DraftKings Predictions customer pays per contract, to buy and again to sell: 2 cents
 * at prices from 30 to 94 cents, less outside that (about 0.7 cents at 10, 1.4 to 1.8 at 20 to
 * 29, 1 at 95 and 96, under half a cent above). The flat 2 cents is counted at every price, so
 * outside 30 to 94 the fee here is more than the customer's. Read from DraftKings' fee
 * disclosure as others report it (Nov 11, 2026), not from the disclosure itself.
 */
export const DKEX_FEE: FeeTerms = { theta: 0, flat: 2 };
export const DKEX_FEE_WORDS = "2¢ a contract";

export const DKEX_RECORD_VERSION = 1;
export const DKEX_RECORD_PATH = fileURLToPath(new URL("./dkexSeed/record.json", import.meta.url));
/** how many stories the file keeps of each league, of a stake back and again of the limit: the latest games' */
export const DKEX_STORIES_KEPT = 8;
/** the games kept with their prices, for a rule to be run over: the latest of each league that have this many prices in play on each side */
export const DKEX_RUNS_KEPT = 6;
export const DKEX_RUN_MIN_PRICES = 20;
/** and that started within this long of the latest game of all, so a league out of season drops off the list */
export const DKEX_RUN_SEASON_MS = 14 * 86_400_000;
/** the leagues a page lists first */
export const DKEX_RUN_LEAGUES = ["nfl", "nba", "nhl", "cfb", "ncaab", "mlb"];

/**
 * A finished game with the prices a rule set before the start is run over. They are the trades
 * read as sales from the start on, a cent under, 5 to 95 cents, in the file's order; a price
 * repeated within its minute is kept once, which changes nothing a rule does.
 */
export interface DkexGameRun {
  event: string;
  league: string;
  names: Record<Side, string>;
  startMs: number;
  winner: Side;
  /** what the last ticket bought before the start paid, cents; 0 when none was */
  paid: Record<Side, number>;
  /** each side's prices, pair by pair: minutes from the start, and the price in cents */
  prices: Record<Side, number[]>;
}

export interface DkexRecord {
  v: number;
  /** the replay's own version: a file of another is not read */
  replay: number;
  builtAt: string;
  /** the first and last day's file read, YYYY-MM-DD, and how many */
  firstDay: string;
  lastDay: string;
  days: number;
  fee: FeeTerms;
  /** every trade on the exchange in those days, and the part of it that is game-winner contracts and combos; contracts are whole */
  exchange: { prints: number; contracts: number; comboContracts: number; winnerPrints: number; winnerContracts: number };
  /** events seen with two winner contracts; the report counts the ones that finished with a result */
  listed: number;
  /** of those, settled with no result to count: a tie, a void, a game cut short */
  noResult: number;
  /** the totals and the latest stories; the per-game rows are not kept */
  report: ReplayReport;
  /** the latest games with their prices, latest first; a record written before these were kept has none */
  runs?: DkexGameRun[];
}

const LEAGUE_NAME: Record<string, string> = {
  nfl: "NFL",
  cfb: "College football",
  nba: "NBA",
  nbapre: "NBA preseason",
  wnba: "WNBA",
  ncaab: "College basketball",
  nhl: "NHL",
  nhlpre: "NHL preseason",
  mlb: "MLB",
  kbo: "KBO",
  npb: "NPB",
};
export const dkexLeague = (l: string): string => LEAGUE_NAME[l] ?? l.toUpperCase();

/** One game replayed. The files do not say who is at home, so the label is "A v B". */
export function replayDkexGame(g: DkexGame, fee: FeeTerms = DKEX_FEE): GameReplay {
  return { ...replayGame(capsuleOfGame(g), fee), label: `${g.names.away} v ${g.names.home}` };
}

/** The game's prices as a rule is run over them, or null when a side has fewer than `minPrices` in play or the game has no result. */
export function dkexRunOf(g: DkexGame, fee: FeeTerms = DKEX_FEE, minPrices = DKEX_RUN_MIN_PRICES, c: Capsule = capsuleOfGame(g)): DkexGameRun | null {
  return runOfCapsule(c, fee, minPrices);
}

/** The same of any game the replay reads, whichever exchange's files it came from. */
export function runOfCapsule(c: Capsule, fee: FeeTerms, minPrices = DKEX_RUN_MIN_PRICES): DkexGameRun | null {
  if (c.winner !== "away" && c.winner !== "home") return null;
  const side = (s: Side): { paid: number; prices: number[] } | null => {
    const { points } = lockPoints(c.book[s], c.trades[s], fee);
    const prices: number[] = [];
    let n = 0;
    for (let i = 0; i < points.t.length; i += 1) {
      if (points.t[i] < c.startMs) continue;
      n += 1;
      const minute = (Math.floor(points.t[i] / 60_000) * 60_000 - c.startMs) / 60_000;
      const cents = points.bid[i] / 100;
      if (prices.length && prices[prices.length - 2] === minute && prices[prices.length - 1] === cents) continue;
      prices.push(minute, cents);
    }
    if (n < minPrices) return null;
    let paid = 0;
    for (const t of c.trades[s]) if (t.buy && t.t < c.startMs) paid = t.price / 100;
    return { paid, prices };
  };
  const away = side("away");
  const home = away && side("home");
  if (!away || !home) return null;
  return { event: c.event, league: c.league, names: { away: c.awayName, home: c.homeName }, startMs: c.startMs, winner: c.winner, paid: { away: away.paid, home: home.paid }, prices: { away: away.prices, home: home.prices } };
}

/** One side of a kept game, as a run takes it. The files carry no size behind a price, so none is given. */
export function dkexRunSide(run: DkexGameRun, side: Side): FinishedSide {
  const flat = run.prices[side];
  const points: FinishedSide["points"] = { t: [], bid: [], qty: [] };
  for (let i = 0; i + 1 < flat.length; i += 2) {
    points.t.push(run.startMs + Math.round(flat[i] * 60_000));
    points.bid.push(Math.round(flat[i + 1] * 100));
    points.qty.push(0);
  }
  return { label: `${run.names.away} v ${run.names.home}`, team: run.names[side], startMs: run.startMs, won: run.winner === side, winnerName: run.names[run.winner], points, paidCents: run.paid[side] };
}

/** The games a page lists, latest first within each league, the leagues in the order given and then the rest. */
export function dkexRunsListed(runs: readonly DkexGameRun[], leaguesFirst: readonly string[]): DkexGameRun[] {
  const rank = (l: string): number => (leaguesFirst.indexOf(l) + 1 || leaguesFirst.length + 1);
  return [...runs].sort((a, b) => rank(a.league) - rank(b.league) || (a.league < b.league ? -1 : a.league > b.league ? 1 : 0) || b.startMs - a.startMs);
}

/**
 * The record of a set of games, earliest start first: the totals, the latest stories of each
 * league, no per-game rows, and the latest games of each league with their prices.
 */
export function dkexRecordOf(games: Iterable<DkexGame>, given: Omit<DkexRecord, "v" | "replay" | "fee" | "report" | "noResult" | "runs">, fee: FeeTerms = DKEX_FEE): DkexRecord {
  const latest = new Map<string, DkexGameRun[]>();
  let lastStart = 0;
  function* replays(): Iterable<GameReplay> {
    for (const g of games) {
      const c = capsuleOfGame(g);
      const run = dkexRunOf(g, fee, DKEX_RUN_MIN_PRICES, c);
      if (run) {
        const kept = latest.get(run.league) ?? [];
        kept.push(run);
        if (kept.length > DKEX_RUNS_KEPT) kept.shift();
        latest.set(run.league, kept);
      }
      lastStart = Math.max(lastStart, g.startMs);
      yield { ...replayGame(c, fee), label: `${g.names.away} v ${g.names.home}` };
    }
  }
  const report = sumReplays(replays());
  const runs = [...latest.values()]
    .flat()
    .filter((r) => r.startMs >= lastStart - DKEX_RUN_SEASON_MS)
    .sort((a, b) => b.startMs - a.startMs || (a.event < b.event ? -1 : 1));
  return {
    v: DKEX_RECORD_VERSION,
    replay: REPLAY_VERSION,
    ...given,
    noResult: report.noResult.length,
    fee,
    report: { ...report, stories: storiesKept(report.stories), games: [], noResult: [] },
    runs,
  };
}

/** The latest stories of each league, of each kind, so a page can tell one of the league it wants. */
export function storiesKept(stories: StoryRow[]): StoryRow[] {
  const perLeague = new Map<string, number>();
  return stories.filter((s) => {
    const key = `${s.league}|${s.kind ?? ""}`;
    const n = perLeague.get(key) ?? 0;
    perLeague.set(key, n + 1);
    return n < DKEX_STORIES_KEPT;
  });
}

/** The same record, whenever each was built. */
export const sameDkexRecord = (a: DkexRecord, b: DkexRecord): boolean => JSON.stringify({ ...a, builtAt: "" }) === JSON.stringify({ ...b, builtAt: "" });

/**
 * Why `next` should not take the place of `prev`, or null when it may. A rebuilt record reads
 * more days than the one before it and counts more games. One that reads fewer means files went
 * missing on the way (the exchange dropped old days from its list, or a run was cut to a
 * window), and putting it on the page would shrink what a reader was shown the day before.
 */
export function dkexStepsBack(prev: DkexRecord | null, next: DkexRecord): string | null {
  if (!prev) return null;
  if (next.lastDay < prev.lastDay) return `it ends on ${next.lastDay} and the record in place ends on ${prev.lastDay}`;
  if (next.firstDay > prev.firstDay) return `it starts on ${next.firstDay} and the record in place starts on ${prev.firstDay}`;
  if (next.days < prev.days) return `it reads ${next.days} days and the record in place reads ${prev.days}`;
  if (next.report.all.games < prev.report.all.games) return `it counts ${next.report.all.games} finished games and the record in place counts ${prev.report.all.games}`;
  return null;
}

/** The file, or null when there is none or it is of another version. */
export function loadDkexRecord(path: string = DKEX_RECORD_PATH): DkexRecord | null {
  try {
    if (!existsSync(path)) return null;
    const r = JSON.parse(readFileSync(path, "utf8")) as DkexRecord;
    return r && r.v === DKEX_RECORD_VERSION && r.replay === REPLAY_VERSION && r.report?.all ? r : null;
  } catch {
    return null;
  }
}
