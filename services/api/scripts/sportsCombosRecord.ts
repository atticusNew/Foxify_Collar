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
 *   --dir <path>        where the record is kept (default /tmp/combos-record)
 *   --tick <seconds>    between readings of the picks' bids and offers (default 60)
 *   --rest <seconds>    between sweeps of the list, the tapes and the settlement feed (default 20)
 *   --hours <n>         stop after this long (default: never)
 */

import { ComboRecorder } from "../src/sportsVenues/combosRecord";

function flags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`not a flag: ${a}`);
    const eq = a.indexOf("=");
    const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (!["dir", "tick", "rest", "hours"].includes(name)) throw new Error(`unknown flag --${name}`);
    out.set(name, eq >= 0 ? a.slice(eq + 1) : (argv[(i += 1)] ?? ""));
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const f = flags(process.argv.slice(2));
  const dir = f.get("dir") || "/tmp/combos-record";
  const tickMs = Math.max(5, Number(f.get("tick") ?? 60)) * 1000;
  const restMs = Math.max(0, Number(f.get("rest") ?? 20)) * 1000;
  const until = f.has("hours") ? Date.now() + Number(f.get("hours")) * 3_600_000 : Infinity;
  const log = (line: string) => console.log(line);
  const rec = new ComboRecorder({ dir, log });
  await rec.load();
  log(`keeping the record in ${dir}`);

  const sweeps = (async () => {
    while (Date.now() < until) {
      try {
        await rec.sweep();
      } catch (err) {
        log(`sweep failed: ${(err as Error).message}`);
        await sleep(5_000);
      }
      await sleep(restMs);
    }
  })();
  const ticks = (async () => {
    while (Date.now() < until) {
      const started = Date.now();
      try {
        const t = await rec.tick();
        log(`tick ${new Date(started).toISOString()} picks ${t.picks} changed ${t.changed} failed ${t.failed} in ${Math.round((Date.now() - started) / 100) / 10}s`);
      } catch (err) {
        log(`tick failed: ${(err as Error).message}`);
      }
      await sleep(Math.max(1_000, tickMs - (Date.now() - started)));
    }
  })();
  await Promise.all([sweeps, ticks]);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(2);
});
