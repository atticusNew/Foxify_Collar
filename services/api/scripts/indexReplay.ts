/**
 * The index replay from the command line (src/btcCurve/macro/replay.ts): the final hour of the
 * S&P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour, over the last few
 * New York trading days, against Kalshi's public trade tape and, where one was recorded, the
 * stream and a firm's tick files (scripts/indexTicks.ts). Read-only: public listings and
 * prices, GET only.
 *
 *   npx tsx scripts/indexReplay.ts [days] [data dir] [--json] [--ticks=future|index|etf] [--now=YYYY-MM-DDTHH:MM:SSZ]
 *
 * `days` is 1 to 20 (15 unless given). The data dir is where settled ladders and the index's
 * one-minute bars are kept once read, and where a recorded stream (stream-YYYY-MM-DD.jsonl,
 * plain or .gz, as the service's /indexes/api/stream-day hands it out) and tick files are
 * looked for (MACRO_DATA_DIR, else /tmp/btc-curve/indexes). `--ticks` prices off that one kind
 * of tick file and no other (the best kind held for each day when not given: a future's, then
 * the index's own, then the fund's; scripts/indexTradierTicks.ts reads the last two). `--now`
 * replays the days before that moment in place of the days before this one.
 */

import { QUOTE_FEW_DAYS, REPLAY_DAYS, buildReplay, type FairLine, type QuoteLine, type RestLine, type StreamReplay, type TakeLine } from "../src/btcCurve/macro/replay";
import type { TickSource } from "../src/btcCurve/macro/ticks";

const args = process.argv.slice(2);
const json = args.includes("--json");
const rest = args.filter((a) => !a.startsWith("--"));
const days = Number(rest[0] ?? REPLAY_DAYS);
const dataDir = rest[1] ?? process.env.MACRO_DATA_DIR ?? "/tmp/btc-curve/indexes";
const flag = (name: string): string | null => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const ticks = flag("ticks");
const now = flag("now");

const signed = (v: number, digits = 2): string => `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(digits)}`;
const fair = (label: string, c: FairLine | null): string =>
  c ? `  ${label.padEnd(26)} ${String(c.trades).padStart(7)} trades ${String(c.ladders).padStart(4)} ladders  fair ${c.fairError.toFixed(4)}  traded ${c.tradedError.toFixed(4)}  difference ${signed(c.difference.mean, 4)}${c.difference.se === null ? "" : ` ± ${c.difference.se.toFixed(4)}`}` : `  ${label.padEnd(26)} none`;
const take = (label: string, c: TakeLine | null): string =>
  c ? `  ${label.padEnd(26)} ${String(c.taken).padStart(7)} taken  ${String(c.ladders).padStart(4)} ladders  won ${Math.round(c.won * 100)}%  ${signed(c.centsEach)}¢ each${c.centsSe === null ? "" : ` ± ${wider(c).toFixed(2)}`}  with the offset ${c.hedged ? `${signed(c.hedged.centsEach)}¢${c.hedged.centsSe === null ? "" : ` ± ${wider(c.hedged).toFixed(2)}`}` : "not worked"}  $${c.dollarsAtClip.toLocaleString("en-US")}${c.dollarsSe === null ? "" : ` ± ${c.dollarsSe.toLocaleString("en-US")}`} at 100 a price` : `  ${label.padEnd(26)} none`;
/** the wider of the error over ladders and the error over days */
const wider = (c: { centsSe: number | null; centsSeByDay: number | null }): number => Math.max(c.centsSe ?? 0, c.centsSeByDay ?? 0);
const still = (xs: StreamReplay["still"]): string => xs.map((x) => `${x.afterMs >= 1000 ? `${x.afterMs / 1000}s` : `${x.afterMs}ms`} ${x.share === null ? "none" : `${Math.round(x.share * 100)}%`}`).join(", ");
const stood = (s: StreamReplay): string =>
  s.stood ? `${s.windows} windows outside the band; of the ${s.stood.ended} seen to end, the middle one stood ${s.stood.medianSec}s and nine in ten under ${s.stood.p90Sec}s (under 1s ${Math.round(s.stood.under1Sec * 100)}%, 1 to 10s ${Math.round(s.stood.from1To10Sec * 100)}%, 10 to 60s ${Math.round(s.stood.from10To60Sec * 100)}%, over a minute ${Math.round(s.stood.over60Sec * 100)}%); ${s.medianContracts ?? 0} contracts at the price at the middle one` : `${s.windows} windows outside the band, none seen to end`;

