/**
 * The on-chain venues, side by side: the same game's winner market on Polymarket International,
 * SX Bet and Limitless, read through the aggregation partner's signed API and book stream.
 * Read only: discovery and books. Nothing here can place an order.
 *
 * This lane is kept apart from the regulated one: it imports the partner's client and the fee
 * arithmetic, and nothing else, and nothing in the regulated lane imports it.
 *
 * Units, the same for every venue once a book is read: an outcome "pays $1 when it wins", a
 * price is the cost of that $1 as a decimal in [0, 1], a size is a count of those $1 shares.
 * Polymarket and Limitless publish their books that way already. SX Bet does not: its book is
 * offers of stake at odds, one book for both outcomes (books.ts turns it into the same shape).
 */

export const VENUES = ["polymarket", "sx_bet", "limitless"] as const;
export type Venue = (typeof VENUES)[number];
export const VENUE_NAME: Record<Venue, string> = { polymarket: "Polymarket International", sx_bet: "SX Bet", limitless: "Limitless" };
export const VENUE_SHORT: Record<Venue, string> = { polymarket: "Polymarket", sx_bet: "SX Bet", limitless: "Limitless" };
/** the partner's name for each venue on a listing and on the stream */
export const FEED_VENUE: Record<Venue, string> = { polymarket: "POLYMARKET", sx_bet: "SX_BET", limitless: "LIMITLESS" };
export const byVenue = <T>(make: (v: Venue) => T): Record<Venue, T> => Object.fromEntries(VENUES.map((v) => [v, make(v)])) as Record<Venue, T>;

export interface Level {
  /** the cost of $1 paid when the outcome wins, in [0, 1] */
  price: number;
  /** $1 shares at that price */
  size: number;
}

/** One outcome's book on one venue, best level first on both sides. */
export interface OutcomeBook {
  bids: Level[];
  asks: Level[];
  /** how old the venue's own stamp was when the frame was sent, ms; null when the venue gave none */
  ageMs: number | null;
  status?: string;
}

export interface VenueQuote {
  venue: Venue;
  /** the venue's own id for this outcome: a token id, a market hash and outcome, a slug and token */
  id: string;
  /** the partner's word on whether an order can be sent on it today; null when it does not say */
  executable: boolean | null;
  /** how the listing was tied to the game: by the partner's mapping, or here by team names and start time */
  matchedBy: "feed" | "names";
  book: OutcomeBook | null;
  /** why there is no book, in the stream's words */
  error?: string;
}

export interface OutcomeRow {
  name: string;
  /** HOME, AWAY or DRAW when the feed says */
  side: string | null;
  quotes: VenueQuote[];
}

export interface GameRow {
  eventId: string;
  name: string;
  competitionId: string;
  competition: string;
  sport: string;
  startsAt: string;
  status: string;
  marketTitle: string;
  /**
   * True when the market read has no draw and one of the venues lists a draw for this game
   * apart from it: the outcomes here are then not every way the game can end, and holding one
   * of each is not a sure payout. Prices are still shown; no cover is worked out.
   */
  drawApart?: boolean;
  outcomes: OutcomeRow[];
}

export interface Coverage {
  competitionId: string;
  competition: string;
  sport: string;
  /** games inside the horizon whose markets have been read */
  events: number;
  /** of those, events whose winner market was found */
  withWinner: number;
  /** winner markets listed on each venue */
  on: Record<Venue, number>;
  /** listed on two of the three or more */
  onTwo: number;
  onThree: number;
}

/** One answer of the partner's, as it was received: what its own support asks for when a list comes back empty. */
export interface RawAnswer {
  /** the address asked, with its query; the key and the signature travel in headers and are not in it */
  url: string;
  status: number;
  contentType: string | null;
  /** the header the partner can trace the request by, as "name: value"; null when the answer carried none */
  requestId: string | null;
  /** the length of the whole body */
  bytes: number;
  /** the body as received, its first characters only (KEPT_BODY_CHARS) */
  body: string;
}

/** Catalog reads, one after another, whose competition list came back missing or empty. */
export interface EmptyCatalogRun {
  /** how many reads */
  reads: number;
  firstAt: string;
  lastAt: string;
  /** the first read after them that listed a competition; null while none has */
  backAt: string | null;
  /** of the last of them: whether the answer carried a list at all, the names of its fields, and how many sports were listed beside it */
  listed: boolean;
  fields: string[];
  sports: number;
  /** the last of those answers as received; null when it could not be kept */
  answer: RawAnswer | null;
}

