/**
 * THE HEDGE OF A POSITION, AS A SHARP WOULD WORK IT: someone holds contracts of one club on
 * Kalshi or Polymarket US and asks what it would take, now, to stop being able to lose, and
 * what that costs. This is a trader's sum on his own position. It is not the Lock in product
 * (lockMath.ts, memberSale.ts): no tier, no counterparty of ours, nothing sold to a member.
 *
 * WHAT CAN AND CANNOT BE HAD. Nothing brings the loss to nothing at the moment of the bet: until
 * the price has moved the holder's way, only the size of the bet limits the loss. Once it has,
 * selling part of the position for what the WHOLE of it cost leaves the rest riding at no cost:
 * the stake is back whatever happens, and the contracts still held pay if the club wins. That
 * is the hedge worked here, and three things decide whether it is a good one.
 *
 *   THE LEAST SOLD. Every contract sold is upside given away, so no more is sold than brings
 *   the stake back: stake / what a contract fetches after the fee, up to a whole contract.
 *
 *   THE CHEAPEST ROUTE. A contract of the position can be turned into money two ways, and they
 *   are the same thing at different prices:
 *     sell       it, at the bid on the venue it is held on, less that venue's fee to sell;
 *     buy_other  the other club, on either venue an order can be placed on. The two together
 *                pay $1 whoever wins, so a contract is worth $1 less the other club's offer and
 *                the fee to buy it. Across two venues the dollar comes when both have settled,
 *                and both must settle the game the same way.
 *   Taking a price that is there costs the taker's fee; an order left resting costs the maker's
 *   (Kalshi 1.75% of p(1 - p) where it charges makers at all, Polymarket US nothing) and is
 *   filled only if the price comes to it. The routes are ranked by what a contract fetches.
 *
 *   AT OR ABOVE FAIR. A sale at the fair price changes nothing on average: it gives up as much
 *   upside as it removes loss, less the fee. A sale under it pays to be safe; a sale over it is
 *   paid to be. So each route says what it gives up against the fair price, and where taking
 *   now is under fair, the same sale is offered as an order resting at the least price that is
 *   not. The fair price is the middle of every venue being read, or the holder's own (`fair=`).
 *
 * THE LADDER. Orders to rest above the price, each named by the share of the win it leaves
 * riding once the stake is back: at cost c (a part of $1) and share s, the level is
 * c / (1 - s(1 - c)). Half the win kept is the two for one, 2c / (1 + c). Beside each rung is
 * how often the season's bars (playHistory.ts) show a level that far off being reached from a
 * price like this one, before the start or in play, and how often a fair price that moved
 * without jumps would get there (the price now over the level): a rung reached less often than
 * that is a rung the price jumps over.
 *
 * WHAT IS NOT IN IT. Only the best price of each book and the size shown there: a sale larger
 * than that walks down a book this does not hold, and says so. No queue: a resting order is
 * assumed filled when the price trades through it, not when it touches. Kalshi cancels resting
 * orders when a market it paused reopens, so a rung has to be put back. And a book read a
 * moment ago is not the book now: every route carries the age of the reading it stands on.
 *
 * READ-ONLY. This is arithmetic on prices already read. It places no order, cancels none, and
 * holds no position: the position is whatever the request says it is, and is forgotten after.
 *
 * Units inside, all whole numbers: hundredths of a contract, hundredths of a cent, micro-dollars
 * (lockMath.ts). A fee that does not land on a hundredth of a cent goes against the holder.
 */

import type { FeeTerms } from "./analytics";
import { MICRO_PER_DOLLAR, PAYOUT, buyFee, sellFee } from "./lockMath";
import { SIDES, VENUE_NAME, type Side, type Venue } from "./types";

/** What an order left resting is charged: Kalshi's maker schedule where it charges makers, counted as charged; Polymarket US charges the taker alone. */
export const HEDGE_MAKER: Partial<Record<Venue, FeeTerms>> = { kalshi: { theta: 0.0175 }, polymarket_us: { theta: 0 } };
/** the shares of the win the ladder's rungs leave riding */
export const HEDGE_KEEPS: readonly number[] = [0.25, 0.5, 0.75];
/** prices are in whole cents and orders in whole contracts unless a request says otherwise */
export const HEDGE_TICK = 100;
export const HEDGE_LOT = 100;
/** a reading older than this is said to be old in the plan's words */
export const HEDGE_OLD_MS = 5_000;

