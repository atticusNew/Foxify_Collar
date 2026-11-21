/**
 * MEMBER COMBO: the member venue's combo negotiation, spoken for one member at a time.
 *
 * A combination (parlay) on the member venue ("STX") has no resting book. Its price comes from a
 * negotiation on the venue's socket: the member asks, the venue's firms answer with an amount,
 * the member accepts the best one and the venue places both orders. Two requests exist and this
 * file speaks both:
 *
 *   request_quote  buy a new combo: the legs (a market and what it must do) and a stake. The
 *                  answer is an amount, what the member wins on top of the stake if every leg lands.
 *   cash_out       take cash out of a combo already held. The venue fixes the size (the holding,
 *                  less what the member's own resting orders already offer); the answer is an
 *                  amount for all of it.
 *
 * In both, `accept` names the least amount the member takes: the best live answer binds when it
 * is at least that, so what the member was shown is a floor and never a ceiling. The venue then
 * places the member's limit order and the firm's against it. The reply says what was PLACED, not
 * what filled; the fills are read from the order afterwards (memberSale.followOrder).
 *
 * The wire is Phoenix v2 over a WebSocket on the venue's own host (/socket/websocket?vsn=2.0.0),
 * frames `[join_ref, ref, topic, event, payload]`, the member's topic `rfq:{user_id}`. The socket
 * is opened with the member's OAuth access token in the handshake header and the app's
 * User-Agent, so every command is the member's own, under the consent they gave (orders.write).
 * A request belongs to the socket that opened it: when the socket closes its requests end, and
 * the next ask opens a new one. The venue has said what closes a socket opened this way: the
 * access token expiring (they last an hour) and the token being rotated (the old one stops at
 * once). Being idle does not. So a request is only opened on a token with longer left than the
 * request can live (COMBO_TOKEN_MIN_LEFT_MS): with less, the token is rotated and the socket
 * opened again first, and no request is cut short by its own token.
 *
 * `ComboDesk` holds one socket per member, opened on first use and closed when idle, and the
 * state of each request as the venue's pushes move it: the best amount standing (`best_quote`),
 * the placement (`placed`), the end (`negotiation_closed`). A read of that state costs the venue
 * nothing, so a page can poll it.
 *
 * THE NUMBERS ARE INTEGERS, as everywhere on the member path (exactDecimal.ts). The venue prices
 * a bind on the combo's own grid, in the firm's favour: a buy at max_price x stake / (stake +
 * amount) rounded UP to the tick, for floor(stake / price) contracts; a cash out at amount / size
 * rounded DOWN to the tick. `comboBuyTerms` and `comboCashOutTerms` do the same sums, so what a
 * member is shown is what the venue will place. They are an estimate all the same: the record is
 * written from the venue's fills.
 *
 * Nothing here logs or returns a token. Errors carry the venue's own reason word.
 */

import { randomUUID } from "node:crypto";
// @ts-ignore the repo carries no type declarations for `ws`; WsLike below is the part of it used here
import WebSocketImpl from "ws";
import { MICRO_PER_CENT, MICRO_PER_DOLLAR, MILLI_PER_CONTRACT, centsToDollarString, decimalUnits, divBig, divInt, mulDiv } from "./exactDecimal";
import { MEMBER_APP_USER_AGENT, MemberApiError, type MemberSessions } from "./memberApp";

/** a new combo's grid unless the venue says otherwise: prices to four places */
export const COMBO_DEFAULT_TICK_MICRO = 100;
/** a request lives five minutes at the venue */
export const COMBO_REQUEST_LIFE_MS = 5 * 60_000;
export const COMBO_MIN_LEGS = 2;
/** the most picks the venue takes in one combo today; it has said this is going to 20, so the service reads its own figure from a setting (comboMaxLegsOf) */
export const COMBO_MAX_LEGS = 5;
export const COMBO_LEGS_CEILING = 20;
/** The most picks a combo may have here: the setting when it is a whole number from the minimum to the ceiling, else today's 5. */
export const comboMaxLegsOf = (raw: string | undefined): number => {
  const n = Number((raw ?? "").trim());
  return (raw ?? "").trim() !== "" && Number.isInteger(n) && n >= COMBO_MIN_LEGS && n <= COMBO_LEGS_CEILING ? n : COMBO_MAX_LEGS;
};
/**
 * The least an access token must have left before a request is opened on its socket. A request
 * lives five minutes, and the member's REST calls rotate the token once it is inside its last 90
 * seconds (memberApp.ts), which closes the socket too: five minutes, those 90 seconds, and half a
 * minute to spare.
 */
