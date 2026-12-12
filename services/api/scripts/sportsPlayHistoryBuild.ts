#!/usr/bin/env tsx
/**
 * PLAY HISTORY, command line: read Kalshi's public one-minute bars for the game-winner markets
 * of the two games files (src/sportsVenues/kalshiSeed/games.jsonl, and the games from before it
 * begins, src/sportsVenues/playHistorySeed/olderGames.jsonl), and write two files:
 * src/sportsVenues/playHistorySeed/bars.json.gz (every game by the minute, read by this build
 * and the tests) and src/sportsVenues/playHistoryTables.json (what the bars say, small, read by
 * the service for the hedge). What a bar is, how a game is laid out and what each table means
 * is the header of src/sportsVenues/playHistory.ts.
 *
 * It calls one host, api.elections.kalshi.com (or KALSHI_REST_BASE), with no key, GET only, and
 * writes the cache dir and the two files. It does not read the schedule and does not change the
 * games files: a game's start and result are the ones sportsKalshiBuild.ts wrote there.
 *
 *   GET /markets/candlesticks?market_tickers=a,b&start_ts=&end_ts=&period_interval=1
 *       the markets Kalshi still keeps with its recent ones, several games to a read. It
 *       refuses a read whose minutes times its markets come to more than 10,000, whatever it
 *       would have answered, so games are read together only when they start near each other;
 *       a read it refuses all the same is halved.
 *   GET /historical/markets/{ticker}/candlesticks?start_ts=&end_ts=&period_interval=1
 *       a market the first list no longer has (it answers with the market left out), one
 *       market to a read, at most 5,000 minutes. It writes `close` where the first writes
 *       `close_dollars`.
 *
 * A market's bars are asked from 60 minutes before the scheduled start to 12 hours after it;
 * the exchange gives none after the market closed, so what comes back ends at the market's
 * last bar. They are kept in the cache, and so is the fact that neither list had any, so a
 * second run reads only the games that are new.
 *
 * Run:  npx tsx services/api/scripts/sportsPlayHistoryBuild.ts
 *
 * The two files are left as they are when nothing changed, and when the new record would go
 * back on the one in place (an earlier last day, a later first day or fewer games), which is
 * an error unless --force.
 *
 * Flags (each also as --flag=value):
 *   --cache <path>      where the bars read are kept (default /tmp/kalshi-bars-cache)
 *   --leagues <list>    the leagues read, with commas (default NFL,NBA,NHL,MLB)
 *   --per-second <n>    reads started a second (default 4, which is what Kalshi allows)
 *   --out <dir>         a directory for bars.json.gz and tables.json (default: where the code reads them)
 *   --games <list>      the games files, with commas (default: the two that ship with the code)
 *   --offline           read the cache and the games files only; a game not in the cache is an error
 *   --again             ask again for the markets neither list had bars for
 *   --pull-only         read and keep, write no record
 *   --force             write a record that goes back on the one in place
 *
 * Exit code 0 with a record written or already up to date, 2 when it could not be.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { kalshiBase } from "../src/eventCollar/kalshiPublic";
import { KALSHI_GAMES_PATH } from "../src/sportsVenues/kalshiRecord";
import { KALSHI_LEAGUES, type KalshiGameFacts, type KalshiLeague } from "../src/sportsVenues/kalshiTape";
import {
  HISTORY_LEAD_MIN,
  HISTORY_RUN_MAX_MIN,
  PLAY_HISTORY_BARS_PATH,
  PLAY_HISTORY_TABLES_PATH,
  PLAY_HISTORY_VERSION,
  barLine,
  barOfLine,
  kalshiBarOf,
  loadPlayHistoryTables,
  playHistoryBarsFile,
  playHistoryStepsBack,
  playHistoryTablesFile,
  playHistoryTablesOf,
  samePlayHistory,
  type HistoryGame,
  type HistoryLeft,
  type KalshiBar,
  type PlayHistoryBars,
  type PlayHistoryTables,
} from "../src/sportsVenues/playHistory";
import { PLAY_HISTORY_OLDER_GAMES_PATH, historyFactsOf, historyGameOf, historyStanding } from "../src/sportsVenues/playHistoryGames";

const FLAGS = ["cache", "leagues", "per-second", "out", "games", "offline", "again", "pull-only", "force"];
const SWITCHES = new Set(["offline", "again", "pull-only", "force"]);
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
 * Kalshi allows a client four reads a second: each takes 50 of a bucket of 600 that fills at
 * 200 a second, and a read with the bucket empty is refused. Reads are spaced out so that few
 * are: one starts no sooner than `gapMs` after the one before.
 */
