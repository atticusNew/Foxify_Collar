/**
 * A firm's futures or index tick file taken in for the index replay
 * (src/btcCurve/macro/ticks.ts and replay.ts), from the command line. The same reader as the
 * service's POST /indexes/api/ticks: the file is read a line at a time, checked against the
 * index's own one-minute bars, and kept under the data folder, where the replay finds it.
 *
 *   npx tsx scripts/indexTicks.ts <file> [data dir] [--market=sp500|nasdaq100] [--source=future|index] [--assume=utc|newyork] [--force]
 *
 * The file is CSV with a first line naming the columns, or one JSON object a line, plain or
 * gzip. `--market` and `--source` say what it holds when it has no symbol column; `--assume`
 * says the zone of times written without one; `--force` keeps a day the check refused. The
 * data dir is MACRO_DATA_DIR, else /tmp/btc-curve/indexes.
 */

import { createReadStream } from "node:fs";
import { keepTickFile } from "../src/btcCurve/macro/replay";

const args = process.argv.slice(2);
const flag = (name: string): string | null => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const rest = args.filter((a) => !a.startsWith("--"));
const file = rest[0];
const dataDir = rest[1] ?? process.env.MACRO_DATA_DIR ?? "/tmp/btc-curve/indexes";

async function main(): Promise<void> {
  if (!file) {
    console.error("usage: npx tsx scripts/indexTicks.ts <file> [data dir] [--market=sp500|nasdaq100] [--source=future|index] [--assume=utc|newyork] [--force]");
    process.exit(2);
  }
  const r = await keepTickFile(createReadStream(file), { market: flag("market"), source: flag("source"), assume: flag("assume"), force: args.includes("--force") }, { dataDir });
  console.log(JSON.stringify(r.body, null, 1));
  if (!r.kept) process.exit(1);
}

main().catch((err) => {
  console.error(`the file could not be taken in: ${(err as Error).message}`);
  process.exit(1);
});
