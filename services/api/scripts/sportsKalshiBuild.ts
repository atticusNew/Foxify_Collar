#!/usr/bin/env tsx
/**
 * KALSHI RECORD, command line: read Kalshi's public market data for the game-winner markets it
 * has settled, ask a public schedule for the games that are new, and write the replay to
 * src/sportsVenues/kalshiSeed/record.json, which the service reads
 * (src/sportsVenues/kalshiRecord.ts). What is read and how a trade is read is the header of
 * src/sportsVenues/kalshiTape.ts.
 *
 * It calls two hosts, both without a key, GET only, and writes three places.
 *
 *   Kalshi's market data (api.elections.kalshi.com, or KALSHI_REST_BASE). The settled markets
 *   of each series and the series itself for its fee; then every trade of each market, from
 *   /markets/trades and, where those do not add to the contracts Kalshi gives for the market,
 *   from /historical/trades too. A market's trades are kept in the cache, so a second run reads
 *   only the markets it has not seen.
 *
 *   site.api.espn.com, the public scoreboard: one league and one day at a time, for each game
 *   the games file does not have as final. The answers are kept in the cache too.
 *
 *   The cache dir, the games file (kalshiSeed/games.jsonl) and the record.
 *
 * Run:  npx tsx services/api/scripts/sportsKalshiBuild.ts
 *
 * Kalshi's list of settled markets reaches back about two months. A game in the games file
 * stays in the record after it leaves that list: its trades are in the cache, or are read
 * again from the older trades.
 *
 * The record is left as it is when nothing new was settled, and when the new one would go back
 * on the one in place (an earlier last day, a later first day or fewer games), which is an
 * error unless --force.
 *
 * THE OLDER GAMES (--older). The markets Kalshi settled before its list of settled markets
 * begins are on its older list, /historical/markets. With --older that list is read in place
 * of the recent one, for the play history (src/sportsVenues/playHistory.ts), which holds
 * seasons the record does not. The games on it that the games file does not have, with a day
 * from --from to --to, are asked of the schedule the same way and written to the older games
 * file (src/sportsVenues/playHistorySeed/olderGames.jsonl). No trade is read and no record is
 * written: a season's trades are hours of reads, and the play history reads bars, not trades.
 * The games file and the record are not touched.
 *
 *   npx tsx services/api/scripts/sportsKalshiBuild.ts --older --leagues NFL --from 2025-09-01 --to 2026-02-28
 *
 * Flags (each also as --flag=value):
 *   --cache <path>      where the trades and the schedule's answers go (default /tmp/kalshi-cache)
 *   --leagues <list>    the leagues read, with commas (default NFL,NBA,NHL,MLB)
 *   --width <n>         markets read at a time (default 4)
 *   --per-second <n>    reads of trades started a second, over all markets (default 4, which
 *                       is what Kalshi allows)
 *   --out <path>        the record (default: the one that ships with the code)
 *   --games <path>      the games file (default: the one that ships with the code)
 *   --offline           read the cache and the games file only; a market not in the cache is an error
 *   --force             write a record that goes back on the one in place
 *   --older             read Kalshi's older list and write the older games file; no trades, no record
 *   --from <day>        with --older: the first day taken, YYYY-MM-DD as the ticker has it (default: no limit)
 *   --to <day>          with --older: the last day taken (default: no limit)
 *   --older-games <path>  with --older: the older games file (default: the one that ships with the code)
 *
 * Exit code 0 with a record written or already up to date, 2 when it could not be.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { FeeTerms } from "../src/sportsVenues/analytics";
import { kalshiBase } from "../src/eventCollar/kalshiPublic";
import {
  KALSHI_LEAGUES,
  KALSHI_SERIES,
  fillLine,
  fillOfLine,
  kalshiEventsOf,
  kalshiFactsOfGamesFile,
  kalshiFillOf,
  kalshiGamesFileOf,
  kalshiMarketOf,
  kalshiOrdersOf,
  kalshiScheduleDays,
  kalshiScheduleMatch,
  kalshiStanding,
  kalshiSymbol,
  type KalshiFill,
  type KalshiGame,
  type KalshiGameFacts,
  type KalshiLeague,
  type KalshiMarket,
  type KalshiSymbol,
} from "../src/sportsVenues/kalshiTape";
import { KALSHI_FEES, KALSHI_GAMES_PATH, KALSHI_RECORD_PATH, kalshiFeeOf, kalshiRecordOf, kalshiStepsBack, loadKalshiRecord, sameKalshiRecord, type KalshiRecord } from "../src/sportsVenues/kalshiRecord";
import { PLAY_HISTORY_OLDER_GAMES_PATH, historyStanding, olderEventsOf } from "../src/sportsVenues/playHistoryGames";
import { scheduleGamesOf, scheduleUrl, type ScheduleGame } from "../src/sportsVenues/rothera";
import { openTallyOf } from "../src/sportsVenues/tapeReplay";

const FLAGS = ["cache", "leagues", "width", "per-second", "out", "games", "offline", "force", "older", "from", "to", "older-games"];
const SWITCHES = new Set(["offline", "force", "older"]);
const n = (x: number): string => x.toLocaleString("en-US");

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

/**
 * Kalshi allows a client four reads of trades a second: each takes 50 of a bucket of 600 that
 * fills at 200 a second, and a read with the bucket empty is refused. Reads of it are spaced
 * out so that few are: one starts no sooner than `gapMs` after the one before.
 */
