/**
 * THE PRICE SHEET: for the games still to start, what each club costs on the venues an order
 * can be placed on against what it is worth, written down before the games so that it can be
 * graded after them (playGrade.ts).
 *
 * What a position is worth on average is decided by the price paid for it. An order placed
 * afterwards at a fair price, a sale or a stop, changes how far a result falls from that
 * average and not the average (playPolicy.ts). So the sheet starts from the price:
 *
 *   the fair price   the MIDDLE of the sharp sources read (Pinnacle, Circa Sports, BookMaker,
 *                    Betfair's exchange, Novig), each one's price of the club with its margin
 *                    taken out (playRef.ts noVig) by the power way. With it goes a RANGE: the
 *                    least and the most any of them gives, by the power way or by shares, and
 *                    how far apart they stand. A gap is counted against the LOWEST: a club is
 *                    under fair only when it is under every source both ways. Where no sharp
 *                    source was read a retail book stands in, and the sheet says so. A source
 *                    that is also a venue an order is placed on is left out: a price is not
 *                    set against itself.
 *   the offer        the cheapest contract to take now, the taker's fee in.
 *   the bid          a buy left resting at a venue's own bid, the maker's fee in: cheaper, and
 *                    it may not fill. One that fills because the game's news moved the price
 *                    was not a bargain: a bid is taken down when a later reading puts the fair
 *                    price under it.
 *   the rule         buy at the offer where that is `minGap` under fair; else rest a bid where
 *                    that would be; else pass. Most clubs are a pass: that is the sheet working.
 *   the stake        the share of the bankroll that grows it fastest at that gap (Kelly's:
 *                    the gap over what the contract can still win), cut to `kelly` of itself
 *                    because the fair price is an estimate, and never over `cap`.
 *
 * AT A SET STAKE A GAME (`fixed`). A second part, for an account that is to be in every game:
 * one club of each game at a set stake, by the cheapest way in, with the orders of a hedge
 * policy (playPolicy.ts) and what a fair price makes of them. It is NOT the rule speaking, so
 * beside each club stand the rule's own word (most often "pass") and Kelly's stake, which is
 * nothing where the price is not under fair. The club taken is the one whose price stands
 * better against the middle fair price; the games are ranked by the price against the LOWEST
 * fair price, the best first. Two accounts are worked side by side: by hand (the ladder, no
 * stop, the app's fees) and with an engine that watches the bid (the same ladder with a stop,
 * the API's fees). The engine's figures are estimates: its stop is counted as sold at its own
 * price. With no view of a game's winner the sheet gives the underdog alone at the stake that
 * carries the same exposure as half the stake on each club, in place of buying both: the pair
 * inside "both" pays $1 whoever wins and earns nothing but its fees.
 *
 * It also says what both clubs of a game cost together: a pair pays $1 whoever wins, so a pair
 * bought for less is a lock. At the offer that is not there. By two bids left resting it often
 * is, if both fill: that is a market maker's trade, and one bid filling alone is a club bought
 * at its bid.
 *
 * Units as lockMath.ts: hundredths of a contract, hundredths of a cent, micro-dollars.
 * Read-only: nothing here places an order. A sportsbook's line is in this sheet alone: it is
 * in no signal, gap or fair price of the live engine.
 */

import type { KalshiLeague } from "./kalshiTape";
import { MICRO_PER_DOLLAR, PAYOUT, buyFee, priceOf } from "./lockMath";
import type { BookLine } from "./playLines";
import {
  POLICY_HOLD,
  POLICY_LADDER,
  POLICY_LADDER_STOP,
  outcomesOf,
  outcomesSum,
  planOf,
  policySeason,
  polyUsApiTaker,
  sheetFeesOf,
  tickOf,
  type AccountFees,
  type HedgePolicy,
  type Plan,
  type PlanOutcome,
  type PolicySeason,
  type SeasonPosition,
  type SheetFees,
} from "./playPolicy";
import { noVig } from "./playRef";
import { SIDES, VENUE_NAME, type Game, type Side, type Venue } from "./types";

export const PLAY_PRICE_VERSION = 2;

/** the sharp sources a fair price is the middle of */
export const PRICE_SHARP: readonly string[] = ["pinnacle", "circa_sports", "bookmaker", "betfair_exchange", "novig"];
/** the retail books that stand in where no sharp source was read: the first of them a game holds a line of */
export const PRICE_RETAIL: readonly string[] = ["draftkings", "fanduel"];
/** the sharp sources by the names OpticOdds gives them: five is the most one read of it takes */
export const PRICE_FEED_BOOKS: readonly string[] = ["Pinnacle", "Circa Sports", "BookMaker", "Betfair Exchange", "Novig"];
/** sources that stand further apart than this are said to disagree, hundredths of a cent */
export const PRICE_UNSURE = 240;
/** a venue as a sportsbook feed names it: such a source is not counted in the fair price of a club that is bought on it */
export const VENUE_BOOK: Record<Venue, string> = { kalshi: "kalshi", polymarket_us: "polymarket_usa", novig: "novig", prophetx: "prophetx", cryptocom: "crypto_com" };
const BOOK_NAME: Record<string, string> = { pinnacle: "Pinnacle", circa_sports: "Circa Sports", bookmaker: "BookMaker", betfair_exchange: "Betfair Exchange", novig: "Novig", draftkings: "DraftKings", fanduel: "FanDuel" };
const bookName = (id: string): string => BOOK_NAME[id] ?? id;

export interface PriceRule {
  /** a club is bought only where it costs this much under the lowest fair price, hundredths of a cent */
  minGap: number;
  /** the part of Kelly's share that is staked */
  kelly: number;
  /** micro-dollars: what the shares are shares of, and the most staked on a club */
  bankroll: number;
  cap: number;
}
export const PRICE_RULE: PriceRule = { minGap: 100, kelly: 0.25, bankroll: 7_000 * MICRO_PER_DOLLAR, cap: 200 * MICRO_PER_DOLLAR };

// ---------------------------------------------------------------------------
// the fair price
// ---------------------------------------------------------------------------

