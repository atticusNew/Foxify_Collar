/**
 * THE SHADOW RUN: the private test version buying on its own, to a plan fixed in advance, so
 * that what stake back and a stop loss do can be counted on every game and not on the ones
 * somebody chose. For the operator only, like the test version it stands beside.
 *
 * THE PLAN. Every game Kalshi lists in the series the test version reads, once its scheduled
 * start is known. In a window before the start (30 to 5 minutes), the team whose price to buy
 * is in a range (35 to 55 cents) is bought three times for the same money ($25): the cheaper
 * team when both are in the range, no ticket when neither is. The three tickets are
 *     none   no rule: the ticket left alone
 *     back   stake back
 *     stop   a stop loss (at 50% of what is at risk, after 30 seconds at or under the level)
 * and nothing is changed on any of them afterwards. A game is decided once: bought, or not
 * bought with the reason kept. Nothing is picked by hand and nothing is left out afterwards.
 *
 * WHAT IT IS MADE OF. A paper account of its own (a second `Lab`, in its own folder, so the
 * operator's tickets and these never mix), the same loop, the same fills, the same rules. This
 * file adds the buyer (one look at the board a minute) and the figures. Each ticket carries a
 * tag, `shadow:<event>:<arm>`, and the plan's own file keeps what was decided for each game.
 * A game already inside its last minutes when the run began is not part of it, and a game
 * Kalshi gives no scheduled start for is never bought.
 *
 * A GAME WITH NO START IS COUNTED. It cannot be bought, and it must not go by unseen: until
 * 29 November 2026 no NHL game had a start (labKalshi.ts says why) and nothing on the page
 * said so. A game on the board without one is written down and shown, by league, while it is
 * there. One that leaves the board never having had one is decided as not bought, for that
 * reason. A game whose start is read a few minutes after it is listed was only waiting its
 * turn, and is not counted.
 *
 * WHAT THE FIGURES ARE. Counted on games whose three tickets are all settled:
 *   for the holder   what each kind of ticket cost, returned, and would have returned left alone
 *   for the venue    the contracts traded and the fees paid on top of the buy, when cash is taken out
 *   the fills        how often each rule filled, how a ticket ended after it, and how far under
 *                    its level a stop loss filled
 * A game with a ticket or a rule missing is set aside and counted as that, never in the figures.
 *
 * WHAT IT IS NOT. The fills are paper (lab.ts says how each is made). One side of each game is
 * bought, in one price range (as set, the lower priced team): it is a plan, not a venue's mix
 * of tickets. And it cannot show
 * what a holder does next: whether they stay longer or buy more is only seen with a venue.
 *
 * A CHANGE OF PLAN STARTS A NEW RUN. The plan is kept beside the games. When the service starts
 * with another one (the settings below), the account and the games are put aside in dated files
 * and the count starts again, so no figure mixes two plans. The run's number does the same
 * with the plan left as it is: it is raised when what the run can see has changed.
 *
 * WHAT WENT WRONG IS COUNTED TOO, for the whole run and not only the last time: the looks at
 * the board that failed, the times a game's tickets could not be bought, and the times a stop
 * loss's wait started again because the readings stopped (lab.ts keeps that on the rule).
 * Each look and each buy that failed is also written in the account's own record of gaps
 * (lab.ts, gaps.csv), with its time and why, beside the "too many requests" answers and the
 * stretches with no reading: a game bought a look late can be put beside what Kalshi said.
 *
 * ON DISK, under the shadow run's own folder: the account's files (lab.ts), and
 *   plan.json            the plan, the run's number, what was decided for each game, the games
 *                        on the board with no start, and what went wrong
 *   plan-<when>.json     the games of a run that was put aside
 *
 * Env:  EVENT_X_LAB_SHADOW          off, 0, false or no takes it away (its routes answer 404, nothing is bought). On otherwise
 *       EVENT_X_LAB_SHADOW_DIR      where it keeps its files (the service gives the default: a folder beside the test version's)
 *       EVENT_X_LAB_SHADOW_STAKE    dollars a ticket, 1 to 500 (25)
 *       EVENT_X_LAB_SHADOW_PRICES   the price range of the team bought, whole cents, "from-to" within 5 to 95 (35-55)
 *       EVENT_X_LAB_SHADOW_LEAD     how long before the start a game is bought, minutes, "from-to" (30-5)
 *       EVENT_X_LAB_SHADOW_STOP     the stop loss level, one of the engine's (50)
 *       EVENT_X_LAB_SHADOW_WAIT     the stop loss's wait, one of the test version's, seconds (30)
 *       EVENT_X_LAB_SHADOW_RUN      the run's number, 1 to 9999 (SHADOW_RUN). Another number starts a new run with the same plan
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MICRO_PER_CENT, PAYOUT } from "../../sportsVenues/lockMath";
import { LIMIT_LEVELS } from "../../sportsVenues/tapeReplay";
import { HOLD_SECONDS, Lab, type GapCount, type LabConfig, type LabDeps, type LabFill, type LabTicket } from "./lab";
import { leagueOf, type LabGame } from "./labKalshi";

const MINUTE_MS = 60_000;

const MICRO_PER_DOLLAR = 1_000_000;
const GAMES_KEPT = 5_000;
export const SHADOW_GAMES_SHOWN = 60;
/** the shadow account: paper money enough that the balance never decides what is bought, and room for a full day's games */
const SHADOW_CASH = 100_000 * MICRO_PER_DOLLAR;
const SHADOW_MAX_OPEN = 400;
/** a ticket that could not be bought is tried again after these waits: long enough to outlast Kalshi's first "too many" hold-off */
export const BUY_AGAIN_MS: readonly number[] = [3_000, 8_000];

