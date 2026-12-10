/**
 * Futures and index ticks from a trading firm's own record, for the replay (replay.ts).
 *
 * The replay's fair price needs the index price at the instant a Kalshi price stood. This
 * service reads the index once a minute, so its own record cannot say what a price under a
 * second old is worth. A firm with an exchange feed can: its ticks, for the same days the
 * stream (stream.ts) recorded Kalshi's books, are what the replay is built to run on.
 *
 * WHAT IS TAKEN IN. A text file, plain or gzip, one row a tick, either CSV with a first line
 * naming the columns or one JSON object a line. A row is a quote (a best bid and a best offer)
 * or a trade (a price, and a size and the side that took when they are given). The reader finds
 * the columns by name and says what it could not read; it guesses nothing. A time with no zone
 * is refused unless the caller says which zone it is in. The exact layout of the firm's file is
 * not known yet: when it is, this reader is the one part to adjust.
 *
 * WHAT IS KEPT. Per day and market, the quotes whose bid or offer price changed and every
 * trade, to the microsecond, as the firm stamped them, from 9:00 AM to 4:15 PM New York: the
 * replay looks at nothing outside the final hour of a contract, and the first settles at 10.
 * A quote that repeats the last bid and offer says nothing about the price and is dropped;
 * nothing else is thinned. Where a file holds two contract months, the one with the most rows
 * that day is kept (the front month). A price of a hundred million or more is read as
 * billionths, the fixed-point form some feeds are stored in.
 *
 * FROM A FUTURE TO THE INDEX. Kalshi settles on the index, not the future. The gap between them
 * is measured each minute as the future at the close of the index's one-minute bar over that
 * bar's close, and the middle of the last GAP_BARS of them is taken off every tick. The gap is
 * carry, which moves by nothing in an hour; what is left is the index printing a second or two
 * behind the future, which the middle of fifteen minutes is not moved by.
 *
 * WITH THE INDEX'S OWN TICKS BESIDE IT. Where the index's own ticks are held for the same day
 * (it prints once a second), the gap is measured against each of them and not against the
 * minute bars: the middle of the last GAP_TICKS, a minute's worth. The estimate is then a
 * minute old and not a quarter of an hour, and owes nothing to how a minute bar was closed.
 *
 * A FUND BESIDE THE INDEX. The trades of the fund that tracks the index (SPY for the S&P 500,
 * QQQ for the Nasdaq 100) can be read the same way in New York hours: they print trade by
 * trade, to the millisecond, and are brought to the index as a future's are. The public tape
 * also carries prints that are not the price of that moment (a trade reported late, one done
 * at an average price), so a print further than ETF_PRINT_MAX from the middle of the
 * ETF_PRINT_OVER prints before it is left out. Nothing after it is looked at to decide.
 *
 * A fund's trade is a check, not the price of choice. Measured on 9 Dec 2026 against the
 * index's own ticks, the fund's price brought to the index sat a middle 0.22 points from the
 * S&P 500's tick of the same moment and 1.3 from the Nasdaq 100's: about what each index moves
 * in two seconds, and no nearer to the index a second or two later. So the index's own tick,
 * a second old at the most, is the better price, and it is the one used when both are held.
 *
 * Nothing here is public market data of ours to pass on: the ticks are the firm's, or a data
 * vendor's under its own terms.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { etToUtcMs } from "./contracts";
import type { MinuteIndex } from "./minutes";

export type TickMarket = "sp500" | "nasdaq100";
export type TickSource = "future" | "etf" | "index";
/** best first: what a replay is priced off when more than one kind is held for a day */
export const TICK_SOURCES: readonly TickSource[] = ["future", "index", "etf"];
export const TICK_MARKETS: readonly TickMarket[] = ["sp500", "nasdaq100"];

