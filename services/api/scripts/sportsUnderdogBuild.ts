#!/usr/bin/env tsx
/**
 * UNDERDOG RECORD, command line: read the daily files UDX publishes (the exchange Underdog
 * runs), ask a public schedule for the games that are new, and write the replay of the finished
 * game-winner contracts to src/sportsVenues/underdogSeed/record.json, which the service reads
 * (src/sportsVenues/underdogRecord.ts). What the files are and how a trade is read is the
 * header of src/sportsVenues/underdog.ts.
 *
 * It calls two hosts, both without a key, GET only, and writes three places.
 *
 *   cftc-public-reports.underdogfantasy.com. The list of files (manifest.json), then each day's
 *   trades and its market file, both read as they arrive and never held whole. The game-winner
 *   rows of the leagues read are kept in the cache with the day's totals beside them, so a
 *   second run downloads only the days it has not seen.
 *
 *   site.api.espn.com, the public scoreboard: one league and one day at a time, for each game
 *   the games file does not have as final. The answers are kept in the cache too.
 *
 *   The cache dir, the games file (underdogSeed/games.jsonl) and the record.
 *
 * Run:  npx tsx services/api/scripts/sportsUnderdogBuild.ts
 *
 * The record is left as it is when nothing new was published, and when the new one would go
 * back on the one in place (an earlier last day, fewer days or fewer games), which is an error
 * unless --force.
 *
 * Flags (each also as --flag=value):
 *   --cache <path>      where the kept rows and the schedule's answers go (default /tmp/underdog-cache)
 *   --files <path>      a folder of day files already downloaded, named as the exchange names
 *                       them (trade_data_YYYY-MM-DD.json or .json.gz, and market_data_ the
 *                       same); a day in it is read from there and not downloaded
 *   --from YYYY-MM-DD   first day (default: the first with both files)
 *   --to YYYY-MM-DD     last day (default: the last with both files)
 *   --out <path>        the record (default: the one that ships with the code)
 *   --games <path>      the games file (default: the one that ships with the code)
 *   --offline           read the cache only; a day not in it is an error
 *   --force             write a record that goes back on the one in place
 *
 * Exit code 0 with a record written or already up to date, 2 when it could not be.
 */

import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { rotheraFactsOfGamesFile, rotheraGamesFileOf, scheduleGamesOf, type RotheraGameFacts, type ScheduleGame } from "../src/sportsVenues/rothera";
import { openTallyOf } from "../src/sportsVenues/tapeReplay";
import {
  UNDERDOG_ANY_WINNER,
  UNDERDOG_COMBO,
  UNDERDOG_LEAGUES,
  UNDERDOG_MANIFEST,
  UnderdogAssembler,
  flatObjectsOf,
  underdogMarketLine,
  underdogMarketOf,
  underdogMarketOfLine,
  underdogScheduleMatch,
  underdogScheduleUrls,
  underdogSymbol,
  underdogTradeOf,
  type UnderdogLeague,
  type UnderdogTrade,
} from "../src/sportsVenues/underdog";
import { UNDERDOG_GAMES_PATH, UNDERDOG_RECORD_PATH, loadUnderdogRecord, sameUnderdogRecord, underdogRecordOf, underdogStepsBack, type UnderdogRecord, type UnderdogVolume } from "../src/sportsVenues/underdogRecord";

const FLAGS = ["cache", "files", "from", "to", "out", "games", "offline", "force"];
const SWITCHES = new Set(["offline", "force"]);

/** Trades, contracts in hundredths, and what was paid at the trade's price in hundredths of a cent. */
interface Tally {
  prints: number;
  qty: number;
  paid: number;
}
const noTally = (): Tally => ({ prints: 0, qty: 0, paid: 0 });
const tallied = (into: Tally, x: UnderdogTrade): void => {
  into.prints += 1;
  into.qty += x.qty;
  into.paid += x.qty * x.cents;
};

interface DayStat {
  date: string;
  leagues: string[];
  /** every trade in the day's file; of those combos; a team to win a game in any league; and the ones kept */
  all: Tally;
  combos: Tally;
  games: Tally;
  kept: Tally;
  /** kept contracts that traded in the day, and of those the ones whose trades add to the market file's volume */
  rows: number;
  agree: number;
}

/** A day's two files: addresses, or paths in a folder. */
interface DayFiles {
  trades: string;
  market: string;
}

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

async function retried<T>(what: string, run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (err) {
      if (attempt >= 3) throw err;
      console.error(`${what}: ${(err as Error).message}; trying again`);
      await new Promise((r) => setTimeout(r, 4000 * 2 ** attempt));
    }
  }
}

const FILE_NAME = /(trade|market)_data_(\d{4}-\d{2}-\d{2})\.json(\.gz)?$/;

