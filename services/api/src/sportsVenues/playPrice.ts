/**
 * THE PRICE SHEET: for the games still to start, what each club costs on the venues an order
 * can be placed on against what it is worth, the widest gap first, written down before the
 * games so that it can be graded after them.
 *
 * What a position is worth on average is decided by the price paid for it. An order placed
 * afterwards at a fair price, a sale or a stop, changes how far a result falls from that
 * average and not the average (playSheet.ts shows it over a season). So this sheet starts
 * from the price:
 *
 *   the fair price   a sportsbook's price of the club with the book's margin taken out
 *                    (playRef.ts noVig), from the sharpest book a line was read of. The margin
 *                    is taken out two ways, by shares and by the power way, which takes more
 *                    of it from the longshot. They differ most where a club is a heavy
 *                    favourite or a long shot. A gap is counted against the LOWER of the two:
 *                    a club is under fair only when it is under by both.
 *   the offer        the cheapest contract to take now, the taker's fee in.
 *   the bid          a buy left resting at a venue's own bid, the maker's fee in: cheaper, and
 *                    it may not fill. One that fills because the game's news moved the price
 *                    was not a bargain: a bid is taken down when a later reading puts the fair
 *                    price under it.
 *   the rule         buy at the offer where that is `minGap` under fair; else rest a bid where
 *                    that would be; else pass. Most clubs are a pass: that is the sheet working.
 *   the stake        the share of the bankroll that grows it fastest at that gap (Kelly's:
 *                    the gap over what the contract can still win), cut to `kelly` of itself
 *                    because the fair price is an estimate, and never over `cap`. The most
 *                    that can be lost is the stake: the loss is limited by size, not by a stop.
 *   the second order optional, as on the play sheet: a sale left resting that brings the stake
 *                    back with `keep` of the win riding. Beside it the most often it can fill
 *                    if the price is fair, which is the chance of the club over the price of
 *                    the sale (a price that ends at $1 or nothing reaches s from p no more
 *                    often than p / s), and how often it did for the season's clubs like it.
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
import { REF_SHARP, noVig } from "./playRef";
import { SHEET_NEAR_CENTS, bracketOf, seasonCell, sheetFeesOf, tickOf, type AccountFees, type Bracket, type SeasonCell, type SeasonPosition, type SheetFees } from "./playSheet";
import { SIDES, VENUE_NAME, type Game, type Side, type Venue } from "./types";

export const PLAY_PRICE_VERSION = 1;

/** the books a fair price is taken from, the first of them a game holds a line of: the sharp ones, then the retail ones */
export const PRICE_BOOKS: readonly string[] = [...REF_SHARP, "draftkings", "fanduel"];
const BOOK_NAME: Record<string, string> = { pinnacle: "Pinnacle", circa_sports: "Circa Sports", bookmaker: "BookMaker", draftkings: "DraftKings", fanduel: "FanDuel" };
const bookName = (id: string): string => BOOK_NAME[id] ?? id;

export interface PriceRule {
  /** a club is bought only where it costs this much under the lower fair price, hundredths of a cent */
  minGap: number;
  /** the part of Kelly's share that is staked */
  kelly: number;
  /** micro-dollars: what the shares are shares of, and the most staked on a club */
  bankroll: number;
  cap: number;
  /** the share of the win the optional second order leaves riding */
  keep: number;
}
export const PRICE_RULE: PriceRule = { minGap: 100, kelly: 0.25, bankroll: 7_000 * MICRO_PER_DOLLAR, cap: 200 * MICRO_PER_DOLLAR, keep: 0.5 };

// ---------------------------------------------------------------------------
// the fair price
// ---------------------------------------------------------------------------

export interface FairPrice {
  /** the book it is taken from, what that book charges for $1 on the club, and for $1 on each of the two clubs together */
  book: string;
  priced: number;
  both: number;
  /** the club's chance with the margin out, by the power way and by shares */
  power: number;
  shares: number;
  /** the lesser and the greater of the two */
  low: number;
  high: number;
  /** the other books read, by the power way: how far apart the books stand */
  others: Array<{ book: string; power: number }>;
}

