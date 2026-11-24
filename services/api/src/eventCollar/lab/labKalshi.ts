/**
 * THE PRIVATE TEST VERSION, its venue: Kalshi's game-winner markets from the market data Kalshi
 * gives to anyone. No key, no account, GET only: nothing in this file can place an order.
 *
 * What is read, and why each:
 *   GET /markets?series_ticker=&status=open     the games on the board: both clubs' markets of
 *                                               each game, with a price that is a few seconds old
 *   GET /milestones?related_event_ticker=       the game's scheduled start. The market does not
 *                                               carry it (its `occurrence_datetime` read three
 *                                               hours after the start on 24 November 2026)
 *   GET /markets/orderbooks?tickers=&tickers=   the books of every contract held, in one call
 *                                               (up to 100): the price the rules are run on
 *   GET /markets/{ticker}/orderbook             one book, read again at the moment of a fill
 *   GET /markets?tickers=                       status and result, for settling
 *   GET /series/{ticker}                        the series' fee multiplier
 *
 * The price on /markets was seen standing still for six seconds while the book moved two cents
 * (24 November 2026, a game in play), so no rule is run on it and no fill is taken from it.
 *
 * A read is tried once, with a short wait: the loop that calls this comes round again in a few
 * seconds, and a venue that is slow must not hold a rule back behind retries.
 */

import { kalshiBase } from "../kalshiPublic";
import { PRICE_ONE_DOLLAR, parseBook, type Book } from "./labBook";

export const LAB_SERIES_DEFAULT: readonly string[] = ["KXNFLGAME", "KXNBAGAME", "KXNHLGAME", "KXMLBGAME"];
const LEAGUE_OF: Record<string, string> = { KXNFLGAME: "NFL", KXNBAGAME: "NBA", KXNHLGAME: "NHL", KXMLBGAME: "MLB", KXNCAAFGAME: "NCAAF", KXNCAAMBGAME: "NCAAB", KXWNBAGAME: "WNBA" };
export const SERIES_NAME = /^KX[A-Z0-9]{2,20}GAME$/;
export const CONTRACT_NAME = /^KX[A-Z0-9]{2,20}GAME-[A-Z0-9]{5,40}-[A-Z0-9]{1,12}$/;
export const KALSHI_FEE_BASE = 0.07;
/** the books of this many contracts are asked for in one call (Kalshi takes up to 100) */
export const BOOKS_PER_CALL = 50;
const START_KEPT_MS = 30 * 60_000;
const START_MISSING_KEPT_MS = 10 * 60_000;
const FEE_KEPT_MS = 6 * 3_600_000;

export const seriesOf = (contract: string): string => contract.slice(0, Math.max(0, contract.indexOf("-")));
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
}

export interface LabMarket {
  contract: string;
  event: string;
  team: string;
  status: string;
  /** what one contract was settled at, hundredths of a cent: 10000 won, 0 lost, between for a game that ended level. Null until Kalshi gives a result */
  settle: number | null;
}

export interface LabVenue {
  readonly name: string;
  games(series: readonly string[], readStarts?: number): Promise<LabGame[]>;
  start(event: string): Promise<{ startMs: number; title: string } | null>;
  books(contracts: readonly string[]): Promise<Map<string, Book>>;
  book(contract: string): Promise<Book | null>;
  markets(contracts: readonly string[]): Promise<Map<string, LabMarket>>;
  theta(series: string): Promise<number>;
  health(): Record<string, unknown>;
}

