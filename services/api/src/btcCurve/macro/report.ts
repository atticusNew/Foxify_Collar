/**
 * One reading as a report: every ladder graded, the Kalshi prices outside their fair band
 * after fees, and how long such prices have lasted. Pure arithmetic over what the collector
 * read; nothing here calls a venue.
 */

import { ASSETS, type AssetSpec } from "./contracts";
import { MAX_BAND, MIN_QTY, bandShare, fairMiddle, fairRow, impliedRate, movementYears, sessionOpen, smileFor, standoutOf, swingShare, type RowFair } from "./model";
import { atmIv } from "./options";
import { forwardAt } from "./prices";
import { gapAllowance } from "./settlementGap";
import type { AssetId, Episode, LadderRow, MacroLadder, MacroSmile, PriceRead, Reference, SettlementGap, Side, Standout, Tenor } from "./types";

const YEAR_MS = 365 * 86_400_000;
/** a contract this close to its settlement is shown and not graded: its price is the last print, not a forecast */
export const GRADE_MIN_SECONDS = 300;
/** a price read older than this is shown and not graded against: the market has moved on, or is shut */
export const GRADE_MAX_PRICE_AGE_SEC = 1800;
/**
 * In New York trading hours option quotes older than this are shown and not graded against:
 * the options are trading, so quotes this old mean the source has stopped answering. Out of
 * hours the last session's quotes are all there is, and the band widens with their age instead
 * (model.ts, SWING_PER_DAY_OLD). 45 minutes leaves room for a source that is 15 minutes
 * delayed and read every five.
 */
export const GRADE_MAX_OPTION_AGE_SEC = 2700;
/** the interest rate for a reading is read off index options with at least this long to run */
export const RATE_MIN_DAYS = 30;
/** a run of readings counts as an episode from this many */
export const EPISODE_MIN_CYCLES = 2;
/** a stand-in price may sit this share of one standard move from where Kalshi's own prices put the middle, on top of its basis allowance */
export const STAND_IN_MOVES = 0.1;
/**
 * A price read older than this is delayed, not live: its ladders are checked against where
 * Kalshi's own prices put the middle of the market. The futures prices read here print about
 * ten minutes late; the cash index in New York hours is a few seconds old and is not checked.
 */
export const LEVEL_CHECK_AGE_SEC = 120;
/**
 * With a delayed price, the contracts that read as outside their bands are tried again with the
 * market moved by these many standard moves of the delay, nearest first. The band already
 * allows for one; two more is as far as a market goes in that time about 99 readings in 100.
 */
export const LEVEL_SHIFT_MOVES: readonly number[] = [0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2];

export interface RowView extends LadderRow {
  fair: RowFair | null;
  /** on a ladder priced with the minute swing: the chance the option swing gives the same row, kept so the two can be graded side by side; absent otherwise */
  optionFair?: number;
  buy: Standout | null;
  sell: Standout | null;
  /** 0 to 100: how tight and deep Kalshi's book is and how well the fair price is pinned; null when the row is not scored */
  clean: number | null;
  /** where a resting order would still sit outside the fair band; null when the row is not graded */
  room: QuoteRoom | null;
}

/* ---- room to quote ---- */

/** a resting price must improve on Kalshi's best by this much, cents, to count as room */
export const ROOM_MIN_CENTS = 1;

export interface QuoteRoom {
  /** the highest bid that is still under the band and under Kalshi's best offer, cents; null when Kalshi's best bid is already there */
  bidUpToCents: number | null;
  /** the lowest offer that is still over the band and over Kalshi's best bid, cents; null when Kalshi's best offer is already there */
  offerFromCents: number | null;
}

/**
 * Where an order left resting on Kalshi would sit outside the fair band and still be the best
 * price on its side: a bid under the band and above Kalshi's best bid, an offer over the band
 * and under Kalshi's best offer. It is where a quote can start, for someone who makes prices
 * and offsets in futures. It is not a result: a resting order is filled when the market comes
 * to it, which is when the fair price is moving too, and no maker fee is counted.
 *
 * Given where the clean score is: for a fair price between CLEAN_MIN_FAIR_CENTS and its mirror.
 * Nearer an end the fair price hangs on the far ends of the option quotes, where a cent of room
 * is inside what the curve can be wrong by.
 */
export function quoteRoom(row: Pick<LadderRow, "bidCents" | "askCents" | "bidQty" | "askQty">, fair: Pick<RowFair, "p" | "lo" | "hi" | "beyond"> | null): QuoteRoom | null {
  if (!fair || fair.beyond) return null;
  if (fair.p * 100 < CLEAN_MIN_FAIR_CENTS || fair.p * 100 > 100 - CLEAN_MIN_FAIR_CENTS) return null;
  const bid = row.bidCents > 0 && row.bidQty >= MIN_QTY ? row.bidCents : 0;
  const ask = row.askCents < 100 && row.askQty >= MIN_QTY ? row.askCents : 100;
  const top = Math.min(fair.lo * 100, ask - ROOM_MIN_CENTS);
  const bottom = Math.max(fair.hi * 100, bid + ROOM_MIN_CENTS);
  return {
    bidUpToCents: top - bid >= ROOM_MIN_CENTS ? top : null,
    offerFromCents: ask - bottom >= ROOM_MIN_CENTS ? bottom : null,
  };
}

