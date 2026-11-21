/**
 * UDX, the exchange Underdog runs, from the files it publishes each day. No key, no account. A
 * list of them is at cftc-public-reports.underdogfantasy.com/manifest.json, two files a day:
 *
 *   trade_data    every trade: contract, time to the nanosecond (Eastern), price in whole cents,
 *                 contracts to a hundredth
 *   market_data   every listed contract: the contracts traded in the day and the open interest
 *                 at its end
 *
 * A game is the two winner contracts of one event:
 * `UDX{LEAGUE}GAMEWIN_{AWAY}{HOME}{yy}{MON}{dd}[{HHMM}]_{CLUB}`, the day and the time Eastern.
 * The time is the scheduled start and sets the two games of a doubleheader apart. This file
 * turns their rows into the game the replay reads for Rothera (rothera.ts), so one reading
 * serves both. The leagues read are the NFL, college football, MLB, the NBA, the NHL and the
 * WNBA.
 *
 * WHAT THE FILES DO NOT SAY, and what is done about each.
 *
 *   Who won. The market file has no result. The winner is the public schedule's (ESPN's
 *   scoreboard, no key; the reader is in rothera.ts), and nothing in these files can bear it
 *   out: a game's last trade is often before its end. A game is counted once the schedule has
 *   it as final AND the market file shows both its contracts paid out, so that no trade of it
 *   is in a file not yet read. The market file lists a contract on a day it traded and on a
 *   day it ended with open interest, so paid out reads one of two ways: a row of the game's
 *   day or later with open interest at zero (it traded on the day it was paid), or no row at
 *   all in a later day's file (it did not).
 *
 *   Which side started a trade. Read from the price exactly as Rothera's is (capsuleOfRothera),
 *   and a trade read as a sale is kept THREE CENTS UNDER its price (UNDERDOG_SALE_UNDER): of
 *   the trades whose price and the other contract's last price add to more than a dollar, 96
 *   in 100 add to 101, 102 or 103 cents here too (the record keeps the count). How far that
 *   reading is off where the truth is published is ROTHERA_READING.
 *
 *   The start and the clubs' names. From the schedule, matched on the league, the day and the
 *   two codes, away first. College codes are the schedule's own but for the few in
 *   SCHEDULE_CODE, each of which was read off games where the other club and the day matched.
 *
 *   The book. There is none, so a lock is priced only at a trade read as a sale.
 *
 *   Who traded. Every participant of the exchange, market makers among them.
 *
 *   What a combo is made of. A combo is a number (`UDXCOMBO-…`) with no legs, so combos are
 *   counted and not replayed.
 *
 * A trade at 0 or at 100 cents (a price under half a cent from either end, rounded) is not a
 * price a ticket or a lock can be read at and is passed over; they are counted.
 */

import { quantityOf } from "./lockMath";
import { SCHEDULE_HOST, capsuleOfRothera, type PrintGame, type RotheraGameFacts, type RotheraPrint, type ScheduleGame } from "./rothera";
import type { Capsule } from "./tapeReplay";
import type { Side } from "./types";

export const UNDERDOG_MANIFEST = "https://cftc-public-reports.underdogfantasy.com/manifest.json";
export const UNDERDOG_LEAGUES = ["NFL", "CFB", "MLB", "NBA", "NHL", "WNBA"] as const;
export type UnderdogLeague = (typeof UNDERDOG_LEAGUES)[number];
/** what a trade read as a sale is kept under its price, hundredths of a cent */
export const UNDERDOG_SALE_UNDER = 300;

