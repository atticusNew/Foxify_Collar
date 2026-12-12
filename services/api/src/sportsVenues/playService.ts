/**
 * THE PLAY RECORD, SERVED: its JSON, a game's own file and what its page shows, for whichever
 * host runs a recorder (the sports collector at /lockin/play, and the recorder that runs alone,
 * scripts/sportsPlayRecorderService.ts). The host has already checked its key.
 *
 * Also the recorder's settings as the environment gives them, so both hosts read the same ones.
 *
 * Read-only: nothing here can place an order.
 */

import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import { streamKeyFromEnv } from "../btcCurve/macro/stream";
import { opticFromEnv } from "./opticOdds";
import { polyUsStreamKeyFromEnv } from "./polyUsStream";
import { archiveFromEnv } from "./playArchive";
import { PLAY_CARD_PATHS } from "./playCard";
import type { PlayCardView } from "./playCardHtml";
import { HEDGE_LABEL, hedgeOf, hedgeRequestFrom, hedgeView, type HedgeHistory, type HedgePlan } from "./playHedge";
import { hedgeHistory } from "./playHedgeHistory";
import { renderHedgeHtml, type HedgeView } from "./playHedgeHtml";
import type { PlayView } from "./playHtml";
import type { LiveGap, LiveSignal } from "./playLive";
import { listPlayFiles, playFileKey, type PlayFile } from "./playRecord";
import { PLAY_AHEAD_MAX_MS, type PlayRecorder, type PlayRecorderOptions } from "./playRecorder";
import { PLAY_LIVE_PATHS, PlayStream } from "./playStream";
import { PLAY_CAPS, PLAY_LABEL, PlayWork, type PlayAnswer } from "./playWork";
import { LEAGUES } from "./readers";
import { SIDES, type Game, type Side } from "./types";

/** The play record's addresses under a mount: its JSON, the scorecard, and a game's own file. */
export const PLAY_PATHS = ["/api/play", "/api/play/game", "/api/play/summary", "/api/play/scorecard", "/api/play/file"] as const;
/** The hedge of a position, worked on the prices being read: its JSON and its page. Answered from memory, as the live state is. */
export const PLAY_HEDGE_PATHS = ["/api/play/hedge", "/play/hedge"] as const;
export { PLAY_CAPS, PLAY_LABEL, PLAY_LIVE_PATHS };

/** Somewhere else the replay is worked: the recorder's own thread is not held up by it (playThread.ts). */
export interface PlayReplayer {
  answer(path: string, params: URLSearchParams, nowMs: number): Promise<PlayAnswer>;
}

/** One Crypto.com contract of a game being read: which game, and which club's. */
export interface PlayContract {
  key: string;
  side: Side;
}

/**
 * Crypto.com's two contracts of each game the recorder is reading, by symbol, for the host's
 * book watch. `pairOf` is the venue's two symbols for an event as the board last learnt them;
 * a game the board has stopped listing keeps the symbols it had (`was`).
 */
export function playContractsOf(games: Game[], pairOf: (event: string) => Record<Side, string> | undefined, was: ReadonlyMap<string, PlayContract> = new Map()): Map<string, PlayContract> {
  const next = new Map<string, PlayContract>();
  for (const g of games) {
    const l = g.listings.find((x) => x.venue === "cryptocom");
    const pair = l ? pairOf(l.id) : undefined;
    if (pair) for (const side of SIDES) next.set(pair[side], { key: g.key, side });
    else if (l) for (const [symbol, c] of was) if (c.key === g.key) next.set(symbol, c);
  }
  return next;
}

const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

export class PlayPages {
  private readonly work: PlayWork | null;
  /** the live engine's stream; null when the record or the engine is off on this host */
  readonly stream: PlayStream | null;

  /**
   * `recorder` null: the record is off on this host. `moreFeeds`: reads the host makes for the
   * record by another road (Crypto.com's book), for the page's list of what is being read.
   * `elsewhere`: where the replay is worked, for a host that must not be held up by it; with
   * none it is worked here.
   */
  constructor(
    private readonly recorder: PlayRecorder | null,
    private readonly moreFeeds: () => Record<string, unknown> = () => ({}),
    private readonly elsewhere: PlayReplayer | null = null,
  ) {
    this.work = recorder ? new PlayWork(recorder.record.dir) : null;
    this.stream = recorder?.live ? new PlayStream(recorder.live) : null;
  }

