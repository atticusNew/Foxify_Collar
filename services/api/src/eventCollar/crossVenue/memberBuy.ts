/**
 * A MEMBER'S BUY on the hosted page: one side of one game, bought in the member's own venue
 * account, from the Games tab.
 *
 * Until this, the page only worked on positions a member already held: they bought on the venue,
 * came back, and locked. The buy ticket closes that gap. The member picks a side and an amount,
 * sees what the venue's offers give for it, and taps once. The service sends ONE limit buy at the
 * walked price, under the consent the member gave on the venue's own page (orders.write), waits a
 * few seconds, cancels what did not fill, and writes what the venue confirmed. It is the same
 * order path the lock and Leave early already use (memberSale.ts, executeLimitOrder). No capital
 * of ours, no counterparty of ours, nothing held for anyone.
 *
 * OFF UNLESS SWITCHED ON. Two settings:
 *
 *   MEMBER_APP_BUY           1 turns the ticket on. Unset, 0 or anything else: the page links to
 *                            the venue to buy, as it always has, and the buy routes do not exist.
 *   MEMBER_APP_BUY_MAX_USD   the most one order may spend, whole dollars, 1 to 10000. Unset: $100.
 *                            Set and unreadable: not guessed at, the ticket stays off and the note
 *                            says why.
 *
 * WHAT A MEMBER CAN BUY. Only what the page can lock: a game-winner market the service lists for
 * Lock in that the venue lists too, on a side they do not already hold. Nothing else on the venue
 * is offered here. Where the page works during a game (MEMBER_APP_IN_PLAY, on unless set to 0)
 * that is from when the game is listed until the venue says it is over, or the hours a lock stays
 * open after the start have passed (EVENT_X_IN_PLAY_HOURS, 4); with it off, before the game only
 * and outside the pre-game cutoff.
 *
 * DURING A GAME the order is the same one limit buy. The venue keeps an in-play market open and
 * holds each order placed on it for the market's in-play delay before it can match (its risk
 * controls; `in_play_delay_sec` on the market, a ceiling and not a promise). The ticket says the
 * game is live and how long that hold is; the order rests that much longer so it outlives the
 * hold; and if the offers move away inside it, less fills or nothing does, what is left is
 * cancelled, and the member is told. The limit is the price shown, so a buy during a game cannot
 * cost more than shown either. Nothing about who pays or who keeps what changes: it is the
 * member's own buy in their own account, and nothing of ours is in it.
 *
 * THE ORDER IS NEVER WORSE THAN SHOWN. The member names a spend. The quote is the most whole
 * contracts the offers give such that contracts x limit price is within that spend, so the order
 * cannot cost more than the amount named even if every contract fills at the limit. The tap
 * carries what was shown; the service prices again from the book as it stands, and if that is
 * worse (fewer contracts, or a higher limit) nothing is sent and the member sees the new price.
 * Otherwise the order sent is exactly the one shown.
 *
 * THE NUMBERS ARE INTEGERS, as everywhere on the member path (exactDecimal.ts): prices in
 * micro-dollars, sizes in milli-contracts, money in whole cents. Every figure a member pays
 * rounds up; what the position pays rounds down.
 *
 * THE RECORD. Each filled buy is one line in its own append-only file beside the lock ledgers
 * (member-buys.jsonl): who (the page's alias, never a venue id of the person), which market, the
 * size, the prices, the venue's own fills. It is not on the public record (a buy is not a lock).
 * It is what the service can show the venue: the orders this page originated. The member sees
 * their own lines on the page's History tab (memberBuysOf): what was bought and what it cost.
 *
 * A buy of the other club in the last open game of a combination the member holds is the same
 * order and the same line, with the ticket it covers on it (memberCover.ts).
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { MICRO_PER_CENT, MILLI_PER_CONTRACT, decimalUnits, divInt, mulDiv } from "./exactDecimal";
import type { MemberCoverOf } from "./memberCover";
import { ownContracts, walkLevels, type OrderOutcome, type VenueLevel } from "./memberSale";
import type { MemberFiguresFrom, MemberVenueFill } from "./shadowLedger";
import { contractHundredths } from "./types";

export const MEMBER_BUY_ENV = "MEMBER_APP_BUY";
export const MEMBER_BUY_MAX_ENV = "MEMBER_APP_BUY_MAX_USD";
/** the least one order may spend, cents */
export const MEMBER_BUY_MIN_CENTS = 100;
const DEFAULT_MAX_USD = 100;
const HARD_MAX_USD = 10_000;
/** the amounts the ticket offers at a tap, cents; the ones over the cap are left out */
const QUICK_PICKS_CENTS = [1_000, 2_500, 5_000, 10_000];

