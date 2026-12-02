/**
 * The index to the second, and what is known about the settlement value.
 *
 * Polymarket US's asset-price history is the only public source of BRTI, and each of its
 * one-second candles is the simple average of the last 60 index prints (`tickCount: 60`,
 * open = high = low = close). That average is exactly what Kalshi settles on: it equalled the
 * price to beat and the settlement value to the cent in all 665 fifteen-minute windows of
 * 25 Nov to 2 Dec 2026. As a spot price it runs about half a minute late.
 *
 * The estimate here puts the last minute's movement back: an exchange's one-second closes say
 * how far the price now sits from its own 60-second average, and that distance is added to the
 * index's 60-second average. The exchange's standing premium or discount to the index cancels.
 *
 * The settlement value is a 60-second average too, so the model prices that: a normal move of
 * the index to the closing minute, then the average of its 60 prints, the ones already printed
 * held fixed.
 */

const SECONDS_PER_YEAR = 365 * 24 * 60 * 60;
const AVG_PRINTS = 60;
/** exchange seconds needed inside the minute before the estimate is trusted */
const MIN_RAW_IN_MINUTE = 55;
/** how far behind the latest index print the estimate may sit, seconds */
const MAX_ESTIMATE_LAG_SEC = 5;

export const SECOND_PRICE_SOURCE = "Binance BTCUSDT, public market data";

function secondPriceBase(): string {
  return (process.env.BTC_SECOND_PRICE_BASE || "https://data-api.binance.vision").replace(/\/$/, "");
}

/**
 * One-second closes of the exchange price, `[ms, usd]`, stamped at the end of their second so a
 * print lines up with the index candle of the same stamp. One request, at most 1,000 seconds.
 * Throws when the source does not answer in time or answers with something else.
 */
