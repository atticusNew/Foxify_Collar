/**
 * Kalshi's order book by stream, for the index contracts in their final hour.
 *
 * The reading loop looks at Kalshi once a minute. That is enough to say what a contract is
 * worth and far too slow to say how long a price stood: a quote that is wrong for two seconds
 * is never seen. This holds one connection to Kalshi's real-time channel, keeps the book of
 * each watched contract, and writes every change of its best bid and offer, every trade, and
 * the index price every few seconds to a day file (family "stream"). The replay (replay.ts)
 * reads those files back.
 *
 * It needs a Kalshi API key, because Kalshi's stream takes no connection without one, though
 * the two channels used carry only public data. A read-only key is enough and is what should
 * be used: nothing here can place, change or cancel an order, and no command it sends could.
 * With no key set the stream is off and everything else runs as before.
 *
 * As Kalshi documents the stream (docs.kalshi.com, read 9 December 2026):
 *   - the handshake carries the key id, a timestamp and a signature of
 *     timestamp + "GET" + "/trade-api/ws/v2", Ed25519 or RSA-PSS by the kind of key;
 *   - `orderbook_delta` sends one snapshot for each market and then changes; every message of a
 *     subscription carries a running number, and a number missed means the book held here is
 *     wrong. Then the connection is closed and opened again, which brings fresh snapshots;
 *   - Kalshi pings after ten seconds of silence; the socket library answers. Thirty seconds
 *     with nothing heard and the connection is taken for dead and opened again;
 *   - a refused handshake (a bad key, too many connections) is retried slowly, never in a loop.
 *
 * NOT YET RUN AGAINST KALSHI: this was written from the documentation and tested against a
 * stand-in server that speaks the documented messages and checks the signature. The first
 * session with a real key is the test of it.
 */

import { constants, createPrivateKey, createPublicKey, sign as signBytes, type KeyObject } from "node:crypto";
// @ts-ignore the repo carries no type declarations for `ws`; WsLike below is the part of it used here
import WebSocketImpl from "ws";

export const KALSHI_STREAM_URL = "wss://external-api-ws.kalshi.com/trade-api/ws/v2";
const SIGN_PATH = "/trade-api/ws/v2";
/** nothing heard for this long, pings included, and the connection is opened again */
export const STREAM_SILENCE_MS = 30_000;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000] as const;
/** after a refused handshake the next try waits at least this long */
const REFUSED_WAIT_MS = 60_000;
/** tickers in one command */
const TICKERS_PER_COMMAND = 100;

/* ---- the key ---- */

export interface StreamKey {
  keyId: string;
  privateKey: KeyObject;
  kind: "ed25519" | "rsa";
}

/**
 * The key as the environment gives it: KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM (line
 * breaks may be written as \n). Null with neither set. `problem` says, without the key, why a
 * key that was set cannot be used.
 */
export function streamKeyFromEnv(env: NodeJS.ProcessEnv): { key: StreamKey | null; problem: string | null } {
  const keyId = (env.KALSHI_API_KEY_ID ?? "").trim();
  const pem = (env.KALSHI_PRIVATE_KEY_PEM ?? "").trim();
  if (!keyId && !pem) return { key: null, problem: null };
  if (!keyId || !pem) return { key: null, problem: `${keyId ? "KALSHI_PRIVATE_KEY_PEM" : "KALSHI_API_KEY_ID"} is not set: the stream needs both and stays off` };
  try {
    const privateKey = createPrivateKey(pem.replace(/\\n/g, "\n"));
    const type = privateKey.asymmetricKeyType;
    if (type !== "ed25519" && type !== "rsa" && type !== "rsa-pss") return { key: null, problem: `KALSHI_PRIVATE_KEY_PEM is a ${type ?? "key of an unknown kind"}: Kalshi takes Ed25519 or RSA, so the stream stays off` };
    return { key: { keyId, privateKey, kind: type === "ed25519" ? "ed25519" : "rsa" }, problem: null };
  } catch {
    return { key: null, problem: "KALSHI_PRIVATE_KEY_PEM could not be read as a private key: the stream stays off" };
  }
}