/* ---- the clean score ---- */

/** a Kalshi spread this wide scores nothing for tightness, cents */
export const CLEAN_SPREAD_CENTS = 10;
/** this many contracts at the thinner of the best bid and offer scores full for depth */
export const CLEAN_DEPTH = 500;
/** a fair band this wide scores nothing for how well the fair price is pinned, cents */
export const CLEAN_BAND_CENTS = 10;
/** a row whose fair price is under this, or within this of a dollar, is not scored: its spread is most of its price */
export const CLEAN_MIN_FAIR_CENTS = 5;
/**
 * A row scoring under this is still scored, and is not called the cleanest or handed to an
 * engine by default: on a ladder where every book is 50 cents wide the best of them is not
 * clean. It is where the page's own colours turn from red to amber.
 */
export const CLEAN_MIN_PICK = 40;

/**
 * How clean a row is to trade against its fair price, 0 to 100: 35% how tight Kalshi's book
 * is, 30% how much size stands at the thinner of its best bid and offer, 35% how narrow the
 * fair band is. It ranks how tradable the row is and how well its fair price is known. It says
 * nothing about whether the Kalshi price is outside the band: that is the standout list.
 * Null when the row has no bid or no offer with at least one contract behind it, no fair price, or a fair price
 * within CLEAN_MIN_FAIR_CENTS of nothing or of a dollar.
 */
export function cleanScore(row: Pick<LadderRow, "bidCents" | "askCents" | "bidQty" | "askQty">, fair: Pick<RowFair, "p" | "lo" | "hi" | "beyond"> | null): number | null {
  if (!fair || fair.beyond) return null;
  if (!(row.bidCents > 0 && row.askCents < 100 && row.askCents > row.bidCents) || !(row.bidQty >= MIN_QTY && row.askQty >= MIN_QTY)) return null;
  const fairCents = fair.p * 100;
  if (fairCents < CLEAN_MIN_FAIR_CENTS || fairCents > 100 - CLEAN_MIN_FAIR_CENTS) return null;
  const tight = Math.max(0, 1 - (row.askCents - row.bidCents) / CLEAN_SPREAD_CENTS);
  const depth = Math.min(1, Math.min(row.bidQty, row.askQty) / CLEAN_DEPTH);
  const pinned = Math.max(0, 1 - ((fair.hi - fair.lo) * 100) / CLEAN_BAND_CENTS);
  return Math.round(100 * (0.35 * tight + 0.3 * depth + 0.35 * pinned));
}

/* ---- where Kalshi's own prices put the middle ---- */

/**
 * The level Kalshi's own Yes prices put at an even chance: where the middles of its bids and
 * offers cross 50 cents, read off the two contracts either side. For a ladder of brackets, the
 * level half of the summed middles lies below. Null when the prices do not say (one-sided or
 * wide books around the middle, or the middle falls in an open-ended end row).
 *
 * It is used for one thing: a market whose settlement source this service cannot read is set
 * against a stand-in price, and a stand-in that has drifted from the source shows up as
 * Kalshi's whole ladder sitting to one side of it.
 */
export function kalshiMiddle(rows: LadderRow[]): number | null {
  const mid = (r: LadderRow): number | null => (r.bidCents > 0 && r.askCents < 100 && r.askCents - r.bidCents <= 15 && r.bidQty >= MIN_QTY && r.askQty >= MIN_QTY ? (r.bidCents + r.askCents) / 2 : null);
  // contracts that pay above (or below) a level: the chance of finishing above each level
  const above: Array<{ level: number; p: number }> = [];
  for (const r of rows) {
    const m = mid(r);
    if (m === null) continue;
    if (r.kind === "above" && r.lower !== undefined) above.push({ level: r.lower, p: m });
    if (r.kind === "below" && r.upper !== undefined) above.push({ level: r.upper, p: 100 - m });
  }
  const ranges = rows.filter((r) => r.kind === "range" && r.lower !== undefined && r.upper !== undefined);
  if (!ranges.length) {
    above.sort((x, y) => x.level - y.level);
    for (let i = 0; i + 1 < above.length; i += 1) {
      const a = above[i];
      const b = above[i + 1];
      if (a.p >= 50 && b.p < 50 && a.p > b.p) return a.level + ((a.p - 50) / (a.p - b.p)) * (b.level - a.level);
    }
    return null;
  }
  // brackets: every row is one outcome, so the middles are shares of the whole
  const share = (r: LadderRow): number => mid(r) ?? (r.askCents < 100 ? Math.min(r.askCents / 2, 1) : 0);
  const sorted = [...rows].sort((x, y) => (x.lower ?? -Infinity) - (y.lower ?? -Infinity));
  const total = sorted.reduce((n, r) => n + share(r), 0);
  if (!(total >= 80 && total <= 125)) return null;
  let below = 0;
  for (const r of sorted) {
    const part = (share(r) / total) * 100;
    if (below + part >= 50) {
      if (r.kind !== "range" || !(part > 0) || mid(r) === null) return null;
      return (r.lower as number) + ((50 - below) / part) * ((r.upper as number) - (r.lower as number));
    }
    below += part;
  }
  return null;
}

