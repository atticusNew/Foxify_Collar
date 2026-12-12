/**
 * THE PLAY SHEET: for the games still to be played, a bracket on each club and what the
 * season says of it, written down before the games so that it can be graded after them.
 *
 * It gives no pick. For each club of each game it says where a contract is cheapest to buy on
 * the venues an order can be placed on, and the two orders that go with the buy:
 *
 *   the second order   a sale left resting above the price, of just enough contracts to bring
 *                      the whole stake back, with a set share of the win still riding
 *                      (playHedge.ts keepNet). It is on the venue's book from the moment it is
 *                      placed, and the venue fills it.
 *   the stop           a price under the one paid at which everything is sold, so that what
 *                      is lost is about a set share of the stake. Neither venue's app takes
 *                      a stop order. Polymarket US takes one through its FIX connection alone,
 *                      which this account does not have. So a stop is a sale somebody, or
 *                      something, makes on seeing the bid there: it pays the taker's fee, and
 *                      where the price jumps it sells under the stop.
 *
 * Whichever is reached first ends the position's risk: the stake is back, or a share of it is
 * gone. Neither changes what a position is worth on average. A sale at a fair price is worth
 * what it sells; what the bracket changes is how far a result can fall from that average, and
 * its fees are a cost. What it is worth on average is decided by the price paid.
 *
 * THE SEASON beside each club is the same bracket, with the same fees, run on every club of the
 * league that Kalshi's one-minute bars (playHistory.ts) show bought at the offer at its
 * scheduled start within a few cents of this price: how often the second order was reached
 * first, how often the stop, and what the stop then fetched. A bar is a minute: the second
 * order counts as filled when the bid got to it or a trade printed over it in the minute, and
 * the stop is worked at the bid a minute ends on, on a real book alone. A minute that holds
 * both is counted as the stop.
 *
 * PRICES STEP by a whole cent on Kalshi and by a quarter of a cent on a Polymarket US game
 * winner (the market's own orderPriceMinTickSize, carried on its listing): an order is written
 * on the step of the venue it rests on. FEES are the venue's published ones unless the account
 * is charged otherwise (`AccountFees`): on Polymarket US the app pays 11% of p(1 - p) to take
 * and an account trading through the API 6.95%, with 70% of it given back until 31 December
 * 2026; neither is paid anything for an order left resting at this size.
 *
 * Units as lockMath.ts: hundredths of a contract, hundredths of a cent, micro-dollars. The
 * bars are whole cents. Read-only: nothing here places an order.
 */

import type { FeeTerms } from "./analytics";
import type { KalshiLeague } from "./kalshiTape";
import { MICRO_PER_DOLLAR, PAYOUT, buyFee, netBid, priceOf } from "./lockMath";
import { HEDGE_MAKER, HEDGE_TICK, keepNet, restingPrice } from "./playHedge";
import { HISTORY_SPREAD_MAX, REACH_MIN_GAMES, type ClubBars, type HistoryGame } from "./playHistory";
import { SIDES, VENUE_NAME, type Game, type Side, type Venue } from "./types";

export const PLAY_SHEET_VERSION = 1;

/** The bracket: the share of the win the second order leaves riding, and the share of the stake the stop gives up. A stop of 0 is none. */
export interface SheetRule {
  keep: number;
  stop: number;
}
export const SHEET_RULE: SheetRule = { keep: 0.25, stop: 0.25 };
/** a season's club stands beside a price when it was bought within this many cents of it */
export const SHEET_NEAR_CENTS = 7;
/** a stop is worked only where the offer is no more than this over the bid, cents */
export const SHEET_STOP_SPREAD_MAX = 6;
/** a stop is set at least this far under the bid it is written at, cents: nearer, and the next trade sets it off */
export const SHEET_STOP_GAP = 300;

// ---------------------------------------------------------------------------
// the bracket of one price
// ---------------------------------------------------------------------------

export interface SheetFees {
  /** what a taker pays to buy now, what a taker pays to sell once the game is being played, and what an order left resting pays */
  taker: FeeTerms;
  live: FeeTerms;
  maker: FeeTerms;
}

