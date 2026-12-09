/**
 * KALSHI AGAINST FUTURES AND OPTIONS: stock indexes, gold and oil.
 *
 * The same idea as the BTC curve page, for the contracts Kalshi lists on the S&P 500, the
 * Nasdaq 100, gold and WTI oil: each contract is a yes or no on where a market will be at a
 * stated time, so it has a fair price that can be worked out from that market's own price and
 * from the prices of options on it. This tree reads the Kalshi ladders, a price for each
 * market, and option quotes when a source of them is connected, and says where a Kalshi price
 * sits against that fair price after Kalshi's fee.
 *
 * Read-only: public market data, GET only, no account, nothing that can place an order.
 *
 * ISOLATION: imports only from src/btcCurve/** and the public Kalshi reader under
 * src/eventCollar/kalshiPublic.ts.
 *
 * Kalshi prices are cents of a $1 contract. Probabilities are decimals in [0, 1].
 */

export type AssetId = "sp500" | "nasdaq100" | "gold" | "oil";

/** how often a series lists a ladder; "fifteen" is the contract that opens every quarter hour and settles at the next */
export type Tenor = "fifteen" | "hourly" | "daily" | "weekly" | "monthly" | "yearly";

/** The question one contract answers at settlement. */
export type RowKind =
  /** Yes when the value is above `lower` */
  | "above"
  /** Yes when the value is below `upper` */
  | "below"
  /** Yes when the value is from `lower` to `upper` */
  | "range";

export interface LadderRow {
  ticker: string;
  kind: RowKind;
  lower?: number;
  upper?: number;
  /** Kalshi's own words for the level */
  label: string;
  /** 0 when there is no bid; 100 when there is no offer */
  bidCents: number;
  askCents: number;
  /** contracts at the best bid and offer, as the listing gives them; 0 when it gives none */
  bidQty: number;
  askQty: number;
  volume24h: number;
  openInterest: number;
  /** set when this row's own order book was read this cycle: the prices and sizes above are that book's */
  bookAtMs?: number;
}

export interface MacroLadder {
  asset: AssetId;
  series: string;
  tenor: Tenor;
  event: string;
  title: string;
  /** when the contracts settle (ISO) */
  settlesAt: string;
  /** taker fee coefficient: fee = theta x price x (1 - price) per contract */
  feeTheta: number;
  /** Kalshi's rule for the first contract, as written */
  rule: string;
  /** every bracket of one ladder is one outcome of the same question, so their fair prices sum to 100 */
  exclusive: boolean;
  rows: LadderRow[];
}

/** One price as its source printed it. */
export interface PriceRead {
  symbol: string;
  name: string;
  price: number;
  /** when the source says this price printed, ms */
  atMs: number;
  /** when we asked, ms */
  fetchedAtMs: number;
}

/** The price a ladder is graded against, and how it was put together. */
export interface Reference {
  asset: AssetId;
  /** the read the forward is built on */
  read: PriceRead;
  /** what that read is, in words */
  what: string;
  /** growth of the forward per year between the two futures read, decimal; 0 when not measured */
  carryPerYear: number;
  /** how the carry was measured, or why it is zero */
  carryNote: string;
  /** every read that went into it */
  reads: PriceRead[];
  /** for a market whose settlement value sits a measured distance from the price read: that distance; null when it has not been measured */
  gap?: SettlementGap | null;
  /** why the value expected at settlement cannot be worked out from this read; unset when it can */
  noForward?: string;
}

/**
 * How far the value Kalshi settles a market on sits from the futures price read, measured from
 * Kalshi's own published settlement values against that future at the settlement minute.
 */
export interface SettlementGap {
  /** the futures contract it is measured against */
  symbol: string;
  /** settlement value over the future's price, brought to this reading: 0.9931 is 0.69% under the future */
  ratio: number;
  /** how many settlements it is the middle of */
  samples: number;
  /** when the newest of them settled (ISO) */
  newestAt: string;
  /** the furthest any of them sits from the middle, as a share of the price */
  spread: number;
  /** when the gap is taken to have closed: the start of the future's own month, ms */
  closesAtMs: number;
}

/** One option quote, source-neutral. */
export interface ChainRow {
  strike: number;
  type: "C" | "P";
  bid: number;
  ask: number;
}

/** The quotes of one expiry of one underlying. */
export interface OptionChain {
  symbol: string;
  /** the instant the options settle, ms */
  expiryMs: number;
  /** when the quotes were made, ms */
  asOfMs: number;
  rows: ChainRow[];
  /** these options settle on the morning's opening prices, not at the 4 PM close */
  morning?: boolean;
}

/** Implied swing by distance from the money, for one expiry. */
export interface MacroSmile {
  symbol: string;
  expiryMs: number;
  asOfMs: number;
  /** the forward the option prices themselves imply (call minus put) */
  forward: number;
  /** the discount factor they imply */
  discount: number;
  /** sorted by k = ln(strike / forward); iv decimal per year */
  points: Array<{ k: number; iv: number }>;
  /** strikes the curve was made from */
  strikes?: number;
  /** the smoothing window used, in standard moves over the options' life: wider when the quotes were noisier */
  windowMoves?: number;
  /** these options settle on the morning's opening prices, not at the 4 PM close */
  morning?: boolean;
  /** how far the swing near the money may be off, as a share of itself, given the width of the quotes it was read from (options.ts) */
  quoteShare?: number;
  /** whose day the market clock counts for this curve (model.ts); absent, the one flat clock */
  clock?: AssetId;
  /** set when the curve is not from options but from the index's own one-minute moves (minutes.ts): what it was measured from */
  minutes?: { priorDays: number; todayMoves: number; barsAsOfMs: number };
}

/** The fair price of one row. */
export interface FairPoint {
  /** probability the row settles Yes, at the price read */
  p: number;
  /**
   * The band: the same chance with the price moved down and up by what it may have moved since
   * it printed, the low end less the cost of paying now for a dollar at settlement and the high
   * end plus the cost of tying up the rest of the dollar until then.
   */
  lo: number;
  hi: number;
  /** implied swing used at the row's level, decimal per year */
  iv: number;
  /** change in p for one unit of the price (one index point, $1 an ounce, $1 a barrel) */
  deltaPerUnit: number;
}

export type Side = "buy" | "sell";

/** A Kalshi price outside the fair band after the fee. */
export interface Standout {
  asset: AssetId;
  event: string;
  settlesAt: string;
  ticker: string;
  label: string;
  /** buy: Yes is offered below the band. sell: Yes is bid above it. */
  side: Side;
  priceCents: number;
  qty: number;
  fairCents: number;
  bandLoCents: number;
  bandHiCents: number;
  feeCents: number;
  /** cents past the near edge of the band, after the fee */
  pastBandCents: number;
  /** cents past the fair price itself, after the fee */
  pastFairCents: number;
  /** pastBandCents x qty, dollars */
  dollarsAtSize: number;
  /** futures contracts that offset the first move of 1,000 Kalshi contracts; positive is buy */
  offsetPer1000: number;
  /** true when the row's own order book confirmed the price this cycle */
  confirmed: boolean;
}

/** A run of consecutive readings in which one contract stood outside its band on one side. */
export interface Episode {
  ticker: string;
  asset: AssetId;
  label: string;
  side: Side;
  startedAt: string;
  endedAt: string;
  /** readings in the run */
  cycles: number;
  seconds: number;
  peakPastBandCents: number;
  /** the smallest size seen at the price during the run */
  minQty: number;
}