export interface LadderView {
  asset: AssetId;
  series: string;
  tenor: Tenor;
  event: string;
  title: string;
  settlesAt: string;
  secondsLeft: number;
  feeTheta: number;
  rule: string;
  exclusive: boolean;
  /** the price this ladder is graded against, as it was read; null when none was */
  read: PriceRead | null;
  /** the value expected at settlement; null when no price was read, or when it cannot be worked from the price read */
  forward: number | null;
  /** the measured distance between the price read and the value Kalshi settles on, where the forward was worked through one; null otherwise */
  gap: SettlementGap | null;
  /** the expiry of the options the swing was taken from (ISO); with the minute swing, the contract's own settlement; null when no fair price is given */
  swingFrom: string | null;
  /** what the swing was read from: option quotes, or the index's own one-minute moves (minutes.ts); null when no fair price is given */
  swingKind: "options" | "minutes" | null;
  /** when those option quotes were made (ISO); null when no fair price is given */
  optionsAsOf: string | null;
  /** those options settle on the morning's opening prices, not at the close the contracts name */
  optionsMorning: boolean;
  /** where Kalshi's own prices put the middle of the market, for a market set against a stand-in price or a delayed one; null when not worked out */
  kalshiMiddle: number | null;
  /** where the fair prices put it, for a ladder set against a delayed price; null when not worked out */
  fairMiddle: number | null;
  /** the ticker of the row with the highest clean score, when that is CLEAN_MIN_PICK or more; null when none reaches it */
  cleanest: string | null;
  /** the row an engine is handed by default: the largest row outside its band, or else the cleanest; null when there is neither */
  pick: string | null;
  /** one standard move over the age of the price read plus the basis allowance, as a share of the price */
  band: number | null;
  /** the share the swing may be off by: more when the options read are for a different life than this ladder's */
  swingBand: number | null;
  /** cents of each dollar that the wait until settlement costs, at the reading's interest rate; null when no fair price is given */
  moneyCostCents: number | null;
  /** why there is no fair price, when there is none and the reason is this ladder's own */
  noFair: string | null;
  /** why the fair prices are shown and nothing is graded against them, when that is so */
  notGraded: string | null;
  /** the same reason as one word, for a page that says a shared reason once */
  notGradedFor: NotGradedFor | null;
  /** the highest clean score on the ladder, whether or not it reaches CLEAN_MIN_PICK; null when no row is scored */
  score: number | null;
  /** how wide Kalshi's books are near the money, with no fair price in it: the middle spread of the rows there that are two-sided with size, cents; null when there is none */
  spreadCents: number | null;
  /** rows with room to quote on both sides of the band */
  roomBoth: number;
  rows: RowView[];
}

export type NotGradedFor = "settling" | "price" | "options" | "standIn" | "level";

/** rows either side of the money that a ladder's own book figures are taken over */
export const BOOK_ROWS_EACH_SIDE = 6;

export type OptionState =
  | { state: "none" }
  | { state: "read"; label: string; asOf: string; expiries: number; atmIv: number; /** how far the width of the nearest expiry's quotes leaves its swing unknown, as a share of it */ quoteShare?: number }
  | { state: "old"; label: string; asOf: string; hours: number }
  | { state: "failed"; label: string; detail: string };

export interface AssetView {
  id: AssetId;
  name: string;
  unit: string;
  decimals: number;
  settlesOn: string;
  basisNote: string;
  optionsWhat: string;
  offset: AssetSpec["offset"];
  /** the price most of its ladders are graded against; a ladder on another futures month has its own forward */
  reference: Reference | null;
  referenceAgeSec: number | null;
  options: OptionState;
  ladders: LadderView[];
  /** series that did not answer this cycle */
  failed: Array<{ series: string; detail: string }>;
}

export interface EpisodeSummary {
  /** episodes that ended in the last 24 hours */
  count: number;
  medianSeconds: number | null;
  longestSeconds: number | null;
  /** still going on this reading, two readings or more */
  open: number;
  latest: Episode[];
}

export interface MacroReport {
  at: string;
  intervalSec: number;
  collectingSince: string | null;
  /** null when no source of option quotes is connected */
  optionSource: { kind: string; label: string } | null;
  minPastBandCents: number;
  /** seconds past which a price read is not graded against */
  maxPriceAgeSec: number;
  /** seconds past which option quotes are not graded against in New York trading hours */
  maxOptionAgeSec: number;
  /** the interest rate the cost of money is worked out at, and the options it was read off; null when each ladder used its own options' rate */
  moneyRate: MoneyRate | null;
  /** the row with the highest clean score on the reading, when that is CLEAN_MIN_PICK or more; null when none reaches it */
  cleanest: { asset: AssetId; event: string; ticker: string; label: string; settlesAt: string; score: number } | null;
  assets: AssetView[];
  standouts: Standout[];
  episodes: EpisodeSummary;
  /** prices that did not answer this cycle */
  pricesFailed: Array<{ symbol: string; detail: string }>;
}