/** A club's fair price from the lines of its game: the first book of `books` that holds one. Null with none. */
export function fairOf(lines: readonly BookLine[], side: Side, books: readonly string[] = PRICE_BOOKS): FairPrice | null {
  const chance = (l: BookLine, how: "power" | "proportional"): number | null => {
    const away = noVig(l.away, l.home, how);
    return away === null ? null : Math.round(side === "away" ? away : PAYOUT - away);
  };
  const held = books.map((b) => lines.find((l) => l.book === b)).filter((l): l is BookLine => l !== undefined && chance(l, "power") !== null);
  if (!held.length) return null;
  const power = chance(held[0], "power") as number;
  const shares = chance(held[0], "proportional") as number;
  return {
    book: held[0].book,
    priced: held[0][side],
    both: held[0].away + held[0].home,
    power,
    shares,
    low: Math.min(power, shares),
    high: Math.max(power, shares),
    others: held.slice(1).map((l) => ({ book: l.book, power: chance(l, "power") as number })),
  };
}

// ---------------------------------------------------------------------------
// the sheet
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
  /** the lower fair price less the cost, and the higher less the cost; null with no fair price */
  gap: number | null;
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

export interface PriceSecond {
  bracket: Bracket;
  /** hundredths of a contract the sale sells, what rides, and micro-dollars made if it fills and the club wins */
  sellQty: number;
  riding: number;
  win: number;
  /** the most often the sale can fill if the price is fair: the higher fair price over the sale's price */
  ceiling: number;
  /** the same sale on the season's clubs bought near this price */
  season: SeasonCell | null;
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
  second: PriceSecond | null;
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
    /** at the offer: clubs under the lower fair price at all, and the mean of the offer's gap */
    underAtOffer: number;
    meanOfferGap: number | null;
    buys: number;
    rests: number;
    /** micro-dollars the sheet's orders come to if every one fills */
    staked: number;
  };
}

export interface PriceOptions {
  nowMs: number;
  league: KalshiLeague;
  tradable: readonly Venue[];
  rule?: PriceRule;
  books?: readonly string[];
  /** the season's clubs of the league (playSheet.ts seasonPositions), for the second order */
  positions?: readonly SeasonPosition[];
  /** the step of a price, hundredths of a cent, in place of each venue's own */
  tick?: number;
  near?: number;
  /** what this account is charged, where it is not the published fee */
  fees?: AccountFees;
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
  const rows: PriceRow[] = [];
  for (const side of SIDES) {
    const fair = fairOf(lines, side, opts.books);
    const entry = (venue: Venue, price: number, cost: number, shown: number, fees: SheetFees, tick: number): PriceEntry => ({ venue, price, cost, shown, fees, tick, gap: fair ? fair.low - cost : null, gapHigh: fair ? fair.high - cost : null });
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
    let second: PriceSecond | null = null;
    if (chosen && stake && fair) {
      // a bid that fills paid the maker's fee to get in
      const fees = action === "rest" ? { ...chosen.fees, taker: chosen.fees.maker } : chosen.fees;
      const order = { keep: rule.keep, stop: 0 };
      const bracket = bracketOf(chosen.price, fees, order, chosen.tick);
      if (bracket.sell !== null) {
        const sellQty = Math.min(stake.qty, Math.ceil(stake.spent / bracket.sellNet / 100 - 1e-9) * 100);
        const riding = stake.qty - sellQty;
        second = {
          bracket,
          sellQty,
          riding,
          win: sellQty * bracket.sellNet - stake.spent + riding * PAYOUT,
          ceiling: round(Math.min(1, fair.high / bracket.sell), 4),
          season: opts.positions ? seasonCell(opts.positions, Math.round((take ?? chosen).price / 100), fees, order, opts.near ?? SHEET_NEAR_CENTS, chosen.tick, action === "rest" ? "bid" : "offer") : null,
        };
      }
    }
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
      second,
    });
  }
  return rows;
}

