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
import type { ServerResponse } from "node:http";
import { basename } from "node:path";
import { streamKeyFromEnv } from "../btcCurve/macro/stream";
import { archiveFromEnv } from "./playArchive";
import type { PlayView } from "./playHtml";
import { listPlayFiles, playFileKey, readPlayFile, type PlayFile } from "./playRecord";
import type { PlayRecorder, PlayRecorderOptions } from "./playRecorder";
import { analysePlay, playRulesFrom, playView, summarisePlay, type PlayParts, type PlayRules } from "./playReplay";
import { SIDES, type Game, type Side } from "./types";

/** The play record's addresses under a mount: its JSON, and a game's own file. */
export const PLAY_PATHS = ["/api/play", "/api/play/game", "/api/play/summary", "/api/play/file"] as const;
/** What one /api/play/summary request may ask: games written in the last `maxDays` days, `maxGames` of them at the most. */
export const PLAY_CAPS = { maxDays: 14, maxGames: 60 } as const;
export const PLAY_LABEL = "paper only: what the venues' books showed in play, after published taker fees; no orders placed, no queue modelled. A polled venue's time is late by up to its read gap.";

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
  /** one recorded game's findings, kept until its file is written again */
  private readonly worked = new Map<string, { stamp: string; parts: PlayParts }>();

  /**
   * `recorder` null: the record is off on this host. `moreFeeds`: reads the host makes for the
   * record by another road (Crypto.com's book), for the page's list of what is being read.
   */
  constructor(
    private readonly recorder: PlayRecorder | null,
    private readonly moreFeeds: () => Record<string, unknown> = () => ({}),
  ) {}

  /** One recorded game's findings, worked again only when its file has been written since. */
  private parts(f: PlayFile, rules: PlayRules): PlayParts | null {
    const stamp = `${f.bytes}|${f.mtimeMs}|${JSON.stringify(rules)}`;
    const held = this.worked.get(f.name);
    if (held && held.stamp === stamp) return held.parts;
    const game = readPlayFile(f);
    if (!game) return null;
    const parts = analysePlay(game, rules);
    this.worked.set(f.name, { stamp, parts });
    return parts;
  }

  /**
   * The play record for a reader. `/api/play`: what is being recorded now and the games on
   * disk. `/api/play/game?key=`: one game's replay. `/api/play/summary?days=`: every game
   * written in the last `days` days added up. `jump`, `edge`, `signal` and `size` change the
   * rules of a replay (playReplay.ts). Read-only.
   */
  async request(path: string, params: URLSearchParams, nowMs = Date.now()): Promise<{ status: number; body: Record<string, unknown> }> {
    const refuse = (status: number, error: string) => ({ status, body: { ok: false, error } });
    const recorder = this.recorder;
    if (!recorder) return refuse(404, "The play record is off on this service (SPORTS_PLAY).");
    const files = listPlayFiles(recorder.record.dir);
    // a game whose file is gone is not held on to
    if (this.worked.size > files.length) {
      const names = new Set(files.map((f) => f.name));
      for (const name of [...this.worked.keys()]) if (!names.has(name)) this.worked.delete(name);
    }
    const row = (f: PlayFile) => ({ key: f.name, mb: Math.round((f.bytes / 1_048_576) * 100) / 100, gzipped: f.gz, lastWritten: new Date(f.mtimeMs).toISOString(), beingRead: recorder.watchingFile(f.name) });
    if (path === "/api/play") return { status: 200, body: { ok: true, label: PLAY_LABEL, recording: recorder.health(), games: files.map(row) } };
    let rules: PlayRules;
    try {
      rules = playRulesFrom((name) => params.get(name));
    } catch (err) {
      return refuse(400, (err as Error).message);
    }
    if (path === "/api/play/game") {
      const name = playFileKey(params.get("key") ?? "");
      const f = name ? files.find((x) => x.name === name) : undefined;
      if (!f) return refuse(404, "No game of that key is recorded. Use key= from /api/play, as league:AWAY:HOME:date or with underscores.");
      const parts = this.parts(f, rules);
      return parts ? { status: 200, body: { ok: true, label: PLAY_LABEL, ...playView(parts, rules) } } : refuse(404, "That game's file is gone.");
    }
    const days = params.get("days") === null ? 3 : Number(params.get("days"));
    if (!Number.isFinite(days) || days <= 0 || days > PLAY_CAPS.maxDays) return refuse(400, `days must be a number above 0 and at most ${PLAY_CAPS.maxDays}.`);
    const recent = files.filter((f) => nowMs - f.mtimeMs <= days * 86_400_000);
    const taken = recent.slice(0, PLAY_CAPS.maxGames);
    const parts: PlayParts[] = [];
    for (const f of taken) {
      const p = this.parts(f, rules);
      if (p) parts.push(p);
      // a game is a few megabytes of lines: the loop is given back between games
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return {
      status: 200,
      body: {
        ok: true,
        label: PLAY_LABEL,
        days,
        ...(recent.length > taken.length ? { leftOut: `${recent.length - taken.length} older games: at most ${PLAY_CAPS.maxGames} are added up in one request` } : {}),
        summary: summarisePlay(parts, rules),
        games: parts.map((p) => ({ key: p.key, game: p.label, lastScore: p.lastScore, coverage: p.coverage.map((c) => ({ venue: c.venue, how: c.how, readGapMs: c.readGapMs, usedShare: c.usedShare, ...(c.leftOut ? { leftOut: c.leftOut } : {}) })), jumps: p.jumps.length, gaps: p.locks.length, signals: p.signals.length })),
      },
    };
  }

  /** The play record's JSON and a game's own file, when `path` is one of them (PLAY_PATHS). */
  serve(res: ServerResponse, path: string, url: URL): boolean {
    if (!(PLAY_PATHS as readonly string[]).includes(path)) return false;
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...NO_STORE });
      res.end(JSON.stringify(body));
    };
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
    const body = r.body as unknown as Pick<PlayView, "label" | "days" | "summary" | "games" | "leftOut">;
    const recording = this.recorder.health() as Record<string, unknown> & { feeds: Record<string, unknown> };
    return { ...at, label: body.label, days: body.days, summary: body.summary, games: body.games, leftOut: body.leftOut, recording: { ...recording, feeds: { ...recording.feeds, ...this.moreFeeds() } } };
  }
}