const delayWords = (ms: number): string => (ms === 0 ? "moved at once" : ms >= 1000 ? `moved ${ms / 1000}s late` : `moved ${ms}ms late`);
const pct = (v: number | null): string => (v === null ? "none" : `${Math.round(v * 100)}%`);
const restHead = (x: RestLine): string =>
  `  Orders ${delayWords(x.delayMs)}: ${x.placed.toLocaleString("en-US")} placed, ${x.filled.toLocaleString("en-US")} filled (${x.placed ? Math.round((x.filled / x.placed) * 1000) / 10 : 0}%), ${x.contracts.toLocaleString("en-US")} contracts; ${pct(x.improvedShare)} of the filled were a better price than Kalshi's best, ${pct(x.throughShare)} were filled by a price that came through them; ${x.waitMedianSec ?? "none"}s from placing to the first fill at the middle one`;

const money = (v: number): string => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plusMinus = (m: { mean: number; se: number | null }): string => `${money(m.mean)}${m.se === null ? "" : ` ± ${m.se.toFixed(2)}`}`;
const bookLines = (x: QuoteLine): string[] => {
  const b = x.book;
  const head = `${restHead(x).replace("  Orders moved", "  Book moved")}${x.improve ? "" : "; only ever joining Kalshi's best price"}`;
  if (!b) return [head, "      nothing filled"];
  return [
    head,
    `      Kalshi's contracts ${money(b.kalshiDollars)}, the futures ${money(b.futuresDollars)}, cost of the futures ${money(b.costDollars)}: net ${money(b.netDollars)} over ${b.days} day${b.days === 1 ? "" : "s"}${b.days < QUOTE_FEW_DAYS ? ` (under ${QUOTE_FEW_DAYS} days: a count, not a result)` : ""}`,
    `      a day ${plusMinus(b.aDay)}; a ladder with its own hedge ${b.aLadder ? plusMinus(b.aLadder) : "not worked"} over ${b.ladders} ladders`,
    `      ${b.futuresTraded} futures traded, ${b.mostFutures} held at the most; ${b.mostHeld} contracts held on one contract at the most; the most a ladder could have lost ${money(b.worstLadderDollars)}`,
    ...(b.byDay.length > 1 ? b.byDay.map((d) => `        ${d.day}  ${String(d.filled).padStart(6)} orders filled ${String(d.contracts).padStart(8)} contracts  Kalshi ${money(d.kalshiDollars)}  futures ${money(d.futuresDollars)}  cost ${money(d.costDollars)}  net ${money(d.netDollars)}`) : []),
  ];
};