export interface Bracket {
  /** what a contract costs to hold, the fee to buy it included */
  cost: number;
  /** the price the second order rests at, and what a contract sold there leaves; null when no price under $1 brings the stake back */
  sell: number | null;
  sellNet: number;
  /** of each contract held, the share the second order sells: cost over what a sale leaves */
  sold: number;
  /** the bid at or under which everything is sold, and what a contract sold at exactly that leaves; null with no stop, or when none can be set */
  stop: number | null;
  stopNet: number;
}

/**
 * The bracket of a contract bought at `ask`. The stop is the lowest price on the tick whose
 * sale still loses no more than the rule's share of the stake, so a sale at exactly the stop
 * loses that share or a little less, and one under it more. It is brought down to `stopUnder`
 * when it would sit above it.
 */
export function bracketOf(ask: number, fees: SheetFees, rule: SheetRule, tick = HEDGE_TICK, stopUnder: number | null = null): Bracket {
  const cost = ask + buyFee(fees.taker, ask);
  const sell = rule.keep > 0 && rule.keep < 1 ? restingPrice(fees.maker, keepNet(cost, rule.keep), tick) : null;
  const sellNet = sell === null ? 0 : netBid(fees.maker, sell);
  let stop: number | null = null;
  if (rule.stop > 0 && rule.stop < 1) {
    const floor = cost * (1 - rule.stop);
    // the lowest price whose sale still leaves the floor: a sale at any bid at or over it loses no more than the share
    for (let p = tick; p < ask; p += tick) {
      if (netBid(fees.live, p) >= floor) {
        stop = p;
        break;
      }
    }
    if (stop !== null && stopUnder !== null && stop > stopUnder) stop = Math.floor(stopUnder / tick) * tick;
    if (stop !== null && stop < tick) stop = null;
  }
  return { cost, sell, sellNet, sold: sell === null ? 0 : Math.min(1, cost / sellNet), stop, stopNet: stop === null ? 0 : netBid(fees.live, stop) };
}

// ---------------------------------------------------------------------------
// the bracket run on a market's bars
// ---------------------------------------------------------------------------

export type BracketEnd = "fired" | "stopped" | "neither";

export interface BracketRun {
  end: BracketEnd;
  /** minutes from the first row watched to the end; 0 for neither */
  minutes: number;
  /** what was made on each $1 staked, fees in: 0 is the stake back and nothing more, -1 the stake lost; null while the game's winner is not known and the result turns on it */
  made: number | null;
}

/**
 * The rows of a club after row `from`, against a bracket. `won` is whether the club won; null
 * when it is not known yet.
 */
export function runBracket(c: ClubBars, from: number, b: Bracket, fees: SheetFees, won: boolean | null): BracketRun {
  const sellCents = b.sell === null ? null : b.sell / 100;
  const stopCents = b.stop === null ? null : b.stop / 100;
  for (let j = from + 1; j < c.bid.length; j += 1) {
    if (stopCents !== null && c.bid[j] >= 1 && c.bid[j] <= stopCents && c.ask[j] - c.bid[j] <= SHEET_STOP_SPREAD_MAX) {
      return { end: "stopped", minutes: j - from, made: netBid(fees.live, c.bid[j] * 100) / b.cost - 1 };
    }
    if (sellCents !== null && (c.bidHigh[j] >= sellCents || c.tradeHigh[j] > sellCents)) {
      return { end: "fired", minutes: j - from, made: won === null ? null : won ? ((1 - b.sold) * PAYOUT) / b.cost : 0 };
    }
  }
  return { end: "neither", minutes: 0, made: won === null ? null : won ? PAYOUT / b.cost - 1 : -1 };
}

// ---------------------------------------------------------------------------
// the season beside a price
// ---------------------------------------------------------------------------

/** A club of the season as it stood at its scheduled start: the offer it was bought at, whole cents. */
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