export interface FeedHealth {
  /** the key's capabilities as the partner reports them */
  capabilities: string[];
  discoveredAt: string | null;
  discoveryMs: number | null;
  /** what the last discovery could not read, in words */
  notes: string[];
  competitions: number;
  /**
   * What the partner's competition list answered on this read: how many sports it listed
   * beside it, whether the answer carried a list of competitions at all, and the names of the
   * fields it did carry. Absent when the read stopped before the list was asked for.
   */
  catalog?: { sports: number; competitionsListed: boolean; fields: string[] };
  /** the last run of catalog reads that came back without a competition, kept after the list is back; absent when none has since this service started */
  emptyCatalog?: EmptyCatalogRun | null;
  /** the last catalog read that found a game inside the window; null when none has since this service's first read */
  gamesLastSeenAt?: string | null;
  /** this service's first catalog read: how far back "none since" reaches */
  readingSince?: string | null;
  /** the request limits as the partner's answers state them: its rate-limit headers, as sent */
  partnerLimits?: Record<string, string>;
  /** the partner asked for fewer requests (a 429): no catalog read starts before this */
  restingUntil?: string | null;
  eventsInHorizon: number;
  /** of those, games whose markets have been read */
  eventsRead: number;
  /** of those, games still to read: a pass reads a bounded number */
  eventsPending: number;
  /** the most games the board holds, as this service is set */
  boardCap?: number;
  /** games one of the three lists that were left off the board because its cap was reached */
  eventsOverCap: number;
  /** of those, games on two or more of the venues: they take their places first, so this is above zero only when they alone exceed the cap */
  comparableOverCap: number;
  /**
   * `source`: whose list was read. The partner's alone, the venue's own public one alone (the
   * partner refuses its list to the key), or both: the venue's list for every market it carries
   * and the partner's for the rest.
   */
  limitless: {
    state: "listed" | "refused" | "failed" | "not_read";
    markets: number;
    sports: number;
    matched: number;
    detail?: string;
    source?: "partner" | "venue" | "both";
    /** the partner's list is asked with a key of its own, not the feed's key */
    ownKey?: true;
    /** single winner markets whose two sides the venue names in a field (its own public list: NBA, NFL and UFC on 21 November 2026), and how many outcomes were tied from them: two a game */
    sided?: { markets: number; matched: number };
    /** when both lists were read: what the partner's list carries that the venue's does not, and how many outcomes were tied from it */
    partnerOnly?: { markets: number; sports: number; matched: number };
    /** a few of those sports markets, each with its outcomes as the partner names them, the ones not tied first. For checking the pairing. */
    partnerOnlySample?: string[];
    /** sports markets whose game starts inside this page's window, by the start the list names; absent when the list names none */
    startsInWindow?: number;
    /** of those, tied to an outcome of a game here */
    matchedInWindow?: number;
    /**
     * A few markets left over whose game starts inside the window, soonest first, each with what
     * the catalog has at that time: games read (name and outcomes), games listed whether read or
     * not whose name shares a word with it, and the competitions playing then. For checking the pairing.
     */
    unmatchedSample?: { game: string; startsAt: string; gamesStartingThen: number; sample: string[]; listedStartingThen: number; listedAlike: string[]; competitionsThen: string[] }[];
  };
  books: { asked: number; read: number; empty: number; errors: Record<string, number>; ms: number | null; byVenue?: Record<Venue, VenueBooks> };
  /** what the catalog looked like, in counts: for checking this page's reading of it against the real feed */
  diagnostics?: FeedDiagnostics;
}

export interface VenueBooks {
  asked: number;
  read: number;
  empty: number;
  errors: Record<string, number>;
}

/** One market of a game that could be its winner market, as the feed gave it. */
export interface WinnerShape {
  title: string;
  type: string | null;
  key: string | null;
  /** the part of the game it is on, by the feed ("QUARTER 1-1"); null for the whole game */
  period: string | null;
  outcomes: number;
  /** the feed's side of each outcome (HOME, AWAY, DRAW) where it gives one */
  sides: (string | null)[];
  /** each outcome's name as the feed gives it */
  names: string[];
  /** which of this page's three venues it carries, by the feed's own names */
  venues: string[];
}

export interface FeedDiagnostics {
  /** games whose markets were read */
  games: number;
  /** games on which each of this page's three venues is named on any market at all; no other venue of the feed is counted or shown */
  gamesByVenue: Record<string, number>;
  /** games on which two or more of this page's three venues are named, on any market */
  gamesNamingTwo: number;
  /** outcome listings by the feed's own venue name, over every market of those games */
  listingsByVenue: Record<string, number>;
  /** the field names of one listing of each venue */
  listingKeys: Record<string, string[]>;
  /** markets by venue, then by the feed's type ("none" when it gives none), the part of the game when it is not the whole, and the number of outcomes */
  marketsByVenueAndType: Record<string, Record<string, number>>;
  /** up to two titles for each venue and type */
  sampleTitles: Record<string, Record<string, string[]>>;
  winner: {
    /** games with no market that reads as a full-game winner market */
    none: number;
    one: number;
    several: number;
    /** games where the three venues' listings sit in different winner markets, so one market does not carry them all */
    split: number;
    /** of the split ones: a venue was brought into the chosen market, outcome by outcome, by team name */
    joined: number;
    /** of the split ones: a venue could not be brought in (not plainly the same bet, or the names did not pair) */
    apart: number;
  };
  /** games where one of the three venues is named only on markets this page does not read as the winner market */
  gamesWithVenueOffWinner: number;
  /**
   * A few games of each kind (a venue left apart, a venue off the winner market, a venue joined):
   * the chosen winner market first, then the others carrying one of the three, and up to three
   * markets not read as a winner market that carry a venue the chosen one lacks.
   */
  examples: { kind: "apart" | "off" | "joined"; game: string; competition: string; markets: WinnerShape[]; others: WinnerShape[] }[];
}

export interface Snapshot {
  at: string;
  games: GameRow[];
  coverage: Coverage[];
  /** Limitless sports markets that were found and could not be tied to a game here */
  unmatchedLimitless: string[];
  feed: FeedHealth;
}