export interface FairSource {
  book: string;
  /** what the book charges for $1 on the club, and for $1 on each of the two clubs together */
  priced: number;
  both: number;
  /** the club's chance with the margin out, by the power way and by shares */
  power: number;
  shares: number;
}

export interface FairPrice {
  /** the sources it is the middle of */
  sources: FairSource[];
  /** the middle of them by the power way: the middle one of an odd number, half way between the middle two of an even */
  mid: number;
  /** the least and the most any of them gives, by either way */
  low: number;
  high: number;
  /** how far apart they stand by the power way; 0 with one */
  spread: number;
  /** no sharp source was read: the one source is a retail book */
  retail: boolean;
  /** the retail books read beside the sources, by the power way: not counted */
  others: Array<{ book: string; power: number }>;
}

export interface FairOptions {
  sharp?: readonly string[];
  retail?: readonly string[];
  /** books left out: the venues an order is placed on, as a feed names them */
  without?: readonly string[];
}

/** A club's fair price from the lines of its game. Null when no book of either list holds a line of both clubs. */
export function fairOf(lines: readonly BookLine[], side: Side, opts: FairOptions = {}): FairPrice | null {
  const source = (book: string): FairSource | null => {
    const l = (opts.without ?? []).includes(book) ? undefined : lines.find((x) => x.book === book);
    const power = l ? noVig(l.away, l.home, "power") : null;
    const shares = l ? noVig(l.away, l.home, "proportional") : null;
    if (!l || power === null || shares === null) return null;
    const mine = (away: number): number => Math.round(side === "away" ? away : PAYOUT - away);
    return { book, priced: l[side], both: l.away + l.home, power: mine(power), shares: mine(shares) };
  };
  const held = (books: readonly string[]): FairSource[] => books.map(source).filter((s): s is FairSource => s !== null);
  const sharp = held(opts.sharp ?? PRICE_SHARP);
  const retail = held(opts.retail ?? PRICE_RETAIL);
  const sources = sharp.length ? sharp : retail.slice(0, 1);
  if (!sources.length) return null;
  const powers = sources.map((s) => s.power).sort((a, b) => a - b);
  const n = powers.length;
  return {
    sources,
    mid: n % 2 ? powers[(n - 1) / 2] : Math.round((powers[n / 2 - 1] + powers[n / 2]) / 2),
    low: Math.min(...sources.map((s) => Math.min(s.power, s.shares))),
    high: Math.max(...sources.map((s) => Math.max(s.power, s.shares))),
    spread: powers[n - 1] - powers[0],
    retail: !sharp.length,
    others: (sharp.length ? retail : retail.slice(1)).map((s) => ({ book: s.book, power: s.power })),
  };
}

// ---------------------------------------------------------------------------
// the rule's sheet
// ---------------------------------------------------------------------------

/** One way in: the offer taken now, or a buy left resting at a venue's own bid. */
export interface PriceEntry {
  venue: Venue;
  price: number;
  /** with the fee: the taker's at the offer, the maker's for a bid */
  cost: number;
  /** hundredths of a contract the offer showed; 0 for a bid */
  shown: number;
  fees: SheetFees;
  /** the step of a price on that venue's market, hundredths of a cent */
  tick: number;
  /** the lowest fair price less the cost, the middle less the cost, and the highest less the cost; null with no fair price */
  gap: number | null;
  gapMid: number | null;
  gapHigh: number | null;
}

export interface PriceStake {
  /** whole contracts, hundredths, and what they cost */
  qty: number;
  spent: number;
  /** the share of the bankroll the gap asks for, after the cut */
  share: number;
  /** the cap held it under that */
  capped: boolean;
}

export type PriceAction = "buy" | "rest" | "pass" | "no line";

export interface PriceRow {
  game: string;
  league: string;
  startsAt: string;
  side: Side;
  code: string;
  name: string;
  against: string;
  /** Kalshi's ticker for the club's market, for the grade; "" when Kalshi does not list it */
  ticker: string;
  fair: FairPrice | null;
  take: PriceEntry | null;
  /** null when no bid costs less than the offer */
  rest: PriceEntry | null;
  action: PriceAction;
  stake: PriceStake | null;
}

/** Both clubs of a game, one contract of each: what the pair costs at the offer, and by two bids left resting. */
export interface PricePair {
  game: string;
  startsAt: string;
  codes: Record<Side, string>;
  take: number | null;
  rest: number | null;
  bids: Array<{ code: string; venue: Venue; price: number }>;
}

// ---------------------------------------------------------------------------
// at a set stake a game
// ---------------------------------------------------------------------------

/** the minutes before a game's start at which a buy that has not filled is cancelled */
export const FIXED_CANCEL_MIN = 30;

export interface FixedOptions {
  /** micro-dollars a game */
  stake: number;
  /** the policy worked by hand, and the one an engine that watches the bid can work */
  hand?: HedgePolicy;
  engine?: HedgePolicy;
  /** what the engine's account is charged where that is not what the hand's is: by default Polymarket US's API fee */
  engineFees?: AccountFees;
}

/** A policy on one position: its orders, and what a fair price makes of them. */
export interface PlanSide {
  plan: Plan;
  outcomes: PlanOutcome[];
  /** micro-dollars: made on average, how far one result falls from that, and the worst */
  mean: number;
  swing: number;
  worst: number;
}

export interface GamePlan {
  game: string;
  league: string;
  startsAt: string;
  side: Side;
  code: string;
  name: string;
  against: string;
  ticker: string;
  /** the cheapest way in: a bid left resting where one costs less than the offer, else the offer */
  entry: PriceEntry;
  resting: boolean;
  /** the offer taken now; null when nothing is offered */
  take: PriceEntry | null;
  fair: FairPrice | null;
  /** micro-dollars the contracts are worth over what they cost, at the middle fair price, the lowest and the highest; null with none */
  check: { mid: number; low: number; high: number } | null;
  /** the rule's own word for the club, and the stake the rule gives it: null is nothing */
  rule: PriceAction;
  kelly: PriceStake | null;
  /** the chance the outcomes are worked at, hundredths of a cent: the middle fair price, or the price paid where there is none */
  chance: number;
  hand: PlanSide;
  engine: PlanSide;
  /** with no view of the winner: the underdog alone, at the stake that is half the stake on each club less the pair inside it; null when the two cost the same or that buys nothing */
  dog: { side: Side; code: string; name: string; entry: PriceEntry; resting: boolean; stake: number; hand: PlanSide } | null;
}