export const COMBO_TOKEN_MIN_LEFT_MS = COMBO_REQUEST_LIFE_MS + 2 * 60_000;

/** The venue's socket for a REST host: the same host, ws for http, wss for https. */
export const comboSocketUrl = (host: string): string => `${host.replace(/^http/i, "ws").replace(/\/+$/, "")}/socket/websocket?vsn=2.0.0`;

/** A refusal on the combo path. `code` is the venue's reason word (or ours for the socket itself); `detail` is whatever rode beside it. */
export class ComboError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message ?? code);
    this.name = "ComboError";
  }
}

// ---------------------------------------------------------------------------
// the arithmetic of a bind
// ---------------------------------------------------------------------------

/** the tick a market prices on, micro-dollars; the default when the venue's field is absent or unreadable */
export function comboTickMicroOf(m: { tick_size?: unknown } | null | undefined): number {
  const t = decimalUnits(m?.tick_size, 6, "down");
  return t !== null && t > 0 ? t : COMBO_DEFAULT_TICK_MICRO;
}

export interface ComboBuyTerms {
  /** the price the member's order goes in at, micro-dollars per contract */
  priceMicro: number;
  /** whole contracts */
  contracts: number;
  /** contracts x price, cents, up: the order cannot cost more than this, and this is never more than the stake */
  maxCostCents: number;
  /** what the contracts pay if every leg lands, cents, down */
  payoutCents: number;
}

/**
 * What accepting `amountMicro` on a stake of `stakeCents` places: the price up to the tick, the
 * size down to a whole contract. Null when it does not price inside (0, max_price) or buys less
 * than one contract.
 */
export function comboBuyTerms(stakeCents: number, amountMicro: number, maxPriceMicro: number = MICRO_PER_DOLLAR, tickMicro: number = COMBO_DEFAULT_TICK_MICRO): ComboBuyTerms | null {
  if (![stakeCents, amountMicro, maxPriceMicro, tickMicro].every(Number.isSafeInteger) || stakeCents <= 0 || amountMicro <= 0 || maxPriceMicro <= 0 || tickMicro <= 0) return null;
  const stakeMicro = stakeCents * MICRO_PER_CENT;
  if (!Number.isSafeInteger(stakeMicro)) return null;
  // max_price x stake / (stake + amount), in ticks, up: one division, nothing rounded before it
  const ticks = divBig(BigInt(maxPriceMicro) * BigInt(stakeMicro), (BigInt(stakeMicro) + BigInt(amountMicro)) * BigInt(tickMicro), "up");
  const priceMicro = ticks * tickMicro;
  if (priceMicro <= 0 || priceMicro >= maxPriceMicro) return null;
  const contracts = divInt(stakeMicro, priceMicro, "down");
  if (contracts < 1) return null;
  return { priceMicro, contracts, maxCostCents: mulDiv(contracts, priceMicro, MICRO_PER_CENT, "up"), payoutCents: mulDiv(contracts, maxPriceMicro, MICRO_PER_CENT, "down") };
}

export interface ComboCashOutTerms {
  /** the price the member's order goes in at, micro-dollars per contract */
  priceMicro: number;
  contracts: number;
  /** contracts x price, cents, down: what lands in the balance before the venue's fee */
  cashCents: number;
}

/** What accepting `amountMicro` for `contracts` whole contracts places: amount / size, down to the tick. Null when it prices at nothing or at max_price. */
export function comboCashOutTerms(amountMicro: number, contracts: number, maxPriceMicro: number = MICRO_PER_DOLLAR, tickMicro: number = COMBO_DEFAULT_TICK_MICRO): ComboCashOutTerms | null {
  if (![amountMicro, contracts, maxPriceMicro, tickMicro].every(Number.isSafeInteger) || amountMicro <= 0 || contracts < 1 || tickMicro <= 0) return null;
  const priceMicro = divInt(amountMicro, contracts * tickMicro, "down") * tickMicro;
  if (priceMicro <= 0 || priceMicro >= maxPriceMicro) return null;
  return { priceMicro, contracts, cashCents: mulDiv(contracts, priceMicro, MICRO_PER_CENT, "down") };
}

/** A price in micro-dollars as the venue's order takes it: dollars to four places. */
export const comboPriceString = (priceMicro: number): string => {
  const whole = divInt(priceMicro, MICRO_PER_DOLLAR, "down");
  return `${whole}.${String(divInt(priceMicro - whole * MICRO_PER_DOLLAR, 100, "down")).padStart(4, "0")}`;
};