/** The widest gap a club can be bought at: the bid's where there is one, else the offer's; null with no fair price. */
const bestGap = (r: PriceRow): number | null => (r.rest ?? r.take)?.gap ?? null;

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
    const bid = (r: PriceRow): PriceEntry | null => r.rest ?? null;
    const both = (a: PriceEntry | null, b: PriceEntry | null): number | null => (a && b ? a.cost + b.cost : null);
    pairs.push({
      game: g.key,
      startsAt: g.startsAt,
      codes: { away: g.awayCode, home: g.homeCode },
      take: both(away.take, home.take),
      rest: both(bid(away), bid(home)),
      bids: [away, home].flatMap((r) => (r.rest ? [{ code: r.code, venue: r.rest.venue, price: r.rest.price }] : [])),
    });
  }
  pairs.sort((a, b) => (a.rest ?? Infinity) - (b.rest ?? Infinity) || (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.game < b.game ? -1 : 1));
  const books = new Map<string, { book: string; from: BookLine["from"]; games: number }>();
  for (const g of ahead) for (const l of lines.get(g.key) ?? []) books.set(l.book, { book: l.book, from: l.from, games: (books.get(l.book)?.games ?? 0) + 1 });
  const offerGaps = rows.flatMap((r) => (r.take && r.take.gap !== null ? [r.take.gap] : []));
  return {
    v: PLAY_PRICE_VERSION,
    at: new Date(opts.nowMs).toISOString(),
    league,
    rule,
    tradable: [...opts.tradable],
    account: opts.fees && Object.keys(opts.fees).length ? opts.fees : null,
    books: [...books.values()].sort((a, b) => {
      const at = (id: string): number => ((opts.books ?? PRICE_BOOKS).indexOf(id) + 1 || 99);
      return at(a.book) - at(b.book);
    }),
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
    },
  };
}

// ---------------------------------------------------------------------------
// in words
// ---------------------------------------------------------------------------

const cents = (units: number): string => `${round(units / 100, 2)}c`;
const dollars = (micro: number): string => `${micro < 0 ? "-" : ""}$${(Math.round((Math.abs(micro) * 100) / MICRO_PER_DOLLAR) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const whole = (qty: number): string => `${round(qty / 100, 2)}`;
const pct = (x: number, places = 0): string => `${round(x * 100, places)}%`;
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const against = (gap: number, which: string): string => (gap >= 0 ? `${cents(gap)} under the ${which} fair price` : `${cents(-gap)} over the ${which} fair price`);
const easternTime = (iso: string): string =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " New York";

export const PRICE_LABEL =
  "Paper only: prices as read, after published fees, the best price of each book and the size shown there. No order is placed. No winner is picked: the sheet says where a club costs less than it is worth, and passes where none does.";

function entryWords(e: PriceEntry, bid: boolean): string {
  const gaps = e.gap === null || e.gapHigh === null ? "" : `: ${against(e.gap, "lower")}, ${against(e.gapHigh, "higher")}`;
  return `${cents(e.price)} on ${VENUE_NAME[e.venue]}, ${cents(e.cost)} with the fee${bid ? " if it fills" : ""}${gaps}.`;
}

function rowLines(r: PriceRow, rank: number, rule: PriceRule): string[] {
  const lines = [`${String(rank).padStart(2)}. ${r.name} (${r.code}) against ${r.against}, ${easternTime(r.startsAt)}`];
  const f = r.fair;
  lines.push(
    f
      ? `    Fair    ${cents(f.low)} to ${cents(f.high)}. ${bookName(f.book)} charges ${cents(f.priced)} for it and ${cents(f.both)} for the two clubs together.` +
          (f.others.length ? ` By the power way at the others: ${f.others.map((o) => `${bookName(o.book)} ${cents(o.power)}`).join(", ")}.` : "")
      : "    Fair    no book's line of this game was read.",
  );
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
    const s = r.second;
    if (s && s.bracket.sell !== null) {
      lines.push(
        `    Second  optional. Once in, rest a sale of ${whole(s.sellQty)} at ${cents(s.bracket.sell)} on ${VENUE_NAME[chosen.venue]}: filled, the ${dollars(r.stake.spent)} is back and ${whole(s.riding)} ride, ${dollars(s.win)} if ${r.code} wins and nothing lost if not. ` +
          `At a fair price it fills ${pct(s.ceiling)} of the time at the most` +
          (s.season ? `; it did for ${pct(s.season.fired)} of the season's ${s.season.clubs} clubs bought near this price.` : "; too few games like it this season to say more."),
      );
    }
  } else {
    lines.push(r.action === "no line" ? "    Do      NO LINE. There is nothing to set the price against." : `    Do      PASS. Nothing here is ${cents(rule.minGap)} under the lower fair price.`);
  }
  return lines;
}

