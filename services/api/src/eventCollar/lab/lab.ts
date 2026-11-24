/**
 * THE PRIVATE TEST VERSION of Lock in: every feature on one venue, on live prices, with a paper
 * account. Not public: the service that mounts it answers these routes to the operator only.
 *
 * WHAT IT IS. A member's account as it would be on Kalshi, kept here instead of there: buy a
 * ticket on a game, lock in by hand, set stake back and a stop loss to run on their own, and
 * see what each did against what the ticket would have paid left alone. The prices, the sizes
 * and the results are Kalshi's, read live from its public market data (labKalshi.ts). The
 * orders are not sent: each one is filled here against the book as it really stood a moment
 * after the decision (labBook.ts), with Kalshi's fee.
 *
 * THE RULES ARE THE ENGINE'S. Stake back and the stop loss are sportsVenues/standing.ts, the
 * same `newInstruction` and `step` the standing engine runs for a partner and the replay
 * measures on every ticket. This file is the other half: where that engine tells a partner to
 * trade, here the order is filled on paper. The engine calls the stop loss a loss limit.
 *
 * WHAT IS PAPER AND WHAT IS NOT.
 *   real    the games, the book, its sizes, the fee, the scheduled start, the result
 *   paper   the balance, and the fill: a real order would arrive a little later than a second
 *           read of the book does, behind any order that got there first, and it would move
 *           the book for the next one. Each fill carries the reading the rule fired on and the
 *           reading it was filled on, so the gap is on the record and not assumed away.
 *
 * HOW EACH ORDER IS FILLED.
 *   buy              the offers within 2 cents of the best, most contracts the money buys
 *   lock by hand     the buyers within 2 cents of the best, for the size shown, or not at all:
 *                    if the price has moved under what was shown, nothing is locked
 *   stake back       when the engine says the price is there, the book is read again and the
 *                    fewest contracts that return what is still at risk are filled, all or
 *                    none. If the book no longer returns it, nothing fills and the rule waits
 *   stop loss        when the engine says the price has fallen to the level (and stayed there
 *                    for the wait chosen), the book is read again and the whole ticket is
 *                    filled down to 2 cents under the price seen. What does not fill is tried
 *                    again on the next reading
 *
 * WHAT IS AT RISK. A rule is set on what the ticket still has at risk: what it cost, less the
 * cash already taken out of it. That is handed to the engine as the price paid for the
 * contracts still held, so "stake back" on a ticket that was part locked returns the rest.
 *
 * ONE LOOP. Every few seconds the books of the contracts held are read in one call, the rules
 * are run on them, and once in a while the results are read. With no ticket open nothing is
 * read. Everything that changes the account goes through one queue, so a rule firing and a tap
 * on the page never act on the same ticket at once.
 *
 * ON DISK, under the lab's own folder:
 *   state.json               the account, the tickets and the fills
 *   log-<day>.jsonl          a line for everything that happened, with the readings behind it. Kinds:
 *                            buy, lock, stake_back, stop_loss (the fills), rule_set, rule_fired,
 *                            rule_miss, rule_wait_again, rule_end, settle, pause, reset
 *   prices-<day>.jsonl       the best buyer and offer of every contract held, as they changed:
 *                            [ms, contract, bid, bidQty, ask, askQty]
 *   state-<when>.json        the account as it stood before each "start over"
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FeeTerms } from "../../sportsVenues/analytics";
import { MICRO_PER_CENT, PAYOUT, TIERS, TIER_NAME, TIER_SHARE, buyFee, centsOf as centsOfMath, stakeCharged, tierSold, type Tier } from "../../sportsVenues/lockMath";
import { MAX_LOSS_SHARE, SIGNAL_SLACK, instructionView, newInstruction, step, type Action, type Instruction, type InstructionAsk, type Picked } from "../../sportsVenues/standing";
import { BACK_SHARE, LIMIT_LEVELS, LOCK_MAX_BID, LOCK_MIN_BID } from "../../sportsVenues/tapeReplay";
import { BALANCE_STEP_DIRECT, avgPrice, buyForBudget, fewestToReturn, settleOrder, walkBids, type Book, type Level, type Walk } from "./labBook";
import { CONTRACT_NAME, KalshiLabVenue, LAB_SERIES_DEFAULT, SERIES_NAME, seriesOf, type LabGame, type LabVenue } from "./labKalshi";

const MICRO_PER_DOLLAR = 1_000_000;
/** micro-dollars as whole cents; nothing is 0 and never the -0 a rounding of nothing gives */
const centsOf = (micro: number, round: "down" | "up"): number => centsOfMath(micro, round) + 0;
/** a book this old or newer is "the price now" */
export const BOOK_FRESH_MS = 60_000;
export const RESULTS_EVERY_MS = 30_000;
export const GAMES_KEPT_MS = 20_000;
export const PRICE_LINE_EVERY_MS = 60_000;
export const HOLD_SECONDS: readonly number[] = [0, 15, 30, 60, 120, 300];
/** a stop loss's wait counts readings no further apart than this (or four turns of the loop, when that is longer) */
export const WAIT_GAP_MS = 15_000;
const FILLS_KEPT = 20_000;
const TICKETS_KEPT = 3_000;
const ARCHIVES_KEPT = 10;
/** how many games' scheduled starts are read on one reading of the board: the rest fill in on the next ones */
const STARTS_PER_READ = 24;

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------

export interface LabConfig {
  on: boolean;
  dir: string;
  startCash: number;
  maxStake: number;
  maxOpen: number;
  everyMs: number;
  series: string[];
  keepDays: number;
  budgetBytes: number;
}