/** one-minute bars whose gap to the future is averaged, by the middle one */
export const GAP_BARS = 15;
/** the same against the index's own ticks, where they are held: a minute of them at one a second */
export const GAP_TICKS = 60;
/** a future's or a fund's price older than this at an index tick gives no gap for that tick */
const GAP_TICK_MAX_AGE_MS = 5_000;
/** a fund's print this far, as a share of the price, from the middle of the ETF_PRINT_OVER before it is not the price of that moment */
export const ETF_PRINT_MAX = 0.0002;
export const ETF_PRINT_OVER = 9;
/** the least a fund's price is known to: half a cent, half the narrowest spread its market quotes */
const ETF_HALF_SPREAD = 0.005;
/** a future's quote older than this at the close of a bar gives no gap for that bar */
const GAP_MAX_AGE_MS = 60_000;
/** rows kept from one file at the most: a day of both futures is well under it */
export const TICKS_MAX_ROWS = 6_000_000;
const KEEP_MS = 45 * 86_400_000;

/* ---- reading a file ---- */

/** Which market and what kind of price a symbol is; null when it is not the index, its future or the fund that tracks it. */
export function marketOfSymbol(raw: string): { market: TickMarket; source: TickSource } | null {
  const s = raw
    .trim()
    .toUpperCase()
    .replace(/^[/@$]/, "")
    .replace(/^I:/, "");
  if (/^(\^?GSPC|SPX|\.?INX|SP500)$/.test(s)) return { market: "sp500", source: "index" };
  if (/^(\^?NDX|NASDAQ100)$/.test(s)) return { market: "nasdaq100", source: "index" };
  const month = "(?:[FGHJKMNQUVXZ]\\d{1,4})?(?:[._ -][A-Z0-9._ -]*)?";
  if (new RegExp(`^M?ES${month}$`).test(s)) return { market: "sp500", source: "future" };
  if (new RegExp(`^M?NQ${month}$`).test(s)) return { market: "nasdaq100", source: "future" };
  if (s === "SPY") return { market: "sp500", source: "etf" };
  if (s === "QQQ") return { market: "nasdaq100", source: "etf" };
  return null;
}

const ISO = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:[.,](\d{1,9}))?\s*(Z|UTC|[+-]\d\d:?\d\d)?$/i;

/**
 * A tick's time in milliseconds since 1970, with a fraction for what is finer. A bare number is
 * read by its length: seconds, milliseconds, microseconds or nanoseconds. A written time needs
 * its zone, or `assume` to say which it is in. Null when it cannot be read.
 */
export function parseTickTime(raw: string, assume?: "utc" | "newyork"): number | null {
  const s = raw.trim().replace(/^"|"$/g, "");
  if (/^\d+(\.\d+)?$/.test(s)) {
    const whole = s.split(".")[0].length;
    if (whole <= 11) return Number(s) * 1000;
    if (whole <= 14) return Number(s);
    // microseconds and nanoseconds are past what a number holds exactly: cut to microseconds first
    const digits = s.split(".")[0];
    const micros = whole <= 17 ? BigInt(digits) : BigInt(digits) / 1000n;
    return Number(micros / 1000n) + Number(micros % 1000n) / 1000;
  }
  const m = ISO.exec(s);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, frac, zone] = m;
  const part = frac ? Number(`0.${frac}`) * 1000 : 0;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss));
  if (zone) {
    if (/^(Z|UTC)$/i.test(zone)) return wall + part;
    const sign = zone[0] === "-" ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    return wall - sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000 + part;
  }
  if (assume === "utc") return wall + part;
  if (assume === "newyork") return etToUtcMs(Number(y), Number(mo), Number(d), Number(hh), Number(mm)) + Number(ss) * 1000 + part;
  return null;
}

const COLUMNS: Record<string, readonly string[]> = {
  // the exchange's own time first: it is the one to match against Kalshi's
  time: ["tsevent", "exchangetime", "exchtime", "transacttime", "timestamp", "time", "datetime", "ts", "tsrecv", "recvtime", "t"],
  date: ["date"],
  symbol: ["symbol", "rawsymbol", "instrument", "contract", "ticker", "sym", "product"],
  bid: ["bid", "bidpx", "bidprice", "bidpx00", "bidpx0", "bestbid"],
  ask: ["ask", "askpx", "askprice", "askpx00", "askpx0", "bestask", "offer", "offerpx", "bestoffer"],
  price: ["price", "last", "lastprice", "tradeprice", "tradepx", "px", "fillprice"],
  size: ["size", "qty", "quantity", "lastsize", "lastqty", "tradesize", "volume"],
  side: ["side", "aggressor", "aggressorside", "takerside"],
  type: ["type", "kind", "action", "event", "recordtype", "msgtype"],
};
const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");
/** a price as written; one of a hundred million or more is in billionths */
const px = (raw: string | undefined): number => {
  const v = Number(raw);
  return v >= 1e8 ? v / 1e9 : v;
};

