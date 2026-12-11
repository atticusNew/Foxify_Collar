#!/usr/bin/env tsx
/**
 * COMBOS RECORD, command line: keep what Crypto.com's exchange publishes about its combo
 * contracts while it can be read (src/sportsVenues/combosRecord.ts says what and why: the
 * exchange's public API forgets a contract's trades and picks the moment it settles).
 *
 * It calls one host, api.crypto.com, with no key, and writes one directory. It runs until it is
 * stopped. Stopped and started again, it reads its own files back and carries on.
 *
 * Run:  npx tsx services/api/scripts/sportsCombosRecord.ts --dir /path/to/record
 *
 * Flags (each also as --flag=value):
 *   --dir <path>          where the record is kept (default /tmp/combos-record)
 *   --tick <seconds>      between readings of the picks' bids and offers (default 60)
 *   --rest <seconds>      between sweeps of the list, the tapes and the settlement feed (default 20)
 *   --hours <n>           stop after this long (default: never)
 *   --daily               a file a day, a day that is over compressed, a start that reads back the
 *                         last two days only: the way to keep it for weeks on a small machine
 *   --budget-mb <n>       with --daily: keep the directory under this by removing the oldest
 *                         days, never the day it is or the day before (default: nothing removed)
 *   --max-rss-mb <n>      stop (exit 3) when the process holds more memory than this, so
 *                         whatever started it can start it again from the files (default: never)
 *   --concurrency <n>     requests in flight at once (default 12)
 *
 * With --daily it also writes keeper.json in the directory after every reading and every
 * sweep: when it started, the last reading and the last sweep, what it holds and the memory it
 * uses.
 */

import { ComboKeeper } from "../src/sportsVenues/combosKeeper";

const SWITCHES = new Set(["daily"]);
function flags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`not a flag: ${a}`);
    const eq = a.indexOf("=");
    const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (!["dir", "tick", "rest", "hours", "daily", "budget-mb", "max-rss-mb", "concurrency"].includes(name)) throw new Error(`unknown flag --${name}`);
    if (SWITCHES.has(name)) out.set(name, "1");
    else out.set(name, eq >= 0 ? a.slice(eq + 1) : (argv[(i += 1)] ?? ""));
  }
  return out;
}

async function main(): Promise<void> {
  const f = flags(process.argv.slice(2));
  const keeper = new ComboKeeper(
    {
      dir: f.get("dir") || "/tmp/combos-record",
      tickSec: Math.max(5, Number(f.get("tick") ?? 60)),
      restSec: Math.max(0, Number(f.get("rest") ?? 20)),
      concurrency: Math.max(1, Number(f.get("concurrency") ?? 12)),
      daily: f.has("daily"),
      budgetMb: Math.max(0, Number(f.get("budget-mb") ?? 0)),
      maxRssMb: Math.max(0, Number(f.get("max-rss-mb") ?? 0)),
      hours: Math.max(0, Number(f.get("hours") ?? 0)),
    },
    { log: (line) => console.log(line) },
  );
  await keeper.run();
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(2);
});
