/**
 * COMBOS RECORD: what Crypto.com's exchange publishes about its combo contracts, written down
 * while it can still be read.
 *
 * A combo on that exchange (the book behind every broker introducing to it) is a contract of its
 * own, made when a customer asks for one, that pays $1 when every pick in it comes in. The public
 * market-data API says, for each combo still open: which contracts its picks are, every trade in
 * it with the taker's side, and for each pick the best bid and offer. Once a contract settles,
 * the API forgets it: its trades and its picks cannot be asked for any more, and all that is left
 * is one line in the feed of settlement values. So there is no public history to replay later.
 * The record has to be kept as it happens, and this is the keeper.
 *
 * Read-only. No key, no account. Nothing here can place an order or ask for a quote.
 *
 * Wire facts (https://api.crypto.com/fcm/v1/public, read 16 November 2026):
 *   GET /get-instruments?inst_type=EVENT_COMBO&limit=1000[&cursor=]
 *       -> every combo still open, about a thousand to a page. event_details.metaData.COMBO_LIST
 *          is a JSON string [{symbol, side: "BUY" | "SELL"}]: the picks, each a single contract
 *          of the exchange, taken as it stands (BUY) or against (SELL). attributes.OPEN_TIME is
 *          when the combo was made, "YYYYMMDD-HH:MM:SS.mmm" UTC. A combo made seconds ago can be
 *          listed without its event_details; it has them a moment later.
 *   GET /get-tickers?instrument_names=a,b,c   (about 100 names; a longer address is HTTP 414)
 *       -> [{i, b: best bid, k: best offer, a: last trade, w: contracts traded}], dollars as
 *          strings, null where there is none. A name that has settled is left out of the answer.
 *   GET /get-trades?instrument_name=<contract>&count=150[&end_ts=]
 *       -> newest first, at most 150: {d: trade id, t: ms, p, q, s: "buy" | "sell"}, s being the
 *          side of the one who took the price.
 *   GET /get-expired-settlement-price?limit=1000&cursor=<base64 of nanoseconds>
 *       -> every contract settled, oldest first from that moment: {i, v: "0.000" | "1.000" or a
 *          part between, t: ms}. Some 200,000 lines a day, most of them combos.
 *   GET /get-instruments?event_symbol=<event>&limit=1000[&cursor=]
 *       -> the single contracts of one game, with their names (display_name) and the start.
 *
 * What is written, one JSON object to a line, only ever appended:
 *   combos.jsonl   {s, open, at, picks: [[contract, "B" | "S"], ...]}      once a combo
 *   trades.jsonl   {s, d, t, p, q, sell}                                   once a trade
 *   ticks.jsonl    {t, q: {contract: [bid, offer, last]}}                  a line a reading, changes only
 *   settle.jsonl   {i, v, t}                                               every settlement in the feed
 *   picks.jsonl    {i, name, event, league, start, market, kind}           once a pick
 *
 * KEPT FOR WEEKS. The exchange has tens of thousands of combos open at once and makes and settles
 * about a hundred thousand a day. Two things let the keeper run for weeks on a small machine:
 *
 *   It holds only what is open. A combo gone from the exchange's list for three sweeps has
 *   settled and is forgotten, with its tape; so is the last price of a pick no open combo has.
 *
 *   With `daily`, each file is a file a day (combos-2026-11-22.jsonl). A day that is over is
 *   compressed where it lies, and a start reads back only the last two days. What that can write
 *   twice (a combo or a trade older than two days and still open) is harmless: the reader takes
 *   a combo, a trade, a settlement and a pick's name once, whichever line comes first.
 */

import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGunzip, createGzip } from "node:zlib";
import { COMBO_REPLAY_VERSION, type ComboData, type ComboFill, type ComboLeg, type ComboReport, type PickName, type PickTicks } from "./combosReplay";
import { BadArgument, cryptocomHost, getResult } from "./cryptocomPublic";
import { PAYOUT, priceOfDollars, quantityOf } from "./lockMath";

export interface ComboPick {
  symbol: string;
  /** taken against: the pick comes in when its contract settles at $0 */
  sell: boolean;
}
export interface ComboListed {
  symbol: string;
  /** when the exchange made the combo, ms; 0 where it does not say */
  openMs: number;
  picks: ComboPick[];
}
export interface ComboTrade {
  symbol: string;
  id: string;
  atMs: number;
  /** dollars a contract */
  price: number;
  contracts: number;
  /** the taker sold */
  sell: boolean;
}
/** best bid, best offer and last trade of one contract, dollars; null where there is none */
export type Tick = [number | null, number | null, number | null];

