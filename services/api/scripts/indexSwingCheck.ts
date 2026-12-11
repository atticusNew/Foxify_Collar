/**
 * The swing built for minutes, checked against the index's own bars (operator's tool; reads the
 * public chart data only, no key).
 *
 *   npx tsx scripts/indexSwingCheck.ts [cache dir] [--now=2026-12-10T04:00:00Z]
 *
 * 1. One-minute bars, about a month (all the source keeps): the index's move from each minute to
 *    a later one, divided by the standard move the swing gave for it at the time (minutes.ts,
 *    exactly as the service works it). 1.00 is exact. Given for ends on the hour, which is where
 *    Kalshi's hourly contracts settle, and for an end at every minute, which is fifty times the
 *    sample; and for ends inside the session's last ten minutes, the twenty before, and the rest.
 * 2. Five-minute bars, sixty sessions: how a half hour's squared moves fall inside it. This is
 *    what CLOSE_LAST_TEN_SHARE in model.ts was read from.
 *
 * Errors are over days (each day left out in turn): the minutes of one day share that day.
 */

import { etParts, etToUtcMs } from "../src/btcCurve/macro/contracts";
import { MINUTE_SYMBOLS, minuteMove, type MinuteIndex } from "../src/btcCurve/macro/minutes";
import { CLOSE_LAST_TEN_SHARE } from "../src/btcCurve/macro/model";
import { READER_NAME, pricesBase } from "../src/btcCurve/macro/prices";
import { readReplayBars } from "../src/btcCurve/macro/replay";
import type { AssetId } from "../src/btcCurve/macro/types";

const MIN = 60_000;
const LEFT = [1, 2, 3, 5, 7, 10, 15, 20, 30, 45, 60];
const OPEN_MIN = 9 * 60 + 30;
const CLOSE_MIN = 16 * 60;

interface Sample {
  day: string;
  /** minute of the New York day the move ends at */
  endMin: number;
  left: number;
  z: number;
}

/** A ratio of two sums over days, with its error from leaving each day out in turn. */
function overDays(byDay: Map<string, { top: number; bottom: number }>, root = false): { value: number; se: number; days: number } | null {
  const days = [...byDay.values()];
  const top = days.reduce((a, d) => a + d.top, 0);
  const bottom = days.reduce((a, d) => a + d.bottom, 0);
  if (!(bottom > 0) || days.length < 2) return null;
  const of = (t: number, b: number) => (root ? Math.sqrt(t / b) : t / b);
  const without = days.filter((d) => bottom - d.bottom > 0).map((d) => of(top - d.top, bottom - d.bottom));
  const mean = without.reduce((a, b) => a + b, 0) / without.length;
  const se = Math.sqrt(((without.length - 1) / without.length) * without.reduce((a, b) => a + (b - mean) ** 2, 0));
  return { value: of(top, bottom), se, days: days.length };
}

/** The spread of the moves against the swing: the root of the mean square of move over standard move. */
function spread(samples: Sample[]): { value: number; se: number; days: number; n: number } | null {
  const byDay = new Map<string, { top: number; bottom: number }>();
  for (const s of samples) {
    const d = byDay.get(s.day) ?? { top: 0, bottom: 0 };
    d.top += s.z * s.z;
    d.bottom += 1;
    byDay.set(s.day, d);
  }
  const r = overDays(byDay, true);
  return r ? { ...r, n: samples.length } : null;
}

function movesAgainstSwing(market: AssetId, idx: MinuteIndex, endsAt: (minuteOfDay: number) => boolean): Sample[] {
  const out: Sample[] = [];
  for (const end of idx.bars.t.map((t) => t + MIN)) {
    const p = etParts(end);
    const endMin = p.hh * 60 + p.mm;
    if (endMin <= OPEN_MIN || endMin > CLOSE_MIN || !endsAt(endMin)) continue;
    const last = idx.last(end);
    if (!last || last.atMs !== end) continue;
    for (const left of LEFT) {
      const now = end - left * MIN;
      // the first minutes of a session are priced off the option swing, not this one
      if (endMin - left < OPEN_MIN + 5) continue;
      const from = idx.last(now);
      const rate = idx.rate(now);
      if (!from || from.atMs !== now || !rate) continue;
      const sd = minuteMove(rate, now, end, market);
      if (sd > 0) out.push({ day: `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`, endMin, left, z: Math.log(last.price / from.price) / sd });
    }
  }
  return out;
}

const cell = (r: { value: number; se: number } | null): string => (r ? `${r.value.toFixed(2)} ± ${r.se.toFixed(2)}` : "none").padEnd(13);

function printSpread(title: string, samples: Sample[]): void {
  const one = spread(samples.filter((s) => s.left === LEFT[0]));
  console.log(`  ${title} (${one?.n ?? 0} moves a column, ${one?.days ?? 0} days)`);
  console.log(`    ${LEFT.map((l) => `${l} min`.padEnd(13)).join("")}`);
  console.log(`    ${LEFT.map((l) => cell(spread(samples.filter((s) => s.left === l)))).join("")}`);
}

interface FiveDay {
  /** squared five-minute move by the minute of the day its five minutes start at */
  sq: Map<number, number>;
}

