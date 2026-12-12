/**
 * THE HEDGE POLICY: what is done with a position once it is bought, written as data: a list of
 * sales left resting above the price (the rungs) and, where something can watch the bid, a
 * stop under it. One policy is worked three ways here, and each is the same arithmetic:
 *
 *   the plan      the orders of a position bought at a price: how many contracts, each sale's
 *                 price and size, the stop's price (`planOf`).
 *   the chances   what a FAIR price that moves without jumps makes of the plan: how often each
 *                 sale fills, how often the stop is reached first, and what each ending pays
 *                 (`outcomesOf`). A price that ends at $1 or nothing reaches a level s from p
 *                 with chance p / s, and no more often if it jumps, so a sale's chance is "at
 *                 the most" and a full loss's "at the least".
 *   the record    the same plan run minute by minute on a market's bars (`runPlan`), for a
 *                 season of them (`policySeason`) or for one game after it is played.
 *
 * WHAT A POLICY CAN AND CANNOT DO. A sale at a fair price is worth what it sells, so no list
 * of rungs and no stop changes what a position is worth on average: that is decided by the
 * price paid. What a policy changes is the shape of the results. Sales turn some full losses
 * into part losses and some wins into smaller wins. A stop turns nearly all full losses into
 * smaller ones and some wins into losses, and pays a taker's fee each time.
 *
 * THE RUNGS. A rung r is a sale resting where a contract fetches cost / (1 - r) after the
 * maker's fee, on the step of the venue's prices: r of what it fetches is profit. Each rung
 * sells just enough to bring back an equal share of what was spent, so with three rungs each
 * brings back a third and, all three filled, the stake is back and what is left rides for
 * nothing. A rung whose price would be over POLICY_SALE_MAX is left off: the others still
 * bring back their own shares. THE LADDER is 10%, 20%, 30%.
 *
 * THE STOP is a share of the price paid: at two thirds, a club bought at 42 is sold when its
 * bid is 28 or less. It is watched, not rested: neither venue's app takes a stop order, and
 * Polymarket US takes one through its FIX connection alone, so the sale is one an engine makes
 * on seeing the bid, at the taker's fee, and under the stop where the price has jumped. It
 * sells whatever the sales have not, and it comes down once every rung has filled, when there
 * is nothing left to lose. BY HAND there is no stop: nobody watches a bid for three hours.
 *
 * Units as lockMath.ts: hundredths of a contract, hundredths of a cent, micro-dollars. A
 * season's bars are whole cents. Read-only: nothing here places an order.
 */

import type { FeeTerms } from "./analytics";
import type { KalshiLeague } from "./kalshiTape";
import { MICRO_PER_DOLLAR, PAYOUT, buyFee, netBid } from "./lockMath";
import { HEDGE_MAKER, HEDGE_TICK, restingPrice } from "./playHedge";
import { HISTORY_SPREAD_MAX, REACH_MIN_GAMES, type ClubBars, type HistoryGame } from "./playHistory";
import { SIDES, type Side, type Venue } from "./types";

// ---------------------------------------------------------------------------
// fees and the step of a price
// ---------------------------------------------------------------------------

/** A venue's fees as a sheet uses them: what a taker pays to buy now, what a taker pays to sell once the game is being played, and what an order left resting pays. */
export interface SheetFees {
  taker: FeeTerms;
  live: FeeTerms;
  maker: FeeTerms;
}

/** What one account is charged on a venue where that is not what the venue publishes: the theta of theta x p(1 - p), to take and to rest. */
export type AccountFees = Partial<Record<Venue, { taker?: number; maker?: number }>>;

/** Polymarket US through its API: 6.95% of p(1 - p) to take, with 70% of it given back until the end of 31 December 2026 (its published schedule, read 12 Dec 2026). The app pays the listing's 11%. */
export const POLY_US_API_TAKER = 0.0695;
export const POLY_US_API_REBATE = 0.7;
export const POLY_US_API_REBATE_ENDS_MS = Date.parse("2027-01-01T00:00:00.000Z");
export const polyUsApiTaker = (nowMs: number): number => (nowMs < POLY_US_API_REBATE_ENDS_MS ? Math.round(POLY_US_API_TAKER * (1 - POLY_US_API_REBATE) * 1e6) / 1e6 : POLY_US_API_TAKER);

