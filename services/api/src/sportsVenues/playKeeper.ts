/**
 * THE PLAY RECORD, KEPT ALONE: the recorder of playRecorder.ts with nothing beside it, for a
 * machine of its own near the venues (scripts/sportsPlayRecorderService.ts).
 *
 * Why alone. Inside the sports collector the recorder shares one process with the board, the
 * replays and every page: a restart of any of it is a hole in every game being played, and a
 * second of the board's work is a second every venue's read is stamped late. Here the process
 * does three things and no more:
 *
 *   1. once a minute it reads the board (boardRead.ts) to learn which games are about to be
 *      played and each venue's id for them, and gives them to the recorder. The read is made
 *      on a thread of its own (boardThread.ts): the venues' lists are megabytes to take
 *      apart, and on this thread that was half a second a minute in which nothing was
 *      stamped. Only the games and the ids are asked for, not the prices, which the recorder
 *      reads itself. Should the thread fail, the board is read here that once;
 *   2. it reads Crypto.com's two contracts of each game being read, once a second (inside the
 *      collector the standing engine's book watch does this);
 *   3. every ten minutes it gzips the games that are over and sends them to the archive
 *      (playArchive.ts), and removes a file past its days once the archive holds it.
 *
 * The board is read back twelve hours as well as forward: a game of yesterday's Eastern date
 * that Kalshi still has open is one being played past midnight, and after a restart it is
 * taken up again from the board.
 *
 * It also listens for its own stalls. A timer that should fire every quarter second and fires
 * a second late means nothing was read or stamped in between; every game being read then gets
 * a hole on every venue, so the replay does not count on that stretch.
 *
 * Read-only: public market data, and Kalshi's stream under a key that needs no trading
 * permission. Nothing here can place an order.
 */