/** An amount as it came from the page: a plain decimal, nothing else. */
export const isMoneyString = (v: unknown): v is string => typeof v === "string" && /^\d{1,12}(\.\d{1,8})?$/.test(v);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRfqId = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

// ---------------------------------------------------------------------------
// one socket, one topic
// ---------------------------------------------------------------------------

/** The part of the `ws` client this file uses (the handshake needs its own headers, which the runtime's built-in socket cannot set). */
interface WsLike {
  readyState: number;
  send(data: string): void;
  terminate(): void;
  on(event: "open" | "close", fn: () => void): void;
  on(event: "message", fn: (data: unknown) => void): void;
  on(event: "error", fn: (err: unknown) => void): void;
  on(event: "unexpected-response", fn: (req: unknown, res: { statusCode?: number; resume(): void }) => void): void;
}
const WebSocket = WebSocketImpl as unknown as { new (url: string, opts: { headers: Record<string, string>; handshakeTimeout: number }): WsLike; OPEN: number };

type Frame = [string | null, string | null, string, string, unknown];
interface Reply {
  status?: string;
  response?: Record<string, unknown>;
}

interface ChannelOptions {
  url: string;
  topic: string;
  /** the member's access token: the handshake header, nothing else */
  token: string;
  heartbeatMs: number;
  replyMs: number;
  connectMs: number;
  onPush: (event: string, payload: Record<string, unknown>) => void;
  onClose: (why: string) => void;
}

