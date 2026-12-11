/**
 * THE PLAY RECORD, LIVE, HANDED ON: what the live engine finds (playLive.ts), pushed to whoever
 * is listening the moment it is found, and the same state to ask for.
 *
 *   /api/play/stream   a stream that stays open (Server-Sent Events, text/event-stream). Each
 *                      event is one JSON object:
 *                        hello       once, first: this run's `boot`, the rules, and what is
 *                                    open now
 *                        signal      a stale price (see LiveSignal for every field)
 *                        signal_end  it is over: the offer or the middle moved
 *                        gap         a locked pair across two venues
 *                        gap_end     it is over, with its life and its widest
 *                        fair        the middle of one club of a game, when it has moved half a cent
 *                        beat        every `beatMs`: this machine's time, so a listener can
 *                                    tell a quiet market from a dead line and see its own delay
 *                      Every event but hello and beat has an id, `<boot>-<seq>`. A listener
 *                      that was cut off sends the last id it had (the Last-Event-ID header, as
 *                      a browser's EventSource does by itself, or ?after=) and is sent what it
 *                      missed, as far back as the last thousand events. Under a different
 *                      `boot` the service was started again in between: everything kept is sent.
 *                      Narrowed with ?types=signal,gap  ?venue=kalshi  ?min=1.5 (cents under)
 *                      ?usd=50 (dollars under the middle of all that is offered there). The
 *                      engine sends only for the venues an order can be placed on and from
 *                      its own least worth (`sends` in hello); a listener narrows further.
 *   /api/play/live     the same state, asked for: each game's middle and each venue's book
 *                      with its fee and its age, what is open, and the latest events.
 *
 * A listener that does not keep up is dropped rather than waited for: the stream is for speed,
 * and one slow reader must not hold memory or the others. It can come back and be caught up.
 *
 * Read-only: an event says what the books showed. Nothing here can place an order.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { LiveEvent, PlayLive } from "./playLive";
import { VENUES, type Venue } from "./types";

/** The live engine's two addresses under a mount. */
export const PLAY_LIVE_PATHS = ["/api/play/live", "/api/play/stream"] as const;
export const STREAM_BEAT_MS = 5_000;
export const STREAM_MAX_LISTENERS = 8;
/** a listener with this much unsent is not keeping up, and is dropped */
export const STREAM_MAX_WAITING_BYTES = 1_048_576;
export const STREAM_LABEL = "paper only: what the venues' books showed, after published taker fees; no orders placed, no queue modelled. ageMs is how long before the event a venue's book was last read; a polled venue's offer may have gone up to readGapMs before that was seen.";