/** A venue's fees: the account's own, where given, stand in place of the published ones. */
export function sheetFeesOf(venue: Venue, theta: number, thetaLive: number | undefined, own?: AccountFees): SheetFees {
  const mine = own?.[venue];
  const taker = mine?.taker ?? theta;
  return { taker: { theta: taker }, live: { theta: mine?.taker ?? thetaLive ?? theta }, maker: mine?.maker !== undefined ? { theta: mine.maker } : HEDGE_MAKER[venue] ?? { theta: taker } };
}

/** The step of a price on a listing's market, hundredths of a cent: the one asked for, else the venue's own, else a whole cent. */
export const tickOf = (listing: { tick?: number }, asked?: number): number => asked ?? listing.tick ?? HEDGE_TICK;

// ---------------------------------------------------------------------------
// the policy and the plan of one position
// ---------------------------------------------------------------------------

export interface HedgePolicy {
  name: string;
  /** each a sale resting where a contract fetches cost / (1 - rung) after the maker's fee; together they bring the stake back, an equal share each */
  rungs: readonly number[];
  /** the share of the price paid at or under which what is still held is sold; null for no stop */
  stop: number | null;
}

export const POLICY_HOLD: HedgePolicy = { name: "held to the end", rungs: [], stop: null };
export const POLICY_LADDER: HedgePolicy = { name: "the ladder", rungs: [0.1, 0.2, 0.3], stop: null };
export const POLICY_LADDER_STOP: HedgePolicy = { name: "the ladder with a stop", rungs: [0.1, 0.2, 0.3], stop: 2 / 3 };
/** no sale is left resting over this price: 97 cents */
export const POLICY_SALE_MAX = 9700;
/** a stop is set at least this far under the price paid, hundredths of a cent: nearer, and the next trade sets it off */
export const POLICY_STOP_GAP = 300;
/** on the bars a stop is worked only where the offer is no more than this over the bid, cents */
export const POLICY_STOP_SPREAD_MAX = 6;

export interface PlanSale {
  /** the price it rests at, what a contract sold there leaves after the maker's fee, and hundredths of a contract */
  price: number;
  net: number;
  qty: number;
}

export interface Plan {
  /** the price paid, and what a contract costs to hold with the fee to buy it */
  price: number;
  cost: number;
  /** whole contracts, hundredths, and micro-dollars spent */
  qty: number;
  spent: number;
  /** the sales, the nearest first */
  sales: PlanSale[];
  /** every rung of the policy is among them: all filled, the stake is back */
  whole: boolean;
  /** the bid at or under which what is still held is sold; null with no stop, or when none can be set clear of the price */
  stop: number | null;
  /** what a taker pays to sell in play: the stop's fee */
  live: FeeTerms;
  /** micro-dollars made if the club wins: a winner is bid at 99 before its market closes, so every sale fills on the way */
  win: number;
}

/**
 * The plan of `stake` micro-dollars bought at `price`, `cost` a contract with the fee. Null
 * when the stake buys no whole contract.
 */
