/**
 * Grading: the stored fair prices against what Kalshi settled.
 *
 * The page shows a fair price and a band beside every Kalshi price. Whether that fair price is
 * any good is a question only the settlements answer, and this is where it is asked. It reads
 * the ladder lines the collector stores (collector.ts, storedReading) and, for every ladder
 * that has since settled, Kalshi's own result for each contract. Then, over the rows that had
 * a fair price on a reading that was graded:
 *
 *   Calibration   of the rows we priced near 30 cents, did about 30 in 100 pay?
 *   Against Kalshi  the squared error of our fair price and of Kalshi's own middle price on
 *                 the same rows (lower is better), and the difference between the two. Only
 *                 where Kalshi's book is tight: the middle of a wide book is not a price.
 *   Who was right  where the two disagreed, how much of the disagreement the settlement
 *                 gave to us: 1 is all of it, 0 is none (Kalshi's middle was the better
 *                 price and our gap to it was noise), below 0 is worse than none.
 *   The list      every contract the page listed outside its band, taken once at the listed
 *                 price when it was first listed, held to settlement, after Kalshi's taker
 *                 fee: cents a contract, and how often it paid. Cut by market, by the time
 *                 left to the close when it was listed, and by the size listed.
 *   Fills         a trader's own fills, when they are handed in (GradeOptions.fills), held to
 *                 settlement the same way and cut the same way. A fill is real and the list
 *                 is paper; they are never added together.
 *
 * HOW SURE. Rows of one ladder are one bet seen many times: the brackets of a ladder share one
 * settlement, and readings five minutes apart are nearly the same reading. So every error
 * here is worked out over ladders, not rows (a ladder is one cluster), and each figure says how
 * many ladders stand behind it. Ladders that settle the same day still lean on the same
 * market move, so the true error is wider than the one given. A handful of ladders proves
 * nothing either way, and the page says so in place of a verdict.
 *
 * WHAT IT ASKS OF KALSHI. One GET of the public listing for each ladder that has settled, once:
 * the answers are kept in `settled.jsonl` beside the day files and never asked for again.
 * Nothing here places an order or holds a key.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { kalshiBase } from "../../eventCollar/kalshiPublic";
import { takerFeeCents } from "../analytics";
import { listDayFiles, readLines, readablePath, utcDay } from "../dayFiles";
import { ASSETS } from "./contracts";
import { MIN_QTY } from "./model";
import { READER_NAME } from "./prices";
import { GRADE_MAX_PRICE_AGE_SEC, GRADE_MIN_SECONDS } from "./report";
import type { AssetId, Tenor } from "./types";

const LADDERS = "ladders";
const SETTLED_FILE = "settled.jsonl";
/** Kalshi posts a result a few minutes after the close; a ladder is asked for once this long has passed */
export const SETTLE_WAIT_MS = 10 * 60_000;
/** a ladder with no result this long after it should have settled is not asked for again */
const GIVE_UP_MS = 3 * 86_400_000;
/** results asked for in one build at the most; the rest wait for the next */
export const RESULTS_PER_BUILD = 400;
/** Kalshi's taker fee coefficient, used for a line stored before the fee was stored with it */
const FEE_FALLBACK = 0.07;
/**
 * Kalshi's middle price is only a price where its book is this tight, cents. Measured before
 * the New York open on 30 November 2026: the hourly ladders past the next one stood about 10
 * bid, 90 offered, and the middle of that says nothing about what Kalshi thought. Set against
 * a book like that any fair price looks good, so those rows are kept out of the comparison.
 */
export const KALSHI_TIGHT_CENTS = 10;
/** under this many ladders a figure is given with no reading of what it means */
export const FEW_LADDERS = 30;

/* ---- what Kalshi settled ---- */

export interface EventResult {
  e: string;
  /** the value the ladder settled on, when Kalshi gives one */
  value: number | null;
  /** by the part of the ticker after the event: 1 paid, 0 did not */
  rows: Record<string, 0 | 1>;
  /** set when Kalshi never listed a result: kept so it is not asked for again */
  none?: true;
}

interface SettledMarket {
  ticker?: string;
  result?: string;
  expiration_value?: string | number;
}