export interface SeasonCell {
  /** the clubs the cell is made of, and the games they are of */
  clubs: number;
  games: number;
  /** the shares that ended each way, and the give or take of the first */
  fired: number;
  firedSe: number;
  stopped: number;
  neither: number;
  /** the middle minutes from the start to the second order's fill; null when none filled */
  firedMinutes: number | null;
  /** of the clubs stopped: the mean share of the stake lost, and the most; null when none was */
  stopLoss: number | null;
  stopWorst: number | null;
  /** over all of them, per $1 staked and fees in: the mean made, how far one falls from it, and the worst */
  mean: number;
  swing: number;
  worst: number;
  /** the same clubs held to the end with no order: the mean made and how far one falls from it */
  heldMean: number;
  heldSwing: number;
  /** the mean made by the clubs that went on to lose, and by those that went on to win: what the bracket does for a wrong choice and what it costs a right one; null with none of that kind */
  whenLost: number | null;
  whenWon: number | null;
}

const round = (x: number, places: number): number => {
  const k = 10 ** places;
  return Math.round(x * k) / k;
};
const meanOf = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const swingOf = (xs: readonly number[]): number => {
  const m = meanOf(xs);
  return xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)) : 0;
};
const middle = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * The rule's bracket, at these fees, run on each of the season's clubs bought within `near`
 * cents of `askCents`, or on all of them when it is null: each at its own price. Null with
 * fewer games than the history asks for before it says anything (REACH_MIN_GAMES). `bought`
 * as "bid" counts each as bought at the bid of that minute, as a buy left resting that filled
 * would be: it does not say how often one fills.
 */
export function seasonCell(positions: readonly SeasonPosition[], askCents: number | null, fees: SheetFees, rule: SheetRule, near = SHEET_NEAR_CENTS, tick = HEDGE_TICK, bought: "offer" | "bid" = "offer"): SeasonCell | null {
  const at = askCents === null ? [...positions] : positions.filter((p) => Math.abs(p.ask - askCents) <= near);
  const games = new Set(at.map((p) => p.key)).size;
  if (games < REACH_MIN_GAMES) return null;
  const runs = at.map((p) => {
    // the stop is set under the bid of that minute, as it is on the sheet
    const b = bracketOf((bought === "bid" ? p.club.bid[p.row] : p.ask) * 100, fees, rule, tick, p.club.bid[p.row] * 100 - SHEET_STOP_GAP);
    return { run: runBracket(p.club, p.row, b, fees, p.won), held: p.won ? PAYOUT / b.cost - 1 : -1, won: p.won };
  });
  const of = (won: boolean): number | null => {
    const xs = runs.filter((r) => r.won === won).map((r) => r.run.made as number);
    return xs.length ? round(meanOf(xs), 4) : null;
  };
  const made = runs.map((r) => r.run.made as number);
  const stops = runs.filter((r) => r.run.end === "stopped").map((r) => -(r.run.made as number));
  const share = (end: BracketEnd): number => runs.filter((r) => r.run.end === end).length / runs.length;
  const fired = share("fired");
  return {
    clubs: at.length,
    games,
    fired: round(fired, 4),
    // the two clubs of one game are not two separate trials: the give or take is that of the games
    firedSe: round(Math.sqrt((fired * (1 - fired)) / games), 4),
    stopped: round(share("stopped"), 4),
    neither: round(share("neither"), 4),
    firedMinutes: middle(runs.filter((r) => r.run.end === "fired").map((r) => r.run.minutes)),
    stopLoss: stops.length ? round(meanOf(stops), 4) : null,
    stopWorst: stops.length ? round(Math.max(...stops), 4) : null,
    mean: round(meanOf(made), 4),
    swing: round(swingOf(made), 4),
    worst: round(Math.min(...made), 4),
    heldMean: round(meanOf(runs.map((r) => r.held)), 4),
    heldSwing: round(swingOf(runs.map((r) => r.held)), 4),
    whenLost: of(false),
    whenWon: of(true),
  };
}

// ---------------------------------------------------------------------------
// the sheet
// ---------------------------------------------------------------------------

/** A buy left resting at a venue's own bid: cheaper than taking when it fills, and it may not. */
export interface SheetRest {
  venue: Venue;
  bid: number;
  cost: number;
  /** what it saves on each contract against taking now */
  saves: number;
  bracket: Bracket;
}