type Raw = Record<string, unknown>;
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** "20261116-22:23:35.368", UTC, to ms; 0 for anything else. Exported for tests. */
export function comboOpenMs(raw: unknown): number {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(String(raw ?? ""));
  if (!m) return 0;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number((m[7] ?? "0").padEnd(3, "0")));
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * One combo as the exchange lists it, or null when the listing does not say what its picks are
 * (no details yet, a list that is not JSON, fewer than two picks, a pick without a contract or
 * with a side that is neither BUY nor SELL). Exported for tests.
 */
export function comboFrom(inst: unknown): ComboListed | null {
  const i = inst as { symbol?: unknown; inst_type?: unknown; event_details?: { metaData?: Raw; attributes?: Raw } };
  if (typeof i?.symbol !== "string" || !i.symbol || i.inst_type !== "EVENT_COMBO") return null;
  const list = i.event_details?.metaData?.COMBO_LIST;
  if (typeof list !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(list);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length < 2) return null;
  const picks: ComboPick[] = [];
  for (const p of parsed as Raw[]) {
    if (typeof p?.symbol !== "string" || !p.symbol || (p.side !== "BUY" && p.side !== "SELL")) return null;
    picks.push({ symbol: p.symbol, sell: p.side === "SELL" });
  }
  return { symbol: i.symbol, openMs: comboOpenMs(i.event_details?.attributes?.OPEN_TIME), picks };
}

/** One line of the tape as a trade, or null when it is not one (no id, no time, a price outside $0 to $1, nothing traded). */
export function comboTradeFrom(symbol: string, row: unknown): ComboTrade | null {
  const r = row as Raw;
  const atMs = num(r?.t);
  const price = num(r?.p);
  const contracts = num(r?.q);
  if (typeof r?.d !== "string" || !r.d || atMs === null || price === null || contracts === null) return null;
  if (!(price > 0 && price < 1) || !(contracts > 0) || (r.s !== "buy" && r.s !== "sell")) return null;
  return { symbol, id: r.d, atMs, price, contracts, sell: r.s === "sell" };
}

/** A ticker line as the three prices kept, each null unless strictly between $0 and $1. */
export function tickFrom(row: unknown): Tick {
  const r = row as Raw;
  const one = (v: unknown): number | null => {
    const n = num(v);
    return n !== null && n > 0 && n < 1 ? n : null;
  };
  return [one(r?.b), one(r?.k), one(r?.a)];
}

/** The game a single contract belongs to: "NX.F.OPT.NFL-00001-261116-M.O.1.2.20270301" is of "NFL-00001-261116-M". Empty when the name is not of that shape. */
export function eventOfContract(symbol: string): string {
  const m = /^NX\.F\.OPT\.(.+)\.[A-Z]\.\d+\.\d+\.\d+$/.exec(symbol);
  return m ? m[1] : "";
}

/** Names in groups that fit one address: at most `most` names and `chars` characters joined by commas. */
export function nameGroups(names: string[], most = 90, chars = 3_800): string[][] {
  const out: string[][] = [];
  let group: string[] = [];
  let size = 0;
  for (const n of names) {
    if (group.length && (group.length >= most || size + n.length + 1 > chars)) {
      out.push(group);
      group = [];
      size = 0;
    }
    group.push(n);
    size += n.length + 1;
  }
  if (group.length) out.push(group);
  return out;
}

/** The feed's cursor for a moment: the nanoseconds, base64, without padding. */
export const settleCursorAt = (ms: number): string => Buffer.from(`${Math.floor(ms)}000000`).toString("base64").replace(/=+$/, "");

async function pooled<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
}

// ---------------------------------------------------------------------------
// the keeper
// ---------------------------------------------------------------------------

export const COMBO_FILES = { combos: "combos.jsonl", trades: "trades.jsonl", ticks: "ticks.jsonl", settle: "settle.jsonl", picks: "picks.jsonl", state: "state.json" } as const;

/** With a file a day: which tapes the keeper has read and at what, so a start does not read them all again. Not part of the record. */
export const COMBO_TAPES_FILE = "tapes.json";

