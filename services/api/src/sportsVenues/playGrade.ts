/**
 * THE GRADE: a price sheet written before the games (playPrice.ts, its part at a set stake a
 * game) against what the games then did. Four things are graded, the ones the sheet names:
 *
 *   the buy     whether the buy filled. A buy at the offer is taken when it is placed. A bid
 *               left resting is judged on the club's market on Kalshi, minute by minute, from
 *               the sheet's reading to the cancel time before the start: FILLED when the offer
 *               came down to the bid's price (an offer can rest there only once every bid at
 *               it is gone) or a trade printed UNDER it; MAYBE when a trade printed AT the
 *               price with the offer still over it, since the orders ahead in the line may
 *               have taken all of it; NOT FILLED otherwise. How much of the order filled is
 *               not known from bars: a fill is counted as the whole of it.
 *               For a bid on Polymarket US this is a stand-in: its own book before a game is
 *               not on record, and the grade says so. Where the account's real fills are given
 *               they are used in place of all this.
 *               The sales and the stop are judged on Kalshi's bars too, whichever venue the
 *               position is on.
 *   the price   what was paid against the fair price at the last reading before the start
 *               (a later sheet of the same games), and against Kalshi's own price at the start.
 *               This is the one grade that does not wait on who won: a buyer who keeps paying
 *               under the closing fair price is buying well, whatever a week's results say.
 *   the sales   which of the plan's resting sales filled, and whether the engine's stop did,
 *               by the same bars (playPolicy.ts runPlan).
 *   dollars     what each plan made, against what the sheet said it would make on average and
 *               the give or take it put on that. A handful of games says little: every total
 *               is printed with its give or take, and with what was expected beside it.
 *
 * Totals are over the buys that filled for certain, and beside them over those and the maybes.
 * Units as lockMath.ts. Read-only: public market data and files written earlier.
 */

import { MICRO_PER_DOLLAR, PAYOUT, buyFee } from "./lockMath";
import { clubBarsOf, type ClubBars, type KalshiBar } from "./playHistory";
import { outcomesOf, outcomesSum, planOf, runPlan, type HedgePolicy, type Plan, type PlanOutcome, type PlanRun, type SheetFees } from "./playPolicy";
import { PLAY_PRICE_VERSION, cents, dollars, easternTime, whole, type GamePlan, type PriceSheet } from "./playPrice";
import { VENUE_NAME, type Venue } from "./types";

export const PLAY_GRADE_VERSION = 1;

/** What the account really bought of a club: the price, hundredths of a cent, and hundredths of a contract. `at` is when, where known. */
export interface GradeFill {
  code: string;
  price: number;
  qty: number;
  at?: string;
}

export interface GradeInput {
  sheet: PriceSheet;
  /** later readings of the same games, in any order: the last before a game's start gives its closing fair price */
  closes?: readonly PriceSheet[];
  fills?: readonly GradeFill[];
  /** by Kalshi's ticker: the market's minute bars from the sheet's reading on */
  bars: ReadonlyMap<string, readonly KalshiBar[]>;
  /** by Kalshi's ticker: true when the market paid, false when it did not, null or absent while that is not known */
  won: ReadonlyMap<string, boolean | null>;
  /** when the grade is made, ms: a bid whose cancel time is still ahead is said to have time left */
  now?: number;
}

export type BuyHow = "taken" | "told" | "through" | "touched" | "none" | "no bars";

/** One side of a graded plan: the plan as it was bought, what the sheet's chance made of it, and what the bars did. */
export interface GradeSide {
  plan: Plan;
  outcomes: PlanOutcome[];
  mean: number;
  swing: number;
  run: PlanRun;
}

export interface GameGrade {
  game: string;
  code: string;
  name: string;
  against: string;
  startsAt: string;
  venue: Venue;
  ticker: string;
  /** as bought: the sheet's order, or the fill the account gave */
  price: number;
  cost: number;
  qty: number;
  spent: number;
  buy: {
    how: BuyHow;
    /** minutes from the sheet's reading to the fill; null when not filled */
    minute: number | null;
    /** judged on Kalshi's bars for an order on another venue */
    standIn: boolean;
    /** not filled for certain, and its cancel time is still ahead */
    open: boolean;
  };
  filled: "yes" | "maybe" | "no";
  /** the chance the sheet worked the plan at, hundredths of a cent */
  chance: number;
  close: {
    /** the fair price at the last reading before the start, and when that was; null with no such reading */
    fair: { mid: number; low: number; high: number; at: string } | null;
    /** the middle of Kalshi's bid and offer in the last minute before the start; null with no book then */
    market: number | null;
    /** micro-dollars the contracts were worth over what they cost, at the closing middle and at the closing lowest; null with no closing fair price */
    under: number | null;
    underLow: number | null;
  };
  /** whether the club won; null while its market has not paid */
  won: boolean | null;
  /** null when the buy did not fill */
  hand: GradeSide | null;
  engine: GradeSide | null;
}

