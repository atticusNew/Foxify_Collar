/**
 * Rothera, the exchange Robinhood owns with Susquehanna (Rothera Markets), from the files it
 * publishes each day at publicfiles.rotheramarkets.com. No key, no account. Two files a day:
 *
 *   trades_eod    every trade: contract, time to the nanosecond, price, size
 *   mkt_eod       every listed contract: volume, open interest, the settlement price, and the
 *                 contracts delivered on the day it settles
 *
 * A game is the two winner contracts of one event: `{LEAGUE}GAME-{yy}{MON}{d}{AWAY}{HOME}-{CLUB}`,
 * with a 1 or 2 after the clubs for the games of a doubleheader. This file turns their rows into
 * the same game file the replay reads for Crypto.com (tapeReplay.ts), so one replay serves both.
 * The leagues read are MLB, NFL, NBA and NHL. College football is listed too and is left out:
 * its club codes are the exchange's own and cannot be matched to a schedule with certainty.
 *
 * WHAT THE FILES DO NOT SAY, and what is done about each.
 *
 *   Which side started a trade. The replay needs it: a buy is a position opened, a sale is a
 *   price a holder was really paid. It is read from the price, the way it is for DKeX
 *   (sideOfPrints in dkex.ts, checked there against an exchange that publishes the side). The
 *   book here is wider than a cent: of the trades whose price and the other contract's last
 *   price add to more than a dollar, 96 in 100 add to 101, 102 or 103 cents (pairWidths counts
 *   them, and the record keeps the count). So a trade read as a sale is kept THREE CENTS UNDER
 *   its price (ROTHERA_SALE_UNDER): if the reading is wrong and it was a buy, the price counted
 *   is still at or under the bid of a book up to three cents wide. ROTHERA_READING is how far
 *   the whole reading is off where the truth is published.
 *
 *   The start, the clubs' names, and who was at home. The symbol gives the Eastern day and the
 *   two clubs' codes, away first. The start and the names come from a public schedule (ESPN's
 *   scoreboard, no key), matched on the league, the day and the two codes. The schedule's own
 *   result is kept beside it: a game the schedule does not have as final, or whose winner it
 *   has the other way round, is not counted.
 *
 *   The book. There is none, so a lock is priced only at a trade read as a sale.
 *
 *   Who traded. Robinhood's customers, the exchange's market makers and any other member alike.
 */

import { csvFields, sideOfPrints, type SidedPrint } from "./dkex";
import { priceOfDollars, quantityOf } from "./lockMath";
import type { Capsule, TapeTrade } from "./tapeReplay";
import type { Side } from "./types";

export const ROTHERA_FILES_HOST = "https://publicfiles.rotheramarkets.com";
export const ROTHERA_LEAGUES = ["MLB", "NFL", "NBA", "NHL"] as const;
export type RotheraLeague = (typeof ROTHERA_LEAGUES)[number];
/** a row of either file that is about a game-winner contract of the leagues read */
export const ROTHERA_GAME_ROW = /(?:MLB|NFL|NBA|NHL)GAME-/;
/** a row about a game-winner contract of any league, college football with them */
export const ROTHERA_ANY_GAME_ROW = /[A-Z]GAME-\d/;
/** what a trade read as a sale is kept under its price, hundredths of a cent: the width of the book at its widest, but for a trade in twenty or so */
export const ROTHERA_SALE_UNDER = 300;
/**
 * How far the reading is off, measured on the games of a tape that publishes the side (the
 * tapes shipped in tapeSeed), read the way this file reads Rothera: percent and points, each
 * rounded. The tickets counted, the share that could take the whole stake back, the cash that
 * returns to losing tickets and the share of losing tickets that had been ahead all come out
 * under the truth; the cash a loss limit at half returns comes out over it.
 * tests/sportsRothera.test.ts measures them again and holds these to it.
 */
export const ROTHERA_READING = { games: 31, ticketsUnder: 11, backUnder: 3, returnedUnder: 8, aheadUnder: 2, limitCashOver: 3 };

const GAME = /^(MLB|NFL|NBA|NHL)GAME-(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{1,2})([A-Z]+?)([12]?)-([A-Z]+)$/;
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const two = (n: number): string => String(n).padStart(2, "0");

