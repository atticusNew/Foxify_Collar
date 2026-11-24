/**
 * THE PRIVATE TEST VERSION, its book arithmetic: a Kalshi order book as it is read, and what an
 * order would have filled against it.
 *
 * Nothing here sends an order. A paper fill is taken off the resting orders that were really in
 * the book at the moment it was read, level by level, at their own prices and for no more than
 * their own sizes, with Kalshi's fee worked the way Kalshi works it. What a real order would
 * add is the time it takes to arrive and the other orders that arrive first.
 *
 * Units, all integers, as sportsVenues/lockMath.ts:
 *   quantity   hundredths of a contract (Kalshi's book carries sizes to 0.01 of a contract)
 *   price      hundredths of a cent per contract
 *   money      micro-dollars: a hundredth of a contract times a hundredth of a cent
 *
 * THE FEE (docs.kalshi.com, "Fee Rounding", read 24 November 2026). The fee of an order that
 * takes a price is theta x contracts x price x (1 - price), theta being 0.07 times the series'
 * multiplier. Over the fills of one order it is taken up to $0.000001, and the balance then
 * moves by a whole number of the member's balance steps, down: $0.0001 for a member who holds
 * an account with Kalshi directly. So an order's cost is its fills, the fee, and under a
 * hundredth of a cent of rounding. A member who trades through a broker has a step of one
 * cent; `balanceStep` is that setting.
 */

export interface Level {
  price: number;
  qty: number;
}

/** One reading of a market's book: the resting buyers best first, and the resting offers best first. */
export interface Book {
  /** when it was read here, ms */
  t: number;
  bids: Level[];
  asks: Level[];
}

/** $0.0001: the balance step of a member who holds an account with Kalshi directly */
export const BALANCE_STEP_DIRECT = 100;
export const PRICE_ONE_DOLLAR = 10_000;

const priceOfText = (dollars: unknown): number => {
  const n = Math.round(Number(dollars) * 10_000);
  return Number.isFinite(n) && n > 0 && n < PRICE_ONE_DOLLAR ? n : 0;
};
/** a size is trusted down: the hundredths that are there, never the next one up */
const qtyOfText = (contracts: unknown): number => {
  const n = Math.floor(Number(contracts) * 100 + 1e-6);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Kalshi's book as its public API gives it: `{orderbook_fp: {yes_dollars, no_dollars}}`, each a
 * list of [price, size] resting BUY orders. A buyer of No at 41 cents is an offer of Yes at 59.
 * A level that does not read is left out. Never throws.
 */
export function parseBook(raw: unknown, t: number): Book {
  const fp = ((raw ?? {}) as { orderbook_fp?: { yes_dollars?: unknown; no_dollars?: unknown } }).orderbook_fp;
  const side = (rows: unknown, asOffer: boolean): Level[] => {
    const out: Level[] = [];
    if (!Array.isArray(rows)) return out;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const price = priceOfText(row[0]);
      const qty = qtyOfText(row[1]);
      if (price && qty) out.push({ price: asOffer ? PRICE_ONE_DOLLAR - price : price, qty });
    }
    return out.sort((a, b) => (asOffer ? a.price - b.price : b.price - a.price));
  };
  return { t, bids: side(fp?.yes_dollars, false), asks: side(fp?.no_dollars, true) };
}

/**
 * The same book seen from the No side: a buyer of Yes at 59 cents is an offer of No at 41, and
 * an offer of Yes at 60 is a buyer of No at 40. Sizes are the same orders, so they do not change.
 */
export function flipBook(b: Book): Book {
  const flip = (levels: readonly Level[]): Level[] => levels.map((l) => ({ price: PRICE_ONE_DOLLAR - l.price, qty: l.qty }));
  return { t: b.t, bids: flip(b.asks), asks: flip(b.bids) };
}

export interface Walk {
  /** hundredths of a contract filled */
  qty: number;
  /** the fills at their own prices, micro-dollars, before the fee */
  gross: number;
  levels: Level[];
  /** the worst price taken; 0 when nothing filled */
  worst: number;
}