export interface SheetRow {
  game: string;
  league: string;
  startsAt: string;
  side: Side;
  code: string;
  name: string;
  against: string;
  /** Kalshi's ticker for the club's market, for the bars the row is graded on; "" when Kalshi does not list it */
  ticker: string;
  /** where a contract is cheapest to take now, fee in */
  venue: Venue;
  ask: number;
  bid: number;
  fees: SheetFees;
  /** whole contracts the stake buys there, hundredths, what they cost, and how many the best offer showed */
  qty: number;
  spent: number;
  shown: number;
  bracket: Bracket;
  /** hundredths of a contract the second order sells, and what is left riding */
  sellQty: number;
  riding: number;
  /** micro-dollars: made if the second order fills and the club wins; lost at the stop's own price; made and lost held to the end with neither reached */
  winAfterFired: number;
  lossAtStop: number | null;
  winHeld: number;
  rest: SheetRest | null;
  season: SeasonCell | null;
}

export interface SheetForecast {
  /** the games the forecast is of: those with a season behind both clubs */
  games: number;
  /** second orders expected to fill, its give or take, and the chance that every one does */
  expected: number;
  giveOrTake: number;
  all: number;
}

export interface PlaySheet {
  v: number;
  at: string;
  league: string;
  rule: SheetRule;
  /** micro-dollars a club */
  stake: number;
  tradable: Venue[];
  /** what the season is: the league's games behind it, and other brackets over every club of them, beside the sheet's own */
  season: { games: number; clubs: number; near: number; table: SheetTableRow[] } | null;
  /** every club, the surest second order first; the clubs with no season behind them last */
  rows: SheetRow[];
  /** taking, in each game, the club whose second order the season has filling more often, and the one it has filling less */
  forecast: { surer: SheetForecast; other: SheetForecast } | null;
}

export interface SheetOptions {
  nowMs: number;
  league: KalshiLeague;
  /** micro-dollars staked on a club */
  stake: number;
  tradable: readonly Venue[];
  rule?: SheetRule;
  /** the season's clubs of the league (seasonPositions); none when there are no bars to go by */
  positions?: readonly SeasonPosition[];
  /** the step of a price, hundredths of a cent, in place of each venue's own */
  tick?: number;
  near?: number;
  /** what this account is charged, where it is not the published fee */
  fees?: AccountFees;
}

/** What one account is charged on a venue where that is not what the venue publishes: the theta of theta x p(1 - p), to take and to rest. */
export type AccountFees = Partial<Record<Venue, { taker?: number; maker?: number }>>;

/** A venue's fees as the sheet uses them: to take now, to take once the game is being played, and to rest. The account's own, where given, stand in place of the published ones. */
export function sheetFeesOf(venue: Venue, theta: number, thetaLive: number | undefined, own?: AccountFees): SheetFees {
  const mine = own?.[venue];
  const taker = mine?.taker ?? theta;
  return { taker: { theta: taker }, live: { theta: mine?.taker ?? thetaLive ?? theta }, maker: mine?.maker !== undefined ? { theta: mine.maker } : HEDGE_MAKER[venue] ?? { theta: taker } };
}

/** The step of a price on a listing's market, hundredths of a cent: the one asked for, else the venue's own, else a whole cent. */
export const tickOf = (listing: { tick?: number }, asked?: number): number => asked ?? listing.tick ?? HEDGE_TICK;

