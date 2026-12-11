/**
 * How far the value Kalshi settles a market on sits from the futures price read here, measured.
 *
 * Gold is the market this is for. Kalshi settles its gold contracts on Pyth's 1-ounce gold
 * index, read from a source that needs a key this service does not hold. The index is not a
 * COMEX future. Set against Kalshi's own published settlement values for the week of
 * 23 November 2026 (77 hourly and daily contracts), it sat:
 *
 *   under the February future by   0.82% on 23 Nov, 0.78% on the 24th, 0.77% on the 25th,
 *                                  0.75% on the 26th, 0.72% on the 27th, 0.69% on the 29th
 *                                  (30 dollars falling to 25);
 *   against the December future    0.01% to 0.08% over, 0.23% over on the 29th.
 *
 * Within one day the settlements sat within 0.02% of each other (under a dollar) against the
 * February future. So the gap is steady hour to hour and closes slowly, and it can be
 * measured: Kalshi publishes each settlement value a few minutes after the hour, and the
 * future's price at that same minute is in the price source's one-minute history.
 *
 * What is done with it:
 *   - each settled gold contract gives one sample, its settlement value over the future's
 *     price at the settlement minute;
 *   - the gap used is the middle of the newest WANT samples, MIN at least, none older than
 *     MAX_AGE_MS (which covers a three-day weekend);
 *   - the gap is taken to close in a straight line to nothing by the start of the future's
 *     own month (about 4% a year on 29 November 2026; the week measured closed faster, about
 *     6.5% a year, and the financing between the February and April futures said 4.9%). A
 *     sample is brought to the reading along that line, and so is the value expected at a
 *     contract's settlement. That rule is a judgment, so half of what it moves the price by
 *     goes into the fair band, with how far the samples sat from each other;
 *   - with no gap measured there is no fair price for the market, and the page says why. The
 *     future is never used on its own.
 *
 * The samples are not written to disk: after a restart they are read again from the two
 * sources, which hold several days. Kalshi's public endpoints and the price source, GET only.
 */

import { kalshiBase } from "../../eventCollar/kalshiPublic";
import { activeFuture, type AssetSpec, type FuturesMonth } from "./contracts";
import { READER_NAME, gapRatioAt, pricesBase, type ReadOptions } from "./prices";
import type { Reference, SettlementGap } from "./types";

const HOUR_MS = 3_600_000;
/** the gap is the middle of this many of the newest settlements */
export const GAP_WANT = 5;
/** and is not given on fewer than this many */
export const GAP_MIN = 3;
/** a settlement older than this is not used: Friday's last settlements carry a three-day weekend, and no further */
export const GAP_MAX_AGE_MS = 96 * HOUR_MS;
/** a sample further from the future than this is a bad print or the wrong minute, not a gap */
export const GAP_MAX_SHARE = 0.03;
/** how long after a settlement both sources have it: Kalshi publishes the value about six minutes after, the futures prices run ten minutes behind */
export const GAP_LAG_MS = 15 * 60_000;
/** how many of the newest settlements of the main series one read walks back over: a minute that did not trade leaves one without a price */
const GAP_WALK = GAP_WANT * 2;
/** a read that found nothing new is tried again this often, for half an hour after a settlement was due */
const RETRY_MS = 5 * 60_000;
const RETRY_FOR_MS = 30 * 60_000;
/** a read that failed, or one that left too few samples with more of the listing to walk, is followed by another this soon */
const SOON_MS = 60_000;
/** the share of the closing rule's own move that goes into the fair band */
export const GAP_CLOSING_BAND = 0.5;

/** One contract as Kalshi settled it. */
export interface Settlement {
  event: string;
  atMs: number;
  value: number;
}

/** One settlement set against the future at its minute. */
export interface GapSample extends Settlement {
  future: number;
  ratio: number;
}

interface SettledMarket {
  event_ticker?: string;
  close_time?: string;
  expiration_value?: string | number;
}

/** What one walk back over a series' settlements found, and where and why it stopped. */
export interface SettlementWalk {
  /** newest first */
  settled: Settlement[];
  /** the listing had no more that closed after `afterMs`: there is nothing older to ask for */
  ended: boolean;
  /** the walk got back as far as this instant; a later one starts just before it */
  reachedMs: number;
  /** what stopped it short, when a request failed; what was read before that is still returned */
  error?: string;
}

/**
 * The newest settlements of one Kalshi series, newest first: one small request for each, each
 * asking for the newest settled contract that closed at or before the one before it. Only
 * those that closed after `afterMs`, and no more than `max`. Kalshi limits how fast it is
 * asked: a request it turns away for that is put once more after `pauseMs`, and a request
 * that fails ends the walk with what it has, so the next read goes on from there.
 */