export interface TickDay {
  day: string;
  market: TickMarket;
  source: TickSource;
  symbol: string;
  /** quotes whose bid or offer changed: when (ms), bid, offer */
  qt: Float64Array;
  bid: Float64Array;
  ask: Float64Array;
  /** trades: when (ms), price, size (0 when not given), side that took (1 bought, -1 sold, 0 not given) */
  tt: Float64Array;
  price: Float64Array;
  size: Float64Array;
  side: Int8Array;
}

export interface TickRead {
  rows: number;
  quotes: number;
  trades: number;
  /** quotes dropped because the bid and offer were the ones before */
  unchanged: number;
  /** rows outside 9:00 AM to 4:15 PM New York, which the replay never looks at */
  outside: number;
  skipped: number;
  /** the first few reasons a row was skipped */
  reasons: string[];
  /** set when nothing could be read at all, or the file was cut off at the limit */
  problem: string | null;
  days: TickDay[];
}

interface Held {
  day: string;
  market: TickMarket;
  source: TickSource;
  symbol: string;
  q: number[];
  t: number[];
  lastBid: number;
  lastAsk: number;
}

/**
 * Reads a tick file a line at a time. `market` and `source` say what the rows are when the file
 * has no symbol column; `assume` says the zone of times written without one.
 */
export class TickParser {
  private cols: Record<string, number> | null = null;
  private delimiter = ",";
  private json = false;
  private started = false;
  private readonly held = new Map<string, Held>();
  private readonly out: TickRead = { rows: 0, quotes: 0, trades: 0, unchanged: 0, outside: 0, skipped: 0, reasons: [], problem: null, days: [] };
  private kept = 0;
  private readonly hours = new Map<string, [number, number]>();

  constructor(private readonly opts: { market?: TickMarket; source?: TickSource; assume?: "utc" | "newyork" } = {}) {}

  private readonly said = new Set<string>();

  /** A row passed over: each kind of reason is kept once, with the first row that gave it. */
  private skip(why: string, kind = why): void {
    this.out.skipped += 1;
    if (this.said.size >= 5 || this.said.has(kind)) return;
    this.said.add(kind);
    this.out.reasons.push(why);
  }