/** The three headers of a handshake at `atMs`. */
export function streamHeaders(key: StreamKey, atMs: number): Record<string, string> {
  const text = Buffer.from(`${atMs}GET${SIGN_PATH}`, "utf8");
  const signature = key.kind === "ed25519" ? signBytes(null, text, key.privateKey) : signBytes("sha256", text, { key: key.privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
  return { "KALSHI-ACCESS-KEY": key.keyId, "KALSHI-ACCESS-SIGNATURE": signature.toString("base64"), "KALSHI-ACCESS-TIMESTAMP": String(atMs) };
}

/** The public half of a key, for a test that checks a signature the way Kalshi would. */
export const streamPublicKey = (key: StreamKey): KeyObject => createPublicKey(key.privateKey);

/* ---- one contract's book ---- */

export interface BookTop {
  /** best bid and offer for Yes, cents; 0 and 100 when a side is empty */
  bidCents: number;
  askCents: number;
  bidQty: number;
  askQty: number;
}

/** One price of a book's offers and the size resting there. */
export interface BookLevel {
  askCents: number;
  qty: number;
}

const centsOf = (dollars: unknown): number => Math.round(Number(dollars) * 10_000) / 100;
const qtyOf = (v: unknown): number => Math.round(Number(v) * 100) / 100;

/**
 * Resting bids for Yes and for No by price. Kalshi's book has no offers: an offer of Yes at
 * 60 cents is a bid for No at 40, so the best offer for Yes is a dollar less the best bid for No.
 */
export class OrderBook {
  private readonly yes = new Map<number, number>();
  private readonly no = new Map<number, number>();

  snapshot(yes: Array<[unknown, unknown]> | undefined, no: Array<[unknown, unknown]> | undefined): void {
    this.yes.clear();
    this.no.clear();
    for (const [p, q] of yes ?? []) if (qtyOf(q) > 0) this.yes.set(centsOf(p), qtyOf(q));
    for (const [p, q] of no ?? []) if (qtyOf(q) > 0) this.no.set(centsOf(p), qtyOf(q));
  }

  delta(side: "yes" | "no", priceCents: number, change: number): void {
    const book = side === "yes" ? this.yes : this.no;
    const next = Math.round(((book.get(priceCents) ?? 0) + change) * 100) / 100;
    if (next > 0) book.set(priceCents, next);
    else book.delete(priceCents);
  }

  top(): BookTop {
    const best = (book: Map<number, number>): [number, number] => {
      let price = 0;
      for (const p of book.keys()) if (p > price) price = p;
      return [price, price > 0 ? (book.get(price) as number) : 0];
    };
    const [bid, bidQty] = best(this.yes);
    const [noBid, noQty] = best(this.no);
    return { bidCents: bid, bidQty, askCents: noBid > 0 ? Math.round((100 - noBid) * 100) / 100 : 100, askQty: noQty };
  }

  /** The offers for Yes from the best up, at most `most` prices: each resting bid for No, as the offer it is. */
  asks(most = 10): BookLevel[] {
    return [...this.no.entries()]
      .sort((a, b) => b[0] - a[0])
      .slice(0, Math.max(0, most))
      .map(([noBid, qty]) => ({ askCents: Math.round((100 - noBid) * 100) / 100, qty }));
  }
}

/* ---- the connection ---- */

interface WsLike {
  readyState: number;
  on(event: string, fn: (...args: any[]) => void): void;
  send(data: string): void;
  close(): void;
  terminate(): void;
}
type WsCtor = new (url: string, opts: { headers: Record<string, string>; handshakeTimeout: number }) => WsLike;
const WS_OPEN = 1;

export type StreamEvent =
  /**
   * `venueMs`: Kalshi's own time for the change, 0 when the message carried none (and `atMs` is
   * then this machine's clock). It is the change's `ts_ms`; where that is a whole second or
   * absent (a snapshot), the time the message was sent, which is never before the change.
   */
  | { type: "top"; atMs: number; venueMs: number; ticker: string; top: BookTop }
  | { type: "trade"; atMs: number; ticker: string; yesCents: number; qty: number; taker: "yes" | "no" }
  /** the books held are no longer known to be right: the connection closed, or a message was missed */
  | { type: "hole"; atMs: number; why: string }
  | { type: "open"; atMs: number };

export interface StreamOptions {
  url?: string;
  key: StreamKey;
  onEvent: (e: StreamEvent) => void;
  clock?: () => number;
  log?: (line: string) => void;
  /** test seams */
  socket?: WsCtor;
  backoffMs?: readonly number[];
  silenceMs?: number;
}

type Channel = "orderbook_delta" | "trade";
const CHANNELS: readonly Channel[] = ["orderbook_delta", "trade"];

export class KalshiStream {
  private readonly url: string;
  private readonly clock: () => number;
  private readonly log: (line: string) => void;
  private readonly Socket: WsCtor;
  private readonly backoff: readonly number[];
  private readonly silenceMs: number;
  private ws: WsLike | null = null;
  private stopped = true;
  private attempt = 0;
  private retry: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private heardMs = 0;
  private nextId = 1;
  /** the id of each subscribe command still unanswered, by channel */
  private readonly asked = new Map<number, Channel>();
  private readonly sids = new Map<Channel, number>();
  private readonly seqs = new Map<number, number>();
  private readonly books = new Map<string, OrderBook>();
  private wanted = new Set<string>();
  private sent = new Set<string>();
  /** counts since start, for the health check */
  readonly counts = { connects: 0, holes: 0, refused: 0, snapshots: 0, deltas: 0, trades: 0, errors: 0 };
  lastError = "";
  connectedSinceMs: number | null = null;

  constructor(private readonly opts: StreamOptions) {
    this.url = opts.url ?? KALSHI_STREAM_URL;
    this.clock = opts.clock ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.Socket = opts.socket ?? (WebSocketImpl as unknown as WsCtor);
    this.backoff = opts.backoffMs ?? BACKOFF_MS;
    this.silenceMs = opts.silenceMs ?? STREAM_SILENCE_MS;
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WS_OPEN && this.connectedSinceMs !== null;
  }

  get watching(): number {
    return this.wanted.size;
  }

  /** A contract's book as it stands now; null when none is held for it (not yet sent, or the connection is down). */
  top(ticker: string): BookTop | null {
    return this.books.get(ticker)?.top() ?? null;
  }

  /** A contract's offers from the best up as they stand now; null when no book is held for it. */
  asks(ticker: string, most = 10): BookLevel[] | null {
    return this.books.get(ticker)?.asks(most) ?? null;
  }

  /** The contracts to hold a book for. A connection is opened when there is one to watch and closed when there is none. */
  watch(tickers: Iterable<string>): void {
    this.wanted = new Set(tickers);
    if (!this.wanted.size) {
      if (this.ws || this.retry) this.close("nothing to watch");
      this.stopped = true;
      return;
    }
    if (this.stopped) {
      this.stopped = false;
      this.attempt = 0;
      this.connect();
      return;
    }
    if (this.connected) this.sync();
  }

  stop(): void {
    this.stopped = true;
    this.wanted = new Set();
    this.close("stopped");
  }

  private close(why: string): void {
    if (this.retry) clearTimeout(this.retry);
    if (this.watchdog) clearInterval(this.watchdog);
    this.retry = null;
    this.watchdog = null;
    const ws = this.ws;
    this.ws = null;
    const was = this.connectedSinceMs !== null;
    this.connectedSinceMs = null;
    this.asked.clear();
    this.sids.clear();
    this.seqs.clear();
    this.books.clear();
    this.sent = new Set();
    if (ws) {
      try {
        ws.terminate();
      } catch {
        // already gone
      }
    }
    if (was) this.opts.onEvent({ type: "hole", atMs: this.clock(), why });
  }

  private again(why: string, atLeastMs = 0): void {
    this.close(why);
    if (this.stopped) return;
    const wait = Math.max(atLeastMs, this.backoff[Math.min(this.attempt, this.backoff.length - 1)]);
    this.attempt += 1;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.stopped) this.connect();
    }, wait);
  }

  private connect(): void {
    let ws: WsLike;
    try {
      ws = new this.Socket(this.url, { headers: streamHeaders(this.opts.key, this.clock()), handshakeTimeout: 15_000 });
    } catch (err) {
      this.lastError = `the connection could not be started (${(err as Error).message.slice(0, 120)})`;
      this.again(this.lastError);
      return;
    }
    this.ws = ws;
    const mine = (): boolean => this.ws === ws;
    ws.on("open", () => {
      if (!mine()) return;
      this.counts.connects += 1;
      this.connectedSinceMs = this.clock();
      this.heardMs = this.clock();
      this.lastError = "";
      this.opts.onEvent({ type: "open", atMs: this.clock() });
      this.watchdog = setInterval(() => {
        if (mine() && this.clock() - this.heardMs > this.silenceMs) this.again(`nothing heard from Kalshi for ${Math.round(this.silenceMs / 1000)} seconds`);
      }, Math.max(50, Math.min(5_000, this.silenceMs / 3)));
      this.sync();
    });
    ws.on("ping", () => {
      if (mine()) this.heardMs = this.clock();
    });
    ws.on("message", (raw: unknown) => {
      if (!mine()) return;
      this.heardMs = this.clock();
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      this.take(m);
    });
    // a refused handshake: Kalshi answers with an HTTP status instead of opening the socket
    ws.on("unexpected-response", (_req: unknown, res: { statusCode?: number }) => {
      if (!mine()) return;
      this.counts.refused += 1;
      const status = res?.statusCode ?? 0;
      this.lastError = status === 401 || status === 403 ? `Kalshi refused the key (${status}): check the key id, the private key, and this machine's clock` : status === 429 ? "Kalshi refused the connection (429): too many connections on this key, or opened too quickly" : `Kalshi refused the connection (${status})`;
      this.log(`[indexes] stream: ${this.lastError}`);
      this.again(this.lastError, REFUSED_WAIT_MS);
    });
    ws.on("error", (err: Error) => {
      if (!mine()) return;
      this.lastError = `the connection failed (${String(err?.message ?? err).slice(0, 120)})`;
      this.again(this.lastError);
    });
    ws.on("close", () => {
      if (mine()) this.again("Kalshi closed the connection");
    });
  }

  private send(body: Record<string, unknown>): void {
    try {
      this.ws?.send(JSON.stringify(body));
    } catch (err) {
      this.again(`a command could not be sent (${(err as Error).message.slice(0, 80)})`);
    }
  }

  /**
   * Bring what Kalshi is sending in line with what is wanted. Each channel is subscribed once,
   * with the first batch of contracts; once both subscriptions have their ids, contracts are
   * added to them and dropped from them as the watch list changes.
   */
  private sync(): void {
    if (!this.connected) return;
    const chunks = (list: string[]): string[][] => Array.from({ length: Math.ceil(list.length / TICKERS_PER_COMMAND) }, (_, i) => list.slice(i * TICKERS_PER_COMMAND, (i + 1) * TICKERS_PER_COMMAND));
    if (this.sids.size < CHANNELS.length) {
      // the subscriptions are being made: the rest goes on them once Kalshi has answered
      if (this.asked.size || !this.wanted.size) return;
      const first = [...this.wanted].slice(0, TICKERS_PER_COMMAND);
      for (const channel of CHANNELS) {
        if (this.sids.has(channel)) continue;
        const id = this.nextId++;
        this.asked.set(id, channel);
        this.send({ id, cmd: "subscribe", params: { channels: [channel], market_tickers: first } });
      }
      this.sent = new Set(first);
      return;
    }
    const add = [...this.wanted].filter((t) => !this.sent.has(t));
    const drop = [...this.sent].filter((t) => !this.wanted.has(t));
    for (const channel of CHANNELS) {
      const sid = this.sids.get(channel) as number;
      for (const part of chunks(add)) this.send({ id: this.nextId++, cmd: "update_subscription", params: { sids: [sid], market_tickers: part, action: "add_markets" } });
      for (const part of chunks(drop)) this.send({ id: this.nextId++, cmd: "update_subscription", params: { sids: [sid], market_tickers: part, action: "delete_markets" } });
    }
    for (const t of add) this.sent.add(t);
    for (const t of drop) {
      this.sent.delete(t);
      this.books.delete(t);
    }
  }

  private take(m: Record<string, unknown>): void {
    const type = String(m.type ?? "");
    const msg = (m.msg ?? {}) as Record<string, unknown>;
    const sid = typeof m.sid === "number" ? m.sid : typeof msg.sid === "number" ? msg.sid : null;
    const seq = typeof m.seq === "number" ? m.seq : typeof msg.seq === "number" ? msg.seq : null;
    // every message of a subscription is numbered in order: one missed and the book held is wrong
    if (sid !== null && seq !== null) {
      const last = this.seqs.get(sid);
      if (last !== undefined && seq !== last + 1) {
        this.counts.holes += 1;
        this.log(`[indexes] stream: message ${last + 1} of a subscription was missed (${seq} came): the connection is opened again for fresh books`);
        this.again("a message was missed");
        return;
      }
      this.seqs.set(sid, seq);
    }
    if (type === "subscribed") {
      const channel = this.asked.get(Number(m.id)) ?? (CHANNELS.includes(msg.channel as Channel) ? (msg.channel as Channel) : null);
      this.asked.delete(Number(m.id));
      if (channel && typeof msg.sid === "number") {
        this.sids.set(channel, msg.sid);
        this.attempt = 0;
        // contracts asked for while the subscriptions were being made
        if (this.sids.size === CHANNELS.length) this.sync();
      }
      return;
    }
    if (type === "error") {
      this.counts.errors += 1;
      this.lastError = `Kalshi answered a command with error ${String(msg.code ?? "")}: ${String(msg.msg ?? "").slice(0, 120)}`;
      this.log(`[indexes] stream: ${this.lastError}`);
      // a subscribe that failed leaves nothing to add markets to: start over, slowly
      if (this.asked.has(Number(m.id))) this.again(this.lastError, REFUSED_WAIT_MS);
      return;
    }
    const ticker = String(msg.market_ticker ?? "");
    if (!ticker) return;
    const changed = Number(msg.ts_ms) > 0 ? Number(msg.ts_ms) : 0;
    const sent = Number(m.sending_ts_ms) > 0 ? Number(m.sending_ts_ms) : 0;
    const atMs = changed || sent || this.clock();
    const venueMs = changed && (changed % 1000 !== 0 || !sent) ? changed : sent;
    if (type === "orderbook_snapshot") {
      this.counts.snapshots += 1;
      if (!this.wanted.has(ticker)) return;
      let book = this.books.get(ticker);
      if (!book) {
        book = new OrderBook();
        this.books.set(ticker, book);
      }
      book.snapshot(msg.yes_dollars_fp as Array<[unknown, unknown]> | undefined, msg.no_dollars_fp as Array<[unknown, unknown]> | undefined);
      this.opts.onEvent({ type: "top", atMs, venueMs, ticker, top: book.top() });
      return;
    }
    if (type === "orderbook_delta") {
      this.counts.deltas += 1;
      const book = this.books.get(ticker);
      if (!book || (msg.side !== "yes" && msg.side !== "no")) return;
      const before = book.top();
      book.delta(msg.side, centsOf(msg.price_dollars), qtyOf(msg.delta_fp));
      const top = book.top();
      if (top.bidCents !== before.bidCents || top.askCents !== before.askCents || top.bidQty !== before.bidQty || top.askQty !== before.askQty) this.opts.onEvent({ type: "top", atMs, venueMs, ticker, top });
      return;
    }
    if (type === "trade") {
      this.counts.trades += 1;
      const yesCents = centsOf(msg.yes_price_dollars);
      const qty = qtyOf(msg.count_fp);
      if (this.wanted.has(ticker) && yesCents > 0 && yesCents < 100 && qty > 0 && (msg.taker_side === "yes" || msg.taker_side === "no")) this.opts.onEvent({ type: "trade", atMs, ticker, yesCents, qty, taker: msg.taker_side });
    }
  }
}