export function planOf(price: number, cost: number, fees: SheetFees, policy: HedgePolicy, stake: number, tick = HEDGE_TICK): Plan | null {
  if (!(cost > 0 && cost < PAYOUT)) return null;
  const qty = Math.floor(stake / cost / 100) * 100;
  if (qty <= 0) return null;
  const spent = qty * cost;
  const sales: PlanSale[] = [];
  let left = qty;
  let placed = 0;
  for (const rung of policy.rungs) {
    const at = rung > 0 && rung < 1 ? restingPrice(fees.maker, cost / (1 - rung), tick) : null;
    if (at === null || at > POLICY_SALE_MAX) continue;
    const net = netBid(fees.maker, at);
    const sell = Math.min(left, Math.round(spent / policy.rungs.length / net / 100) * 100);
    if (sell <= 0) continue;
    left -= sell;
    placed += 1;
    const last = sales[sales.length - 1];
    // two rungs that land on one price, where the step is coarse beside the price, are one order
    if (last && last.price === at) last.qty += sell;
    else sales.push({ price: at, net, qty: sell });
  }
  let stop: number | null = null;
  if (policy.stop !== null && policy.stop > 0 && policy.stop < 1) {
    const at = Math.floor((price * policy.stop) / tick + 1e-9) * tick;
    if (at >= tick && price - at >= POLICY_STOP_GAP) stop = at;
  }
  return {
    price,
    cost,
    qty,
    spent,
    sales,
    whole: policy.rungs.length > 0 && placed === policy.rungs.length,
    stop,
    live: fees.live,
    win: sales.reduce((a, s) => a + s.qty * s.net, 0) + left * PAYOUT - spent,
  };
}

/** After the first `n` sales of a plan: micro-dollars they brought in, and hundredths of a contract still held. */
export function afterSales(plan: Plan, n: number): { got: number; left: number } {
  let got = 0;
  let left = plan.qty;
  for (const s of plan.sales.slice(0, n)) {
    got += s.qty * s.net;
    left -= s.qty;
  }
  return { got, left };
}

/** Micro-dollars made when what is left after `n` sales is sold at `bid` by a taker in play. */
export const stoppedAt = (plan: Plan, n: number, bid: number): number => {
  const { got, left } = afterSales(plan, n);
  return got + left * netBid(plan.live, bid) - plan.spent;
};

// ---------------------------------------------------------------------------
// the chances of a plan at a fair price
// ---------------------------------------------------------------------------

/**
 * One way a plan ends. `won`: the club won. `lost`: it lost with `sales` of the sales filled
 * (none: the whole stake). `back`: it lost after every rung had filled, so the stake was
 * already back. `stopped`: the stop sold what was left after `sales` of them.
 */
export interface PlanOutcome {
  what: "won" | "lost" | "back" | "stopped";
  sales: number;
  chance: number;
  /** micro-dollars */
  made: number;
}

const clamp = (x: number): number => Math.max(0, Math.min(1, x));
const round = (x: number, places: number): number => {
  const k = 10 ** places;
  return Math.round(x * k) / k;
};

/**
 * What a fair price that moves without jumps makes of a plan, `fair` being the club's chance,
 * hundredths of a cent. With no stop the club is held to the end: it wins with its chance, and
 * a loser fills the sales it got to. With a stop, each step is a race between the next sale and
 * the stop: from x, a level s is reached before a level d with chance (x - d) / (s - d), and
 * the stop is counted as sold at its own price. Outcomes with no chance are left out.
 */
export function outcomesOf(plan: Plan, fair: number): PlanOutcome[] {
  const out: PlanOutcome[] = [];
  const k = plan.sales.length;
  const p = clamp(fair / PAYOUT);
  const add = (what: PlanOutcome["what"], sales: number, chance: number, made: number): void => {
    if (chance > 5e-5) out.push({ what, sales, chance: round(chance, 4), made: Math.round(made) });
  };
  const lost = (n: number): number => afterSales(plan, n).got - plan.spent;
  if (plan.stop === null) {
    add("won", k, p, plan.win);
    let before = 1;
    for (let n = 0; n <= k; n += 1) {
      // of the losers, those that filled n sales and not the next
      const next = n < k ? Math.max(p, clamp(fair / plan.sales[n].price)) : p;
      add(n === k && plan.whole ? "back" : "lost", n, before - next, lost(n));
      before = Math.min(before, next);
    }
    return out;
  }
  const d = plan.stop;
  let alive = 1;
  let at = fair;
  for (let n = 0; n < k; n += 1) {
    const s = plan.sales[n].price;
    const reach = at >= s ? 1 : clamp((at - d) / (s - d));
    add("stopped", n, alive * (1 - reach), stoppedAt(plan, n, d));
    alive *= reach;
    at = Math.max(at, s);
  }
  if (plan.whole) {
    add("won", k, alive * clamp(at / PAYOUT), plan.win);
    add("back", k, alive * (1 - clamp(at / PAYOUT)), lost(k));
  } else {
    const reach = clamp((at - d) / (PAYOUT - d));
    add("won", k, alive * reach, plan.win);
    add("stopped", k, alive * (1 - reach), stoppedAt(plan, k, d));
  }
  return out;
}