const within = (raw: string | undefined, fallback: number, lo: number, hi: number): number => {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

/**
 * Env:  EVENT_X_LAB             off, 0, false or no takes the test version away (its routes answer 404). On otherwise
 *       EVENT_X_LAB_DIR         where it keeps its files (the service gives the default: a folder beside its ledger)
 *       EVENT_X_LAB_CASH        the paper balance a new account starts with, dollars (1000)
 *       EVENT_X_LAB_MAX_STAKE   the most one ticket may cost, dollars (500)
 *       EVENT_X_LAB_MAX_OPEN    the most tickets open at once, 1 to 50 (20)
 *       EVENT_X_LAB_EVERY_SEC   how often the books of the contracts held are read, 1 to 60 seconds (3)
 *       EVENT_X_LAB_SERIES      Kalshi's game series to list, comma separated (KXNFLGAME,KXNBAGAME,KXNHLGAME,KXMLBGAME)
 */
export function labConfigFromEnv(env: Record<string, string | undefined>, defaultDir: string): LabConfig {
  const named = (env.EVENT_X_LAB_SERIES ?? "").split(",").map((s) => s.trim().toUpperCase()).filter((s) => SERIES_NAME.test(s));
  return {
    on: !/^(off|0|false|no)$/i.test((env.EVENT_X_LAB ?? "").trim()),
    dir: env.EVENT_X_LAB_DIR?.trim() || defaultDir,
    startCash: Math.round(within(env.EVENT_X_LAB_CASH, 1_000, 10, 1_000_000)) * MICRO_PER_DOLLAR,
    maxStake: Math.round(within(env.EVENT_X_LAB_MAX_STAKE, 500, 1, 100_000)) * MICRO_PER_DOLLAR,
    maxOpen: Math.round(within(env.EVENT_X_LAB_MAX_OPEN, 20, 1, 50)),
    everyMs: Math.round(within(env.EVENT_X_LAB_EVERY_SEC, 3, 1, 60) * 1000),
    series: named.length ? [...new Set(named)] : [...LAB_SERIES_DEFAULT],
    keepDays: 30,
    budgetBytes: 150 * 1024 * 1024,
  };
}

// ---------------------------------------------------------------------------
// what is kept
// ---------------------------------------------------------------------------

export type FillKind = "buy" | "lock" | "stake_back" | "stop_loss";

export interface LabFill {
  id: string;
  ticket: string;
  t: number;
  kind: FillKind;
  /** a lock by hand: which one (a tier, "back", "all") */
  option?: string;
  qty: number;
  /** the average price and the worst one taken, hundredths of a cent */
  price: number;
  worst: number;
  levels: Level[];
  /** the fills at their prices, the fee with its rounding, and what the balance moved by (under zero for a buy), micro-dollars */
  gross: number;
  fee: number;
  cash: number;
  /** a rule's fill: the reading the rule fired on, the price its level stands at, the least it would take, and how long the fill came after */
  seen?: { t: number; bid: number; bidQty: number };
  level?: number;
  minPrice?: number;
  waitMs?: number;
}

export interface RuleAsk {
  stakeBack: boolean;
  /** the share of what is at risk the ticket is cashed out at, percent: one of the engine's levels */
  stopLoss: number | null;
  /** or the most to lose on the ticket, whole cents */
  maxLossCents: number | null;
  /** leave the choice to the ticket (the engine's own pick) */
  choose: boolean;
  /** how long the price must stay at or under the stop loss before the ticket is cashed out */
  holdSec: number;
}

export interface LabRule {
  ins: Instruction;
  ask: RuleAsk;
  picked?: Picked;
  notes: string[];
  state: "watching" | "done" | "ended";
  why?: string;
  endedMs?: number;
  /** times it fired and nothing filled */
  misses: number;
}

export interface LabTicket {
  id: string;
  contract: string;
  event: string;
  series: string;
  league: string;
  team: string;
  game: string;
  startMs: number | null;
  /** the series' fee when it was bought */
  theta: number;
  boughtMs: number;
  /** hundredths of a contract bought, and still held */
  qty0: number;
  qty: number;
  /** the average price paid, hundredths of a cent */
  price: number;
  /** what it cost with the fee, and the cash taken out of it since, micro-dollars */
  cost: number;
  back: number;
  state: "open" | "closed" | "settled";
  rule: LabRule | null;
  /** the rules it had before, oldest first */
  past: LabRule[];
  /** what one contract settled at, hundredths of a cent, and what the contracts still held paid */
  settle?: number;
  settledMs?: number;
  payout?: number;
}

export interface LabState {
  v: 1;
  /** the last fill's number and the last ticket's */
  seq: number;
  tseq: number;
  startCash: number;
  cash: number;
  createdMs: number;
  /** the rules are not run while this is true */
  paused: boolean;
  tickets: LabTicket[];
  fills: LabFill[];
}

export type Answer = { status: number; body: Record<string, unknown> };
const refuse = (status: number, error: string, more: Record<string, unknown> = {}): Answer => ({ status, body: { ok: false, error, ...more } });

// ---------------------------------------------------------------------------
// arithmetic on a ticket
// ---------------------------------------------------------------------------

const feeOf = (tk: Pick<LabTicket, "theta">): FeeTerms => ({ theta: tk.theta });
/** What the ticket still has at risk: what it cost less the cash taken out of it, micro-dollars. */
export const atRisk = (tk: Pick<LabTicket, "cost" | "back">): number => Math.max(0, tk.cost - tk.back);
const upToCent = (micro: number): number => Math.ceil(micro / MICRO_PER_CENT - 1e-9) * MICRO_PER_CENT;
const dollars = (micro: number): string => `$${(Math.round(micro / MICRO_PER_CENT) / 100).toFixed(2)}`;
const centsWords = (price: number): string => `${Math.round(price) / 100}¢`;
const contractsWords = (qty: number): string => (qty / 100).toFixed(2);

/**
 * The price paid, as the engine is told it: the lowest price at which the contracts still held,
 * with the engine's own fee to open them, cost what the ticket still has at risk or more. 0
 * when nothing is at risk.
 */
export function effectivePaid(tk: Pick<LabTicket, "qty" | "cost" | "back" | "theta">): number {
  const risk = atRisk(tk);
  if (risk <= 0 || tk.qty < 1) return 0;
  const fee = feeOf(tk);
  const costs = (p: number): number => tk.qty * (p + buyFee(fee, p));
  let lo = 1;
  let hi = PAYOUT - 1;
  if (costs(hi) < risk) return hi;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (costs(mid) >= risk) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export interface LockOption {
  id: Tier | "back" | "all";
  name: string;
  /** hundredths of a contract locked, and left riding */
  qty: number;
  rides: number;
  /** what lands in the balance when the lock fills, and the fee in it, micro-dollars */
  cash: number;
  fee: number;
  walk: Walk;
}

/** The locks a ticket can take against a book: the three sizes, stake back when it leaves something riding, and everything. */
export function lockOptions(tk: Pick<LabTicket, "qty" | "cost" | "back" | "theta">, book: Book | null | undefined): { options: LockOption[]; note?: string } {
  const top = book?.bids[0]?.price ?? 0;
  if (!book || !top) return { options: [], note: "The book shows no buyer on this side right now." };
  if (top < LOCK_MIN_BID || top > LOCK_MAX_BID) return { options: [], note: `The price is ${centsWords(top)}. Outside 5¢ to 95¢ the result is all but known and no lock is offered.` };
  const min = Math.max(LOCK_MIN_BID, top - SIGNAL_SLACK);
  const made = (id: LockOption["id"], name: string, w: Walk | null, want: number | null): LockOption[] => {
    if (!w || w.qty < 1 || (want !== null && w.qty !== want)) return [];
    const s = settleOrder(w, "sell", tk.theta, BALANCE_STEP_DIRECT);
    return s.change > 0 ? [{ id, name, qty: w.qty, rides: tk.qty - w.qty, cash: s.change, fee: s.fee, walk: w }] : [];
  };
  const options: LockOption[] = [];
  for (const tier of TIERS) {
    const want = tierSold(tk.qty, tier);
    if (want >= 1 && want < tk.qty) options.push(...made(tier, TIER_NAME[tier], walkBids(book.bids, want, min), want));
  }
  const risk = atRisk(tk);
  if (risk > 0 && tk.qty > 1) options.push(...made("back", "Stake back", fewestToReturn(book.bids, upToCent(risk), min, tk.qty - 1, tk.theta), null));
  options.push(...made("all", "Cash out", walkBids(book.bids, tk.qty, min), tk.qty));
  return options.length ? { options } : { options, note: "There are not enough buyers within 2¢ of the price for a lock right now." };
}

/** The engine's words, in the page's: its loss limit is the stop loss here. */
const pageWords = (s: string): string => s.replace(/\bloss limit\b/g, "stop loss").replace(/\bLoss limit\b/g, "Stop loss").replace(/\bthe customer\b/g, "you").replace(/\byou names\b/g, "you name");

// ---------------------------------------------------------------------------
// the lab
// ---------------------------------------------------------------------------

export interface LabDeps {
  venue?: LabVenue;
  now?: () => number;
  log?: (line: string) => void;
}

export class Lab {
  readonly cfg: LabConfig;
  private readonly venue: LabVenue;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private state: LabState;
  private booted = false;
  private readonly books = new Map<string, Book>();
  private readonly priceLines = new Map<string, { bid: number; ask: number; t: number }>();
  private gamesKept: { at: number; games: LabGame[] } | null = null;
  private chain: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private passes = 0;
  private lastPassMs = 0;
  private lastBooksMs = 0;
  private lastResultsMs = 0;
  private lastPruneDay = "";
  private missedReads = 0;
  private lastError = "";
  private dirty = false;

  constructor(cfg: LabConfig, deps: LabDeps = {}) {
    this.cfg = cfg;
    this.now = deps.now ?? Date.now;
    this.venue = deps.venue ?? new KalshiLabVenue({ now: this.now });
    this.log = deps.log ?? (() => {});
    this.state = this.fresh();
  }

  private fresh(): LabState {
    return { v: 1, seq: 0, tseq: 0, startCash: this.cfg.startCash, cash: this.cfg.startCash, createdMs: this.now(), paused: false, tickets: [], fills: [] };
  }

  // -------------------------------------------------------------------------
  // disk
  // -------------------------------------------------------------------------

  private fail(what: string, err: unknown): void {
    this.lastError = `${what}: ${(err as Error)?.message?.slice(0, 160) ?? "failed"}`;
    this.log(`[event-lab] ${this.lastError}`);
  }

  /** What was kept is read back, once. A file that does not read starts a new account and is left where it is, under another name. Never throws. */
  boot(): void {
    if (this.booted) return;
    this.booted = true;
    try {
      mkdirSync(this.cfg.dir, { recursive: true });
      const path = join(this.cfg.dir, "state.json");
      if (!existsSync(path)) return;
      const raw = JSON.parse(readFileSync(path, "utf8")) as LabState;
      if (raw?.v !== 1 || !Array.isArray(raw.tickets) || !Array.isArray(raw.fills) || !Number.isFinite(raw.cash) || !Number.isFinite(raw.seq) || !Number.isFinite(raw.tseq)) {
        renameSync(path, join(this.cfg.dir, `state-unread-${this.now()}.json`));
        this.fail("start-up", new Error("state.json did not read: a new account was started and the file was kept beside it"));
        return;
      }
      this.state = raw;
      // a rule's wait starts again: what the price did while the service was down was not seen
      for (const tk of this.state.tickets) if (tk.rule?.state === "watching") tk.rule.ins.underSinceMs = null;
    } catch (err) {
      this.fail("start-up", err);
    }
  }

  private save(): void {
    this.dirty = false;
    try {
      const path = join(this.cfg.dir, "state.json");
      writeFileSync(`${path}.tmp`, JSON.stringify(this.state));
      renameSync(`${path}.tmp`, path);
    } catch (err) {
      this.fail("state.json", err);
    }
  }

  private day(t: number): string {
    return new Date(t).toISOString().slice(0, 10);
  }

  private note(kind: string, data: Record<string, unknown>): void {
    const t = this.now();
    try {
      appendFileSync(join(this.cfg.dir, `log-${this.day(t)}.jsonl`), `${JSON.stringify({ t, kind, ...data })}\n`);
    } catch (err) {
      this.fail("log", err);
    }
  }

  private priceLine(contract: string, book: Book): void {
    const bid = book.bids[0];
    const ask = book.asks[0];
    const last = this.priceLines.get(contract);
    if (last && last.bid === (bid?.price ?? 0) && last.ask === (ask?.price ?? 0) && book.t - last.t < PRICE_LINE_EVERY_MS) return;
    this.priceLines.set(contract, { bid: bid?.price ?? 0, ask: ask?.price ?? 0, t: book.t });
    try {
      appendFileSync(join(this.cfg.dir, `prices-${this.day(book.t)}.jsonl`), `${JSON.stringify([book.t, contract, bid?.price ?? 0, bid?.qty ?? 0, ask?.price ?? 0, ask?.qty ?? 0])}\n`);
    } catch (err) {
      this.fail("prices", err);
    }
  }

  /** Old price files go, oldest first, past the days kept or the room given; the account, the logs and the last archives stay. */
  prune(): void {
    try {
      const names = readdirSync(this.cfg.dir);
      const cutoff = this.day(this.now() - this.cfg.keepDays * 86_400_000);
      const sized = names.map((name) => ({ name, bytes: statSync(join(this.cfg.dir, name)).size }));
      let total = sized.reduce((n, f) => n + f.bytes, 0);
      for (const f of sized.filter((x) => /^prices-\d{4}-\d{2}-\d{2}\.jsonl$/.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
        const day = f.name.slice(7, 17);
        if (day === this.day(this.now())) continue;
        if (day < cutoff || total > this.cfg.budgetBytes) {
          unlinkSync(join(this.cfg.dir, f.name));
          total -= f.bytes;
        }
      }
      const archives = names.filter((n) => /^state-\d{8}T\d{6}Z\.json$/.test(n)).sort();
      for (const name of archives.slice(0, Math.max(0, archives.length - ARCHIVES_KEPT))) unlinkSync(join(this.cfg.dir, name));
    } catch (err) {
      this.fail("prune", err);
    }
  }

  // -------------------------------------------------------------------------
  // the queue and the loop
  // -------------------------------------------------------------------------

  /** One thing at a time changes the account. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    this.boot();
    const run = this.chain.then(fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  start(): void {
    if (this.running || !this.cfg.on) return;
    this.boot();
    this.running = true;
    const loop = (): void => {
      if (!this.running) return;
      const t0 = this.now();
      void this.pass()
        .catch((err) => this.fail("pass", err))
        .finally(() => {
          if (!this.running) return;
          this.timer = setTimeout(loop, Math.max(250, this.cfg.everyMs - (this.now() - t0)));
          // the service's own server keeps the process alive; this loop alone must not
          this.timer.unref();
        });
    };
    loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One turn of the loop: the books of the tickets open, the rules on them, and now and then the results. Never throws. */
  pass(): Promise<void> {
    return this.serial(async () => {
      const now = this.now();
      this.passes += 1;
      this.lastPassMs = now;
      const open = this.state.tickets.filter((t) => t.state === "open");
      for (const c of [...this.books.keys()]) if (!open.some((t) => t.contract === c)) this.books.delete(c);
      if (open.length) {
        let books: Map<string, Book> | null = null;
        try {
          books = await this.venue.books(open.map((t) => t.contract));
        } catch {
          this.missedReads += 1;
        }
        if (books) {
          this.lastBooksMs = this.now();
          const before = new Map([...this.books].map(([c, b]) => [c, b.t]));
          for (const [contract, book] of books) {
            this.books.set(contract, book);
            this.priceLine(contract, book);
          }
          for (const tk of open) {
            try {
              await this.runRule(tk, books.get(tk.contract), before.get(tk.contract));
            } catch (err) {
              this.fail(`rule on ${tk.id}`, err);
            }
          }
        }
      }
      if (now - this.lastResultsMs >= RESULTS_EVERY_MS) {
        this.lastResultsMs = now;
        await this.readResults();
      }
      if (this.day(now) !== this.lastPruneDay) {
        this.lastPruneDay = this.day(now);
        this.prune();
      }
      if (this.dirty) this.save();
    });
  }

  // -------------------------------------------------------------------------
  // the rules
  // -------------------------------------------------------------------------

  private endRule(tk: LabTicket, state: "done" | "ended", why: string): void {
    const rule = tk.rule;
    if (!rule || rule.state !== "watching") return;
    rule.state = state;
    rule.why = why;
    rule.endedMs = this.now();
    rule.ins.state = state === "done" ? "done" : "stopped";
    this.note("rule_end", { ticket: tk.id, state, why });
    this.dirty = true;
  }

  private async runRule(tk: LabTicket, book: Book | undefined, readBefore: number | undefined): Promise<void> {
    const rule = tk.rule;
    if (!rule || rule.state !== "watching" || !book) return;
    const ins = rule.ins;
    if (book.t > ins.untilMs) return this.endRule(tk, "ended", "the game is over");
    if (this.state.paused) {
      // what the price does while paused does not count towards a wait
      if (ins.underSinceMs !== null) {
        ins.underSinceMs = null;
        this.dirty = true;
      }
      return;
    }
    // "Stayed there" is said of readings that followed one another. After a stretch with none
    // (Kalshi not answering, a restart) the wait starts again from this reading.
    if (ins.underSinceMs !== null && (readBefore === undefined || book.t - readBefore > Math.max(WAIT_GAP_MS, 4 * this.cfg.everyMs))) {
      this.note("rule_wait_again", { ticket: tk.id, underSince: ins.underSinceMs, readBefore: readBefore ?? null, read: book.t });
      ins.underSinceMs = null;
      this.dirty = true;
    }
    const top = book.bids[0];
    const tick = { t: book.t, bid: top?.price ?? 0, bidQty: top?.qty ?? 0 };
    if (tick.bid > 0) {
      ins.lastBid = tick.bid;
      ins.lastMs = tick.t;
    }
    const r = step(ins, tick, feeOf(tk));
    if (r.underSinceMs !== ins.underSinceMs) this.dirty = true;
    ins.underSinceMs = r.underSinceMs;
    if (r.action) await this.act(tk, rule, r.action);
  }

  /** The rule has fired: the order goes to the book as it stands a moment later. */
  private async act(tk: LabTicket, rule: LabRule, action: Action): Promise<void> {
    const kind: FillKind = action.kind === "back" ? "stake_back" : "stop_loss";
    const level = action.kind === "back" ? (rule.ins.back?.atBid ?? 0) : (rule.ins.limit?.atBid ?? 0);
    const seen = { t: action.atMs, bid: action.bid, bidQty: action.bidQty };
    this.note("rule_fired", { ticket: tk.id, rule: kind, seen, level, minPrice: action.minPrice, qty: tk.qty, atRisk: atRisk(tk) });
    const fresh = await this.venue.book(tk.contract);
    const miss = (why: string): void => {
      rule.misses += 1;
      this.dirty = true;
      this.note("rule_miss", { ticket: tk.id, rule: kind, why, seen, bidThen: fresh?.bids[0]?.price ?? null, minPrice: action.minPrice });
    };
    if (!fresh) return miss("the book could not be read again");
    this.books.set(tk.contract, fresh);
    const extra = { seen, level, minPrice: action.minPrice, waitMs: Math.max(0, fresh.t - action.atMs) };
    if (action.kind === "back") {
      const most = Math.floor((tk.qty * BACK_SHARE.live_back80) / 100);
      const w = fewestToReturn(fresh.bids, upToCent(atRisk(tk)), action.minPrice, most, tk.theta);
      if (!w) return miss("the book no longer returned what is at risk from four fifths of the ticket or less");
      this.fill(tk, w, kind, extra);
      this.endRule(tk, "done", "the stake came back");
      return;
    }
    const w = walkBids(fresh.bids, tk.qty, action.minPrice);
    if (w.qty < 1) return miss("no buyer was left within 2¢ of the price seen");
    this.fill(tk, w, kind, extra);
    if (tk.qty === 0) return this.endRule(tk, "done", "cashed out at the stop loss");
    // part filled: the rest is tried on the next reading, and stake back goes with the first close
    rule.ins.qty = tk.qty;
    rule.ins.back = null;
  }

  /** A fill of contracts held: the balance, the ticket and the record. */
  private fill(tk: LabTicket, w: Walk, kind: FillKind, extra: Partial<LabFill> = {}): LabFill {
    const s = settleOrder(w, "sell", tk.theta, BALANCE_STEP_DIRECT);
    this.state.cash += s.change;
    tk.qty -= w.qty;
    tk.back += s.change;
    if (tk.qty === 0) tk.state = "closed";
    const f: LabFill = { id: this.fillId(), ticket: tk.id, t: this.now(), kind, qty: w.qty, price: avgPrice(w), worst: w.worst, levels: w.levels, gross: w.gross, fee: s.fee, cash: s.change, ...extra };
    this.keep(f);
    // the line's kind is the fill's own: lock, stake_back or stop_loss
    this.note(kind, { ...f, left: tk.qty, cashAfter: this.state.cash });
    this.dirty = true;
    return f;
  }

  private keep(f: LabFill): void {
    this.state.fills.push(f);
    if (this.state.fills.length > FILLS_KEPT) this.state.fills = this.state.fills.slice(-FILLS_KEPT);
  }

  private fillId(): string {
    this.state.seq += 1;
    return `F${this.state.seq}`;
  }

  private ticketId(): string {
    this.state.tseq += 1;
    return `T${this.state.tseq}`;
  }

  // -------------------------------------------------------------------------
  // results
  // -------------------------------------------------------------------------

  private async readResults(): Promise<void> {
    const waiting = this.state.tickets.filter((t) => t.state !== "settled");
    if (!waiting.length) return;
    let markets: Awaited<ReturnType<LabVenue["markets"]>>;
    try {
      markets = await this.venue.markets(waiting.map((t) => t.contract));
    } catch {
      this.missedReads += 1;
      return;
    }
    for (const tk of waiting) {
      const m = markets.get(tk.contract);
      if (!m || m.settle === null) continue;
      this.endRule(tk, "ended", "the game is over");
      tk.settle = m.settle;
      tk.settledMs = this.now();
      tk.payout = tk.qty * m.settle;
      tk.state = "settled";
      this.state.cash += tk.payout;
      this.books.delete(tk.contract);
      this.note("settle", { ticket: tk.id, contract: tk.contract, settle: m.settle, held: tk.qty, payout: tk.payout, cost: tk.cost, back: tk.back, end: tk.back + tk.payout - tk.cost, alone: tk.qty0 * m.settle - tk.cost, cashAfter: this.state.cash });
      this.dirty = true;
    }
  }

  // -------------------------------------------------------------------------
  // the board and buying
  // -------------------------------------------------------------------------

  /** The games Kalshi lists, in play first, then by start; a game whose start is not known yet comes last. */
  async games(): Promise<LabGame[]> {
    const now = this.now();
    if (!this.gamesKept || now - this.gamesKept.at > GAMES_KEPT_MS) {
      const games = await this.venue.games(this.cfg.series, STARTS_PER_READ);
      this.gamesKept = { at: this.now(), games };
    }
    const rank = (g: LabGame): number => (g.startMs === null ? 2 : g.startMs <= now ? 0 : 1);
    return [...this.gamesKept.games].sort((a, b) => rank(a) - rank(b) || (a.startMs ?? a.aboutMs) - (b.startMs ?? b.aboutMs) || a.event.localeCompare(b.event));
  }

  private async sideOf(contract: string): Promise<{ game: LabGame; team: string } | null> {
    const find = (games: readonly LabGame[]): { game: LabGame; team: string } | null => {
      for (const game of games) for (const s of game.sides) if (s.contract === contract) return { game, team: s.team };
      return null;
    };
    const kept = this.gamesKept ? find(this.gamesKept.games) : null;
    if (kept) return kept;
    this.gamesKept = null;
    return find(await this.games());
  }

  private async buyQuote(contract: string, spend: unknown): Promise<{ error: Answer } | { side: { game: LabGame; team: string }; theta: number; book: Book; walk: Walk; cost: number; fee: number }> {
    if (!CONTRACT_NAME.test(contract)) return { error: refuse(400, "contract: one of the contracts on the board") };
    const budget = Math.round(Number(spend) * 100) * MICRO_PER_CENT;
    if (!(Number.isFinite(budget) && budget >= MICRO_PER_DOLLAR)) return { error: refuse(400, "dollars: how much to spend on the ticket, $1 or more") };
    if (budget > this.cfg.maxStake) return { error: refuse(400, `The most one ticket may cost here is ${dollars(this.cfg.maxStake)}.`) };
    let side: { game: LabGame; team: string } | null;
    try {
      side = await this.sideOf(contract);
    } catch {
      return { error: refuse(502, "Kalshi's list of games did not answer. Try again.") };
    }
    if (!side) return { error: refuse(404, "That contract is not on the board: the game may have ended.") };
    const [book, theta] = await Promise.all([this.venue.book(contract), this.venue.theta(seriesOf(contract))]);
    if (!book) return { error: refuse(502, "Kalshi's book did not answer. Try again.") };
    const best = book.asks[0]?.price ?? 0;
    if (!best) return { error: refuse(409, "The book shows no offer on this side right now.") };
    const walk = buyForBudget(book.asks, budget, Math.min(PAYOUT - 100, best + SIGNAL_SLACK), theta, BALANCE_STEP_DIRECT);
    if (walk.qty < 1) return { error: refuse(409, `${dollars(budget)} does not buy a hundredth of a contract at ${centsWords(best)}.`) };
    const s = settleOrder(walk, "buy", theta, BALANCE_STEP_DIRECT);
    return { side, theta, book, walk, cost: -s.change, fee: s.fee };
  }

  private quoteView(q: { side: { game: LabGame; team: string }; walk: Walk; cost: number; fee: number; book: Book }): Record<string, unknown> {
    return {
      team: q.side.team,
      game: q.side.game.label,
      contracts: q.walk.qty / 100,
      expect: q.walk.qty,
      avgPriceCents: avgPrice(q.walk) / 100,
      costCents: centsOf(q.cost, "up"),
      feeCents: Math.round(q.fee / 100) / 100,
      paysCents: centsOf(q.walk.qty * PAYOUT, "down"),
      askCents: (q.book.asks[0]?.price ?? 0) / 100,
      readAt: new Date(q.book.t).toISOString(),
    };
  }

  /** What an amount buys now. Nothing is changed. */
  async quoteBuy(body: { contract?: unknown; dollars?: unknown }): Promise<Answer> {
    this.boot();
    const q = await this.buyQuote(String(body.contract ?? ""), body.dollars);
    if ("error" in q) return q.error;
    return { status: 200, body: { ok: true, quote: this.quoteView(q), balanceCents: centsOf(this.state.cash, "down") } };
  }

  /** Buy the ticket, for no fewer contracts than the quote that was shown. */
  buy(body: { contract?: unknown; dollars?: unknown; expect?: unknown }): Promise<Answer> {
    return this.serial(async () => {
      if (this.state.tickets.filter((t) => t.state === "open").length >= this.cfg.maxOpen) return refuse(409, `${this.cfg.maxOpen} tickets are open already: that is the most at once here.`);
      const q = await this.buyQuote(String(body.contract ?? ""), body.dollars);
      if ("error" in q) return q.error;
      const expect = Math.round(Number(body.expect));
      if (!(Number.isFinite(expect) && expect >= 1)) return refuse(400, "expect: the contracts the quote showed");
      if (q.walk.qty < expect) return refuse(409, "The price moved; nothing was bought. The amounts now are shown.", { moved: true, quote: this.quoteView(q) });
      if (q.cost > this.state.cash) return refuse(409, `The paper balance is ${dollars(this.state.cash)}: not enough for this ticket.`);
      const start = await this.venue.start(q.side.game.event).catch(() => null);
      const now = this.now();
      const tk: LabTicket = {
        id: this.ticketId(),
        contract: String(body.contract),
        event: q.side.game.event,
        series: q.side.game.series,
        league: q.side.game.league,
        team: q.side.team,
        game: start?.title || q.side.game.label,
        startMs: start ? start.startMs : q.side.game.startMs,
        theta: q.theta,
        boughtMs: now,
        qty0: q.walk.qty,
        qty: q.walk.qty,
        price: avgPrice(q.walk),
        cost: q.cost,
        back: 0,
        state: "open",
        rule: null,
        past: [],
      };
      this.state.cash -= q.cost;
      this.state.tickets.push(tk);
      if (this.state.tickets.length > TICKETS_KEPT) {
        const drop = this.state.tickets.findIndex((t) => t.state === "settled");
        if (drop >= 0) this.state.tickets.splice(drop, 1);
      }
      this.books.set(tk.contract, q.book);
      const f: LabFill = { id: this.fillId(), ticket: tk.id, t: now, kind: "buy", qty: q.walk.qty, price: tk.price, worst: q.walk.worst, levels: q.walk.levels, gross: q.walk.gross, fee: q.fee, cash: -q.cost };
      this.keep(f);
      this.note("buy", { ...f, contract: tk.contract, team: tk.team, game: tk.game, startMs: tk.startMs, theta: tk.theta, cashAfter: this.state.cash });
      this.save();
      return { status: 201, body: { ok: true, ticket: this.ticketView(tk, now) } };
    });
  }

  // -------------------------------------------------------------------------
  // a lock by hand
  // -------------------------------------------------------------------------

  private open(id: unknown): LabTicket | null {
    return this.state.tickets.find((t) => t.id === id && t.state === "open") ?? null;
  }

  lock(body: { ticket?: unknown; option?: unknown; expectCents?: unknown }): Promise<Answer> {
    return this.serial(async () => {
      const tk = this.open(body.ticket);
      if (!tk) return refuse(404, "No open ticket by that name.");
      const expect = Math.round(Number(body.expectCents));
      if (!(Number.isFinite(expect) && expect >= 0)) return refuse(400, "expectCents: what the page showed the lock would take out");
      const book = await this.venue.book(tk.contract);
      if (!book) return refuse(502, "Kalshi's book did not answer; nothing was locked. Try again.");
      this.books.set(tk.contract, book);
      const made = lockOptions(tk, book);
      const now = this.now();
      const o = made.options.find((x) => x.id === body.option);
      if (!o) return refuse(409, made.note ?? "That lock is not there at the price now; nothing was locked.", { moved: true, ticket: this.ticketView(tk, now) });
      if (centsOf(o.cash, "down") < expect) return refuse(409, "The price moved; nothing was locked. Tap again to lock at the new one.", { moved: true, ticket: this.ticketView(tk, now) });
      const f = this.fill(tk, o.walk, "lock", { option: o.id });
      this.endRule(tk, "ended", "locked by hand: set it again on what is left");
      this.save();
      return { status: 200, body: { ok: true, fill: this.fillView(f), ticket: this.ticketView(tk, now) } };
    });
  }

  // -------------------------------------------------------------------------
  // setting and ending a rule
  // -------------------------------------------------------------------------

  private ruleAsk(body: Record<string, unknown>): RuleAsk | { error: string } {
    const choose = body.choose === true;
    const stakeBack = body.stakeBack === true;
    const stop = body.stopLoss === undefined || body.stopLoss === null || body.stopLoss === false || body.stopLoss === "" ? null : Number(body.stopLoss);
    const most = body.maxLossCents === undefined || body.maxLossCents === null || body.maxLossCents === "" ? null : Math.round(Number(body.maxLossCents));
    if (stop !== null && !LIMIT_LEVELS.includes(stop)) return { error: `stopLoss: one of ${LIMIT_LEVELS.join(", ")} (the share of what is at risk, percent, at which the ticket is cashed out)` };
    if (most !== null && !(Number.isFinite(most) && most > 0)) return { error: "maxLossCents: the most to lose on the ticket, in cents" };
    if (stop !== null && most !== null) return { error: "A stop loss is set by a level or by the most to lose, not both." };
    if (choose && (stakeBack || stop !== null)) return { error: "With the choice left to the ticket, leave stake back and the level out. The most to lose can still be named." };
    if (!choose && !stakeBack && stop === null && most === null) return { error: "Choose stake back, a stop loss, or both." };
    const hold = body.holdSec === undefined || body.holdSec === null || body.holdSec === "" ? 0 : Number(body.holdSec);
    if (!HOLD_SECONDS.includes(hold)) return { error: `holdSec: one of ${HOLD_SECONDS.join(", ")}` };
    return { stakeBack, stopLoss: stop, maxLossCents: most, choose, holdSec: hold };
  }

  private makeRule(tk: LabTicket, ask: RuleAsk, now: number): LabRule | { error: string } {
    const paid = effectivePaid(tk);
    if (!paid) return { error: "Nothing is at risk on this ticket: what it cost is already back." };
    const fee = feeOf(tk);
    let most = ask.maxLossCents;
    if (most !== null) {
      const risk = upToCent(atRisk(tk));
      const from = centsOf((risk * MAX_LOSS_SHARE.from) / 100, "up");
      const to = centsOf((risk * MAX_LOSS_SHARE.to) / 100, "down");
      if (most < from || most > to) return { error: `The most to lose on this ticket can be from ${dollars(from * MICRO_PER_CENT)} to ${dollars(to * MICRO_PER_CENT)}: ${MAX_LOSS_SHARE.from}% to ${MAX_LOSS_SHARE.to}% of the ${dollars(risk)} at risk.` };
      // The engine counts the fee a contract at a time, so its own figure for what is at risk can
      // sit a cent or two over the account's. An amount at the very edge of the range is told to
      // it as its own edge: $5.00 of $50.00 is not refused because the engine reads $50.01.
      const stake = stakeCharged({ qty: tk.qty, price: paid }, fee);
      most = Math.min(centsOf((stake * MAX_LOSS_SHARE.to) / 100, "down"), Math.max(centsOf((stake * MAX_LOSS_SHARE.from) / 100, "up"), most));
    }
    const book = this.books.get(tk.contract);
    const started = tk.startMs === null || tk.startMs <= now;
    const bidNow = book && now - book.t <= BOOK_FRESH_MS && started ? (book.bids[0]?.price ?? null) : null;
    const engineAsk: InstructionAsk = {
      ticket: tk.id,
      contract: tk.contract,
      contracts: tk.qty / 100,
      paidCents: paid / 100,
      ...(ask.choose ? { protect: true } : {}),
      ...(ask.stakeBack ? { stakeBack: "signal" } : {}),
      ...(ask.stopLoss !== null ? { lossLimit: ask.stopLoss } : {}),
      ...(most !== null ? { maxLossCents: most } : {}),
    };
    const made = newInstruction(engineAsk, { id: `${tk.id}.${tk.past.length + 1}`, partner: "lab", nowMs: now, fee, startMs: tk.startMs, holdMs: ask.holdSec * 1000, backMode: "signal", bidNow });
    if ("error" in made) return { error: pageWords(made.error) };
    const notes = made.notes.map(pageWords);
    // The engine refuses a stop loss the price is already under. A stake back the price is
    // already at is allowed, and acts on the next reading: said before it is set, not after.
    const back = made.instruction.back;
    if (back && bidNow !== null && bidNow >= back.atBid) notes.push(`The price now, ${Math.floor(bidNow / 100)}¢, is already at the stake back level, ${Math.ceil(back.atBid / 100)}¢: this locks on the next reading of the book, a few seconds after it is set.`);
    return { ins: made.instruction, ask, ...(made.picked ? { picked: { ...made.picked, why: pageWords(made.picked.why) } } : {}), notes, state: "watching", misses: 0 };
  }

  /** What a rule would be on the ticket as it stands. Nothing is changed. */
  previewRule(body: Record<string, unknown>): Answer {
    this.boot();
    const tk = this.open(body.ticket);
    if (!tk) return refuse(404, "No open ticket by that name.");
    const ask = this.ruleAsk(body);
    if ("error" in ask) return refuse(400, ask.error);
    const rule = this.makeRule(tk, ask, this.now());
    if ("error" in rule) return refuse(409, rule.error);
    return { status: 200, body: { ok: true, rule: this.ruleView(tk, rule) } };
  }

  /** Set the rule. One on a ticket: setting it again replaces the one being watched. */
  setRule(body: Record<string, unknown>): Promise<Answer> {
    return this.serial(async () => {
      const tk = this.open(body.ticket);
      if (!tk) return refuse(404, "No open ticket by that name.");
      const ask = this.ruleAsk(body);
      if ("error" in ask) return refuse(400, ask.error);
      const now = this.now();
      const rule = this.makeRule(tk, ask, now);
      if ("error" in rule) return refuse(409, rule.error);
      this.endRule(tk, "ended", "set again");
      if (tk.rule) tk.past.push(tk.rule);
      tk.rule = rule;
      this.note("rule_set", { ticket: tk.id, ask, atRisk: atRisk(tk), paidAsTold: rule.ins.price, back: rule.ins.back, limit: rule.ins.limit, holdMs: rule.ins.holdMs, fromMs: rule.ins.fromMs, untilMs: rule.ins.untilMs, notes: rule.notes });
      this.save();
      return { status: 201, body: { ok: true, ticket: this.ticketView(tk, now) } };
    });
  }

  cancelRule(body: { ticket?: unknown }): Promise<Answer> {
    return this.serial(async () => {
      const tk = this.open(body.ticket);
      if (!tk) return refuse(404, "No open ticket by that name.");
      if (tk.rule?.state !== "watching") return refuse(409, "No rule is being watched on this ticket.");
      this.endRule(tk, "ended", "cancelled");
      this.save();
      return { status: 200, body: { ok: true, ticket: this.ticketView(tk, this.now()) } };
    });
  }

  // -------------------------------------------------------------------------
  // the two switches
  // -------------------------------------------------------------------------

  /** Stop every rule from acting, or let them act again. Prices are still read and locks by hand still work. */
  pause(body: { on?: unknown }): Promise<Answer> {
    return this.serial(async () => {
      if (typeof body.on !== "boolean") return refuse(400, "on: true to stop the rules, false to let them run");
      if (this.state.paused !== body.on) {
        this.state.paused = body.on;
        this.note("pause", { on: body.on });
        this.save();
      }
      return { status: 200, body: { ok: true, paused: this.state.paused } };
    });
  }

  /** Start over with a new paper account. The one before is kept in a file beside it, and the logs stay. */
  reset(body: { sure?: unknown }): Promise<Answer> {
    return this.serial(async () => {
      if (body.sure !== "start over") return refuse(400, 'sure: "start over"');
      const now = this.now();
      const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
      try {
        writeFileSync(join(this.cfg.dir, `state-${stamp}.json`), JSON.stringify(this.state));
      } catch (err) {
        this.fail("archive", err);
        return refuse(500, "The account could not be put aside, so it was left as it is.");
      }
      this.note("reset", { tickets: this.state.tickets.length, fills: this.state.fills.length, cash: this.state.cash, keptAs: `state-${stamp}.json` });
      this.state = this.fresh();
      this.books.clear();
      this.priceLines.clear();
      this.save();
      this.prune();
      return { status: 200, body: { ok: true } };
    });
  }

  // -------------------------------------------------------------------------
  // what the page reads
  // -------------------------------------------------------------------------

  private ruleView(tk: LabTicket, rule: LabRule): Record<string, unknown> {
    const v = instructionView(rule.ins, feeOf(tk)) as { stakeBack: { order: { contracts: string; priceCents: number }; returnsCents: number; ridesContracts: number } | null; lossLimit: { percent: number; atCents: number; keepsCents: number; holdSeconds: number; maxLossCents?: number } | null };
    const words: string[] = [];
    if (v.stakeBack) {
      words.push(`Stake back: when the price reaches ${v.stakeBack.order.priceCents}¢, about ${v.stakeBack.order.contracts} contracts are locked and ${dollars(v.stakeBack.returnsCents * MICRO_PER_CENT)} lands in your balance when the lock fills. The other ${v.stakeBack.ridesContracts.toFixed(2)} keep riding.`);
    }
    if (v.lossLimit) {
      const wait = v.lossLimit.holdSeconds ? ` and stays there for ${v.lossLimit.holdSeconds} seconds` : "";
      words.push(`Stop loss: when the price falls to ${v.lossLimit.atCents}¢${wait}, the whole ticket is cashed out for about ${dollars(v.lossLimit.keepsCents * MICRO_PER_CENT)}. A price that jumps past the level cashes out for less.`);
    }
    if (v.stakeBack && v.lossLimit) words.push("Whichever comes first ends the rule.");
    const from = rule.ins.fromMs > rule.ins.setMs + 1;
    return {
      state: rule.state,
      ...(rule.why ? { why: rule.why } : {}),
      setAt: new Date(rule.ins.setMs).toISOString(),
      ...(rule.endedMs ? { endedAt: new Date(rule.endedMs).toISOString() } : {}),
      ask: rule.ask,
      stakeBack: v.stakeBack ? { atCents: v.stakeBack.order.priceCents, contracts: Number(v.stakeBack.order.contracts), takesCents: v.stakeBack.returnsCents, rides: v.stakeBack.ridesContracts } : null,
      stopLoss: v.lossLimit ? { percent: v.lossLimit.percent, atCents: v.lossLimit.atCents, keepsCents: v.lossLimit.keepsCents, holdSec: v.lossLimit.holdSeconds, ...(rule.ask.maxLossCents !== null ? { maxLossCents: rule.ask.maxLossCents } : {}) } : null,
      words,
      notes: rule.notes,
      ...(rule.picked ? { picked: rule.picked.why } : {}),
      ...(from ? { countsFrom: new Date(rule.ins.fromMs).toISOString() } : {}),
      misses: rule.misses,
      underSince: rule.ins.underSinceMs ? new Date(rule.ins.underSinceMs).toISOString() : null,
      lastPriceCents: rule.ins.lastBid ? rule.ins.lastBid / 100 : null,
    };
  }

  private fillView(f: LabFill): Record<string, unknown> {
    return {
      id: f.id,
      ticket: f.ticket,
      at: new Date(f.t).toISOString(),
      kind: f.kind,
      ...(f.option ? { option: f.option } : {}),
      contracts: f.qty / 100,
      priceCents: f.price / 100,
      worstCents: f.worst / 100,
      feeCents: Math.round(f.fee / 100) / 100,
      cashCents: f.cash >= 0 ? centsOf(f.cash, "down") : -centsOf(-f.cash, "up"),
      ...(f.level ? { levelCents: f.level / 100 } : {}),
      ...(f.seen ? { seenCents: f.seen.bid / 100, seenAt: new Date(f.seen.t).toISOString() } : {}),
      ...(f.minPrice ? { minPriceCents: f.minPrice / 100 } : {}),
      ...(f.waitMs !== undefined ? { waitMs: f.waitMs } : {}),
    };
  }

  private ticketView(tk: LabTicket, now: number): Record<string, unknown> {
    const book = tk.state === "open" ? this.books.get(tk.contract) : undefined;
    const fresh = book && now - book.t <= BOOK_FRESH_MS ? book : undefined;
    const locks = tk.state === "open" ? lockOptions(tk, fresh) : { options: [] as LockOption[] };
    const all = locks.options.find((o) => o.id === "all");
    const out = (cash: number): number => centsOf(tk.back + cash, "down");
    return {
      id: tk.id,
      contract: tk.contract,
      league: tk.league,
      team: tk.team,
      game: tk.game,
      startsAt: tk.startMs === null ? null : new Date(tk.startMs).toISOString(),
      inPlay: tk.state === "open" && tk.startMs !== null && tk.startMs <= now,
      state: tk.state,
      boughtAt: new Date(tk.boughtMs).toISOString(),
      contracts: tk.qty / 100,
      contractsBought: tk.qty0 / 100,
      priceCents: tk.price / 100,
      costCents: centsOf(tk.cost, "up"),
      backCents: centsOf(tk.back, "down"),
      atRiskCents: centsOf(atRisk(tk), "up"),
      ifWinCents: centsOf(tk.back + tk.qty * PAYOUT, "down"),
      bidCents: fresh?.bids[0] ? fresh.bids[0].price / 100 : null,
      askCents: fresh?.asks[0] ? fresh.asks[0].price / 100 : null,
      readAt: fresh ? new Date(fresh.t).toISOString() : null,
      worthCents: all ? centsOf(all.cash, "down") : null,
      locks: locks.options.map((o) => ({
        id: o.id,
        name: o.name,
        ...(o.id === "wide" || o.id === "balanced" || o.id === "tight" ? { share: TIER_SHARE[o.id] } : {}),
        contracts: o.qty / 100,
        rides: o.rides / 100,
        takesCents: centsOf(o.cash, "down"),
        feeCents: Math.round(o.fee / 100) / 100,
        ifLoseCents: out(o.cash),
        ifWinCents: centsOf(tk.back + o.cash + o.rides * PAYOUT, "down"),
      })),
      ...(locks.note ? { lockNote: locks.note } : {}),
      rule: tk.rule ? this.ruleView(tk, tk.rule) : null,
      pastRules: tk.past.map((r) => this.ruleView(tk, r)),
      ...(tk.state === "settled"
        ? {
            settledAt: new Date(tk.settledMs ?? now).toISOString(),
            result: tk.settle === PAYOUT ? "won" : tk.settle === 0 ? "lost" : "level",
            payoutCents: centsOf(tk.payout ?? 0, "down"),
            endCents: centsOf(tk.back + (tk.payout ?? 0), "down"),
            aloneCents: centsOf(tk.qty0 * (tk.settle ?? 0), "down"),
          }
        : {}),
    };
  }

  /** The account in figures: what was paid, what came back, and the same tickets left alone. */
  summary(): Record<string, unknown> {
    const ts = this.state.tickets;
    const settled = ts.filter((t) => t.state === "settled");
    const sum = (list: readonly LabTicket[], f: (t: LabTicket) => number): number => list.reduce((n, t) => n + f(t), 0);
    const by = (kind: FillKind): LabFill[] => this.state.fills.filter((f) => f.kind === kind);
    const lost = settled.filter((t) => t.settle === 0);
    const stopped = new Set(by("stop_loss").map((f) => f.ticket));
    const backed = new Set(by("stake_back").map((f) => f.ticket));
    return {
      tickets: ts.length,
      open: ts.filter((t) => t.state === "open").length,
      waitingForResult: ts.filter((t) => t.state === "closed").length,
      settled: settled.length,
      paidCents: centsOf(sum(ts, (t) => t.cost), "up"),
      settledPaidCents: centsOf(sum(settled, (t) => t.cost), "up"),
      settledEndCents: centsOf(sum(settled, (t) => t.back + (t.payout ?? 0)), "down"),
      settledAloneCents: centsOf(sum(settled, (t) => t.qty0 * (t.settle ?? 0)), "down"),
      lost: lost.length,
      lostWithNothing: lost.filter((t) => t.back === 0).length,
      lostEndCents: centsOf(sum(lost, (t) => t.back), "down"),
      locksByHand: by("lock").length,
      stakeBackFills: by("stake_back").length,
      stakeBackThenLost: lost.filter((t) => backed.has(t.id)).length,
      stopLossFills: by("stop_loss").length,
      stopLossThenWon: settled.filter((t) => t.settle === PAYOUT && stopped.has(t.id)).length,
      rulesWatching: ts.filter((t) => t.rule?.state === "watching").length,
      misses: sum(ts, (t) => (t.rule?.misses ?? 0) + t.past.reduce((n, r) => n + r.misses, 0)),
    };
  }

  view(): Record<string, unknown> {
    this.boot();
    const now = this.now();
    const order = { open: 0, closed: 1, settled: 2 } as const;
    const tickets = [...this.state.tickets].sort((a, b) => order[a.state] - order[b.state] || b.boughtMs - a.boughtMs);
    return {
      ok: true,
      now: new Date(now).toISOString(),
      venue: this.venue.name,
      mode: "paper",
      account: { balanceCents: centsOf(this.state.cash, "down"), startCents: centsOf(this.state.startCash, "down"), since: new Date(this.state.createdMs).toISOString(), paused: this.state.paused },
      limits: { maxStakeCents: centsOf(this.cfg.maxStake, "down"), maxOpen: this.cfg.maxOpen, everySec: this.cfg.everyMs / 1000, stopLevels: LIMIT_LEVELS, holdSeconds: HOLD_SECONDS, series: this.cfg.series },
      feed: this.health(),
      tickets: tickets.slice(0, 200).map((t) => this.ticketView(t, now)),
      fills: this.state.fills.slice(-300).reverse().map((f) => this.fillView(f)),
      summary: this.summary(),
    };
  }

  health(): Record<string, unknown> {
    const open = this.state.tickets.filter((t) => t.state === "open").length;
    return {
      running: this.running,
      everySec: this.cfg.everyMs / 1000,
      watching: open,
      passes: this.passes,
      lastPassAt: this.lastPassMs ? new Date(this.lastPassMs).toISOString() : null,
      lastBooksAt: this.lastBooksMs ? new Date(this.lastBooksMs).toISOString() : null,
      missedReads: this.missedReads,
      ...this.venue.health(),
      ...(this.lastError ? { lastProblem: this.lastError } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // the files to take away
  // -------------------------------------------------------------------------

  ticketsCsv(): string {
    const cols = ["ticket", "league", "game", "team", "contract", "bought_at", "starts_at", "contracts_bought", "contracts_held", "price_c", "cost_usd", "taken_out_usd", "state", "settled_at", "settle_c", "payout_usd", "end_usd", "left_alone_usd", "rule_state", "rule_why", "stake_back_at_c", "stop_loss_at_c", "stop_loss_wait_s"];
    const usd = (micro: number): string => (micro / MICRO_PER_DOLLAR).toFixed(4);
    const iso = (ms: number | null | undefined): string => (ms ? new Date(ms).toISOString() : "");
    const rows = this.state.tickets.map((t) => {
      const r = t.rule ?? t.past[t.past.length - 1] ?? null;
      const done = t.state === "settled";
      return [t.id, t.league, t.game, t.team, t.contract, iso(t.boughtMs), iso(t.startMs), t.qty0 / 100, t.qty / 100, t.price / 100, usd(t.cost), usd(t.back), t.state, iso(t.settledMs), done ? (t.settle ?? 0) / 100 : "", done ? usd(t.payout ?? 0) : "", done ? usd(t.back + (t.payout ?? 0)) : "", done ? usd(t.qty0 * (t.settle ?? 0)) : "", r?.state ?? "", r?.why ?? "", r?.ins.back ? r.ins.back.atBid / 100 : "", r?.ins.limit ? r.ins.limit.atBid / 100 : "", r?.ins.limit ? r.ins.holdMs / 1000 : ""];
    });
    return csv(cols, rows);
  }

  fillsCsv(): string {
    const cols = ["fill", "ticket", "at", "kind", "option", "contracts", "price_c", "worst_c", "gross_usd", "fee_usd", "cash_usd", "rule_level_c", "seen_bid_c", "seen_at", "least_price_c", "wait_ms"];
    const usd = (micro: number): string => (micro / MICRO_PER_DOLLAR).toFixed(4);
    const rows = this.state.fills.map((f) => [f.id, f.ticket, new Date(f.t).toISOString(), f.kind, f.option ?? "", f.qty / 100, f.price / 100, f.worst / 100, usd(f.gross), usd(f.fee), usd(f.cash), f.level ? f.level / 100 : "", f.seen ? f.seen.bid / 100 : "", f.seen ? new Date(f.seen.t).toISOString() : "", f.minPrice ? f.minPrice / 100 : "", f.waitMs ?? ""]);
    return csv(cols, rows);
  }

  /** The days there is a log or a price file for, newest first. */
  days(): { log: string[]; prices: string[] } {
    this.boot();
    try {
      const names = readdirSync(this.cfg.dir);
      const of = (prefix: string): string[] => names.flatMap((n) => (new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.jsonl$`).exec(n)?.[1] ? [n.slice(prefix.length + 1, prefix.length + 11)] : [])).sort().reverse();
      return { log: of("log"), prices: of("prices") };
    } catch {
      return { log: [], prices: [] };
    }
  }

  /** One day's log or price file, whole; null when there is none. */
  dayFile(kind: "log" | "prices", day: string): Buffer | null {
    this.boot();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const path = join(this.cfg.dir, `${kind}-${day}.jsonl`);
    try {
      return existsSync(path) ? readFileSync(path) : null;
    } catch {
      return null;
    }
  }
}

function csv(cols: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number>>): string {
  const cell = (v: string | number): string => {
    const s = String(v);
    // a cell a spreadsheet would run as a formula is written as text
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return `${[cols.join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n")}\n`;
}
