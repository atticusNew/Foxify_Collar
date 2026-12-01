/**
 * The on-chain venues page: the book shapes, the fees, which market of a game is read, how a
 * Limitless market is tied to a game, the board's arithmetic, and the page's key.
 *
 * Nothing here reaches the network: the partner's catalog and stream are stood in for.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AggregatorApiError, streamKey, type LimitlessMarket, type Market, type MarketStream, type SportEvent, type StreamResult } from "../src/eventCollar/crossVenue/aggregatorMarkets";
import { buildBoard } from "../src/onchainVenues/board";
import { DEMO_BACK_MOST_PERCENT, DEMO_LOCK_SHARE, DEMO_LOCK_SIZES, DEMO_MAX_PER_LEAGUE, DEMO_MAX_POSITIONS, DEMO_MIN_GAIN_CENTS, DEMO_SIZES, DEMO_STOP_PERCENTS, backLevel, buildDemo, cheapestAcross, closeAtHome, fewestToReturn, leagueRank, quoteOf, stopLevel, type DemoMemo, type DemoPayload, type DemoPosition } from "../src/onchainVenues/demo";
import { DEMO_DEFAULT_SIZE, DEMO_LOCK_STAGES, DEMO_SIZE_NAMES, DEMO_STAGE_MS, renderOnchainDemoHtml } from "../src/onchainVenues/demoHtml";
import { FINCH_PATH, FINCH_VIEWBOX, LOCKUP_VIEWBOX, MARK_GOLD, WORD_PATH } from "../src/onchainVenues/mark";
import { restingUsd, shareBook, sxOutcomeBook, walk } from "../src/onchainVenues/books";
import { allInAskCents, allInBidCents } from "../src/onchainVenues/fees";
import { notAFullSet } from "../src/onchainVenues/fullSet";
import { OnchainFeed, alikeTeam, drawListedApart, eventShape, isLimitlessSports, joinWinner, pairOutcomes, limitlessGame, parseLimitlessTitle, sameTeam, teamsOf, winnerMarket, type FeedSource } from "../src/onchainVenues/feed";
import { groupToMarkets, readLimitlessPublicGames, readLimitlessPublicSingles, singleToMarket } from "../src/onchainVenues/limitlessPublic";
import { VENUE_FACTS, renderOnchainHtml } from "../src/onchainVenues/html";
import { KEPT_BODY_CHARS, LOGGED_BODY_CHARS, OnchainVenuesService, PAGE_KEY_MIN, keepingAnswerTo, keyMatches, onchainSourceFromEnv } from "../src/onchainVenues/service";
import type { GameRow, Snapshot, Venue } from "../src/onchainVenues/types";

const near = (a: number | null | undefined, b: number, eps = 1e-9): void => assert.ok(typeof a === "number" && Math.abs(a - b) < eps, `${a} is not ${b}`);

// ── books ─────────────────────────────────────────────────────────────────────

test("onchain books: a share book is kept as it is, best first, and a level that cannot be a price or a size is dropped", () => {
  const b = shareBook({ bids: [{ price: 0.41, size: 10 }, { price: 0.43, size: 820 }, { price: 0, size: 5 }], asks: [{ price: 0.505, size: 2000 }, { price: 0.493, size: 10 }, { price: 1, size: 9 }, { price: 0.6, size: 0 }], serverTimestamp: 1_000_500, venueTimestamp: 1_000_000 });
  assert.deepEqual(b.bids, [{ price: 0.43, size: 820 }, { price: 0.41, size: 10 }]);
  assert.deepEqual(b.asks, [{ price: 0.493, size: 10 }, { price: 0.505, size: 2000 }]);
  assert.equal(b.ageMs, 500);
  assert.equal(shareBook({ bids: [], asks: [], serverTimestamp: 5, venueTimestamp: 0 }).ageMs, null, "a venue stamp of 0 means the venue gave no time");
});

test("onchain books: an SX Bet offer backing one outcome is a bid on it and an ask on the other, in $1 shares", () => {
  // A maker backs outcome one at an implied 0.60 with 60 USDC. SX's own taker capacity for that
  // offer is stake × (1 − p) / p = 40 USDC, at a taker price of 0.40, and the pot is 100.
  const raw = { bids: [{ price: 0.6, size: 60 }], asks: [{ price: 0.35, size: 70 }] };
  const makerStake = 60;
  const takerCapacity = (makerStake * (1 - 0.6)) / 0.6;
  near(takerCapacity, 40);

  const two = sxOutcomeBook(raw, "OUTCOME_TWO");
  near(two.asks[0].price, 0.4);
  near(two.asks[0].size, 100);
  near(two.asks[0].price * two.asks[0].size, takerCapacity, 1e-9);
  // the maker backing outcome two at 0.35 with 70 USDC is a bid on outcome two: 200 shares at 0.35
  near(two.bids[0].price, 0.35);
  near(two.bids[0].size, 200);

  const one = sxOutcomeBook(raw, "OUTCOME_ONE");
  near(one.bids[0].price, 0.6);
  near(one.bids[0].size, 100);
  near(one.asks[0].price, 0.65);
  near(one.asks[0].size, 200);
  // one book seen from both sides: a bid on one outcome and the ask it makes on the other add to 1
  near(one.bids[0].price + two.asks[0].price, 1);
  near(one.asks[0].price + two.bids[0].price, 1);
});

test("onchain books: walking a side and the dollars resting near the best price", () => {
  const bids = [{ price: 0.5, size: 400 }, { price: 0.49, size: 400 }, { price: 0.4, size: 1000 }];
  const w = walk(bids, 1000);
  assert.equal(w.filled, 1000);
  near(w.avgPrice, (400 * 0.5 + 400 * 0.49 + 200 * 0.4) / 1000);
  assert.equal(w.worstPrice, 0.4);
  assert.equal(walk(bids, 5000).filled, 1800, "no more than the book holds");
  assert.equal(walk([], 10).avgPrice, null);
  near(restingUsd(bids, 2), 400 * 0.5 + 400 * 0.49);
  assert.equal(restingUsd([], 2), 0);
});

// ── fees ──────────────────────────────────────────────────────────────────────

test("onchain fees: the curve fee on the two share venues, the fee on winnings on SX Bet counted as if the bet wins", () => {
  near(allInAskCents("polymarket", 0.5), 51.25);
  near(allInBidCents("polymarket", 0.5), 48.75);
  near(allInAskCents("limitless", 0.2), 20 + 0.05 * 0.2 * 0.8 * 100);
  // SX Bet: buying at 40 risks 40 to win 60, and 1% of that 60 is 0.6
  near(allInAskCents("sx_bet", 0.4), 40.6);
  // leaving at 60 is a bet on the other outcome at 40, whose profit is 60
  near(allInBidCents("sx_bet", 0.6), 59.4);
});

// ── which market of a game ────────────────────────────────────────────────────

const pm = (tokenId: string) => ({ venue: "POLYMARKET" as const, tokenId, executable: true });
const sx = (marketHash: string, outcome: "OUTCOME_ONE" | "OUTCOME_TWO", executable = true) => ({ venue: "SX_BET" as const, marketHash, outcome, executable });
const kalshi = (ticker: string) => ({ venue: "KALSHI" as const, ticker, side: "YES" as const, bookSide: "BID" as const, executable: true });

test("onchain winner market: the full-game moneyline, never a period, a spread or a prop; the feed's type first, the title when it has none", () => {
  const moneyline: Market = { id: "m1", title: "Moneyline", type: "MONEYLINE", period: null, main: true, outcomes: [{ name: "Royals", side: "AWAY", listings: [pm("1")] }, { name: "Tigers", side: "HOME", listings: [pm("2")] }] };
  const firstHalf: Market = { ...moneyline, id: "m2", period: { unit: "HALF", from: 1, to: 1 } };
  const spread: Market = { ...moneyline, id: "m3", type: "SPREAD", line: "-1.5" };
  const prop: Market = { id: "m4", title: "Anytime scorer", type: "PLAYER_PROP", outcomes: [{ name: "Yes", listings: [] }, { name: "No", listings: [] }] };
  assert.equal(winnerMarket([prop, spread, firstHalf, moneyline])?.id, "m1");
  assert.equal(winnerMarket([prop, spread, firstHalf]), null);

  const three: Market = { id: "m5", title: "Match result", type: "MONEYLINE", outcomes: [{ name: "Belgium", side: "HOME", listings: [] }, { name: "Draw", side: "DRAW", listings: [] }, { name: "Italy", side: "AWAY", listings: [] }] };
  assert.equal(winnerMarket([three])?.id, "m5", "a three-way result is a winner market");
  assert.equal(winnerMarket([{ ...three, outcomes: [...three.outcomes, { name: "Other", listings: [] }] }]), null);

  const untyped: Market = { id: "m6", title: "Royals vs Tigers Moneyline", outcomes: moneyline.outcomes };
  assert.equal(winnerMarket([untyped])?.id, "m6");
  assert.equal(winnerMarket([{ ...untyped, title: "1H Moneyline" }]), null);

  // two that qualify: the one on more of these venues
  const onTwo: Market = { ...moneyline, id: "m7", main: false, outcomes: [{ name: "Royals", listings: [pm("1"), sx("0xAB", "OUTCOME_ONE")] }, { name: "Tigers", listings: [pm("2"), sx("0xAB", "OUTCOME_TWO")] }] };
  assert.equal(winnerMarket([moneyline, onTwo])?.id, "m7");
});

// ── Limitless, tied by its words ──────────────────────────────────────────────

test("onchain Limitless: the title shapes its own list showed, and nothing else", () => {
  assert.deepEqual(parseLimitlessTitle("UEFA NL, Belgium vs Italy: Belgium"), { teams: ["Belgium", "Italy"], pick: "Belgium" });
  assert.deepEqual(parseLimitlessTitle("UEFA NL, Belgium vs Italy: Draw"), { teams: ["Belgium", "Italy"], pick: "Draw" });
  assert.deepEqual(parseLimitlessTitle("FA CUP, Swindon Supermarine vs Winslow United: Swindon Supermarine")?.pick, "Swindon Supermarine");
  assert.equal(parseLimitlessTitle("UEFA NL, Belgium vs Italy: Over 2.5"), null, "a pick that is neither side nor the draw");
  assert.equal(parseLimitlessTitle("Will BTC close above $100k?"), null);
  assert.equal(parseLimitlessTitle("Belgium vs Italy"), null, "no pick: which side Yes pays on is not said");
  assert.deepEqual(limitlessGame("LoL, T1 vs Gen.G"), ["T1", "Gen.G"]);
  assert.equal(limitlessGame("UEFA NL, Belgium vs Italy: Belgium"), null);

  assert.deepEqual(teamsOf("Royals @ Tigers"), ["Royals", "Tigers"]);
  assert.deepEqual(teamsOf("Arsenal FC v Chelsea FC"), ["Arsenal FC", "Chelsea FC"]);
  assert.equal(teamsOf("NBA Champion 2027"), null);

  assert.ok(sameTeam("Detroit Tigers", "Tigers"));
  assert.ok(sameTeam("Arsenal FC", "Arsenal"));
  assert.ok(sameTeam("Atlético Madrid", "Atletico Madrid"));
  assert.ok(!sameTeam("Manchester United", "Manchester City"));
  assert.ok(!sameTeam("FC", "AFC"), "nothing but filler words is no team");
  assert.ok(!sameTeam("T1", "T1 Academy"), "a two-letter word alone ties nothing");
  assert.ok(sameTeam("Bodø/Glimt", "Bodo Glimt"), "a letter that does not come apart into a letter and a mark");

  // a word written longer on one list than the other: not the same words, and alike
  assert.ok(!sameTeam("Stade Brestois 29", "Stade Brest 29"));
  assert.ok(alikeTeam("Stade Brestois 29", "Stade Brest 29"));
  assert.ok(alikeTeam("RC Strasbourg Alsace", "Strasbourg"));
  assert.ok(!alikeTeam("Manchester United", "Manchester City"));
  assert.ok(!alikeTeam("Real Madrid", "Real Sociedad"));
  assert.ok(!alikeTeam("Lens", "Lensois"), "the shorter word has fewer than five letters");
  assert.ok(!alikeTeam("Brest Brest", "Stade Brest 29"), "each word finds a word of its own");

  assert.ok(isLimitlessSports({ marketSlug: "a", title: "x", categories: ["Sports"], outcomes: [] }));
  assert.ok(isLimitlessSports({ marketSlug: "a", title: "x", categories: ["Football Matches"], outcomes: [] }));
  assert.ok(!isLimitlessSports({ marketSlug: "a", title: "x", categories: ["Crypto"], outcomes: [] }));
});

// ── the feed, end to end over a stand-in ──────────────────────────────────────

const NOW = Date.parse("2026-11-13T12:00:00Z");
const at = (hours: number): string => new Date(NOW + hours * 3_600_000).toISOString();

const EVENTS: Record<string, SportEvent[]> = {
  mlb: [
    { id: "e1", name: "Royals @ Tigers", competitionId: "mlb", startTime: at(6), status: "SCHEDULED" },
    { id: "e9", name: "Cubs @ Mets", competitionId: "mlb", startTime: at(90), status: "SCHEDULED" },
  ],
  unl: [{ id: "e2", name: "Belgium vs Italy", competitionId: "unl", startTime: at(8), status: "SCHEDULED" }],
  quiet: [],
};
const MARKETS: Record<string, Market[]> = {
  e1: [
    { id: "m1", title: "Moneyline", type: "MONEYLINE", period: null, outcomes: [{ name: "Royals", side: "AWAY", listings: [pm("R"), sx("0xABCDEF", "OUTCOME_ONE"), kalshi("KXMLB-R")] }, { name: "Tigers", side: "HOME", listings: [pm("T"), sx("0xABCDEF", "OUTCOME_TWO")] }] },
    { id: "m1s", title: "Run line", type: "SPREAD", line: "-1.5", outcomes: [{ name: "Royals", listings: [pm("RS")] }, { name: "Tigers", listings: [pm("TS")] }] },
  ],
  e2: [{ id: "m2", title: "Match result", type: "MONEYLINE", outcomes: [{ name: "Belgium", side: "HOME", listings: [pm("B")] }, { name: "Draw", side: "DRAW", listings: [pm("D")] }, { name: "Italy", side: "AWAY", listings: [pm("I")] }] }],
};
const LIMITLESS: LimitlessMarket[] = [
  { marketSlug: "bel-ita-bel", title: "UEFA NL, Belgium vs Italy: Belgium", categories: ["Sports"], expiresAt: at(8), outcomes: [{ name: "Yes", tokenId: "LB" }, { name: "No", tokenId: "LBn" }] },
  { marketSlug: "bel-ita-draw", title: "UEFA NL, Belgium vs Italy: Draw", categories: ["Sports"], expiresAt: at(8), outcomes: [{ name: "Yes", tokenId: "LD" }, { name: "No", tokenId: "LDn" }] },
  { marketSlug: "bel-ita-ita", title: "UEFA NL, Belgium vs Italy: Italy", categories: ["Sports"], expiresAt: at(8), outcomes: [{ name: "Yes", tokenId: "LI" }, { name: "No", tokenId: "LIn" }] },
  // the same two teams a week later: not this game
  { marketSlug: "bel-ita-later", title: "UEFA NL, Belgium vs Italy: Italy", categories: ["Sports"], expiresAt: at(170), outcomes: [{ name: "Yes", tokenId: "LX" }, { name: "No", tokenId: "LXn" }] },
  { marketSlug: "kc-det", title: "MLB, Royals vs Tigers", categories: ["Sports"], expiresAt: at(6), outcomes: [{ name: "Royals", tokenId: "LR" }, { name: "Tigers", tokenId: "LT" }] },
  { marketSlug: "btc", title: "BTC above $100k on Friday?", categories: ["Crypto"], expiresAt: at(8), outcomes: [{ name: "Yes", tokenId: "c1" }, { name: "No", tokenId: "c2" }] },
];

function standIn(over: Partial<FeedSource> = {}): { source: FeedSource; calls: string[] } {
  const calls: string[] = [];
  const source: FeedSource = {
    whoami: async () => ({ keyId: "k", credentialId: "c", podId: "p", scope: "DATA", capabilities: ["DISCOVERY", "STREAM"] }),
    time: async () => Math.floor(NOW / 1000),
    listSports: async () => [{ id: "baseball", name: "Baseball" }, { id: "soccer", name: "Soccer" }],
    listCompetitions: async () => [{ id: "mlb", name: "MLB", sportId: "baseball" }, { id: "unl", name: "UEFA Nations League", sportId: "soccer" }, { id: "quiet", name: "Off season", sportId: "soccer" }],
    listEvents: async (id) => (calls.push(`events:${id}`), EVENTS[id] ?? []),
    listEventMarkets: async (id) => (calls.push(`markets:${id}`), MARKETS[id] ?? []),
    listLimitlessMarkets: async (token) => (calls.push(`limitless:${token ?? ""}`), token ? { markets: LIMITLESS.slice(3), nextPageToken: null } : { markets: LIMITLESS.slice(0, 3), nextPageToken: "p2" }),
    ...over,
  };
  return { source, calls };
}

const BOOKS: Record<string, { bids: { price: number; size: number }[]; asks: { price: number; size: number }[] }> = {
  "POLYMARKET:R": { bids: [{ price: 0.44, size: 500 }], asks: [{ price: 0.46, size: 300 }] },
  "POLYMARKET:T": { bids: [{ price: 0.54, size: 800 }], asks: [{ price: 0.56, size: 900 }] },
  // makers backing the Royals at 0.47 (stake 470) and the Tigers at 0.50 (stake 500)
  "SX_BET:0xabcdef": { bids: [{ price: 0.47, size: 470 }], asks: [{ price: 0.5, size: 500 }] },
  "LIMITLESS:kc-det:LR": { bids: [{ price: 0.4, size: 20 }], asks: [{ price: 0.5, size: 20 }] },
  "LIMITLESS:kc-det:LT": { bids: [], asks: [] },
  "POLYMARKET:B": { bids: [{ price: 0.43, size: 2000 }], asks: [{ price: 0.45, size: 2000 }] },
  "POLYMARKET:D": { bids: [{ price: 0.26, size: 2000 }], asks: [{ price: 0.28, size: 2000 }] },
  "POLYMARKET:I": { bids: [{ price: 0.27, size: 2000 }], asks: [{ price: 0.29, size: 2000 }] },
  "LIMITLESS:bel-ita-bel:LB": { bids: [{ price: 0.43, size: 820 }], asks: [{ price: 0.493, size: 10 }, { price: 0.505, size: 2000 }] },
  "LIMITLESS:bel-ita-ita:LI": { bids: [{ price: 0.2, size: 50 }], asks: [{ price: 0.24, size: 400 }] },
};
function reader(seen: MarketStream[][] = []): (markets: MarketStream[]) => Promise<StreamResult[]> {
  return async (markets) => {
    seen.push(markets);
    return markets.map((market): StreamResult => {
      const b = BOOKS[streamKey(market)];
      return b ? { market, book: { ...b, seq: 1, serverTimestamp: NOW, venueTimestamp: NOW - 2_000 } } : { market, book: null, error: { code: "MARKET_NOT_YET_OPEN", message: "books open two days before the start" } };
    });
  };
}

const feedOf = (source: FeedSource, readBooks = reader(), extra: Partial<ConstructorParameters<typeof OnchainFeed>[0]> = {}): OnchainFeed => new OnchainFeed({ source, readBooks, paceMs: 0, sleep: async () => {}, clock: () => 0, ...extra });

async function snapshotOf(): Promise<Snapshot> {
  const feed = feedOf(standIn().source);
  await feed.discover(NOW);
  return feed.snapshot(NOW);
}

test("onchain feed: the games inside the window, each one's winner market, the three venues' listings and their books", async () => {
  const { source, calls } = standIn();
  const seen: MarketStream[][] = [];
  const feed = feedOf(source, reader(seen));
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);

  assert.deepEqual(s.games.map((g) => g.name), ["Royals @ Tigers", "Belgium vs Italy"], "soonest first; the game 90 hours out is outside the window");
  assert.ok(!calls.includes("markets:e9"), "the markets of a game outside the window are never asked for");
  assert.deepEqual(calls.filter((c) => c.startsWith("limitless")), ["limitless:", "limitless:p2"], "the Limitless list is read page by page");

  const kc = s.games[0];
  assert.equal(kc.marketTitle, "Moneyline");
  assert.equal(kc.sport, "Baseball");
  const royals = kc.outcomes[0];
  assert.deepEqual(royals.quotes.map((q) => [q.venue, q.matchedBy]), [["polymarket", "feed"], ["sx_bet", "feed"], ["limitless", "names"]], "a Kalshi listing is not this lane's");
  // one SX book, read once, serves both outcomes; the hash goes to the stream in lower case
  const asked = seen.flat().map(streamKey);
  assert.equal(asked.filter((k) => k.startsWith("SX_BET")).length, 1);
  assert.ok(asked.includes("SX_BET:0xabcdef"));
  assert.equal(new Set(asked).size, asked.length, "no market is asked for twice");

  const sxRoyals = royals.quotes[1].book!;
  near(sxRoyals.bids[0].price, 0.47);
  near(sxRoyals.bids[0].size, 1000);
  near(sxRoyals.asks[0].price, 0.5);
  near(sxRoyals.asks[0].size, 1000);
  const sxTigers = kc.outcomes[1].quotes[1].book!;
  near(sxTigers.bids[0].price, 0.5);
  near(sxTigers.asks[0].price, 0.53);

  // Limitless: the group's three children on the three outcomes; the later game and the crypto market are not tied
  const bel = s.games[1];
  assert.deepEqual(bel.outcomes.map((o) => o.quotes.filter((q) => q.venue === "limitless").length), [1, 1, 1]);
  assert.equal(bel.outcomes[1].quotes[1].book, null, "the draw has no Limitless book in this stand-in");
  assert.match(bel.outcomes[1].quotes[1].error ?? "", /MARKET_NOT_YET_OPEN/);
  assert.deepEqual(s.unmatchedLimitless, ["UEFA NL, Belgium vs Italy: Italy"], "same teams, a week later: left off and listed");
  assert.deepEqual(s.feed.limitless, { state: "listed", source: "partner", markets: 6, sports: 5, matched: 5 });
  assert.deepEqual(s.feed.books.byVenue?.polymarket, { asked: 5, read: 5, empty: 0, errors: {} });
  assert.deepEqual(s.feed.books.byVenue?.sx_bet, { asked: 1, read: 1, empty: 0, errors: {} });
  assert.deepEqual(s.feed.books.byVenue?.limitless, { asked: 5, read: 4, empty: 1, errors: { MARKET_NOT_YET_OPEN: 1 } });

  assert.equal(s.feed.books.asked, asked.length);
  assert.equal(s.feed.books.read, 10);
  assert.equal(s.feed.books.empty, 1);
  assert.deepEqual(s.feed.books.errors, { MARKET_NOT_YET_OPEN: 1 });
  assert.deepEqual(s.feed.capabilities, ["DISCOVERY", "STREAM"]);
  assert.deepEqual(s.feed.notes, []);

  const mlb = s.coverage.find((c) => c.competitionId === "mlb")!;
  assert.deepEqual([mlb.events, mlb.withWinner, mlb.on.polymarket, mlb.on.sx_bet, mlb.on.limitless, mlb.onTwo, mlb.onThree], [1, 1, 1, 1, 1, 1, 1]);
  const unl = s.coverage.find((c) => c.competitionId === "unl")!;
  assert.deepEqual([unl.on.polymarket, unl.on.sx_bet, unl.on.limitless, unl.onTwo, unl.onThree], [1, 0, 1, 1, 0]);
});

test("onchain feed: a second pass reuses what it knows; a competition with nothing in the window is left alone for an hour, a game's markets for two", async () => {
  const { source, calls } = standIn();
  const feed = feedOf(source);
  await feed.discover(NOW);
  calls.length = 0;
  await feed.discover(NOW + 10 * 60_000);
  assert.deepEqual(calls.filter((c) => c.startsWith("markets")), [], "an event's markets are kept");
  assert.ok(!calls.includes("events:quiet"));
  assert.ok(calls.includes("events:mlb"));
  calls.length = 0;
  await feed.discover(NOW + 71 * 60_000);
  assert.ok(calls.includes("events:quiet"));
  assert.deepEqual(calls.filter((c) => c.startsWith("markets")), []);
  calls.length = 0;
  await feed.discover(NOW + 121 * 60_000);
  assert.deepEqual(calls.filter((c) => c.startsWith("markets")).sort(), ["markets:e1", "markets:e2"]);
});

test("onchain feed: on a capped board the games on two or more venues take their places first, then games on one venue, the venues in turn, soonest first", async () => {
  // two games on one venue only that start sooner than the two on several
  const lone = (id: string, hours: number, a: string, b: string): [SportEvent, Market[]] => [
    { id, name: `${a} @ ${b}`, competitionId: "mlb", startTime: at(hours), status: "SCHEDULED" },
    [{ id: `${id}m`, title: "Moneyline", type: "MONEYLINE", period: null, outcomes: [{ name: a, listings: [pm(`${id}a`)] }, { name: b, listings: [pm(`${id}b`)] }] }],
  ];
  const [l1, l1m] = lone("l1", 1, "Cubs", "Mets");
  const [l2, l2m] = lone("l2", 2, "Reds", "Braves");
  const source = (): FeedSource => standIn({ listEvents: async (id) => (id === "mlb" ? [l1, l2, ...EVENTS.mlb] : EVENTS[id] ?? []), listEventMarkets: async (id) => (id === "l1" ? l1m : id === "l2" ? l2m : MARKETS[id] ?? []) }).source;
  const board = async (maxEvents: number): Promise<Snapshot> => {
    const feed = feedOf(source(), reader(), { maxEvents });
    await feed.discover(NOW);
    return feed.snapshot(NOW);
  };
  const all = await board(10);
  assert.deepEqual(all.games.map((g) => g.name), ["Cubs @ Mets", "Reds @ Braves", "Royals @ Tigers", "Belgium vs Italy"], "uncapped: soonest first");
  assert.deepEqual([all.feed.eventsOverCap, all.feed.comparableOverCap], [0, 0]);
  const three = await board(3);
  assert.deepEqual(three.games.map((g) => g.name), ["Cubs @ Mets", "Royals @ Tigers", "Belgium vs Italy"], "both games on several venues, then the soonest of the rest; shown soonest first");
  assert.deepEqual([three.feed.eventsOverCap, three.feed.comparableOverCap], [1, 0]);
  assert.match(renderOnchainHtml({ board: buildBoard(three), coverage: three.coverage, unmatchedLimitless: three.unmatchedLimitless, feed: three.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 }), /1 games on these venues are left off because the board holds 3 games: games on two or more of the venues take their places first, then games on one, the three venues in turn, soonest first\. Every game on two or more venues is on the board/);
  const one = await board(1);
  assert.deepEqual(one.games.map((g) => g.name), ["Royals @ Tigers"]);
  assert.deepEqual([one.feed.eventsOverCap, one.feed.comparableOverCap], [3, 1], "and it says when a game on two venues is itself left off");
  const service = new OnchainVenuesService({ feed: feedOf(source(), reader(), { maxEvents: 1 }), key: KEY, log: () => {} });
  await service.cycle(NOW);
  assert.deepEqual([(service.health().catalog as { leftOffTheBoard: number }).leftOffTheBoard, (service.health().catalog as { comparableLeftOff: number }).comparableLeftOff], [3, 1]);
  assert.equal((service.health().catalog as { boardLimit: number }).boardLimit, 1, "the limit in force is on the health check");

  // games on one venue: the venues take turns, so a venue whose games start later is still on the board.
  // An SX Bet game a day out and a Limitless game later still (its winner market in the feed carries none of the three; Limitless is tied by names)
  const sxOnly: [SportEvent, Market[]] = [
    { id: "s1", name: "Lakers @ Suns", competitionId: "mlb", startTime: at(24), status: "SCHEDULED" },
    [{ id: "s1m", title: "Winner including overtime", type: "MONEYLINE", period: null, outcomes: [{ name: "Lakers", listings: [sx("0x51", "OUTCOME_ONE")] }, { name: "Suns", listings: [sx("0x51", "OUTCOME_TWO")] }] }],
  ];
  const limOnly: [SportEvent, Market[]] = [
    { id: "v1", name: "Latvia vs Armenia", competitionId: "unl", startTime: at(30), status: "SCHEDULED" },
    [{ id: "v1m", title: "Match result", type: "MONEYLINE", outcomes: [{ name: "Latvia", side: "HOME", listings: [kalshi("KL")] }, { name: "Draw", side: "DRAW", listings: [] }, { name: "Armenia", side: "AWAY", listings: [] }] }],
  ];
  const turns = async (maxEvents: number): Promise<Snapshot> => {
    const feed = feedOf(
      standIn({
        listEvents: async (id) => (id === "mlb" ? [l1, l2, ...EVENTS.mlb, sxOnly[0]] : id === "unl" ? [...EVENTS.unl, limOnly[0]] : EVENTS[id] ?? []),
        listEventMarkets: async (id) => (id === "l1" ? l1m : id === "l2" ? l2m : id === "s1" ? sxOnly[1] : id === "v1" ? limOnly[1] : MARKETS[id] ?? []),
        listLimitlessMarkets: async () => ({ markets: [...LIMITLESS, { marketSlug: "lat", title: "UEFA NL, Latvia vs Armenia: Latvia", categories: ["Sports"], expiresAt: at(54), outcomes: [{ name: "Yes", tokenId: "LL" }, { name: "No", tokenId: "LLn" }] }], nextPageToken: null }),
      }).source,
      reader(),
      { maxEvents },
    );
    await feed.discover(NOW);
    return feed.snapshot(NOW);
  };
  const five = await turns(5);
  assert.deepEqual(five.games.map((g) => g.name), ["Cubs @ Mets", "Royals @ Tigers", "Belgium vs Italy", "Lakers @ Suns", "Latvia vs Armenia"], "one game of each venue before a second of any: the second Polymarket game, though sooner, is the one left off");
  assert.deepEqual([five.feed.eventsOverCap, five.feed.comparableOverCap, five.feed.boardCap], [1, 0, 5]);
  assert.equal(five.feed.books.byVenue?.limitless.asked, 6, "so the Limitless-only game's book is asked for with the others");
  assert.deepEqual((await turns(6)).games.map((g) => g.name), ["Cubs @ Mets", "Reds @ Braves", "Royals @ Tigers", "Belgium vs Italy", "Lakers @ Suns", "Latvia vs Armenia"]);
});

test("onchain feed: the cap keeps the soonest games and says how many were left off; books go out in chunks no larger than the stream allows", async () => {
  const seen: MarketStream[][] = [];
  const feed = feedOf(standIn().source, reader(seen), { maxEvents: 1, maxPerConnection: 2 });
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  assert.deepEqual(s.games.map((g) => g.name), ["Royals @ Tigers"]);
  assert.equal(s.feed.eventsInHorizon, 2);
  assert.equal(s.feed.eventsOverCap, 1);
  assert.ok(seen.length >= 2 && seen.every((chunk) => chunk.length <= 2));
});

test("onchain feed: a pass reads a bounded part of the catalog and the next one carries on; a game none of the three lists is remembered longer and kept off the board", async () => {
  const bare: Market[] = [{ id: "mk", title: "Moneyline", type: "MONEYLINE", outcomes: [{ name: "Cubs", listings: [kalshi("KXMLB-C")] }, { name: "Mets", listings: [] }] }];
  const { source, calls } = standIn({
    listEvents: async (id) => (id === "mlb" ? [{ id: "e0", name: "Cubs @ Mets", competitionId: "mlb", startTime: at(2), status: "SCHEDULED" }, ...EVENTS.mlb] : EVENTS[id] ?? []),
  });
  const withBare: FeedSource = { ...source, listEventMarkets: async (id) => (calls.push(`markets:${id}`), id === "e0" ? bare : MARKETS[id] ?? []) };
  const feed = feedOf(withBare, reader(), { maxReadsPerPass: 2 });

  await feed.discover(NOW);
  let s = await feed.snapshot(NOW);
  assert.deepEqual(calls.filter((c) => c.startsWith("markets")), ["markets:e0", "markets:e1"], "soonest first, two a pass");
  assert.deepEqual([s.feed.eventsInHorizon, s.feed.eventsRead, s.feed.eventsPending], [3, 2, 1]);
  assert.deepEqual(s.games.map((g) => g.name), ["Royals @ Tigers"], "the game only Kalshi lists is read and counted, and is not on this board");
  assert.equal(s.coverage.find((c) => c.competitionId === "mlb")?.events, 2);

  calls.length = 0;
  await feed.discover(NOW + 10 * 60_000);
  s = await feed.snapshot(NOW + 10 * 60_000);
  assert.deepEqual(calls.filter((c) => c.startsWith("markets")), ["markets:e2"]);
  assert.deepEqual([s.feed.eventsRead, s.feed.eventsPending], [3, 0]);
  assert.deepEqual(s.games.map((g) => g.name), ["Royals @ Tigers", "Belgium vs Italy"]);

  assert.equal(feed.pending, 0);

  // two hours on: the two games these venues list are asked again, the bare one is not
  calls.length = 0;
  await feed.discover(NOW + 131 * 60_000);
  assert.deepEqual(calls.filter((c) => c.startsWith("markets")), ["markets:e1", "markets:e2"]);
});

test("onchain service: while games are still to read the catalog passes run back to back, then on the clock", async () => {
  const { source, calls } = standIn();
  const service = new OnchainVenuesService({ feed: feedOf(source, reader(), { maxReadsPerPass: 1 }), key: KEY, discoverEveryMs: 10 * 60_000, log: () => {} });
  const passes = (): number => calls.filter((c) => c === "events:mlb").length;
  const settle = (): Promise<void> => new Promise((res) => setTimeout(res, 20));
  await service.cycle(NOW);
  assert.equal(passes(), 1);
  assert.equal((service.health().catalog as { gamesStillToRead: number }).gamesStillToRead, 1);
  // a minute later, well inside the ten: one game is still to read, so the next pass starts now
  await service.cycle(NOW + 60_000);
  await settle();
  assert.equal(passes(), 2);
  await service.cycle(NOW + 120_000);
  assert.equal((service.health().catalog as { gamesStillToRead: number }).gamesStillToRead, 0);
  assert.equal(service.health().games, 2);
  // nothing left to read: no pass until the ten minutes are up
  await service.cycle(NOW + 180_000);
  await settle();
  assert.equal(passes(), 2);
  await service.cycle(NOW + 11 * 60_000 + 60_000);
  await settle();
  assert.equal(passes(), 3);
});

// ── an empty board says why ───────────────────────────────────────────────────

const pageOf = (s: Snapshot): string => renderOnchainHtml({ board: buildBoard(s), coverage: s.coverage, unmatchedLimitless: s.unmatchedLimitless, feed: s.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 });

test("onchain feed: a competition list missing from the partner's answer, an empty one and one with no game in the window are told apart, on the page and on the open check", async () => {
  const state = (source: FeedSource): Promise<{ s: Snapshot; health: Record<string, unknown>; catalog: Record<string, unknown>; diagnostics: Record<string, unknown> }> =>
    (async () => {
      const service = new OnchainVenuesService({ feed: feedOf(source), key: KEY, log: () => {} });
      await service.cycle(NOW);
      const health = service.health();
      const s = (service as unknown as { last: { snapshot: Snapshot } }).last.snapshot;
      return { s, health, catalog: health.catalog as Record<string, unknown>, diagnostics: service.diagnostics() };
    })();

  // the answer carries no list of competitions: the partner's answer changed, which is not an empty catalog
  const moved = await state(standIn({ competitionsAnswer: async () => ({ competitions: [], listed: false, fields: ["data", "total"] }) }).source);
  assert.equal(moved.health.games, 0);
  assert.equal(moved.catalog.state, "no_list");
  assert.deepEqual([moved.catalog.sports, moved.catalog.competitions, moved.catalog.gamesInWindow], [2, 0, 0]);
  assert.ok((moved.catalog.notes as string[]).some((n) => /answered without a list of competitions/.test(n)), "said in the notes, which were empty before");
  assert.ok(!JSON.stringify(moved.health).includes("total"), "the open check names no field of the partner's answer");
  assert.deepEqual((moved.diagnostics.emptyBoard as { answer: unknown }).answer, { sports: 2, competitionsListed: false, fields: ["data", "total"] }, "the names are behind the key");
  let page = pageOf(moved.s);
  assert.match(page, /<p class="note w">No game is on the board: the partner&#39;s catalog answered without a list of competitions \(its answer carried: data, total\), so its answer may have changed\./);
  assert.match(page, /No catalog read has found a game inside the window since this service began reading/);
  assert.match(page, /<b class="bad">no list of competitions in the partner's answer<\/b> \(it carried: data, total\)/);
  assert.ok(!page.includes("No game is on two of the three venues right now"), "the old line said the same for a missing list and a quiet day");

  // the list is there and empty
  const none = await state(standIn({ competitionsAnswer: async () => ({ competitions: [], listed: true, fields: ["competitions"] }) }).source);
  assert.equal(none.catalog.state, "no_competitions");
  assert.match(pageOf(none.s), /No game is on the board: the partner&#39;s catalog lists no competitions \(and 2 sports\)\./);

  // competitions listed, none with a game inside the window
  const quiet = await state(standIn({ listEvents: async () => [{ id: "far", name: "Cubs @ Mets", competitionId: "mlb", startTime: at(90), status: "SCHEDULED" }] }).source);
  assert.equal(quiet.catalog.state, "no_games_in_window");
  assert.deepEqual((quiet.catalog.notes as string[]), [], "a quiet catalog is not an error");
  assert.match(pageOf(quiet.s), /No game is on the board: the partner&#39;s catalog lists 3 competitions and no game that is live or starts inside the window\./);

  // games in the window, none of them on one of the three venues
  const elsewhere = await state(standIn({ listEventMarkets: async () => [{ id: "mk", title: "Moneyline", type: "MONEYLINE", outcomes: [{ name: "A", listings: [kalshi("KX-A")] }, { name: "B", listings: [kalshi("KX-B")] }] }], listLimitlessMarkets: async () => ({ markets: [], nextPageToken: null }) }).source);
  assert.equal(elsewhere.catalog.state, "none_on_these_venues");
  assert.match(pageOf(elsewhere.s), /No game is on the board: none of the 2 games inside the window has a winner market on one of the three venues\./);

  // a board with games says none of this
  const full = await state(standIn().source);
  assert.equal(full.catalog.state, "ok");
  assert.equal(full.diagnostics.emptyBoard, null);
  assert.ok(!pageOf(full.s).includes("No game is on the board"));
  // a source that only gives the plain list reads as before
  assert.deepEqual([full.s.feed.catalog?.competitionsListed, full.s.feed.competitions], [true, 3]);
});

test("onchain feed: when the catalog empties, the page says when a read last found a game inside the window", async () => {
  let listed = true;
  const { source } = standIn({ competitionsAnswer: async () => (listed ? { competitions: [{ id: "mlb", name: "MLB", sportId: "baseball" }], listed: true, fields: ["competitions"] } : { competitions: [], listed: false, fields: [] }) });
  const feed = feedOf(source);
  await feed.discover(NOW);
  let s = await feed.snapshot(NOW);
  assert.equal(s.games.length, 1);
  assert.deepEqual([s.feed.gamesLastSeenAt, s.feed.readingSince], [at(0), at(0)]);
  assert.ok(!pageOf(s).includes("last had a game"), "nothing to say while the last read has games");

  listed = false;
  await feed.discover(NOW + 600_000);
  s = await feed.snapshot(NOW + 600_000);
  assert.equal(s.games.length, 0);
  assert.equal(s.feed.gamesLastSeenAt, at(0), "the read ten minutes before");
  const page = pageOf(s);
  assert.match(page, /No game is on the board: the partner&#39;s catalog answered without a list of competitions \(its answer was empty\), so its answer may have changed\. The catalog last had a game inside the window on the read of Nov 13, 7:00 AM ET\./);
  assert.ok(!page.includes("—") && !page.includes("&mdash;"));
});

// ── the answer itself, when the competition list comes back without one ───────

test("onchain feed: the partner's answer to the competition list is kept as it was received, that path only, and keeping it never stops the read", async () => {
  const long = `{"competitions":[],"pad":"${"x".repeat(5_000)}"}`;
  const answers: Record<string, () => Response> = {
    "/v1/sports/competitions": () => new Response(long, { status: 200, headers: { "content-type": "application/json; charset=utf-8", "x-request-id": "req-123", "cf-ray": "ray-9" } }),
    "/v1/sports": () => new Response('{"sports":[]}', { status: 200 }),
  };
  const asked: string[] = [];
  const inner = (async (url: string) => (asked.push(String(url)), answers[new URL(String(url)).pathname]())) as unknown as typeof fetch;
  const kept = keepingAnswerTo(inner, "/v1/sports/competitions");
  assert.equal(kept.last(), null, "nothing before the first answer");

  await (await kept.fetch("https://partner.test/v1/sports")).text();
  assert.equal(kept.last(), null, "another path is not kept");

  const r = await kept.fetch("https://partner.test/v1/sports/competitions?sport=spt_soccer");
  assert.equal(await r.text(), long, "the reader below still gets the whole body");
  assert.deepEqual(kept.last(), {
    url: "https://partner.test/v1/sports/competitions?sport=spt_soccer",
    status: 200,
    contentType: "application/json; charset=utf-8",
    requestId: "x-request-id: req-123",
    bytes: long.length,
    body: long.slice(0, KEPT_BODY_CHARS),
  });
  assert.equal(KEPT_BODY_CHARS, 2_000);

  // an answer with nothing in it, and no header to trace it by
  answers["/v1/sports/competitions"] = () => new Response(null, { status: 200 });
  await kept.fetch("https://partner.test/v1/sports/competitions");
  assert.deepEqual(kept.last(), { url: "https://partner.test/v1/sports/competitions", status: 200, contentType: null, requestId: null, bytes: 0, body: "" });

  // an answer that cannot be read a second time: the read goes on, and the one before it is not passed off as this one
  answers["/v1/sports/competitions"] = () => ({ ok: true, status: 200, headers: new Headers(), text: async () => "{}" }) as unknown as Response;
  const plain = await kept.fetch("https://partner.test/v1/sports/competitions");
  assert.equal(await plain.text(), "{}");
  assert.equal(kept.last(), null);
});

test("onchain service: the competition list is asked with no query, and an answer without a competition goes on with what was received; a full one does not", async () => {
  const SEED = "11".repeat(32);
  const env = { AGGREGATOR_KEY_ID: "feed-key", AGGREGATOR_PRIVATE_KEY_HEX: SEED, AGGREGATOR_API_HOST: "https://partner.test" };
  let body = '{"competitions":[]}';
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const { source } = onchainSourceFromEnv(env, fetchImpl)!;

  // the list is there and empty
  const empty = await source.competitionsAnswer!();
  assert.deepEqual(sent.map((x) => x.url), ["https://partner.test/v1/sports/competitions"], "no sport filter and no other query");
  assert.deepEqual([empty.listed, empty.competitions.length, empty.fields], [true, 0, ["competitions"]]);
  assert.deepEqual(empty.raw, { url: "https://partner.test/v1/sports/competitions", status: 200, contentType: "application/json", requestId: null, bytes: 19, body: '{"competitions":[]}' });
  // what is kept is the answer: nothing of the key that signed the request
  assert.ok(sent[0].headers["PX-Signature"] && !JSON.stringify(empty.raw).includes(sent[0].headers["PX-Signature"]));
  assert.ok(!JSON.stringify(empty.raw).includes(SEED) && !JSON.stringify(empty.raw).includes("feed-key"));

  // a 200 that is not the partner's JSON at all: read as no list, and the page it was is kept
  body = "<html><body>Service is starting</body></html>";
  const page = await source.competitionsAnswer!();
  assert.deepEqual([page.listed, page.fields, page.raw?.body], [false, [], body]);

  // a list with a competition in it: nothing is carried on
  body = '{"competitions":[{"id":"cmp_1","name":"NBA","sportId":"spt_basketball"}]}';
  const full = await source.competitionsAnswer!();
  assert.equal(full.competitions.length, 1);
  assert.ok(!("raw" in full));
});

test("onchain feed: a competition list that comes back without one is kept with when it began and ended, behind the key, after the list is back, and said in the log when it begins, changes and ends", async () => {
  const raw = (body: string) => ({ url: "https://partner.test/v1/sports/competitions", status: 200, contentType: "application/json", requestId: "x-request-id: req-7", bytes: body.length, body });
  const full = { competitions: [{ id: "mlb", name: "MLB", sportId: "baseball" }], listed: true, fields: ["competitions"] };
  const padded = `{"data":[],\n  "total":0,"pad":"${"y".repeat(600)}"}`;
  let answer: Awaited<ReturnType<NonNullable<FeedSource["competitionsAnswer"]>>> = full;
  const lines: string[] = [];
  const service = new OnchainVenuesService({ feed: feedOf(standIn({ competitionsAnswer: async () => answer }).source), key: KEY, log: (line) => lines.push(line) });
  // a catalog read after the first runs beside the cycle: one cycle starts it, the next has what it read
  const read = async (minutes: number): Promise<Record<string, unknown>> => {
    await service.cycle(NOW + minutes * 60_000);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    await service.cycle(NOW + minutes * 60_000 + 1_000);
    return service.diagnostics();
  };
  const min = (m: number): string => new Date(NOW + m * 60_000).toISOString();

  let d = await read(0);
  assert.equal(d.emptyCatalog, null, "nothing to keep while the list has competitions");
  assert.equal(lines.length, 0);

  // the list comes back empty, twice
  answer = { competitions: [], listed: true, fields: ["competitions"], raw: raw('{"competitions":[]}') };
  d = await read(10);
  assert.deepEqual(d.emptyCatalog, { reads: 1, firstAt: min(10), lastAt: min(10), backAt: null, listed: true, fields: ["competitions"], sports: 2, answer: raw('{"competitions":[]}') });
  // one line in the log, with the address, the status and how the answer began
  assert.deepEqual([...lines], [`[onchain-venues] the partner's competition list came back empty at ${min(10)}: GET https://partner.test/v1/sports/competitions answered 200, application/json, 19 bytes, x-request-id: req-7. It began: {"competitions":[]}`]);
  d = await read(20);
  assert.deepEqual([(d.emptyCatalog as { reads: number }).reads, (d.emptyCatalog as { lastAt: string }).lastAt], [2, min(20)]);
  assert.equal(lines.length, 1, "the same answer again is not said again");
  // then without a list at all: the same run, and the last answer is the one kept
  answer = { competitions: [], listed: false, fields: ["data", "total"], raw: raw(padded) };
  d = await read(30);
  assert.deepEqual(d.emptyCatalog, { reads: 3, firstAt: min(10), lastAt: min(30), backAt: null, listed: false, fields: ["data", "total"], sports: 2, answer: raw(padded) });
  assert.ok(d.emptyBoard, "the board is empty beside it");
  // an answer that changed is said, on one line, with the first of a long body only
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith(`[onchain-venues] the partner's competition list came back without a list at ${min(30)}: GET https://partner.test/v1/sports/competitions answered 200, application/json, ${padded.length} bytes, x-request-id: req-7. It began: `));
  const began = lines[1].split("It began: ")[1];
  assert.equal(began.length, LOGGED_BODY_CHARS);
  assert.ok(began.startsWith('{"data":[], "total":0,"pad":"yyy') && !lines[1].includes("\n"));
  // the open check has none of it
  const open = JSON.stringify(service.health());
  for (const text of ["partner.test", "req-7", "emptyCatalog", '"total"', "competitions\\\":[]"]) assert.ok(!open.includes(text), text);

  // the list is back: what was kept stays, with when it came back
  answer = full;
  d = await read(40);
  assert.equal(d.emptyBoard, null);
  assert.deepEqual(d.emptyCatalog, { reads: 3, firstAt: min(10), lastAt: min(30), backAt: min(40), listed: false, fields: ["data", "total"], sports: 2, answer: raw(padded) });
  assert.equal(lines.length, 3);
  assert.equal(lines[2], `[onchain-venues] the partner's competition list is back at ${min(40)}: it was without a list on 3 reads from ${min(10)} to ${min(30)}`);
  d = await read(50);
  assert.equal((d.emptyCatalog as { backAt: string }).backAt, min(40), "the first read that had it again");
  assert.equal(lines.length, 3, "and nothing more is said while it stays");

  // it happens again with the very same answer: a new run takes the place of the old one, and it is said again
  answer = { competitions: [], listed: false, fields: ["data", "total"], raw: raw(padded) };
  d = await read(60);
  assert.deepEqual([(d.emptyCatalog as { reads: number }).reads, (d.emptyCatalog as { firstAt: string }).firstAt, (d.emptyCatalog as { backAt: unknown }).backAt], [1, min(60), null]);
  assert.equal(lines.length, 4);
  assert.ok(lines[3].startsWith(`[onchain-venues] the partner's competition list came back without a list at ${min(60)}: `));

  // a source that cannot give the answer as received still has the run and its times
  const bare = new OnchainVenuesService({ feed: feedOf(standIn({ competitionsAnswer: async () => ({ competitions: [], listed: true, fields: ["competitions"] }) }).source), key: KEY, log: (line) => lines.push(line) });
  await bare.cycle(NOW);
  assert.deepEqual((bare.diagnostics().emptyCatalog as { reads: number; answer: unknown }).answer, null);
  assert.ok(lines.at(-1)!.endsWith(`came back empty at ${min(0)}: the answer was not kept`));
});

// ── the pace of the catalog read ──────────────────────────────────────────────

/** A clock that only moves when everything is waiting on it: the next wait due is ended, and the time is then its end. */
function stoodClock(): { clock: () => number; sleep: (ms: number) => Promise<void>; run: (work: Promise<void>) => Promise<void> } {
  let t = 0;
  const waits: { at: number; end: () => void }[] = [];
  return {
    clock: () => t,
    sleep: (ms) => new Promise<void>((end) => waits.push({ at: t + ms, end })),
    run: async (work) => {
      let done = false;
      let failed: unknown;
      work.then(() => (done = true), (err) => ((failed = err), (done = true)));
      while (!done) {
        await new Promise((r) => setImmediate(r));
        if (done) break;
        waits.sort((a, b) => a.at - b.at);
        const next = waits.shift();
        assert.ok(next, "the read is waiting on nothing");
        t = Math.max(t, next.at);
        next.end();
      }
      if (failed) throw failed;
    },
  };
}

