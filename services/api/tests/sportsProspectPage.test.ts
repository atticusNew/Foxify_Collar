/**
 * The page made for one reader: what the replay adds for it (tickets that were ahead, how long a
 * lock stayed possible, the real tickets told), a lock at a moment of a finished game, the page
 * itself, its calculator and its key.
 *
 * Run: npx tsx --test tests/sportsProspectPage.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AUDIENCES, AUDIENCE_KEY_MIN, audienceOf, audienceState, keyMatches } from "../src/sportsVenues/audiences";
import { SportsCollector, sportsCollectorFromEnv } from "../src/sportsVenues/collector";
import { emptyState, holderReport } from "../src/sportsVenues/holder";
import { lockPast, pastMoments } from "../src/sportsVenues/lockNow";
import { BROKER_DEFAULTS, BROKER_OPTIONS, GUIDE_SCRIPT, bookCountOf, brokerBase, brokerRows, type BrokerBase } from "../src/sportsVenues/prospectHtml";
import { REPLAY_VERSION, lockTallyOf, openTallyOf, parseCapsule, replayGame, sumReplays } from "../src/sportsVenues/tapeReplay";
import type { Side } from "../src/sportsVenues/types";
import { pageDom } from "./sportsPageDom";

const FEE = { theta: 0, flat: 2 };
const S = Date.parse("2026-11-12T00:00:00Z");
const MIN = 60_000;
const EVENT = "NBA-00001-261111-M";
const KEY = "reader-key-0123456789";
const INTERNAL = "internal-key-0123456789";
const SYMBOLS: Record<Side, string> = { away: `NX.F.OPT.${EVENT}.O.1.1.20270731`, home: `NX.F.OPT.${EVENT}.O.1.2.20270731` };
let nextId = 0;
const trade = (side: "a" | "h", atMs: number, qty: string, price: string, buy: 0 | 1) => JSON.stringify(["t", side, atMs, qty, price, buy, String(1_794_000_000_000_000_000n + BigInt((nextId += 1)))]);
const book = (side: "a" | "h", atMs: number, bidCents: number, qty: number) => JSON.stringify(["b", side, atMs, bidCents, qty]);

/**
 * One game, the home side winning. Away: 100 at 48¢ an hour before the start ($50.00 with the
 * fee). Its bid in play: 60¢, 66¢ (the first that returns the stake from 80% or less), 67¢ a
 * minute later, 55¢ ten minutes after the 66¢, then 70¢. Home: 80 at 40¢ five minutes in
 * ($33.60), its bid 45¢ and then 60¢ on 30 contracts.
 */
const GAME_LINES = [
  JSON.stringify({ k: "g", v: 1, event: EVENT, league: "nba", key: "nba:WAS:IND:2026-11-11", awayName: "Washington Wizards", homeName: "Indiana Pacers", startMs: S, symbols: SYMBOLS }),
  trade("a", S - 60 * MIN, "100", "0.48", 1),
  trade("h", S + 5 * MIN, "80", "0.40", 1),
  trade("a", S + 150 * MIN, "4", "0.02", 0),
  trade("h", S + 151 * MIN, "2", "0.99", 1),
  book("a", S + 20 * MIN, 60, 500),
  book("a", S + 40 * MIN, 66, 500),
  book("a", S + 41 * MIN, 67, 500),
  book("a", S + 50 * MIN, 55, 500),
  book("a", S + 70 * MIN, 70, 500),
  book("h", S + 30 * MIN, 45, 500),
  book("h", S + 45 * MIN, 60, 30),
  JSON.stringify({ k: "r", atMs: S + 300 * MIN, winner: "home", why: "test" }),
];

test("the replay: a loser that was ahead is counted, a lock's chance is timed to the next lower bid, and the tickets told are real ones of an ordinary size", () => {
  const game = parseCapsule(GAME_LINES)!;
  const r = replayGame(game, FEE);
  assert.equal(r.v, REPLAY_VERSION);
  // the away ticket (50¢ with the fee) saw 58¢ after the fee and lost; the home one (42¢) saw 58¢ and won
  assert.deepEqual(
    [r.open.pre.small.aheadEver, r.open.pre.small.lostAheadEver, r.open.pre.small.lostAheadStake, r.open.live.small.aheadEver, r.open.live.small.lostAheadEver],
    [1, 1, 50_000_000, 1, 0],
  );
  // stake back on the away ticket: possible from the 66¢ bid 40 minutes in, gone at the 55¢ bid 10 minutes later
  const back = r.locks.live_back80.pre.small;
  assert.deepEqual({ n: back.n, sold: back.sold, cash: back.cash, minutes: back.minutesSum, held: back.heldMinutesSum, held10: back.held10, lost: back.lost }, { n: 1, sold: 7813, cash: 50_003_200, minutes: 40, held: 10, held10: 1, lost: 1 });
  // on the home ticket: from the 60¢ bid 45 minutes in, with no bid after it: no time
  const homeBack = r.locks.live_back80.live.small;
  assert.deepEqual({ n: homeBack.n, sold: homeBack.sold, held: homeBack.heldMinutesSum, held10: homeBack.held10, won: homeBack.won, covered: homeBack.covered }, { n: 1, sold: 5794, held: 0, held10: 0, won: 1, covered: 0 });
  assert.deepEqual(r.stories, [
    { side: "away", team: "Washington Wizards", qty: 10_000, price: 4800, openedMs: S - 60 * MIN, atMs: S + 40 * MIN, bid: 6600, bidQty: 50_000, fromBook: true, won: false },
    { side: "home", team: "Indiana Pacers", qty: 8000, price: 4000, openedMs: S + 5 * MIN, atMs: S + 45 * MIN, bid: 6000, bidQty: 3000, fromBook: true, won: true },
  ]);
  const report = sumReplays([r]);
  assert.deepEqual(report.stories.map((s) => [s.event, s.label, s.team, s.won]), [[EVENT, "Washington Wizards at Indiana Pacers", "Washington Wizards", false], [EVENT, "Washington Wizards at Indiana Pacers", "Indiana Pacers", true]]);
  // a ticket outside $20 to $100, or bought under 25¢ or over 75¢, is counted and not told
  const small = replayGame(parseCapsule(GAME_LINES.map((l) => l.replace('"100","0.48"', '"30","0.48"').replace('"80","0.40"', '"400","0.20"')))!, FEE);
  assert.equal(lockTallyOf(small, "live_back80").n, 2);
  assert.deepEqual(small.stories, []);
});

