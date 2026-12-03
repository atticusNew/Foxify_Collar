/**
 * THE LAST LEG OF A COMBO, WITH THE TICKET LEFT OPEN.
 *
 * The venue's cash out on a combination is the whole ticket or nothing (memberCombo.ts): there is
 * no size on the request and no book on a combo market, so a part of a ticket cannot be taken as
 * cash the way a part of a single position can. Once every pick but one has won, though, the
 * ticket is one position on the last game: it pays in full if that pick wins and nothing if it
 * does not. From there the member can leave the ticket open and still be paid when the last pick
 * misses, by buying the OTHER club in that same game, in their own venue account, for an amount
 * they name. That buy is all this module prices. It is the buy ticket's order (memberBuy.ts): one
 * limit buy at the price shown or better, nothing of ours on either side.
 *
 * WHEN IT IS OFFERED. Exactly one pick is still open, every other pick has won (a missed pick
 * ends the ticket; a voided one is not reasoned about), the open pick is placed on a full-game
 * winner market of the venue, and the venue lists the other club's winner market on the same
 * event with the two clubs in each other's place. Anything less and nothing is offered.
 *
 * WHAT IT PAYS. Each contract of the other club pays $1 if that club wins. So the member is told
 * what they get if the other club wins (the contracts bought) and what they get if their pick wins
 * (the ticket, as before), and what the buy costs. Where a game can end level, neither pays, and
 * the page says so. The buy is never for more contracts than the ticket pays dollars: past that
 * it would be a bet on the other club and not a cover of this ticket.
 *
 * ON UNLESS SWITCHED OFF, and only where the buy ticket is on (MEMBER_APP_BUY): MEMBER_APP_LAST_LEG
 * set to 0, false, no or off keeps it off.
 *
 * THE NUMBERS ARE INTEGERS, as everywhere on the member path: micro-dollars, milli-contracts,
 * whole cents. THE RECORD is the buy's own line (member-buys.jsonl) with the ticket it covers.
 */

import { MICRO_PER_CENT, MILLI_PER_CONTRACT, divInt, mulDiv } from "./exactDecimal";
import { winnerClubOf, type MemberParlayLeg } from "./memberApp";
import { quoteBuy, type BuyQuote, type BuyQuoteResult, type MemberBuyRecord } from "./memberBuy";
import type { VenueLevel } from "./memberSale";
import { contractHundredths } from "./types";
import type { RawOutcomeMarket } from "./venueMarkets";

export const MEMBER_LAST_LEG_ENV = "MEMBER_APP_LAST_LEG";

/** On unless the setting says off. */
export function memberLastLegFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|false|no|off)$/i.test((env[MEMBER_LAST_LEG_ENV] ?? "").trim());
}

/** the leagues whose full-game winner markets cannot end level; anywhere else the page says a level game pays neither side */
const NO_LEVEL_GAME = new Set(["nba", "nhl", "mlb"]);
export const gameCanEndLevel = (league: string | null | undefined): boolean => !NO_LEVEL_GAME.has((league ?? "").toLowerCase());

export type LastLegCheck = { ok: true; leg: MemberParlayLeg; index: number } | { ok: false; why: "not_last_leg" | "leg_void" | "leg_unplaced" };

/** The one pick still open on a ticket whose other picks have all won. */
export function lastLegOf(legs: readonly MemberParlayLeg[] | undefined): LastLegCheck {
  const all = legs ?? [];
  if (all.length < 2 || all.some((l) => l.state === "lost")) return { ok: false, why: "not_last_leg" };
  if (all.some((l) => l.state === "void")) return { ok: false, why: "leg_void" };
  const open = all.map((leg, index) => ({ leg, index })).filter((x) => x.leg.state === "pending" || x.leg.state === "live");
  if (open.length !== 1) return { ok: false, why: "not_last_leg" };
  if (!open[0].leg.marketId) return { ok: false, why: "leg_unplaced" };
  return { ok: true, ...open[0] };
}

const eventKeyOf = (m: RawOutcomeMarket): string => (m.event_id ?? m.grouping_id?.split(":")[0] ?? "").trim();
const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase() && a.trim() !== "";

/**
 * The other club's winner market in the same game: the same event on the venue (and the same
 * grouping where the venue gives one), the other role, the two clubs in each other's place, the
 * same start. Null when the venue lists none, or more
 * than one (which of them is the game's own is not guessed).
 */
export function opponentMarketOf(leg: RawOutcomeMarket, listings: readonly RawOutcomeMarket[]): RawOutcomeMarket | null {
  const ours = winnerClubOf(leg);
  const event = eventKeyOf(leg);
  if (!ours || !event || !ours.opponent) return null;
  const legStart = leg.event_start ? Date.parse(leg.event_start) : NaN;
  const hits = listings.filter((m) => {
    if (m.market_id === leg.market_id || eventKeyOf(m) !== event) return false;
    // the venue groups a game's two winner markets; a winner of another span of the same game (a half, a period) is not the game's own
    if (leg.grouping_id && m.grouping_id && leg.grouping_id !== m.grouping_id) return false;
    const theirs = winnerClubOf(m);
    if (!theirs || theirs.side === ours.side) return false;
    if (!sameName(theirs.name, ours.opponent) || !sameName(theirs.opponent, ours.name)) return false;
    const start = m.event_start ? Date.parse(m.event_start) : NaN;
    return Number.isFinite(legStart) && Number.isFinite(start) && start === legStart;
  });
  return hits.length === 1 ? hits[0] : null;
}