/** The days with both files, from a list of file names. Where a file is there both plain and packed, the packed one is read. */
function daysOf(names: Iterable<string>): Map<string, DayFiles> {
  const found = { trade: new Map<string, string>(), market: new Map<string, string>() };
  for (const name of names) {
    const m = FILE_NAME.exec(name);
    if (!m) continue;
    const kind = found[m[1] as "trade" | "market"];
    if (m[3] || !kind.has(m[2])) kind.set(m[2], name);
  }
  const out = new Map<string, DayFiles>();
  for (const [day, t] of found.trade) {
    const m = found.market.get(day);
    if (m) out.set(day, { trades: t, market: m });
  }
  return out;
}

/** The exchange's list of files. A day it lists with no rows is not a day to read. */
async function listed(): Promise<Map<string, DayFiles>> {
  const res = await fetch(UNDERDOG_MANIFEST);
  if (!res.ok) throw new Error(`the list of files: HTTP ${res.status}`);
  const reports = ((await res.json()) as { reports?: Record<string, unknown> }).reports ?? {};
  const of = (kind: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const e of Array.isArray(reports[kind]) ? (reports[kind] as Array<{ date?: unknown; url?: unknown; compressed_url?: unknown; row_count?: unknown }>) : []) {
      const url = typeof e?.compressed_url === "string" ? e.compressed_url : typeof e?.url === "string" ? e.url : "";
      if (typeof e?.date === "string" && url && e.row_count !== 0) out.set(e.date, url);
    }
    return out;
  };
  const trades = of("trade_data");
  const market = of("market_data");
  const out = new Map<string, DayFiles>();
  for (const [day, t] of trades) {
    const m = market.get(day);
    if (m) out.set(day, { trades: t, market: m });
  }
  return out;
}

/** A file's bytes, from a folder or from the exchange, unpacked when it is packed. */
async function bytesOf(source: string): Promise<Readable> {
  let input: Readable;
  if (/^https?:/.test(source)) {
    const res = await fetch(source);
    if (!res.ok || !res.body) throw new Error(`${source.slice(source.lastIndexOf("/") + 1)}: HTTP ${res.status}`);
    input = Readable.fromWeb(res.body as ReadableStream<Uint8Array>);
  } else input = createReadStream(source);
  return source.endsWith(".gz") ? input.pipe(createGunzip()) : input;
}

const closed = (out: ReturnType<typeof createWriteStream>): Promise<void> => new Promise((done, fail) => out.end((err?: Error | null) => (err ? fail(err) : done())));
const tradeLine = (x: UnderdogTrade): string => `${x.t},${x.symbol},${x.cents},${x.qty},${x.date}`;
function tradeOfLine(line: string): UnderdogTrade | null {
  const f = line.split(",");
  const t = Number(f[0]);
  const cents = Number(f[2]);
  const qty = Number(f[3]);
  return f.length === 5 && t > 0 && qty > 0 && cents >= 0 && cents <= 100 ? { t, symbol: f[1], cents, qty, date: f[4] } : null;
}

/** One day's two files: the game-winner rows of the leagues read to the cache, the day's totals beside them. False for a day with a file that has no rows. */
async function pull(date: string, files: DayFiles, cache: string): Promise<boolean> {
  const stat: DayStat = { date, leagues: [...UNDERDOG_LEAGUES], all: noTally(), combos: noTally(), games: noTally(), kept: noTally(), rows: 0, agree: 0 };

  const marketPart = join(cache, `market-${date}.csv.part`);
  const market = createWriteStream(marketPart);
  const volume = new Map<string, number>();
  let marketRows = 0;
  for await (const raw of flatObjectsOf(await bytesOf(files.market))) {
    const row = underdogMarketOf(raw);
    if (!row) continue;
    marketRows += 1;
    if (!underdogSymbol(row.symbol)) continue;
    volume.set(row.symbol, row.volume);
    market.write(`${underdogMarketLine(row)}\n`);
  }
  await closed(market);
  if (!marketRows) return false;

  const tradesPart = join(cache, `trades-${date}.csv.part`);
  const trades = createWriteStream(tradesPart);
  const traded = new Map<string, number>();
  for await (const raw of flatObjectsOf(await bytesOf(files.trades))) {
    const x = underdogTradeOf(raw);
    if (!x) continue;
    tallied(stat.all, x);
    if (UNDERDOG_COMBO.test(x.symbol)) {
      tallied(stat.combos, x);
      continue;
    }
    if (!UNDERDOG_ANY_WINNER.test(x.symbol)) continue;
    tallied(stat.games, x);
    if (!underdogSymbol(x.symbol)) continue;
    tallied(stat.kept, x);
    traded.set(x.symbol, (traded.get(x.symbol) ?? 0) + x.qty);
    trades.write(`${tradeLine(x)}\n`);
  }
  await closed(trades);
  if (!stat.all.prints) return false;
  for (const [symbol, qty] of traded) {
    stat.rows += 1;
    if (volume.get(symbol) === qty) stat.agree += 1;
  }

  renameSync(marketPart, join(cache, `market-${date}.csv`));
  renameSync(tradesPart, join(cache, `trades-${date}.csv`));
  writeFileSync(join(cache, `day-${date}.stat.json`), JSON.stringify(stat));
  return true;
}