export async function readSettlements(series: string, opts: { afterMs: number; beforeMs: number; max: number; fetchImpl?: typeof fetch; timeoutMs?: number; pauseMs?: number }): Promise<SettlementWalk> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const walk: SettlementWalk = { settled: [], ended: false, reachedMs: opts.beforeMs };
  let before = Math.floor(opts.beforeMs / 1000);
  const after = Math.floor(opts.afterMs / 1000) + 1;
  for (let i = 0; i < opts.max; i += 1) {
    if (before < after) {
      walk.ended = true;
      break;
    }
    const url = `${kalshiBase()}/markets?series_ticker=${encodeURIComponent(series)}&status=settled&min_close_ts=${after}&max_close_ts=${before}&limit=1`;
    let data: { markets?: SettledMarket[] };
    try {
      // one attempt, and one more when turned away for asking too fast: a listing that hangs must not hold the ladders up
      const ask = (): Promise<Response> => fetchImpl(url, { headers: { accept: "application/json", "user-agent": READER_NAME }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
      let res = await ask();
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, opts.pauseMs ?? 700));
        res = await ask();
      }
      if (!res.ok) throw new Error(`Kalshi answered ${res.status} for the settled ${series} contracts`);
      data = (await res.json()) as { markets?: SettledMarket[] };
    } catch (err) {
      walk.error = (err as Error).message.slice(0, 160);
      break;
    }
    const m = data.markets?.[0];
    const atMs = Date.parse(String(m?.close_time ?? ""));
    // nothing more, or a contract outside what was asked for: the listing is not answering the question put to it
    if (!m || !Number.isFinite(atMs) || atMs > before * 1000 || atMs < after * 1000) {
      walk.ended = true;
      break;
    }
    const value = Number(m.expiration_value);
    if (m.event_ticker && value > 0 && !walk.settled.some((s) => s.event === m.event_ticker)) walk.settled.push({ event: m.event_ticker, atMs, value });
    walk.reachedMs = atMs;
    before = Math.floor(atMs / 1000) - 1;
  }
  return walk;
}

/** One-minute prices of one symbol between two instants: the open and the close of each minute that traded, by the minute's start in ms. */
export async function readMinutes(symbol: string, fromMs: number, toMs: number, opts: ReadOptions = {}): Promise<Map<number, { open: number; close: number }>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const url = `${opts.base ?? pricesBase()}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&period1=${Math.floor(fromMs / 1000)}&period2=${Math.ceil(toMs / 1000)}`;
  const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": READER_NAME }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
  if (!res.ok) throw new Error(`${symbol}: the price source answered ${res.status} for its one-minute prices`);
  const data = (await res.json()) as { chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ open?: Array<number | null>; close?: Array<number | null> }> } }> } };
  const r = data.chart?.result?.[0];
  const q = r?.indicators?.quote?.[0];
  const out = new Map<number, { open: number; close: number }>();
  (r?.timestamp ?? []).forEach((sec, i) => {
    const open = Number(q?.open?.[i]);
    const close = Number(q?.close?.[i]);
    // the last entry can be the minute still trading, stamped off the minute: it is not a finished minute
    if (sec % 60 === 0 && open > 0 && close > 0) out.set(sec * 1000, { open, close });
  });
  return out;
}

/**
 * The future's price at the instant a contract settled. Kalshi's rule: the candle stamped
 * 4:59 covers 4:59:00 to 4:59:59 and closes at 5:00:00. So it is the close of the minute
 * before and the open of the minute that starts there, the two averaged when both traded.
 * Null when neither did.
 */
export function priceAtMinute(minutes: Map<number, { open: number; close: number }>, atMs: number): number | null {
  const before = minutes.get(atMs - 60_000)?.close;
  const at = minutes.get(atMs)?.open;
  if (before !== undefined && at !== undefined) return (before + at) / 2;
  return before ?? at ?? null;
}

