#!/usr/bin/env tsx
/**
 * COMBOS ON KALSHI, command line: read one day of Kalshi's public market data, follow one combo
 * in so many to its settlement, replay the two standing rules on those tickets and write the
 * result to src/sportsVenues/kalshiCombosSeed/record.json, which the service reads and shows on
 * its internal Combos page. What is read and why a sample is the header of
 * src/sportsVenues/kalshiCombos.ts; the replay is src/sportsVenues/combosReplay.ts.
 *
 * It calls one host, api.elections.kalshi.com (or KALSHI_REST_BASE), with no key, GET only, and
 * writes the cache dir and the record. Everything read is kept in the cache, so a run that is
 * stopped carries on where it was, and a second run reads nothing.
 *
 * Run:  npx tsx services/api/scripts/sportsKalshiCombosBuild.ts
 *
 * Flags (each also as --flag=value):
 *   --from <iso>        the first moment a ticket is counted from (default 2026-11-15T05:00:00Z,
 *                       midnight Eastern on Sunday 15 November 2026)
 *   --buy-hours <n>     hours of purchases counted from there (default 24)
 *   --hours <n>         hours of trades read from there, so sales after the last purchase are
 *                       seen (default 29)
 *   --one-in <n>        one combo in this many is followed (default 10)
 *   --cache <path>      where what is read is kept (default /tmp/kalshi-combos-cache)
 *   --out <path>        the record (default: the one that ships with the code)
 *   --pull-only         read and keep, write no record
 *   --offline           read the cache only; anything missing is an error
 */

import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip, gzipSync, gunzipSync } from "node:zlib";
import { kalshiBase } from "../src/eventCollar/kalshiPublic";
import { replayCombos } from "../src/sportsVenues/combosReplay";
import {
  KALSHI_COMBO_SERIES,
  candleRowsOf,
  comboFillLine,
  comboFillOfLine,
  comboSampled,
  kalshiComboData,
  kalshiComboFillOf,
  kalshiComboOf,
  kalshiPickOf,
  type CandleRow,
  type KalshiCombo,
  type KalshiComboFill,
  type KalshiPick,
} from "../src/sportsVenues/kalshiCombos";
import { KALSHI_COMBO_RECORD_PATH, kalshiMostBought, kalshiPicksCameIn, type KalshiComboRecord, type KalshiComboTotals } from "../src/sportsVenues/kalshiCombosRecord";
import { kalshiFeeOf } from "../src/sportsVenues/kalshiRecord";
import { kalshiMicros } from "../src/sportsVenues/kalshiTape";

const FLAGS = ["from", "buy-hours", "hours", "one-in", "cache", "out", "pull-only", "offline"];
const SWITCHES = new Set(["pull-only", "offline"]);
const n = (x: number): string => x.toLocaleString("en-US");
const pct = (a: number, b: number): string => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "-");

function flags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`not a flag: ${a}`);
    const eq = a.indexOf("=");
    const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (!FLAGS.includes(name)) throw new Error(`unknown flag --${name}`);
    if (SWITCHES.has(name)) out.set(name, "1");
    else if (eq >= 0) out.set(name, a.slice(eq + 1));
    else out.set(name, argv[(i += 1)] ?? "");
  }
  return out;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Kalshi allows four reads a second (each takes 50 of a bucket of 600 that fills at 200 a second). One read starts no sooner than this after the one before. */
const GAP_MS = 255;
let slot = 0;
let reads = 0;
let refused = 0;
let offline = false;

async function getJson(url: string): Promise<unknown> {
  if (offline) throw new Error(`--offline and not in the cache: ${url}`);
  for (let attempt = 0, fast = 0; ; ) {
    let why: string;
    try {
      const now = Date.now();
      slot = Math.max(now, slot + GAP_MS);
      if (slot > now) await sleep(slot - now);
      reads += 1;
      const res = await fetch(url, { headers: { accept: "application/json", "user-agent": "atticus-research (combos record build)" }, signal: AbortSignal.timeout(45_000) });
      if (res.ok) return (await res.json()) as unknown;
      why = `HTTP ${res.status}`;
      if (res.status === 429 && fast < 500) {
        fast += 1;
        refused += 1;
        await sleep(Math.min(5000, Math.max(300, (Number(res.headers.get("x-ratelimit-reset")) || 0.5) * 1000)));
        continue;
      }
      if (res.status !== 429 && res.status < 500) throw Object.assign(new Error(`${why} for ${url}`), { final: true });
    } catch (err) {
      if ((err as { final?: boolean }).final) throw err;
      why = (err as Error).message;
    }
    if (attempt >= 9) throw new Error(`${why} for ${url}`);
    await sleep(Math.min(60_000, 1000 * 2 ** attempt));
    attempt += 1;
  }
}

