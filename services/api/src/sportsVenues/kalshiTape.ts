/**
 * Kalshi's game-winner markets, from the market data it gives out to anyone: no key, no account,
 * GET only. Three things are read.
 *
 *   The settled markets of a series (KXNFLGAME, KXNBAGAME, KXNHLGAME, KXMLBGAME): each market's
 *   result and the contracts traded on it.
 *
 *   Every trade of a market: time to the microsecond, price, size, and WHICH SIDE TOOK THE
 *   PRICE. Recent trades are under /markets/trades and older ones under /historical/trades; a
 *   market that was open when the older ones were moved has trades in both, so both are read
 *   and the trades are told apart by their id. A market is whole when its trades add to the
 *   contracts Kalshi gives for it.
 *
 *   The series itself, for the fee.
 *
 * A game is one event with two markets, one for each club:
 * `KX{LEAGUE}GAME-{yy}{MON}{dd}[{HHMM}]{AWAY}{HOME}[G1|G2]-{CLUB}`. Baseball carries the
 * scheduled start (Eastern) and a G1 or G2 on the games of a doubleheader. This file turns the
 * two markets' trades into the game file the replay reads for every other exchange
 * (tapeReplay.ts).
 *
 * HOW A TRADE IS READ. Each market is a Yes and a No on one club. Selling a Yes and buying a No
 * are the same order on Kalshi's book, and the feed gives the side the order that took the
 * price was on.
 *
 *   An order that took the price on the Yes side of a club's market is a ticket on that club:
 *   that many contracts, at that price, at that moment.
 *
 *   An order that took the price on the No side is a Yes sold at the price a resting buyer was
 *   showing. It is a price a holder of that club was really paid, for that many contracts at
 *   that moment. These are the only sale prices used, and nothing is taken off them: the feed
 *   says which way the trade went, so it is not read from the price.
 *
 *   Fills of one microsecond on one side of one market are ONE ORDER filled against several
 *   resting orders (no microsecond in the games looked at has fills on both sides). They are
 *   one ticket at the order's average price, up; as a sale they are kept at the lowest price
 *   the order was filled at.
 *
 * WHAT THE FEED DOES NOT SAY.
 *
 *   Who traded, and why. A customer, a market maker and a program are the same row, and so are
 *   a new ticket and a holder of the No getting out. All are counted as a ticket on the club,
 *   as a buy that closes a position is on every other tape here.
 *
 *   Tickets on a club taken as a No on the other club's market. They are not counted as
 *   tickets, so the count is under the true one. A holder of a Yes who gets out is on the No
 *   side too, and nothing tells the two apart: counted as tickets, every customer's exit from
 *   one club would be a new ticket on the other.
 *
 *   The start, the clubs' names and who was at home. They come from a public schedule (ESPN's
 *   scoreboard, no key; the reader is in rothera.ts), matched on the league, the day and the two
 *   clubs. The schedule's result is kept beside Kalshi's: a game the schedule does not have as
 *   final, or whose winner it has the other way round, is not counted.
 *
 *   The book. There is none in the feed, so a lock is priced only at a trade.
 *
 * WHAT IS LEFT OUT. Block trades (agreed away from the book). A game that ended with no winner:
 * a tie pays 50 cents on each club.
 */

import { priceOfDollars, quantityOf } from "./lockMath";
import { dayPlus, type ScheduleGame } from "./rothera";
import type { Capsule, TapeTrade } from "./tapeReplay";
import type { Side } from "./types";

export const KALSHI_LEAGUES = ["NFL", "NBA", "NHL", "MLB"] as const;
export type KalshiLeague = (typeof KALSHI_LEAGUES)[number];
export const KALSHI_SERIES: Record<KalshiLeague, string> = { NFL: "KXNFLGAME", NBA: "KXNBAGAME", NHL: "KXNHLGAME", MLB: "KXMLBGAME" };

