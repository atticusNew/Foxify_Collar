/**
 * THE COMBOS KEEPER, RUN: the keeper of Crypto.com's combo record (combosRecord.ts) kept going
 * on its two clocks, tidied once an hour, and able to say how it is doing. Used by the command
 * line (scripts/sportsCombosRecord.ts) and by the small service that keeps the record with no
 * hours missing (scripts/sportsCombosKeeperService.ts).
 *
 * Also the two routes that service answers, to a caller holding its key in the x-combos-key
 * header (GET only; with no key set, or a short one, nothing is answered):
 *   /combos-record            the files kept, with their sizes, and the keeper's status
 *   /combos-record/<file>     one of those files, as it lies on the disk
 * That is how the record is copied off to be replayed (scripts/sportsCombosBuild.ts): the
 * replay holds the whole record in memory, which the keeper's machine does not have.
 *
 * The record is public market data. The key is there so that nobody else can make the service
 * send hundreds of megabytes.
 */

import { timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { ComboRecorder, comboRecordSize, compressClosedDays, trimComboRecord, type SweepCount } from "./combosRecord";

export interface ComboKeeperSettings {
  dir: string;
  /** seconds between readings of the picks' bids and offers */
  tickSec: number;
  /** seconds between sweeps of the list, the tapes and the settlement feed */
  restSec: number;
  /** requests in flight at once */
  concurrency: number;
  /** a file a day, a day that is over compressed, a start that reads back the last two days only */
  daily: boolean;
  /** with `daily`: the directory is kept under this by removing the oldest days; 0 removes nothing */
  budgetMb: number;
  /** the keeper stops when the process holds more memory than this, to be started again from its files; 0 never */
  maxRssMb: number;
  /** stop after this long; 0 never */
  hours: number;
}

export interface ComboKeeperStatus {
  pid: number;
  startedAt: string;
  at: string;
  lastTick: null | { at: string; picks: number; changed: number; failed: number };
  lastSweep: null | ({ at: string; seconds: number } & SweepCount);
  ticks: number;
  sweeps: number;
  tickErrors: number;
  sweepErrors: number;
  /** what the keeper holds in memory: open combos, their trades, picks with a last price */
  held: { combos: number; trades: number; picks: number };
  rssMb: number;
  heapMb: number;
  /** the directory: megabytes on disk, the days it has files of, and the days removed to keep it under its budget */
  diskMb: number;
  days: string[];
  removedDays: string[];
}

/**
 * With a file a day, the most tapes one sweep reads. A start on a Saturday night found 66,000
 * tapes not read yet (21 November 2026); read in one sweep they held the settlement feed and
 * the picks' names up for a quarter of an hour.
 */
export const COMBO_TAPES_PER_SWEEP = 4_000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const mb = (bytes: number): number => Math.round(bytes / 1_048_576);

export interface ComboKeeperDeps {
  log?: (line: string) => void;
  /** what stopping for memory does: by default the process ends with code 3, and whatever runs it starts it again */
  exit?: (code: number) => void;
  recorder?: ComboRecorder;
  memory?: () => { rss: number; heapUsed: number };
  now?: () => number;
}

export class ComboKeeper {
  readonly settings: ComboKeeperSettings;
  private readonly rec: ComboRecorder;
  private readonly log: (line: string) => void;
  private readonly exit: (code: number) => void;
  private readonly memory: () => { rss: number; heapUsed: number };
  private readonly now: () => number;
  private readonly state: ComboKeeperStatus;
  private stopped = false;

  constructor(settings: ComboKeeperSettings, deps: ComboKeeperDeps = {}) {
    this.settings = settings;
    this.log = deps.log ?? (() => undefined);
    this.exit = deps.exit ?? ((code) => process.exit(code));
    this.memory = deps.memory ?? (() => process.memoryUsage());
    this.now = deps.now ?? Date.now;
    this.rec = deps.recorder ?? new ComboRecorder({ dir: settings.dir, log: this.log, daily: settings.daily, concurrency: settings.concurrency, tapesPerSweep: settings.daily ? COMBO_TAPES_PER_SWEEP : undefined });
    this.state = { pid: process.pid, startedAt: new Date(this.now()).toISOString(), at: "", lastTick: null, lastSweep: null, ticks: 0, sweeps: 0, tickErrors: 0, sweepErrors: 0, held: this.rec.held(), rssMb: 0, heapMb: 0, diskMb: 0, days: [], removedDays: [] };
  }

  /** How the keeper is doing, as of its last reading or sweep. */
  status(): ComboKeeperStatus {
    return { ...this.state, days: [...this.state.days], removedDays: [...this.state.removedDays] };
  }

  /** Brings the status up to date, writes it beside the record, and stops the keeper when it holds too much memory. */
  report(): void {
    const m = this.memory();
    this.state.at = new Date(this.now()).toISOString();
    this.state.held = this.rec.held();
    this.state.rssMb = mb(m.rss);
    this.state.heapMb = mb(m.heapUsed);
    if (this.settings.daily) {
      try {
        writeFileSync(join(this.settings.dir, "keeper.json.part"), JSON.stringify(this.state));
        renameSync(join(this.settings.dir, "keeper.json.part"), join(this.settings.dir, "keeper.json"));
      } catch {
        // the status is a courtesy: the record does not wait on it
      }
    }
    if (this.settings.maxRssMb > 0 && this.state.rssMb > this.settings.maxRssMb) {
      this.log(`holding ${this.state.rssMb} MB, over the ${this.settings.maxRssMb} MB allowed: stopping, to be started again from the files`);
      this.stopped = true;
      this.exit(3);
    }
  }

  /** The days that are over compressed, and the oldest removed when the directory is over its budget. */
  async tidy(): Promise<void> {
    if (!this.settings.daily) return;
    try {
      const packed = await compressClosedDays(this.settings.dir, this.now());
      if (packed.length) this.log(`compressed ${packed.join(", ")}`);
      if (this.settings.budgetMb > 0) {
        const removed = trimComboRecord(this.settings.dir, this.settings.budgetMb * 1_048_576, this.now());
        if (removed.length) {
          this.state.removedDays.push(...removed);
          this.log(`over ${this.settings.budgetMb} MB: removed the days ${removed.join(", ")}`);
        }
      }
      const size = comboRecordSize(this.settings.dir);
      this.state.diskMb = mb(size.bytes);
      this.state.days = size.days;
    } catch (err) {
      this.log(`tidy failed: ${(err as Error).message}`);
    }
  }

  /** One sweep, counted. */
  async sweepOnce(): Promise<void> {
    const started = this.now();
    try {
      const count = await this.rec.sweep();
      this.state.sweeps += 1;
      this.state.lastSweep = { at: new Date(started).toISOString(), seconds: Math.round((this.now() - started) / 1000), ...count };
    } catch (err) {
      this.state.sweepErrors += 1;
      this.log(`sweep failed: ${(err as Error).message}`);
    }
    this.report();
  }

  /** One reading of the picks' books, counted. */
  async tickOnce(): Promise<void> {
    const started = this.now();
    try {
      const t = await this.rec.tick();
      this.state.ticks += 1;
      this.state.lastTick = { at: new Date(started).toISOString(), ...t };
      this.log(`tick ${new Date(started).toISOString()} picks ${t.picks} changed ${t.changed} failed ${t.failed} in ${Math.round((this.now() - started) / 100) / 10}s`);
    } catch (err) {
      this.state.tickErrors += 1;
      this.log(`tick failed: ${(err as Error).message}`);
    }
    this.report();
  }

  stop(): void {
    this.stopped = true;
  }

  /** Reads back what an earlier run wrote, then keeps the record until stopped. */
  async run(): Promise<void> {
    const s = this.settings;
    const until = s.hours > 0 ? this.now() + s.hours * 3_600_000 : Infinity;
    const going = (): boolean => !this.stopped && this.now() < until;
    await this.rec.load();
    this.log(`keeping the record in ${s.dir}${s.daily ? ", a file a day" : ""}`);
    this.report();
    await this.tidy();
    const tidying = setInterval(() => void this.tidy(), 3_600_000);
    tidying.unref();
    const sweeps = (async () => {
      while (going()) {
        const errors = this.state.sweepErrors;
        await this.sweepOnce();
        await sleep(this.state.sweepErrors > errors ? Math.max(5_000, s.restSec * 1000) : s.restSec * 1000);
      }
    })();
    const ticks = (async () => {
      while (going()) {
        const started = this.now();
        await this.tickOnce();
        await sleep(Math.max(1_000, s.tickSec * 1000 - (this.now() - started)));
      }
    })();
    await Promise.all([sweeps, ticks]);
    clearInterval(tidying);
  }
}

// ---------------------------------------------------------------------------
// the service's settings and its two routes
// ---------------------------------------------------------------------------

const within = (raw: string | undefined, fallback: number, low: number, high: number): number => {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : fallback;
};

/** A key shorter than this is not one: the routes stay shut. */
export const COMBOS_KEY_MIN = 24;

export interface ComboKeeperServiceConfig extends ComboKeeperSettings {
  /** what a caller sends to read the record; empty when none is set or the one set is too short to be one */
  key: string;
}

/** The service's settings from its environment, each number held within what a small machine can take. */
export function comboKeeperServiceConfig(env: NodeJS.ProcessEnv): ComboKeeperServiceConfig {
  const key = (env.COMBOS_KEEPER_KEY ?? "").trim();
  return {
    dir: (env.COMBOS_KEEPER_DIR ?? "").trim() || "/var/data/combos-record",
    key: key.length >= COMBOS_KEY_MIN ? key : "",
    tickSec: within(env.COMBOS_KEEPER_TICK_SEC, 60, 30, 240),
    restSec: within(env.COMBOS_KEEPER_REST_SEC, 30, 10, 600),
    concurrency: within(env.COMBOS_KEEPER_CONCURRENCY, 8, 1, 12),
    daily: true,
    budgetMb: within(env.COMBOS_KEEPER_BUDGET_MB, 1_500, 100, 100_000),
    maxRssMb: within(env.COMBOS_KEEPER_MAX_RSS_MB, 440, 150, 8_000),
    hours: 0,
  };
}

/** The files the routes will send: a day's file of the record, the feed's cursor, the keeper's status. Nothing with a slash in it. */
export const COMBOS_FILE_NAME = /^(?:(?:combos|trades|ticks|settle|picks)-\d{4}-\d{2}-\d{2}\.jsonl(?:\.gz)?|(?:combos|trades|ticks|settle|picks)\.jsonl|state\.json|keeper\.json)$/;

function keyed(req: IncomingMessage, key: string): boolean {
  const sent = req.headers["x-combos-key"];
  if (!key || typeof sent !== "string") return false;
  const a = Buffer.from(sent);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The record's two routes. Returns false when the address is not one of them, so the service
 * carries on with its own. Anything wrong with the request (no key set, a wrong key, a method
 * other than GET, a name that is not a file of the record) is the same plain 404.
 */
export function comboRecordRoute(req: IncomingMessage, res: ServerResponse, pathname: string, opts: { dir: string; key: string; status?: () => unknown; now?: () => number }): boolean {
  if (pathname !== "/combos-record" && !pathname.startsWith("/combos-record/")) return false;
  const none = (): boolean => {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end("not found");
    return true;
  };
  if (req.method !== "GET" || !keyed(req, opts.key)) return none();
  if (pathname === "/combos-record") {
    const files: Array<{ name: string; bytes: number; modified: string }> = [];
    try {
      for (const name of readdirSync(opts.dir).sort()) {
        if (!COMBOS_FILE_NAME.test(name)) continue;
        const st = statSync(join(opts.dir, name));
        files.push({ name, bytes: st.size, modified: new Date(st.mtimeMs).toISOString() });
      }
    } catch {
      // no directory yet: no files
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ at: new Date((opts.now ?? Date.now)()).toISOString(), keeper: opts.status ? opts.status() : null, files }));
    return true;
  }
  const name = pathname.slice("/combos-record/".length);
  if (!COMBOS_FILE_NAME.test(name)) return none();
  const path = join(opts.dir, name);
  if (!existsSync(path)) return none();
  const size = statSync(path).size;
  res.writeHead(200, { "content-type": name.endsWith(".gz") ? "application/gzip" : name.endsWith(".json") ? "application/json; charset=utf-8" : "application/x-ndjson; charset=utf-8", "content-length": size, "cache-control": "no-store" });
  if (size === 0) {
    res.end();
    return true;
  }
  // the day's own file is still being written: what is sent is what was there when it was asked for
  createReadStream(path, { start: 0, end: size - 1 })
    .on("error", () => res.destroy())
    .pipe(res);
  return true;
}

/**
 * Whether the record is being kept right now, for the health line: a reading in the last five
 * minutes (the replay takes a longer wait than that as a break). Before the first reading it
 * is "starting" for five minutes.
 */
export function keeping(status: ComboKeeperStatus, nowMs: number): "keeping" | "keeping, some reads failing" | "starting" | "not keeping" {
  const last = status.lastTick ? Date.parse(status.lastTick.at) : NaN;
  if (Number.isFinite(last) && nowMs - last <= 5 * 60_000) return status.lastTick && status.lastTick.failed > 0 ? "keeping, some reads failing" : "keeping";
  return nowMs - Date.parse(status.startedAt) <= 5 * 60_000 ? "starting" : "not keeping";
}