import { timingSafeEqual } from "node:crypto";
import { mkdirSync, statfsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { PolledBooks, type BookTick, type PriceSource } from "./bookWatch";
import { newCryptocomCache, readBoard, type BoardHealth } from "./boardRead";
import { BoardThread, type BoardAnswer } from "./boardThread";
import { cryptocomFeeFromEnv, type CryptocomCache, type CryptocomFee } from "./cryptocom";
import { renderPlayHtml } from "./playHtml";
import { PlayRecorder } from "./playRecorder";
import { PLAY_PATHS, PlayPages, playContractsOf, playFromEnv, type PlayContract, type PlaySettings } from "./playService";
import type { PlaySource } from "./playSources";
import type { PolyUsMarkets } from "./readers";
import { VENUES, type Game } from "./types";

export const KEEPER_BOARD_EVERY_MS = 60_000;
export const KEEPER_HORIZON_MS = 12 * 3_600_000;
export const KEEPER_BACK_MS = 12 * 3_600_000;
export const KEEPER_MAINTAIN_EVERY_MS = 10 * 60_000;
export const KEEPER_STALL_CHECK_MS = 250;
/** a timer this late is a stretch nothing was read in */
export const KEEPER_STALL_MS = 1_000;

/** The board's thread as the keeper uses it. */
export interface BoardReader {
  read(nowMs: number): Promise<BoardAnswer>;
  stop(): Promise<void>;
  health(): Record<string, unknown>;
}

export interface PlayKeeperOptions {
  /** the record is kept under <dataDir>/play */
  dataDir: string;
  play: PlaySettings & { fetchImpl?: typeof fetch; sources?: PlaySource[] };
  cryptocomFee: CryptocomFee;
  boardEveryMs?: number;
  horizonMs?: number;
  backMs?: number;
  /** the ceiling on each source of a board read */
  deadlineMs?: number;
  maintainEveryMs?: number;
  /** Crypto.com's books: how often, or the feed itself; null reads none */
  cryptocom?: { everyMs?: number; source?: PriceSource | null };
  log?: (line: string) => void;
  now?: () => number;
  /** test seam: one read of the board made on this thread, which also fills in Crypto.com's two symbols of each event */
  board?: (nowMs: number, health: BoardHealth, cache: CryptocomCache) => Promise<Game[]>;
  /** the board's thread; null reads the board on this thread every time, as does `board` given without it */
  thread?: BoardReader | null;
}

const isFsError = (err: unknown): boolean => typeof (err as NodeJS.ErrnoException)?.code === "string";

export class PlayKeeper {
  readonly recorder: PlayRecorder;
  readonly pages: PlayPages;
  private readonly books: PriceSource | null;
  private readonly cryptocomCache = newCryptocomCache();
  private readonly dir: string;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  private readonly boardEveryMs: number;
  private readonly maintainEveryMs: number;
  private readonly board: (nowMs: number, health: BoardHealth, cache: CryptocomCache) => Promise<Game[]>;
  private readonly thread: BoardReader | null;
  /** each game's market on Polymarket US as the board's read last found it */
  private polyUsMarkets: PolyUsMarkets = new Map();
  private boardReadHere = "";
  private contracts = new Map<string, PlayContract>();
  private timer: NodeJS.Timeout | null = null;
  private stallTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private started = false;
  private readonly startedAt: number;
  private cycles = 0;
  private lastBoardAt = 0;
  private lastBoardMs = 0;
  private lastGames = 0;
  private boardHealth: BoardHealth = {};
  private lastError = "";
  private lastMaintainAt = 0;
  private maintaining = false;
  private stalls = { count: 0, longestMs: 0, lastAt: 0 };
  private diskFailure: { what: string; at: string; reason: string; count: number } | null = null;

  constructor(opts: PlayKeeperOptions) {
    this.log = opts.log ?? ((line) => console.log(line));
    this.now = opts.now ?? Date.now;
    this.startedAt = this.now();
    this.dir = join(opts.dataDir, "play");
    this.boardEveryMs = Math.max(5_000, opts.boardEveryMs ?? KEEPER_BOARD_EVERY_MS);
    this.maintainEveryMs = Math.max(60_000, opts.maintainEveryMs ?? KEEPER_MAINTAIN_EVERY_MS);
    const horizonMs = opts.horizonMs ?? KEEPER_HORIZON_MS;
    const backMs = opts.backMs ?? KEEPER_BACK_MS;
    const deadlineMs = opts.deadlineMs ?? 45_000;
    const settings = { horizonMs, backMs, deadlineMs, cryptocomFee: opts.cryptocomFee };
    const here = opts.board ?? ((nowMs: number, health: BoardHealth, cache: CryptocomCache): Promise<Game[]> => readBoard({ nowMs, ...settings, cryptocomCache: cache, polyUsMarkets: this.polyUsMarkets, listingsOnly: true }, health));
    // each source may take its whole ceiling, Kalshi first and then the others side by side
    this.thread = opts.thread !== undefined ? opts.thread : opts.board ? null : new BoardThread({ settings, timeoutMs: 2 * deadlineMs + 30_000, log: this.log });
    const thread = this.thread;
    this.board = thread
      ? async (nowMs, health, cache) => {
          let answer: BoardAnswer;
          try {
            answer = await thread.read(nowMs);
          } catch (err) {
            if (this.stopped) throw err;
            this.boardReadHere = String((err as Error)?.message ?? err).slice(0, 200);
            this.log(`[play-keeper] ${this.boardReadHere}; the board is read on the recorder's own thread this once`);
            return here(nowMs, health, cache);
          }
          this.boardReadHere = "";
          Object.assign(health, answer.health);
          if (!answer.games) throw new Error(answer.error ?? "the board's thread gave no games");
          for (const [event, pair] of answer.pairs) cache.pairs.set(event, pair);
          this.polyUsMarkets = new Map(answer.polyUsMarkets);
          return answer.games;
        }
      : here;
    this.recorder = new PlayRecorder({
      dir: this.dir,
      guard: (what, write) => this.guard(what, write),
      log: this.log,
      now: this.now,
      polyUsMarketOf: (key) => this.polyUsMarkets.get(key)?.found?.market,
      ...opts.play,
    });
    this.books = opts.cryptocom?.source === undefined ? new PolledBooks({ everyMs: opts.cryptocom?.everyMs ?? 1_000, fetchImpl: opts.play.fetchImpl }) : opts.cryptocom.source;
    this.pages = new PlayPages(this.recorder, () => (this.books ? { cryptocom: this.books.health() } : {}));
  }

  /** One write to the disk: a filesystem failure is remembered for /healthz and false returned; any other error is the caller's. */
  private guard(what: string, write: () => void): boolean {
    try {
      write();
    } catch (err) {
      if (!isFsError(err)) throw err;
      const e = err as NodeJS.ErrnoException;
      this.diskFailure = { what, at: new Date(this.now()).toISOString(), reason: `${e.code}: ${String(e.message).slice(0, 120)}`, count: (this.diskFailure?.count ?? 0) + 1 };
      return false;
    }
    return true;
  }

  /** One read of the board, and the games about to be played given to the recorder. Never throws. */
  async cycle(nowMs = this.now()): Promise<void> {
    const health: BoardHealth = {};
    const t0 = Date.now();
    try {
      const games = await this.board(nowMs, health, this.cryptocomCache);
      this.boardHealth = health;
      this.lastBoardMs = Date.now() - t0;
      this.lastGames = games.length;
      // Kalshi's games are the list: with Kalshi not answering there is no list, and the games being read are read on
      if (games.length || health.kalshi?.ok !== false) {
        this.lastBoardAt = nowMs;
        this.recorder.watch(games, nowMs);
        this.contracts = playContractsOf(this.recorder.games(), (event) => this.cryptocomCache.pairs.get(event), this.contracts);
        this.books?.watch(this.contracts.keys());
      }
      this.lastError = "";
    } catch (err) {
      this.lastError = `board: ${String((err as Error)?.message ?? err).slice(0, 160)}`;
      this.log(`[play-keeper] ${this.lastError}`);
    }
    this.cycles += 1;
    if (nowMs - this.lastMaintainAt >= this.maintainEveryMs && !this.maintaining) {
      this.lastMaintainAt = nowMs;
      this.maintaining = true;
      void this.recorder.maintain(nowMs).finally(() => {
        this.maintaining = false;
      });
    }
  }

  private onTick(tick: BookTick): void {
    const c = this.contracts.get(tick.symbol);
    if (c) this.recorder.tick("cryptocom", c.key, c.side, tick);
  }

  /** The process did nothing for `lateMs` up to `nowMs`: every venue's book of every game being read is unknown over it. */
  stalled(nowMs: number, lateMs: number): void {
    this.stalls = { count: this.stalls.count + 1, longestMs: Math.max(this.stalls.longestMs, lateMs), lastAt: nowMs };
    const why = `this recorder did nothing for ${(lateMs / 1000).toFixed(1)}s`;
    for (const g of this.recorder.games()) for (const venue of VENUES) if (g.listings.some((l) => l.venue === venue)) this.recorder.record.hole(venue, g.key, nowMs - lateMs, why);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.guard("play", () => mkdirSync(this.dir, { recursive: true }));
    this.recorder.start();
    this.books?.start((tick) => this.onTick(tick));
    let due = Date.now() + KEEPER_STALL_CHECK_MS;
    this.stallTimer = setInterval(() => {
      const at = Date.now();
      const late = at - due;
      due = at + KEEPER_STALL_CHECK_MS;
      if (late >= KEEPER_STALL_MS) this.stalled(at, late);
    }, KEEPER_STALL_CHECK_MS);
    this.stallTimer.unref();
    const loop = async (): Promise<void> => {
      if (this.stopped) return;
      await this.cycle();
      if (this.stopped) return;
      this.timer = setTimeout(() => void loop(), this.boardEveryMs);
    };
    void loop();
  }

  /** Stop reading and put every line still waiting on the disk. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.stallTimer) clearInterval(this.stallTimer);
    this.timer = null;
    this.stallTimer = null;
    this.books?.stop();
    this.recorder.stop();
    void this.thread?.stop().catch(() => {});
  }

  /**
   * One word for whether the record is being kept, then why:
   *   starting   the board has not been read yet
   *   keeping    games are being read
   *   idle       the board is read and no game is in its window
   *   blind      the board has not been read for five minutes: games already being read are
   *              read on, new ones are not being found
   *   failing    the disk is refusing writes
   */
  state(nowMs = this.now(), play: Record<string, unknown> = this.recorder.health()): { state: "starting" | "keeping" | "idle" | "blind" | "failing"; why: string } {
    const reading = Number(play.gamesBeingRead ?? 0);
    if (this.diskFailure && nowMs - Date.parse(this.diskFailure.at) < 5 * 60_000) return { state: "failing", why: `the disk refused a write (${this.diskFailure.what}: ${this.diskFailure.reason})` };
    if (play.stoppedForTheDay) return { state: "failing", why: "the day's writing limit is reached (SPORTS_PLAY_MAX_MB_A_DAY): nothing more is written until midnight UTC" };
    if (!this.lastBoardAt) return nowMs - this.startedAt < 3 * 60_000 ? { state: "starting", why: "the board has not been read yet" } : { state: "blind", why: `the board has not been read since the start${this.lastError ? ` (${this.lastError})` : this.boardHealth.kalshi?.detail ? ` (Kalshi: ${this.boardHealth.kalshi.detail})` : ""}` };
    const ageMs = nowMs - this.lastBoardAt;
    if (ageMs > 5 * 60_000) return { state: "blind", why: `the board was last read ${Math.round(ageMs / 60_000)} minutes ago${this.boardHealth.kalshi?.detail ? ` (Kalshi: ${this.boardHealth.kalshi.detail})` : ""}; ${reading} game${reading === 1 ? " is" : "s are"} still being read` };
    return reading ? { state: "keeping", why: `${reading} game${reading === 1 ? "" : "s"} being read` } : { state: "idle", why: "no game is within its window" };
  }

  health(nowMs = this.now()): Record<string, unknown> {
    let disk: Record<string, unknown> | undefined;
    try {
      const fs = statfsSync(this.dir);
      const gb = (blocks: number): number => Math.round(((blocks * fs.bsize) / 1_073_741_824) * 100) / 100;
      disk = { totalGb: gb(fs.blocks), freeGb: gb(fs.bavail) };
    } catch {
      // not made yet, or not a disk that says
    }
    const play = this.recorder.health();
    return {
      ...this.state(nowMs, play),
      board: {
        lastReadAt: this.lastBoardAt ? new Date(this.lastBoardAt).toISOString() : null,
        everySec: this.boardEveryMs / 1000,
        tookMs: this.lastBoardMs,
        games: this.lastGames,
        reads: this.cycles,
        readOn: !this.thread ? "the recorder's own thread" : this.boardReadHere ? `the recorder's own thread, the last time (${this.boardReadHere})` : "a thread of its own",
        ...(this.thread ? { thread: this.thread.health() } : {}),
        sources: this.boardHealth,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
      play: { ...play, feeds: { ...((play.feeds ?? {}) as Record<string, unknown>), ...(this.books ? { cryptocom: this.books.health() } : {}) } },
      stalls: this.stalls.count ? { count: this.stalls.count, longestMs: this.stalls.longestMs, lastAt: new Date(this.stalls.lastAt).toISOString() } : { count: 0 },
      ...(disk ? { disk } : {}),
      ...(this.diskFailure ? { diskFailure: this.diskFailure } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// the service: its settings and what it answers
// ---------------------------------------------------------------------------

export const KEEPER_KEY_MIN = 24;

export interface PlayKeeperConfig {
  dataDir: string;
  /** what opens the page and the record's routes; "" shuts them */
  key: string;
  keyNote: string | null;
  boardEveryMs: number;
  cryptocomEveryMs: number;
  maxRssMb: number;
  play: PlaySettings;
  cryptocomFee: CryptocomFee;
}

/**
 * The recorder's settings as the environment gives them.
 *   PLAY_RECORDER_DIR            where the record is kept, under play/ (default /var/data)
 *   PLAY_RECORDER_KEY            what opens /play and /api/play*; unset or under 24 characters, they are shut
 *   PLAY_RECORDER_BOARD_SEC      between reads of the board (default 60)
 *   PLAY_RECORDER_CRYPTOCOM_SEC  between reads of Crypto.com's books (default 1, the least)
 *   PLAY_RECORDER_MAX_RSS_MB     memory at which the recorder writes what it holds and stops, to be started again (default 440)
 * and the recorder's own: SPORTS_PLAY_*, KALSHI_API_KEY_ID with KALSHI_PRIVATE_KEY_PEM, and
 * PLAY_ARCHIVE_* (playService.ts, playArchive.ts). SPORTS_PLAY=off is not honoured here: this
 * service is the recorder.
 */
export function playKeeperConfig(env: NodeJS.ProcessEnv = process.env): PlayKeeperConfig {
  const positive = (v: string | undefined, fallback: number): number => (Number(v) > 0 ? Number(v) : fallback);
  const key = (env.PLAY_RECORDER_KEY ?? "").trim();
  const play = playFromEnv({ ...env, SPORTS_PLAY: "on" });
  if (!play) throw new Error("the play record's settings could not be read");
  return {
    dataDir: (env.PLAY_RECORDER_DIR ?? "").trim() || "/var/data",
    key: key.length >= KEEPER_KEY_MIN ? key : "",
    keyNote: key.length >= KEEPER_KEY_MIN ? null : key ? `PLAY_RECORDER_KEY is under ${KEEPER_KEY_MIN} characters: the page and the record's routes are shut` : "PLAY_RECORDER_KEY is not set: the page and the record's routes are shut",
    boardEveryMs: positive(env.PLAY_RECORDER_BOARD_SEC, KEEPER_BOARD_EVERY_MS / 1000) * 1000,
    cryptocomEveryMs: positive(env.PLAY_RECORDER_CRYPTOCOM_SEC, 1) * 1000,
    maxRssMb: positive(env.PLAY_RECORDER_MAX_RSS_MB, 440),
    play,
    cryptocomFee: cryptocomFeeFromEnv(env),
  };
}

const same = (given: string, key: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
};

const HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

/**
 * Answer one request of the recorder's service. /healthz is open and never carries a key.
 * Everything else needs the key, as ?k= or in the x-play-key header, and is a plain 404
 * without it:
 *   /play                the page: what is being read, who moves first, how long gaps live,
 *                        what a stale price is worth
 *   /api/play            the games on file      /api/play/game?key=     one game replayed
 *   /api/play/summary    every game together    /api/play/file?key=     a game's own file
 */
export function playKeeperRoute(keeper: PlayKeeper, config: Pick<PlayKeeperConfig, "key" | "keyNote">, req: Pick<IncomingMessage, "url" | "method" | "headers">, res: ServerResponse, more: () => Record<string, unknown> = () => ({})): void {
  const send = (status: number, type: string, body: string): void => {
    res.writeHead(status, { "content-type": `${type}; charset=utf-8`, ...HEADERS });
    res.end(body);
  };
  let url: URL | null = null;
  try {
    // "//x" reads as a host, not a path: nothing here answers it
    if (!(req.url ?? "").startsWith("//")) url = new URL(req.url ?? "", "http://localhost");
  } catch {
    // an address that is not a path
  }
  if (!url) return send(400, "text/plain", "bad request");
  if (req.method !== "GET" && req.method !== "HEAD") return send(405, "text/plain", "method not allowed");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/healthz") return send(200, "application/json", JSON.stringify({ ok: true, service: "play-recorder", ...keeper.health(), routes: config.key ? "open to the key" : `shut: ${config.keyNote}`, ...more() }));
  // A key Render makes may hold "+", which a query reads as a space: the key is also taken as it was typed.
  const header = req.headers["x-play-key"];
  const typed = /[?&]k=([^&]*)/.exec(url.search)?.[1];
  let asTyped = "";
  try {
    asTyped = typed ? decodeURIComponent(typed) : "";
  } catch {
    // not a key
  }
  const given = [url.searchParams.get("k") ?? "", asTyped, typeof header === "string" ? header : ""];
  if (!config.key || !given.some((g) => g && same(g, config.key))) return send(404, "text/plain", "not found");
  if ((PLAY_PATHS as readonly string[]).includes(path) && keeper.pages.serve(res, path, url)) return;
  if (path === "/play" || path === "/") {
    void keeper.pages.page(url, { base: "", key: config.key, nav: "" }).then(
      (view) => ("error" in view ? send(view.error.startsWith("days") ? 400 : 404, "text/plain", view.error) : send(200, "text/html", renderPlayHtml(view))),
      (err) => send(500, "text/plain", `the page could not be built: ${String((err as Error)?.message ?? err).slice(0, 160)}`),
    );
    return;
  }
  send(404, "text/plain", "not found");
}