  private header(line: string): void {
    this.started = true;
    if (line.trimStart().startsWith("{")) {
      this.json = true;
      return;
    }
    this.delimiter = [",", "\t", ";", "|"].map((d) => [d, line.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
    const names = line.split(this.delimiter).map(plain);
    const cols: Record<string, number> = {};
    for (const [field, known] of Object.entries(COLUMNS)) {
      for (const name of known) {
        const at = names.indexOf(name);
        if (at >= 0) {
          cols[field] = at;
          break;
        }
      }
    }
    if (cols.time === undefined) this.out.problem = "the first line must name the columns, and one of them must be the time (time, timestamp, ts_event, ...)";
    else if (cols.price === undefined && (cols.bid === undefined || cols.ask === undefined)) this.out.problem = "no price column was found: a quote needs bid and ask, a trade needs price";
    else if (cols.symbol === undefined && !(this.opts.market && this.opts.source)) this.out.problem = "the file has no symbol column: say what it holds with market=sp500|nasdaq100 and source=future|etf|index";
    this.cols = cols;
  }

  /** One line of the file. */
  line(text: string): void {
    if (this.out.problem) return;
    const line = text.replace(/\r$/, "");
    if (!line.trim()) return;
    if (!this.started) {
      this.header(line);
      if (!this.json) return;
    }
    this.out.rows += 1;
    let get: (field: string) => string | undefined;
    if (this.json) {
      let doc: Record<string, unknown>;
      try {
        doc = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return this.skip("a line is not JSON");
      }
      const byName = new Map(Object.entries(doc).map(([k, v]) => [plain(k), v] as const));
      get = (field) => {
        for (const name of COLUMNS[field]) {
          const v = byName.get(name);
          if (v !== undefined && v !== null && v !== "") return String(v);
        }
        return undefined;
      };
    } else {
      const cells = line.split(this.delimiter);
      const cols = this.cols as Record<string, number>;
      get = (field) => {
        const v = cols[field] === undefined ? undefined : cells[cols[field]]?.trim().replace(/^"|"$/g, "");
        return v === "" ? undefined : v;
      };
    }
    const rawTime = get("time");
    if (rawTime === undefined) return this.skip("a row has no time");
    const date = get("date");
    const ms = parseTickTime(date && !/\d{4}-\d\d-\d\d/.test(rawTime) ? `${date} ${rawTime}` : rawTime, this.opts.assume);
    if (ms === null || !(ms > 946_684_800_000)) return this.skip(`a time could not be read (${rawTime.slice(0, 40)}): epoch seconds, milliseconds, microseconds or nanoseconds, or a written time with its zone; for times with no zone say assume=utc or assume=newyork`, "time");
    const symbol = get("symbol");
    const what = symbol !== undefined ? marketOfSymbol(symbol) : this.opts.market && this.opts.source ? { market: this.opts.market, source: this.opts.source } : null;
    if (!what) return this.skip(symbol !== undefined ? `a symbol is not the index, its future or its fund (${symbol.slice(0, 20)})` : "a row has no symbol", "symbol");
    const day = new Date(ms).toISOString().slice(0, 10);
    let hours = this.hours.get(day);
    if (!hours) {
      const [y, mo, d] = day.split("-").map(Number);
      hours = [etToUtcMs(y, mo, d, 9, 0), etToUtcMs(y, mo, d, 16, 15)];
      this.hours.set(day, hours);
    }
    if (ms < hours[0] || ms > hours[1]) {
      this.out.outside += 1;
      return;
    }
    const type = (get("type") ?? "").toLowerCase();
    const bid = px(get("bid"));
    const ask = px(get("ask"));
    const price = px(get("price"));
    const isTrade = /^(t|trade|fill|f)$/.test(type) || !(bid > 0 && ask > 0);
    const key = `${day}|${what.market}|${what.source}|${symbol ?? ""}`;
    let h = this.held.get(key);
    if (!h) {
      h = { day, ...what, symbol: symbol ?? "", q: [], t: [], lastBid: NaN, lastAsk: NaN };
      this.held.set(key, h);
    }
    if (isTrade) {
      if (!(price > 0)) return this.skip("a row has neither a bid and an ask nor a price");
      const side = (get("side") ?? "").toLowerCase();
      h.t.push(ms, price, Number(get("size")) > 0 ? Number(get("size")) : 0, /^(b|buy|bid|1)$/.test(side) ? 1 : /^(s|sell|a|ask|-1|2)$/.test(side) ? -1 : 0);
      this.out.trades += 1;
    } else {
      if (ask < bid) return this.skip("a quote's offer is under its bid");
      if (bid === h.lastBid && ask === h.lastAsk) {
        this.out.unchanged += 1;
        return;
      }
      h.lastBid = bid;
      h.lastAsk = ask;
      h.q.push(ms, bid, ask);
      this.out.quotes += 1;
    }
    this.kept += 1;
    if (this.kept >= TICKS_MAX_ROWS) this.out.problem = `the file holds more than ${TICKS_MAX_ROWS.toLocaleString("en-US")} quotes and trades: send one day at a time`;
  }

  /** True once nothing more will be read. */
  get stopped(): boolean {
    return this.out.problem !== null;
  }

  /** What was read: one entry per day and market, the contract month with the most rows that day. */
  finish(): TickRead {
    if (!this.started && !this.out.problem) this.out.problem = "the file is empty";
    const best = new Map<string, Held>();
    for (const h of this.held.values()) {
      const key = `${h.day}|${h.market}|${h.source}`;
      const had = best.get(key);
      if (!had || h.q.length / 3 + h.t.length / 4 > had.q.length / 3 + had.t.length / 4) best.set(key, h);
    }
    const sortedBy = (flat: number[], width: number): number[] => {
      let ordered = true;
      for (let i = width; i < flat.length; i += width) {
        if (flat[i] < flat[i - width]) {
          ordered = false;
          break;
        }
      }
      if (ordered) return flat;
      const order = Array.from({ length: flat.length / width }, (_, i) => i).sort((a, b) => flat[a * width] - flat[b * width] || a - b);
      const out: number[] = new Array(flat.length);
      order.forEach((from, to) => {
        for (let k = 0; k < width; k += 1) out[to * width + k] = flat[from * width + k];
      });
      return out;
    };
    this.out.days = [...best.values()]
      .sort((a, b) => (a.day + a.market + a.source < b.day + b.market + b.source ? -1 : 1))
      .map((h) => {
        const q = sortedBy(h.q, 3);
        const t = sortedBy(h.t, 4);
        const nq = q.length / 3;
        const nt = t.length / 4;
        const d: TickDay = { day: h.day, market: h.market, source: h.source, symbol: h.symbol, qt: new Float64Array(nq), bid: new Float64Array(nq), ask: new Float64Array(nq), tt: new Float64Array(nt), price: new Float64Array(nt), size: new Float64Array(nt), side: new Int8Array(nt) };
        for (let i = 0; i < nq; i += 1) {
          d.qt[i] = q[i * 3];
          d.bid[i] = q[i * 3 + 1];
          d.ask[i] = q[i * 3 + 2];
        }
        for (let i = 0; i < nt; i += 1) {
          d.tt[i] = t[i * 4];
          d.price[i] = t[i * 4 + 1];
          d.size[i] = t[i * 4 + 2];
          d.side[i] = t[i * 4 + 3];
        }
        return d;
      });
    if (!this.out.days.length && !this.out.problem) this.out.problem = this.out.reasons[0] ?? (this.out.outside ? "every row is outside 9:00 AM to 4:15 PM New York: check the zone of the times" : "no quote or trade could be read");
    return this.out;
  }
}

/** A whole file's text read at once: for the command line and the tests. */
export function parseTicks(text: string, opts: ConstructorParameters<typeof TickParser>[0] = {}): TickRead {
  const p = new TickParser(opts);
  for (const line of text.split("\n")) {
    if (p.stopped) break;
    p.line(line);
  }
  return p.finish();
}

/* ---- the store ---- */

export interface TickFile {
  day: string;
  market: TickMarket;
  source: TickSource;
  symbol: string;
  quotes: number;
  trades: number;
  /** the first and the last tick */
  from: string | null;
  to: string | null;
  bytes: number;
}

const FILE = /^ticks-(sp500|nasdaq100)-(future|etf|index)-(\d{4}-\d\d-\d\d)\.(bin\.gz|json)$/;

/**
 * Tick days on disk, one file per day, market and kind of price, with a few lines beside each
 * saying what it holds, so a list does not have to open the ticks. A day sent again replaces
 * the one before.
 */
export class TickStore {
  constructor(readonly dir: string) {}

  private path(day: string, market: TickMarket, source: TickSource): string {
    return join(this.dir, `ticks-${market}-${source}-${day}.bin.gz`);
  }

  put(d: TickDay): void {
    mkdirSync(this.dir, { recursive: true });
    const head = { v: 1, day: d.day, market: d.market, source: d.source, symbol: d.symbol, quotes: d.qt.length, trades: d.tt.length, from: null as string | null, to: null as string | null };
    const first = Math.min(d.qt[0] ?? Infinity, d.tt[0] ?? Infinity);
    const last = Math.max(d.qt[d.qt.length - 1] ?? -Infinity, d.tt[d.tt.length - 1] ?? -Infinity);
    if (Number.isFinite(first)) head.from = new Date(first).toISOString();
    if (Number.isFinite(last)) head.to = new Date(last).toISOString();
    const bytes = (a: Float64Array | Int8Array): Buffer => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    const path = this.path(d.day, d.market, d.source);
    const packed = gzipSync(Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), bytes(d.qt), bytes(d.bid), bytes(d.ask), bytes(d.tt), bytes(d.price), bytes(d.size), bytes(d.side)]));
    writeFileSync(path, packed);
    writeFileSync(path.replace(/\.bin\.gz$/, ".json"), JSON.stringify({ ...head, bytes: packed.length }));
  }

  /** How many tick days are held, without opening one. */
  count(): number {
    try {
      return readdirSync(this.dir).filter((name) => name.endsWith(".bin.gz") && FILE.test(name)).length;
    } catch {
      return 0;
    }
  }

  private read(path: string, headOnly: boolean): { head: Omit<TickFile, "bytes">; day: TickDay | null } | null {
    try {
      const raw = gunzipSync(readFileSync(path));
      const nl = raw.indexOf(10);
      const head = JSON.parse(raw.subarray(0, nl).toString("utf8")) as Omit<TickFile, "bytes">;
      if (headOnly) return { head, day: null };
      let at = nl + 1;
      const doubles = (n: number): Float64Array => {
        const out = new Float64Array(n);
        Buffer.from(out.buffer).set(raw.subarray(at, at + n * 8));
        at += n * 8;
        return out;
      };
      const day: TickDay = { day: head.day, market: head.market, source: head.source, symbol: head.symbol, qt: doubles(head.quotes), bid: doubles(head.quotes), ask: doubles(head.quotes), tt: doubles(head.trades), price: doubles(head.trades), size: doubles(head.trades), side: new Int8Array(head.trades) };
      Buffer.from(day.side.buffer).set(raw.subarray(at, at + head.trades));
      return { head, day };
    } catch {
      return null;
    }
  }

  /** One day of one market: the future's ticks when they are there, then the index's own, then the fund's; or the one kind asked for. */
  load(day: string, market: TickMarket, only?: TickSource): TickDay | null {
    for (const source of only ? [only] : TICK_SOURCES) {
      const path = this.path(day, market, source);
      if (existsSync(path)) return this.read(path, false)?.day ?? null;
    }
    return null;
  }

  /** Whether any tick file is held for a day. */
  has(day: string): boolean {
    return TICK_MARKETS.some((m) => TICK_SOURCES.some((source) => existsSync(this.path(day, m, source))));
  }

  list(): TickFile[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const out: TickFile[] = [];
    for (const name of names.sort()) {
      if (!name.endsWith(".bin.gz") || !FILE.test(name)) continue;
      const path = join(this.dir, name);
      try {
        const head = JSON.parse(readFileSync(path.replace(/\.bin\.gz$/, ".json"), "utf8")) as TickFile;
        if (typeof head.day === "string" && typeof head.quotes === "number") {
          out.push({ day: head.day, market: head.market, source: head.source, symbol: head.symbol, quotes: head.quotes, trades: head.trades, from: head.from, to: head.to, bytes: statSync(path).size });
          continue;
        }
      } catch {
        // no lines beside it: the ticks say what they are
      }
      const got = this.read(path, true);
      if (got) out.push({ day: got.head.day, market: got.head.market, source: got.head.source, symbol: got.head.symbol, quotes: got.head.quotes, trades: got.head.trades, from: got.head.from, to: got.head.to, bytes: statSync(path).size });
    }
    return out;
  }

  /** Files older than 45 days are removed. */
  prune(nowMs: number): void {
    try {
      for (const name of readdirSync(this.dir)) {
        const m = FILE.exec(name);
        if (m && nowMs - Date.parse(`${m[3]}T00:00:00Z`) > KEEP_MS) unlinkSync(join(this.dir, name));
      }
    } catch {
      // nothing to prune
    }
  }
}