export interface MemberBuySettings {
  on: boolean;
  /** the most one order may spend, cents */
  maxOrderCents: number;
  notes: string[];
}

export function memberBuyFromEnv(env: NodeJS.ProcessEnv = process.env): MemberBuySettings {
  const wanted = /^(1|true|yes|on)$/i.test((env[MEMBER_BUY_ENV] ?? "").trim());
  const rawMax = (env[MEMBER_BUY_MAX_ENV] ?? "").trim();
  let maxUsd = DEFAULT_MAX_USD;
  const notes: string[] = [];
  if (rawMax) {
    const n = /^\d{1,5}$/.test(rawMax) ? Number(rawMax) : NaN;
    if (Number.isInteger(n) && n >= 1 && n <= HARD_MAX_USD) maxUsd = n;
    else notes.push(`${MEMBER_BUY_MAX_ENV} has to be whole dollars from 1 to ${HARD_MAX_USD}; the buy ticket stays off until it is corrected`);
  }
  return { on: wanted && notes.length === 0, maxOrderCents: maxUsd * 100, notes };
}

/** What the page is told about the ticket: on or off, the bounds, the amounts offered at a tap. */
export function memberBuyView(s: MemberBuySettings): { on: boolean; minOrderCents: number; maxOrderCents: number; picksCents: number[] } {
  const picks = QUICK_PICKS_CENTS.filter((c) => c <= s.maxOrderCents);
  return { on: s.on, minOrderCents: MEMBER_BUY_MIN_CENTS, maxOrderCents: s.maxOrderCents, picksCents: picks.length > 0 ? picks : [s.maxOrderCents] };
}

/** A spend as the page sends it: whole cents, inside the bounds. */
export function parseSpendCents(raw: unknown, s: MemberBuySettings): { ok: true; spendCents: number } | { ok: false; code: "bad_request" | "too_small" | "over_cap"; message: string } {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,9}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(n) || n <= 0) return { ok: false, code: "bad_request", message: "The amount has to be whole cents." };
  if (n < MEMBER_BUY_MIN_CENTS) return { ok: false, code: "too_small", message: `The least one order can be here is ${usdWords(MEMBER_BUY_MIN_CENTS)}.` };
  if (n > s.maxOrderCents) return { ok: false, code: "over_cap", message: `The most one order can be here is ${usdWords(s.maxOrderCents)}.` };
  return { ok: true, spendCents: n };
}

/** cents as dollars for a sentence: $25 when whole, $25.50 otherwise */
export const usdWords = (cents: number): string => {
  const whole = divInt(cents, 100, "down");
  const rest = cents - whole * 100;
  return `$${whole.toLocaleString("en-US")}${rest === 0 ? "" : `.${String(rest).padStart(2, "0")}`}`;
};

