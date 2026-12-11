/**
 * The demo's figures: a venue's own positions page, with Lock in on every row in three sizes
 * and two rules a holder can set on it, stake back and a stop loss.
 *
 * A position is a count of $1 shares of one outcome of a game, held on one of the three
 * venues (its home). It is simulated: the pick, the size and the price it was bought at come
 * from the game's id, never from how the game prices. What is real is what it is worth now.
 * Every amount is for the whole position, from the books as they were read:
 *
 *   VALUE        what the home venue's bids pay for all of it now, level by level, its fee out.
 *   LOCK         cash on part of the position, and the rest left riding: the lock the regulated
 *                lane has (sportsVenues/lockMath.ts), in its three sizes. Max upside is two
 *                fifths of the position, Balanced three fifths, Max floor four fifths. For
 *                that part the cash is the most of two things. What the home venue's bids
 *                pay for it, paid now. Or its payout ($1 a share) less what the same count
 *                of every other outcome costs today, each share from whichever venue asks
 *                least with its fee in: that is paid when the game settles, whichever
 *                outcome it settles on, and it is the lock only when it is at least $1
 *                above the first. The cash is the holder's win or lose; the shares left
 *                pay $1 each on top if the pick wins. No size locks all of it.
 *   STAKE BACK   the price at which closing four fifths of the position or less on the home
 *                venue returns everything it cost, and, when the home bids do that now, what
 *                comes out and what the rest still pays if the pick wins.
 *   STOP LOSS    three levels: the prices at which the whole position, closed on the home
 *                venue, is worth two thirds, a half and a third of what it cost; about what
 *                comes back at each; and whether the home bid is at or under it now. A level
 *                is a price, not a promise: what a stop pays is the value at the read it ran.
 *
 * The two rules are the engine's own (sportsVenues/standing.ts), worked out here from the home
 * book so that this service imports nothing of the regulated lanes. A rule's level is a whole
 * cent from 5 to 95: outside that the result is all but known.
 *
 * The page sets and runs the rules itself, in the reader's browser, against these figures as
 * each read brings them. Nothing is kept here of what a reader set.
 *
 * Which games: on two of the three venues or more, and a whole set (fullSet.ts): a game whose
 * outcomes are not every way it can end has no lock, so it is no position here. Which rows: at
 * most ten a venue, better known leagues first and the soonest game first, no more than four
 * from one league. The order never looks at a price.
 *
 * What goes out is the row and these amounts. No book, no level of a book, what the other side
 * cost, how many venues were read, how many shares a lock or a rule closes, or any venue but the
 * home one.
 *
 * Money is whole cents: a value is rounded down and a cost is rounded up.
 */

import { allInAskCents, allInBidCents } from "./fees";
import { notAFullSet } from "./fullSet";
import { VENUES, VENUE_SHORT, type GameRow, type OutcomeBook, type OutcomeRow, type Snapshot, type Venue } from "./types";

/** the sizes a position can have, in $1 shares, largest first */
export const DEMO_SIZES = [2_000, 1_000, 500, 200, 100, 50] as const;
/** the size a position's id names: one of these, by its hash. A thinner home book steps it down DEMO_SIZES. */
export const DEMO_WANTED = [500, 1_000, 2_000, 1_000, 500, 200] as const;
/** the most positions shown for one home venue */
export const DEMO_MAX_POSITIONS = 10;
/** and the most of them from one league */
export const DEMO_MAX_PER_LEAGUE = 4;
/** the sizes of a lock, least cash and most left riding first, and the share of the position each takes out, percent: the regulated lane's own three */
export type DemoLockSize = "upside" | "balanced" | "floor";
export const DEMO_LOCK_SIZES: readonly DemoLockSize[] = ["upside", "balanced", "floor"];
export const DEMO_LOCK_SHARE: Record<DemoLockSize, number> = { upside: 40, balanced: 60, floor: 80 };
/** the cash paid at settlement is the one shown when it is at least this far above what the home venue pays now for the same part */
export const DEMO_MIN_GAIN_CENTS = 100;
/** a position is one whose pick is priced inside these, in cents: a 1¢ or 99¢ pick is not a position anyone locks */
export const DEMO_PRICE_MIN_CENTS = 10;
export const DEMO_PRICE_MAX_CENTS = 90;
/** stake back runs at the first price where closing this share of the position or less returns the stake, percent */
export const DEMO_BACK_MOST_PERCENT = 80;
/** the stop levels on offer: the share of the stake the whole position is worth at each, percent, nearest first */
export const DEMO_STOP_PERCENTS = [67, 50, 33] as const;
/** a rule's level is a price inside these, whole cents; a position once shown stays a position while its price is inside them */
export const DEMO_RULE_MIN_CENTS = 5;
export const DEMO_RULE_MAX_CENTS = 95;