/** One settled ladder off Kalshi's public listing; null when it lists no result yet. Throws when the listing does not answer. */
export async function readEventResult(event: string, opts: { fetchImpl?: typeof fetch; timeoutMs?: number; pauseMs?: number } = {}): Promise<EventResult | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const rows: Record<string, 0 | 1> = {};
  let value: number | null = null;
  let cursor = "";
  for (let page = 0; page < 6; page += 1) {
    const url = `${kalshiBase()}/markets?event_ticker=${encodeURIComponent(event)}&status=settled&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const ask = (): Promise<Response> => fetchImpl(url, { headers: { accept: "application/json", "user-agent": READER_NAME }, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    let res = await ask();
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, opts.pauseMs ?? 1000));
      res = await ask();
    }
    if (!res.ok) throw new Error(`Kalshi answered ${res.status} for the settled ${event} contracts`);
    const data = (await res.json()) as { markets?: SettledMarket[]; cursor?: string };
    for (const m of data.markets ?? []) {
      const t = String(m.ticker ?? "");
      if (!t.startsWith(`${event}-`) || (m.result !== "yes" && m.result !== "no")) continue;
      rows[t.slice(event.length + 1)] = m.result === "yes" ? 1 : 0;
      const v = Number(m.expiration_value);
      if (value === null && Number.isFinite(v) && v > 0) value = v;
    }
    cursor = data.cursor ?? "";
    if (!cursor || !(data.markets ?? []).length) break;
  }
  return Object.keys(rows).length ? { e: event, value, rows } : null;
}

/** The results already read, kept on disk, and the reader for the ones that are not. */
export class ResultBook {
  private readonly known = new Map<string, EventResult>();
  private readonly path: string;
  private loaded = false;

  constructor(
    private readonly dir: string,
    private readonly opts: { fetchImpl?: typeof fetch; pauseMs?: number; writeImpl?: (path: string, data: string) => void } = {},
  ) {
    this.path = join(dir, SETTLED_FILE);
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.path)) return;
    for (const line of readFileSync(this.path, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as EventResult;
        if (typeof r.e === "string" && r.rows && typeof r.rows === "object") this.known.set(r.e, r);
      } catch {
        // a torn line is skipped; the ladder is asked for again
      }
    }
  }

  get(event: string): EventResult | null {
    this.load();
    const r = this.known.get(event);
    return r && !r.none ? r : null;
  }

  private keep(r: EventResult): void {
    this.known.set(r.e, r);
    try {
      if (this.opts.writeImpl) this.opts.writeImpl(this.path, `${JSON.stringify(r)}\n`);
      else {
        mkdirSync(this.dir, { recursive: true });
        appendFileSync(this.path, `${JSON.stringify(r)}\n`);
      }
    } catch {
      // kept in memory for this run; asked for again after a restart
    }
  }

  /**
   * Ask Kalshi for the ladders in `events` that should have settled and have no result kept.
   * One at a time, with a pause between, and no more than RESULTS_PER_BUILD: the rest wait.
   */
  async fill(events: Map<string, number>, nowMs: number, progress?: (words: string) => void): Promise<{ asked: number; read: number; notYet: number; failed: number; left: number; error?: string }> {
    this.load();
    const due = [...events].filter(([e, settleMs]) => !this.known.has(e) && nowMs - settleMs >= SETTLE_WAIT_MS).sort((a, b) => a[1] - b[1]);
    const out = { asked: 0, read: 0, notYet: 0, failed: 0, left: Math.max(0, due.length - RESULTS_PER_BUILD) } as { asked: number; read: number; notYet: number; failed: number; left: number; error?: string };
    for (const [event, settleMs] of due.slice(0, RESULTS_PER_BUILD)) {
      out.asked += 1;
      progress?.(`Index contracts: reading Kalshi's result for ${event} (${out.asked} of ${Math.min(due.length, RESULTS_PER_BUILD)})`);
      try {
        const r = await readEventResult(event, { fetchImpl: this.opts.fetchImpl, pauseMs: this.opts.pauseMs });
        if (r) {
          this.keep(r);
          out.read += 1;
        } else if (nowMs - settleMs > GIVE_UP_MS) this.keep({ e: event, value: null, rows: {}, none: true });
        else out.notYet += 1;
      } catch (err) {
        out.failed += 1;
        out.error = (err as Error).message.slice(0, 160);
        // the listing is not answering: what is left waits for the next build
        if (out.failed >= 3) {
          out.left += due.slice(0, RESULTS_PER_BUILD).length - out.asked;
          break;
        }
      }
      if (this.opts.pauseMs !== 0) await new Promise((r) => setTimeout(r, this.opts.pauseMs ?? 120));
    }
    return out;
  }
}

/* ---- the stored lines ---- */

/** a ninth entry on a ladder priced with the minute swing (minutes.ts): what the option swing gave the row, cents */
type StoredRow = [string, number, number, number, number, number | null, number | null, number | null, (number | null)?];
interface StoredLadder {
  e: string;
  s: string;
  rows: StoredRow[];
  /** 1 when the reading graded this ladder, 0 when it showed it and did not; absent on lines stored before 30 November 2026 */
  g?: 0 | 1;
  fee?: number;
  /** "m" when the fair prices are from the minute swing */
  sw?: string;
}
interface StoredMarket {
  id: string;
  price: { printedAt?: string } | null;
  options: { asOf?: string } | string;
}
interface StoredLine {
  at: string;
  markets?: StoredMarket[];
  ladders?: StoredLadder[];
  outside?: Array<[string, "buy" | "sell", number, number, number, 0 | 1]>;
}

