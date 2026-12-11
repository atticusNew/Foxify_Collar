#!/usr/bin/env tsx
/**
 * NOVIG RECORD, command line: read Novig's public daily trade files, ask its history for the
 * games that are new, and write the replay of the finished game-winner markets to
 * src/sportsVenues/novigSeed/record.json, which the service reads (src/sportsVenues/novigRecord.ts).
 * What the files are and how a trade is read is the header of src/sportsVenues/novig.ts.
 *
 * It calls two hosts and writes three places.
 *
 *   data.novig.com, no key. Each day's trades.csv is streamed, never held: the takers' buys on
 *   game-winner markets are kept in the cache (a few MB a day of some 200), with the day's
 *   totals beside them, so a second run downloads only the days it has not seen.
 *
 *   api.novig.com, with a key, GET only: /v3/history/markets/{id} and /v3/history/events/{id},
 *   once for each market the games file does not have yet. The key is read from the
 *   environment (NOVIG_KEY_ID and NOVIG_API_PRIVATE_KEY_PEM) and is never written anywhere. With
 *   no key nothing is asked: the games file as it stands is used, and a market it does not
 *   have is left out and said.
 *
 *   The cache dir, the games file (novigSeed/games.jsonl) and the record.
 *
 * Run:  npx tsx services/api/scripts/sportsNovigBuild.ts
 *
 * The record is left as it is when nothing new was published, and when the new one would go
 * back on the one in place (an earlier last day, fewer days or fewer games), which is an error
 * unless --force.
 *
 * Flags (each also as --flag=value):
 *   --cache <path>      where the kept rows go (default /tmp/novig-cache)
 *   --files <path>      a folder of day files already downloaded, named <day>.trades.csv; a day
 *                       in it is read from there and not downloaded
 *   --from YYYY-MM-DD   first day (default: the first published)
 *   --to YYYY-MM-DD     last day (default: the last published)
 *   --out <path>        the record (default: the one that ships with the code)
 *   --games <path>      the games file (default: the one that ships with the code)
 *   --games-only        stop once the games file is up to date; no record is written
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
import { signerFromPem } from "../src/eventCollar/crossVenue/venuePositions";
import { NOVIG_API_HOST, NOVIG_DATA_HOST, NOVIG_LEAGUES, NOVIG_WINNER_ROW, NovigAssembler, factsOfGamesFile, gamesFileOf, novigSides, novigTakeOf, takeLine, takeOfLine, type NovigGameFacts } from "../src/sportsVenues/novig";
import { NovigHistory } from "../src/sportsVenues/novigHistory";
import { NOVIG_GAMES_PATH, NOVIG_RECORD_PATH, loadNovigRecord, novigRecordOf, novigStepsBack, sameNovigRecord, type NovigRecord } from "../src/sportsVenues/novigRecord";
import { openTallyOf } from "../src/sportsVenues/tapeReplay";

const LEAGUES = new Set(NOVIG_LEAGUES);
const FLAGS = ["cache", "files", "from", "to", "out", "games", "games-only", "offline", "force"];
const SWITCHES = new Set(["games-only", "offline", "force"]);

interface DayStat {
  date: string;
  leagues: string[];
  bytes: number;
  /** takers' rows in the day's file, and the contracts in them */
  takes: number;
  contracts: number;
  comboTakes: number;
  comboContracts: number;
  /** kept: takers' buys on game-winner markets of the leagues read */
  kept: number;
  /** the latest moment of any row in the file, epoch ms: how far the day reaches */
  lastMs: number;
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

async function manifest(): Promise<string[]> {
  const res = await fetch(`${NOVIG_DATA_HOST}/reporting/trade-data/index.json`);
  if (!res.ok) throw new Error(`the list of days: HTTP ${res.status}`);
  const body = (await res.json()) as { dates?: string[] };
  return body.dates ?? [];
}

