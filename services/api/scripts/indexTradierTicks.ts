/**
 * A day of index and fund ticks read from Tradier and kept for the index replay
 * (src/btcCurve/macro/tradierTicks.ts, ticks.ts, replay.ts), from the command line.
 *
 *   MACRO_OPTIONS_TRADIER_TOKEN=... npx tsx scripts/indexTradierTicks.ts <YYYY-MM-DD> [data dir] [--symbols=SPX,NDX,SPY,QQQ] [--force]
 *
 * The index itself (SPX, NDX) prints once a second; the fund that tracks it (SPY, QQQ) trades
 * to the millisecond. Each is read for the one New York day, checked against the index's own
 * one-minute bars and kept under the data folder, where scripts/indexReplay.ts finds it.
 * Tradier keeps ticks for about the last five trading days only. Read-only: GET. The token is
 * read from the environment and never printed. `--force` keeps a day the check refused. The
 * data dir is MACRO_DATA_DIR, else /tmp/btc-curve/indexes.
 */

import { Readable } from "node:stream";
import { keepTickFile } from "../src/btcCurve/macro/replay";
import { TRADIER_TICK_SYMBOLS, readTradierTicks, type TradierTickSymbol } from "../src/btcCurve/macro/tradierTicks";

const args = process.argv.slice(2);
const flag = (name: string): string | null => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const rest = args.filter((a) => !a.startsWith("--"));
const day = rest[0];
const dataDir = rest[1] ?? process.env.MACRO_DATA_DIR ?? "/tmp/btc-curve/indexes";

async function main(): Promise<void> {
  const token = (process.env.MACRO_OPTIONS_TRADIER_TOKEN ?? "").trim();
  const asked = (flag("symbols") ?? TRADIER_TICK_SYMBOLS.join(",")).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const unknown = asked.filter((s) => !(TRADIER_TICK_SYMBOLS as readonly string[]).includes(s));
  if (!day || !/^\d{4}-\d\d-\d\d$/.test(day) || unknown.length) {
    console.error(`usage: npx tsx scripts/indexTradierTicks.ts <YYYY-MM-DD> [data dir] [--symbols=${TRADIER_TICK_SYMBOLS.join(",")}] [--force]`);
    process.exit(2);
  }
  if (!token) {
    console.error("MACRO_OPTIONS_TRADIER_TOKEN is not set");
    process.exit(2);
  }
  let kept = 0;
  for (const symbol of asked as TradierTickSymbol[]) {
    const read = await readTradierTicks(symbol, day, { token, base: process.env.MACRO_OPTIONS_TRADIER_BASE, say: (words) => process.stderr.write(`\r${words.padEnd(70)}`) });
    process.stderr.write("\n");
    if (!read.rows) {
      console.log(JSON.stringify({ symbol, day, ok: false, error: "Tradier holds no tick for that day" }));
      continue;
    }
    const r = await keepTickFile(Readable.from([Buffer.from(read.csv)]), { force: args.includes("--force") }, { dataDir });
    kept += r.kept;
    console.log(JSON.stringify({ symbol, day, requests: read.requests, ...r.body }, null, 1));
  }
  if (!kept) process.exit(1);
}

main().catch((err) => {
  console.error(`the ticks could not be read: ${(err as Error).message}`);
  process.exit(1);
});
