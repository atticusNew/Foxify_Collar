/**
 * THE FAST READS of the play record: each venue's book of the games being played, read the
 * fastest way that venue gives it out, and the score.
 *
 * What each venue gives (read 11 December 2026, during that night's NBA and NHL games):
 *
 *   Kalshi         With a key, its stream: every change of the book and every trade as it
 *                  happens, with Kalshi's own time on it (btcCurve/macro/stream.ts, the same
 *                  connection the index page records with; a read-only key is enough, and the
 *                  two channels used carry public data only). Without a key, or while the stream
 *                  is down, GET /markets/orderbooks?tickers=a&tickers=b: every watched market's
 *                  whole book in one read, not cached, answered in about 40 ms, counted as one
 *                  read of ten against a limit of 600. The market summary the board reads
 *                  (yes_bid_dollars on /markets) is a copy up to five seconds old and was seen
 *                  to trail the book by more; it is not used here. Trades come with the stream
 *                  only: the public trades read costs five book reads each.
 *   Novig          GET /v3/public/catalog/markets?league=..&marketType=MONEY: every game of a
 *                  league with its best bids, one read, not cached at the edge, about 40 ms.
 *   ProphetX       GET /partner/v2/public/get_multiple_markets: every watched game's levels in
 *                  one read, not cached, about 40 ms, each level stamped by the venue.
 *   Polymarket US  GET /v1/markets/{slug}/book: the book with the venue's own time on it, but a
 *                  copy up to 30 seconds old (cache-control: max-age=30). A query that is new
 *                  each time is answered with the book as it stands; that is switched on only by
 *                  SPORTS_PLAY_POLY_FRESH_SEC, because it asks the venue for more than its copy
 *                  was meant to cost it. The venue's stream needs its key (polymarketUs.ts) and
 *                  is the right way to this book. Left alone, this venue is read every 30
 *                  seconds and the replay leaves it out of anything timed in seconds.
 *   Crypto.com     its public book every three seconds: the poll the standing engine already
 *                  runs (bookWatch.ts). The collector hands those readings on; no source here.
 *   The score      ESPN's public scoreboard, one read a league (cache-control: max-age of a few
 *                  seconds). It runs behind the game by seconds to tens of seconds, so the time
 *                  on a score is when it could be read, never when it happened.
 *
 * Every poll slows itself when a venue refuses it (HTTP 429) or stops answering, doubling its
 * wait up to a minute, and comes back when the venue does. No poll overlaps itself.
 *
 * Read-only: public market data, and Kalshi's public channels under a key. Nothing here can
 * place an order.
 */

import { fetchJsonOnce, kalshiBase } from "../eventCollar/kalshiPublic";
import { KalshiStream, OrderBook, type BookLevel, type StreamEvent, type StreamKey, type StreamOptions } from "../btcCurve/macro/stream";
import { LEAGUE_TEMPLATES, type LeagueTemplate } from "../eventCollar/crossVenue/resolutionWhitelist";
import { clubNamed } from "../eventCollar/crossVenue/venueBooks";
import { VenueApiError } from "../eventCollar/crossVenue/venuePositions";
import { matchProphetXEvents, readProphetXBooks, type ProphetXMatch } from "./prophetx";
import type { PlayScore } from "./playRecord";
import { etDate, fetchPolyUsBook, findPolyUsMarket, polyUsListingFrom, readNovigListings, type PolyUsMarket } from "./readers";
import { SIDES, type Game, type Side, type SideQuote, type Venue, type VenueListing } from "./types";

const templateOf = (league: string): LeagueTemplate | null => LEAGUE_TEMPLATES.find((t) => t.league === league) ?? null;

/** What a source hands on. Prices in cents and sizes in contracts, as the readers give them; 0 for an empty side. */
export interface PlaySink {
  quote(venue: Venue, key: string, side: Side, ms: number, venueMs: number, q: SideQuote): void;
  /** one read of a game's book that answered, or a second of a stream that is up */
  read(venue: Venue, key: string, ms: number, rtMs: number, how: "p" | "s"): void;
  trade(venue: Venue, key: string, side: Side, ms: number, priceCents: number, qty: number, buy: boolean): void;
  hole(venue: Venue, key: string, ms: number, why: string): void;
  score(key: string, s: PlayScore): void;
}