/** the exchange's name for each league's winner contracts, as a ticker starts */
const FAMILY: Record<string, UnderdogLeague> = { NFL: "NFL", NCAAMFB: "CFB", MLB: "MLB", NBA: "NBA", NHL: "NHL", WNBA: "WNBA" };
const GAME = /^UDX(NFL|NCAAMFB|MLB|NBA|NHL|WNBA)GAMEWIN_([^_]+?)(?:20)?(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(\d{4})?_([^_]+)$/;
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const two = (n: number): string => String(n).padStart(2, "0");

/** a ticker of who wins a whole game, of any league (a draw among them); a part of a game is another family */
export const UNDERDOG_ANY_WINNER = /^UDX[A-Z0-9]+GAMEWIN_/;
/** a combo's ticker */
export const UNDERDOG_COMBO = /^UDXCOMBO/;

export interface UnderdogSymbol {
  league: UnderdogLeague;
  /** the game's day as the ticker has it, YYYY-MM-DD: the Eastern day */
  day: string;
  /** the scheduled start as the ticker has it, minutes into the Eastern day; null when it has none */
  minutes: number | null;
  /** the ticker less the club: "UDXNFLGAMEWIN_INDHOU26NOV192015" */
  event: string;
  /** the two clubs' codes as the exchange writes them, away first */
  away: string;
  home: string;
  /** the club this contract pays on, and which of the two it is */
  club: string;
  side: Side;
}

/** A game-winner contract of the leagues read, or null. */
export function underdogSymbol(ticker: string): UnderdogSymbol | null {
  const m = GAME.exec(ticker);
  if (!m) return null;
  const [, family, pair, yy, mon, dd, hhmm, club] = m;
  const first = pair.startsWith(club) && pair.length > club.length;
  const last = pair.endsWith(club) && pair.length > club.length;
  if (first === last) return null;
  const day = Number(dd);
  const minutes = hhmm ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2)) : null;
  if (day < 1 || day > 31 || (hhmm !== undefined && (Number(hhmm.slice(0, 2)) > 23 || Number(hhmm.slice(2)) > 59))) return null;
  return {
    league: FAMILY[family],
    day: `20${yy}-${two(MONTHS.indexOf(mon) + 1)}-${two(day)}`,
    minutes,
    event: ticker.slice(0, ticker.lastIndexOf("_")),
    away: first ? club : pair.slice(0, pair.length - club.length),
    home: first ? pair.slice(club.length) : club,
    club,
    side: first ? "away" : "home",
  };
}

/** "2026-11-18T00:00:00.033700223-05:00" as epoch ms, the rest of the millisecond dropped. Null when it is not that. */
export function underdogMs(stamp: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(stamp.trim());
  if (!m) return null;
  const zone = m[8] === "Z" ? 0 : (m[8][0] === "-" ? -1 : 1) * (Number(m[8].slice(1, 3)) * 60 + Number(m[8].slice(4, 6)));
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) - zone * 60_000;
  return Number.isFinite(ms) ? ms + Number(`${m[7] ?? ""}000`.slice(0, 3)) : null;
}

const text = (x: unknown): string => (typeof x === "string" ? x : "");
const amount = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : NaN);

/** A trade as the file gives it: the ticker, the Eastern day, the time, the contracts (hundredths) and the price in whole cents. */
export interface UnderdogTrade {
  symbol: string;
  date: string;
  /** epoch ms */
  t: number;
  /** hundredths of a contract */
  qty: number;
  /** whole cents, 0 to 100 */
  cents: number;
}
/** A row of the trade file, or null for one that does not read. */
export function underdogTradeOf(row: unknown): UnderdogTrade | null {
  const r = (row ?? {}) as { ticker_name?: unknown; date?: unknown; create_ts?: unknown; contracts_traded?: unknown; price?: unknown };
  const symbol = text(r.ticker_name);
  const t = underdogMs(text(r.create_ts));
  const qty = quantityOf(amount(r.contracts_traded));
  const cents = amount(r.price);
  return !symbol || t === null || !qty || !(cents >= 0 && cents <= 100) ? null : { symbol, date: text(r.date), t, qty, cents };
}
/** The trade as the replay takes one, or null at 0 or 100 cents. */
export const underdogPrintOf = (x: UnderdogTrade): RotheraPrint | null => (x.cents > 0 && x.cents < 100 ? { symbol: x.symbol, t: x.t, price: Math.round(x.cents * 100), qty: x.qty } : null);