/** One Phoenix v2 socket joined to one topic: commands with their replies matched by ref, pushes handed on, a heartbeat on a timer. */
class ComboChannel {
  private ws: WsLike | null = null;
  private seq = 0;
  private readonly joinRef = "1";
  private readonly waiting = new Map<string, { resolve: (r: Reply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private beat: NodeJS.Timeout | null = null;
  private lastHeardMs = Date.now();
  private done = false;
  lastUsedMs = Date.now();

  private constructor(private readonly o: ChannelOptions) {}

  get alive(): boolean {
    return !this.done && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  static open(o: ChannelOptions): Promise<ComboChannel> {
    const ch = new ComboChannel(o);
    return new Promise<ComboChannel>((resolve, reject) => {
      let settled = false;
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        ch.shut("failed to open");
        reject(e);
      };
      const ws = new WebSocket(o.url, { headers: { "x-stx-oauth-token": o.token, "user-agent": MEMBER_APP_USER_AGENT }, handshakeTimeout: o.connectMs });
      ch.ws = ws;
      ws.on("unexpected-response", (_req, res) => {
        res.resume();
        fail(new ComboError(res.statusCode === 401 || res.statusCode === 403 ? "unauthorized" : "socket_refused", `the venue's socket answered ${res.statusCode}`, { status: res.statusCode ?? 0 }));
      });
      ws.on("error", (err) => fail(new ComboError("socket_unreachable", String(err instanceof Error ? err.message : err))));
      ws.on("close", () => {
        fail(new ComboError("socket_closed", "the venue's socket closed"));
        ch.shut("closed by the venue");
      });
      ws.on("message", (data) => ch.heard(String(data)));
      ws.on("open", () => {
        ch.push("phx_join", {}, o.replyMs)
          .then(() => {
            if (settled) return;
            settled = true;
            ch.beat = setInterval(() => ch.heartbeat(), o.heartbeatMs);
            ch.beat.unref?.();
            resolve(ch);
          })
          .catch((e: unknown) => fail(e instanceof Error ? e : new ComboError("join_failed", String(e))));
      });
    });
  }

  private heartbeat(): void {
    // a socket the venue stopped answering is closed here rather than found dead at the next tap
    if (Date.now() - this.lastHeardMs > this.o.heartbeatMs * 2 + 5000) {
      this.shut("no answer to the heartbeat");
      return;
    }
    this.send([null, String(++this.seq), "phoenix", "heartbeat", {}]);
  }

  private send(f: Frame): boolean {
    if (!this.alive) return false;
    try {
      this.ws!.send(JSON.stringify(f));
      return true;
    } catch {
      return false;
    }
  }

  private heard(text: string): void {
    this.lastHeardMs = Date.now();
    let f: unknown;
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (!Array.isArray(f) || f.length < 5) return;
    const [, ref, topic, event, payload] = f as Frame;
    if (event === "phx_reply") {
      const w = typeof ref === "string" ? this.waiting.get(ref) : undefined;
      if (!w) return;
      this.waiting.delete(ref as string);
      clearTimeout(w.timer);
      w.resolve((payload && typeof payload === "object" ? payload : {}) as Reply);
      return;
    }
    if (topic !== this.o.topic) return;
    if (event === "phx_error" || event === "phx_close") {
      this.shut(event === "phx_error" ? "the venue closed the topic on an error" : "the venue closed the topic");
      return;
    }
    if (payload && typeof payload === "object") this.o.onPush(event, payload as Record<string, unknown>);
  }

  /** One command and its reply. A refusal throws a ComboError carrying the venue's reason and whatever rode beside it. */
  push(event: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    this.lastUsedMs = Date.now();
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const ref = String(++this.seq);
      const timer = setTimeout(() => {
        this.waiting.delete(ref);
        reject(new ComboError("reply_timeout", `the venue did not answer ${event} in ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.waiting.set(ref, {
        timer,
        reject,
        resolve: (r) => {
          const body = r.response && typeof r.response === "object" ? r.response : {};
          if (r.status === "ok") resolve(body);
          else reject(new ComboError(String(body.reason ?? "refused"), `the venue refused ${event}: ${String(body.reason ?? "no reason given")}`, body));
        },
      });
      if (!this.send([this.joinRef, ref, this.o.topic, event, payload])) {
        clearTimeout(timer);
        this.waiting.delete(ref);
        reject(new ComboError("socket_closed", "the venue's socket is not open"));
      }
    });
  }

  shut(why: string): void {
    if (this.done) return;
    this.done = true;
    if (this.beat) clearInterval(this.beat);
    for (const [, w] of this.waiting) {
      clearTimeout(w.timer);
      w.reject(new ComboError("socket_closed", "the venue's socket closed before it answered"));
    }
    this.waiting.clear();
    try {
      this.ws?.terminate();
    } catch {
      // already gone
    }
    this.o.onClose(why);
  }
}

// ---------------------------------------------------------------------------
// the desk: one socket per member, the requests it opened, their state
// ---------------------------------------------------------------------------

export interface ComboLegAsk {
  marketId: string;
  outcome: "won" | "lost";
}

/** The best amount standing on a request, as the venue pushed it. */
export interface ComboBest {
  quoteId: string;
  /** the amount as the venue wrote it; sent back digit for digit as the floor of an accept */
  amount: string;
  amountMicro: number;
  expiresAtMs: number;
}

/** What a bind placed for the member: their order on the combo's market. Placed, not filled. */
export interface ComboPlaced {
  marketId: string;
  orderId: string;
  /** whole contracts the order was placed for */
  contracts: number;
  /** the order's price as the venue wrote it, and in micro-dollars (down) */
  price: string;
  priceMicro: number;
}

export interface ComboRequest {
  rfqId: string;
  member: string;
  side: "buy" | "sell";
  /** a cash out: the combo; a buy: null until a bind places */
  marketId: string | null;
  /** a cash out: the whole contracts the venue fixed when the request opened */
  contracts: number | null;
  /** a buy: the stake, cents, and the legs asked */
  stakeCents: number | null;
  legs: ComboLegAsk[];
  openedAtMs: number;
  /** when the venue ends the request (five minutes after it opened) */
  expiresAtMs: number;
  best: ComboBest | null;
  /** why the request is over: placed, cancelled, expired, a refusal; null while it is open */
  ended: string | null;
  placed: ComboPlaced | null;
}

export interface ComboDeskOptions {
  /** how often the socket says it is alive (the venue closes one silent for 60 s) */
  heartbeatMs?: number;
  /** how long a command waits for its reply; an accept waits `acceptMs` (the venue takes up to 30 s over a bind) */
  replyMs?: number;
  acceptMs?: number;
  connectMs?: number;
  /** a member's socket with no open request and no use for this long is closed */
  idleMs?: number;
  now?: () => number;
}

interface MemberDesk {
  channel: ComboChannel | null;
  opening: Promise<ComboChannel> | null;
  requests: Map<string, ComboRequest>;
  /** whoever is waiting for a request to change */
  waiters: Map<string, Set<() => void>>;
  /** accepts on their way to the venue: a bind is never cut off by a token rotation of ours */
  binding: Set<Promise<unknown>>;
  /** the one token rotation in flight for this member */
  rotating: Promise<void> | null;
}

const microsToMs = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v / 1000) : null);
const wholeContracts = (v: unknown): number | null => {
  const milli = decimalUnits(v, 3, "down");
  return milli === null || milli < MILLI_PER_CONTRACT ? null : divInt(milli, MILLI_PER_CONTRACT, "down");
};

export class ComboDesk {
  private readonly desks = new Map<string, MemberDesk>();
  private readonly o: Required<Omit<ComboDeskOptions, "now">>;
  private readonly now: () => number;
  private sweep: NodeJS.Timeout | null = null;
  /** counters for the operator: nothing of a member's */
  private readonly counts = { socketsOpened: 0, requests: 0, placed: 0, tokenRotations: 0, lastErrorCode: null as string | null, lastErrorAtMs: 0 };

  constructor(
    private readonly sessions: MemberSessions,
    opts: ComboDeskOptions = {},
  ) {
    this.o = { heartbeatMs: opts.heartbeatMs ?? 25_000, replyMs: opts.replyMs ?? 8000, acceptMs: opts.acceptMs ?? 35_000, connectMs: opts.connectMs ?? 8000, idleMs: opts.idleMs ?? 6 * 60_000 };
    this.now = opts.now ?? Date.now;
  }

  private deskOf(member: string): MemberDesk {
    let d = this.desks.get(member);
    if (!d) {
      d = { channel: null, opening: null, requests: new Map(), waiters: new Map(), binding: new Set(), rotating: null };
      this.desks.set(member, d);
    }
    if (!this.sweep) {
      this.sweep = setInterval(() => this.tidy(), 30_000);
      this.sweep.unref?.();
    }
    return d;
  }

  private note(err: unknown): void {
    this.counts.lastErrorCode = err instanceof ComboError ? err.code : err instanceof MemberApiError ? err.code : "error";
    this.counts.lastErrorAtMs = this.now();
  }

  private wake(d: MemberDesk, rfqId: string): void {
    const set = d.waiters.get(rfqId);
    if (!set) return;
    d.waiters.delete(rfqId);
    for (const fn of set) fn();
  }

  private end(d: MemberDesk, r: ComboRequest, why: string): void {
    if (r.ended) return;
    r.ended = why;
    this.wake(d, r.rfqId);
  }

  private onPush(member: string, event: string, p: Record<string, unknown>): void {
    const d = this.desks.get(member);
    const r = d && typeof p.rfq_id === "string" ? d.requests.get(p.rfq_id) : undefined;
    if (!d || !r) return;
    if (event === "best_quote") {
      r.best = this.bestOf(p);
      this.wake(d, r.rfqId);
    } else if (event === "placed") {
      const placed = this.placedOf(p);
      if (placed) {
        r.placed = placed;
        r.marketId = placed.marketId;
      }
      this.end(d, r, "placed");
    } else if (event === "negotiation_closed") {
      this.end(d, r, typeof p.reason === "string" && p.reason ? p.reason : "ended");
    }
  }

  private bestOf(p: Record<string, unknown>): ComboBest | null {
    const amountMicro = decimalUnits(p.amount, 6, "down");
    const expiresAtMs = microsToMs(p.expires_at);
    if (typeof p.amount !== "string" || amountMicro === null || amountMicro <= 0 || typeof p.quote_id !== "string" || expiresAtMs === null) return null;
    return { quoteId: p.quote_id, amount: p.amount, amountMicro, expiresAtMs };
  }

  private placedOf(p: Record<string, unknown>): ComboPlaced | null {
    const contracts = wholeContracts(p.quantity);
    const priceMicro = decimalUnits(p.price, 6, "down");
    if (typeof p.market_id !== "string" || typeof p.order_id !== "string" || typeof p.price !== "string" || contracts === null || priceMicro === null || priceMicro <= 0) return null;
    return { marketId: p.market_id, orderId: p.order_id, contracts, price: p.price, priceMicro };
  }

  /** The member's socket, joined to their topic; opened (once) when there is none. A handshake or join the venue refuses as unauthorized is tried once more on a rotated token. */
  private async channel(member: string): Promise<ComboChannel> {
    const d = this.deskOf(member);
    if (d.channel?.alive) return d.channel;
    if (d.opening) return d.opening;
    const open = async (force: boolean): Promise<ComboChannel> => {
      let userId = ((s) => (s.connected ? s.userId : null))(this.sessions.state(member));
      if (!userId && this.sessions.state(member).connected) {
        // a connect whose profile read missed: the topic is the member's own user id
        await this.sessions.refreshProfile(member).catch(() => undefined);
        userId = ((s) => (s.connected ? s.userId : null))(this.sessions.state(member));
      }
      if (!this.sessions.state(member).connected) throw new MemberApiError(0, "not_connected", "the member has not connected their account");
      if (!userId) throw new ComboError("no_user_id", "the venue did not say whose account this is; the combo topic is the member's own user id");
      const token = await this.sessions.accessToken(member, force);
      return ComboChannel.open({
        url: comboSocketUrl(this.sessions.cfg.host),
        topic: `rfq:${userId}`,
        token,
        heartbeatMs: this.o.heartbeatMs,
        replyMs: this.o.replyMs,
        connectMs: this.o.connectMs,
        onPush: (event, payload) => this.onPush(member, event, payload),
        onClose: () => {
          // a request belongs to the socket that opened it: the venue ends them all when it closes
          const cur = this.desks.get(member);
          if (!cur) return;
          if (cur.channel && !cur.channel.alive) cur.channel = null;
          for (const r of cur.requests.values()) this.end(cur, r, "cancelled");
        },
      });
    };
    d.opening = open(false)
      .catch((err: unknown) => {
        if (err instanceof ComboError && err.code === "unauthorized") return open(true);
        throw err;
      })
      .then((ch) => {
        d.channel = ch;
        this.counts.socketsOpened += 1;
        return ch;
      })
      .catch((err: unknown) => {
        this.note(err);
        throw err;
      })
      .finally(() => {
        d.opening = null;
      });
    return d.opening;
  }

  /**
   * Before a request is opened: a token with less left than a request can live is rotated first
   * and the socket opened again on the new one, so the request is not ended by its own token
   * (the venue closes the socket when the token lapses or is rotated, and every request on it).
   * One rotation at a time per member. An accept on its way is left to finish first. Whatever was
   * still open on the old socket ends with it; the page asks again. A rotation that fails leaves
   * the token as it was: the request is opened on what is left of it.
   */
  private fresh(member: string): Promise<void> {
    const d = this.deskOf(member);
    if (d.rotating) return d.rotating;
    const left = this.sessions.accessTokenLeftMs(member);
    if (left === null || left >= COMBO_TOKEN_MIN_LEFT_MS) return Promise.resolve();
    d.rotating = (async () => {
      await Promise.allSettled([...d.binding, ...(d.opening ? [d.opening] : [])]);
      try {
        await this.sessions.accessToken(member, true);
      } catch (err) {
        this.note(err);
        return;
      }
      this.counts.tokenRotations += 1;
      d.channel?.shut("the token was rotated");
    })().finally(() => {
      d.rotating = null;
    });
    return d.rotating;
  }

  /** Whether the venue takes combo requests from this member at all: the join itself answers, and nothing is asked of any firm. */
  async reach(member: string): Promise<void> {
    await this.channel(member);
  }

  private track(member: string, r: ComboRequest): ComboRequest {
    this.deskOf(member).requests.set(r.rfqId, r);
    this.counts.requests += 1;
    return r;
  }

  /** Ask the venue's firms what a new combo of these legs pays on this stake. */
  async requestQuote(member: string, legs: ComboLegAsk[], stakeCents: number): Promise<ComboRequest> {
    await this.fresh(member);
    const ch = await this.channel(member);
    let reply: Record<string, unknown>;
    try {
      reply = await ch.push("request_quote", { legs: legs.map((l) => ({ market_id: l.marketId, outcome: l.outcome })), amount: centsToDollarString(stakeCents) }, this.o.replyMs);
    } catch (err) {
      this.note(err);
      throw err;
    }
    if (typeof reply.rfq_id !== "string") throw new ComboError("reply_shape", "the venue answered the request without an id");
    const at = this.now();
    return this.track(member, { rfqId: reply.rfq_id, member, side: "buy", marketId: null, contracts: null, stakeCents, legs, openedAtMs: at, expiresAtMs: at + COMBO_REQUEST_LIFE_MS, best: null, ended: null, placed: null });
  }

  /** Ask the venue's firms what they pay for the member's holding of a combo. The venue sets the size and says it. */
  async cashOut(member: string, marketId: string): Promise<ComboRequest> {
    await this.fresh(member);
    const ch = await this.channel(member);
    let reply: Record<string, unknown>;
    try {
      reply = await ch.push("cash_out", { market_id: marketId }, this.o.replyMs);
    } catch (err) {
      this.note(err);
      throw err;
    }
    const contracts = wholeContracts(reply.quantity);
    if (typeof reply.rfq_id !== "string" || contracts === null) throw new ComboError("reply_shape", "the venue answered the cash out request without an id or a size");
    const at = this.now();
    return this.track(member, { rfqId: reply.rfq_id, member, side: "sell", marketId, contracts, stakeCents: null, legs: [], openedAtMs: at, expiresAtMs: at + COMBO_REQUEST_LIFE_MS, best: null, ended: null, placed: null });
  }

  /** A request this desk opened, as it stands; null when it never knew it (or has forgotten it). */
  get(member: string, rfqId: string): ComboRequest | null {
    return this.desks.get(member)?.requests.get(rfqId) ?? null;
  }

  /** Whether the request can still be accepted. */
  open(r: ComboRequest): boolean {
    return !r.ended && this.now() < r.expiresAtMs;
  }

  /** The best amount standing now: an answer past its own expiry is not one (the venue pushes nothing when it lapses). */
  liveBest(r: ComboRequest): ComboBest | null {
    return this.open(r) && r.best && r.best.expiresAtMs > this.now() ? r.best : null;
  }

  /** The member's open requests of one kind (a cash out of one combo, or their buys). */
  openRequests(member: string, side: "buy" | "sell", marketId?: string): ComboRequest[] {
    return [...(this.desks.get(member)?.requests.values() ?? [])].filter((r) => r.side === side && this.open(r) && (marketId === undefined || r.marketId === marketId));
  }

  /** Read the request from the venue: the best standing and when it ends. A request the venue no longer has is marked over. */
  async snapshot(member: string, rfqId: string): Promise<ComboRequest | null> {
    const d = this.deskOf(member);
    const r = d.requests.get(rfqId);
    if (!r) return null;
    if (r.ended) return r;
    try {
      const s = await (await this.channel(member)).push("snapshot", { rfq_id: rfqId }, this.o.replyMs);
      const bq = s.best_quote && typeof s.best_quote === "object" ? (s.best_quote as Record<string, unknown>) : {};
      r.best = this.bestOf(bq);
      const until = microsToMs(s.expires_at);
      if (until !== null) r.expiresAtMs = until;
    } catch (err) {
      if (err instanceof ComboError && (err.code === "not_found" || err.code === "request_unavailable")) this.end(d, r, r.placed ? "placed" : "ended");
      else if (!(err instanceof ComboError && err.code === "reply_timeout")) throw err;
    }
    return r;
  }

  private waitChange(d: MemberDesk, rfqId: string, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const set = d.waiters.get(rfqId) ?? new Set<() => void>();
      d.waiters.set(rfqId, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(1, ms));
      set.add(done);
    });
  }

  /**
   * Wait up to `ms` for an answer on the request. The venue pushes nothing in a request's first
   * half second, then the best of what arrived; one snapshot covers a push that was missed.
   */
  async waitBest(member: string, rfqId: string, ms: number): Promise<ComboBest | null> {
    const d = this.deskOf(member);
    const r = d.requests.get(rfqId);
    if (!r) return null;
    const deadline = this.now() + ms;
    let snapped = false;
    for (;;) {
      const b = this.liveBest(r);
      if (b) return b;
      const left = deadline - this.now();
      if (!this.open(r) || left <= 0) return null;
      const sinceOpen = this.now() - r.openedAtMs;
      if (!snapped && sinceOpen >= 650) {
        snapped = true;
        await this.snapshot(member, rfqId).catch(() => undefined);
        continue;
      }
      await this.waitChange(d, rfqId, snapped ? left : Math.min(left, 650 - sinceOpen));
    }
  }

  /**
   * Accept the request at `amount` or more. Returns what the venue placed. Throws a ComboError:
   * `price_moved` (the best standing is under the amount; the request stays open and `detail`
   * carries the new best), `player_refused` (the member's own order was refused; `detail.why`),
   * `maker_refused`, a leg that closed, a request that is over, or `unknown` when the venue did
   * not say how the bind ended.
   */
  async accept(member: string, rfqId: string, amount: string): Promise<ComboPlaced> {
    const d = this.deskOf(member);
    const run = this.bind(d, member, rfqId, amount);
    d.binding.add(run);
    try {
      return await run;
    } finally {
      d.binding.delete(run);
    }
  }

  private async bind(d: MemberDesk, member: string, rfqId: string, amount: string): Promise<ComboPlaced> {
    const r = d.requests.get(rfqId);
    if (!r) throw new ComboError("not_found", "no such request");
    if (r.placed) return r.placed;
    if (!this.open(r)) throw new ComboError(r.ended ?? "expired", "the request is over");
    let reply: Record<string, unknown>;
    try {
      // the id is checked for its shape only: the best live amount binds, whoever made it
      reply = await (await this.channel(member)).push("accept", { rfq_id: rfqId, quote_id: r.best?.quoteId ?? randomUUID(), amount }, this.o.acceptMs);
    } catch (err) {
      this.note(err);
      if (!(err instanceof ComboError)) throw err;
      const reason = err.code;
      if (reason === "price_moved") {
        r.best = this.bestOf(err.detail);
        throw err;
      }
      if (reason.startsWith("player_refused")) {
        this.end(d, r, "player_refused");
        const why = reason.includes(":") ? reason.slice(reason.indexOf(":") + 1).trim() : "";
        throw new ComboError("player_refused", err.message, { why });
      }
      if (["maker_refused", "leg_not_quotable", "unknown_leg", "cancelled", "expired", "not_found", "request_unavailable"].includes(reason)) {
        this.end(d, r, reason);
        throw err;
      }
      if (reason === "timeout" || reason === "reply_timeout" || reason === "socket_closed") {
        // the bind may still run: the venue's own push says how it ended
        if (reason !== "socket_closed") await this.waitChange(d, rfqId, 10_000);
        if (r.placed) return r.placed;
        if (r.ended && r.ended !== "cancelled") throw new ComboError(r.ended, "the request ended while the accept waited");
        throw new ComboError("unknown", "the venue did not say whether the order was placed");
      }
      throw err;
    }
    const placed = this.placedOf(reply);
    if (!placed) throw new ComboError("reply_shape", "the venue answered the accept without an order");
    r.placed = placed;
    r.marketId = placed.marketId;
    this.counts.placed += 1;
    this.end(d, r, "placed");
    return placed;
  }

  /** End a request. One the venue no longer has is already over. */
  async cancel(member: string, rfqId: string): Promise<void> {
    const d = this.desks.get(member);
    const r = d?.requests.get(rfqId);
    if (!d || !r || r.ended) return;
    try {
      if (d.channel?.alive) await d.channel.push("cancel", { rfq_id: rfqId }, this.o.replyMs);
    } catch {
      // not found, or the socket went: over either way
    }
    this.end(d, r, r.placed ? "placed" : "cancelled");
  }

  /** The member disconnected: their socket and everything on it goes. */
  drop(member: string): void {
    const d = this.desks.get(member);
    if (!d) return;
    d.channel?.shut("the member disconnected");
    this.desks.delete(member);
  }

  /** Forget requests long over; close a socket nobody is using. */
  private tidy(): void {
    const now = this.now();
    for (const [member, d] of this.desks) {
      for (const [id, r] of d.requests) {
        if (!r.ended && now >= r.expiresAtMs) this.end(d, r, "expired");
        if (r.ended && now - r.expiresAtMs > 10 * 60_000) d.requests.delete(id);
      }
      const busy = [...d.requests.values()].some((r) => this.open(r));
      if (d.channel && !busy && now - d.channel.lastUsedMs > this.o.idleMs) d.channel.shut("idle");
      if (!d.channel && !d.opening && d.requests.size === 0) this.desks.delete(member);
    }
    if (this.desks.size === 0 && this.sweep) {
      clearInterval(this.sweep);
      this.sweep = null;
    }
  }

  close(): void {
    for (const member of [...this.desks.keys()]) this.drop(member);
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
  }

  /** The operator's view: counts only. */
  stats(): { sockets: number; openRequests: number; socketsOpened: number; requests: number; placed: number; tokenRotations: number; lastError: string | null; lastErrorAt: string | null } {
    let sockets = 0;
    let open = 0;
    for (const d of this.desks.values()) {
      if (d.channel?.alive) sockets += 1;
      for (const r of d.requests.values()) if (this.open(r)) open += 1;
    }
    return { sockets, openRequests: open, socketsOpened: this.counts.socketsOpened, requests: this.counts.requests, placed: this.counts.placed, tokenRotations: this.counts.tokenRotations, lastError: this.counts.lastErrorCode, lastErrorAt: this.counts.lastErrorAtMs ? new Date(this.counts.lastErrorAtMs).toISOString() : null };
  }
}