const cents4 = (dollars: unknown): number => {
  const n = Math.round(Number(dollars) * 10_000);
  return Number.isFinite(n) && n > 0 && n < PRICE_ONE_DOLLAR ? n : 0;
};
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** One market as /markets gives it; null when it is not a market of a game. */
export function parseLabMarket(raw: unknown): (LabMarket & { bid: number; ask: number; aboutMs: number }) | null {
  const m = (raw ?? {}) as Record<string, unknown>;
  const contract = text(m.ticker);
  const event = text(m.event_ticker);
  if (!CONTRACT_NAME.test(contract) || !event || !contract.startsWith(`${event}-`)) return null;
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
    if (!m) continue;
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

/** The scheduled start in a /milestones answer for one event; null when it has no game for it. */
export function startOfMilestones(raw: unknown, event: string): { startMs: number; title: string } | null {
  const list = ((raw ?? {}) as { milestones?: unknown }).milestones;
  if (!Array.isArray(list)) return null;
  for (const x of list) {
    const m = (x ?? {}) as Record<string, unknown>;
    const related = Array.isArray(m.related_event_tickers) ? (m.related_event_tickers as unknown[]) : [];
    const startMs = Date.parse(text(m.start_date));
    if (!text(m.type).endsWith("_game") || !related.includes(event) || !Number.isFinite(startMs)) continue;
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
  private tooMany = 0;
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
   */
  private async read(path: string): Promise<unknown> {
    const wait = this.holdUntilMs - this.now();
    if (wait > 0) {
      this.heldOff += 1;
      throw new Error(`not asked: Kalshi said too many requests, holding off ${Math.ceil(wait / 1000)}s more`);
    }
    this.reads += 1;
    try {
      const res = await this.fetchImpl(`${this.base}${path}`, { headers: { accept: "application/json", "user-agent": "atticus-event-demo" }, signal: AbortSignal.timeout(this.timeoutMs) });
      if (res.status === 429) {
        const named = Number(res.headers?.get?.("retry-after"));
        this.holdMs = Math.min(HOLD_OFF_MAX_MS, this.holdMs ? this.holdMs * 2 : HOLD_OFF_FIRST_MS);
        this.holdUntilMs = this.now() + (Number.isFinite(named) && named > 0 ? Math.min(HOLD_OFF_MAX_MS, named * 1000) : this.holdMs);
        this.tooMany += 1;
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

  async books(contracts: readonly string[]): Promise<Map<string, Book>> {
    const out = new Map<string, Book>();
    const list = [...new Set(contracts)].filter((c) => CONTRACT_NAME.test(c));
    for (let i = 0; i < list.length; i += BOOKS_PER_CALL) {
      const chunk = list.slice(i, i + BOOKS_PER_CALL);
      const body = (await this.read(`/markets/orderbooks?${chunk.map((c) => `tickers=${encodeURIComponent(c)}`).join("&")}`)) as { orderbooks?: unknown[] };
      const t = this.now();
      for (const row of Array.isArray(body.orderbooks) ? body.orderbooks : []) {
        const contract = text((row as { ticker?: unknown })?.ticker);
        if (chunk.includes(contract)) out.set(contract, parseBook(row, t));
      }
    }
    return out;
  }

  async book(contract: string): Promise<Book | null> {
    if (!CONTRACT_NAME.test(contract)) return null;
    try {
      return parseBook(await this.read(`/markets/${encodeURIComponent(contract)}/orderbook`), this.now());
    } catch {
      return null;
    }
  }

  async markets(contracts: readonly string[]): Promise<Map<string, LabMarket>> {
    const out = new Map<string, LabMarket>();
    const list = [...new Set(contracts)].filter((c) => CONTRACT_NAME.test(c));
    for (let i = 0; i < list.length; i += BOOKS_PER_CALL) {
      const body = (await this.read(`/markets?limit=1000&tickers=${list.slice(i, i + BOOKS_PER_CALL).map(encodeURIComponent).join(",")}`)) as { markets?: unknown[] };
      for (const raw of Array.isArray(body.markets) ? body.markets : []) {
        const m = parseLabMarket(raw);
        if (m) out.set(m.contract, { contract: m.contract, event: m.event, team: m.team, status: m.status, settle: m.settle });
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
      found = SERIES_NAME.test(series) ? thetaOfSeries(await this.read(`/series/${encodeURIComponent(series)}`)) : null;
    } catch {
      found = null;
    }
    const theta = found ?? kept?.theta ?? KALSHI_FEE_BASE;
    this.fees.set(series, { at: this.now(), theta, read: found !== null || Boolean(kept?.read) });
    return theta;
  }

  health(): Record<string, unknown> {
    return {
      venue: this.name,
      reads: this.reads,
      failed: this.failed,
      lastAnswerAt: this.lastOkMs ? new Date(this.lastOkMs).toISOString() : null,
      fees: Object.fromEntries([...this.fees].map(([s, f]) => [s, f.read ? f.theta : `${f.theta} (the standard fee: the series did not answer)`])),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.tooMany ? { tooManyAnswers: this.tooMany, readsNotAsked: this.heldOff, holdingOffUntil: this.holdUntilMs > this.now() ? new Date(this.holdUntilMs).toISOString() : null } : {}),
    };
  }
}