/** The five files that hold lines; the sixth, state.json, is one small file whatever the day. */
export type ComboKind = Exclude<keyof typeof COMBO_FILES, "state">;
export const COMBO_KINDS: readonly ComboKind[] = ["combos", "trades", "ticks", "settle", "picks"];
/** A file of one day: "ticks-2026-11-22.jsonl", or the same with ".gz" once the day is over. */
export const COMBO_DAY_FILE = /^(combos|trades|ticks|settle|picks)-(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/;
/** The day a moment falls in, UTC: "2026-11-22". */
export const comboDayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * The files of one kind in a record's directory, oldest first: the one file of a record kept
 * without days, then each day's (compressed or not; where both are there, a stop came between
 * the two, and the compressed one is whole). `since` leaves out the days before it.
 */
export function comboRecordFiles(dir: string, kind: ComboKind, since?: string): string[] {
  const out: string[] = [];
  if (existsSync(join(dir, COMBO_FILES[kind]))) out.push(join(dir, COMBO_FILES[kind]));
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  const days = new Map<string, string>();
  for (const name of names.sort()) {
    const m = COMBO_DAY_FILE.exec(name);
    if (!m || m[1] !== kind || (since && m[2] < since)) continue;
    // sorted, "x.jsonl" comes before "x.jsonl.gz": the compressed one stands
    days.set(m[2], name);
  }
  for (const day of [...days.keys()].sort()) out.push(join(dir, days.get(day) as string));
  return out;
}

/** Every line of a record's file, compressed or not, as the object it holds. A line cut short by a stop is passed over. */
export async function eachComboLine(path: string, each: (row: Record<string, unknown>) => void): Promise<void> {
  if (!existsSync(path)) return;
  const raw = createReadStream(path);
  const rl = createInterface({ input: path.endsWith(".gz") ? raw.pipe(createGunzip()) : raw, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    try {
      each(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // a line cut short by a stop: the fact is read again from the exchange
    }
  }
}

/**
 * Compresses the files of days that are over, each where it lies, and removes the plain one
 * once the compressed one is whole. Returns the names compressed. The keeper only ever appends
 * to the file of the day it is, so a day that is over is not written to again.
 */
export async function compressClosedDays(dir: string, nowMs: number): Promise<string[]> {
  const today = comboDayOf(nowMs);
  const done: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return done;
  }
  for (const name of names.sort()) {
    const m = COMBO_DAY_FILE.exec(name);
    if (!m || m[3] || m[2] >= today) continue;
    const plain = join(dir, name);
    const packed = `${plain}.gz`;
    if (!existsSync(packed)) {
      await pipeline(createReadStream(plain), createGzip(), createWriteStream(`${packed}.part`));
      renameSync(`${packed}.part`, packed);
    }
    unlinkSync(plain);
    done.push(name);
  }
  return done;
}

/** What a record's directory holds: bytes on disk, and the days it has files of, oldest first. */
export function comboRecordSize(dir: string): { bytes: number; days: string[] } {
  let bytes = 0;
  const days = new Set<string>();
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { bytes, days: [] };
  }
  for (const name of names) {
    try {
      bytes += statSync(join(dir, name)).size;
    } catch {
      // gone between the list and the look
    }
    const m = COMBO_DAY_FILE.exec(name);
    if (m) days.add(m[2]);
  }
  return { bytes, days: [...days].sort() };
}

/**
 * Keeps a record's directory under `budgetBytes` by removing whole days, oldest first, and never
 * the day it is or the day before. Returns the days removed. A record kept this way is the last
 * weeks, not everything since it began: what is wanted for longer is copied off first.
 */
export function trimComboRecord(dir: string, budgetBytes: number, nowMs: number): string[] {
  const removed: string[] = [];
  const keepFrom = comboDayOf(nowMs - 24 * 3_600_000);
  for (;;) {
    const { bytes, days } = comboRecordSize(dir);
    const oldest = days[0];
    if (bytes <= budgetBytes || !oldest || oldest >= keepFrom) return removed;
    for (const name of readdirSync(dir)) {
      const m = COMBO_DAY_FILE.exec(name);
      if (m && m[2] === oldest) unlinkSync(join(dir, name));
    }
    removed.push(oldest);
  }
}

/** How far back the settlement feed is read on a first start: picks of combos made the day before may have settled since. */
export const COMBO_SETTLE_BACK_MS = 24 * 3_600_000;
/** How long before a game whose picks came back without a name is asked for again. */
export const COMBO_NAMES_RETRY_MS = 15 * 60_000;

