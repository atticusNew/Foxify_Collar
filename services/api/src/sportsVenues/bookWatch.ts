/**
 * THE PRICE SOURCE of the standing engine, and the fine record of the bids it sees.
 *
 * The engine needs one thing from a venue: the best bid of each contract it is watching, as
 * often as it can have it. `PriceSource` is that and nothing more, so the feed can be changed
 * without touching the engine: a poll today, the venue's own stream when a partner gives it.
 *
 * `PolledBooks` reads Crypto.com's public book (GET /get-book, no key: cryptocom.ts) for every
 * contract on its list, every few seconds. Read 16 November 2026: one read answers in about a
 * tenth of a second and sixteen contracts are read side by side every three seconds without a
 * refusal. The exchange's public stream (wss://stream.crypto.com/fcm/v1/market) opens, and its
 * "book" and "ticker" channels did not take these contracts' symbols; the channel names for
 * them are not published where this could read them. A partner's key or the exchange's word
 * gives the stream; until then the poll is the feed.
 *
 * A venue that refuses (HTTP 429) or stops answering slows the poll, doubling the wait up to a
 * minute; a clean pass brings it back. A contract the venue no longer knows (HTTP 400) is
 * dropped from the list and said so.
 *
 * `FineRecord` keeps what the poll sees of the games in play: one line per change of the best
 * bid or ask, `<event>.fine.jsonl`, beside the trade tape and not read by the replay. The tape
 * has a book reading a minute; a limit's hold time can only be tuned on bids seconds apart.
 *   ["f",side,ms,bid,bidQty,ask,askQty]   side "a" or "h"; prices in hundredths of a cent,
 *                                         sizes in hundredths of a contract; 0 for an empty side
 *
 * Read-only: public market data, nothing here can place an order.
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { cryptocomBestLevel, cryptocomHost, type CryptocomBook } from "./cryptocom";
import { priceOf, quantityOf } from "./lockMath";
import type { Side } from "./types";

export interface BookTick {
  symbol: string;
  /** when it was read here, ms */
  t: number;
  /** hundredths of a cent and hundredths of a contract; 0 when that side of the book is empty */
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
}

export interface PriceSource {
  /** what the feed is, in words, for /healthz and the page */
  readonly name: string;
  start(onTick: (tick: BookTick) => void, onGone?: (symbol: string) => void): void;
  stop(): void;
  /** the contracts to read from now on */
  watch(symbols: Iterable<string>): void;
  health(): Record<string, unknown>;
}

export const POLL_MIN_MS = 1_000;
export const POLL_MAX_MS = 60_000;
export const POLL_SIDE_BY_SIDE = 6;

