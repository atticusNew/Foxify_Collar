/**
 * A game of Kalshi's games files made into a game of the play history (playHistory.ts): which
 * games the history reads, whether a game's bars are to be read, and the game its two markets'
 * bars make.
 *
 * Kept apart from playHistory.ts because it reads the games files' facts (kalshiTape.ts), which
 * only the builds (scripts/sportsPlayHistoryBuild.ts, scripts/sportsKalshiBuild.ts) need. The
 * recorder loads playHistory.ts for the history's tables, and must not come to load
 * kalshiTape.ts by it.
 *
 * THE TWO GAMES FILES. kalshiSeed/games.jsonl is the record of tickets' (kalshiRecord.ts):
 * every game in it has its trades read, and the record counts its lines. The play history
 * reads bars, not trades, and so can hold seasons that record does not. Those games are in
 * playHistorySeed/olderGames.jsonl, a line a game in the same shape, with the start and the
 * result from the same schedule: `sportsKalshiBuild.ts --older` writes it from Kalshi's older
 * list of markets. It holds no game the games file has.
 */

import { join } from "node:path";
import { kalshiFactsOfGamesFile, kalshiSymbol, kalshiWinner, type KalshiGameFacts, type KalshiMarket } from "./kalshiTape";
import { HISTORY_RUN_MAX_MIN, PLAY_HISTORY_DIR, clubBarsOf, type ClubBars, type HistoryGame, type KalshiBar } from "./playHistory";
import { SIDES, type Side } from "./types";

/** the games from before the games file begins, which only the play history reads */
export const PLAY_HISTORY_OLDER_GAMES_PATH = join(PLAY_HISTORY_DIR, "olderGames.jsonl");

/**
 * The events of Kalshi's older list that go in the older games file: the ones the games file
 * does not hold whose day, as the ticker has it, is from `from` to `to` (YYYY-MM-DD, both
 * counted, "" for no limit). The others are counted by why they are not taken.
 */
export function olderEventsOf(
  listed: ReadonlyMap<string, [KalshiMarket, KalshiMarket]>,
  inGamesFile: (event: string) => boolean,
  from = "",
  to = "",
): { events: Map<string, [KalshiMarket, KalshiMarket]>; inGamesFile: number; outside: number } {
  const out = { events: new Map<string, [KalshiMarket, KalshiMarket]>(), inGamesFile: 0, outside: 0 };
  for (const [event, markets] of listed) {
    const day = kalshiSymbol(markets[0].ticker)?.day ?? "";
    if (inGamesFile(event)) out.inGamesFile += 1;
    else if (!day || (from && day < from) || (to && day > to)) out.outside += 1;
    else out.events.set(event, markets);
  }
  return out;
}

/** The games of several games files as one list. An event two files hold is the first file's. */
export function historyFactsOf(bodies: readonly string[]): Map<string, KalshiGameFacts> {
  const out = new Map<string, KalshiGameFacts>();
  for (const body of bodies) for (const [event, g] of kalshiFactsOfGamesFile(body)) if (!out.has(event)) out.set(event, g);
  return out;
}

/**
 * Whether a game of the games file is one to read bars for. A game the schedule has as final
 * with no winner, on which Kalshi paid neither club $1, is a tie: it is read, and has no
 * winner.
 */
export function historyStanding(f: KalshiGameFacts): "asked" | "noStart" | "notBorneOut" {
  if (!f.game) return "noStart";
  return f.game.final && f.game.winner === kalshiWinner(f) ? "asked" : "notBorneOut";
}

/** A game of the games file with its two markets' bars, or why it is left out. */
export function historyGameOf(f: KalshiGameFacts, barsOf: (ticker: string) => readonly KalshiBar[]): HistoryGame | "noStart" | "notBorneOut" | "noBars" | "ranOn" | "thin" {
  const standing = historyStanding(f);
  if (standing !== "asked") return standing;
  const game = f.game as NonNullable<KalshiGameFacts["game"]>;
  const startS = Math.floor(game.startMs / 60_000) * 60;
  const clubs: Partial<Record<Side, ClubBars>> = {};
  for (const side of SIDES) {
    const c = clubBarsOf(barsOf(game.tickers[side]), startS);
    if (!c) return "noBars";
    const last = c.from + c.bid.length - 1;
    if (last >= HISTORY_RUN_MAX_MIN - 5) return "ranOn";
    if (last < 1) return "thin";
    clubs[side] = c;
  }
  return { key: f.event, league: f.league, startMs: startS * 1000, winner: kalshiWinner(f), clubs: clubs as Record<Side, ClubBars> };
}