test("a lock at a moment of a finished game: the bid that was there then, the result beside it, and the moments offered are real bids five minutes apart", () => {
  const game = parseCapsule(GAME_LINES)!;
  const moments = pastMoments(game, "away", FEE);
  // the 66¢ and the 67¢ a minute later are one five-minute step: the later one stands for it
  assert.deepEqual(moments, [
    { atMs: S + 20 * MIN, bidCents: 60, fromBook: true, inPlay: true },
    { atMs: S + 41 * MIN, bidCents: 67, fromBook: true, inPlay: true },
    { atMs: S + 50 * MIN, bidCents: 55, fromBook: true, inPlay: true },
    { atMs: S + 70 * MIN, bidCents: 70, fromBook: true, inPlay: true },
  ]);
  // the ticket of the story, at its moment: the same sale the replay counted
  const q = lockPast(game, { side: "away", atMs: S + 40 * MIN, contracts: "100", paid: "48" }, FEE)!;
  assert.deepEqual(q.past, { event: EVENT, atMs: S + 40 * MIN, startMs: S, fromBook: true, won: false, winnerName: "Indiana Pacers" });
  assert.deepEqual({ bid: q.bidCents, qty: q.bidQty, stake: q.stakeCents, inPlay: q.inPlay, assumed: q.paidAssumed }, { bid: 66, qty: 500, stake: 5000, inPlay: true, assumed: false });
  // in play the choices are by what comes back: the stake, half of it, everything (twice the stake is more than the position)
  assert.deepEqual(q.options.map((o) => o.id), ["back", "half", "all"]);
  // half: $25.00 from 39.07 contracts at 64¢ after the fee, and $1 on the 60.93 kept
  assert.deepEqual({ sold: q.options[1].sold, floor: q.options[1].floorCents, cap: q.options[1].capCents }, { sold: 39.07, floor: 2500, cap: 8593 });
  // set in advance on this ticket: the stake back from 80% or less at 65¢ (79.37 contracts at 63¢), and the limit at half at 27¢
  assert.deepEqual(q.plan, { back: { atCents: 65, floorCents: 5000, capCents: 7063, kept: 20.63 }, limit: { percent: 50, atCents: 27, floorCents: 2500 }, limits: [{ percent: 33, atCents: 18, floorCents: 1600 }, { percent: 50, atCents: 27, floorCents: 2500 }, { percent: 67, atCents: 35, floorCents: 3300 }] });
  assert.deepEqual({ sold: q.options[0].sold, floor: q.options[0].floorCents, cap: q.options[0].capCents, covered: q.options[0].covered }, { sold: 78.13, floor: 5000, cap: 7187, covered: true });
  // a moment between two bids is the bid before it; before the first bid there is none, so the default stands
  assert.equal(lockPast(game, { side: "away", atMs: S + 45 * MIN, contracts: "100", paid: "48" }, FEE)!.bidCents, 67);
  // nothing said: 20 contracts at the last buy before the start, at the first bid in play that returns the stake from 80% or less
  const plain = lockPast(game, { side: "away" }, FEE)!;
  assert.deepEqual({ n: plain.contracts, paid: plain.paidCents, assumed: plain.paidAssumed, at: plain.past?.atMs, bid: plain.bidCents }, { n: 20, paid: 48, assumed: true, at: S + 40 * MIN, bid: 66 });
  assert.deepEqual(lockPast(game, { side: "away", atMs: S - 600 * MIN }, FEE)!.past?.atMs, S + 40 * MIN);
  // the home side: no buy before the start, so the first buy stands for the price; it won
  const home = lockPast(game, { side: "home", contracts: "80" }, FEE)!;
  assert.deepEqual({ paid: home.paidCents, at: home.past?.atMs, won: home.past?.won, sold: home.options[0].sold, covered: home.options[0].covered }, { paid: 40, at: S + 45 * MIN, won: true, sold: 57.94, covered: false });
  // a price no bid of the game returns: the first bid in play, and what is real there: half the $9.20 from 7.94 of the 10, or what is left
  const dear = lockPast(game, { side: "away", contracts: "10", paid: "90" }, FEE)!;
  assert.equal(dear.past?.atMs, S + 20 * MIN);
  assert.deepEqual(dear.options.map((o) => [o.id, o.sold, o.floorCents]), [["half", 7.94, 460], ["all", 10, 580]]);
  assert.equal(dear.options[1].name, "Take what is left: sells the whole position");
  // and stake back can never be set on it: 80% of the position would need $1.15 a contract
  assert.equal(dear.plan?.back, null);
  assert.equal(lockPast(game, { side: "neither" }, FEE), null);
});

