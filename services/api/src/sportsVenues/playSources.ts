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
 *   Polymarket US  With a key, its market stream: each watched game's whole book whenever it
 *                  changes, with the venue's own time on it (polyUsStream.ts; built from the
 *                  venue's documents and SDK and tested against a stand-in, not yet seen
 *                  against the venue). A game the stream is not holding is read the old way,
 *                  and one it holds is checked against the public copy every 30 seconds: the
 *                  venue numbers nothing it sends, so a change that never arrived would leave
 *                  a stale book looking exactly like a price left behind. The same
 *                  connection is asked for each watched market's trades (polyUsStream.ts says
 *                  what the venue gives of a trade and what is not taken from it). A market
 *                  there is one instrument, its long side, so a trade is written on the side
 *                  of the club that is long, at that club's price: bought when the order that
 *                  took the price bought the long side. No trades without the stream.
 *                  Without a key, GET /v1/markets/{slug}/book: the book with the venue's own
 *                  time on it, but a copy up to 30 seconds old (cache-control: max-age=30). A
 *                  query that is new each time is answered with the book as it stands; that is
 *                  switched on only by SPORTS_PLAY_POLY_FRESH_SEC, because it asks the venue
 *                  for more than its copy was meant to cost it. Read every 30 seconds, the
 *                  replay leaves this venue out of anything timed in seconds.
 *   Crypto.com     its public book every three seconds: the poll the standing engine already
 *                  runs (bookWatch.ts). The collector hands those readings on; no source here.
 *   The score      ESPN's public scoreboard, one read a league (cache-control: max-age of a few
 *                  seconds). It runs behind the game by seconds to tens of seconds, so the time
 *                  on a score is when it could be read, never when it happened.
 *
 * Every poll slows itself when a venue refuses it (HTTP 429) or stops answering, doubling its
 * wait up to a minute, and comes back when the venue does. No poll overlaps itself.
 *
 * THE TIME AHEAD (playRecorder.ts): Kalshi and Polymarket US are also given the games still
 * hours from their start, to read cheaply and never at the cost of a game being played:
 *
 *   Kalshi         On its stream they are more markets of the two subscriptions already open,
 *                  asked for after those of the games being played: no connection more.
 *                  Without the stream, or while it is down, their books are one read of their
 *                  own every 30 seconds, made beside the read of the games being played and
 *                  never waited on by it; a refusal of it slows that read alone, up to ten
 *                  minutes. No trades of them while the stream is down, as in play.
 *   Polymarket US  On its stream they are more markets of the same connection. Its public
 *                  address is asked for one game ahead at a time, no more than once in five
 *                  seconds whatever else is being read: a game the stream holds every five
 *                  minutes, to check the stream by; one it does not hold, every minute at the
 *                  most. A refusal slows these reads alone. A stream found behind by such a
 *                  check is dropped only when it holds no game being played; with one held,
 *                  the later copy is written and the stream is left to the checks of the
 *                  games being played. A game's market is not looked up here when the host
 *                  looks markets up (the lookup is a megabyte).
 *
 * Read-only: public market data, and Kalshi's public channels and Polymarket US's market
 * stream under a key. Nothing here can place an order.
 */