/** A total over a set of graded games. Dollars are micro-dollars. */
export interface GradeSum {
  games: number;
  /** of them, those whose market has paid: the rest are left out of what follows */
  over: number;
  wins: number;
  winsExpected: number;
  /** each sale of the ladder: how many filled, and how many the sheet's chances expected */
  sales: Array<{ filled: number; expected: number }>;
  /** by hand: the whole stake lost */
  lostAll: number;
  lostAllExpected: number;
  /** with the engine: sold by the stop */
  stopped: number;
  stoppedExpected: number;
  hand: { made: number; expected: number; swing: number };
  engine: { made: number; expected: number; swing: number };
  /** the games with a closing fair price: how many, how many were bought under its middle, and micro-dollars under it in all */
  closed: number;
  closedUnder: number;
  closedBy: number;
}

export interface PlayGrade {
  v: number;
  sheetAt: string;
  league: string;
  stake: number;
  cancelMin: number;
  told: boolean;
  games: GameGrade[];
  /** the buys that filled for certain, and those with the maybes */
  sure: GradeSum;
  loose: GradeSum;
}

const sheetOk = (s: PriceSheet): boolean => s.v === PLAY_PRICE_VERSION;

/**
 * How a bid resting at `price` (hundredths of a cent) fared on a club's bars between the rows
 * after `from` and `to`, and the row it filled at. The offer down to the price, or a trade
 * under it, is a fill; a trade at the price with the offer still over it is a maybe.
 */
export function buyOnBars(c: ClubBars, from: number, to: number, price: number): { how: "through" | "touched" | "none"; row: number | null } {
  const p = price / 100;
  let touched: number | null = null;
  for (let j = Math.max(0, from + 1); j <= Math.min(to, c.bid.length - 1); j += 1) {
    if (c.askLow[j] <= p || (c.tradeLow[j] > 0 && c.tradeLow[j] < p)) return { how: "through", row: j };
    if (touched === null && c.tradeLow[j] > 0 && c.tradeLow[j] <= p) touched = j;
  }
  return touched === null ? { how: "none", row: null } : { how: "touched", row: touched };
}

function sideOf(plan: Plan, chance: number, c: ClubBars, row: number, won: boolean | null): GradeSide {
  const outcomes = outcomesOf(plan, chance);
  const { mean, swing } = outcomesSum(outcomes);
  return { plan, outcomes, mean, swing, run: runPlan(c, row, plan, won) };
}

/** The fair price of a club at the last reading before its game's start. */
function closingFair(closes: readonly PriceSheet[], p: GamePlan): GameGrade["close"]["fair"] {
  let best: GameGrade["close"]["fair"] = null;
  for (const s of closes) {
    if (!sheetOk(s) || !(s.at < p.startsAt) || (best && s.at <= best.at)) continue;
    const row = s.rows.find((r) => r.game === p.game && r.side === p.side);
    if (row?.fair) best = { mid: row.fair.mid, low: row.fair.low, high: row.fair.high, at: s.at };
  }
  return best;
}

