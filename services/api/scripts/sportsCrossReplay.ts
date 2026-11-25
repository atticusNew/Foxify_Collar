#!/usr/bin/env tsx
/**
 * SPORTS CROSSINGS REPLAY, command line: over the stored one-minute sports snapshots, what
 * would a rule that buys both sides of one game on two different venues have captured after
 * fees if the trader were N seconds slow? The semantics are in the header of
 * src/sportsVenues/crossReplay.ts; this script only reads flags, reads the day files and prints.
 *
 * Read-only and offline: it opens the snapshot files (snapshots-YYYY-MM-DD.jsonl or .jsonl.gz)
 * and nothing else. No venue is called, nothing is written, no credentials are loaded.
 *
 * Run:  npx tsx services/api/scripts/sportsCrossReplay.ts --dir /var/data/btc-curve/sports --lag 0,60,120,300
 *
 * Flags (each also as --flag=value):
 *   --dir <path>        the sports data dir, or the curve data dir that holds it as sports/
 *                       (default SPORTS_VENUES_DATA_DIR, else <BTC_CURVE_DATA_DIR>/sports, else /tmp/sports-venues)
 *   --from YYYY-MM-DD   first UTC day (default: the oldest day on disk)
 *   --to YYYY-MM-DD     last UTC day (default: the newest day on disk)
 *   --days N            the last N UTC days, today included (instead of --from)
 *   --edge C            least cross that is a signal, cents per $1 pair after both fees (default 1)
 *   --size N            least size at the best level of both asks for a signal, contracts (default 10)
 *   --trade N           size traded, contracts (default: the same as --size)
 *   --lag S[,S...]      seconds from signal to fill, a list (default 60; 0 is the upper bound)
 *   --span S            the two books of a cross were read at most this many seconds apart (default 15)
 *   --phase LIST        before, live (default both)
 *   --tolerance S       how late past one interval the fill snapshot may be, seconds (default 30)
 *   --interval S        the collector's interval the files were written at, seconds (default 60)
 *   --trades N          list the first N trades per lag (default 0)
 *   --json              print the result as JSON instead of the table
 *
 * Exit code 0 with a result, 2 when the request is refused.
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { listDayFiles } from "../src/btcCurve/dayFiles";
import { ReplayRefused, firstDayOf } from "../src/btcCurve/pairsReplayLoader";
import { SNAPSHOT_FAMILY, crossReplayDays, crossReplayText, crossRequestFrom } from "../src/sportsVenues/crossReplayLoader";

const FLAGS = new Set(["dir", "from", "to", "days", "edge", "size", "trade", "lag", "span", "phase", "tolerance", "interval", "trades"]);
const MAX_LAGS = 24;
const MAX_LAG_SEC = 86_400;

function readFlags(argv: string[]): { values: Map<string, string>; json: boolean } {
  const values = new Map<string, string>();
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
      continue;
    }
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!m || !FLAGS.has(m[1])) throw new ReplayRefused(`"${arg}" is not a flag this replay knows. See the header of scripts/sportsCrossReplay.ts.`);
    const value = m[2] ?? argv[(i += 1)];
    if (value === undefined) throw new ReplayRefused(`--${m[1]} needs a value.`);
    if (values.has(m[1])) throw new ReplayRefused(`--${m[1]} is given twice.`);
    values.set(m[1], value);
  }
  return { values, json };
}

/** The dir that holds the snapshot files: the one named, or its sports/ when the curve data dir was named. */
function snapshotDir(named: string): string {
  const dir = resolve(named);
  if (!existsSync(dir)) throw new ReplayRefused(`${dir} does not exist.`);
  const inner = join(dir, "sports");
  // the curve data dir holds snapshot files of its own (the BTC curve's): its sports/ is the one meant
  if (existsSync(inner) && listDayFiles(inner, [SNAPSHOT_FAMILY]).length) return inner;
  return dir;
}

async function main(): Promise<void> {
  const { values, json } = readFlags(process.argv.slice(2));
  const req = crossRequestFrom((name) => values.get(name), { maxLags: MAX_LAGS, maxLagSec: MAX_LAG_SEC });
  if (req.days !== null && values.has("from")) throw new ReplayRefused("Give --days or --from, not both.");
  const trades = values.get("trades");
  if (trades !== undefined && !/^[0-9]+$/.test(trades)) throw new ReplayRefused(`--trades is "${trades}", which is not a whole number.`);
  const interval = values.get("interval");
  if (interval !== undefined && !(/^[0-9]+(\.[0-9]+)?$/.test(interval) && Number(interval) > 0)) throw new ReplayRefused(`--interval is "${interval}", which is not a number of seconds above zero.`);
  const named = values.get("dir") ?? process.env.SPORTS_VENUES_DATA_DIR ?? (process.env.BTC_CURVE_DATA_DIR ? join(process.env.BTC_CURVE_DATA_DIR, "sports") : "/tmp/sports-venues");
  const dir = snapshotDir(named);
  const run = await crossReplayDays({
    dir,
    fromDay: req.days !== null ? firstDayOf(req.days, Date.now()) : values.get("from"),
    toDay: values.get("to"),
    rules: req.rules,
    intervalSec: interval === undefined ? undefined : Number(interval),
    keepTrades: trades === undefined ? 0 : Number(trades),
  });
  process.stdout.write(json ? `${JSON.stringify({ ok: true, dir, ...run }, null, 2)}\n` : crossReplayText(run, { dir, trades: trades !== undefined && Number(trades) > 0 }));
}

main().catch((err) => {
  if (err instanceof ReplayRefused) {
    process.stderr.write(`Refused: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }
  process.stderr.write(`${(err as Error).stack ?? String(err)}\n`);
  process.exitCode = 1;
});