import { fetchJsonOnce, kalshiBase } from "../eventCollar/kalshiPublic";
import { KalshiStream, OrderBook, type BookLevel, type StreamEvent, type StreamKey, type StreamOptions } from "../btcCurve/macro/stream";
import { LEAGUE_TEMPLATES, type LeagueTemplate } from "../eventCollar/crossVenue/resolutionWhitelist";
import { clubNamed } from "../eventCollar/crossVenue/venueBooks";
import { VenueApiError } from "../eventCollar/crossVenue/venuePositions";
import { matchProphetXEvents, readProphetXBooks, type ProphetXMatch } from "./prophetx";
import type { PlayScore } from "./playRecord";
import { moneyCents } from "../btcCurve/polyUsLadders";
import type { PolyUsRawBook, PolyUsSigner } from "../eventCollar/crossVenue/polymarketUs";
import { PolyUsPlayStream, type PolyUsStreamOptions, type PolyUsStreamTrade } from "./polyUsStream";
import { etDate, fetchPolyUsBook, findPolyUsMarket, polyUsListingFrom, polyUsTopOf, readNovigListings, type PolyUsMarket } from "./readers";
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
  /** the venue read, "scores", or "reference" for the sportsbooks' prices (opticOdds.ts), which go to the record by their own sink and not by this one */
  readonly what: Venue | "scores" | "reference";
  /**
   * The games to read from now on: those being played. `ahead`: the games in their time ahead
   * (playRecorder.ts), never one of `games`, which only Kalshi's and Polymarket US's readers
   * take; every other source leaves them alone.
   */
  watch(games: Game[], ahead?: Game[]): void;
  start(sink: PlaySink): void;
  stop(): void;
  health(): Record<string, unknown>;
  /** true while the venue's books are heard as they change and not asked for */
  readonly streaming?: boolean;
  /**
   * Write every book again as it stands now. A stream says nothing until a book changes, so
   * after a hole a quiet book would stay unknown; a polled source reads again by itself.
   * `keys`: the books of these games alone.
   */
  resend?(keys?: ReadonlySet<string>): void;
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
  /** the games in their time ahead, for a source that reads them; never one of `games` */
  protected ahead: Game[] = [];
  /** does this source read a game in its time ahead: Kalshi's and Polymarket US's alone */
  protected readonly readsAhead: boolean = false;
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

  watch(games: Game[], ahead: Game[] = []): void {
    this.games = games.filter((g) => this.lists(g));
    const playing = new Set(this.games.map((g) => g.key));
    this.ahead = this.readsAhead ? ahead.filter((g) => this.lists(g) && !playing.has(g.key)) : [];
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
      r = this.games.length || this.ahead.length ? await this.pass() : "idle";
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
      ...(this.ahead.length ? { gamesAhead: this.ahead.length } : {}),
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
/** without the stream: how often the books of the games in their time ahead are read, and the most a refusal slows that to */
export const KALSHI_AHEAD_MS = 30_000;
export const KALSHI_AHEAD_MAX_MS = 10 * 60_000;

export interface KalshiPlayOptions extends PolledOptions {
  /** the stream's key; with none the books are polled */
  key?: StreamKey | null;
  /** without the stream: how often the books of the games in their time ahead are read (KALSHI_AHEAD_MS) */
  aheadEveryMs?: number;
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
  protected readonly readsAhead = true;
  private byTicker = new Map<string, { key: string; side: Side }>();
  /** the markets of the games in their time ahead: on the stream with the rest, polled apart from them */
  private aheadTickers = new Set<string>();
  private readonly aheadEveryMs: number;
  private aheadWaitMs: number;
  private aheadAskedMs = -Infinity;
  private aheadBusy = false;
  private aheadPolled = 0;
  private aheadFailed = 0;
  private aheadError = "";
  /** each book as the last poll read it, for its offers below the best while the stream is not the book */
  private readonly polledBooks = new Map<string, OrderBook>();
  private readonly stream: KalshiStream | null;
  private beat: NodeJS.Timeout | null = null;
  private polled = 0;
  private streamed = 0;

  constructor(opts: KalshiPlayOptions = {}) {
    super(opts, KALSHI_PLAY_MS);
    this.aheadEveryMs = Math.max(this.baseMs, Math.round(opts.aheadEveryMs ?? KALSHI_AHEAD_MS));
    this.aheadWaitMs = this.aheadEveryMs;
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
    const ahead = new Set<string>();
    // the games being played first: the stream asks for its markets in this order
    for (const g of [...this.games, ...this.ahead]) {
      const [away, home] = (listingOf(g, "kalshi") as VenueListing).id.split("|");
      next.set(away, { key: g.key, side: "away" });
      next.set(home, { key: g.key, side: "home" });
    }
    for (const g of this.ahead) for (const ticker of (listingOf(g, "kalshi") as VenueListing).id.split("|")) ahead.add(ticker);
    this.byTicker = next;
    this.aheadTickers = ahead;
    for (const ticker of [...this.polledBooks.keys()]) if (!next.has(ticker) || ahead.has(ticker)) this.polledBooks.delete(ticker);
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
      for (const g of this.ahead) this.sink?.read("kalshi", g.key, ms, 0, "s");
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
  resend(keys?: ReadonlySet<string>): void {
    if (!this.stream?.connected) return;
    const ms = this.now();
    for (const [ticker, at] of this.byTicker) {
      if (keys && !keys.has(at.key)) continue;
      const top = this.stream.top(ticker);
      if (top) this.sink?.quote("kalshi", at.key, at.side, ms, 0, kalshiQuote(top));
    }
  }

  private onStream(e: StreamEvent): void {
    const ms = this.now();
    if (e.type === "hole") {
      for (const g of this.games) this.sink?.hole("kalshi", g.key, ms, e.why);
      for (const g of this.ahead) this.sink?.hole("kalshi", g.key, ms, e.why);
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

  /**
   * One read of these markets' books, each written as it stands. False when Kalshi refused it
   * (HTTP 429). `ahead`: the markets of games in their time ahead, whose books are not kept
   * (nothing asks for their depth).
   */
  private async readBooks(part: string[], ahead: boolean): Promise<boolean> {
    const t0 = this.now();
    const res = await this.fetchImpl(`${kalshiBase()}/markets/orderbooks?${part.map((t) => `tickers=${encodeURIComponent(t)}`).join("&")}`, { headers: { accept: "application/json", "user-agent": "atticus-event-demo" }, signal: AbortSignal.timeout(8_000) });
    if (res.status === 429) return false;
    if (!res.ok) throw new Error(`HTTP ${res.status} for Kalshi's books`);
    const body = (await res.json()) as { orderbooks?: Array<{ ticker?: string; orderbook_fp?: { yes_dollars?: Array<[unknown, unknown]> | null; no_dollars?: Array<[unknown, unknown]> | null } }> };
    const ms = this.now();
    const seen = new Set<string>();
    for (const row of body.orderbooks ?? []) {
      const at = this.byTicker.get(row.ticker ?? "");
      // a market that changed hands while the read was on its way is the other read's to write
      if (!at || this.aheadTickers.has(row.ticker as string) !== ahead) continue;
      const book = new OrderBook();
      book.snapshot(row.orderbook_fp?.yes_dollars ?? undefined, row.orderbook_fp?.no_dollars ?? undefined);
      if (ahead) this.aheadPolled += 1;
      else {
        this.polledBooks.set(row.ticker as string, book);
        this.polled += 1;
      }
      this.sink?.quote("kalshi", at.key, at.side, ms, 0, kalshiQuote(book.top()));
      // one read of a game is both of its markets: counted once, on the away market
      if (at.side === "away" && !seen.has(at.key)) {
        seen.add(at.key);
        this.sink?.read("kalshi", at.key, ms, ms - t0, "p");
      }
    }
    return true;
  }

  /**
   * The books of the games in their time ahead, while the stream is not the book: one read of
   * their own every `aheadEveryMs`. Started by the pass and never waited on by it, and what it
   * is refused or fails slows this read alone: the games being played are read as before.
   */
  private async readAhead(): Promise<void> {
    const tickers = [...this.aheadTickers];
    const t0 = this.now();
    if (this.aheadBusy || !tickers.length || t0 - this.aheadAskedMs < this.aheadWaitMs) return;
    this.aheadBusy = true;
    this.aheadAskedMs = t0;
    try {
      for (let i = 0; i < tickers.length; i += KALSHI_BATCH) {
        if (!(await this.readBooks(tickers.slice(i, i + KALSHI_BATCH), true))) throw new Error("HTTP 429 for Kalshi's books of the games ahead");
      }
      this.aheadWaitMs = this.aheadEveryMs;
      this.aheadError = "";
    } catch (err) {
      this.aheadFailed += 1;
      this.aheadError = told(err);
      this.aheadWaitMs = Math.min(Math.max(KALSHI_AHEAD_MAX_MS, this.aheadEveryMs), this.aheadWaitMs * 2);
    } finally {
      this.aheadBusy = false;
    }
  }

  protected async pass(): Promise<PassResult> {
    // the stream is the book while it is up
    if (this.stream?.connected) return "idle";
    const tickers = [...this.byTicker.keys()].filter((t) => !this.aheadTickers.has(t));
    for (let i = 0; i < tickers.length; i += KALSHI_BATCH) {
      if (!(await this.readBooks(tickers.slice(i, i + KALSHI_BATCH), false))) return "slow";
    }
    // after the games being played, and only when their read was answered
    void this.readAhead();
    return tickers.length ? "ok" : "idle";
  }

  health(): Record<string, unknown> {
    const s = this.stream;
    return {
      ...super.health(),
      stream: s ? { connected: s.connected, connectedSince: s.connectedSinceMs ? new Date(s.connectedSinceMs).toISOString() : null, watching: s.watching, ...s.counts, ...(s.lastError ? { lastError: s.lastError } : {}) } : "off: no Kalshi key (KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM)",
      booksPolled: this.polled,
      streamEvents: this.streamed,
      ...(this.ahead.length || this.aheadPolled || this.aheadFailed
        ? { ahead: { everySec: this.aheadWaitMs / 1000, ...(this.aheadWaitMs !== this.aheadEveryMs ? { slowedFromSec: this.aheadEveryMs / 1000 } : {}), booksPolled: this.aheadPolled, failed: this.aheadFailed, ...(this.aheadError ? { lastError: this.aheadError } : {}) } }
        : {}),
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
/**
 * With the stream: how often a game's market is looked for and handed to it. A game the stream
 * is not holding is still read the old way, and no more often than without the stream: the
 * venue's public address refuses a caller above about ten reads in ten seconds.
 */
export const POLY_US_STREAM_PASS_MS = 5_000;
/**
 * The stream's book of a game is checked against the venue's public copy, which is up to 30
 * seconds old. Should that old copy be the later of the two, with other prices, and its change
 * be at least this old, the stream has not sent a change it has had this long to send.
 */
export const POLY_US_BEHIND_MS = 10_000;
/**
 * The time ahead. The public address is asked for one game ahead at a time and no more often
 * than POLY_US_AHEAD_SPACING_MS, whatever else is being read; a game the stream does not hold
 * is read at most every POLY_US_AHEAD_MS, and one it holds is checked against the public copy
 * every POLY_US_AHEAD_CHECK_MS. A refusal slows these reads alone, up to POLY_US_AHEAD_MAX_MS.
 */
export const POLY_US_AHEAD_SPACING_MS = 5_000;
export const POLY_US_AHEAD_MS = 60_000;
export const POLY_US_AHEAD_CHECK_MS = 5 * 60_000;
export const POLY_US_AHEAD_MAX_MS = 10 * 60_000;

export interface PolyUsPlayOptions extends PolledOptions {
  /** read this often and ask for the book as it stands, past the venue's 30-second copy. Off when not given. */
  freshMs?: number;
  /**
   * A game's market when the host has already looked it up (the venue answers the lookup with
   * over a megabyte, and a host that reads the board elsewhere spares this thread it).
   */
  marketOf?: (key: string) => PolyUsMarket | null | undefined;
  /** the venue's key, as its signer: with it the market stream is the book. With none the book is polled. */
  signer?: PolyUsSigner | null;
  /** why there is no signer though a key was set, in words that carry none of it */
  keyProblem?: string | null;
  /** false: the stream is not asked for trades. Asked for unless said otherwise. */
  trades?: boolean;
  /** the time ahead: the least time between two reads of the public address for it, between two reads of one game the stream does not hold, and between two checks of one it holds */
  ahead?: { spacingMs?: number; everyMs?: number; checkMs?: number };
  log?: (line: string) => void;
  /** test seams of the stream */
  stream?: Pick<PolyUsStreamOptions, "url" | "socket" | "backoffMs" | "silenceMs" | "pingMs" | "refusedMs" | "tradesSoonMs" | "tradesRestMs">;
}

/**
 * The club that is a market's long side, the one its book and its trades are priced in: read
 * off a listing made from a book with a price on one side only, so that it is the listing's
 * own rule (readers.polyUsListingFrom) and not a second one. Null when the market's long side
 * is neither club of the game.
 */
function polyUsLong(market: PolyUsMarket, g: Game, t: LeagueTemplate): Side | null {
  const probe = polyUsListingFrom(market, { bidCents: 0, askCents: 1, bidQty: 0, askQty: 1 }, g, t);
  return probe ? (probe.away.askCents === 1 ? "away" : "home") : null;
}

/** A market that is not open has no offer that can be taken: its book is written as empty. */
const polyUsOpen = (book: PolyUsRawBook): boolean => !book.state || book.state === "MARKET_STATE_OPEN";

export class PolyUsPlay extends Polled {
  readonly what = "polymarket_us" as const;
  protected readonly readsAhead = true;
  private readonly aheadSpacingMs: number;
  private readonly aheadEveryMs: number;
  private readonly aheadCheckMs: number;
  /** the wait between two reads of the public address for the time ahead: the spacing, longer after a refusal */
  private aheadWaitMs: number;
  private aheadAskedMs = -Infinity;
  private aheadBusy = false;
  private aheadPolled = 0;
  private aheadChecked = 0;
  private aheadFailed = 0;
  private aheadBehind = 0;
  private aheadError = "";
  private readonly fresh: boolean;
  private readonly markets = new Map<string, { market: PolyUsMarket | null; atMs: number }>();
  private readonly marketOf: ((key: string) => PolyUsMarket | null | undefined) | undefined;
  private readonly stream: PolyUsPlayStream | null;
  private readonly keyProblem: string | null;
  /** the game each market on the stream is, by the market's slug */
  private bySlug = new Map<string, Game>();
  /** when each game's book was last asked for the old way */
  private readonly askedAt = new Map<string, number>();
  /** the least time between two such reads of one game */
  private readonly askEveryMs: number;
  private beat: NodeJS.Timeout | null = null;
  private polled = 0;
  private streamed = 0;
  private notOpen = 0;
  private checked = 0;
  private unstamped = 0;
  private behind = 0;
  private tradesWritten = 0;

  constructor(opts: PolyUsPlayOptions = {}) {
    const asked = opts.freshMs ?? opts.everyMs;
    super({ ...opts, everyMs: opts.signer ? Math.min(POLY_US_STREAM_PASS_MS, asked ?? POLY_US_STREAM_PASS_MS) : asked }, POLY_US_PLAY_MS);
    this.fresh = opts.freshMs !== undefined;
    this.askEveryMs = opts.signer ? Math.max(this.baseMs, Math.round(asked ?? POLY_US_PLAY_MS)) : 0;
    this.marketOf = opts.marketOf;
    this.aheadSpacingMs = Math.max(PLAY_POLL_MIN_MS, Math.round(opts.ahead?.spacingMs ?? POLY_US_AHEAD_SPACING_MS));
    this.aheadEveryMs = Math.max(this.aheadSpacingMs, Math.round(opts.ahead?.everyMs ?? POLY_US_AHEAD_MS));
    this.aheadCheckMs = Math.max(this.aheadEveryMs, Math.round(opts.ahead?.checkMs ?? POLY_US_AHEAD_CHECK_MS));
    this.aheadWaitMs = this.aheadSpacingMs;
    this.keyProblem = opts.keyProblem ?? null;
    const log = opts.log ?? ((line: string) => console.log(line));
    this.stream = opts.signer
      ? new PolyUsPlayStream({
          ...(opts.stream ?? {}),
          signer: opts.signer,
          now: this.now,
          log,
          onBook: (slug, book, atMs) => this.onBook(slug, book, atMs),
          onHole: (why, atMs) => this.onHole(why, atMs),
          ...(opts.trades === false ? {} : { onTrade: (slug: string, trade: PolyUsStreamTrade) => this.onTrade(slug, trade) }),
        })
      : null;
  }

  protected get feed(): string {
    const every = (this.stream ? this.askEveryMs : this.baseMs) / 1000;
    const polled = this.fresh ? `its public book as it stands, every ${every}s (SPORTS_PLAY_POLY_FRESH_SEC)` : `its public book, a copy up to 30s old, every ${every}s`;
    if (this.stream) return `Polymarket US's stream, checked against its public copy every 30s; ${polled} for a game the stream is not holding`;
    return `Polymarket US's ${polled}${this.fresh ? "" : ": too seldom to time anything in play"}`;
  }

  protected lists(g: Game): boolean {
    return Boolean(listingOf(g, "polymarket_us"));
  }

  protected onWatch(): void {
    const keys = new Set([...this.games, ...this.ahead].map((g) => g.key));
    for (const key of [...this.markets.keys()]) if (!keys.has(key)) this.markets.delete(key);
    for (const key of [...this.askedAt.keys()]) if (!keys.has(key)) this.askedAt.delete(key);
    // a market the host has looked up already is the stream's to hold from now, not from the next pass
    for (const g of [...this.games, ...this.ahead]) {
      const given = this.marketOf?.(g.key);
      if (given) this.markets.set(g.key, { market: given, atMs: this.now() });
    }
    this.follow();
  }

  /** The stream is told which markets to hold: each watched game's whose market is known, those of the games being played first. */
  private follow(): void {
    const next = new Map<string, Game>();
    for (const g of [...this.games, ...this.ahead]) {
      const slug = this.markets.get(g.key)?.market?.slug;
      if (slug) next.set(slug, g);
    }
    this.bySlug = next;
    if (this.sink) this.stream?.watch(next.keys());
  }

  start(sink: PlaySink): void {
    super.start(sink);
    if (!this.stream) return;
    this.follow();
    // a stream that is up says nothing while a book is quiet: a line a second says it was being heard
    this.beat = setInterval(() => {
      if (!this.stream?.live) return;
      const ms = this.now();
      for (const [slug, g] of this.bySlug) if (this.stream.book(slug)) this.sink?.read("polymarket_us", g.key, ms, 0, "s");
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
    return Boolean(this.stream?.live);
  }

  /** Each book the stream holds, written as it stands now. The venue's own time is not known for it: the book last changed some time before. */
  resend(keys?: ReadonlySet<string>): void {
    if (!this.stream?.live) return;
    const ms = this.now();
    for (const [slug, g] of this.bySlug) {
      if (keys && !keys.has(g.key)) continue;
      const held = this.stream.book(slug);
      if (held) this.write(g, held.book, ms, false);
    }
  }

  /**
   * The offers of a club from the best up, as the stream's book holds them: the offers when the
   * club is the market's long side, a dollar less each bid when it is the short side. Null when
   * the stream is not holding the game's book, or the market is not open.
   */
  asks(key: string, side: Side, most = 10): BookLevel[] | null {
    const g = this.games.find((x) => x.key === key);
    const market = this.markets.get(key)?.market;
    const t = g ? templateOf(g.league) : null;
    const held = market ? this.stream?.book(market.slug) : null;
    if (!g || !market || !t || !held || !polyUsOpen(held.book)) return null;
    const long = polyUsLong(market, g, t);
    if (!long) return null;
    const level = (l: { px?: { value?: string } | null; qty?: string | number | null }): { px: number; qty: number } => ({ px: moneyCents(l.px as never), qty: Number(l.qty) });
    const rows =
      side === long
        ? (held.book.offers ?? []).map(level).map((l) => ({ askCents: l.px, qty: l.qty }))
        : (held.book.bids ?? []).map(level).filter((l) => l.px > 0).map((l) => ({ askCents: Math.round((100 - l.px) * 100) / 100, qty: l.qty }));
    return rows
      .filter((r) => r.askCents > 0 && r.askCents < 100 && r.qty > 0)
      .sort((a, b) => a.askCents - b.askCents)
      .slice(0, Math.max(0, most));
  }

  /** One book of a game, written for both clubs. */
  private write(g: Game, book: PolyUsRawBook, ms: number, stamped: boolean): void {
    const market = this.markets.get(g.key)?.market;
    const t = templateOf(g.league);
    if (!market || !t) return;
    const open = polyUsOpen(book);
    const top = open ? polyUsTopOf({ marketData: book }) : { bidCents: 0, askCents: 0, bidQty: 0, askQty: 0, venueMs: 0 };
    const l = polyUsListingFrom(market, top, g, t);
    if (!l) return;
    for (const side of SIDES) this.sink?.quote("polymarket_us", g.key, side, ms, stamped ? top.venueMs : 0, l[side]);
  }

  /**
   * The stream's book of a game against the public copy just read. True when the stream is
   * behind: the copy is later by the venue's own stamps, old enough that the stream has had
   * time to send it, and at other prices. The stream is then dropped and opened again.
   */
  private streamBehind(slug: string, held: PolyUsRawBook, copy: { bidCents: number; askCents: number; venueMs: number }, ms: number, ahead = false): boolean {
    if (ahead) this.aheadChecked += 1;
    else this.checked += 1;
    const mine = polyUsTopOf({ marketData: held });
    if (!copy.venueMs || !mine.venueMs) {
      // one of the two carries no time of its own: nothing can be said
      if (!ahead) this.unstamped += 1;
      return false;
    }
    if (copy.venueMs <= mine.venueMs || ms - copy.venueMs < POLY_US_BEHIND_MS) return false;
    if (copy.bidCents === mine.bidCents && copy.askCents === mine.askCents) return false;
    if (ahead) {
      this.aheadBehind += 1;
      // Dropping the stream is a hole in every game it holds. For a game still hours from its
      // start that is not worth a hole in one being played: the later copy is written, and the
      // stream is left to the checks of the games being played.
      if (this.games.some((g) => this.stream?.holding(this.markets.get(g.key)?.market?.slug ?? ""))) return true;
    } else this.behind += 1;
    this.stream?.distrust(`its book of ${slug} was ${Math.max(1, Math.round((copy.venueMs - mine.venueMs) / 1000))}s behind the venue's public copy`);
    return true;
  }

  /**
   * The time ahead: one game's book from the public address, the game longest unread of those
   * whose turn has come. Started by the pass and never waited on by it. A game the stream holds
   * is read only to check the stream by; one whose market is not known is looked up here only
   * when no host does that (the lookup is a megabyte), and no more often than a missing market
   * is looked for in play. What the venue refuses or does not answer slows these reads alone.
   */
  private async readAhead(): Promise<void> {
    const t0 = this.now();
    if (this.aheadBusy || !this.ahead.length || t0 - this.aheadAskedMs < this.aheadWaitMs) return;
    let pick: Game | null = null;
    let pickAt = Infinity;
    for (const g of this.ahead) {
      const held = this.markets.get(g.key);
      if (!held?.market && this.marketOf) continue;
      const slug = held?.market?.slug;
      const every = !held ? 0 : !slug ? POLY_US_RETRY_MS : this.stream?.holding(slug) ? this.aheadCheckMs : this.aheadEveryMs;
      const at = held && !slug ? held.atMs : (this.askedAt.get(g.key) ?? -Infinity);
      if (t0 - at >= every && at < pickAt) {
        pick = g;
        pickAt = at;
      }
    }
    const t = pick ? templateOf(pick.league) : null;
    if (!pick || !t) return;
    const g = pick;
    this.aheadBusy = true;
    this.aheadAskedMs = t0;
    try {
      let held = this.markets.get(g.key);
      if (!held?.market) {
        held = { market: (await findPolyUsMarket(g, this.fetchImpl))?.market ?? null, atMs: this.now() };
        this.markets.set(g.key, held);
        if (held.market) this.follow();
        // the lookup was this turn's read; the book is the next
        return;
      }
      this.askedAt.set(g.key, t0);
      const top = await fetchPolyUsBook(held.market.slug, this.fetchImpl, undefined, fetchJsonOnce);
      const l = polyUsListingFrom(held.market, top, g, t);
      const ms = this.now();
      // let go, or its own reading begun, while the read was on its way: no longer this read's to write
      if (!this.ahead.includes(g)) return;
      const still = Boolean(this.stream?.holding(held.market.slug));
      const streamed = still ? this.stream?.book(held.market.slug) : null;
      if (l && (!still || (streamed && this.streamBehind(held.market.slug, streamed.book, top, ms, true)))) {
        this.aheadPolled += 1;
        this.emit("polymarket_us", g.key, l, ms, top.venueMs, ms - t0);
      }
      this.aheadWaitMs = this.aheadSpacingMs;
      this.aheadError = "";
    } catch (err) {
      this.aheadFailed += 1;
      this.aheadError = `${g.key}: ${told(err)}`;
      if (refused(err)) this.aheadWaitMs = Math.min(Math.max(POLY_US_AHEAD_MAX_MS, this.aheadSpacingMs), this.aheadWaitMs * 2);
    } finally {
      this.aheadBusy = false;
    }
  }

  private onBook(slug: string, book: PolyUsRawBook, atMs: number): void {
    const g = this.bySlug.get(slug);
    if (!g) return;
    this.streamed += 1;
    if (!polyUsOpen(book)) this.notOpen += 1;
    this.write(g, book, atMs, true);
  }

  private onHole(why: string, atMs: number): void {
    for (const g of this.bySlug.values()) this.sink?.hole("polymarket_us", g.key, atMs, why);
  }

  /**
   * A trade of a watched market: written on the side of the club that is the market's long
   * side, at the price the venue gives (always the long side's), bought when the order that
   * took the price bought the long side. The other club's side of it is this line seen from
   * there, and is not written.
   */
  private onTrade(slug: string, trade: PolyUsStreamTrade): void {
    const g = this.bySlug.get(slug);
    const market = g ? this.markets.get(g.key)?.market : null;
    const t = g ? templateOf(g.league) : null;
    const long = g && market && t ? polyUsLong(market, g, t) : null;
    if (!g || !long) return;
    this.tradesWritten += 1;
    this.sink?.trade("polymarket_us", g.key, long, trade.venueMs, trade.priceCents, trade.qty, trade.takerBoughtLong);
  }

  protected async pass(): Promise<PassResult> {
    const queue = [...this.games];
    let bad = 0;
    let read = 0;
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
          }
          const known = this.markets.get(g.key)?.market?.slug;
          this.markets.set(g.key, held);
          if (!held.market) continue;
          // a market just found, or found under another name: the stream is asked for it now, not after the others
          if (known !== held.market.slug) this.follow();
          // the stream is the book of a game it holds: the public copy is then read only to check it, every 30 seconds
          const onStream = Boolean(this.stream?.holding(held.market.slug));
          const t0 = this.now();
          if (this.stream && t0 - (this.askedAt.get(g.key) ?? -Infinity) < (onStream ? Math.max(this.askEveryMs, POLY_US_PLAY_MS) : this.askEveryMs)) continue;
          this.askedAt.set(g.key, t0);
          const top = await fetchPolyUsBook(held.market.slug, this.fetchImpl, this.fresh && !onStream ? t0 : undefined, fetchJsonOnce);
          const l = polyUsListingFrom(held.market, top, g, t);
          const ms = this.now();
          read += 1;
          // the stream may have sent this game's book while the read was on its way: the stream's is the later, unless
          // the copy shows it to be behind. (Held and not heard from lately: about to be dropped, and nothing is written
          // ahead of the hole that says so)
          const still = Boolean(this.stream?.holding(held.market.slug));
          const streamed = still ? this.stream?.book(held.market.slug) : null;
          if (l && (!still || (streamed && this.streamBehind(held.market.slug, streamed.book, top, ms)))) {
            this.polled += 1;
            this.emit("polymarket_us", g.key, l, ms, top.venueMs, ms - t0);
          }
        } catch (err) {
          this.lastError = `${g.key}: ${told(err)}`;
          if (refused(err)) slow = true;
          bad += 1;
        }
      }
    };
    const n = queue.length;
    await Promise.all(Array.from({ length: Math.min(POLY_US_SIDE_BY_SIDE, n) }, worker));
    if (slow) return "slow";
    if (n > 0 && bad === n) return "failed";
    // after the games being played, and not in a pass the venue refused
    void this.readAhead();
    if (n === 0) return "idle";
    // with the stream most passes ask the venue nothing
    return read === 0 && bad === 0 && this.stream ? "idle" : "ok";
  }

  health(): Record<string, unknown> {
    return {
      ...super.health(),
      stream: this.stream ? this.stream.status() : `off: ${this.keyProblem ?? "no Polymarket US key (POLYMARKET_US_KEY_ID and POLYMARKET_US_SECRET_KEY)"}`,
      ...(this.stream
        ? { booksPolled: this.polled, streamBooks: this.streamed, streamTrades: this.tradesWritten, booksOfMarketsNotOpen: this.notOpen, streamChecks: { againstThePublicCopy: this.checked, noTimeToCompare: this.unstamped, foundBehind: this.behind } }
        : {}),
      ...(this.ahead.length || this.aheadPolled || this.aheadFailed
        ? {
            ahead: {
              oneReadEverySec: this.aheadWaitMs / 1000,
              ...(this.aheadWaitMs !== this.aheadSpacingMs ? { slowedFromSec: this.aheadSpacingMs / 1000 } : {}),
              booksPolled: this.aheadPolled,
              ...(this.stream ? { streamChecks: this.aheadChecked, foundBehind: this.aheadBehind } : {}),
              failed: this.aheadFailed,
              ...(this.aheadError ? { lastError: this.aheadError } : {}),
            },
          }
        : {}),
    };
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