export interface UnderdogMarketRow {
  symbol: string;
  /** the Eastern day the row is of */
  date: string;
  /** contracts traded in the day and open at its end, hundredths */
  volume: number;
  open: number;
}
/** A row of the market file, or null for one that does not read. */
export function underdogMarketOf(row: unknown): UnderdogMarketRow | null {
  const r = (row ?? {}) as { ticker_name?: unknown; date?: unknown; daily_volume?: unknown; open_interest?: unknown };
  const symbol = text(r.ticker_name);
  const date = text(r.date);
  const volume = Math.round(amount(r.daily_volume) * 100);
  const open = Math.round(amount(r.open_interest) * 100);
  return !symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(volume >= 0) || !(open >= 0) ? null : { symbol, date, volume, open };
}
/** The market row as the cache keeps it, and back. */
export const underdogMarketLine = (r: UnderdogMarketRow): string => `${r.date},${r.symbol},${r.volume},${r.open}`;
export function underdogMarketOfLine(line: string): UnderdogMarketRow | null {
  const f = line.split(",");
  const volume = Number(f[2]);
  const open = Number(f[3]);
  return f.length === 4 && f[0] && f[1] && volume >= 0 && open >= 0 ? { date: f[0], symbol: f[1], volume, open } : null;
}

/**
 * The objects of a file that is one list of flat objects, as its text arrives in pieces: each
 * `{…}` is given the moment it closes, so a day of a million trades is never held whole. The
 * rows of these files hold no object and no brace inside a value; a piece that does not parse
 * is passed over.
 */
export async function* flatObjectsOf(chunks: AsyncIterable<string | Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let carry = "";
  for await (const chunk of chunks) {
    carry += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let from = 0;
    for (;;) {
      const open = carry.indexOf("{", from);
      if (open < 0) {
        carry = "";
        break;
      }
      const close = carry.indexOf("}", open);
      if (close < 0) {
        carry = carry.slice(open);
        break;
      }
      try {
        yield JSON.parse(carry.slice(open, close + 1)) as unknown;
      } catch {
        // not a row
      }
      from = close + 1;
    }
  }
}

// ---------------------------------------------------------------------------
// the schedule: a game's start, its clubs' names and its result
// ---------------------------------------------------------------------------

const SCHEDULE_PATH: Record<UnderdogLeague, string> = { NFL: "football/nfl", CFB: "football/college-football", MLB: "baseball/mlb", NBA: "basketball/nba", NHL: "hockey/nhl", WNBA: "basketball/wnba" };
/** college football is asked for twice, once for each of its two divisions; a game between them is in both */
const SCHEDULE_GROUPS: Partial<Record<UnderdogLeague, readonly string[]>> = { CFB: ["80", "81"] };
/** One Eastern day of one league: the addresses to ask, and a name for each answer. */
export function underdogScheduleUrls(league: UnderdogLeague, day: string): Array<{ name: string; url: string }> {
  const base = `${SCHEDULE_HOST}/apis/site/v2/sports/${SCHEDULE_PATH[league]}/scoreboard?dates=${day.replace(/-/g, "")}&limit=400`;
  const groups = SCHEDULE_GROUPS[league];
  return groups ? groups.map((g) => ({ name: `${league}-${g}`, url: `${base}&groups=${g}` })) : [{ name: league, url: base }];
}

/** the exchange's code for a club where the schedule writes another */
const SCHEDULE_CODE: Record<UnderdogLeague, Record<string, string>> = {
  NFL: {},
  MLB: { CWS: "CHW", KAN: "KC", OAK: "ATH", WAS: "WSH" },
  NBA: { GSW: "GS", NOP: "NO", NYK: "NY", SAS: "SA", UTA: "UTAH", WAS: "WSH" },
  NHL: { LAK: "LA", NJD: "NJ", SJS: "SJ", TBL: "TB" },
  WNBA: { CONN: "CON", GSV: "GS" },
  CFB: {
    BSU: "BOIS",
    BUT: "BTLR",
    CAMP: "CAM",
    CLMB: "COLU",
    IND: "IU",
    JVST: "JXST",
    LINDEN: "LIN",
    MOH: "M-OH",
    MURR: "MUR",
    Mercyh: "MERC",
    SDKST: "SDST",
    TAM: "TA&M",
    TAMC: "ETAM",
    UTRGV: "RGV",
    WM: "W&M",
    WestGA: "WES",
  },
};

