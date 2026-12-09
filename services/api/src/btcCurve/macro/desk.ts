/**
 * The operator's view of the index contracts: what it is made of, before it is a page
 * (deskHtml.ts).
 *
 * Three screens over one set of contracts, the S&P 500 and Nasdaq 100 ladders that settle in
 * 15 minutes or on the hour:
 *
 *   NOW      what the service holds at this moment: is the market open, is Kalshi's book being
 *            recorded, how old the price under each fair price is, whether a futures tick file
 *            is held, and the contracts in their final hour with the Kalshi prices outside the
 *            band. A flag here is a lead: the price under it is a stand-in until a firm's ticks
 *            arrive, and the page says so.
 *   RECORD   the replay (replay.ts) laid out to be read: one line for each kind of contract,
 *            the detail folded away, and every price taken as a list that can be sorted,
 *            filtered and downloaded.
 *   RULES    what counts as a price taken, which price is under a fair price, how a result is
 *            judged, how Kalshi settled these contracts on the days replayed, and the settings
 *            in force.
 *
 * For the operator only: it is worked from Kalshi's trades and books and says how each figure
 * is made. Nothing here places an order.
 */

import { ASSETS, etParts, etToUtcMs } from "./contracts";
import { readingGoodUntilMs } from "./feed";
import { FEW_LADDERS } from "./grade";
import { MINUTE_SYMBOLS, MINUTE_TENORS } from "./minutes";
import { nextSession, sessionOpen } from "./model";
import { cutName, widerError, type IndexReplay, type ReplayKind, type SettleLine, type StreamWindow, type TakeLine, type TapeTrade } from "./replay";
import { nearRows, type LadderView, type MacroReport, type RowView } from "./report";
import { KILL_FIELDS, killWords, type KillBook } from "./rules";
import type { AssetId, Side } from "./types";

/** the markets and kinds of contract on the view, and how long before settling a ladder is in play */
export const DESK_MARKETS: readonly AssetId[] = ASSETS.filter((a) => MINUTE_SYMBOLS[a.id] !== undefined).map((a) => a.id);
export const DESK_KINDS: readonly ReplayKind[] = MINUTE_TENORS.filter((t): t is ReplayKind => t === "fifteen" || t === "hourly");
export const DESK_WITHIN_MS = 3_600_000;
/** contracts shown either side of the money on a ladder */
export const DESK_ROWS_EACH_SIDE = 4;

/** Kalshi's order book stream as the collector holds it. */
export interface DeskStream {
  on: boolean;
  /** why it is off, when it is */
  why?: string;
  connected: boolean;
  connectedSince: string | null;
  /** minutes before a contract settles from which its book is watched */
  aheadMin: number;
  watching: number;
  holes: number;
  linesWritten: number;
  writtenTodayMb: number;
  dayLimitReached?: boolean;
  lastError?: string;
}

export interface DeskRow {
  ticker: string;
  label: string;
  /** null when there is no bid, or no offer */
  bidCents: number | null;
  bidQty: number;
  askCents: number | null;
  askQty: number;
  fairCents: number | null;
  lowCents: number | null;
  highCents: number | null;
  outside: { side: Side; priceCents: number; qty: number; pastBandCents: number; confirmed: boolean } | null;
}

export interface DeskLadder {
  event: string;
  marketId: AssetId;
  /** "S&P 500, 15 minute" */
  kind: string;
  settlesAt: string;
  secondsLeft: number;
  /** the price its fair prices are set against, and how old it was at the reading */
  price: number | null;
  priceAgeSec: number | null;
  /** what the swing was read from; null when no fair price is given */
  swing: "options" | "minutes" | null;
  /** fair prices are given and held against Kalshi's */
  graded: boolean;
  /** why not, when not */
  why: string | null;
  spreadCents: number | null;
  outside: number;
  rows: DeskRow[];
}

export interface DeskOutside {
  ticker: string;
  label: string;
  kind: string;
  settlesAt: string;
  secondsLeft: number;
  side: Side;
  priceCents: number;
  qty: number;
  fairCents: number;
  lowCents: number;
  highCents: number;
  pastBandCents: number;
  confirmed: boolean;
}