const statOf = (cache: string, date: string): DayStat | null => {
  try {
    const s = JSON.parse(readFileSync(join(cache, `day-${date}.stat.json`), "utf8")) as DayStat;
    return s && s.date === date && UNDERDOG_LEAGUES.every((l) => s.leagues?.includes(l)) ? s : null;
  } catch {
    return null;
  }
};

/** The schedule, a league and a day at a time: from the cache, or asked and kept there. */
class Schedule {
  private readonly days = new Map<string, ScheduleGame[]>();
  asked = 0;
  constructor(
    private readonly dir: string,
    private readonly offline: boolean,
  ) {
    mkdirSync(dir, { recursive: true });
  }
  gamesOn(league: UnderdogLeague, day: string): readonly ScheduleGame[] {
    return this.days.get(`${league}|${day}`) ?? [];
  }
  /** `fresh` asks again though the day is in the cache: a game that was not final then may be now. */
  async load(league: UnderdogLeague, day: string, fresh = false): Promise<void> {
    const key = `${league}|${day}`;
    if (this.days.has(key) && !fresh) return;
    const games: ScheduleGame[] = [];
    for (const { name, url } of underdogScheduleUrls(league, day)) {
      const path = join(this.dir, `${name}-${day.replace(/-/g, "")}.json`);
      let body: unknown = null;
      if (existsSync(path) && (!fresh || this.offline)) body = JSON.parse(readFileSync(path, "utf8"));
      else if (!this.offline) {
        body = await retried(`the schedule of ${league} on ${day}`, async () => {
          const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (record build)" } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return (await res.json()) as unknown;
        });
        this.asked += 1;
        writeFileSync(path, JSON.stringify(body));
      }
      games.push(...scheduleGamesOf(body));
    }
    this.days.set(key, games);
  }
}

async function inParallel<T>(jobs: readonly T[], width: number, run: (job: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < jobs.length) {
        const job = jobs[next];
        next += 1;
        await run(job);
      }
    }),
  );
}

