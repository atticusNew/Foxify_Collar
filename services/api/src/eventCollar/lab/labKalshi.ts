/**
 * THE PRIVATE TEST VERSION, its venue: Kalshi's game-winner markets and its short crypto
 * contracts, from the market data Kalshi gives to anyone. No key, no account, GET only: nothing
 * in this file can place an order.
 *
 * What is read, and why each:
 *   GET /markets?series_ticker=&status=open     the games on the board: both clubs' markets of
 *                                               each game, with a price that is a few seconds old
 *   GET /milestones?related_event_ticker=       the game's scheduled start. The market does not
 *                                               carry it (its `occurrence_datetime` read three
 *                                               hours after the start on 24 November 2026).
 *                                               Until 29 November 2026 only an entry named
 *                                               `..._game` was taken, and an NHL game is a
 *                                               `hockey_match`: no NHL game had a start
 *   GET /markets/orderbooks?tickers=&tickers=   the books of every contract held, in one call
 *                                               (up to 100): the price the rules are run on
 *   GET /markets/{ticker}/orderbook             one book, read again at the moment of a fill
 *   GET /markets?tickers=                       status and result, for settling
 *   GET /series/{ticker}                        the series' fee multiplier
 *
 * CRYPTO (added 24 November 2026). Bitcoin and Ethereum, two shapes: "at or above a price at
 * the hour" (KXBTCD, KXETHD: a ladder of prices each hour, and one at 5 PM New York time) and
 * "up or down over 15 minutes" (KXBTC15M, KXETH15M). Each is one market with a Yes and a No.
 * A game has a market for each club, so a ticket there is always a Yes; here the No side is a
 * ticket too. It is named by the market's ticker with `_NO` after it, and read from the same
 * book turned over (labBook.flipBook): the buyers of No are the book's own No orders, the
 * offers of No are its Yes buyers. Its result is the other one.
 *
 * The price on /markets was seen standing still for six seconds while the book moved two cents
 * (24 November 2026, a game in play), so no rule is run on it and no fill is taken from it.
 *
 * A read is tried once, with a short wait: the loop that calls this comes round again in a few
 * seconds, and a venue that is slow must not hold a rule back behind retries.
 *
 * Every time Kalshi says "too many requests" is kept with its time and the read it answered
 * (`tooMany`), so the accounts that read through here can write it down (lab.ts, gaps.csv).
 * Reads that were already on their way when it said so, and are refused as well, are the same
 * moment: they are not kept as another time and do not lengthen the wait. Two accounts read
 * through here at once, and one refusal of both was seen to double the wait (1 December 2026).
 */

import { kalshiBase } from "../kalshiPublic";
import { PRICE_ONE_DOLLAR, flipBook, parseBook, type Book } from "./labBook";

export const LAB_SERIES_DEFAULT: readonly string[] = ["KXNFLGAME", "KXNBAGAME", "KXNHLGAME", "KXMLBGAME"];
const LEAGUE_OF: Record<string, string> = { KXNFLGAME: "NFL", KXNBAGAME: "NBA", KXNHLGAME: "NHL", KXMLBGAME: "MLB", KXNCAAFGAME: "NCAAF", KXNCAAMBGAME: "NCAAB", KXWNBAGAME: "WNBA" };
export const SERIES_NAME = /^KX[A-Z0-9]{2,20}GAME$/;
export const CONTRACT_NAME = /^KX[A-Z0-9]{2,20}GAME-[A-Z0-9]{5,40}-[A-Z0-9]{1,12}$/;