  /** the season's reach rates for the hedge's rungs, read from the tables that ship with the code when first asked for; null when there are none */
  private history_: HedgeHistory | null | undefined;
  get history(): HedgeHistory | null {
    if (this.history_ === undefined) this.history_ = hedgeHistory();
    return this.history_;
  }
  set history(h: HedgeHistory | null) {
    this.history_ = h;
  }

  /**
   * The hedge of the position a request names (playHedge.ts hedgeRequestFrom), worked on the
   * books the live engine holds at this moment. Nothing is kept of the position.
   */
  hedge(params: URLSearchParams, nowMs = (this.recorder?.live?.now ?? Date.now)()): { status: number; error: string | null; plan: HedgePlan | null; game: HedgeView["game"] } {
    const live = this.recorder?.live;
    const no = (status: number, error: string) => ({ status, error, plan: null, game: null });
    if (!live) return no(404, "Live signals are off on this service (PLAY_RECORDER_LIVE): no book is held to work a hedge on.");
    const tradable = live.sends.tradable;
    const g = live.hedgeGame((params.get("key") ?? "").trim(), nowMs);
    const asked = hedgeRequestFrom(params, tradable, g ? { away: g.awayCode, home: g.homeCode } : undefined);
    if ("error" in asked) return no(400, asked.error);
    if (!g) return no(404, "That game is not being read now. The games that are: /api/play/live.");
    const history = this.history;
    const plan = hedgeOf({
      position: asked.position,
      books: g.books,
      fair: asked.fair ?? g.fair[asked.position.side],
      ...(history ? { reach: (priceCents: number, levelCents: number) => history.reach({ league: g.league, begun: g.begun, priceCents, levelCents }) } : {}),
      ...(asked.keeps ? { keeps: asked.keeps } : {}),
      canTie: g.league.toLowerCase() === "nfl",
    });
    return { status: 200, error: null, plan, game: { key: g.key, away: g.awayCode, home: g.homeCode, begun: g.begun } };
  }

  /**
   * The play record for a reader. `/api/play`: what is being recorded now and the games on
   * disk. `/api/play/game?key=`: one game's replay. `/api/play/summary?days=`: every game
   * written in the last `days` days added up. `jump`, `edge`, `signal` and `size` change the
   * rules of a replay (playReplay.ts). `/api/play/scorecard?days=&league=`: the stored cards of
   * the finished games added up (playCard.ts). Read-only.
   *
   * The scorecard, and the pass that makes cards, are told here which games are being read
   * (a card is for a game that is over) and which venues an order can be placed on: the
   * host's word, whatever the request said.
   *
   * With somewhere else to work a replay, it is worked there. Should that fail, it is worked
   * here only when no game is being read: a replay is seconds of work, and while games are
   * being played those are seconds of the record.
   */
  async request(path: string, params: URLSearchParams, nowMs = Date.now()): Promise<PlayAnswer> {
    const refuse = (status: number, error: string): PlayAnswer => ({ status, body: { ok: false, error } });
    const recorder = this.recorder;
    if (!recorder || !this.work) return refuse(404, "The play record is off on this service (SPORTS_PLAY).");
    if (path === "/api/play") {
      const row = (f: PlayFile) => ({ key: f.name, mb: Math.round((f.bytes / 1_048_576) * 100) / 100, gzipped: f.gz, lastWritten: new Date(f.mtimeMs).toISOString(), beingRead: recorder.watchingFile(f.name) });
      return { status: 200, body: { ok: true, label: PLAY_LABEL, recording: recorder.health(), games: listPlayFiles(recorder.record.dir).map(row) } };
    }
    if (path === PLAY_CARD_PATHS.scorecard || path === PLAY_CARD_PATHS.build) {
      params = new URLSearchParams(params);
      // a game in its time ahead is no more over than one being read: its file is being written
      params.set("open", recorder.writing().map((key) => playFileKey(key) ?? "").filter(Boolean).join(","));
      if (recorder.live) params.set("tradable", recorder.live.sends.tradable.join(","));
      else params.delete("tradable");
    }
    if (this.elsewhere) {
      try {
        return await this.elsewhere.answer(path, params, nowMs);
      } catch (err) {
        const why = String((err as Error)?.message ?? err).slice(0, 160);
        const reading = recorder.games().length;
        if (reading) return refuse(503, `The replay could not be worked (${why}). It is not worked on the recorder's own thread while ${reading === 1 ? "a game is" : `${reading} games are`} being read; ask again.`);
      }
    }
    return this.work.answer(path, params, nowMs);
  }