const SERIES = new Map<string, { asset: AssetId; name: string; tenor: Tenor }>(ASSETS.flatMap((a) => a.series.map((s) => [s.ticker, { asset: a.id, name: a.name, tenor: s.tenor }] as const)));

/** The market and the kind of ladder an event ticker belongs to; null for one this page does not read. */
export function seriesOf(event: string): { asset: AssetId; name: string; tenor: Tenor } | null {
  return SERIES.get(event.split("-")[0]) ?? null;
}

export const TIME_LEFT = ["5 to 15 minutes", "15 to 60 minutes", "1 to 6 hours", "6 to 24 hours", "over a day"] as const;
export function timeLeftOf(sec: number): (typeof TIME_LEFT)[number] {
  if (sec < 900) return TIME_LEFT[0];
  if (sec < 3600) return TIME_LEFT[1];
  if (sec < 6 * 3600) return TIME_LEFT[2];
  if (sec < 24 * 3600) return TIME_LEFT[3];
  return TIME_LEFT[4];
}

/** Order sizes, contracts: the size listed at the price for a contract on the list, the size filled for a fill. */
export const ORDER_SIZES = ["under 100", "100 to 499", "500 to 1,999", "2,000 or more"] as const;
export function orderSizeOf(qty: number): (typeof ORDER_SIZES)[number] {
  if (qty < 100) return ORDER_SIZES[0];
  if (qty < 500) return ORDER_SIZES[1];
  if (qty < 2000) return ORDER_SIZES[2];
  return ORDER_SIZES[3];
}

/** Fair price buckets, cents: the low end of each, and 100. */
export const FAIR_EDGES = [0, 2, 5, 10, 20, 35, 50, 65, 80, 90, 95, 98, 100] as const;

/* ---- the sums ---- */

interface PerEvent {
  n: number;
  /** sum of (fair − result)² − (Kalshi − result)² */
  d: number;
  sxz: number;
  sxx: number;
}

class CutSum {
  rows = 0;
  bf = 0;
  bk = 0;
  inside = 0;
  readonly events = new Map<string, PerEvent>();

  add(event: string, p: number, m: number, y: number, inBand: boolean): void {
    const ef = (p - y) ** 2;
    const ek = (m - y) ** 2;
    this.rows += 1;
    this.bf += ef;
    this.bk += ek;
    if (inBand) this.inside += 1;
    let e = this.events.get(event);
    if (!e) {
      e = { n: 0, d: 0, sxz: 0, sxx: 0 };
      this.events.set(event, e);
    }
    e.n += 1;
    e.d += ef - ek;
    e.sxz += (p - m) * (y - m);
    e.sxx += (p - m) ** 2;
  }
}

export interface GradeCut {
  /** rows with a fair price, a Kalshi book no wider than KALSHI_TIGHT_CENTS and a result */
  rows: number;
  /** ladders those rows belong to: what the errors are worked out over */
  ladders: number;
  /** mean squared error of the fair price and of Kalshi's middle price, in probability squared; lower is better */
  brierFair: number | null;
  brierKalshi: number | null;
  /** brierFair − brierKalshi: under 0 the fair price was the closer one. `se` is over ladders; null with fewer than two */
  brierDiff: { mean: number; se: number | null } | null;
  /** the share of the gap between the fair price and Kalshi's middle that the settlement gave to the fair price: 1 all of it, 0 none */
  slope: { beta: number; se: number | null } | null;
  /** the share of rows whose Kalshi middle sat inside the fair band */
  kalshiInsideBand: number | null;
}

export interface SwingCut {
  rows: number;
  ladders: number;
  brierMinute: number;
  brierOption: number;
  brierKalshi: number;
  minuteLessOption: { mean: number; se: number | null };
  minuteLessKalshi: { mean: number; se: number | null };
}

const r4 = (v: number): number => Math.round(v * 10_000) / 10_000;
const r6 = (v: number): number => Math.round(v * 1_000_000) / 1_000_000;