export interface FixedSeasonRow {
  policy: string;
  account: "hand" | "engine";
  cell: PolicySeason;
}

export interface FixedSheet {
  stake: number;
  cancelMin: number;
  hand: HedgePolicy;
  engine: HedgePolicy;
  engineFees: AccountFees;
  /** a game each, the best price against the lowest fair price first; those with no fair price last */
  plans: GamePlan[];
  /** if every buy fills: micro-dollars made on average over the games, how far a set of them falls from that, and the worst */
  sum: Record<"hand" | "engine", { mean: number; swing: number; worst: number }>;
  /** each policy on every club of the season, bought at the bid of its scheduled start on the venue most plans are bought on; empty with no season */
  season: FixedSeasonRow[];
  seasonGames: number;
}

export interface PriceSheet {
  v: number;
  at: string;
  league: string;
  rule: PriceRule;
  tradable: Venue[];
  /** what the account is charged where that is not the venue's published fee; null when every fee is the published one */
  account: AccountFees | null;
  /** the books whose lines were read, and where from */
  books: Array<{ book: string; from: BookLine["from"]; games: number }>;
  /** every club, the widest gap first; those with no fair price last */
  rows: PriceRow[];
  pairs: PricePair[];
  summary: {
    clubs: number;
    priced: number;
    /** at the offer: clubs under the lowest fair price at all, and the mean of the offer's gap */
    underAtOffer: number;
    meanOfferGap: number | null;
    buys: number;
    rests: number;
    /** micro-dollars the rule's orders come to if every one fills */
    staked: number;
    /** over the clubs with two sources or more: how far apart the sources stand on average, and how many stand further apart than PRICE_UNSURE */
    meanSpread: number | null;
    unsure: number;
  };
  fixed: FixedSheet | null;
}

export interface PriceOptions {
  nowMs: number;
  league: KalshiLeague;
  tradable: readonly Venue[];
  rule?: PriceRule;
  /** the sources of a fair price, in place of PRICE_SHARP and PRICE_RETAIL */
  sharp?: readonly string[];
  retail?: readonly string[];
  /** the step of a price, hundredths of a cent, in place of each venue's own */
  tick?: number;
  /** what this account is charged, where it is not the published fee */
  fees?: AccountFees;
  /** the part at a set stake a game; left out, the sheet is the rule's alone */
  fixed?: FixedOptions;
  /** the season's clubs of the league (playPolicy.ts seasonPositions), for the policies' record */
  positions?: readonly SeasonPosition[];
}

const round = (x: number, places: number): number => {
  const k = 10 ** places;
  return Math.round(x * k) / k;
};

/** What the rule stakes at an entry's gap: Kelly's share, (fair - cost) over (payout - cost), cut and capped, in whole contracts. Null when that buys none. */
export function stakeOf(entry: PriceEntry, rule: PriceRule): PriceStake | null {
  if (entry.gap === null || entry.gap <= 0 || entry.cost >= PAYOUT) return null;
  const share = (entry.gap / (PAYOUT - entry.cost)) * rule.kelly;
  const wanted = rule.bankroll * share;
  const qty = Math.floor(Math.min(rule.cap, wanted) / entry.cost / 100) * 100;
  return qty > 0 ? { qty, spent: qty * entry.cost, share: round(share, 4), capped: wanted > rule.cap } : null;
}

/** The rows of one game: a row a club that some tradable venue offers. */
export function priceRowsOf(game: Game, lines: readonly BookLine[], opts: PriceOptions): PriceRow[] {
  const rule = opts.rule ?? PRICE_RULE;
  const listings = game.listings.filter((l) => opts.tradable.includes(l.venue));
  const tickers = game.listings.find((l) => l.venue === "kalshi")?.id.split("|") ?? [];
  const without = opts.tradable.map((v) => VENUE_BOOK[v]);
  const rows: PriceRow[] = [];
  for (const side of SIDES) {
    const fair = fairOf(lines, side, { sharp: opts.sharp, retail: opts.retail, without });
    const entry = (venue: Venue, price: number, cost: number, shown: number, fees: SheetFees, tick: number): PriceEntry => ({
      venue,
      price,
      cost,
      shown,
      fees,
      tick,
      gap: fair ? fair.low - cost : null,
      gapMid: fair ? fair.mid - cost : null,
      gapHigh: fair ? fair.high - cost : null,
    });
    let take: PriceEntry | null = null;
    let rest: PriceEntry | null = null;
    for (const l of listings) {
      const q = l[side];
      const fees = sheetFeesOf(l.venue, l.feeTheta, l.feeThetaLive, opts.fees);
      const tick = tickOf(l, opts.tick);
      const ask = priceOf(q.askCents);
      const bid = priceOf(q.bidCents);
      if (ask > 0 && ask < PAYOUT) {
        const cost = ask + buyFee(fees.taker, ask);
        if (!take || cost < take.cost) take = entry(l.venue, ask, cost, Math.round(q.askQty * 100), fees, tick);
      }
      if (bid > 0 && bid < PAYOUT) {
        const cost = bid + buyFee(fees.maker, bid);
        if (!rest || cost < rest.cost) rest = entry(l.venue, bid, cost, 0, fees, tick);
      }
    }
    if (rest && take && rest.cost >= take.cost) rest = null;
    if (!take && !rest) continue;
    const clears = (e: PriceEntry | null): e is PriceEntry => e !== null && e.gap !== null && e.gap >= rule.minGap;
    let action: PriceAction = !fair ? "no line" : clears(take) ? "buy" : clears(rest) ? "rest" : "pass";
    const chosen = action === "buy" ? take : action === "rest" ? rest : null;
    const stake = chosen ? stakeOf(chosen, rule) : null;
    if (chosen && !stake) action = "pass";
    rows.push({
      game: game.key,
      league: game.league,
      startsAt: game.startsAt,
      side,
      code: side === "away" ? game.awayCode : game.homeCode,
      name: side === "away" ? game.awayName : game.homeName,
      against: side === "away" ? game.homeName : game.awayName,
      ticker: tickers[side === "away" ? 0 : 1] ?? "",
      fair,
      take,
      rest,
      action,
      stake,
    });
  }
  return rows;
}

