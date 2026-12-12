#!/usr/bin/env tsx
/**
 * THE GRADE, command line: a price sheet written before the games (the .json that
 * sportsPlayPrice.ts --out writes) against what the games then did
 * (src/sportsVenues/playGrade.ts, whose header says what is graded and how a buy is judged).
 * Read-only: Kalshi's public minute bars and market results, and files written earlier.
 * No order is placed and no key is needed.
 *
 *   --sheet <path>     the sheet's .json, written before the games (needed)
 *   --close <list>     later sheets of the same games, with commas: the last one read before a
 *                      game's start gives its closing fair price
 *   --fills <path>     what the account really bought, a JSON list of
 *                      { "code": "DEN", "price": 46.75, "qty": 1069, "at": "2026-12-13T15:02:00Z" }
 *                      (cents, contracts; "at" may be left out). A club in it is graded as bought
 *                      so; a club not in it is judged on the bars.
 *   --out <path>       also write the grade there as <path>.txt and <path>.json
 *
 *   npx tsx scripts/sportsPlayGrade.ts --sheet docs/play-sheets/nfl-2026-12-13.json --out /tmp/grade
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { fetchJsonWithRetry, kalshiBase } from "../src/eventCollar/kalshiPublic";
import { kalshiMarketOf } from "../src/sportsVenues/kalshiTape";
import { playGradeOf, playGradeText, type GradeFill } from "../src/sportsVenues/playGrade";
import { kalshiBarOf, type KalshiBar } from "../src/sportsVenues/playHistory";
import { PLAY_PRICE_VERSION, type PriceSheet } from "../src/sportsVenues/playPrice";

const FLAGS = ["sheet", "close", "fills", "out"];
/** the most minute-lines one read of the bars is asked for: Kalshi gives at most 10,000 */
const LINES_A_READ = 5000;
/** a market is read to this long after its game's scheduled start: the longest NFL game on record closed 317 minutes after */
const AFTER_START_S = 8 * 3600;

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

function sheetOf(path: string): PriceSheet {
  const s = JSON.parse(readFileSync(path, "utf8")) as PriceSheet;
  if (s?.v !== PLAY_PRICE_VERSION || !Array.isArray(s.rows)) throw new Error(`${path} is not a price sheet of version ${PLAY_PRICE_VERSION}`);
  return s;
}

function fillsOf(path: string): GradeFill[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!Array.isArray(raw)) throw new Error(`${path} is not a list of fills`);
  return raw.map((x, i) => {
    const f = (x ?? {}) as { code?: unknown; price?: unknown; qty?: unknown; at?: unknown };
    const price = Math.round(Number(f.price) * 100);
    const qty = Math.round(Number(f.qty) * 100);
    if (typeof f.code !== "string" || !(price > 0 && price < 10_000) || !(qty > 0)) throw new Error(`${path}: fill ${i + 1} needs a code, a price in cents under 100 and a number of contracts`);
    if (f.at !== undefined && (typeof f.at !== "string" || !Number.isFinite(Date.parse(f.at)))) throw new Error(`${path}: fill ${i + 1} has a time that is not one`);
    return { code: f.code, price, qty, ...(typeof f.at === "string" ? { at: f.at } : {}) };
  });
}

/** One market's minute bars from `fromS` to `toS`, a few thousand minutes a read; the older list is asked where the recent one has none. */
async function barsOf(ticker: string, fromS: number, toS: number): Promise<KalshiBar[]> {
  const out: KalshiBar[] = [];
  for (let lo = fromS; lo < toS; lo += LINES_A_READ * 60) {
    const hi = Math.min(toS, lo + LINES_A_READ * 60);
    const range = `start_ts=${lo}&end_ts=${hi}&period_interval=1`;
    let lines: unknown[] = [];
    try {
      const data = (await fetchJsonWithRetry(`${kalshiBase()}/markets/candlesticks?market_tickers=${encodeURIComponent(ticker)}&${range}`)) as { markets?: Array<{ candlesticks?: unknown }> };
      const got = data.markets?.[0]?.candlesticks;
      if (Array.isArray(got)) lines = got;
    } catch {
      lines = [];
    }
    if (!lines.length) {
      try {
        const data = (await fetchJsonWithRetry(`${kalshiBase()}/historical/markets/${encodeURIComponent(ticker)}/candlesticks?${range}`)) as { candlesticks?: unknown };
        if (Array.isArray(data.candlesticks)) lines = data.candlesticks;
      } catch {
        lines = [];
      }
    }
    for (const line of lines) {
      const b = kalshiBarOf(line);
      if (b) out.push(b);
    }
  }
  return out;
}

/** Whether a market paid: true, false, or null while it has not. */
async function wonOf(ticker: string): Promise<boolean | null> {
  for (const path of [`/markets/${encodeURIComponent(ticker)}`, `/historical/markets/${encodeURIComponent(ticker)}`]) {
    try {
      const data = (await fetchJsonWithRetry(`${kalshiBase()}${path}`)) as { market?: unknown };
      const m = kalshiMarketOf(data.market);
      if (m) return m.won;
    } catch {
      // the other list is asked
    }
  }
  return null;
}

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const path = f.get("sheet");
  if (!path) throw new Error("--sheet is needed: the .json of a sheet written before the games");
  const sheet = sheetOf(path);
  if (!sheet.fixed?.plans.length) throw new Error(`${path} has no part at a set stake a game: there is nothing to grade`);
  const closes = (f.get("close") ?? "").split(",").map((p) => p.trim()).filter(Boolean).map(sheetOf);
  const fills = f.get("fills") ? fillsOf(f.get("fills") as string) : undefined;

  const nowS = Math.floor(Date.now() / 1000);
  const sheetS = Math.floor(Date.parse(sheet.at) / 60_000) * 60;
  const bars = new Map<string, KalshiBar[]>();
  const won = new Map<string, boolean | null>();
  for (const p of sheet.fixed.plans) {
    if (!p.ticker) continue;
    const toS = Math.min(nowS, Math.floor(Date.parse(p.startsAt) / 1000) + AFTER_START_S);
    bars.set(p.ticker, await barsOf(p.ticker, sheetS, toS));
    won.set(p.ticker, await wonOf(p.ticker));
    console.error(`${p.code}: ${bars.get(p.ticker)?.length ?? 0} minutes read, ${won.get(p.ticker) === null ? "not paid yet" : won.get(p.ticker) ? "won" : "lost"}`);
  }

  const grade = playGradeOf({ sheet, closes, fills, bars, won, now: Date.now() });
  if (!grade) throw new Error("the sheet could not be graded");
  const text = playGradeText(grade);
  console.log(text);
  const out = f.get("out");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(`${out}.txt`, text);
    writeFileSync(`${out}.json`, `${JSON.stringify(grade)}\n`);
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