/** The rows of one game: a row a club that some tradable venue offers. */
export function sheetRowsOf(game: Game, opts: SheetOptions): SheetRow[] {
  const rule = opts.rule ?? SHEET_RULE;
  const rows: SheetRow[] = [];
  const listings = game.listings.filter((l) => opts.tradable.includes(l.venue));
  const kalshi = game.listings.find((l) => l.venue === "kalshi");
  for (const side of SIDES) {
    let best: { venue: Venue; ask: number; bid: number; shown: number; fees: SheetFees; cost: number; tick: number } | null = null;
    let rest: { venue: Venue; bid: number; cost: number; fees: SheetFees; tick: number } | null = null;
    for (const l of listings) {
      const q = l[side];
      const fees = sheetFeesOf(l.venue, l.feeTheta, l.feeThetaLive, opts.fees);
      const tick = tickOf(l, opts.tick);
      const ask = priceOf(q.askCents);
      const bid = priceOf(q.bidCents);
      if (ask > 0 && ask < PAYOUT) {
        const cost = ask + buyFee(fees.taker, ask);
        if (!best || cost < best.cost) best = { venue: l.venue, ask, bid, shown: Math.round(q.askQty * 100), fees, cost, tick };
      }
      if (bid > 0 && bid < PAYOUT) {
        const cost = bid + buyFee(fees.maker, bid);
        if (!rest || cost < rest.cost) rest = { venue: l.venue, bid, cost, fees, tick };
      }
    }
    if (!best) continue;
    const tick = best.tick;
    const bracket = bracketOf(best.ask, best.fees, rule, tick, best.bid > 0 ? best.bid - SHEET_STOP_GAP : null);
    const qty = Math.floor(opts.stake / best.cost / 100) * 100;
    if (qty <= 0) continue;
    const spent = qty * best.cost;
    // the fewest whole contracts whose sale brings back all that was spent
    const sellQty = bracket.sell === null ? 0 : Math.min(qty, Math.ceil(spent / bracket.sellNet / 100 - 1e-9) * 100);
    const riding = qty - sellQty;
    const resting =
      rest && rest.cost < best.cost
        ? { venue: rest.venue, bid: rest.bid, cost: rest.cost, saves: best.cost - rest.cost, bracket: bracketOf(rest.bid, { ...rest.fees, taker: rest.fees.maker }, rule, rest.tick, rest.bid - SHEET_STOP_GAP) }
        : null;
    const tickers = kalshi ? kalshi.id.split("|") : [];
    rows.push({
      game: game.key,
      league: game.league,
      startsAt: game.startsAt,
      side,
      code: side === "away" ? game.awayCode : game.homeCode,
      name: side === "away" ? game.awayName : game.homeName,
      against: side === "away" ? game.homeName : game.awayName,
      ticker: tickers[side === "away" ? 0 : 1] ?? "",
      venue: best.venue,
      ask: best.ask,
      bid: best.bid,
      fees: best.fees,
      qty,
      spent,
      shown: best.shown,
      bracket,
      sellQty,
      riding,
      winAfterFired: sellQty * bracket.sellNet - spent + riding * PAYOUT,
      lossAtStop: bracket.stop === null ? null : spent - qty * bracket.stopNet,
      winHeld: qty * PAYOUT - spent,
      rest: resting,
      season: opts.positions ? seasonCell(opts.positions, Math.round(best.ask / 100), best.fees, rule, opts.near ?? SHEET_NEAR_CENTS, tick) : null,
    });
  }
  return rows;
}

/** One bracket over every club of the season, bought one way on one venue. */
export interface SheetTableRow {
  rule: SheetRule;
  venue: Venue;
  bought: "offer" | "bid";
  cell: SeasonCell;
}

/** the brackets the sheet's own is set beside: a nearer and a further stop, none, more and less of the win kept, and no order at all */
export const SHEET_TABLE_RULES: readonly SheetRule[] = [
  { keep: 0.25, stop: 0.25 },
  { keep: 0.25, stop: 0.5 },
  { keep: 0.25, stop: 0 },
  { keep: 0.1, stop: 0.25 },
  { keep: 0.5, stop: 0.5 },
  { keep: 0, stop: 0 },
];

/**
 * The sheet's rule and the others over every club of the season, taken at the offer on the
 * first venue of `fees`; then the sheet's rule on each venue of it bought at the bid by an
 * order left resting, which pays the maker's fee.
 */
export function sheetTable(positions: readonly SeasonPosition[], fees: ReadonlyArray<[Venue, SheetFees]>, rule: SheetRule, tick = HEDGE_TICK): SheetTableRow[] {
  const out: SheetTableRow[] = [];
  if (!fees.length) return out;
  const same = (a: SheetRule, b: SheetRule): boolean => a.keep === b.keep && a.stop === b.stop;
  const [venue, taken] = fees[0];
  for (const r of [rule, ...SHEET_TABLE_RULES.filter((x) => !same(x, rule))]) {
    const cell = seasonCell(positions, null, taken, r, 0, tick);
    if (cell) out.push({ rule: r, venue, bought: "offer", cell });
  }
  for (const [v, f] of fees) {
    const cell = seasonCell(positions, null, { ...f, taker: f.maker }, rule, 0, tick, "bid");
    if (cell) out.push({ rule, venue: v, bought: "bid", cell });
  }
  return out;
}