/** A row's cheapest way in. */
const wayIn = (r: PriceRow): PriceEntry => (r.rest ?? r.take) as PriceEntry;

function planSide(entry: PriceEntry, fees: SheetFees, policy: HedgePolicy, stake: number, chance: number): PlanSide | null {
  const plan = planOf(entry.price, entry.cost, fees, policy, stake, entry.tick);
  if (!plan) return null;
  const outcomes = outcomesOf(plan, chance);
  return { plan, outcomes, ...outcomesSum(outcomes) };
}

/** What the engine's account is charged, where the sheet is not told. */
const engineFeesOf = (opts: PriceOptions & { fixed: FixedOptions }): AccountFees => opts.fixed.engineFees ?? { polymarket_us: { taker: polyUsApiTaker(opts.nowMs) } };

/**
 * One game at a set stake: the club whose way in stands better against the middle fair price
 * (with no fair price, the dearer one, which is the favourite), its plan by hand and with an
 * engine, and the underdog alone for an account with no view. Null when the stake buys nothing.
 */
export function gamePlanOf(game: Game, rows: readonly PriceRow[], opts: PriceOptions & { fixed: FixedOptions }): GamePlan | null {
  const mine = rows.filter((r) => r.game === game.key);
  if (!mine.length) return null;
  // a club with a fair price before one with none; among those with none, the dearer
  const better = (r: PriceRow): number => (r.fair ? (r.fair.mid - wayIn(r).cost) / wayIn(r).cost : wayIn(r).cost / PAYOUT - 9);
  const pick = [...mine].sort((a, b) => better(b) - better(a) || (a.side < b.side ? -1 : 1))[0];
  const entry = wayIn(pick);
  const listing = game.listings.find((l) => l.venue === entry.venue);
  if (!listing) return null;
  const handPolicy = opts.fixed.hand ?? POLICY_LADDER;
  const chance = pick.fair?.mid ?? entry.price;
  const hand = planSide(entry, entry.fees, handPolicy, opts.fixed.stake, chance);
  const engine = planSide(entry, sheetFeesOf(listing.venue, listing.feeTheta, listing.feeThetaLive, { ...opts.fees, ...engineFeesOf(opts) }), opts.fixed.engine ?? POLICY_LADDER_STOP, opts.fixed.stake, chance);
  if (!hand || !engine) return null;

  let dog: GamePlan["dog"] = null;
  const other = mine.find((r) => r.side !== pick.side);
  if (other && wayIn(other).cost !== entry.cost) {
    const [low, high] = wayIn(other).cost < entry.cost ? [other, pick] : [pick, other];
    const stake = Math.round((opts.fixed.stake / 2) * (1 - wayIn(low).cost / wayIn(high).cost));
    const side = planSide(wayIn(low), wayIn(low).fees, handPolicy, stake, low.fair?.mid ?? wayIn(low).price);
    if (side) dog = { side: low.side, code: low.code, name: low.name, entry: wayIn(low), resting: low.rest !== null, stake, hand: side };
  }
  return {
    game: pick.game,
    league: pick.league,
    startsAt: pick.startsAt,
    side: pick.side,
    code: pick.code,
    name: pick.name,
    against: pick.against,
    ticker: pick.ticker,
    entry,
    resting: pick.rest !== null,
    take: pick.take,
    fair: pick.fair,
    check: pick.fair ? { mid: hand.plan.qty * (pick.fair.mid - entry.cost), low: hand.plan.qty * (pick.fair.low - entry.cost), high: hand.plan.qty * (pick.fair.high - entry.cost) } : null,
    rule: pick.action,
    kelly: pick.stake,
    chance,
    hand,
    engine,
    dog,
  };
}

function fixedOf(games: readonly Game[], rows: readonly PriceRow[], opts: PriceOptions & { fixed: FixedOptions }): FixedSheet {
  const hand = opts.fixed.hand ?? POLICY_LADDER;
  const engine = opts.fixed.engine ?? POLICY_LADDER_STOP;
  const engineFees = engineFeesOf(opts);
  const plans = games.flatMap((g) => gamePlanOf(g, rows, opts) ?? []);
  const later = (a: GamePlan, b: GamePlan): number => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.game < b.game ? -1 : 1);
  plans.sort((a, b) => (b.check?.low ?? -Infinity) - (a.check?.low ?? -Infinity) || (b.check?.mid ?? -Infinity) - (a.check?.mid ?? -Infinity) || later(a, b));
  const sum = (which: "hand" | "engine"): { mean: number; swing: number; worst: number } => ({
    mean: plans.reduce((a, p) => a + p[which].mean, 0),
    swing: Math.round(Math.sqrt(plans.reduce((a, p) => a + p[which].swing ** 2, 0))),
    worst: plans.reduce((a, p) => a + p[which].worst, 0),
  });
  // the season, at the fees of the venue most plans are bought on, each club bought by a bid that filled
  const season: FixedSeasonRow[] = [];
  const bought = new Map<Venue, number>();
  for (const p of plans) bought.set(p.entry.venue, (bought.get(p.entry.venue) ?? 0) + 1);
  const most = [...bought].sort((a, b) => b[1] - a[1])[0]?.[0];
  const listing = most ? games.flatMap((g) => g.listings).find((l) => l.venue === most) : undefined;
  if (opts.positions && listing) {
    const filled = (f: SheetFees): SheetFees => ({ ...f, taker: f.maker });
    const tick = tickOf(listing, opts.tick);
    const mine = filled(sheetFeesOf(listing.venue, listing.feeTheta, listing.feeThetaLive, opts.fees));
    const theirs = filled(sheetFeesOf(listing.venue, listing.feeTheta, listing.feeThetaLive, { ...opts.fees, ...engineFees }));
    const add = (policy: HedgePolicy, account: "hand" | "engine", fees: SheetFees): void => {
      const cell = season.some((s) => s.policy === policy.name) ? null : policySeason(opts.positions as readonly SeasonPosition[], null, 0, "bid", fees, policy, tick);
      if (cell) season.push({ policy: policy.name, account, cell });
    };
    add(POLICY_HOLD, "hand", mine);
    add(hand, "hand", mine);
    add(engine, "engine", theirs);
  }
  return {
    stake: opts.fixed.stake,
    cancelMin: FIXED_CANCEL_MIN,
    hand,
    engine,
    engineFees,
    plans,
    sum: { hand: sum("hand"), engine: sum("engine") },
    season,
    seasonGames: opts.positions ? new Set(opts.positions.map((p) => p.key)).size : 0,
  };
}