/**
 * The run's number when the service is not told one. 2 since 29 November 2026: the first run
 * saw no NHL game, so its figures are NBA and NFL only and are not carried into this one.
 */
export const SHADOW_RUN = 2;
/** a game seen on the board with no start for this long or more, and then gone, is counted as not bought. Under it the start was still to be read: a board just opened reads a few starts on each look */
export const NO_START_SEEN_MS = 15 * MINUTE_MS;
/** and it is gone when no look has found it on the board for this long */
export const NO_START_GONE_MS = 10 * MINUTE_MS;
/** how often the games with no start are written down again while they stay on the board, so a restart knows how long each was there */
const NO_START_SAVE_MS = 5 * MINUTE_MS;

export type Arm = "none" | "back" | "stop";
export const ARMS: readonly Arm[] = ["none", "back", "stop"];
export const ARM_NAME: Record<Arm, string> = { none: "No rule", back: "Stake back", stop: "Stop loss" };
export const shadowTag = (event: string, arm: Arm): string => `shadow:${event}:${arm}`;

export interface ShadowPlan {
  /** dollars a ticket */
  stake: number;
  /** the team bought: its price to buy, whole cents, from and to */
  fromCents: number;
  toCents: number;
  /** bought this long before the scheduled start, minutes: no earlier than `leadFromMin`, no later than `leadToMin` */
  leadFromMin: number;
  leadToMin: number;
  /** the stop loss: the share of what is at risk, percent, and its wait, seconds */
  stopLoss: number;
  holdSec: number;
}

export interface ShadowConfig {
  on: boolean;
  dir: string;
  /** how often the board is looked at */
  everyMs: number;
  /** the run's number: another one starts a new run though the plan is the same */
  run: number;
  plan: ShadowPlan;
  /** the paper account's own settings */
  lab: LabConfig;
}

const pair = (raw: string | undefined, fallback: [number, number], lo: number, hi: number, order: "up" | "down"): [number, number] => {
  const m = /^\s*(\d{1,3})\s*-\s*(\d{1,3})\s*$/.exec(raw ?? "");
  if (!m) return fallback;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const ok = a >= lo && a <= hi && b >= lo && b <= hi && (order === "up" ? a <= b : a > b);
  return ok ? [a, b] : fallback;
};

/** The shadow run's settings. It is on only where the test version is: it is made of it. */
export function shadowConfigFromEnv(env: Record<string, string | undefined>, defaultDir: string, lab: LabConfig): ShadowConfig {
  const stake = Number(env.EVENT_X_LAB_SHADOW_STAKE);
  const stop = Number(env.EVENT_X_LAB_SHADOW_STOP);
  const wait = Number(env.EVENT_X_LAB_SHADOW_WAIT);
  const run = Number(env.EVENT_X_LAB_SHADOW_RUN);
  const [fromCents, toCents] = pair(env.EVENT_X_LAB_SHADOW_PRICES, [35, 55], 5, 95, "up");
  const [leadFromMin, leadToMin] = pair(env.EVENT_X_LAB_SHADOW_LEAD, [30, 5], 1, 240, "down");
  const dir = env.EVENT_X_LAB_SHADOW_DIR?.trim() || defaultDir;
  return {
    on: lab.on && !/^(off|0|false|no)$/i.test((env.EVENT_X_LAB_SHADOW ?? "").trim()),
    dir,
    everyMs: MINUTE_MS,
    run: Number.isInteger(run) && run >= 1 && run <= 9_999 ? run : SHADOW_RUN,
    plan: {
      stake: Number.isFinite(stake) && stake >= 1 && stake <= 500 ? Math.round(stake * 100) / 100 : 25,
      fromCents,
      toCents,
      leadFromMin,
      leadToMin,
      stopLoss: LIMIT_LEVELS.includes(stop) ? stop : 50,
      holdSec: HOLD_SECONDS.includes(wait) && (env.EVENT_X_LAB_SHADOW_WAIT ?? "").trim() !== "" ? wait : 30,
    },
    lab: { ...lab, on: true, dir, startCash: SHADOW_CASH, maxStake: 500 * MICRO_PER_DOLLAR, maxOpen: SHADOW_MAX_OPEN, crypto: [], budgetBytes: 100 * 1024 * 1024 },
  };
}