/** The gap as of `nowMs` from the samples in hand; null on fewer than GAP_MIN that are recent enough. */
export function gapFrom(samples: GapSample[], month: Pick<FuturesMonth, "symbol" | "expiryMs">, nowMs: number): SettlementGap | null {
  const recent = samples.filter((s) => nowMs - s.atMs <= GAP_MAX_AGE_MS && s.atMs <= nowMs).sort((a, b) => b.atMs - a.atMs).slice(0, GAP_WANT);
  if (recent.length < GAP_MIN) return null;
  const moved = recent.map((s) => gapRatioAt(s.ratio, s.atMs, nowMs, month.expiryMs)).sort((a, b) => a - b);
  const mid = moved.length % 2 ? moved[(moved.length - 1) / 2] : (moved[moved.length / 2 - 1] + moved[moved.length / 2]) / 2;
  return {
    symbol: month.symbol,
    ratio: mid,
    samples: recent.length,
    newestAt: new Date(recent[0].atMs).toISOString(),
    spread: Math.max(...moved.map((r) => Math.abs(r - mid))),
    closesAtMs: month.expiryMs,
  };
}

/**
 * What the gap adds to the fair band, as a share of the price: how far the samples sat from
 * their middle, and GAP_CLOSING_BAND of what the closing rule moves the price by between now
 * and settlement. Nothing for a reference with no gap.
 */
export function gapAllowance(refr: Pick<Reference, "gap">, settleMs: number, nowMs: number): number {
  const gap = refr.gap;
  if (!gap) return 0;
  const moved = Math.abs(gapRatioAt(gap.ratio, nowMs, settleMs, gap.closesAtMs) / gap.ratio - 1);
  return gap.spread + GAP_CLOSING_BAND * moved;
}

export interface GapKeeperOptions {
  fetchImpl?: typeof fetch;
  prices?: Pick<ReadOptions, "base" | "timeoutMs">;
  /** how long to wait before asking Kalshi once more after it turns a request away for asking too fast */
  pauseMs?: number;
}

/**
 * The samples of one market, kept up as Kalshi settles its contracts. `refresh` is called
 * every cycle and asks the sources only when a settlement can be new: a quarter of an hour
 * after each hour, again every five minutes for half an hour if it was not there, then not
 * until the next hour. A read that failed, or left too few samples, is followed by another a
 * minute on. A change of futures month starts the samples again against the new one.
 */
export class GapKeeper {
  private samples: GapSample[] = [];
  private month: FuturesMonth | null = null;
  /** settlements up to here have been set against the future, or given up on */
  private seenThroughMs = 0;
  /** how far back the main series has been walked, and whether the listing had no more inside the age limit */
  private oldestWalkedMs = Infinity;
  private olderDone = false;
  private nextMs = 0;
  lastError = "";
  reads = 0;

  constructor(
    private readonly asset: AssetSpec,
    private readonly opts: GapKeeperOptions = {},
  ) {}

  private activeMonth(nowMs: number): FuturesMonth | null {
    const ref = this.asset.reference;
    return ref.kind === "measured" ? activeFuture(ref.root, ref.suffix, ref.months, nowMs) : null;
  }

  private usable(nowMs: number): number {
    return this.samples.filter((s) => nowMs - s.atMs <= GAP_MAX_AGE_MS && s.atMs <= nowMs).length;
  }