export interface HedgePosition {
  venue: Venue;
  side: Side;
  /** hundredths of a contract */
  qty: number;
  /** everything a contract cost to hold, its fee included, hundredths of a cent */
  cost: number;
}

export interface HedgeQuote {
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
}

/** One venue an order can be placed on, as it was last read. */
export interface HedgeBook {
  venue: Venue;
  /** what a taker pays there now, and what an order left resting pays */
  taker: FeeTerms;
  maker: FeeTerms;
  quote: Record<Side, HedgeQuote | null>;
  /** how long ago it was read; null when not known */
  ageMs: number | null;
}

/** What the season's bars say of a level like this from a price like this (playHistory.ts reachOf). */
export interface HedgeReach {
  games: number;
  /** the share of games the level was traded through, and the share it was touched and no more */
  through: number;
  touched: number;
  /** of those it was reached in, the share whose club went on to lose */
  thenLost: number | null;
  /** the middle minutes it took */
  minutes: number | null;
  /** the mean price and level of the games behind the answer, cents: how near they are to the question */
  price: number;
  level: number;
  /** the league whose games they are; not given when they are every league's */
  of?: string;
  /** the share of those games the club went on to win, reached or not; not given when the history does not say */
  won?: number;
}

/** How often the season shows a level reached from a price, for the rungs of a game (playHedgeHistory.ts); `note` says what it stands on. */
export interface HedgeHistory {
  reach(q: { league: string; begun: boolean; priceCents: number; levelCents: number }): HedgeReach | null;
  note: string;
}

export interface HedgeAsk {
  position: HedgePosition;
  books: HedgeBook[];
  /** the fair price of the position's club, hundredths of a cent; null when there is none to go by */
  fair: number | null;
  /** how often a level is reached from a price, cents; not given, or null for a question: no history to go by */
  reach?: (priceCents: number, levelCents: number) => HedgeReach | null;
  keeps?: readonly number[];
  tick?: number;
  lot?: number;
  /** the game can end level (football): a contract of each club is then not sure to pay $1 between them */
  canTie?: boolean;
}

/** One way of turning a contract of the position into money now. */
export interface HedgeRoute {
  how: "sell" | "buy_other";
  venue: Venue;
  /** sell: the bid. buy_other: the other club's offer. */
  price: number;
  /** what a contract of the position fetches by it, after the fee */
  net: number;
  /** hundredths of a contract there at that price */
  size: number;
  ageMs: number | null;
}

/** A sale worked over the routes, best first. */
export interface HedgeSale {
  legs: Array<{ how: HedgeRoute["how"]; venue: Venue; price: number; net: number; qty: number }>;
  /** hundredths of a contract sold in all, and the micro-dollars they fetch */
  sold: number;
  cash: number;
  /** the cash covers the whole stake */
  covers: boolean;
  /** micro-dollars the holder is up or down if the club loses, and if it wins */
  ifLoses: number;
  ifWins: number;
  /** the share of the whole win still to be had if the club wins */
  kept: number;
  /** what the sale gives up against the fair price, micro-dollars: below zero is a sale over fair. Null with no fair price. */
  underFair: number | null;
  /** the books held less at their best prices than the sale needs */
  short: boolean;
}

export interface HedgeRung {
  keep: number;
  /** the price the order rests at on the position's venue; null when that share cannot be kept at any price that can be rested */
  price: number | null;
  /** what a contract fetches there after the maker's fee */
  net: number | null;
  /** hundredths of a contract to rest, and what is left to the holder if the club then wins, micro-dollars */
  sell: number | null;
  ifWins: number | null;
  /** the bid is at or over it now: it is a sale that can be taken, not waited for */
  thereNow: boolean;
  /** it is over the bid and no higher than the offer now: an order there is the best offer, filled when a buyer takes it */
  atOffer: boolean;
  /** what it fetches is at or over the fair price; null with none */
  atOrOverFair: boolean | null;
  /** the fair price now over the level: how often a fair price that moved without jumps would get there; null when no price is known, or the order would be the offer now */
  fairChance: number | null;
  reach: HedgeReach | null;
  /**
   * From the season, when it says: the share of games like it in which the stake was lost with
   * this order resting (the level was not reached), and with the position held to the end.
   */
  stakeLost: { resting: number; held: number } | null;
}