/* ---- what is written ---- */

/**
 * One line of a stream day file, as a short array so a busy hour stays small:
 *   ["b", ms, ticker, bid, bid size, offer, offer size]   the best bid and offer for Yes changed
 *   ["t", ms, ticker, yes price, contracts, taker side]   a trade
 *   ["p", ms, market, price, printed ms]                  the index price as read then
 *   ["o", ms]                                             the connection opened
 *   ["h", ms, why]                                        a hole: the books are unknown from here to the next "b" of each contract
 * Prices in cents, times in milliseconds.
 */
export type StreamLine = ["b", number, string, number, number, number, number] | ["t", number, string, number, number, "yes" | "no"] | ["p", number, string, number, number] | ["o", number] | ["h", number, string];

/** a change of size alone at an unchanged best bid and offer is written this often at the most, for each contract */
export const SIZE_ONLY_EVERY_MS = 1_000;

/**
 * Turns the stream's events into lines. A change of price is written at once; a change of
 * size alone at the same prices is held back to one a second for each contract (`flush` writes
 * what was held), so a busy book does not fill the disk with sizes.
 */
export class StreamWriter {
  private readonly last = new Map<string, { top: BookTop; atMs: number }>();
  private readonly held = new Map<string, { top: BookTop; atMs: number }>();
  lines = 0;