/** The plan in one sentence each, as the page and the docs say it. */
export function planWords(p: ShadowPlan, leagues: readonly string[]): string[] {
  return [
    `Every ${leagues.join(", ")} game Kalshi lists with a scheduled start.`,
    `Between ${p.leadFromMin} and ${p.leadToMin} minutes before the start, the team whose price to buy is from ${p.fromCents}¢ to ${p.toCents}¢ is bought three times, $${p.stake.toFixed(2)} each: the cheaper team when both are in that range, no ticket when neither is.${p.fromCents + p.toCents <= 100 ? " In practice that is the lower priced team of the game." : ""}`,
    `One ticket has no rule. One has stake back. One has a stop loss at ${p.stopLoss}% of what is at risk${p.holdSec ? `, after ${p.holdSec} seconds at or under the level` : ""}.`,
    "Nothing is changed on a ticket afterwards, and no game is picked or left out by hand.",
  ];
}

// ---------------------------------------------------------------------------
// what is kept
// ---------------------------------------------------------------------------

export type SkipWhy = "price" | "late" | "nostart";

export interface ShadowGame {
  event: string;
  league: string;
  label: string;
  /** the scheduled start; null for a game that never had one (`skip` is then "nostart") */
  startMs: number | null;
  /** when it was decided */
  t: number;
  /** bought: the team, its contract, and its price to buy on the board when it was chosen, hundredths of a cent */
  team?: string;
  contract?: string;
  ask?: number;
  tickets?: Partial<Record<Arm, string>>;
  /** all three tickets were bought and both rules set. Without it (and without `skip`) the game is set aside: see `problems`, or the service stopped in the middle */
  whole?: true;
  /** not bought: no team in the price range, its window was missed, or Kalshi gave no scheduled start for it */
  skip?: SkipWhy;
  /** a ticket not bought or a rule not set: the game is set aside */
  problems?: string[];
}

/** A game on the board with no scheduled start: when it was first seen so, and last. */
interface NoStart {
  event: string;
  league: string;
  label: string;
  firstMs: number;
  lastMs: number;
}

/** What went wrong, by where: a look at the board, buying a game's tickets, a file, anything else. */
export type FailKind = "board" | "buy" | "file" | "other";
const FAIL_KINDS: readonly FailKind[] = ["board", "buy", "file", "other"];
const FAIL_WORDS: Record<FailKind, string> = {
  board: "Looks at the board that failed",
  buy: "Times a game's tickets could not be bought",
  file: "Times a file could not be written",
  other: "Other",
};
interface Fails {
  times: number;
  lastMs: number;
  last: string;
}

interface ShadowState {
  v: 1;
  /** absent in a file written before the run had a number: run 1 */
  run?: number;
  plan: ShadowPlan;
  sinceMs: number;
  games: ShadowGame[];
  noStart?: NoStart[];
  fails?: Partial<Record<FailKind, Fails>>;
}

/** The team the plan buys in a game: null when neither is in the range, "wait" while a price is missing. */
export function pickSide(game: Pick<LabGame, "sides">, plan: Pick<ShadowPlan, "fromCents" | "toCents">): { contract: string; team: string; ask: number } | null | "wait" {
  if (game.sides.some((s) => !(s.ask > 0))) return "wait";
  const fit = game.sides.filter((s) => s.ask >= plan.fromCents * 100 && s.ask <= plan.toCents * 100).sort((a, b) => a.ask - b.ask || a.contract.localeCompare(b.contract));
  return fit.length ? { contract: fit[0].contract, team: fit[0].team, ask: fit[0].ask } : null;
}

// ---------------------------------------------------------------------------
// the figures
// ---------------------------------------------------------------------------

export interface ArmFigures {
  arm: Arm;
  name: string;
  tickets: number;
  paidCents: number;
  endCents: number;
  aloneCents: number;
  /** what the tickets returned less what they would have returned left alone */
  differenceCents: number;
  contractsBought: number;
  /** contracts traded on top of the buy, when cash was taken out */
  contractsOut: number;
  buyFeeCents: number;
  outFeeCents: number;
  /** the same two, for comparing one kind of ticket with another: contracts traded taking cash out for every 100 bought, and every fee for every $100 paid */
  outPer100Bought: number | null;
  feesPer100PaidCents: number | null;
  differencePer100PaidCents: number | null;
  /** tickets on which the rule filled at least once */
  ruleFilled: number;
  won: number;
  lost: number;
  /** lost tickets that ended with cash back, and that cash */
  lostWithCash: number;
  lostCashCents: number;
  /** the rule filled and the ticket then went the other way: lost after stake back, won after a stop loss */
  filledThenOther: number;
  /** a stop loss: how far under its level it filled, cents a contract, on average and at the furthest */
  underLevelCents: number | null;
  furthestUnderCents: number | null;
}