export interface HedgePlan {
  position: HedgePosition;
  /** micro-dollars: what the position cost, and what it pays if the club wins */
  stake: number;
  fullWin: number;
  fair: number | null;
  /** the position's own venue: its bid and offer of the club now; null when it is not being read */
  now: { bid: number; ask: number } | null;
  routes: HedgeRoute[];
  /** the least sold now, by the routes best first, that brings the stake back; null when no route is open */
  stakeBack: HedgeSale | null;
  /** the whole position sold now; null when no route is open */
  out: HedgeSale | null;
  /** held to the end at the fair price: the micro-dollars it is worth on average over what it cost, and the chance the stake is lost; null with no fair price */
  hold: { worth: number; loses: number } | null;
  /** the stake-back sale as an order resting at the least price that is not under fair, when taking now is under it */
  rest: HedgeRung | null;
  ladder: HedgeRung[];
  /** what a sharp would do with it, in words */
  words: string[];
}

const up = (x: number, step: number): number => Math.ceil(x / step - 1e-9) * step;
const other = (s: Side): Side => (s === "away" ? "home" : "away");

/** The ways a contract of the position can be turned into money now, the one that fetches most first. */
export function hedgeRoutes(pos: HedgePosition, books: HedgeBook[]): HedgeRoute[] {
  const out: HedgeRoute[] = [];
  for (const b of books) {
    const own = b.quote[pos.side];
    if (b.venue === pos.venue && own && own.bid > 0 && own.bidQty > 0) out.push({ how: "sell", venue: b.venue, price: own.bid, net: own.bid - sellFee(b.taker, own.bid), size: own.bidQty, ageMs: b.ageMs });
    const opp = b.quote[other(pos.side)];
    if (opp && opp.ask > 0 && opp.ask < PAYOUT && opp.askQty > 0) out.push({ how: "buy_other", venue: b.venue, price: opp.ask, net: PAYOUT - opp.ask - buyFee(b.taker, opp.ask), size: opp.askQty, ageMs: b.ageMs });
  }
  // a route that fetches nothing after its fee is no route. Of two that fetch the same, the sale on the venue held: one venue to settle
  return out.filter((r) => r.net > 0).sort((a, b) => b.net - a.net || Number(b.how === "sell") - Number(a.how === "sell"));
}

/**
 * Sell over the routes, best first, until the cash is `target` micro-dollars or the position is
 * gone. Each leg is a whole number of lots, the last one the least that reaches the target.
 */
export function hedgeSale(pos: HedgePosition, routes: HedgeRoute[], target: number, fair: number | null, lot = HEDGE_LOT): HedgeSale {
  const stake = pos.qty * pos.cost;
  const legs: HedgeSale["legs"] = [];
  let sold = 0;
  let cash = 0;
  for (const r of routes) {
    if (cash >= target || sold >= pos.qty) break;
    const want = Math.min(pos.qty - sold, up((target - cash) / r.net, lot));
    const qty = Math.min(want, r.size);
    if (qty <= 0) continue;
    legs.push({ how: r.how, venue: r.venue, price: r.price, net: r.net, qty });
    sold += qty;
    cash += qty * r.net;
  }
  const ifLoses = cash - stake;
  const ifWins = (pos.qty - sold) * PAYOUT + cash - stake;
  const whole = pos.qty * PAYOUT - stake;
  return {
    legs,
    sold,
    cash,
    covers: cash >= stake,
    ifLoses,
    ifWins,
    kept: whole > 0 && ifWins > 0 ? Math.round((ifWins / whole) * 1000) / 1000 : 0,
    underFair: fair === null ? null : legs.reduce((sum, l) => sum + l.qty * (fair - l.net), 0),
    short: cash < target && sold < pos.qty,
  };
}

/** The least price on the tick at which an order resting on a venue fetches `net` or more after the maker's fee; null when none under $1 does. */
export function restingPrice(maker: FeeTerms, net: number, tick = HEDGE_TICK): number | null {
  for (let p = Math.max(tick, up(net, tick)); p <= PAYOUT - tick; p += tick) if (p - sellFee(maker, p) >= net) return p;
  return null;
}

