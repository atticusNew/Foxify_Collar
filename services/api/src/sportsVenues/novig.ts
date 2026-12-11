/**
 * Novig's game-winner markets, from the two things the venue gives out.
 *
 *   The trade files. Public, no key: data.novig.com/reporting/trade-data/<day>/trades.csv, one
 *   file for each Eastern day. Every trade is in it once for the taker and once for each maker:
 *   time to the millisecond, the outcome bought, what that side staked, how many contracts.
 *   The files carry ids only: no club, no start, no result.
 *
 *   The history. With an API key, read only: /v3/history/markets/{id} gives a settled market's
 *   two outcomes with their names and which one won, and /v3/history/events/{id} gives the game
 *   and its scheduled start. A settled market is not in the public list, so this is the only
 *   place the names and the result are. What it answers is kept in novigSeed/games.jsonl, so
 *   the record is built again from the public files alone.
 *
 * HOW A TRADE IS READ. Nobody sells on Novig. Every order buys an outcome, and a taker who buys
 * one club at 62 cents is matched with makers who buy the other at 38. So:
 *
 *   A taker's buy of a club is a ticket: that many contracts, at that price, at that moment.
 *
 *   A holder who wants out buys the other club in the same size: the two together pay $1
 *   whoever wins, and the venue counts them against each other. Buying the other club at 38
 *   cents is selling this one at 62. So a taker's buy of the OTHER club at q is a price a
 *   holder of this one could really have sold at, 1 - q, for that many contracts at that
 *   moment. These are the only sale prices used; nothing is read from a resting order.
 *
 * WHAT THE FILES DO NOT SAY.
 *
 *   Who traded, and why. A holder getting out and a new customer backing the other club are
 *   the same row. Both are counted as a ticket on the club bought, as a buy that closes a
 *   position is on every other tape here.
 *
 *   The fee. It is not in the files. Novig charges a taker 0.06 x P x (1 - P) a contract once
 *   the game is live (docs.novig.com, trading fees). Before the start it charged nothing through
 *   30 November 2026 and charges 0.03 x P x (1 - P) from 1 December 2026. The live rate is
 *   counted here on every trade, before the start too, so a ticket bought before the start is
 *   counted as costing more than it did: up to 1.5 cents a contract through November, up to
 *   0.75 after.
 *
 *   The book. There is none in the files, so a lock is priced only at a trade.
 *
 * WHAT IS LEFT OUT. A trade of less than $1 (NOVIG_MIN_STAKE_MICRO). A quarter of the trades on
 * these markets are of about a quarter of a contract, 10 to 20 cents each, the same size at
 * the same price fifteen times a second for hours before a game. They are 0.04% of the money
 * and are plainly made by a program, and counted as tickets they would be most of the tickets
 * before some games. They are not used as a price either: 15 cents is not a size
 * anyone could lock at. Larger runs of one size are in the files too ($10 every few seconds
 * for days); nothing in the files tells them from customers, and they are counted.
 */

import type { FeeTerms } from "./analytics";
import { csvFields } from "./dkex";
import { quantityOf } from "./lockMath";
import type { Capsule, TapeTrade } from "./tapeReplay";
import type { Side } from "./types";

export const NOVIG_DATA_HOST = "https://data.novig.com";
export const NOVIG_API_HOST = "https://api.novig.com";
/** the leagues read, as the files name them */
export const NOVIG_LEAGUES: readonly string[] = ["NBA", "NHL", "NFL"];
export const NOVIG_FEE: FeeTerms = { theta: 0.06 };
/** the fee as a page says it after "the fee, ": it peaks at even prices */
export const NOVIG_FEE_WORDS = "at most 1.5¢ a contract";
/** the least a trade stakes to be read, millionths of a dollar: $1 */
export const NOVIG_MIN_STAKE_MICRO = 1_000_000;
/** What a take staked, millionths of a dollar: hundredths of a cent times hundredths of a contract. */
export const novigStakeMicro = (k: Pick<NovigTake, "price" | "qty">): number => k.price * k.qty;

