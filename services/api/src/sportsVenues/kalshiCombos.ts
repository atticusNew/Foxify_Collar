/**
 * COMBOS ON KALSHI, from the market data it gives out to anyone: no key, no account, GET only.
 *
 * A combo on Kalshi is a market of its own, made when a customer asks for one (a ticker that
 * begins KXMVE). Unlike Crypto.com's exchange, Kalshi keeps it after it settles: its trades, its
 * picks, how it settled and when can all be asked for weeks later. So this record needs no keeper
 * and has no hours missing: a day is read back whole.
 *
 * What is read (https://api.elections.kalshi.com/trade-api/v2, read 21 November 2026):
 *   GET /markets/trades?min_ts=&max_ts=&limit=1000[&cursor=]
 *       -> every trade of the exchange in that time, newest first: ticker, created_time to the
 *          microsecond, yes_price_dollars, count_fp, taker_side. On a combo, a taker on the Yes
 *          side bought the combo: a ticket. A taker on the No side sold it: on the tapes read, a
 *          sale is the size of a ticket bought earlier on the same combo, at the price of that
 *          moment (bought at 3.9 cents, sold at 19.1 cents hours later).
 *   GET /markets?tickers=a,b,c   (100 to a read; a longer address is HTTP 414)
 *       -> each market: status, result, settlement_value_dollars, settlement_ts, volume_fp (the
 *          contracts ever traded on it), created_time, expected_expiration_time, and for a combo
 *          mve_selected_legs: the picks, each a market of the exchange taken Yes or No.
 *   GET /markets/candlesticks?market_tickers=a,b&start_ts=&end_ts=&period_interval=1
 *       -> for each market, a line for each minute in which its book or its tape moved, with
 *          the best bid and best offer at the minute's end. These are the exchange's own quotes,
 *          kept; nothing here is read from a trade's price.
 *   GET /series/KXMVECROSSCATEGORY -> the fee.
 * Every read costs 50 of a bucket of 600 that fills at 200 a second: four reads a second.
 *
 * THE SAMPLE. A Sunday has some five million combos, nearly every one bought once. Reading every
 * one's picks and result is half a million reads. So one combo in `oneIn` is followed, chosen by
 * a hash of its ticker: the ticker is a random string the exchange makes, so the choice is blind
 * to what the combo is, when it was bought and how it did. Every trade of the day is still read,
 * and the totals for every combo (trades, contracts, dollars) are kept beside the sample.
 *
 * WHAT THE FEED DOES NOT SAY. Who traded. A sale is set against the tickets on the same combo by
 * its size (combosReplay.ts). When a pick's game starts: the exchange gives the time it expects
 * the pick to be decided, which for a game is hours after its start, and that is what the
 * counting rule uses.
 */

import type { ComboData, ComboFill, ComboLeg, PickName, PickTicks } from "./combosReplay";
import { kalshiMicros } from "./kalshiTape";
import { PAYOUT, priceOfDollars, quantityOf } from "./lockMath";

export const KALSHI_COMBO_PREFIX = "KXMVE";
export const KALSHI_COMBO_SERIES = "KXMVECROSSCATEGORY";
export const isKalshiCombo = (ticker: string): boolean => ticker.startsWith(KALSHI_COMBO_PREFIX);