  /**
   * The play record's JSON and a game's own file, when `path` is one of them (PLAY_PATHS), and
   * the live engine's state and stream (PLAY_LIVE_PATHS), which are answered from memory on
   * this thread: they are what speed is for. `req` is needed by the stream alone.
   */
  serve(res: ServerResponse, path: string, url: URL, req?: Pick<IncomingMessage, "headers" | "method">): boolean {
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...NO_STORE });
      res.end(JSON.stringify(body));
    };
    if ((PLAY_LIVE_PATHS as readonly string[]).includes(path)) {
      if (!this.stream) json(404, { ok: false, error: "Live signals are off on this service (PLAY_RECORDER_LIVE)." });
      else if (path === "/api/play/live") json(200, this.stream.state());
      else this.stream.serve(req ?? { headers: {}, method: "GET" }, res, url);
      return true;
    }
    if ((PLAY_HEDGE_PATHS as readonly string[]).includes(path)) {
      const r = this.hedge(url.searchParams);
      if (path === "/api/play/hedge") json(r.status, r.plan && r.game ? { ok: true, label: HEDGE_LABEL, game: r.game, history: this.history?.note ?? null, ...hedgeView(r.plan) } : { ok: false, error: r.error });
      else {
        const live = this.recorder?.live ?? null;
        const asked: Record<string, string> = {};
        for (const name of ["key", "venue", "side", "contracts", "cost", "fair", "keep"]) asked[name] = url.searchParams.get(name) ?? "";
        // the page with nothing asked yet is the form alone, not an error
        const blank = !asked.contracts && !asked.cost && !asked.side;
        const body = renderHedgeHtml({ key: url.searchParams.get("k") ?? "", back: `../play?k=${encodeURIComponent(url.searchParams.get("k") ?? "")}`, games: live?.gameKeys() ?? [], tradable: live?.sends.tradable ?? [], asked, error: blank && live ? null : r.error, plan: r.plan, game: r.game, history: this.history?.note ?? null });
        res.writeHead(blank || r.status === 200 ? 200 : r.status, { "content-type": "text/html; charset=utf-8", ...NO_STORE });
        res.end(body);
      }
      return true;
    }
    if (!(PLAY_PATHS as readonly string[]).includes(path)) return false;
    if (path === "/api/play/file") {
      // a game's own lines, to keep a copy of or to replay elsewhere
      const name = playFileKey(url.searchParams.get("key") ?? "");
      const f = this.recorder && name ? listPlayFiles(this.recorder.record.dir).find((x) => x.name === name) : undefined;
      if (!f) {
        json(404, { ok: false, error: "No game of that key is recorded. Use key= from /api/play." });
        return true;
      }
      res.writeHead(200, { "content-type": f.gz ? "application/gzip" : "application/x-ndjson", "content-disposition": `attachment; filename="${basename(f.path)}"`, ...NO_STORE });
      createReadStream(f.path)
        .on("error", () => res.destroy())
        .pipe(res);
      return true;
    }
    this.request(path, url.searchParams).then(
      (r) => json(r.status, r.body),
      (err) => json(500, { ok: false, error: `The play replay stopped: ${String((err as Error)?.message ?? err).slice(0, 160)}` }),
    );
    return true;
  }

  /** What the page shows: the recording now and the summary of the last `days` days. An error in words when the record is off or the request cannot be read. */
  async page(url: URL, at: { base: string; key: string; nav: string }): Promise<PlayView | { error: string }> {
    const days = url.searchParams.get("days") ?? "3";
    const r = await this.request("/api/play/summary", new URLSearchParams({ days }));
    if (r.status !== 200 || !this.recorder) return { error: String(r.body.error ?? "The play record is off on this service.") };
    const body = r.body as unknown as Pick<PlayView, "label" | "days" | "summary" | "books" | "fair" | "games" | "leftOut">;
    const recording = this.recorder.health() as Record<string, unknown> & { feeds: Record<string, unknown> };
    const live = this.recorder.live;
    return {
      ...at,
      label: body.label,
      days: body.days,
      summary: body.summary,
      books: body.books,
      fair: body.fair,
      games: body.games,
      leftOut: body.leftOut,
      recording: { ...recording, feeds: { ...recording.feeds, ...this.moreFeeds() } },
      ...(live && this.stream ? { live: { engine: live.health(), stream: this.stream.health(), open: live.open(), recent: live.recent(12) as Array<LiveSignal | LiveGap> } } : {}),
    };
  }

  /**
   * What the scorecard's page shows: the cards of the last `days` Eastern dates added up. An
   * error in words, with the status the data would have been refused with, when the record is
   * off, the request cannot be read, or it could not be worked while games are being read.
   */
  async scorecard(url: URL, at: { base: string; key: string; nav: string }): Promise<PlayCardView | { error: string; status: number }> {
    const asked = new URLSearchParams();
    for (const name of ["days", "league"]) if (url.searchParams.get(name)) asked.set(name, url.searchParams.get(name) as string);
    const r = await this.request(PLAY_CARD_PATHS.scorecard, asked);
    if (r.status !== 200) return { error: String(r.body.error ?? "The play record is off on this service."), status: r.status };
    const body = r.body as unknown as Pick<PlayCardView, "label" | "days" | "league" | "cards" | "leftOut" | "scorecard" | "games">;
    return { ...at, label: body.label, days: body.days, league: body.league, cards: body.cards, leftOut: body.leftOut, scorecard: body.scorecard, games: body.games, show: { origin: url.searchParams.get("origin"), venues: url.searchParams.get("venues") } };
  }
}