const EASTERN = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
/** Minutes into the Eastern day of a moment. */
export function easternMinutes(ms: number): number {
  const parts = EASTERN.formatToParts(new Date(ms));
  const of = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return of("hour") * 60 + of("minute");
}

/**
 * The schedule's game for a symbol, among the games of its day, or null. The clubs must be the
 * same two, the same way round. With two games of the pair in the day the one whose start is
 * nearest the ticker's time is taken; with no time on the ticker, or two as near, which one it
 * is cannot be said and none is given.
 */
export function underdogScheduleMatch(s: UnderdogSymbol, games: readonly ScheduleGame[]): RotheraGameFacts | null {
  const code = SCHEDULE_CODE[s.league];
  const away = code[s.away] ?? s.away;
  const home = code[s.home] ?? s.home;
  const seen = new Set<string>();
  const fit = games.filter((g) => g.codes.away === away && g.codes.home === home && !seen.has(g.id) && Boolean(seen.add(g.id)));
  if (!fit.length) return null;
  let g = fit[0];
  if (fit.length > 1) {
    if (s.minutes === null) return null;
    const far = (x: ScheduleGame): number => Math.abs(easternMinutes(x.startMs) - (s.minutes as number));
    const byNear = [...fit].sort((a, b) => far(a) - far(b));
    if (far(byNear[0]) === far(byNear[1])) return null;
    g = byNear[0];
  }
  return { event: s.event, scheduleId: g.id, startMs: g.startMs, names: g.names, final: g.final, winner: g.winner };
}

// ---------------------------------------------------------------------------
// a game
// ---------------------------------------------------------------------------

export interface UnderdogGame extends PrintGame {
  league: UnderdogLeague;
}

/** The game as the replay reads one: Rothera's reading, three cents under a trade read as a sale. */
export const capsuleOfUnderdog = (g: UnderdogGame): Capsule => capsuleOfRothera(g, UNDERDOG_SALE_UNDER);

/** The games counted, and why each of the rest is not. */
export interface UnderdogGames {
  /** counted: the schedule has it as final and the exchange has paid it out */
  games: UnderdogGame[];
  /** events seen with two winner contracts */
  listed: number;
  /** of those, with no trade on either contract */
  untraded: number;
  /** dated after the last day read, or not final on the schedule: not played, postponed, or still on */
  unfinished: number;
  /** final on the schedule, and a contract was still listed with open interest in the last day's file read */
  unsettled: number;
  /** the schedule has no one game for it, so it has no start and no result */
  noStart: number;
  /** two events of the exchange are the same game on the schedule: neither is counted */
  twice: number;
}

/**
 * The two files, a row at a time, the days oldest first; then the games. Trades are held as
 * four numbers each, so a season fits in memory.
 */
export class UnderdogAssembler {
  private readonly contracts = new Map<string, UnderdogSymbol>();
  /** each contract's latest market row: its day, and the open interest then */
  private readonly latest = new Map<string, { date: string; open: number }>();
  /** the last day a market row was read of */
  private lastMarket = "";
  private readonly flat = new Map<string, number[]>();
  /** every trade read of a game-winner contract of the leagues read, the ones at 0 or 100 cents among them */
  prints = 0;
  /** contracts in them, hundredths */
  qty = 0;
  /** of those trades, at 0 or 100 cents: passed over */
  edge = 0;

  market(row: UnderdogMarketRow): void {
    const s = this.contracts.get(row.symbol) ?? underdogSymbol(row.symbol);
    if (!s) return;
    this.contracts.set(row.symbol, s);
    if (row.date > this.lastMarket) this.lastMarket = row.date;
    const had = this.latest.get(row.symbol);
    if (!had || row.date >= had.date) this.latest.set(row.symbol, { date: row.date, open: row.open });
  }
  trade(x: UnderdogTrade): void {
    const s = this.contracts.get(x.symbol) ?? underdogSymbol(x.symbol);
    if (!s) return;
    this.contracts.set(x.symbol, s);
    this.prints += 1;
    this.qty += x.qty;
    const p = underdogPrintOf(x);
    if (!p) {
      this.edge += 1;
      return;
    }
    let list = this.flat.get(x.symbol);
    if (!list) this.flat.set(x.symbol, (list = []));
    list.push(p.t, p.price, p.qty, this.prints);
  }