export interface PlaySource {
  /** the venue read, or "scores" */
  readonly what: Venue | "scores";
  /** the games to read from now on: those being played */
  watch(games: Game[]): void;
  start(sink: PlaySink): void;
  stop(): void;
  health(): Record<string, unknown>;
  /** true while the venue's books are heard as they change and not asked for */
  readonly streaming?: boolean;
  /**
   * Write every book again as it stands now. A stream says nothing until a book changes, so
   * after a hole a quiet book would stay unknown; a polled source reads again by itself.
   */
  resend?(): void;
  /**
   * The offers of one club of a game from the best price up, as the source holds them now, for
   * a source that is given more of the book than its best price; null when it holds none.
   * Asked for when a signal opens, so that it can say how much is there below the best price.
   */
  asks?(key: string, side: Side, most?: number): BookLevel[] | null;
}

export const PLAY_POLL_MIN_MS = 250;
export const PLAY_POLL_MAX_MS = 60_000;

type PassResult = "ok" | "idle" | "slow" | "failed";

export interface PolledOptions {
  everyMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const told = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 140);
const refused = (err: unknown): boolean => (err instanceof VenueApiError && err.status === 429) || /\b429\b/.test(told(err));

/** A source that reads on a timer: the loop, the slowing down, and the figures for /healthz. */
abstract class Polled implements PlaySource {
  abstract readonly what: Venue | "scores";
  protected abstract readonly feed: string;
  protected readonly baseMs: number;
  protected readonly fetchImpl: typeof fetch;
  protected readonly now: () => number;
  protected games: Game[] = [];
  protected sink: PlaySink | null = null;
  private waitMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private busy = false;
  private passes = 0;
  private failed = 0;
  private lastPassMs = 0;
  private lastTookMs = 0;
  protected lastError = "";