/* ---- a day of ticks as index prices ---- */

/** What moves the price in a replay: every change of the best bid or offer, or every trade. */
export type TickTrigger = "quotes" | "trades";

/**
 * Index prices in time order: when (ms), the price, and how far either side of it the index
 * may be for the future's own spread alone, as a share of the price (half the spread).
 */
export interface PriceSeries {
  t: Float64Array;
  p: Float64Array;
  u: Float64Array;
  source: TickSource;
  symbol: string;
}

/** The newest entry of `t` at or before `ms`; -1 when there is none. */
export function lastAt(t: Float64Array, ms: number): number {
  let lo = 0;
  let hi = t.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= ms) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return at;
}

/**
 * The future (or the fund) over the index, as a log ratio: at each of the index's own ticks when
 * `own` holds them for the day, otherwise at the close of each one-minute index bar. `over` is
 * how many of them the middle is taken of.
 */
function gapsOf(d: TickDay, bars: MinuteIndex | undefined, own?: TickDay | null): { closes: number[]; gaps: number[]; over: number } {
  const closes: number[] = [];
  const gaps: number[] = [];
  // the future at that moment: its quote when the file has quotes, its last trade otherwise
  const ft = d.qt.length ? d.qt : d.tt;
  const fp = (i: number): number => (d.qt.length ? (d.bid[i] + d.ask[i]) / 2 : d.price[i]);
  if (own && own.source === "index" && own.day === d.day && own.market === d.market && (own.qt.length || own.tt.length)) {
    const it = own.qt.length ? own.qt : own.tt;
    const ip = (i: number): number => (own.qt.length ? (own.bid[i] + own.ask[i]) / 2 : own.price[i]);
    for (let i = 0; i < it.length; i += 1) {
      const at = lastAt(ft, it[i]);
      if (at < 0 || it[i] - ft[at] > GAP_TICK_MAX_AGE_MS || !(ip(i) > 0)) continue;
      closes.push(it[i]);
      gaps.push(Math.log(fp(at) / ip(i)));
    }
    if (closes.length) return { closes, gaps, over: GAP_TICKS };
  }
  if (!bars) return { closes, gaps, over: GAP_BARS };
  const from = Date.parse(`${d.day}T00:00:00Z`);
  for (let i = 0; i < bars.bars.t.length; i += 1) {
    const close = bars.bars.t[i] + 60_000;
    if (close < from) continue;
    if (close >= from + 86_400_000) break;
    const at = lastAt(ft, close);
    if (at < 0 || close - ft[at] > GAP_MAX_AGE_MS) continue;
    closes.push(close);
    gaps.push(Math.log(fp(at) / bars.bars.c[i]));
  }
  return { closes, gaps, over: GAP_BARS };
}