  private events(): Map<string, Record<Side, UnderdogSymbol | undefined>> {
    const events = new Map<string, Record<Side, UnderdogSymbol | undefined>>();
    for (const s of this.contracts.values()) {
      let pair = events.get(s.event);
      if (!pair) events.set(s.event, (pair = { away: undefined, home: undefined }));
      pair[s.side] = s;
    }
    return events;
  }
  private symbolOf = (s: UnderdogSymbol): string => `${s.event}_${s.club}`;
  /**
   * Paid out: the contract's latest row is of its game's day or later with nothing left open,
   * or the contract is gone from a file of a day after its game (the file lists one that
   * traded in the day or ended it with open interest, so one paid on a day it did not trade
   * has no row that day).
   */
  private paidOut(s: UnderdogSymbol): boolean {
    const row = this.latest.get(this.symbolOf(s));
    if (!row) return false;
    if (row.open === 0 && row.date >= s.day) return true;
    return row.date < this.lastMarket && s.day < this.lastMarket;
  }

  /** One contract of every game dated no later than `lastDay` with two contracts and a trade: what the schedule is asked about. */
  played(lastDay: string): UnderdogSymbol[] {
    const out: UnderdogSymbol[] = [];
    for (const { away, home } of this.events().values()) {
      if (away && home && away.day <= lastDay && (this.flat.has(this.symbolOf(away)) || this.flat.has(this.symbolOf(home)))) out.push(away);
    }
    return out;
  }

  /** The games counted, the earliest start first, and how many were not and why. `lastDay` is the last day read. */
  games(facts: ReadonlyMap<string, RotheraGameFacts>, lastDay: string): UnderdogGames {
    const out: UnderdogGames = { games: [], listed: 0, untraded: 0, unfinished: 0, unsettled: 0, noStart: 0, twice: 0 };
    const events = [...this.events()].filter(([, pair]) => pair.away && pair.home) as Array<[string, Record<Side, UnderdogSymbol>]>;
    const claims = new Map<string, number>();
    for (const [event] of events) {
      const id = facts.get(event)?.scheduleId;
      if (id) claims.set(id, (claims.get(id) ?? 0) + 1);
    }
    for (const [event, { away, home }] of events) {
      out.listed += 1;
      const symbols = { away: this.symbolOf(away), home: this.symbolOf(home) };
      if (!this.flat.has(symbols.away) && !this.flat.has(symbols.home)) {
        out.untraded += 1;
        continue;
      }
      const f = facts.get(event);
      if (away.day > lastDay || (f && !f.final)) {
        out.unfinished += 1;
        continue;
      }
      if (!f) {
        out.noStart += 1;
        continue;
      }
      if ((claims.get(f.scheduleId) ?? 0) > 1) {
        out.twice += 1;
        continue;
      }
      if (!this.paidOut(away) || !this.paidOut(home)) {
        out.unsettled += 1;
        continue;
      }
      const rows: Array<[number, RotheraPrint]> = [];
      for (const symbol of [symbols.away, symbols.home]) {
        const flat = this.flat.get(symbol) ?? [];
        for (let i = 0; i < flat.length; i += 4) rows.push([flat[i + 3], { symbol, t: flat[i], price: flat[i + 1], qty: flat[i + 2] }]);
      }
      // by the exchange's clock, and trades of one millisecond in the order they were read
      rows.sort((x, y) => x[1].t - y[1].t || x[0] - y[0]);
      out.games.push({ league: away.league, event, symbols, names: f.names, startMs: f.startMs, winner: f.winner, prints: rows.map((r) => r[1]) });
    }
    out.games.sort((x, y) => x.startMs - y.startMs || (x.event < y.event ? -1 : 1));
    return out;
  }
}