/** The widest gap a club can be bought at: the bid's where there is one, else the offer's; null with no fair price. */
const bestGap = (r: PriceRow): number | null => wayIn(r).gap;

/** The price sheet of the games of one league still to start. `lines` is each game's books' lines by the game's key. */
export function priceSheetOf(games: readonly Game[], lines: ReadonlyMap<string, readonly BookLine[]>, opts: PriceOptions): PriceSheet {
  const rule = opts.rule ?? PRICE_RULE;
  const league = opts.league.toLowerCase();
  const ahead = games.filter((g) => g.league === league && Date.parse(g.startsAt) > opts.nowMs);
  const rows = ahead.flatMap((g) => priceRowsOf(g, lines.get(g.key) ?? [], { ...opts, rule }));
  const later = (a: PriceRow, b: PriceRow): number => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.game < b.game ? -1 : a.game > b.game ? 1 : a.side < b.side ? -1 : 1);
  rows.sort((a, b) => (bestGap(b) ?? -Infinity) - (bestGap(a) ?? -Infinity) || later(a, b));
  const pairs: PricePair[] = [];
  for (const g of ahead) {
    const of = (side: Side): PriceRow | undefined => rows.find((r) => r.game === g.key && r.side === side);
    const away = of("away");
    const home = of("home");
    if (!away || !home) continue;
    const both = (a: PriceEntry | null, b: PriceEntry | null): number | null => (a && b ? a.cost + b.cost : null);
    pairs.push({
      game: g.key,
      startsAt: g.startsAt,
      codes: { away: g.awayCode, home: g.homeCode },
      take: both(away.take, home.take),
      rest: both(away.rest, home.rest),
      bids: [away, home].flatMap((r) => (r.rest ? [{ code: r.code, venue: r.rest.venue, price: r.rest.price }] : [])),
    });
  }
  pairs.sort((a, b) => (a.rest ?? Infinity) - (b.rest ?? Infinity) || (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.game < b.game ? -1 : 1));
  const books = new Map<string, { book: string; from: BookLine["from"]; games: number }>();
  for (const g of ahead) for (const l of lines.get(g.key) ?? []) books.set(l.book, { book: l.book, from: l.from, games: (books.get(l.book)?.games ?? 0) + 1 });
  const order = [...(opts.sharp ?? PRICE_SHARP), ...(opts.retail ?? PRICE_RETAIL)];
  const offerGaps = rows.flatMap((r) => (r.take && r.take.gap !== null ? [r.take.gap] : []));
  const spreads = rows.flatMap((r) => (r.fair && r.fair.sources.length > 1 ? [r.fair.spread] : []));
  return {
    v: PLAY_PRICE_VERSION,
    at: new Date(opts.nowMs).toISOString(),
    league,
    rule,
    tradable: [...opts.tradable],
    account: opts.fees && Object.keys(opts.fees).length ? opts.fees : null,
    books: [...books.values()].sort((a, b) => (order.indexOf(a.book) + 1 || 99) - (order.indexOf(b.book) + 1 || 99)),
    rows,
    pairs,
    summary: {
      clubs: rows.length,
      priced: rows.filter((r) => r.fair).length,
      underAtOffer: offerGaps.filter((g) => g > 0).length,
      meanOfferGap: offerGaps.length ? Math.round(offerGaps.reduce((a, b) => a + b, 0) / offerGaps.length) : null,
      buys: rows.filter((r) => r.action === "buy").length,
      rests: rows.filter((r) => r.action === "rest").length,
      staked: rows.reduce((a, r) => a + (r.stake?.spent ?? 0), 0),
      meanSpread: spreads.length ? Math.round(spreads.reduce((a, b) => a + b, 0) / spreads.length) : null,
      unsure: spreads.filter((s) => s > PRICE_UNSURE).length,
    },
    fixed: opts.fixed ? fixedOf(ahead, rows, { ...opts, rule, fixed: opts.fixed }) : null,
  };
}

// ---------------------------------------------------------------------------
// in words
// ---------------------------------------------------------------------------

export const cents = (units: number): string => `${round(units / 100, 2)}c`;
export const dollars = (micro: number, places = 2): string =>
  `${micro < 0 ? "-" : ""}$${(Math.round((Math.abs(micro) * 10 ** places) / MICRO_PER_DOLLAR) / 10 ** places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places })}`;
export const whole = (qty: number): string => round(qty / 100, 2).toLocaleString("en-US");
const pct = (x: number, places = 0): string => `${round(x * 100, places)}%`;
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const against = (gap: number, which: string): string => (gap >= 0 ? `${cents(gap)} under the ${which}` : `${cents(-gap)} over the ${which}`);
export const easternTime = (iso: string): string =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " New York";