export interface RotheraSymbol {
  league: RotheraLeague;
  /** the game's day as the symbol has it, YYYY-MM-DD: the Eastern day */
  day: string;
  /** the symbol less the club: "NFLGAME-26NOV15SEALV" */
  event: string;
  /** the two clubs' codes as the exchange writes them, away first */
  away: string;
  home: string;
  /** the club this contract pays on, and which of the two it is */
  club: string;
  side: Side;
  /** 1 or 2 for a game of a doubleheader, 0 for any other */
  nth: number;
}

/** A game-winner contract of the leagues read, or null. */
export function rotheraSymbol(symbol: string): RotheraSymbol | null {
  const m = GAME.exec(symbol);
  if (!m) return null;
  const [, league, yy, mon, dd, pair, nth, club] = m;
  const first = pair.startsWith(club) && pair.length > club.length;
  const last = pair.endsWith(club) && pair.length > club.length;
  if (first === last) return null;
  const day = Number(dd);
  if (day < 1 || day > 31) return null;
  return {
    league: league as RotheraLeague,
    day: `20${yy}-${two(MONTHS.indexOf(mon) + 1)}-${two(day)}`,
    event: symbol.slice(0, symbol.lastIndexOf("-")),
    away: first ? club : pair.slice(0, pair.length - club.length),
    home: first ? pair.slice(club.length) : club,
    club,
    side: first ? "away" : "home",
    nth: Number(nth || 0),
  };
}

