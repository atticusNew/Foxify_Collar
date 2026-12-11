/**
 * A game of Kalshi's games file made into a game of the play history (playHistory.ts): whether
 * its bars are to be read, and the game its two markets' bars make.
 *
 * Kept apart from playHistory.ts because it reads the games file's facts (kalshiTape.ts), which
 * only the build (scripts/sportsPlayHistoryBuild.ts) needs. The recorder loads playHistory.ts
 * for the season's tables, and must not come to load kalshiTape.ts by it.
 */

import { kalshiWinner, type KalshiGameFacts } from "./kalshiTape";
import { HISTORY_RUN_MAX_MIN, clubBarsOf, type ClubBars, type HistoryGame, type KalshiBar } from "./playHistory";
import { SIDES, type Side } from "./types";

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