test("onchain feed: the catalog is read a few requests side by side, never two starts closer than the pace, and far sooner than one at a time", async () => {
  const competitions = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, name: `League ${i}`, sportId: "soccer" }));
  const run = async (catalogParallel: number): Promise<{ starts: number[]; most: number; took: number; games: number }> => {
    const time = stoodClock();
    const starts: number[] = [];
    let inFlight = 0;
    let most = 0;
    // every catalog request takes 600 ms to answer
    const asked = async <T>(answer: T): Promise<T> => {
      starts.push(time.clock());
      inFlight += 1;
      most = Math.max(most, inFlight);
      await time.sleep(600);
      inFlight -= 1;
      return answer;
    };
    const { source } = standIn({
      listSports: () => asked([{ id: "soccer", name: "Soccer" }]),
      competitionsAnswer: () => asked({ competitions, listed: true, fields: ["competitions"] }),
      listEvents: (id) => asked([{ id: `e-${id}`, name: `Home ${id} vs Away ${id}`, competitionId: id, startTime: at(3), status: "SCHEDULED" }]),
      listEventMarkets: (id) => asked([{ id: `m-${id}`, title: "Match result", type: "MONEYLINE", outcomes: [{ name: "Home", side: "HOME", listings: [pm(`H${id}`)] }, { name: "Away", side: "AWAY", listings: [pm(`A${id}`)] }] }]),
      listLimitlessMarkets: () => asked({ markets: [], nextPageToken: null }),
    });
    const feed = new OnchainFeed({ source, readBooks: reader(), paceMs: 250, catalogParallel, sleep: time.sleep, clock: time.clock });
    await time.run(feed.discover(NOW));
    return { starts, most, took: time.clock(), games: (await feed.snapshot(NOW)).games.length };
  };

  const three = await run(3);
  assert.equal(three.games, 12, "every game is read and on the board");
  assert.equal(three.starts.length, 2 + 12 + 12 + 1, "sports, competitions, each competition's games, each game's markets, the Limitless list");
  const gaps = three.starts.slice(1).map((s, i) => s - three.starts[i]);
  assert.ok(gaps.every((g) => g >= 250), `no two starts closer than the pace: ${gaps.join(" ")}`);
  assert.equal(three.most, 3, "three in flight at the most");
  // the two walks of twelve start one every 250 ms, not one every 600
  const walk = three.starts.slice(2, 14);
  assert.equal(walk[11] - walk[0], 11 * 250);

  const one = await run(1);
  assert.equal(one.games, 12);
  assert.equal(one.most, 1);
  // 27 requests of 600 ms: 16.2 s in a row, 8.5 s with the two walks side by side
  assert.deepEqual([one.took, three.took], [16_200, 8_500]);
});