const WHOLE = 10_000;

// ---------------------------------------------------------------------------
// the trade files
// ---------------------------------------------------------------------------

export interface NovigTake {
  /** epoch ms */
  t: number;
  marketId: string;
  /** the outcome the taker bought */
  outcomeId: string;
  league: string;
  /** what the taker paid a contract, hundredths of a cent, up */
  price: number;
  /** hundredths of a contract */
  qty: number;
}

/** A trades.csv row that may be a straight trade on a game-winner market: a cheap test before the row is split. */
export const NOVIG_WINNER_ROW = /,MONEY,STRAIGHT,/;

/**
 * A trades.csv row as a taker's buy on a game-winner market of one of `leagues`:
 * `timestamp,outcomeId,marketId,contractSeries,league,marketType,tradeType,legs,cost,qty,side`.
 * Null for the header, a maker's row, another market type or league, a combo, or a row that
 * does not read. The price is the stake over the contracts, up: against the buyer.
 */
export function novigTakeOf(row: string, leagues: ReadonlySet<string>): NovigTake | null {
  if (!row.endsWith(",TAKER") && !row.endsWith(",TAKER\r")) return null;
  const f = csvFields(row.trimEnd());
  if (f.length < 11 || f[5] !== "MONEY" || f[6] !== "STRAIGHT" || !leagues.has(f[4])) return null;
  const t = Date.parse(f[0]);
  const cost = Number(f[8]);
  const contracts = Number(f[9]);
  const qty = quantityOf(f[9]);
  if (!Number.isFinite(t) || !f[1] || !f[2] || !(cost > 0) || !(contracts > 0) || !qty) return null;
  const price = Math.ceil((cost / contracts) * WHOLE - 1e-6);
  if (!(price > 0 && price < WHOLE)) return null;
  return { t, marketId: f[2], outcomeId: f[1], league: f[4], price, qty };
}

/** A take as the line kept of it, and back: `ms,marketId,outcomeId,league,price,qty`. */
export const takeLine = (k: NovigTake): string => `${k.t},${k.marketId},${k.outcomeId},${k.league},${k.price},${k.qty}`;
export function takeOfLine(line: string): NovigTake | null {
  const f = line.split(",");
  if (f.length < 6) return null;
  const t = Number(f[0]);
  const price = Number(f[4]);
  const qty = Number(f[5]);
  return Number.isFinite(t) && f[1] && f[2] && price > 0 && price < WHOLE && qty > 0 ? { t, marketId: f[1], outcomeId: f[2], league: f[3], price, qty } : null;
}

// ---------------------------------------------------------------------------
// the history: a market's game, clubs and result
// ---------------------------------------------------------------------------

export interface NovigOutcome {
  id: string;
  /** the venue's short name: "LAL" */
  name: string;
  /** WIN, LOSS, PUSH, or a price when the market was voided at fair value */
  status: string;
}

/** A settled game-winner market as the history gives it. */
export interface NovigGameFacts {
  marketId: string;
  eventId: string;
  league: string;
  /** the game as the venue writes it: "Charlotte Hornets @ Los Angeles Lakers" */
  game: string;
  startMs: number;
  settledMs: number;
  /** the two outcomes in the venue's order */
  outcomes: [NovigOutcome, NovigOutcome];
}

const text = (x: unknown): string => (typeof x === "string" ? x : "");

/**
 * The facts of a market, from the history's market and event. Null when it is not a settled
 * market of two outcomes with a scheduled start: an unsettled game is asked for again on the
 * next run.
 */