/** What a set of second orders, each with its own chance of filling, comes to. */
export function forecastOf(chances: readonly number[]): SheetForecast {
  return {
    games: chances.length,
    expected: round(chances.reduce((a, p) => a + p, 0), 1),
    giveOrTake: round(Math.sqrt(chances.reduce((a, p) => a + p * (1 - p), 0)), 1),
    all: round(chances.reduce((a, p) => a * p, 1), 3),
  };
}

/** The sheet of the games of one league still to start: every club, the surest second order first. */
export function sheetOf(games: readonly Game[], opts: SheetOptions): PlaySheet {
  const rule = opts.rule ?? SHEET_RULE;
  const league = opts.league.toLowerCase();
  const ahead = games.filter((g) => g.league === league && Date.parse(g.startsAt) > opts.nowMs);
  const rows = ahead.flatMap((g) => sheetRowsOf(g, { ...opts, rule }));
  rows.sort((a, b) => (b.season?.fired ?? -1) - (a.season?.fired ?? -1) || (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : 0) || (a.game < b.game ? -1 : a.game > b.game ? 1 : 0) || (a.side < b.side ? -1 : 1));
  const byGame = new Map<string, number[]>();
  for (const r of rows) if (r.season) byGame.set(r.game, [...(byGame.get(r.game) ?? []), r.season.fired]);
  const pairs = [...byGame.values()].filter((p) => p.length === 2);
  // the venue most clubs are bought on first, then the others an order can be placed on
  const fees = new Map<Venue, SheetFees>();
  const bought = new Map<Venue, number>();
  for (const g of ahead) for (const l of g.listings) if (opts.tradable.includes(l.venue) && !fees.has(l.venue)) fees.set(l.venue, sheetFeesOf(l.venue, l.feeTheta, l.feeThetaLive, opts.fees));
  for (const r of rows) bought.set(r.venue, (bought.get(r.venue) ?? 0) + 1);
  const feeList = [...fees].sort((a, b) => (bought.get(b[0]) ?? 0) - (bought.get(a[0]) ?? 0));
  return {
    v: PLAY_SHEET_VERSION,
    at: new Date(opts.nowMs).toISOString(),
    league,
    rule,
    stake: opts.stake,
    tradable: [...opts.tradable],
    season: opts.positions ? { games: new Set(opts.positions.map((p) => p.key)).size, clubs: opts.positions.length, near: opts.near ?? SHEET_NEAR_CENTS, table: sheetTable(opts.positions, feeList, rule, opts.tick ?? HEDGE_TICK) } : null,
    rows,
    forecast: pairs.length ? { surer: forecastOf(pairs.map((p) => Math.max(...p))), other: forecastOf(pairs.map((p) => Math.min(...p))) } : null,
  };
}

// ---------------------------------------------------------------------------
// the sheet graded
// ---------------------------------------------------------------------------

export interface SheetGrade {
  game: string;
  code: string;
  /** what the season gave the second order, and what became of the row's own bracket on the game's bars */
  said: number | null;
  end: BracketEnd;
  minutes: number;
  won: boolean | null;
  /** micro-dollars made on the row's own stake; null while the winner is not known and the result turns on it */
  made: number | null;
  /** the same position held to the end with no order; null while the winner is not known */
  held: number | null;
}

/**
 * A row against its club's bars from their first row on, and the game's winner. The row's own
 * prices are used: what it said before the game is what is graded.
 */
export function gradeRow(row: SheetRow, club: ClubBars, won: boolean | null): SheetGrade {
  const run = runBracket(club, -1, row.bracket, row.fees, won);
  return {
    game: row.game,
    code: row.code,
    said: row.season?.fired ?? null,
    end: run.end,
    minutes: run.minutes,
    won,
    made: run.made === null ? null : Math.round(run.made * row.spent),
    held: won === null ? null : won ? row.winHeld : -row.spent,
  };
}

// ---------------------------------------------------------------------------
// in words
// ---------------------------------------------------------------------------

