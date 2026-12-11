/**
 * THE PLAY REPLAY, WORKED: one recorded game replayed, or every game of the last days added
 * up, from the files in the record's folder. Kept apart from the pages that serve it
 * (playService.ts) so that it loads nothing but the record and the replay, and can be run on
 * a thread of its own (playWorker.ts) where the recorder must not be held up by it.
 *
 * A game's findings are kept until its file is written again.
 *
 * Read-only: nothing here can place an order.
 */

import { listPlayFiles, playFileKey, readPlayFile, type PlayFile } from "./playRecord";
import { analysePlay, playRulesFrom, playView, summarisePlay, type PlayParts, type PlayRules } from "./playReplay";

/** What one /api/play/summary request may ask: games written in the last `maxDays` days, `maxGames` of them at the most. */
export const PLAY_CAPS = { maxDays: 14, maxGames: 60 } as const;
/**
 * One request works games not worked before for at most this long, then answers with what it
 * has and says how many are left: what was worked is kept, so the next request goes on from
 * there. A full evening of busy games is seconds of work for each game on half a processor,
 * and a request that ran out of time would otherwise lose all of it.
 */
export const PLAY_WORK_BUDGET_MS = 20_000;
export const PLAY_LABEL = "paper only: what the venues' books showed in play, after published taker fees; no orders placed, no queue modelled. A polled venue's time is late by up to its read gap.";

/** The two addresses that are worked from the files. */
export const PLAY_WORK_PATHS = ["/api/play/game", "/api/play/summary"] as const;

export interface PlayAnswer {
  status: number;
  body: Record<string, unknown>;
}

export class PlayWork {
  /** one recorded game's findings, kept until its file is written again */
  private readonly worked = new Map<string, { stamp: string; parts: PlayParts }>();

  constructor(
    private readonly dir: string,
    private readonly more: { budgetMs?: number; clock?: () => number } = {},
  ) {}

  private static stamp(f: PlayFile, rules: PlayRules): string {
    return `${f.bytes}|${f.mtimeMs}|${JSON.stringify(rules)}`;
  }

  /** One recorded game's findings, worked again only when its file has been written since. */
  private parts(f: PlayFile, rules: PlayRules): PlayParts | null {
    const stamp = PlayWork.stamp(f, rules);
    const held = this.worked.get(f.name);
    if (held && held.stamp === stamp) return held.parts;
    const game = readPlayFile(f);
    if (!game) return null;
    const parts = analysePlay(game, rules);
    this.worked.set(f.name, { stamp, parts });
    return parts;
  }

  /**
   * `/api/play/game?key=`: one game's replay. `/api/play/summary?days=`: every game written in
   * the last `days` days added up. `jump`, `edge`, `signal` and `size` change the rules of a
   * replay (playReplay.ts).
   */
  async answer(path: string, params: URLSearchParams, nowMs = Date.now()): Promise<PlayAnswer> {
    const refuse = (status: number, error: string): PlayAnswer => ({ status, body: { ok: false, error } });
    const files = listPlayFiles(this.dir);
    // a game whose file is gone is not held on to
    if (this.worked.size > files.length) {
      const names = new Set(files.map((f) => f.name));
      for (const name of [...this.worked.keys()]) if (!names.has(name)) this.worked.delete(name);
    }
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
    const clock = this.more.clock ?? Date.now;
    const budgetMs = this.more.budgetMs ?? PLAY_WORK_BUDGET_MS;
    const began = clock();
    let workedNow = 0;
    let waiting = 0;
    for (const f of taken) {
      if (this.worked.get(f.name)?.stamp !== PlayWork.stamp(f, rules)) {
        // out of time: the games already worked are still added up, and at least one more is worked by every request
        if (workedNow > 0 && clock() - began >= budgetMs) {
          waiting += 1;
          continue;
        }
        workedNow += 1;
      }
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
        ...(recent.length > taken.length || waiting
          ? {
              leftOut: [
                waiting ? `${waiting} ${waiting === 1 ? "game is" : "games are"} not worked yet and not in these figures: a request works for ${Math.round(budgetMs / 1000)} seconds and keeps what it worked, so ask again and the rest are added` : "",
                recent.length > taken.length ? `${recent.length - taken.length} older games: at most ${PLAY_CAPS.maxGames} are added up in one request` : "",
              ]
                .filter(Boolean)
                .join(". "),
            }
          : {}),
        summary: summarisePlay(parts, rules),
        games: parts.map((p) => ({ key: p.key, game: p.label, lastScore: p.lastScore, coverage: p.coverage.map((c) => ({ venue: c.venue, how: c.how, readGapMs: c.readGapMs, usedShare: c.usedShare, ...(c.clock ? { clock: c.clock } : {}), ...(c.leftOut ? { leftOut: c.leftOut } : {}) })), jumps: p.jumps.length, gaps: p.locks.length, signals: p.signals.length })),
      },
    };
  }
}