function cutOf(c: CutSum): GradeCut {
  const g = c.events.size;
  if (!c.rows) return { rows: 0, ladders: 0, brierFair: null, brierKalshi: null, brierDiff: null, slope: null, kalshiInsideBand: null };
  const scale = g > 1 ? g / (g - 1) : 0;
  const mean = (c.bf - c.bk) / c.rows;
  let dev = 0;
  let sxz = 0;
  let sxx = 0;
  for (const e of c.events.values()) {
    dev += (e.d - mean * e.n) ** 2;
    sxz += e.sxz;
    sxx += e.sxx;
  }
  const beta = sxx > 1e-9 ? sxz / sxx : null;
  let score = 0;
  if (beta !== null) for (const e of c.events.values()) score += (e.sxz - beta * e.sxx) ** 2;
  return {
    rows: c.rows,
    ladders: g,
    brierFair: r6(c.bf / c.rows),
    brierKalshi: r6(c.bk / c.rows),
    brierDiff: { mean: r6(mean), se: g > 1 ? r6(Math.sqrt(scale * dev) / c.rows) : null },
    slope: beta === null ? null : { beta: r4(beta), se: g > 1 ? r4(Math.sqrt(scale * score) / sxx) : null },
    kalshiInsideBand: r4(c.inside / c.rows),
  };
}

export interface CalibrationRow {
  /** fair price from, up to (cents) */
  from: number;
  to: number;
  rows: number;
  ladders: number;
  /** the mean fair price in the bucket, and the share that paid, in cents on the dollar */
  meanFairCents: number | null;
  paidCents: number | null;
  /** Kalshi's mean middle price on the rows of the bucket whose book was tight enough to have one */
  meanKalshiCents: number | null;
}

interface FlagSum {
  trades: number;
  wins: number;
  profit: number;
  pastBand: number;
  atSizeDollars: number;
  events: Map<string, { n: number; p: number }>;
}
const emptyFlag = (): FlagSum => ({ trades: 0, wins: 0, profit: 0, pastBand: 0, atSizeDollars: 0, events: new Map() });

export interface FlaggedCut {
  /** contracts listed outside their band, each counted once when first listed, on ladders that have settled */
  trades: number;
  ladders: number;
  /** the share that made money after the fee */
  won: number | null;
  /** cents a contract after Kalshi's taker fee, held to settlement, and its error over ladders */
  meanCents: number | null;
  seCents: number | null;
  /** how far outside the band the listed price stood, on average, cents: what the list said was there */
  meanOutsideBandCents: number | null;
  /** the same trades at the whole size listed, dollars: a sum over sizes that were on the book at one instant, not money that could all be taken */
  atListedSizeDollars: number;
}

function flagOf(f: FlagSum): FlaggedCut {
  const g = f.events.size;
  if (!f.trades) return { trades: 0, ladders: 0, won: null, meanCents: null, seCents: null, meanOutsideBandCents: null, atListedSizeDollars: 0 };
  const mean = f.profit / f.trades;
  let dev = 0;
  for (const e of f.events.values()) dev += (e.p - mean * e.n) ** 2;
  return {
    trades: f.trades,
    ladders: g,
    won: r4(f.wins / f.trades),
    meanCents: Math.round(mean * 100) / 100,
    seCents: g > 1 ? Math.round((Math.sqrt((g / (g - 1)) * dev) / f.trades) * 100) / 100 : null,
    meanOutsideBandCents: Math.round((f.pastBand / f.trades) * 100) / 100,
    atListedSizeDollars: Math.round(f.atSizeDollars * 100) / 100,
  };
}

export interface IndexGrade {
  builtAt: string;
  days: number;
  fromDay: string;
  toDay: string;
  tookMs: number;
  /** stored readings read, the first and the last */
  readings: number;
  firstAt: string | null;
  lastAt: string | null;
  /** ladders seen on those readings: with a result, due and not yet read, not yet settled */
  ladders: { seen: number; settled: number; waiting: number; open: number };
  results: { asked: number; read: number; notYet: number; failed: number; left: number; error?: string };
  /** rows with a fair price and a result, on readings that graded their ladder; and the rows left out because the reading did not */
  rowsPriced: number;
  rowsNotGraded: number;
  /** priced rows left out of the comparison with Kalshi's middle: its book was wider than KALSHI_TIGHT_CENTS, or had one side only */
  rowsWideBook: number;
  /** how many readings said for themselves whether a ladder was graded; the rest are worked out from the ages stored with them */
  readingsGradedInferred: number;
  all: GradeCut;
  byMarket: Array<{ id: AssetId; name: string } & GradeCut>;
  byTenor: Array<{ tenor: Tenor } & GradeCut>;
  byTimeLeft: Array<{ timeLeft: string } & GradeCut>;
  /** by the UTC day the ladder settled */
  byDay: Array<{ day: string } & GradeCut>;
  calibration: CalibrationRow[];
  /**
   * The two swings on the same rows: the contracts priced with the minute swing (minutes.ts), where
   * the option swing's price for the row was stored beside it and Kalshi's book was tight. Null
   * when no such row has settled. Under 0 in `minuteLessOption` the minute swing was the closer one.
   */
  swings: SwingCut | null;
  flagged: {
    all: FlaggedCut;
    buy: FlaggedCut;
    sell: FlaggedCut;
    byMarket: Array<{ id: AssetId; name: string } & FlaggedCut>;
    /** by the time left to the close when the contract was first listed, and by the size listed at the price */
    byTimeLeft: Array<{ timeLeft: string } & FlaggedCut>;
    bySize: Array<{ size: string } & FlaggedCut>;
    storedEverySec: number | null;
  };
  /** a trader's own fills held to settlement; null when none were handed in to grade */
  fills: FillsGrade | null;
  notes: string[];
}