/** the crypto series listed: the coin, and which of the two shapes it is */
export const CRYPTO_SERIES: Readonly<Record<string, { coin: string; name: string; shape: "above" | "updown" }>> = {
  KXBTC15M: { coin: "BTC", name: "Bitcoin", shape: "updown" },
  KXBTCD: { coin: "BTC", name: "Bitcoin", shape: "above" },
  KXETH15M: { coin: "ETH", name: "Ethereum", shape: "updown" },
  KXETHD: { coin: "ETH", name: "Ethereum", shape: "above" },
};
export const LAB_CRYPTO_DEFAULT: readonly string[] = Object.keys(CRYPTO_SERIES);
/** Kalshi's series for combos, read for its fee only */
export const COMBO_SERIES = "KXMVECROSSCATEGORY";
const CRYPTO_TICKER = /^KX[A-Z0-9]{2,12}-[A-Z0-9]{5,20}-[A-Z0-9.]{1,16}$/;
/** the No side of a market is named by its ticker with this after it */
export const NO_SUFFIX = "_NO";
export const isNo = (key: string): boolean => key.endsWith(NO_SUFFIX);
/** the market a name stands for: the name itself, or without the No mark */
export const tickerOf = (key: string): string => (isNo(key) ? key.slice(0, -NO_SUFFIX.length) : key);
export const isCrypto = (key: string): boolean => Object.prototype.hasOwnProperty.call(CRYPTO_SERIES, seriesOfTicker(tickerOf(key)));
/** A name this venue will read: a club's market of a game, or either side of a crypto market of the series listed. Nothing else is ever put in an address. */
export const validKey = (key: string): boolean => {
  const ticker = tickerOf(key);
  if (CONTRACT_NAME.test(ticker)) return !isNo(key);
  return CRYPTO_TICKER.test(ticker) && isCrypto(ticker);
};
/** crypto contracts are listed when they close within this long (a rule lives 30 hours) and not within the last minute */
export const CRYPTO_WINDOW_MS = 26 * 3_600_000;
export const CRYPTO_LAST_MS = 60_000;
/** of a ladder of prices, this many are listed: the ones nearest to even */
export const CRYPTO_PER_EVENT = 6;
/** and this many closing times of a series */
export const CRYPTO_EVENTS = 2;
export const KALSHI_FEE_BASE = 0.07;
/** the books of this many contracts are asked for in one call (Kalshi takes up to 100) */
export const BOOKS_PER_CALL = 50;
const START_KEPT_MS = 30 * 60_000;
const START_MISSING_KEPT_MS = 10 * 60_000;
const FEE_KEPT_MS = 6 * 3_600_000;

function seriesOfTicker(ticker: string): string {
  return ticker.slice(0, Math.max(0, ticker.indexOf("-")));
}
export const seriesOf = (contract: string): string => seriesOfTicker(tickerOf(contract));
export const leagueOf = (series: string): string => LEAGUE_OF[series] ?? series.replace(/^KX/, "").replace(/GAME$/, "");

export interface LabSide {
  contract: string;
  team: string;
  /** hundredths of a cent, a few seconds old; 0 when that side of the book is empty */
  bid: number;
  ask: number;
}

export interface LabGame {
  event: string;
  series: string;
  league: string;
  /** "POR Trail Blazers at PHI 76ers" when Kalshi's schedule entry was read, else the two names */
  label: string;
  /** the scheduled start; null while it has not been read or Kalshi has none */
  startMs: number | null;
  /** the market's own rough time (hours after the start): for putting games in order, never shown as the start */
  aboutMs: number;
  sides: [LabSide, LabSide];
  /** a crypto contract: when it closes. A game has none */
  closeMs?: number;
}

export interface LabMarket {
  contract: string;
  event: string;
  team: string;
  status: string;
  /** what one contract was settled at, hundredths of a cent: 10000 won, 0 lost, between for a game that ended level. Null until Kalshi gives a result */
  settle: number | null;
}

/** One time the venue said "too many requests": its number since the service started, when, the read it answered, how long nothing was asked after it, and whether the venue named that time itself. */
export interface TooMany {
  n: number;
  t: number;
  read: string;
  holdMs: number;
  named: boolean;
}