/** One day's file, streamed from the venue or from a folder: its game-winner takes to the cache, its totals beside them. */
async function pull(date: string, cache: string, files: string | undefined): Promise<void> {
  const local = files ? join(files, `${date}.trades.csv`) : "";
  let input: Readable;
  if (local && existsSync(local)) input = createReadStream(local);
  else {
    const res = await fetch(`${NOVIG_DATA_HOST}/reporting/trade-data/${date}/trades.csv`);
    if (!res.ok || !res.body) throw new Error(`${date}: HTTP ${res.status}`);
    input = Readable.fromWeb(res.body as ReadableStream<Uint8Array>);
  }
  const part = join(cache, `trades-${date}.csv.part`);
  const out = createWriteStream(part);
  const stat: DayStat = { date, leagues: [...LEAGUES], bytes: 0, takes: 0, contracts: 0, comboTakes: 0, comboContracts: 0, kept: 0, lastMs: 0 };
  let last = "";
  let head = "";
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    stat.bytes += Buffer.byteLength(line) + 1;
    if (!head) {
      head = line;
      continue;
    }
    const stamp = line.slice(0, line.indexOf(","));
    if (stamp > last && stamp[0] === "2") last = stamp;
    if (!line.endsWith(",TAKER")) continue;
    const qty = Number(line.slice(line.lastIndexOf(",", line.length - 7) + 1, line.length - 6));
    stat.takes += 1;
    if (Number.isFinite(qty)) stat.contracts += qty;
    if (line.includes(",COMBO,")) {
      stat.comboTakes += 1;
      if (Number.isFinite(qty)) stat.comboContracts += qty;
      continue;
    }
    if (!NOVIG_WINNER_ROW.test(line)) continue;
    const take = novigTakeOf(line, LEAGUES);
    if (!take) continue;
    stat.kept += 1;
    out.write(`${takeLine(take)}\n`);
  }
  await new Promise<void>((done, fail) => out.end((err?: Error | null) => (err ? fail(err) : done())));
  stat.lastMs = Date.parse(last) || 0;
  // a day with no trades is a header and nothing else (the first day published is one); anything else that does not start with the header is not the file
  if (!head.startsWith("timestamp,outcomeId,marketId,")) throw new Error(`${date}: not a trades file`);
  renameSync(part, join(cache, `trades-${date}.csv`));
  writeFileSync(join(cache, `trades-${date}.stat.json`), JSON.stringify(stat));
}


const statOf = (cache: string, date: string): DayStat | null => {
  try {
    const s = JSON.parse(readFileSync(join(cache, `trades-${date}.stat.json`), "utf8")) as DayStat;
    return s && s.date === date && [...LEAGUES].every((l) => s.leagues?.includes(l)) ? s : null;
  } catch {
    return null;
  }
};

/** The key the environment holds, or null. The PEM is never printed; a PEM that does not parse is an error. */
function historyFromEnv(env: NodeJS.ProcessEnv = process.env): NovigHistory | null {
  const keyId = (env.NOVIG_KEY_ID ?? env.NOVIG_TRADE_KEY_ID ?? "").trim();
  // the private key under the name it is kept by in Cursor's secrets, then the two older names
  const pem = (env.NOVIG_API_PRIVATE_KEY_PEM ?? env.NOVIG_PRIVATE_KEY_PEM ?? env.NOVIG_TRADE_PRIVATE_KEY_PEM ?? "").trim();
  if (!keyId || !pem) return null;
  let signer;
  try {
    signer = signerFromPem(keyId, pem);
  } catch (err) {
    throw new Error(`the key's PEM does not parse (${(err as Error).message}): it must be the whole block with its BEGIN and END lines`);
  }
  return new NovigHistory({ signer, host: (env.NOVIG_API_HOST ?? NOVIG_API_HOST).trim() });
}