export interface MoneyRate {
  /** decimal a year */
  perYear: number;
  /** the market whose options it was read off */
  market: string;
  /** when those options settle (ISO) */
  expiry: string;
}

export interface GradeOptions {
  maxPriceAgeSec?: number;
  maxOptionAgeSec?: number;
  /** a price must be this many cents outside its band to be what an engine is handed by default */
  minPastBandCents?: number;
  /** the interest rate for the cost of money, decimal a year; without it each ladder uses its own options' */
  moneyRate?: number | null;
  /** the option curves, when `smiles` is the minute swing: each row then also carries what the option swing gives it */
  beside?: MacroSmile[];
}

/** One ladder graded against its reference and the option swing. */
export function gradeLadder(asset: AssetSpec, ladder: MacroLadder, refr: Reference | null, smiles: MacroSmile[], nowMs: number, opts: GradeOptions = {}): LadderView {
  const maxPriceAgeSec = opts.maxPriceAgeSec ?? GRADE_MAX_PRICE_AGE_SEC;
  const maxOptionAgeSec = opts.maxOptionAgeSec ?? GRADE_MAX_OPTION_AGE_SEC;
  const settleMs = Date.parse(ladder.settlesAt);
  const secondsLeft = Math.max(0, Math.round((settleMs - nowMs) / 1000));
  const view: LadderView = {
    asset: ladder.asset,
    series: ladder.series,
    tenor: ladder.tenor,
    event: ladder.event,
    title: ladder.title,
    settlesAt: ladder.settlesAt,
    secondsLeft,
    feeTheta: ladder.feeTheta,
    rule: ladder.rule,
    exclusive: ladder.exclusive,
    read: refr?.read ?? null,
    forward: null,
    gap: refr?.gap ?? null,
    swingFrom: null,
    swingKind: null,
    optionsAsOf: null,
    optionsMorning: false,
    kalshiMiddle: null,
    fairMiddle: null,
    cleanest: null,
    pick: null,
    band: null,
    swingBand: null,
    moneyCostCents: null,
    noFair: null,
    notGraded: null,
    notGradedFor: null,
    score: null,
    spreadCents: null,
    roomBoth: 0,
    rows: ladder.rows.map((r) => ({ ...r, fair: null, buy: null, sell: null, clean: null, room: null })),
  };
  if (!refr) {
    view.noFair = "No price for this market was read on this reading.";
    return booked(view);
  }
  // a market whose settlement value is not the future read is never set against that future on its own
  if (refr.noForward || (asset.reference.kind === "measured" && !refr.gap)) {
    view.noFair = refr.noForward ?? `Kalshi settles ${asset.name.toLowerCase()} on an index that is not the future read here, and the gap between the two has not been measured. No fair price is given until it is measured.`;
    return booked(view);
  }
  view.forward = forwardAt(refr, settleMs, nowMs);
  if (asset.standIn) view.kalshiMiddle = kalshiMiddle(ladder.rows);
  if (!smiles.length) return booked(view);
  if (!(settleMs > nowMs)) return booked(view);
  const smile = smileFor(smiles, nowMs, settleMs);
  if (!smile) {
    view.noFair = "No option expiry that was read has a life near this contract's own, so no fair price is given.";
    return booked(view);
  }
  const tYears = movementYears(smile, nowMs, settleMs);
  const band = Math.min(MAX_BAND, bandShare(asset, smile, refr.read.atMs, nowMs) + gapAllowance(refr, settleMs, nowMs));
  const rate = opts.moneyRate ?? impliedRate(smile);
  const discount = Math.exp((-rate * (settleMs - nowMs)) / YEAR_MS);
  view.swingFrom = new Date(smile.expiryMs).toISOString();
  view.swingKind = smile.minutes ? "minutes" : "options";
  view.optionsAsOf = new Date(smile.asOfMs).toISOString();
  view.optionsMorning = smile.morning === true;
  const swing = swingShare(smile, nowMs, settleMs);
  view.band = band;
  view.swingBand = swing;
  view.moneyCostCents = (1 - discount) * 100;
  const ageSec = (nowMs - refr.read.atMs) / 1000;
  const optionAgeSec = (nowMs - smile.asOfMs) / 1000;
  const standInRoom = asset.standIn ? (asset.basisBand + STAND_IN_MOVES * atmIv(smile) * Math.sqrt(tYears)) * view.forward : 0;
  // A delayed price is one standard move behind the market about one reading in three, and the band
  // only allows for one. Kalshi's whole ladder sitting to one side of the fair prices is how that
  // shows: every contract on it then reads as outside its band, and none of them is.
  // Only on a ladder of levels, where the even chance is read straight off two contracts. On a ladder of
  // brackets it is a sum of many middles, and wide books on the cheap ones pull it to one side.
  const delayed = !asset.standIn && ageSec > LEVEL_CHECK_AGE_SEC && ladder.rows.every((r) => r.kind !== "range");
  if (delayed) {
    view.kalshiMiddle = kalshiMiddle(ladder.rows);
    view.fairMiddle = view.kalshiMiddle !== null ? fairMiddle(smile, view.forward, tYears) : null;
  }
  const levelRoom = (band + STAND_IN_MOVES * atmIv(smile) * Math.sqrt(tYears)) * view.forward;
  if (secondsLeft < GRADE_MIN_SECONDS) {
    view.notGradedFor = "settling";
    view.notGraded = "Within five minutes of settling: shown, not graded.";
  } else if (ageSec > maxPriceAgeSec) {
    view.notGradedFor = "price";
    view.notGraded = `The price this ladder is set against printed ${ageWords(ageSec)} ago. Past ${Math.round(maxPriceAgeSec / 60)} minutes a price is not graded against: the fair prices are as of that print.`;
  } else if (!smile.minutes && sessionOpen(nowMs) && optionAgeSec > maxOptionAgeSec) {
    view.notGradedFor = "options";
    view.notGraded = `The option quotes these fair prices are built on were made ${ageWords(optionAgeSec)} ago. In New York trading hours option quotes older than ${Math.round(maxOptionAgeSec / 60)} minutes are not graded against: the options are trading, and these do not show it.`;
  } else if (asset.standIn && view.kalshiMiddle !== null && Math.abs(view.kalshiMiddle - view.forward) > standInRoom) {
    view.notGradedFor = "standIn";
    view.notGraded = `Kalshi's own prices put the middle of this market at ${words(view.kalshiMiddle, asset.decimals)}, and the price read puts it at ${words(view.forward, asset.decimals)}. That is further apart than a stand-in price is allowed to sit (${words(standInRoom, asset.decimals)}), so the price read may not be following what these contracts settle on: shown, not graded.`;
  } else if (delayed && view.kalshiMiddle !== null && view.fairMiddle !== null && Math.abs(view.kalshiMiddle - view.fairMiddle) > levelRoom) {
    view.notGradedFor = "level";
    view.notGraded = `Kalshi's own prices put the middle of this market at ${words(view.kalshiMiddle, asset.decimals)}. The fair prices, worked from a price that printed ${ageWords(ageSec)} ago, put it at ${words(view.fairMiddle, asset.decimals)}. That is further apart than a price that old allows for (${words(levelRoom, asset.decimals)}), so the market has most likely moved since the print and the whole ladder would read as outside its band: shown, not graded.`;
  }
  const grade = view.notGraded === null;
  let top: Standout | null = null;
  let best: RowView | null = null;
  const other = smile.minutes && opts.beside?.length ? smileFor(opts.beside, nowMs, settleMs) : null;
  const otherYears = other ? movementYears(other, nowMs, settleMs) : 0;
  for (const row of view.rows) {
    const fair = fairRow(smile, row, view.forward, tYears, band, discount, swing);
    // past the last option strike read there is nothing to build a fair price from
    if (fair.beyond) continue;
    row.fair = fair;
    if (other && otherYears > 0) {
      const beside = fairRow(other, row, view.forward, otherYears, 0, discount, 0);
      if (!beside.beyond) row.optionFair = beside.p;
    }
    row.buy = grade ? standoutOf(asset, ladder, row, fair, "buy") : null;
    row.sell = grade ? standoutOf(asset, ladder, row, fair, "sell") : null;
    row.clean = grade ? cleanScore(row, fair) : null;
    row.room = grade ? quoteRoom(row, fair) : null;
    if (row.room && row.room.bidUpToCents !== null && row.room.offerFromCents !== null) view.roomBoth += 1;
    if (row.clean !== null && (!best || row.clean > (best.clean as number))) best = row;
    for (const s of [row.buy, row.sell]) if (s && s.pastBandCents >= (opts.minPastBandCents ?? 0) && (!top || s.dollarsAtSize > top.dollarsAtSize)) top = s;
  }
  // The same question where Kalshi's books are too wide to say where it has the market: would one move
  // of the whole market, no further than it goes in the time the price is old, put every contract that
  // reads as outside its band back inside it? Then the move is the likelier reading, and nothing is marked.
  // A contract off on its own beside tight books is not explained that way: the move that fits it pushes
  // its neighbours out.
  const flagged = grade && ageSec > LEVEL_CHECK_AGE_SEC ? view.rows.filter((r) => r.buy || r.sell) : [];
  if (flagged.length) {
    const oneMove = atmIv(smile) * Math.sqrt(movementYears(smile, Math.min(refr.read.atMs, nowMs), nowMs));
    const quiet = (row: RowView, forward: number): boolean => {
      const fair = fairRow(smile, row, forward, tYears, band, discount, swing);
      return fair.beyond || (!standoutOf(asset, ladder, row, fair, "buy") && !standoutOf(asset, ladder, row, fair, "sell"));
    };
    const rest = view.rows.filter((r) => r.fair && !flagged.includes(r));
    for (const moves of oneMove > 0 ? LEVEL_SHIFT_MOVES : []) {
      const forward = view.forward * (1 + moves * oneMove);
      if (!flagged.every((r) => quiet(r, forward)) || !rest.every((r) => quiet(r, forward))) continue;
      view.notGradedFor = "level";
      view.notGraded = `${flagged.length === 1 ? "The one contract on this ladder that reads as outside the band comes" : `All ${flagged.length} contracts on this ladder that read as outside the band come`} back inside it with the market ${(Math.abs(moves * oneMove) * 100).toFixed(2)}% ${moves > 0 ? "higher" : "lower"} than the price read, which printed ${ageWords(ageSec)} ago. A market moves that far in that time often enough that this is the likelier reading: shown, not graded.`;
      for (const row of view.rows) {
        row.buy = null;
        row.sell = null;
        row.clean = null;
        row.room = null;
      }
      view.roomBoth = 0;
      best = null;
      top = null;
      break;
    }
  }
  view.score = best ? (best.clean as number) : null;
  view.cleanest = best && (best.clean as number) >= CLEAN_MIN_PICK ? best.ticker : null;
  view.pick = top?.ticker ?? view.cleanest;
  return booked(view);
}