async function main(): Promise<void> {
  if (ticks !== null && ticks !== "future" && ticks !== "index" && ticks !== "etf") throw new Error("--ticks is future, index or etf");
  const nowMs = now === null ? Date.now() : Date.parse(now);
  if (!(nowMs > 0)) throw new Error("--now is a time such as 2026-12-10T02:00:00Z");
  const r = await buildReplay({ nowMs, days, dataDir, tickSource: (ticks ?? undefined) as TickSource | undefined, progress: (words) => (json ? undefined : process.stderr.write(`\r${words.padEnd(90)}`)) });
  if (json) {
    console.log(JSON.stringify(r, null, 1));
    return;
  }
  process.stderr.write("\n");
  const t = r.tape;
  console.log(`Index replay, ${r.days.length} New York days, ${r.days[0]} to ${r.days[r.days.length - 1]}, built ${r.builtAt} in ${Math.round(r.tookMs / 1000)}s`);
  console.log(r.paper);
  for (const f of r.ticks) console.log(`  ticks: ${f.day} ${f.market} ${f.source} ${f.symbol}: ${f.quotes.toLocaleString("en-US")} quotes, ${f.trades.toLocaleString("en-US")} trades`);
  if (r.tickSource) console.log(`  priced off the ${r.tickSource} ticks alone`);
  if (r.ticksOff) console.log(`\n${r.ticksOff}`);
  console.log(`\nThe trade tape: ${t.trades.toLocaleString("en-US")} trades, ${t.contracts.toLocaleString("en-US")} contracts, in the final hour of ${t.ladders.used} ladders (${t.ladders.settled} settled of ${t.ladders.asked} looked for)`);
  console.log(`  the price under the fair price: a tick on ${t.priceFrom.ticks.toLocaleString("en-US")} trades, the minute bar on ${t.priceFrom.minuteBar.toLocaleString("en-US")}`);
  for (const x of t.ladders.leftOut) console.log(`  left out: ${x.event}: ${x.why}${x.settledOn !== null && x.indexThen !== null ? ` (settled on ${x.settledOn}, the index stood at ${x.indexThen.toFixed(2)})` : ""}`);
  console.log("\nThe fair price against the price traded (squared error, lower is better; a difference under 0 means the fair price was closer)");
  console.log(fair("All", t.fair.all));
  for (const c of t.fair.byKind) console.log(fair(c.name, c));
  for (const c of t.fair.byTimeLeft) console.log(fair(`${c.timeLeft} left`, c));
  console.log("\nWhat an older price costs (the same difference, by the index price under the fair price)");
  for (const a of t.priceAge) console.log(`  ${a.price === "tick" ? "a tick" : a.olderBySec === 0 ? "bar, up to a minute old" : `bar, ${a.olderBySec / 60} to ${a.olderBySec / 60 + 1} minutes old`}`.padEnd(32) + a.byKind.map((c) => `${c.name} ${signed(c.difference.mean, 4)}`).join("   "));
  console.log("\nTrades where the taker's price was outside the band after the fee (the error is the wider of over ladders and over days)");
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
    console.log(`  the price under the fair price: a tick ${s.priceFrom.ticks.toLocaleString("en-US")} times, recorded with the stream ${s.priceFrom.recorded.toLocaleString("en-US")} times, the minute bar ${s.priceFrom.minuteBar.toLocaleString("en-US")} times${s.priceFrom.medianAgeSec === null ? "" : `; ${s.priceFrom.medianAgeSec}s old at the middle window`}`);
    console.log("\n  Kalshi's own book near the money (needs no index price)");
    for (const b of s.book) console.log(`  ${b.name.padEnd(26)} ${String(b.contracts).padStart(4)} contracts  ${b.hours.toFixed(1)} hours of book, ${Math.round(b.nearShare * 100)}% near the money  spread ${b.spreadMedianCents ?? "none"}¢ middle, ${b.spreadMeanCents ?? "none"}¢ mean  size ${b.bidSizeMedian ?? "none"} bid, ${b.offerSizeMedian ?? "none"} offer  ${b.priceChangesAMinute ?? "none"} price changes a minute  a quote's life ${b.quoteLifeMedianSec ?? "none"}s`);
    console.log(`\n  ${stood(s)}`);
    console.log(`  still there and still outside the band after ${still(s.still)}`);
    console.log(take("All windows", s.taken.all));
    for (const o of s.byOpener) console.log(take(o.openedBy === "price" ? "Opened by the index" : "Opened by the quote", o.taken) + (o.stood ? `  stood ${o.stood.medianSec}s at the middle; still there after ${still(o.still)}` : ""));
    console.log(take("Bought", s.taken.buy));
    console.log(take("Sold", s.taken.sell));
    for (const c of s.taken.byKind) console.log(take(c.name, c));
    console.log("\n  Orders left resting at the edges of the band, on the same record (held to settlement, no fee; `taken` counts orders filled)");
    for (const x of s.resting) {
      console.log(restHead(x));
      console.log(take("  all", x.all));
      console.log(take("  bids", x.buy));
      console.log(take("  offers", x.sell));
      for (const c of x.byKind) console.log(take(`  ${c.name}`, c));
    }
    for (const rule of r.resting) console.log(`    - ${rule}`);
    console.log("\n  The same orders run as one book: limits, a lean, and one futures hedge with its cost (paper: not earnings)");
    for (const x of s.quoting) {
      for (const line of bookLines(x)) console.log(line);
      console.log(take("  bids", x.buy));
      console.log(take("  offers", x.sell));
    }
    for (const rule of r.quoting) console.log(`    - ${rule}`);
    if (r.streamDays.length) console.log(`\n  The recorded days: ${r.streamDays.map((d) => `${d.day} ${d.lines.toLocaleString("en-US")} lines, ${d.kept ? "kept from an earlier replay" : `replayed in ${Math.round(d.tookMs / 1000)}s`}`).join("; ")}`);
    const onTrades = r.streamOnTrades;
    if (onTrades) {
      console.log("\n  The trade trigger: the same record with the fair price moving only when the future trades");
      console.log(`  ${stood(onTrades)}`);
      console.log(`  still there and still outside the band after ${still(onTrades.still)}`);
      console.log(take("All windows", onTrades.taken.all));
      for (const o of onTrades.byOpener) console.log(take(o.openedBy === "price" ? "Opened by the index" : "Opened by the quote", o.taken) + (o.stood ? `  stood ${o.stood.medianSec}s at the middle; still there after ${still(o.still)}` : ""));
    }
  }
  console.log("\nWhat these figures are not");
  for (const n of r.notes) console.log(`  - ${n}`);
}

main().catch((err) => {
  console.error(`the replay could not be built: ${(err as Error).message}`);
  process.exit(1);
});