let gapMs = 250;
let slot = 0;
let reads = 0;
let refused = 0;
async function turn(): Promise<void> {
  const now = Date.now();
  slot = Math.max(now, slot + gapMs);
  if (slot > now) await sleep(slot - now);
}

/**
 * A GET that answers JSON, after its turn. A server's own error and a network error are tried
 * again, each time after longer. A refusal for asking too fast is tried again after the wait
 * the answer names, and does not count against the tries. Any other refusal is final: the
 * caller reads its status.
 */
async function getJson(url: string): Promise<unknown> {
  for (let attempt = 0, fast = 0; ; ) {
    let why: string;
    try {
      await turn();
      reads += 1;
      const res = await fetch(url, { headers: { accept: "application/json", "user-agent": "atticus-research (play history build)" }, signal: AbortSignal.timeout(45_000) });
      if (res.ok) return (await res.json()) as unknown;
      why = `HTTP ${res.status}`;
      if (res.status === 429 && fast < 200) {
        fast += 1;
        refused += 1;
        await sleep(Math.min(5000, Math.max(250, (Number(res.headers.get("x-ratelimit-reset")) || 0.5) * 1000)));
        continue;
      }
      if (res.status !== 429 && res.status < 500) throw Object.assign(new Error(`${why} for ${url}`), { final: true, status: res.status });
    } catch (err) {
      if ((err as { final?: boolean }).final) throw err;
      why = (err as Error).message;
    }
    if (attempt >= 7) throw new Error(`${why} for ${url}`);
    await sleep(Math.min(60_000, 1000 * 2 ** attempt));
    attempt += 1;
  }
}

/** What the cache keeps beside a market's bars. */
interface MarketStat {
  ticker: string;
  /** the scheduled start the bars were asked around, seconds: a game whose start has changed is read again */
  startS: number;
  /** which list had it: the recent markets', the older ones', or neither */
  from: "recent" | "older" | "none";
  bars: number;
}

const barsPath = (cache: string, ticker: string): string => join(cache, "bars", `${ticker}.csv.gz`);
const statPath = (cache: string, ticker: string): string => join(cache, "bars", `${ticker}.json`);

function statOf(cache: string, ticker: string, startS: number): MarketStat | null {
  try {
    const s = JSON.parse(readFileSync(statPath(cache, ticker), "utf8")) as MarketStat;
    return s && s.ticker === ticker && s.startS === startS && existsSync(barsPath(cache, ticker)) ? s : null;
  } catch {
    return null;
  }
}

function keep(cache: string, ticker: string, startS: number, from: MarketStat["from"], bars: KalshiBar[]): void {
  const part = `${barsPath(cache, ticker)}.part`;
  writeFileSync(part, gzipSync(bars.map(barLine).join("\n")));
  renameSync(part, barsPath(cache, ticker));
  writeFileSync(statPath(cache, ticker), JSON.stringify({ ticker, startS, from, bars: bars.length } satisfies MarketStat));
}

function barsOf(cache: string, ticker: string): KalshiBar[] {
  const out: KalshiBar[] = [];
  for (const line of gunzipSync(readFileSync(barsPath(cache, ticker))).toString("utf8").split("\n")) {
    const b = barOfLine(line);
    if (b) out.push(b);
  }
  return out;
}

/** The minutes a market's bars are asked for, seconds: from the lead before its start to the longest a game is let run. */
const fromS = (startS: number): number => startS - HISTORY_LEAD_MIN * 60;
const toS = (startS: number): number => startS + HISTORY_RUN_MAX_MIN * 60;

/** The bars of a list's answer that are inside the market's own minutes, oldest first, one to a minute. */
function barsIn(raw: unknown, startS: number): KalshiBar[] {
  const byMinute = new Map<number, KalshiBar>();
  for (const c of Array.isArray(raw) ? raw : []) {
    const b = kalshiBarOf(c);
    if (b && b.t >= fromS(startS) && b.t <= toS(startS)) byMinute.set(b.t, b);
  }
  return [...byMinute.values()].sort((a, b) => a.t - b.t);
}

interface Job {
  ticker: string;
  startS: number;
}

/** The most minutes times markets the recent list answers in one read. */
const LINES_MAX = 10_000;
const minutesOf = (jobs: readonly Job[]): number => (toS(Math.max(...jobs.map((j) => j.startS))) - fromS(Math.min(...jobs.map((j) => j.startS)))) / 60 + 1;

/** The jobs in reads the recent list will take: in order of their start, a read closed when one more market would pass its limit. */
function readsOf(jobs: readonly Job[]): Job[][] {
  const out: Job[][] = [];
  let group: Job[] = [];
  for (const j of [...jobs].sort((a, b) => a.startS - b.startS || (a.ticker < b.ticker ? -1 : 1))) {
    if (group.length && minutesOf([...group, j]) * (group.length + 1) > LINES_MAX) {
      out.push(group);
      group = [];
    }
    group.push(j);
  }
  if (group.length) out.push(group);
  return out;
}

