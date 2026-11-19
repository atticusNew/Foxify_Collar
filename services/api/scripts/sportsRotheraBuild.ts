#!/usr/bin/env tsx
/**
 * ROTHERA RECORD, command line: read the daily files Rothera publishes (the exchange Robinhood
 * owns with Susquehanna), ask a public schedule for the games that are new, and write the
 * replay of the finished game-winner contracts to src/sportsVenues/rotheraSeed/record.json,
 * which the service reads (src/sportsVenues/rotheraRecord.ts). What the files are and how a
 * trade is read is the header of src/sportsVenues/rothera.ts.
 *
 * It calls two hosts, both without a key, GET only, and writes three places.
 *
 *   publicfiles.rotheramarkets.com. The list of files, then each day's trades (streamed, never
 *   held) and its market file. The game-winner rows of the leagues read are kept in the cache
 *   with the day's totals beside them, so a second run downloads only the days it has not seen.
 *
 *   site.api.espn.com, the public scoreboard: one league and one day at a time, for each
 *   settled game the games file does not have yet. The answers are kept in the cache too.
 *
 *   The cache dir, the games file (rotheraSeed/games.jsonl) and the record.
 *
 * Run:  npx tsx services/api/scripts/sportsRotheraBuild.ts
 *
 * The record is left as it is when nothing new was published, and when the new one would go
 * back on the one in place (an earlier last day, fewer days or fewer games), which is an error
 * unless --force.
 *
 * Flags (each also as --flag=value):
 *   --cache <path>      where the kept rows and the schedule's answers go (default /tmp/rothera-cache)
 *   --files <path>      a folder of day files already downloaded, named as the exchange names
 *                       them; a day in it is read from there and not downloaded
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
import {
  ROTHERA_ANY_GAME_ROW,
  ROTHERA_FILES_HOST,
  ROTHERA_GAME_ROW,
  ROTHERA_LEAGUES,
  RotheraAssembler,
  rotheraFactsOfGamesFile,
  rotheraGamesFileOf,
  rotheraMarketReader,
  rotheraPrintLine,
  rotheraPrintOf,
  rotheraPrintOfLine,
  rotheraSymbol,
  scheduleDaysOf,
  scheduleGamesOf,
  scheduleMatch,
  scheduleUrl,
  type RotheraGameFacts,
  type RotheraLeague,
  type ScheduleGame,
} from "../src/sportsVenues/rothera";
import { ROTHERA_GAMES_PATH, ROTHERA_RECORD_PATH, loadRotheraRecord, rotheraRecordOf, rotheraStepsBack, sameRotheraRecord, type RotheraRecord } from "../src/sportsVenues/rotheraRecord";
import { openTallyOf } from "../src/sportsVenues/tapeReplay";

const FLAGS = ["cache", "files", "from", "to", "out", "games", "offline", "force"];
const SWITCHES = new Set(["offline", "force"]);

interface DayStat {
  date: string;
  leagues: string[];
  /** every trade in the day's file, and the contracts in them */
  prints: number;
  contracts: number;
  /** of those, game-winner contracts of any league */
  gamePrints: number;
  gameContracts: number;
  /** kept: game-winner trades of the leagues read */
  kept: number;
}

/** A day's two files as the exchange lists them: paths under its host. */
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

const dashed = (d: string): string => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
const TRADES_NAME = /trades_eod_(\d{8})\.csv(\.gz)?$/;
const MARKET_NAME = /mkt_eod_(\d{8})\.csv$/;

/** The days with both files, from a list of file names or links. Where a day's trades are there both plain and packed, the packed file is the one read. */
function daysOf(names: Iterable<string>): Map<string, DayFiles> {
  const trades = new Map<string, string>();
  const market = new Map<string, string>();
  for (const name of names) {
    const t = TRADES_NAME.exec(name);
    if (t && (t[2] || !trades.has(dashed(t[1])))) trades.set(dashed(t[1]), name);
    const m = MARKET_NAME.exec(name);
    if (m) market.set(dashed(m[1]), name);
  }
  const out = new Map<string, DayFiles>();
  for (const [day, t] of trades) {
    const m = market.get(day);
    if (m) out.set(day, { trades: t, market: m });
  }
  return out;
}