/** What a contract must fetch for the stake to come back with the share `keep` of the win still riding. */
export const keepNet = (cost: number, keep: number): number => (cost * PAYOUT) / (PAYOUT - keep * (PAYOUT - cost));

const cents = (units: number): string => `${Math.round(units) / 100}¢`;
const dollars = (micro: number): string => `${micro < 0 ? "−" : ""}$${(Math.round((Math.abs(micro) * 100) / MICRO_PER_DOLLAR) / 100).toFixed(2)}`;
const contracts = (qty: number): string => {
  const n = qty / 100;
  return `${n} contract${n === 1 ? "" : "s"}`;
};
const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** Work the hedge of one position (HedgePlan). */
export function hedgeOf(ask: HedgeAsk): HedgePlan {
  const pos = ask.position;
  const tick = ask.tick ?? HEDGE_TICK;
  const lot = ask.lot ?? HEDGE_LOT;
  const fair = ask.fair;
  const stake = pos.qty * pos.cost;
  const fullWin = pos.qty * PAYOUT;
  const routes = hedgeRoutes(pos, ask.books);
  const ownBook = ask.books.find((b) => b.venue === pos.venue) ?? null;
  const own = ownBook?.quote[pos.side] ?? null;
  const now = own && (own.bid > 0 || own.ask > 0) ? { bid: own.bid, ask: own.ask } : null;
  const maker = ownBook?.maker ?? HEDGE_MAKER[pos.venue] ?? { theta: 0 };
  // where the price is now, for "how often is a level reached from here": the offer, as the season's bars are entered
  const priceNow = own && own.ask > 0 ? own.ask : own && own.bid > 0 ? own.bid : fair;

  const stakeBack = routes.length ? hedgeSale(pos, routes, stake, fair, lot) : null;
  const out = routes.length ? hedgeSale(pos, routes, Infinity, fair, lot) : null;
  const hold = fair === null ? null : { worth: pos.qty * (fair - pos.cost), loses: Math.round((1 - fair / PAYOUT) * 1000) / 1000 };

  // what the price is now, for "how far off is a level": the fair price, or the middle of the venue's own book
  const worthNow = fair ?? (own && own.bid > 0 && own.ask > 0 ? (own.bid + own.ask) / 2 : null);
  /** `over`: the order must rest, so it is put over the bid however little it needs to fetch. */
  const rung = (keep: number, net: number, over = false): HedgeRung => {
    let price = restingPrice(maker, net, tick);
    if (price !== null && over && own && own.bid > 0 && price <= own.bid) price = own.bid + tick < PAYOUT ? up(own.bid + tick, tick) : null;
    const got = price === null ? null : price - sellFee(maker, price);
    const sell = got === null ? null : Math.min(pos.qty, up(stake / got, lot));
    const covered = sell !== null && got !== null && sell * got >= stake;
    const thereNow = covered && !!own && own.bid > 0 && own.bid >= (price as number);
    const atOffer = covered && !thereNow && !!own && own.ask > 0 && (price as number) <= own.ask;
    const reach = covered && !thereNow && !atOffer && priceNow !== null && (price as number) > priceNow && ask.reach ? ask.reach(Math.round(priceNow / 100), Math.round((price as number) / 100)) : null;
    return {
      keep,
      price: covered ? price : null,
      net: covered ? got : null,
      sell: covered ? sell : null,
      ifWins: covered ? (pos.qty - (sell as number)) * PAYOUT + (sell as number) * (got as number) - stake : null,
      thereNow,
      atOffer,
      atOrOverFair: !covered || fair === null ? null : (got as number) >= fair,
      fairChance: covered && !thereNow && !atOffer && worthNow !== null && worthNow > 0 ? Math.min(1, Math.round((worthNow / (price as number)) * 1000) / 1000) : null,
      reach,
      stakeLost: reach && reach.won !== undefined ? { resting: Math.round((1 - reach.through) * 1000) / 1000, held: Math.round((1 - reach.won) * 1000) / 1000 } : null,
    };
  };
  const ladder = (ask.keeps ?? HEDGE_KEEPS).filter((k) => k > 0 && k < 1).map((k) => rung(k, keepNet(pos.cost, k)));
  // taking now is under fair: the same sale as an order resting at the least price that is not
  const best = routes[0] ?? null;
  let rest: HedgeRung | null = null;
  if (fair !== null && (!best || best.net < fair)) {
    const need = Math.max(fair, pos.cost + 1);
    const r = rung(0, need, true);
    if (r.price !== null && r.sell !== null && r.net !== null) {
      const whole = fullWin - stake;
      rest = { ...r, keep: whole > 0 && (r.ifWins as number) > 0 ? Math.round(((r.ifWins as number) / whole) * 1000) / 1000 : 0 };
    }
  }

  // ---- what a sharp would do with it ----
  const words: string[] = [];
  const venue = VENUE_NAME[pos.venue] ?? pos.venue;
  /** how a rung that is not there to be taken stands: what the season says of it, or what a fair price would do */
  const waits = (r: HedgeRung): string =>
    r.atOffer
      ? "it would be the best offer now, filled when a buyer takes it"
      : r.reach
        ? `reached in ${pct(r.reach.through)} of ${r.reach.games} ${r.reach.of ? `${r.reach.of} ` : ""}games like it${r.stakeLost ? `, so the stake was lost in ${pct(r.stakeLost.resting)} with it resting against ${pct(r.stakeLost.held)} held to the end` : r.reach.thenLost === null ? "" : `, and ${pct(r.reach.thenLost)} of those then lost`}`
        : r.fairChance !== null
          ? `a fair price without jumps gets there ${pct(r.fairChance)} of the time`
          : "";
  const leg = (l: HedgeSale["legs"][number]): string => (l.how === "sell" ? `sell ${contracts(l.qty)} at the ${cents(l.price)} bid on ${VENUE_NAME[l.venue] ?? l.venue} (${cents(l.net)} after its fee)` : `buy ${contracts(l.qty)} of the other club at ${cents(l.price)} on ${VENUE_NAME[l.venue] ?? l.venue} (worth ${cents(l.net)} a contract of yours after its fee)`);
  if (!ownBook) words.push(`${venue} is not being read now: its own bid is not known, and an order cannot be rested against a price not seen.`);
  if (!routes.length) words.push(`No venue an order can be placed on is showing a price to sell into: nothing can be taken now.`);
  else if (best && best.net <= pos.cost) {
    // under water: no sale brings the loss to nothing
    words.push(`The best price now fetches ${cents(best.net)} a contract and each cost ${cents(pos.cost)}: no sale brings the loss to nothing. Only the size of the position limits it.`);
    if (out) words.push(`Selling all of it now leaves ${dollars(out.ifLoses)} whoever wins${out.short ? ", if the books held the size, which at their best prices they do not" : ""}.${hold ? ` Held, it is worth ${dollars(hold.worth)} on average at the fair price of ${cents(fair as number)}, and the stake is lost ${pct(hold.loses)} of the time.` : ""}`);
    if (rest && rest.price !== null) words.push(`An order resting at ${cents(rest.price)} on ${venue} for ${contracts(rest.sell as number)} would bring the whole stake back, if the price comes back to it${waits(rest) ? `: ${waits(rest)}` : ""}.`);
    if (hold && out && out.underFair !== null) words.push(out.underFair > 0 ? `Getting out now gives up ${dollars(out.underFair)} against the fair price. A sharp gets out under fair only when his own number for the club has fallen: that is cutting a position, not hedging it.` : `The price to get out is at or over the fair price: getting out costs nothing on average.`);
  } else if (stakeBack) {
    const s = stakeBack;
    if (s.covers) {
      words.push(`To get the whole stake of ${dollars(stake)} back now: ${s.legs.map(leg).join(", then ")}. That is the least that does it. ${contracts(pos.qty - s.sold)} ride at no cost: ${dollars(s.ifLoses)} if the club loses, ${dollars(s.ifWins)} if it wins, ${pct(s.kept)} of the whole win.`);
      const bought = s.legs.filter((l) => l.how === "buy_other");
      if (bought.length) {
        const sale = routes.find((r) => r.how === "sell");
        words.push(`Buying the other club puts up ${dollars(bought.reduce((sum, l) => sum + l.qty * (PAYOUT - l.net), 0))} more now and pays when the game is settled${bought.some((l) => l.venue !== pos.venue) ? ", on two venues that must settle it the same way" : ""}; a sale returns the money now${sale ? ` and fetches ${cents(sale.net)} a contract` : ""}.${ask.canTie ? " Should the game end level, a contract of each club is not sure to pay $1 between them: read the venue's rule for a tie first." : ""}`);
      }
      if (s.underFair !== null && fair !== null) {
        if (s.underFair <= 0) words.push(`That sale is at or over the fair price of ${cents(fair)}: it is paid for, not paid. A sharp takes it.`);
        else {
          words.push(`That sale is under the fair price of ${cents(fair)} and gives up ${dollars(s.underFair)} against it: the cost of being safe now.`);
          if (rest && rest.price !== null) words.push(`A sharp rests it instead: ${contracts(rest.sell as number)} offered at ${cents(rest.price)} on ${venue} fetch ${cents(rest.net as number)} after the maker's fee, at or over fair, and leave ${pct(rest.keep)} of the win. ${rest.atOffer ? "It would be the best offer now, filled when a buyer takes it." : "It is filled only if the price comes to it."}`);
        }
      }
    } else if (s.short) words.push(`The price is over what was paid, but the books hold too little at their best prices to bring the whole stake back: ${s.legs.map(leg).join(", then ")} brings back ${dollars(s.cash)} of ${dollars(stake)}. The rest would walk down a book this does not hold.`);
    else words.push(`Selling every contract at the best price now brings back ${dollars(s.cash)} of the ${dollars(stake)} stake.`);
  }
  // a rung under the fair price is not one a sharp rests: it is on the page, and not in these words
  const open = ladder.filter((r) => r.price !== null && !r.thereNow && r.atOrOverFair !== false);
  if (open.length) {
    const says = open.map((r) => `${cents(r.price as number)} keeps ${pct(r.keep)} of the win (${contracts(r.sell as number)}${waits(r) ? `; ${waits(r)}` : ""})`);
    words.push(`Orders to rest on ${venue}, each bringing the stake back when filled: ${says.join("; ")}.${pos.venue === "kalshi" ? " Kalshi cancels resting orders when a market it paused reopens: put them back." : ""}`);
  }
  const old = routes.filter((r) => r.ageMs !== null && r.ageMs > HEDGE_OLD_MS);
  if (old.length) words.push(`${[...new Set(old.map((r) => VENUE_NAME[r.venue] ?? r.venue))].join(" and ")} was last read ${Math.round(Math.max(...old.map((r) => r.ageMs as number)) / 1000)} seconds ago: its price may have gone.`);
  if (fair === null) words.push(`There is no fair price to set these against (fewer than two venues are being read, and none was given): what a sale gives up cannot be said.`);
  return { position: pos, stake, fullWin, fair, now, routes, stakeBack, out, hold, rest, ladder, words };
}