export interface ComboRecorderOptions {
  dir: string;
  fetchImpl?: typeof fetch;
  host?: string;
  now?: () => number;
  /** requests in flight at once */
  concurrency?: number;
  /** lines of the settlement feed asked for at once (the exchange gives up to 1,000) */
  settlePage?: number;
  log?: (line: string) => void;
  /** a file a day instead of one file for ever, and a start that reads back only the last days */
  daily?: boolean;
  /** with `daily`, the days a start reads back, the day it is among them (default 2) */
  loadDays?: number;
  /** sweeps in a row a combo is gone from the exchange's list before it is forgotten (default 3) */
  forgetAfter?: number;
  /**
   * The most tapes one sweep reads (default: every tape that moved). A start on a busy day
   * finds tens of thousands of tapes it has not read; with a limit they are read over several
   * sweeps, the ones that have traded since they were last read first, and the settlement feed
   * and the picks' names do not wait for them.
   */
  tapesPerSweep?: number;
}

export interface SweepCount {
  listed: number;
  fresh: number;
  withoutPicks: number;
  tradesRead: number;
  trades: number;
  settled: number;
  named: number;
  failed: number;
  /** combos gone from the list long enough to be let go of */
  forgotten: number;
  /** tapes that moved and were left for a later sweep (see tapesPerSweep) */
  tapesLeft: number;
}

/**
 * Keeps the record in one directory. Two things are done on their own clocks: `tick` writes the
 * picks' bids and offers (once a minute is enough to follow a game), and `sweep` reads the list
 * of open combos, the trades of any combo whose tape moved, the settlement feed and the picks'
 * names. Both only append; a start after a stop reads the files back and carries on.
 */
export class ComboRecorder {
  private readonly dir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly host: string;
  private readonly now: () => number;
  private readonly concurrency: number;
  private readonly settlePage: number;
  private readonly log: (line: string) => void;
  private readonly daily: boolean;
  private readonly loadDays: number;
  private readonly forgetAfter: number;
  private readonly tapesPerSweep: number;

  /** combos written down and not known to have settled, with the picks of each */
  private readonly combos = new Map<string, string[]>();
  /** sweeps in a row a combo has been gone from the list */
  private readonly missed = new Map<string, number>();
  /** open at the last sweep */
  private listed = new Set<string>();
  /** what a combo's ticker said of its tape (contracts traded, last price) when its trades were last read */
  private readonly tapeAt = new Map<string, string>();
  /** the trades written of each combo still held */
  private readonly tradeIds = new Map<string, Set<string>>();
  private readonly lastTick = new Map<string, string>();
  private readonly named = new Set<string>();
  private readonly nameMissed = new Map<string, number>();
  private settleCursor = "";
  /** the newest moment written from the feed, and the contracts written at it */
  private settleSeen: { t: number; ids: Set<string> } = { t: 0, ids: new Set() };

  constructor(opts: ComboRecorderOptions) {
    this.dir = opts.dir;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.host = opts.host ?? cryptocomHost();
    this.now = opts.now ?? Date.now;
    this.concurrency = opts.concurrency ?? 12;
    this.settlePage = opts.settlePage ?? 1_000;
    this.log = opts.log ?? (() => undefined);
    this.daily = opts.daily === true;
    this.loadDays = Math.max(1, opts.loadDays ?? 2);
    this.forgetAfter = Math.max(1, opts.forgetAfter ?? 3);
    this.tapesPerSweep = Math.max(1, opts.tapesPerSweep ?? Infinity);
    mkdirSync(this.dir, { recursive: true });
  }

  private path(name: keyof typeof COMBO_FILES): string {
    return join(this.dir, COMBO_FILES[name]);
  }

  private append(name: ComboKind, rows: unknown[]): void {
    if (!rows.length) return;
    const file = this.daily ? join(this.dir, `${name}-${comboDayOf(this.now())}.jsonl`) : this.path(name);
    appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  }

  private async lines(name: ComboKind, each: (row: Raw) => void): Promise<void> {
    const since = this.daily ? comboDayOf(this.now() - (this.loadDays - 1) * 24 * 3_600_000) : undefined;
    for (const file of comboRecordFiles(this.dir, name, since)) await eachComboLine(file, each);
  }

  private idsOf(symbol: string): Set<string> {
    let ids = this.tradeIds.get(symbol);
    if (!ids) this.tradeIds.set(symbol, (ids = new Set()));
    return ids;
  }