export interface ShadowGameView {
  event: string;
  league: string;
  game: string;
  /** null for a game Kalshi gave no scheduled start for */
  startsAt: string | null;
  decidedAt: string;
  state: "not bought" | "set aside" | "aged" | "open" | "settled";
  why?: string;
  team?: string;
  askCents?: number;
  result?: string;
  arms?: Array<{ arm: Arm; ticket: string; paidCents: number; endCents: number | null; aloneCents: number | null; rule: string }>;
}

export interface ShadowProblem {
  kind: FailKind;
  what: string;
  times: number;
  lastAt: string;
  last: string;
}

export interface ShadowView {
  ok: true;
  now: string;
  venue: string;
  run: number;
  since: string;
  plan: ShadowPlan;
  planWords: string[];
  /** `noStart`: left the board without Kalshi ever giving a scheduled start. `setAside`: a ticket not bought or a rule not set. `aged`: older than the account keeps tickets for (take the files away before then) */
  games: { decided: number; bought: number; open: number; settled: number; noTeamInRange: number; missedWindow: number; noStart: number; setAside: number; aged: number };
  /** on the board with no scheduled start for NO_START_SEEN_MS or more, by league: none of them is bought until Kalshi gives one */
  noStartNow: { games: number; leagues: Array<{ league: string; games: number }> };
  arms: ArmFigures[];
  /** rules that fired and filled nothing, on every ticket of the run */
  misses: number;
  /** stop losses whose wait started again after a gap in the readings, on every ticket of the run: how many times */
  waitsAgain: number;
  /** what went wrong in this run, by where, each with how many times and the last one. Empty when nothing has */
  problems: ShadowProblem[];
  /** the gaps in the readings and the "too many requests" answers of the account, counted (lab.ts) */
  gaps: GapCount;
  /** when this service started: the feed's own counts are from then, not from the start of the run */
  serviceSince: string;
  recent: ShadowGameView[];
  feed: Record<string, unknown>;
  lastLookAt: string | null;
  lastBoughtAt: string | null;
  /** the last thing that went wrong, and when: it stays after it has been put right (a game not bought on one look is bought on the next) */
  problem?: string;
  problemAt?: string;
}

const cents = (micro: number): number => Math.round(micro / MICRO_PER_CENT) + 0;

// ---------------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------------

export interface ShadowDeps extends LabDeps {
  /** the pause between two tries at one ticket */
  wait?: (ms: number) => Promise<void>;
}

export class LabShadow {
  readonly cfg: ShadowConfig;
  readonly lab: Lab;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly wait: (ms: number) => Promise<void>;
  private state: ShadowState;
  private byEvent = new Map<string, ShadowGame>();
  private booted = false;
  private ready: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private busy = false;
  private lastLookMs = 0;
  private lastBoughtMs = 0;
  private lastError = "";
  private lastErrorMs = 0;
  /** the plan's file is behind what is kept here */
  private dirty = false;
  private noStartSavedMs = 0;
  private readonly startedMs: number;
  /** the game whose tickets are being bought this moment: not shown until it is done */
  private buying = "";