export interface BuyQuote {
  spendCents: number;
  /** the venue's whole contracts the order asks for */
  venueContracts: number;
  /** the same in our $1 contracts, as the portfolio will show them */
  contracts: number;
  /** the order's limit, cents of a dollar per venue contract: the last level the walk takes, up, always under max_price */
  limitPriceCents: number;
  /** what the walked fills cost per $1 of payout, cents, up */
  avgCentsPerDollar: number;
  /** what the walked fills cost at the offers as they stand, cents, up */
  costCents: number;
  /** contracts x limit: the order cannot cost more than this, and this is never more than the spend */
  maxCostCents: number;
  /** what the contracts pay if the side wins, cents, down */
  payoutCents: number;
  /** the offers ran out before the spend did */
  depthLimited: boolean;
}

export type BuyQuoteResult = { ok: true; quote: BuyQuote } | { ok: false; why: "no_offers" } | { ok: false; why: "too_small"; leastCents: number };

/**
 * The most whole contracts the offers give for the spend. For each level taken as the limit, the
 * order can hold min(the depth down to that level, spend / that limit) contracts; the best of
 * those is the quote, the lower limit on a tie. So contracts x limit never passes the spend.
 */
export function quoteBuy(asks: VenueLevel[], spendCents: number, maxPriceMicro: number): BuyQuoteResult {
  const ceilingCents = divInt(maxPriceMicro, MICRO_PER_CENT, "up") - 1;
  // a level the venue's two-decimal limit cannot reach under max_price is not one this order can take
  const levels = asks
    .map((l) => ({ ...l, limitCents: divInt(l.priceMicro, MICRO_PER_CENT, "up"), whole: divInt(l.quantityMilli, MILLI_PER_CONTRACT, "down") }))
    .filter((l) => l.whole > 0 && l.limitCents > 0 && l.limitCents <= ceilingCents)
    .sort((a, b) => a.priceMicro - b.priceMicro);
  if (levels.length === 0) return { ok: false, why: "no_offers" };
  let best = 0;
  let bestLimit = 0;
  let depth = 0;
  for (const l of levels) {
    depth += l.whole;
    const can = Math.min(depth, divInt(spendCents, l.limitCents, "down"));
    if (can > best) {
      best = can;
      bestLimit = l.limitCents;
    }
  }
  if (best <= 0) return { ok: false, why: "too_small", leastCents: levels[0].limitCents };
  const walk = walkLevels(levels, best);
  if (!walk) return { ok: false, why: "no_offers" };
  const last = levels[levels.length - 1];
  return {
    ok: true,
    quote: {
      spendCents,
      venueContracts: walk.contracts,
      contracts: ownContracts(walk.contracts * MILLI_PER_CONTRACT, maxPriceMicro, "down"),
      limitPriceCents: bestLimit,
      avgCentsPerDollar: mulDiv(walk.grossMicro, 100, walk.contracts * maxPriceMicro, "up"),
      costCents: divInt(walk.grossMicro, MICRO_PER_CENT, "up"),
      maxCostCents: walk.contracts * bestLimit,
      payoutCents: mulDiv(walk.contracts, maxPriceMicro, MICRO_PER_CENT, "down"),
      depthLimited: walk.contracts === depth && divInt(spendCents, last.limitCents, "down") > depth,
    },
  };
}

/** What the page showed the member before the tap, echoed back with it. */
export interface BuyShown {
  venueContracts: number;
  limitPriceCents: number;
}

export function parseBuyShown(raw: unknown): BuyShown | null {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const c = b.venueContracts;
  const p = b.limitPriceCents;
  if (typeof c !== "number" || typeof p !== "number" || !Number.isInteger(c) || !Number.isInteger(p) || c <= 0 || p <= 0) return null;
  return { venueContracts: c, limitPriceCents: p };
}

/** Whether the book as it stands still gives what was shown: at least as many contracts, at a limit no higher. */
export const buyStillGood = (shown: BuyShown, fresh: BuyQuote): boolean => fresh.venueContracts >= shown.venueContracts && fresh.limitPriceCents <= shown.limitPriceCents;