export function novigFactsOf(market: unknown, event: unknown): NovigGameFacts | null {
  const m = (market ?? {}) as { marketId?: unknown; eventId?: unknown; status?: unknown; settledTs?: unknown; marketType?: unknown; outcomes?: unknown };
  const e = (event ?? {}) as { eventId?: unknown; description?: unknown; league?: unknown; startsTs?: unknown };
  const outcomes = (Array.isArray(m.outcomes) ? m.outcomes : []).map((o) => {
    const r = (o ?? {}) as { outcomeId?: unknown; name?: unknown; status?: unknown };
    return { id: text(r.outcomeId), name: text(r.name), status: text(r.status) };
  });
  const startMs = Number(e.startsTs);
  const settledMs = Number(m.settledTs);
  if (!text(m.marketId) || !text(m.eventId) || m.status !== "SETTLED" || outcomes.length !== 2 || outcomes.some((o) => !o.id || !o.status || o.status === "TBD")) return null;
  if (!Number.isFinite(startMs) || !(startMs > 0) || !Number.isFinite(settledMs) || !(settledMs > 0)) return null;
  return { marketId: text(m.marketId), eventId: text(m.eventId), league: text(e.league), game: text(e.description), startMs, settledMs, outcomes: [outcomes[0], outcomes[1]] };
}

/** Is `short` the letters of `club` in order: "LAL" of "Los Angeles Lakers". */
const abbreviates = (short: string, club: string): boolean => {
  const letters = club.toUpperCase().replace(/[^A-Z0-9]/g, "");
  let at = 0;
  for (const c of short.toUpperCase().replace(/[^A-Z0-9]/g, "")) {
    at = letters.indexOf(c, at) + 1;
    if (!at) return false;
  }
  return short.length > 0;
};

export interface NovigSides {
  /** the outcome id of each side */
  ids: Record<Side, string>;
  names: Record<Side, string>;
  /** one outcome WIN and the other LOSS; null for a push or a market voided at a price */
  winner: Side | null;
}

/**
 * Which outcome is the away club and which the home. The game is written "Away @ Home" and the
 * venue lists the home club's outcome first; the two are turned round only when the short names
 * say so plainly (the first abbreviates the away club and not the home, and the second the home
 * and not the away). With no "@" in the game the venue's order and short names stand.
 */
export function novigSides(g: NovigGameFacts): NovigSides {
  const [first, second] = g.outcomes;
  const at = g.game.indexOf(" @ ");
  const awayClub = at > 0 ? g.game.slice(0, at).trim() : "";
  const homeClub = at > 0 ? g.game.slice(at + 3).trim() : "";
  const turned = Boolean(awayClub && homeClub) && abbreviates(first.name, awayClub) && !abbreviates(first.name, homeClub) && abbreviates(second.name, homeClub) && !abbreviates(second.name, awayClub);
  const home = turned ? second : first;
  const away = turned ? first : second;
  const winner: Side | null = away.status === "WIN" && home.status === "LOSS" ? "away" : home.status === "WIN" && away.status === "LOSS" ? "home" : null;
  return { ids: { away: away.id, home: home.id }, names: { away: awayClub || away.name, home: homeClub || home.name }, winner };
}

// ---------------------------------------------------------------------------
// a game
// ---------------------------------------------------------------------------

export interface NovigGame {
  facts: NovigGameFacts;
  /** the takers' buys on the market, in the files' order */
  takes: NovigTake[];
}

/**
 * The game as the replay reads one. A taker's buy of a club is a buy on that side at its price;
 * the same trade is a sale on the other side at one minus it, for the same contracts. Trades of
 * one millisecond keep the files' order. No book.
 */
export function capsuleOfNovig(g: NovigGame): Capsule {
  const sides = novigSides(g.facts);
  const sideOf = (outcomeId: string): Side | null => (outcomeId === sides.ids.away ? "away" : outcomeId === sides.ids.home ? "home" : null);
  const trades: Record<Side, TapeTrade[]> = { away: [], home: [] };
  for (const k of g.takes) {
    const side = sideOf(k.outcomeId);
    if (!side) continue;
    const other: Side = side === "away" ? "home" : "away";
    trades[side].push({ t: k.t, qty: k.qty, price: k.price, buy: true });
    trades[other].push({ t: k.t, qty: k.qty, price: WHOLE - k.price, buy: false });
  }
  return {
    event: g.facts.marketId,
    league: g.facts.league.toLowerCase(),
    awayName: sides.names.away,
    homeName: sides.names.home,
    startMs: g.facts.startMs,
    symbols: sides.ids,
    trades,
    book: { away: [], home: [] },
    winner: sides.winner,
    lastId: { away: "", home: "" },
  };
}

