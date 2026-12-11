#!/usr/bin/env tsx
/**
 * PLAY SHEET, command line: read the games of a league still to start on the venues an order
 * can be placed on, and print the bracket of each club with the season beside it
 * (src/sportsVenues/playSheet.ts, whose header says what a bracket is and what the season is).
 * Read-only: public market data, and the season's bars that ship with the code. No order is
 * placed.
 *
 *   --league <name>     nfl, nba, nhl or mlb (default nfl)
 *   --days <n>          games starting within this many days (default 4)
 *   --stake <dollars>   staked on a club (default 500)
 *   --keep <percent>    the share of the win the second order leaves riding (default 25)
 *   --stop <percent>    the share of the stake the stop gives up; 0 for no stop (default 25)
 *   --venues <list>     the venues an order can be placed on, with commas (default kalshi,polymarket_us)
 *   --out <path>        also write the sheet there as <path>.txt and <path>.json, for grading after the games
 *
 *   npx tsx scripts/sportsPlaySheet.ts --league nfl --stake 500 --out /tmp/sheet
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { KalshiLeague } from "../src/sportsVenues/kalshiTape";
import { MICRO_PER_DOLLAR } from "../src/sportsVenues/lockMath";
import { loadPlayHistoryBars } from "../src/sportsVenues/playHistory";
import { seasonPositions, sheetOf, sheetText } from "../src/sportsVenues/playSheet";
import { assembleGames, readKalshiGames, readPolyUsListings } from "../src/sportsVenues/readers";
import { VENUES, type Venue } from "../src/sportsVenues/types";

const FLAGS = ["league", "days", "stake", "keep", "stop", "venues", "out"];
const LEAGUES: readonly KalshiLeague[] = ["NFL", "NBA", "NHL", "MLB"];

function flags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`not a flag: ${a}`);
    const eq = a.indexOf("=");
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if (!FLAGS.includes(name)) throw new Error(`unknown flag --${name}`);
    out.set(name, eq >= 0 ? a.slice(eq + 1) : argv[(i += 1)] ?? "");
  }
  return out;
}

const within = (name: string, raw: string | undefined, def: number, low: number, high: number): number => {
  const n = raw === undefined ? def : Number(raw);
  if (!Number.isFinite(n) || n < low || n > high) throw new Error(`--${name} must be a number from ${low} to ${high}`);
  return n;
};

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const league = (f.get("league") || "nfl").toUpperCase() as KalshiLeague;
  if (!LEAGUES.includes(league)) throw new Error(`not a league read: ${league}`);
  const days = within("days", f.get("days"), 4, 0.1, 14);
  const stake = Math.round(within("stake", f.get("stake"), 500, 1, 1_000_000) * MICRO_PER_DOLLAR);
  const rule = { keep: within("keep", f.get("keep"), 25, 1, 99) / 100, stop: within("stop", f.get("stop"), 25, 0, 90) / 100 };
  const tradable = (f.get("venues") || "kalshi,polymarket_us").split(",").map((v) => v.trim()) as Venue[];
  for (const v of tradable) if (!VENUES.includes(v)) throw new Error(`not a venue: ${v}`);
  if (tradable.some((v) => v !== "kalshi" && v !== "polymarket_us")) throw new Error("this command reads Kalshi and Polymarket US alone");

  const nowMs = Date.now();
  const kalshi = (await readKalshiGames({ nowMs, horizonMs: days * 86_400_000, depth: true })).filter((k) => k.game.league === league.toLowerCase());
  if (!kalshi.length) throw new Error(`Kalshi lists no ${league} game starting within ${days} days`);
  const poly = tradable.includes("polymarket_us") ? await readPolyUsListings(kalshi.map((k) => k.game), fetch, 6, { books: true, nowMs }) : new Map();
  const games = assembleGames(kalshi, poly);
  const bars = loadPlayHistoryBars();
  if (!bars) console.error("The season's bars could not be read: the sheet is printed with no season beside it.");
  const sheet = sheetOf(games, { nowMs, league, stake, tradable, rule, positions: bars ? seasonPositions(bars.games, league) : undefined });
  if (!sheet.rows.length) throw new Error(`no ${league} club is offered on ${tradable.join(" or ")}`);
  const text = sheetText(sheet);
  console.log(text);
  const out = f.get("out");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(`${out}.txt`, text);
    writeFileSync(`${out}.json`, `${JSON.stringify(sheet)}\n`);
    console.error(`written: ${out}.txt and ${out}.json`);
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(String((err as Error)?.message ?? err));
    process.exit(1);
  },
);
