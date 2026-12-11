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
 * READ-ONLY. The one thing signed here is the handshake of the market stream. This file sends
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

export interface PolyUsStreamOptions {
  signer: PolyUsSigner;
  /** a market's whole book as it was just sent, and when it arrived here */
  onBook: (slug: string, book: PolyUsRawBook, atMs: number) => void;
  /** the books held are no longer known: the connection closed or went silent */
  onHole: (why: string, atMs: number) => void;
  now?: () => number;
  log?: (line: string) => void;
  /** test seams */
  url?: string;
  socket?: PolyUsWsCtor;
  backoffMs?: readonly number[];
  silenceMs?: number;
  pingMs?: number;
  refusedMs?: number;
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

export class PolyUsPlayStream {
  private readonly url: string;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly Socket: PolyUsWsCtor;
  private readonly backoff: readonly number[];
  private readonly silenceMs: number;
  private readonly pingMs: number;
  private readonly refusedMs: number;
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
        this.counts.errors += 1;
        this.lastError = `the venue answered a subscription with an error: ${short(typeof msg.error === "string" ? msg.error : JSON.stringify(msg.error))}`;
        return;
      }
      if (msg.heartbeat !== undefined) {
        this.counts.heartbeats += 1;
        return;
      }
      const got = bookOf(msg);
      if (!got) {
        // not one of the three this reads (an answer to the subscription, or a shape the documents do not show): its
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
      } else this.again(`the connection failed (${words})`);
    });
    ws.on("close", () => {
      if (mine !== this.generation) return;
      this.again("the venue closed the stream");
    });
  }
}
