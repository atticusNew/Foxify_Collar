#!/usr/bin/env tsx
/**
 * PRICE SHEET, command line: read the games of a league still to start on the venues an order
 * can be placed on, read the sportsbooks' lines of them, and print what each club costs against
 * what it is worth (src/sportsVenues/playPrice.ts, whose header says what a fair price is, what
 * the rule is, and what the part at a set stake a game is). Read-only: public market data, the
 * books' lines, and the season's bars that ship with the code. No order is placed.
 *
 * The lines are read from OpticOdds when OPTIC_ODDS_KEY is set (the five sharp sources; the key
 * goes in a header and is never printed), and from ESPN's public scoreboard, which carries one
 * retail book and needs no key. A book both give is taken from OpticOdds.
 *
 *   --league <name>      nfl, nba, nhl or mlb (default nfl)
 *   --days <n>           games starting within this many days (default 4)
 *   --stake <dollars>    the set stake a game of the sheet's second part (default 500); 0 leaves the part out
 *   --bankroll <dollars> what the rule's stakes are shares of (default 7000)
 *   --cap <dollars>      the most the rule stakes on a club (default 200)
 *   --min-gap <cents>    the rule buys a club only this far under the lowest fair price (default 1)
 *   --kelly <percent>    the part of Kelly's share that is staked (default 25)
 *   --venues <list>      the venues an order can be placed on, with commas (default kalshi,polymarket_us)
 *   --taker <list>       what this account pays to take where that is not the published fee, as
 *                        venue=percent of p(1 - p) with commas: polymarket_us=2.085 is the API's
 *                        6.95% with 70% of it given back (until 31 December 2026)
 *   --maker <list>       the same for an order left resting: kalshi=0 where no maker fee is charged
 *   --out <path>         also write the sheet there as <path>.txt and <path>.json, for grading after the games
 *
 *   npx tsx scripts/sportsPlayPrice.ts --league nfl --out /tmp/prices
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { KalshiLeague } from "../src/sportsVenues/kalshiTape";
import { MICRO_PER_DOLLAR } from "../src/sportsVenues/lockMath";
import { opticFromEnv } from "../src/sportsVenues/opticOdds";
import { loadPlayHistoryBars } from "../src/sportsVenues/playHistory";
import { mergeLines, readEspnLines, readOpticLines, type LinesRead } from "../src/sportsVenues/playLines";
import { seasonPositions, type AccountFees } from "../src/sportsVenues/playPolicy";
import { PRICE_FEED_BOOKS, priceSheetOf, priceSheetText } from "../src/sportsVenues/playPrice";
import { assembleGames, readKalshiGames, readPolyUsListings } from "../src/sportsVenues/readers";
import { VENUES, type Venue } from "../src/sportsVenues/types";

const FLAGS = ["league", "days", "stake", "bankroll", "cap", "min-gap", "kelly", "venues", "taker", "maker", "out"];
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

/** "venue=percent,venue=percent" as each venue's theta. */
function feesOf(name: "taker" | "maker", raw: string | undefined, into: AccountFees): void {
  for (const part of (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const [venue, percent] = part.split("=");
    if (!VENUES.includes(venue as Venue)) throw new Error(`--${name}: not a venue: ${venue}`);
    into[venue as Venue] = { ...into[venue as Venue], [name]: within(name, percent, NaN, 0, 100) / 100 };
  }
}

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const league = (f.get("league") || "nfl").toUpperCase() as KalshiLeague;
  if (!LEAGUES.includes(league)) throw new Error(`not a league read: ${league}`);
  const days = within("days", f.get("days"), 4, 0.1, 14);
  const rule = {
    minGap: Math.round(within("min-gap", f.get("min-gap"), 1, 0, 20) * 100),
    kelly: within("kelly", f.get("kelly"), 25, 1, 100) / 100,
    bankroll: Math.round(within("bankroll", f.get("bankroll"), 7_000, 1, 100_000_000) * MICRO_PER_DOLLAR),
    cap: Math.round(within("cap", f.get("cap"), 200, 1, 1_000_000) * MICRO_PER_DOLLAR),
  };
  const stake = Math.round(within("stake", f.get("stake"), 500, 0, 1_000_000) * MICRO_PER_DOLLAR);
  const fees: AccountFees = {};
  feesOf("taker", f.get("taker"), fees);
  feesOf("maker", f.get("maker"), fees);
  const tradable = (f.get("venues") || "kalshi,polymarket_us").split(",").map((v) => v.trim()) as Venue[];
  for (const v of tradable) if (!VENUES.includes(v)) throw new Error(`not a venue: ${v}`);
  if (tradable.some((v) => v !== "kalshi" && v !== "polymarket_us")) throw new Error("this command reads Kalshi and Polymarket US alone");

  const nowMs = Date.now();
  const kalshi = (await readKalshiGames({ nowMs, horizonMs: days * 86_400_000, depth: true })).filter((k) => k.game.league === league.toLowerCase());
  if (!kalshi.length) throw new Error(`Kalshi lists no ${league} game starting within ${days} days`);
  const poly = tradable.includes("polymarket_us") ? await readPolyUsListings(kalshi.map((k) => k.game), fetch, 6, { books: true, nowMs }) : new Map();
  const games = assembleGames(kalshi, poly);

  const optic = opticFromEnv();
  const none: LinesRead = { lines: new Map(), problems: [] };
  const [sharp, espn] = await Promise.all([optic.key ? readOpticLines(games, { key: optic.key, books: PRICE_FEED_BOOKS }) : none, readEspnLines(games)]);
  const read = mergeLines(sharp, espn);
  for (const p of read.problems) console.error(`Not read: ${p}`);
  if (!optic.key) console.error("OPTIC_ODDS_KEY is not set: the sharp sources were not read, and the fair price is from the book ESPN carries.");

  const bars = loadPlayHistoryBars();
  if (!bars) console.error("The season's bars could not be read: the shapes are printed with no record beside them.");
  const sheet = priceSheetOf(games, read.lines, { nowMs, league, tradable, rule, fees, ...(stake > 0 ? { fixed: { stake } } : {}), positions: bars ? seasonPositions(bars.games, league) : undefined });
  if (!sheet.rows.length) throw new Error(`no ${league} club is offered on ${tradable.join(" or ")}`);
  const text = priceSheetText(sheet);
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