function gameGrade(input: GradeInput, p: GamePlan, hand: HedgePolicy, engine: HedgePolicy, cancelMin: number): GameGrade {
  const sheetMs = Date.parse(input.sheet.at);
  const sheetS = Math.floor(sheetMs / 60_000) * 60;
  const startMs = Date.parse(p.startsAt);
  const bars = input.bars.get(p.ticker) ?? [];
  const c = bars.length ? clubBarsOf(bars, sheetS) : null;
  const won = input.won.get(p.ticker) ?? null;
  const rowOf = (ms: number): number => Math.floor((ms - sheetS * 1000) / 60_000) - (c?.from ?? 0);
  const fill = input.fills?.find((f) => f.code === p.code);

  let price = p.entry.price;
  let cost = p.entry.cost;
  let qty = p.hand.plan.qty;
  let how: BuyHow;
  let row: number | null = null;
  if (fill) {
    how = "told";
    price = fill.price;
    cost = price + buyFee(p.resting ? p.entry.fees.maker : p.entry.fees.taker, price);
    qty = fill.qty;
    row = c ? rowOf(fill.at ? Date.parse(fill.at) : sheetMs) : null;
  } else if (!p.resting) {
    how = "taken";
    row = c ? rowOf(sheetMs) : null;
  } else if (!c) {
    how = "no bars";
  } else {
    const found = buyOnBars(c, rowOf(sheetMs), rowOf(startMs - cancelMin * 60_000), price);
    how = found.how;
    row = found.row;
  }
  const filled: GameGrade["filled"] = how === "taken" || how === "told" || how === "through" ? "yes" : how === "touched" ? "maybe" : "no";

  const side = (policy: HedgePolicy, fees: SheetFees): GradeSide | null => {
    if (filled === "no" || !c || row === null) return null;
    const plan = planOf(price, cost, fees, policy, qty * cost, p.entry.tick);
    return plan ? sideOf(plan, p.chance, c, row, won) : null;
  };
  const fair = closingFair(input.closes ?? [], p);
  const last = c ? rowOf(startMs) - 1 : -1;
  const market = c && last >= 0 && last < c.bid.length && c.bid[last] >= 1 && c.ask[last] <= 99 ? Math.round(((c.bid[last] + c.ask[last]) / 2) * 100) : null;
  return {
    game: p.game,
    code: p.code,
    name: p.name,
    against: p.against,
    startsAt: p.startsAt,
    venue: p.entry.venue,
    ticker: p.ticker,
    price,
    cost,
    qty,
    spent: qty * cost,
    buy: {
      how,
      minute: row === null || !c ? null : row + c.from,
      standIn: p.resting && !fill && p.entry.venue !== "kalshi",
      open: p.resting && !fill && how !== "through" && input.now !== undefined && input.now < startMs - cancelMin * 60_000,
    },
    filled,
    chance: p.chance,
    close: { fair, market, under: fair ? qty * (fair.mid - cost) : null, underLow: fair ? qty * (fair.low - cost) : null },
    won,
    hand: side(hand, p.entry.fees),
    engine: side(engine, { ...p.entry.fees, live: p.engine.plan.live }),
  };
}

const chanceOf = (outcomes: readonly PlanOutcome[], which: (o: PlanOutcome) => boolean): number => outcomes.reduce((a, o) => a + (which(o) ? o.chance : 0), 0);
const round2 = (x: number): number => Math.round(x * 100) / 100;

function sumOf(games: readonly GameGrade[]): GradeSum {
  const done = games.filter((g) => g.hand && g.engine && g.won !== null && g.hand.run.made !== null && g.engine.run.made !== null);
  const rungs = Math.max(0, ...done.map((g) => (g.hand as GradeSide).plan.sales.length));
  const add = (which: "hand" | "engine"): GradeSum["hand"] => ({
    made: done.reduce((a, g) => a + ((g[which] as GradeSide).run.made as number), 0),
    expected: done.reduce((a, g) => a + (g[which] as GradeSide).mean, 0),
    swing: Math.round(Math.sqrt(done.reduce((a, g) => a + (g[which] as GradeSide).swing ** 2, 0))),
  });
  const closed = games.filter((g) => g.close.under !== null);
  return {
    games: games.length,
    over: done.length,
    wins: done.filter((g) => g.won).length,
    winsExpected: round2(done.reduce((a, g) => a + g.chance / PAYOUT, 0)),
    sales: Array.from({ length: rungs }, (_, k) => ({
      filled: done.filter((g) => (g.hand as GradeSide).run.sales > k).length,
      // a winner is bid to 99 before its market closes, so every sale under that fills on the way
      expected: round2(done.reduce((a, g) => a + ((g.hand as GradeSide).plan.sales.length > k ? chanceOf((g.hand as GradeSide).outcomes, (o) => o.sales > k) : 0), 0)),
    })),
    lostAll: done.filter((g) => !g.won && (g.hand as GradeSide).run.sales === 0).length,
    lostAllExpected: round2(done.reduce((a, g) => a + chanceOf((g.hand as GradeSide).outcomes, (o) => o.what === "lost" && o.sales === 0), 0)),
    stopped: done.filter((g) => (g.engine as GradeSide).run.end === "stopped").length,
    stoppedExpected: round2(done.reduce((a, g) => a + chanceOf((g.engine as GradeSide).outcomes, (o) => o.what === "stopped"), 0)),
    hand: add("hand"),
    engine: add("engine"),
    closed: closed.length,
    closedUnder: closed.filter((g) => (g.close.under as number) > 0).length,
    closedBy: closed.reduce((a, g) => a + (g.close.under as number), 0),
  };
}