/** The ladder with how wide Kalshi's books are near the money filled in, whatever was graded. */
function booked(view: LadderView): LadderView {
  const spreads: number[] = [];
  for (const r of nearRows(view, BOOK_ROWS_EACH_SIDE)) {
    if (!(r.bidCents > 0 && r.askCents < 100 && r.askCents > r.bidCents) || !(r.bidQty >= MIN_QTY && r.askQty >= MIN_QTY)) continue;
    spreads.push(r.askCents - r.bidCents);
  }
  spreads.sort((a, b) => a - b);
  view.spreadCents = spreads.length ? spreads[Math.floor((spreads.length - 1) / 2)] : null;
  return view;
}

const words = (v: number, digits: number): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * The interest rate for a reading: read off the longest-dated index options that were read,
 * the S&P 500's before the Nasdaq 100's, with at least RATE_MIN_DAYS to run. Call minus put at
 * each strike gives the discount to the options' settlement; over a month or more the quotes
 * pin it, over a few days they cannot tell 3% from 6%. Null when no such options were read.
 */
export function moneyRateOf(reads: Map<AssetId, Pick<AssetRead, "smiles">>): MoneyRate | null {
  for (const id of ["sp500", "nasdaq100"] as const) {
    const smiles = (reads.get(id)?.smiles ?? []).filter((s) => s.expiryMs - s.asOfMs >= RATE_MIN_DAYS * 86_400_000);
    if (!smiles.length) continue;
    const longest = smiles.reduce((x, s) => (s.expiryMs > x.expiryMs ? s : x), smiles[0]);
    return { perYear: impliedRate(longest), market: ASSETS.find((x) => x.id === id)?.name ?? id, expiry: new Date(longest.expiryMs).toISOString() };
  }
  return null;
}