/** Chances as whole numbers in a hundred that add to a hundred: each rounded down, and the ones left over given to the largest remainders. */
export function inHundred(chances: readonly number[]): number[] {
  const all = chances.reduce((a, b) => a + b, 0);
  if (!(all > 0)) return chances.map(() => 0);
  const exact = chances.map((c) => (c / all) * 100);
  const out = exact.map(Math.floor);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let left = 100 - out.reduce((a, b) => a + b, 0), i = 0; left > 0; left -= 1, i += 1) out[order[i][1]] += 1;
  return out;
}

export const PRICE_LABEL =
  "Paper only: prices as read, after published fees, the best price of each book and the size shown there. No order is placed. No winner is picked: the sheet says where a club costs less than it is worth, and passes where none does.";

function entryWords(e: PriceEntry, bid: boolean): string {
  const gaps = e.gap === null || e.gapMid === null ? "" : `: ${against(e.gap, "lowest fair price")}, ${against(e.gapMid, "middle")}`;
  return `${cents(e.price)} on ${VENUE_NAME[e.venue]}, ${cents(e.cost)} with the fee${bid ? " if it fills" : ""}${gaps}.`;
}

const span = (low: number, high: number): string => (low === high ? cents(low) : `${cents(low)} to ${cents(high)}`);

function fairWords(f: FairPrice): string {
  const beside = f.others.length ? ` Beside ${f.sources.length === 1 ? "it" : "them"}, not counted: ${f.others.map((o) => `${bookName(o.book)} ${cents(o.power)}`).join(", ")}.` : "";
  if (f.sources.length === 1) {
    const s = f.sources[0];
    return `${span(f.low, f.high)}. ${bookName(s.book)} charges ${cents(s.priced)} for it and ${cents(s.both)} for the two clubs together.${beside}`;
  }
  return (
    `${cents(f.mid)}, the middle of ${f.sources.length} sources (${f.sources.map((s) => `${bookName(s.book)} ${cents(s.power)}`).join(", ")}); ${span(f.low, f.high)} by either way of taking the margin out.` +
    (f.spread > PRICE_UNSURE ? ` They stand ${cents(f.spread)} apart: this fair price is unsure.` : "") +
    beside
  );
}

function rowLines(r: PriceRow, rank: number, rule: PriceRule): string[] {
  const lines = [`${String(rank).padStart(2)}. ${r.name} (${r.code}) against ${r.against}, ${easternTime(r.startsAt)}`];
  lines.push(r.fair ? `    Fair    ${fairWords(r.fair)}` : "    Fair    no book's line of this game was read.");
  if (r.take) lines.push(`    Offer   ${entryWords(r.take, false)}`);
  if (r.rest) lines.push(`    Bid     ${entryWords(r.rest, true)}`);
  const chosen = r.action === "buy" ? r.take : r.action === "rest" ? r.rest : null;
  if (chosen && r.stake) {
    const size = `${dollars(r.stake.spent)}${r.action === "rest" ? " if it fills" : ""} (${r.stake.capped ? `the gap asks for ${pct(r.stake.share, 1)} of the bankroll: held to ${dollars(rule.cap)} a club` : `${pct(r.stake.share, 1)} of the bankroll`}). That is the most it can lose.`;
    lines.push(
      r.action === "buy"
        ? `    Do      BUY ${whole(r.stake.qty)} at the offer of ${cents(chosen.price)} on ${VENUE_NAME[chosen.venue]}: ${size}` + (chosen.shown > 0 && chosen.shown < r.stake.qty ? ` The best offer showed only ${whole(chosen.shown)}: the rest costs more.` : "")
        : `    Do      REST A BID for ${whole(r.stake.qty)} at ${cents(chosen.price)} on ${VENUE_NAME[chosen.venue]}: ${size} Take it down if a later reading puts the fair price under it.`,
    );
  } else {
    lines.push(r.action === "no line" ? "    Do      NO LINE. There is nothing to set the price against." : `    Do      PASS. Nothing here is ${cents(rule.minGap)} under the lowest fair price.`);
  }
  return lines;
}

const RULE_WORD: Record<PriceAction, string> = { buy: "BUY AT THE OFFER", rest: "REST A BID", pass: "PASS, no edge", "no line": "NO LINE, nothing to set the price against" };

/** The endings of a plan in words: the win, then each loss, with how many times in a hundred. */
function outcomeWords(side: PlanSide): string {
  const n = inHundred(side.outcomes.map((o) => o.chance));
  const of = (what: PlanOutcome["what"]): Array<[PlanOutcome, number]> => side.outcomes.flatMap((o, i) => (o.what === what ? [[o, n[i]] as [PlanOutcome, number]] : []));
  const list = (xs: Array<[PlanOutcome, number]>): string => xs.map(([o, k]) => `${dollars(o.made, 0)} (${k})`).join(", ");
  const parts: string[] = [];
  for (const [o, k] of of("won")) parts.push(`Wins ${dollars(o.made, 0)} (${k} in 100).`);
  if (of("stopped").length) parts.push(`Stopped: ${list(of("stopped"))}.`);
  if (of("lost").length) parts.push(`Loses: ${list(of("lost"))}.`);
  for (const [, k] of of("back")) parts.push(`Stake back and no more (${k}).`);
  return parts.join(" ");
}

const saleList = (plan: Plan): string => plan.sales.map((s) => `${whole(s.qty)} at ${cents(s.price)}`).join(", ");

function salesWords(plan: Plan): string {
  if (!plan.sales.length) return "none: no price under 97c brings a share of the stake back.";
  const riding = whole(plan.qty - plan.sales.reduce((a, s) => a + s.qty, 0));
  return `${saleList(plan)}.` + (plan.whole ? ` All filled, the stake is back and ${riding} ride for nothing.` : ` A further sale would rest over 97c and is left off: ${riding} ride.`);
}

