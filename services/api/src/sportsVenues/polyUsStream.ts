/**
 * POLYMARKET US'S MARKET STREAM, for the play record: one signed connection that is sent each
 * watched market's whole book whenever it changes. Without it the venue's book is a copy up to
 * 30 seconds old (playSources.ts), which is no book to time anything in play by.
 *
 * The wire, as the venue's documents and its own SDK (polymarket-us 0.1.1) give it:
 *   the handshake   wss://api.polymarket.us/v1/ws/markets with three headers: X-PM-Access-Key,
 *                   X-PM-Timestamp (ms) and X-PM-Signature, an Ed25519 signature over
 *                   `timestamp + "GET" + "/v1/ws/markets"` (polymarketUs.ts makes it).
 *   to the venue    {"subscribe":{"requestId","subscriptionType":"SUBSCRIPTION_TYPE_MARKET_DATA",
 *                   "marketSlugs":[...]}}, at most 100 markets in one.
 *   from the venue  {"marketData":{marketSlug, bids, offers, state, transactTime}}: the whole
 *                   book each time, best first; {"heartbeat":{}}; {"error":...} for a
 *                   subscription that failed. One page of the documents shows the same in
 *                   snake_case (market_data, market_slug, transact_time): both are read.
 *
 * TRADES. The same connection gives each market's trades to a second subscription, of
 * "subscriptionType":"SUBSCRIPTION_TYPE_TRADE" (the documents' Markets WebSocket page and the
 * SDK's `subscribeTrades`, read 12 December 2026):
 *   from the venue  {"trade":{marketSlug, price:{value}, quantity:{value}, tradeTime,
 *                   maker:{side,intent}, taker:{side,intent}}}
 * A market is one instrument, its long side, and `price` is always the long side's price
 * (the documents' order pages: "Prices are always YES prices"). The taker's `intent` says
 * which way the order that took the price went: ORDER_INTENT_BUY_LONG and
 * ORDER_INTENT_SELL_SHORT bought the long side (the venue's own table: selling the short side
 * is a bid on the long), ORDER_INTENT_SELL_LONG and ORDER_INTENT_BUY_SHORT sold it. Where a
 * frame carries no intent the taker's `side` is read (ORDER_SIDE_BUY, ORDER_SIDE_SELL); where
 * it says neither, the trade is counted and not handed on: a direction is never made up. The
 * same holds for a trade with no time of the venue's, no price or no size. `quantity` is read
 * as contracts, as the book's `qty` is: the documents' example trade is the size of the book
 * level it took.
 * The documents do not say whether a subscription is first sent trades made before it. A
 * trade stamped more than a few seconds before this connection opened is therefore not
 * handed on: it was heard on the connection before, or was made while nothing was listening,
 * and written again it would be in the record twice.
 * Trades are asked for after every book has been, under request ids of their own, so nothing
 * about them can delay or be mistaken for a book. An error the venue answers them with is
 * counted apart from the books'. And should the venue close the stream twice running within
 * seconds of trades being asked for, with none heard, trades are left unasked for six hours:
 * the books come first.
 * (Another page of the documents, the trader guide's Market Data, says trades are not given
 * out. That guide is of the exchange's direct access, under another address and another kind
 * of key than this one, and is taken here not to speak of this stream. Like the rest of this
 * file that is not verified against the venue: /healthz says which holds the first day the
 * stream runs, where `trades` counts what was asked for, heard and handed on.)
 *
 * NOT VERIFIED AGAINST THE VENUE when this was written: no key was on the machine it was built
 * on. It is tested against a stand-in that speaks the wire above. So it is built to fall back:
 * a market whose book the stream has not sent is read the old way, and what the stream is
 * doing is in /healthz in words.
 *
 * What is promised. A book is taken from here only while the connection is open and has been
 * heard from inside `silenceMs` (a message, the venue's ping, or its answer to ours, sent every
 * `pingMs`). When it closes, errors or goes silent every book held is dropped, a hole is said,
 * and it is opened again after a wait that grows from a second to a minute. A handshake the
 * venue refuses (401 or 403: the key, or this machine's clock) is tried again every five
 * minutes and said in words that never carry the key.
 *
 * What is not promised here. The venue numbers nothing it sends, so a change that never
 * arrived leaves no mark: an open connection could hold a book that has gone stale, and a book
 * left behind is exactly what the live engine sends a signal for. The reader that uses this
 * (playSources.ts) therefore checks each book against the venue's public copy every 30 seconds
 * and calls `distrust` when the copy is the later of the two.
 *
 * READ-ONLY. The one thing signed here is the handshake of the market stream; books and trades
 * are both market data of that stream. This file sends
 * no order and reads no account, and holds no code that could. The venue's key is not a
 * read-only key (it has none): the same key can place an order from somewhere else, so it
 * belongs in the service's environment and nowhere else.
 */

