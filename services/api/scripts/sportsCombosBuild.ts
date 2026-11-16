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
  console.log(`record ${new Date(r.fromMs).toISOString()} to ${new Date(r.toMs).toISOString()}: ${r.readings} readings, longest wait ${Math.round(r.longestGapMs / 1000)}s`);
  console.log(`combos ${r.seen.combos}, settled ${r.seen.settled}; taker buys ${r.seen.buys}, taker sells ${r.seen.sells}`);
  console.log(`purchases ${t.all}: bought before the record ${t.before}, sold again within a minute for more ${t.trips}, a pick not named ${t.unnamed}, a pick on a future ${t.futures}, not over yet ${t.open}, no prices read at the purchase ${t.unread}, not settled ${t.unsettled}, counted ${t.counted}`);
  for (const [name, x] of [["all", r.all], ["picks in different games", r.groups.apart], ["picks sharing a game", r.groups.same]] as const) {
    console.log(
      `${name}: ${x.n} tickets; finished at $0 ${pct(x.zero, x.n)}; a minute after the purchase worth ${pct(x.soonWorth, x.soonStake)} of what was paid; stake back reached ${pct(x.back, x.n)}, then $0 ${pct(x.backZero, x.back)}; limit closed ${pct(x.limit, x.n)}, then $1 ${pct(x.limitFull, x.limit)}; end with nothing: held ${pct(x.zero, x.n)}, stake back ${pct(x.backNothing, x.n)}, limit ${pct(x.limitNothing, x.n)}, both ${pct(x.bothNothing, x.n)}; per $1 paid: held ${pct(x.hold, x.stake)}, stake back ${pct(x.backEnd, x.stake)}, limit ${pct(x.limitEnd, x.stake)}, both ${pct(x.bothEnd, x.stake)}`,
    );
  }
  for (const g of ["apart", "same"] as const) {
    const c = r.check[g];
    const words = (x: typeof c.bought): string => `${x.mid / 1000} (${x.low / 1000} to ${x.high / 1000}, ${x.n})`;
    console.log(`check, ${g}: bought over the offers' product ${words(c.bought)}; sold over the bids' product ${words(c.soldPlain)}; sold over the quote used ${words(c.sold)}`);
  }
  const s = r.sales;
  console.log(`holders, of ${s.alone} counted tickets alone on their combo: sold whole ${s.soldAll} (${s.soldUp} for more than was paid; then $0 ${s.soldThenZero}, then $1 ${s.soldThenFull}), sold in part ${s.soldPart} (middle share ${s.partShare}%; then $0 ${s.partThenZero}, then $1 ${s.partThenFull})`);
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