/** One filled buy, as the file keeps it. Contracts in our $1 units; money in cents, from the venue's fills. */
export interface MemberBuyRecord {
  type: "member_buy";
  at: string;
  /** the page's alias for the member (m-<hex>), or "shared" on the shared key; never the venue's id of the person */
  holder: string;
  venue: string;
  ticker: string;
  league: string;
  side: string;
  event: string;
  eventTimeIso: string;
  marketId: string;
  maxPriceCents: number;
  /** the amount the member named */
  spendCents: number;
  requestedContracts: number;
  boughtContracts: number;
  limitPriceCents: number;
  avgPriceCents: number;
  /** what the fills cost out of the member's own balance, cents, up, before the venue's fee */
  costCents: number;
  feeCents?: number;
  /** what the bought contracts pay if the side wins, cents, down */
  payoutCents: number;
  orderId: string | null;
  clientOrderId: string;
  status: string;
  figuresFrom: MemberFiguresFrom;
  venueFills?: MemberVenueFill[];
  /** a combination built here through the venue's combo negotiation: the request, the firm's answer taken, the order's own price, and the picks */
  combo?: MemberComboBuy;
  /** a buy of the other club in the last open game of a combination the member holds (memberCover.ts): the ticket it covers */
  cover?: MemberCoverOf;
}

/** One pick of a combination built on this page. */
export interface MemberComboPick {
  ticker: string;
  league: string;
  side: string;
  event: string;
  eventTimeIso: string;
}

export interface MemberComboBuy {
  rfqId: string;
  /** what the firm put up against the member's stake, as the venue wrote it */
  amount: string;
  /** the price of the order the venue placed, on its four-place grid */
  price: string;
  picks: MemberComboPick[];
}

export function buyRecordOf(
  o: OrderOutcome,
  p: { at: string; holder: string; venue: string; ticker: string; league: string; side: string; event: string; eventTimeIso: string; marketId: string; maxPriceMicro: number; spendCents: number; limitPriceCents: number; clientOrderId: string; requested: number; combo?: MemberComboBuy; cover?: MemberCoverOf },
): MemberBuyRecord {
  return {
    type: "member_buy",
    at: p.at,
    holder: p.holder,
    venue: p.venue,
    ticker: p.ticker,
    league: p.league,
    side: p.side,
    event: p.event,
    eventTimeIso: p.eventTimeIso,
    marketId: p.marketId,
    maxPriceCents: divInt(p.maxPriceMicro, MICRO_PER_CENT, "down"),
    spendCents: p.spendCents,
    requestedContracts: ownContracts(decimalUnits(p.requested, 3, "down") ?? 0, p.maxPriceMicro, "down"),
    boughtContracts: ownContracts(o.filledMilli, p.maxPriceMicro, "down"),
    limitPriceCents: p.limitPriceCents,
    avgPriceCents: o.avgPriceCents,
    costCents: o.grossCents,
    ...(o.feeCents !== undefined ? { feeCents: o.feeCents } : {}),
    payoutCents: mulDiv(o.filledMilli, p.maxPriceMicro, MILLI_PER_CONTRACT * MICRO_PER_CENT, "down"),
    orderId: o.orderId,
    clientOrderId: p.clientOrderId,
    status: o.status,
    figuresFrom: o.figuresFrom,
    ...(o.venueFills.length > 0 ? { venueFills: o.venueFills } : {}),
    ...(p.combo ? { combo: p.combo } : {}),
    ...(p.cover ? { cover: p.cover } : {}),
  };
}

