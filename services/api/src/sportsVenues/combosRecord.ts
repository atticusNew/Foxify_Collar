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
 */

import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { COMBO_REPLAY_VERSION, type ComboData, type ComboFill, type ComboLeg, type ComboReport, type PickName, type PickTicks } from "./combosReplay";
import { BadArgument, cryptocomHost, getResult } from "./cryptocom";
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

  /** combos written down, with the picks of each */
  private readonly combos = new Map<string, string[]>();
  /** open at the last sweep */
  private listed = new Set<string>();
  /** what a combo's ticker said of its tape (contracts traded, last price) when its trades were last read */
  private readonly tapeAt = new Map<string, string>();
  private readonly tradeIds = new Set<string>();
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
    mkdirSync(this.dir, { recursive: true });
  }

  private path(name: keyof typeof COMBO_FILES): string {
    return join(this.dir, COMBO_FILES[name]);
  }

  private append(name: keyof typeof COMBO_FILES, rows: unknown[]): void {
    if (rows.length) appendFileSync(this.path(name), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  }

  private async lines(name: keyof typeof COMBO_FILES, each: (row: Raw) => void): Promise<void> {
    if (!existsSync(this.path(name))) return;
    const rl = createInterface({ input: createReadStream(this.path(name)), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      try {
        each(JSON.parse(line) as Raw);
      } catch {
        // a line cut short by a stop: the fact is read again from the exchange
      }
    }
  }

  /** Reads back what an earlier run wrote, so nothing is written twice. */
  async load(): Promise<void> {
    await this.lines("combos", (r) => {
      if (typeof r.s === "string" && Array.isArray(r.picks)) this.combos.set(r.s, (r.picks as unknown[][]).map((p) => String(p[0])));
    });
    await this.lines("trades", (r) => {
      if (typeof r.d === "string") this.tradeIds.add(r.d);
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
    const count: SweepCount = { listed: 0, fresh: 0, withoutPicks: 0, tradesRead: 0, trades: 0, settled: 0, named: 0, failed: 0 };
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
    const trades: unknown[] = [];
    await pooled(moved, this.concurrency, async ({ symbol, t }) => {
      try {
        const rows = await this.readTrades(symbol);
        count.tradesRead += 1;
        for (const r of rows) {
          if (this.tradeIds.has(r.id)) continue;
          this.tradeIds.add(r.id);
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
    count.trades = trades.length;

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
    for (const p of this.openPicks()) {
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
      `sweep ${new Date(at).toISOString()} open ${count.listed} new ${count.fresh} no-picks-yet ${count.withoutPicks} tapes read ${count.tradesRead} trades ${count.trades} settlements ${count.settled} picks named ${count.named} failed ${count.failed} in ${Math.round((this.now() - at) / 1000)}s`,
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

async function eachLine(path: string, each: (row: Raw) => void): Promise<void> {
  if (!existsSync(path)) return;
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    try {
      each(JSON.parse(line) as Raw);
    } catch {
      // a line cut short by a stop
    }
  }
}

/** The directory the keeper writes, as the replay reads it (combosReplay.ts). */
export async function readComboData(dir: string): Promise<ComboData> {
  const data: ComboData = { readings: [], ticks: new Map(), combos: new Map(), trades: new Map(), settled: new Map(), names: new Map() };
  await eachLine(join(dir, COMBO_FILES.combos), (r) => {
    if (typeof r.s !== "string" || !Array.isArray(r.picks)) return;
    const legs: ComboLeg[] = (r.picks as unknown[][]).map((p) => ({ symbol: String(p[0]), sell: p[1] === "S" }));
    if (legs.length >= 2) data.combos.set(r.s, legs);
  });
  const seen = new Set<string>();
  await eachLine(join(dir, COMBO_FILES.trades), (r) => {
    if (typeof r.s !== "string" || typeof r.d !== "string" || seen.has(r.d)) return;
    const fill: ComboFill = { atMs: Number(r.t), price: priceOfDollars(Number(r.p)), qty: quantityOf(Number(r.q)), sell: r.sell === true };
    if (!Number.isFinite(fill.atMs) || !fill.price || !fill.qty) return;
    seen.add(r.d);
    const list = data.trades.get(r.s);
    if (list) list.push(fill);
    else data.trades.set(r.s, [fill]);
  });
  for (const list of data.trades.values()) list.sort((a, b) => a.atMs - b.atMs);
  await eachLine(join(dir, COMBO_FILES.ticks), (r) => {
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
  await eachLine(join(dir, COMBO_FILES.settle), (r) => {
    const v = Number(r.v);
    const t = Number(r.t);
    if (typeof r.i !== "string" || data.settled.has(r.i) || !(v >= 0 && v <= 1) || !Number.isFinite(t)) return;
    data.settled.set(r.i, { value: Math.round(v * PAYOUT), atMs: t });
  });
  await eachLine(join(dir, COMBO_FILES.picks), (r) => {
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