test("a reader's key: the page is on only with a key of its own, long enough and not one that opens something else", () => {
  const a = AUDIENCES[0];
  assert.deepEqual(AUDIENCES.map((x) => [x.base, x.keyEnv, x.kind]), [["/prospect", "PROSPECT_PAGE_KEY", "broker"], ["/lockin", "LOCK_IN_INTERNAL_KEY", "internal"], ["/draftkings", "DRAFTKINGS_PAGE_KEY", "exchange"], ["/novig", "NOVIG_PAGE_KEY", "exchange"], ["/first/novig", "NOVIG_FIRST_KEY", "first"], ["/first/draftkings", "DRAFTKINGS_FIRST_KEY", "first"], ["/first/cryptocom", "CRYPTOCOM_FIRST_KEY", "first"], ["/robinhood", "ROBINHOOD_PAGE_KEY", "exchange"], ["/first/robinhood", "ROBINHOOD_FIRST_KEY", "first"], ["/first/kalshi", "KALSHI_FIRST_KEY", "first"], ["/underdog", "UNDERDOG_PAGE_KEY", "exchange"], ["/first/underdog", "UNDERDOG_FIRST_KEY", "first"]]);
  assert.equal(audienceState(a, undefined, []).off, "its key is not set");
  assert.equal(audienceState(a, "  ", []).off, "its key is not set");
  assert.equal(audienceState(a, "x".repeat(AUDIENCE_KEY_MIN - 1), []).off, "its key is shorter than 16 characters");
  assert.equal(audienceState(a, KEY, ["other", KEY]).off, "its key is the same as another key of this service");
  const on = audienceState(a, ` ${KEY} `, ["other"]);
  assert.equal(on.key, KEY);
  assert.equal(keyMatches(KEY, KEY), true);
  for (const wrong of [null, "", KEY.slice(1), `${KEY}x`, KEY.toUpperCase()]) assert.equal(keyMatches(wrong, KEY), false);
  assert.deepEqual(audienceOf([on], "/prospect/detail/")?.sub, "/detail");
  assert.deepEqual(audienceOf([on], "/prospect")?.sub, "/");
  assert.equal(audienceOf([on], "/prospects"), null);
  // from the environment: the BTC key and the sports key are the ones it may not share
  const dir = mkdtempSync(join(tmpdir(), "sv-reader-"));
  // the first two: the reader's page and the internal pages (the page made for DraftKings is the third, tests/sportsDkex.test.ts)
  const states = (env: Record<string, string>) => (sportsCollectorFromEnv({ SPORTS_VENUES_DATA_DIR: dir, ...env }).health().audiencePages as string[]).slice(0, 2);
  const state = (env: Record<string, string>) => states(env)[0];
  assert.equal(state({}), "off: its key is not set");
  assert.equal(state({ PROSPECT_PAGE_KEY: KEY }), "on");
  // the internal pages are off until they have a key, and a key the reader's page shares opens neither
  assert.deepEqual(states({ PROSPECT_PAGE_KEY: KEY }), ["on", "off: its key is not set"]);
  assert.deepEqual(states({ PROSPECT_PAGE_KEY: KEY, LOCK_IN_INTERNAL_KEY: INTERNAL }), ["on", "on"]);
  assert.deepEqual(states({ PROSPECT_PAGE_KEY: KEY, LOCK_IN_INTERNAL_KEY: KEY }), ["off: its key is the same as another key of this service", "off: its key is the same as another key of this service"]);
  assert.equal(states({ LOCK_IN_INTERNAL_KEY: INTERNAL, BTC_CURVE_TOKEN: INTERNAL })[1], "off: its key is the same as another key of this service");
  assert.equal(state({ PROSPECT_PAGE_KEY: KEY, BTC_CURVE_TOKEN: KEY }), "off: its key is the same as another key of this service");
  assert.equal(state({ PROSPECT_PAGE_KEY: KEY, SPORTS_VENUES_TOKEN: KEY }), "off: its key is the same as another key of this service");
  assert.equal(state({ PROSPECT_PAGE_KEY: "short" }), "off: its key is shorter than 16 characters");
});

test("the book count shown to a reader: one figure of the exchange's own rows, and nothing that names or measures another venue", () => {
  assert.deepEqual(bookCountOf(holderReport(emptyState())), { sinceMs: null, pre: null, live: null });
  const row = { venue: "cryptocom" as const, readings: 10, noBid: 0, saleCostCents: 1, meanSpreadCents: 1.1, depthShare: [1, 0.9, 0.5], choice: 10, elsewhereShare: 0.9, meanSavingCents: 1.3, cheapestMost: { venue: "kalshi" as const, share: 0.8 }, roomShare: 0.001, meanRoomCents: 0.3 };
  const other = { ...row, venue: "kalshi" as const, readings: 99 };
  const shown = bookCountOf({ sinceMs: 5, lastAtMs: 9, snapshots: 2, all: { pre: [other, row], live: [other] }, byLeague: {} });
  assert.deepEqual(shown, { sinceMs: 5, pre: { readings: 10, deepShare: 0.9 }, live: null });
});

interface Out {
  status: number;
  body: string;
  headers: Record<string, string>;
}

