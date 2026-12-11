/**
 * The index to the second, and what is known about the settlement value.
 *
 * Polymarket US's asset-price history is the only public source of BRTI, and each of its
 * one-second candles is the simple average of the last 60 index prints (`tickCount: 60`,
 * open = high = low = close). That average is exactly what Kalshi settles on: it equalled the
 * price to beat and the settlement value to the cent in all 665 fifteen-minute windows of
 * 25 Nov to 2 Dec 2026. As a spot price it runs about half a minute late.
 *
 * The estimate here puts the last minute's movement back: an exchange's one-second prices say
 * how far the price now sits from its own 60-second average, and that distance is added to the
 * index's 60-second average. The exchange's standing premium or discount to the index cancels.
 * Two exchanges are read, Binance BTCUSDT and Coinbase BTC-USD. Over 12 hours to 2 Dec 2026 the
 * estimate's 60-second change missed the exact one the published prints give by $4.59 (rms)
 * with Binance, $4.42 with Coinbase and $4.19 with the mean of the two, each read to the second.
 * An exchange reading that is not to the second costs far more than the choice of exchange:
 * $7.12 one second old, $11.73 three, $16.49 six, against $29.23 with no exchange at all.
 * Binance's one-second closes are current when asked. Coinbase's public trades are served from
 * a five-second cache, so its newest whole second is usually a few seconds behind the index
 * print. So only whole seconds are used, the mean is taken where both have the second, and in
 * practice Binance carries the estimate and Coinbase stands in, a few seconds old, when
 * Binance does not answer.
 *
 * The settlement value is a 60-second average too, so the model prices that: a normal move of
 * the index to the closing minute, then the average of its 60 prints, the ones already printed
 * held fixed.
 */

const SECONDS_PER_YEAR = 365 * 24 * 60 * 60;
const AVG_PRINTS = 60;
/** exchange seconds needed inside the minute before the estimate is trusted */
const MIN_RAW_IN_MINUTE = 55;
/**
 * How far behind the latest index print the estimate may sit, seconds. It is carried to the
 * print by the average's own move, which is a sixtieth of the index's, so every second behind
 * costs about what the index moves in a second; past this the published average is no worse.
 */
const MAX_ESTIMATE_LAG_SEC = 8;

export const SECOND_PRICE_SOURCE = "Binance BTCUSDT and Coinbase BTC-USD, public market data";

function secondPriceBase(): string {
  return (process.env.BTC_SECOND_PRICE_BASE || "https://data-api.binance.vision").replace(/\/$/, "");
}

function tradePriceBase(): string {
  return (process.env.BTC_TRADE_PRICE_BASE || "https://api.exchange.coinbase.com").replace(/\/$/, "");
}

/**
 * One-second closes of the Binance price, `[ms, usd]`, stamped at the end of their second so a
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

/** trades a page; the venue's own most */
const TRADE_PAGE = 1000;
/** pages a read may take: a quiet minute is one page, a burst of a hundred trades a second needs more */
const TRADE_MAX_PAGES = 4;

/**
 * The Coinbase price by the second from its public trades, `[ms, usd]`: the last trade of each
 * second, stamped at the end of it; a second with no trade between two that have one carries
 * the price before it. Trades come newest first, a thousand a page, so the read pages back
 * until it reaches `fromSec` or has taken its pages.
 *
 * The answer is a copy the venue's edge holds for five seconds, so the newest trade in it can be
 * that old and the second it falls in may not be over. That second is left out and nothing is
 * carried past it: the series ends at the last whole second the copy shows, and a later read
 * fills in the rest. Throws when the venue does not answer in time or answers with something else.
 */
export async function fetchTradeSeconds(fromSec: number, toSec: number, fetchImpl: typeof fetch = fetch, timeoutMs = 4_000): Promise<Array<[number, number]>> {
  const signal = AbortSignal.timeout(timeoutMs);
  const last = new Map<number, number>();
  let oldestSec = Infinity;
  let newestSec = -Infinity;
  let after: number | null = null;
  for (let page = 0; page < TRADE_MAX_PAGES; page += 1) {
    const url = `${tradePriceBase()}/products/BTC-USD/trades?limit=${TRADE_PAGE}${after !== null ? `&after=${after}` : ""}`;
    const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "atticus-btc-pairs" }, signal });
    if (!res.ok) throw new Error(`trade prices: HTTP ${res.status}`);
    const rows = (await res.json()) as unknown;
    if (!Array.isArray(rows)) throw new Error("trade prices: not a list");
    let oldestId: number | null = null;
    for (const r of rows as Array<{ trade_id?: unknown; time?: unknown; price?: unknown }>) {
      const ms = Date.parse(String(r?.time ?? ""));
      const price = Number(r?.price);
      const id = Number(r?.trade_id);
      if (!Number.isFinite(ms) || !(price > 0) || !Number.isFinite(id)) continue;
      const sec = Math.ceil(ms / 1000);
      // newest first: the first trade seen in a second is its last
      if (!last.has(sec)) last.set(sec, price);
      if (sec < oldestSec) oldestSec = sec;
      if (sec > newestSec) newestSec = sec;
      if (oldestId === null || id < oldestId) oldestId = id;
    }
    if (oldestId === null || rows.length < TRADE_PAGE || oldestSec <= fromSec) break;
    after = oldestId;
  }
  if (!last.size) throw new Error("trade prices: no trades");
  const out: Array<[number, number]> = [];
  let price = 0;
  const end = Math.min(Math.floor(toSec), newestSec - 1);
  for (let sec = oldestSec; sec <= end; sec += 1) {
    price = last.get(sec) ?? price;
    if (price > 0 && sec >= Math.floor(fromSec)) out.push([sec * 1000, price]);
  }
  return out;
}