  /** What the keeper holds in memory, for the line it logs and the status it gives. */
  held(): { combos: number; trades: number; picks: number } {
    let trades = 0;
    for (const ids of this.tradeIds.values()) trades += ids.size;
    return { combos: this.combos.size, trades, picks: this.lastTick.size };
  }

  /** Reads back what an earlier run wrote (with `daily`, the last days of it), so nothing is written twice. */
  async load(): Promise<void> {
    await this.lines("combos", (r) => {
      if (typeof r.s === "string" && Array.isArray(r.picks)) this.combos.set(r.s, (r.picks as unknown[][]).map((p) => String(p[0])));
    });
    await this.lines("trades", (r) => {
      // a trade of a combo not read back is of one long settled, or of one that will be written again with its tape
      if (typeof r.d === "string" && typeof r.s === "string" && this.combos.has(r.s)) this.idsOf(r.s).add(r.d);
    });
    await this.lines("ticks", (r) => {
      for (const [i, q] of Object.entries((r.q ?? {}) as Record<string, unknown>)) this.lastTick.set(i, JSON.stringify(q));
    });
    await this.lines("picks", (r) => {
      if (typeof r.i === "string") this.named.add(r.i);
    });
    if (existsSync(this.path("state"))) {
      try {
        const s = JSON.parse(readFileSync(this.path("state"), "utf8")) as { settleCursor?: string };
        if (typeof s.settleCursor === "string") this.settleCursor = s.settleCursor;
      } catch {
        // the feed is read again from a day back
      }
    }
    // which tapes were read, and at what: without it a start reads every open combo's tape again
    if (this.daily && existsSync(join(this.dir, COMBO_TAPES_FILE))) {
      try {
        const tapes = JSON.parse(readFileSync(join(this.dir, COMBO_TAPES_FILE), "utf8")) as Record<string, unknown>;
        for (const [symbol, t] of Object.entries(tapes)) if (typeof t === "string" && this.combos.has(symbol)) this.tapeAt.set(symbol, t);
      } catch {
        // the tapes are read again
      }
    }
    this.listed = new Set(this.combos.keys());
  }

  private async get(path: string): Promise<{ data: unknown[]; next: string }> {
    return getResult(`${this.host}${path}`, this.fetchImpl);
  }

  /** The picks of every combo open at the last sweep. */
  private openPicks(): string[] {
    const out = new Set<string>();
    for (const s of this.listed) for (const p of this.combos.get(s) ?? []) out.add(p);
    return [...out];
  }

  /** One reading of the picks' books: a line holding the contracts whose bid, offer or last trade changed. */
  async tick(): Promise<{ picks: number; changed: number; failed: number }> {
    const picks = this.openPicks();
    const changed: Record<string, Tick> = {};
    let failed = 0;
    await pooled(nameGroups(picks), this.concurrency, async (group) => {
      try {
        const { data } = await this.get(`/get-tickers?instrument_names=${encodeURIComponent(group.join(","))}`);
        for (const row of data as Raw[]) {
          if (typeof row?.i !== "string") continue;
          const t = tickFrom(row);
          const key = JSON.stringify(t);
          if (this.lastTick.get(row.i) === key) continue;
          this.lastTick.set(row.i, key);
          changed[row.i] = t;
        }
      } catch {
        failed += 1;
      }
    });
    const n = Object.keys(changed).length;
    if (n) this.append("ticks", [{ t: this.now(), q: changed }]);
    return { picks: picks.length, changed: n, failed };
  }

  private async readTrades(symbol: string): Promise<ComboTrade[]> {
    const out: ComboTrade[] = [];
    let end = 0;
    for (let page = 0; page < 20; page += 1) {
      const { data } = await this.get(`/get-trades?instrument_name=${encodeURIComponent(symbol)}&count=150${end ? `&end_ts=${end}` : "&start_ts=1"}`);
      let oldest = Infinity;
      for (const row of data) {
        const t = comboTradeFrom(symbol, row);
        if (!t) continue;
        oldest = Math.min(oldest, t.atMs);
        out.push(t);
      }
      if (data.length < 150 || !Number.isFinite(oldest) || oldest === end) break;
      end = oldest;
    }
    return out;
  }