/** One fill as it is graded: which contract, which way, at what price, how many, when, and the whole fee when it is known. */
export interface FillToGrade {
  ticker: string;
  side: "buy" | "sell";
  contract: "yes" | "no";
  priceCents: number;
  qty: number;
  at: string;
  feeCents?: number;
}

export interface FillsGrade {
  /** fills handed in, and those on ladders with a result */
  sent: number;
  graded: number;
  /** on a ladder read here that has not settled, or whose result is not read yet */
  waiting: number;
  /** on a contract no stored reading of these days holds: nothing to set it against */
  notHere: number;
  /** graded fills that came with no fee: counted with none, which flatters them by whatever was paid */
  feeNotGiven: number;
  /** cents a contract after the fee given, held to settlement; `atListedSizeDollars` is the dollars at the size filled */
  all: FlaggedCut;
  byMarket: Array<{ id: AssetId; name: string } & FlaggedCut>;
  byTimeLeft: Array<{ timeLeft: string } & FlaggedCut>;
  bySize: Array<{ size: string } & FlaggedCut>;
}

const TENORS: readonly Tenor[] = ["fifteen", "hourly", "daily", "weekly", "monthly", "yearly"];

function keyed<K extends string>(keys: readonly K[]): Map<K, CutSum> {
  return new Map(keys.map((k) => [k, new CutSum()] as const));
}

/**
 * A reading stored before lines said whether each ladder was graded: worked out the way the
 * reading itself decided, from what the line does hold. The check of the price read against
 * Kalshi's own middle (gold) cannot be redone from a stored line and is not applied.
 */
function inferGraded(line: StoredLine, asset: AssetId, atMs: number, settleMs: number): boolean {
  if (settleMs - atMs < GRADE_MIN_SECONDS * 1000) return false;
  const m = line.markets?.find((x) => x.id === asset);
  const printed = Date.parse(String(m?.price?.printedAt ?? ""));
  if (!Number.isFinite(printed) || atMs - printed > GRADE_MAX_PRICE_AGE_SEC * 1000) return false;
  return typeof m?.options === "object";
}

export interface GradeOptions {
  nowMs?: number;
  book?: ResultBook;
  fetchImpl?: typeof fetch;
  progress?: (words: string) => void;
  /** test seam: no pause between two requests */
  pauseMs?: number;
  /** a trader's own fills to hold to settlement beside the list; none when not given */
  fills?: FillToGrade[];
}

const flagAdd = (f: FlagSum, event: string, profit: number, pastBand: number, qty: number): void => {
  f.trades += 1;
  f.profit += profit;
  f.pastBand += pastBand;
  f.atSizeDollars += (profit * qty) / 100;
  if (profit > 0) f.wins += 1;
  const e = f.events.get(event) ?? { n: 0, p: 0 };
  e.n += 1;
  e.p += profit;
  f.events.set(event, e);
};

const flagRows = <K extends string>(m: Map<K, FlagSum>): Array<[K, FlaggedCut]> => [...m].filter(([, f]) => f.trades > 0).map(([k, f]) => [k, flagOf(f)] as [K, FlaggedCut]);

/**
 * A trader's fills held to settlement: bought Yes pays the result less the price, sold Yes the
 * price less the result, and No is the other side of the same contract. The fee is the one
 * sent with the fill; a fill sent without one is counted with none and the count says so.
 * `events` is every ladder the stored readings hold with when it settles; a fill on anything
 * else has nothing here to be set against.
 */