/** Of a set of outcomes: micro-dollars made on average, the give or take of one result, and the worst. */
export function outcomesSum(outcomes: readonly PlanOutcome[]): { mean: number; swing: number; worst: number } {
  const all = outcomes.reduce((a, o) => a + o.chance, 0) || 1;
  const mean = outcomes.reduce((a, o) => a + o.chance * o.made, 0) / all;
  const swing = Math.sqrt(outcomes.reduce((a, o) => a + o.chance * (o.made - mean) ** 2, 0) / all);
  return { mean: Math.round(mean), swing: Math.round(swing), worst: outcomes.length ? Math.min(...outcomes.map((o) => o.made)) : 0 };
}

// ---------------------------------------------------------------------------
// a plan run on a market's bars
// ---------------------------------------------------------------------------

export interface PlanRun {
  /** the stop sold what was left, or the position was held to the end */
  end: "stopped" | "held";
  /** how many of the sales filled, and the minutes from the first row watched to each */
  sales: number;
  saleMinutes: number[];
  /** minutes to the stop, and the bid it was sold at, hundredths of a cent; null when not stopped */
  stopMinute: number | null;
  stopBid: number | null;
  /** micro-dollars made; null while the game's winner is not known and the result turns on it */
  made: number | null;
}

/**
 * The rows of a club after row `from`, against a plan. A sale counts as filled when the bid
 * got to it or a trade printed over it in the minute: an order resting there was filled for
 * certain. The stop is worked at the bid a minute ends on, on a real book alone, and a minute
 * that holds both a sale and the stop is counted as the stop. `won` is whether the club won;
 * null when it is not known yet.
 */
export function runPlan(c: ClubBars, from: number, plan: Plan, won: boolean | null): PlanRun {
  const stopCents = plan.stop === null ? null : plan.stop / 100;
  const saleMinutes: number[] = [];
  let n = 0;
  for (let j = Math.max(0, from + 1); j < c.bid.length; j += 1) {
    const back = plan.whole && n === plan.sales.length;
    if (stopCents !== null && !back && c.bid[j] >= 1 && c.bid[j] <= stopCents && c.ask[j] - c.bid[j] <= POLICY_STOP_SPREAD_MAX) {
      return { end: "stopped", sales: n, saleMinutes, stopMinute: j - from, stopBid: c.bid[j] * 100, made: stoppedAt(plan, n, c.bid[j] * 100) };
    }
    while (n < plan.sales.length && (c.bidHigh[j] >= plan.sales[n].price / 100 || c.tradeHigh[j] > plan.sales[n].price / 100)) {
      n += 1;
      saleMinutes.push(j - from);
    }
  }
  const { got, left } = afterSales(plan, n);
  const made = left === 0 ? got - plan.spent : won === null ? null : won ? got + left * PAYOUT - plan.spent : got - plan.spent;
  return { end: "held", sales: n, saleMinutes, stopMinute: null, stopBid: null, made };
}

// ---------------------------------------------------------------------------
// a season of a policy
// ---------------------------------------------------------------------------

/** A club of the season as it stood at its scheduled start: the offer it could be bought at, whole cents. */
export interface SeasonPosition {
  key: string;
  side: Side;
  ask: number;
  won: boolean;
  club: ClubBars;
  row: number;
}