// ---------------------------------------------------------------------------
// a request, and its answer for a reader
// ---------------------------------------------------------------------------

/** One game as the live engine holds it now, as far as a hedge needs it (playLive.ts gameNow). */
export interface HedgeGame {
  key: string;
  league: string;
  awayCode: string;
  homeCode: string;
  /** the game is under way */
  begun: boolean;
  fair: Record<Side, number | null>;
  books: HedgeBook[];
}

export interface HedgeRequest {
  key: string;
  position: HedgePosition;
  /** the holder's own fair price of the club, hundredths of a cent; null to use the venues' middle */
  fair: number | null;
  keeps: number[] | null;
}

/**
 * The position a request names. `key` the game; `venue` kalshi or polymarket_us; `side` away,
 * home or a club's code; `contracts`; `cost` what one cost in cents, its fee included; `fair`
 * the holder's own fair price in cents (optional); `keep` shares of the win in percent, commas
 * between (optional). An error in words when it does not read.
 */
export function hedgeRequestFrom(params: URLSearchParams, tradable: readonly Venue[], codes?: { away: string; home: string }): HedgeRequest | { error: string } {
  const key = (params.get("key") ?? "").trim();
  if (!key) return { error: "key must name the game, as league:AWAY:HOME:date." };
  const venue = (params.get("venue") ?? "").trim().toLowerCase() as Venue;
  if (!tradable.includes(venue)) return { error: `venue must be one an order can be placed on: ${tradable.join(" or ")}.` };
  const said = (params.get("side") ?? "").trim();
  const side = (SIDES as readonly string[]).includes(said.toLowerCase()) ? (said.toLowerCase() as Side) : codes && said.toUpperCase() === codes.away.toUpperCase() ? "away" : codes && said.toUpperCase() === codes.home.toUpperCase() ? "home" : null;
  if (!side) return { error: `side must be away, home${codes ? `, ${codes.away} or ${codes.home}` : " or a club's code"}.` };
  const n = Number(params.get("contracts"));
  if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) return { error: "contracts must be a number above 0." };
  const cost = Number(params.get("cost"));
  if (!Number.isFinite(cost) || cost <= 0 || cost >= 100) return { error: "cost must be what one contract cost in cents, its fee included: above 0 and under 100." };
  let fair: number | null = null;
  const own = params.get("fair");
  if (own !== null && own.trim() !== "") {
    const f = Number(own);
    if (!Number.isFinite(f) || f <= 0 || f >= 100) return { error: "fair must be your own fair price of the club in cents: above 0 and under 100." };
    fair = Math.round(f * 100);
  }
  let keeps: number[] | null = null;
  const keep = params.get("keep");
  if (keep !== null && keep.trim() !== "") {
    keeps = keep.split(",").map((x) => Number(x.trim()) / 100);
    if (!keeps.length || keeps.length > 8 || keeps.some((k) => !Number.isFinite(k) || k <= 0 || k >= 1)) return { error: "keep must be shares of the win to leave riding, in percent above 0 and under 100, commas between: 25,50,75." };
  }
  return { key, position: { venue, side, qty: Math.round(n * 100), cost: Math.round(cost * 100) }, fair, keeps };
}