/** The grade of a sheet's part at a set stake a game. Null when the sheet has no such part or is of another version. */
export function playGradeOf(input: GradeInput): PlayGrade | null {
  const f = input.sheet.fixed;
  if (!sheetOk(input.sheet) || !f) return null;
  const games = f.plans.map((p) => gameGrade(input, p, f.hand, f.engine, f.cancelMin));
  return {
    v: PLAY_GRADE_VERSION,
    sheetAt: input.sheet.at,
    league: input.sheet.league,
    stake: f.stake,
    cancelMin: f.cancelMin,
    told: Boolean(input.fills?.length),
    games,
    sure: sumOf(games.filter((g) => g.filled === "yes")),
    loose: sumOf(games.filter((g) => g.filled !== "no")),
  };
}

// ---------------------------------------------------------------------------
// in words
// ---------------------------------------------------------------------------

const BUY_WORD: Record<BuyHow, string> = {
  taken: "TAKEN at the offer when the sheet was read",
  told: "FILLED, as the account's own fills say",
  through: "FILLED: the offer came down to the bid, or a trade printed under it",
  touched: "MAYBE: a trade printed at the bid's price and the offer stayed over it",
  none: "NOT FILLED: the price never came down to the bid",
  "no bars": "NOT GRADED: no bars of this market were read",
};

const signed = (micro: number): string => (Math.abs(micro) < MICRO_PER_DOLLAR / 2 ? "$0" : micro >= 0 ? `+${dollars(micro, 0)}` : dollars(micro, 0));
const span = (minutes: number): string => (minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 6) / 10} h`);

function runWords(s: GradeSide, won: boolean | null): string {
  const r = s.run;
  const sold = s.plan.sales.length ? `${r.sales} of ${s.plan.sales.length} ${s.plan.sales.length === 1 ? "sale" : "sales"} filled` : "no sales to fill";
  if (r.end === "stopped") return `${sold}, then the stop sold the rest at ${cents(r.stopBid as number)}: ${signed(r.made as number)}.`;
  if (r.made === null) return `${sold} so far; the game is not over.`;
  const end = won === null ? "the stake was back before the end" : won ? "the club won" : r.sales === s.plan.sales.length && s.plan.whole ? "the club lost with the stake already back" : "the club lost";
  return `${sold}, ${end}: ${signed(r.made)}.`;
}

function gameLines(g: GameGrade, rank: number): string[] {
  const lines = [`${String(rank).padStart(2)}. ${g.name} (${g.code}) against ${g.against}, ${easternTime(g.startsAt)}`];
  const when = g.buy.minute === null || g.buy.how === "taken" || g.buy.how === "told" ? "" : `, ${span(g.buy.minute)} after the reading`;
  const word = g.buy.open && g.buy.how === "none" ? "NOT FILLED so far" : BUY_WORD[g.buy.how];
  lines.push(`    Buy      ${whole(g.qty)} at ${cents(g.price)} on ${VENUE_NAME[g.venue]}. ${word}${when}.${g.buy.open ? " The bid still has time." : ""}${g.buy.standIn ? " Judged on Kalshi's market for the club, a stand-in." : ""}`);
  const paid = g.filled === "no" ? `the bid costs ${cents(g.cost)} with the fee` : `paid ${cents(g.cost)} with the fee`;
  const market = g.close.market === null ? "" : ` Kalshi's own price at the start: ${cents(g.close.market)}.`;
  if (g.close.fair) {
    const under = g.close.under as number;
    const range = g.close.fair.low === g.close.fair.high ? "" : ` (${cents(g.close.fair.low)} to ${cents(g.close.fair.high)})`;
    lines.push(`    Price    ${paid}; the closing fair price was ${cents(g.close.fair.mid)}${range}: ${under >= 0 ? `${dollars(under, 0)} under it` : `${dollars(-under, 0)} over it`} on the stake.${market}`);
  } else {
    lines.push(`    Price    ${paid}; no reading before the start gives a closing fair price.${market}`);
  }
  if (g.hand && g.engine) {
    lines.push(`    By hand  ${runWords(g.hand, g.won)} The sheet expected ${signed(g.hand.mean)} on average.`);
    lines.push(`    Engine   ${runWords(g.engine, g.won)} The sheet expected ${signed(g.engine.mean)} on average.`);
  }
  return lines;
}