/** The exchange's list of files: a page of links. */
async function listed(): Promise<Map<string, DayFiles>> {
  const res = await fetch(`${ROTHERA_FILES_HOST}/`);
  if (!res.ok) throw new Error(`the list of files: HTTP ${res.status}`);
  const page = await res.text();
  return daysOf([...page.matchAll(/href="([^"]+)"/g)].map((m) => m[1]));
}

/** A file's lines, from a folder or from the exchange, unpacked when it is packed. */
async function linesOf(source: string): Promise<AsyncIterable<string>> {
  let input: Readable;
  if (/^https?:/.test(source)) {
    const res = await fetch(source);
    if (!res.ok || !res.body) throw new Error(`${source.slice(source.lastIndexOf("/") + 1)}: HTTP ${res.status}`);
    input = Readable.fromWeb(res.body as ReadableStream<Uint8Array>);
  } else input = createReadStream(source);
  return createInterface({ input: source.endsWith(".gz") ? input.pipe(createGunzip()) : input, crlfDelay: Infinity });
}

const closed = (out: ReturnType<typeof createWriteStream>): Promise<void> => new Promise((done, fail) => out.end((err?: Error | null) => (err ? fail(err) : done())));

/** One day's two files: the game-winner rows of the leagues read to the cache, the day's totals beside them. */
async function pull(date: string, files: DayFiles, cache: string): Promise<void> {
  const stat: DayStat = { date, leagues: [...ROTHERA_LEAGUES], prints: 0, contracts: 0, gamePrints: 0, gameContracts: 0, kept: 0 };

  const marketPart = join(cache, `market-${date}.csv.part`);
  const market = createWriteStream(marketPart);
  let head = "";
  for await (const line of await linesOf(files.market)) {
    if (!head) {
      head = line;
      if (!rotheraMarketReader(head)) throw new Error(`${date}: not a market file`);
      market.write(`${line}\n`);
    } else if (ROTHERA_GAME_ROW.test(line)) market.write(`${line}\n`);
  }
  await closed(market);
  if (!head) throw new Error(`${date}: the market file is empty`);

  const tradesPart = join(cache, `trades-${date}.csv.part`);
  const trades = createWriteStream(tradesPart);
  head = "";
  for await (const line of await linesOf(files.trades)) {
    if (!head) {
      head = line.replace(/"/g, "");
      continue;
    }
    const p = rotheraPrintOf(line);
    if (!p) continue;
    stat.prints += 1;
    stat.contracts += p.qty / 100;
    if (!ROTHERA_ANY_GAME_ROW.test(p.symbol)) continue;
    stat.gamePrints += 1;
    stat.gameContracts += p.qty / 100;
    if (!rotheraSymbol(p.symbol)) continue;
    stat.kept += 1;
    trades.write(`${rotheraPrintLine(p)}\n`);
  }
  await closed(trades);
  if (!head.startsWith("timestamp,contract,price,quantity")) throw new Error(`${date}: not a trades file`);

  renameSync(marketPart, join(cache, `market-${date}.csv`));
  renameSync(tradesPart, join(cache, `trades-${date}.csv`));
  writeFileSync(join(cache, `trades-${date}.stat.json`), JSON.stringify(stat));
}

const statOf = (cache: string, date: string): DayStat | null => {
  try {
    const s = JSON.parse(readFileSync(join(cache, `trades-${date}.stat.json`), "utf8")) as DayStat;
    return s && s.date === date && ROTHERA_LEAGUES.every((l) => s.leagues?.includes(l)) ? s : null;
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
  gamesOn(league: RotheraLeague, day: string): readonly ScheduleGame[] {
    return this.days.get(`${league}|${day}`) ?? [];
  }
  /** `fresh` asks again though the day is in the cache: a game that was not final then may be now. */
  async load(league: RotheraLeague, day: string, fresh = false): Promise<void> {
    const key = `${league}|${day}`;
    if (this.days.has(key) && !fresh) return;
    const path = join(this.dir, `${league}-${day.replace(/-/g, "")}.json`);
    let body: unknown = null;
    if (existsSync(path) && (!fresh || this.offline)) body = JSON.parse(readFileSync(path, "utf8"));
    else if (!this.offline) {
      body = await retried(`the schedule of ${league} on ${day}`, async () => {
        const res = await fetch(scheduleUrl(league, day), { headers: { "user-agent": "Mozilla/5.0 (record build)" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as unknown;
      });
      this.asked += 1;
      writeFileSync(path, JSON.stringify(body));
    }
    this.days.set(key, scheduleGamesOf(body));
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

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const cache = f.get("cache") || "/tmp/rothera-cache";
  const out = f.get("out") || ROTHERA_RECORD_PATH;
  const gamesPath = f.get("games") || ROTHERA_GAMES_PATH;
  const offline = f.has("offline");
  mkdirSync(cache, { recursive: true });

  // the days: the exchange's own list, a folder's, or what the cache holds
  const folder = f.get("files");
  let sources = new Map<string, DayFiles>();
  if (folder) for (const [day, files] of daysOf(readdirSync(folder))) sources.set(day, { trades: join(folder, files.trades), market: join(folder, files.market) });
  if (offline) {
    for (const name of readdirSync(cache)) {
      const day = /^trades-(\d{4}-\d{2}-\d{2})\.stat\.json$/.exec(name)?.[1];
      if (day && !sources.has(day)) sources.set(day, { trades: "", market: "" });
    }
  } else {
    const there = await retried("the list of files", listed);
    for (const [day, files] of there) if (!sources.has(day)) sources.set(day, files);
  }
  const from = f.get("from") || "0000";
  const to = f.get("to") || "9999";
  sources = new Map([...sources].filter(([d]) => d >= from && d <= to));
  const dates = [...sources.keys()].sort();
  if (!dates.length) throw new Error("no day to read");

  const jobs = dates.filter((d) => !statOf(cache, d));
  const missing = jobs.filter((d) => !(sources.get(d) as DayFiles).trades);
  if (missing.length) throw new Error(`${missing.length} days are not in the cache`);
  await inParallel(jobs, 4, async (date) => {
    await retried(date, () => pull(date, sources.get(date) as DayFiles, cache));
    console.error(`read ${date}`);
  });

  const rothera = new RotheraAssembler();
  const exchange = { prints: 0, contracts: 0, gamePrints: 0, gameContracts: 0, winnerPrints: 0, winnerContracts: 0 };
  for (const date of dates) {
    let reader: ReturnType<typeof rotheraMarketReader> = null;
    for await (const line of createInterface({ input: createReadStream(join(cache, `market-${date}.csv`)), crlfDelay: Infinity })) {
      if (!reader) {
        reader = rotheraMarketReader(line);
        if (!reader) throw new Error(`${date}: the kept market file has no header`);
        continue;
      }
      const row = reader(line);
      if (row) rothera.market(row);
    }
    for await (const line of createInterface({ input: createReadStream(join(cache, `trades-${date}.csv`)), crlfDelay: Infinity })) {
      const p = rotheraPrintOfLine(line);
      if (p) rothera.print(p);
    }
    const stat = statOf(cache, date) as DayStat;
    exchange.prints += stat.prints;
    exchange.contracts += stat.contracts;
    exchange.gamePrints += stat.gamePrints;
    exchange.gameContracts += stat.gameContracts;
  }
  exchange.contracts = Math.round(exchange.contracts);
  exchange.gameContracts = Math.round(exchange.gameContracts);
  exchange.winnerPrints = rothera.prints;
  exchange.winnerContracts = Math.round(rothera.qty / 100);

  // the games: what the file has, and the schedule for the rest and for the ones it did not have as final
  const facts = existsSync(gamesPath) ? rotheraFactsOfGamesFile(readFileSync(gamesPath, "utf8")) : new Map<string, RotheraGameFacts>();
  const before = rotheraGamesFileOf(facts.values());
  const schedule = new Schedule(join(cache, "schedule"), offline);
  const ask = rothera.finished().filter((s) => !facts.get(s.event)?.final);
  await inParallel(ask, 4, (s) => schedule.load(s.league, s.day, Boolean(facts.get(s.event))));
  let found = 0;
  for (const s of ask) {
    let match: RotheraGameFacts | null = null;
    for (const day of scheduleDaysOf(s)) {
      await schedule.load(s.league, day);
      match = scheduleMatch(s, (d) => schedule.gamesOn(s.league, d));
      if (match) break;
    }
    if (!match) continue;
    if (!facts.has(s.event)) found += 1;
    facts.set(s.event, match);
  }
  const after = rotheraGamesFileOf(facts.values());
  if (after !== before) {
    mkdirSync(dirname(gamesPath), { recursive: true });
    writeFileSync(gamesPath, after);
  }
  if (ask.length) console.error(`${ask.length.toLocaleString("en-US")} settled games asked of the schedule (${schedule.asked.toLocaleString("en-US")} reads): ${found.toLocaleString("en-US")} new games found`);

  const read = rothera.games(facts);
  const record = rotheraRecordOf(read.games, {
    builtAt: new Date().toISOString(),
    firstDay: dates[0],
    lastDay: dates[dates.length - 1],
    days: dates.length,
    leagues: [...ROTHERA_LEAGUES],
    exchange,
    listed: read.listed,
    unfinished: read.unfinished,
    noStart: read.noStart,
    notBorneOut: read.notBorneOut,
  });

  const line = (r: RotheraRecord): string =>
    `through ${r.lastDay} (${r.days} days from ${r.firstDay}): ${r.report.all.games.toLocaleString("en-US")} finished games, ${openTallyOf(r.report.all).n.toLocaleString("en-US")} tickets followed`;
  const prev = loadRotheraRecord(out);
  if (prev && sameRotheraRecord(prev, record)) {
    console.log(`Nothing new. The record already runs ${line(prev)}.`);
    return 0;
  }
  const back = rotheraStepsBack(prev, record);
  if (back && !f.has("force")) throw new Error(`the record was left as it is: the new one goes back (${back}). --force writes it anyway`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record)}\n`);

  if (prev) console.log(`Before: ${line(prev)}.`);
  console.log(`${prev ? "Now" : "Record"}: ${line(record)}.`);
  console.log(
    `${record.listed.toLocaleString("en-US")} games listed: ${record.unfinished.toLocaleString("en-US")} not settled in the days read, ${record.noStart.toLocaleString("en-US")} with no one game on the schedule, ` +
      `${record.notBorneOut.toLocaleString("en-US")} the schedule does not bear out, ${record.noResult.toLocaleString("en-US")} settled without a result. ` +
      `${exchange.prints.toLocaleString("en-US")} trades on the exchange, ${exchange.gamePrints.toLocaleString("en-US")} of them on game winners, ${exchange.winnerPrints.toLocaleString("en-US")} in the leagues read.`,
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