function ageWords(sec: number): string {
  if (sec < 5400) return `${Math.round(sec / 60)} minutes`;
  if (sec < 48 * 3600) return `${(sec / 3600).toFixed(1)} hours`;
  return `${(sec / 86400).toFixed(1)} days`;
}

/** The level a row sits at, for placing it against the forward. */
export function rowLevel(r: Pick<LadderRow, "kind" | "lower" | "upper">): number {
  if (r.kind === "range") return ((r.lower as number) + (r.upper as number)) / 2;
  return (r.kind === "above" ? r.lower : r.upper) as number;
}

/**
 * The rows of a ladder around the money: `each` rows either side of the row nearest the
 * forward. With no forward, the rows with both a bid and an offer. A row that stands out is
 * always kept.
 */
export function nearRows(l: LadderView, each: number): RowView[] {
  if (l.forward === null) {
    const quoted = l.rows.filter((r) => r.bidCents > 0 && r.askCents < 100);
    return (quoted.length ? quoted : l.rows).slice(0, each * 2 + 1);
  }
  let at = 0;
  for (let i = 1; i < l.rows.length; i += 1) {
    if (Math.abs(rowLevel(l.rows[i]) - l.forward) < Math.abs(rowLevel(l.rows[at]) - l.forward)) at = i;
  }
  return l.rows.filter((r, i) => Math.abs(i - at) <= each || r.buy !== null || r.sell !== null);
}

/** Every row outside its band by at least `minCents`, largest dollars at the size on the book first. */
export function standoutsOf(ladders: LadderView[], minCents: number): Standout[] {
  const out: Standout[] = [];
  for (const l of ladders) {
    for (const r of l.rows) {
      for (const s of [r.buy, r.sell]) if (s && s.pastBandCents >= minCents) out.push(s);
    }
  }
  return out.sort((a, b) => b.dollarsAtSize - a.dollarsAtSize || b.pastBandCents - a.pastBandCents);
}

/* ---- how long a price outside its band lasts ---- */

export interface OpenRun {
  ticker: string;
  asset: AssetId;
  label: string;
  side: Side;
  startMs: number;
  lastMs: number;
  cycles: number;
  peak: number;
  minQty: number;
}

export const runKey = (s: Pick<Standout, "ticker" | "side">): string => `${s.ticker}|${s.side}`;

