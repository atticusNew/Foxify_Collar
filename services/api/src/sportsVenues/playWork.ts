/**
 * THE PLAY REPLAY, WORKED: one recorded game replayed, or every game of the last days added
 * up, from the files in the record's folder. Kept apart from the pages that serve it
 * (playService.ts) so that it loads nothing but the record and the replay, and can be run on
 * a thread of its own (playWorker.ts) where the recorder must not be held up by it.
 *
 * A game is worked whole (playFair.ts): its replay, the sportsbooks beside its venues when its
 * record holds any (playRef.ts), and the fair prices tested. Its findings are kept until its
 * file is written again. The scorecard is worked here too (playCard.ts): a finished game is
 * given a card, and the cards are added up.
 *
 * Read-only: nothing here can place an order.
 */

import { PLAY_CARD_PATHS, PlayCards } from "./playCard";
import { FAIR_RULES, PLAY_WHOLE_RULES, fairView, fairWeightsFrom, playWhole, summariseFair, type FairWeights, type PlayWholeRules } from "./playFair";
import { listPlayFiles, playAheadCounts, playFileKey, readPlayFile, type PlayAheadCounts, type PlayFile } from "./playRecord";
import { refView, summariseRef } from "./playRef";
import { playRulesFrom, playView, summarisePlay, type PlayParts, type PlayRules } from "./playReplay";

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

/** The addresses that are worked from the files: a game, the summary, the scorecard, and a pass of making cards (the keeper's own: no page serves it). */
export const PLAY_WORK_PATHS = ["/api/play/game", "/api/play/summary", PLAY_CARD_PATHS.scorecard, PLAY_CARD_PATHS.build] as const;

export interface PlayAnswer {
  status: number;
  body: Record<string, unknown>;
}

export class PlayWork {
  /** one recorded game's findings, kept until its file is written again */
  private readonly worked = new Map<string, { stamp: string; parts: PlayParts; ahead: PlayAheadCounts | null }>();
  /** the finished games' cards, and their sum */
  private readonly cards: PlayCards;

  constructor(
    private readonly dir: string,
    private readonly more: { budgetMs?: number; clock?: () => number; weights?: FairWeights | null } = {},
  ) {
    this.cards = new PlayCards(dir, more);
  }

  private static stamp(f: PlayFile, rules: PlayRules, whole: PlayWholeRules): string {
    return `${f.bytes}|${f.mtimeMs}|${JSON.stringify(rules)}|${JSON.stringify(whole.fair.weights ?? null)}`;
  }

  /**
   * One recorded game's findings, worked again only when its file has been written since, with
   * what the file holds of the game's time ahead (playRecord.ts). The findings are of the
   * game's own lines alone: the time ahead is counted beside them and is in none.
   */
  private work(f: PlayFile, rules: PlayRules, whole: PlayWholeRules): { parts: PlayParts; ahead: PlayAheadCounts | null } | null {
    const stamp = PlayWork.stamp(f, rules, whole);
    const held = this.worked.get(f.name);
    if (held && held.stamp === stamp) return held;
    const game = readPlayFile(f);
    if (!game) return null;
    const made = { stamp, parts: playWhole(game, rules, whole), ahead: playAheadCounts(game) };
    this.worked.set(f.name, made);
    return made;
  }

  /**
   * The weights the way "weights" is tested with: `weights=` of the request (kalshi:3,novig:1),
   * so a set can be tried on the games on file, or else the ones the live engine was given
   * (PLAY_FAIR_WEIGHTS). With neither, that way is left out of the test.
   */
  private wholeRules(params: URLSearchParams): PlayWholeRules {
    const asked = params.get("weights");
    let weights: FairWeights | null;
    if (asked !== null && asked.trim()) {
      weights = fairWeightsFrom(asked);
      if (!weights) throw new Error("weights must be venues by name each with a weight of 0 or more, commas between: kalshi:3,novig:1.");
    } else weights = this.more.weights === undefined ? fairWeightsFrom(process.env.PLAY_FAIR_WEIGHTS) : this.more.weights;
    if (!weights || !Object.values(weights).some((w) => (w as number) > 0)) return PLAY_WHOLE_RULES;
    return { ...PLAY_WHOLE_RULES, fair: { ...FAIR_RULES, ways: [...FAIR_RULES.ways, "weights"], weights } };
  }