function sumLines(s: GradeSum, title: string): string[] {
  const out = [`  ${title}: ${s.games} ${s.games === 1 ? "game" : "games"}, ${s.over} of them over.`];
  if (!s.over) return out;
  out.push(`    Winners        ${s.wins} of ${s.over}; the sheet's fair prices expected ${s.winsExpected}.`);
  if (s.sales.length) out.push(`    Sales filled   ${s.sales.map((x, k) => `sale ${k + 1}: ${x.filled} (expected ${x.expected})`).join(", ")}.`);
  out.push(`    Whole stake    lost ${s.lostAll} times by hand (expected ${s.lostAllExpected}); the engine's stop sold ${s.stopped} (expected ${s.stoppedExpected}).`);
  for (const [name, x] of [["By hand", s.hand], ["Engine", s.engine]] as const) {
    const off = x.swing > 0 ? Math.round(((x.made - x.expected) / x.swing) * 10) / 10 : 0;
    out.push(`    ${name.padEnd(14)} ${signed(x.made)} made; ${signed(x.expected)} expected, give or take ${dollars(x.swing, 0)}: ${Math.abs(off) < 2 ? "inside what chance alone gives" : `${Math.abs(off)} times the give or take ${off > 0 ? "over" : "under"}, more than chance usually gives`}.`);
  }
  return out;
}

export function playGradeText(g: PlayGrade): string {
  const lines: string[] = [];
  lines.push(`THE GRADE of the ${g.league.toUpperCase()} sheet read ${g.sheetAt}: ${g.games.length} ${g.games.length === 1 ? "game" : "games"} at ${dollars(g.stake, 0)} a game`);
  lines.push("Paper only. A sheet written before the games against what the games then did, on four things: the buy, the price paid, the sales, and dollars.");
  lines.push(
    g.told
      ? "The buys are the account's own fills where it gave them."
      : `No fills of the account's own were given: a bid left resting is judged on Kalshi's market, minute by minute, from the reading to ${g.cancelMin} minutes before the start. The offer down to the bid's price, or a trade under it, is a fill; a trade at the price with the offer still over it is a maybe.`,
  );
  if (g.games.some((x) => x.venue !== "kalshi")) lines.push("The sales and the stop of every position are judged on Kalshi's bars for the club: for a position on another venue that is a stand-in, and Kalshi's whole cents make it the stricter one.");
  lines.push("A few games say little about a method. Each total has beside it what the sheet expected and its give or take.");
  lines.push("");
  lines.push("IN SHORT");
  const count = (what: GameGrade["filled"]): number => g.games.filter((x) => x.filled === what).length;
  const open = g.games.filter((x) => x.buy.open).length;
  lines.push(`  Buys: ${count("yes")} filled, ${count("maybe")} maybe, ${count("no")} not filled.${open ? ` ${open} of the bids not filled for certain still ${open === 1 ? "has" : "have"} time.` : ""}`);
  const closed = g.loose.closed;
  lines.push(
    closed
      ? `  The price: of ${closed} bought with a closing fair price, ${g.loose.closedUnder} paid under it; ${g.loose.closedBy >= 0 ? `${dollars(g.loose.closedBy, 0)} under` : `${dollars(-g.loose.closedBy, 0)} over`} in all. This is the grade that does not wait on who won.`
      : "  The price: no closing reading was given, so what was paid is not set against a closing fair price.",
  );
  lines.push(...sumLines(g.sure, "The buys that filled for certain"));
  if (count("maybe")) lines.push(...sumLines(g.loose, "With the maybes counted as filled"));
  lines.push("");
  lines.push("GAME BY GAME, in the sheet's own order");
  g.games.forEach((x, i) => lines.push("", ...gameLines(x, i + 1)));
  return lines.join("\n");
}