/** Sixty sessions of five-minute bars of one symbol, as squared moves by day. A session short of a bar is left out. */
async function readFive(symbol: string): Promise<Map<string, FiveDay>> {
  const res = await fetch(`${pricesBase()}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=60d`, { headers: { accept: "application/json", "user-agent": READER_NAME }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${symbol}: the five-minute bars answered ${res.status}`);
  const r = ((await res.json()) as { chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ open?: Array<number | null>; close?: Array<number | null> }> } }> } }).chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const open = r?.indicators?.quote?.[0]?.open ?? [];
  const close = r?.indicators?.quote?.[0]?.close ?? [];
  const days = new Map<string, Map<number, { o: number; c: number }>>();
  for (let i = 0; i < ts.length; i += 1) {
    const o = open[i];
    const c = close[i];
    if (typeof o !== "number" || typeof c !== "number" || !(o > 0) || !(c > 0) || ts[i] % 300 !== 0) continue;
    const p = etParts(ts[i] * 1000);
    const min = p.hh * 60 + p.mm;
    if (min < OPEN_MIN || min >= CLOSE_MIN) continue;
    const day = `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
    if (!days.has(day)) days.set(day, new Map());
    (days.get(day) as Map<number, { o: number; c: number }>).set(min, { o, c });
  }
  const out = new Map<string, FiveDay>();
  for (const [day, bars] of days) {
    if (bars.size < (CLOSE_MIN - OPEN_MIN) / 5) continue;
    const sq = new Map<number, number>();
    for (const [min, b] of bars) sq.set(min, Math.log(b.c / (bars.get(min - 5)?.c ?? b.o)) ** 2);
    out.set(day, { sq });
  }
  return out;
}

/** The share of the squared moves of the half hours starting at `starts` that fell in their last ten minutes. */
function lastTenShare(days: Map<string, FiveDay>, starts: number[], pick: (day: string) => boolean = () => true): { value: number; se: number; days: number } | null {
  const byDay = new Map<string, { top: number; bottom: number }>();
  for (const [day, d] of days) {
    if (!pick(day)) continue;
    let top = 0;
    let bottom = 0;
    for (const start of starts) {
      for (let i = 0; i < 6; i += 1) {
        const q = d.sq.get(start + 5 * i) ?? 0;
        bottom += q;
        if (i >= 4) top += q;
      }
    }
    byDay.set(day, { top, bottom });
  }
  return overDays(byDay);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const nowArg = args.find((a) => a.startsWith("--now="));
  const nowMs = nowArg ? Date.parse(nowArg.slice(6)) : Date.now();
  const cacheDir = args.find((a) => !a.startsWith("--")) ?? null;
  if (!Number.isFinite(nowMs)) throw new Error("--now is not a time");

  console.log(`The swing built for minutes against the index's own bars, read ${new Date(nowMs).toISOString()}.`);
  console.log(`The clock puts ${CLOSE_LAST_TEN_SHARE.toFixed(2)} of the session's last half hour in its last ten minutes (an even spread is 0.33).`);

  const bars = await readReplayBars(nowMs - 29.5 * 86_400_000, nowMs, { cacheDir, nowMs });
  const hourly: Sample[] = [];
  const every: Sample[] = [];
  for (const market of Object.keys(MINUTE_SYMBOLS) as AssetId[]) {
    const idx = bars.get(market);
    if (!idx) continue;
    hourly.push(...movesAgainstSwing(market, idx, (m) => m % 60 === 0));
    every.push(...movesAgainstSwing(market, idx, () => true));
  }
  console.log("\n1. The move to a later minute over the standard move the swing gave, by minutes left (1.00 is exact). One-minute bars, both indexes.");
  printSpread("Ends on the hour, 10 AM to 4 PM: where the hourly contracts settle", hourly);
  printSpread("Ends on the hour, 10 AM to 3 PM", hourly.filter((s) => s.endMin < CLOSE_MIN));
  printSpread("Ends at 4 PM", hourly.filter((s) => s.endMin === CLOSE_MIN));
  printSpread("An end at every minute of the session", every);
  printSpread("Ends from 3:51 to 4:00 PM", every.filter((s) => s.endMin > CLOSE_MIN - 10));
  printSpread("Ends from 3:31 to 3:50 PM", every.filter((s) => s.endMin > CLOSE_MIN - 30 && s.endMin <= CLOSE_MIN - 10));
  printSpread("Every other end", every.filter((s) => s.endMin <= CLOSE_MIN - 30));

  console.log("\n2. The share of a half hour's squared five-minute moves that fell in its last ten minutes (an even spread is 0.33). Five-minute bars.");
  const say = (r: { value: number; se: number; days: number } | null): string => (r ? `${r.value.toFixed(2)} ± ${r.se.toFixed(2)} (${r.days} sessions)` : "none");
  for (const market of Object.keys(MINUTE_SYMBOLS) as AssetId[]) {
    const days = await readFive(MINUTE_SYMBOLS[market] as string);
    const names = [...days.keys()].sort();
    const middle = names[Math.floor((names.length * 2) / 3)];
    console.log(`  ${market}, ${names[0]} to ${names[names.length - 1]}`);
    console.log(`    3:30 to 4 PM:                         ${say(lastTenShare(days, [CLOSE_MIN - 30]))}`);
    console.log(`      the first two thirds of the days:   ${say(lastTenShare(days, [CLOSE_MIN - 30], (d) => d < middle))}`);
    console.log(`      the last third (from ${middle}):  ${say(lastTenShare(days, [CLOSE_MIN - 30], (d) => d >= middle))}`);
    console.log(`    the half hours ending 11 AM to 3 PM:  ${say(lastTenShare(days, [630, 690, 750, 810, 870]))}`);
    console.log(`    the half hours starting 10 AM to 3 PM: ${say(lastTenShare(days, [600, 660, 720, 780, 840, 900]))}`);
    console.log(`    9:30 to 10 AM:                        ${say(lastTenShare(days, [OPEN_MIN]))}`);
  }
}

main().catch((err) => {
  console.error(String((err as Error).message ?? err));
  process.exit(1);
});