const cents = (units: number): string => `${round(units / 100, 2)}c`;
const dollars = (micro: number): string => `${micro < 0 ? "-" : ""}$${(Math.round((Math.abs(micro) * 100) / MICRO_PER_DOLLAR) / 100).toFixed(2)}`;
const whole = (qty: number): string => `${round(qty / 100, 2)}`;
const pct = (x: number): string => `${Math.round(x * 100)}%`;
const rare = (x: number): string => (x < 0.01 ? "under 1%" : pct(x));
const easternTime = (iso: string): string =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " New York";

export const SHEET_LABEL =
  "Paper only: prices as read, after published fees, the best price of each book and the size shown there. No order is placed. No pick is given: the sheet says what each club's bracket is and how often the season shows it working, not who wins.";

function rowLines(r: SheetRow, rank: number, rule: SheetRule): string[] {
  const b = r.bracket;
  const lines = [`${String(rank).padStart(2)}. ${r.name} (${r.code}) against ${r.against}, ${easternTime(r.startsAt)}`];
  lines.push(
    `    Buy     ${whole(r.qty)} contracts on ${VENUE_NAME[r.venue]} at ${cents(r.ask)} (${cents(b.cost)} each with the fee): ${dollars(r.spent)}.` +
      (r.shown > 0 && r.shown < r.qty ? ` The best offer showed only ${whole(r.shown)}: the rest costs more.` : ""),
  );
  lines.push(
    b.sell === null
      ? "    Second  no price under $1 brings the stake back with that share of the win riding."
      : `    Second  rest a sale of ${whole(r.sellQty)} at ${cents(b.sell)} on ${VENUE_NAME[r.venue]}. Filled, the ${dollars(r.spent)} is back and ${whole(r.riding)} ride: ${dollars(r.winAfterFired)} if ${r.code} wins, nothing lost if not.`,
  );
  lines.push(
    b.stop === null
      ? rule.stop > 0
        ? "    Stop    none can be set: the price is too low for one to sit clear of the bid. Only the size of the stake limits the loss."
        : "    Stop    none."
      : `    Stop    if the bid is ${cents(b.stop)} or less, sell all ${whole(r.qty)}: ${dollars(-(r.lossAtStop as number))} at that price (${pct((r.lossAtStop as number) / r.spent)} of the stake), more if the bid has gone past it.`,
  );
  lines.push(`    Neither reached: ${dollars(r.winHeld)} if ${r.code} wins, ${dollars(-r.spent)} if not.`);
  const s = r.season;
  lines.push(
    s
      ? `    Season  of ${s.clubs} clubs in ${s.games} games bought within ${SHEET_NEAR_CENTS}c of this: second order first ${pct(s.fired)} (give or take ${pct(s.firedSe)})` +
          (s.firedMinutes === null ? "" : `, half of them within ${Math.round(s.firedMinutes)} minutes of the start`) +
          `; stop first ${pct(s.stopped)}` +
          (s.stopLoss === null ? "" : `, losing ${pct(s.stopLoss)} of the stake on average and ${pct(s.stopWorst as number)} at worst`) +
          `; neither ${pct(s.neither)}. Per $100 staked: ${dollars(s.mean * 100 * MICRO_PER_DOLLAR)} on average, a result ${dollars(s.swing * 100 * MICRO_PER_DOLLAR)} from that either way; held with no order ${dollars(s.heldMean * 100 * MICRO_PER_DOLLAR)} and ${dollars(s.heldSwing * 100 * MICRO_PER_DOLLAR)}.`
      : "    Season  too few games like it to say.",
  );
  if (r.rest) {
    const rb = r.rest.bracket;
    lines.push(
      `    Cheaper if it fills: a bid left resting at ${cents(r.rest.bid)} on ${VENUE_NAME[r.rest.venue]} costs ${cents(r.rest.cost)}, ${cents(r.rest.saves)} a contract less (${pct(r.rest.saves / b.cost)} of the stake). It may not fill. Then the second order is ${rb.sell === null ? "none" : cents(rb.sell)}${rb.stop === null ? "" : ` and the stop ${cents(rb.stop)}`}.`,
    );
  }
  return lines;
}