// @ts-ignore the repo carries no type declarations for `ws`; PolyUsWs below is the part of it used here
import WebSocketImpl from "ws";
import { POLY_US_STREAM_PATH, polyUsSignerFromSecret, type PolyUsRawBook, type PolyUsSigner } from "../eventCollar/crossVenue/polymarketUs";

/** The part of a socket used here: the `ws` package's client, or a test's stand-in. */
export interface PolyUsWs {
  readyState: number;
  send(data: string): void;
  ping?(): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  on(event: "open" | "close" | "ping" | "pong", fn: () => void): unknown;
  on(event: "message", fn: (data: unknown) => void): unknown;
  on(event: "error", fn: (err: unknown) => void): unknown;
}
export type PolyUsWsCtor = new (url: string, opts: { headers: Record<string, string>; handshakeTimeout: number }) => PolyUsWs;

export const POLY_US_STREAM_URL = "wss://api.polymarket.us";
/** the venue takes at most this many markets in one subscription */
export const POLY_US_STREAM_BATCH = 100;
export const POLY_US_STREAM_BACKOFF_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
/** open and not heard from for this long: taken as dead and opened again */
export const POLY_US_STREAM_SILENCE_MS = 45_000;
/** our own ping, so that a quiet night is not taken for a dead connection */
export const POLY_US_STREAM_PING_MS = 15_000;
/** a handshake the venue refused is tried again this often */
export const POLY_US_STREAM_REFUSED_MS = 5 * 60_000;
/** a trade stamped longer than this before the connection opened is not handed on (the header) */
export const POLY_US_TRADE_BEFORE_MS = 5_000;
/** the stream closed by the venue within this long of opening, trades asked for and none heard: counted against the trades */
export const POLY_US_TRADES_SOON_MS = 10_000;
/** after two such closes running, trades are not asked for this long */
export const POLY_US_TRADES_REST_MS = 6 * 3_600_000;

/** A trade as the stream hands it on: one of a watched market that said everything below. */
export interface PolyUsStreamTrade {
  /** the price of the market's long side, cents */
  priceCents: number;
  /** contracts */
  qty: number;
  /** the venue's stamp of the trade, ms */
  venueMs: number;
  /** did the order that took the price buy the market's long side (true) or sell it */
  takerBoughtLong: boolean;
}
/** A trade as a frame gave it: 0, or null for the direction, where the frame did not say. */
type FrameTrade = Omit<PolyUsStreamTrade, "takerBoughtLong"> & { takerBoughtLong: boolean | null };

export interface PolyUsStreamOptions {
  signer: PolyUsSigner;
  /** a market's whole book as it was just sent, and when it arrived here */
  onBook: (slug: string, book: PolyUsRawBook, atMs: number) => void;
  /** the books held are no longer known: the connection closed or went silent */
  onHole: (why: string, atMs: number) => void;
  /** a trade of a watched market, whole: with its price, size, time and direction. With none given, trades are not asked for. */
  onTrade?: (slug: string, trade: PolyUsStreamTrade, atMs: number) => void;
  now?: () => number;
  log?: (line: string) => void;
  /** test seams */
  url?: string;
  socket?: PolyUsWsCtor;
  backoffMs?: readonly number[];
  silenceMs?: number;
  pingMs?: number;
  refusedMs?: number;
  tradesSoonMs?: number;
  tradesRestMs?: number;
}