const TICKER = /^KX(NFL|NBA|NHL|MLB)GAME-(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(\d{4})?([A-Z]+?)(G[12])?-([A-Z]+)$/;
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const two = (n: number): string => String(n).padStart(2, "0");
const WHOLE = 10_000;

export interface KalshiSymbol {
  league: KalshiLeague;
  /** the game's day as the ticker has it, YYYY-MM-DD: the Eastern day */
  day: string;
  /** the scheduled start as the ticker has it, minutes into the Eastern day; null when it has none */
  minutes: number | null;
  /** the ticker less the club: "KXNFLGAME-26NOV16LACBAL" */
  event: string;
  /** the two clubs' codes in the ticker's order */
  clubs: [string, string];
  /** the club this market is on */
  club: string;
  /** 1 or 2 for a game of a doubleheader, 0 for any other */
  nth: number;
}

/** A game-winner market of the leagues read, or null. */
export function kalshiSymbol(ticker: string): KalshiSymbol | null {
  const m = TICKER.exec(ticker);
  if (!m) return null;
  const [, league, yy, mon, dd, hhmm, pair, nth, club] = m;
  const first = pair.startsWith(club) && pair.length > club.length;
  const last = pair.endsWith(club) && pair.length > club.length;
  if (first === last) return null;
  const day = Number(dd);
  const minutes = hhmm ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2)) : null;
  if (day < 1 || day > 31 || (minutes !== null && (minutes >= 24 * 60 || Number(hhmm.slice(2)) > 59))) return null;
  return {
    league: league as KalshiLeague,
    day: `20${yy}-${two(MONTHS.indexOf(mon) + 1)}-${two(day)}`,
    minutes,
    event: ticker.slice(0, ticker.lastIndexOf("-")),
    clubs: first ? [club, pair.slice(club.length)] : [pair.slice(0, pair.length - club.length), club],
    club,
    nth: nth ? Number(nth.slice(1)) : 0,
  };
}

const text = (x: unknown): string => (typeof x === "string" ? x : "");

/** A settled market as the list gives it. */
export interface KalshiMarket {
  ticker: string;
  /** true when it paid $1, false when it paid $0, null for anything else (a tie pays 50 cents) */
  won: boolean | null;
  /** contracts traded on it, as Kalshi gives them: hundredths */
  qty: number;
}
export function kalshiMarketOf(raw: unknown): KalshiMarket | null {
  const m = (raw ?? {}) as { ticker?: unknown; result?: unknown; volume_fp?: unknown; volume?: unknown };
  const ticker = text(m.ticker);
  if (!ticker || !kalshiSymbol(ticker)) return null;
  const result = text(m.result);
  return { ticker, won: result === "yes" ? true : result === "no" ? false : null, qty: quantityOf(text(m.volume_fp) || Number(m.volume) || 0) };
}

/** One fill of the trade feed. */
export interface KalshiFill {
  id: string;
  /** microseconds since 1970 */
  tUs: number;
  /** the order that took the price was on the Yes side */
  yes: boolean;
  /** the Yes price, hundredths of a cent */
  price: number;
  /** hundredths of a contract */
  qty: number;
  block: boolean;
}