/** The sheet as plain text, for a person to read and act on. */
export function sheetText(s: PlaySheet): string {
  const out: string[] = [];
  const games = new Set(s.rows.map((r) => r.game)).size;
  out.push(`THE PLAY SHEET: ${s.league.toUpperCase()}, ${games} game${games === 1 ? "" : "s"} still to start, read ${s.at}`);
  out.push(SHEET_LABEL);
  out.push("");
  out.push(
    `The bracket on every club: ${dollars(s.stake)} bought where it is cheapest on ${s.tradable.map((v) => VENUE_NAME[v]).join(" or ")}; a second order left resting that brings the whole stake back and leaves ${pct(s.rule.keep)} of the win riding` +
      (s.rule.stop > 0 ? `; and a stop that sells everything when about ${pct(s.rule.stop)} of the stake is gone.` : "; no stop."),
  );
  out.push(
    "The second order is on the venue's book once placed, and the venue fills it. Kalshi cancels resting orders when a market it paused reopens: one left there has to be looked at and put back. " +
      "The stop is not an order either venue's app takes (Polymarket US takes one through its FIX connection alone): somebody has to watch the bid and sell, at the taker's fee, and under the stop where the price has jumped.",
  );
  out.push("Prices move before the start. The levels follow from the price paid, so they are worked again from the fill, or from a later reading of this sheet.");
  out.push("");
  if (s.season && s.forecast) {
    const f = s.forecast;
    out.push(`THE FORECAST, written before the games (${s.season.games} ${s.league.toUpperCase()} games of this season by the minute on Kalshi behind it)`);
    out.push(
      `  Taking in each of ${f.surer.games} games the club ranked higher here: ${f.surer.expected} second orders expected to fill, give or take ${f.surer.giveOrTake}; every one of them in ${rare(f.surer.all)} of such weeks.`,
    );
    out.push(`  Taking the other club in each: ${f.other.expected}, give or take ${f.other.giveOrTake}; every one in ${rare(f.other.all)}.`);
    out.push("  Where the second order does not fill first, the stop does in nearly all the rest, and that is the loss the sheet states.");
    out.push("");
  }
  if (s.season?.table.length) {
    const per = (x: number | null): string => (x === null ? "n/a" : dollars(x * 100 * MICRO_PER_DOLLAR)).padStart(9);
    out.push(`WHAT THE BRACKET DOES, and others beside it: every club of the season's ${s.season.games} games, per $100 staked, fees in`);
    out.push("  A result is given for a club that went on to lose and for one that went on to win: what the orders do for a wrong choice, and what they cost a right one.");
    out.push(`  ${"bought".padEnd(34)} ${"win kept".padStart(8)} ${"stop".padStart(5)} ${"second first".padStart(12)} ${"stop first".padStart(10)} ${"neither".padStart(7)} ${"it lost".padStart(9)} ${"it won".padStart(9)} ${"on average".padStart(10)} ${"either way".padStart(10)}`);
    for (const t of s.season.table) {
      const none = t.rule.keep === 0 && t.rule.stop === 0;
      out.push(
        `  ${(t.bought === "offer" ? `taken on ${VENUE_NAME[t.venue]}` : `resting bid filled, ${VENUE_NAME[t.venue]}`).padEnd(34)} ${(none ? "all" : pct(t.rule.keep)).padStart(8)} ${(t.rule.stop ? pct(t.rule.stop) : "none").padStart(5)} ${(none ? "" : pct(t.cell.fired)).padStart(12)} ${(t.rule.stop ? pct(t.cell.stopped) : "").padStart(10)} ${pct(t.cell.neither).padStart(7)} ${per(t.cell.whenLost)} ${per(t.cell.whenWon)} ${per(t.cell.mean).padStart(10)} ${per(t.cell.swing).padStart(10)}`,
      );
    }
    out.push("  No row's average differs from another's by more than chance: the orders change how far a result falls from the average, and the fees are what they cost.");
    out.push("  A resting bid is counted as filled at the bid of the scheduled start. How often one fills is not known from these bars.");
    out.push("");
  }
  out.push("THE CLUBS, the surest second order first");
  out.push("The order is by how often the season shows the second order reached before the stop from a price like this one. Clubs a few points apart are not told apart by it: see each give or take.");
  out.push("");
  s.rows.forEach((r, i) => out.push(...rowLines(r, i + 1, s.rule), ""));
  return out.join("\n");
}