/**
 * The stream's key from the environment: POLYMARKET_US_KEY_ID and POLYMARKET_US_SECRET_KEY as
 * the venue's developer page shows them (its SDK's names, POLYMARKET_KEY_ID and
 * POLYMARKET_SECRET_KEY, are read when those are not set). SPORTS_PLAY_POLY_STREAM set to 0,
 * off, false or no leaves the key alone and polls. `problem` says why there is no signer
 * though some of the key was set, in words that carry none of it.
 */
export function polyUsStreamKeyFromEnv(env: NodeJS.ProcessEnv = process.env): { signer: PolyUsSigner | null; problem: string | null } {
  const id = (env.POLYMARKET_US_KEY_ID ?? env.POLYMARKET_KEY_ID ?? "").trim();
  const secret = (env.POLYMARKET_US_SECRET_KEY ?? env.POLYMARKET_SECRET_KEY ?? "").trim();
  if (!id && !secret) return { signer: null, problem: null };
  if (/^(0|off|false|no)$/i.test((env.SPORTS_PLAY_POLY_STREAM ?? "").trim())) return { signer: null, problem: "switched off (SPORTS_PLAY_POLY_STREAM)" };
  if (!id || !secret) return { signer: null, problem: `${id ? "POLYMARKET_US_SECRET_KEY" : "POLYMARKET_US_KEY_ID"} is not set: the stream needs both` };
  try {
    return { signer: polyUsSignerFromSecret(id, secret), problem: null };
  } catch (err) {
    // the signer's own words name what is wrong with the secret and never repeat any of it
    return { signer: null, problem: `the key could not be read (${String((err as Error).message).slice(0, 80)})` };
  }
}

/** how the request ids of the subscriptions to trades begin: an error the venue answers one with is told from the books' by it */
const TRADES_REQUEST = "play-trades-";

const short = (err: unknown): string => String((err as Error)?.message ?? err).replace(/\s+/g, " ").slice(0, 120);

/** A frame's book in the names the rest of the code reads, whichever of the two spellings it came in. */
function bookOf(msg: Record<string, unknown>): { slug: string; book: PolyUsRawBook } | null {
  const md = (msg.marketData ?? msg.market_data) as Record<string, unknown> | undefined;
  if (!md || typeof md !== "object") return null;
  const slug = md.marketSlug ?? md.market_slug;
  if (typeof slug !== "string" || !slug) return null;
  const time = md.transactTime ?? md.transact_time;
  return {
    slug,
    book: {
      marketSlug: slug,
      bids: Array.isArray(md.bids) ? (md.bids as PolyUsRawBook["bids"]) : [],
      offers: Array.isArray(md.offers) ? (md.offers as PolyUsRawBook["offers"]) : [],
      state: typeof md.state === "string" ? md.state : null,
      transactTime: typeof time === "string" ? time : null,
    },
  };
}