/** Both clubs of every game of a league that has a winner and, at its scheduled start, a real bid and offer on each club no more than the history's limit apart. */
export function seasonPositions(games: Iterable<HistoryGame>, league: KalshiLeague): SeasonPosition[] {
  const out: SeasonPosition[] = [];
  for (const g of games) {
    if (g.league !== league || g.winner === null) continue;
    const both: SeasonPosition[] = [];
    for (const side of SIDES) {
      const c = g.clubs[side];
      const row = -c.from;
      if (row < 0 || row >= c.bid.length || c.bid[row] < 1 || c.ask[row] > 99 || c.ask[row] - c.bid[row] > HISTORY_SPREAD_MAX) break;
      both.push({ key: g.key, side, ask: c.ask[row], won: g.winner === side, club: c, row });
    }
    if (both.length === 2) out.push(...both);
  }
  return out;
}

export interface PolicySeason {
  /** the clubs it is made of, and the games they are of */
  clubs: number;
  games: number;
  /** the share of them that filled at least one sale, at least two, and so on */
  sales: number[];
  /** the shares the stop sold, that lost the whole stake, that lost part of it, and that lost nothing or won */
  stopped: number;
  lostAll: number;
  lostPart: number;
  ahead: number;
  /** per $1 staked, fees in: the mean made, its give or take over that many games, how far one result falls from it, and the worst */
  mean: number;
  meanSe: number;
  swing: number;
  worst: number;
}

/** the stake a season's plan is sized at, so that whole contracts round nothing away */
const SEASON_STAKE = 100_000 * MICRO_PER_DOLLAR;
/** a result within this share of the stake of nothing is "lost nothing", and one within it of the whole stake "lost it all" */
const SEASON_NEAR = 0.02;

/**
 * A policy, at these fees, run on each of the season's clubs bought within `near` cents of
 * `askCents`, or on all of them when it is null: each from its scheduled start at its own
 * price, the offer of that minute or, as a bid left resting that filled, the bid. It does not
 * say how often such a bid fills. Null with fewer games than the history asks for before it
 * says anything (REACH_MIN_GAMES).
 */
export function policySeason(positions: readonly SeasonPosition[], askCents: number | null, near: number, bought: "offer" | "bid", fees: SheetFees, policy: HedgePolicy, tick = HEDGE_TICK): PolicySeason | null {
  const at = askCents === null ? [...positions] : positions.filter((p) => Math.abs(p.ask - askCents) <= near);
  const games = new Set(at.map((p) => p.key)).size;
  if (games < REACH_MIN_GAMES) return null;
  const runs: Array<{ run: PlanRun; made: number }> = [];
  for (const p of at) {
    const price = (bought === "bid" ? p.club.bid[p.row] : p.ask) * 100;
    const plan = planOf(price, price + buyFee(bought === "bid" ? fees.maker : fees.taker, price), fees, policy, SEASON_STAKE, tick);
    if (!plan) continue;
    const run = runPlan(p.club, p.row, plan, p.won);
    runs.push({ run, made: (run.made as number) / plan.spent });
  }
  if (!runs.length) return null;
  const share = (pick: (r: { run: PlanRun; made: number }) => boolean): number => round(runs.filter(pick).length / runs.length, 4);
  const made = runs.map((r) => r.made);
  const mean = made.reduce((a, b) => a + b, 0) / made.length;
  const swing = made.length > 1 ? Math.sqrt(made.reduce((a, x) => a + (x - mean) ** 2, 0) / (made.length - 1)) : 0;
  return {
    clubs: runs.length,
    games,
    sales: policy.rungs.map((_, i) => share((r) => r.run.sales > i)),
    stopped: share((r) => r.run.end === "stopped"),
    lostAll: share((r) => r.made <= -1 + SEASON_NEAR),
    lostPart: share((r) => r.made > -1 + SEASON_NEAR && r.made < -SEASON_NEAR),
    ahead: share((r) => r.made >= -SEASON_NEAR),
    mean: round(mean, 4),
    // the two clubs of one game are not two separate trials: the give or take is that of the games
    meanSe: round(swing / Math.sqrt(games), 4),
    swing: round(swing, 4),
    worst: round(Math.min(...made), 4),
  };
}