/**
 * A check on a day of ticks against the index's own one-minute bars: how many bars had a tick
 * to set beside them, the middle gap between the two in percent, and how closely the ticks'
 * minute moves follow the index's (a correlation: near 1 when both are the same market on the
 * same clock). A future sits within a percent or so of its index; a gap far from that says the
 * prices or the symbol are not what they were taken for, and moves that do not match say the
 * clock is not (times in another zone). It cannot see a clock that is seconds off.
 */
export function gapCheck(d: TickDay, bars: MinuteIndex | undefined): { bars: number; medianPct: number | null; moveMatch: number | null } {
  const { closes, gaps } = gapsOf(d, bars);
  if (!gaps.length || !bars) return { bars: 0, medianPct: null, moveMatch: null };
  const sorted = [...gaps].sort((a, b) => a - b);
  // minute moves of the index and of the ticks over the same minutes: ln(tick) = ln(index) + gap
  const closeAt = new Map<number, number>();
  for (let i = 0; i < bars.bars.t.length; i += 1) closeAt.set(bars.bars.t[i] + 60_000, Math.log(bars.bars.c[i]));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i] - closes[i - 1] !== 60_000) continue;
    const x = (closeAt.get(closes[i]) as number) - (closeAt.get(closes[i - 1]) as number);
    xs.push(x);
    ys.push(x + gaps[i] - gaps[i - 1]);
  }
  let match: number | null = null;
  if (xs.length >= 20) {
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < xs.length; i += 1) {
      sxy += (xs[i] - mx) * (ys[i] - my);
      sxx += (xs[i] - mx) ** 2;
      syy += (ys[i] - my) ** 2;
    }
    match = sxx > 0 && syy > 0 ? Math.round((sxy / Math.sqrt(sxx * syy)) * 1000) / 1000 : null;
  }
  return { bars: gaps.length, medianPct: Math.round((Math.exp(sorted[Math.floor((sorted.length - 1) / 2)]) - 1) * 1e6) / 1e4, moveMatch: match };
}