test("onchain feed: when the partner asks for fewer requests while games are being read, the pass stops, what it read is on the board, and no catalog read starts until the wait is over", async () => {
  let refuse = true;
  const { source, calls } = standIn({
    listEventMarkets: async (id) => {
      calls.push(`markets:${id}`);
      if (id === "e2" && refuse) throw new AggregatorApiError(429, "RATE_LIMITED", "slow down", 120);
      return MARKETS[id] ?? [];
    },
  });
  // the pass has been running for five minutes by the time the partner refuses
  let clock = 0;
  const { source: timed } = { source: { ...source, listEvents: async (id: string) => ((clock = 300_000), source.listEvents(id)) } };
  const feed = feedOf(timed, reader(), { catalogParallel: 1, clock: () => clock });
  const service = new OnchainVenuesService({ feed, key: KEY, discoverEveryMs: 10 * 60_000, log: () => {} });
  const passes = (): number => calls.filter((c) => c === "events:mlb").length;
  const settle = (): Promise<void> => new Promise((res) => setTimeout(res, 20));

  await service.cycle(NOW);
  const catalog = (): Record<string, unknown> => service.health().catalog as Record<string, unknown>;
  assert.equal(service.health().games, 1, "the game read before the refusal is on the board");
  assert.deepEqual([catalog().gamesInWindow, catalog().gamesRead, catalog().gamesStillToRead], [2, 1, 1]);
  assert.ok((catalog().notes as string[]).some((n) => /asked for fewer requests \(429\) while the games were being read: the rest wait, and no catalog read starts for 120 seconds/.test(n)));
  assert.equal(catalog().restingUntil, new Date(NOW + 420_000).toISOString(), "the wait the partner named, longer than the least rest, counted from the refusal and not from the start of the pass");
  assert.equal(feed.restUntil, NOW + 420_000);

  // a game is still to read, so a pass would start at once: it does not while the partner's wait runs
  await service.cycle(NOW + 360_000);
  await settle();
  assert.equal(passes(), 1);
  assert.match(pageOf((service as unknown as { last: { snapshot: Snapshot } }).last.snapshot), /<b>Resting\.<\/b>/);
  refuse = false;
  await service.cycle(NOW + 420_000);
  await settle();
  assert.equal(passes(), 2);
  assert.equal(catalog().restingUntil, null, "a rest that is over is no longer said, even before the next pass ends");
  await service.cycle(NOW + 480_000);
  assert.deepEqual([service.health().games, catalog().gamesStillToRead, catalog().restingUntil], [2, 0, null]);
  const last = (service as unknown as { last: { snapshot: Snapshot } }).last.snapshot;
  assert.ok(!pageOf(last).includes("Resting."));
});

test("onchain feed: asked for fewer requests while the games are still being listed, the read stops and the board read before it stays with its counts", async () => {
  let refuse = false;
  const { source } = standIn({
    listEvents: async (id) => {
      if (id === "unl" && refuse) throw new AggregatorApiError(429, "RATE_LIMITED", "slow down", null);
      return EVENTS[id] ?? [];
    },
  });
  const feed = feedOf(source, reader(), { restMs: 60_000 });
  await feed.discover(NOW);
  assert.equal((await feed.snapshot(NOW)).games.length, 2);

  refuse = true;
  await feed.discover(NOW + 600_000);
  const s = await feed.snapshot(NOW + 600_000);
  assert.deepEqual(s.games.map((g) => g.name), ["Royals @ Tigers", "Belgium vs Italy"], "half a list of games would have emptied the board of the rest");
  assert.deepEqual([s.feed.competitions, s.feed.eventsInHorizon, s.feed.eventsRead], [3, 2, 2]);
  assert.deepEqual(s.feed.notes, ["the partner asked for fewer requests (429): this catalog read stopped, what was read before it stays, and no catalog read starts for 60 seconds"]);
  assert.equal(s.feed.restingUntil, new Date(NOW + 660_000).toISOString(), "no wait was named, so the least rest");
  assert.match(pageOf(s), /<li class="bad"><b>Resting\.<\/b> The partner asked for fewer requests, so no catalog read starts before Nov 13, 7:11 AM ET\. The books are still read\.<\/li>/);

  // a refused key is still said as that, not as a wait
  const { source: locked } = standIn({ listEvents: async () => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "no")) });
  const other = feedOf(locked);
  await other.discover(NOW);
  assert.deepEqual((await other.snapshot(NOW)).feed.notes, ["the partner refused the key (403 FORBIDDEN): nothing was read"]);
  assert.equal(other.restUntil, 0);
});