/** "2026-11-17T04:19:57.123456Z" as microseconds since 1970. Null when it is not that. */
export function kalshiMicros(stamp: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?Z$/.exec(stamp.trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isFinite(ms) ? ms * 1000 + Number(`${m[7] ?? ""}000000`.slice(0, 6)) : null;
}

/** A row of the trade feed, or null when it does not read: no side, no time, a price outside 0 to $1. */
export function kalshiFillOf(raw: unknown): KalshiFill | null {
  const r = (raw ?? {}) as { trade_id?: unknown; created_time?: unknown; taker_side?: unknown; yes_price_dollars?: unknown; count_fp?: unknown; is_block_trade?: unknown };
  const tUs = kalshiMicros(text(r.created_time));
  const side = text(r.taker_side);
  const price = priceOfDollars(text(r.yes_price_dollars));
  const qty = quantityOf(text(r.count_fp));
  if (!text(r.trade_id) || tUs === null || (side !== "yes" && side !== "no") || !(price > 0 && price < WHOLE) || !qty) return null;
  return { id: text(r.trade_id), tUs, yes: side === "yes", price, qty, block: r.is_block_trade === true };
}

/** A fill as the line kept of it, and back: `micros,y|n,price,qty`. Block trades are not kept. */
export const fillLine = (f: Pick<KalshiFill, "tUs" | "yes" | "price" | "qty">): string => `${f.tUs},${f.yes ? "y" : "n"},${f.price},${f.qty}`;
export function fillOfLine(line: string): Pick<KalshiFill, "tUs" | "yes" | "price" | "qty"> | null {
  const f = line.split(",");
  const tUs = Number(f[0]);
  const price = Number(f[2]);
  const qty = Number(f[3]);
  return f.length === 4 && tUs > 0 && (f[1] === "y" || f[1] === "n") && price > 0 && price < WHOLE && qty > 0 ? { tUs, yes: f[1] === "y", price, qty } : null;
}

/** One order that took the price: its fills of one microsecond on one side. */
export interface KalshiOrder {
  /** epoch ms */
  t: number;
  yes: boolean;
  /** hundredths of a cent: a Yes order's average price, up; a No order's lowest Yes price */
  price: number;
  /** hundredths of a contract */
  qty: number;
  fills: number;
}

/** The orders of one market's fills, oldest first. The fills may come in any order. */
export function kalshiOrdersOf(fills: Iterable<Pick<KalshiFill, "tUs" | "yes" | "price" | "qty">>): KalshiOrder[] {
  const rows = [...fills].sort((a, b) => a.tUs - b.tUs || Number(a.yes) - Number(b.yes));
  const out: KalshiOrder[] = [];
  for (let i = 0; i < rows.length; ) {
    const first = rows[i];
    let qty = 0;
    let cost = 0;
    let low = first.price;
    let n = 0;
    for (; i < rows.length && rows[i].tUs === first.tUs && rows[i].yes === first.yes; i += 1) {
      qty += rows[i].qty;
      cost += rows[i].qty * rows[i].price;
      low = Math.min(low, rows[i].price);
      n += 1;
    }
    out.push({ t: Math.floor(first.tUs / 1000), yes: first.yes, price: first.yes ? Math.ceil(cost / qty - 1e-9) : low, qty, fills: n });
  }
  return out;
}

// ---------------------------------------------------------------------------
// the schedule: a game's start, its clubs' names and its result
// ---------------------------------------------------------------------------

/**
 * Kalshi's code for a club where the schedule writes another, or writes either (Utah's hockey
 * club is UTA on its scoreboard and UTAH in its list of clubs). The Rams are LA in Kalshi's
 * tickers of the 2025 season and LAR, the schedule's own, from 2026.
 */
const SCHEDULE_CODE: Record<KalshiLeague, Record<string, string>> = {
  NFL: { JAC: "JAX", LA: "LAR", WAS: "WSH" },
  NBA: { GSW: "GS", NOP: "NO", NYK: "NY", SAS: "SA", UTA: "UTAH", WAS: "WSH" },
  NHL: { UTA: "UTAH" },
  MLB: { AZ: "ARI", CWS: "CHW" },
};
/**
 * The days either side of the ticker's are tried for the NFL only: a game played abroad is
 * dated by the day where it is played. In the other leagues the same two clubs meet on the
 * days either side, so the day must be the ticker's own.
 */
const DAYS_TRIED: Record<KalshiLeague, readonly number[]> = { NFL: [0, -1, 1], NBA: [0], NHL: [0], MLB: [0] };
export const kalshiScheduleDays = (s: Pick<KalshiSymbol, "league" | "day">): string[] => DAYS_TRIED[s.league].map((d) => dayPlus(s.day, d));

/** Minutes into the Eastern day of a moment. */
function easternMinutes(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const at = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return at("hour") * 60 + at("minute");
}

/** What is known of one game: Kalshi's two markets and, once found, the schedule's game. */
export interface KalshiGameFacts {
  /** Kalshi's event: "KXNFLGAME-26NOV16LACBAL" */
  event: string;
  league: KalshiLeague;
  /** the two markets in the ticker's order, with their results and the contracts traded, hundredths */
  markets: [KalshiMarket, KalshiMarket];
  /** the schedule's game; null while it has no one game for the event */
  game: {
    scheduleId: string;
    startMs: number;
    /** the market of each side, as the schedule has the clubs */
    tickers: Record<Side, string>;
    names: Record<Side, string>;
    final: boolean;
    winner: Side | null;
  } | null;
}

/**
 * The schedule's game for an event, or null. The clubs must be the same two; which is at home
 * is the schedule's word. A doubleheader's games are told apart by their number, or by the
 * start the ticker carries when one game is plainly the nearer; with two games of the pair in a
 * day and neither to go by, which one it is cannot be said and none is given.
 */
export function kalshiScheduleMatch(markets: readonly [KalshiMarket, KalshiMarket], gamesOn: (day: string) => readonly ScheduleGame[]): KalshiGameFacts["game"] {
  const s = kalshiSymbol(markets[0].ticker);
  if (!s) return null;
  const code = SCHEDULE_CODE[s.league];
  // a club is the schedule's when the schedule writes Kalshi's code or the other one listed for it
  const is = (club: string, written: string): boolean => written === club || written === code[club];
  const [a, b] = s.clubs;
  for (const day of kalshiScheduleDays(s)) {
    const seen = new Set<string>();
    const games = gamesOn(day)
      .filter((g) => ((is(a, g.codes.away) && is(b, g.codes.home)) || (is(b, g.codes.away) && is(a, g.codes.home))) && !seen.has(g.id) && Boolean(seen.add(g.id)))
      .sort((x, y) => x.startMs - y.startMs);
    if (!games.length) continue;
    let g: ScheduleGame | null = null;
    if (s.nth) g = games[s.nth - 1] ?? null;
    else if (games.length === 1) g = games[0];
    else if (s.minutes !== null) {
      const far = games.map((x) => Math.abs(easternMinutes(x.startMs) - (s.minutes as number))).map((d, i) => [d, i] as const).sort((x, y) => x[0] - y[0]);
      if (far[0][0] < far[1][0]) g = games[far[0][1]];
    }
    if (!g) return null;
    const firstIsAway = is(a, g.codes.away);
    const tickerOf = (club: string): string => `${s.event}-${club}`;
    return {
      scheduleId: g.id,
      startMs: g.startMs,
      tickers: { away: tickerOf(firstIsAway ? s.clubs[0] : s.clubs[1]), home: tickerOf(firstIsAway ? s.clubs[1] : s.clubs[0]) },
      names: g.names,
      final: g.final,
      winner: g.winner,
    };
  }
  return null;
}

/** The games file, a line a game, and back. Ordered by event, so a rebuild changes only what is new. */
export function kalshiGamesFileOf(facts: Iterable<KalshiGameFacts>): string {
  const rows = [...facts].sort((a, b) => (a.event < b.event ? -1 : a.event > b.event ? 1 : 0));
  return rows.map((g) => JSON.stringify(g)).join("\n") + (rows.length ? "\n" : "");
}
export function kalshiFactsOfGamesFile(body: string): Map<string, KalshiGameFacts> {
  const out = new Map<string, KalshiGameFacts>();
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    try {
      const g = JSON.parse(line) as KalshiGameFacts;
      if (g && typeof g.event === "string" && Array.isArray(g.markets) && g.markets.length === 2 && g.markets.every((m) => m && typeof m.ticker === "string") && (g.game === null || Number.isFinite(g.game?.startMs))) out.set(g.event, g);
    } catch {
      // a torn line is passed over
    }
  }
  return out;
}