function planLines(p: GamePlan, rank: number, f: FixedSheet): string[] {
  const lines = [`${String(rank).padStart(2)}. ${p.name} (${p.code}) against ${p.against}, ${easternTime(p.startsAt)}`];
  const h = p.hand.plan;
  const taken = p.take && p.resting ? ` Taken now it costs ${cents(p.take.cost)} on ${VENUE_NAME[p.take.venue]} with the fee.` : "";
  lines.push(`    Buy      ${whole(h.qty)} at ${cents(p.entry.price)} on ${VENUE_NAME[p.entry.venue]}${p.resting ? " by a bid left resting" : " at the offer"}: ${dollars(h.spent)}${p.entry.cost !== p.entry.price ? " with the fee" : ""}.${taken}`);
  if (p.fair && p.check) {
    const range =
      p.fair.sources.length > 1
        ? `${cents(p.fair.mid)}, ${span(p.fair.low, p.fair.high)} over ${p.fair.sources.length} sources`
        : `${span(p.fair.low, p.fair.high)} by ${bookName(p.fair.sources[0].book)}${p.fair.retail ? ", a retail book" : ""}`;
    const worth = (x: number): string => (x >= 0 ? `${dollars(x, 0)} under` : `${dollars(-x, 0)} over`);
    lines.push(`    Price    fair ${range}. The stake is ${worth(p.check.mid)} fair at the middle, ${worth(p.check.low)} at the lowest, ${worth(p.check.high)} at the highest.` + (p.fair.spread > PRICE_UNSURE ? " The sources disagree: unsure." : ""));
  } else {
    lines.push("    Price    no book's line was read: the price is not checked, and the chances below are those of the price paid.");
  }
  lines.push(`    Rule     ${RULE_WORD[p.rule]}. Kelly's stake: ${p.kelly ? dollars(p.kelly.spent, 0) : "nothing"}.`);
  lines.push(`    Sales    ${salesWords(h)}`);
  lines.push(`    By hand  ${outcomeWords(p.hand)}`);
  const stop = p.engine.plan.stop;
  lines.push(`    Engine   ${stop === null ? (f.engine.stop === null ? "no stop." : "no stop can be set clear of a price this low.") : `stop at ${cents(stop)}.`} ${outcomeWords(p.engine)} An estimate.`);
  if (p.dog) {
    const d = p.dog.hand.plan;
    lines.push(
      `    No view  in place of ${dollars(f.stake / 2, 0)} on each club, which is this and a pair that pays only its fees: ${whole(d.qty)} of ${p.dog.code} at ${cents(p.dog.entry.price)} on ${VENUE_NAME[p.dog.entry.venue]}, ${dollars(d.spent)}. ` +
        (d.sales.length ? `Sales ${saleList(d)}. ` : "") +
        outcomeWords(p.dog.hand),
    );
  }
  return lines;
}

function fixedLines(f: FixedSheet, league: string): string[] {
  const out: string[] = [];
  const stake = dollars(f.stake, 0);
  out.push(`AT ${stake} A GAME: one club of each game by the cheapest way in, with the sales that go with it`);
  out.push("This part is not the rule speaking: it always gives a way in. Beside each club is the rule's own word and Kelly's stake, which is nothing where the price is not under fair.");
  out.push("The club of a game is the one whose price stands better against the middle fair price. The order is by the price against the LOWEST fair price any source gives, the best first.");
  out.push("");
  out.push("  BY HAND, on the app:");
  out.push("    1. Rest a limit buy at the price given. A bid left resting on Polymarket US pays no fee.");
  out.push("    2. When it fills, rest the sales, good till cancelled. Each stands alone: none needs another to fill.");
  out.push(`    3. Not filled ${f.cancelMin} minutes before the start: cancel it and skip the game.`);
  out.push("    4. Once the game is on, do nothing. Never sell at the market.");
  out.push("    On Kalshi, look at the sales after any halt: it cancels resting orders when a paused market reopens.");
  if (f.engine.stop !== null) {
    out.push(`  WITH AN ENGINE that watches the bid: the same buy and sales, and a stop that sells what is left when the bid is ${pct(f.engine.stop)} of the price paid or less. The stop comes down once every sale has filled.`);
    out.push("    Its figures are ESTIMATES: the stop is counted as sold at its own price at the API's taker fee, and a price that jumps sells lower. Neither app takes a stop order.");
  }
  out.push("  The chances are those of a fair price that moves without jumps, at the middle fair price: a sale fills that often at the most, and the whole stake is lost that often at the least.");
  out.push(
    `  If every buy fills, over the ${count(f.plans.length, "game")}: by hand ${dollars(f.sum.hand.mean, 0)} on average, a week ${dollars(f.sum.hand.swing, 0)} from that either way, ${dollars(f.sum.hand.worst, 0)} at the worst; ` +
      `with the engine ${dollars(f.sum.engine.mean, 0)}, ${dollars(f.sum.engine.swing, 0)} either way, ${dollars(f.sum.engine.worst, 0)} at the worst.`,
  );
  out.push("");
  if (f.season.length) {
    const per = (x: number): string => dollars(x * f.stake, 0);
    out.push(`  WHAT THE RECORD SHOWS of each shape: every club of ${f.seasonGames} ${league.toUpperCase()} games by the minute on Kalshi, bought at the bid of its scheduled start, per ${stake}`);
    out.push(`    ${"shape".padEnd(24)} ${"lost it all".padStart(11)} ${"lost part".padStart(9)} ${"no loss".padStart(7)} ${"sales filled".padStart(14)} ${"on average".padStart(18)} ${"one result".padStart(10)} ${"worst".padStart(7)}`);
    for (const s of f.season) {
      const c = s.cell;
      out.push(
        `    ${s.policy.padEnd(24)} ${pct(c.lostAll).padStart(11)} ${pct(c.lostPart).padStart(9)} ${pct(c.ahead).padStart(7)} ${c.sales.map((x) => pct(x)).join(" ").padStart(14)} ${`${per(c.mean)} (+/- ${per(c.meanSe)})`.padStart(18)} ${`+/- ${per(c.swing)}`.padStart(10)} ${per(c.worst).padStart(7)}`,
      );
    }
    out.push("    No shape's average is told from another's: the give or take of each is larger than the differences. The shapes change how results are spread, not what they come to.");
    out.push("    A bid is counted as filled at the bid of the scheduled start. How often one fills is not known from these bars.");
    out.push("");
  }
  f.plans.forEach((p, i) => out.push(...planLines(p, i + 1, f), ""));
  return out;
}