async function main(): Promise<number> {
  const f = flags(process.argv.slice(2));
  const cache = f.get("cache") || "/tmp/novig-cache";
  const out = f.get("out") || NOVIG_RECORD_PATH;
  const gamesPath = f.get("games") || NOVIG_GAMES_PATH;
  const offline = f.has("offline");
  mkdirSync(cache, { recursive: true });

  // the days: the venue's own list, or what the cache holds
  let listed: string[];
  if (offline) listed = readdirSync(cache).flatMap((name) => /^trades-(\d{4}-\d{2}-\d{2})\.stat\.json$/.exec(name)?.[1] ?? []);
  else listed = await retried("the list of days", manifest);
  const from = f.get("from") || "0000";
  const to = f.get("to") || "9999";
  const dates = listed.filter((d) => d >= from && d <= to).sort();
  if (!dates.length) throw new Error("no day to read");

  const jobs = dates.filter((d) => !statOf(cache, d));
  if (jobs.length && offline) throw new Error(`${jobs.length} days are not in the cache`);
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < jobs.length) {
        const date = jobs[next];
        next += 1;
        await retried(date, () => pull(date, cache, f.get("files")));
        console.error(`read ${date}`);
      }
    }),
  );

  const novig = new NovigAssembler();
  const exchange = { takes: 0, contracts: 0, comboTakes: 0, comboContracts: 0, winnerTakes: 0, winnerContracts: 0, underTakes: 0, underContracts: 0 };
  let wholeBy = 0;
  for (const date of dates) {
    for await (const line of createInterface({ input: createReadStream(join(cache, `trades-${date}.csv`)), crlfDelay: Infinity })) {
      const take = takeOfLine(line);
      if (take) novig.take(take);
    }
    const stat = statOf(cache, date) as DayStat;
    exchange.takes += stat.takes;
    exchange.contracts += Math.round(stat.contracts);
    exchange.comboTakes += stat.comboTakes;
    exchange.comboContracts += Math.round(stat.comboContracts);
    wholeBy = Math.max(wholeBy, stat.lastMs);
  }
  exchange.winnerTakes = novig.takes;
  exchange.winnerContracts = Math.round(novig.qty / 100);
  exchange.underTakes = novig.underTakes;
  exchange.underContracts = Math.round(novig.underQty / 100);

  // the games: what the file has, and the history for the rest
  const facts = existsSync(gamesPath) ? factsOfGamesFile(readFileSync(gamesPath, "utf8")) : new Map<string, NovigGameFacts>();
  const had = facts.size;
  const ask = novig.marketIds().filter((id) => !facts.has(id));
  const history = offline ? null : historyFromEnv();
  const save = (): void => {
    mkdirSync(dirname(gamesPath), { recursive: true });
    writeFileSync(gamesPath, gamesFileOf(facts.values()));
  };
  if (ask.length && history) {
    console.error(`asking the history for ${ask.length.toLocaleString("en-US")} markets`);
    let at = 0;
    let done = 0;
    await Promise.all(
      Array.from({ length: 2 }, async () => {
        while (at < ask.length) {
          const id = ask[at];
          at += 1;
          const g = await history.facts(id);
          if (g) facts.set(id, g);
          done += 1;
          if (done % 100 === 0) {
            save();
            console.error(`${done.toLocaleString("en-US")} of ${ask.length.toLocaleString("en-US")} asked`);
          }
        }
      }),
    );
    if (facts.size > had) save();
    console.error(`the history answered ${(facts.size - had).toLocaleString("en-US")} settled games in ${history.requests.toLocaleString("en-US")} reads; ${(ask.length - (facts.size - had)).toLocaleString("en-US")} are not settled yet`);
  }

  const { games, unfinished, unknown } = novig.games(facts, wholeBy);
  if (unknown.length && !history) {
    console.error(
      `${unknown.length.toLocaleString("en-US")} markets with trades are not in the games file and were left out. ` +
        (offline ? "Run without --offline and with a key to ask the venue for them." : "There is no key in the environment to ask the venue for them (NOVIG_KEY_ID and NOVIG_API_PRIVATE_KEY_PEM)."),
    );
  }
  if (f.has("games-only")) {
    const results = games.filter((g) => novigSides(g.facts).winner).length;
    console.log(`Games file: ${facts.size.toLocaleString("en-US")} settled markets (${(facts.size - had).toLocaleString("en-US")} new). In the days read, ${games.length.toLocaleString("en-US")} finished, ${results.toLocaleString("en-US")} of them with a result; ${(unfinished + unknown.length).toLocaleString("en-US")} not finished or not known.`);
    console.log(`Written: ${gamesPath}`);
    return 0;
  }

  const record = novigRecordOf(games, {
    builtAt: new Date().toISOString(),
    firstDay: dates[0],
    lastDay: dates[dates.length - 1],
    days: dates.length,
    leagues: [...NOVIG_LEAGUES],
    exchange,
    listed: novig.marketIds().length,
    unfinished: unfinished + unknown.length,
  });

  const line = (r: NovigRecord): string =>
    `through ${r.lastDay} (${r.days} days from ${r.firstDay}): ${r.report.all.games.toLocaleString("en-US")} finished games, ${openTallyOf(r.report.all).n.toLocaleString("en-US")} tickets followed`;
  const prev = loadNovigRecord(out);
  if (prev && sameNovigRecord(prev, record)) {
    console.log(`Nothing new. The record already runs ${line(prev)}.`);
    return 0;
  }
  const back = novigStepsBack(prev, record);
  if (back && !f.has("force")) throw new Error(`the record was left as it is: the new one goes back (${back}). --force writes it anyway`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record)}\n`);

  if (prev) console.log(`Before: ${line(prev)}.`);
  console.log(`${prev ? "Now" : "Record"}: ${line(record)}.`);
  console.log(
    `${record.listed.toLocaleString("en-US")} game-winner markets traded, ${record.unfinished.toLocaleString("en-US")} of them not finished in the days read, ${record.noResult.toLocaleString("en-US")} settled without a result. ` +
      `${exchange.takes.toLocaleString("en-US")} trades on the venue, ${exchange.winnerTakes.toLocaleString("en-US")} of them on these markets, ${exchange.underTakes.toLocaleString("en-US")} of those under $1 and not read.`,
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