export interface DeskNow {
  at: string;
  /** null before the first reading */
  reading: { at: string; ageSec: number; everySec: number; current: boolean } | null;
  session: { open: boolean; closesAt: string | null; opensAt: string | null };
  prices: Array<{ marketId: AssetId; market: string; price: number | null; ageSec: number | null; what: string | null }>;
  stream: DeskStream;
  ticks: { files: number; newestDay: string | null };
  /** whether a replay is held: ready, being read, or not asked for yet */
  record: "ready" | "reading" | "none";
  inPlay: DeskLadder[];
  /** the next ladder of these kinds to settle, when none is in its final hour */
  next: { kind: string; settlesAt: string } | null;
  outside: DeskOutside[];
}

const cents = (v: number): number => Math.round(v * 100) / 100;

function deskRow(r: RowView): DeskRow {
  const o = r.buy ?? r.sell;
  return {
    ticker: r.ticker,
    label: r.label,
    bidCents: r.bidCents > 0 ? r.bidCents : null,
    bidQty: r.bidCents > 0 ? r.bidQty : 0,
    askCents: r.askCents < 100 ? r.askCents : null,
    askQty: r.askCents < 100 ? r.askQty : 0,
    fairCents: r.fair ? cents(r.fair.p * 100) : null,
    lowCents: r.fair ? cents(r.fair.lo * 100) : null,
    highCents: r.fair ? cents(r.fair.hi * 100) : null,
    outside: o ? { side: o.side, priceCents: o.priceCents, qty: o.qty, pastBandCents: cents(o.pastBandCents), confirmed: o.confirmed } : null,
  };
}

const onDesk = (id: AssetId, l: Pick<LadderView, "tenor">): boolean => DESK_MARKETS.includes(id) && (DESK_KINDS as readonly string[]).includes(l.tenor);

/**
 * What the Now screen shows, as of `nowMs`. `report` is the latest reading (null before the
 * first); the rest is what the collector holds beside it.
 */
export function deskNow(report: MacroReport | null, nowMs: number, held: { stream: DeskStream; ticks: { files: number; newestDay: string | null }; record: DeskNow["record"] }): DeskNow {
  const open = sessionOpen(nowMs);
  const p = etParts(nowMs);
  const session = { open, closesAt: open ? new Date(etToUtcMs(p.y, p.m, p.d, 16, 0)).toISOString() : null, opensAt: open ? null : new Date(nextSession(nowMs)).toISOString() };
  const base = { at: new Date(nowMs).toISOString(), session, stream: held.stream, ticks: held.ticks, record: held.record };
  if (!report) return { ...base, reading: null, prices: DESK_MARKETS.map((id) => ({ marketId: id, market: ASSETS.find((a) => a.id === id)?.name ?? id, price: null, ageSec: null, what: null })), inPlay: [], next: null, outside: [] };

  const readMs = Date.parse(report.at);
  const assets = report.assets.filter((a) => DESK_MARKETS.includes(a.id));
  const ladders = assets.flatMap((a) => a.ladders.filter((l) => onDesk(a.id, l)).map((l) => ({ a, l, left: Date.parse(l.settlesAt) - nowMs })));
  const inPlay: DeskLadder[] = ladders
    .filter((x) => x.left > 0 && x.left <= DESK_WITHIN_MS)
    .sort((x, y) => x.left - y.left || x.l.event.localeCompare(y.l.event))
    .map(({ a, l, left }) => {
      const rows = nearRows(l, DESK_ROWS_EACH_SIDE).map(deskRow);
      return {
        event: l.event,
        marketId: a.id,
        kind: cutName(a.id, l.tenor as ReplayKind),
        settlesAt: l.settlesAt,
        secondsLeft: Math.round(left / 1000),
        price: l.read?.price ?? null,
        priceAgeSec: l.read ? Math.max(0, Math.round((readMs - l.read.atMs) / 1000)) : null,
        swing: l.swingKind,
        graded: l.notGraded === null && l.noFair === null && l.rows.some((r) => r.fair !== null),
        why: l.noFair ?? l.notGraded,
        spreadCents: l.spreadCents,
        outside: l.rows.filter((r) => r.buy !== null || r.sell !== null).length,
        rows,
      };
    });
  const events = new Map(inPlay.map((l) => [l.event, l] as const));
  const outside: DeskOutside[] = report.standouts.flatMap((s) => {
    const l = events.get(s.event);
    return l ? [{ ticker: s.ticker, label: s.label, kind: l.kind, settlesAt: s.settlesAt, secondsLeft: l.secondsLeft, side: s.side, priceCents: s.priceCents, qty: s.qty, fairCents: cents(s.fairCents), lowCents: cents(s.bandLoCents), highCents: cents(s.bandHiCents), pastBandCents: cents(s.pastBandCents), confirmed: s.confirmed }] : [];
  });
  const later = ladders.filter((x) => x.left > DESK_WITHIN_MS).sort((x, y) => x.left - y.left)[0];
  return {
    ...base,
    reading: { at: report.at, ageSec: Math.max(0, Math.round((nowMs - readMs) / 1000)), everySec: report.intervalSec, current: nowMs <= readingGoodUntilMs(report) },
    prices: DESK_MARKETS.map((id) => {
      const a = assets.find((x) => x.id === id);
      const read = a?.reference?.read ?? null;
      return { marketId: id, market: a?.name ?? ASSETS.find((x) => x.id === id)?.name ?? id, price: read?.price ?? null, ageSec: read ? Math.max(0, Math.round((nowMs - read.atMs) / 1000)) : null, what: a?.reference?.what ?? null };
    }),
    inPlay,
    next: inPlay.length || !later ? null : { kind: cutName(later.a.id, later.l.tenor as ReplayKind), settlesAt: later.l.settlesAt },
    outside,
  };
}