/** The sheet as plain text, for a person to read and act on. */
export function priceSheetText(s: PriceSheet): string {
  const out: string[] = [];
  const games = new Set(s.rows.map((r) => r.game)).size;
  const sum = s.summary;
  out.push(`THE PRICE SHEET: ${s.league.toUpperCase()}, ${count(games, "game")} still to start, read ${s.at}`);
  out.push(PRICE_LABEL);
  out.push("");
  out.push(
    "The fair price of a club is the middle of the sharp sources read, each one's price of it with its margin taken out. The margin is taken out two ways, by shares and by the power way, which takes more of it from the longshot; the range is the least and the most any source gives by either. A club counts as under fair only against the lowest.",
  );
  const sharp = s.books.some((b) => PRICE_SHARP.includes(b.book));
  out.push(
    s.books.length
      ? `Books read: ${s.books.map((b) => `${bookName(b.book)} (${count(b.games, "game")}, from ${b.from === "espn" ? "ESPN's scoreboard" : "OpticOdds"})`).join(", ")}.` +
          (sharp ? "" : " None of the sharp sources (Pinnacle, Circa Sports, BookMaker, Betfair Exchange, Novig) was read: a retail book's line is softer, and its fair price is a looser one.")
      : "Books read: none. No club has a fair price, so nothing here can be acted on.",
  );
  if (sum.meanSpread !== null) {
    out.push(`Between the sources: ${cents(sum.meanSpread)} apart on average${sum.unsure ? `, and more than ${cents(PRICE_UNSURE)} apart on ${count(sum.unsure, "club")}, marked unsure` : ""}. A gap smaller than that is not a gap.`);
  }
  out.push(
    `The rule: buy at the offer where it costs ${cents(s.rule.minGap)} or more under the lowest fair price with the fee; else leave a bid resting where that would; else pass. ` +
      `The stake is ${pct(s.rule.kelly)} of the share of a ${dollars(s.rule.bankroll)} bankroll that grows it fastest at that gap, and never over ${dollars(s.rule.cap)} a club. The loss is limited by the size of the stake, not by a stop.`,
  );
  const own = Object.entries(s.account ?? {}).flatMap(([v, f]) => (f ? [`${VENUE_NAME[v as Venue]} ${[f.taker === undefined ? "" : `${pct(f.taker, 3)} of p(1 - p) to take`, f.maker === undefined ? "" : `${pct(f.maker, 3)} to rest`].filter(Boolean).join(", ")}`] : []));
  out.push(`Fees: ${own.length ? `this account's own on ${own.join("; ")}; the published ones elsewhere` : "as each venue publishes them"}. A price is written on the step of its venue: a whole cent on Kalshi, a quarter of a cent on a Polymarket US game winner.`);
  out.push("An order left resting on Kalshi is cancelled when a market it paused reopens: look at it after any halt and put it back. Neither app takes a stop order.");
  out.push("");
  out.push("IN SHORT");
  out.push(
    `  ${count(sum.clubs, "club")}, ${sum.priced} with a fair price. At the offer ${sum.underAtOffer} cost${sum.underAtOffer === 1 ? "s" : ""} less than the lowest fair price` +
      (sum.meanOfferGap === null ? "." : `; on average a club costs ${against(sum.meanOfferGap, "lowest fair price")}.`),
  );
  const unpriced = sum.clubs - sum.priced;
  out.push(`  The rule: to buy at the offer ${sum.buys}, to leave a bid resting ${sum.rests}, to pass ${sum.priced - sum.buys - sum.rests}.${unpriced ? ` With no line: ${unpriced}.` : ""} If every one of its orders fills: ${dollars(sum.staked)} in all, and that is the most that can be lost.`);
  out.push("");
  if (s.fixed) out.push(...fixedLines(s.fixed, s.league));
  out.push("THE RULE'S OWN SHEET: every club, the widest gap first");
  out.push("");
  s.rows.forEach((r, i) => out.push(...rowLines(r, i + 1, s.rule), ""));
  if (s.pairs.length) {
    out.push("BOTH CLUBS OF A GAME: one contract of each pays $1 whoever wins, so a pair bought for less is a lock");
    const taken = s.pairs.filter((p) => p.take !== null).sort((a, b) => (a.take as number) - (b.take as number));
    if (taken.length) {
      const least = taken[0];
      out.push(
        (least.take as number) < PAYOUT
          ? `  At the offer: ${least.codes.away} at ${least.codes.home} costs ${cents(least.take as number)} the pair with the fees, ${cents(PAYOUT - (least.take as number))} locked.`
          : `  At the offer no pair costs under $1: the cheapest is ${least.codes.away} at ${least.codes.home}, ${cents(least.take as number)} with the fees.`,
      );
    }
    const rested = s.pairs.filter((p) => p.rest !== null);
    if (rested.length) {
      out.push("  By a bid left resting on each club, with the fees, if both fill:");
      for (const p of rested) {
        const left = PAYOUT - (p.rest as number);
        out.push(`    ${`${p.codes.away} at ${p.codes.home}`.padEnd(12)} ${cents(p.rest as number).padStart(7)} the pair: ${left > 0 ? `${cents(left)} locked` : `${cents(-left)} short of a lock`}. Bids: ${p.bids.map((b) => `${b.code} ${cents(b.price)} on ${VENUE_NAME[b.venue]}`).join(", ")}.`);
      }
      out.push("  Two bids that both fill are a market maker's trade: it earns the gap between them whoever wins. One that fills alone is a club bought at its bid, and the club's own row says whether that is under fair.");
    }
    out.push("");
  }
  out.push("TO BE GRADED after the games (scripts/sportsPlayGrade.ts), on four things: whether each buy filled; what was paid against the fair price at the last reading before the start; which sales filled; and dollars, against the chances written here.");
  return out.join("\n");
}