/** One read of the recent list: each market's bars, for the markets it answered with any. A read it refuses is halved; a market alone that it refuses is left to the older list. */
async function recent(group: Job[], into: Map<string, KalshiBar[]>): Promise<void> {
  try {
    const lo = fromS(Math.min(...group.map((j) => j.startS)));
    const hi = toS(Math.max(...group.map((j) => j.startS)));
    const data = (await getJson(`${kalshiBase()}/markets/candlesticks?market_tickers=${encodeURIComponent(group.map((j) => j.ticker).join(","))}&start_ts=${lo}&end_ts=${hi}&period_interval=1`)) as { markets?: Array<{ market_ticker?: unknown; candlesticks?: unknown }> };
    for (const m of data.markets ?? []) {
      const job = group.find((j) => j.ticker === m.market_ticker);
      const bars = job ? barsIn(m.candlesticks, job.startS) : [];
      if (job && bars.length) into.set(job.ticker, bars);
    }
  } catch (err) {
    if (!(err as { final?: boolean }).final) throw err;
    if (group.length === 1) return;
    const half = Math.ceil(group.length / 2);
    await recent(group.slice(0, half), into);
    await recent(group.slice(half), into);
  }
}

/** One market's bars from the older list; none when it does not have the market either. */
async function older(job: Job): Promise<KalshiBar[]> {
  try {
    const data = (await getJson(`${kalshiBase()}/historical/markets/${encodeURIComponent(job.ticker)}/candlesticks?start_ts=${fromS(job.startS)}&end_ts=${toS(job.startS)}&period_interval=1`)) as { candlesticks?: unknown };
    return barsIn(data.candlesticks, job.startS);
  } catch (err) {
    if (!(err as { final?: boolean }).final) throw err;
    return [];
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

const easternDay = (ms: number): string => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const kb = (path: string): string => `${n(Math.round(statSync(path).size / 1024))} KB`;

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const cache = f.get("cache") || "/tmp/kalshi-bars-cache";
  const out = f.get("out");
  const gamesPaths = (f.get("games") || `${KALSHI_GAMES_PATH},${PLAY_HISTORY_OLDER_GAMES_PATH}`).split(",").map((p) => p.trim()).filter(Boolean);
  const offline = f.has("offline");
  gapMs = 1000 / Math.max(1, Math.min(20, Number(f.get("per-second") || 4) || 4));
  const leagues = (f.get("leagues") || KALSHI_LEAGUES.join(",")).split(",").map((l) => l.trim().toUpperCase()) as KalshiLeague[];
  for (const l of leagues) if (!KALSHI_LEAGUES.includes(l)) throw new Error(`not a league read: ${l}`);
  mkdirSync(join(cache, "bars"), { recursive: true });

  // the games: the files', less the ones whose start cannot be gone by
  for (const p of gamesPaths) if (!existsSync(p)) throw new Error(`no games file at ${p}: sportsKalshiBuild.ts writes it`);
  const listed = [...historyFactsOf(gamesPaths.map((p) => readFileSync(p, "utf8"))).values()].filter((g) => leagues.includes(g.league));
  if (!listed.length) throw new Error("no game to read");
  const left: HistoryLeft = { noStart: 0, notBorneOut: 0, noBars: 0, ranOn: 0, thin: 0 };
  const asked: Array<{ facts: KalshiGameFacts; startS: number }> = [];
  for (const g of listed) {
    const standing = historyStanding(g);
    if (standing === "asked") asked.push({ facts: g, startS: Math.floor((g.game as NonNullable<KalshiGameFacts["game"]>).startMs / 60_000) * 60 });
    else left[standing] += 1;
  }

  // the bars of the markets the cache does not have
  const jobs: Job[] = [];
  for (const g of asked) {
    for (const m of g.facts.markets) {
      const s = statOf(cache, m.ticker, g.startS);
      if (!s || (s.from === "none" && f.has("again") && !offline)) jobs.push({ ticker: m.ticker, startS: g.startS });
    }
  }
  if (offline && jobs.length) throw new Error(`${n(jobs.length)} markets are not in the cache`);
  const started = Date.now();
  const got = new Map<string, KalshiBar[]>();
  const groups = readsOf(jobs);
  let done = 0;
  await inParallel(groups, 3, async (group) => {
    await recent(group, got);
    for (const j of group) if (got.has(j.ticker)) keep(cache, j.ticker, j.startS, "recent", got.get(j.ticker) as KalshiBar[]);
    done += group.length;
    console.error(`recent markets: ${n(done)} of ${n(jobs.length)} asked, ${n(got.size)} had, ${n(reads)} reads, ${Math.round((Date.now() - started) / 1000)}s, ${n(refused)} reads refused for asking too fast and asked again`);
  });
  const rest = jobs.filter((j) => !got.has(j.ticker));
  let had = 0;
  done = 0;
  await inParallel(rest, 3, async (j) => {
    const bars = await older(j);
    keep(cache, j.ticker, j.startS, bars.length ? "older" : "none", bars);
    if (bars.length) had += 1;
    done += 1;
    if (done % 50 === 0 || done === rest.length) console.error(`older markets: ${n(done)} of ${n(rest.length)} asked, ${n(had)} had, ${n(reads)} reads, ${Math.round((Date.now() - started) / 1000)}s, ${n(refused)} refused and asked again`);
  });
  if (f.has("pull-only")) {
    console.log(`Read and kept: ${n(jobs.length)} markets asked for, ${n(got.size + had)} with bars. No record written.`);
    return 0;
  }

  // the games as the record holds them
  const games: HistoryGame[] = [];
  for (const g of asked) {
    const stats = g.facts.markets.map((m) => statOf(cache, m.ticker, g.startS));
    if (stats.some((s) => !s || s.from === "none")) {
      left.noBars += 1;
      console.error(`${g.facts.event}: ${g.facts.markets.filter((_, i) => stats[i]?.from !== "recent" && stats[i]?.from !== "older").map((m) => m.ticker).join(" and ")} has no bars on either list; the game is left out`);
      continue;
    }
    const game = historyGameOf(g.facts, (ticker) => barsOf(cache, ticker));
    if (typeof game === "string") {
      left[game] += 1;
      console.error(`${g.facts.event}: left out (${game === "ranOn" ? `still trading ${HISTORY_RUN_MAX_MIN / 60} hours after its scheduled start` : game === "thin" ? "a market of it has no bar after the scheduled start" : game})`);
    } else games.push(game);
  }
  games.sort((a, b) => a.startMs - b.startMs || (a.key < b.key ? -1 : 1));
  if (!games.length) throw new Error("no game with bars");
  const record: PlayHistoryBars = { v: PLAY_HISTORY_VERSION, builtAt: new Date().toISOString(), listed: listed.length, left, games };
  const tables = playHistoryTablesOf(record);

  const line = (t: PlayHistoryTables): string => `${t.coverage.ALL.firstDay} to ${t.coverage.ALL.lastDay}: ${n(t.coverage.ALL.games)} games by the minute`;
  const barsFile = out ? join(out, "bars.json.gz") : PLAY_HISTORY_BARS_PATH;
  const tablesFile = out ? join(out, "tables.json") : PLAY_HISTORY_TABLES_PATH;
  const prev = existsSync(barsFile) ? loadPlayHistoryTables(tablesFile) : null;
  if (prev && samePlayHistory(prev, tables)) {
    console.log(`Nothing new. The record already runs ${line(prev)}.`);
    return 0;
  }
  const back = playHistoryStepsBack(prev, tables);
  if (back && !f.has("force")) throw new Error(`the record was left as it is: the new one goes back (${back}). --force writes it anyway`);
  mkdirSync(dirname(barsFile), { recursive: true });
  mkdirSync(dirname(tablesFile), { recursive: true });
  // the bars first: tables without their bars would be read as a whole record
  writeFileSync(`${barsFile}.part`, gzipSync(playHistoryBarsFile(record), { level: 9 }));
  renameSync(`${barsFile}.part`, barsFile);
  writeFileSync(tablesFile, playHistoryTablesFile(tables));

  if (prev) console.log(`Before: ${line(prev)}.`);
  console.log(`${prev ? "Now" : "Record"}: ${line(tables)}.`);
  for (const l of leagues) {
    const c = tables.coverage[l];
    if (c.games) console.log(`  ${l}: ${n(c.games)} games, ${c.firstDay} to ${c.lastDay}${c.noResult ? `, ${n(c.noResult)} with no winner` : ""}`);
  }
  console.log(
    `${n(listed.length)} games in the games files: ${n(left.noStart)} with no one game on the schedule, ${n(left.notBorneOut)} the schedule does not bear out, ` +
      `${n(left.noBars)} with a market neither list has bars for, ${n(left.ranOn)} still trading ${HISTORY_RUN_MAX_MIN / 60} hours after the scheduled start, ${n(left.thin)} with no bar after it.`,
  );
  console.log(`Written: ${barsFile} (${kb(barsFile)}) and ${tablesFile} (${kb(tablesFile)}). First game ${easternDay(games[0].startMs)}, last ${easternDay(games[games.length - 1].startMs)}.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(String((err as Error)?.message ?? err));
    process.exit(2);
  },
);