  constructor(opts: PolledOptions, defaultMs: number) {
    this.baseMs = Math.min(PLAY_POLL_MAX_MS, Math.max(PLAY_POLL_MIN_MS, Math.round(opts.everyMs ?? defaultMs)));
    this.waitMs = this.baseMs;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** does this source read this game */
  protected abstract lists(g: Game): boolean;
  protected abstract pass(): Promise<PassResult>;
  protected onWatch(): void {}

  watch(games: Game[]): void {
    this.games = games.filter((g) => this.lists(g));
    this.onWatch();
  }

  start(sink: PlaySink): void {
    this.sink = sink;
    this.running = true;
    const loop = (): void => {
      if (!this.running) return;
      void this.once().finally(() => {
        if (!this.running) return;
        this.timer = setTimeout(loop, Math.max(0, this.waitMs - this.lastTookMs));
        // the host's own server keeps the process alive; a feed alone must not
        this.timer.unref();
      });
    };
    loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One pass. Never overlaps itself and never throws. */
  async once(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const t0 = this.now();
    let r: PassResult = "failed";
    try {
      r = this.games.length ? await this.pass() : "idle";
    } catch (err) {
      this.lastError = told(err);
      r = refused(err) ? "slow" : "failed";
    } finally {
      // refused, or no answer: wait twice as long; a clean pass halves it back
      if (r === "slow" || r === "failed") {
        this.failed += 1;
        this.waitMs = Math.min(PLAY_POLL_MAX_MS, this.waitMs * 2);
      } else {
        this.waitMs = Math.max(this.baseMs, Math.round(this.waitMs / 2));
        if (r === "ok") this.lastError = "";
      }
      if (r !== "idle") this.passes += 1;
      this.lastPassMs = this.now();
      this.lastTookMs = this.lastPassMs - t0;
      this.busy = false;
    }
  }

  protected emit(venue: Venue, key: string, l: Pick<VenueListing, "away" | "home">, ms: number, venueMs: number, rtMs: number): void {
    for (const side of SIDES) this.sink?.quote(venue, key, side, ms, venueMs, l[side]);
    this.sink?.read(venue, key, ms, rtMs, "p");
  }

  health(): Record<string, unknown> {
    return {
      feed: this.feed,
      games: this.games.length,
      everySec: this.waitMs / 1000,
      ...(this.waitMs !== this.baseMs ? { slowedFromSec: this.baseMs / 1000 } : {}),
      passes: this.passes,
      failed: this.failed,
      lastPassAt: this.lastPassMs ? new Date(this.lastPassMs).toISOString() : null,
      lastPassTookMs: this.lastTookMs,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }
}

const listingOf = (g: Game, venue: Venue): VenueListing | undefined => g.listings.find((l) => l.venue === venue);

// ---------------------------------------------------------------------------
// Kalshi
// ---------------------------------------------------------------------------

export const KALSHI_PLAY_MS = 1_000;
/** tickers in one read of the books */
const KALSHI_BATCH = 100;

export interface KalshiPlayOptions extends PolledOptions {
  /** the stream's key; with none the books are polled */
  key?: StreamKey | null;
  log?: (line: string) => void;
  /** test seams of the stream */
  stream?: Pick<StreamOptions, "url" | "socket" | "backoffMs" | "silenceMs">;
}

/** A Kalshi book as the stream's class reads it, with an empty side as 0. */
function kalshiQuote(top: { bidCents: number; bidQty: number; askCents: number; askQty: number }): SideQuote {
  const ask = top.askCents > 0 && top.askCents < 100;
  return { bidCents: top.bidCents, bidQty: top.bidCents > 0 ? top.bidQty : 0, askCents: ask ? top.askCents : 0, askQty: ask ? top.askQty : 0 };
}

export class KalshiPlay extends Polled {
  readonly what = "kalshi" as const;
  private byTicker = new Map<string, { key: string; side: Side }>();
  /** each book as the last poll read it, for its offers below the best while the stream is not the book */
  private readonly polledBooks = new Map<string, OrderBook>();
  private readonly stream: KalshiStream | null;
  private beat: NodeJS.Timeout | null = null;
  private polled = 0;
  private streamed = 0;

  constructor(opts: KalshiPlayOptions = {}) {
    super(opts, KALSHI_PLAY_MS);
    const log = opts.log ?? ((line: string) => console.log(line));
    this.stream = opts.key
      ? new KalshiStream({ ...(opts.stream ?? {}), key: opts.key, clock: this.now, log: (line) => log(line.replace("[indexes] stream:", "[sports-venues] play record, Kalshi's stream:")), onEvent: (e) => this.onStream(e) })
      : null;
  }

  protected get feed(): string {
    return this.stream ? `Kalshi's stream; its public books every ${this.baseMs / 1000}s while the stream is down` : `Kalshi's public books, every ${this.baseMs / 1000}s (no key for its stream)`;
  }

  protected lists(g: Game): boolean {
    return (listingOf(g, "kalshi")?.id ?? "").split("|").length === 2;
  }

  protected onWatch(): void {
    const next = new Map<string, { key: string; side: Side }>();
    for (const g of this.games) {
      const [away, home] = (listingOf(g, "kalshi") as VenueListing).id.split("|");
      next.set(away, { key: g.key, side: "away" });
      next.set(home, { key: g.key, side: "home" });
    }
    this.byTicker = next;
    for (const ticker of [...this.polledBooks.keys()]) if (!next.has(ticker)) this.polledBooks.delete(ticker);
    if (this.sink) this.stream?.watch(next.keys());
  }

  /** The stream's book while it is up, the last poll's while it is not. An offer at or past $1 is no offer. */
  asks(key: string, side: Side, most = 10): BookLevel[] | null {
    for (const [ticker, at] of this.byTicker) {
      if (at.key !== key || at.side !== side) continue;
      const rows = this.stream?.connected ? this.stream.asks(ticker, most) : (this.polledBooks.get(ticker)?.asks(most) ?? null);
      return rows ? rows.filter((r) => r.askCents > 0 && r.askCents < 100 && r.qty > 0) : null;
    }
    return null;
  }

  start(sink: PlaySink): void {
    super.start(sink);
    if (!this.stream) return;
    this.stream.watch(this.byTicker.keys());
    // a stream that is up says nothing while a book is quiet: a line a second says it was being heard
    this.beat = setInterval(() => {
      if (!this.stream?.connected) return;
      const ms = this.now();
      for (const g of this.games) this.sink?.read("kalshi", g.key, ms, 0, "s");
    }, 1_000);
    this.beat.unref();
  }

  stop(): void {
    super.stop();
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    this.stream?.stop();
  }

  get streaming(): boolean {
    return Boolean(this.stream?.connected);
  }

  /** Each book the stream holds, written as it stands now. Kalshi's own time is not known for it: the book last changed some time before. */
  resend(): void {
    if (!this.stream?.connected) return;
    const ms = this.now();
    for (const [ticker, at] of this.byTicker) {
      const top = this.stream.top(ticker);
      if (top) this.sink?.quote("kalshi", at.key, at.side, ms, 0, kalshiQuote(top));
    }
  }

  private onStream(e: StreamEvent): void {
    const ms = this.now();
    if (e.type === "hole") {
      for (const g of this.games) this.sink?.hole("kalshi", g.key, ms, e.why);
      return;
    }
    if (e.type === "open") return;
    const at = this.byTicker.get(e.ticker);
    if (!at) return;
    this.streamed += 1;
    // Kalshi's own time rides beside the time it arrived here; 0 when the message carried none (a snapshot)
    if (e.type === "top") this.sink?.quote("kalshi", at.key, at.side, ms, e.venueMs, kalshiQuote(e.top));
    else this.sink?.trade("kalshi", at.key, at.side, e.atMs, e.yesCents, e.qty, e.taker === "yes");
  }

  protected async pass(): Promise<PassResult> {
    // the stream is the book while it is up
    if (this.stream?.connected) return "idle";
    const tickers = [...this.byTicker.keys()];
    for (let i = 0; i < tickers.length; i += KALSHI_BATCH) {
      const part = tickers.slice(i, i + KALSHI_BATCH);
      const t0 = this.now();
      const res = await this.fetchImpl(`${kalshiBase()}/markets/orderbooks?${part.map((t) => `tickers=${encodeURIComponent(t)}`).join("&")}`, { headers: { accept: "application/json", "user-agent": "atticus-event-demo" }, signal: AbortSignal.timeout(8_000) });
      if (res.status === 429) return "slow";
      if (!res.ok) throw new Error(`HTTP ${res.status} for Kalshi's books`);
      const body = (await res.json()) as { orderbooks?: Array<{ ticker?: string; orderbook_fp?: { yes_dollars?: Array<[unknown, unknown]> | null; no_dollars?: Array<[unknown, unknown]> | null } }> };
      const ms = this.now();
      const seen = new Set<string>();
      for (const row of body.orderbooks ?? []) {
        const at = this.byTicker.get(row.ticker ?? "");
        if (!at) continue;
        const book = new OrderBook();
        book.snapshot(row.orderbook_fp?.yes_dollars ?? undefined, row.orderbook_fp?.no_dollars ?? undefined);
        this.polledBooks.set(row.ticker as string, book);
        this.sink?.quote("kalshi", at.key, at.side, ms, 0, kalshiQuote(book.top()));
        this.polled += 1;
        // one read of a game is both of its markets: counted once, on the away market
        if (at.side === "away" && !seen.has(at.key)) {
          seen.add(at.key);
          this.sink?.read("kalshi", at.key, ms, ms - t0, "p");
        }
      }
    }
    return "ok";
  }

  health(): Record<string, unknown> {
    const s = this.stream;
    return {
      ...super.health(),
      stream: s ? { connected: s.connected, connectedSince: s.connectedSinceMs ? new Date(s.connectedSinceMs).toISOString() : null, watching: s.watching, ...s.counts, ...(s.lastError ? { lastError: s.lastError } : {}) } : "off: no Kalshi key (KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM)",
      booksPolled: this.polled,
      streamEvents: this.streamed,
    };
  }
}

// ---------------------------------------------------------------------------
// Novig
// ---------------------------------------------------------------------------

export const NOVIG_PLAY_MS = 1_000;

export class NovigPlay extends Polled {
  readonly what = "novig" as const;
  protected readonly feed: string;

  constructor(opts: PolledOptions & { host?: string } = {}) {
    super(opts, NOVIG_PLAY_MS);
    this.host = opts.host;
    this.feed = `Novig's public catalog, one read a league every ${this.baseMs / 1000}s`;
    // the venue's client sets no time limit of its own: a read that hangs must not hold the next
    this.timed = ((url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => this.fetchImpl(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(5_000) })) as typeof fetch;
  }
  private readonly host: string | undefined;
  private readonly timed: typeof fetch;

  protected lists(g: Game): boolean {
    return Boolean(listingOf(g, "novig"));
  }

  protected async pass(): Promise<PassResult> {
    const t0 = this.now();
    const got = await readNovigListings(this.games, { fetchImpl: this.timed, nowMs: t0, host: this.host });
    const ms = this.now();
    for (const [key, l] of got) this.emit("novig", key, l, ms, 0, ms - t0);
    return "ok";
  }
}

// ---------------------------------------------------------------------------
// ProphetX
// ---------------------------------------------------------------------------

export const PROPHETX_PLAY_MS = 1_000;
/** the venue's events are matched to the games again this often, and whenever the games change */
const PROPHETX_MATCH_MS = 10 * 60_000;

export class ProphetXPlay extends Polled {
  readonly what = "prophetx" as const;
  protected readonly feed: string;
  private matched: ProphetXMatch[] = [];
  private matchedFor = "";
  private matchedAtMs = 0;

  constructor(opts: PolledOptions & { host?: string } = {}) {
    super(opts, PROPHETX_PLAY_MS);
    this.host = opts.host;
    this.feed = `ProphetX's public books, one read every ${this.baseMs / 1000}s`;
  }
  private readonly host: string | undefined;

  protected lists(g: Game): boolean {
    return Boolean(listingOf(g, "prophetx"));
  }

  protected async pass(): Promise<PassResult> {
    const t0 = this.now();
    const want = this.games.map((g) => g.key).join(",");
    if (want !== this.matchedFor || t0 - this.matchedAtMs > PROPHETX_MATCH_MS) {
      this.matched = await matchProphetXEvents(this.games, { fetchImpl: this.fetchImpl, host: this.host });
      this.matchedFor = want;
      this.matchedAtMs = t0;
    }
    const byKey = new Map(this.games.map((g) => [g.key, g]));
    // the fee is the one the board's reading found for the game: it is not asked again every second
    const feeOf = (key: string) => {
      const l = byKey.get(key) ? listingOf(byKey.get(key) as Game, "prophetx") : undefined;
      return l ? { theta: l.feeTheta, gain: l.feeGain ?? 0 } : null;
    };
    const t1 = this.now();
    const got = await readProphetXBooks(
      this.matched.filter((m) => byKey.has(m.game.key)),
      feeOf,
      { fetchImpl: this.fetchImpl, host: this.host },
    );
    const ms = this.now();
    for (const [key, r] of got) this.emit("prophetx", key, r.listing, ms, r.venueMs, ms - t1);
    return "ok";
  }
}

// ---------------------------------------------------------------------------
// Polymarket US
// ---------------------------------------------------------------------------

/** the age of the copy the venue's public address hands out */
export const POLY_US_PLAY_MS = 30_000;
const POLY_US_SIDE_BY_SIDE = 6;
/** a game the venue did not list is looked for again this often */
const POLY_US_RETRY_MS = 10 * 60_000;

export class PolyUsPlay extends Polled {
  readonly what = "polymarket_us" as const;
  protected readonly feed: string;
  private readonly fresh: boolean;
  private readonly markets = new Map<string, { market: PolyUsMarket | null; atMs: number }>();

  private readonly marketOf: ((key: string) => PolyUsMarket | null | undefined) | undefined;

  /**
   * `freshMs`: read this often and ask for the book as it stands, past the venue's 30-second copy. Off when not given.
   * `marketOf`: a game's market when the host has already looked it up (the venue answers the
   * lookup with over a megabyte, and a host that reads the board elsewhere spares this thread it).
   */
  constructor(opts: PolledOptions & { freshMs?: number; marketOf?: (key: string) => PolyUsMarket | null | undefined } = {}) {
    super({ ...opts, everyMs: opts.freshMs ?? opts.everyMs }, POLY_US_PLAY_MS);
    this.fresh = opts.freshMs !== undefined;
    this.marketOf = opts.marketOf;
    this.feed = this.fresh
      ? `Polymarket US's public book as it stands, every ${this.baseMs / 1000}s (SPORTS_PLAY_POLY_FRESH_SEC)`
      : `Polymarket US's public book, a copy up to 30s old, every ${this.baseMs / 1000}s: too seldom to time anything in play`;
  }

  protected lists(g: Game): boolean {
    return Boolean(listingOf(g, "polymarket_us"));
  }

  protected onWatch(): void {
    const keys = new Set(this.games.map((g) => g.key));
    for (const key of [...this.markets.keys()]) if (!keys.has(key)) this.markets.delete(key);
  }

  protected async pass(): Promise<PassResult> {
    const queue = [...this.games];
    let bad = 0;
    let slow = false;
    const worker = async (): Promise<void> => {
      for (let g = queue.shift(); g; g = queue.shift()) {
        const t = templateOf(g.league);
        if (!t) continue;
        try {
          const given = this.marketOf?.(g.key);
          let held = given ? { market: given, atMs: this.now() } : this.markets.get(g.key);
          if (!held || (!held.market && this.now() - held.atMs > POLY_US_RETRY_MS)) {
            held = { market: (await findPolyUsMarket(g, this.fetchImpl))?.market ?? null, atMs: this.now() };
            this.markets.set(g.key, held);
          }
          if (!held.market) continue;
          const t0 = this.now();
          const top = await fetchPolyUsBook(held.market.slug, this.fetchImpl, this.fresh ? t0 : undefined, fetchJsonOnce);
          const l = polyUsListingFrom(held.market, top, g, t);
          const ms = this.now();
          if (l) this.emit("polymarket_us", g.key, l, ms, top.venueMs, ms - t0);
        } catch (err) {
          this.lastError = `${g.key}: ${told(err)}`;
          if (refused(err)) slow = true;
          bad += 1;
        }
      }
    };
    const n = queue.length;
    await Promise.all(Array.from({ length: Math.min(POLY_US_SIDE_BY_SIDE, n) }, worker));
    return slow ? "slow" : n > 0 && bad === n ? "failed" : "ok";
  }
}

// ---------------------------------------------------------------------------
// the score
// ---------------------------------------------------------------------------

export const SCOREBOARD_HOST = "https://site.api.espn.com";
const SCOREBOARD_PATH: Record<string, string> = { nfl: "football/nfl", nba: "basketball/nba", nhl: "hockey/nhl" };
export const SCORES_PLAY_MS = 5_000;

/** One game as the scoreboard has it. */
export interface ScoreRow {
  startMs: number;
  /** the two clubs as the scoreboard names them */
  names: Record<Side, string>;
  score: PlayScore;
  /** played to the end */
  final: boolean;
}

const str = (x: unknown): string => (typeof x === "string" ? x : "");
const num = (x: unknown): number => {
  const n = Number(x);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

/** The games of one scoreboard answer. Anything that is not a game of two clubs with a start is passed over. Exported for tests. */
export function scoreRowsOf(body: unknown, ms: number): ScoreRow[] {
  const events = (body as { events?: unknown } | null)?.events;
  const out: ScoreRow[] = [];
  for (const e of Array.isArray(events) ? events : []) {
    const ev = (e ?? {}) as { date?: unknown; competitions?: unknown; status?: unknown };
    const comp = ((Array.isArray(ev.competitions) ? ev.competitions[0] : null) ?? {}) as {
      competitors?: unknown;
      status?: unknown;
      situation?: { lastPlay?: { text?: unknown }; down?: unknown; distance?: unknown; yardLine?: unknown; possession?: unknown };
    };
    const clubs = (Array.isArray(comp.competitors) ? comp.competitors : []) as Array<{ id?: unknown; homeAway?: unknown; score?: unknown; team?: { id?: unknown; displayName?: unknown } }>;
    const away = clubs.find((c) => c?.homeAway === "away");
    const home = clubs.find((c) => c?.homeAway === "home");
    const startMs = Date.parse(str(ev.date));
    if (clubs.length !== 2 || !away || !home || !Number.isFinite(startMs) || !str(away.team?.displayName) || !str(home.team?.displayName)) continue;
    const status = ((comp.status ?? ev.status ?? {}) as { period?: unknown; displayClock?: unknown; type?: { name?: unknown; state?: unknown } }) ?? {};
    const sit = comp.situation;
    const has = sit && str(sit.possession) ? (str(sit.possession) === str(away.team?.id) || str(sit.possession) === str(away.id) ? "a" : "h") : "";
    const situation = sit && num(sit.down) > 0 ? `${has} ${num(sit.down)}&${num(sit.distance)} @${num(sit.yardLine)}`.trim() : "";
    const name = str(status.type?.name).replace(/^STATUS_/, "");
    out.push({
      startMs,
      names: { away: str(away.team?.displayName), home: str(home.team?.displayName) },
      score: { ms, away: num(away.score), home: num(home.score), period: num(status.period), clock: str(status.displayClock).slice(0, 12), status: name.slice(0, 24), note: str(sit?.lastPlay?.text).slice(0, 80), situation },
      final: str(status.type?.state) === "post" || /^FINAL/.test(name),
    });
  }
  return out;
}

/** The scoreboard's row for a game: both clubs named, and a start within a day of the game's. Null with none or more than one. */
export function scoreRowFor(g: Game, rows: ScoreRow[], template: LeagueTemplate): ScoreRow | null {
  const startMs = Date.parse(g.startsAt);
  const hits = rows.filter((r) => clubNamed(template, g.awayName, r.names.away) && clubNamed(template, g.homeName, r.names.home) && Math.abs(r.startMs - startMs) < 86_400_000);
  return hits.length === 1 ? hits[0] : null;
}

export class ScoreFeed extends Polled {
  readonly what = "scores" as const;
  protected readonly feed: string;
  private readonly host: string;
  private matched = 0;
  /** told once for each game the scoreboard has as over */
  private readonly onFinal: (key: string, ms: number) => void;
  private readonly finals = new Set<string>();

  constructor(opts: PolledOptions & { host?: string; onFinal?: (key: string, ms: number) => void } = {}) {
    super(opts, SCORES_PLAY_MS);
    this.host = (opts.host ?? SCOREBOARD_HOST).replace(/\/+$/, "");
    this.onFinal = opts.onFinal ?? (() => {});
    this.feed = `ESPN's public scoreboard, one read a league every ${this.baseMs / 1000}s; it runs behind the game`;
  }

  protected lists(g: Game): boolean {
    return Boolean(SCOREBOARD_PATH[g.league] && templateOf(g.league));
  }

  protected onWatch(): void {
    const keys = new Set(this.games.map((g) => g.key));
    for (const key of [...this.finals]) if (!keys.has(key)) this.finals.delete(key);
  }

  protected async pass(): Promise<PassResult> {
    // a league's day: the ET date in the game's key, as the scoreboard files its games
    const asks = new Map<string, Game[]>();
    for (const g of this.games) {
      const id = `${g.league}|${g.key.split(":")[3] ?? etDate(Date.parse(g.startsAt))}`;
      asks.set(id, [...(asks.get(id) ?? []), g]);
    }
    let bad = 0;
    let matched = 0;
    await Promise.all(
      [...asks].map(async ([id, games]) => {
        const [league, day] = id.split("|");
        try {
          const body = await fetchJsonOnce(`${this.host}/apis/site/v2/sports/${SCOREBOARD_PATH[league]}/scoreboard?dates=${day.replace(/-/g, "")}&limit=100`, this.fetchImpl);
          const rows = scoreRowsOf(body, this.now());
          const t = templateOf(league) as LeagueTemplate;
          for (const g of games) {
            const row = scoreRowFor(g, rows, t);
            if (!row) continue;
            matched += 1;
            this.sink?.score(g.key, row.score);
            if (row.final && !this.finals.has(g.key)) {
              this.finals.add(g.key);
              this.onFinal(g.key, row.score.ms);
            }
          }
        } catch (err) {
          this.lastError = `${league} ${day}: ${told(err)}`;
          bad += 1;
        }
      }),
    );
    this.matched = matched;
    return bad === asks.size ? "failed" : "ok";
  }

  health(): Record<string, unknown> {
    return { ...super.health(), gamesFound: this.matched };
  }
}