/** One size of lock on a position. */
export interface DemoLock {
  size: DemoLockSize;
  /** what the part taken out pays, win or lose */
  cashCents: number;
  /** when that is paid: now, or when the game settles */
  paid: "now" | "settled";
  /** the cash less what the home venue pays now for the same part; 0 when that is the cash */
  moreCents: number;
  /** what the part left riding pays on top if the pick wins */
  rideCents: number;
}
/** Stake back on a position. */
export interface DemoBack {
  /** the home price, whole cents, at or over which it runs */
  atCents: number;
  /** when the home bids do it now: what comes out (the stake or a little more), and what the rest pays if the pick wins */
  now: { cashCents: number; rideCents: number } | null;
}
/** One stop level on a position. */
export interface DemoStop {
  /** the home price, whole cents, at or under which it runs */
  atCents: number;
  /** what closing the whole position at that price pays, its fee out: about, since a price can pass the level */
  aboutCents: number;
  /** the home bid is at or under the level on this read */
  hit: boolean;
}

export interface DemoPosition {
  id: string;
  /** the outcome held */
  pick: string;
  /** the game: "Knicks vs Celtics" */
  game: string;
  competition: string;
  startsAt: string;
  shares: number;
  /** what a share was bought at, whole cents. Simulated. */
  entryCents: number;
  /** the home venue's price of the pick now, cents: the middle of its best bid and ask, or the bid alone */
  nowCents: number;
  /** shares × the entry price */
  stakeCents: number;
  /** shares × $1: what the position pays when its outcome wins */
  payoutCents: number;
  /** what closing the whole position on the home venue pays now, its fee out */
  valueCents: number;
  /** the lock in each size, in the order of DEMO_LOCK_SIZES */
  locks: DemoLock[];
  /** null when no price inside the range returns the stake */
  back: DemoBack | null;
  /** nearest level first; none when every level is under the range */
  stops: DemoStop[];
}

export interface DemoHome {
  venue: Venue;
  name: string;
  positions: DemoPosition[];
}

export interface DemoPayload {
  /** when the books were read; null before the first read */
  at: string | null;
  homes: DemoHome[];
}

/** What a position was given when it was first seen, so its size and entry price do not move with the market. */
export interface DemoHeld {
  eventId: string;
  shares: number;
  entryCents: number;
}
export type DemoMemo = Map<string, DemoHeld>;

const EPS = 1e-9;

/** FNV-1a: a small number from a string, the same every time */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const crossed = (b: OutcomeBook): boolean => Boolean(b.bids[0] && b.asks[0] && b.bids[0].price >= b.asks[0].price);
const bookOn = (o: OutcomeRow, venue: Venue): OutcomeBook | null => o.quotes.find((q) => q.venue === venue)?.book ?? null;
const isDraw = (o: OutcomeRow): boolean => o.side === "DRAW" || /^(draw|tie)$/i.test(o.name.trim());