export function gradeFills(fills: FillToGrade[], events: Map<string, number>, book: Pick<ResultBook, "get">): FillsGrade {
  const all = emptyFlag();
  const byMarket = new Map<AssetId, FlagSum>(ASSETS.map((a) => [a.id, emptyFlag()] as const));
  const byTimeLeft = new Map(TIME_LEFT.map((k) => [k, emptyFlag()] as const));
  const bySize = new Map(ORDER_SIZES.map((k) => [k, emptyFlag()] as const));
  let graded = 0;
  let waiting = 0;
  let notHere = 0;
  let feeNotGiven = 0;
  for (const f of fills) {
    // a ticker's own part can hold a dash: the ladder is the longest one read here that starts it
    const event = [...events.keys()].filter((e) => f.ticker.startsWith(`${e}-`)).sort((a, b) => b.length - a.length)[0];
    const series = event ? seriesOf(event) : null;
    const atMs = Date.parse(f.at);
    if (!event || !series || !Number.isFinite(atMs) || !(f.qty > 0) || !(f.priceCents > 0 && f.priceCents < 100)) {
      notHere += 1;
      continue;
    }
    const y = book.get(event)?.rows[f.ticker.slice(event.length + 1)];
    if (y === undefined) {
      waiting += 1;
      continue;
    }
    const pays = 100 * (f.contract === "yes" ? y : 1 - y);
    if (f.feeCents === undefined) feeNotGiven += 1;
    const fee = (f.feeCents ?? 0) / f.qty;
    const profit = (f.side === "buy" ? pays - f.priceCents : f.priceCents - pays) - fee;
    graded += 1;
    const left = timeLeftOf(Math.max(0, ((events.get(event) as number) - atMs) / 1000));
    for (const cut of [all, byMarket.get(series.asset) as FlagSum, byTimeLeft.get(left) as FlagSum, bySize.get(orderSizeOf(f.qty)) as FlagSum]) flagAdd(cut, event, profit, 0, f.qty);
  }
  return {
    sent: fills.length,
    graded,
    waiting,
    notHere,
    feeNotGiven,
    all: own(flagOf(all)),
    byMarket: flagRows(byMarket).map(([id, c]) => ({ id, name: ASSETS.find((a) => a.id === id)?.name ?? id, ...own(c) })),
    byTimeLeft: flagRows(byTimeLeft).map(([timeLeft, c]) => ({ timeLeft, ...own(c) })),
    bySize: flagRows(bySize).map(([size, c]) => ({ size, ...own(c) })),
  };
}

/** a fill was not listed by anyone: it has no distance outside a band */
const own = (c: FlaggedCut): FlaggedCut => ({ ...c, meanOutsideBandCents: null });

