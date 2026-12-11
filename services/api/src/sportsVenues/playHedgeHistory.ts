/**
 * The season's history as the hedge asks it (playHedge.ts): from a price like this one, how
 * often was a level this far off traded through. The answer is a cell of the tables that ship
 * with the code (playHistory.ts): the league's own games when it holds enough of them, every
 * league's otherwise, entered before the start or in play as the game stands.
 *
 * The tables hold six levels for a price (three shares of the win kept, and the price plus 5,
 * 10 and 20 cents). A rung further than HEDGE_REACH_NEAR_CENTS from all six is not answered: a
 * figure for another level would be read as this one's.
 */

import type { HedgeHistory, HedgeReach } from "./playHedge";
import { HISTORY_LEAGUES, loadPlayHistoryTables, reachLevel, reachOf, type HistoryLeague, type PlayHistoryTables } from "./playHistory";

export const HEDGE_REACH_NEAR_CENTS = 3;

/** The tables as a hedge asks them; null with none. */
export function hedgeHistoryOf(tables: PlayHistoryTables | null): HedgeHistory | null {
  if (!tables) return null;
  const all = tables.coverage.ALL;
  return {
    note: `${all.games.toLocaleString("en-US")} games of Kalshi's one-minute bars, ${all.firstDay} to ${all.lastDay}; the league's own games where it has 30 or more like it, and only a level within ${HEDGE_REACH_NEAR_CENTS}¢ of one the tables hold`,
    reach(q): HedgeReach | null {
      const own = q.league.toUpperCase() as HistoryLeague;
      const price = Math.round(q.priceCents);
      for (const league of [...(HISTORY_LEAGUES.includes(own) && own !== "ALL" ? [own] : []), "ALL" as const]) {
        const a = reachOf(tables, { league, entry: q.begun ? "play" : "pre", priceCents: price, levelCents: q.levelCents });
        if (!a || !a.rule) continue;
        const held = reachLevel(a.rule, price);
        if (held === null || Math.abs(held - q.levelCents) > HEDGE_REACH_NEAR_CENTS) return null;
        // every game of the cell: won after the level was reached, or won without it (a level near $1 need not trade before the market is settled)
        const cell = tables.reach[league][q.begun ? "play" : "pre"][a.rule].find((c) => c.bucket === a.bucket);
        const won = cell ? Math.round((cell.through * (1 - (cell.thenLost ?? 0)) + (1 - cell.through) * (cell.restWon ?? 0)) * 10_000) / 10_000 : undefined;
        return { games: a.games, through: a.through, touched: a.touched, thenLost: a.thenLost, minutes: a.minutes, price: a.price, level: a.level, ...(league === "ALL" ? {} : { of: league }), ...(won === undefined ? {} : { won }) };
      }
      return null;
    },
  };
}

/** The history that ships with the code; null when its file is not beside it. */
export const hedgeHistory = (): HedgeHistory | null => hedgeHistoryOf(loadPlayHistoryTables());