function writeGz(path: string, lines: string[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.part`, gzipSync(lines.join("\n")));
  renameSync(`${path}.part`, path);
}
async function eachGzLine(path: string, each: (line: string) => void): Promise<void> {
  const rl = createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) if (line) each(line);
}
const readJson = <T>(path: string): T | null => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
};

const emptyTotals = (): KalshiComboTotals => ({ trades: 0, comboTrades: 0, purchases: 0, buyQty: 0, buyMicro: 0, sales: 0, sellQty: 0, sellMicro: 0 });

/**
 * One hour of the exchange's trades: the sampled combos' fills to a file, and the totals over
 * every combo beside it. A purchase is the fills of one microsecond on one combo.
 */
async function pullHour(cache: string, fromMs: number, hour: number, oneIn: number): Promise<KalshiComboTotals> {
  const file = join(cache, "trades", `${String(hour).padStart(3, "0")}.csv.gz`);
  const statFile = `${file}.json`;
  const have = readJson<KalshiComboTotals>(statFile);
  if (have && existsSync(file)) return have;
  const lo = Math.floor(fromMs / 1000) + hour * 3600;
  const hi = lo + 3600;
  const t = emptyTotals();
  const lines: string[] = [];
  const orders = new Set<string>();
  const seen = new Set<string>();
  let cursor = "";
  for (;;) {
    // the feed gives the trades from min_ts up to max_ts (read 21 November 2026: a second asked for from X to X + 1 comes whole, from X to X comes empty)
    const data = (await getJson(`${kalshiBase()}/markets/trades?limit=1000&min_ts=${lo}&max_ts=${hi}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)) as { trades?: Array<Record<string, unknown>>; cursor?: string };
    const rows = data.trades ?? [];
    for (const raw of rows) {
      const id = typeof raw.trade_id === "string" ? raw.trade_id : "";
      const at = kalshiMicros(typeof raw.created_time === "string" ? raw.created_time : "");
      // a trade on the very edge of the hour belongs to the hour it opens
      if (!id || seen.has(id) || at === null || at < lo * 1_000_000 || at >= hi * 1_000_000) continue;
      seen.add(id);
      t.trades += 1;
      const f = kalshiComboFillOf(raw);
      if (!f) continue;
      t.comboTrades += 1;
      const order = `${f.ticker}|${f.tUs}|${f.buy ? "y" : "n"}`;
      const fresh = !orders.has(order);
      orders.add(order);
      if (f.buy) {
        if (fresh) t.purchases += 1;
        t.buyQty += f.qty;
        t.buyMicro += f.qty * f.price;
      } else {
        if (fresh) t.sales += 1;
        t.sellQty += f.qty;
        t.sellMicro += f.qty * f.price;
      }
      if (comboSampled(f.ticker, oneIn)) lines.push(comboFillLine(f));
    }
    cursor = data.cursor ?? "";
    if (!cursor || !rows.length) break;
    if (reads % 500 === 0) console.log(`  ... ${n(reads)} reads, ${n(refused)} refused; hour ${hour + 1} at ${n(t.trades)} trades`);
  }
  writeGz(file, lines);
  writeFileSync(statFile, JSON.stringify(t));
  return t;
}

/** Markets by ticker, a hundred to a read, kept a chunk of fifty reads to a file. `kind` names the files. */
async function pullMarkets(cache: string, kind: string, tickers: string[], keep: (raw: unknown) => unknown | null): Promise<unknown[]> {
  const out: unknown[] = [];
  const CHUNK = 5_000;
  for (let c = 0; c * CHUNK < tickers.length; c += 1) {
    const file = join(cache, kind, `${String(c).padStart(4, "0")}.jsonl.gz`);
    const chunk = tickers.slice(c * CHUNK, (c + 1) * CHUNK);
    const mark = `${file}.json`;
    const have = readJson<{ first: string; last: string; n: number }>(mark);
    if (have && existsSync(file) && have.first === chunk[0] && have.last === chunk[chunk.length - 1] && have.n === chunk.length) {
      for (const line of gunzipSync(readFileSync(file)).toString("utf8").split("\n")) if (line) out.push(JSON.parse(line));
      continue;
    }
    const rows: unknown[] = [];
    for (let i = 0; i < chunk.length; i += 100) {
      const group = chunk.slice(i, i + 100);
      const data = (await getJson(`${kalshiBase()}/markets?limit=1000&tickers=${encodeURIComponent(group.join(","))}`)) as { markets?: unknown[] };
      for (const raw of data.markets ?? []) {
        const row = keep(raw);
        if (row) rows.push(row);
      }
    }
    writeGz(file, rows.map((r) => JSON.stringify(r)));
    writeFileSync(mark, JSON.stringify({ first: chunk[0], last: chunk[chunk.length - 1], n: chunk.length }));
    out.push(...rows);
    console.log(`  ${kind}: ${n(Math.min(tickers.length, (c + 1) * CHUNK))} of ${n(tickers.length)} read (${n(reads)} reads, ${n(refused)} refused)`);
  }
  return out;
}