/** What the home bids pay for `shares`, best level first, the fee out of each level. */
export function closeAtHome(book: OutcomeBook | null, venue: Venue, shares: number): { filled: number; cents: number } {
  if (!book || crossed(book)) return { filled: 0, cents: 0 };
  let left = shares;
  let cents = 0;
  for (const l of book.bids) {
    if (left <= EPS) break;
    const take = Math.min(left, l.size);
    cents += take * allInBidCents(venue, l.price);
    left -= take;
  }
  return { filled: shares - left, cents };
}

/** What `shares` of one outcome cost, each share from whichever venue asks least with its fee in; null when that many are not on offer. */
export function cheapestAcross(outcome: OutcomeRow, shares: number): number | null {
  const offers: { allIn: number; size: number }[] = [];
  for (const q of outcome.quotes) {
    if (!q.book || crossed(q.book)) continue;
    for (const l of q.book.asks) offers.push({ allIn: allInAskCents(q.venue, l.price), size: l.size });
  }
  offers.sort((a, b) => a.allIn - b.allIn);
  let left = shares;
  let cents = 0;
  for (const o of offers) {
    if (left <= EPS) break;
    const take = Math.min(left, o.size);
    cents += take * o.allIn;
    left -= take;
  }
  return left > EPS ? null : cents;
}

/** The lowest whole-cent price on `venue` at which closing `most` shares, its fee out, returns `stakeCents`; null when none inside the range does. */
export function backLevel(venue: Venue, stakeCents: number, most: number): number | null {
  if (most < 1) return null;
  for (let c = DEMO_RULE_MIN_CENTS; c <= DEMO_RULE_MAX_CENTS; c += 1) if (most * allInBidCents(venue, c / 100) >= stakeCents - EPS) return c;
  return null;
}

/** The fewest whole shares the home bids take, best level first, whose pay with the fee out is `stakeCents` or more; null when `most` shares do not return it. */
export function fewestToReturn(book: OutcomeBook | null, venue: Venue, stakeCents: number, most: number): { shares: number; cents: number } | null {
  if (!book || crossed(book)) return null;
  let shares = 0;
  let cents = 0;
  for (const l of book.bids) {
    const room = Math.min(Math.floor(l.size + EPS), most - shares);
    if (most - shares <= 0) break;
    const each = allInBidCents(venue, l.price);
    if (room <= 0 || !(each > 0)) continue;
    const need = Math.ceil((stakeCents - cents) / each - EPS);
    if (need <= room) return { shares: shares + need, cents: Math.floor(cents + need * each + EPS) };
    shares += room;
    cents += room * each;
  }
  return null;
}

/** The highest whole-cent price on `venue` at which a share, closed with the fee out, is worth `percent` of `entryCents` or less; null when it is under the range. */
export function stopLevel(venue: Venue, entryCents: number, percent: number): number | null {
  for (let c = DEMO_RULE_MAX_CENTS; c >= DEMO_RULE_MIN_CENTS; c -= 1) if (allInBidCents(venue, c / 100) <= (entryCents * percent) / 100 + EPS) return c;
  return null;
}

export interface DemoQuote {
  /** what closing all of it at home pays, fee out; null when the home book does not take all of it */
  valueCents: number | null;
  /** the payout less what the other outcomes cost; null when they are not all on offer, or cost the payout or more */
  lockCents: number | null;
}

/** The two amounts for `shares` of one outcome held on `home`. The game is taken to be a whole set: the caller checks. */
export function quoteOf(game: GameRow, pickIndex: number, home: Venue, shares: number): DemoQuote {
  const close = closeAtHome(bookOn(game.outcomes[pickIndex], home), home, shares);
  const valueCents = close.filled >= shares - EPS ? Math.floor(close.cents + EPS) : null;
  let cover: number | null = 0;
  for (const [j, other] of game.outcomes.entries()) {
    if (j === pickIndex) continue;
    const leg = cheapestAcross(other, shares);
    if (leg === null) {
      cover = null;
      break;
    }
    cover += leg;
  }
  const payoutCents = shares * 100;
  const coverCents = cover === null ? null : Math.ceil(cover - EPS);
  return { valueCents, lockCents: coverCents === null || coverCents >= payoutCents ? null : payoutCents - coverCents };
}