export function episodeOf(r: OpenRun): Episode {
  return {
    ticker: r.ticker,
    asset: r.asset,
    label: r.label,
    side: r.side,
    startedAt: new Date(r.startMs).toISOString(),
    endedAt: new Date(r.lastMs).toISOString(),
    cycles: r.cycles,
    seconds: Math.round((r.lastMs - r.startMs) / 1000),
    peakPastBandCents: Math.round(r.peak * 100) / 100,
    minQty: r.minQty,
  };
}

/**
 * One reading's standouts against the runs still going. A run goes on while the same contract
 * stands out on the same side reading after reading; when it does not, the run ends and is
 * returned if it lasted EPISODE_MIN_CYCLES readings. `open` is changed in place.
 */
export function stepRuns(open: Map<string, OpenRun>, standouts: Standout[], atMs: number): Episode[] {
  const now = new Set<string>();
  for (const s of standouts) {
    const key = runKey(s);
    now.add(key);
    const run = open.get(key);
    if (run) {
      run.lastMs = atMs;
      run.cycles += 1;
      run.peak = Math.max(run.peak, s.pastBandCents);
      run.minQty = Math.min(run.minQty, s.qty);
    } else {
      open.set(key, { ticker: s.ticker, asset: s.asset, label: s.label, side: s.side, startMs: atMs, lastMs: atMs, cycles: 1, peak: s.pastBandCents, minQty: s.qty });
    }
  }
  const finished: Episode[] = [];
  for (const [key, run] of open) {
    if (now.has(key)) continue;
    open.delete(key);
    if (run.cycles >= EPISODE_MIN_CYCLES) finished.push(episodeOf(run));
  }
  return finished;
}

export function summariseEpisodes(finished: Episode[], open: Map<string, OpenRun>, nowMs: number): EpisodeSummary {
  const day = finished.filter((e) => nowMs - Date.parse(e.endedAt) <= 86_400_000);
  const secs = day.map((e) => e.seconds).sort((a, b) => a - b);
  return {
    count: day.length,
    medianSeconds: secs.length ? secs[Math.floor((secs.length - 1) / 2)] : null,
    longestSeconds: secs.length ? secs[secs.length - 1] : null,
    open: [...open.values()].filter((r) => r.cycles >= EPISODE_MIN_CYCLES).length,
    latest: [...day].sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt)).slice(0, 10),
  };
}

/* ---- the reading as a whole ---- */

export interface AssetRead {
  ladders: MacroLadder[];
  failed: Array<{ series: string; detail: string }>;
  /** by ladder event */
  references: Map<string, Reference | null>;
  smiles: MacroSmile[];
  options: OptionState;
  /** by ladder event: the minute swing for the ladders it is for (minutes.ts); a ladder not here uses the options */
  minutes?: Map<string, MacroSmile>;
}

/** The curves one ladder is priced from: its minute swing when it has one, else the options. */
export function smilesOf(read: Pick<AssetRead, "smiles" | "minutes">, event: string): MacroSmile[] {
  const own = read.minutes?.get(event);
  return own ? [own] : read.smiles;
}

/** The reference most of an asset's ladders share: the one of its soonest ladder that has one. */
function sharedReference(read: AssetRead): Reference | null {
  for (const l of read.ladders) {
    const r = read.references.get(l.event);
    if (r) return r;
  }
  return null;
}

export function buildMacroReport(input: {
  nowMs: number;
  intervalSec: number;
  collectingSince: string | null;
  optionSource: { kind: string; label: string } | null;
  minPastBandCents: number;
  maxPriceAgeSec?: number;
  maxOptionAgeSec?: number;
  reads: Map<AssetId, AssetRead>;
  pricesFailed: Array<{ symbol: string; detail: string }>;
  episodes: EpisodeSummary;
}): MacroReport {
  const assets: AssetView[] = [];
  const moneyRate = moneyRateOf(input.reads);
  const grade: GradeOptions = { maxPriceAgeSec: input.maxPriceAgeSec, maxOptionAgeSec: input.maxOptionAgeSec, minPastBandCents: input.minPastBandCents, moneyRate: moneyRate?.perYear ?? null };
  for (const spec of ASSETS) {
    const read = input.reads.get(spec.id);
    if (!read) continue;
    const reference = sharedReference(read);
    assets.push({
      id: spec.id,
      name: spec.name,
      unit: spec.unit,
      decimals: spec.decimals,
      settlesOn: spec.settlesOn,
      basisNote: spec.basisNote,
      optionsWhat: spec.options.what,
      offset: spec.offset,
      reference,
      referenceAgeSec: reference ? Math.max(0, Math.round((input.nowMs - reference.read.atMs) / 1000)) : null,
      options: read.options,
      ladders: read.ladders.map((l) => gradeLadder(spec, l, read.references.get(l.event) ?? null, smilesOf(read, l.event), input.nowMs, read.minutes?.has(l.event) ? { ...grade, beside: read.smiles } : grade)),
      failed: read.failed,
    });
  }
  let cleanest: MacroReport["cleanest"] = null;
  for (const a of assets) {
    for (const l of a.ladders) {
      const r = l.cleanest ? l.rows.find((x) => x.ticker === l.cleanest) : undefined;
      if (r && r.clean !== null && (!cleanest || r.clean > cleanest.score)) cleanest = { asset: a.id, event: l.event, ticker: r.ticker, label: r.label, settlesAt: l.settlesAt, score: r.clean };
    }
  }
  return {
    at: new Date(input.nowMs).toISOString(),
    intervalSec: input.intervalSec,
    collectingSince: input.collectingSince,
    optionSource: input.optionSource,
    minPastBandCents: input.minPastBandCents,
    maxPriceAgeSec: input.maxPriceAgeSec ?? GRADE_MAX_PRICE_AGE_SEC,
    maxOptionAgeSec: input.maxOptionAgeSec ?? GRADE_MAX_OPTION_AGE_SEC,
    moneyRate,
    cleanest,
    assets,
    standouts: standoutsOf(assets.flatMap((a) => a.ladders), input.minPastBandCents),
    episodes: input.episodes,
    pricesFailed: input.pricesFailed,
  };
}