/** FNV-1a over the ticker, 32 bits. */
export function tickerHash(ticker: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < ticker.length; i += 1) {
    h ^= ticker.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
/** One combo in `oneIn` is followed: the ones whose ticker's hash divides by it. */
export const comboSampled = (ticker: string, oneIn: number): boolean => oneIn <= 1 || tickerHash(ticker) % oneIn === 0;

const text = (x: unknown): string => (typeof x === "string" ? x : "");
const ms = (stamp: unknown): number => {
  const us = kalshiMicros(text(stamp));
  if (us !== null) return Math.floor(us / 1000);
  const t = Date.parse(text(stamp));
  return Number.isFinite(t) ? t : 0;
};

/** A trade of the feed on a combo, as the line kept of it; null for anything else. */
export interface KalshiComboFill {
  ticker: string;
  /** microseconds since 1970 */
  tUs: number;
  /** the taker bought the combo; false when the taker sold it */
  buy: boolean;
  /** hundredths of a cent */
  price: number;
  /** hundredths of a contract */
  qty: number;
}
export function kalshiComboFillOf(raw: unknown): KalshiComboFill | null {
  const r = (raw ?? {}) as { ticker?: unknown; created_time?: unknown; taker_side?: unknown; yes_price_dollars?: unknown; count_fp?: unknown; is_block_trade?: unknown };
  const ticker = text(r.ticker);
  if (!isKalshiCombo(ticker) || r.is_block_trade === true) return null;
  const tUs = kalshiMicros(text(r.created_time));
  const side = text(r.taker_side);
  const price = priceOfDollars(text(r.yes_price_dollars));
  const qty = quantityOf(text(r.count_fp));
  if (tUs === null || (side !== "yes" && side !== "no") || !(price > 0 && price < PAYOUT) || !qty) return null;
  return { ticker, tUs, buy: side === "yes", price, qty };
}
export const comboFillLine = (f: KalshiComboFill): string => `${f.ticker},${f.tUs},${f.buy ? "y" : "n"},${f.price},${f.qty}`;
export function comboFillOfLine(line: string): KalshiComboFill | null {
  const f = line.split(",");
  const tUs = Number(f[1]);
  const price = Number(f[3]);
  const qty = Number(f[4]);
  return f.length === 5 && f[0] && tUs > 0 && (f[2] === "y" || f[2] === "n") && price > 0 && price < PAYOUT && qty > 0 ? { ticker: f[0], tUs, buy: f[2] === "y", price, qty } : null;
}

/** A combo as its market says it. */
export interface KalshiCombo {
  ticker: string;
  createdMs: number;
  /** when the exchange expected it to be decided, set when it was made: from the schedule, not from how it did */
  expectedMs: number;
  /** what a contract settled at, hundredths of a cent, and when; null while it has not */
  value: number | null;
  settledMs: number;
  /** contracts ever traded on it, hundredths */
  volume: number;
  /** the picks: [market, the event it belongs to, taken against] */
  legs: Array<[string, string, boolean]>;
}
/** What a settled market paid a contract, hundredths of a cent; null when it has not settled. */
function settledValue(m: { status?: unknown; result?: unknown; settlement_value_dollars?: unknown }): number | null {
  const status = text(m.status);
  if (status !== "finalized" && status !== "settled") return null;
  const v = Number(text(m.settlement_value_dollars));
  if (text(m.settlement_value_dollars) && v >= 0 && v <= 1) return Math.round(v * PAYOUT);
  const result = text(m.result);
  return result === "yes" ? PAYOUT : result === "no" ? 0 : null;
}
export function kalshiComboOf(raw: unknown): KalshiCombo | null {
  const m = (raw ?? {}) as Record<string, unknown>;
  const ticker = text(m.ticker);
  const list = m.mve_selected_legs;
  if (!isKalshiCombo(ticker) || !Array.isArray(list) || list.length < 2) return null;
  const legs: Array<[string, string, boolean]> = [];
  for (const l of list as Array<Record<string, unknown>>) {
    const market = text(l?.market_ticker);
    const side = text(l?.side);
    if (!market || (side !== "yes" && side !== "no")) return null;
    legs.push([market, text(l?.event_ticker), side === "no"]);
  }
  return { ticker, createdMs: ms(m.created_time), expectedMs: ms(m.expected_expiration_time), value: settledValue(m), settledMs: ms(m.settlement_ts), volume: quantityOf(text(m.volume_fp)), legs };
}

/** A pick's own market. */
export interface KalshiPick {
  ticker: string;
  event: string;
  name: string;
  expectedMs: number;
  value: number | null;
  settledMs: number;
}
export function kalshiPickOf(raw: unknown): KalshiPick | null {
  const m = (raw ?? {}) as Record<string, unknown>;
  const ticker = text(m.ticker);
  if (!ticker || isKalshiCombo(ticker)) return null;
  const title = text(m.title);
  const sub = text(m.yes_sub_title);
  return { ticker, event: text(m.event_ticker), name: sub && title && !title.includes(sub) ? `${sub} (${title})` : title || sub || ticker, expectedMs: ms(m.expected_expiration_time), value: settledValue(m), settledMs: ms(m.settlement_ts) };
}

/** What every pick that is not a game between two sides is filed under. */
export const KALSHI_NOT_A_GAME = "(not a game)";

/**
 * The game a pick belongs to, from its event: "KXNFLSPREAD-26NOV15BUFNYJ" and
 * "KXNFLGAME-26NOV15BUFNYJ" are both of "KXNFL 26NOV15BUFNYJ". The first five letters of the
 * series are the league; what follows the first dash is the day, sometimes a time, and then
 * the two sides.
 *
 * An event of another shape is not a game: a price at a time ("KXBTC15M-26NOV150200",
 * "KXINXU-26NOV16H1000"), a day's weather, a tournament, an election. On Sunday 15 November
 * 2026 that was 1,570 of the 23,874 picks in the combos followed. They are all filed under one
 * name, so a combo holding two of them counts as having picks that share a game and the rules
 * are not replayed on it: bitcoin and ether over the same quarter of an hour move together, and
 * multiplying their prices is no estimate of the pair.
 */
export function kalshiGameOf(event: string): string {
  const dash = event.indexOf("-");
  if (dash < 5) return KALSHI_NOT_A_GAME;
  const rest = event.slice(dash + 1).split("-")[0];
  const sides = /^\d{2}[A-Z]{3}\d{2}(.*)$/.exec(rest)?.[1] ?? "";
  return /^\d*[A-Z][A-Z0-9]+$/.test(sides) && !/^H\d+$/.test(sides) ? `${event.slice(0, 5)} ${rest}` : KALSHI_NOT_A_GAME;
}

/** One minute of a pick's book: the minute's end, and the best bid and offer then, hundredths of a cent, 0 for none. */
export interface CandleRow {
  t: number;
  bid: number;
  ask: number;
}
export function candleRowsOf(raw: unknown): CandleRow[] {
  const out: CandleRow[] = [];
  for (const c of (Array.isArray(raw) ? raw : []) as Array<Record<string, unknown>>) {
    const t = Number(c?.end_period_ts) * 1000;
    if (!(t > 0)) continue;
    const side = (x: unknown): number => {
      const p = priceOfDollars(text((x as { close_dollars?: unknown } | undefined)?.close_dollars));
      return p > 0 && p < PAYOUT ? p : 0;
    };
    out.push({ t, bid: side(c.yes_bid), ask: side(c.yes_ask) });
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface KalshiComboInput {
  /** the record: a reading at the end of every minute from the first to the last */
  fromMs: number;
  toMs: number;
  combos: KalshiCombo[];
  /** the sampled combos' trades, in any order */
  fills: KalshiComboFill[];
  picks: Map<string, KalshiPick>;
  candles: Map<string, CandleRow[]>;
}

/**
 * The day as the replay reads it (combosReplay.ts). A reading is the end of a minute. A pick's
 * "start" is the time the exchange expected it to be decided: the counting rule is then run
 * with no hours added, so a ticket is counted when every pick was expected to be decided before
 * the record ends.
 */
export function kalshiComboData(input: KalshiComboInput): ComboData {
  const data: ComboData = { readings: [], ticks: new Map(), combos: new Map(), trades: new Map(), settled: new Map(), names: new Map() };
  const first = Math.ceil(input.fromMs / 60_000) * 60_000;
  for (let t = first; t <= input.toMs; t += 60_000) data.readings.push(t);
  const indexOf = (t: number): number => Math.round((t - first) / 60_000);
  for (const c of input.combos) {
    const legs: ComboLeg[] = c.legs.map(([symbol, , sell]) => ({ symbol, sell }));
    data.combos.set(c.ticker, legs);
    if (c.value !== null && c.settledMs > 0) data.settled.set(c.ticker, { value: c.value, atMs: c.settledMs });
  }
  for (const f of input.fills) {
    if (!data.combos.has(f.ticker)) continue;
    const fill: ComboFill = { atMs: Math.floor(f.tUs / 1000), price: f.price, qty: f.qty, sell: !f.buy };
    const list = data.trades.get(f.ticker);
    if (list) list.push(fill);
    else data.trades.set(f.ticker, [fill]);
  }
  for (const list of data.trades.values()) list.sort((a, b) => a.atMs - b.atMs);
  for (const p of input.picks.values()) {
    const name: PickName = { name: p.name, event: kalshiGameOf(p.event), league: p.event.slice(0, Math.max(0, p.event.indexOf("-"))), market: "", startMs: p.expectedMs };
    data.names.set(p.ticker, name);
    if (p.value !== null && p.settledMs > 0) data.settled.set(p.ticker, { value: p.value, atMs: p.settledMs });
  }
  for (const [symbol, rows] of input.candles) {
    const ticks: PickTicks = { at: [], bid: [], ask: [] };
    for (const r of rows) {
      const i = indexOf(r.t);
      if (i < 0 || i >= data.readings.length) continue;
      // two lines of one minute: the later stands
      if (ticks.at.length && ticks.at[ticks.at.length - 1] === i) {
        ticks.bid[ticks.bid.length - 1] = r.bid;
        ticks.ask[ticks.ask.length - 1] = r.ask;
        continue;
      }
      ticks.at.push(i);
      ticks.bid.push(r.bid);
      ticks.ask.push(r.ask);
    }
    if (ticks.at.length) data.ticks.set(symbol, ticks);
  }
  return data;
}