function gameName(game: GameRow): string {
  const teams = game.outcomes.filter((o) => !isDraw(o)).map((o) => o.name);
  return teams.length === 2 ? `${teams[0]} vs ${teams[1]}` : game.name;
}

/**
 * The price a share was bought at, from where the pick stands when the position is first seen.
 * One in three was bought well under it (55% to 72% of it): a position that has run, where
 * stake back has room. The rest a few cents from it, four in five below.
 */
function entryOf(h: number, nowCents: number): number {
  if ((h >>> 20) % 3 === 0) return Math.min(97, Math.max(3, Math.round((nowCents * (55 + ((h >>> 24) % 18))) / 100)));
  const step = 2 + ((h >>> 16) % 9);
  const above = (h >>> 12) % 5 === 0;
  const entry = Math.round(above ? nowCents + 1 + (step % 5) : nowCents - step);
  return Math.min(97, Math.max(3, entry));
}

function positionOf(game: GameRow, home: Venue, memo?: DemoMemo): DemoPosition | null {
  const venues = VENUES.filter((v) => game.outcomes.some((o) => bookOn(o, v)));
  if (venues.length < 2 || !venues.includes(home) || notAFullSet(game) !== null) return null;
  // the outcomes this venue would show as a position with a price: a bid, and a book that is not crossed
  const held = game.outcomes.map((o, i) => ({ i, book: bookOn(o, home) })).filter((x): x is { i: number; book: OutcomeBook } => x.book !== null && x.book.bids.length > 0 && !crossed(x.book));
  if (!held.length) return null;
  const h = hash(`${game.eventId}|${home}`);
  const pick = held[h % held.length];
  const bid = pick.book.bids[0].price;
  const ask = pick.book.asks[0]?.price;
  const nowCents = Math.round((ask === undefined ? bid : (bid + ask) / 2) * 1000) / 10;
  const id = `${home}:${game.eventId}:${pick.i}`;
  const was = memo?.get(id);
  // a position once shown stays one while a rule could still run on it
  if (nowCents < (was ? DEMO_RULE_MIN_CENTS : DEMO_PRICE_MIN_CENTS) || nowCents > (was ? DEMO_RULE_MAX_CENTS : DEMO_PRICE_MAX_CENTS)) return null;

  // the size it was given when first seen, while the home book still closes all of it; else the
  // largest size at or under the one its id names that the home book closes
  const wanted = DEMO_WANTED[(h >>> 8) % DEMO_WANTED.length];
  const sizes = [...(was ? [was.shares] : []), ...DEMO_SIZES.filter((s) => s <= (was?.shares ?? wanted))];
  let shares = 0;
  let quote: DemoQuote | null = null;
  for (const s of sizes) {
    const q = quoteOf(game, pick.i, home, s);
    if (q.valueCents === null) continue;
    shares = s;
    quote = q;
    break;
  }
  if (!quote || quote.valueCents === null) return null;
  const entryCents = was?.entryCents ?? entryOf(h, nowCents);
  memo?.set(id, { eventId: game.eventId, shares, entryCents });

  // each size: its part closed at home, paid now, unless what it locks at settlement is worth the wait
  const locks: DemoLock[] = [];
  for (const size of DEMO_LOCK_SIZES) {
    const part = Math.floor((shares * DEMO_LOCK_SHARE[size]) / 100);
    const q = part >= 1 ? quoteOf(game, pick.i, home, part) : null;
    if (!q || q.valueCents === null) return null;
    const more = q.lockCents === null ? null : q.lockCents - q.valueCents;
    const settled = more !== null && more >= DEMO_MIN_GAIN_CENTS;
    locks.push({ size, cashCents: settled ? (q.lockCents as number) : q.valueCents, paid: settled ? "settled" : "now", moreCents: settled ? (more as number) : 0, rideCents: (shares - part) * 100 });
  }

  const stakeCents = shares * entryCents;
  const most = Math.floor((shares * DEMO_BACK_MOST_PERCENT) / 100);
  const backAt = backLevel(home, stakeCents, most);
  const fewest = backAt === null ? null : fewestToReturn(pick.book, home, stakeCents, most);
  const stops: DemoStop[] = [];
  for (const percent of DEMO_STOP_PERCENTS) {
    const atCents = stopLevel(home, entryCents, percent);
    if (atCents === null || stops.some((x) => x.atCents === atCents)) continue;
    stops.push({ atCents, aboutCents: Math.floor(shares * allInBidCents(home, atCents / 100) + EPS), hit: bid * 100 <= atCents + EPS });
  }
  return {
    id,
    pick: game.outcomes[pick.i].name,
    game: gameName(game),
    competition: game.competition,
    startsAt: game.startsAt,
    shares,
    entryCents,
    nowCents,
    stakeCents,
    payoutCents: shares * 100,
    valueCents: quote.valueCents,
    locks,
    back: backAt === null ? null : { atCents: backAt, now: fewest ? { cashCents: fewest.cents, rideCents: (shares - fewest.shares) * 100 } : null },
    stops,
  };
}

