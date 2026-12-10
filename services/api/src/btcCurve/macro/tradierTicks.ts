/**
 * A day of ticks read from Tradier's market data, for the replay (replay.ts, ticks.ts).
 *
 * The replay's fair price needs the index price at the instant a Kalshi price stood. Until a
 * trading firm's futures ticks are in hand, the account that already supplies the option quotes
 * can supply two things for New York hours:
 *
 *   the index itself (SPX, NDX), as its publisher prints it, once a second;
 *   every trade of the fund that tracks it (SPY, QQQ), to the millisecond.
 *
 * Both are read here for one day and handed to the same reader a firm's file goes through
 * (keepTickFile), so they are checked against the index's one-minute bars and kept the same
 * way. Tradier keeps ticks for about the last five trading days and no further back, so a day
 * is read within the week or not at all.
 *
 * Read-only: GET on /markets/timesales. The token is sent as a header and is never logged.
 * One request at a time with a pause between them, well inside the account's limit; run it
 * from a machine other than the service's where that limit is shared with the option reads.
 *
 * These are a data vendor's prices under its own terms. They are an input for the operator's
 * replay and are not handed on.
 */

import { etToUtcMs } from "./contracts";

export const TRADIER_TICK_SYMBOLS = ["SPX", "NDX", "SPY", "QQQ"] as const;
export type TradierTickSymbol = (typeof TRADIER_TICK_SYMBOLS)[number];

/** the index prints once a second: an hour a request. A fund trades hundreds of times a minute: a quarter of an hour */
const CHUNK_MIN: Record<TradierTickSymbol, number> = { SPX: 60, NDX: 60, SPY: 15, QQQ: 15 };
/** New York minutes of the day read: the open to a quarter past the close, which is all a tick file keeps */
const FROM_MIN = 9 * 60 + 30;
const TO_MIN = 16 * 60 + 15;
const PAUSE_MS = 700;
const TRIES = 4;

export interface TradierTickOptions {
  token: string;
  /** https://api.tradier.com/v1 when not given: tick history is not served by the developer sandbox */
  base?: string;
  fetchImpl?: typeof fetch;
  /** ms between requests, and before the first retry of one that failed (doubled each time after) */
  pauseMs?: number;
  retryMs?: number;
  /** the moment of the read, the clock's when not given: a part of the day that has not begun is not asked for */
  nowMs?: number;
  say?: (words: string) => void;
}

interface Tick {
  timestamp?: number;
  price?: number;
  volume?: number;
}

const two = (n: number): string => String(n).padStart(2, "0");
const wall = (day: string, minute: number): string => `${day} ${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * One symbol's ticks for one New York day (YYYY-MM-DD) as the lines of a CSV the tick reader
 * takes: time in milliseconds, symbol, price, size. Rows are in time order and none is counted
 * twice where two requests meet. A day still trading is read as far as it has got. Throws when
 * Tradier refuses (a day it no longer keeps, a token it does not know) or does not answer.
 */
export async function readTradierTicks(symbol: TradierTickSymbol, day: string, opts: TradierTickOptions): Promise<{ rows: number; requests: number; csv: string }> {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error("the day is written YYYY-MM-DD");
  const base = (opts.base || "https://api.tradier.com/v1").replace(/\/$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const [y, m, d] = day.split("-").map(Number);
  const lines: string[] = ["timestamp,symbol,price,size"];
  let requests = 0;
  for (let from = FROM_MIN; from < TO_MIN; from += CHUNK_MIN[symbol]) {
    const to = Math.min(TO_MIN, from + CHUNK_MIN[symbol]);
    const fromMs = etToUtcMs(y, m, d, Math.floor(from / 60), from % 60);
    const toMs = etToUtcMs(y, m, d, Math.floor(to / 60), to % 60);
    // Tradier refuses a stretch that starts in the future, and a refusal would lose the hours already read
    if (fromMs >= (opts.nowMs ?? Date.now())) break;
    const url = `${base}/markets/timesales?symbol=${symbol}&interval=tick&start=${encodeURIComponent(wall(day, from))}&end=${encodeURIComponent(wall(day, to))}&session_filter=all`;
    let data: Tick | Tick[] | undefined;
    for (let attempt = 1; ; attempt += 1) {
      if (requests) await wait(opts.pauseMs ?? PAUSE_MS);
      requests += 1;
      const res = await fetchImpl(url, { headers: { authorization: `Bearer ${opts.token}`, accept: "application/json" } });
      if (res.ok) {
        data = ((await res.json()) as { series?: { data?: Tick | Tick[] } | null } | null)?.series?.data;
        break;
      }
      const said = (await res.text().catch(() => "")).slice(0, 160);
      // a refusal is final; a busy or failing server is asked again, slower each time
      if ((res.status !== 429 && res.status < 500) || attempt >= TRIES) throw new Error(`Tradier answered ${res.status} for ${symbol} ${wall(day, from)}: ${said}`);
      await wait((opts.retryMs ?? 2000) * 2 ** (attempt - 1));
    }
    const ticks = Array.isArray(data) ? data : data ? [data] : [];
    for (const t of ticks) {
      const ms = Number(t.timestamp);
      const price = Number(t.price);
      // the end of one request is the start of the next: a tick on the line belongs to the later one
      if (!(ms >= fromMs && ms < toMs) || !(price > 0)) continue;
      lines.push(`${ms},${symbol},${price},${Number(t.volume) > 0 ? Number(t.volume) : 0}`);
    }
    opts.say?.(`${symbol} ${day}: to ${wall(day, to).slice(11)} New York, ${(lines.length - 1).toLocaleString("en-US")} ticks`);
  }
  return { rows: lines.length - 1, requests, csv: `${lines.join("\n")}\n` };
}