/**
 * A day's ticks as index prices. An index's own ticks are used as they are. A future's or a
 * fund's are brought to the index by the gap measured at each of the index's own ticks when
 * `own` holds them (the middle of the last GAP_TICKS), otherwise at the close of each
 * one-minute index bar (the middle of the last GAP_BARS), known at the tick's own time. A tick
 * before the first gap is known is left out, and so is a fund's print that is not the price of
 * its moment (ETF_PRINT_MAX). Null when the day has no tick of the kind asked for.
 *
 * A quote is its middle, and the index is known from it to half its spread either way. A trade
 * prints at the bid or the offer, so it is known to half the spread quoted at that moment; in
 * a file of trades alone, to half the smallest step between two of its prices.
 */
export function indexSeries(d: TickDay, trigger: TickTrigger, bars: MinuteIndex | undefined, own?: TickDay | null): PriceSeries | null {
  const t = trigger === "quotes" ? d.qt : d.tt;
  if (!t.length) return null;
  const raw = (i: number): number => (trigger === "quotes" ? (d.bid[i] + d.ask[i]) / 2 : d.price[i]);
  let step = Infinity;
  if (trigger === "trades" && !d.qt.length) {
    for (let i = 1; i < d.price.length; i += 1) {
      const move = Math.abs(d.price[i] - d.price[i - 1]);
      if (move > 0 && move < step) step = move;
    }
  }
  const halfSpread = (i: number): number => {
    if (trigger === "quotes") return (d.ask[i] - d.bid[i]) / 2;
    const at = lastAt(d.qt, t[i]);
    const half = at >= 0 ? (d.ask[at] - d.bid[at]) / 2 : Number.isFinite(step) ? step / 2 : 0;
    return d.source === "etf" ? Math.max(half, ETF_HALF_SPREAD) : half;
  };
  if (d.source === "index") {
    const p = new Float64Array(t.length);
    const u = new Float64Array(t.length);
    for (let i = 0; i < t.length; i += 1) {
      p[i] = raw(i);
      u[i] = halfSpread(i) / p[i];
    }
    return { t, p, u, source: d.source, symbol: d.symbol };
  }
  const { closes, gaps, over } = gapsOf(d, bars, own);
  if (!closes.length) return null;
  const outT: number[] = [];
  const outP: number[] = [];
  const outU: number[] = [];
  let known = -1;
  let gap = 0;
  // a fund's trades: the last few prints, to tell one that is not the price of its moment
  const sift = d.source === "etf" && trigger === "trades";
  const recent: number[] = [];
  for (let i = 0; i < t.length; i += 1) {
    if (sift) {
      const full = recent.length >= ETF_PRINT_OVER;
      const middle = full ? [...recent].sort((a, b) => a - b)[(ETF_PRINT_OVER - 1) >> 1] : 0;
      recent.push(raw(i));
      if (recent.length > ETF_PRINT_OVER) recent.shift();
      if (full && Math.abs(Math.log(raw(i) / middle)) > ETF_PRINT_MAX) continue;
    }
    let moved = false;
    while (known + 1 < closes.length && closes[known + 1] <= t[i]) {
      known += 1;
      moved = true;
    }
    if (known < 0) continue;
    if (moved) {
      const window = gaps.slice(Math.max(0, known - over + 1), known + 1).sort((a, b) => a - b);
      gap = window[Math.floor((window.length - 1) / 2)];
    }
    outT.push(t[i]);
    outP.push(raw(i) * Math.exp(-gap));
    outU.push(halfSpread(i) / raw(i));
  }
  return outT.length ? { t: Float64Array.from(outT), p: Float64Array.from(outP), u: Float64Array.from(outU), source: d.source, symbol: d.symbol } : null;
}

/** The tick days of a replay as index prices, one day held at a time. */
export class TickBook {
  private readonly held = new Map<string, PriceSeries | null>();

  constructor(
    readonly store: TickStore,
    private readonly bars: Map<TickMarket | string, MinuteIndex>,
    /** the one kind of tick to price off; the best one held when not said */
    private readonly only?: TickSource,
  ) {}

  series(market: string, day: string, trigger: TickTrigger): PriceSeries | null {
    if (market !== "sp500" && market !== "nasdaq100") return null;
    const key = `${market}|${day}|${trigger}`;
    if (this.held.has(key)) return this.held.get(key) ?? null;
    const d = this.store.load(day, market, this.only);
    // the index's own ticks, where they are held beside a future's or a fund's, are what its gap is measured against
    const s = d ? indexSeries(d, trigger, this.bars.get(market), d.source === "index" ? null : this.store.load(day, market, "index")) : null;
    if (this.held.size >= 4) this.held.delete(this.held.keys().next().value as string);
    this.held.set(key, s);
    return s;
  }
}