/** Where a league stands in the list: the ones a reader knows first. Never a price. */
const LEAGUE_ORDER: RegExp[] = [
  /^(nba|nfl|nhl|mlb)$/i,
  /premier league|champions league|la liga|serie a|bundesliga|ligue 1|^mls$/i,
  /^(atp|wta)\b/i,
  /ncaa|college/i,
  /uefa|fifa|world cup|copa|euro/i,
];
const LOWER_TIER = /challenger|itf|futures|qualif/i;
export function leagueRank(competition: string): number {
  if (LOWER_TIER.test(competition)) return LEAGUE_ORDER.length + 1;
  const i = LEAGUE_ORDER.findIndex((r) => r.test(competition.trim()));
  return i < 0 ? LEAGUE_ORDER.length : i;
}

/** At most ten: in order, no more than four from one league; then, if there is room, the rest in order. */
function shown(positions: DemoPosition[]): DemoPosition[] {
  const taken: DemoPosition[] = [];
  const perLeague = new Map<string, number>();
  for (const p of positions) {
    if (taken.length >= DEMO_MAX_POSITIONS) break;
    const n = perLeague.get(p.competition) ?? 0;
    if (n >= DEMO_MAX_PER_LEAGUE) continue;
    perLeague.set(p.competition, n + 1);
    taken.push(p);
  }
  for (const p of positions) {
    if (taken.length >= DEMO_MAX_POSITIONS) break;
    if (!taken.includes(p)) taken.push(p);
  }
  return positions.filter((p) => taken.includes(p));
}

/**
 * `memo` is kept by the caller from one read to the next: a position keeps the size and the
 * entry price it was first given. Without it every read stands alone.
 */
export function buildDemo(s: Snapshot | null, memo?: DemoMemo): DemoPayload {
  const games = s ? [...s.games].sort((a, b) => leagueRank(a.competition) - leagueRank(b.competition) || a.startsAt.localeCompare(b.startsAt) || a.eventId.localeCompare(b.eventId)) : [];
  const homes: DemoHome[] = VENUES.map((venue) => {
    const all = games.map((g) => positionOf(g, venue, memo)).filter((p): p is DemoPosition => p !== null);
    return { venue, name: VENUE_SHORT[venue], positions: shown(all) };
  });
  if (memo && s) {
    const live = new Set(s.games.map((g) => g.eventId));
    for (const [id, held] of [...memo]) if (!live.has(held.eventId)) memo.delete(id);
  }
  return { at: s?.at ?? null, homes };
}