export interface PolledBooksOptions {
  everyMs?: number;
  host?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export class PolledBooks implements PriceSource {
  readonly name: string;
  private readonly baseMs: number;
  private waitMs: number;
  private readonly host: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private symbols: string[] = [];
  private onTick: (tick: BookTick) => void = () => {};
  private onGone: (symbol: string) => void = () => {};
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private busy = false;
  private passes = 0;
  private reads = 0;
  private failed = 0;
  private lastPassMs = 0;
  private lastPassTookMs = 0;
  private lastError = "";

  constructor(opts: PolledBooksOptions = {}) {
    this.baseMs = Math.min(POLL_MAX_MS, Math.max(POLL_MIN_MS, Math.round(opts.everyMs ?? 5_000)));
    this.waitMs = this.baseMs;
    this.host = opts.host ?? cryptocomHost();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.name = `Crypto.com's public book, read every ${this.baseMs / 1000}s`;
  }

  watch(symbols: Iterable<string>): void {
    this.symbols = [...new Set(symbols)];
  }

  start(onTick: (tick: BookTick) => void, onGone?: (symbol: string) => void): void {
    this.onTick = onTick;
    this.onGone = onGone ?? (() => {});
    this.running = true;
    const loop = (): void => {
      if (!this.running) return;
      void this.pass().finally(() => {
        if (!this.running) return;
        this.timer = setTimeout(loop, Math.max(0, this.waitMs - this.lastPassTookMs));
        // the host's own server keeps the process alive; a feed alone must not
        this.timer.unref();
      });
    };
    loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async read(symbol: string): Promise<"ok" | "gone" | "slow" | "failed"> {
    try {
      const res = await this.fetchImpl(`${this.host}/get-book?instrument_name=${encodeURIComponent(symbol)}&depth=1`, { headers: { accept: "application/json", "user-agent": "atticus-event-demo" }, signal: AbortSignal.timeout(8_000) });
      if (res.status === 400) return "gone";
      if (res.status === 429) return "slow";
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { code?: number; result?: { data?: CryptocomBook[] } };
      if (body.code !== 0 || !Array.isArray(body.result?.data)) throw new Error(`code ${String(body.code)}`);
      const book = body.result.data[0] ?? {};
      const bid = cryptocomBestLevel(book.bids, "bid");
      const ask = cryptocomBestLevel(book.asks, "ask");
      this.onTick({ symbol, t: this.now(), bid: bid ? priceOf(bid.cents) : 0, bidQty: bid ? quantityOf(bid.shares) : 0, ask: ask ? priceOf(ask.cents) : 0, askQty: ask ? quantityOf(ask.shares) : 0 });
      return "ok";
    } catch (err) {
      this.lastError = `${symbol}: ${(err as Error).message.slice(0, 120)}`;
      return "failed";
    }
  }

  /** One pass over the list. Never overlaps itself and never throws. */
  async pass(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const t0 = this.now();
    try {
      const queue = [...this.symbols];
      let slow = false;
      let bad = 0;
      const worker = async (): Promise<void> => {
        for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
          const r = await this.read(s);
          this.reads += 1;
          if (r === "gone") {
            this.symbols = this.symbols.filter((x) => x !== s);
            this.onGone(s);
          } else if (r === "slow") slow = true;
          else if (r === "failed") bad += 1;
          if (r !== "ok") this.failed += 1;
        }
      };
      const n = queue.length;
      await Promise.all(Array.from({ length: Math.min(POLL_SIDE_BY_SIDE, n) }, worker));
      // refused, or nothing answered: wait twice as long; a clean pass halves it back
      if (slow || (n > 0 && bad === n)) this.waitMs = Math.min(POLL_MAX_MS, this.waitMs * 2);
      else if (bad === 0) this.waitMs = Math.max(this.baseMs, Math.round(this.waitMs / 2));
      if (n > 0 && bad === 0 && !slow) this.lastError = "";
    } finally {
      this.passes += 1;
      this.lastPassMs = this.now();
      this.lastPassTookMs = this.lastPassMs - t0;
      this.busy = false;
    }
  }

  health(): Record<string, unknown> {
    return {
      feed: this.name,
      contracts: this.symbols.length,
      everySec: this.waitMs / 1000,
      ...(this.waitMs !== this.baseMs ? { slowedFromSec: this.baseMs / 1000 } : {}),
      passes: this.passes,
      reads: this.reads,
      failed: this.failed,
      lastPassAt: this.lastPassMs ? new Date(this.lastPassMs).toISOString() : null,
      lastPassTookMs: this.lastPassTookMs,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// the fine record
// ---------------------------------------------------------------------------

export type FineLine = ["f", "a" | "h", number, number, number, number, number];
const FINE_FILE = /^[A-Za-z0-9._-]+\.fine\.jsonl$/;
const safeEvent = (event: string): boolean => /^[A-Za-z0-9._-]+$/.test(event);

export class FineRecord {
  private readonly last = new Map<string, string>();
  private lines = 0;
  private made = false;

  constructor(
    private readonly dir: string,
    private readonly guard: (what: string, write: () => void) => boolean = (_what, write) => {
      write();
      return true;
    },
  ) {}

  /** A reading of one side of a game: written when the best bid or ask is not what was last written. */
  add(event: string, side: Side, tick: BookTick): void {
    if (!safeEvent(event)) return;
    const seen = `${tick.bid}|${tick.bidQty}|${tick.ask}|${tick.askQty}`;
    const key = `${event}|${side}`;
    if (this.last.get(key) === seen) return;
    const line: FineLine = ["f", side === "away" ? "a" : "h", tick.t, tick.bid, tick.bidQty, tick.ask, tick.askQty];
    const ok = this.guard(`fine/${event}.fine.jsonl`, () => {
      if (!this.made) {
        mkdirSync(this.dir, { recursive: true });
        this.made = true;
      }
      appendFileSync(join(this.dir, `${event}.fine.jsonl`), `${JSON.stringify(line)}\n`);
    });
    if (ok) {
      this.last.set(key, seen);
      this.lines += 1;
    }
  }

  /** A game no longer in play: its last reading is forgotten. */
  forget(event: string): void {
    this.last.delete(`${event}|away`);
    this.last.delete(`${event}|home`);
  }

  /** Files not written for `keepDays` are removed; 0 keeps everything. Returns how many went. */
  prune(keepDays: number, nowMs = Date.now()): number {
    if (!(keepDays > 0) || !existsSync(this.dir)) return 0;
    let gone = 0;
    for (const name of readdirSync(this.dir)) {
      if (!FINE_FILE.test(name)) continue;
      const path = join(this.dir, name);
      try {
        if (nowMs - statSync(path).mtimeMs > keepDays * 86_400_000 && this.guard(`fine/${name}`, () => unlinkSync(path))) gone += 1;
      } catch {
        // looked at again on the next pass
      }
    }
    return gone;
  }

  health(): Record<string, unknown> {
    let files = 0;
    try {
      files = existsSync(this.dir) ? readdirSync(this.dir).filter((n) => FINE_FILE.test(n)).length : 0;
    } catch {
      // the count is for the page only
    }
    return { files, linesThisRun: this.lines };
  }
}