export interface IndexReading {
  /** the stamp of the index print the reading is taken at, ms */
  atMs: number;
  /** the published print: the 60-second average of the index, which is what the venues settle on */
  avgUsd: number;
  /** the index to the second; null when no exchange gave a full minute */
  estUsd: number | null;
}

/** The index average and the exchanges' prices by whole second, for the estimate at any second of the last minutes. */
export class IndexSeconds {
  private readonly avg = new Map<number, number>();
  private readonly raws: Array<Map<number, number>> = [];
  readonly lastAvgSec: number | null;

  constructor(avg: Array<[number, number]>, ...raws: Array<Array<[number, number]>>) {
    let last: number | null = null;
    for (const [ms, v] of avg) {
      if (!(v > 0)) continue;
      const s = Math.round(ms / 1000);
      this.avg.set(s, v);
      if (last === null || s > last) last = s;
    }
    for (const raw of raws) {
      if (!raw.length) continue;
      const m = new Map<number, number>();
      for (const [ms, v] of raw) if (v > 0) m.set(Math.round(ms / 1000), v);
      this.raws.push(m);
    }
    this.lastAvgSec = last;
  }

  avgAt(sec: number): number | null {
    return this.avg.get(sec) ?? null;
  }

  /** How far one exchange's price at `sec` sits from its own 60-second average. Null without the second or a full enough minute. */
  private distanceAt(raw: Map<number, number>, sec: number): number | null {
    const now = raw.get(sec);
    if (now === undefined) return null;
    let sum = 0;
    let n = 0;
    for (let s = sec - AVG_PRINTS + 1; s <= sec; s += 1) {
      const v = raw.get(s);
      if (v !== undefined) {
        sum += v;
        n += 1;
      }
    }
    return n < MIN_RAW_IN_MINUTE ? null : now - sum / n;
  }

  /** The index at `sec`: its 60-second average plus the exchanges' distance from their own, the mean over those that have it. Null without both. */
  estimateAt(sec: number): number | null {
    const avg = this.avg.get(sec);
    if (avg === undefined) return null;
    let sum = 0;
    let n = 0;
    for (const raw of this.raws) {
      const d = this.distanceAt(raw, sec);
      if (d !== null) {
        sum += d;
        n += 1;
      }
    }
    return n ? avg + sum / n : null;
  }

  /** The latest reading: the newest index print, and the estimate at it or within a few seconds before it. */
  reading(): IndexReading | null {
    const last = this.lastAvgSec;
    if (last === null) return null;
    const avgUsd = this.avg.get(last) as number;
    for (let s = last; s >= last - MAX_ESTIMATE_LAG_SEC; s -= 1) {
      const est = this.estimateAt(s);
      const avgThen = this.avg.get(s);
      // carried to the latest print by the average's own move; what the index did in those seconds is the cost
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

/** One standard deviation of the index's move in a second at `volPct` a year, USD. */
export function moveASecondUsd(spotUsd: number, volPct: number): number {
  return (spotUsd * (volPct / 100)) / Math.sqrt(SECONDS_PER_YEAR);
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
  const perSecond = moveASecondUsd(spotUsd, volPct);
  const left = Math.round(leftSec);
  if (left > AVG_PRINTS) {
    return { meanUsd: spotUsd, sigmaUsd: perSecond * Math.sqrt(left - AVG_PRINTS - 1 + averageVariance(AVG_PRINTS)) };
  }
  const toCome = Math.max(0, left - 1);
  const seen = input.seenUsd;
  const meanUsd = seen !== null && seen !== undefined && seen > 0 ? (seen + toCome * spotUsd) / AVG_PRINTS : spotUsd;
  return { meanUsd, sigmaUsd: perSecond * Math.sqrt(averageVariance(toCome)) };
}

export interface TwoWidths {
  /** the share of the time the narrow width holds */
  weight: number;
  /** the narrow width, in the model's own standard deviations */
  narrow: number;
  /** the wide one */
  wide: number;
}

/**
 * The 15-minute contract's two widths. A single normal at the trailing hour's vol has the middle
 * about right and the tails too thin: on the 4,992 quarter-hour closes of 11 Oct to 2 Dec 2026,
 * 9 to 12% of settlements fell outside two of its standard deviations where a normal has 5%.
 * Two normals fix that: most of the time a width near the model's own, and one time in ten to
 * one in five a width two to three times it. The figures were fitted on 11 Oct to 6 Nov 2026
 * and scored on the 26 days after:
 * the forecast error (Brier) fell at 14, 10, 5 and 2 minutes from the close (t -2.9, -3.2, -2.2,
 * -1.6 by day) and was level at one minute, and 95% of settlements fell inside the model's
 * middle 95% where 90% had. Against Kalshi's own trades of 25 Nov to 2 Dec the error fell by
 * 0.0015 (t -3.2).
 *
 * It is not used on the hourly or the daily: there the same change did not lower the error at
 * any reading and raised it inside the last ten minutes of the hour (t +5.4), a stretch that
 * runs quieter than the rest.
 */
export function fifteenWidths(leftSec: number): TwoWidths {
  const left = Math.max(1, leftSec);
  const far = Math.min(1, Math.max(0, (left - 120) / 180));
  return {
    weight: 0.8 + 0.1 * far,
    narrow: 0.9 + 0.15 * far,
    wide: Math.min(4, Math.max(2, 2 + 0.55 * Math.log(left / 120))),
  };
}
