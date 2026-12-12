/**
 * THE PLAY RECORD, KEPT ALONE: the recorder of playRecorder.ts with nothing beside it, for a
 * machine of its own near the venues (scripts/sportsPlayRecorderService.ts).
 *
 * Why alone. Inside the sports collector the recorder shares one process with the board, the
 * replays and every page: a restart of any of it is a hole in every game being played, and a
 * second of the board's work is a second every venue's read is stamped late. Here the process
 * does these things and no more:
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
 *      (playArchive.ts), and removes a file past its days once the archive holds it;
 *   4. in the same pass it asks for a card of each game that is over and has none
 *      (playCard.ts), which the scorecard is added up from. The asking is all that is done
 *      here: the card is made on the replay's thread, a few games a pass, and only when a
 *      look at the folder says there is a game to card.
 *
 * And one thing with what it reads: each gap between two venues and each stale price is found
 * as the reading that makes it arrives, and handed on at once to whoever is listening
 * (playLive.ts, playStream.ts). That is worked on this thread, inside the call that brings
 * the reading: microseconds, and nothing waits on it. What was sent is written into the
 * game's record, and graded afterwards with the rest.
 *
 * The board is read back twelve hours as well as forward: a game of yesterday's Eastern date
 * that Kalshi still has open is one being played past midnight, and after a restart it is
 * taken up again from the board. For a league with a time ahead (SPORTS_PLAY_AHEAD_HOURS,
 * playRecorder.ts) it is read that much further forward, for that league alone: the other
 * leagues' games are found as before. A game in its time ahead is not one being read: it is
 * not in the count the state is made from, its Crypto.com contracts are not read, and the
 * replay's work is not refused for it.
 *
 * The page and the record's data are worked from the files on a third thread (playThread.ts),
 * started by the first request and ended five minutes after the last: replaying an evening's
 * games is seconds of work, and opening the page during a game must not cost the record those
 * seconds. Should that thread fail while games are being read, or the process be too close to
 * the memory at which it is started again for the thread to be begun, the request is refused
 * and not worked here.
 *
 * It also listens for its own stalls. A timer fires twenty times a second; two fires 300 ms
 * or more apart mean nothing was read or stamped in between, and the recorder writes that
 * into the record (PlayRecorder.stalled): a hole in every book that is heard on a stream, and
 * past a second in every book.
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
import { PLAY_CARD_PATHS, listCardFiles, type CardsBuilt } from "./playCard";
import { renderPlayCardHtml } from "./playCardHtml";
import { renderPlayHtml } from "./playHtml";
import { FAIR_WAYS, fairWayFrom, fairWeightsFrom } from "./playFair";
import { PLAY_MIN_USD, PLAY_TRADABLE, type LiveSends } from "./playLive";
import { PLAY_CLOSED_AFTER_MS, listPlayFiles } from "./playRecord";
import { PLAY_AHEAD_MAX_MS, PlayRecorder } from "./playRecorder";
import { PLAY_HEDGE_PATHS, PLAY_LIVE_PATHS, PLAY_PATHS, PlayPages, playContractsOf, playFromEnv, type PlayContract, type PlayReplayer, type PlaySettings } from "./playService";
import { PlayThread } from "./playThread";
import type { PlaySource } from "./playSources";
import type { PolyUsMarkets } from "./readers";
import { VENUES, type Game, type Venue } from "./types";

export const KEEPER_BOARD_EVERY_MS = 60_000;
export const KEEPER_HORIZON_MS = 12 * 3_600_000;
export const KEEPER_BACK_MS = 12 * 3_600_000;
/**
 * For a league read from hours before its start (the recorder's time ahead), the board is
 * read this much further ahead than those hours. The board takes a game by the Eastern date
 * in Kalshi's ticker, counted from 17:00 UTC of it, and a game may start hours before that
 * (one played in Europe) or half a day after.
 */
export const KEEPER_AHEAD_MARGIN_MS = 6 * 3_600_000;

