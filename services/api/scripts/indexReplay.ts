/**
 * The index replay from the command line (src/btcCurve/macro/replay.ts): the final hour of the
 * S&P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour, over the last few
 * New York trading days, against Kalshi's public trade tape and, where one was recorded, the
 * stream. Read-only: public listings and prices, GET only.
 *
 *   npx tsx scripts/indexReplay.ts [days] [data dir] [--json]
 *
 * `days` is 1 to 5 (3 unless given). The data dir is where settled ladders are kept once read
 * and where a recorded stream is looked for (MACRO_DATA_DIR, else /tmp/btc-curve/indexes).
 */

import { buildReplay, type FairLine, type TakeLine } from "../src/btcCurve/macro/replay";

const args = process.argv.slice(2);
const json = args.includes("--json");
const rest = args.filter((a) => !a.startsWith("--"));
const days = Number(rest[0] ?? 3);
const dataDir = rest[1] ?? process.env.MACRO_DATA_DIR ?? "/tmp/btc-curve/indexes";

const signed = (v: number, digits = 2): string => `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(digits)}`;
const fair = (label: string, c: FairLine | null): string =>
  c ? `  ${label.padEnd(26)} ${String(c.trades).padStart(7)} trades ${String(c.ladders).padStart(4)} ladders  fair ${c.fairError.toFixed(4)}  traded ${c.tradedError.toFixed(4)}  difference ${signed(c.difference.mean, 4)}${c.difference.se === null ? "" : ` ± ${c.difference.se.toFixed(4)}`}` : `  ${label.padEnd(26)} none`;
const take = (label: string, c: TakeLine | null): string =>
  c ? `  ${label.padEnd(26)} ${String(c.taken).padStart(7)} taken  ${String(c.ladders).padStart(4)} ladders  won ${Math.round(c.won * 100)}%  ${signed(c.centsEach)}¢ each${c.centsSe === null ? "" : ` ± ${c.centsSe.toFixed(2)}`}  $${c.dollarsAtClip.toLocaleString("en-US")}${c.dollarsSe === null ? "" : ` ± ${c.dollarsSe.toLocaleString("en-US")}`} at 100 a price` : `  ${label.padEnd(26)} none`;

async function main(): Promise<void> {
  const r = await buildReplay({ nowMs: Date.now(), days, dataDir, progress: (words) => (json ? undefined : process.stderr.write(`\r${words.padEnd(90)}`)) });
  if (json) {
    console.log(JSON.stringify(r, null, 1));
    return;
  }
  process.stderr.write("\n");
  const t = r.tape;
  console.log(`Index replay, ${r.days.join(", ")} (New York days), built ${r.builtAt} in ${Math.round(r.tookMs / 1000)}s`);
  console.log(r.paper);
  console.log(`\nThe trade tape: ${t.trades.toLocaleString("en-US")} trades, ${t.contracts.toLocaleString("en-US")} contracts, in the final hour of ${t.ladders.used} ladders (${t.ladders.settled} settled of ${t.ladders.asked} looked for)`);
  for (const x of t.ladders.leftOut) console.log(`  left out: ${x.event}: ${x.why}${x.settledOn !== null && x.indexThen !== null ? ` (settled on ${x.settledOn}, the index stood at ${x.indexThen.toFixed(2)})` : ""}`);
  console.log("\nThe fair price against the price traded (squared error, lower is better; a difference under 0 means the fair price was closer)");
  console.log(fair("All", t.fair.all));
  for (const c of t.fair.byKind) console.log(fair(c.name, c));
  for (const c of t.fair.byTimeLeft) console.log(fair(`${c.timeLeft} left`, c));
  console.log("\nWhat an older price costs (the same difference, with the index price made older)");
  for (const a of t.priceAge) console.log(`  ${a.olderBySec === 0 ? "up to a minute old" : `${a.olderBySec / 60} to ${a.olderBySec / 60 + 1} minutes old`}`.padEnd(28) + a.byKind.map((c) => `${c.name} ${signed(c.difference.mean, 4)}`).join("   "));
  console.log("\nTrades where the taker's price was outside the band after the fee");
  console.log(take("All", t.taken.all));
  console.log(take("Bought (offer under band)", t.taken.buy));
  console.log(take("Sold (bid over band)", t.taken.sell));
  for (const c of t.taken.byKind) console.log(take(c.name, c));
  for (const c of t.taken.byTimeLeft) console.log(take(`${c.timeLeft} left`, c));
  if (t.lean) console.log(`\nHow the days leaned: over ${t.lean.trades.toLocaleString("en-US")} trades in contracts that pay above a level, the mean price was ${t.lean.meanPriceCents.toFixed(1)}¢ and ${t.lean.paidPct.toFixed(1)}% paid`);
  const s = r.stream;
  if (!s) console.log(`\nThe stream: ${r.streamOff}`);
  else {
    console.log(`\nThe stream: ${s.lines.toLocaleString("en-US")} lines, ${s.bookChanges.toLocaleString("en-US")} changes of a best bid or offer on ${s.contractsWatched} contracts of ${s.ladders.seen} ladders, ${s.holes} holes`);
    console.log(`  the price under the fair price: recorded with the stream ${s.priceFrom.recorded.toLocaleString("en-US")} times, the minute bar ${s.priceFrom.minuteBar.toLocaleString("en-US")} times${s.priceFrom.medianAgeSec === null ? "" : `; ${s.priceFrom.medianAgeSec}s old at the middle window`}`);
    if (s.stood) console.log(`  ${s.windows} windows outside the band; of the ${s.stood.ended} seen to end, the middle one stood ${s.stood.medianSec}s and nine in ten under ${s.stood.p90Sec}s (under 1s ${Math.round(s.stood.under1Sec * 100)}%, 1 to 10s ${Math.round(s.stood.from1To10Sec * 100)}%, 10 to 60s ${Math.round(s.stood.from10To60Sec * 100)}%, over a minute ${Math.round(s.stood.over60Sec * 100)}%); ${s.medianContracts} contracts at the price at the middle one`);
    console.log(take("All windows", s.taken.all));
    console.log(take("Bought", s.taken.buy));
    console.log(take("Sold", s.taken.sell));
    for (const c of s.taken.byKind) console.log(take(c.name, c));
  }
  console.log("\nWhat these figures are not");
  for (const n of r.notes) console.log(`  - ${n}`);
}

main().catch((err) => {
  console.error(`the replay could not be built: ${(err as Error).message}`);
  process.exit(1);
});