/**
 * Each pick's book by the minute, from `fromS` to `toS`. The exchange gives at most 10,000 lines
 * to a read and refuses a read that would hold more, so the picks are asked for a few at a time
 * and a group that is refused is halved.
 */
async function pullCandles(cache: string, tickers: string[], fromS: number, toS: number): Promise<Map<string, CandleRow[]>> {
  const out = new Map<string, CandleRow[]>();
  const CHUNK = 400;
  for (let c = 0; c * CHUNK < tickers.length; c += 1) {
    const file = join(cache, "candles", `${String(c).padStart(4, "0")}.jsonl.gz`);
    const chunk = tickers.slice(c * CHUNK, (c + 1) * CHUNK);
    const mark = `${file}.json`;
    const have = readJson<{ first: string; last: string; n: number; fromS: number; toS: number }>(mark);
    if (have && existsSync(file) && have.first === chunk[0] && have.last === chunk[chunk.length - 1] && have.n === chunk.length && have.fromS === fromS && have.toS === toS) {
      for (const line of gunzipSync(readFileSync(file)).toString("utf8").split("\n")) {
        if (!line) continue;
        const row = JSON.parse(line) as { i: string; c: Array<[number, number, number]> };
        out.set(row.i, row.c.map(([t, bid, ask]) => ({ t, bid, ask })));
      }
      continue;
    }
    const got = new Map<string, CandleRow[]>();
    const ask = async (group: string[]): Promise<void> => {
      try {
        const data = (await getJson(`${kalshiBase()}/markets/candlesticks?market_tickers=${encodeURIComponent(group.join(","))}&start_ts=${fromS}&end_ts=${toS}&period_interval=1`)) as { markets?: Array<{ market_ticker?: unknown; candlesticks?: unknown }> };
        for (const m of data.markets ?? []) if (typeof m.market_ticker === "string") got.set(m.market_ticker, candleRowsOf(m.candlesticks));
      } catch (err) {
        if (!(err as { final?: boolean }).final) throw err;
        // too many lines for one read, or a market the exchange will not give lines for
        if (group.length === 1) return;
        const half = Math.ceil(group.length / 2);
        await ask(group.slice(0, half));
        await ask(group.slice(half));
      }
    };
    // three at a time: one read of eight picks' minutes takes over half a second, and one alone leaves reads unused
    const groups: string[][] = [];
    for (let i = 0; i < chunk.length; i += 8) groups.push(chunk.slice(i, i + 8));
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        for (let g = groups.shift(); g; g = groups.shift()) await ask(g);
      }),
    );
    writeGz(file, chunk.filter((t) => got.has(t)).map((t) => JSON.stringify({ i: t, c: (got.get(t) as CandleRow[]).map((r) => [r.t, r.bid, r.ask]) })));
    writeFileSync(mark, JSON.stringify({ first: chunk[0], last: chunk[chunk.length - 1], n: chunk.length, fromS, toS }));
    for (const [k, v] of got) out.set(k, v);
    console.log(`  candles: ${n(Math.min(tickers.length, (c + 1) * CHUNK))} of ${n(tickers.length)} picks read (${n(reads)} reads, ${n(refused)} refused)`);
  }
  return out;
}

/** The record's readings start this long before the first purchase counted, so a pick whose book had not moved for a while is already read. */
const LEAD_MS = 6 * 3_600_000;