export async function fetchSecondPrices(fromSec: number, toSec: number, fetchImpl: typeof fetch = fetch, timeoutMs = 4_000): Promise<Array<[number, number]>> {
  const url = `${secondPriceBase()}/api/v3/klines?symbol=BTCUSDT&interval=1s&startTime=${Math.floor(fromSec) * 1000}&endTime=${Math.floor(toSec) * 1000}&limit=1000`;
  const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`second prices: HTTP ${res.status}`);
  const rows = (await res.json()) as unknown;
  if (!Array.isArray(rows)) throw new Error("second prices: not a list");
  const out: Array<[number, number]> = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const openMs = Number(r[0]);
    const close = Number(r[4]);
    if (Number.isFinite(openMs) && Number.isFinite(close) && close > 0) out.push([openMs + 1000, close]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

export interface IndexReading {
  /** the stamp of the index print the reading is taken at, ms */
  atMs: number;
  /** the published print: the 60-second average of the index, which is what the venues settle on */
  avgUsd: number;
  /** the index to the second; null when the exchange seconds are missing */
  estUsd: number | null;
}

/** The two series by whole second, for the estimate at any second of the last minutes. */
export class IndexSeconds {
  private readonly avg = new Map<number, number>();
  private readonly raw = new Map<number, number>();
  readonly lastAvgSec: number | null;

  constructor(avg: Array<[number, number]>, raw: Array<[number, number]>) {
    let last: number | null = null;
    for (const [ms, v] of avg) {
      if (!(v > 0)) continue;
      const s = Math.round(ms / 1000);
      this.avg.set(s, v);
      if (last === null || s > last) last = s;
    }
    for (const [ms, v] of raw) if (v > 0) this.raw.set(Math.round(ms / 1000), v);
    this.lastAvgSec = last;
  }

  avgAt(sec: number): number | null {
    return this.avg.get(sec) ?? null;
  }

  /** The index at `sec`: its 60-second average plus the exchange price's distance from its own. Null without both. */
  estimateAt(sec: number): number | null {
    const avg = this.avg.get(sec);
    const now = this.raw.get(sec);
    if (avg === undefined || now === undefined) return null;
    let sum = 0;
    let n = 0;
    for (let s = sec - AVG_PRINTS + 1; s <= sec; s += 1) {
      const v = this.raw.get(s);
      if (v !== undefined) {
        sum += v;
        n += 1;
      }
    }
    if (n < MIN_RAW_IN_MINUTE) return null;
    return avg + now - sum / n;
  }

  /** The latest reading: the newest index print, and the estimate at it or within a few seconds before it. */
  reading(): IndexReading | null {
    const last = this.lastAvgSec;
    if (last === null) return null;
    const avgUsd = this.avg.get(last) as number;
    for (let s = last; s >= last - MAX_ESTIMATE_LAG_SEC; s -= 1) {
      const est = this.estimateAt(s);
      const avgThen = this.avg.get(s);
      // carried to the latest print by the average's own move, which is a sixtieth of the index's: a second or two costs nothing
      if (est !== null && avgThen !== undefined) return { atMs: last * 1000, avgUsd, estUsd: Math.round((est + (avgUsd - avgThen)) * 100) / 100 };
    }
    return { atMs: last * 1000, avgUsd, estUsd: null };
  }

  /**
   * Inside the closing minute: the sum of the closing average's prints already printed, USD.
   * The published average is the sum of the last 60 prints over 60, so what the closing window
   * holds so far is that sum less the prints that came before the window opened. In the last
   * second nothing is estimated and the figure is the settlement value itself. Null outside
   * the closing minute or when a second is missing.
   */
  closingSeenUsd(closeSec: number): number | null {
    const u = this.lastAvgSec;
    if (u === null) return null;
    const left = closeSec - u;
    if (left > AVG_PRINTS || left < 1) return null;
    const avg = this.avg.get(u) as number;
    let before = 0;
    for (let s = u - AVG_PRINTS + 1; s <= closeSec - AVG_PRINTS - 1; s += 1) {
      const est = this.estimateAt(s);
      if (est === null) return null;
      before += est;
    }
    return AVG_PRINTS * avg - before;
  }
}

/** Variance of the mean of the next `n` one-second prints of a random walk, in one-second variances, taken over 60 prints. */
function averageVariance(n: number): number {
  return (n * (n + 1) * (2 * n + 1)) / 6 / (AVG_PRINTS * AVG_PRINTS);
}

export interface SettlementDist {
  /** where the settlement value is expected, USD */
  meanUsd: number;
  /** one standard deviation of the settlement value, USD; 0 once every print of the closing average is in */
  sigmaUsd: number;
}

/**
 * The settlement value as seen from the latest index print: the 60-second average into the
 * close of an index that moves like a random walk at `volPct` a year. `leftSec` is the seconds
 * from that print to the close. Before the closing minute the mean is the index itself and the
 * averaging takes about 40 seconds off the time the move has; inside it, the prints already in
 * are fixed (`seenUsd`, their sum) and only the rest can move. Null without a price, a vol or
 * time left.
 */
export function settlementDist(input: { spotUsd: number; volPct: number | null | undefined; leftSec: number; seenUsd?: number | null }): SettlementDist | null {
  const { spotUsd, volPct, leftSec } = input;
  if (!(spotUsd > 0) || volPct === null || volPct === undefined || !(volPct > 0) || !(leftSec > 0)) return null;
  const perSecond = (spotUsd * (volPct / 100)) / Math.sqrt(SECONDS_PER_YEAR);
  const left = Math.round(leftSec);
  if (left > AVG_PRINTS) {
    return { meanUsd: spotUsd, sigmaUsd: perSecond * Math.sqrt(left - AVG_PRINTS - 1 + averageVariance(AVG_PRINTS)) };
  }
  const toCome = Math.max(0, left - 1);
  const seen = input.seenUsd;
  const meanUsd = seen !== null && seen !== undefined && seen > 0 ? (seen + toCome * spotUsd) / AVG_PRINTS : spotUsd;
  return { meanUsd, sigmaUsd: perSecond * Math.sqrt(averageVariance(toCome)) };
}