/** What a host passes to its recorder from the environment; `dir`, the disk guard and the log are the host's own. */
export type PlaySettings = Pick<PlayRecorderOptions, "kalshiKey" | "everyMs" | "polyFreshMs" | "leadMs" | "record" | "archive" | "archiveProblem">;

/**
 * The play record as SPORTS_PLAY_* sets it; null when SPORTS_PLAY is off.
 *   SPORTS_PLAY                    on unless 0, off, false or no
 *   SPORTS_PLAY_KALSHI_STREAM      Kalshi's stream is used when KALSHI_API_KEY_ID and
 *                                  KALSHI_PRIVATE_KEY_PEM are set (a read-only key is enough);
 *                                  0, off, false or no leaves the key alone and polls
 *   SPORTS_PLAY_KALSHI_SEC, SPORTS_PLAY_NOVIG_SEC, SPORTS_PLAY_PROPHETX_SEC, SPORTS_PLAY_SCORES_SEC
 *                                  how often each is read (1, 1, 1 and 5)
 *   SPORTS_PLAY_POLY_FRESH_SEC     unset: Polymarket US's 30-second copy is read every 30 s.
 *                                  A number of seconds: its book as it stands, that often
 *   SPORTS_PLAY_LEAD_MIN           minutes before a game's start its reading begins (10)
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
  const archive = archiveFromEnv(env);
  return {
    kalshiKey: off(env.SPORTS_PLAY_KALSHI_STREAM) ? null : streamKeyFromEnv(env).key,
    everyMs: { kalshi: sec(env.SPORTS_PLAY_KALSHI_SEC), novig: sec(env.SPORTS_PLAY_NOVIG_SEC), prophetx: sec(env.SPORTS_PLAY_PROPHETX_SEC), scores: sec(env.SPORTS_PLAY_SCORES_SEC) },
    polyFreshMs: sec(env.SPORTS_PLAY_POLY_FRESH_SEC),
    ...(lead !== undefined ? { leadMs: lead * 60_000 } : {}),
    record: { maxMbADay: whole(env.SPORTS_PLAY_MAX_MB_A_DAY) || undefined, keepDays: whole(env.SPORTS_PLAY_KEEP_DAYS) },
    archive: archive.target,
    archiveProblem: archive.problem,
  };
}