  /**
   * `/api/play/game?key=`: one game's replay. `/api/play/summary?days=`: every game written in
   * the last `days` days added up. `jump`, `edge`, `signal` and `size` change the rules of a
   * replay (playReplay.ts); `weights` gives the fair price's test a set of weights to try
   * (playFair.ts). `/api/play/scorecard?days=&league=`: the cards of the finished games added
   * up, and `/api/play/cards/build`: a pass of making them (playCard.ts); both are graded under
   * the rules as they stand, whatever the request says.
   */
  async answer(path: string, params: URLSearchParams, nowMs = Date.now()): Promise<PlayAnswer> {
    const refuse = (status: number, error: string): PlayAnswer => ({ status, body: { ok: false, error } });
    const files = listPlayFiles(this.dir);
    // a game whose file is gone is not held on to
    if (this.worked.size > files.length) {
      const names = new Set(files.map((f) => f.name));
      for (const name of [...this.worked.keys()]) if (!names.has(name)) this.worked.delete(name);
    }
    if (path === PLAY_CARD_PATHS.scorecard || path === PLAY_CARD_PATHS.build) return this.cards.answer(path, params, files, nowMs);
    let rules: PlayRules;
    let whole: PlayWholeRules;
    try {
      rules = playRulesFrom((name) => params.get(name));
      whole = this.wholeRules(params);
    } catch (err) {
      return refuse(400, (err as Error).message);
    }
    if (path === "/api/play/game") {
      const name = playFileKey(params.get("key") ?? "");
      const f = name ? files.find((x) => x.name === name) : undefined;
      if (!f) return refuse(404, "No game of that key is recorded. Use key= from /api/play, as league:AWAY:HOME:date or with underscores.");
      const made = this.work(f, rules, whole);
      if (!made) return refuse(404, "That game's file is gone.");
      // the time ahead is said beside the replay, in counts: the replay itself is of the game's own lines
      return { status: 200, body: { ok: true, label: PLAY_LABEL, ...playView(made.parts, rules), books: refView(made.parts), fair: fairView(made.parts), ...(made.ahead ? { ahead: made.ahead } : {}) } };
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
    // a file that holds a game's time ahead and nothing of the game itself is of a game not played yet: no game to add up
    let notYet = 0;
    for (const f of taken) {
      if (this.worked.get(f.name)?.stamp !== PlayWork.stamp(f, rules, whole)) {
        // out of time: the games already worked are still added up, and at least one more is worked by every request
        if (workedNow > 0 && clock() - began >= budgetMs) {
          waiting += 1;
          continue;
        }
        workedNow += 1;
      }
      const made = this.work(f, rules, whole);
      if (made?.ahead?.only) notYet += 1;
      else if (made) parts.push(made.parts);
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
        ...(notYet ? { notPlayedYet: notYet } : {}),
        summary: summarisePlay(parts, rules),
        books: summariseRef(parts, whole.ref),
        fair: summariseFair(parts),
        games: parts.map((p) => ({ key: p.key, game: p.label, lastScore: p.lastScore, coverage: p.coverage.map((c) => ({ venue: c.venue, how: c.how, readGapMs: c.readGapMs, usedShare: c.usedShare, ...(c.clock ? { clock: c.clock } : {}), ...(c.leftOut ? { leftOut: c.leftOut } : {}) })), jumps: p.jumps.length, gaps: p.locks.length, signals: p.signals.length })),
      },
    };
  }
}