test("the reader's page runs the standing rule on a finished game: chosen for the ticket, the most to lose where it is named, and told by what the holder had", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-reader-set-"));
  const seedDir = join(dir, "seed");
  mkdirSync(seedDir);
  writeFileSync(join(seedDir, `${EVENT}.tape.jsonl`), `${GAME_LINES.join("\n")}\n`);
  const collector = new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir }, audienceKeys: { prospect: KEY, internal: INTERNAL }, hostKeys: ["host-key"] });
  await collector.load();
  const get = (query = ""): string => {
    const out = { body: "" };
    const res = { writeHead: () => res, end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    assert.equal(collector.audience({} as IncomingMessage, res, new URL(`/prospect?k=${KEY}${query}`, "http://localhost")), true);
    return out.body;
  };
  const block = (html: string): string => html.slice(html.indexOf('<h4 id="set">'), html.indexOf("<h3>Choices that fit the ticket</h3>"));
  const side = (s: Side) => `&sg=${encodeURIComponent(`${EVENT}|${s}`)}`;

  // with nothing asked: the team that lost, at the last price paid before the start. 100 at 48¢ is $50.00.
  // Stake back from 80 contracts needs 62.5¢ after the fee: a 65¢ bid, where $50.00 takes 79.37 and 20.63 ride.
  // The limit at half: 25¢ after the fee, a 27¢ bid. The 60¢ bid is short; at 66¢, 64¢ after the fee, $50.00 takes 78.13
  const html = get();
  const first = block(html);
  assert.ok(first.startsWith('<h4 id="set">Try it on a finished game</h4>'));
  assert.match(first, /<form method="get" action="\/prospect#set" class="ask"><input type="hidden" name="k" value="reader-key-0123456789">/);
  assert.match(first, /<select name="sg"><option value="NBA-00001-261111-M\|away" selected>[^<]*Washington Wizards to win<\/option><option value="NBA-00001-261111-M\|home">/);
  assert.match(first, /name="sn" type="number" min="0\.01" step="0\.01" value="100"/);
  assert.match(first, /name="sp" type="number" min="1" max="99" step="0\.01" value="" placeholder="48"/);
  assert.match(first, /name="sm" type="number" min="0" step="0\.01" value="" placeholder="chosen for the ticket" style="width:12em">/);
  assert.match(first, /<select name="su"><option value="USD" selected>dollars<\/option><option value="PCT">percent of what was paid<\/option><\/select>/);
  assert.match(first, /Bought before the start: 100 contracts at 48¢\. That is <b>\$50\.00<\/b> with the fee\./);
  assert.match(first, /<b>Chosen for this ticket:<\/b> stake back and a loss limit, whichever comes first\.<\/p>/);
  assert.match(first, /<b>Stake back:<\/b> when the price reaches 65¢, \$50\.00 comes back in cash and \$20\.63 is still to win\./);
  assert.match(first, /<b>Loss limit:<\/b> at half of what was paid\. When the price falls to 27¢, the ticket is closed for about \$25\.00 and does not ride to \$0\.00\./);
  assert.match(first, /<b>40 min into the game<\/b> the price is 66¢\. The stake comes back there: <b>\$50\.00<\/b> in cash, and \$21\.87 is still to win\./);
  assert.match(first, /<b>Washington Wizards lost\.<\/b> Held to the end with nothing set: <b class="bad">\$0\.00<\/b>\. With what was set: <b class="ok">\$50\.00<\/b>\./);
  // the card above stays as it was asked for when this form is sent
  assert.match(first, /<input type="hidden" name="game" value="past:NBA-00001-261111-M\|away"><input type="hidden" name="at" value="\d+"><input type="hidden" name="n" value="100"><input type="hidden" name="paid" value="48">/);
  // a game that is not one of the closed ones is not read: the card opens as with nothing asked
  assert.equal(block(get(`&sg=${encodeURIComponent("../../etc/passwd|away")}`)), first);

  // the most to lose, in dollars. 100 at 62¢ is $64.00; $8.00 at most leaves $56.00: 56¢ after the fee, a 58¢ bid.
  // Stake back needs 80¢ after the fee, an 82¢ bid, never seen. 60¢ leaves 58¢; the 55¢ bid leaves 53¢: closed there for $53.00
  const most = block(get(`${side("away")}&sn=100&sp=62&sm=8&su=USD`));
  assert.match(most, /<b>Stake back:<\/b> when the price reaches 82¢, \$64\.00 comes back in cash and \$20\.00 is still to win\./);
  assert.match(most, /<b>Loss limit:<\/b> at the most the customer is willing to lose, \$8\.00\. When the price falls to 58¢, the ticket is closed for about \$56\.00 and does not ride to \$0\.00\.<\/p>/);
  assert.match(most, /<b>50 min into the game<\/b> the price is 55¢\. The loss limit closes the ticket there: <b>\$53\.00<\/b> back in cash\. The price had fallen past 58¢ by then, so the ticket closed for less than at the limit's price\./);
  assert.match(most, /Held to the end with nothing set: <b class="bad">\$0\.00<\/b>\. With what was set: <b class="ok">\$53\.00<\/b>\./);
  assert.match(most, /name="sp" [^>]*value="62"/);
  assert.match(most, /name="sm" [^>]*value="8"/);
  // as a share: a quarter of $50.00 is $12.50, so $37.50 left: 38¢ after the fee, a 40¢ bid. The stake comes back first
  const share = block(get(`${side("away")}&sm=25&su=PCT`));
  assert.match(share, /at the most the customer is willing to lose, \$12\.50 \(25 in 100 of what was paid\)\. When the price falls to 40¢, the ticket is closed for about \$38\.00/);
  assert.match(share, /<option value="USD">dollars<\/option><option value="PCT" selected>/);
  assert.match(share, /The stake comes back there: <b>\$50\.00<\/b>/);

  // a long shot: 100 at 15¢ is $17.00. Stake back at 24¢ (22¢ after the fee takes 77.28), no limit, and why.
  // The 45¢ bid, 43¢ after the fee, takes 39.54: 60.46 ride, and the team won. $17.00 and $60.46 against $100.00
  const long = block(get(`${side("home")}&sp=15`));
  assert.match(long, /<b>Chosen for this ticket:<\/b> stake back alone\. A ticket bought under 20¢ falls to half of what was paid in most games, and the fee takes a large part of what is left, so no loss limit is set unless the customer names an amount\.<\/p>/);
  assert.match(long, /<p><b>Stake back:<\/b> when the price reaches 24¢, \$17\.00 comes back in cash and \$22\.72 is still to win\.<\/p>/);
  assert.match(long, /<b>30 min into the game<\/b> the price is 45¢\. The stake comes back there: <b>\$17\.00<\/b> in cash, and \$60\.46 is still to win\./);
  assert.match(long, /<b>Indiana Pacers won\.<\/b> Held to the end with nothing set: <b>\$100\.00<\/b>\. With what was set: <b>\$77\.46<\/b>\. It cost \$22\.54 of the win\./);
  // the same ticket with an amount named has its limit: $6.00 at most leaves $11.00, a 13¢ bid
  assert.match(block(get(`${side("home")}&sp=15&sm=6`)), /<b>Chosen for this ticket:<\/b> stake back and a loss limit, whichever comes first\.<\/p>\n<p><b>Stake back:<\/b>[^<]*<b>Loss limit:<\/b> at the most the customer is willing to lose, \$6\.00\. When the price falls to 13¢, the ticket is closed for about \$11\.00/);

  // bought too high for the stake to come back: the limit alone. 100 at 80¢ is $82.00, half is a 43¢ bid, and no price from 5¢ up met it
  const dear = block(get(`${side("away")}&sp=80`));
  assert.match(dear, /<b>Chosen for this ticket:<\/b> a loss limit alone\. At the price paid the stake cannot come back with part of the position left riding\.<\/p>/);
  assert.match(dear, /<p><b>Loss limit:<\/b> at half of what was paid\. When the price falls to 43¢, the ticket is closed for about \$41\.00/);
  assert.match(dear, /No price of the game met what was set\. The ticket rode to the end as it was\./);
  assert.match(dear, /Held to the end with nothing set: <b class="bad">\$0\.00<\/b>\. With what was set: <b>\$0\.00<\/b>\./);

  // what cannot be run says what to put in
  const none = block(get(`${side("away")}&sm=1`));
  assert.match(none, /<p class="lead">The most to lose on this ticket can be put between \$5\.00 and \$45\.00: a tenth to nine tenths of the \$50\.00 it cost\.<\/p>/);
  assert.match(block(get(`${side("away")}&sm=95&su=PCT`)), /can be put between \$5\.00 and \$45\.00/);
  const noTicket = block(get(side("home")));
  assert.match(noTicket, /No ticket on this team was bought before the start, so there is no price to begin from\. Put in what was paid per contract\./);
  assert.match(block(get(`${side("away")}&sp=120`)), /Put in what was paid per contract, between 1¢ and 99¢\./);
  // 100 at 10¢ is $12.00: losing $1.30 at most would need a 13¢ bid, over the price paid. Stake back is set and the rest is said
  assert.match(block(get(`${side("away")}&sp=10&sm=1.3`)), /<b>Chosen for this ticket:<\/b> stake back alone\. The loss limit is not set: with the fee to open and to close, the ticket is already that far down at the price paid\.<\/p>/);

  // every view of it: the page's own words, nothing of the order behind it, no way off the page, no id twice
  for (const [name, view] of Object.entries({ first, most, share, long, dear, none, noTicket })) {
    const held = /\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b|stop order|resting|webhook|signal|engine|protect\b|\bbroker|\byou\b|\byour\b|href=|—|40%|80%/i.exec(view);
    assert.equal(held, null, held ? `${name}: the block says "${held[0]}"` : "");
  }
  for (const query of ["", `${side("away")}&sn=100&sp=62&sm=8&su=USD`, `${side("home")}&sp=15`, `${side("away")}&sm=1`]) {
    const view = get(query);
    assert.deepEqual(pageDom(view).duplicates(), [], query);
    assert.equal([...view.matchAll(/href="([^"]+)"/g)].length, 2, query);
    assert.equal((view.match(/<section data-stop/g) ?? []).length, 7);
  }

  // which game it opens on is a fixed rule: the latest whose losing team was bought between 25¢ and 75¢.
  // A later game lost by a team bought at 16¢ is listed first and passed over; alone, it is the one shown
  const NEWER = "NBA-00002-261112-M";
  const DAY = 24 * 60 * MIN;
  const newerLines = [
    JSON.stringify({ k: "g", v: 1, event: NEWER, league: "nba", key: "nba:CHA:BOS:2026-11-12", awayName: "Charlotte Hornets", homeName: "Boston Celtics", startMs: S + DAY, symbols: { away: `NX.F.OPT.${NEWER}.O.1.1.20270731`, home: `NX.F.OPT.${NEWER}.O.1.2.20270731` } }),
    trade("a", S + DAY - 60 * MIN, "100", "0.16", 1),
    trade("h", S + DAY - 30 * MIN, "50", "0.84", 1),
    book("a", S + DAY + 20 * MIN, 12, 500),
    book("h", S + DAY + 20 * MIN, 87, 500),
    JSON.stringify({ k: "r", atMs: S + DAY + 300 * MIN, winner: "home", why: "test" }),
  ];
  const opened = async (files: Record<string, string[]>): Promise<string> => {
    const at = mkdtempSync(join(tmpdir(), "sv-reader-opens-"));
    mkdirSync(join(at, "seed"));
    for (const [event, lines] of Object.entries(files)) writeFileSync(join(at, "seed", `${event}.tape.jsonl`), `${lines.join("\n")}\n`);
    const c = new SportsCollector({ dataDir: join(at, "data"), log: () => {}, readGames: async () => [], tape: { seedDir: join(at, "seed") }, audienceKeys: { prospect: KEY, internal: INTERNAL }, hostKeys: ["host-key"] });
    await c.load();
    const out = { body: "" };
    const res = { writeHead: () => res, end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    c.audience({} as IncomingMessage, res, new URL(`/prospect?k=${KEY}`, "http://localhost"));
    return block(out.body);
  };
  const two = await opened({ [EVENT]: GAME_LINES, [NEWER]: newerLines });
  assert.match(two, /<select name="sg"><option value="NBA-00002-261112-M\|away">[^<]*<\/option><option value="NBA-00002-261112-M\|home">[^<]*<\/option><option value="NBA-00001-261111-M\|away" selected>/);
  assert.match(two, /Bought before the start: 100 contracts at 48¢\./);
  const alone = await opened({ [NEWER]: newerLines });
  assert.match(alone, /<option value="NBA-00002-261112-M\|away" selected>/);
  assert.match(alone, /Bought before the start: 100 contracts at 16¢\. That is <b>\$18\.00<\/b> with the fee\./);
  assert.match(alone, /<b>Chosen for this ticket:<\/b> stake back alone\./);
});

test("the reader's page: the story's ticket on the card, a moment picked, the calculator's sum the same in the browser, nothing that leads off the page, and nothing of how a lock is made", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-reader-"));
  const seedDir = join(dir, "seed");
  mkdirSync(seedDir);
  writeFileSync(join(seedDir, `${EVENT}.tape.jsonl`), `${GAME_LINES.join("\n")}\n`);
  const collector = new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir }, audienceKeys: { prospect: KEY, internal: INTERNAL }, hostKeys: ["host-key"] });
  await collector.load();
  const get = (path: string): Out | null => {
    const out: Out = { status: 0, body: "", headers: {} };
    const res = { writeHead: (status: number, headers: Record<string, string>) => ((out.status = status), (out.headers = headers), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    return collector.audience({} as IncomingMessage, res, new URL(path, "http://localhost")) ? out : null;
  };
  // not an address of a reader's page: left to the host
  assert.equal(get("/sports?k=host-key"), null);
  assert.equal(get("/"), null);
  for (const path of ["/prospect", "/prospect?k=host-key", `/prospect?k=${KEY}x`, `/prospect?k=${INTERNAL}`, `/prospect/more?k=${KEY}`, `/prospect/detail?k=${KEY}`, `/prospect/api?k=${KEY}`, `/lockin?k=${KEY}`, `/lockin/lock?k=${KEY}`, `/lockin/api?k=${KEY}`, "/lockin"]) assert.deepEqual([get(path)?.status, get(path)?.body], [404, "not found"], path);
  // the host's own routes never serve it
  const none = { writeHead: () => none, end: () => {} } as unknown as ServerResponse;
  assert.equal(collector.handle({} as IncomingMessage, none, "/prospect", new URL(`/prospect?k=${KEY}`, "http://localhost")), false);
  assert.equal(collector.handle({} as IncomingMessage, none, "/replay", new URL("/replay", "http://localhost"), { lockPages: false }), false);
  assert.equal(collector.handle({} as IncomingMessage, none, "/lock", new URL("/lock", "http://localhost"), { lockPages: false }), false);

  const page = get(`/prospect?k=${KEY}`)!;
  assert.equal(page.status, 200);
  assert.equal(page.headers["referrer-policy"], "no-referrer");
  assert.equal(page.headers["cache-control"], "no-store");
  const html = page.body;
  assert.match(html, /Prepared for Prospect Markets by Atticus/);
  assert.ok(!html.includes("—") && !html.includes("http-equiv=\"refresh\""));
  assert.match(html, /Games counted <b>1<\/b>/);
  assert.match(html, /<span class="hl">1 of them, 50%, finished at \$0<\/span>/);
  assert.match(html, /<span class="hl">1 of those losing tickets \(100%\) were ahead at some point<\/span>/);
  // the two tickets told by what their holders had: what it cost, what came back, how it ended
  assert.match(html, /someone buys 100 contracts of Washington Wizards to win at 48¢\. That is <b>\$50\.00<\/b> with the exchange fee\./);
  assert.match(html, /40 min into the game the price is 66¢\. Lock in there: <b>\$50\.00<\/b> back in cash, the whole stake, and \$21\.87 still to win\./);
  assert.match(html, /<b>Washington Wizards lost\.<\/b> Held to the end as it was: <b class="bad">\$0\.00<\/b>\. With Lock in: <b class="ok">\$50\.00<\/b>\./);
  assert.match(html, /<b>Indiana Pacers won\.<\/b> Held to the end as it was: \$80\.00\. With Lock in: \$33\.60 in cash at that moment plus \$22\.06 at the end, <b>\$55\.66<\/b>\. The lock cost \$24\.34 of the win\./);
  // with nothing asked for, the card is the ticket that lost, at its moment, and says how it ended
  assert.match(html, /<option value="past:NBA-00001-261111-M\|away" selected>/);
  assert.match(html, new RegExp(`<option value="${S + 40 * MIN}" selected>40 min into the game · 66¢</option>`));
  assert.match(html, /name="n" type="number" min="0\.01" step="0\.01" value="100"/);
  assert.match(html, /Price then <b>66¢<\/b> <small>40 min into the game · [^<]* · the exchange's book, 500 contracts at that price<\/small>/);
  const backCard = /<div class="opt"><h3>Stake back<\/h3>.*?<\/div>\n?<p>.*?<\/div>/s.exec(html)![0];
  assert.match(backCard, /<small>Cash now<\/small><b>\$50\.00<\/b>.*<small>Total if they win<\/small><b>\$71\.87<\/b>.*<small>Stake returned<\/small><b>100%<\/b>/s);
  assert.match(html, /If Washington Wizards lose: <b>\$50\.00<\/b> instead of \$0\.00\. If they win: <b>\$71\.87<\/b> instead of \$100\.00\./);
  assert.match(html, /What happened: Washington Wizards lost\. Held to the end with no lock: \$0\.00\. With this lock: <b class="ok">\$50\.00<\/b>\./);
  assert.match(html, /Held to the end with no lock <b>\$0\.00<\/b>/);
  assert.deepEqual([...html.matchAll(/<div class="opt"><h3>([^<]+)<\/h3><p class="dim">/g)].map((m) => m[1]), ["Stake back", "Half back", "Take it all"]);
  assert.match(html, /Cash figures are after the exchange's fee\./);
  // the story's own link opens the same card
  const link = /href="(\/prospect\?k=[^"]*game=past[^"]*away[^"]*)#lock"/.exec(html)![1].replace(/&amp;/g, "&");
  assert.ok(get(link)!.body.includes("<small>Total if they win</small><b>$71.87</b>"));
  // another side, another moment: the winner's ticket, what the lock cost it, and a price with too little behind it
  const home = get(`/prospect?k=${KEY}&game=${encodeURIComponent(`past:${EVENT}|home`)}&n=80`)!.body;
  assert.match(home, /Position <b>80 contracts at 40¢<\/b> <small>no price given: the last trade before the start · paid \$33\.60 with the fee<\/small>/);
  assert.match(home, /What happened: Indiana Pacers won\. Held to the end with no lock: \$80\.00\. With this lock: <b>\$55\.66<\/b>, \$24\.34 less\./);
  assert.match(home, /This position is larger than what was at that price: part of it would get less than shown\./);
  assert.ok(!html.includes("This position is larger"));
  const later = get(`/prospect?k=${KEY}&game=${encodeURIComponent(`past:${EVENT}|away`)}&at=${S + 70 * MIN}&n=100&paid=48`)!.body;
  assert.match(later, /Price then <b>70¢<\/b>/);
  assert.match(later, /<h3>Stake back<\/h3>.*?<small>Cash now<\/small><b>\$50\.00<\/b>.*?<small>Total if they win<\/small><b>\$76\.47<\/b>/s);
  // a price the stake does not come back at: where it opens, in a line
  const dear = get(`/prospect?k=${KEY}&game=${encodeURIComponent(`past:${EVENT}|away`)}&at=${S + 20 * MIN}&n=100&paid=58`)!.body;
  assert.match(dear, /Stake back is not available at this price\. On this position it opens at \d+¢\./);
  // a game that is not one of the closed ones is not read from the disk
  assert.match(get(`/prospect?k=${KEY}&game=${encodeURIComponent("past:../../etc/passwd|away")}`)!.body, /Pick a game and a side\./);
  // every link is to the page itself, its key in each, and no other page of the service is named
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length === 2 && hrefs.every((h) => h.startsWith(`/prospect?k=${KEY}&amp;game=past`)), hrefs.join(" "));
  assert.ok(!/Kalshi|Polymarket|Novig|ProphetX|\/sports|\/pairs|\/lockin|BTC|host-key|internal/i.test(html));
  // held back, on every view of the page: the order behind a lock, how it is sized, where the figures are read from
  for (const view of [html, home, later, dear]) {
    const held = /\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b|another exchange|other exchange|live_back|pre_wide|being recorded|once a minute|40%|80%/i.exec(view);
    assert.equal(held, null, held ? `the reader's page says "${held[0]}"` : "");
  }
  // the reader is named, never called by its licence or addressed as a category
  for (const view of [html, home, later, dear]) assert.equal(/\bbroker|\byou\b|\byour\b|commission/i.exec(view.replace(/<script>[\s\S]*?<\/script>/g, "").replace(/id="[cr]-commission[^"]*"/g, "")), null);
  assert.equal((html.match(/<aside class="why"><b>For Prospect<\/b>/g) ?? []).length, 6);
  assert.match(html, /<h2><span class="n">5<\/span>What comes after the button<\/h2>/);
  assert.match(html, /<h2><span class="n">6<\/span>What it adds for Prospect<\/h2>/);
  assert.match(html, /Share of the exchange's retail tickets that are Prospect's, %/);
  assert.match(html, /Prospect stays what it is: the platform the customer trades on\. Nobody in this picture is the house: not Prospect, not Atticus\./);
  assert.match(html, /<title>Lock in on Crypto\.com's exchange · Prospect Markets<\/title>/);

  // the internal pages carry all of it, under their own key
  const full = get(`/lockin?k=${INTERNAL}`)!;
  assert.equal(full.status, 200);
  assert.match(full.body, /<h1>Lock in, replayed on real trades<\/h1>/);
  assert.match(full.body, /sells just enough to return the stake/);
  assert.ok(full.body.includes(`<a href="/lockin/lock?k=${INTERNAL}">Lock in now</a>`) && !/\/sports|\/prospect|host-key/.test(full.body) && !full.body.includes(KEY));
  assert.equal(get(`/lockin/lock?k=${INTERNAL}`)!.status, 200);
  assert.equal(JSON.parse(get(`/lockin/api?k=${INTERNAL}`)!.body).report.all.games, 1);
  assert.equal(get(`/lockin/more?k=${INTERNAL}`)!.status, 404);

  // the calculator: the table as rendered is brokerRows at the defaults, and the script's sum is brokerRows at any other
  const report = sumReplays([replayGame(parseCapsule(GAME_LINES)!, FEE)]);
  const base = JSON.parse(/data-base="([^"]+)"/.exec(html)![1].replace(/&quot;/g, '"')) as Record<string, BrokerBase>;
  assert.deepEqual(base.stake_back, brokerBase(lockTallyOf(report.all, "live_back80", "all", "small")));
  assert.deepEqual(base.stake_back, { orders: 2, contracts: 136, fees: 3, saved: 1, returned: 50 });
  assert.deepEqual(Object.keys(base), BROKER_OPTIONS.map((o) => o.key));
  assert.deepEqual([...html.matchAll(/<option value="([a-z_]+)">/g)].map((m) => m[1]), Object.keys(base));
  assert.equal(openTallyOf(report.all, "all", "small").n, 2);
  const big: BrokerBase = { orders: 13_789, contracts: 580_000, fees: 11_600, saved: 3141, returned: 81_970 };
  assert.deepEqual(brokerRows(big, 10, 100, 0), { orders: 1379, contracts: 58_000, fees: 1160, saved: 314, returned: 8197, commission: 0 });
  assert.deepEqual(brokerRows(big, 25, 40, 1.5), { orders: 1379, contracts: 58_000, fees: 1160, saved: 314, returned: 8197, commission: 870 });
  const cell = (id: string) => new RegExp(`id="r-${id}">([^<]*)<`).exec(html)![1];
  const first = brokerRows(base.stake_back, BROKER_DEFAULTS.adoption, BROKER_DEFAULTS.share, BROKER_DEFAULTS.commission);
  assert.deepEqual([cell("orders"), cell("contracts"), cell("fees"), cell("commission"), cell("saved"), cell("returned")], [String(first.orders), String(first.contracts), `$${first.fees}`, "$0", String(first.saved), `$${first.returned}`]);
  // the mean per game is divided before it is rounded, as the script does it: 25 orders at 10 in 100 over 6 games is 2.5 / 6, which is 0; rounding the total to 3 first would say 1
  assert.equal(brokerRows(big, 10, 100, 0, 31).orders, 44);
  assert.deepEqual(brokerRows({ ...big, orders: 25, contracts: 250 }, 10, 100, 2, 6), { orders: 0, contracts: 4, fees: 193, saved: 52, returned: 1366, commission: 0 });
  assert.equal(brokerRows({ ...big, contracts: 250 }, 100, 100, 2, 6).commission, 1);

  // no id is on two elements, on any view of the page or of the internal ones: a script asking for
  // an id gets the first element that has it, so a box and a cell sharing one leaves the cell stuck
  for (const path of ["/lockin", "/lockin/lock", "/lockin/brief"]) assert.equal(get(`${path}?k=${INTERNAL}`)!.status, 200, path);
  for (const [name, view] of Object.entries({ html, home, later, dear, lockin: get(`/lockin?k=${INTERNAL}`)!.body, lock: get(`/lockin/lock?k=${INTERNAL}`)!.body, brief: get(`/lockin/brief?k=${INTERNAL}`)!.body })) {
    const ids = pageDom(view);
    assert.deepEqual(ids.duplicates(), [], `${name}: an id on two elements`);
    if (["html", "home", "later", "dear"].includes(name)) assert.ok(ids.ids().includes("c-commission") && ids.ids().includes("r-commission"), `${name}: the box and the cell are both there`);
  }

  // the script, run against the page's own elements as a browser finds them: the guide steps through the stops, and the sum follows the boxes
  const dom = pageDom(html);
  const byId = (id: string) => dom.only(id);
  const stops = dom.withAttribute("data-stop");
  assert.equal(stops.length, 7);
  assert.equal((html.match(/<section data-stop/g) ?? []).length, 7);
  assert.equal((html.match(/<aside class="why">/g) ?? []).length, 7);
  // the boxes are boxes and the cells are cells
  assert.deepEqual(["c-option", "c-adoption", "c-share", "c-commission"].map((id) => byId(id).tag), ["select", "input", "input", "input"]);
  assert.deepEqual([byId("c-option").value, byId("c-adoption").value, byId("c-share").value, byId("c-commission").value], ["stake_back", String(BROKER_DEFAULTS.adoption), String(BROKER_DEFAULTS.share), String(BROKER_DEFAULTS.commission)]);
  const CELLS = ["orders", "contracts", "fees", "commission", "saved", "returned"] as const;
  for (const k of CELLS) assert.deepEqual([byId(`r-${k}`).tag, byId(`r-${k}-g`).tag], ["b", "td"]);
  byId("calc").setAttribute("data-base", JSON.stringify({ stake_back: big, half_back: { ...big, contracts: 290_000 }, before_start: { ...big, orders: 100 } }));
  byId("calc").setAttribute("data-games", "31");
  const keys: Array<(e: { key: string; target: { tagName: string }; preventDefault(): void }) => void> = [];
  const body = dom.body;
  vm.runInNewContext(GUIDE_SCRIPT, { document: { body, querySelectorAll: () => stops, getElementById: dom.getElementById, addEventListener: (_: string, fn: (typeof keys)[number]) => keys.push(fn) }, JSON, Number, Math, isFinite });
  for (const id of ["g-start", "g-prev", "g-next", "g-close", "g-all", "lock-game", "calc"]) byId(id);
  const on = () => stops.map((s) => (s.classList.has("on") ? 1 : 0)).join("");
  assert.equal(on(), "0000000");
  byId("g-start").onclick!();
  assert.deepEqual([on(), byId("g-count").textContent, body.classList.has("guiding"), stops[0].scrolled], ["1000000", "1 of 7", true, 1]);
  byId("g-next").onclick!();
  byId("g-next").onclick!();
  assert.deepEqual([on(), byId("g-count").textContent], ["0010000", "3 of 7"]);
  const press = (key: string, tagName = "BODY") => keys[0]({ key, target: { tagName }, preventDefault() {} });
  press("ArrowLeft");
  assert.equal(on(), "0100000");
  // typing in a box does not move the guide
  press("ArrowRight", "INPUT");
  assert.equal(on(), "0100000");
  for (let i = 0; i < 9; i += 1) press("ArrowRight");
  assert.deepEqual([on(), byId("g-count").textContent], ["0000001", "7 of 7"]);
  press("Escape");
  assert.deepEqual([on(), body.classList.has("guiding")], ["0000000", false]);
  byId("g-all").onclick!.call(byId("g-all"));
  assert.deepEqual([body.classList.has("notes"), byId("g-all").textContent], [true, "Hide the notes"]);

  // the calculator: every cell, total and per game, after each box is changed in turn
  const usd = (v: number) => `$${v.toLocaleString("en-US")}`;
  const shown = (suffix: "" | "-g") => CELLS.map((k) => byId(`r-${k}${suffix}`).textContent);
  const words = (r: ReturnType<typeof brokerRows>) => [r.orders.toLocaleString("en-US"), r.contracts.toLocaleString("en-US"), usd(r.fees), usd(r.commission), r.saved.toLocaleString("en-US"), usd(r.returned)];
  const bases: Record<string, BrokerBase> = { stake_back: big, half_back: { ...big, contracts: 290_000 }, before_start: { ...big, orders: 100 } };
  const boxes = { option: "stake_back", adoption: 10, share: 100, commission: 0 };
  const check = (why: string) => {
    assert.deepEqual(shown(""), words(brokerRows(bases[boxes.option], boxes.adoption, boxes.share, boxes.commission)), `${why}: totals`);
    assert.deepEqual(shown("-g"), words(brokerRows(bases[boxes.option], boxes.adoption, boxes.share, boxes.commission, 31)), `${why}: per game`);
  };
  // what the founder typed on the live page: 80 in 100, a 20% share, 3.9 cents a contract
  dom.type("c-adoption", String((boxes.adoption = 80)));
  check("80 in 100 lock");
  dom.type("c-share", String((boxes.share = 20)));
  check("a 20% share");
  dom.type("c-commission", String((boxes.commission = 3.9)));
  check("3.9 cents a contract");
  assert.deepEqual([byId("r-commission").textContent, byId("r-commission-g").textContent], ["$3,619", "$117"]);
  // the box keeps what was typed: the script does not write into it
  assert.deepEqual([byId("c-commission").value, byId("c-commission").textContent], ["3.9", ""]);
  dom.type("c-option", (boxes.option = "half_back"));
  check("another lock");
  assert.equal(byId("r-commission").textContent, "$1,810");
  dom.type("c-option", (boxes.option = "before_start"));
  check("the third lock");
  assert.equal(byId("r-orders").textContent, "16");
  dom.type("c-commission", String((boxes.commission = 0)));
  check("back to nothing earned");
  assert.equal(byId("r-commission").textContent, "$0");
  // an empty box counts as 0 and a figure past the box's range as its end
  dom.type("c-adoption", "");
  assert.deepEqual(shown(""), ["0", "0", "$0", "$0", "0", "$0"]);
  dom.type("c-adoption", "250");
  boxes.adoption = 100;
  check("more than 100 in 100");

  // picking another game clears the moment and the price, which belong to the game before
  const game = byId("lock-game");
  game.onchange!.call(game);
  assert.deepEqual([game.form.at.value, game.form.paid.value, game.form.submitted], ["", "", 1]);
  collector.stop();
});