  constructor(private readonly write: (atMs: number, line: StreamLine) => void) {}

  private put(atMs: number, line: StreamLine): void {
    this.lines += 1;
    this.write(atMs, line);
  }

  private top(atMs: number, ticker: string, top: BookTop): void {
    this.last.set(ticker, { top, atMs });
    this.held.delete(ticker);
    this.put(atMs, ["b", atMs, ticker, top.bidCents, top.bidQty, top.askCents, top.askQty]);
  }

  take(e: StreamEvent): void {
    if (e.type === "open") return this.put(e.atMs, ["o", e.atMs]);
    if (e.type === "hole") {
      this.last.clear();
      this.held.clear();
      return this.put(e.atMs, ["h", e.atMs, e.why.slice(0, 80)]);
    }
    if (e.type === "trade") return this.put(e.atMs, ["t", e.atMs, e.ticker, e.yesCents, e.qty, e.taker]);
    const had = this.last.get(e.ticker);
    if (had && had.top.bidCents === e.top.bidCents && had.top.askCents === e.top.askCents) {
      if (had.top.bidQty === e.top.bidQty && had.top.askQty === e.top.askQty) return;
      if (e.atMs - had.atMs < SIZE_ONLY_EVERY_MS) {
        this.held.set(e.ticker, { top: e.top, atMs: e.atMs });
        return;
      }
    }
    this.top(e.atMs, e.ticker, e.top);
  }

  /** Write the sizes held back for a second or more. Called on a timer. */
  flush(nowMs: number): void {
    for (const [ticker, h] of [...this.held]) {
      const had = this.last.get(ticker);
      if (!had || nowMs - had.atMs >= SIZE_ONLY_EVERY_MS) this.top(h.atMs, ticker, h.top);
    }
  }

  price(atMs: number, market: string, price: number, printedMs: number): void {
    this.put(atMs, ["p", atMs, market, price, printedMs]);
  }
}