async function main(): Promise<void> {
  const f = flags(process.argv.slice(2));
  const fromMs = Date.parse(f.get("from") || "2026-11-15T05:00:00Z");
  const buyHours = Number(f.get("buy-hours") ?? 24);
  const hours = Number(f.get("hours") ?? 29);
  const oneIn = Number(f.get("one-in") ?? 10);
  const cache = f.get("cache") || "/tmp/kalshi-combos-cache";
  const out = f.get("out") || KALSHI_COMBO_RECORD_PATH;
  offline = f.has("offline");
  if (!Number.isFinite(fromMs) || fromMs % 3_600_000 !== 0) throw new Error("--from is a whole hour, as an ISO time");
  if (!(buyHours >= 1 && hours >= buyHours && hours <= 24 * 14) || !Number.isInteger(buyHours) || !Number.isInteger(hours)) throw new Error("--buy-hours and --hours are whole hours, the second no less than the first");
  if (!(oneIn >= 1) || !Number.isInteger(oneIn)) throw new Error("--one-in is a whole number");
  const toMs = fromMs + hours * 3_600_000;
  const buyToMs = fromMs + buyHours * 3_600_000;
  mkdirSync(cache, { recursive: true });
  const meta = join(cache, "meta.json");
  const was = readJson<{ fromMs: number; oneIn: number }>(meta);
  if (was && (was.fromMs !== fromMs || was.oneIn !== oneIn)) throw new Error(`the cache at ${cache} is of another day or another sample: use another --cache`);
  writeFileSync(meta, JSON.stringify({ fromMs, oneIn }));

  // 1. every trade, an hour at a time
  const day = emptyTotals();
  const after = emptyTotals();
  // two hours at a time: a page of an hour is asked for only once the page before it is in, and one hour alone leaves reads unused
  const byHour: KalshiComboTotals[] = [];
  let nextHour = 0;
  const reader = async (): Promise<void> => {
    for (;;) {
      const h = nextHour;
      nextHour += 1;
      if (h >= hours) return;
      const t = await pullHour(cache, fromMs, h, oneIn);
      byHour[h] = t;
      console.log(`hour ${h + 1} of ${hours} (${new Date(fromMs + h * 3_600_000).toISOString()}): ${n(t.trades)} trades, ${n(t.comboTrades)} on combos, ${n(t.purchases)} purchases, ${n(t.sales)} sales (${n(reads)} reads, ${n(refused)} refused)`);
    }
  };
  await Promise.all([reader(), reader()]);
  for (let h = 0; h < hours; h += 1) {
    const into = h < buyHours ? day : after;
    for (const k of Object.keys(byHour[h]) as Array<keyof KalshiComboTotals>) into[k] += byHour[h][k];
  }

  // 2. the sampled combos' fills, and the combos themselves
  const fills: KalshiComboFill[] = [];
  for (let h = 0; h < hours; h += 1) {
    await eachGzLine(join(cache, "trades", `${String(h).padStart(3, "0")}.csv.gz`), (line) => {
      const x = comboFillOfLine(line);
      if (x) fills.push(x);
    });
  }
  const boughtInTime = new Set<string>();
  for (const x of fills) if (x.buy && x.tUs < buyToMs * 1000) boughtInTime.add(x.ticker);
  const tickers = [...boughtInTime].sort();
  console.log(`sampled: ${n(fills.length)} fills on ${n(tickers.length)} combos bought in the ${buyHours} hours (one combo in ${oneIn})`);
  const combos = (await pullMarkets(cache, "combos", tickers, (raw) => kalshiComboOf(raw))) as KalshiCombo[];

  // 3. the picks: their markets, and their books by the minute
  const pickSet = new Set<string>();
  for (const c of combos) for (const [market] of c.legs) pickSet.add(market);
  const pickTickers = [...pickSet].sort();
  console.log(`${n(combos.length)} combos read; ${n(pickTickers.length)} picks among them`);
  const picks = new Map<string, KalshiPick>();
  for (const p of (await pullMarkets(cache, "picks", pickTickers, (raw) => kalshiPickOf(raw))) as KalshiPick[]) picks.set(p.ticker, p);
  const candles = await pullCandles(cache, pickTickers, Math.floor((fromMs - LEAD_MS) / 1000), Math.floor(toMs / 1000));
  console.log(`${n(picks.size)} picks read, ${n(candles.size)} with a book on record (${n(reads)} reads in all, ${n(refused)} refused)`);
  if (f.has("pull-only")) return;

  // 4. the fee, and the replay
  const feeFile = join(cache, "series.json");
  let series = readJson<unknown>(feeFile);
  if (!series) {
    series = await getJson(`${kalshiBase()}/series/${KALSHI_COMBO_SERIES}`);
    writeFileSync(feeFile, JSON.stringify(series));
  }
  const fee = kalshiFeeOf(series);
  if (!fee) throw new Error(`${KALSHI_COMBO_SERIES} does not give its fee`);
  // a ticket bought after the hours counted is not one: its fills are dropped, its combo's sales kept
  const kept = fills.filter((x) => !x.buy || x.tUs < buyToMs * 1000);
  const data = kalshiComboData({ fromMs: fromMs - LEAD_MS, toMs, combos, fills: kept, picks, candles });
  const report = replayCombos(data, { fee, overAfterMs: 0, fillGapMs: 0 });
  const most = kalshiMostBought(data, report, (d) => replayCombos(d, { fee, overAfterMs: 0, fillGapMs: 0, builtAt: report.builtAt }));
  const cameIn = kalshiPicksCameIn(data, fromMs);
  const record: KalshiComboRecord = { ...report, venue: "kalshi", buyFromMs: fromMs, buyToMs, oneIn, day, after, most, cameIn };
  const t = report.tickets;
  console.log(`every combo, the ${buyHours} hours: ${n(day.purchases)} purchases, $${n(Math.round(day.buyMicro / 1e6))} paid; ${n(day.sales)} sales`);
  console.log(`sample: purchases ${n(t.all)}: sold again within a minute for more ${n(t.trips)}, a pick not named ${n(t.unnamed)}, not over by the end of the record ${n(t.open)}, no prices read at the purchase ${n(t.unread)}, not settled ${n(t.unsettled)}, counted ${n(t.counted)}`);
  const facts = (name: string, x: typeof report.all): string => `${name}: ${n(x.n)} tickets, paid $${n(Math.round(x.stake / 1e6))}; finished at $0 ${pct(x.zero, x.n)}; held to the end ${pct(x.hold, x.stake)} back`;
  console.log(facts("all", report.all));
  console.log(facts("picks sharing a game", report.same));
  console.log(facts("picks in different games", report.apartAll));
  const x = report.apart;
  console.log(`rules, on ${n(x.n)} tickets with picks in different games: stake back reached ${pct(x.back, x.n)}, limit closed ${pct(x.limit, x.n)}; end with nothing: held ${pct(x.zero, x.n)}, stake back ${pct(x.backNothing, x.n)}, limit ${pct(x.limitNothing, x.n)}, both ${pct(x.bothNothing, x.n)}; back per $1: held ${pct(x.hold, x.stake)}, both ${pct(x.bothEnd, x.stake)}; lost after being worth more than paid ${pct(x.zeroAhead, x.zero)}, double ${pct(x.zeroDouble, x.zero)}`);
  for (const g of ["apart", "same"] as const) {
    const c = report.check[g];
    const words = (v: typeof c.bought): string => `${v.mid / 1000} (${v.low / 1000} to ${v.high / 1000}, ${n(v.n)})`;
    console.log(`check, ${g}: bought over the offers' product ${words(c.bought)}; sold over the bids' product ${words(c.sold)}`);
  }
  const s = report.sales;
  console.log(`holders, of ${n(s.alone)} tickets alone on their combo: sold whole ${n(s.soldAll)} (${pct(s.soldAll, s.alone)}; ${n(s.soldUp)} for more than was paid; then $0 ${n(s.soldThenZero)}, then $1 ${n(s.soldThenFull)}), sold in part ${n(s.soldPart)}`);
  console.log(`the picks, once for each purchase that holds one, priced at the start of the day: expected to come in ${pct(cameIn.implied, cameIn.picks)}, came in ${pct(cameIn.won, cameIn.picks)} (${n(cameIn.picks)})`);
  if (most) {
    const w = most.without;
    console.log(`the most-bought combo of the sample (${most.picks.join(" + ")}): ${n(most.tickets)} tickets, $${n(Math.round(most.stake / 1e6))} paid, settled at ${most.value === null ? "nothing yet" : `$${most.value / 10_000}`}`);
    console.log(`  without it: all ${n(w.all.n)} tickets, finished at $0 ${pct(w.all.zero, w.all.n)}, held to the end ${pct(w.all.hold, w.all.stake)} back; different games ${n(w.apart.n)} tickets, $0 ${pct(w.apart.zero, w.apart.n)}, stake back reached ${pct(w.apart.back, w.apart.n)}, limit closed ${pct(w.apart.limit, w.apart.n)}, nothing with both ${pct(w.apart.bothNothing, w.apart.n)}, lost after being worth more than paid ${pct(w.apart.zeroAhead, w.apart.zero)}, back per $1 held ${pct(w.apart.hold, w.apart.stake)} both ${pct(w.apart.bothEnd, w.apart.stake)}`);
  }
  if (!t.counted) {
    console.error("no ticket is counted: nothing written");
    process.exit(2);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record)}\n`);
  console.log(`written ${out}`);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(2);
});