/**
 * The takes of every day read, a row at a time and the days oldest first; then the games: the
 * markets the history has facts of. A take is held as four numbers, so a season fits in memory.
 * A take of less than $1 is counted and not kept.
 */
export class NovigAssembler {
  private readonly rows = new Map<string, { league: string; outcomes: string[]; flat: number[] }>();
  /** every take given, and the contracts in them, hundredths */
  takes = 0;
  qty = 0;
  /** of those, the ones of less than $1, which no game is given */
  underTakes = 0;
  underQty = 0;

  take(k: NovigTake): void {
    let m = this.rows.get(k.marketId);
    if (!m) this.rows.set(k.marketId, (m = { league: k.league, outcomes: [], flat: [] }));
    this.takes += 1;
    this.qty += k.qty;
    if (novigStakeMicro(k) < NOVIG_MIN_STAKE_MICRO) {
      this.underTakes += 1;
      this.underQty += k.qty;
      return;
    }
    let o = m.outcomes.indexOf(k.outcomeId);
    if (o < 0) o = m.outcomes.push(k.outcomeId) - 1;
    m.flat.push(k.t, o, k.price, k.qty);
  }

  /** every market with a take */
  marketIds(): string[] {
    return [...this.rows.keys()];
  }

  /**
   * The games whose facts are given and whose market settled no later than `wholeBy`: the last
   * moment the days read cover, so every one of its trades is in them. Earliest start first.
   * `unfinished` are the markets with facts that settled after it; `unknown` the ones with none.
   */
  games(facts: ReadonlyMap<string, NovigGameFacts>, wholeBy: number): { games: NovigGame[]; unfinished: number; unknown: string[] } {
    const games: NovigGame[] = [];
    const unknown: string[] = [];
    let unfinished = 0;
    for (const [marketId, m] of this.rows) {
      const f = facts.get(marketId);
      if (!f) {
        unknown.push(marketId);
        continue;
      }
      if (f.settledMs > wholeBy) {
        unfinished += 1;
        continue;
      }
      // the files name the league on every trade; the history leaves it off some events
      const league = m.league || f.league;
      const takes: NovigTake[] = [];
      for (let i = 0; i < m.flat.length; i += 4) takes.push({ t: m.flat[i], marketId, outcomeId: m.outcomes[m.flat[i + 1]], league, price: m.flat[i + 2], qty: m.flat[i + 3] });
      // a stable sort: trades of one millisecond stay in the files' order
      takes.sort((a, b) => a.t - b.t);
      games.push({ facts: { ...f, league }, takes });
    }
    games.sort((a, b) => a.facts.startMs - b.facts.startMs || (a.facts.marketId < b.facts.marketId ? -1 : 1));
    return { games, unfinished, unknown };
  }
}

/** The games file, a line a market, and back. Ordered by start and then id, so a rebuild changes only what is new. */
export function gamesFileOf(facts: Iterable<NovigGameFacts>): string {
  const rows = [...facts].sort((a, b) => a.startMs - b.startMs || (a.marketId < b.marketId ? -1 : 1));
  return rows.map((g) => JSON.stringify(g)).join("\n") + (rows.length ? "\n" : "");
}
export function factsOfGamesFile(body: string): Map<string, NovigGameFacts> {
  const out = new Map<string, NovigGameFacts>();
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    try {
      const g = JSON.parse(line) as NovigGameFacts;
      if (g && typeof g.marketId === "string" && Array.isArray(g.outcomes) && g.outcomes.length === 2 && Number.isFinite(g.startMs) && Number.isFinite(g.settledMs)) out.set(g.marketId, g);
    } catch {
      // a torn line is passed over
    }
  }
  return out;
}