  /**
   * Never throws: a read that fails is said in `lastError`, what it read before failing is
   * kept, and the samples in hand go on serving until they are too old.
   *
   * Each read asks for what settled since the last one (on the first, the newest GAP_WALK of
   * the main series). While fewer than GAP_WANT are in hand it also walks further back, a
   * read at a time, until the listing has no more inside GAP_MAX_AGE_MS.
   */
  async refresh(nowMs: number): Promise<void> {
    const ref = this.asset.reference;
    const month = this.activeMonth(nowMs);
    if (ref.kind !== "measured" || !month) return;
    if (!this.month || this.month.symbol !== month.symbol) {
      this.month = month;
      this.samples = [];
      this.seenThroughMs = 0;
      this.oldestWalkedMs = Infinity;
      this.olderDone = false;
      this.nextMs = 0;
    }
    if (nowMs < this.nextMs) return;
    this.reads += 1;
    const floorMs = nowMs - GAP_MAX_AGE_MS;
    const ask = { fetchImpl: this.opts.fetchImpl, timeoutMs: this.opts.prices?.timeoutMs, pauseMs: this.opts.pauseMs };
    const found: Settlement[] = [];
    let error = "";
    let oldest = this.oldestWalkedMs;
    let olderDone = this.olderDone;
    const [main, ...others] = ref.measureFrom;
    const newerThan = Math.max(this.seenThroughMs, floorMs);
    const top = await readSettlements(main, { ...ask, afterMs: newerThan, beforeMs: nowMs, max: GAP_WALK });
    found.push(...top.settled);
    error ||= top.error ?? "";
    if (top.settled.length) oldest = Math.min(oldest, top.reachedMs);
    if (top.ended && newerThan === floorMs) olderDone = true;
    if (!error && !olderDone && Number.isFinite(oldest) && this.usable(nowMs) < GAP_WANT && newerThan > floorMs) {
      const older = await readSettlements(main, { ...ask, afterMs: floorMs, beforeMs: oldest - 1000, max: GAP_WALK });
      found.push(...older.settled);
      error ||= older.error ?? "";
      if (older.settled.length) oldest = Math.min(oldest, older.reachedMs);
      if (older.ended) olderDone = true;
    }
    for (const series of others) {
      if (error) break;
      const r = await readSettlements(series, { ...ask, afterMs: newerThan, beforeMs: nowMs, max: 2 });
      found.push(...r.settled);
      error ||= r.error ?? "";
    }
    const settled = found.filter((s, i) => !this.samples.some((x) => x.event === s.event) && found.findIndex((x) => x.event === s.event) === i);
    if (settled.length) {
      const times = settled.map((s) => s.atMs);
      try {
        const minutes = await readMinutes(month.symbol, Math.min(...times) - 3 * 60_000, Math.max(...times) + 2 * 60_000, { fetchImpl: this.opts.fetchImpl, ...(this.opts.prices ?? {}) });
        for (const s of settled) {
          const future = priceAtMinute(minutes, s.atMs);
          const ratio = future ? s.value / future : 0;
          if (future && Math.abs(ratio - 1) <= GAP_MAX_SHARE) this.samples.push({ ...s, future, ratio });
          // one with no futures price yet is asked for again; past half an hour its minute did not trade, or the print was bad
          if (future || nowMs - s.atMs > RETRY_FOR_MS) this.seenThroughMs = Math.max(this.seenThroughMs, s.atMs);
        }
        this.oldestWalkedMs = oldest;
        this.olderDone = olderDone;
      } catch (err) {
        // nothing of this read is kept: the same settlements are asked for again
        error ||= (err as Error).message.slice(0, 160);
      }
    } else if (!error) {
      this.oldestWalkedMs = oldest;
      this.olderDone = olderDone;
    }
    this.samples = this.samples.filter((s) => nowMs - s.atMs <= GAP_MAX_AGE_MS).sort((a, b) => b.atMs - a.atMs);
    this.lastError = error;
    const due = Math.floor((nowMs - GAP_LAG_MS) / HOUR_MS) * HOUR_MS;
    const have = this.samples.length ? this.samples[0].atMs >= due : false;
    if (error || (this.usable(nowMs) < GAP_WANT && !this.olderDone)) this.nextMs = nowMs + SOON_MS;
    else this.nextMs = have || nowMs - GAP_LAG_MS - due > RETRY_FOR_MS ? due + HOUR_MS + GAP_LAG_MS : nowMs + RETRY_MS;
  }

  /** The gap as of `nowMs`, against the futures month `symbol`; null when it has not been measured against that month. */
  current(symbol: string, nowMs: number): SettlementGap | null {
    if (!this.month || this.month.symbol !== symbol) return null;
    return gapFrom(this.samples, this.month, nowMs);
  }

  /** Why there is no gap, in words for the page. */
  why(nowMs: number): string {
    const recent = this.usable(nowMs);
    const lead = `Kalshi settles ${this.asset.name.toLowerCase()} on an index that is not the future read here, and the gap between the two has not been measured`;
    const none = "No fair price is given until it is measured.";
    if (this.lastError) return `${lead}: the last read of Kalshi's settlement values and of the future's one-minute prices failed. ${none}`;
    return `${lead}: ${recent ? `only ${recent}` : "none"} of Kalshi's settlements in the last ${GAP_MAX_AGE_MS / 86_400_000} days could be set against the future's price at the same minute, and ${GAP_MIN} are needed. ${none}`;
  }

  /** For the health line and the logs. */
  state(nowMs: number): Record<string, unknown> {
    const gap = this.month ? gapFrom(this.samples, this.month, nowMs) : null;
    const newest = this.samples[0];
    return {
      future: this.month?.symbol ?? null,
      measured: Boolean(gap),
      indexOverFuture: gap ? Math.round(gap.ratio * 1e6) / 1e6 : null,
      settlementsUsed: gap?.samples ?? 0,
      newestSettlement: gap?.newestAt ?? null,
      newest: newest ? { event: newest.event, settledOn: newest.value, future: Math.round(newest.future * 100) / 100 } : null,
      widestFromMiddle: gap ? Math.round(gap.spread * 1e6) / 1e6 : null,
      reads: this.reads,
      lastError: this.lastError || undefined,
    };
  }
}