export function appendMemberBuy(path: string, record: MemberBuyRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`, "utf8");
}

export function loadMemberBuys(path: string): MemberBuyRecord[] {
  if (!existsSync(path)) return [];
  const out: MemberBuyRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as MemberBuyRecord;
      if (r && r.type === "member_buy" && typeof r.holder === "string" && typeof r.ticker === "string" && typeof r.at === "string" && Number.isInteger(r.costCents) && typeof r.boughtContracts === "number") out.push(r);
    } catch {
      // a torn line is skipped, never repaired
    }
  }
  return out;
}

/** One buy as the member's own History shows it: what was bought, at what price, what it cost. */
export interface MemberBuyLine {
  at: string;
  ticker: string;
  league: string;
  side: string;
  event: string;
  eventTimeIso: string;
  contracts: number;
  avgPriceCents: number;
  costCents: number;
  feeCents?: number;
  payoutCents: number;
  /** a combination: the sides picked, in the order picked */
  picks?: string[];
  /** a cover of a combination's last leg: the ticket, by its picks */
  coverFor?: string;
  /** the cover was placed by the stake back the member had set on the ticket (memberRules.ts), not by a tap */
  byRule?: true;
}

/** One member's own buys, newest first. Only the lines written under that member's alias; no order id, no fills. */
export function memberBuysOf(records: readonly MemberBuyRecord[], holder: string): MemberBuyLine[] {
  return records
    .filter((r) => r.holder === holder)
    .map((r) => ({ at: r.at, ticker: r.ticker, league: r.league, side: r.side, event: r.event, eventTimeIso: r.eventTimeIso, contracts: r.boughtContracts, avgPriceCents: r.avgPriceCents, costCents: r.costCents, ...(r.feeCents !== undefined ? { feeCents: r.feeCents } : {}), payoutCents: r.payoutCents, ...(r.combo ? { picks: r.combo.picks.map((x) => x.side) } : {}), ...(r.cover ? { coverFor: r.cover.combo, ...(r.cover.rule ? { byRule: true as const } : {}) } : {}) }))
    .sort((a, b) => b.at.localeCompare(a.at));
}

export interface MemberBuyTotals {
  orders: number;
  members: number;
  /** our $1 contracts, to the hundredth */
  contracts: number;
  costCents: number;
  feeCents: number;
  firstAt: string | null;
  lastAt: string | null;
  byDay: Array<{ day: string; orders: number; members: number; contracts: number; costCents: number }>;
  byLeague: Array<{ league: string; orders: number; contracts: number; costCents: number }>;
}

/** The orders this page originated, summed: for the operator, and for what the venue is shown. Days are UTC. */
export function memberBuyTotals(records: readonly MemberBuyRecord[]): MemberBuyTotals {
  const days = new Map<string, { orders: number; members: Set<string>; hundredths: number; costCents: number }>();
  const leagues = new Map<string, { orders: number; hundredths: number; costCents: number }>();
  const members = new Set<string>();
  let total = 0;
  let cost = 0;
  let fee = 0;
  for (const r of records) {
    const h = contractHundredths(r.boughtContracts);
    members.add(r.holder);
    total += h;
    cost += r.costCents;
    fee += r.feeCents ?? 0;
    const day = r.at.slice(0, 10);
    const d = days.get(day) ?? { orders: 0, members: new Set<string>(), hundredths: 0, costCents: 0 };
    d.orders += 1;
    d.members.add(r.holder);
    d.hundredths += h;
    d.costCents += r.costCents;
    days.set(day, d);
    const l = leagues.get(r.league) ?? { orders: 0, hundredths: 0, costCents: 0 };
    l.orders += 1;
    l.hundredths += h;
    l.costCents += r.costCents;
    leagues.set(r.league, l);
  }
  const ats = records.map((r) => r.at).sort();
  return {
    orders: records.length,
    members: members.size,
    contracts: total / 100,
    costCents: cost,
    feeCents: fee,
    firstAt: ats[0] ?? null,
    lastAt: ats.at(-1) ?? null,
    byDay: [...days.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, d]) => ({ day, orders: d.orders, members: d.members.size, contracts: d.hundredths / 100, costCents: d.costCents })),
    byLeague: [...leagues.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([league, l]) => ({ league, orders: l.orders, contracts: l.hundredths / 100, costCents: l.costCents })),
  };
}