/** A sale for a reader: cents, contracts and dollars. */
function saleView(s: HedgeSale | null): Record<string, unknown> | null {
  if (!s) return null;
  const usd = (micro: number): number => Math.round(micro / 10_000) / 100;
  return {
    legs: s.legs.map((l) => ({ how: l.how, venue: l.venue, priceCents: l.price / 100, netCents: l.net / 100, contracts: l.qty / 100 })),
    contractsSold: s.sold / 100,
    cashUsd: usd(s.cash),
    coversTheStake: s.covers,
    ifLosesUsd: usd(s.ifLoses),
    ifWinsUsd: usd(s.ifWins),
    shareOfTheWinKept: s.kept,
    givenUpAgainstFairUsd: s.underFair === null ? null : usd(s.underFair),
    booksHeldTooLittle: s.short,
  };
}

function rungView(r: HedgeRung | null): Record<string, unknown> | null {
  if (!r) return null;
  return {
    shareOfTheWinKept: r.keep,
    restAtCents: r.price === null ? null : r.price / 100,
    netCents: r.net === null ? null : r.net / 100,
    contracts: r.sell === null ? null : r.sell / 100,
    ifWinsUsd: r.ifWins === null ? null : Math.round(r.ifWins / 10_000) / 100,
    thereNow: r.thereNow,
    wouldBeTheBestOfferNow: r.atOffer,
    atOrOverFair: r.atOrOverFair,
    aFairPriceGetsThere: r.fairChance,
    history: r.reach,
    stakeLostShare: r.stakeLost,
  };
}