const walk = (levels: readonly Level[], want: number, ok: (price: number) => boolean): Walk => {
  const out: Walk = { qty: 0, gross: 0, levels: [], worst: 0 };
  for (const l of levels) {
    if (out.qty >= want || !ok(l.price)) break;
    const take = Math.min(l.qty, want - out.qty);
    if (take < 1) continue;
    out.qty += take;
    out.gross += take * l.price;
    out.levels.push({ price: l.price, qty: take });
    out.worst = l.price;
  }
  return out;
};

/** What a sale of up to `qty` fills against the resting buyers, at `minPrice` or better. */
export const walkBids = (bids: readonly Level[], qty: number, minPrice: number): Walk => walk(bids, qty, (p) => p >= minPrice);
/** What a purchase of up to `qty` fills against the resting offers, at `maxPrice` or better. */
export const walkAsks = (asks: readonly Level[], qty: number, maxPrice: number): Walk => walk(asks, qty, (p) => p <= maxPrice);

/** Kalshi's fee on an order's fills, micro-dollars, up. `theta` is 0.07 times the series' multiplier. */
export function orderFee(theta: number, levels: readonly Level[]): number {
  const ppm = BigInt(Math.max(0, Math.round(theta * 1_000_000)));
  let sum = 0n;
  for (const l of levels) sum += BigInt(l.qty) * BigInt(l.price) * BigInt(PRICE_ONE_DOLLAR - l.price);
  const den = 1_000_000n * BigInt(PRICE_ONE_DOLLAR);
  return Number((ppm * sum + den - 1n) / den);
}

export interface Settled {
  /** what the balance moves by, micro-dollars: under zero for a purchase */
  change: number;
  /** the fee with its rounding, micro-dollars */
  fee: number;
}

/** What the fills of one order do to the balance: the fee off, then down to a whole balance step. */
export function settleOrder(w: Walk, side: "buy" | "sell", theta: number, balanceStep = BALANCE_STEP_DIRECT): Settled {
  const revenue = side === "buy" ? -w.gross : w.gross;
  const change = Math.floor((revenue - orderFee(theta, w.levels)) / balanceStep) * balanceStep;
  return { change, fee: revenue - change };
}

/** The most that `budget` micro-dollars buys at `maxPrice` or better, the fee included; an empty walk when it buys nothing. */
export function buyForBudget(asks: readonly Level[], budget: number, maxPrice: number, theta: number, balanceStep = BALANCE_STEP_DIRECT): Walk {
  const all = walkAsks(asks, Number.MAX_SAFE_INTEGER, maxPrice);
  const costs = (qty: number): number => -settleOrder(walkAsks(asks, qty, maxPrice), "buy", theta, balanceStep).change;
  if (all.qty < 1 || costs(1) > budget) return { qty: 0, gross: 0, levels: [], worst: 0 };
  let lo = 1;
  let hi = all.qty;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (costs(mid) <= budget) lo = mid;
    else hi = mid - 1;
  }
  return walkAsks(asks, lo, maxPrice);
}

/**
 * The fewest hundredths of a contract whose sale at `minPrice` or better leaves `need`
 * micro-dollars or more after the fee, and no more than `most`. Null when the book as it stands
 * does not return that much.
 */
export function fewestToReturn(bids: readonly Level[], need: number, minPrice: number, most: number, theta: number, balanceStep = BALANCE_STEP_DIRECT): Walk | null {
  const cash = (qty: number): number => settleOrder(walkBids(bids, qty, minPrice), "sell", theta, balanceStep).change;
  const top = Math.min(most, walkBids(bids, most, minPrice).qty);
  if (top < 1 || cash(top) < need) return null;
  let lo = 1;
  let hi = top;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (cash(mid) >= need) hi = mid;
    else lo = mid + 1;
  }
  return walkBids(bids, lo, minPrice);
}

/** The average price of a walk, hundredths of a cent, to the nearest; 0 when nothing filled. */
export const avgPrice = (w: Pick<Walk, "qty" | "gross">): number => (w.qty > 0 ? Math.round(w.gross / w.qty) : 0);