/** What a host passes to its recorder from the environment; `dir`, the disk guard and the log are the host's own. */
export type PlaySettings = Pick<PlayRecorderOptions, "kalshiKey" | "polyUs" | "optic" | "everyMs" | "polyFreshMs" | "leadMs" | "aheadMs" | "aheadProblem" | "record" | "archive" | "archiveProblem" | "live">;

/**
 * The time ahead as SPORTS_PLAY_AHEAD_HOURS gives it: a league and its hours, commas between
 * (`nfl:36`, or `nfl:36,nba:3`). A league not named has none, and so has one set to 0 or off.
 * What cannot be read is left out and said in `problem`: a league that is none of ours, hours
 * that are no number, or more than the most a time ahead may be.
 */
export function playAheadFrom(raw: string | undefined): { aheadMs: Record<string, number>; problem: string | null } {
  const aheadMs: Record<string, number> = {};
  const bad: string[] = [];
  const mostHours = PLAY_AHEAD_MAX_MS / 3_600_000;
  for (const part of (raw ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    const [league, hours, ...rest] = part.split(":").map((x) => x.trim());
    if (rest.length || !(LEAGUES as readonly string[]).includes(league)) {
      bad.push(`"${part.slice(0, 24)}" names none of ${LEAGUES.join(", ")}`);
      continue;
    }
    if (/^(0|off|false|no)$/.test(hours ?? "")) continue;
    const n = Number(hours);
    if (!hours || !Number.isFinite(n) || n <= 0 || n > mostHours) {
      bad.push(`"${part.slice(0, 24)}" must be a league and its hours, more than 0 and no more than ${mostHours}`);
      continue;
    }
    aheadMs[league] = Math.round(n * 3_600_000);
  }
  return { aheadMs, problem: bad.length ? `SPORTS_PLAY_AHEAD_HOURS: ${bad.join("; ")}: left out` : null };
}

/**
 * The play record as SPORTS_PLAY_* sets it; null when SPORTS_PLAY is off.
 *   SPORTS_PLAY                    on unless 0, off, false or no
 *   SPORTS_PLAY_KALSHI_STREAM      Kalshi's stream is used when KALSHI_API_KEY_ID and
 *                                  KALSHI_PRIVATE_KEY_PEM are set (a read-only key is enough);
 *                                  0, off, false or no leaves the key alone and polls
 *   SPORTS_PLAY_KALSHI_SEC, SPORTS_PLAY_NOVIG_SEC, SPORTS_PLAY_PROPHETX_SEC, SPORTS_PLAY_SCORES_SEC
 *                                  how often each is read (1, 1, 1 and 5)
 *   SPORTS_PLAY_POLY_STREAM        Polymarket US's market stream is its book when
 *                                  POLYMARKET_US_KEY_ID and POLYMARKET_US_SECRET_KEY are set
 *                                  (polyUsStream.ts); 0, off, false or no leaves the key alone.
 *                                  The key is not a read-only one: the venue has none. Only the
 *                                  stream's handshake is signed with it here
 *   SPORTS_PLAY_POLY_TRADES        the same stream is asked for each market's trades, written
 *                                  as "t" lines; 0, off, false or no asks for the books alone
 *   SPORTS_PLAY_POLY_FRESH_SEC     unset: without the stream, and for a game the stream is not
 *                                  holding, Polymarket US's 30-second copy is read every 30 s.
 *                                  A number of seconds: its book as it stands, that often
 *   OPTIC_ODDS_KEY                 with it, the sportsbooks' prices of each game are kept in the
 *                                  record beside the venues' books (opticOdds.ts): a reference
 *                                  only, in no signal, gap or fair price. OPTICODDS_API_KEY is
 *                                  read when it is not set. SPORTS_PLAY_OPTIC set to 0, off,
 *                                  false or no leaves the key alone
 *   SPORTS_PLAY_OPTIC_BOOKS        the books followed, commas between, at most 5
 *                                  (Pinnacle, Circa Sports, BookMaker, DraftKings, FanDuel)
 *   SPORTS_PLAY_LEAD_MIN           minutes before a game's start its reading begins (10)
 *   SPORTS_PLAY_AHEAD_HOURS        the time ahead (playRecorder.ts), by league: `nfl:36` reads
 *                                  Kalshi's and Polymarket US's best bid and ask and their
 *                                  trades of each NFL game from 36 hours before its start,
 *                                  until its own reading begins. Unset: no league has one, and
 *                                  every game is read as it always was. At most 72 hours
 *   SPORTS_PLAY_AHEAD_MAX_MB_A_DAY the time ahead of every game together writes no more than
 *                                  this in a UTC day (100); it is counted apart from the day's
 *                                  limit of the games being played
 *   SPORTS_PLAY_MAX_MB_A_DAY       a day's writing stops here (250)
 *   SPORTS_PLAY_KEEP_DAYS          a game's file is kept this long (14); 0 keeps every file
 *   PLAY_ARCHIVE_*                 the bucket each finished game is copied to (playArchive.ts);
 *                                  with it a file leaves this disk only once the bucket holds it
 */
export function playFromEnv(env: NodeJS.ProcessEnv = process.env): PlaySettings | null {
  const off = (v: string | undefined): boolean => /^(0|off|false|no)$/i.test((v ?? "").trim());
  if (off(env.SPORTS_PLAY)) return null;
  const sec = (v: string | undefined): number | undefined => (Number(v) > 0 ? Number(v) * 1000 : undefined);
  const whole = (v: string | undefined): number | undefined => (/^\d+$/.test((v ?? "").trim()) ? Number(v) : undefined);
  const lead = whole(env.SPORTS_PLAY_LEAD_MIN);
  const ahead = playAheadFrom(env.SPORTS_PLAY_AHEAD_HOURS);
  const archive = archiveFromEnv(env);
  return {
    kalshiKey: off(env.SPORTS_PLAY_KALSHI_STREAM) ? null : streamKeyFromEnv(env).key,
    everyMs: { kalshi: sec(env.SPORTS_PLAY_KALSHI_SEC), novig: sec(env.SPORTS_PLAY_NOVIG_SEC), prophetx: sec(env.SPORTS_PLAY_PROPHETX_SEC), scores: sec(env.SPORTS_PLAY_SCORES_SEC) },
    polyUs: { ...polyUsStreamKeyFromEnv(env), ...(off(env.SPORTS_PLAY_POLY_TRADES) ? { trades: false } : {}) },
    optic: opticFromEnv(env),
    polyFreshMs: sec(env.SPORTS_PLAY_POLY_FRESH_SEC),
    ...(lead !== undefined ? { leadMs: lead * 60_000 } : {}),
    ...(Object.keys(ahead.aheadMs).length ? { aheadMs: ahead.aheadMs } : {}),
    ...(ahead.problem ? { aheadProblem: ahead.problem } : {}),
    record: {
      maxMbADay: whole(env.SPORTS_PLAY_MAX_MB_A_DAY) || undefined,
      keepDays: whole(env.SPORTS_PLAY_KEEP_DAYS),
      ...(whole(env.SPORTS_PLAY_AHEAD_MAX_MB_A_DAY) ? { aheadMaxMbADay: whole(env.SPORTS_PLAY_AHEAD_MAX_MB_A_DAY) } : {}),
    },
    archive: archive.target,
    archiveProblem: archive.problem,
  };
}