/** A plan for a reader. */
export function hedgeView(p: HedgePlan): Record<string, unknown> {
  const usd = (micro: number): number => Math.round(micro / 10_000) / 100;
  return {
    position: { venue: p.position.venue, side: p.position.side, contracts: p.position.qty / 100, costCents: p.position.cost / 100 },
    stakeUsd: usd(p.stake),
    paysIfItWinsUsd: usd(p.fullWin),
    fairCents: p.fair === null ? null : p.fair / 100,
    now: p.now ? { bidCents: p.now.bid / 100, askCents: p.now.ask / 100 } : null,
    whatToDo: p.words,
    routes: p.routes.map((r) => ({ how: r.how, venue: r.venue, priceCents: r.price / 100, netCents: r.net / 100, contractsThere: r.size / 100, readAgoMs: r.ageMs })),
    stakeBackNow: saleView(p.stakeBack),
    restInstead: rungView(p.rest),
    everythingNow: saleView(p.out),
    held: p.hold ? { worthOnAverageUsd: usd(p.hold.worth), stakeLostShare: p.hold.loses } : null,
    ladder: p.ladder.map(rungView),
  };
}

export const HEDGE_LABEL = "a sum on prices already read, after published fees: the best price of each book and the size shown there, no queue modelled. No order is placed and no position is kept.";