const volumeOf = (t: Tally): UnderdogVolume => ({ prints: t.prints, contracts: Math.round(t.qty / 100), usd: Math.round(t.paid / 10_000) });

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const cache = f.get("cache") || "/tmp/underdog-cache";
  const out = f.get("out") || UNDERDOG_RECORD_PATH;
  const gamesPath = f.get("games") || UNDERDOG_GAMES_PATH;
  const offline = f.has("offline");
  mkdirSync(cache, { recursive: true });

  // the days: a folder's, the exchange's own list, or what the cache holds
  const folder = f.get("files");
  let sources = new Map<string, DayFiles>();
  if (folder) for (const [day, files] of daysOf(readdirSync(folder))) sources.set(day, { trades: join(folder, files.trades), market: join(folder, files.market) });
  if (offline) {
    for (const name of readdirSync(cache)) {
      const day = /^day-(\d{4}-\d{2}-\d{2})\.stat\.json$/.exec(name)?.[1];
      if (day && !sources.has(day)) sources.set(day, { trades: "", market: "" });
    }
  } else {
    const there = await retried("the list of files", listed);
    for (const [day, files] of there) if (!sources.has(day)) sources.set(day, files);
  }
  const from = f.get("from") || "0000";
  const to = f.get("to") || "9999";
  sources = new Map([...sources].filter(([d]) => d >= from && d <= to));
  const listedDays = [...sources.keys()].sort();
  if (!listedDays.length) throw new Error("no day to read");

  const jobs = listedDays.filter((d) => !statOf(cache, d));
  const missing = jobs.filter((d) => !(sources.get(d) as DayFiles).trades);
  if (missing.length) throw new Error(`${missing.length} days are not in the cache`);
  const empty = new Set<string>();
  await inParallel(jobs, 3, async (date) => {
    // a day the exchange lists with nothing in it (a folder holds them too) is no day of trading
    if (await retried(date, () => pull(date, sources.get(date) as DayFiles, cache))) console.error(`read ${date}`);
    else empty.add(date);
  });
  const dates = listedDays.filter((d) => !empty.has(d));
  if (!dates.length) throw new Error("no day with trades to read");

  const udx = new UnderdogAssembler();
  const sum = { all: noTally(), combos: noTally(), games: noTally(), kept: noTally() };
  const whole = { rows: 0, agree: 0 };
  for (const date of dates) {
    for await (const line of createInterface({ input: createReadStream(join(cache, `market-${date}.csv`)), crlfDelay: Infinity })) {
      const row = underdogMarketOfLine(line);
      if (row) udx.market(row);
    }
    for await (const line of createInterface({ input: createReadStream(join(cache, `trades-${date}.csv`)), crlfDelay: Infinity })) {
      const x = tradeOfLine(line);
      if (x) udx.trade(x);
    }
    const stat = statOf(cache, date) as DayStat;
    for (const k of ["all", "combos", "games", "kept"] as const) {
      sum[k].prints += stat[k].prints;
      sum[k].qty += stat[k].qty;
      sum[k].paid += stat[k].paid;
    }
    whole.rows += stat.rows;
    whole.agree += stat.agree;
  }
  if (udx.prints !== sum.kept.prints) throw new Error(`the cache holds ${udx.prints} trades of the leagues read and the days' totals say ${sum.kept.prints}`);
  const lastDay = dates[dates.length - 1];

  // the games: what the file has, and the schedule for the rest and for the ones it did not have as final
  const facts = existsSync(gamesPath) ? rotheraFactsOfGamesFile(readFileSync(gamesPath, "utf8")) : new Map<string, RotheraGameFacts>();
  const before = rotheraGamesFileOf(facts.values());
  const schedule = new Schedule(join(cache, "schedule"), offline);
  const ask = udx.played(lastDay).filter((s) => !facts.get(s.event)?.final);
  await inParallel(ask, 4, (s) => schedule.load(s.league, s.day, Boolean(facts.get(s.event))));
  let found = 0;
  for (const s of ask) {
    const match = underdogScheduleMatch(s, schedule.gamesOn(s.league, s.day));
    if (!match) continue;
    if (!facts.has(s.event)) found += 1;
    facts.set(s.event, match);
  }
  const after = rotheraGamesFileOf(facts.values());
  if (after !== before) {
    mkdirSync(dirname(gamesPath), { recursive: true });
    writeFileSync(gamesPath, after);
  }
  if (ask.length) console.error(`${ask.length.toLocaleString("en-US")} games asked of the schedule (${schedule.asked.toLocaleString("en-US")} reads): ${found.toLocaleString("en-US")} new games found`);

  const read = udx.games(facts, lastDay);
  const record = underdogRecordOf(read.games, {
    builtAt: new Date().toISOString(),
    firstDay: dates[0],
    lastDay,
    days: dates.length,
    leagues: UNDERDOG_LEAGUES.map((l) => l.toLowerCase()),
    exchange: { all: volumeOf(sum.all), combos: volumeOf(sum.combos), games: volumeOf(sum.games), winners: volumeOf(sum.kept) },
    whole,
    edge: udx.edge,
    listed: read.listed,
    untraded: read.untraded,
    unfinished: read.unfinished,
    unsettled: read.unsettled,
    noStart: read.noStart,
    twice: read.twice,
  });

  const line = (r: UnderdogRecord): string =>
    `through ${r.lastDay} (${r.days} days from ${r.firstDay}): ${r.report.all.games.toLocaleString("en-US")} finished games, ${openTallyOf(r.report.all).n.toLocaleString("en-US")} tickets followed`;
  const prev = loadUnderdogRecord(out);
  if (prev && sameUnderdogRecord(prev, record)) {
    console.log(`Nothing new. The record already runs ${line(prev)}.`);
    return 0;
  }
  const back = underdogStepsBack(prev, record);
  if (back && !f.has("force")) throw new Error(`the record was left as it is: the new one goes back (${back}). --force writes it anyway`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record)}\n`);

  if (prev) console.log(`Before: ${line(prev)}.`);
  console.log(`${prev ? "Now" : "Record"}: ${line(record)}.`);
  const n = (x: number): string => x.toLocaleString("en-US");
  console.log(
    `${n(record.listed)} games listed: ${n(record.untraded)} with no trade, ${n(record.unfinished)} not played or not final on the schedule, ${n(record.unsettled)} not yet paid out, ` +
      `${n(record.noStart)} with no one game on the schedule, ${n(record.twice)} listed twice for one game, ${n(record.noResult)} final with no winner. ` +
      `${n(record.exchange.all.prints)} trades on the exchange, ${n(record.exchange.combos.prints)} of them combos, ${n(record.exchange.games.prints)} on a team to win a game, ${n(record.exchange.winners.prints)} in the leagues read. ` +
      `The two files agree on ${n(record.whole.agree)} of ${n(record.whole.rows)} contract-days.`,
  );
  console.log(`Written: ${out}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(String((err as Error)?.message ?? err));
    process.exit(2);
  },
);