/**
 * How far ahead the board is read for each league that has a time ahead: that time and the
 * margin above, and never less than the board's own horizon. A league with none is not named,
 * and is read as far ahead as it always was.
 */
export function keeperHorizonsOf(aheadMs: Record<string, number> | undefined, horizonMs: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [league, ms] of Object.entries(aheadMs ?? {})) {
    if (Number.isFinite(ms) && ms > 0) out[league.toLowerCase()] = Math.max(horizonMs, Math.min(PLAY_AHEAD_MAX_MS, ms) + KEEPER_AHEAD_MARGIN_MS);
  }
  return out;
}
export const KEEPER_MAINTAIN_EVERY_MS = 10 * 60_000;
export const KEEPER_STALL_CHECK_MS = 50;
/** two fires of the timer this far apart are a stretch nothing was read in */
export const KEEPER_STALL_MS = 300;

/** The board's thread as the keeper uses it. */
export interface BoardReader {
  read(nowMs: number): Promise<BoardAnswer>;
  stop(): Promise<void>;
  health(): Record<string, unknown>;
}

/** The replay's thread as the keeper uses it. */
export interface ReplayReader extends PlayReplayer {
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
  /** the replay's thread; null works the page and the record's data on this thread, as does `board` given without it */
  replay?: ReplayReader | null;
  /** megabytes at which the service stops itself to be started again: the replay's thread is not started close to it */
  maxRssMb?: number;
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
  private readonly replay: ReplayReader | null;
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
  /** the last pass of making cards: when, what the folder held then, what was answered, and what went wrong in words */
  private cards: { at: number; seen: string; last: CardsBuilt | null; failure: string; passes: number } = { at: 0, seen: "", last: null, failure: "", passes: 0 };
  private cardsSeen: { at: number; onFile: number; latest: { game: string; at: string } | null } | null = null;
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
    // a league read from hours before its start is looked for that much further ahead; the rest as before
    const horizonMsOf = keeperHorizonsOf(opts.play.aheadMs, horizonMs);
    const settings = { horizonMs, backMs, deadlineMs, cryptocomFee: opts.cryptocomFee, ...(Object.keys(horizonMsOf).length ? { horizonMsOf } : {}) };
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
    this.replay = opts.replay !== undefined ? opts.replay : opts.board ? null : new PlayThread({ dir: this.dir, maxRssMb: opts.maxRssMb, log: this.log });
    this.pages = new PlayPages(this.recorder, () => (this.books ? { cryptocom: this.books.health() } : {}), this.replay);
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
      void this.recorder
        .maintain(nowMs)
        .then(() => this.cardsPass(nowMs))
        .finally(() => {
          this.maintaining = false;
        });
    }
  }

  /**
   * A card for each game that is over and has none (playCard.ts), a few a pass. All that is
   * done on this thread is one listing of the folder and the asking: the replay of a game is
   * worked where the page's is. The thread is not woken when the folder holds nothing new to
   * card, and with no thread to ask, nothing is made while a game is being read: the
   * scorecard makes what is missing when it is asked for. Never throws.
   */
  private async cardsPass(nowMs: number): Promise<void> {
    try {
      const over = listPlayFiles(this.dir).filter((f) => !this.recorder.watchingFile(f.name));
      // a game not yet said to be over becomes so once its file is an hour old: that is a change too
      const seen = over.map((f) => `${f.name}:${f.bytes}:${f.mtimeMs}:${nowMs - f.mtimeMs >= PLAY_CLOSED_AFTER_MS ? 1 : 0}`).join(",");
      if (!over.length || (seen === this.cards.seen && !this.cards.failure && !this.cards.last?.waiting)) return;
      const reading = this.recorder.games().length;
      if (!this.replay && reading) {
        this.cards.failure = `no card was made at the last pass: there is no thread to make it on while ${reading === 1 ? "a game is" : `${reading} games are`} being read`;
        return;
      }
      const r = await this.pages.request(PLAY_CARD_PATHS.build, new URLSearchParams(), nowMs);
      this.cards.at = nowMs;
      this.cards.passes += 1;
      this.cardsSeen = null;
      if (r.status !== 200 || r.body.ok !== true) {
        this.cards.failure = `the last pass was refused: ${String(r.body.error ?? r.status).slice(0, 200)}`;
        return;
      }
      const made = r.body as unknown as CardsBuilt;
      this.cards = { ...this.cards, seen, last: made, failure: "" };
      if (made.built.length) this.log(`[play-keeper] scorecard: ${made.built.length} card${made.built.length === 1 ? "" : "s"} made (${made.built.map((b) => `${b.game} ${b.tookMs} ms`).join(", ")}), ${made.onFile} on file${made.waiting ? `, ${made.waiting} still to make` : ""}`);
      for (const said of made.failures) this.log(`[play-keeper] scorecard: no card for ${said}`);
    } catch (err) {
      this.cards.failure = `the last pass failed: ${String((err as Error)?.message ?? err).slice(0, 160)}`;
      this.log(`[play-keeper] scorecard: ${this.cards.failure}`);
    }
  }

  /** The cards as /healthz tells them: how many are on file, the latest, and any failure in words. The folder is listed for it at most once in ten seconds. */
  private cardsHealth(nowMs: number): Record<string, unknown> {
    if (!this.cardsSeen || Math.abs(nowMs - this.cardsSeen.at) >= 10_000) {
      try {
        const files = listCardFiles(this.dir);
        this.cardsSeen = { at: nowMs, onFile: files.length, latest: files.length ? { game: files[0].name, at: new Date(files[0].mtimeMs).toISOString() } : null };
      } catch (err) {
        return { failure: `the cards' folder could not be read: ${String((err as Error)?.message ?? err).slice(0, 160)}` };
      }
    }
    const last = this.cards.last;
    const failures = [this.cards.failure, ...(last?.failures.length ? [`${last.failures.length} ${last.failures.length === 1 ? "game" : "games"} could not be given a card: ${last.failures.slice(0, 3).join("; ")}`] : [])].filter(Boolean);
    return {
      onFile: this.cardsSeen.onFile,
      latest: this.cardsSeen.latest,
      lastPassAt: this.cards.at ? new Date(this.cards.at).toISOString() : null,
      passes: this.cards.passes,
      ...(last ? { madeAtLastPass: last.built.length, stillToMake: last.waiting } : {}),
      ...(failures.length ? { failure: failures.join(". ") } : {}),
    };
  }

  private onTick(tick: BookTick): void {
    const c = this.contracts.get(tick.symbol);
    if (c) this.recorder.tick("cryptocom", c.key, c.side, tick);
  }

  /** The process did nothing for `lateMs` up to `nowMs`: counted, and written into the record of every game being read. */
  stalled(nowMs: number, lateMs: number): void {
    this.stalls = { count: this.stalls.count + 1, longestMs: Math.max(this.stalls.longestMs, lateMs), lastAt: nowMs };
    this.recorder.stalled(nowMs, lateMs);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.guard("play", () => mkdirSync(this.dir, { recursive: true }));
    this.recorder.start();
    this.books?.start((tick) => this.onTick(tick));
    let last = Date.now();
    this.stallTimer = setInterval(() => {
      const at = Date.now();
      const gap = at - last;
      last = at;
      // the pause began some time after the last fire: from there on nothing is known to have been read
      if (gap >= KEEPER_STALL_MS) this.stalled(at, gap);
      else this.recorder.steady();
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
    this.pages.stream?.stop();
    void this.thread?.stop().catch(() => {});
    void this.replay?.stop().catch(() => {});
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
    const ahead = Number(play.gamesAhead ?? 0);
    const more = ahead ? `; ${ahead} more ${ahead === 1 ? "is" : "are"} in ${ahead === 1 ? "its" : "their"} time ahead` : "";
    if (this.diskFailure && nowMs - Date.parse(this.diskFailure.at) < 5 * 60_000) return { state: "failing", why: `the disk refused a write (${this.diskFailure.what}: ${this.diskFailure.reason})` };
    if (play.stoppedForTheDay) return { state: "failing", why: "the day's writing limit is reached (SPORTS_PLAY_MAX_MB_A_DAY): nothing more is written until midnight UTC" };
    if (!this.lastBoardAt) return nowMs - this.startedAt < 3 * 60_000 ? { state: "starting", why: "the board has not been read yet" } : { state: "blind", why: `the board has not been read since the start${this.lastError ? ` (${this.lastError})` : this.boardHealth.kalshi?.detail ? ` (Kalshi: ${this.boardHealth.kalshi.detail})` : ""}` };
    const ageMs = nowMs - this.lastBoardAt;
    if (ageMs > 5 * 60_000) return { state: "blind", why: `the board was last read ${Math.round(ageMs / 60_000)} minutes ago${this.boardHealth.kalshi?.detail ? ` (Kalshi: ${this.boardHealth.kalshi.detail})` : ""}; ${reading} game${reading === 1 ? " is" : "s are"} still being read` };
    return reading ? { state: "keeping", why: `${reading} game${reading === 1 ? "" : "s"} being read${more}` } : { state: "idle", why: `no game is within its window${more}` };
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
      live: this.recorder.live && this.pages.stream ? { ...this.recorder.live.health(), stream: this.pages.stream.health() } : "off (PLAY_RECORDER_LIVE)",
      replay: this.replay ? { workedOn: "a thread of its own", ...this.replay.health() } : { workedOn: "the recorder's own thread" },
      cards: this.cardsHealth(nowMs),
      stalls: { countedFromMs: KEEPER_STALL_MS, count: this.stalls.count, ...(this.stalls.count ? { longestMs: this.stalls.longestMs, lastAt: new Date(this.stalls.lastAt).toISOString() } : {}) },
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
  /** what opens the live state and stream and nothing else; "" when there is none */
  signalsKey: string;
  signalsKeyNote: string | null;
  /** what is wrong with PLAY_TRADABLE_VENUES or PLAY_SIGNAL_MIN_USD as set, when something is; the engine's own are used for that one */
  liveNote: string | null;
  boardEveryMs: number;
  cryptocomEveryMs: number;
  maxRssMb: number;
  play: PlaySettings;
  cryptocomFee: CryptocomFee;
}

/** What the live engine sends for, as PLAY_TRADABLE_VENUES, PLAY_SIGNAL_MIN_USD, PLAY_FAIR and PLAY_FAIR_WEIGHTS give it; what cannot be read is said and the engine's own is used. */
export function liveSendsFrom(env: NodeJS.ProcessEnv = process.env): LiveSends & { note: string | null } {
  const notes: string[] = [];
  let tradable: Venue[] = [...PLAY_TRADABLE];
  const named = (env.PLAY_TRADABLE_VENUES ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (named.length) {
    const known = VENUES.filter((v) => named.includes(v));
    const unknown = named.filter((x) => !(VENUES as readonly string[]).includes(x));
    if (unknown.length) notes.push(`PLAY_TRADABLE_VENUES: ${unknown.map((x) => `"${x.slice(0, 20)}"`).join(", ")} ${unknown.length === 1 ? "is" : "are"} not of ${VENUES.join(", ")}`);
    if (known.length) tradable = known;
    else notes.push(`no venue of it could be read: ${tradable.join(", ")} ${tradable.length === 1 ? "is" : "are"} used`);
  }
  let minUsd = PLAY_MIN_USD;
  const least = (env.PLAY_SIGNAL_MIN_USD ?? "").trim();
  if (least) {
    const n = Number(least);
    if (Number.isFinite(n) && n >= 0 && n <= 1_000_000) minUsd = n;
    else notes.push(`PLAY_SIGNAL_MIN_USD must be a number of dollars from 0 to 1000000: ${PLAY_MIN_USD} is used`);
  }
  // the fair price an offer is set against: the others' middle unless another way is named, and named rightly
  let fair: LiveSends["fair"];
  const way = fairWayFrom(env.PLAY_FAIR);
  if (way === null) notes.push(`PLAY_FAIR must be one of ${FAIR_WAYS.join(", ")}: median is used`);
  else if (way === "weights") {
    const weights = (env.PLAY_FAIR_WEIGHTS ?? "").trim() ? fairWeightsFrom(env.PLAY_FAIR_WEIGHTS) : null;
    if (weights && Object.values(weights).some((w) => (w as number) > 0)) fair = { way, weights };
    else notes.push("PLAY_FAIR is weights and PLAY_FAIR_WEIGHTS does not read as venue:weight with commas between (kalshi:3,novig:1): median is used");
  } else if (way !== "median") fair = { way };
  return { tradable, minUsd, ...(fair ? { fair } : {}), note: notes.length ? notes.join("; ") : null };
}

/**
 * The recorder's settings as the environment gives them.
 *   PLAY_RECORDER_DIR            where the record is kept, under play/ (default /var/data)
 *   PLAY_RECORDER_KEY            what opens /play and /api/play*; unset or under 24 characters, they are shut
 *   PLAY_RECORDER_BOARD_SEC      between reads of the board (default 60)
 *   PLAY_RECORDER_CRYPTOCOM_SEC  between reads of Crypto.com's books (default 1, the least)
 *   PLAY_RECORDER_MAX_RSS_MB     memory at which the recorder writes what it holds and stops, to be started again (default 440)
 *   PLAY_RECORDER_LIVE           gaps and stale prices are found as the readings arrive and handed on at
 *                                /api/play/stream and /api/play/live, unless 0, off, false or no
 *   PLAY_SIGNALS_KEY             a second key, 24 characters or more, that opens those two addresses and
 *                                nothing else: for a listener that should have the signals and not the files
 *   PLAY_TRADABLE_VENUES         the venues an order can be placed on, by name and with commas between
 *                                (default kalshi,polymarket_us). A signal or a gap is sent for these alone;
 *                                every venue read still goes into the middle
 *   PLAY_SIGNAL_MIN_USD          the least a signal or a gap must be worth to be sent: the dollars under the
 *                                middle of everything offered there (default 10; 0 sends every one)
 *   PLAY_FAIR                    how the fair price an offer is set against is made of the other venues'
 *                                middles (playFair.ts): median (the default, and what every game on file was
 *                                sent under), mean, tight, fresh, keen or weights. To be changed only on what
 *                                the record's test of them says
 *   PLAY_FAIR_WEIGHTS            for weights: each venue's weight by name, as kalshi:3,novig:1,prophetx:0
 * and the recorder's own: SPORTS_PLAY_*, KALSHI_API_KEY_ID with KALSHI_PRIVATE_KEY_PEM, and
 * PLAY_ARCHIVE_* (playService.ts, playArchive.ts). SPORTS_PLAY=off is not honoured here: this
 * service is the recorder.
 */
export function playKeeperConfig(env: NodeJS.ProcessEnv = process.env): PlayKeeperConfig {
  const positive = (v: string | undefined, fallback: number): number => (Number(v) > 0 ? Number(v) : fallback);
  const key = (env.PLAY_RECORDER_KEY ?? "").trim();
  const signalsKey = (env.PLAY_SIGNALS_KEY ?? "").trim();
  const play = playFromEnv({ ...env, SPORTS_PLAY: "on" });
  if (!play) throw new Error("the play record's settings could not be read");
  const sends = liveSendsFrom(env);
  play.live = /^(0|off|false|no)$/i.test((env.PLAY_RECORDER_LIVE ?? "").trim()) ? false : { tradable: sends.tradable, minUsd: sends.minUsd, ...(sends.fair ? { fair: sends.fair } : {}) };
  return {
    dataDir: (env.PLAY_RECORDER_DIR ?? "").trim() || "/var/data",
    key: key.length >= KEEPER_KEY_MIN ? key : "",
    keyNote: key.length >= KEEPER_KEY_MIN ? null : key ? `PLAY_RECORDER_KEY is under ${KEEPER_KEY_MIN} characters: the page and the record's routes are shut` : "PLAY_RECORDER_KEY is not set: the page and the record's routes are shut",
    signalsKey: signalsKey.length >= KEEPER_KEY_MIN && signalsKey !== key ? signalsKey : "",
    liveNote: sends.note,
    signalsKeyNote: !signalsKey ? null : signalsKey.length < KEEPER_KEY_MIN ? `PLAY_SIGNALS_KEY is under ${KEEPER_KEY_MIN} characters: it opens nothing` : signalsKey === key ? "PLAY_SIGNALS_KEY is the same as PLAY_RECORDER_KEY: it is not a second key" : null,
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
 *   /play/scorecard      the page of the finished games' cards added up (playCard.ts)
 *   /api/play/scorecard  the same as data, ?days= up to a season and ?league=
 *   /api/play/stream     gaps and stale prices as they open, pushed (playStream.ts)
 *   /api/play/live       the same state, asked for
 *   /api/play/hedge      the hedge of a position, worked on the books held now (playHedge.ts);
 *   /play/hedge          the same as a page with a form
 * The last four are also opened by the signals key, which opens nothing else.
 */
export function playKeeperRoute(keeper: PlayKeeper, config: Pick<PlayKeeperConfig, "key" | "keyNote"> & Partial<Pick<PlayKeeperConfig, "signalsKey" | "signalsKeyNote" | "liveNote">>, req: Pick<IncomingMessage, "url" | "method" | "headers">, res: ServerResponse, more: () => Record<string, unknown> = () => ({})): void {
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
  if (path === "/healthz") return send(200, "application/json", JSON.stringify({ ok: true, service: "play-recorder", ...keeper.health(), routes: config.key ? "open to the key" : `shut: ${config.keyNote}`, signalsKey: config.signalsKey ? "set: it opens the live state, the stream and the hedge only" : (config.signalsKeyNote ?? "not set: the live state, the stream and the hedge are opened by the recorder's key alone"), ...(config.liveNote ? { liveNote: config.liveNote } : {}), ...more() }));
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
  const opens = (key: string | undefined): boolean => Boolean(key) && given.some((g) => g && same(g, key as string));
  const live = (PLAY_LIVE_PATHS as readonly string[]).includes(path) || (PLAY_HEDGE_PATHS as readonly string[]).includes(path);
  if (!opens(config.key) && !(live && opens(config.signalsKey))) return send(404, "text/plain", "not found");
  if ((live || (PLAY_PATHS as readonly string[]).includes(path)) && keeper.pages.serve(res, path, url, req)) return;
  if (path === "/play" || path === "/") {
    void keeper.pages.page(url, { base: "", key: config.key, nav: "" }).then(
      (view) => ("error" in view ? send(view.error.startsWith("days") ? 400 : 404, "text/plain", view.error) : send(200, "text/html", renderPlayHtml(view))),
      (err) => send(500, "text/plain", `the page could not be built: ${String((err as Error)?.message ?? err).slice(0, 160)}`),
    );
    return;
  }
  if (path === "/play/scorecard") {
    void keeper.pages.scorecard(url, { base: "", key: config.key, nav: "" }).then(
      (view) => ("error" in view ? send(view.status, "text/plain", view.error) : send(200, "text/html", renderPlayCardHtml(view))),
      (err) => send(500, "text/plain", `the page could not be built: ${String((err as Error)?.message ?? err).slice(0, 160)}`),
    );
    return;
  }
  send(404, "text/plain", "not found");
}