/** The sheet as plain text, for a person to read and act on. */
export function priceSheetText(s: PriceSheet): string {
  const out: string[] = [];
  const games = new Set(s.rows.map((r) => r.game)).size;
  const sum = s.summary;
  out.push(`THE PRICE SHEET: ${s.league.toUpperCase()}, ${count(games, "game")} still to start, read ${s.at}`);
  out.push(PRICE_LABEL);
  out.push("");
  out.push("The fair price of a club is a sportsbook's price of it with the book's margin taken out. That is done two ways, by shares and by the power way, which takes more of the margin from the longshot. A club counts as under fair only against the lower of the two.");
  const sharp = s.books.some((b) => REF_SHARP.includes(b.book));
  out.push(
    s.books.length
      ? `Books read: ${s.books.map((b) => `${bookName(b.book)} (${count(b.games, "game")}, from ${b.from === "espn" ? "ESPN's scoreboard" : "OpticOdds"})`).join(", ")}.` +
          (sharp ? "" : " None of the sharp books (Pinnacle, Circa Sports, BookMaker) was read: a retail book's line is softer, and its fair price is a looser one.")
      : "Books read: none. No club has a fair price, so nothing here can be acted on.",
  );
  out.push(
    `The rule: buy at the offer where it costs ${cents(s.rule.minGap)} or more under fair with the fee; else leave a bid resting where that would; else pass. ` +
      `The stake is ${pct(s.rule.kelly)} of the share of a ${dollars(s.rule.bankroll)} bankroll that grows it fastest at that gap, and never over ${dollars(s.rule.cap)} a club. The loss is limited by the size of the stake, not by a stop.`,
  );
  const own = Object.entries(s.account ?? {}).flatMap(([v, f]) => (f ? [`${VENUE_NAME[v as Venue]} ${[f.taker === undefined ? "" : `${pct(f.taker, 3)} of p(1 - p) to take`, f.maker === undefined ? "" : `${pct(f.maker, 3)} to rest`].filter(Boolean).join(", ")}`] : []));
  out.push(`Fees: ${own.length ? `this account's own on ${own.join("; ")}; the published ones elsewhere` : "as each venue publishes them"}. A price is written on the step of its venue: a whole cent on Kalshi, a quarter of a cent on a Polymarket US game winner.`);
  out.push("An order left resting on Kalshi is cancelled when a market it paused reopens: look at it after any halt and put it back. Neither app takes a stop order.");
  out.push("");
  out.push("IN SHORT");
  out.push(
    `  ${count(sum.clubs, "club")}, ${sum.priced} with a fair price. At the offer ${sum.underAtOffer} cost${sum.underAtOffer === 1 ? "s" : ""} less than the lower fair price` +
      (sum.meanOfferGap === null ? "." : `; on average a club costs ${against(sum.meanOfferGap, "lower")}.`),
  );
  const unpriced = sum.clubs - sum.priced;
  out.push(`  To buy at the offer: ${sum.buys}. To leave a bid resting: ${sum.rests}. To pass: ${sum.priced - sum.buys - sum.rests}.${unpriced ? ` With no line: ${unpriced}.` : ""} If every order fills: ${dollars(sum.staked)} in all, and that is the most that can be lost.`);
  out.push("");
  out.push("THE CLUBS, the widest gap first");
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
  out.push("TO BE GRADED after the games, on three things: what was paid against the fair price at the last reading before the start; how many bids filled; and dollars.");
  return out.join("\n");
}