/** The events of a list of settled markets: the ones with both of their markets in it. */
export function kalshiEventsOf(markets: Iterable<KalshiMarket>): Map<string, [KalshiMarket, KalshiMarket]> {
  const byEvent = new Map<string, KalshiMarket[]>();
  for (const m of markets) {
    const s = kalshiSymbol(m.ticker);
    if (!s) continue;
    const list = byEvent.get(s.event) ?? [];
    if (!list.some((x) => x.ticker === m.ticker)) list.push(m);
    byEvent.set(s.event, list);
  }
  const out = new Map<string, [KalshiMarket, KalshiMarket]>();
  for (const [event, list] of byEvent) {
    if (list.length !== 2) continue;
    const s = kalshiSymbol(list[0].ticker) as KalshiSymbol;
    const first = list.find((m) => m.ticker.endsWith(`-${s.clubs[0]}`));
    const second = list.find((m) => m.ticker.endsWith(`-${s.clubs[1]}`));
    if (first && second && first !== second) out.set(event, [first, second]);
  }
  return out;
}

/** Why a game is or is not counted, as Kalshi settled it and the schedule has it. */
export type KalshiStanding = "counted" | "noStart" | "noResult" | "notBorneOut";
/** The side Kalshi paid: one market at $1 and the other at $0. Null for a tie or a market with no result. */
export function kalshiWinner(f: KalshiGameFacts): Side | null {
  if (!f.game) return null;
  const won = (ticker: string): boolean | null => f.markets.find((m) => m.ticker === ticker)?.won ?? null;
  const a = won(f.game.tickers.away);
  const h = won(f.game.tickers.home);
  return a === true && h === false ? "away" : h === true && a === false ? "home" : null;
}
export function kalshiStanding(f: KalshiGameFacts): KalshiStanding {
  if (!f.game) return "noStart";
  const winner = kalshiWinner(f);
  if (!winner) return "noResult";
  return f.game.final && f.game.winner === winner ? "counted" : "notBorneOut";
}

// ---------------------------------------------------------------------------
// a game
// ---------------------------------------------------------------------------

export interface KalshiGame {
  facts: KalshiGameFacts;
  /** the orders that took the price on each side's market, oldest first */
  orders: Record<Side, KalshiOrder[]>;
}

/**
 * The game as the replay reads one, or null while the schedule has no game for it. A Yes order
 * on a club's market is a buy on that side; a No order on it is a sale on that side at its
 * price. No book.
 */
export function capsuleOfKalshi(g: KalshiGame): Capsule | null {
  const game = g.facts.game;
  if (!game) return null;
  const trades = (side: Side): TapeTrade[] => g.orders[side].map((o) => ({ t: o.t, qty: o.qty, price: o.price, buy: o.yes }));
  return {
    event: g.facts.event,
    league: g.facts.league.toLowerCase(),
    awayName: game.names.away,
    homeName: game.names.home,
    startMs: game.startMs,
    symbols: game.tickers,
    trades: { away: trades("away"), home: trades("home") },
    book: { away: [], home: [] },
    winner: kalshiWinner(g.facts),
    lastId: { away: "", home: "" },
  };
}