/** Read the stored ladder lines of the last `days` UTC days in `dir`, the results they need, and grade them. */
export async function gradeIndexes(dir: string, days: number, opts: GradeOptions = {}): Promise<IndexGrade> {
  const nowMs = opts.nowMs ?? Date.now();
  const t0 = Date.now();
  const fromDay = utcDay(nowMs - (days - 1) * 86_400_000);
  const toDay = utcDay(nowMs);
  const files = listDayFiles(dir, [LADDERS]).filter((f) => f.day >= fromDay && f.day <= toDay);
  const book = opts.book ?? new ResultBook(dir, { fetchImpl: opts.fetchImpl, pauseMs: opts.pauseMs });

  const parse = async function* (): AsyncGenerator<StoredLine> {
    for (const f of files) {
      opts.progress?.(`Index contracts: reading ${f.family}-${f.day}`);
      for await (const raw of readLines(readablePath(f))) {
        try {
          const line = JSON.parse(raw) as StoredLine;
          if (typeof line.at === "string" && Array.isArray(line.ladders)) yield line;
        } catch {
          // a torn line is skipped
        }
      }
    }
  };

  // first pass: which ladders, and when each settles
  const events = new Map<string, number>();
  for await (const line of parse()) {
    for (const l of line.ladders ?? []) {
      const s = Date.parse(l.s);
      if (seriesOf(l.e) && Number.isFinite(s) && !events.has(l.e)) events.set(l.e, s);
    }
  }
  const results = await book.fill(events, nowMs, opts.progress);

  const all = new CutSum();
  const byMarket = keyed(ASSETS.map((a) => a.id));
  const byTenor = keyed(TENORS);
  const byTimeLeft = keyed(TIME_LEFT);
  const byDay = new Map<string, CutSum>();
  const calib = FAIR_EDGES.slice(0, -1).map(() => ({ rows: 0, fair: 0, paid: 0, mid: 0, mids: 0, events: new Set<string>() }));
  // the minute swing against the option swing, and against Kalshi's middle, on the rows that carry both
  const minuteOption = new CutSum();
  const minuteKalshi = new CutSum();
  const flagAll = emptyFlag();
  const flagSide = { buy: emptyFlag(), sell: emptyFlag() };
  const flagMarket = new Map<AssetId, FlagSum>(ASSETS.map((a) => [a.id, emptyFlag()] as const));
  const flagTimeLeft = new Map(TIME_LEFT.map((k) => [k, emptyFlag()] as const));
  const flagSize = new Map(ORDER_SIZES.map((k) => [k, emptyFlag()] as const));
  let readings = 0;
  let firstAt: string | null = null;
  let lastAt: string | null = null;
  let lastMs = Number.NEGATIVE_INFINITY;
  let gaps = 0;
  let gapSum = 0;
  let rowsPriced = 0;
  let rowsNotGraded = 0;
  let rowsWideBook = 0;
  let inferred = 0;
  let listedBefore = new Set<string>();

  // second pass: the rows of the ladders that have a result
  for await (const line of parse()) {
    const atMs = Date.parse(line.at);
    if (!Number.isFinite(atMs) || atMs <= lastMs) continue;
    if (Number.isFinite(lastMs)) {
      gaps += 1;
      gapSum += atMs - lastMs;
    }
    lastMs = atMs;
    readings += 1;
    if (firstAt === null) firstAt = line.at;
    lastAt = line.at;
    let lineInferred = false;
    const ladderOf = new Map<string, StoredLadder>();
    for (const l of line.ladders ?? []) {
      const series = seriesOf(l.e);
      const settleMs = Date.parse(l.s);
      if (!series || !Number.isFinite(settleMs)) continue;
      ladderOf.set(l.e, l);
      const said = l.g === 0 || l.g === 1;
      if (!said) lineInferred = true;
      const result = book.get(l.e);
      if (!result) continue;
      const graded = said ? l.g === 1 : inferGraded(line, series.asset, atMs, settleMs);
      const left = timeLeftOf((settleMs - atMs) / 1000);
      const day = utcDay(settleMs);
      for (const r of l.rows) {
        const [suffix, bid, ask, bidQty, askQty, fair, lo, hi] = r;
        const y = result.rows[suffix];
        if (fair === null || fair === undefined || y === undefined) continue;
        if (!graded) {
          rowsNotGraded += 1;
          continue;
        }
        rowsPriced += 1;
        const tight = bid > 0 && ask < 100 && ask > bid && ask - bid <= KALSHI_TIGHT_CENTS && bidQty >= MIN_QTY && askQty >= MIN_QTY;
        const mid = (bid + ask) / 2;
        let b = 0;
        while (b < calib.length - 1 && fair >= FAIR_EDGES[b + 1]) b += 1;
        const c = calib[b];
        c.rows += 1;
        c.fair += fair;
        c.paid += y;
        c.events.add(l.e);
        if (!tight) rowsWideBook += 1;
        else {
          c.mid += mid;
          c.mids += 1;
          const inBand = lo !== null && hi !== null && mid >= lo && mid <= hi;
          let dayCut = byDay.get(day);
          if (!dayCut) {
            dayCut = new CutSum();
            byDay.set(day, dayCut);
          }
          for (const cut of [all, byMarket.get(series.asset) as CutSum, byTenor.get(series.tenor) as CutSum, byTimeLeft.get(left) as CutSum, dayCut]) cut.add(l.e, fair / 100, mid / 100, y, inBand);
          const option = r[8];
          if (l.sw === "m" && typeof option === "number") {
            minuteOption.add(l.e, fair / 100, option / 100, y, false);
            minuteKalshi.add(l.e, fair / 100, mid / 100, y, false);
          }
        }
      }
    }
    if (lineInferred) inferred += 1;

    // the list: a contract is taken once, when it is first listed, and again only after a stored reading that did not list it
    const listedNow = new Set<string>();
    for (const o of line.outside ?? []) {
      const [ticker, side, price, qty, pastBand] = o;
      const key = `${ticker}|${side}`;
      listedNow.add(key);
      if (listedBefore.has(key)) continue;
      const cut = ticker.lastIndexOf("-");
      let event = ticker.slice(0, cut);
      // a ticker's own part can hold a dash: the ladder is the longest event on this line that starts it
      if (!ladderOf.has(event)) event = [...ladderOf.keys()].filter((e) => ticker.startsWith(`${e}-`)).sort((a, b) => b.length - a.length)[0] ?? "";
      const l = ladderOf.get(event);
      const series = seriesOf(event);
      const result = l ? book.get(event) : null;
      const y = result?.rows[ticker.slice(event.length + 1)];
      if (!l || !series || y === undefined || !(price > 0 && price < 100)) continue;
      const fee = takerFeeCents(l.fee ?? FEE_FALLBACK, price);
      const profit = side === "buy" ? 100 * y - price - fee : price - fee - 100 * y;
      const left = timeLeftOf(Math.max(0, (Date.parse(l.s) - atMs) / 1000));
      for (const f of [flagAll, flagSide[side], flagMarket.get(series.asset) as FlagSum, flagTimeLeft.get(left) as FlagSum, flagSize.get(orderSizeOf(qty)) as FlagSum]) flagAdd(f, event, profit, pastBand, qty);
    }
    listedBefore = listedNow;
  }

  let settled = 0;
  let waiting = 0;
  let open = 0;
  for (const [e, settleMs] of events) {
    if (book.get(e)) settled += 1;
    else if (nowMs - settleMs >= 0) waiting += 1;
    else open += 1;
  }
  const notes: string[] = [];
  if (!readings) notes.push("No stored reading was found for these days.");
  if (results.failed) notes.push(`Kalshi's listing did not answer for ${results.failed} ladder${results.failed === 1 ? "" : "s"} (${results.error ?? "no reason given"}); ${results.failed === 1 ? "it is" : "they are"} asked for again on the next read.`);
  if (results.left) notes.push(`${results.left} settled ladder${results.left === 1 ? " is" : "s are"} still to be asked for; each read asks for ${RESULTS_PER_BUILD} at the most.`);
  if (inferred) notes.push(`${inferred} of the ${readings} readings were stored before a line said whether each ladder was graded. For those it is worked out from the ages stored with the line; the check of gold's price against Kalshi's own middle cannot be redone and is not applied to them.`);
  const mo = cutOf(minuteOption);
  const mk = cutOf(minuteKalshi);
  const swings: SwingCut | null = mo.rows && mo.brierDiff && mk.brierDiff ? { rows: mo.rows, ladders: mo.ladders, brierMinute: mo.brierFair as number, brierOption: mo.brierKalshi as number, brierKalshi: mk.brierKalshi as number, minuteLessOption: mo.brierDiff, minuteLessKalshi: mk.brierDiff } : null;
  const cutRows = <T>(m: Map<T, CutSum>): Array<[T, GradeCut]> => [...m].map(([k, c]) => [k, cutOf(c)] as [T, GradeCut]).filter(([, c]) => c.rows > 0);
  return {
    builtAt: new Date(nowMs).toISOString(),
    days,
    fromDay,
    toDay,
    tookMs: Date.now() - t0,
    readings,
    firstAt,
    lastAt,
    ladders: { seen: events.size, settled, waiting, open },
    results,
    rowsPriced,
    rowsNotGraded,
    rowsWideBook,
    readingsGradedInferred: inferred,
    all: cutOf(all),
    byMarket: cutRows(byMarket).map(([id, c]) => ({ id, name: ASSETS.find((a) => a.id === id)?.name ?? id, ...c })),
    byTenor: cutRows(byTenor).map(([tenor, c]) => ({ tenor, ...c })),
    byTimeLeft: cutRows(byTimeLeft).map(([timeLeft, c]) => ({ timeLeft, ...c })),
    byDay: cutRows(byDay)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([day, c]) => ({ day, ...c })),
    calibration: calib.map((c, i) => ({
      from: FAIR_EDGES[i],
      to: FAIR_EDGES[i + 1],
      rows: c.rows,
      ladders: c.events.size,
      meanFairCents: c.rows ? Math.round((c.fair / c.rows) * 100) / 100 : null,
      paidCents: c.rows ? Math.round((c.paid / c.rows) * 10_000) / 100 : null,
      meanKalshiCents: c.mids ? Math.round((c.mid / c.mids) * 100) / 100 : null,
    })),
    swings,
    flagged: {
      all: flagOf(flagAll),
      buy: flagOf(flagSide.buy),
      sell: flagOf(flagSide.sell),
      byMarket: [...flagMarket].filter(([, f]) => f.trades > 0).map(([id, f]) => ({ id, name: ASSETS.find((a) => a.id === id)?.name ?? id, ...flagOf(f) })),
      byTimeLeft: flagRows(flagTimeLeft).map(([timeLeft, c]) => ({ timeLeft, ...c })),
      bySize: flagRows(flagSize).map(([size, c]) => ({ size, ...c })),
      storedEverySec: gaps ? Math.round(gapSum / gaps / 1000) : null,
    },
    fills: opts.fills && opts.fills.length ? gradeFills(opts.fills, events, book) : null,
    notes,
  };
}

/**
 * What a cut says, in one plain sentence, or that it is too little to say anything. The reading
 * is of the slope: two errors clear of 0 and it leans to the fair price, two clear of 1 and
 * it leans to Kalshi; in between, or under FEW_LADDERS ladders, it is not settled.
 */
export function verdictOf(c: GradeCut): string {
  if (!c.rows || !c.slope) return "Nothing to grade yet.";
  if (c.ladders < FEW_LADDERS || c.slope.se === null) return `Too few ladders (${c.ladders}) to read anything into this yet: under ${FEW_LADDERS} it is a count, not a result.`;
  const { beta, se } = c.slope;
  if (beta - 2 * se > 0 && beta + 2 * se >= 1) return "Where the two disagreed the settlements sided with the fair price.";
  if (beta - 2 * se > 0) return "Where the two disagreed the fair price had part of it right: the truth sat between the two prices.";
  if (beta + 2 * se < 1 && beta - 2 * se <= 0) return "Where the two disagreed, Kalshi's own price was the better guide: the gap to the fair price was not information.";
  return "Not settled either way: the error is too wide to tell the fair price from Kalshi's own.";
}