/** A number the venue gives as {"value":"0.50"} or bare; 0 when it is neither. */
function amountOf(x: unknown): number {
  const raw = x && typeof x === "object" ? (x as { value?: unknown }).value : x;
  if (typeof raw !== "string" && typeof raw !== "number") return 0;
  const n = typeof raw === "string" && !raw.trim() ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Did the order that took the price buy the market's long side (the header); null when the frame does not say. */
function takerBoughtLong(taker: unknown): boolean | null {
  const of = taker && typeof taker === "object" ? (taker as { side?: unknown; intent?: unknown }) : {};
  if (of.intent === "ORDER_INTENT_BUY_LONG" || of.intent === "ORDER_INTENT_SELL_SHORT") return true;
  if (of.intent === "ORDER_INTENT_SELL_LONG" || of.intent === "ORDER_INTENT_BUY_SHORT") return false;
  // an intent this does not know is not read past: the side beside it may be the order's or the book's
  if (typeof of.intent === "string" && of.intent && of.intent !== "ORDER_INTENT_UNSPECIFIED") return null;
  if (of.side === "ORDER_SIDE_BUY") return true;
  if (of.side === "ORDER_SIDE_SELL") return false;
  return null;
}

/** A frame's trade, whichever of the two spellings it came in; null when the frame is not a trade of a named market. */
function tradeOf(msg: Record<string, unknown>): { slug: string; trade: FrameTrade } | null {
  const t = msg.trade as Record<string, unknown> | undefined;
  if (!t || typeof t !== "object") return null;
  const slug = t.marketSlug ?? t.market_slug;
  if (typeof slug !== "string" || !slug) return null;
  const time = t.tradeTime ?? t.trade_time;
  const venueMs = typeof time === "string" ? Date.parse(time) : NaN;
  // dollars to cents as the book's prices are (btcCurve/polyUsLadders.moneyCents)
  const priceCents = Math.round(amountOf(t.price) * 10_000) / 100;
  const qty = amountOf(t.quantity);
  // a price of a dollar or more is no price of this market, and a size under a hundredth of a contract is none the record can hold
  return { slug, trade: { priceCents: priceCents < 100 ? priceCents : 0, qty: Math.round(qty * 100) >= 1 ? qty : 0, venueMs: Number.isFinite(venueMs) && venueMs > 0 ? venueMs : 0, takerBoughtLong: takerBoughtLong(t.taker) } };
}

export class PolyUsPlayStream {
  private readonly url: string;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly Socket: PolyUsWsCtor;
  private readonly backoff: readonly number[];
  private readonly silenceMs: number;
  private readonly pingMs: number;
  private readonly refusedMs: number;
  private readonly tradesSoonMs: number;
  private readonly tradesRestMs: number;
  private ws: PolyUsWs | null = null;
  /** bumps on every connect and every close: what a socket that is no longer ours says is not heard */
  private generation = 0;
  private stopped = true;
  private open = false;
  private attempt = 0;
  private retry: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private heardMs = 0;
  private openedMs: number | null = null;
  private wanted = new Set<string>();
  private readonly asked = new Set<string>();
  /** the markets whose trades this connection has been asked for */
  private readonly askedTrades = new Set<string>();
  private tradeRequests = 0;
  /** trades heard on this connection, of any market */
  private tradesThisOpen = 0;
  /** closes by the venue, running, soon after trades were asked for with none heard */
  private tradeStrikes = 0;
  /** trades are not asked for until then */
  private tradesRestUntil = 0;
  private readonly tradeCounts = { heard: 0, handedOn: 0, fromBeforeTheConnection: 0, withoutADirection: 0, withoutATime: 0, withoutAPriceOrSize: 0, notAskedFor: 0, errors: 0 };
  private lastTradeMs = 0;
  private lastTradeError = "";
  private readonly held = new Map<string, { book: PolyUsRawBook; atMs: number }>();
  private requests = 0;
  private readonly counts = { connects: 0, books: 0, heartbeats: 0, errors: 0, holes: 0, distrusted: 0, otherFrames: 0, booksNotAskedFor: 0 };
  /** the names at the top of the last frame that was none of a book, a heartbeat or an error: what the venue sends that this does not read */
  private otherKeys = "";
  private refused: string | null = null;
  lastError = "";

  constructor(private readonly opts: PolyUsStreamOptions) {
    this.url = `${(opts.url ?? POLY_US_STREAM_URL).replace(/\/+$/, "")}${POLY_US_STREAM_PATH}`;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.Socket = opts.socket ?? (WebSocketImpl as unknown as PolyUsWsCtor);
    this.backoff = opts.backoffMs ?? POLY_US_STREAM_BACKOFF_MS;
    this.silenceMs = opts.silenceMs ?? POLY_US_STREAM_SILENCE_MS;
    this.pingMs = opts.pingMs ?? POLY_US_STREAM_PING_MS;
    this.refusedMs = opts.refusedMs ?? POLY_US_STREAM_REFUSED_MS;
    this.tradesSoonMs = opts.tradesSoonMs ?? POLY_US_TRADES_SOON_MS;
    this.tradesRestMs = opts.tradesRestMs ?? POLY_US_TRADES_REST_MS;
  }

  /** Open, and heard from lately: what it holds is the book as it stands. */
  get live(): boolean {
    return this.open && this.now() - this.heardMs <= this.silenceMs;
  }

  /** A market's book as the stream last sent it; null when this connection has not sent one, or is not live. */
  book(slug: string): { book: PolyUsRawBook; atMs: number } | null {
    return this.live ? (this.held.get(slug) ?? null) : null;
  }

  /**
   * Has this connection sent the market's book, whether or not it has been heard from lately.
   * A connection gone silent is dropped inside a second and a hole said; until then its market
   * is not one to read the old way, or the copy would be written ahead of the hole.
   */
  holding(slug: string): boolean {
    return this.open && this.held.has(slug);
  }

  /** The markets to hold a book for. A connection is opened when there is one to watch and closed when there is none. */
  watch(slugs: Iterable<string>): void {
    this.wanted = new Set(slugs);
    // a market no longer watched: what the venue goes on sending of it is not kept
    for (const slug of [...this.held.keys()]) if (!this.wanted.has(slug)) this.held.delete(slug);
    if (!this.wanted.size) {
      if (!this.stopped) this.close("nothing to watch");
      this.stopped = true;
      return;
    }
    if (this.stopped) {
      this.stopped = false;
      this.attempt = 0;
      this.connect();
      return;
    }
    if (this.open) this.subscribe();
  }

  stop(): void {
    this.stopped = true;
    this.wanted = new Set();
    this.close("stopped");
  }

  /**
   * What is held is known to be wrong: the caller has a later book of a market from somewhere
   * else. The venue numbers nothing it sends, so a change that never arrived cannot be seen
   * from here. Every book is dropped and the stream is opened and asked again.
   */
  distrust(why: string): void {
    if (this.stopped || !this.open) return;
    this.counts.distrusted += 1;
    this.again(why);
  }

  status(): Record<string, unknown> {
    return {
      state: this.refused ? "refused" : this.live ? "live" : this.open ? "silent" : this.stopped ? "idle: no game to watch" : "connecting",
      ...(this.openedMs !== null ? { openSince: new Date(this.openedMs).toISOString() } : {}),
      watching: this.wanted.size,
      booksHeld: this.held.size,
      lastHeardAt: this.heardMs ? new Date(this.heardMs).toISOString() : null,
      ...this.counts,
      ...(this.otherKeys ? { lastOtherFrame: this.otherKeys } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      trades: this.tradesStatus(),
    };
  }

  private tradesStatus(): unknown {
    if (!this.opts.onTrade) return "off: not asked for (SPORTS_PLAY_POLY_TRADES)";
    const resting = this.now() < this.tradesRestUntil;
    return {
      state: resting ? `resting until ${new Date(this.tradesRestUntil).toISOString()}: the venue closed the stream twice running just after trades were asked for, and none was heard` : this.open ? "asked for" : "not asked for: the stream is not open",
      marketsAskedFor: this.askedTrades.size,
      ...this.tradeCounts,
      lastTradeAt: this.lastTradeMs ? new Date(this.lastTradeMs).toISOString() : null,
      ...(this.lastTradeError ? { lastError: this.lastTradeError } : {}),
    };
  }

  private subscribe(): void {
    const fresh = [...this.wanted].filter((s) => !this.asked.has(s));
    for (let i = 0; i < fresh.length; i += POLY_US_STREAM_BATCH) {
      const batch = fresh.slice(i, i + POLY_US_STREAM_BATCH);
      this.requests += 1;
      try {
        this.ws?.send(JSON.stringify({ subscribe: { requestId: `play-${this.counts.connects}-${this.requests}`, subscriptionType: "SUBSCRIPTION_TYPE_MARKET_DATA", marketSlugs: batch } }));
      } catch (err) {
        this.again(`a subscription could not be sent (${short(err)})`);
        return;
      }
      for (const s of batch) this.asked.add(s);
    }
    // trades after every book, and not at all while they rest (the header)
    if (!this.opts.onTrade || this.now() < this.tradesRestUntil) return;
    const trades = [...this.wanted].filter((s) => !this.askedTrades.has(s));
    for (let i = 0; i < trades.length; i += POLY_US_STREAM_BATCH) {
      const batch = trades.slice(i, i + POLY_US_STREAM_BATCH);
      this.tradeRequests += 1;
      try {
        this.ws?.send(JSON.stringify({ subscribe: { requestId: `${TRADES_REQUEST}${this.counts.connects}-${this.tradeRequests}`, subscriptionType: "SUBSCRIPTION_TYPE_TRADE", marketSlugs: batch } }));
      } catch (err) {
        this.again(`a subscription could not be sent (${short(err)})`);
        return;
      }
      for (const s of batch) this.askedTrades.add(s);
    }
  }

  /**
   * The venue closed the stream, or it failed: when that is within seconds of its opening,
   * with trades asked for and none heard, it counts against the trades, and twice running
   * they are left unasked for a while. A connection that outlasts those seconds clears the
   * count.
   */
  private closedByVenue(): void {
    if (!this.open || !this.askedTrades.size || this.openedMs === null) return;
    if (this.tradesThisOpen > 0 || this.now() - this.openedMs > this.tradesSoonMs) {
      this.tradeStrikes = 0;
      return;
    }
    this.tradeStrikes += 1;
    if (this.tradeStrikes < 2) return;
    this.tradeStrikes = 0;
    this.tradesRestUntil = this.now() + this.tradesRestMs;
    this.log(`[sports-venues] play record, Polymarket US's stream: closed by the venue twice running just after trades were asked for, with none heard; trades are not asked for again for ${Math.round(this.tradesRestMs / 3_600_000)}h, the books are`);
  }

  private onTradeFrame(got: { slug: string; trade: FrameTrade }): void {
    const c = this.tradeCounts;
    c.heard += 1;
    this.tradesThisOpen += 1;
    const t = got.trade;
    if (!this.wanted.has(got.slug)) c.notAskedFor += 1;
    else if (!t.priceCents || !t.qty) c.withoutAPriceOrSize += 1;
    else if (!t.venueMs) c.withoutATime += 1;
    else if (t.takerBoughtLong === null) c.withoutADirection += 1;
    else if (this.openedMs !== null && t.venueMs < this.openedMs - POLY_US_TRADE_BEFORE_MS) c.fromBeforeTheConnection += 1;
    else {
      c.handedOn += 1;
      this.lastTradeMs = t.venueMs;
      this.opts.onTrade?.(got.slug, { ...t, takerBoughtLong: t.takerBoughtLong }, this.heardMs);
    }
  }

  private close(why: string): void {
    this.generation += 1;
    if (this.retry) clearTimeout(this.retry);
    if (this.watchdog) clearInterval(this.watchdog);
    this.retry = null;
    this.watchdog = null;
    const ws = this.ws;
    this.ws = null;
    const was = this.open;
    this.open = false;
    this.openedMs = null;
    this.asked.clear();
    this.askedTrades.clear();
    this.tradesThisOpen = 0;
    this.held.clear();
    if (ws) {
      try {
        if (ws.terminate) ws.terminate();
        else ws.close(1000, "OK");
      } catch {
        // already gone
      }
    }
    if (was) {
      this.counts.holes += 1;
      this.opts.onHole(why, this.now());
    }
  }

  private again(why: string, waitMs?: number): void {
    const was = this.open;
    this.lastError = why;
    this.close(why);
    if (this.stopped) return;
    const wait = waitMs ?? this.backoff[Math.min(this.attempt, this.backoff.length - 1)];
    this.attempt += 1;
    if (was || this.attempt === 1) this.log(`[sports-venues] play record, Polymarket US's stream: ${why}; again in ${Math.round(wait / 1000)}s`);
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.stopped) this.connect();
    }, wait);
    this.retry.unref?.();
  }

  private heard(): void {
    this.heardMs = this.now();
  }

  private connect(): void {
    this.generation += 1;
    const mine = this.generation;
    this.counts.connects += 1;
    let ws: PolyUsWs;
    try {
      // the one signed request of this file: the market stream's handshake
      ws = new this.Socket(this.url, { headers: this.opts.signer.headers("GET", POLY_US_STREAM_PATH, this.now()), handshakeTimeout: 15_000 });
    } catch (err) {
      this.again(`the connection could not be started (${short(err)})`);
      return;
    }
    this.ws = ws;
    ws.on("open", () => {
      if (mine !== this.generation) return;
      this.open = true;
      this.openedMs = this.now();
      this.attempt = 0;
      this.refused = null;
      this.lastError = "";
      this.heard();
      this.log(`[sports-venues] play record, Polymarket US's stream: open, ${this.wanted.size} market${this.wanted.size === 1 ? "" : "s"} asked for`);
      this.subscribe();
      let pinged = this.now();
      this.watchdog = setInterval(
        () => {
          if (mine !== this.generation) return;
          const now = this.now();
          if (now - this.heardMs > this.silenceMs) return this.again(`nothing heard for ${Math.round((now - this.heardMs) / 1000)}s`);
          if (now - pinged >= this.pingMs) {
            pinged = now;
            try {
              ws.ping?.();
            } catch {
              // a socket that will not take a ping is found by the silence
            }
          }
        },
        Math.max(50, Math.min(1_000, Math.floor(this.pingMs / 3))),
      );
      this.watchdog.unref?.();
    });
    ws.on("message", (data: unknown) => {
      if (mine !== this.generation) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      this.heard();
      if (msg.error !== undefined) {
        const words = short(typeof msg.error === "string" ? msg.error : JSON.stringify(msg.error));
        const id = msg.requestId ?? msg.request_id;
        if (typeof id === "string" && id.startsWith(TRADES_REQUEST)) {
          // the trades' own: the books are as they were
          this.tradeCounts.errors += 1;
          this.lastTradeError = `the venue answered the subscription to trades with an error: ${words}`;
          return;
        }
        this.counts.errors += 1;
        this.lastError = `the venue answered a subscription with an error: ${words}`;
        return;
      }
      if (msg.heartbeat !== undefined) {
        this.counts.heartbeats += 1;
        return;
      }
      const trade = this.opts.onTrade ? tradeOf(msg) : null;
      if (trade) return this.onTradeFrame(trade);
      const got = bookOf(msg);
      if (!got) {
        // not one of those this reads (an answer to the subscription, or a shape the documents do not show): its
        // names are kept, never what it holds
        this.counts.otherFrames += 1;
        this.otherKeys = Object.keys(msg).slice(0, 6).join(", ").slice(0, 120);
        return;
      }
      if (!this.wanted.has(got.slug)) {
        // a market no longer watched, or one named otherwise than it was asked for: the count shows which
        this.counts.booksNotAskedFor += 1;
        return;
      }
      this.counts.books += 1;
      this.held.set(got.slug, { book: got.book, atMs: this.heardMs });
      this.opts.onBook(got.slug, got.book, this.heardMs);
    });
    ws.on("ping", () => {
      if (mine === this.generation) this.heard();
    });
    ws.on("pong", () => {
      if (mine === this.generation) this.heard();
    });
    ws.on("error", (err: unknown) => {
      if (mine !== this.generation) return;
      const words = short(err);
      const no = /\b(401|403)\b/.exec(words);
      if (no) {
        this.refused = `the venue refused the handshake (${no[1]}): the key is not accepted, or this machine's clock is more than 30 seconds off`;
        this.again(this.refused, this.refusedMs);
      } else {
        this.closedByVenue();
        this.again(`the connection failed (${words})`);
      }
    });
    ws.on("close", () => {
      if (mine !== this.generation) return;
      this.closedByVenue();
      this.again("the venue closed the stream");
    });
  }
}