  /** The list of open combos, the trades of those whose tape moved, the settlement feed, the picks' names. */
  async sweep(): Promise<SweepCount> {
    const count: SweepCount = { listed: 0, fresh: 0, withoutPicks: 0, tradesRead: 0, trades: 0, settled: 0, named: 0, failed: 0, forgotten: 0, tapesLeft: 0 };
    const at = this.now();

    // 1. the open combos
    const open = new Set<string>();
    const fresh: unknown[] = [];
    let cursor = "";
    for (let page = 0; page < 600; page += 1) {
      const { data, next } = await this.get(`/get-instruments?inst_type=EVENT_COMBO&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const inst of data) {
        const symbol = (inst as { symbol?: unknown }).symbol;
        if (typeof symbol !== "string") continue;
        if (this.combos.has(symbol)) {
          open.add(symbol);
          continue;
        }
        const c = comboFrom(inst);
        if (!c) {
          count.withoutPicks += 1;
          continue;
        }
        this.combos.set(c.symbol, c.picks.map((p) => p.symbol));
        open.add(c.symbol);
        fresh.push({ s: c.symbol, open: c.openMs, at, picks: c.picks.map((p) => [p.symbol, p.sell ? "S" : "B"]) });
      }
      cursor = next;
      if (!cursor || !data.length) break;
    }
    this.append("combos", fresh);
    this.listed = open;
    count.listed = open.size;
    count.fresh = fresh.length;
    // A combo gone from the list has settled: the exchange gives nothing more of it. It is let go
    // of after a few sweeps without it, not one, in case a page of the list was read as the list
    // moved. Without this the keeper holds every combo it ever saw.
    for (const symbol of this.combos.keys()) {
      if (open.has(symbol)) {
        this.missed.delete(symbol);
        continue;
      }
      const gone = (this.missed.get(symbol) ?? 0) + 1;
      if (gone < this.forgetAfter) {
        this.missed.set(symbol, gone);
        continue;
      }
      this.combos.delete(symbol);
      this.missed.delete(symbol);
      this.tapeAt.delete(symbol);
      this.tradeIds.delete(symbol);
      count.forgotten += 1;
    }

    // 2. the tape of each open combo that moved since it was last read
    // The ticker's own time is no guide: it moves for thousands of combos a minute with no trade
    // in them. The contracts traded and the last price move only with a trade.
    const moved: Array<{ symbol: string; t: string }> = [];
    await pooled(nameGroups([...open]), this.concurrency, async (group) => {
      try {
        const { data } = await this.get(`/get-tickers?instrument_names=${encodeURIComponent(group.join(","))}`);
        for (const row of data as Raw[]) {
          if (typeof row?.i !== "string") continue;
          const t = `${String(row.w ?? "")}|${String(row.a ?? "")}`;
          if (this.tapeAt.get(row.i) !== t) moved.push({ symbol: row.i, t });
        }
      } catch {
        count.failed += 1;
      }
    });
    // a tape read before and moved since has a trade not written yet: those first, then the ones never read
    moved.sort((a, b) => Number(this.tapeAt.has(b.symbol)) - Number(this.tapeAt.has(a.symbol)));
    const reading = moved.slice(0, this.tapesPerSweep);
    count.tapesLeft = moved.length - reading.length;
    // written a thousand tapes at a time, so a stop in the middle of a long sweep loses little
    for (let from = 0; from < reading.length; from += 1_000) {
      const trades: unknown[] = [];
      await pooled(reading.slice(from, from + 1_000), this.concurrency, async ({ symbol, t }) => {
        try {
          const rows = await this.readTrades(symbol);
          count.tradesRead += 1;
          const ids = this.idsOf(symbol);
          for (const r of rows) {
            if (ids.has(r.id)) continue;
            ids.add(r.id);
            trades.push({ s: r.symbol, d: r.id, t: r.atMs, p: r.price, q: r.contracts, sell: r.sell });
          }
          this.tapeAt.set(symbol, t);
        } catch (err) {
          // settled between the list and the read: its tape is gone
          if (err instanceof BadArgument) this.tapeAt.set(symbol, t);
          else count.failed += 1;
        }
      });
      this.append("trades", trades);
      count.trades += trades.length;
    }
    if (this.daily) {
      try {
        const part = join(this.dir, `${COMBO_TAPES_FILE}.part`);
        writeFileSync(part, JSON.stringify(Object.fromEntries(this.tapeAt)));
        renameSync(part, join(this.dir, COMBO_TAPES_FILE));
      } catch {
        // not written: a start reads the tapes again
      }
    }

    // 3. the settlement feed, from where it was left
    // The cursor is a moment and the feed answers with what came after it. A page can end in the
    // middle of a millisecond, and the exchange's own next cursor then skips the rest of it. So
    // each page is asked for from a millisecond before the last line read, and the lines of that
    // last millisecond already written are passed over: none is missed, none is written twice.
    if (!this.settleCursor) this.settleCursor = settleCursorAt(at - COMBO_SETTLE_BACK_MS);
    for (let page = 0; page < 400; page += 1) {
      const { data, next } = await this.get(`/get-expired-settlement-price?limit=${this.settlePage}&cursor=${encodeURIComponent(this.settleCursor)}`);
      const rows: unknown[] = [];
      let first = Infinity;
      let last = -Infinity;
      for (const r of data as Raw[]) {
        const v = num(r?.v);
        const t = num(r?.t);
        if (typeof r?.i !== "string" || v === null || t === null) continue;
        first = Math.min(first, t);
        last = Math.max(last, t);
        if (t < this.settleSeen.t || (t === this.settleSeen.t && this.settleSeen.ids.has(r.i))) continue;
        if (t > this.settleSeen.t) this.settleSeen = { t, ids: new Set() };
        this.settleSeen.ids.add(r.i);
        rows.push({ i: r.i, v, t });
      }
      this.append("settle", rows);
      count.settled += rows.length;
      if (!data.length || !Number.isFinite(last)) break;
      // a full page of one millisecond: only the exchange's own cursor moves past it
      this.settleCursor = last > first || data.length < this.settlePage ? settleCursorAt(last - 1) : next || settleCursorAt(last);
      writeFileSync(this.path("state"), JSON.stringify({ settleCursor: this.settleCursor }));
      if (data.length < this.settlePage) break;
    }

    // 4. the names of picks not named yet, a game at a time
    // A pick asked for and not in its game's list is asked for again a quarter of an hour on; a
    // pick new to the record is asked for at once, whenever its game was last read.
    const events = new Map<string, string[]>();
    const openPicks = this.openPicks();
    // the last price of a pick no open combo has, and when its name was last asked for, are let go of
    const stillOpen = new Set(openPicks);
    for (const p of this.lastTick.keys()) if (!stillOpen.has(p)) this.lastTick.delete(p);
    for (const p of this.nameMissed.keys()) if (!stillOpen.has(p)) this.nameMissed.delete(p);
    for (const p of openPicks) {
      if (this.named.has(p) || at - (this.nameMissed.get(p) ?? -Infinity) < COMBO_NAMES_RETRY_MS) continue;
      const ev = eventOfContract(p);
      if (!ev) continue;
      const list = events.get(ev);
      if (list) list.push(p);
      else events.set(ev, [p]);
    }
    const names: unknown[] = [];
    await pooled([...events].slice(0, 400), this.concurrency, async ([ev, asked]) => {
      const wanted = new Set(asked);
      for (const p of asked) this.nameMissed.set(p, at);
      try {
        let c = "";
        for (let page = 0; page < 10; page += 1) {
          const { data, next } = await this.get(`/get-instruments?event_symbol=${encodeURIComponent(ev)}&limit=1000${c ? `&cursor=${encodeURIComponent(c)}` : ""}`);
          for (const inst of data as Array<{ symbol?: unknown; display_name?: unknown; event_details?: { metaData?: Raw } }>) {
            if (typeof inst?.symbol !== "string" || !wanted.has(inst.symbol) || this.named.has(inst.symbol)) continue;
            const m = inst.event_details?.metaData ?? {};
            this.named.add(inst.symbol);
            this.nameMissed.delete(inst.symbol);
            names.push({
              i: inst.symbol,
              name: String(inst.display_name ?? ""),
              event: ev,
              league: String(m.LEAGUE ?? ""),
              start: Date.parse(String(m.EVENT_DATE ?? "")) || 0,
              market: String(m.PREDICT_MARKET_TYPE ?? ""),
              kind: String(m.PREDICT_CONTRACT_TYPE ?? ""),
            });
          }
          c = next;
          if (!c || !data.length) break;
        }
      } catch (err) {
        if (!(err instanceof BadArgument)) count.failed += 1;
      }
    });
    this.append("picks", names);
    count.named = names.length;
    this.log(
      `sweep ${new Date(at).toISOString()} open ${count.listed} new ${count.fresh} no-picks-yet ${count.withoutPicks} tapes read ${count.tradesRead} trades ${count.trades} settlements ${count.settled} picks named ${count.named} forgotten ${count.forgotten} failed ${count.failed} in ${Math.round((this.now() - at) / 1000)}s`,
    );
    return count;
  }
}

// ---------------------------------------------------------------------------
// the record read back
// ---------------------------------------------------------------------------

/** "Chargers vs Ravens ; Keaton Mitchell Total Receptions 3+ ; M&T Bank Stadium ; 261117" as "Keaton Mitchell Total Receptions 3+ (Chargers vs Ravens)". */
export function pickWords(displayName: string): string {
  const parts = displayName.split(" ; ").map((x) => x.trim()).filter(Boolean);
  return parts.length >= 2 ? `${parts[1]} (${parts[0]})` : displayName.trim();
}

/** Every line of one kind in a record's directory: the one file of a record kept without days, then each day's. */
async function eachLine(dir: string, kind: ComboKind, each: (row: Raw) => void): Promise<void> {
  for (const file of comboRecordFiles(dir, kind)) await eachComboLine(file, each);
}

/** The directory the keeper writes, as the replay reads it (combosReplay.ts). */
export async function readComboData(dir: string): Promise<ComboData> {
  const data: ComboData = { readings: [], ticks: new Map(), combos: new Map(), trades: new Map(), settled: new Map(), names: new Map() };
  await eachLine(dir, "combos", (r) => {
    if (typeof r.s !== "string" || !Array.isArray(r.picks)) return;
    const legs: ComboLeg[] = (r.picks as unknown[][]).map((p) => ({ symbol: String(p[0]), sell: p[1] === "S" }));
    if (legs.length >= 2) data.combos.set(r.s, legs);
  });
  const seen = new Set<string>();
  await eachLine(dir, "trades", (r) => {
    if (typeof r.s !== "string" || typeof r.d !== "string" || seen.has(r.d)) return;
    const fill: ComboFill = { atMs: Number(r.t), price: priceOfDollars(Number(r.p)), qty: quantityOf(Number(r.q)), sell: r.sell === true };
    if (!Number.isFinite(fill.atMs) || !fill.price || !fill.qty) return;
    seen.add(r.d);
    const list = data.trades.get(r.s);
    if (list) list.push(fill);
    else data.trades.set(r.s, [fill]);
  });
  for (const list of data.trades.values()) list.sort((a, b) => a.atMs - b.atMs);
  await eachLine(dir, "ticks", (r) => {
    const t = Number(r.t);
    // a reading out of order would break every search over them: it is passed over
    if (!Number.isFinite(t) || (data.readings.length && t <= data.readings[data.readings.length - 1])) return;
    const index = data.readings.push(t) - 1;
    for (const [symbol, q] of Object.entries((r.q ?? {}) as Record<string, unknown[]>)) {
      let ticks: PickTicks | undefined = data.ticks.get(symbol);
      if (!ticks) data.ticks.set(symbol, (ticks = { at: [], bid: [], ask: [] }));
      ticks.at.push(index);
      ticks.bid.push(priceOfDollars(Number(q?.[0] ?? 0)));
      ticks.ask.push(priceOfDollars(Number(q?.[1] ?? 0)));
    }
  });
  await eachLine(dir, "settle", (r) => {
    const v = Number(r.v);
    const t = Number(r.t);
    if (typeof r.i !== "string" || data.settled.has(r.i) || !(v >= 0 && v <= 1) || !Number.isFinite(t)) return;
    data.settled.set(r.i, { value: Math.round(v * PAYOUT), atMs: t });
  });
  await eachLine(dir, "picks", (r) => {
    if (typeof r.i !== "string" || data.names.has(r.i)) return;
    const name: PickName = { name: pickWords(String(r.name ?? "")), event: String(r.event ?? ""), league: String(r.league ?? ""), market: String(r.market ?? ""), startMs: Number(r.start) || 0 };
    data.names.set(r.i, name);
  });
  return data;
}

/**
 * The replay as one file that ships with the code: combosSeed/record.json. It is derived:
 * scripts/sportsCombosBuild.ts replays the keeper's directory and writes it. The service only
 * reads it, so the page shows the record as of the last build.
 */
export const COMBO_RECORD_PATH = fileURLToPath(new URL("./combosSeed/record.json", import.meta.url));

/** The shipped replay; null when the file is not there, is not JSON or is of another version. */
export function loadComboRecord(path: string = COMBO_RECORD_PATH): ComboReport | null {
  if (!existsSync(path)) return null;
  try {
    const r = JSON.parse(readFileSync(path, "utf8")) as ComboReport;
    return r && r.v === COMBO_REPLAY_VERSION && typeof r.all?.n === "number" ? r : null;
  } catch {
    return null;
  }
}