let gapMs = 250;
let slot = 0;
let refused = 0;
async function turn(): Promise<void> {
  const now = Date.now();
  slot = Math.max(now, slot + gapMs);
  if (slot > now) await sleep(slot - now);
}

/**
 * A GET that answers JSON. A server's own error and a network error are tried again, each time
 * after longer. A refusal for asking too fast is tried again after the wait the answer names,
 * and does not count against the tries. `paced` takes a turn first.
 */
async function getJson(url: string, opts: { agent?: string; paced?: boolean } = {}): Promise<unknown> {
  for (let attempt = 0, fast = 0; ; ) {
    let why: string;
    try {
      if (opts.paced) await turn();
      const res = await fetch(url, { headers: { accept: "application/json", "user-agent": opts.agent ?? "atticus-research (record build)" }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return (await res.json()) as unknown;
      why = `HTTP ${res.status}`;
      if (res.status === 429 && fast < 200) {
        fast += 1;
        refused += 1;
        await sleep(Math.min(5000, Math.max(250, (Number(res.headers.get("x-ratelimit-reset")) || 0.5) * 1000)));
        continue;
      }
      if (res.status !== 429 && res.status < 500) throw Object.assign(new Error(`${why} for ${url}`), { final: true });
    } catch (err) {
      if ((err as { final?: boolean }).final) throw err;
      why = (err as Error).message;
    }
    if (attempt >= 7) throw new Error(`${why} for ${url}`);
    await sleep(Math.min(60_000, 1000 * 2 ** attempt));
    attempt += 1;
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

/** The two lists of a series' settled markets: the recent ones, and the ones Kalshi has moved to its older list. */
const settledList = (series: string): string => `/markets?series_ticker=${series}&status=settled`;
const olderList = (series: string): string => `/historical/markets?series_ticker=${series}`;

/** Every market of one of those lists that is a game-winner market. */
async function settledOf(list: string): Promise<KalshiMarket[]> {
  const out: KalshiMarket[] = [];
  let cursor = "";
  for (let page = 0; page < 200; page += 1) {
    const data = (await getJson(`${kalshiBase()}${list}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)) as { markets?: unknown[]; cursor?: string };
    for (const raw of data.markets ?? []) {
      const m = kalshiMarketOf(raw);
      if (m) out.push(m);
    }
    cursor = data.cursor ?? "";
    if (!cursor || !(data.markets ?? []).length) break;
  }
  return out;
}

/** What the cache keeps beside a market's trades. */
interface MarketStat {
  ticker: string;
  /** the fills kept and the contracts in them, hundredths */
  fills: number;
  qty: number;
  /** block trades, counted and not kept */
  blocks: number;
  blockQty: number;
  /** rows of the feed that did not read */
  unread: number;
}

const tradesPath = (cache: string, ticker: string): string => join(cache, "trades", `${ticker}.csv.gz`);
const statPath = (cache: string, ticker: string): string => join(cache, "trades", `${ticker}.json`);

function statOf(cache: string, ticker: string): MarketStat | null {
  try {
    const s = JSON.parse(readFileSync(statPath(cache, ticker), "utf8")) as MarketStat;
    return s && s.ticker === ticker && existsSync(tradesPath(cache, ticker)) ? s : null;
  } catch {
    return null;
  }
}
/** A market's trades are whole when they add to the contracts Kalshi gives for it. */
const whole = (s: MarketStat | null, m: KalshiMarket): boolean => Boolean(s) && (s as MarketStat).qty + (s as MarketStat).blockQty === m.qty;

/** Every fill one of the two trade lists has for a market, by id. */
async function fillsFrom(path: string, ticker: string, into: Map<string, KalshiFill>): Promise<number> {
  let cursor = "";
  let unread = 0;
  for (;;) {
    const data = (await getJson(`${kalshiBase()}${path}?ticker=${encodeURIComponent(ticker)}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { paced: true })) as { trades?: unknown[]; cursor?: string };
    for (const raw of data.trades ?? []) {
      const f = kalshiFillOf(raw);
      if (f) into.set(f.id, f);
      else unread += 1;
    }
    cursor = data.cursor ?? "";
    if (!cursor || !(data.trades ?? []).length) return unread;
  }
}

/** One market's trades to the cache: the recent list, and the older one too when the recent one does not add to the market's contracts. */
async function pull(m: KalshiMarket, cache: string): Promise<MarketStat> {
  const fills = new Map<string, KalshiFill>();
  let unread = await fillsFrom("/markets/trades", m.ticker, fills);
  const sum = (): number => [...fills.values()].reduce((a, f) => a + f.qty, 0);
  if (sum() !== m.qty) unread += await fillsFrom("/historical/trades", m.ticker, fills);
  const rows = [...fills.values()].sort((a, b) => a.tUs - b.tUs || (a.id < b.id ? -1 : 1));
  const stat: MarketStat = { ticker: m.ticker, fills: 0, qty: 0, blocks: 0, blockQty: 0, unread };
  const lines: string[] = [];
  for (const f of rows) {
    if (f.block) {
      stat.blocks += 1;
      stat.blockQty += f.qty;
      continue;
    }
    stat.fills += 1;
    stat.qty += f.qty;
    lines.push(fillLine(f));
  }
  const part = `${tradesPath(cache, m.ticker)}.part`;
  writeFileSync(part, gzipSync(lines.join("\n")));
  renameSync(part, tradesPath(cache, m.ticker));
  writeFileSync(statPath(cache, m.ticker), JSON.stringify(stat));
  return stat;
}

function ordersOf(cache: string, ticker: string): ReturnType<typeof kalshiOrdersOf> {
  const fills = [];
  for (const line of gunzipSync(readFileSync(tradesPath(cache, ticker))).toString("utf8").split("\n")) {
    const f = fillOfLine(line);
    if (f) fills.push(f);
  }
  return kalshiOrdersOf(fills);
}

/** The schedule, a league and a day at a time: from the cache, or asked and kept there. */
class Schedule {
  private readonly days = new Map<string, ScheduleGame[]>();
  private readonly askedNow = new Set<string>();
  private readonly pending = new Map<string, Promise<void>>();
  asked = 0;
  constructor(
    private readonly dir: string,
    private readonly offline: boolean,
  ) {
    mkdirSync(dir, { recursive: true });
  }
  gamesOn(league: KalshiLeague, day: string): readonly ScheduleGame[] {
    return this.days.get(`${league}|${day}`) ?? [];
  }
  /** `fresh` asks again though the day is in the cache: a game that was not final then may be now. A day is asked once a run. */
  load(league: KalshiLeague, day: string, fresh = false): Promise<void> {
    const key = `${league}|${day}`;
    if (this.days.has(key) && (!fresh || this.offline || this.askedNow.has(key))) return Promise.resolve();
    const running = this.pending.get(key);
    if (running) return running;
    const run = this.read(league, day, key, fresh).finally(() => this.pending.delete(key));
    this.pending.set(key, run);
    return run;
  }
  private async read(league: KalshiLeague, day: string, key: string, fresh: boolean): Promise<void> {
    const path = join(this.dir, `${league}-${day.replace(/-/g, "")}.json`);
    let body: unknown = null;
    if (existsSync(path) && (!fresh || this.offline)) body = JSON.parse(readFileSync(path, "utf8"));
    else if (!this.offline) {
      body = await getJson(scheduleUrl(league, day), { agent: "Mozilla/5.0 (record build)" });
      this.asked += 1;
      this.askedNow.add(key);
      writeFileSync(path, JSON.stringify(body));
    }
    this.days.set(key, scheduleGamesOf(body));
  }
}

/**
 * The schedule asked about each of these games: from the cache first, and again from the
 * schedule itself when what the cache has is no game or one not final. How many it gave a game
 * for that had none.
 */
async function askSchedule(ask: readonly KalshiGameFacts[], schedule: Schedule, offline: boolean): Promise<number> {
  let found = 0;
  await inParallel(ask, 4, async (g) => {
    const s = kalshiSymbol(g.markets[0].ticker) as KalshiSymbol;
    for (const fresh of [false, true]) {
      for (const day of kalshiScheduleDays(s)) await schedule.load(s.league, day, fresh);
      const match = kalshiScheduleMatch(g.markets, (d) => schedule.gamesOn(s.league, d));
      if (match && !g.game) found += 1;
      if (match) g.game = match;
      if (match?.final || offline) break;
    }
  });
  return found;
}

/** --older: the games of Kalshi's older list the games file does not have, with their starts and results from the schedule, to the older games file. */
async function olderGames(f: Map<string, string>, leagues: readonly KalshiLeague[], cache: string, gamesPath: string, offline: boolean): Promise<number> {
  const path = f.get("older-games") || PLAY_HISTORY_OLDER_GAMES_PATH;
  const from = f.get("from") ?? "";
  const to = f.get("to") ?? "";
  for (const day of [from, to]) if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`not a day: ${day}`);
  const inGamesFile = existsSync(gamesPath) ? kalshiFactsOfGamesFile(readFileSync(gamesPath, "utf8")) : new Map<string, KalshiGameFacts>();
  const facts = existsSync(path) ? kalshiFactsOfGamesFile(readFileSync(path, "utf8")) : new Map<string, KalshiGameFacts>();
  const before = kalshiGamesFileOf(facts.values());
  // a game the games file has come to hold is the record's, and leaves this file
  for (const event of [...facts.keys()]) if (inGamesFile.has(event)) facts.delete(event);
  if (!offline) {
    for (const league of leagues) {
      const series = KALSHI_SERIES[league];
      const listed = kalshiEventsOf(await settledOf(olderList(series)));
      const older = olderEventsOf(listed, (event) => inGamesFile.has(event), from, to);
      for (const [event, markets] of older.events) facts.set(event, { event, league, markets, game: facts.get(event)?.game ?? null });
      console.error(`${series}: ${n(listed.size)} games on the older list, ${n(older.inGamesFile)} of them in the games file, ${n(older.outside)} of the rest outside the days asked for, ${n(older.events.size)} taken`);
    }
  }
  const games = [...facts.values()].filter((g) => leagues.includes(g.league));
  if (!games.length) throw new Error("no older game to read");

  const schedule = new Schedule(join(cache, "schedule"), offline);
  const ask = games.filter((g) => !g.game?.final);
  const found = await askSchedule(ask, schedule, offline);
  if (ask.length) console.error(`${n(ask.length)} games asked of the schedule (${n(schedule.asked)} reads): ${n(found)} new games found`);
  const after = kalshiGamesFileOf(facts.values());
  if (after !== before) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, after);
  }

  const tally = { asked: 0, noStart: 0, notBorneOut: 0 };
  for (const g of games) {
    const standing = historyStanding(g);
    tally[standing] += 1;
    if (standing !== "asked") console.error(`${g.event}: ${standing === "noStart" ? "no one game on the schedule" : "the schedule does not bear it out"}`);
  }
  console.log(
    `${after === before ? "Nothing new. " : ""}${n(games.length)} older games: ${n(tally.asked)} with a start and a result the schedule bears out, ` +
      `${n(tally.noStart)} with no one game on the schedule, ${n(tally.notBorneOut)} the schedule does not bear out.`,
  );
  console.log(`${after === before ? "Left as it is" : "Written"}: ${path}`);
  return 0;
}

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const cache = f.get("cache") || "/tmp/kalshi-cache";
  const out = f.get("out") || KALSHI_RECORD_PATH;
  const gamesPath = f.get("games") || KALSHI_GAMES_PATH;
  const offline = f.has("offline");
  const width = Math.max(1, Math.min(8, Number(f.get("width") || 4) || 4));
  gapMs = 1000 / Math.max(1, Math.min(20, Number(f.get("per-second") || 4) || 4));
  const leagues = (f.get("leagues") || KALSHI_LEAGUES.join(",")).split(",").map((l) => l.trim().toUpperCase()) as KalshiLeague[];
  for (const l of leagues) if (!KALSHI_LEAGUES.includes(l)) throw new Error(`not a league read: ${l}`);
  if (f.has("older")) return olderGames(f, leagues, cache, gamesPath, offline);
  mkdirSync(join(cache, "trades"), { recursive: true });

  // the games: what the file has, and Kalshi's settled markets over it
  const facts = existsSync(gamesPath) ? kalshiFactsOfGamesFile(readFileSync(gamesPath, "utf8")) : new Map<string, KalshiGameFacts>();
  const before = kalshiGamesFileOf(facts.values());
  const fees: Record<string, FeeTerms> = { ...KALSHI_FEES };
  if (!offline) {
    for (const league of leagues) {
      const series = KALSHI_SERIES[league];
      const fee = kalshiFeeOf(await getJson(`${kalshiBase()}/series/${series}`));
      if (fee) fees[league] = fee;
      else console.error(`${series} does not give its fee: counted as ${KALSHI_FEES[league].theta}`);
      const events = kalshiEventsOf(await settledOf(settledList(series)));
      for (const [event, markets] of events) facts.set(event, { event, league, markets, game: facts.get(event)?.game ?? null });
      console.error(`${series}: ${n(events.size)} settled games listed`);
    }
    writeFileSync(join(cache, "fees.json"), JSON.stringify(fees));
  } else if (existsSync(join(cache, "fees.json"))) Object.assign(fees, JSON.parse(readFileSync(join(cache, "fees.json"), "utf8")) as Record<string, FeeTerms>);
  const games = [...facts.values()].filter((g) => leagues.includes(g.league));
  if (!games.length) throw new Error("no game to read");

  // the schedule for the games it has not given as final
  const schedule = new Schedule(join(cache, "schedule"), offline);
  const ask = games.filter((g) => !g.game?.final);
  const found = await askSchedule(ask, schedule, offline);
  if (ask.length) console.error(`${n(ask.length)} games asked of the schedule (${n(schedule.asked)} reads): ${n(found)} new games found`);
  const after = kalshiGamesFileOf(facts.values());
  if (after !== before) {
    mkdirSync(dirname(gamesPath), { recursive: true });
    writeFileSync(gamesPath, after);
  }

  // the trades of the games the schedule bears out
  const tally = { listed: games.length, noStart: 0, notBorneOut: 0, noResult: 0, short: 0 };
  const counted: KalshiGameFacts[] = [];
  for (const g of games) {
    const standing = kalshiStanding(g);
    if (standing === "counted") counted.push(g);
    else tally[standing] += 1;
  }
  const jobs = counted.flatMap((g) => g.markets).filter((m) => !whole(statOf(cache, m.ticker), m));
  if (offline && jobs.length) throw new Error(`${n(jobs.length)} markets are not whole in the cache`);
  let done = 0;
  let fills = 0;
  const started = Date.now();
  await inParallel(jobs, width, async (m) => {
    const stat = await pull(m, cache);
    done += 1;
    fills += stat.fills;
    if (done % 25 === 0 || done === jobs.length) console.error(`read ${n(done)} of ${n(jobs.length)} markets, ${n(fills)} trades, ${Math.round((Date.now() - started) / 1000)}s, ${n(refused)} reads refused for asking too fast and asked again`);
  });

  const blocks = { blocks: 0, blockContracts: 0 };
  const wholeGames: KalshiGameFacts[] = [];
  for (const g of counted) {
    const stats = g.markets.map((m) => statOf(cache, m.ticker));
    const shortOf = g.markets.filter((m, i) => !whole(stats[i], m));
    if (shortOf.length) {
      tally.short += shortOf.length;
      for (const m of shortOf) console.error(`${m.ticker}: its trades do not add to the ${n(m.qty / 100)} contracts Kalshi gives; the game is not counted`);
      continue;
    }
    for (const s of stats as MarketStat[]) {
      blocks.blocks += s.blocks;
      blocks.blockContracts += s.blockQty / 100;
    }
    wholeGames.push(g);
  }
  blocks.blockContracts = Math.round(blocks.blockContracts);
  wholeGames.sort((a, b) => (a.game?.startMs ?? 0) - (b.game?.startMs ?? 0) || (a.event < b.event ? -1 : 1));

  function* read(): Iterable<KalshiGame> {
    let i = 0;
    for (const g of wholeGames) {
      const game = g.game as NonNullable<KalshiGameFacts["game"]>;
      yield { facts: g, orders: { away: ordersOf(cache, game.tickers.away), home: ordersOf(cache, game.tickers.home) } };
      i += 1;
      if (i % 100 === 0) console.error(`replayed ${n(i)} of ${n(wholeGames.length)} games`);
    }
  }
  const record = kalshiRecordOf(read(), { builtAt: new Date().toISOString(), ...tally, ...blocks }, fees);

  const line = (r: KalshiRecord): string => `${r.firstDay} to ${r.lastDay}: ${n(r.report.all.games)} finished games, ${n(openTallyOf(r.report.all).n)} tickets followed`;
  const prev = loadKalshiRecord(out);
  if (prev && sameKalshiRecord(prev, record)) {
    console.log(`Nothing new. The record already runs ${line(prev)}.`);
    return 0;
  }
  const back = kalshiStepsBack(prev, record);
  if (back && !f.has("force")) throw new Error(`the record was left as it is: the new one goes back (${back}). --force writes it anyway`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record)}\n`);

  if (prev) console.log(`Before: ${line(prev)}.`);
  console.log(`${prev ? "Now" : "Record"}: ${line(record)}.`);
  const x = record.exchange;
  console.log(
    `${n(record.listed)} games listed: ${n(record.noStart)} with no one game on the schedule, ${n(record.notBorneOut)} the schedule does not bear out, ${n(record.noResult)} settled with no winner, ` +
      `${n(record.short)} markets not whole. ${n(x.fills)} trades for ${n(x.contracts)} contracts, in ${n(x.orders)} orders, ${n(x.yesOrders)} of them on the Yes side; ${n(x.blocks)} block trades left out.`,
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