test("onchain feed: the request limits the partner's answers state are shown on the page's feed section, and not on the open check", async () => {
  const { source } = standIn({ statedLimits: () => ({ "x-ratelimit-limit": "10", "x-ratelimit-remaining": "6" }) });
  const service = new OnchainVenuesService({ feed: feedOf(source), key: KEY, log: () => {} });
  await service.cycle(NOW);
  const s = (service as unknown as { last: { snapshot: Snapshot } }).last.snapshot;
  assert.match(pageOf(s), /<li><b>Request limits the partner's answers state<\/b> x-ratelimit-limit 10, x-ratelimit-remaining 6\.<\/li>/);
  assert.deepEqual(service.diagnostics().partnerLimits, { "x-ratelimit-limit": "10", "x-ratelimit-remaining": "6" });
  assert.ok(!JSON.stringify(service.health()).includes("ratelimit"));
});

// ── result rules ─────────────────────────────────────────────────────────────

test("onchain page: each venue has a line on a cancelled game with where it was read, and the page says a cover across Polymarket and SX Bet does not pay $1 on one", async () => {
  const page = pageOf(await snapshotOf());
  assert.match(page, /<th>If the game is cancelled<\/th>/);
  for (const f of VENUE_FACTS) {
    assert.ok(f.cancelled.length > 20 && f.rulesSource.length > 20, `${f.venue} says what it does and where that was read`);
    assert.ok(/2026/.test(f.rulesSource), `${f.venue}: the source carries its date`);
  }
  const fact = (v: Venue): { cancelled: string; rulesSource: string } => VENUE_FACTS.find((f) => f.venue === v)!;
  assert.match(fact("polymarket").cancelled, /^Pays 50-50: 50¢ a share on each side\./);
  assert.match(fact("sx_bet").cancelled, /^Void: the bet is off and the stake is returned\./);
  assert.match(fact("sx_bet").cancelled, /has not been read/, "what is not known is said");
  assert.match(fact("sx_bet").rulesSource, /Not read from SX Bet's own rules/);
  assert.match(fact("limitless").rulesSource, /does not cover Limitless/);
  assert.match(page, /<b>The venues do not settle a cancelled game the same way\.<\/b>/);
  assert.match(page, /a cover with a leg on each does not pay \$1 if the game is cancelled: it pays 50¢ on the Polymarket leg and what was staked on the SX Bet leg, which can be less\. No figure on this page allows for that\./);
  assert.match(page, /Postponed and abandoned games and overtime have not been read venue by venue\./);
  assert.ok(!page.includes("Result rules are not checked yet"));
  assert.ok(!/protect|guarantee|risk-free/i.test(page));
  assert.ok(!page.includes("—") && !page.includes("&mdash;"));
});

test("onchain feed: a venue the feed carries in a winner market of its own is brought into the game's main one, only when it is plainly the same bet", async () => {
  // the shape read on the live feed on 13 November 2026: Polymarket in the game's main moneyline, SX Bet in a second one under the same game
  const nhl: Market[] = [
    { id: "a", title: "Capitals vs. Devils", type: "MONEYLINE", period: null, outcomes: [{ name: "Capitals", side: "AWAY", listings: [pm("R"), kalshi("KX")] }, { name: "Devils", side: "HOME", listings: [pm("T")] }] },
    { id: "b", title: "New Jersey Devils vs Washington Capitals: Winner including overtime (New Jersey Devils / Washington Capitals)", type: "MONEYLINE", period: null, outcomes: [{ name: "New Jersey Devils", listings: [sx("0xABCDEF", "OUTCOME_ONE")] }, { name: "Washington Capitals", listings: [sx("0xABCDEF", "OUTCOME_TWO")] }] },
    { id: "c", title: "Spread: Capitals (-1.5)", type: "SPREAD", line: "-1.5", outcomes: [{ name: "Capitals", listings: [pm("CS")] }, { name: "Devils", listings: [pm("DS")] }] },
    { id: "d", title: "1st period", type: "MONEYLINE", period: { unit: "PERIOD", from: 1, to: 1 }, outcomes: [{ name: "Capitals", listings: [sx("0xCD", "OUTCOME_ONE")] }, { name: "Devils", listings: [] }] },
  ];
  assert.deepEqual(pairOutcomes(nhl[0].outcomes, nhl[1].outcomes), [1, 0], "each to the team of the same name, whatever the order");
  const j = joinWinner(nhl);
  assert.deepEqual([j.joined, j.apart], [["sx_bet"], []]);
  assert.deepEqual(j.winner?.outcomes.map((o) => [o.name, o.listings.map((l) => [l.venue, (l as { outcome?: string }).outcome ?? null, (l as { joinedByNames?: boolean }).joinedByNames ?? false])]), [
    ["Capitals", [["POLYMARKET", null, false], ["KALSHI", null, false], ["SX_BET", "OUTCOME_TWO", true]]],
    ["Devils", [["POLYMARKET", null, false], ["SX_BET", "OUTCOME_ONE", true]]],
  ]);
  assert.equal(nhl[0].outcomes[0].listings.length, 2, "what the feed gave is left as it was");

  // not the same bet, or not plainly: left apart
  const two = (a: string, b: string, extra: Partial<Market> = {}): Market => ({ id: "x", title: `${a} vs ${b}`, type: "MONEYLINE", period: null, outcomes: [{ name: a, listings: [sx("0xEE", "OUTCOME_ONE")] }, { name: b, listings: [sx("0xEE", "OUTCOME_TWO")] }], ...extra });
  const apart = (other: Market): [string[], string[]] => {
    const r = joinWinner([nhl[0], other]);
    return [r.joined, r.apart];
  };
  assert.deepEqual(apart(two("New Jersey Devils", "Washington Wizards")), [[], ["sx_bet"]], "a name that pairs with neither side");
  assert.deepEqual(apart(two("Capitals", "Washington Capitals")), [[], ["sx_bet"]], "two names for one side");
  assert.deepEqual(apart(two("New Jersey Devils", "Washington Capitals", { type: undefined, title: "Devils vs Capitals" })), [[], ["sx_bet"]], "a market the feed gives no type, read by its title");
  assert.deepEqual(apart({ ...two("New Jersey Devils", "Washington Capitals"), outcomes: [...two("New Jersey Devils", "Washington Capitals").outcomes, { name: "Draw", side: "DRAW", listings: [] }] }), [[], ["sx_bet"]], "a three-way market against a two-way one");
  // one side only (read on the live feed for NBA games): not a winner market of its own, so nothing is brought in, and it is counted
  const oneSide: Market = { id: "y", title: "Washington Wizards vs Detroit Pistons: Winner including overtime", type: "MONEYLINE", period: null, outcomes: [{ name: "New Jersey Devils", listings: [sx("0xFF", "OUTCOME_ONE")] }] };
  assert.deepEqual(apart(oneSide), [[], []]);
  assert.deepEqual(eventShape([nhl[0], oneSide]).others.map((m) => [m.outcomes, m.names, m.venues]), [[1, ["New Jersey Devils"], ["SX_BET"]]]);

  // three ways: the draw to the draw
  const soccer: Market[] = [
    { id: "s1", title: "Will Belgium win?", type: "MONEYLINE", period: null, outcomes: [{ name: "Belgium", side: "HOME", listings: [pm("B")] }, { name: "Draw", side: "DRAW", listings: [pm("X")] }, { name: "Italy", side: "AWAY", listings: [pm("I")] }] },
    { id: "s2", title: "Belgium vs Italy: 1X2", type: "MONEYLINE", period: null, outcomes: [{ name: "Italy", listings: [sx("0x03", "OUTCOME_ONE")] }, { name: "Tie", listings: [sx("0x02", "OUTCOME_ONE")] }, { name: "Belgium", listings: [sx("0x01", "OUTCOME_ONE")] }] },
  ];
  assert.deepEqual(joinWinner(soccer).winner?.outcomes.map((o) => o.listings.map((l) => (l as { marketHash?: string }).marketHash ?? "pm")), [["pm", "0x01"], ["pm", "0x02"], ["pm", "0x03"]]);

  // in the feed: the game compares, its SX Bet rows are tagged, and the counts say what was done
  const feed = feedOf(standIn({ listEvents: async (id) => (id === "mlb" ? [{ ...EVENTS.mlb[0], name: "WSH @ NJD" }] : EVENTS[id] ?? []), listEventMarkets: async (id) => (id === "e1" ? nhl : MARKETS[id] ?? []) }).source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  const game = s.games.find((g) => g.name === "WSH @ NJD")!;
  assert.deepEqual(game.outcomes.map((o) => o.quotes.map((q) => [q.venue, q.matchedBy, q.book !== null])), [[["polymarket", "feed", true], ["sx_bet", "names", true]], [["polymarket", "feed", true], ["sx_bet", "names", true]]]);
  const board = buildBoard(s);
  assert.equal(board.games.find((g) => g.name === "WSH @ NJD")?.venues.length, 2);
  assert.match(renderOnchainHtml({ board, coverage: s.coverage, unmatchedLimitless: s.unmatchedLimitless, feed: s.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 }), /brought in from a winner market of its own under the same game/);
  const d = s.feed.diagnostics!;
  assert.deepEqual(d.winner, { none: 0, one: 1, several: 1, split: 1, joined: 1, apart: 0 });
  assert.deepEqual(d.examples.map((e) => [e.kind, e.game]), [["joined", "WSH @ NJD"]]);
  assert.deepEqual(d.examples[0].markets.map((m) => [m.sides, m.names, m.venues]), [[["AWAY", "HOME"], ["Capitals", "Devils"], ["POLYMARKET"]], [[null, null], ["New Jersey Devils", "Washington Capitals"], ["SX_BET"]]]);
});

test("onchain feed: the catalog in counts, for checking the reading against the real feed, and nothing in it about a venue that is not one of the three", async () => {
  const split: Market[] = [
    { id: "a", title: "Moneyline", type: "MONEYLINE", period: null, outcomes: [{ name: "Royals", side: "AWAY", listings: [pm("R")] }, { name: "Tigers", side: "HOME", listings: [pm("T")] }] },
    // a second winner market whose names do not pair with the first: left apart
    { id: "b", title: "Game winner", type: "MONEYLINE", period: null, outcomes: [{ name: "KC", listings: [sx("0xAB", "OUTCOME_ONE")] }, { name: "DET", listings: [sx("0xAB", "OUTCOME_TWO")] }] },
    { id: "c", title: "Run line", type: "SPREAD", line: "-1.5", outcomes: [{ name: "Royals", listings: [pm("RS"), kalshi("KX")] }, { name: "Tigers", listings: [pm("TS")] }] },
    { id: "d", title: "First inning", type: "MONEYLINE", period: { unit: "INNING", from: 1, to: 1 }, outcomes: [{ name: "Royals", listings: [sx("0xCD", "OUTCOME_ONE")] }, { name: "Tigers", listings: [] }] },
    // a market of another venue that reads as a winner market by its title: not shown
    { id: "e", title: "Some Player To Record a Double Double", outcomes: [{ name: "Yes", side: "YES", listings: [kalshi("KY")] }, { name: "No", side: "NO", listings: [kalshi("KN")] }] },
  ];
  const shape = eventShape(split);
  assert.deepEqual([shape.split, shape.joined, shape.apart], [true, false, true]);
  assert.deepEqual(shape.listings, { POLYMARKET: 4, SX_BET: 3 });
  assert.deepEqual(Object.keys(shape.keys).sort(), ["POLYMARKET", "SX_BET"]);
  assert.deepEqual(shape.keys.SX_BET, ["executable", "marketHash", "outcome", "venue"]);
  assert.deepEqual(shape.byType.SX_BET, { "MONEYLINE/2": 1, "MONEYLINE+INNING/2": 1 });
  assert.deepEqual(shape.others, [], "both venues are on a winner market: nothing sits off it");
  assert.deepEqual(shape.candidates.map((c) => [c.title, c.venues]), [["Moneyline", ["POLYMARKET"]], ["Game winner", ["SX_BET"]]]);
  assert.equal(eventShape(MARKETS.e1).split, false, "one market carries both: nothing is split");

  const feed = feedOf(standIn({ listEventMarkets: async (id) => (id === "e1" ? split : MARKETS[id] ?? []) }).source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  const d = s.feed.diagnostics!;
  assert.equal(d.games, 2);
  assert.deepEqual(d.gamesByVenue, { POLYMARKET: 2, SX_BET: 1 });
  assert.equal(d.gamesNamingTwo, 1);
  assert.deepEqual(d.winner, { none: 0, one: 1, several: 1, split: 1, joined: 0, apart: 1 });
  assert.deepEqual(d.examples.map((e) => [e.kind, e.game]), [["apart", "Royals @ Tigers"]]);
  assert.deepEqual(d.examples[0].markets.map((m) => m.names), [["Royals", "Tigers"], ["KC", "DET"]]);
  assert.deepEqual(d.sampleTitles.SX_BET, { "MONEYLINE/2": ["Game winner"], "MONEYLINE+INNING/2": ["First inning"] });
  assert.equal(d.gamesWithVenueOffWinner, 0);
  assert.ok(!/KALSHI|Double Double/.test(JSON.stringify(d)), "no other venue of the feed is named");
  assert.ok(s.games.find((g) => g.name === "Royals @ Tigers")!.outcomes.every((o) => o.quotes.every((q) => q.venue !== "sx_bet")), "and the venue left apart is not on the game");

  // a venue named only on a market this does not read as the winner market: the market is shown, with the part of the game the feed gives it
  const off: Market[] = [split[0], { id: "g", title: "Winner", type: "MONEYLINE", period: { unit: "GAME", from: 1, to: 1 }, outcomes: [{ name: "Royals", side: "AWAY", listings: [sx("0xEF", "OUTCOME_ONE")] }, { name: "Tigers", side: "HOME", listings: [sx("0xEF", "OUTCOME_TWO")] }] }, split[2]];
  const offShape = eventShape(off);
  assert.equal(offShape.split, false);
  assert.deepEqual(offShape.others.map((m) => [m.title, m.period, m.venues]), [["Winner", "GAME 1-1", ["SX_BET"]]]);
  const offFeed = feedOf(standIn({ listEventMarkets: async (id) => (id === "e1" ? off : MARKETS[id] ?? []) }).source);
  await offFeed.discover(NOW);
  const od = (await offFeed.snapshot(NOW)).feed.diagnostics!;
  assert.equal(od.gamesWithVenueOffWinner, 1);
  assert.deepEqual(od.examples.map((e) => [e.kind, e.others.map((m) => m.period)]), [["off", ["GAME 1-1"]]]);
  // the open health check carries the counts and names nothing; the names are behind the key
  const service = new OnchainVenuesService({ feed, key: KEY, log: () => {} });
  await service.cycle(NOW);
  assert.equal((service.health().diagnostics as { winner: { apart: number } }).winner.apart, 1);
  assert.deepEqual(Object.keys(service.health().diagnostics as object).sort(), ["games", "gamesByVenue", "gamesNamingTwo", "gamesWithVenueOffWinner", "winner"]);
  assert.ok(!/Royals|Tigers|Belgium|Game winner|Moneyline/.test(JSON.stringify(service.health())), "no game, team or market title");
  const answer = (path: string): { status: number; body: string } => {
    const got = { status: 404, body: "" };
    const res = { writeHead: (st: number) => { got.status = st; }, end: (b: string) => { got.body = b; } } as unknown as import("node:http").ServerResponse;
    service.handle({} as import("node:http").IncomingMessage, res, new URL(`http://x${path}`));
    return got;
  };
  assert.equal(answer("/api/diagnostics").status, 404, "without the key it is not there");
  assert.equal(answer("/api/diagnostics?k=wrong-key-of-twenty-chars").status, 404);
  const keyed = answer(`/api/diagnostics?k=${KEY}`);
  assert.equal(keyed.status, 200);
  const named = JSON.parse(keyed.body) as { catalog: { examples: { kind: string; game: string }[]; sampleTitles: Record<string, unknown> }; limitless: { state: string } };
  assert.deepEqual(named.catalog.examples.map((e) => [e.kind, e.game]), [["apart", "Royals @ Tigers"]]);
  assert.ok(named.catalog.sampleTitles.SX_BET);
  assert.equal(named.limitless.state, "listed");
});

test("onchain Limitless: the venue's own public list, when the partner refuses its copy; a group becomes one market a pick, closing a day after the start", async () => {
  // the shape its public list had on 13 November 2026
  const group = {
    title: "UEFA NL, Belgium vs Italy",
    categories: ["Football Matches"],
    markets: [
      { title: "Belgium", slug: "belgium-1794301201905", tokens: { yes: "LB", no: "LBn" }, expirationTimestamp: NOW + 32 * 3_600_000, expired: false, metadata: { startMatchTimestampInUTC: (NOW + 8 * 3_600_000) / 1000 } },
      // one with no start named: placed by its close, a day after the start
      { title: "Italy", slug: "italy-1794301201906", tokens: { yes: "LI", no: "LIn" }, expirationTimestamp: NOW + 32 * 3_600_000, expired: false },
      // one that closes two months on: placed by the start it names
      { title: "Draw", slug: "draw-1794301201907", tokens: { yes: "LD", no: "LDn" }, expirationTimestamp: NOW + 1464 * 3_600_000, expired: false, metadata: { startMatchTimestampInUTC: (NOW + 8 * 3_600_000) / 1000 } },
      { title: "Old", slug: "old", tokens: { yes: "x", no: "y" }, expirationTimestamp: NOW, expired: true },
      { title: "No tokens", slug: "nt" },
    ],
  };
  const markets = groupToMarkets(group);
  assert.deepEqual(markets.map((m) => [m.marketSlug, m.title]), [["belgium-1794301201905", "UEFA NL, Belgium vs Italy: Belgium"], ["italy-1794301201906", "UEFA NL, Belgium vs Italy: Italy"], ["draw-1794301201907", "UEFA NL, Belgium vs Italy: Draw"]]);
  assert.deepEqual(markets[0].outcomes, [{ name: "Yes", tokenId: "LB" }, { name: "No", tokenId: "LBn" }]);
  assert.equal(markets[0].expiresAt, at(32));
  assert.deepEqual(markets.map((m) => m.startsAt), [at(8), undefined, at(8)]);
  assert.ok(isLimitlessSports(markets[0]));
  assert.deepEqual(groupToMarkets({ title: "x" }), []);

  // paged 25 at a time until the count it names is reached
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(String(url));
    const q = new URL(String(url)).searchParams;
    // the single markets are asked for after the groups: none listed here
    if (q.get("tradeType") !== "group") return new Response(JSON.stringify({ data: [], totalMarketsCount: 0 }), { status: 200 });
    const page = Number(q.get("page"));
    return new Response(JSON.stringify({ data: page <= 2 ? Array.from({ length: page === 1 ? 25 : 3 }, () => group) : [], totalMarketsCount: 28 }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.equal((await readLimitlessPublicGames({ fetchImpl, pauseMs: 0 })).length, 28 * 3);
  assert.deepEqual(asked.map((u) => new URL(u).search), ["?tradeType=group&automationType=sports&page=1&limit=25", "?tradeType=group&automationType=sports&page=2&limit=25", "?tradeType=clob&automationType=manual&page=1&limit=25"]);
  await assert.rejects(readLimitlessPublicGames({ fetchImpl: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch, pauseMs: 0 }), /Limitless public list 503/);

  // in the feed: the partner refuses, the venue's list is read, and a close 24 hours after the start is the same game (Belgium vs Italy starts 8 hours out)
  const { source } = standIn({ listLimitlessMarkets: async () => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "not permitted")), listLimitlessPublic: async () => markets });
  const feed = feedOf(source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  assert.deepEqual(s.feed.limitless, { state: "listed", source: "venue", markets: 3, sports: 3, matched: 3, startsInWindow: 2, matchedInWindow: 2 }, "two of the three name a start, and both are tied");
  assert.match(s.feed.notes.join(" "), /not allowed to read the partner's Limitless list \(403\); its game markets were read from Limitless's own public list instead/);
  assert.deepEqual(s.games[1].outcomes.map((o) => o.quotes.find((q) => q.venue === "limitless")?.matchedBy), ["names", "names", "names"]);
  assert.match(renderOnchainHtml({ board: buildBoard(s), coverage: s.coverage, unmatchedLimitless: s.unmatchedLimitless, feed: s.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 }), /read from Limitless's own public list of game markets, because the partner's list is refused to this key/);
});

test("onchain Limitless: a game the feed names by short codes is found by its two outcomes; a market left over is shown with the games that start when it does", async () => {
  const { source } = standIn({
    // the feed's own name for the game is codes, as it is for US leagues ("WSH @ NJD")
    listEvents: async (id) => (id === "unl" ? [{ ...EVENTS.unl[0], name: "BEL v ITA" }] : EVENTS[id] ?? []),
    listLimitlessMarkets: async () => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "not permitted")),
    listLimitlessPublic: async () => [
      { marketSlug: "bel", title: "UEFA NL, Belgium vs Italy: Belgium", categories: ["Sports"], expiresAt: at(32), startsAt: at(8), outcomes: [{ name: "Yes", tokenId: "LB" }, { name: "No", tokenId: "LBn" }] },
      { marketSlug: "lat", title: "UEFA NL, Latvia vs Armenia: Latvia", categories: ["Sports"], expiresAt: at(31), startsAt: at(7), outcomes: [{ name: "Yes", tokenId: "LL" }, { name: "No", tokenId: "LLn" }] },
      { marketSlug: "lat-d", title: "UEFA NL, Latvia vs Armenia: Draw", categories: ["Sports"], expiresAt: at(31), startsAt: at(7), outcomes: [{ name: "Yes", tokenId: "LLd" }, { name: "No", tokenId: "LLdn" }] },
    ],
  });
  const feed = feedOf(source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  assert.equal(s.feed.limitless.matched, 1);
  assert.equal(s.games.find((g) => g.name === "BEL v ITA")?.outcomes[0].quotes.find((q) => q.venue === "limitless")?.matchedBy, "names");
  assert.deepEqual([s.feed.limitless.startsInWindow, s.feed.limitless.matchedInWindow], [3, 1]);
  const service = new OnchainVenuesService({ feed, key: KEY, log: () => {} });
  await service.cycle(NOW);
  assert.deepEqual(service.health().limitless, { state: "listed", source: "venue", markets: 3, sports: 3, matched: 1, startsInWindow: 3, matchedInWindow: 1 }, "the open check: counts, and no market left over is named");
  assert.deepEqual(s.feed.limitless.unmatchedSample, [
    { game: "Latvia vs Armenia", startsAt: at(7), gamesStartingThen: 2, sample: ["Royals @ Tigers [Royals / Tigers]", "BEL v ITA [Belgium / Draw / Italy]"], listedStartingThen: 2, listedAlike: [], competitionsThen: ["MLB", "UEFA Nations League"] },
  ]);
});

test("onchain Limitless: a market that could be either of two games is tied to neither", async () => {
  // the same two teams on consecutive days, and one market that closes inside both games' windows
  const { source } = standIn({
    listEvents: async (id) => (id === "mlb" ? [EVENTS.mlb[0], { id: "e1b", name: "Royals @ Tigers", competitionId: "mlb", startTime: at(30), status: "SCHEDULED" }] : EVENTS[id] ?? []),
    listEventMarkets: async (id) => MARKETS[id === "e1b" ? "e1" : id] ?? [],
    listLimitlessMarkets: async () => ({ markets: [{ marketSlug: "kc-det", title: "MLB, Royals vs Tigers", categories: ["Sports"], expiresAt: at(30), outcomes: [{ name: "Royals", tokenId: "LR" }, { name: "Tigers", tokenId: "LT" }] }], nextPageToken: null }),
  });
  const feed = feedOf(source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  assert.equal(s.games.filter((g) => g.name === "Royals @ Tigers").length, 2);
  assert.ok(s.games.every((g) => g.outcomes.every((o) => o.quotes.every((q) => q.venue !== "limitless"))));
  assert.deepEqual(s.unmatchedLimitless, ["MLB, Royals vs Tigers"]);
  assert.equal(s.feed.limitless.matched, 0);
});

// the shape a single winner market had on Limitless's public list on 21 November 2026
const single = (over: Record<string, unknown> = {}, meta: Record<string, unknown> = {}): Record<string, unknown> => ({
  title: "Royals vs. Tigers",
  slug: "royals-vs-tigers-1795255201696",
  marketType: "single",
  automationType: "manual",
  categories: ["Sports"],
  tokens: { yes: "LR", no: "LT" },
  expirationTimestamp: NOW + 30 * 3_600_000,
  expired: false,
  metadata: { homeTeam: "Royals", awayTeam: "Tigers", outcomeLabels: { "0": "Royals", "1": "Tigers" }, mlbMoneyline: true, externalProvider: "polymarket", startMatchTimestampInUTC: (NOW + 6 * 3_600_000) / 1000, ...meta },
  ...over,
});

test("onchain Limitless: a single winner market is read only when the venue names which side each token is", () => {
  assert.deepEqual(singleToMarket(single()), {
    marketSlug: "royals-vs-tigers-1795255201696",
    title: "Royals vs. Tigers",
    categories: ["Sports", "Sports"],
    expiresAt: at(30),
    startsAt: at(6),
    sides: ["Royals", "Tigers"],
    // label 0 is the Yes token, label 1 the No token
    outcomes: [{ name: "Royals", tokenId: "LR" }, { name: "Tigers", tokenId: "LT" }],
  });
  // the labels the other way round: Yes is still label 0
  assert.deepEqual(singleToMarket(single({}, { outcomeLabels: { "0": "Tigers", "1": "Royals" } }))?.outcomes, [{ name: "Tigers", tokenId: "LR" }, { name: "Royals", tokenId: "LT" }]);
  assert.ok(singleToMarket(single({}, { mlbMoneyline: undefined, binaryMarketType: "moneyline" })), "a winner market said the other way");

  assert.equal(singleToMarket(single({}, { outcomeLabels: undefined })), null, "no labels (esports, tennis and cricket on that day): which side Yes is, is not guessed");
  assert.equal(singleToMarket(single({}, { outcomeLabels: { "0": "Royals" } })), null);
  assert.equal(singleToMarket(single({}, { outcomeLabels: { "0": "Royals", "1": "Tigers", "2": "Draw" } })), null, "three ways to end is not this shape");
  assert.equal(singleToMarket(single({}, { outcomeLabels: { "0": "Royals", "1": "Royals" } })), null);
  assert.equal(singleToMarket(single({}, { mlbMoneyline: undefined })), null, "not said to be a winner market");
  assert.equal(singleToMarket(single({}, { mlbMoneyline: undefined, binaryMarketType: "spreads" })), null, "a spread carries team names too");
  assert.equal(singleToMarket(single({}, { outcomeLabels: { "0": "Over", "1": "Under" } })), null, "labels that are not its two sides");
  assert.equal(singleToMarket(single({}, { homeTeam: undefined })), null);
  assert.equal(singleToMarket(single({}, { startMatchTimestampInUTC: undefined })), null, "no start named");
  assert.equal(singleToMarket(single({ expired: true })), null);
  assert.equal(singleToMarket(single({ tokens: { yes: "LR" } })), null);
  assert.equal(singleToMarket(single({ marketType: "group" })), null);
  assert.equal(singleToMarket(single({ metadata: null })), null);
});

test("onchain Limitless: the single markets are read after the groups, and tied by the sides the venue names, whatever the title says", async () => {
  const group = { title: "UEFA NL, Belgium vs Italy", categories: ["Football Matches"], markets: [{ title: "Belgium", slug: "bel", tokens: { yes: "LB", no: "LBn" }, expirationTimestamp: NOW + 32 * 3_600_000, metadata: { startMatchTimestampInUTC: (NOW + 8 * 3_600_000) / 1000 } }] };
  const singles = [
    // a title this page's own reading of titles would leave alone
    single({ title: "MLB Night: Royals vs. Tigers (Main Card)" }),
    single({ title: "Cloud9 vs Maryville University", slug: "c9" }, { homeTeam: "Cloud9", awayTeam: "Maryville University", outcomeLabels: undefined, mlbMoneyline: undefined }),
    single({ title: "Spread: Royals (-1.5)", slug: "sp" }, { mlbMoneyline: undefined, binaryMarketType: "spreads" }),
  ];
  const asked: string[] = [];
  let singlesDown = false;
  const fetchImpl = (async (url: string) => {
    asked.push(new URL(String(url)).search);
    const q = new URL(String(url)).searchParams;
    if (q.get("tradeType") === "group") return new Response(JSON.stringify({ data: [group], totalMarketsCount: 1 }), { status: 200 });
    if (singlesDown) return new Response("no", { status: 502 });
    return new Response(JSON.stringify({ data: singles, totalMarketsCount: 3 }), { status: 200 });
  }) as unknown as typeof fetch;

  assert.deepEqual((await readLimitlessPublicSingles({ fetchImpl, pauseMs: 0 })).map((m) => m.marketSlug), ["royals-vs-tigers-1795255201696"], "of the three, the one winner market with its sides named");
  asked.length = 0;
  const said: string[] = [];
  const markets = await readLimitlessPublicGames({ fetchImpl, pauseMs: 0, onPartial: (n) => said.push(n) });
  assert.deepEqual(asked, ["?tradeType=group&automationType=sports&page=1&limit=25", "?tradeType=clob&automationType=manual&page=1&limit=25"]);
  assert.deepEqual(markets.map((m) => m.marketSlug), ["bel", "royals-vs-tigers-1795255201696"]);
  assert.deepEqual(said, []);

  // in the feed, with the partner's list refused: the game's two outcomes are tied, Yes to label 0
  const { source } = standIn({ listLimitlessMarkets: async () => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "not permitted")), listLimitlessPublic: async () => markets });
  const feed = feedOf(source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  assert.deepEqual(s.feed.limitless, { state: "listed", source: "venue", markets: 2, sports: 2, matched: 3, startsInWindow: 2, matchedInWindow: 2, sided: { markets: 1, matched: 2 } });
  const kc = s.games.find((g) => g.name === "Royals @ Tigers")!;
  assert.deepEqual(kc.outcomes.map((o) => [o.name, o.quotes.find((q) => q.venue === "limitless")?.id]), [["Royals", "royals-vs-tigers-1795255201696 LR"], ["Tigers", "royals-vs-tigers-1795255201696 LT"]]);
  assert.deepEqual(s.unmatchedLimitless, []);
  assert.match(renderOnchainHtml({ board: buildBoard(s), coverage: s.coverage, unmatchedLimitless: s.unmatchedLimitless, feed: s.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 }), /Of the venue's own list, 1 are single winner markets whose two sides it names \(label 0 is its Yes token\), 2 outcomes tied from them/);
  const service = new OnchainVenuesService({ feed, key: KEY, log: () => {} });
  await service.cycle(NOW);
  assert.deepEqual((service.health().limitless as { sided?: unknown }).sided, { markets: 1, matched: 2 }, "the open check carries the two counts");

  // the same market on the partner's list, titled alike with outcomes Yes and No: the venue's reading of it is the one used
  const both = feedOf(
    standIn({
      listLimitlessMarkets: async () => ({ markets: [{ marketSlug: "royals-vs-tigers-1795255201696", title: "Royals vs. Tigers", categories: ["Sports"], expiresAt: at(30), outcomes: [{ name: "Yes", tokenId: "LR" }, { name: "No", tokenId: "LT" }] }], nextPageToken: null }),
      listLimitlessPublic: async () => markets,
      limitlessKey: true,
    }).source,
  );
  await both.discover(NOW);
  const b = await both.snapshot(NOW);
  assert.deepEqual([b.feed.limitless.source, b.feed.limitless.matched, b.feed.limitless.sided, b.feed.limitless.partnerOnly], ["both", 3, { markets: 1, matched: 2 }, { markets: 0, sports: 0, matched: 0 }]);

  // the single markets do not answer: the groups are kept, and the page is told
  singlesDown = true;
  const partial = await readLimitlessPublicGames({ fetchImpl, pauseMs: 0, onPartial: (n) => said.push(n) });
  assert.deepEqual(partial.map((m) => m.marketSlug), ["bel"]);
  assert.match(said.join(" "), /Limitless's single game markets were not read \(Limitless public list 502\): its games listed that way are left off until the next catalog read/);
  const told = feedOf(standIn({ listLimitlessMarkets: async () => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "not permitted")), listLimitlessPublic: (say) => readLimitlessPublicGames({ fetchImpl, pauseMs: 0, ...(say ? { onPartial: say } : {}) }) }).source);
  await told.discover(NOW);
  const t = await told.snapshot(NOW);
  assert.match(t.feed.notes.join(" "), /Limitless's single game markets were not read/);
  assert.equal(t.feed.limitless.matched, 1, "the football market is tied as before");
});

test("onchain Limitless: a team written longer on one list than the other is tied when it leaves one game and one outcome", async () => {
  // Limitless's spelling against the catalog's, as read on 21 November 2026
  const brest = (pick: string, token: string) => ({ marketSlug: `sb-${token}`, title: `Ligue 1, Strasbourg vs Stade Brestois 29: ${pick}`, categories: ["Football Matches", "Sports"], expiresAt: at(32), startsAt: at(8), outcomes: [{ name: "Yes", tokenId: token }, { name: "No", tokenId: `${token}n` }] });
  const own = [brest("Strasbourg", "S"), brest("Draw", "D"), brest("Stade Brestois 29", "B")];
  const game: SportEvent = { id: "e7", name: "Stade Brest 29 @ Strasbourg Alsace", competitionId: "unl", startTime: at(8), status: "SCHEDULED" };
  const market: Market = { id: "m7", title: "Match result", type: "MONEYLINE", outcomes: [{ name: "Draw", side: "DRAW", listings: [pm("XD")] }, { name: "RC Strasbourg Alsace", side: "HOME", listings: [pm("XS")] }, { name: "Stade Brest 29", side: "AWAY", listings: [pm("XB")] }] };
  const refuse = async (): Promise<never> => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "not permitted"));
  const run = async (events: SportEvent[]): Promise<Snapshot> => {
    const feed = feedOf(standIn({ listEvents: async (id) => (id === "unl" ? events : []), listEventMarkets: async (id) => (id === "e2" ? MARKETS.e2 : [market]), listLimitlessMarkets: refuse, listLimitlessPublic: async () => own }).source);
    await feed.discover(NOW);
    return feed.snapshot(NOW);
  };
  const s = await run([game]);
  assert.equal(s.feed.limitless.matched, 3);
  assert.deepEqual(s.games[0].outcomes.map((o) => [o.name, o.quotes.find((q) => q.venue === "limitless")?.id]), [["Draw", "sb-D D"], ["RC Strasbourg Alsace", "sb-S S"], ["Stade Brest 29", "sb-B B"]]);

  // two games at that hour it could be by the longer spelling: neither
  const two = await run([game, { ...game, id: "e8", name: "Stade Brestoise 29 @ Strasbourg Alsace" }]);
  assert.equal(two.feed.limitless.matched, 0);
  assert.equal(two.unmatchedLimitless.length, 3);
});

test("onchain Limitless: when the partner's list answers, the venue's own list is read beside it: what was tied before stays tied, and only the rest comes from the partner", async () => {
  // the venue's list: the game's three children, each naming the start
  const picks = [["bel", "Belgium", "LB"], ["draw", "Draw", "LD"], ["ita", "Italy", "LI"]];
  const own = picks.map(([k, pick, token]) => ({ marketSlug: `bel-ita-${k}`, title: `UEFA NL, Belgium vs Italy: ${pick}`, categories: ["Football Matches", "Sports"], expiresAt: at(32), startsAt: at(8), outcomes: [{ name: "Yes", tokenId: token }, { name: "No", tokenId: `${token}n` }] }));
  // the partner's copies of those three under titles this page could not read, and said twice; its other three as they come
  const bare = LIMITLESS.slice(0, 3).map((m) => ({ ...m, title: m.title.split(": ")[1] }));
  const partner: FeedSource["listLimitlessMarkets"] = async (token) => (token ? { markets: [...bare, ...LIMITLESS.slice(3)], nextPageToken: null } : { markets: bare, nextPageToken: "p2" });
  const { source } = standIn({ listLimitlessMarkets: partner, listLimitlessPublic: async () => own, limitlessKey: true });
  const feed = feedOf(source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  assert.deepEqual(s.feed.limitless, {
    state: "listed",
    source: "both",
    ownKey: true,
    markets: 6,
    sports: 5,
    matched: 5,
    startsInWindow: 3,
    matchedInWindow: 3,
    // the later Belgium game, the Royals game and the crypto market; the Royals game's two outcomes are tied
    partnerOnly: { markets: 3, sports: 2, matched: 2 },
    partnerOnlySample: ["UEFA NL, Belgium vs Italy: Italy [Yes / No]", "MLB, Royals vs Tigers [Royals / Tigers]"],
  });
  const bel = s.games.find((g) => g.name === "Belgium vs Italy")!;
  assert.deepEqual(bel.outcomes.map((o) => o.quotes.filter((q) => q.venue === "limitless").length), [1, 1, 1], "the three children are tied from the venue's list, whatever the partner calls them");
  assert.equal(s.games.find((g) => g.name === "Royals @ Tigers")!.outcomes.filter((o) => o.quotes.some((q) => q.venue === "limitless")).length, 2, "and the single market only the partner lists is tied too");
  assert.deepEqual(s.unmatchedLimitless, ["UEFA NL, Belgium vs Italy: Italy"]);
  assert.deepEqual(s.feed.notes, []);
  const page = renderOnchainHtml({ board: buildBoard(s), coverage: s.coverage, unmatchedLimitless: s.unmatchedLimitless, feed: s.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 });
  assert.match(page, /read from the partner's list \(with the Limitless key\) and Limitless's own public list together: 6 open markets listed, 5 of them sports, 5 tied to an outcome of a game here\. Only on the partner's list: 2 sports markets, 2 outcomes tied from them/);

  // the open check: counts and no title; the titles are behind the page's key
  const service = new OnchainVenuesService({ feed, key: KEY, limitlessKey: "set", log: () => {} });
  await service.cycle(NOW);
  const open = service.health() as { limitlessKey: string; limitless: Record<string, unknown> };
  assert.equal(open.limitlessKey, "set");
  assert.deepEqual(open.limitless.partnerOnly, { markets: 3, sports: 2, matched: 2 });
  assert.ok(!("partnerOnlySample" in open.limitless) && !/Royals|Belgium/.test(JSON.stringify(open)));
  assert.equal((service.diagnostics().limitless as { partnerOnlySample: string[] }).partnerOnlySample.length, 2);
  assert.equal(new OnchainVenuesService({ feed: null, key: KEY, log: () => {} }).health().limitlessKey, "not set");

  // the venue's list does not answer: the partner's is used alone, as its titles and closes allow, and that is said
  const alone = feedOf(standIn({ listLimitlessPublic: async () => Promise.reject(new Error("Limitless public list 503")) }).source);
  await alone.discover(NOW);
  const a = await alone.snapshot(NOW);
  assert.deepEqual(a.feed.limitless, { state: "listed", source: "partner", markets: 6, sports: 5, matched: 5 });
  assert.match(a.feed.notes.join(" "), /Limitless's own public list was not read \(Limitless public list 503\), so the partner's list was used alone/);

  // a key of its own that the partner still refuses: said as that key, and the venue's list serves as before
  const refused = feedOf(standIn({ listLimitlessMarkets: async () => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "not permitted")), listLimitlessPublic: async () => own, limitlessKey: true }).source);
  await refused.discover(NOW);
  const r = await refused.snapshot(NOW);
  assert.deepEqual(r.feed.limitless, { state: "listed", source: "venue", ownKey: true, markets: 3, sports: 3, matched: 3, startsInWindow: 3, matchedInWindow: 3 });
  assert.match(r.feed.notes.join(" "), /the Limitless key is not allowed to read the partner's Limitless list \(403\); its game markets were read from Limitless's own public list instead/);
  assert.match(renderOnchainHtml({ board: buildBoard(r), coverage: r.coverage, unmatchedLimitless: r.unmatchedLimitless, feed: r.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 }), /because the partner's list is refused to the Limitless key/);

  // and why: the partner's own word on what that key is, with no id of the key or the pod
  const no = async (): Promise<never> => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "not permitted"));
  const kind = async (limitlessWhoami: FeedSource["limitlessWhoami"]): Promise<string> => {
    const f = feedOf(standIn({ listLimitlessMarkets: no, listLimitlessPublic: async () => own, limitlessKey: true, limitlessWhoami }).source);
    await f.discover(NOW);
    return (await f.snapshot(NOW)).feed.notes.join(" ");
  };
  const dataKey = await kind(async () => ({ keyId: "key-id-1234", credentialId: "cred-5678", podId: null as unknown as string, scope: "organization", capabilities: ["data"] }));
  assert.match(dataKey, /the Limitless key is not allowed to read the partner's Limitless list \(403\): the partner says it is a data key, scope organization, tied to no pod; its game markets were read from Limitless's own public list instead/);
  const tradeKey = await kind(async () => ({ keyId: "key-id-1234", credentialId: "cred-5678", podId: "pod-9012", scope: "trader", capabilities: ["trade"] }));
  assert.match(tradeKey, /\(403\): the partner says it is a trade key, scope trader, tied to a pod;/);
  assert.ok(!/key-id-1234|cred-5678|pod-9012/.test(dataKey + tradeKey), "no id goes on the page");
  assert.match(await kind(async () => Promise.reject(new Error("aggregator 401 on /v1/whoami"))), /\(403\): what kind of key it is was not read \(aggregator 401 on \/v1\/whoami\);/);
  // the feed's own key refused, with no second key: nothing more is asked
  let askedWho = 0;
  const plain = feedOf(standIn({ listLimitlessMarkets: no, listLimitlessPublic: async () => own, limitlessWhoami: async () => { askedWho += 1; return { keyId: "k", credentialId: "c", podId: "p", scope: "trader", capabilities: ["trade"] }; } }).source);
  await plain.discover(NOW);
  assert.equal(askedWho, 0);
});

test("onchain service: a second key, when set, signs the partner's Limitless list and nothing else; the feed key signs the rest", async () => {
  const FEED_SEED = "11".repeat(32);
  const LIST_SEED = "22".repeat(32);
  const base = { AGGREGATOR_KEY_ID: "feed-key", AGGREGATOR_PRIVATE_KEY_HEX: FEED_SEED, AGGREGATOR_API_HOST: "https://partner.test", LIMITLESS_PUBLIC_HOST: "https://venue.test" };
  const asked: { method: string; host: string; path: string; key: string | null }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    asked.push({ method: init?.method ?? "GET", host: u.host, path: u.pathname, key: headers["PX-Key-Id"] ?? null });
    const body = u.pathname === "/v1/time" ? { time: Math.floor(Date.now() / 1000) } : u.pathname === "/v1/limitless/markets" ? { markets: [], nextPageToken: null } : u.pathname === "/v1/sports" ? { sports: [] } : u.host === "venue.test" ? { data: [] } : { keyId: "k", credentialId: "c", podId: null, scope: "organization", capabilities: ["data"] };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  const by = (key: string | null): string[] => asked.filter((a) => a.key === key).map((a) => `${a.method} ${a.host}${a.path}`);

  const two = onchainSourceFromEnv({ ...base, ONCHAIN_LIMITLESS_KEY_ID: "list-key", ONCHAIN_LIMITLESS_PRIVATE_KEY_HEX: LIST_SEED }, fetchImpl)!;
  assert.equal(two.limitlessKey, "set");
  assert.equal(two.source.limitlessKey, true);
  await two.source.time();
  await two.source.whoami();
  await two.source.listSports();
  await two.source.listLimitlessMarkets();
  await two.source.listLimitlessMarkets("p2");
  await two.source.listLimitlessPublic!();
  assert.deepEqual(by("list-key"), ["GET partner.test/v1/time", "GET partner.test/v1/limitless/markets", "GET partner.test/v1/limitless/markets"], "the partner's clock once, then the list: nothing else");
  await two.source.limitlessWhoami!();
  assert.equal(by("list-key").at(-1), "GET partner.test/v1/whoami", "and who it is, when the feed asks after a refusal");
  assert.ok(asked.every((a) => a.method === "GET"));
  assert.deepEqual(by("feed-key"), ["GET partner.test/v1/time", "GET partner.test/v1/whoami", "GET partner.test/v1/sports"]);
  assert.deepEqual(by(null), ["GET venue.test/markets/active", "GET venue.test/markets/active"], "the venue's own list, its groups and then its single markets, carries no key");

  // unset: the list is asked with the feed key, as before
  asked.length = 0;
  const one = onchainSourceFromEnv(base, fetchImpl)!;
  assert.equal(one.limitlessKey, "not set");
  assert.equal(one.source.limitlessKey, false);
  assert.equal(one.source.limitlessWhoami, undefined);
  await one.source.listLimitlessMarkets();
  assert.deepEqual(by("feed-key"), ["GET partner.test/v1/limitless/markets"]);

  // half of it, or a value that is not a key: no request is made with it, the reason is said without the value, and the feed's fallback takes over
  asked.length = 0;
  const half = onchainSourceFromEnv({ ...base, ONCHAIN_LIMITLESS_KEY_ID: "list-key" }, fetchImpl)!;
  assert.equal(half.limitlessKey, "unusable");
  await assert.rejects(half.source.listLimitlessMarkets(), /the Limitless key on this service is unusable \(only one of ONCHAIN_LIMITLESS_KEY_ID and ONCHAIN_LIMITLESS_PRIVATE_KEY_HEX is set\)/);
  const bad = onchainSourceFromEnv({ ...base, ONCHAIN_LIMITLESS_KEY_ID: "list-key", ONCHAIN_LIMITLESS_PRIVATE_KEY_HEX: "not-a-key-value" }, fetchImpl)!;
  assert.equal(bad.limitlessKey, "unusable");
  const said = await bad.source.listLimitlessMarkets().then(() => "", (err: Error) => err.message);
  assert.match(said, /unusable \(aggregator key: expected a 64-hex Ed25519 seed or a PKCS8 PEM\)/);
  assert.ok(!said.includes("not-a-key-value"));
  assert.deepEqual(asked, []);

  assert.equal(onchainSourceFromEnv({ ONCHAIN_LIMITLESS_KEY_ID: "list-key", ONCHAIN_LIMITLESS_PRIVATE_KEY_HEX: LIST_SEED }, fetchImpl), null, "no feed key: nothing is read, with or without the second key");
});

test("onchain feed: a key that may not read the Limitless list is said in words and the other two venues are still read", async () => {
  const { source } = standIn({ listLimitlessMarkets: async () => Promise.reject(new AggregatorApiError(403, "FORBIDDEN", "venue paths need a trade key")) });
  const feed = feedOf(source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  assert.equal(s.feed.limitless.state, "refused");
  assert.match(s.feed.notes.join(" "), /not allowed to read the partner's Limitless list \(403\), and Limitless's own public list was not read either \(no other list to read\)/);
  assert.equal(s.games.length, 2);
  assert.ok(s.games.every((g) => g.outcomes.every((o) => o.quotes.every((q) => q.venue !== "limitless"))));
  assert.ok(s.games[0].outcomes[0].quotes[0].book);
});

test("onchain feed: the partner's own Limitless listing is used when it gives one, ahead of the names", async () => {
  const mapped: Market[] = [{ ...MARKETS.e2[0], outcomes: MARKETS.e2[0].outcomes.map((o) => (o.name === "Belgium" ? { ...o, listings: [...o.listings, { venue: "LIMITLESS", marketSlug: "bel-ita-bel", tokenId: "LB", executable: true }] } : o)) }];
  const { source } = standIn({ listEventMarkets: async (id) => (id === "e2" ? mapped : MARKETS[id] ?? []) });
  const feed = feedOf(source);
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  const q = s.games[1].outcomes[0].quotes.filter((x) => x.venue === "limitless");
  assert.equal(q.length, 1);
  assert.equal(q[0].matchedBy, "feed");
  assert.equal(q[0].executable, true);
  near(q[0].book?.bids[0].price, 0.43);
  assert.equal(s.games[1].outcomes[2].quotes.find((x) => x.venue === "limitless")?.matchedBy, "names");
});

test("onchain feed: a refused key and a dead stream are words on the page, never a throw", async () => {
  const refused = feedOf(standIn({ listSports: async () => Promise.reject(new AggregatorApiError(401, "UNAUTHORIZED", "bad signature")) }).source);
  await refused.discover(NOW);
  const none = await refused.snapshot(NOW);
  assert.equal(none.games.length, 0);
  assert.match(none.feed.notes.join(" "), /refused the key \(401 UNAUTHORIZED\)/);

  const dead = feedOf(standIn().source, async () => Promise.reject(new Error("aggregator stream closed before any frame (1006)")));
  await dead.discover(NOW);
  const s = await dead.snapshot(NOW);
  assert.equal(s.games.length, 2);
  assert.equal(s.feed.books.read, 0);
  assert.ok((s.feed.books.errors.STREAM ?? 0) > 0);
  assert.match(s.games[0].outcomes[0].quotes[0].error ?? "", /STREAM: aggregator stream closed/);
});

// ── the board ─────────────────────────────────────────────────────────────────

test("onchain board: leaving at home against a cover bought on the best venue, with each venue's fee in", async () => {
  const b = buildBoard(await snapshotOf());
  assert.equal(b.games.length, 2);
  assert.equal(b.comparable, 2);

  const royals = b.games[0].outcomes[0];
  const pmCell = royals.cells.polymarket!;
  assert.deepEqual([pmCell.bidCents, pmCell.askCents, pmCell.bidShares, pmCell.askShares], [44, 46, 500, 300]);
  near(pmCell.allInBid, 44 - 0.05 * 0.44 * 0.56 * 100, 0.006);
  assert.equal(pmCell.ageMs, 2000);
  const sxCell = royals.cells.sx_bet!;
  assert.deepEqual([sxCell.bidCents, sxCell.askCents, sxCell.bidShares, sxCell.askShares], [47, 50, 1000, 1000]);
  near(sxCell.allInBid, 47 - 0.47, 0.006);
  assert.equal(royals.cells.limitless!.matchedBy, "names");
  near(royals.midGap, 48.5 - 45, 1e-6);

  // a Royals holder's cover is the Tigers: Polymarket asks 56 (57.23 with its fee), SX Bet asks 53 (53.47 with its fee)
  const lockPm = royals.locks.find((k) => k.home === "polymarket")!;
  assert.equal(lockPm.cover?.legs.length, 1);
  assert.equal(lockPm.cover?.legs[0].venue, "sx_bet");
  near(lockPm.cover?.legs[0].allInAsk, 53 + 0.47, 0.006);
  near(lockPm.cover?.value, 100 - 53.47, 0.006);
  near(lockPm.homeExit, 42.77, 0.006);
  near(lockPm.betterBy, 46.53 - 42.77, 0.011);
  assert.equal(lockPm.elsewhere, true);
  // for a holder already on SX Bet the same cover is at home: it is not counted as a cover elsewhere
  const lockSx = royals.locks.find((k) => k.home === "sx_bet")!;
  assert.equal(lockSx.elsewhere, false);
  near(lockSx.betterBy, 46.53 - 46.53, 0.011);

  // three-way: a Belgium holder's cover is the draw and Italy, each where it is cheapest
  const belgium = b.games[1].outcomes[0];
  const k = belgium.locks.find((x) => x.home === "polymarket")!;
  assert.deepEqual(k.cover?.legs.map((l) => [l.outcome, l.venue]), [["Draw", "polymarket"], ["Italy", "limitless"]]);
  near(k.cover?.cost, 28 + 0.05 * 0.28 * 0.72 * 100 + 24 + 0.05 * 0.24 * 0.76 * 100, 0.011);
  assert.equal(k.cover?.shares, 400, "the cover holds for the smaller of its legs");
  // a draw holder has no full cover on Limitless alone, and none is invented: Belgium and Italy are both on offer somewhere
  assert.ok(b.games[1].outcomes[1].locks[0].cover);

  const pmSum = b.venues.find((v) => v.venue === "polymarket")!;
  assert.equal(pmSum.games, 2);
  assert.equal(pmSum.books, 5);
  assert.equal(pmSum.crossed, 0);
  near(pmSum.medianMidSum, 99.5, 0.06);
  // SX Bet's Royals mid is 48.5 against Polymarket's 45 and Limitless's 45; its Tigers mid is 51.5 against Polymarket's 55
  near(b.venues.find((v) => v.venue === "sx_bet")!.medianGapToOthers, 3.5, 0.06);
  const limSum = b.venues.find((v) => v.venue === "limitless")!;
  assert.equal(limSum.noBook, 2, "an empty book and a book that was not read");

  const coverPm = b.cover.find((s) => s.home === "polymarket")!;
  assert.equal(coverPm.withExit, 5);
  assert.ok(coverPm.elsewhereBetter >= 1);
  assert.ok(b.best.length > 0 && b.best.every((x) => x.lock.elsewhere && (x.lock.betterBy ?? 0) > 0));
  assert.ok(b.best.every((x, i) => i === 0 || (b.best[i - 1].lock.betterBy ?? 0) >= (x.lock.betterBy ?? 0)), "largest gain first");
});

test("onchain board: a crossed book is counted and never used for an exit or a cover", () => {
  const snap: Snapshot = {
    at: at(0),
    games: [
      {
        eventId: "e", name: "A @ B", competitionId: "c", competition: "C", sport: "S", startsAt: at(1), status: "SCHEDULED", marketTitle: "Moneyline",
        outcomes: [
          { name: "A", side: "AWAY", quotes: [{ venue: "polymarket", id: "a", executable: true, matchedBy: "feed", book: { bids: [{ price: 0.6, size: 10 }], asks: [{ price: 0.55, size: 10 }], ageMs: null } }] },
          { name: "B", side: "HOME", quotes: [{ venue: "polymarket", id: "b", executable: true, matchedBy: "feed", book: { bids: [{ price: 0.4, size: 10 }], asks: [{ price: 0.42, size: 10 }], ageMs: null } }] },
        ],
      },
    ],
    coverage: [],
    unmatchedLimitless: [],
    feed: { capabilities: [], discoveredAt: at(0), discoveryMs: 1, notes: [], competitions: 1, eventsInHorizon: 1, eventsRead: 1, eventsPending: 0, eventsOverCap: 0, limitless: { state: "not_read", markets: 0, sports: 0, matched: 0 }, books: { asked: 2, read: 2, empty: 0, errors: {}, ms: 1 } },
  };
  const b = buildBoard(snap);
  assert.equal(b.venues[0].crossed, 1);
  assert.equal(b.games[0].outcomes[0].locks[0].homeExit, null);
  assert.equal(b.games[0].outcomes[1].locks[0].cover, null, "the crossed ask is not a price anyone can take on trust");
  assert.equal(b.best.length, 0);
});

// ── the page and its key ──────────────────────────────────────────────────────

const KEY = "a-key-of-twenty-chars";

function ask(service: OnchainVenuesService, path: string): { handled: boolean; status: number; type: string; body: string } {
  const out = { handled: false, status: 0, type: "", body: "" };
  const res = {
    writeHead: (status: number, headers: Record<string, string>) => {
      out.status = status;
      out.type = headers["content-type"] ?? "";
    },
    end: (body: string) => {
      out.body = body;
    },
  } as unknown as ServerResponse;
  out.handled = service.handle({} as IncomingMessage, res, new URL(path, "http://localhost"));
  return out;
}

test("onchain page: nothing is served without the key, and the open health check gives nothing away", async () => {
  const service = new OnchainVenuesService({ feed: feedOf(standIn().source), key: KEY, log: () => {} });
  await service.cycle(NOW);

  assert.equal(ask(service, "/").handled, false);
  assert.equal(ask(service, "/?k=wrong").handled, false);
  assert.equal(ask(service, `/?k=${KEY}x`).handled, false);
  assert.equal(ask(service, "/api/board").handled, false);
  assert.equal(ask(service, `/elsewhere?k=${KEY}`).handled, false);

  const page = ask(service, `/?k=${KEY}`);
  assert.equal(page.status, 200);
  assert.match(page.type, /text\/html/);
  assert.match(page.body, /Royals @ Tigers/);
  const json = JSON.parse(ask(service, `/api/board?k=${KEY}`).body) as { board: { games: unknown[] } };
  assert.equal(json.board.games.length, 2);

  const health = JSON.stringify(service.health());
  assert.ok(!health.includes(KEY));
  assert.match(health, /"page":"on"/);
  assert.match(health, /"feedKey":"set"/);
  assert.match(health, /"games":2/);

  assert.ok(keyMatches(KEY, KEY));
  assert.ok(!keyMatches(null, KEY));
  assert.ok(!keyMatches("", ""), "an empty key opens nothing");
  // a generated key with a plus sign, pasted into the link as it stands: the plus arrives as a space
  const PLUS = "jPUTYbm+ndtAQht2gTg/x+y=";
  const viaLink = (k: string): string | null => new URL(`http://x/?k=${k}`).searchParams.get("k");
  assert.equal(viaLink(PLUS), "jPUTYbm ndtAQht2gTg/x y=");
  assert.ok(keyMatches(viaLink(PLUS), PLUS), "pasted as it stands");
  assert.ok(keyMatches(viaLink(encodeURIComponent(PLUS)), PLUS), "and written out in full");
  assert.ok(!keyMatches(viaLink("jPUTYbm+ndtAQht2gTg/x+z="), PLUS));
  assert.ok(!keyMatches(viaLink("jPUTYbmndtAQht2gTg/xy="), PLUS), "the plus signs cannot be dropped");
  const plusService = new OnchainVenuesService({ feed: null, key: PLUS, log: () => {} });
  const answered = { status: 0 };
  const res = { writeHead: (s: number) => { answered.status = s; }, end: () => {} } as unknown as import("node:http").ServerResponse;
  assert.ok(plusService.handle({} as import("node:http").IncomingMessage, res, new URL(`http://x/?k=${PLUS}`)));
  assert.equal(answered.status, 200);
});

test("onchain page: a key that is unset or short turns the page off; no feed key reads nothing and says so", async () => {
  for (const key of ["", "short", "x".repeat(PAGE_KEY_MIN - 1)]) {
    const off = new OnchainVenuesService({ feed: null, key, log: () => {} });
    assert.equal(ask(off, `/?k=${key}`).handled, false);
    assert.match(String(off.health().page), /^off: its key is /);
  }
  const noFeed = new OnchainVenuesService({ feed: null, key: KEY, log: () => {} });
  await noFeed.cycle(NOW);
  assert.equal(noFeed.health().feedKey, "not set");
  assert.match(ask(noFeed, `/?k=${KEY}`).body, /The feed key is not set on this service/);
});

test("onchain page: the rendered page carries the board, the cover table and the feed's state, in the house wording", async () => {
  const s = await snapshotOf();
  const html = renderOnchainHtml({ board: buildBoard(s), coverage: s.coverage, unmatchedLimitless: s.unmatchedLimitless, feed: s.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 }, { refreshSec: 60 });
  for (const text of ["Polymarket International", "SX Bet", "Limitless", "Royals @ Tigers", "Belgium vs Italy", "by names", "Tigers on SX Bet at 53.47¢", "Leave at home", "UEFA Nations League", "can: DISCOVERY, STREAM", "docs.sx.bet/developers/fees"]) {
    assert.ok(html.includes(text), `the page says "${text}"`);
  }
  assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
  assert.match(html, /<meta http-equiv="refresh" content="60">/);
  // the wording rules the other pages are held to: no long dashes, and none of the words kept off them
  const words = html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ");
  assert.ok(!/[\u2013\u2014]/.test(words), "no en or em dash");
  for (const banned of [/\bwallets?\b/i, /\bsell(s|ing|er|ers)?\b/i, /\bsold\b/i, /\bsales?\b/i, /\bguarantee/i, /\bprotect/i]) {
    assert.ok(!banned.test(words), `the page does not say ${banned}`);
  }
  assert.ok(!html.includes("undefined") && !html.includes("NaN"));

  const waiting = renderOnchainHtml({ board: null, coverage: [], unmatchedLimitless: [], feed: { ...s.feed, discoveredAt: null, limitless: { state: "not_read", markets: 0, sports: 0, matched: 0 } }, hasFeed: true, intervalSec: 60, horizonHours: 48 });
  assert.match(waiting, /The first read is under way/);
});

// ── a whole set, or no cover ──────────────────────────────────────────────────

const lv = (price: number, size: number): { price: number; size: number } => ({ price, size });
const q = (venue: Venue, bids: { price: number; size: number }[], asks: { price: number; size: number }[]): GameRow["outcomes"][number]["quotes"][number] => ({ venue, id: `${venue}-x`, executable: true, matchedBy: "feed", book: { bids, asks, ageMs: 1000 } });
const gameOf = (eventId: string, outcomes: GameRow["outcomes"], startsAt = at(3)): GameRow => ({ eventId, name: outcomes.map((o) => o.name).join(" @ "), competitionId: "c", competition: "League", sport: "", startsAt, status: "SCHEDULED", marketTitle: "Moneyline", outcomes });
const EMPTY_SNAPSHOT: Snapshot = {
  at: at(0),
  games: [],
  coverage: [],
  unmatchedLimitless: [],
  feed: { capabilities: [], discoveredAt: at(0), discoveryMs: 1, notes: [], competitions: 1, eventsInHorizon: 1, eventsRead: 1, eventsPending: 0, eventsOverCap: 0, limitless: { state: "not_read", markets: 0, sports: 0, matched: 0 }, books: { asked: 0, read: 0, empty: 0, errors: {}, ms: 1 } },
};
const snapOf = (games: GameRow[]): Snapshot => ({ ...EMPTY_SNAPSHOT, games });

/** Hawks held on Polymarket; the Owls are on offer on Polymarket and, cheaper, on SX Bet. */
const HAWKS_OWLS = gameOf("g1", [
  { name: "Hawks", side: "AWAY", quotes: [q("polymarket", [lv(0.5, 400), lv(0.49, 400), lv(0.4, 1000)], [lv(0.52, 500)])] },
  { name: "Owls", side: "HOME", quotes: [q("polymarket", [lv(0.48, 1000)], [lv(0.5, 1000)]), q("sx_bet", [lv(0.45, 100)], [lv(0.47, 300), lv(0.49, 300)])] },
]);

/**
 * Football as it came through on 13 November 2026: two outcomes, no draw. SX Bet's two-way
 * market prices the two teams to 100; Limitless's "this team wins" markets, tied in by name,
 * price them to 74, the draw being the rest.
 */
const TWO_WAY_FOOTBALL = gameOf("f1", [
  { name: "Georgia", side: "HOME", quotes: [q("sx_bet", [lv(0.39, 1000)], [lv(0.41, 1000)]), q("limitless", [lv(0.3, 1000)], [lv(0.32, 1000)])] },
  { name: "Hungary", side: "AWAY", quotes: [q("sx_bet", [lv(0.58, 1000)], [lv(0.6, 1000)]), q("limitless", [lv(0.41, 1000)], [lv(0.43, 1000)])] },
]);

test("onchain full set: a game whose outcomes are not every way it can end has no cover, on the board or anywhere", () => {
  assert.equal(notAFullSet(HAWKS_OWLS), null);
  // the feed, or Limitless's own list, showed a draw apart from the market read
  assert.equal(notAFullSet({ ...HAWKS_OWLS, drawApart: true }), "a draw is listed apart from this market");
  // football with no draw among its outcomes: by the feed's sport, or by the league's name when it gives none
  assert.equal(notAFullSet({ ...HAWKS_OWLS, sport: "Soccer" }), "a football game read without its draw");
  for (const league of ["UEFA Nations League", "Premier League", "Africa Cup of Nations", "FIFA World Cup", "MLS", "La Liga"]) {
    assert.equal(notAFullSet({ ...HAWKS_OWLS, competition: league }), "a football game read without its draw", league);
  }
  for (const league of ["NCAA (Football)", "NFL", "NBA", "NHL", "WTA", "Challenger", "AFC Championship Game"]) assert.equal(notAFullSet({ ...HAWKS_OWLS, competition: league }), null, league);
  // the same league with its draw read is a whole set
  const threeWay = gameOf("t1", [
    { name: "Belgium", side: "HOME", quotes: [q("polymarket", [lv(0.43, 500)], [lv(0.45, 500)])] },
    { name: "Draw", side: "DRAW", quotes: [q("polymarket", [lv(0.26, 500)], [lv(0.28, 500)])] },
    { name: "Italy", side: "AWAY", quotes: [q("polymarket", [lv(0.27, 500)], [lv(0.29, 500)])] },
  ]);
  assert.equal(notAFullSet({ ...threeWay, competition: "UEFA Nations League" }), null);

  // with nothing said about the game, the prices say it: Limitless's two asks add to 75¢
  assert.equal(notAFullSet(TWO_WAY_FOOTBALL), "Limitless's asks add to 75.0¢");
  // each venue whole in itself, the two not the same bet: one of each across them costs under 97¢
  const apart = gameOf("a1", [
    { name: "A", side: "HOME", quotes: [q("polymarket", [lv(0.38, 100)], [lv(0.4, 100)]), q("sx_bet", [lv(0.48, 100)], [lv(0.5, 100)])] },
    { name: "B", side: "AWAY", quotes: [q("polymarket", [lv(0.58, 100)], [lv(0.6, 100)]), q("sx_bet", [lv(0.48, 100)], [lv(0.5, 100)])] },
  ]);
  assert.match(notAFullSet(apart) ?? "", /^one of each outcome costs 9[0-6]\.\d¢ across the venues$/);
  // bids that add to more than a dollar on one venue: an outcome is mispaired
  const over = gameOf("o1", [
    { name: "A", side: "HOME", quotes: [q("polymarket", [lv(0.6, 100)], [lv(0.62, 100)])] },
    { name: "B", side: "AWAY", quotes: [q("polymarket", [lv(0.55, 100)], [lv(0.57, 100)])] },
  ]);
  assert.equal(notAFullSet(over), "Polymarket's bids add to 115.0¢");

  // the board: prices are still shown, no cover is worked out, and the reason is on the page
  const b = buildBoard(snapOf([TWO_WAY_FOOTBALL, HAWKS_OWLS]));
  assert.equal(b.games[0].noCover, "Limitless's asks add to 75.0¢");
  assert.ok(b.games[0].outcomes.every((o) => o.locks.every((k) => k.cover === null && k.betterBy === null)));
  assert.equal(b.games[0].outcomes[0].cells.limitless?.askCents, 32, "its prices are still read");
  assert.equal(b.games[1].noCover, null);
  assert.ok(b.games[1].outcomes[0].locks[0].cover);
  assert.ok(b.best.every((x) => x.game.eventId !== "f1"));
  const html = renderOnchainHtml({ board: b, coverage: [], unmatchedLimitless: [], feed: EMPTY_SNAPSHOT.feed, hasFeed: true, intervalSec: 60, horizonHours: 48 });
  assert.match(html, /no cover: Limitless&#39;s asks add to 75\.0¢|no cover: Limitless's asks add to 75\.0¢/);
});

test("onchain feed: a football game that came through two-way is marked when a draw is listed apart, and a three-way Limitless group is not tied to it", async () => {
  const twoWay: Market = { id: "f1m", title: "Moneyline", type: "MONEYLINE", period: null, outcomes: [{ name: "Slovenia", side: "HOME", listings: [sx("0xF1", "OUTCOME_ONE")] }, { name: "Switzerland", side: "AWAY", listings: [sx("0xF1", "OUTCOME_TWO")] }] };
  const tie: Market = { id: "f1t", title: "Tie", type: "OTHER", period: null, outcomes: [{ name: "Tie", listings: [sx("0xF2", "OUTCOME_ONE")] }, { name: "Not tie", listings: [sx("0xF2", "OUTCOME_TWO")] }] };
  assert.equal(drawListedApart([twoWay, tie], twoWay), true);
  assert.equal(drawListedApart([twoWay], twoWay), false);
  assert.equal(drawListedApart([twoWay, { ...tie, period: { unit: "HALF", from: 1, to: 1 } }], twoWay), false, "a draw at half time is not a draw of the game");
  assert.equal(drawListedApart([twoWay, { ...tie, outcomes: tie.outcomes.map((o) => ({ ...o, listings: [kalshi("KX")] })) }], twoWay), false, "nor is one that none of the three venues lists");
  assert.equal(drawListedApart(MARKETS.e2, MARKETS.e2[0]), false, "a market that has its draw is whole");
  assert.equal(drawListedApart([twoWay, tie], null), false);

  const other: Market = { id: "f2m", title: "Moneyline", type: "MONEYLINE", period: null, outcomes: [{ name: "Georgia", side: "HOME", listings: [sx("0xF3", "OUTCOME_ONE")] }, { name: "Hungary", side: "AWAY", listings: [sx("0xF3", "OUTCOME_TWO")] }] };
  const group = (slug: string, home: string, away: string): LimitlessMarket[] =>
    [home, "Draw", away].map((pick, i) => ({ marketSlug: `${slug}-${i}`, title: `UEFA NL, ${home} vs ${away}: ${pick}`, categories: ["Sports"], expiresAt: at(5), outcomes: [{ name: "Yes", tokenId: `${slug}${i}` }, { name: "No", tokenId: `${slug}${i}n` }] }));
  const feed = feedOf(
    standIn({
      listEvents: async (id) => (id === "unl" ? [...EVENTS.unl, { id: "f1", name: "Slovenia vs Switzerland", competitionId: "unl", startTime: at(5), status: "SCHEDULED" }, { id: "f2", name: "Georgia vs Hungary", competitionId: "unl", startTime: at(5), status: "SCHEDULED" }] : EVENTS[id] ?? []),
      // the first game's draw is in the feed; the second's is only on Limitless's list
      listEventMarkets: async (id) => (id === "f1" ? [twoWay, tie] : id === "f2" ? [other] : MARKETS[id] ?? []),
      listLimitlessMarkets: async () => ({ markets: [...LIMITLESS, ...group("a", "Slovenia", "Switzerland"), ...group("b", "Georgia", "Hungary")], nextPageToken: null }),
    }).source,
  );
  await feed.discover(NOW);
  const s = await feed.snapshot(NOW);
  for (const id of ["f1", "f2"]) {
    const g = s.games.find((x) => x.eventId === id)!;
    assert.equal(g.drawApart, true, id);
    assert.deepEqual(g.outcomes.map((o) => o.quotes.map((x) => x.venue)), [["sx_bet"], ["sx_bet"]], "no Limitless market is tied to it");
    assert.equal(notAFullSet(g), "a draw is listed apart from this market");
  }
  for (const title of ["UEFA NL, Slovenia vs Switzerland: Slovenia", "UEFA NL, Slovenia vs Switzerland: Draw", "UEFA NL, Slovenia vs Switzerland: Switzerland", "UEFA NL, Georgia vs Hungary: Georgia", "UEFA NL, Georgia vs Hungary: Draw", "UEFA NL, Georgia vs Hungary: Hungary"]) assert.ok(s.unmatchedLimitless.includes(title), title);
  // a game read with its draw is as it was: all three of its Limitless markets tied, and not marked
  const whole = s.games.find((x) => x.eventId === "e2")!;
  assert.equal(whole.drawApart, undefined);
  assert.deepEqual(whole.outcomes.map((o) => o.quotes.some((x) => x.venue === "limitless")), [true, true, true]);
  assert.equal(s.games.find((x) => x.eventId === "e1")!.drawApart, undefined);
});

// ── the demo ──────────────────────────────────────────────────────────────────

test("onchain demo: the value walks the home bids, the lock buys the other side wherever it is cheapest, for the whole position, in whole cents", () => {
  // 500 Hawks. Closing: 400 at 50 (48.75 after Polymarket's fee) and 100 at 49 (47.7505) = 24,275.05, rounded down.
  // The Owls: 300 on SX Bet at 47 (47.53 with its fee), 200 at 49 (49.51) = 24,161. Polymarket's 51.25 is not needed.
  assert.deepEqual(quoteOf(HAWKS_OWLS, 0, "polymarket", 500), { valueCents: 24_275, lockCents: 50_000 - 24_161 });
  // 1,000: the third bid level is touched (200 at 40, 38.8 after the fee), and 400 of the Owls come from Polymarket at 51.25
  assert.deepEqual(quoteOf(HAWKS_OWLS, 0, "polymarket", 1000), { valueCents: Math.floor(400 * 48.75 + 400 * 47.7505 + 200 * 38.8), lockCents: 100_000 - (300 * 47.53 + 300 * 49.51 + 400 * 51.25) });
  // 5,000: neither book holds that much, and nothing is made up for the part that is missing
  assert.deepEqual(quoteOf(HAWKS_OWLS, 0, "polymarket", 5000), { valueCents: null, lockCents: null });

  assert.deepEqual(closeAtHome(null, "polymarket", 100), { filled: 0, cents: 0 });
  assert.equal(cheapestAcross(HAWKS_OWLS.outcomes[1], 1601), null, "1,600 Owls are on offer, not 1,601");
  // a crossed book is no price: not a value and not the other side
  const crossedGame = gameOf("g4", [
    { name: "A", side: "AWAY", quotes: [q("polymarket", [lv(0.6, 1000)], [lv(0.55, 1000)])] },
    { name: "B", side: "HOME", quotes: [q("polymarket", [lv(0.6, 1000)], [lv(0.3, 1000)])] },
  ]);
  assert.deepEqual(quoteOf(crossedGame, 0, "polymarket", 100), { valueCents: null, lockCents: null });
  // an other side that costs the payout or more locks nothing
  const dear = gameOf("g5", [
    { name: "A", side: "HOME", quotes: [q("polymarket", [lv(0.02, 1000)], [lv(0.04, 1000)])] },
    { name: "Draw", side: "DRAW", quotes: [q("polymarket", [lv(0.4, 1000)], [lv(0.5, 1000)])] },
    { name: "B", side: "AWAY", quotes: [q("polymarket", [lv(0.5, 1000)], [lv(0.6, 1000)])] },
  ]);
  assert.equal(quoteOf(dear, 0, "polymarket", 100).lockCents, null);
});

const openOn = (s: Snapshot, venue: Venue, memo?: DemoMemo): DemoPosition[] => buildDemo(s, memo).homes.find((h) => h.venue === venue)!.positions;

test("onchain demo: a position is a row a venue would show, and every row has a lock in three sizes: cash on part of it, the rest left riding, and no size that takes all of it", () => {
  const [p] = openOn(snapOf([HAWKS_OWLS]), "polymarket");
  const pickIndex = HAWKS_OWLS.outcomes.findIndex((o) => o.name === p.pick);
  assert.ok(pickIndex >= 0);
  assert.equal(p.game, "Hawks vs Owls");
  assert.ok((DEMO_SIZES as readonly number[]).includes(p.shares));
  const share = p.entryCents / p.nowCents;
  assert.ok(Number.isInteger(p.entryCents) && p.entryCents >= 3 && p.entryCents <= 97 && (Math.abs(p.entryCents - p.nowCents) <= 11 || (share >= 0.54 && share <= 0.73)), "bought a few cents from where it stands, or well under it");
  assert.equal(p.stakeCents, p.shares * p.entryCents);
  assert.equal(p.payoutCents, p.shares * 100);
  assert.equal(p.valueCents, quoteOf(HAWKS_OWLS, pickIndex, "polymarket", p.shares).valueCents);
  // the lock: two fifths, three fifths and four fifths of the position taken out, in that order, and the rest pays $1 a share on top
  assert.deepEqual([[...DEMO_LOCK_SIZES], DEMO_LOCK_SHARE], [["upside", "balanced", "floor"], { upside: 40, balanced: 60, floor: 80 }]);
  assert.deepEqual(p.locks.map((k) => k.size), ["upside", "balanced", "floor"]);
  for (const k of p.locks) {
    const part = (p.shares * DEMO_LOCK_SHARE[k.size]) / 100;
    assert.ok(Number.isInteger(part) && part < p.shares, "a whole count of shares, and never all of them");
    assert.equal(k.rideCents, (p.shares - part) * 100);
    // the cash for that part: what the home bids pay for it now, or what it locks at settlement when that is at least $1 more
    const q = quoteOf(HAWKS_OWLS, pickIndex, "polymarket", part);
    const more = (q.lockCents as number) - (q.valueCents as number);
    assert.deepEqual([k.cashCents, k.paid, k.moreCents], more >= DEMO_MIN_GAIN_CENTS ? [q.lockCents, "settled", more] : [q.valueCents, "now", 0]);
    assert.ok(k.cashCents > 0 && k.cashCents < p.valueCents + k.moreCents, "less than all of it is worth");
  }
  assert.ok(p.locks[0].cashCents < p.locks[1].cashCents && p.locks[1].cashCents < p.locks[2].cashCents && p.locks[0].rideCents > p.locks[1].rideCents && p.locks[1].rideCents > p.locks[2].rideCents, "more cash, less riding");
  for (const cents of [p.stakeCents, p.payoutCents, p.valueCents, ...p.locks.flatMap((k) => [k.cashCents, k.moreCents, k.rideCents])]) assert.ok(Number.isInteger(cents), "whole cents");
  assert.deepEqual(openOn(snapOf([HAWKS_OWLS]), "polymarket"), [p], "the same books give the same position");
  // SX Bet has no Hawks book in that game, so it can only hold the Owls
  assert.equal(openOn(snapOf([HAWKS_OWLS]), "sx_bet")[0].pick, "Owls");

  // the same prices on both venues: the other side costs what the home book would give, so every size is closed at home, paid now
  const flat = gameOf("g6", [
    { name: "A", side: "AWAY", quotes: [q("polymarket", [lv(0.5, 5000)], [lv(0.52, 5000)]), q("limitless", [lv(0.5, 5000)], [lv(0.52, 5000)])] },
    { name: "B", side: "HOME", quotes: [q("polymarket", [lv(0.48, 5000)], [lv(0.5, 5000)]), q("limitless", [lv(0.48, 5000)], [lv(0.5, 5000)])] },
  ]);
  const [same] = openOn(snapOf([flat]), "polymarket");
  assert.ok(same.valueCents > 0);
  const bidOf = (g: GameRow, pos: DemoPosition): number => g.outcomes.find((o) => o.name === pos.pick)!.quotes.find((x) => x.venue === "polymarket")!.book!.bids[0].price;
  assert.deepEqual(same.locks.map((k) => [k.cashCents, k.paid, k.moreCents]), DEMO_LOCK_SIZES.map((size) => [Math.floor(((same.shares * DEMO_LOCK_SHARE[size]) / 100) * allInBidCents("polymarket", bidOf(flat, same)) + 1e-9), "now", 0]));
  // and one whose other outcome is asked lower elsewhere: held on that outcome's other side, each size is paid when the game settles, and is more
  const apart = gameOf("g7", [
    { name: "A", side: "AWAY", quotes: [q("polymarket", [lv(0.5, 5000)], [lv(0.52, 5000)]), q("limitless", [lv(0.52, 5000)], [lv(0.54, 5000)])] },
    { name: "B", side: "HOME", quotes: [q("polymarket", [lv(0.48, 5000)], [lv(0.5, 5000)]), q("limitless", [lv(0.44, 5000)], [lv(0.46, 5000)])] },
  ]);
  const [wait] = openOn(snapOf([apart]), "polymarket");
  for (const k of wait.locks) {
    const part = (wait.shares * DEMO_LOCK_SHARE[k.size]) / 100;
    if (wait.pick === "A") {
      // a share closes at 48.75 after the fee; the other outcome costs 47.242 on Limitless, so a share locks 52.758
      const [now, later] = [Math.floor(part * 48.75 + 1e-9), part * 100 - Math.ceil(part * 47.242 - 1e-9)];
      assert.deepEqual([k.cashCents, k.paid, k.moreCents], later - now >= DEMO_MIN_GAIN_CENTS ? [later, "settled", later - now] : [now, "now", 0]);
    } else {
      assert.deepEqual([k.paid, k.moreCents], ["now", 0]);
    }
  }
  if (wait.pick === "A") assert.equal(wait.locks[2].paid, "settled", "four fifths of 50 shares or more locks $1 more at settlement");

  // what is no position at all: a game on one venue, a game that is not a whole set, a pick priced under 10¢ or over 90¢
  const solo = gameOf("solo", [{ name: "A", side: "AWAY", quotes: [q("polymarket", [lv(0.5, 100)], [lv(0.52, 100)])] }, { name: "B", side: "HOME", quotes: [q("polymarket", [lv(0.46, 100)], [lv(0.5, 100)])] }]);
  const lopsided = gameOf("lop", [
    { name: "A", side: "AWAY", quotes: [q("polymarket", [lv(0.04, 5000)], [lv(0.05, 5000)]), q("limitless", [lv(0.04, 5000)], [lv(0.05, 5000)])] },
    { name: "B", side: "HOME", quotes: [q("polymarket", [lv(0.95, 5000)], [lv(0.96, 5000)]), q("limitless", [lv(0.95, 5000)], [lv(0.96, 5000)])] },
  ]);
  for (const game of [solo, lopsided, { ...HAWKS_OWLS, drawApart: true }, { ...HAWKS_OWLS, competition: "UEFA Nations League" }, TWO_WAY_FOOTBALL]) {
    assert.ok(buildDemo(snapOf([game])).homes.every((h) => h.positions.length === 0), game.eventId);
  }
  assert.ok(buildDemo(null).homes.every((h) => h.positions.length === 0));
  assert.equal(buildDemo(null).at, null);

  // a size the home book closes: 60 shares bid on Limitless makes a position of 50; under 50 bid makes none
  const thin = (size: number): GameRow =>
    gameOf("thin", [
      { name: "A", side: "AWAY", quotes: [q("limitless", [lv(0.5, size)], [lv(0.52, size)]), q("polymarket", [lv(0.5, 5000)], [lv(0.52, 5000)])] },
      { name: "B", side: "HOME", quotes: [q("limitless", [lv(0.48, size)], [lv(0.5, size)]), q("polymarket", [lv(0.48, 5000)], [lv(0.5, 5000)])] },
    ]);
  assert.equal(openOn(snapOf([thin(60)]), "limitless")[0].shares, 50);
  assert.equal(openOn(snapOf([thin(40)]), "limitless").length, 0);
});

test("onchain demo: a position keeps the size and the entry price it was first given while the market moves", () => {
  const moved = (cents: number): GameRow =>
    gameOf("mv", [
      { name: "A", side: "AWAY", quotes: [q("polymarket", [lv((50 + cents) / 100, 5000)], [lv((52 + cents) / 100, 5000)]), q("limitless", [lv((50 + cents) / 100, 5000)], [lv((52 + cents) / 100, 5000)])] },
      { name: "B", side: "HOME", quotes: [q("polymarket", [lv((48 - cents) / 100, 5000)], [lv((50 - cents) / 100, 5000)]), q("limitless", [lv((48 - cents) / 100, 5000)], [lv((50 - cents) / 100, 5000)])] },
    ]);
  const memo: DemoMemo = new Map();
  const [first] = openOn(snapOf([moved(0)]), "polymarket", memo);
  const [later] = openOn(snapOf([moved(12)]), "polymarket", memo);
  assert.equal(later.id, first.id);
  assert.notEqual(later.nowCents, first.nowCents);
  assert.deepEqual([later.shares, later.entryCents, later.stakeCents], [first.shares, first.entryCents, first.stakeCents]);
  assert.notEqual(later.valueCents, first.valueCents, "what it is worth moves with the market");
  // with nothing kept, the entry price follows the market: that is why it is kept
  assert.notEqual(openOn(snapOf([moved(12)]), "polymarket")[0].entryCents, first.entryCents);
  // a home book that no longer closes the size steps it down, and it does not step back up
  const shallow = gameOf("mv", moved(0).outcomes.map((o) => ({ ...o, quotes: o.quotes.map((x) => (x.venue === "polymarket" ? { ...x, book: { ...x.book!, bids: [lv(x.book!.bids[0].price, 120)] } } : x)) })));
  assert.equal(openOn(snapOf([shallow]), "polymarket", memo)[0].shares, 100);
  assert.equal(openOn(snapOf([moved(0)]), "polymarket", memo)[0].shares, 100);
  // a game that has left the board is forgotten
  assert.ok(memo.size > 0);
  buildDemo(snapOf([HAWKS_OWLS]), memo);
  assert.ok([...memo.values()].every((held) => held.eventId === "g1"));
});

test("onchain demo: stake back and the stop levels of a position, from the home venue's prices with its fee out, in whole cents", () => {
  // Polymarket pays p less 0.05 x p x (1 - p) a share. 500 bought at 40 cost $200; four fifths of them is 400, which
  // return it at 50 cents a share after the fee: 51 pays 49.7505, 52 pays 50.752
  assert.equal(backLevel("polymarket", 20_000, 400), 52);
  assert.ok(400 * allInBidCents("polymarket", 0.52) >= 20_000 && 400 * allInBidCents("polymarket", 0.51) < 20_000);
  // SX Bet takes 1% of the price: 400 at 51 pay 50.49 each
  assert.equal(backLevel("sx_bet", 20_000, 400), 51);
  // bought at 85: four fifths of it never returns the stake under 95, and a position with no share to close has no level
  assert.equal(backLevel("polymarket", 500 * 85, 400), null);
  assert.equal(backLevel("polymarket", 100, 0), null);

  // the fewest whole shares the bids take that return the stake: 100 at 60 (58.8 each) and 249 of the next level at 58 (56.782)
  const bids = q("polymarket", [lv(0.6, 100), lv(0.58, 1000)], [lv(0.62, 100)]).book!;
  assert.deepEqual(fewestToReturn(bids, "polymarket", 20_000, 400), { shares: 349, cents: Math.floor(100 * 58.8 + 249 * 56.782) });
  assert.ok(100 * 58.8 + 248 * 56.782 < 20_000, "one share fewer does not return it");
  // more than four fifths of the position would be needed: not ready
  assert.equal(fewestToReturn(bids, "polymarket", 20_000, 300), null);
  assert.equal(fewestToReturn(null, "polymarket", 20_000, 400), null);
  assert.equal(fewestToReturn(q("polymarket", [lv(0.6, 1000)], [lv(0.55, 1000)]).book!, "polymarket", 20_000, 400), null, "a crossed book is no price");

  // a stop at half of a 60 cent entry: the highest price that pays 30 or less after the fee (31 pays 29.93, 32 pays 30.91)
  assert.equal(stopLevel("polymarket", 60, 50), 31);
  assert.equal(stopLevel("sx_bet", 60, 50), 30);
  assert.equal(stopLevel("polymarket", 6, 33), null, "under 5 cents is no level");
  assert.deepEqual([DEMO_BACK_MOST_PERCENT, [...DEMO_STOP_PERCENTS]], [80, [67, 50, 33]]);

  // on a position: one held on Polymarket, its pick bid at `bid` cents there and on Limitless
  const first = openOn(snapOf([HAWKS_OWLS].map((g) => ({ ...g, eventId: "rl" }))), "polymarket")[0];
  const pickIsFirst = first.id.endsWith(":0");
  const priced = (bid: number): GameRow => {
    const a = pickIsFirst ? bid : 98 - bid;
    const both = (b: number) => [q("polymarket", [lv(b / 100, 5000)], [lv((b + 2) / 100, 5000)]), q("limitless", [lv(b / 100, 5000)], [lv((b + 2) / 100, 5000)])];
    return gameOf("rl", [{ name: "Hawks", side: "AWAY", quotes: both(a) }, { name: "Owls", side: "HOME", quotes: both(98 - a) }]);
  };
  const held = (entryCents: number): DemoMemo => new Map([[first.id, { eventId: "rl", shares: 500, entryCents }]]);
  const each = (cents: number): number => allInBidCents("polymarket", cents / 100);

  // 500 bought at 30 ($150), now bid at 50: stake back is ready. 308 shares at 48.75 return $150.15, and the other 192 still pay $192
  const up = openOn(snapOf([priced(50)]), "polymarket", held(30))[0];
  assert.deepEqual([up.shares, up.entryCents, up.stakeCents], [500, 30, 15_000]);
  assert.deepEqual(up.back, { atCents: 39, now: { cashCents: Math.floor(308 * 48.75), rideCents: 19_200 } });
  assert.ok(up.back!.now!.cashCents >= up.stakeCents && 307 * 48.75 < up.stakeCents);
  // its stops: where all 500 are worth two thirds, a half and a third of $150, nearest first, none of them there yet
  assert.deepEqual(up.stops, [
    { atCents: 20, aboutCents: Math.floor(500 * each(20)), hit: false },
    { atCents: 15, aboutCents: Math.floor(500 * each(15)), hit: false },
    { atCents: 10, aboutCents: Math.floor(500 * each(10)), hit: false },
  ]);
  assert.ok(up.stops[0].aboutCents <= 15_000 * 0.67 && up.stops[1].aboutCents <= 7_500 && up.stops[2].aboutCents <= 15_000 * 0.33);
  for (const cents of [up.back!.atCents, up.back!.now!.cashCents, up.back!.now!.rideCents, ...up.stops.flatMap((x) => [x.atCents, x.aboutCents])]) assert.ok(Number.isInteger(cents), "whole cents");

  // the price falls to 18: the first stop is there, the others are not, and stake back waits at the same level
  const down = openOn(snapOf([priced(18)]), "polymarket", held(30))[0];
  assert.deepEqual(down.stops.map((x) => [x.atCents, x.hit]), [[20, true], [15, false], [10, false]]);
  assert.deepEqual(down.back, { atCents: 39, now: null });
  // a position already shown stays one down to 5 cents, so a stop set on it can run; one first seen there is no position
  assert.equal(openOn(snapOf([priced(18)]), "polymarket", held(30)).length, 1);
  assert.equal(openOn(snapOf([priced(6)]), "polymarket", held(30)).length, 1);
  assert.equal(openOn(snapOf([priced(6)]), "polymarket").length, 0);
  assert.equal(openOn(snapOf([priced(3)]), "polymarket", held(30)).length, 0);
  // the price is there but the bids are thin: not ready, and nothing is made up
  const thinBids = gameOf("rl", priced(50).outcomes.map((o) => ({ ...o, quotes: o.quotes.map((x) => (x.venue === "polymarket" ? { ...x, book: { ...x.book!, bids: [lv(x.book!.bids[0].price, 200), lv(0.2, 5000)] } } : x)) })));
  assert.deepEqual(openOn(snapOf([thinBids]), "polymarket", held(30))[0].back, { atCents: 39, now: null });
  // bought at 85: no price returns the stake from four fifths of it, so there is no stake back; its stops are there
  const dear = openOn(snapOf([priced(80)]), "polymarket", held(85))[0];
  assert.equal(dear.back, null);
  assert.equal(dear.stops.length, 3);
  // bought at 8: only the first level is a price of 5 cents or more
  assert.deepEqual(openOn(snapOf([priced(12)]), "polymarket", held(8))[0].stops.map((x) => x.atCents), [5]);
});

test("onchain demo: at most ten rows a venue, better known leagues first, no more than four from one league while others wait, and never ordered by price", () => {
  assert.ok(leagueRank("NBA") < leagueRank("WTA") && leagueRank("WTA") < leagueRank("NCAA (Football)") && leagueRank("NCAA (Football)") < leagueRank("Some League") && leagueRank("Some League") < leagueRank("Challenger"));
  const league = (competition: string, n: number): GameRow[] => Array.from({ length: n }, (_, i) => ({ ...HAWKS_OWLS, eventId: `${competition}-${i}`, competition, startsAt: at(1 + i) }));
  const games = [...league("Challenger", 6), ...league("WTA", 2), ...league("NFL", 3), ...league("NBA", 6)];
  const rows = openOn(snapOf(games), "polymarket");
  assert.equal(rows.length, DEMO_MAX_POSITIONS);
  const count = (c: string): number => rows.filter((p) => p.competition === c).length;
  // four of the six NBA games, the three NFL, the two WTA, and the place left goes to the next league, not to a fifth NBA game
  assert.deepEqual([count("NBA"), count("NFL"), count("WTA"), count("Challenger")], [4, 3, 2, 1]);
  // the big leagues together, soonest first, then the rest in the same way
  assert.deepEqual(rows.map((p) => p.id.split(":")[1]), ["NBA-0", "NFL-0", "NBA-1", "NFL-1", "NBA-2", "NFL-2", "NBA-3", "WTA-0", "WTA-1", "Challenger-0"]);
  // with two leagues and room to spare, the places left are filled in the same order
  const two = openOn(snapOf([...league("Challenger", 3), ...league("NBA", 9)]), "polymarket");
  assert.deepEqual([two.filter((p) => p.competition === "NBA").length, two.filter((p) => p.competition === "Challenger").length], [7, 3]);
  assert.ok(DEMO_MAX_PER_LEAGUE === 4);
  // with only one league on the board it fills the list
  assert.equal(openOn(snapOf(league("Challenger", 12)), "polymarket").length, DEMO_MAX_POSITIONS);
});

test("onchain demo: what goes out is the row and its amounts, and nothing of how they are arrived at", async () => {
  const demo = buildDemo(await snapshotOf());
  assert.deepEqual(demo.homes.map((h) => [h.venue, h.name]), [["polymarket", "Polymarket"], ["sx_bet", "SX Bet"], ["limitless", "Limitless"]]);
  assert.deepEqual(Object.keys(demo).sort(), ["at", "homes"]);
  assert.deepEqual(Object.keys(demo.homes[0]).sort(), ["name", "positions", "venue"]);
  const rows = demo.homes.flatMap((h) => h.positions);
  assert.ok(rows.length >= 2);
  for (const p of rows) {
    assert.deepEqual(Object.keys(p).sort(), ["back", "competition", "entryCents", "game", "id", "locks", "nowCents", "payoutCents", "pick", "shares", "stakeCents", "startsAt", "stops", "valueCents"]);
    // a lock is a size by name and amounts, a rule is a level and amounts: no price read, no share of the position, no count of shares
    assert.equal(p.locks.length, 3);
    for (const k of p.locks) assert.deepEqual(Object.keys(k).sort(), ["cashCents", "moreCents", "paid", "rideCents", "size"]);
    if (p.back) assert.deepEqual(Object.keys(p.back).sort(), ["atCents", "now"]);
    if (p.back?.now) assert.deepEqual(Object.keys(p.back.now).sort(), ["cashCents", "rideCents"]);
    for (const stop of p.stops) assert.deepEqual(Object.keys(stop).sort(), ["aboutCents", "atCents", "hit"]);
  }
  const body = JSON.stringify(demo);
  for (const word of ["bids", "asks", "legs", "book", "cover", "venues", "KALSHI", "kalshi", "matchedBy", "executable", "marketSlug", "closeShares", "offered", "total"]) assert.ok(!body.includes(word), `the demo's figures do not carry "${word}"`);
});

test("onchain demo: the page and its figures are open without the key, read only, and can be turned off", async () => {
  const service = new OnchainVenuesService({ feed: feedOf(standIn().source), key: KEY, log: () => {} });
  const before = JSON.parse(ask(service, "/demo/api/positions").body) as DemoPayload;
  assert.equal(before.at, null, "before the first read the figures are empty, not an error");
  await service.cycle(NOW);

  const page = ask(service, "/demo");
  assert.equal(page.status, 200);
  assert.match(page.type, /text\/html/);
  assert.equal(ask(service, "/demo/").status, 200);
  const figures = ask(service, "/demo/api/positions");
  assert.match(figures.type, /application\/json/);
  const demo = JSON.parse(figures.body) as DemoPayload;
  assert.ok(demo.homes[0].positions.length >= 1);
  assert.equal(ask(service, "/demo/api/positions").body, figures.body, "one read, one answer");
  assert.ok(!figures.body.includes(KEY) && !page.body.includes(KEY));
  // the demo opens nothing else
  assert.equal(ask(service, "/demo/api/board").handled, false);
  assert.equal(ask(service, "/api/board").handled, false);
  assert.equal(ask(service, "/").handled, false);
  // read only
  const res = { writeHead: () => {}, end: () => {} } as unknown as ServerResponse;
  assert.equal(service.handle({ method: "POST" } as IncomingMessage, res, new URL("http://x/demo/api/positions")), false);
  const health = JSON.stringify(service.health());
  assert.match(health, /"demo":"on"/);
  assert.match(health, /"notAFullSet":0/);
  assert.deepEqual((service.diagnostics() as { notAFullSet: string[] }).notAFullSet, []);

  const off = new OnchainVenuesService({ feed: feedOf(standIn().source), key: KEY, demo: false, log: () => {} });
  await off.cycle(NOW);
  assert.equal(ask(off, "/demo").handled, false);
  assert.equal(ask(off, "/demo/api/positions").handled, false);
  assert.match(JSON.stringify(off.health()), /"demo":"off"/);
  assert.equal(ask(off, `/?k=${KEY}`).status, 200, "the keyed page is as it was");
});

test("onchain demo: each venue in its own colours and words, names only, and nothing on the page of how a lock is made", () => {
  const html = renderOnchainDemoHtml();
  for (const text of ['data-view="mobile"', 'data-view="desktop"', "Mobile", "Desktop", "Polymarket", "SX Bet", "Limitless", "Lock in", "Portfolio", "My bets", "Positions are simulated", "nothing is bought", "Atticus's fee is not included", "Not affiliated with or endorsed by any venue", "When the game settles", "more if it wins", "Paid now", "Max upside", "Balanced", "Max floor", "takes cash out and leaves the rest riding", "Set a rule", "Stake back", "Stop loss", "A rule runs while this page is open", "/api/positions"]) {
    assert.ok(html.includes(text), `the demo says "${text}"`);
  }
  // it opens on the phone; the desktop table is one tap away, or a link that asks for it
  assert.ok(html.includes("S.view=wide&&/[?&]view=desktop\\b/i.test(qs)?'desktop':'mobile';"));
  assert.match(html, /id="shell" data-view="mobile"/);
  // each host's own page colour and button colour, read from its site on 13 November 2026
  for (const colour of ['[data-host="polymarket"]{--bg:#fff', "--accent:#2e5cff", '[data-host="sx_bet"]{--bg:#12161f', "--accent:#2196f3", '[data-host="limitless"]{--bg:#fff', "--accent:#c3ff00"]) assert.ok(html.includes(colour), colour);
  // a venue is a name in text: no image of any kind, and nothing fetched from anywhere but this service
  assert.ok(!/<img\b/i.test(html) && !/url\(/i.test(html));
  assert.ok(!/src="https?:/.test(html) && !/<link[^>]+href="https?:/.test(html));
  // the only links out are the founder's contact: his email and his Telegram, beside the screen and under it
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(links)].sort(), ["#contact", "https://t.me/willialso", "mailto:michael@atticustrade.com?subject=Lock%20in%20on-chain%20demo"]);
  assert.equal(links.filter((l) => l.startsWith("mailto:")).length, 2);
  assert.equal((html.match(/id="contact"/g) ?? []).length, 1);
  assert.match(html, /href="https:\/\/t\.me\/willialso" target="_blank" rel="noopener noreferrer"/);
  for (const text of ["Talk to us", "michael@atticustrade.com", "@willialso"]) assert.ok(html.includes(text), text);
  // a tap on Lock in runs a spinner and three words before the row reads locked
  assert.deepEqual([...DEMO_LOCK_STAGES], ["Pricing", "Executing", "Confirming"]);
  assert.ok(html.includes('var STAGES=["Pricing","Executing","Confirming"];') && html.includes('class="spin"') && html.includes("@keyframes spin"));
  assert.ok(DEMO_STAGE_MS * DEMO_LOCK_STAGES.length >= 2000 && DEMO_STAGE_MS * DEMO_LOCK_STAGES.length <= 4000, "a few seconds, not a wait");
  assert.ok(html.includes("S.locked[id]=b.p") && !html.includes("S.locked[id]=JSON.parse"), "a row reads locked only when the stages have run");
  // a locked row opens a receipt of what was done: the amounts, when it is paid, when it was locked
  for (const text of ["function receipt(h,lk)", "Locked in", "If your pick wins", "If your pick loses", "When the game settles", "The same on '+esc(h.name)+' then", "Demonstration: nothing was bought."]) assert.ok(html.includes(text), text);
  // the button is Balanced until a reader picks another size, and the three are the regulated lane's own, in its order
  assert.equal(DEMO_DEFAULT_SIZE, "balanced");
  assert.deepEqual(DEMO_SIZE_NAMES, { upside: "Max upside", balanced: "Balanced", floor: "Max floor" });
  assert.ok(html.includes('var SIZES=[["upside","Max upside"],["balanced","Balanced"],["floor","Max floor"]];') && html.includes("var want=S.size[p.id]||'balanced';"));
  // no size locks all of it, and the page does not say it can
  assert.ok(!/all of it|everything|whole position|more than closing/i.test(html.replace(/\/\*[\s\S]*?\*\//g, "")));
  assert.ok(html.includes("(open?(lk?receipt(h,lk):S.tab==='r'?rules(h,p):details(h,p)):'')"), "the same toggle opens the receipt on a locked row");
  // no row is greyed: every one has a live button
  assert.ok(!html.includes("Not available right now") && !html.includes("go off"));
  assert.match(html, /<meta name="robots" content="noindex">/);

  const words = html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ");
  assert.ok(!/[\u2013\u2014]/.test(words), "no en or em dash");
  for (const banned of [/\bwallets?\b/i, /\bsell(s|ing|er|ers)?\b/i, /\bsold\b/i, /\bsales?\b/i, /\bguarantee/i, /\bprotect/i, /\bhedg/i, /\barbitrage/i, /\brisk[- ]free/i, /parlayx/i, /aggregat/i]) {
    assert.ok(!banned.test(words), `the demo does not say ${banned}`);
  }
  // how it is done stays off the page
  for (const how of [/priced (on|against)/i, /other side/i, /every venue/i, /each venue/i, /\bcover/i, /bought today/i, /best of/i, /\d+ venues/i, /resting/i, /whatever the result/i, /of \d+ open positions/i]) {
    assert.ok(!how.test(words), `the demo does not say ${how}`);
  }
  assert.ok(!html.includes("undefined") && !html.includes("NaN"));
});

/** One function of the demo page's own script, lifted out of the page and run here with stand-ins for what it reads. */
function pageFunction(name: string, given: Record<string, unknown> = {}): (...args: unknown[]) => unknown {
  const html = renderOnchainDemoHtml();
  const from = html.indexOf(`  function ${name}(`);
  assert.ok(from > 0, `the page has ${name}()`);
  // a function written on one line ends where its line does
  const line = html.slice(from, html.indexOf("\n", from));
  const to = html.indexOf("\n  }\n", from);
  assert.ok(to > from);
  const source = line.endsWith("}") ? line : html.slice(from, to + 4);
  return new Function(...Object.keys(given), `${source}\nreturn ${name};`)(...Object.values(given)) as (...args: unknown[]) => unknown;
}

test("onchain demo: on a phone every line of a row is one line inside the row, and the four figures never touch", () => {
  const html = renderOnchainDemoHtml();
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
  // the pick and its start time on one line, the opponent and the league on the next, each cut with three dots before it leaves the row
  assert.ok(html.includes(`'<div class="c name"><div class="nm"><b>'+esc(p.pick)+'</b>'+(at?'<span class="wn">'+at+'</span>':'')+'</div>'`));
  assert.ok(html.includes(`'<span class="meta"><span class="g">'+esc(versus(p))+'</span>`));
  for (const rule of [
    ".nm b{flex:0 1 auto;min-width:0;font-weight:650;font-size:15.5px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".wn{flex:none;margin-left:auto;",
    ".meta .g{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}",
    // the four figures: one row, each as wide as its own text, none allowed to shrink into its neighbour
    ".stats{display:flex;justify-content:space-between;gap:8px;min-width:0}",
    ".c.f{flex:none;",
    "html{-webkit-text-size-adjust:100%;text-size-adjust:100%}",
  ]) {
    assert.ok(css.includes(rule), rule);
  }
  assert.match(css, /\.c\.f b\{[^}]*white-space:nowrap/);
  assert.ok(!/grid-template-columns:repeat\(4/.test(css), "the figures are not four equal columns");
  // no rule lets a row's text run to a second line
  assert.ok(!/-webkit-line-clamp|white-space:normal/.test(css));
  // the table has its own columns, and only where a window has room for them
  assert.ok(css.includes('.shell[data-view="desktop"] .stats{display:contents}'));
  assert.ok(css.includes("@media (min-width:1280px){\n  .viewseg{display:inline-flex}"));
  assert.ok(html.includes("var roomy=function(){return !!(window.matchMedia&&window.matchMedia('(min-width:1280px)').matches)};"));
  assert.ok(html.includes("if(S.view==='desktop'&&!roomy()){S.view='mobile';render()}else{fitTop();fit()}"));

  // the line under the pick names the opponent, whichever side of "vs" the pick is on
  const versus = pageFunction("versus") as (p: { pick: string; game: string }) => string;
  assert.equal(versus({ pick: "Indiana Pacers", game: "Philadelphia 76ers vs Indiana Pacers" }), "vs Philadelphia 76ers");
  assert.equal(versus({ pick: "Florida State Seminoles", game: "Florida State Seminoles vs Pittsburgh Panthers" }), "vs Pittsburgh Panthers");
  assert.equal(versus({ pick: "Draw", game: "Cyprus vs Montenegro" }), "Cyprus vs Montenegro");
  assert.equal(versus({ pick: "Cyprus", game: "Cyprus vs " }), "Cyprus vs ", "a game with no opponent is left as it is");

  // fit(): a list whose figures are wider than the row steps down until they are inside it
  const listOf = (room: number, rows: number[][]) => {
    const vars = new Map<string, string>();
    const k = () => Number(vars.get("--k") ?? "1");
    const stats = rows.map((row) => ({ clientWidth: room, children: row.map((w) => ({ getBoundingClientRect: () => ({ width: w * k() }) })) }));
    const list = {
      style: { setProperty: (n: string, v: string) => void vars.set(n, v), removeProperty: (n: string) => void vars.delete(n) },
      querySelectorAll: () => stats,
    };
    return { list, vars };
  };
  const run = (view: string, room: number, rows: number[][]) => {
    const { list, vars } = listOf(room, rows);
    (pageFunction("fit", { $: () => list, S: { view } }) as () => void)();
    return vars;
  };
  const px = (vars: Map<string, string>) => [0, 1, 2, 3].map((i) => Number.parseFloat(vars.get(`--w${i}`) ?? "x"));
  // an iPhone SE row is 319 points; figures that need less are left at full size, each column as wide as its widest figure
  const fits = run("mobile", 319, [[75, 71, 74, 73], [60, 50, 74, 52], [75, 44, 51, 48]]);
  assert.equal(fits.get("--k"), "1");
  assert.deepEqual(px(fits), [75, 71, 74, 73]);
  // a wider font, or the largest amounts, on the same phone: stepped down, and the four with their gaps are inside the row
  const tight = run("mobile", 319, [[86, 82, 85, 84], [70, 60, 85, 60]]);
  assert.ok(Number(tight.get("--k")) < 1 && Number(tight.get("--k")) >= 0.7, `stepped down to ${tight.get("--k")}`);
  assert.ok(px(tight).reduce((a, b) => a + b, 0) + 3 * 8 <= 319, "four figures and three gaps fit the row");
  // the smallest phone
  const small = run("mobile", 264, [[75, 71, 74, 73]]);
  assert.ok(px(small).reduce((a, b) => a + b, 0) + 3 * 8 <= 264);
  // it never goes below seven tenths, and the table is left alone
  assert.equal(run("mobile", 100, [[75, 71, 74, 73]]).get("--k"), "0.7");
  const table = run("desktop", 319, [[86, 82, 85, 84]]);
  assert.equal(table.get("--k"), "1");
  assert.equal(table.get("--w0"), undefined);

  // fitTop(): the venue switch and the contact pill stay on one line, stepping down while they are wider than the screen
  // (the view switch is not shown on a phone, so it takes no room; the screen keeps its 12 points each side)
  const top = (screen: number, pills: number[]) => {
    const vars = new Map<string, string>();
    const c = () => Number(vars.get("--c") ?? "1");
    const ctl = {
      clientWidth: screen,
      children: [0, ...pills].map((w) => ({ getBoundingClientRect: () => ({ width: w * c() }) })),
      style: { setProperty: (n: string, v: string) => void vars.set(n, v) },
    };
    const getComputedStyle = () => ({ columnGap: "10px", paddingLeft: "12px", paddingRight: "12px" });
    (pageFunction("fitTop", { $: () => ctl, getComputedStyle }) as () => void)();
    return { c: c(), wide: Math.ceil(pills.reduce((a, b) => a + b, 0) * c() + 10 * (pills.length - 1)) };
  };
  assert.deepEqual(top(375, [245, 94]), { c: 1, wide: 349 });
  const stepped = top(375, [262, 104]);
  assert.ok(stepped.c < 1 && stepped.c >= 0.7 && stepped.wide <= 375 - 24, `one line at ${stepped.c}, ${stepped.wide} points`);
  assert.ok(css.includes(".ctl{display:flex;align-items:center;justify-content:center;gap:10px;padding:12px 12px 4px;--c:1}"), "the row has no rule that lets it wrap");
  assert.ok(html.includes("fitTop();fit();"));

  // the lock's notice is two short lines, never one long one that leaves the screen
  assert.ok(html.includes("toast((kind==='back'?'Stake back ':kind==='stop'?'Stop loss ran: ':'Locked in ')+usd(amount(kind,b.p)),'Demonstration: nothing was bought.')"));
  assert.ok(css.includes("max-width:calc(100vw - 24px)"));
});

test("onchain demo: a rule is set in the row, waits for its price on a real read, and runs once: stake back first, then the stop", () => {
  const usd = (c: number): string => `$${(c / 100).toFixed(2)}`;
  const esc = (x: unknown): string => String(x);
  const cents = { venue: "polymarket", name: "Polymarket", odds: false };
  const odds = { venue: "sx_bet", name: "SX Bet", odds: true };
  // 500 shares: two fifths, three fifths and four fifths of them taken out at `each` cents a share, the rest riding at $1
  const locksAt = (each: number): DemoPosition["locks"] => [
    { size: "upside", cashCents: 200 * each, paid: "now", moreCents: 0, rideCents: 30_000 },
    { size: "balanced", cashCents: 300 * each, paid: "now", moreCents: 0, rideCents: 20_000 },
    { size: "floor", cashCents: 400 * each, paid: "now", moreCents: 0, rideCents: 10_000 },
  ];
  const row = (over: Partial<DemoPosition> = {}): DemoPosition => ({
    id: "polymarket:g:0", pick: "Hawks", game: "Hawks vs Owls", competition: "NBA", startsAt: at(3), shares: 500, entryCents: 30, nowCents: 51,
    stakeCents: 15_000, payoutCents: 50_000, valueCents: 24_375, locks: locksAt(48.75),
    back: { atCents: 39, now: { cashCents: 15_015, rideCents: 19_200 } },
    stops: [{ atCents: 20, aboutCents: 9_600, hit: false }, { atCents: 15, aboutCents: 7_181, hit: false }, { atCents: 10, aboutCents: 4_775, hit: false }],
    ...over,
  });
  const waiting = row({ nowCents: 35, valueCents: 16_000, locks: locksAt(32), back: { atCents: 39, now: null } });
  // the same row where another venue is better: the Balanced size is paid when the game settles, and is $3.75 more
  const better = row({ locks: locksAt(48.75).map((k) => (k.size === "balanced" ? { ...k, cashCents: 15_000, paid: "settled", moreCents: 375 } : k)) });
  const lvl = pageFunction("lvl") as (h: unknown, c: number) => string;
  const stopOf = pageFunction("stopOf");
  const amount = pageFunction("amount") as (kind: string, p: unknown) => number;
  const copy = pageFunction("copy");
  assert.deepEqual([lvl(cents, 39), lvl(odds, 39), lvl(odds, 20)], ["39\u00a2", "2.56", "5.00"]);
  assert.deepEqual([amount("lock", { ...row(), took: row().locks[0] }), amount("back", row()), amount("stop", row())], [9_750, 15_015, 24_375]);

  // the row: a live button on every one with the cash of its lock, what the rest pays on top under it, and one link to the rules
  const S = { home: "polymarket", open: null as string | null, tab: "d", locked: {} as Record<string, unknown>, busy: {} as Record<string, unknown>, rules: {} as Record<string, { back: boolean; stop: number | null; p: unknown }>, size: {} as Record<string, string> };
  const host = { v: cents };
  const ruleWords = pageFunction("ruleWords", { lvl });
  const lockOf = pageFunction("lockOf", { S }) as (p: unknown) => DemoPosition["locks"][number];
  const line = pageFunction("line");
  const action = pageFunction("action", { S, hostOf: () => host.v, STAGES: [...DEMO_LOCK_STAGES], CHEV: "", CHECK: "", SHIELD: "", FINCH: "<svg data-finch></svg>", usd, amount, ruleWords, lockOf, RUN: { lock: "Lock in", back: "Stake back", stop: "Stop loss" }, DONE: { lock: "Locked", back: "Stake back", stop: "Stopped" } }) as (p: unknown) => string;
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  // Balanced until a reader picks another size: three fifths out, two fifths riding
  assert.equal(lockOf(row()).size, DEMO_DEFAULT_SIZE);
  assert.equal(text(action(row())), "Lock in $146.25 $200.00 more if it wins Set a rule");
  assert.equal(text(action(better)), "Lock in $150.00 $200.00 more if it wins Set a rule");
  S.size["polymarket:g:0"] = "upside";
  assert.equal(text(action(row())), "Lock in $97.50 $300.00 more if it wins Set a rule");
  S.size["polymarket:g:0"] = "floor";
  assert.equal(text(action(row())), "Lock in $195.00 $100.00 more if it wins Set a rule");
  // no size of it is the whole position's value
  for (const k of row().locks) assert.ok(k.cashCents < row().valueCents && k.rideCents > 0);
  S.size = {};
  assert.ok(action(row()).includes('data-act="lock"') && !/class="go"[^>]*disabled/.test(action(row())));
  // the one link to the rules is a button with our finch before its words; it says whether its panel is open
  assert.ok(action(row()).includes('<button type="button" class="rule" data-act="rules" aria-expanded="false"><svg data-finch></svg>Set a rule</button>'));
  S.open = "polymarket:g:0";
  S.tab = "r";
  assert.ok(action(row()).includes('data-act="rules" aria-expanded="true"'));
  S.tab = "d";
  assert.ok(action(row()).includes('data-act="rules" aria-expanded="false"') && action(row()).includes('aria-label="Details" aria-expanded="true"'));
  S.open = null;
  // a rule that is set is one line under the button, in the venue's own terms
  S.rules["polymarket:g:0"] = { back: true, stop: 20, p: waiting };
  assert.equal(text(action(waiting)), "Lock in $96.00 Stake back 39\u00a2 \u00b7 Stop 20\u00a2 Edit");
  host.v = odds;
  assert.equal(text(action(waiting)), "Lock in $96.00 Stake back 2.56 \u00b7 Stop 5.00 Edit");
  host.v = cents;
  S.rules["polymarket:g:0"] = { back: false, stop: 15, p: waiting };
  assert.equal(text(action(waiting)), "Lock in $96.00 Stop 15\u00a2 Edit");
  assert.ok(action(waiting).includes('<span class="set">Stop 15\u00a2</span><button type="button" class="rule" data-act="rules" aria-expanded="false"><svg data-finch></svg>Edit</button>'));
  // while it runs, and when it is done
  S.busy["polymarket:g:0"] = { i: 1, kind: "back", p: row() };
  assert.equal(text(action(row())), "Executing\u2026 Stake back $150.15");
  S.busy["polymarket:g:0"] = { i: 0, kind: "lock", p: { ...row(), took: row().locks[1] } };
  assert.equal(text(action(row())), "Pricing\u2026 Lock in $146.25");
  S.busy = {};
  S.locked["polymarket:g:0"] = { ...row(), kind: "back" };
  assert.equal(text(action(row())), "Stake back $150.15 $192.00 more if it wins Undo");
  S.locked["polymarket:g:0"] = { ...row(), kind: "stop", valueCents: 9_100, stopAt: 20 };
  assert.equal(text(action(row())), "Stopped $91.00 Paid now Undo");
  // a lock that ran keeps the size it took, whatever is picked on the row afterwards
  S.locked["polymarket:g:0"] = { ...row(), kind: "lock", took: row().locks[0] };
  S.size["polymarket:g:0"] = "floor";
  assert.equal(text(action(row())), "Locked $97.50 $300.00 more if it wins Undo");
  S.locked = {};
  S.rules = {};
  S.size = {};

  // the details of a row: the three sizes to pick from, and what the one picked pays if the pick wins and if it loses
  // the credit under a panel is the lockup, with no words of its own: it is stood in for here by the word "credit"
  const POW = "<p>credit</p>";
  const details = pageFunction("details", { lockOf, SIZES: DEMO_LOCK_SIZES.map((size) => [size, DEMO_SIZE_NAMES[size]]), line, usd, esc, POW }) as (h: unknown, p: unknown) => string;
  const balanced = details(cents, row());
  assert.equal(text(balanced), "Max upside Balanced Max floor Lock in $146.25 Paid Now If your pick wins $346.25 If your pick loses $146.25 $146.25 is paid now, win or lose. The rest stays in the game: $200.00 more if Hawks wins. credit");
  assert.deepEqual([...balanced.matchAll(/data-act="size" data-size="(\w+)" aria-pressed="(\w+)"/g)].map((m) => [m[1], m[2]]), [["upside", "false"], ["balanced", "true"], ["floor", "false"]]);
  S.size["polymarket:g:0"] = "upside";
  assert.ok(text(details(cents, row())).includes("Lock in $97.50 Paid Now If your pick wins $397.50 If your pick loses $97.50"));
  assert.ok(details(cents, row()).includes('data-size="upside" aria-pressed="true"'));
  S.size = {};
  // where another venue is better it says when it is paid and how much more it is, and nothing of where
  assert.ok(text(details(cents, better)).includes("Lock in $150.00 Paid When the game settles If your pick wins $350.00 If your pick loses $150.00 The same on Polymarket now $146.25 Difference +$3.75 $150.00 is paid when the game settles, win or lose."));
  assert.ok(!/undefined|NaN|null/.test(text(balanced)));

  // the rules of a row: what each does on this position, in amounts, each in one short line
  const rules = pageFunction("rules", { S, usd, esc, lvl, stopOf, POW }) as (h: unknown, p: unknown) => string;
  const ready = text(rules(cents, row()));
  // a stop loss says nothing until a level is picked, and the small print is one line
  assert.equal(ready, "Stake back Ready now \u00b7 $150.15 back, $192.00 more if it wins Stop loss 20\u00a2 15\u00a2 10\u00a2 The first to run ends the other. A fast move can close for less. credit");
  assert.equal(text(rules(cents, waiting)), "Stake back At 39\u00a2 \u00b7 $150.00 back, the rest rides Stop loss 20\u00a2 15\u00a2 10\u00a2 The first to run ends the other. A fast move can close for less. credit");
  assert.ok(text(rules(odds, waiting)).startsWith("Stake back At 2.56 \u00b7 $150.00 back, the rest rides Stop loss 5.00 6.67 10.00 The first"));
  assert.ok(!rules(cents, waiting).includes("<p></p>"), "no empty line under the levels");
  S.rules["polymarket:g:0"] = { back: true, stop: 15, p: waiting };
  const set = rules(cents, waiting);
  assert.ok(set.includes('data-act="back" aria-label="Stake back" aria-checked="true"') && set.includes('data-at="15" aria-pressed="true"') && set.includes('data-at="20" aria-pressed="false"'));
  // what a stop returns is an estimate, and is said as one
  assert.ok(text(set).includes("Stop loss 20\u00a2 15\u00a2 10\u00a2 At 15\u00a2 \u00b7 about $71.81 back The first to run"));
  assert.ok(text(rules(odds, waiting)).includes("At 6.67 \u00b7 about $71.81 back"));
  S.rules = {};
  // a position with no stake back says so and its switch is off; a level the price is already under cannot be picked
  const none = rules(cents, row({ back: null, stops: [{ atCents: 20, aboutCents: 9_600, hit: true }, { atCents: 15, aboutCents: 7_181, hit: false }] }));
  assert.ok(text(none).includes("Stake back Not available on this position.") && /data-act="back"[^>]*aria-checked="false" disabled/.test(none));
  assert.ok(/data-at="20" aria-pressed="false" disabled/.test(none) && !/data-at="15"[^>]*disabled/.test(none));
  for (const html of [ready, text(none), text(set)]) assert.ok(!/undefined|NaN|null/.test(html), html);

  // check(): a rule runs only on a real read that has its price, and only once
  const ran: [string, string][] = [];
  const reads: Record<string, DemoPosition | null> = {};
  const check = pageFunction("check", { S, live: (id: string) => reads[id] ?? null, copy, stopOf, start: (id: string, _p: unknown, kind: string) => void ran.push([id, kind]) }) as () => void;
  const rule = (back: boolean, stop: number | null) => ({ back, stop, p: null as unknown });
  S.rules = { a: rule(true, 20), b: rule(false, 20), c: rule(true, null), d: rule(true, 15), e: rule(false, 20), f: rule(true, 20), g: rule(false, 20) };
  reads.a = waiting; // neither price is there
  reads.b = row({ stops: [{ atCents: 20, aboutCents: 9_600, hit: true }] }); // the stop is
  reads.c = row(); // stake back is
  reads.d = row({ stops: [{ atCents: 15, aboutCents: 7_181, hit: true }] }); // both: stake back runs
  reads.e = row({ stops: [{ atCents: 20, aboutCents: 9_600, hit: false }, { atCents: 15, aboutCents: 7_181, hit: true }] }); // another level is hit, not the one picked
  reads.f = null; // its game has left the feed: nothing to run on
  reads.g = reads.b;
  S.busy = { g: {} };
  check();
  assert.deepEqual(ran, [["b", "stop"], ["c", "back"], ["d", "back"]]);
  assert.deepEqual(S.rules.a.p, waiting, "a rule that waits keeps the row as it was last read");
  assert.equal(S.rules.f.p, null);
  S.busy = {};
  S.rules = {};

  // a row with a rule set stays on the list after its game leaves the feed, once
  const data = { homes: [{ venue: "polymarket", positions: [row({ id: "polymarket:x:0" })] }] };
  const rowsOf = pageFunction("rowsOf", { S: Object.assign(S, { data }) }) as (v: string) => DemoPosition[];
  S.rules = { "polymarket:g:0": { back: true, stop: null, p: waiting }, "polymarket:x:0": { back: true, stop: null, p: row({ id: "polymarket:x:0" }) }, "sx_bet:q:1": { back: false, stop: 20, p: row({ id: "sx_bet:q:1" }) } };
  assert.deepEqual(rowsOf("polymarket").map((p) => p.id), ["polymarket:x:0", "polymarket:g:0"]);
  assert.deepEqual(rowsOf("sx_bet").map((p) => p.id), ["sx_bet:q:1"]);

  // the receipt of each: amounts and the time, and what is left
  const receipt = pageFunction("receipt", { usd, esc, lvl, line, POW }) as (h: unknown, lk: unknown) => string;
  const when = Date.UTC(2026, 10, 30, 12, 0);
  const backed = text(receipt(cents, { ...row(), kind: "back", lockedAt: when }));
  assert.ok(backed.startsWith("Stake back $150.15 Your stake $150.00 Paid Now If your pick wins +$192.00 If your pick loses Nothing more to lose Ran "), backed);
  const stopped = text(receipt(odds, { ...row(), kind: "stop", valueCents: 9_100, stopAt: 20, lockedAt: when }));
  assert.ok(stopped.startsWith("Stopped $91.00 Your stake $150.00 Level 5.00 Paid Now Ran "), stopped);
  const now = text(receipt(cents, { ...row(), kind: "lock", took: row().locks[1], lockedAt: when }));
  assert.ok(now.startsWith("Locked in $146.25 Paid Now If your pick wins $346.25 If your pick loses $146.25 Locked ") && !now.includes("Difference"), now);
  const later = text(receipt(cents, { ...better, kind: "lock", took: better.locks[1], lockedAt: when }));
  assert.ok(later.startsWith("Locked in $150.00 Paid When the game settles If your pick wins $350.00 If your pick loses $150.00 The same on Polymarket then $146.25 Difference +$3.75 Locked "), later);
  for (const r of [backed, stopped, now, later]) assert.ok(r.endsWith("Demonstration: nothing was bought. credit") && !/undefined|NaN/.test(r), r);
});

test("onchain demo: the rules are drawn as ours: the finch cut from the lockup file, gold where a rule is on, and the lockup as the credit", () => {
  const html = renderOnchainDemoHtml();
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
  const flat = (x: string): string => x.replace(/\s+/g, " ").trim();

  // the mark is the lockup file's own shapes, not a drawing of them: every shape here is in the file, figure for figure
  const file = flat(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "assets", "atticus-lockup.svg"), "utf8"));
  const shapes = (d: string): string[] => d.split(/(?=M )/).map(flat).filter(Boolean);
  const finch = shapes(FINCH_PATH);
  const word = shapes(WORD_PATH);
  assert.equal(finch.length, 3, "the finch: its body and ring, its beak line, its eye");
  assert.equal(word.length, 9);
  for (const shape of [...finch, ...word]) assert.ok(shape.startsWith("M ") && shape.endsWith("Z") && file.includes(shape), `${shape.slice(0, 24)} is in the lockup file`);
  assert.equal(new Set([...finch, ...word]).size, 12, "no shape twice");
  // and they are the whole of the file's solid shape: the one drawn at full strength
  const solid = /<path[^>]*fill-opacity="0\.992"[^>]*d="([^"]+)"/.exec(file);
  assert.ok(solid, "the lockup file has its solid shape");
  assert.deepEqual([...finch, ...word].sort(), shapes(solid[1]).sort());
  // the finch is the right-hand end of the lockup, and the word is all to its left
  const startX = (shape: string): number => Number(/^M ([\d.]+),/.exec(shape)![1]);
  assert.ok(Math.min(...finch.map(startX)) > Math.max(...word.map(startX)));
  // in the file's own gold
  assert.equal(MARK_GOLD, "#d9ab01");
  assert.ok(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "assets", "README.md"), "utf8").includes(`gold ${MARK_GOLD}`));
  assert.ok(css.includes(`--gold:${MARK_GOLD};`));

  // drawn once at the top of the page, and used from there
  assert.equal(html.split(FINCH_PATH).length, 2, "the finch's shapes are on the page once");
  assert.equal(html.split(WORD_PATH).length, 2);
  assert.ok(html.includes(`<symbol id="fx" viewBox="${FINCH_VIEWBOX}"><path id="fxp" `) && html.includes(`<symbol id="lk" viewBox="${LOCKUP_VIEWBOX}">`) && html.includes('<use href="#fxp"/></symbol>'));
  assert.ok(html.includes(`var FINCH='<svg class="fx" aria-hidden="true"><use href="#fx"/></svg>';`));
  assert.ok(html.includes(`var POW='<p class="pow"><svg class="lk" role="img" aria-label="Powered by Atticus"><use href="#lk"/></svg></p>';`));
  assert.ok(css.includes(".defs{position:absolute;width:0;height:0;overflow:hidden}"));
  // nothing is loaded for it
  assert.ok(!/<img\b/i.test(html) && !/url\(/i.test(html) && !/href="https?:[^"]*\.svg/.test(html));

  // the pill: a gold outline, the finch in gold, filled gold while its panel is open
  assert.match(css, /\.rule\{[^}]*border:1px solid var\(--gold\);[^}]*background:var\(--goldwash\);color:var\(--ink\);[^}]*white-space:nowrap\}/);
  assert.ok(css.includes(".fx{width:15px;height:15px;flex:none;fill:currentColor;color:var(--gold)}"));
  assert.ok(css.includes('.rule[aria-expanded="true"],[data-host="sx_bet"] .rule[aria-expanded="true"]{background:var(--gold);color:var(--gold-ink)}'));
  // gold letters only on the dark page: on a white one the words are the host's ink
  assert.deepEqual([...css.matchAll(/\[data-host="(\w+)"\] \.rule\{color:var\(--gold\)\}/g)].map((m) => m[1]), ["sx_bet"]);
  assert.ok(html.includes('[data-host="sx_bet"]{--bg:#12161f') && html.includes('[data-host="polymarket"]{--bg:#fff') && html.includes('[data-host="limitless"]{--bg:#fff'));
  // a rule that is on is gold: the switch, the level picked, the dot beside the line under the button
  assert.ok(css.includes('.sw[aria-checked="true"]{background:var(--gold);border-color:var(--gold)}'));
  assert.ok(css.includes('.rules .chips button[aria-pressed="true"]{background:var(--gold);color:var(--gold-ink);border-color:var(--gold)}'));
  assert.match(css, /\.sub \.set:before\{[^}]*background:var\(--gold\)/);
  // the sizes of a lock are the host's, as they were
  assert.ok(css.includes('.chips button[aria-pressed="true"]{background:var(--ink);color:var(--bg);border-color:var(--ink)}'));
  // the panel has a gold line along its top
  assert.match(css, /\.rules\{[^}]*background:linear-gradient\(var\(--gold\),var\(--gold\)\) top\/100% 2px no-repeat,var\(--card2\)/);
  // the Lock in button is the host's own
  assert.match(css, /\.go\{[^}]*background:var\(--accent\);color:var\(--accent-ink\)/);

  // the credit is the lockup: no words beside it, and a reader of the screen aloud still hears whose it is
  const words = html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ");
  assert.ok(!words.includes("Powered by"));
  assert.equal((html.match(/aria-label="Powered by Atticus"/g) ?? []).length, 2, "under a panel, and under the screen");
  assert.ok(html.includes('<div class="wm"><svg class="lk" role="img" aria-label="Atticus"><use href="#lk"/></svg></div>'));
  for (const fn of ["details", "rules", "receipt"]) {
    const from = html.indexOf(`  function ${fn}(`);
    assert.ok(html.slice(from, html.indexOf("\n  }\n", from)).includes("+POW+"), `${fn}() ends with the credit`);
  }

  // that a rule runs only while the page is open is under the screen, where a phone has it too
  const note = /<div class="note">([\s\S]*?)<\/div>/.exec(html)![1];
  assert.ok(note.includes("<span>A rule runs while this page is open. Atticus's fee is not included.</span>"));
  assert.ok(html.includes("The first to run ends the other. A fast move can close for less."));
  // and that line is in the ink of the lines above it, not the faintest on the page: it says a stop can return less
  assert.ok(css.includes(".rules .fine{padding-top:8px;color:var(--dim);") && !/\.fine\{[^}]*--faint/.test(css));
  // the desktop table's last column holds the line under the button and the pill beside it
  assert.ok(css.includes("minmax(0,.95fr) 250px;gap:10px"));
});