const TYPES: ReadonlyArray<LiveEvent["type"]> = ["signal", "signal_end", "gap", "gap_end", "fair"];
const HEADERS = { "cache-control": "no-store, no-transform", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

interface Narrow {
  types: Set<LiveEvent["type"]>;
  venue: Venue | null;
  minCents: number;
  minUsd: number;
}

/** What a request asks its stream to be narrowed to; an error in words when it cannot be read. */
export function narrowFrom(params: URLSearchParams): Narrow | { error: string } {
  const types = new Set<LiveEvent["type"]>(TYPES);
  const asked = params.get("types");
  if (asked !== null && asked !== "") {
    types.clear();
    for (const t of asked.split(",")) {
      if (!(TYPES as readonly string[]).includes(t)) return { error: `types must be of ${TYPES.join(", ")}; "${t.slice(0, 20)}" is none of them.` };
      types.add(t as LiveEvent["type"]);
      // an end belongs with what it ends
      if (t === "signal") types.add("signal_end");
      if (t === "gap") types.add("gap_end");
    }
  }
  const venue = params.get("venue");
  if (venue !== null && venue !== "" && !(VENUES as readonly string[]).includes(venue)) return { error: `venue must be one of ${VENUES.join(", ")}.` };
  const min = params.get("min");
  const minCents = min === null || min === "" ? 0 : Number(min);
  if (!Number.isFinite(minCents) || minCents < 0 || minCents > 50) return { error: "min must be a number of cents from 0 to 50." };
  const usd = params.get("usd");
  const minUsd = usd === null || usd === "" ? 0 : Number(usd);
  if (!Number.isFinite(minUsd) || minUsd < 0 || minUsd > 1_000_000) return { error: "usd must be a number of dollars from 0 to 1000000." };
  return { types, venue: (venue || null) as Venue | null, minCents, minUsd };
}

/** Does this listener want this event. `told` is the ids it was sent the start of, so each gets its end and no other. */
function wanted(e: LiveEvent, n: Narrow, told: Set<string>): boolean {
  if (!n.types.has(e.type)) return false;
  if (e.type === "fair") return true;
  if (e.type === "signal_end" || e.type === "gap_end") return told.delete(e.id);
  if (e.edgeCents < n.minCents) return false;
  if ((e.type === "signal" ? e.take.usd : e.usd) < n.minUsd) return false;
  if (n.venue && (e.type === "signal" ? e.venue !== n.venue : e.buyAwayOn !== n.venue && e.buyHomeOn !== n.venue)) return false;
  told.add(e.id);
  // a listener that never hears the end (cut off) must not grow this without end
  if (told.size > 4_096) told.delete(told.values().next().value as string);
  return true;
}

export interface PlayStreamOptions {
  now?: () => number;
  beatMs?: number;
  maxListeners?: number;
  maxWaitingBytes?: number;
}

export class PlayStream {
  private readonly now: () => number;
  private readonly beatMs: number;
  private readonly maxListeners: number;
  private readonly maxWaiting: number;
  private readonly open = new Set<ServerResponse>();
  private stats = { opened: 0, refused: 0, droppedSlow: 0, events: 0 };

  constructor(
    private readonly live: PlayLive,
    opts: PlayStreamOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.beatMs = Math.max(250, opts.beatMs ?? STREAM_BEAT_MS);
    this.maxListeners = Math.max(1, opts.maxListeners ?? STREAM_MAX_LISTENERS);
    this.maxWaiting = Math.max(1_024, opts.maxWaitingBytes ?? STREAM_MAX_WAITING_BYTES);
  }

  /** The live state for a reader who asks. */
  state(nowMs = this.now()): Record<string, unknown> {
    return {
      ok: true,
      label: STREAM_LABEL,
      now: nowMs,
      boot: this.live.boot,
      rules: this.live.rules,
      sends: this.live.sends,
      engine: this.live.health(),
      stream: this.health(),
      games: this.live.board(nowMs),
      open: this.live.open(),
      recent: this.live.recent(50, ["signal", "signal_end", "gap", "gap_end"]),
    };
  }

  /** Open a stream to this listener. It stays open until the listener leaves, falls behind, or the service stops. */
  serve(req: Pick<IncomingMessage, "headers" | "method">, res: ServerResponse, url: URL): void {
    const refuse = (status: number, error: string): void => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...HEADERS });
      res.end(JSON.stringify({ ok: false, error }));
    };
    const narrow = narrowFrom(url.searchParams);
    if ("error" in narrow) return refuse(400, narrow.error);
    if (this.open.size >= this.maxListeners) {
      this.stats.refused += 1;
      return refuse(503, `${this.maxListeners} listeners are connected already, which is the most this service takes.`);
    }
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", connection: "keep-alive", "x-accel-buffering": "no", ...HEADERS });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.socket?.setNoDelay(true);
    this.stats.opened += 1;
    this.open.add(res);
    const told = new Set<string>();
    let stop = (): void => {};
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      stop();
      clearInterval(beat);
      this.open.delete(res);
      if (!res.writableEnded) res.end();
    };
    const write = (text: string): void => {
      if (closed) return;
      res.write(text);
      if (res.writableLength > this.maxWaiting) {
        this.stats.droppedSlow += 1;
        res.destroy();
        close();
      }
    };
    const event = (e: LiveEvent): void => {
      if (!wanted(e, narrow, told)) return;
      this.stats.events += 1;
      write(`id: ${this.live.boot}-${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    const beat = setInterval(() => write(`event: beat\ndata: {"now":${this.now()}}\n\n`), this.beatMs);
    beat.unref();
    res.on("close", close);
    res.on("error", close);

    // where it left off: the header a browser sends by itself, or ?after=
    const header = req.headers["last-event-id"];
    const last = /^(\d+)-(\d+)$/.exec(String(url.searchParams.get("after") ?? (typeof header === "string" ? header : "")).trim());
    const missed = last ? this.live.since(Number(last[1]), Number(last[2])) : [];
    // what it had been told the start of before it was cut off, so that it is sent the end of each
    if (last && Number(last[1]) === this.live.boot) for (const e of this.live.kept()) if (e.seq <= Number(last[2])) wanted(e, narrow, told);
    // tell the browser how long to wait before it comes back, then who is speaking
    write(`retry: 1000\nevent: hello\ndata: ${JSON.stringify({ now: this.now(), boot: this.live.boot, label: STREAM_LABEL, rules: this.live.rules, sends: this.live.sends, beatMs: this.beatMs, ...(last ? { caughtUp: missed.length, sameRun: Number(last[1]) === this.live.boot } : {}), open: last ? [] : this.live.open().filter((e) => wanted(e, narrow, told)) })}\n\n`);
    for (const e of missed) event(e);
    stop = this.live.listen(event);
  }

  /** The service is stopping: every listener is let go. */
  stop(): void {
    for (const res of [...this.open]) res.end();
  }

  health(): Record<string, unknown> {
    return { listeners: this.open.size, most: this.maxListeners, ...this.stats };
  }
}
