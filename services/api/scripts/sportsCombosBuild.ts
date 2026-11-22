#!/usr/bin/env tsx
/**
 * COMBOS REPLAY, command line: replay the record the keeper wrote (scripts/sportsCombosRecord.ts)
 * and write the result to src/sportsVenues/combosSeed/record.json, which the service reads and
 * shows on its internal Combos page. What is replayed and how is the header of
 * src/sportsVenues/combosReplay.ts.
 *
 * It calls nothing: it reads one directory and writes one file. The keeper can be running.
 *
 * Run:  npx tsx services/api/scripts/sportsCombosBuild.ts --dir /path/to/record
 *
 * Flags (each also as --flag=value):
 *   --dir <path>     the keeper's directory (default /tmp/combos-record)
 *   --out <path>     the file written (default: the one that ships with the code)
 *   --share <n>      the share of the picks' bids multiplied together taken as the quote,
 *                    percent (default 100)
 *   --dry            print the result and write nothing
 *
 * Exit code 0 with a file written, 2 when the record counts no ticket yet.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { COMBO_RECORD_PATH, readComboData } from "../src/sportsVenues/combosRecord";
import { replayCombos } from "../src/sportsVenues/combosReplay";

function flags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`not a flag: ${a}`);
    const eq = a.indexOf("=");
    const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (!["dir", "out", "share", "dry"].includes(name)) throw new Error(`unknown flag --${name}`);
    if (name === "dry") out.set(name, "1");
    else out.set(name, eq >= 0 ? a.slice(eq + 1) : (argv[(i += 1)] ?? ""));
  }
  return out;
}

const pct = (a: number, b: number): string => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "-");

async function main(): Promise<void> {
  const f = flags(process.argv.slice(2));
  const dir = f.get("dir") || "/tmp/combos-record";
  const out = f.get("out") || COMBO_RECORD_PATH;
  const share = f.has("share") ? Number(f.get("share")) : 100;
  if (!(share > 0 && share <= 200)) throw new Error("--share is a percent between 1 and 200");
  const data = await readComboData(dir);
  const r = replayCombos(data, { sharePercent: share });
  const t = r.tickets;
  const hrs = (ms: number): string => (ms / 3_600_000).toFixed(1);
  console.log(`record ${new Date(r.fromMs).toISOString()} to ${new Date(r.toMs).toISOString()}: ${r.readings} readings, longest wait ${Math.round(r.longestGapMs / 1000)}s; the keeper ran ${hrs(r.onMs)} of ${hrs(r.toMs - r.fromMs)} hours, in ${r.stretches} stretches`);
  console.log(`combos ${r.seen.combos}, settled ${r.seen.settled}; taker buys ${r.seen.buys}, taker sells ${r.seen.sells}`);
  console.log(`purchases ${t.all}: bought before the record ${t.before}, sold again within a minute for more ${t.trips}, a pick not named ${t.unnamed}, a pick on a future ${t.futures}, not over yet ${t.open}, no prices read at the purchase ${t.unread}, not settled ${t.unsettled}, counted ${t.counted}`);
  const facts = (name: string, x: typeof r.all): string => `${name}: ${x.n} tickets, paid $${Math.round(x.stake / 1e6)}; finished at $0 ${pct(x.zero, x.n)}; held to the end ${pct(x.hold, x.stake)} back`;
  console.log(facts("all", r.all));
  console.log(facts("picks sharing a game (no rules replayed)", r.same));
  console.log(facts("picks in different games", r.apartAll));
  console.log(facts(`of those, followed without a break (${t.followed} of ${t.counted} counted tickets were)`, r.apart));
  const x = r.apart;
  console.log(
    `  the rules on those: a minute after the purchase worth ${pct(x.soonWorth, x.soonStake)} of what was paid; too high for stake back ${pct(x.noBack, x.n)}; stake back reached ${pct(x.back, x.n)} (gone again within five minutes ${pct(x.backShut, x.back)}), then $0 ${pct(x.backZero, x.back)}, then $1 ${pct(x.backFull, x.back)}; limit closed ${pct(x.limit, x.n)}, then $0 ${pct(x.limitZero, x.limit)}, then $1 ${pct(x.limitFull, x.limit)}`,
  );
  console.log(`  end with nothing: held ${pct(x.zero, x.n)}, stake back ${pct(x.backNothing, x.n)}, limit ${pct(x.limitNothing, x.n)}, both ${pct(x.bothNothing, x.n)}; back per $1 paid: held ${pct(x.hold, x.stake)}, stake back ${pct(x.backEnd, x.stake)}, limit ${pct(x.limitEnd, x.stake)}, both ${pct(x.bothEnd, x.stake)}`);
  console.log(`  lost after being worth more than paid ${pct(x.zeroAhead, x.zero)}, after being worth double ${pct(x.zeroDouble, x.zero)}`);
  for (const b of Object.keys(r.bands) as Array<keyof typeof r.bands>) {
    const y = r.bands[b];
    if (y.n) console.log(`  ${b}${b === "6" ? "+" : ""} picks: ${y.n} tickets; $0 ${pct(y.zero, y.n)}; a minute later ${pct(y.soonWorth, y.soonStake)}; stake back ${pct(y.back, y.n)}; limit ${pct(y.limit, y.n)}; nothing with both ${pct(y.bothNothing, y.n)}`);
  }
  for (const g of ["apart", "same"] as const) {
    const c = r.check[g];
    const words = (v: typeof c.bought): string => `${v.mid / 1000} (${v.low / 1000} to ${v.high / 1000}, ${v.n})`;
    console.log(`check, ${g}: bought over the offers' product ${words(c.bought)}; sold over the bids' product ${words(c.sold)}`);
  }
  const s = r.sales;
  console.log(`holders, of ${s.alone} tickets followed without a break and alone on their combo: sold whole ${s.soldAll} (${s.soldUp} for more than was paid; then $0 ${s.soldThenZero}, then $1 ${s.soldThenFull}), sold in part ${s.soldPart} (middle share ${s.partShare}%; then $0 ${s.partThenZero}, then $1 ${s.partThenFull})`);
  if (!t.counted) {
    console.error("no ticket is counted yet: nothing written");
    process.exit(2);
  }
  if (f.has("dry")) return;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(r)}\n`);
  console.log(`written ${out}`);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(2);
});