export interface LabVenue {
  readonly name: string;
  games(series: readonly string[], readStarts?: number): Promise<LabGame[]>;
  start(event: string): Promise<{ startMs: number; title: string } | null>;
  /** the crypto contracts of the series named that can be bought now, soonest to close first; each a "game" of two sides, Yes and No */
  crypto(series: readonly string[]): Promise<LabGame[]>;
  books(contracts: readonly string[]): Promise<Map<string, Book>>;
  book(contract: string): Promise<Book | null>;
  markets(contracts: readonly string[]): Promise<Map<string, LabMarket>>;
  theta(series: string): Promise<number>;
  health(): Record<string, unknown>;
  /** the times it said "too many requests" after the one numbered `after`, oldest first. A venue that never says so has none */
  tooMany?(after: number): TooMany[];
}

const cents4 = (dollars: unknown): number => {
  const n = Math.round(Number(dollars) * 10_000);
  return Number.isFinite(n) && n > 0 && n < PRICE_ONE_DOLLAR ? n : 0;
};
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** One market as /markets gives it; null when it is not a market this venue reads (a club's market of a game, or a crypto market of the series listed). */
export function parseLabMarket(raw: unknown): (LabMarket & { bid: number; ask: number; aboutMs: number }) | null {
  const m = (raw ?? {}) as Record<string, unknown>;
  const contract = text(m.ticker);
  const event = text(m.event_ticker);
  if (isNo(contract) || !validKey(contract) || !event || !contract.startsWith(`${event}-`)) return null;
  const result = text(m.result);
  const value = m.settlement_value_dollars === undefined || m.settlement_value_dollars === null || m.settlement_value_dollars === "" ? NaN : Math.round(Number(m.settlement_value_dollars) * 10_000);
  const settled = Number.isFinite(value) && value >= 0 && value <= PRICE_ONE_DOLLAR;
  const settle = result === "yes" ? (settled ? value : PRICE_ONE_DOLLAR) : result === "no" ? (settled ? value : 0) : result && settled ? value : null;
  return { contract, event, team: text(m.yes_sub_title) || contract.slice(event.length + 1), status: text(m.status), settle, bid: cents4(m.yes_bid_dollars), ask: cents4(m.yes_ask_dollars), aboutMs: Date.parse(text(m.occurrence_datetime) || text(m.expected_expiration_time)) || 0 };
}

/** The games in a list of markets: an event with exactly two markets, one a club. In the order the venue gave them. */
export function gamesOf(markets: readonly unknown[], starts: (event: string) => { startMs: number; title: string } | null | undefined): LabGame[] {
  type Row = NonNullable<ReturnType<typeof parseLabMarket>>;
  const byEvent = new Map<string, Row[]>();
  for (const raw of markets) {
    const m = parseLabMarket(raw);
    if (!m || !CONTRACT_NAME.test(m.contract)) continue;
    const list = byEvent.get(m.event);
    if (list) list.push(m);
    else byEvent.set(m.event, [m]);
  }
  const out: LabGame[] = [];
  for (const [event, ms] of byEvent) {
    if (ms.length !== 2) continue;
    const series = seriesOf(event);
    const start = starts(event);
    const side = (m: Row): LabSide => ({ contract: m.contract, team: m.team, bid: m.bid, ask: m.ask });
    out.push({ event, series, league: leagueOf(series), label: start?.title || `${ms[0].team} and ${ms[1].team}`, startMs: start ? start.startMs : null, aboutMs: ms[0].aboutMs, sides: [side(ms[0]), side(ms[1])] });
  }
  return out;
}

const usd = (n: number): string => `$${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/**
 * The crypto contracts in a list of markets that can be bought now: each closing after the
 * last minute and inside the window, with a buyer and an offer from 5 to 95 cents on the Yes
 * side (so both sides are inside the prices the rules act on). Of each closing time the prices
 * nearest to even; of each series its next closing times. Soonest to close first.
 */
export function cryptoOf(markets: readonly unknown[], nowMs: number): LabGame[] {
  type Row = LabGame & { away: number };
  const bySeries = new Map<string, Map<string, Row[]>>();
  for (const raw of markets) {
    const m = (raw ?? {}) as Record<string, unknown>;
    const row = parseLabMarket(raw);
    if (!row || !isCrypto(row.contract) || row.status !== "active") continue;
    const closeMs = Date.parse(text(m.close_time));
    if (!Number.isFinite(closeMs) || closeMs - nowMs < CRYPTO_LAST_MS || closeMs - nowMs > CRYPTO_WINDOW_MS) continue;
    if (row.bid < 500 || row.ask > 9_500 || row.ask <= row.bid) continue;
    const series = seriesOf(row.contract);
    const kind = CRYPTO_SERIES[series];
    const strike = Number(m.floor_strike);
    if (!(Number.isFinite(strike) && strike > 0)) continue;
    // "greater" than $62,999.99 is Kalshi's "$63,000 or above": the price is said the way Kalshi says it
    const at = kind.shape === "above" && text(m.strike_type) === "greater" ? Math.round((strike + 0.01) * 100) / 100 : strike;
    const yes = kind.shape === "above" ? `${usd(at)} or above` : `Up from ${usd(at)}`;
    const no = kind.shape === "above" ? `Under ${usd(at)}` : `Down from ${usd(at)}`;
    const game: Row = {
      event: row.event,
      series,
      league: kind.coin,
      label: kind.shape === "above" ? `${kind.name} price` : `${kind.name}, 15 minutes`,
      startMs: null,
      aboutMs: closeMs,
      closeMs,
      sides: [
        { contract: row.contract, team: yes, bid: row.bid, ask: row.ask },
        { contract: `${row.contract}${NO_SUFFIX}`, team: no, bid: PRICE_ONE_DOLLAR - row.ask, ask: PRICE_ONE_DOLLAR - row.bid },
      ],
      away: Math.abs((row.bid + row.ask) / 2 - PRICE_ONE_DOLLAR / 2),
    };
    const events = bySeries.get(series) ?? new Map<string, Row[]>();
    bySeries.set(series, events);
    events.set(row.event, [...(events.get(row.event) ?? []), game]);
  }
  const out: Row[] = [];
  for (const events of bySeries.values()) {
    const soonest = [...events.values()].sort((a, b) => a[0].aboutMs - b[0].aboutMs).slice(0, CRYPTO_EVENTS);
    for (const rows of soonest) out.push(...rows.sort((a, b) => a.away - b.away).slice(0, CRYPTO_PER_EVENT).sort((a, b) => a.sides[0].contract.localeCompare(b.sides[0].contract, "en", { numeric: true })));
  }
  return out.sort((a, b) => a.aboutMs - b.aboutMs || a.series.localeCompare(b.series)).map(({ away: _away, ...g }) => g);
}

/**
 * The kinds of schedule entry that are a game. Kalshi does not name them one way: an NBA game
 * is a `basketball_game`, an NFL game a `football_game`, an NHL game a `hockey_match`, and
 * other leagues' games are a `hockey_tournament` or a `soccer_tournament_multi_leg` (every
 * Sports kind it listed on 29 November 2026 was read). An entry that is not a game, a
 * `one_off_milestone`, has none of the three words.
 */
const GAME_KIND = /_(game|match|tournament)(_|$)/;

/** The scheduled start in a /milestones answer for one event; null when it has no game for it. */
export function startOfMilestones(raw: unknown, event: string): { startMs: number; title: string } | null {
  const list = ((raw ?? {}) as { milestones?: unknown }).milestones;
  if (!Array.isArray(list)) return null;
  for (const x of list) {
    const m = (x ?? {}) as Record<string, unknown>;
    const related = Array.isArray(m.related_event_tickers) ? (m.related_event_tickers as unknown[]) : [];
    const startMs = Date.parse(text(m.start_date));
    if (!GAME_KIND.test(text(m.type)) || !related.includes(event) || !Number.isFinite(startMs)) continue;
    return { startMs, title: text(m.title).slice(0, 120) };
  }
  return null;
}

/** The fee of a series as /series answers: 0.07 times its multiplier. Null when it does not say. */
export function thetaOfSeries(raw: unknown): number | null {
  const s = ((raw ?? {}) as { series?: { fee_type?: unknown; fee_multiplier?: unknown } }).series;
  if (!s || typeof s.fee_type !== "string" || !s.fee_type.startsWith("quadratic")) return null;
  const mult = Number(s.fee_multiplier);
  return Number.isFinite(mult) && mult >= 0 && mult <= 10 ? Math.round(KALSHI_FEE_BASE * mult * 1e6) / 1e6 : null;
}

export interface KalshiLabOptions {
  fetchImpl?: typeof fetch;
  base?: string;
  now?: () => number;
  timeoutMs?: number;
}

export const HOLD_OFF_FIRST_MS = 5_000;
export const HOLD_OFF_MAX_MS = 60_000;
/** the last of the times Kalshi said "too many requests" that are held here until an account has written them down */
export const TOO_MANY_KEPT = 500;

export class KalshiLabVenue implements LabVenue {
  readonly name = "Kalshi";
  private readonly fetchImpl: typeof fetch;
  private readonly base: string;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly starts = new Map<string, { at: number; found: { startMs: number; title: string } | null }>();
  private readonly fees = new Map<string, { at: number; theta: number; read: boolean }>();
  private reads = 0;
  private failed = 0;
  private lastOkMs = 0;
  private lastError = "";
  private tooManyN = 0;
  /** every read answered "too many requests", the ones of one moment each counted */
  private refused = 0;
  /** how many reads had been sent when the hold-off now running began: those were on their way already */
  private sentAtHold = 0;
  private readonly said: TooMany[] = [];
  private heldOff = 0;
  private holdMs = 0;
  private holdUntilMs = 0;

  constructor(opts: KalshiLabOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.base = (opts.base ?? kalshiBase()).replace(/\/$/, "");
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? 6_000;
  }

  /**
   * One attempt, no second try: the loop comes round again in a few seconds. When Kalshi says
   * "too many" (429) nothing more is asked of it for a while: the time it names, or 5 seconds
   * doubling to a minute while it keeps saying so. The hold-off ends on the first answer.
   * A read sent before the hold-off began and refused while it runs is the same refusal: it
   * is counted (`readsRefused`), and changes nothing but a longer wait Kalshi names with it.
   */
  private async read(path: string): Promise<unknown> {
    const wait = this.holdUntilMs - this.now();
    if (wait > 0) {
      this.heldOff += 1;
      throw new Error(`not asked: Kalshi said too many requests, holding off ${Math.ceil(wait / 1000)}s more`);
    }
    this.reads += 1;
    const sent = this.reads;
    try {
      const res = await this.fetchImpl(`${this.base}${path}`, { headers: { accept: "application/json", "user-agent": "atticus-event-demo" }, signal: AbortSignal.timeout(this.timeoutMs) });
      if (res.status === 429) {
        const named = Number(res.headers?.get?.("retry-after"));
        const byKalshi = Number.isFinite(named) && named > 0;
        const at = this.now();
        this.refused += 1;
        if (sent <= this.sentAtHold && at < this.holdUntilMs) {
          if (byKalshi) this.holdUntilMs = Math.max(this.holdUntilMs, at + Math.min(HOLD_OFF_MAX_MS, named * 1000));
        } else {
          this.holdMs = Math.min(HOLD_OFF_MAX_MS, this.holdMs ? this.holdMs * 2 : HOLD_OFF_FIRST_MS);
          this.holdUntilMs = at + (byKalshi ? Math.min(HOLD_OFF_MAX_MS, named * 1000) : this.holdMs);
          this.sentAtHold = this.reads;
          this.tooManyN += 1;
          this.said.push({ n: this.tooManyN, t: at, read: path.split("?")[0], holdMs: this.holdUntilMs - at, named: byKalshi });
          if (this.said.length > TOO_MANY_KEPT) this.said.shift();
        }
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      this.lastOkMs = this.now();
      this.holdMs = 0;
      return body;
    } catch (err) {
      this.failed += 1;
      this.lastError = `${path.split("?")[0]}: ${(err as Error).message.slice(0, 120)}`;
      throw err;
    }
  }

  private startKept(event: string): { startMs: number; title: string } | null | undefined {
    const kept = this.starts.get(event);
    if (!kept) return undefined;
    return this.now() - kept.at <= (kept.found ? START_KEPT_MS : START_MISSING_KEPT_MS) ? kept.found : undefined;
  }

  async start(event: string): Promise<{ startMs: number; title: string } | null> {
    const kept = this.startKept(event);
    if (kept !== undefined) return kept;
    try {
      const found = startOfMilestones(await this.read(`/milestones?limit=10&related_event_ticker=${encodeURIComponent(event)}`), event);
      this.starts.set(event, { at: this.now(), found });
      return found;
    } catch {
      // the last one read still stands, however old: a start that was read is better than none
      return this.starts.get(event)?.found ?? null;
    }
  }

  /**
   * The games of the series named, each with its start when it has been read. `readStarts` more
   * starts are read on this call, soonest games first, so a board that
   * has just been opened fills in over its next reads and no one call waits on a hundred.
   */
  async games(series: readonly string[], readStarts = 12): Promise<LabGame[]> {
    const all: unknown[] = [];
    for (const s of series) {
      if (!SERIES_NAME.test(s)) continue;
      let cursor = "";
      for (let page = 0; page < 3; page += 1) {
        const body = (await this.read(`/markets?series_ticker=${encodeURIComponent(s)}&status=open&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)) as { markets?: unknown[]; cursor?: string };
        const rows = Array.isArray(body.markets) ? body.markets : [];
        all.push(...rows);
        cursor = typeof body.cursor === "string" ? body.cursor : "";
        if (!cursor || !rows.length) break;
      }
    }
    const kept = (event: string): { startMs: number; title: string } | null => this.starts.get(event)?.found ?? null;
    const wanted = gamesOf(all, kept)
      .filter((g) => this.startKept(g.event) === undefined)
      .sort((a, b) => a.aboutMs - b.aboutMs)
      .slice(0, Math.max(0, readStarts));
    const queue = [...wanted];
    const worker = async (): Promise<void> => {
      for (let g = queue.shift(); g; g = queue.shift()) await this.start(g.event);
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    return gamesOf(all, kept);
  }

  /** One read of each series' open markets. A series that does not answer is left out of this reading; when none answers, it throws. */
  async crypto(series: readonly string[]): Promise<LabGame[]> {
    const all: unknown[] = [];
    let answered = 0;
    let failed: unknown = null;
    for (const s of series) {
      if (!Object.prototype.hasOwnProperty.call(CRYPTO_SERIES, s)) continue;
      try {
        const body = (await this.read(`/markets?series_ticker=${encodeURIComponent(s)}&status=open&limit=1000`)) as { markets?: unknown[] };
        all.push(...(Array.isArray(body.markets) ? body.markets : []));
        answered += 1;
      } catch (err) {
        failed = err;
      }
    }
    if (!answered && failed) throw failed;
    return cryptoOf(all, this.now());
  }

  /** The names asked for, by the market each stands for: a market is read once though both its sides are held. */
  private byTicker(keys: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const key of new Set(keys)) {
      if (!validKey(key)) continue;
      const ticker = tickerOf(key);
      out.set(ticker, [...(out.get(ticker) ?? []), key]);
    }
    return out;
  }

  async books(contracts: readonly string[]): Promise<Map<string, Book>> {
    const out = new Map<string, Book>();
    const wanted = this.byTicker(contracts);
    const list = [...wanted.keys()];
    for (let i = 0; i < list.length; i += BOOKS_PER_CALL) {
      const chunk = list.slice(i, i + BOOKS_PER_CALL);
      const body = (await this.read(`/markets/orderbooks?${chunk.map((c) => `tickers=${encodeURIComponent(c)}`).join("&")}`)) as { orderbooks?: unknown[] };
      const t = this.now();
      for (const row of Array.isArray(body.orderbooks) ? body.orderbooks : []) {
        const ticker = text((row as { ticker?: unknown })?.ticker);
        if (!chunk.includes(ticker)) continue;
        const book = parseBook(row, t);
        for (const key of wanted.get(ticker) ?? []) out.set(key, isNo(key) ? flipBook(book) : book);
      }
    }
    return out;
  }

  async book(contract: string): Promise<Book | null> {
    if (!validKey(contract)) return null;
    try {
      const book = parseBook(await this.read(`/markets/${encodeURIComponent(tickerOf(contract))}/orderbook`), this.now());
      return isNo(contract) ? flipBook(book) : book;
    } catch {
      return null;
    }
  }

  async markets(contracts: readonly string[]): Promise<Map<string, LabMarket>> {
    const out = new Map<string, LabMarket>();
    const wanted = this.byTicker(contracts);
    const list = [...wanted.keys()];
    for (let i = 0; i < list.length; i += BOOKS_PER_CALL) {
      const body = (await this.read(`/markets?limit=1000&tickers=${list.slice(i, i + BOOKS_PER_CALL).map(encodeURIComponent).join(",")}`)) as { markets?: unknown[] };
      for (const raw of Array.isArray(body.markets) ? body.markets : []) {
        const m = parseLabMarket(raw);
        if (!m) continue;
        for (const key of wanted.get(m.contract) ?? []) {
          // the No side is settled at what the Yes side was not
          const settle = m.settle === null ? null : isNo(key) ? PRICE_ONE_DOLLAR - m.settle : m.settle;
          out.set(key, { contract: key, event: m.event, team: m.team, status: m.status, settle });
        }
      }
    }
    return out;
  }

  /** The series' fee, read once in a while; Kalshi's standard 0.07 when the series does not answer, and /health says which it is. */
  async theta(series: string): Promise<number> {
    const kept = this.fees.get(series);
    if (kept && this.now() - kept.at <= (kept.read ? FEE_KEPT_MS : START_MISSING_KEPT_MS)) return kept.theta;
    let found: number | null = null;
    try {
      const known = SERIES_NAME.test(series) || series === COMBO_SERIES || Object.prototype.hasOwnProperty.call(CRYPTO_SERIES, series);
      found = known ? thetaOfSeries(await this.read(`/series/${encodeURIComponent(series)}`)) : null;
    } catch {
      found = null;
    }
    const theta = found ?? kept?.theta ?? KALSHI_FEE_BASE;
    this.fees.set(series, { at: this.now(), theta, read: found !== null || Boolean(kept?.read) });
    return theta;
  }

  tooMany(after: number): TooMany[] {
    return this.said.filter((s) => s.n > after);
  }

  health(): Record<string, unknown> {
    return {
      venue: this.name,
      reads: this.reads,
      failed: this.failed,
      lastAnswerAt: this.lastOkMs ? new Date(this.lastOkMs).toISOString() : null,
      fees: Object.fromEntries([...this.fees].map(([s, f]) => [s, f.read ? f.theta : `${f.theta} (the standard fee: the series did not answer)`])),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.tooManyN ? { tooManyAnswers: this.tooManyN, readsRefused: this.refused, readsNotAsked: this.heldOff, holdingOffUntil: this.holdUntilMs > this.now() ? new Date(this.holdUntilMs).toISOString() : null } : {}),
    };
  }
}