/* ---- the list of prices taken ---- */

export type TakenSource = "tape" | "stream";
export const TAKEN_SORTS = ["at", "cents", "hedgedCents", "contracts", "secondsLeft", "priceCents", "seconds"] as const;
export type TakenSort = (typeof TAKEN_SORTS)[number];
export const TAKEN_PAGE = 50;
export const TAKEN_PAGE_MAX = 500;

export interface TakenAsk {
  source: TakenSource;
  kind: string | null;
  side: "buy" | "sell" | null;
  day: string | null;
  sort: TakenSort;
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

export const TAKEN_DEFAULT: TakenAsk = { source: "tape", kind: null, side: null, day: null, sort: "at", dir: "desc", offset: 0, limit: TAKEN_PAGE };

/** What a call asks of the list, read off its address. A string is why it cannot be read. */
export function takenAsk(params: URLSearchParams): TakenAsk | string {
  const source = params.get("source") || "tape";
  if (source !== "tape" && source !== "stream") return "source: tape or stream";
  const side = params.get("side") || null;
  if (side !== null && side !== "buy" && side !== "sell") return "side: buy or sell";
  const day = params.get("day") || null;
  if (day !== null && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return "day: YYYY-MM-DD";
  const sort = (params.get("sort") || "at") as TakenSort;
  if (!TAKEN_SORTS.includes(sort)) return `sort: one of ${TAKEN_SORTS.join(", ")}`;
  const dir = params.get("dir") || "desc";
  if (dir !== "asc" && dir !== "desc") return "dir: asc or desc";
  const whole = (name: string, fallback: number, max: number): number | string => {
    const raw = params.get(name);
    if (raw === null || raw === "") return fallback;
    return /^\d+$/.test(raw) && Number(raw) <= max ? Number(raw) : `${name}: a whole number up to ${max}`;
  };
  const offset = whole("offset", 0, 10_000_000);
  if (typeof offset === "string") return offset;
  const limit = whole("limit", TAKEN_PAGE, TAKEN_PAGE_MAX);
  if (typeof limit === "string") return limit;
  return { source, kind: (params.get("kind") || null)?.slice(0, 60) ?? null, side, day, sort, dir, offset, limit: Math.max(1, limit) };
}

/** The same asking as the end of an address, with anything in `over` changed; what is the default is left out. */
export function takenQuery(ask: TakenAsk, over: Partial<TakenAsk> = {}): string {
  const a = { ...ask, ...over };
  const q = new URLSearchParams();
  if (a.source !== "tape") q.set("source", a.source);
  if (a.kind) q.set("kind", a.kind);
  if (a.side) q.set("side", a.side);
  if (a.day) q.set("day", a.day);
  if (a.sort !== "at") q.set("sort", a.sort);
  if (a.dir !== "desc") q.set("dir", a.dir);
  if (a.offset) q.set("offset", String(a.offset));
  if (a.limit !== TAKEN_PAGE) q.set("limit", String(a.limit));
  return q.toString();
}

/** One price taken, from either record. The stream's own fields are null on a row off the tape. */
export interface TakenRow {
  at: string;
  ticker: string;
  kind: string;
  side: "buy" | "sell";
  priceCents: number;
  fairCents: number;
  lowCents: number;
  highCents: number;
  feeCents: number;
  contracts: number;
  secondsLeft: number;
  priceAgeSec: number;
  paid: 0 | 1;
  cents: number;
  hedgedCents: number | null;
  /** how long the price stood outside the band, seconds; the stream only */
  seconds: number | null;
  openedBy: StreamWindow["openedBy"] | null;
  cutShort: boolean;
  traded: number | null;
}

const ofTape = (t: TapeTrade): TakenRow => ({ at: t.at, ticker: t.ticker, kind: t.kind, side: t.side, priceCents: t.priceCents, fairCents: t.fairCents, lowCents: t.lowCents, highCents: t.highCents, feeCents: t.feeCents, contracts: t.contracts, secondsLeft: t.secondsLeft, priceAgeSec: t.priceAgeSec, paid: t.paid, cents: t.cents, hedgedCents: t.hedgedCents, seconds: null, openedBy: null, cutShort: false, traded: null });
const ofStream = (w: StreamWindow): TakenRow => ({ at: w.from, ticker: w.ticker, kind: w.kind, side: w.side, priceCents: w.priceCents, fairCents: w.fairCents, lowCents: w.lowCents, highCents: w.highCents, feeCents: w.feeCents, contracts: w.contracts, secondsLeft: w.secondsLeft, priceAgeSec: w.priceAgeSec, paid: w.paid, cents: w.cents, hedgedCents: w.hedgedCents, seconds: w.seconds, openedBy: w.openedBy, cutShort: w.cutShort, traded: w.traded });

export interface TakenPage {
  ask: TakenAsk;
  /** every price taken on that record, the ones held in the list, and whether those are all of them */
  taken: number;
  held: number;
  heldIsAll: boolean;
  /** what the filters leave, and its plain mean: picked after the fact, so a count and not a result */
  matched: number;
  meanCents: number | null;
  meanHedgedCents: number | null;
  rows: TakenRow[];
  /** what the filters can be set to */
  kinds: string[];
  days: string[];
  hasStream: boolean;
}

function matchedRows(replay: IndexReplay, ask: TakenAsk): { all: TakenRow[]; rows: TakenRow[] } {
  const all = ask.source === "stream" ? (replay.stream?.list ?? []).map(ofStream) : replay.tape.list.map(ofTape);
  const rows = all.filter((r) => (!ask.kind || r.kind === ask.kind) && (!ask.side || r.side === ask.side) && (!ask.day || r.at.slice(0, 10) === ask.day));
  const sign = ask.dir === "asc" ? 1 : -1;
  const key = ask.sort;
  rows.sort((a, b) => {
    if (key === "at") return sign * (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
    const x = a[key];
    const y = b[key];
    // a row with no figure goes last whichever way the rest are sorted
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return sign * (x - y) || (a.at < b.at ? 1 : -1);
  });
  return { all, rows };
}

/** One page of the list as asked for. */
export function takenPage(replay: IndexReplay, ask: TakenAsk): TakenPage {
  const { all, rows } = matchedRows(replay, ask);
  const mean = (xs: number[]): number | null => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 100) / 100 : null);
  const hedged = rows.flatMap((r) => (r.hedgedCents === null ? [] : [r.hedgedCents]));
  const record = ask.source === "stream" ? replay.stream : replay.tape;
  return {
    ask,
    taken: record?.taken.all?.taken ?? 0,
    held: all.length,
    heldIsAll: record?.listIsAll ?? true,
    matched: rows.length,
    meanCents: mean(rows.map((r) => r.cents)),
    meanHedgedCents: hedged.length === rows.length ? mean(hedged) : null,
    rows: rows.slice(ask.offset, ask.offset + ask.limit),
    kinds: [...new Set(all.map((r) => r.kind))].sort(),
    days: [...new Set(all.map((r) => r.at.slice(0, 10)))].sort().reverse(),
    hasStream: replay.stream !== null,
  };
}

const NY_STAMP = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
/** A time as New York writes it, to the second: 2026-12-08 15:56:59. */
export const newYorkStamp = (iso: string): string => NY_STAMP.format(new Date(iso)).replace(",", "");

const CSV_HEAD = ["time_utc", "time_new_york", "contract", "kind", "side", "price_cents", "fair_cents", "band_low_cents", "band_high_cents", "fee_cents", "contracts", "minutes_left", "index_price_age_sec", "settled_yes", "cents_after_fee", "cents_with_offset"];
const CSV_STREAM = ["opened_by", "outside_band_sec", "record_ended_first", "traded_there"];

/** Every row the filters leave, in the order asked for, as a file a spreadsheet opens. */
export function takenCsv(replay: IndexReplay, ask: TakenAsk): string {
  const { rows } = matchedRows(replay, ask);
  const stream = ask.source === "stream";
  const cell = (v: string | number | null): string => (v === null ? "" : typeof v === "number" ? String(v) : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const out = [[...CSV_HEAD, ...(stream ? CSV_STREAM : [])].join(",")];
  for (const r of rows) {
    out.push(
      [r.at, newYorkStamp(r.at), r.ticker, r.kind, r.side === "buy" ? "bought" : "sold", r.priceCents, r.fairCents, r.lowCents, r.highCents, r.feeCents, r.contracts, Math.round(r.secondsLeft / 6) / 10, r.priceAgeSec, r.paid ? "yes" : "no", r.cents, r.hedgedCents, ...(stream ? [r.openedBy === "price" ? "the index moved" : "the quote moved", r.seconds, r.cutShort ? "yes" : "no", r.traded] : [])]
        .map(cell)
        .join(","),
    );
  }
  return `${out.join("\n")}\n`;
}

/* ---- how a line of takings reads ---- */

export type ReadsAs = "gain" | "loss" | "unclear" | "few";

/**
 * A line of takings in one word. Gain or loss only when the figure is more than twice its
 * error from nothing, on FEW_LADDERS ladders or more, and the figure with the futures offset
 * (which takes part of the day's direction out) says the same. Anything short of that is
 * not clear.
 */
export function readsAs(c: TakeLine): ReadsAs {
  const se = widerError(c);
  if (c.ladders < FEW_LADDERS || se === null) return "few";
  const clear = (v: number, e: number | null): -1 | 0 | 1 => (e === null || Math.abs(v) <= 2 * e ? 0 : v > 0 ? 1 : -1);
  const raw = clear(c.centsEach, se);
  const hedged = c.hedged ? clear(c.hedged.centsEach, widerError(c.hedged)) : raw;
  return raw !== 0 && raw === hedged ? (raw > 0 ? "gain" : "loss") : "unclear";
}

/* ---- the rules screen ---- */

export interface DeskSettings {
  readingEverySec: number;
  minPastBandCents: number;
  replayDays: number;
  stream: { on: boolean; why: string | null; aheadMin: number; rowsEachSide: number; priceEverySec: number; retainDays: number; maxMbADay: number };
  /** what the sheet a partner's engine is handed ranks among, in words */
  sheet: string;
}

export interface DeskRules {
  watched: Array<{ kind: string; series: string; settlesOn: string; stops: { set: boolean; given: boolean; lines: string[] } }>;
  /** how Kalshi settled these contracts on the days replayed; null while no replay is held */
  settlement: { days: string[]; lines: SettleLine[] } | null;
  settings: DeskSettings;
}

/** What the Rules screen shows. `replay` is the one held, if one is (it is not built for this). */
export function deskRules(book: KillBook, replay: IndexReplay | null, settings: DeskSettings): DeskRules {
  const watched = ASSETS.filter((a) => DESK_MARKETS.includes(a.id)).flatMap((a) =>
    a.series
      .filter((x) => (DESK_KINDS as readonly string[]).includes(x.tenor))
      .map((x) => {
        const { kill, set } = book.of(a.id, x.tenor, x.ticker);
        const w = killWords(kill);
        return { kind: cutName(a.id, x.tenor as ReplayKind), series: x.ticker, settlesOn: a.settlesOn, stops: { set, given: KILL_FIELDS.some((field) => kill[field] !== null), lines: [w.jump, w.levels, w.pulls, ...(w.note ? [w.note] : [])] } };
      }),
  );
  return { watched: watched.sort((x, y) => x.kind.localeCompare(y.kind)), settlement: replay ? { days: replay.days, lines: replay.tape.settlement } : null, settings };
}