/** What an engine is handed for one contract: the Kalshi price, the fair price, and the offset. Fields are only ever added. */
export interface RowPayload {
  type: "atticus.kalshi_fair";
  version: 1;
  at: string;
  market: string;
  ticker: string;
  event: string;
  label: string;
  settlesAt: string;
  kalshi: { bidCents: number; askCents: number; bidQty: number; askQty: number; feeTheta: number; fromOrderBook: boolean };
  /** `settlementGap`: for a market whose settlement value sits a measured distance from the price read (gold), that distance as it stands on this reading; null for the others */
  reference: { symbol: string; name: string; price: number; printedAt: string; forward: number; settlementGap: { indexOverPrice: number; settlementsUsed: number; newestSettlement: string; widestFromMiddle: number } | null } | null;
  /** `swingFrom` says what the swing was read from: "options", or "minutes" for the index's own one-minute moves (then `optionsExpiry` is the contract's own settlement and `optionsQuotedAt` the reading) */
  fair: { cents: number; bandLowCents: number; bandHighCents: number; swing: number; swingFrom: "options" | "minutes"; optionsExpiry: string | null; beyondStrikes: boolean; optionsQuotedAt: string | null; optionsSettleInTheMorning: boolean } | null;
  /** false when the fair price is shown and nothing is graded against it on this reading; `notGraded` says why */
  graded: boolean;
  notGraded: string | null;
  /** 0 to 100, how tradable the row is and how well its fair price is pinned; null when not scored */
  clean: number | null;
  /** where a resting order would still sit outside the band and be the best price on its side, cents; a side with no room is null; null when the row is not graded */
  room: QuoteRoom | null;
  outside: Array<Pick<Standout, "side" | "priceCents" | "qty" | "feeCents" | "pastBandCents" | "pastFairCents" | "dollarsAtSize">>;
  offset: { contract: string; dollarsPerUnit: number; per1000IfBought: number } | null;
}

export function rowPayload(report: MacroReport, ticker: string): RowPayload | null {
  for (const a of report.assets) {
    for (const l of a.ladders) {
      const r = l.rows.find((x) => x.ticker === ticker);
      if (!r) continue;
      const read = l.read;
      const gap = l.gap;
      return {
        type: "atticus.kalshi_fair",
        version: 1,
        at: report.at,
        market: a.name,
        ticker: r.ticker,
        event: l.event,
        label: r.label,
        settlesAt: l.settlesAt,
        kalshi: { bidCents: r.bidCents, askCents: r.askCents, bidQty: r.bidQty, askQty: r.askQty, feeTheta: l.feeTheta, fromOrderBook: r.bookAtMs !== undefined },
        reference: read && l.forward !== null ? { symbol: read.symbol, name: read.name, price: read.price, printedAt: new Date(read.atMs).toISOString(), forward: l.forward, settlementGap: gap ? { indexOverPrice: gap.ratio, settlementsUsed: gap.samples, newestSettlement: gap.newestAt, widestFromMiddle: gap.spread } : null } : null,
        fair: r.fair ? { cents: r.fair.p * 100, bandLowCents: r.fair.lo * 100, bandHighCents: r.fair.hi * 100, swing: r.fair.iv, swingFrom: l.swingKind ?? "options", optionsExpiry: l.swingFrom, beyondStrikes: r.fair.beyond, optionsQuotedAt: l.optionsAsOf, optionsSettleInTheMorning: l.optionsMorning } : null,
        graded: r.fair !== null && l.notGraded === null,
        notGraded: r.fair !== null ? l.notGraded : l.noFair,
        clean: r.clean,
        room: r.room,
        outside: [r.buy, r.sell].flatMap((s) => (s ? [{ side: s.side, priceCents: s.priceCents, qty: s.qty, feeCents: s.feeCents, pastBandCents: s.pastBandCents, pastFairCents: s.pastFairCents, dollarsAtSize: s.dollarsAtSize }] : [])),
        offset: r.fair ? { contract: a.offset.name, dollarsPerUnit: a.offset.dollarsPerUnit, per1000IfBought: (-1000 * r.fair.deltaPerUnit) / a.offset.dollarsPerUnit } : null,
      };
    }
  }
  return null;
}