/** "2026-11-16T00:51:07.5473285Z" as epoch ms, the rest of the second dropped. Null when it is not that. */
export function rotheraMs(stamp: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?Z$/.exec(stamp.trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isFinite(ms) ? ms + Number(`${m[7] ?? ""}000`.slice(0, 3)) : null;
}

export interface RotheraPrint {
  symbol: string;
  /** epoch ms */
  t: number;
  /** hundredths of a cent */
  price: number;
  /** hundredths of a contract */
  qty: number;
}
/** A trades row: `timestamp,contract,price,quantity`, quoted or not. Null for the header or a row that does not read. */
export function rotheraPrintOf(row: string): RotheraPrint | null {
  const f = csvFields(row.trimEnd());
  if (f.length < 4) return null;
  const t = rotheraMs(f[0]);
  const price = priceOfDollars(f[2]);
  const qty = quantityOf(f[3]);
  return t === null || !price || !qty ? null : { symbol: f[1], t, price, qty };
}
/** The print as the cache keeps it, and back. */
export const rotheraPrintLine = (p: RotheraPrint): string => `${p.t},${p.symbol},${p.price},${p.qty}`;
export function rotheraPrintOfLine(line: string): RotheraPrint | null {
  const f = line.split(",");
  const t = Number(f[0]);
  const price = Number(f[2]);
  const qty = Number(f[3]);
  return f.length === 4 && t > 0 && price > 0 && qty > 0 ? { symbol: f[1], t, price, qty } : null;
}

export interface RotheraMarketRow {
  symbol: string;
  /** contracts traded in the day, whole */
  volume: number;
  /** contracts delivered: more than none on the day the contract settles */
  delivered: number;
  /** true at $1, false at $0, null at anything else (a tie or a void pays 50 cents; a blank is no result) */
  won: boolean | null;
}
/**
 * A reader of a market file's rows, from its header: the columns are found by name, so a file
 * with them in another order reads the same. Null when the header does not name them.
 */
export function rotheraMarketReader(header: string): ((row: string) => RotheraMarketRow | null) | null {
  const names = csvFields(header.trimEnd()).map((n) => n.trim().toLowerCase());
  const at = (name: string): number => names.indexOf(name);
  const [symbol, volume, settle, delivered] = [at("symbol"), at("volume"), at("settlement_price"), at("contracts_delivered")];
  if (symbol < 0 || volume < 0 || settle < 0 || delivered < 0) return null;
  return (row) => {
    const f = csvFields(row.trimEnd());
    if (f.length < names.length || !f[symbol]) return null;
    const price = f[settle].trim();
    return { symbol: f[symbol], volume: Number(f[volume]) || 0, delivered: Number(f[delivered]) || 0, won: price === "" ? null : Number(price) === 1 ? true : Number(price) === 0 ? false : null };
  };
}

// ---------------------------------------------------------------------------
// the schedule: a game's start, its clubs' names and its result
// ---------------------------------------------------------------------------

export const SCHEDULE_HOST = "https://site.api.espn.com";
const SCHEDULE_PATH: Record<RotheraLeague, string> = { MLB: "baseball/mlb", NFL: "football/nfl", NBA: "basketball/nba", NHL: "hockey/nhl" };
/** One Eastern day of one league. */
export const scheduleUrl = (league: RotheraLeague, day: string): string => `${SCHEDULE_HOST}/apis/site/v2/sports/${SCHEDULE_PATH[league]}/scoreboard?dates=${day.replace(/-/g, "")}&limit=400`;

/** the exchange's code for a club where the schedule writes another */
const SCHEDULE_CODE: Record<RotheraLeague, Record<string, string>> = {
  MLB: { CWS: "CHW" },
  NFL: { WAS: "WSH" },
  NBA: { GSW: "GS", NOP: "NO", NYK: "NY", SAS: "SA", UTA: "UTAH", WAS: "WSH" },
  NHL: { LAK: "LA", NJD: "NJ", SJS: "SJ", TBL: "TB" },
};
/**
 * The days either side of the symbol's are tried for the NFL only: a game played abroad is
 * dated by the day where it is played. In the other leagues the same two clubs meet on the
 * days either side, so the day must be the symbol's own.
 */
const DAYS_TRIED: Record<RotheraLeague, readonly number[]> = { MLB: [0], NFL: [0, -1, 1], NBA: [0], NHL: [0] };

export interface ScheduleGame {
  /** the schedule's own id of the game */
  id: string;
  startMs: number;
  /** the two clubs' codes as the schedule writes them */
  codes: Record<Side, string>;
  names: Record<Side, string>;
  /** played to the end */
  final: boolean;
  /** the side the schedule has as the winner; null with none */
  winner: Side | null;
}

const text = (x: unknown): string => (typeof x === "string" ? x : "");

/** The games of one day's answer. Anything that is not a game of two clubs with a start is passed over. */
export function scheduleGamesOf(body: unknown): ScheduleGame[] {
  const events = (body as { events?: unknown } | null)?.events;
  const out: ScheduleGame[] = [];
  for (const e of Array.isArray(events) ? events : []) {
    const ev = (e ?? {}) as { id?: unknown; date?: unknown; competitions?: unknown };
    const comp = ((Array.isArray(ev.competitions) ? ev.competitions[0] : null) ?? {}) as { competitors?: unknown; status?: { type?: { name?: unknown } } };
    const clubs = (Array.isArray(comp.competitors) ? comp.competitors : []) as Array<{ homeAway?: unknown; winner?: unknown; team?: { abbreviation?: unknown; displayName?: unknown } }>;
    const away = clubs.find((c) => c?.homeAway === "away");
    const home = clubs.find((c) => c?.homeAway === "home");
    const startMs = Date.parse(text(ev.date));
    if (clubs.length !== 2 || !away || !home || !text(ev.id) || !Number.isFinite(startMs)) continue;
    const codes = { away: text(away.team?.abbreviation), home: text(home.team?.abbreviation) };
    const names = { away: text(away.team?.displayName), home: text(home.team?.displayName) };
    if (!codes.away || !codes.home || !names.away || !names.home) continue;
    const final = comp.status?.type?.name === "STATUS_FINAL";
    const winner: Side | null = away.winner === true && home.winner !== true ? "away" : home.winner === true && away.winner !== true ? "home" : null;
    out.push({ id: text(ev.id), startMs, codes, names, final, winner: final ? winner : null });
  }
  return out;
}

/** The symbol's day moved by whole days. */
export function dayPlus(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
/** The days of the schedule a symbol's game may be on, the symbol's own first. */
export const scheduleDaysOf = (s: RotheraSymbol): string[] => DAYS_TRIED[s.league].map((d) => dayPlus(s.day, d));

/** What the schedule says of one game of the exchange. */
export interface RotheraGameFacts {
  /** the exchange's event: "NFLGAME-26NOV15SEALV" */
  event: string;
  scheduleId: string;
  startMs: number;
  names: Record<Side, string>;
  final: boolean;
  winner: Side | null;
}

/**
 * The schedule's game for a symbol, or null. The clubs must be the same two, the same way
 * round. A doubleheader's games are told apart by their order in the day; with two games of
 * the pair in a day and no number on the symbol, which one it is cannot be said and none is
 * given.
 */
export function scheduleMatch(s: RotheraSymbol, gamesOn: (day: string) => readonly ScheduleGame[]): RotheraGameFacts | null {
  const code = SCHEDULE_CODE[s.league];
  const away = code[s.away] ?? s.away;
  const home = code[s.home] ?? s.home;
  for (const day of scheduleDaysOf(s)) {
    const seen = new Set<string>();
    const games = gamesOn(day)
      .filter((g) => g.codes.away === away && g.codes.home === home && !seen.has(g.id) && Boolean(seen.add(g.id)))
      .sort((a, b) => a.startMs - b.startMs);
    if (!games.length) continue;
    if (s.nth ? games.length < s.nth : games.length > 1) return null;
    const g = games[s.nth ? s.nth - 1 : 0];
    return { event: s.event, scheduleId: g.id, startMs: g.startMs, names: g.names, final: g.final, winner: g.winner };
  }
  return null;
}

/** The games file, a line a game, and back. Ordered by start and then event, so a rebuild changes only what is new. */
export function rotheraGamesFileOf(facts: Iterable<RotheraGameFacts>): string {
  const rows = [...facts].sort((a, b) => a.startMs - b.startMs || (a.event < b.event ? -1 : 1));
  return rows.map((g) => JSON.stringify(g)).join("\n") + (rows.length ? "\n" : "");
}
export function rotheraFactsOfGamesFile(body: string): Map<string, RotheraGameFacts> {
  const out = new Map<string, RotheraGameFacts>();
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    try {
      const g = JSON.parse(line) as RotheraGameFacts;
      if (g && typeof g.event === "string" && Number.isFinite(g.startMs) && g.names && typeof g.names.away === "string" && typeof g.names.home === "string") out.set(g.event, g);
    } catch {
      // a torn line is passed over
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// a game
// ---------------------------------------------------------------------------

/** A game as its trades give it: of this exchange, or of another whose files are read the same way (underdog.ts). */
export interface PrintGame {
  league: string;
  event: string;
  symbols: Record<Side, string>;
  names: Record<Side, string>;
  startMs: number;
  /** the side that won, or null */
  winner: Side | null;
  /** the game's trades, oldest first */
  prints: RotheraPrint[];
}
export interface RotheraGame extends PrintGame {
  league: RotheraLeague;
  /** as the exchange settled it: one contract at $1 and the other at $0, or null */
  winner: Side | null;
}

/**
 * The game as the replay reads one: sides read from the price, a trade read as a sale kept
 * three cents under its price, no book.
 */
export function capsuleOfRothera(g: PrintGame, saleUnder: number = ROTHERA_SALE_UNDER): Capsule {
  const rows: Array<SidedPrint & { qty: number }> = [];
  for (const p of g.prints) {
    const side: Side | null = p.symbol === g.symbols.away ? "away" : p.symbol === g.symbols.home ? "home" : null;
    if (side) rows.push({ t: p.t, side, price: p.price, qty: p.qty });
  }
  const buys = sideOfPrints(rows);
  const trades: Record<Side, TapeTrade[]> = { away: [], home: [] };
  rows.forEach((r, i) => trades[r.side].push({ t: r.t, qty: r.qty, price: buys[i] ? r.price : r.price - saleUnder, buy: buys[i] }));
  return {
    event: g.event,
    league: g.league.toLowerCase(),
    awayName: g.names.away,
    homeName: g.names.home,
    startMs: g.startMs,
    symbols: g.symbols,
    trades,
    book: { away: [], home: [] },
    winner: g.winner,
    lastId: { away: "", home: "" },
  };
}

/**
 * How wide the book of a game was, as its trades show it: of the trades whose price and the
 * other contract's last price add to more than $1, how many add to no more than $1 and
 * `within`. Two buys one after the other add to $1 and the width of the book.
 */
export function pairWidths(g: Pick<PrintGame, "prints" | "symbols">, within: number = ROTHERA_SALE_UNDER): { over: number; within: number } {
  const last: Record<string, number> = {};
  const out = { over: 0, within: 0 };
  for (const p of g.prints) {
    const other = last[p.symbol === g.symbols.away ? g.symbols.home : g.symbols.away];
    if (other !== undefined && p.price + other > 10_000) {
      out.over += 1;
      if (p.price + other <= 10_000 + within) out.within += 1;
    }
    last[p.symbol] = p.price;
  }
  return out;
}

/** Why a settled game is or is not counted. */
export interface RotheraGames {
  /** counted: both contracts settled, a start from the schedule, and the schedule agreeing with the result or the exchange giving none */
  games: RotheraGame[];
  /** events seen with two winner contracts */
  listed: number;
  /** of those, not both settled in the days read */
  unfinished: number;
  /** settled, and the schedule has no one game for it */
  noStart: number;
  /** settled with a result the schedule does not bear out: not final there, or the other club won */
  notBorneOut: number;
}

/**
 * The two files, a row at a time, the days oldest first; then the games. Trades are held as
 * four numbers each, so a season fits in memory.
 */
export class RotheraAssembler {
  private readonly contracts = new Map<string, RotheraSymbol>();
  private readonly settled = new Map<string, boolean | null>();
  private readonly flat = new Map<string, number[]>();
  /** every trades row read as a game-winner trade of the leagues read */
  prints = 0;
  /** contracts in them, hundredths */
  qty = 0;

  market(row: RotheraMarketRow): void {
    const s = rotheraSymbol(row.symbol);
    if (!s) return;
    this.contracts.set(row.symbol, s);
    if (row.delivered > 0) this.settled.set(row.symbol, row.won);
  }
  print(p: RotheraPrint): void {
    const s = this.contracts.get(p.symbol) ?? rotheraSymbol(p.symbol);
    if (!s) return;
    this.contracts.set(p.symbol, s);
    this.prints += 1;
    this.qty += p.qty;
    let list = this.flat.get(p.symbol);
    if (!list) this.flat.set(p.symbol, (list = []));
    list.push(p.t, p.price, p.qty, this.prints);
  }

  private events(): Map<string, Record<Side, RotheraSymbol | undefined>> {
    const events = new Map<string, Record<Side, RotheraSymbol | undefined>>();
    for (const s of this.contracts.values()) {
      let pair = events.get(s.event);
      if (!pair) events.set(s.event, (pair = { away: undefined, home: undefined }));
      pair[s.side] = s;
    }
    return events;
  }
  private symbolOf = (s: RotheraSymbol): string => `${s.event}-${s.club}`;

  /** One contract of every game with both contracts settled: what the schedule is asked about. */
  finished(): RotheraSymbol[] {
    const out: RotheraSymbol[] = [];
    for (const { away, home } of this.events().values()) {
      if (away && home && this.settled.has(this.symbolOf(away)) && this.settled.has(this.symbolOf(home))) out.push(away);
    }
    return out;
  }

  /** The games counted, the earliest start first, and how many were not and why. */
  games(facts: ReadonlyMap<string, RotheraGameFacts>): RotheraGames {
    const out: RotheraGames = { games: [], listed: 0, unfinished: 0, noStart: 0, notBorneOut: 0 };
    for (const [event, { away, home }] of this.events()) {
      if (!away || !home) continue;
      out.listed += 1;
      const symbols = { away: this.symbolOf(away), home: this.symbolOf(home) };
      if (!this.settled.has(symbols.away) || !this.settled.has(symbols.home)) {
        out.unfinished += 1;
        continue;
      }
      const f = facts.get(event);
      if (!f) {
        out.noStart += 1;
        continue;
      }
      const a = this.settled.get(symbols.away);
      const h = this.settled.get(symbols.home);
      // one at $1 and the other at $0 is a result; a tie, a void or a game with no price is not
      const winner: Side | null = a === true && h === false ? "away" : h === true && a === false ? "home" : null;
      if (winner && (!f.final || f.winner !== winner)) {
        out.notBorneOut += 1;
        continue;
      }
      const rows: Array<[number, RotheraPrint]> = [];
      for (const symbol of [symbols.away, symbols.home]) {
        const flat = this.flat.get(symbol) ?? [];
        for (let i = 0; i < flat.length; i += 4) rows.push([flat[i + 3], { symbol, t: flat[i], price: flat[i + 1], qty: flat[i + 2] }]);
      }
      // by the exchange's clock, and trades of one millisecond in the order they were read
      rows.sort((x, y) => x[1].t - y[1].t || x[0] - y[0]);
      out.games.push({ league: away.league, event, symbols, names: f.names, startMs: f.startMs, winner, prints: rows.map((r) => r[1]) });
    }
    out.games.sort((x, y) => x.startMs - y.startMs || (x.event < y.event ? -1 : 1));
    return out;
  }
}