  constructor(cfg: ShadowConfig, deps: ShadowDeps = {}) {
    this.cfg = cfg;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => {});
    this.wait = deps.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.lab = new Lab(cfg.lab, deps);
    this.startedMs = this.now();
    this.state = this.fresh();
  }

  private fresh(): ShadowState {
    return { v: 1, run: this.cfg.run, plan: { ...this.cfg.plan }, sinceMs: this.now(), games: [], noStart: [], fails: {} };
  }

  /** The run a kept file is of: the same plan and the same number carry on. */
  private same(kept: ShadowState): boolean {
    return (kept.run ?? 1) === this.cfg.run && JSON.stringify(kept.plan) === JSON.stringify(this.cfg.plan);
  }

  /** Something went wrong: the last one is shown, and each is counted for the run by where it was. Written down with the next save, never from here (a file that cannot be written must not be tried in a ring). */
  private fail(what: string, err: unknown, kind: FailKind = "other"): void {
    this.lastError = `${what}: ${(err as Error)?.message?.slice(0, 160) ?? "failed"}`;
    this.lastErrorMs = this.now();
    const fails = (this.state.fails ??= {});
    fails[kind] = { times: (fails[kind]?.times ?? 0) + 1, lastMs: this.lastErrorMs, last: this.lastError };
    this.dirty = true;
    // not a file that could not be written: that one must not be answered by writing another
    if (kind === "board" || kind === "buy") this.lab.remark(kind === "board" ? "look_failed" : "buy_failed", this.lastError);
    this.log(`[event-lab-shadow] ${this.lastError}`);
  }

  private path(): string {
    return join(this.cfg.dir, "plan.json");
  }

  private save(): void {
    this.dirty = false;
    this.noStartSavedMs = this.now();
    try {
      mkdirSync(this.cfg.dir, { recursive: true });
      writeFileSync(`${this.path()}.tmp`, JSON.stringify(this.state));
      renameSync(`${this.path()}.tmp`, this.path());
    } catch (err) {
      this.fail("plan.json", err, "file");
    }
  }

  private index(): void {
    this.byEvent = new Map(this.state.games.map((g) => [g.event, g]));
  }

  /**
   * What was kept is read back, once. The same plan and the same run number carry on. Another
   * plan, another number, or a file that does not read, puts the old run aside (the games
   * here, the account through its own "start over") and starts a new one. Never throws.
   */
  private boot(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.booted = true;
      this.lab.boot();
      let kept: ShadowState | null = null;
      let aside = "";
      try {
        if (existsSync(this.path())) {
          const raw = JSON.parse(readFileSync(this.path(), "utf8")) as ShadowState;
          if (raw?.v === 1 && Array.isArray(raw.games) && raw.plan && Number.isFinite(raw.sinceMs)) kept = raw;
          else aside = "plan.json did not read";
        }
      } catch (err) {
        aside = `plan.json did not read: ${(err as Error)?.message?.slice(0, 80) ?? ""}`;
      }
      if (kept && this.same(kept)) {
        this.state = kept;
        this.index();
        return;
      }
      if (kept) aside = JSON.stringify(kept.plan) === JSON.stringify(this.cfg.plan) ? `run ${kept.run ?? 1} was put aside for run ${this.cfg.run}` : "the plan was changed";
      const had = this.lab.record().tickets.length > 0;
      if (existsSync(this.path())) {
        const stamp = new Date(this.now()).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
        try {
          renameSync(this.path(), join(this.cfg.dir, `plan-${stamp}.json`));
        } catch (err) {
          this.fail("putting the old plan aside", err, "file");
        }
      }
      if (had) {
        const reset = await this.lab.reset({ sure: "start over" });
        if (reset.status !== 200) this.fail("putting the old account aside", new Error(String(reset.body.error ?? reset.status)), "file");
      }
      if (aside) this.log(`[event-lab-shadow] a new run was started: ${aside}`);
      this.state = this.fresh();
      this.index();
      this.save();
    })();
    return this.ready;
  }

  start(): void {
    if (this.running || !this.cfg.on) return;
    this.running = true;
    this.lab.start();
    const loop = (): void => {
      if (!this.running) return;
      void this.turn().finally(() => {
        if (!this.running) return;
        this.timer = setTimeout(loop, this.cfg.everyMs);
        this.timer.unref();
      });
    };
    loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.lab.stop();
  }

  private keep(g: ShadowGame): void {
    this.dirty = true;
    this.state.games.push(g);
    this.byEvent.set(g.event, g);
    if (this.state.games.length > GAMES_KEPT) {
      for (const old of this.state.games.splice(0, this.state.games.length - GAMES_KEPT)) this.byEvent.delete(old.event);
    }
  }

  private drop(g: ShadowGame): void {
    this.dirty = true;
    const i = this.state.games.indexOf(g);
    if (i >= 0) this.state.games.splice(i, 1);
    this.byEvent.delete(g.event);
  }

  /**
   * The games on the board with no scheduled start, kept from one look to the next. One that
   * has a start now is taken off the list and goes through its window like any other. One no
   * look has found for NO_START_GONE_MS has left the board: when it was seen without a start
   * for NO_START_SEEN_MS or more it is decided, not bought, and counted.
   */
  private withoutStart(games: readonly LabGame[], now: number): void {
    const list = (this.state.noStart ??= []);
    const kept = new Map(list.map((w) => [w.event, w]));
    for (const g of games) {
      if (g.closeMs || this.byEvent.has(g.event)) continue;
      const w = kept.get(g.event);
      if (g.startMs !== null) {
        if (w) {
          list.splice(list.indexOf(w), 1);
          this.dirty = true;
        }
        continue;
      }
      if (w) w.lastMs = now;
      else {
        list.push({ event: g.event, league: g.league, label: g.label, firstMs: now, lastMs: now });
        this.dirty = true;
      }
    }
    for (const w of [...list]) {
      if (now - w.lastMs < NO_START_GONE_MS) continue;
      list.splice(list.indexOf(w), 1);
      this.dirty = true;
      if (w.lastMs - w.firstMs >= NO_START_SEEN_MS) this.keep({ event: w.event, league: w.league, label: w.label, startMs: null, t: now, skip: "nostart" });
    }
    if (list.length && now - this.noStartSavedMs >= NO_START_SAVE_MS) this.dirty = true;
  }

  /** One look at the board: every game in its window is decided, once. Never throws. */
  async turn(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.boot();
      const now = this.now();
      this.lastLookMs = now;
      let games: LabGame[];
      try {
        games = await this.lab.games();
      } catch (err) {
        this.fail("the board", err, "board");
        return;
      }
      this.withoutStart(games, now);
      const { leadFromMin, leadToMin } = this.cfg.plan;
      for (const g of games) {
        if (g.closeMs || g.startMs === null || this.byEvent.has(g.event)) continue;
        // a game whose window was over before the run began is not part of the run
        if (g.startMs - leadToMin * 60_000 < this.state.sinceMs) continue;
        const lead = g.startMs - now;
        if (lead > leadFromMin * 60_000) continue;
        const base = { event: g.event, league: g.league, label: g.label, startMs: g.startMs, t: now };
        if (lead < leadToMin * 60_000) {
          this.keep({ ...base, skip: "late" });
          continue;
        }
        const pick = pickSide(g, this.cfg.plan);
        if (pick === "wait") continue;
        if (!pick) {
          this.keep({ ...base, skip: "price" });
          continue;
        }
        await this.buyGame({ ...base, team: pick.team, contract: pick.contract, ask: pick.ask, tickets: {} });
      }
    } catch (err) {
      this.fail("a look at the board", err);
    } finally {
      // what was decided, and what went wrong, on this look
      if (this.dirty) this.save();
      this.busy = false;
    }
  }

  /**
   * The three tickets of one game, one after another on the book as it stands. The game is
   * written down before anything is bought, so a restart in the middle never buys it twice.
   * A ticket that cannot be bought is tried again twice, a few seconds apart, and the first
   * that still cannot ends the game there. When that was the first ticket, nothing was bought:
   * the game is forgotten and tried again on the next look while its window lasts. When a
   * ticket was already bought, the game is set aside.
   */
  private async buyGame(g: ShadowGame): Promise<void> {
    const { plan } = this.cfg;
    const problems: string[] = [];
    this.buying = g.event;
    this.keep(g);
    this.save();
    try {
      await this.buyArms(g, plan, problems);
    } finally {
      this.buying = "";
    }
    if (!Object.keys(g.tickets ?? {}).length) {
      this.drop(g);
      this.fail(`buying ${g.event}`, new Error(problems[0] ?? "nothing was bought"), "buy");
      this.save();
      return;
    }
    if (problems.length) {
      g.problems = problems;
      this.fail(`buying ${g.event}`, new Error(problems.join("; ")), "buy");
    } else g.whole = true;
    this.save();
  }

  private async buyArms(g: ShadowGame, plan: ShadowPlan, problems: string[]): Promise<void> {
    for (const arm of ARMS) {
      let id = "";
      let why = "";
      for (let tried = 0; !id && tried <= BUY_AGAIN_MS.length; tried += 1) {
        if (tried) await this.wait(BUY_AGAIN_MS[tried - 1]);
        const bought = await this.lab.buy({ contract: g.contract, dollars: plan.stake, expect: 1 }, shadowTag(g.event, arm));
        id = bought.status === 201 ? String((bought.body.ticket as { id?: unknown })?.id ?? "") : "";
        why = String(bought.body.error ?? bought.status);
      }
      if (!id) {
        problems.push(`${ARM_NAME[arm]}: not bought: ${why}`);
        return;
      }
      (g.tickets ??= {})[arm] = id;
      this.lastBoughtMs = this.now();
      if (arm === "none") continue;
      const set = await this.lab.setRule(arm === "back" ? { ticket: id, stakeBack: true, holdSec: 0 } : { ticket: id, stopLoss: plan.stopLoss, holdSec: plan.holdSec });
      const rule = this.lab.record().tickets.find((t) => t.id === id)?.rule;
      if (set.status !== 201 || !(arm === "back" ? rule?.ins.back : rule?.ins.limit)) problems.push(`${ARM_NAME[arm]}: the rule was not set: ${String(set.body.error ?? rule?.notes.join(" ") ?? set.status)}`);
    }
  }

  // -------------------------------------------------------------------------
  // what the page reads
  // -------------------------------------------------------------------------

  view(shownGames: number = SHADOW_GAMES_SHOWN): ShadowView {
    if (!this.booted) {
      // the first look has not been taken yet: what is on disk is read, and nothing is put aside here
      this.lab.boot();
      try {
        const raw = existsSync(this.path()) ? (JSON.parse(readFileSync(this.path(), "utf8")) as ShadowState) : null;
        if (raw?.v === 1 && Array.isArray(raw.games) && raw.plan && this.same(raw)) {
          this.state = raw;
          this.index();
        }
      } catch {
        // read again by the first look
      }
    }
    const now = this.now();
    const record = this.lab.record();
    const tickets = new Map(record.tickets.map((t) => [t.id, t]));
    const fills = new Map<string, LabFill[]>();
    for (const f of record.fills) {
      const list = fills.get(f.ticket);
      if (list) list.push(f);
      else fills.set(f.ticket, [f]);
    }
    const sums = new Map<Arm, { n: number; cost: number; end: number; alone: number; bought: number; out: number; buyFee: number; outFee: number; filled: number; won: number; lost: number; lostCash: number; lostCashMicro: number; other: number; underQty: number; under: number; furthest: number }>(
      ARMS.map((a) => [a, { n: 0, cost: 0, end: 0, alone: 0, bought: 0, out: 0, buyFee: 0, outFee: 0, filled: 0, won: 0, lost: 0, lostCash: 0, lostCashMicro: 0, other: 0, underQty: 0, under: 0, furthest: 0 }]),
    );
    const count = { decided: 0, bought: 0, open: 0, settled: 0, noTeamInRange: 0, missedWindow: 0, noStart: 0, setAside: 0, aged: 0 };
    const rows: Array<{ view: ShadowGameView; mine: LabTicket[] }> = [];
    const resultOf = (tk: LabTicket): string => (tk.settle === PAYOUT ? "won" : tk.settle === 0 ? "lost" : "level");

    for (const g of this.state.games) {
      if (g.event === this.buying) continue;
      count.decided += 1;
      const base = { event: g.event, league: g.league, game: g.label, startsAt: g.startMs === null ? null : new Date(g.startMs).toISOString(), decidedAt: new Date(g.t).toISOString() };
      if (g.skip) {
        if (g.skip === "price") count.noTeamInRange += 1;
        else if (g.skip === "late") count.missedWindow += 1;
        else count.noStart += 1;
        const why = g.skip === "price" ? `no team from ${this.state.plan.fromCents}¢ to ${this.state.plan.toCents}¢` : g.skip === "late" ? "its window was missed" : "Kalshi gave no scheduled start for it";
        rows.push({ view: { ...base, state: "not bought", why }, mine: [] });
        continue;
      }
      const found = ARMS.map((arm) => tickets.get(g.tickets?.[arm] ?? ""));
      const mine = found.filter((t): t is LabTicket => !!t);
      const shown = { ...base, team: g.team, askCents: (g.ask ?? 0) / 100 };
      if (!g.whole) {
        count.setAside += 1;
        rows.push({ view: { ...shown, state: "set aside", why: g.problems?.join("; ") || "the service stopped while its tickets were being bought" }, mine });
        continue;
      }
      if (mine.length < ARMS.length) {
        // every ticket was bought and a rule set on it; the account has since let the oldest settled ones go
        count.aged += 1;
        rows.push({ view: { ...shown, state: "aged", why: "older than the account keeps tickets for" }, mine });
        continue;
      }
      count.bought += 1;
      if (!mine.every((t) => t.state === "settled")) {
        count.open += 1;
        rows.push({ view: { ...shown, state: "open" }, mine });
        continue;
      }
      count.settled += 1;
      rows.push({ view: { ...shown, state: "settled", result: resultOf(mine[0]) }, mine });
      ARMS.forEach((arm, k) => {
        const tk = mine[k];
        const s = sums.get(arm);
        if (!s) return;
        const settle = tk.settle ?? 0;
        s.n += 1;
        s.cost += tk.cost;
        s.end += tk.back + (tk.payout ?? 0);
        s.alone += tk.qty0 * settle;
        s.bought += tk.qty0;
        if (settle === PAYOUT) s.won += 1;
        if (settle === 0) {
          s.lost += 1;
          if (tk.back > 0) {
            s.lostCash += 1;
            s.lostCashMicro += tk.back;
          }
        }
        let ruled = false;
        for (const f of fills.get(tk.id) ?? []) {
          if (f.kind === "buy") {
            s.buyFee += f.fee;
            continue;
          }
          s.out += f.qty;
          s.outFee += f.fee;
          if (f.kind === "stake_back" || f.kind === "stop_loss") ruled = true;
          if (f.kind === "stop_loss" && f.level) {
            const under = Math.max(0, f.level - f.price);
            s.underQty += f.qty;
            s.under += under * f.qty;
            s.furthest = Math.max(s.furthest, under);
          }
        }
        if (ruled) {
          s.filled += 1;
          if ((arm === "back" && settle === 0) || (arm === "stop" && settle === PAYOUT)) s.other += 1;
        }
      });
    }
    // the last games, newest first, with each ticket's own line
    const armOf = (tk: LabTicket): Arm => (ARMS.find((a) => tk.tag?.endsWith(`:${a}`)) ?? "none");
    const recent = rows.slice(-shownGames).reverse().map(({ view, mine }) => ({
      ...view,
      ...(mine.length
        ? {
            arms: mine.map((tk) => ({
              arm: armOf(tk),
              ticket: tk.id,
              paidCents: cents(tk.cost),
              endCents: tk.state === "settled" ? cents(tk.back + (tk.payout ?? 0)) : null,
              aloneCents: tk.state === "settled" ? cents(tk.qty0 * (tk.settle ?? 0)) : null,
              rule: this.lab.rulesLine(tk),
            })),
          }
        : {}),
    }));

    const arms: ArmFigures[] = ARMS.map((arm) => {
      const s = sums.get(arm) as NonNullable<ReturnType<typeof sums.get>>;
      return {
        arm,
        name: ARM_NAME[arm],
        tickets: s.n,
        paidCents: cents(s.cost),
        endCents: cents(s.end),
        aloneCents: cents(s.alone),
        differenceCents: cents(s.end - s.alone),
        contractsBought: s.bought / 100,
        contractsOut: s.out / 100,
        buyFeeCents: cents(s.buyFee),
        outFeeCents: cents(s.outFee),
        outPer100Bought: s.bought ? Math.round((s.out / s.bought) * 1_000) / 10 : null,
        feesPer100PaidCents: s.cost ? cents(((s.buyFee + s.outFee) / s.cost) * 100 * MICRO_PER_DOLLAR) : null,
        differencePer100PaidCents: s.cost ? cents(((s.end - s.alone) / s.cost) * 100 * MICRO_PER_DOLLAR) : null,
        ruleFilled: s.filled,
        won: s.won,
        lost: s.lost,
        lostWithCash: s.lostCash,
        lostCashCents: cents(s.lostCashMicro),
        filledThenOther: s.other,
        underLevelCents: s.underQty ? Math.round(s.under / s.underQty) / 100 : null,
        furthestUnderCents: s.underQty ? s.furthest / 100 : null,
      };
    });
    const misses = record.tickets.reduce((n, t) => n + (t.rule?.misses ?? 0) + t.past.reduce((m, r) => m + r.misses, 0), 0);
    const waitsAgain = record.tickets.reduce((n, t) => n + (t.rule?.again ?? 0) + t.past.reduce((m, r) => m + (r.again ?? 0), 0), 0);
    // a game listed a few minutes ago is still having its start read: only one that has stood without it is shown
    const standing = (this.state.noStart ?? []).filter((w) => w.lastMs - w.firstMs >= NO_START_SEEN_MS);
    const leagues = new Map<string, number>();
    for (const w of standing) leagues.set(w.league, (leagues.get(w.league) ?? 0) + 1);
    const problems: ShadowProblem[] = FAIL_KINDS.flatMap((kind) => {
      const f = this.state.fails?.[kind];
      return f?.times ? [{ kind, what: FAIL_WORDS[kind], times: f.times, lastAt: new Date(f.lastMs).toISOString(), last: f.last }] : [];
    });
    return {
      ok: true,
      now: new Date(now).toISOString(),
      venue: "Kalshi",
      run: this.state.run ?? 1,
      since: new Date(this.state.sinceMs).toISOString(),
      plan: this.state.plan,
      planWords: planWords(this.state.plan, [...new Set(this.cfg.lab.series.map(leagueOf))]),
      games: count,
      noStartNow: { games: standing.length, leagues: [...leagues].map(([league, games]) => ({ league, games })).sort((a, b) => b.games - a.games || a.league.localeCompare(b.league)) },
      arms,
      misses,
      waitsAgain,
      problems,
      gaps: this.lab.gaps(),
      serviceSince: new Date(this.startedMs).toISOString(),
      recent,
      feed: this.lab.health(),
      lastLookAt: this.lastLookMs ? new Date(this.lastLookMs).toISOString() : null,
      lastBoughtAt: this.lastBoughtMs ? new Date(this.lastBoughtMs).toISOString() : null,
      ...(this.lastError ? { problem: this.lastError, problemAt: new Date(this.lastErrorMs).toISOString() } : {}),
    };
  }

  /** Every game the run decided, one row each, with its three tickets side by side. */
  gamesCsv(): string {
    const cell = (v: unknown): string => {
      const t = String(v ?? "");
      return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const usd = (c: number | null | undefined): string => (c === null || c === undefined ? "" : (c / 100).toFixed(2));
    const cols = ["event", "league", "game", "starts_at", "decided_at", "state", "why", "team", "price_to_buy_c", "result"];
    for (const a of ARMS) cols.push(`${a}_ticket`, `${a}_paid_usd`, `${a}_end_usd`, `${a}_left_alone_usd`, `${a}_rule`);
    const rows = this.view(GAMES_KEPT).recent.reverse().map((g) => {
      const row: unknown[] = [g.event, g.league, g.game, g.startsAt, g.decidedAt, g.state, g.why ?? "", g.team ?? "", g.askCents ?? "", g.result ?? ""];
      for (const a of ARMS) {
        const t = g.arms?.find((x) => x.arm === a);
        row.push(t?.ticket ?? "", usd(t?.paidCents), usd(t?.endCents), usd(t?.aloneCents), t?.rule ?? "");
      }
      return row;
    });
    return [cols, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
  }
}