/**
 * The most venue contracts of the other club a cover may still buy: one for each dollar the
 * ticket pays, less what the member already holds of that club (a fraction held counts as one).
 */
export function coverCapVenueContracts(ticketPayoutCents: number, coverMaxPriceMicro: number, heldVenueMilli: number): number {
  const whole = mulDiv(ticketPayoutCents, MICRO_PER_CENT, coverMaxPriceMicro, "down");
  return Math.max(0, whole - divInt(Math.max(0, heldVenueMilli), MILLI_PER_CONTRACT, "up"));
}

export interface CoverQuote extends BuyQuote {
  /** the buy covers every dollar the ticket pays: the ticket's two ends are then the same, less the cost */
  full: boolean;
}

export type CoverQuoteResult = { ok: true; quote: CoverQuote } | Exclude<BuyQuoteResult, { ok: true }>;

/**
 * What the amount named buys of the other club, never more than `capVenueContracts`: the buy
 * ticket's own quote (the most whole contracts with contracts x limit inside the amount) on the
 * offers cut off at the cap.
 */
export function quoteCover(asks: VenueLevel[], spendCents: number, maxPriceMicro: number, capVenueContracts: number): CoverQuoteResult {
  let left = Math.max(0, Math.floor(capVenueContracts)) * MILLI_PER_CONTRACT;
  const within: VenueLevel[] = [];
  for (const l of [...asks].sort((a, b) => a.priceMicro - b.priceMicro)) {
    if (left <= 0) break;
    const q = Math.min(left, l.quantityMilli);
    within.push({ priceMicro: l.priceMicro, quantityMilli: q });
    left -= q;
  }
  const q = quoteBuy(within, spendCents, maxPriceMicro);
  if (!q.ok) return q;
  const full = q.quote.venueContracts >= Math.floor(capVenueContracts);
  // the offers were cut at the cap: running out of them there is the cap, not the venue's depth
  return { ok: true, quote: { ...q.quote, depthLimited: full ? false : q.quote.depthLimited, full } };
}

/** What a buy's line carries when it covers a ticket's last leg. */
export interface MemberCoverOf {
  /** the venue's market id of the combination ticket */
  comboMarketId: string;
  /** the ticket as the page names it: its picks */
  combo: string;
  /** the pick left open, by its club */
  leg: string;
  /** the order was placed by the stake back the member had set on the ticket (memberRules.ts), not by a tap: which rule, and when it was set */
  rule?: { id: string; setAt: string };
}

/** One ticket's cover as the member holds it now. Contracts in our $1 units; money in cents. */
export interface HeldCover {
  /** the other club, as the venue names it */
  side: string;
  contracts: number;
  /** what those contracts cost, cents, from the buys' own fills */
  costCents: number;
  /** what they pay if the other club wins, cents */
  payoutCents: number;
  /** the game can end level, and then neither the ticket nor these contracts pay */
  canEndLevel: boolean;
}

interface CoverBought {
  side: string;
  league: string;
  hundredths: number;
  costCents: number;
}

/** The covers this member bought, by ticket then by the other club's market: contracts (hundredths of ours), cost, the club and its league. */
export function coverBuysOf(records: readonly MemberBuyRecord[], holder: string): Map<string, Map<string, CoverBought>> {
  const out = new Map<string, Map<string, CoverBought>>();
  for (const r of records) {
    if (r.holder !== holder || !r.cover) continue;
    const byMarket = out.get(r.cover.comboMarketId) ?? new Map<string, CoverBought>();
    const sum = byMarket.get(r.marketId) ?? { side: r.side, league: r.league, hundredths: 0, costCents: 0 };
    sum.hundredths += contractHundredths(r.boughtContracts);
    sum.costCents += r.costCents;
    byMarket.set(r.marketId, sum);
    out.set(r.cover.comboMarketId, byMarket);
  }
  return out;
}

/**
 * Which of the member's positions are covers of tickets they still hold. A cover counts only
 * while the other club's contracts are in the account: what was bought and since closed on the
 * venue covers nothing. `held` is the position on each market now, hundredths of our contracts;
 * what one position covers is shared out ticket by ticket, never counted twice.
 */
export function heldCovers(bought: ReturnType<typeof coverBuysOf>, liveTickets: readonly string[], held: ReadonlyMap<string, number>): { byTicket: Map<string, HeldCover>; covered: Map<string, number> } {
  const byTicket = new Map<string, HeldCover>();
  const covered = new Map<string, number>();
  for (const ticket of liveTickets) {
    for (const [marketId, b] of bought.get(ticket) ?? []) {
      const free = (held.get(marketId) ?? 0) - (covered.get(marketId) ?? 0);
      const h = Math.min(free, b.hundredths);
      if (h < 100 || byTicket.has(ticket)) continue;
      covered.set(marketId, (covered.get(marketId) ?? 0) + h);
      // each of our contracts pays $1: hundredths of a contract are cents of payout; the cost is the buys' own, in proportion when part was closed
      byTicket.set(ticket, { side: b.side, contracts: h / 100, costCents: h === b.hundredths ? b.costCents : mulDiv(b.costCents, h, b.hundredths, "up"), payoutCents: h, canEndLevel: gameCanEndLevel(b.league) });
    }
  }
  return { byTicket, covered };
}
