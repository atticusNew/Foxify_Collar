/**
 * THE PRIVATE TEST VERSION (src/eventCollar/lab): the paper account, its fills and its rules,
 * on a venue this test controls. Every expected figure below is worked out here by plain
 * arithmetic from the book given, not by the functions under test.
 *
 * Units, as in sportsVenues/lockMath.ts: a quantity is hundredths of a contract, a price is
 * hundredths of a cent, money is micro-dollars. Kalshi's fee on an order is
 * 0.07 x contracts x price x (1 - price), up to $0.000001, and the balance moves by whole
 * $0.0001 steps, rounded against the member.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { GAP_LATE_TURNS, Lab, atRisk, effectivePaid, labConfigFromEnv, lockOptions, type LabConfig, type LabState, type LabTrouble } from "../src/eventCollar/lab/lab";
import { buyForBudget, fewestToReturn, orderFee, parseBook, settleOrder, walkAsks, walkBids, type Book, type Level } from "../src/eventCollar/lab/labBook";
import { HOLD_OFF_FIRST_MS, HOLD_OFF_MAX_MS, CONTRACT_NAME, KalshiLabVenue, gamesOf, parseLabMarket, startOfMilestones, thetaOfSeries, type LabGame, type LabMarket, type LabVenue, type TooMany } from "../src/eventCollar/lab/labKalshi";
import { handleLab, isLabPath } from "../src/eventCollar/lab/labRoutes";
import { renderLabHtml } from "../src/eventCollar/lab/labHtml";

const THETA = 0.07;
const EVENT = "KXNBAGAME-26NOV23PORPHI";
const PHI = `${EVENT}-PHI`;
const POR = `${EVENT}-POR`;
const T0 = Date.parse("2026-11-24T01:00:00Z");
const START = Date.parse("2026-11-24T00:00:00Z");

/** deep: a level nobody runs out of */
const DEEP = 10_000_000;
const lv = (cents: number, contracts = DEEP / 100): Level => ({ price: Math.round(cents * 100), qty: Math.round(contracts * 100) });

// ---------------------------------------------------------------------------
// the book arithmetic
// ---------------------------------------------------------------------------

test("lab book: Kalshi's two lists of buyers become one book, best first, sizes trusted down", () => {
  const b = parseBook({ orderbook_fp: { yes_dollars: [["0.4900", "10.00"], ["0.5100", "2774.739"], ["0.5000", "5"]], no_dollars: [["0.4600", "7"], ["0.4800", "3.5"], ["bad", "1"], ["0.4700", "0"]] } }, 7);
  assert.deepEqual(b.bids, [{ price: 5100, qty: 277_473 }, { price: 5000, qty: 500 }, { price: 4900, qty: 1000 }]);
  // a buyer of No at 48 cents is an offer of Yes at 52
  assert.deepEqual(b.asks, [{ price: 5200, qty: 350 }, { price: 5400, qty: 700 }]);
  assert.equal(b.t, 7);
  for (const junk of [null, undefined, {}, { orderbook_fp: null }, { orderbook_fp: { yes_dollars: "x" } }, "text", 4]) assert.deepEqual(parseBook(junk, 1), { t: 1, bids: [], asks: [] });
});

test("lab book: an order walks the levels in order and stops at its price", () => {
  const bids = [lv(51, 10), lv(50, 5), lv(48, 100)];
  assert.deepEqual(walkBids(bids, 1200, 4900), { qty: 1200, gross: 1000 * 5100 + 200 * 5000, levels: [{ price: 5100, qty: 1000 }, { price: 5000, qty: 200 }], worst: 5000 });
  // 20 wanted, 15 there at 49 cents or better
  assert.equal(walkBids(bids, 2000, 4900).qty, 1500);
  assert.equal(walkBids(bids, 2000, 5200).qty, 0);
  const asks = [lv(52, 1), lv(53, 1), lv(60, 50)];
  assert.deepEqual(walkAsks(asks, 500, 5400).levels, [{ price: 5200, qty: 100 }, { price: 5300, qty: 100 }]);
});

test("lab book: the fee and the balance move as Kalshi rounds them", () => {
  // 93.02 contracts at 52 cents: 0.07 x 93.02 x 0.52 x 0.48 = 1.62524544 -> $1.625246
  const w = walkAsks([lv(52)], 9302, 5200);
  assert.equal(w.gross, 48_370_400);
  assert.equal(orderFee(THETA, w.levels), 1_625_246);
  // 48.3704 + 1.625246 = 49.995646, and the balance gives up whole $0.0001 steps: $49.9957
  assert.deepEqual(settleOrder(w, "buy", THETA), { change: -49_995_700, fee: 1_625_300 });
  // the same contracts locked at 51 cents: 47.4402 - 0.07 x 93.02 x 0.51 x 0.49 (1.62720...) = 45.812996... -> $45.8129
  const s = walkBids([lv(51)], 9302, 5100);
  const fee = Math.ceil(0.07 * 93.02 * 0.51 * 0.49 * 1e6 - 1e-6);
  assert.equal(orderFee(THETA, s.levels), fee);
  assert.deepEqual(settleOrder(s, "sell", THETA), { change: Math.floor((47_440_200 - fee) / 100) * 100, fee: 47_440_200 - Math.floor((47_440_200 - fee) / 100) * 100 });
  // an account held through a broker moves by whole cents
  assert.equal(settleOrder(s, "sell", THETA, 10_000).change, 45_810_000);
  // one fee for the whole order, not one rounding a level
  const two = [{ price: 5100, qty: 1 }, { price: 5000, qty: 1 }];
  assert.equal(orderFee(THETA, two), Math.ceil(0.07 * (0.01 * 0.51 * 0.49 + 0.01 * 0.5 * 0.5) * 1e6));
  assert.equal(orderFee(0, two), 0);
});

test("lab book: money buys the most contracts it can, and no more", () => {
  const w = buyForBudget([lv(52)], 50_000_000, 5400, THETA);
  assert.equal(w.qty, 9302);
  assert.ok(-settleOrder(w, "buy", THETA).change <= 50_000_000);
  assert.ok(-settleOrder(walkAsks([lv(52)], 9303, 5400), "buy", THETA).change > 50_000_000, "one more hundredth costs more than the money given");
  // a thin best offer: the rest is taken from the next, up to the price allowed
  const thin = buyForBudget([lv(52, 10), lv(53, 10), lv(58, 1000)], 50_000_000, 5400, THETA);
  assert.deepEqual(thin.levels, [{ price: 5200, qty: 1000 }, { price: 5300, qty: 1000 }]);
  assert.equal(buyForBudget([lv(52)], 5_000, 5400, THETA).qty, 0, "half a cent buys nothing");
  assert.equal(buyForBudget([], 50_000_000, 5400, THETA).qty, 0);
});

test("lab book: the fewest contracts that return an amount, or null when the book does not", () => {
  // at 70 cents: 72.97 leave 51.0790 - 1.072659 = 50.006341 -> $50.0063; 72.96 leave $49.9994
  const w = fewestToReturn([lv(70)], 50_000_000, 6800, 9302, THETA);
  assert.equal(w?.qty, 7297);
  assert.equal(settleOrder(w!, "sell", THETA).change, 50_006_300);
  assert.equal(settleOrder(walkBids([lv(70)], 7296, 6800), "sell", THETA).change, 49_999_400);
  assert.equal(fewestToReturn([lv(70)], 50_000_000, 6800, 7296, THETA), null, "not within the share allowed");
  assert.equal(fewestToReturn([lv(70, 10), lv(60)], 50_000_000, 6800, 9302, THETA), null, "the buyers at the price are too few");
  assert.equal(fewestToReturn([], 1, 500, 100, THETA), null);
});

// ---------------------------------------------------------------------------
// Kalshi's answers
// ---------------------------------------------------------------------------

const market = (ticker: string, team: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  ticker,
  event_ticker: ticker.slice(0, ticker.lastIndexOf("-")),
  yes_sub_title: team,
  status: "active",
  result: "",
  yes_bid_dollars: "0.5100",
  yes_ask_dollars: "0.5200",
  occurrence_datetime: "2026-11-24T03:00:00Z",
  ...more,
});

test("lab venue: a market, a game, a start and a fee are read from Kalshi's answers", () => {
  assert.ok(CONTRACT_NAME.test(PHI));
  for (const bad of ["KXBTCD-26NOV23-T100", "../etc/passwd", "KXNBAGAME-x-PHI", "", `${PHI}?a=1`]) assert.equal(CONTRACT_NAME.test(bad), false, bad);
  const m = parseLabMarket(market(PHI, "Philadelphia"));
  assert.deepEqual(m, { contract: PHI, event: EVENT, team: "Philadelphia", status: "active", settle: null, bid: 5100, ask: 5200, aboutMs: Date.parse("2026-11-24T03:00:00Z") });
  assert.equal(parseLabMarket(market(PHI, "Philadelphia", { status: "finalized", result: "yes", settlement_value_dollars: "1.0000" }))?.settle, 10_000);
  assert.equal(parseLabMarket(market(PHI, "Philadelphia", { status: "finalized", result: "no", settlement_value_dollars: "0.0000" }))?.settle, 0);
  assert.equal(parseLabMarket(market(PHI, "Philadelphia", { status: "finalized", result: "no" }))?.settle, 0);
  assert.equal(parseLabMarket(market(PHI, "Philadelphia", { status: "finalized", result: "scalar", settlement_value_dollars: "0.5000" }))?.settle, 5_000, "a game that ended level");
  assert.equal(parseLabMarket(market(PHI, "Philadelphia", { settlement_value_dollars: "0.0000" }))?.settle, null, "no result: not settled, whatever the value field says");
  assert.equal(parseLabMarket({ ticker: "KXSOLD-26NOV23-T1", event_ticker: "KXSOLD-26NOV23" }), null, "a series that is not listed");
  assert.equal(parseLabMarket(null), null);

  const starts = (e: string) => (e === EVENT ? { startMs: START, title: "POR Trail Blazers at PHI 76ers" } : null);
  const games = gamesOf([market(PHI, "Philadelphia"), market(POR, "Portland", { yes_bid_dollars: "0.4800", yes_ask_dollars: "0.4900" }), market("KXNBAGAME-26NOV23AAABBB-AAA", "Alone")], starts);
  assert.equal(games.length, 1, "an event with one market is not a game");
  assert.deepEqual(games[0], { event: EVENT, series: "KXNBAGAME", league: "NBA", label: "POR Trail Blazers at PHI 76ers", startMs: START, aboutMs: Date.parse("2026-11-24T03:00:00Z"), sides: [{ contract: PHI, team: "Philadelphia", bid: 5100, ask: 5200 }, { contract: POR, team: "Portland", bid: 4800, ask: 4900 }] });
  assert.equal(gamesOf([market(PHI, "Philadelphia"), market(POR, "Portland")], () => null)[0].startMs, null, "the market's own time is never given as the start");

  const ms = { milestones: [{ type: "one_off_milestone", start_date: "2026-11-23T00:00:00Z", related_event_tickers: [EVENT] }, { type: "basketball_game", start_date: "2026-11-24T00:00:00Z", title: "POR Trail Blazers at PHI 76ers", related_event_tickers: [EVENT] }] };
  assert.deepEqual(startOfMilestones(ms, EVENT), { startMs: START, title: "POR Trail Blazers at PHI 76ers" });
  assert.equal(startOfMilestones(ms, "KXNBAGAME-OTHER"), null);
  assert.equal(startOfMilestones({}, EVENT), null);
  // Kalshi does not name a game one way. An NHL game is a hockey_match, as it was read on 29 November 2026: taking only "..._game" left every NHL game without a start
  const NHL = "KXNHLGAME-26NOV29MINCHI";
  const hockey = { milestones: [{ category: "Sports", type: "hockey_match", start_date: "2026-11-29T19:00:00Z", title: "Minnesota at Chicago", primary_event_tickers: [NHL, "KXNHLSPREAD-26NOV29MINCHI"], related_event_tickers: [NHL, "KXNHLSPREAD-26NOV29MINCHI"] }] };
  assert.deepEqual(startOfMilestones(hockey, NHL), { startMs: Date.parse("2026-11-29T19:00:00Z"), title: "Minnesota at Chicago" });
  const kind = (type: string) => startOfMilestones({ milestones: [{ type, start_date: "2026-11-29T19:00:00Z", title: "A at B", related_event_tickers: [NHL] }] }, NHL) !== null;
  for (const game of ["basketball_game", "football_game", "baseball_game", "hockey_match", "hockey_tournament", "soccer_tournament_multi_leg", "esports_match"]) assert.equal(kind(game), true, game);
  for (const other of ["one_off_milestone", "company_report", "political_race", "fomc_meeting", ""]) assert.equal(kind(other), false, other);

  assert.equal(thetaOfSeries({ series: { fee_type: "quadratic_with_maker_fees", fee_multiplier: 1 } }), 0.07);
  assert.equal(thetaOfSeries({ series: { fee_type: "quadratic", fee_multiplier: 0.5 } }), 0.035);
  assert.equal(thetaOfSeries({ series: { fee_type: "flat", fee_multiplier: 1 } }), null);
  assert.equal(thetaOfSeries({}), null);
});

test("lab venue: every read is a GET of public market data, and a failed read is counted, not thrown past the caller", async () => {
  const asked: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  let fail = false;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string> });
    if (fail) throw new Error("no route");
    const u = new URL(String(url));
    const body = u.pathname.endsWith("/markets/orderbooks")
      ? { orderbooks: u.searchParams.getAll("tickers").map((ticker) => ({ ticker, orderbook_fp: { yes_dollars: [["0.5100", "10"]], no_dollars: [["0.4800", "10"]] } })) }
      : u.pathname.endsWith("/orderbook")
        ? { orderbook_fp: { yes_dollars: [["0.5000", "4"]], no_dollars: [] } }
        : u.pathname.endsWith("/milestones")
          ? { milestones: [{ type: "basketball_game", start_date: "2026-11-24T00:00:00Z", title: "POR at PHI", related_event_tickers: [EVENT] }] }
          : u.pathname.includes("/series/")
            ? { series: { fee_type: "quadratic_with_maker_fees", fee_multiplier: 1 } }
            : { markets: [market(PHI, "Philadelphia"), market(POR, "Portland")] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const v = new KalshiLabVenue({ fetchImpl, base: "https://kalshi.test/trade-api/v2", now: () => T0 });

  const books = await v.books([PHI, POR, PHI, "not a contract"]);
  assert.deepEqual([...books.keys()], [PHI, POR]);
  assert.equal(asked[0].url, `https://kalshi.test/trade-api/v2/markets/orderbooks?tickers=${PHI}&tickers=${POR}`, "one call, each contract named once");
  assert.deepEqual((await v.book(PHI))?.bids, [{ price: 5000, qty: 400 }]);
  assert.equal(await v.book("../../portfolio/orders"), null, "a name that is not a game's contract is never sent");
  const games = await v.games(["KXNBAGAME", "portfolio/orders"]);
  assert.equal(games.length, 1);
  assert.equal(games[0].startMs, START, "the start is read from the schedule");
  assert.equal(await v.theta("KXNBAGAME"), 0.07);
  assert.equal((await v.markets([PHI])).get(PHI)?.status, "active");

  assert.ok(asked.length >= 6);
  for (const a of asked) {
    assert.equal(a.method, "GET", a.url);
    assert.ok(a.url.startsWith("https://kalshi.test/trade-api/v2/"), a.url);
    assert.ok(!/portfolio|orders\b(?!$)|\/orders/.test(new URL(a.url).pathname.replace("/orderbooks", "").replace("/orderbook", "")), a.url);
    assert.deepEqual(Object.keys(a.headers).map((h) => h.toLowerCase()).sort(), ["accept", "user-agent"], "no key and no signature is sent");
  }

  fail = true;
  assert.equal(await v.book(PHI), null);
  await assert.rejects(v.books([PHI]));
  assert.equal(await v.theta("KXNHLGAME"), 0.07, "the standard fee when the series does not answer");
  const h = v.health() as { failed: number; fees: Record<string, unknown>; lastError: string };
  assert.ok(h.failed >= 3);
  assert.match(String(h.fees.KXNHLGAME), /standard fee/);
  assert.equal(h.fees.KXNBAGAME, 0.07);
  assert.match(h.lastError, /no route/);
});

test("lab venue: when Kalshi says too many, nothing more is asked for a while", async () => {
  let now = T0;
  let status = 429;
  let retryAfter: string | null = null;
  const asked: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    asked.push(String(url));
    if (status !== 200) return new Response("{}", { status, headers: retryAfter ? { "retry-after": retryAfter } : {} });
    return new Response(JSON.stringify({ orderbooks: [] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const v = new KalshiLabVenue({ fetchImpl, base: "https://kalshi.test/trade-api/v2", now: () => now });

  await assert.rejects(v.books([PHI]), /HTTP 429/);
  assert.equal(asked.length, 1);
  // 5 seconds: the loop's next turns are not sent
  now += 3000;
  await assert.rejects(v.books([PHI]), /not asked: Kalshi said too many requests, holding off 2s more/);
  assert.equal(await v.book(PHI), null);
  assert.equal(asked.length, 1, "nothing was sent");
  // still too many after the 5 seconds: 10 seconds this time, then 20, never more than a minute
  now += 2000;
  await assert.rejects(v.books([PHI]), /HTTP 429/);
  assert.equal(asked.length, 2);
  now += 9000;
  await assert.rejects(v.books([PHI]), /holding off 1s more/);
  assert.equal(asked.length, 2);
  for (let i = 0; i < 6; i += 1) {
    now += HOLD_OFF_MAX_MS;
    await assert.rejects(v.books([PHI]), /HTTP 429/);
  }
  now += HOLD_OFF_MAX_MS - 1;
  await assert.rejects(v.books([PHI]), /holding off 1s more/);
  // the time Kalshi names is the one kept
  now += 1;
  retryAfter = "7";
  await assert.rejects(v.books([PHI]), /HTTP 429/);
  now += 6999;
  await assert.rejects(v.books([PHI]), /not asked/);
  now += 1;
  // an answer ends it, and the next 429 starts from 5 seconds again
  status = 200;
  retryAfter = null;
  await v.books([PHI]);
  status = 429;
  await assert.rejects(v.books([PHI]), /HTTP 429/);
  now += HOLD_OFF_FIRST_MS - 1;
  await assert.rejects(v.books([PHI]), /not asked/);
  const h = v.health() as { tooManyAnswers: number; readsNotAsked: number; holdingOffUntil: string };
  assert.equal(h.tooManyAnswers, 10);
  assert.equal(h.readsNotAsked, 6);
  assert.equal(h.holdingOffUntil, new Date(now + 1).toISOString());
  // each one is kept with its time, the read it answered and how long nothing was asked after it
  const said = v.tooMany(0);
  assert.deepEqual(said.map((s) => s.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(said.map((s) => s.holdMs), [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000, 7_000, 5_000], "5 seconds doubling to a minute, the 7 seconds Kalshi named, and 5 again after an answer");
  assert.deepEqual(said.map((s) => s.named), [false, false, false, false, false, false, false, false, true, false]);
  assert.deepEqual([said[0].t, said[0].read, said[9].t], [T0, "/markets/orderbooks", now - (HOLD_OFF_FIRST_MS - 1)], "the address without what was asked of it");
  assert.deepEqual(v.tooMany(9).map((s) => s.n), [10], "an account asks for the ones after the last it wrote down");
  assert.deepEqual(v.tooMany(10), []);
  assert.equal((v.health() as { readsRefused: number }).readsRefused, 10, "one read refused each time");
  // another error than "too many" holds nothing off
  now += 1;
  status = 500;
  await assert.rejects(v.books([PHI]), /HTTP 500/);
  await assert.rejects(v.books([PHI]), /HTTP 500/);
});

// ---------------------------------------------------------------------------
// the account, on a venue the test controls
// ---------------------------------------------------------------------------

class FakeVenue implements LabVenue {
  readonly name = "Kalshi";
  now = T0;
  startMs: number | null = START;
  /** what the loop's one call for every book answers */
  seen = new Map<string, Omit<Book, "t">>();
  /** what a second read of one book answers; the loop's book when not set */
  fresh = new Map<string, Omit<Book, "t"> | null>();
  results = new Map<string, number>();
  theta0 = THETA;
  down = false;
  /** what a read says when the venue is down */
  downWhy = "down";
  /** the times it has said "too many requests" */
  said: TooMany[] = [];
  calls = { books: 0, book: 0, markets: 0, games: 0 };

  set(contract: string, bids: Level[], asks: Level[] = []): void {
    this.seen.set(contract, { bids, asks });
    this.fresh.delete(contract);
  }
  async games(): Promise<LabGame[]> {
    this.calls.games += 1;
    if (this.down) throw new Error("down");
    return [{ event: EVENT, series: "KXNBAGAME", league: "NBA", label: "POR Trail Blazers at PHI 76ers", startMs: this.startMs, aboutMs: START + 3 * 3_600_000, sides: [{ contract: PHI, team: "Philadelphia", bid: 5100, ask: 5200 }, { contract: POR, team: "Portland", bid: 4800, ask: 4900 }] }];
  }
  async crypto(): Promise<LabGame[]> {
    return [];
  }
  async start(): Promise<{ startMs: number; title: string } | null> {
    return this.startMs === null ? null : { startMs: this.startMs, title: "POR Trail Blazers at PHI 76ers" };
  }
  async books(contracts: readonly string[]): Promise<Map<string, Book>> {
    this.calls.books += 1;
    if (this.down) throw new Error(this.downWhy);
    const out = new Map<string, Book>();
    for (const c of contracts) {
      const b = this.seen.get(c);
      if (b) out.set(c, { t: this.now, ...b });
    }
    return out;
  }
  tooMany(after: number): TooMany[] {
    return this.said.filter((s) => s.n > after);
  }
  async book(contract: string): Promise<Book | null> {
    this.calls.book += 1;
    if (this.down) return null;
    const b = this.fresh.has(contract) ? this.fresh.get(contract) : this.seen.get(contract);
    return b ? { t: this.now, ...b } : null;
  }
  async markets(contracts: readonly string[]): Promise<Map<string, LabMarket>> {
    this.calls.markets += 1;
    if (this.down) throw new Error("down");
    return new Map(contracts.map((c) => [c, { contract: c, event: EVENT, team: c.endsWith("PHI") ? "Philadelphia" : "Portland", status: this.results.has(c) ? "finalized" : "active", settle: this.results.get(c) ?? null }]));
  }
  async theta(): Promise<number> {
    return this.theta0;
  }
  health(): Record<string, unknown> {
    return { venue: this.name };
  }
}

function setUp(over: Partial<LabConfig> = {}): { lab: Lab; venue: FakeVenue; cfg: LabConfig; state: () => LabState; log: () => Array<Record<string, unknown>> } {
  const dir = mkdtempSync(join(tmpdir(), "event-lab-"));
  const cfg = { ...labConfigFromEnv({}, dir), ...over };
  const venue = new FakeVenue();
  venue.set(PHI, [lv(51)], [lv(52)]);
  venue.set(POR, [lv(48)], [lv(49)]);
  const lab = new Lab(cfg, { venue, now: () => venue.now });
  const state = (): LabState => JSON.parse(readFileSync(join(cfg.dir, "state.json"), "utf8")) as LabState;
  const log = (): Array<Record<string, unknown>> =>
    readdirSync(cfg.dir)
      .filter((n) => n.startsWith("log-"))
      .sort()
      .flatMap((n) => readFileSync(join(cfg.dir, n), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>));
  return { lab, venue, cfg, state, log };
}

type View = { account: { balanceCents: number; paused: boolean }; tickets: Array<Record<string, any>>; fills: Array<Record<string, any>>; summary: Record<string, number> };
const view = (lab: Lab): View => lab.view() as unknown as View;

async function buy50(lab: Lab, contract = PHI): Promise<Record<string, any>> {
  const q = await lab.quoteBuy({ contract, dollars: 50 });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const b = await lab.buy({ contract, dollars: 50, expect: (q.body.quote as { expect: number }).expect });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  return b.body.ticket as Record<string, any>;
}

test("lab settings: the switch, the caps and the folder", () => {
  const d = labConfigFromEnv({}, "/var/data/lab");
  assert.deepEqual({ on: d.on, dir: d.dir, startCash: d.startCash, maxStake: d.maxStake, maxOpen: d.maxOpen, everyMs: d.everyMs, series: d.series }, { on: true, dir: "/var/data/lab", startCash: 1_000_000_000, maxStake: 500_000_000, maxOpen: 20, everyMs: 3000, series: ["KXNFLGAME", "KXNBAGAME", "KXNHLGAME", "KXMLBGAME"] });
  for (const off of ["off", "0", "false", "no", " OFF "]) assert.equal(labConfigFromEnv({ EVENT_X_LAB: off }, "/x").on, false, off);
  for (const on of ["", "1", "on", "true"]) assert.equal(labConfigFromEnv({ EVENT_X_LAB: on }, "/x").on, true, on);
  const set = labConfigFromEnv({ EVENT_X_LAB_DIR: "/data/elsewhere", EVENT_X_LAB_CASH: "250", EVENT_X_LAB_MAX_STAKE: "25", EVENT_X_LAB_MAX_OPEN: "999", EVENT_X_LAB_EVERY_SEC: "0.1", EVENT_X_LAB_SERIES: "kxnbagame, portfolio/orders ,KXNCAAFGAME,KXNBAGAME" }, "/x");
  assert.deepEqual({ dir: set.dir, startCash: set.startCash, maxStake: set.maxStake, maxOpen: set.maxOpen, everyMs: set.everyMs, series: set.series }, { dir: "/data/elsewhere", startCash: 250_000_000, maxStake: 25_000_000, maxOpen: 50, everyMs: 1000, series: ["KXNBAGAME", "KXNCAAFGAME"] });
  assert.equal(labConfigFromEnv({ EVENT_X_LAB_CASH: "lots" }, "/x").startCash, 1_000_000_000, "a value that does not read is the default");
});

test("lab: nothing is read from the venue and nothing is written until something is asked for", async () => {
  const { lab, venue, cfg } = setUp();
  assert.deepEqual(readdirSync(cfg.dir), []);
  await lab.pass();
  await lab.pass();
  assert.deepEqual(venue.calls, { books: 0, book: 0, markets: 0, games: 0 }, "no ticket open: no read");
  assert.deepEqual(readdirSync(cfg.dir), [], "and no file");
});

test("lab: a ticket is bought from the offers as they stand, for the money given or less", async () => {
  const { lab, venue, state, log } = setUp();
  const q = await lab.quoteBuy({ contract: PHI, dollars: 50 });
  assert.deepEqual(q.body.quote, { team: "Philadelphia", game: "POR Trail Blazers at PHI 76ers", winWords: "if Philadelphia win", contracts: 93.02, expect: 9302, avgPriceCents: 52, costCents: 5000, feeCents: 162.53, paysCents: 9302, askCents: 52, readAt: new Date(T0).toISOString() });
  assert.equal(view(lab).tickets.length, 0, "a quote changes nothing");

  const tk = await buy50(lab);
  assert.deepEqual(
    { id: tk.id, team: tk.team, contracts: tk.contracts, priceCents: tk.priceCents, costCents: tk.costCents, atRiskCents: tk.atRiskCents, ifWinCents: tk.ifWinCents, inPlay: tk.inPlay, startsAt: tk.startsAt, state: tk.state },
    { id: "T1", team: "Philadelphia", contracts: 93.02, priceCents: 52, costCents: 5000, atRiskCents: 5000, ifWinCents: 9302, inPlay: true, startsAt: new Date(START).toISOString(), state: "open" },
  );
  const s = state();
  assert.equal(s.cash, 1_000_000_000 - 49_995_700);
  assert.equal(s.tickets[0].cost, 49_995_700);
  assert.deepEqual(s.fills.map((f) => [f.kind, f.qty, f.price, f.fee, f.cash]), [["buy", 9302, 5200, 1_625_300, -49_995_700]]);
  assert.equal(view(lab).account.balanceCents, 95_000, "a balance is shown down to the cent");
  assert.equal(log()[0].kind, "buy");

  // the offers moved up between the quote and the tap: fewer contracts than shown, so nothing is bought
  venue.set(PHI, [lv(52)], [lv(53)]);
  const moved = await lab.buy({ contract: PHI, dollars: 50, expect: 9302 });
  assert.equal(moved.status, 409);
  assert.equal(moved.body.moved, true);
  assert.match(String(moved.body.error), /price moved; nothing was bought/);
  assert.equal((moved.body.quote as { expect: number }).expect < 9302, true);
  assert.equal(state().tickets.length, 1);
  // a thin best offer is filled on into the next, up to 2 cents over it and no further
  venue.set(PHI, [lv(51)], [lv(52, 10), lv(54, 10), lv(55)]);
  const thin = await lab.quoteBuy({ contract: PHI, dollars: 50 });
  assert.equal((thin.body.quote as { contracts: number }).contracts, 20);

  for (const [body, status, says] of [
    [{ contract: PHI, dollars: 0.5 }, 400, /\$1 or more/],
    [{ contract: PHI, dollars: 501 }, 400, /most one ticket may cost here is \$500\.00/],
    [{ contract: "KXSOLD-26NOV23-T1", dollars: 50 }, 400, /contract/],
    [{ contract: "KXNBAGAME-26NOV23AAABBB-AAA", dollars: 50 }, 404, /not on the board/],
    [{ contract: PHI, dollars: "lots" }, 400, /dollars/],
  ] as Array<[Record<string, unknown>, number, RegExp]>) {
    const r = await lab.quoteBuy(body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.match(String(r.body.error), says);
  }
  venue.set(PHI, [lv(51)], []);
  assert.equal((await lab.quoteBuy({ contract: PHI, dollars: 50 })).status, 409, "no offer: no quote");
  venue.down = true;
  assert.equal((await lab.buy({ contract: PHI, dollars: 50, expect: 1 })).status, 502, "the book did not answer: nothing is bought");
  assert.equal(state().tickets.length, 1);
});

test("lab: the caps hold: tickets open at once, and the paper balance", async () => {
  const { lab, state } = setUp({ maxOpen: 2, startCash: 120_000_000 });
  await buy50(lab);
  await buy50(lab, POR);
  const third = await lab.buy({ contract: PHI, dollars: 10, expect: 1 });
  assert.equal(third.status, 409);
  assert.match(String(third.body.error), /2 tickets are open already/);

  const poor = setUp({ startCash: 60_000_000 });
  await buy50(poor.lab);
  const broke = await poor.lab.buy({ contract: POR, dollars: 50, expect: 1 });
  assert.equal(broke.status, 409);
  assert.match(String(broke.body.error), /paper balance is \$10\.00: not enough/);
  assert.equal(state().tickets.length, 2);
});

test("lab: a lock by hand takes what the book returns for the size shown, or nothing", async () => {
  const { lab, venue, state } = setUp();
  const tk = await buy50(lab);
  // 60% of 93.02 is 55.81 (down to the hundredth). At 51 cents: 28.4631 - 0.07 x 55.81 x 0.51 x 0.49 (0.976285) = 27.486815 -> $27.4868
  const balanced = tk.locks.find((o: { id: string }) => o.id === "balanced");
  assert.deepEqual(balanced, { id: "balanced", name: "Balanced", share: 60, contracts: 55.81, rides: 37.21, takesCents: 2748, feeCents: 97.63, ifLoseCents: 2748, ifWinCents: 2748 + 3721 });
  assert.deepEqual(tk.locks.map((o: { id: string }) => o.id), ["wide", "balanced", "tight", "all"], "at 51 cents no part of the ticket returns the $50.00 it cost");

  // the price falls a cent before the tap: less than was shown, so nothing is locked
  venue.set(PHI, [lv(50)], [lv(51)]);
  const moved = await lab.lock({ ticket: "T1", option: "balanced", expectCents: 2748 });
  assert.equal(moved.status, 409);
  assert.match(String(moved.body.error), /price moved; nothing was locked/);
  assert.equal(state().tickets[0].qty, 9302);

  // back at 51 with a thin top: 20 there, the rest from 49.5, inside 2 cents of the best
  venue.set(PHI, [lv(51, 20), lv(49.5)], [lv(52)]);
  const now = view(lab).tickets[0];
  assert.equal(now.bidCents, 50, "the page still shows the last book read");
  // 10.20 + 17.72595 less the fee (0.9766) is $26.9493: a tap that was shown $27.00 gets nothing, one shown $26.94 is filled
  assert.equal((await lab.lock({ ticket: "T1", option: "balanced", expectCents: 2700 })).status, 409);
  const again = await lab.lock({ ticket: "T1", option: "balanced", expectCents: 2694 });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  const gross = 2000 * 5100 + 3581 * 4950;
  const fee = Math.ceil(0.07 * (2000 * 5100 * 4900 + 3581 * 4950 * 5050) / 10_000 - 1e-6);
  const cash = Math.floor((gross - fee) / 100) * 100;
  const s = state();
  assert.deepEqual([s.tickets[0].qty, s.tickets[0].back, s.cash], [9302 - 5581, cash, 1_000_000_000 - 49_995_700 + cash]);
  const f = s.fills[1];
  assert.deepEqual([f.kind, f.option, f.qty, f.worst, f.cash, f.levels], ["lock", "balanced", 5581, 4950, cash, [{ price: 5100, qty: 2000 }, { price: 4950, qty: 3581 }]]);
  assert.equal(atRisk(s.tickets[0]), 49_995_700 - cash);

  // outside 5 to 95 cents no lock is offered, and a tap is refused
  venue.set(PHI, [lv(96)], [lv(97)]);
  const high = await lab.lock({ ticket: "T1", option: "all", expectCents: 0 });
  assert.equal(high.status, 409);
  assert.match(String(high.body.error), /Outside 5¢ to 95¢/);
  assert.deepEqual(lockOptions(s.tickets[0], { t: 1, bids: [], asks: [] }).options, []);
  assert.deepEqual(lockOptions(s.tickets[0], null).options, []);
  assert.equal((await lab.lock({ ticket: "T9", option: "all", expectCents: 0 })).status, 404);
  assert.equal((await lab.lock({ ticket: "T1", option: "all" })).status, 400, "what the page showed must be said");

  // everything: the ticket is closed and waits for the result
  venue.set(PHI, [lv(60)], [lv(61)]);
  const all = await lab.lock({ ticket: "T1", option: "all", expectCents: 0 });
  assert.equal(all.status, 200);
  assert.equal(state().tickets[0].state, "closed");
  assert.equal((await lab.lock({ ticket: "T1", option: "all", expectCents: 0 })).status, 404, "nothing left to lock");
});

test("lab: stake back fills all at once when the book returns what is at risk, and waits when it does not", async () => {
  const { lab, venue, state, log } = setUp();
  await buy50(lab);
  const set = await lab.setRule({ ticket: "T1", stakeBack: true, holdSec: 0 });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const rule = (set.body.ticket as Record<string, any>).rule;
  // the engine's own level for 93.02 contracts bought at 52 cents: 69 cents, about 74.08 contracts
  assert.deepEqual(rule.stakeBack, { atCents: 69, contracts: 74.08, takesCents: 5000, rides: 18.94 });
  assert.equal(rule.stopLoss, null);
  assert.match(rule.words[0], /^Stake back: when the price reaches 69¢, about 74\.08 contracts are locked and \$50\.00 lands in your balance when the lock fills\./);

  // 68 cents is not there yet
  venue.now += 3000;
  venue.set(PHI, [lv(68)], [lv(69)]);
  await lab.pass();
  assert.equal(state().fills.length, 1);

  // 70 cents shows, but by the second read only 10 contracts are left there and the next buyer is at 60
  venue.now += 3000;
  venue.set(PHI, [lv(70)], [lv(71)]);
  venue.fresh.set(PHI, { bids: [lv(70, 10), lv(60)], asks: [lv(71)] });
  await lab.pass();
  let s = state();
  assert.equal(s.fills.length, 1, "all or none: nothing filled");
  assert.equal(s.tickets[0].rule?.state, "watching");
  assert.equal(s.tickets[0].rule?.misses, 1);
  assert.deepEqual(log().filter((l) => l.kind === "rule_fired" || l.kind === "rule_miss").map((l) => [l.kind, l.rule, l.minPrice]), [["rule_fired", "stake_back", 6800], ["rule_miss", "stake_back", 6800]]);

  // the next reading holds: 72.97 contracts at 70 cents leave $50.0063 (worked out above), the fewest that return the $50.00 at risk
  venue.now += 3000;
  venue.set(PHI, [lv(70)], [lv(71)]);
  await lab.pass();
  s = state();
  const f = s.fills[1];
  assert.deepEqual([f.kind, f.qty, f.price, f.cash, f.level, f.minPrice, f.seen?.bid, f.waitMs], ["stake_back", 7297, 7000, 50_006_300, 6900, 6800, 7000, 0]);
  assert.deepEqual([s.tickets[0].qty, s.tickets[0].back, s.tickets[0].state], [2005, 50_006_300, "open"]);
  assert.equal(atRisk(s.tickets[0]), 0, "what it cost is back");
  assert.deepEqual([s.tickets[0].rule?.state, s.tickets[0].rule?.why], ["done", "the stake came back"]);
  assert.equal(s.cash, 1_000_000_000 - 49_995_700 + 50_006_300);
  const t = view(lab).tickets[0];
  assert.deepEqual([t.contracts, t.backCents, t.atRiskCents, t.ifWinCents], [20.05, 5000, 0, 5000 + 2005]);

  // a stake back asked for when the price is already there says so before it is set, and then locks on the next reading
  const there = setUp();
  await buy50(there.lab);
  there.venue.now += 3000;
  there.venue.set(PHI, [lv(72)], [lv(73)]);
  await there.lab.pass();
  assert.deepEqual((there.lab.previewRule({ ticket: "T1", stakeBack: true }).body.rule as Record<string, any>).notes, ["The price now, 72¢, is already at the stake back level, 69¢: this locks on the next reading of the book, a few seconds after it is set."]);
  assert.deepEqual(rule.notes, [], "and says nothing when it is not");
  await there.lab.setRule({ ticket: "T1", stakeBack: true });
  there.venue.now += 3000;
  await there.lab.pass();
  assert.deepEqual(there.state().fills.map((x) => x.kind), ["buy", "stake_back"]);

  // nothing more happens on it, and no rule can be set where nothing is at risk
  venue.now += 3000;
  venue.set(PHI, [lv(80)], [lv(81)]);
  await lab.pass();
  assert.equal(state().fills.length, 2);
  const none = await lab.setRule({ ticket: "T1", stakeBack: true });
  assert.equal(none.status, 409);
  assert.match(String(none.body.error), /Nothing is at risk/);

  // the game is lost: the ticket ends with its stake back, where left alone it returned nothing
  venue.results.set(PHI, 0);
  venue.now += 60_000;
  await lab.pass();
  const done = view(lab);
  assert.deepEqual([done.tickets[0].state, done.tickets[0].result, done.tickets[0].endCents, done.tickets[0].aloneCents, done.tickets[0].payoutCents], ["settled", "lost", 5000, 0, 0]);
  assert.deepEqual([done.summary.settled, done.summary.lost, done.summary.lostWithNothing, done.summary.stakeBackFills, done.summary.stakeBackThenLost, done.summary.misses], [1, 1, 0, 1, 1, 1]);
  assert.equal(state().cash, 1_000_000_000 - 49_995_700 + 50_006_300);
});

test("lab: a stop loss waits out its time, fills what the buyers take, and goes on with the rest", async () => {
  const { lab, venue, state, log } = setUp();
  await buy50(lab);
  const set = await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 30 });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const rule = (set.body.ticket as Record<string, any>).rule;
  // half of the $50.00 at risk: the highest whole-cent price that leaves $25.00 or less is 28 cents (93.02 x (0.28 - 0.014112) = $24.73)
  assert.deepEqual(rule.stopLoss, { percent: 50, atCents: 28, keepsCents: 2472, holdSec: 30 });
  assert.match(rule.words[0], /^Stop loss: when the price falls to 28¢ and stays there for 30 seconds, the whole ticket is cashed out for about \$24\.72\./);

  const at = async (cents: number, afterMs: number, fresh?: Level[]): Promise<LabState> => {
    venue.now += afterMs;
    venue.set(PHI, [lv(cents)], [lv(cents + 1)]);
    if (fresh) venue.fresh.set(PHI, { bids: fresh, asks: [lv(cents + 1)] });
    await lab.pass();
    return state();
  };
  assert.equal((await at(29, 3000)).tickets[0].rule?.ins.underSinceMs, null, "29 cents is over the level");
  const under = venue.now + 3000;
  assert.equal((await at(28, 3000)).tickets[0].rule?.ins.underSinceMs, under, "the wait starts");
  assert.equal((await at(27, 15_000)).fills.length, 1, "15 seconds in: not yet");
  // a bounce over the level starts the wait again
  assert.equal((await at(30, 3000)).tickets[0].rule?.ins.underSinceMs, null);
  const again = venue.now + 3000;
  assert.equal((await at(28, 3000)).tickets[0].rule?.ins.underSinceMs, again);
  await at(28, 14_500);
  assert.equal((await at(28, 14_500)).fills.length, 1, "29 seconds: not yet");

  // 30 seconds: it fires at 28. By the second read 50 contracts are wanted at 27, 20 at 26, and the next buyer is at 20
  let s = await at(28, 1000, [lv(27, 50), lv(26, 20), lv(20)]);
  const gross = 5000 * 2700 + 2000 * 2600;
  const fee = Math.ceil(0.07 * (5000 * 2700 * 7300 + 2000 * 2600 * 7400) / 10_000 - 1e-6);
  const first = Math.floor((gross - fee) / 100) * 100;
  assert.deepEqual([s.fills[1].kind, s.fills[1].qty, s.fills[1].worst, s.fills[1].cash, s.fills[1].level, s.fills[1].minPrice, s.fills[1].seen?.bid], ["stop_loss", 7000, 2600, first, 2800, 2600, 2800]);
  assert.deepEqual([s.tickets[0].qty, s.tickets[0].state, s.tickets[0].rule?.state], [2302, "open", "watching"], "70 of 93.02 filled; the rule goes on with the rest");
  assert.equal(s.tickets[0].rule?.ins.qty, 2302);

  // the next reading: the rest goes at once, with no second wait
  s = await at(25, 3000);
  const rest = Math.floor((2302 * 2500 - Math.ceil(0.07 * (2302 * 2500 * 7500) / 10_000 - 1e-6)) / 100) * 100;
  assert.deepEqual([s.fills[2].kind, s.fills[2].qty, s.fills[2].price, s.fills[2].cash], ["stop_loss", 2302, 2500, rest]);
  assert.deepEqual([s.tickets[0].qty, s.tickets[0].state, s.tickets[0].rule?.state, s.tickets[0].rule?.why], [0, "closed", "done", "cashed out at the stop loss"]);
  assert.equal(s.cash, 1_000_000_000 - 49_995_700 + first + rest);
  assert.deepEqual(log().filter((l) => String(l.kind).startsWith("rule_")).map((l) => l.kind), ["rule_set", "rule_fired", "rule_fired", "rule_end"]);

  // the team comes back and wins: the stop loss cost the ticket its win, and the record says so
  venue.results.set(PHI, 10_000);
  venue.now += 60_000;
  await lab.pass();
  const v = view(lab);
  const back = Math.floor((first + rest) / 10_000);
  assert.deepEqual([v.tickets[0].result, v.tickets[0].endCents, v.tickets[0].aloneCents, v.summary.stopLossFills, v.summary.stopLossThenWon], ["won", back, 9302, 2, 1]);
  assert.equal(state().cash, 1_000_000_000 - 49_995_700 + first + rest, "nothing was held at the end, so nothing more is paid");
});

test("lab: a stop loss's wait counts only readings that followed one another", async () => {
  const { lab, venue, state, log } = setUp();
  await buy50(lab);
  await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 30 });
  venue.now += 3000;
  venue.set(PHI, [lv(28)], [lv(29)]);
  await lab.pass();
  const since = venue.now;
  assert.equal(state().tickets[0].rule?.ins.underSinceMs, since);

  // Kalshi does not answer for 40 seconds: when it does the price is still at 28, but nobody saw it stay there
  venue.down = true;
  for (let i = 0; i < 13; i += 1) {
    venue.now += 3000;
    await lab.pass();
  }
  venue.down = false;
  venue.now += 1000;
  venue.set(PHI, [lv(28)], [lv(29)]);
  await lab.pass();
  let s = state();
  assert.equal(s.fills.length, 1, "40 seconds on, and no cash out");
  assert.equal(s.tickets[0].rule?.ins.underSinceMs, venue.now, "the wait starts again from this reading");
  assert.equal(s.tickets[0].rule?.again, 1, "and the rule keeps the count, so it is not only in the day's log");
  assert.deepEqual(log().filter((l) => l.kind === "rule_wait_again").map((l) => [l.ticket, l.underSince, l.readBefore, l.read]), [["T1", since, since, venue.now]]);

  // 30 seconds of readings that follow one another, and it fires
  for (let i = 0; i < 9; i += 1) {
    venue.now += 3000;
    venue.set(PHI, [lv(28)], [lv(29)]);
    await lab.pass();
  }
  assert.equal(state().fills.length, 1, "27 seconds");
  venue.now += 3000;
  venue.set(PHI, [lv(28)], [lv(29)]);
  await lab.pass();
  s = state();
  assert.equal(s.fills[1]?.kind, "stop_loss");
  assert.equal(s.fills[1]?.seen?.t, venue.now);
  const tk = view(lab).tickets[0];
  assert.match(tk.ruleHistory, /^Stop loss at \d+¢ for 30 seconds: filled \(its wait started again once after a gap in the readings\)$/, "said on the ticket's own line");
  assert.equal(tk.rule.waitsAgain, 1);
});

/** a CSV as rows of cells: quoted cells may hold a comma */
const cells = (text: string): string[][] =>
  text.trim().split("\n").map((line) => {
    const out: string[] = [];
    for (let i = 0; i <= line.length; i += 1) {
      if (line[i] === '"') {
        const end = line.indexOf('"', i + 1);
        out.push(line.slice(i + 1, end));
        i = end + 1;
      } else {
        const end = line.indexOf(",", i) < 0 ? line.length : line.indexOf(",", i);
        out.push(line.slice(i, end));
        i = end;
      }
    }
    return out;
  });

test("lab venue: reads refused in the same moment are one refusal, and the wait is not doubled by them", async () => {
  let now = T0;
  // each read waits here until it is let go, so that two can be on their way at once
  const waiting: Array<(r: Response) => void> = [];
  const fetchImpl = ((): Promise<Response> => new Promise<Response>((answer) => waiting.push(answer))) as unknown as typeof fetch;
  const refuse = (retryAfter?: string): Response => new Response("{}", { status: 429, headers: retryAfter ? { "retry-after": retryAfter } : {} });
  const fine = (): Response => new Response(JSON.stringify({ orderbooks: [] }), { status: 200, headers: { "content-type": "application/json" } });
  const v = new KalshiLabVenue({ fetchImpl, base: "https://kalshi.test/trade-api/v2", now: () => now });
  const health = (): { tooManyAnswers: number; readsRefused: number; holdingOffUntil: string | null } => v.health() as { tooManyAnswers: number; readsRefused: number; holdingOffUntil: string | null };
  const until = (ms: number): string => new Date(ms).toISOString();

  // the two paper accounts read at once, and both are refused, a millisecond apart
  let a = v.books([PHI]);
  let b = v.books([PHI]);
  assert.equal(waiting.length, 2);
  waiting[0](refuse());
  await assert.rejects(a, /HTTP 429/);
  now += 1;
  waiting[1](refuse());
  await assert.rejects(b, /HTTP 429/);
  assert.deepEqual(v.tooMany(0), [{ n: 1, t: T0, read: "/markets/orderbooks", holdMs: 5000, named: false }], "kept once");
  assert.deepEqual(health(), { ...health(), tooManyAnswers: 1, readsRefused: 2, holdingOffUntil: until(T0 + 5000) }, "5 seconds from the first, not 10: both reads are counted as refused");
  now = T0 + 4999;
  await assert.rejects(v.books([PHI]), /not asked/);

  // refused again after the 5 seconds, both of them: 10 seconds, once
  now = T0 + 5000;
  a = v.books([PHI]);
  b = v.books([PHI]);
  waiting[2](refuse());
  waiting[3](refuse());
  await assert.rejects(a, /HTTP 429/);
  await assert.rejects(b, /HTTP 429/);
  assert.deepEqual(v.tooMany(1), [{ n: 2, t: T0 + 5000, read: "/markets/orderbooks", holdMs: 10_000, named: false }]);
  assert.deepEqual([health().tooManyAnswers, health().readsRefused, health().holdingOffUntil], [2, 4, until(T0 + 15_000)]);

  // a longer wait that Kalshi names with the second of a moment is kept; the moment is still one
  now = T0 + 15_000;
  a = v.books([PHI]);
  b = v.books([PHI]);
  waiting[4](refuse("3"));
  await assert.rejects(a, /HTTP 429/);
  now += 1;
  waiting[5](refuse("20"));
  await assert.rejects(b, /HTTP 429/);
  assert.deepEqual([health().tooManyAnswers, health().readsRefused, health().holdingOffUntil], [3, 6, until(T0 + 15_001 + 20_000)]);

  // a read sent before the hold-off and refused only after it has run out is a refusal of its own
  now = T0 + 40_000;
  a = v.books([PHI]);
  b = v.books([PHI]);
  waiting[6](refuse("2"));
  await assert.rejects(a, /HTTP 429/);
  now += 2000;
  waiting[7](refuse("2"));
  await assert.rejects(b, /HTTP 429/);
  assert.deepEqual([health().tooManyAnswers, health().readsRefused, health().holdingOffUntil], [5, 8, until(T0 + 44_000)]);
  assert.deepEqual(v.tooMany(3).map((s) => [s.n, s.t, s.holdMs, s.named]), [[4, T0 + 40_000, 2000, true], [5, T0 + 42_000, 2000, true]]);

  // one of two answered and the other refused: the refusal is kept, and nothing is asked for 5 seconds
  now = T0 + 44_000;
  a = v.books([PHI]);
  b = v.books([PHI]);
  waiting[8](fine());
  await a;
  waiting[9](refuse());
  await assert.rejects(b, /HTTP 429/);
  assert.deepEqual([health().tooManyAnswers, health().readsRefused, health().holdingOffUntil], [6, 9, until(T0 + 49_000)], "an answer had ended the doubling: 5 seconds again");
});

test("lab: every stretch with no reading is written down, with the tickets whose rule was acting and what Kalshi said", async () => {
  const { lab, venue, cfg, state, log } = setUp();
  const iso = (ms: number): string => new Date(ms).toISOString();
  const kept = (): LabTrouble[] => readFileSync(join(cfg.dir, "gaps.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as LabTrouble);
  const reading = (): { t: number; bids: Record<string, number> } => JSON.parse(readFileSync(join(cfg.dir, "reading.json"), "utf8")) as { t: number; bids: Record<string, number> };
  const read = async (cents: number, afterMs: number): Promise<void> => {
    venue.now += afterMs;
    venue.down = false;
    venue.set(PHI, [lv(cents)], [lv(cents + 1)]);
    await lab.pass();
  };
  const miss = async (times: number, why: string): Promise<void> => {
    venue.down = true;
    venue.downWhy = why;
    for (let i = 0; i < times; i += 1) {
      venue.now += 3000;
      await lab.pass();
    }
  };
  // two tickets at 52 cents: T1 with a stop loss at 28 cents after 30 seconds, T2 with stake back at 69 cents
  await buy50(lab);
  await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 30 });
  await buy50(lab);
  await lab.setRule({ ticket: "T2", stakeBack: true, holdSec: 0 });
  assert.equal(existsSync(join(cfg.dir, "reading.json")), false, "nothing has been read by the loop yet");

  await read(51, 3000);
  const t1 = venue.now;
  assert.deepEqual(reading(), { t: t1, bids: { [PHI]: 5100 } }, "the last reading is kept, for a restart to measure from");
  await read(51, 3000);
  await read(51, GAP_LATE_TURNS * 3000);
  assert.equal(existsSync(join(cfg.dir, "gaps.jsonl")), false, "readings that follow one another are not a gap, up to three turns of the loop apart");
  const g1 = venue.now;

  // Kalshi says too many requests twice, and the two carry the same time (they are told apart by their number):
  // two readings do not come, and the price is under the stop loss when the next one does
  venue.said.push({ n: 1, t: g1 + 3000, read: "/markets/orderbooks", holdMs: 5000, named: false }, { n: 2, t: g1 + 3000, read: "/markets/orderbooks", holdMs: 10_000, named: false });
  await miss(2, "HTTP 429");
  await read(27, 3000);
  const g2 = venue.now;
  assert.deepEqual(kept(), [
    { kind: "too_many", t: g1 + 3000, read: "/markets/orderbooks", holdMs: 5000, named: false },
    { kind: "too_many", t: g1 + 3000, read: "/markets/orderbooks", holdMs: 10_000, named: false },
    {
      kind: "gap",
      t: g1,
      untilMs: g2,
      why: "Kalshi said too many requests",
      missed: 2,
      tooMany: 2,
      open: 2,
      live: [
        { ticket: "T1", team: "Philadelphia", rule: "stop loss at 28¢ for 30 seconds", before: 5100, after: 2700, passed: "stop loss" },
        { ticket: "T2", team: "Philadelphia", rule: "stake back at 69¢", before: 5100, after: 2700 },
      ],
    },
  ]);
  assert.equal(state().tickets[0].rule?.ins.underSinceMs, g2, "the stop loss starts its wait on the reading after the gap");

  // 21 seconds with no answer while the stop loss counts: its wait starts again, and the gap says which ticket
  await miss(6, "HTTP 502");
  await read(27, 3000);
  const g3 = venue.now;
  assert.deepEqual(kept()[3], {
    kind: "gap",
    t: g2,
    untilMs: g3,
    why: "Kalshi did not answer (HTTP 502)",
    missed: 6,
    tooMany: 0,
    open: 2,
    live: [
      { ticket: "T1", team: "Philadelphia", rule: "stop loss at 28¢ for 30 seconds", before: 2700, after: 2700, counting: true, again: true },
      { ticket: "T2", team: "Philadelphia", rule: "stake back at 69¢", before: 2700, after: 2700 },
    ],
  });
  assert.equal(state().tickets[0].rule?.again, 1);

  // one reading missed, and the price is past the stake back level on the next: it fills there, and the gap says at what
  await miss(1, "The operation was aborted due to timeout");
  await read(70, 3000);
  const g4 = venue.now;
  assert.deepEqual(kept()[4], {
    kind: "gap",
    t: g3,
    untilMs: g4,
    why: "Kalshi did not answer (The operation was aborted due to timeout)",
    missed: 1,
    tooMany: 0,
    open: 2,
    live: [
      { ticket: "T1", team: "Philadelphia", rule: "stop loss at 28¢ for 30 seconds", before: 2700, after: 7000, counting: true },
      { ticket: "T2", team: "Philadelphia", rule: "stake back at 69¢", before: 2700, after: 7000, passed: "stake back", filled: 7000 },
    ],
  });
  assert.equal(state().fills[2]?.kind, "stake_back");

  // no reading failed, but the next came 10 seconds on: more than three turns of the loop
  await read(70, 10_000);
  const g5 = venue.now;
  assert.deepEqual(kept()[5], { kind: "gap", t: g4, untilMs: g5, why: "the readings came late", missed: 0, tooMany: 0, open: 2, live: [{ ticket: "T1", team: "Philadelphia", rule: "stop loss at 28¢ for 30 seconds", before: 7000, after: 7000 }] }, "the stake back is done: only the rule still acting is named");
  await read(70, 3000);
  assert.equal(kept().length, 6);
  assert.deepEqual(lab.gaps(), { tooMany: 2, gaps: 4, restarts: 0, longestSec: 21, withRuleActing: 4, levelPassed: 2, waitsAgain: 1, lastAt: iso(g5) });
  assert.deepEqual((view(lab) as unknown as { gaps: unknown }).gaps, lab.gaps(), "the page is given the same count");
  assert.deepEqual(log().filter((l) => l.kind === "too_many" || l.kind === "reading_gap").map((l) => [l.kind, l.at]), [["too_many", g1 + 3000], ["too_many", g1 + 3000], ["reading_gap", g1], ["reading_gap", g2], ["reading_gap", g3], ["reading_gap", g4]], "and each is a line of the day's log");
  const last = venue.now;

  // the service restarts a minute on, and the price is under the stop loss when it reads again: measured from the last reading before
  const again = new Lab(cfg, { venue, now: () => venue.now });
  assert.equal(again.gaps().gaps, 4, "what was written down is counted again from the file");
  venue.now += 60_000;
  venue.set(PHI, [lv(27)], [lv(28)]);
  await again.pass();
  const g6 = venue.now;
  assert.equal(kept().length, 7, "what the reader said before the restart is not written a second time");
  assert.deepEqual(kept()[6], { kind: "gap", t: last, untilMs: g6, why: "the service restarted", missed: 0, tooMany: 0, restart: true, open: 2, live: [{ ticket: "T1", team: "Philadelphia", rule: "stop loss at 28¢ for 30 seconds", before: 7000, after: 2700, passed: "stop loss" }] });
  assert.deepEqual([again.gaps().gaps, again.gaps().restarts, again.gaps().longestSec, again.gaps().levelPassed], [5, 1, 60, 3]);

  // the file to take away: a row for each ticket whose rule was acting, in the order things happened
  const rows = cells(again.gapsCsv());
  assert.deepEqual(rows[0], ["at", "kind", "until", "seconds", "why", "readings_missed", "too_many_answers", "read_refused", "tickets_open", "ticket", "tag", "team", "rule", "bid_before_c", "bid_after_c", "level_passed", "wait", "then_filled_c"]);
  assert.deepEqual(rows.slice(1), [
    [iso(g1), "gap", iso(g2), "9", "Kalshi said too many requests", "2", "2", "", "2", "T1", "", "Philadelphia", "stop loss at 28¢ for 30 seconds", "51", "27", "stop loss", "", ""],
    [iso(g1), "gap", iso(g2), "9", "Kalshi said too many requests", "2", "2", "", "2", "T2", "", "Philadelphia", "stake back at 69¢", "51", "27", "", "", ""],
    [iso(g1 + 3000), "too_many", iso(g1 + 8000), "5", "no wait named: 5 seconds, doubling to a minute while it goes on", "", "", "/markets/orderbooks", "", "", "", "", "", "", "", "", "", ""],
    [iso(g1 + 3000), "too_many", iso(g1 + 13_000), "10", "no wait named: 5 seconds, doubling to a minute while it goes on", "", "", "/markets/orderbooks", "", "", "", "", "", "", "", "", "", ""],
    [iso(g2), "gap", iso(g3), "21", "Kalshi did not answer (HTTP 502)", "6", "0", "", "2", "T1", "", "Philadelphia", "stop loss at 28¢ for 30 seconds", "27", "27", "", "started again", ""],
    [iso(g2), "gap", iso(g3), "21", "Kalshi did not answer (HTTP 502)", "6", "0", "", "2", "T2", "", "Philadelphia", "stake back at 69¢", "27", "27", "", "", ""],
    [iso(g3), "gap", iso(g4), "6", "Kalshi did not answer (The operation was aborted due to timeout)", "1", "0", "", "2", "T1", "", "Philadelphia", "stop loss at 28¢ for 30 seconds", "27", "70", "", "counting", ""],
    [iso(g3), "gap", iso(g4), "6", "Kalshi did not answer (The operation was aborted due to timeout)", "1", "0", "", "2", "T2", "", "Philadelphia", "stake back at 69¢", "27", "70", "stake back", "", "70"],
    [iso(g4), "gap", iso(g5), "10", "the readings came late", "0", "0", "", "2", "T1", "", "Philadelphia", "stop loss at 28¢ for 30 seconds", "70", "70", "", "", ""],
    [iso(last), "gap_restart", iso(g6), "60", "the service restarted", "0", "0", "", "2", "T1", "", "Philadelphia", "stop loss at 28¢ for 30 seconds", "70", "27", "stop loss", "", ""],
  ]);

  // the game ends: with no ticket open nothing is read, the last reading is let go, and that is not a gap
  venue.results.set(PHI, 0);
  for (let i = 0; i < 11; i += 1) {
    venue.now += 3000;
    venue.set(PHI, [lv(30)], [lv(31)]);
    await again.pass();
  }
  assert.deepEqual(state().tickets.map((t) => t.state), ["settled", "settled"]);
  assert.equal(existsSync(join(cfg.dir, "reading.json")), false);
  venue.now += 600_000;
  await again.pass();
  assert.equal(kept().length, 7, "ten minutes with no ticket open: nothing to read, so nothing missed");

  // what the account's owner remarks is a row of the same file
  again.remark("look_failed", "the board: HTTP 429");
  assert.deepEqual(cells(again.gapsCsv()).pop(), [iso(venue.now), "look_failed", "", "", "the board: HTTP 429", "", "", "", "", "", "", "", "", "", "", "", "", ""]);
  assert.equal(again.gaps().gaps, 5, "and is not counted as a gap");

  // starting over puts the gaps aside with the account
  assert.equal((await again.reset({ sure: "start over" })).status, 200);
  assert.equal(existsSync(join(cfg.dir, "gaps.jsonl")), false);
  assert.equal(readdirSync(cfg.dir).filter((n) => /^gaps-\d{8}T\d{6}Z\.jsonl$/.test(n)).length, 1);
  assert.deepEqual(again.gaps(), { tooMany: 0, gaps: 0, restarts: 0, longestSec: 0, withRuleActing: 0, levelPassed: 0, waitsAgain: 0, lastAt: null });
  assert.equal(cells(again.gapsCsv()).length, 1, "the new account's file has its heading and no row");
});

test("lab: readings that were failing when the last ticket was settled are kept as a gap with no ticket to name", async () => {
  const { lab, venue, cfg } = setUp();
  await buy50(lab);
  venue.now += 3000;
  await lab.pass();
  const from = venue.now;
  // the books do not answer; the result does
  const books = venue.books.bind(venue);
  venue.books = async () => {
    throw new Error("HTTP 503");
  };
  venue.results.set(PHI, 10_000);
  for (let i = 0; i < 11; i += 1) {
    venue.now += 3000;
    await lab.pass();
  }
  venue.books = books;
  const kept = readFileSync(join(cfg.dir, "gaps.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as LabTrouble);
  assert.deepEqual(kept, [{ kind: "gap", t: from, untilMs: venue.now, why: "Kalshi did not answer (HTTP 503); the tickets were settled before a reading came", missed: 10, tooMany: 0, open: 0, live: [] }]);
  assert.equal(existsSync(join(cfg.dir, "reading.json")), false);
});

test("lab: a stop loss that fires into an empty book fills nothing and tries again", async () => {
  const { lab, venue, state } = setUp();
  await buy50(lab);
  await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 0 });
  venue.now += 3000;
  venue.set(PHI, [lv(28)], [lv(29)]);
  venue.fresh.set(PHI, { bids: [lv(20)], asks: [lv(29)] });
  await lab.pass();
  assert.deepEqual([state().fills.length, state().tickets[0].rule?.misses, state().tickets[0].rule?.state], [1, 1, "watching"], "the price jumped past 2 cents under the one seen");
  venue.now += 3000;
  venue.set(PHI, [lv(20)], [lv(21)]);
  await lab.pass();
  const s = state();
  assert.deepEqual([s.fills[1].kind, s.fills[1].qty, s.fills[1].price], ["stop_loss", 9302, 2000], "filled on the next reading, at the price that was there: well under the level");
  // under 5 cents the engine does not act: the result is all but known
  const low = setUp();
  await buy50(low.lab);
  await low.lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 0 });
  low.venue.now += 3000;
  low.venue.set(PHI, [lv(4)], [lv(5)]);
  await low.lab.pass();
  assert.equal(low.state().fills.length, 1);
});

test("lab: both rules on one ticket: whichever comes first ends it", async () => {
  const { lab, venue, state } = setUp();
  await buy50(lab);
  const set = await lab.setRule({ ticket: "T1", stakeBack: true, stopLoss: 67, holdSec: 0 });
  const rule = (set.body.ticket as Record<string, any>).rule;
  assert.deepEqual([rule.stakeBack.atCents, rule.stopLoss.atCents, rule.words.length], [69, 37, 3]);
  venue.now += 3000;
  venue.set(PHI, [lv(37)], [lv(38)]);
  await lab.pass();
  const s = state();
  assert.deepEqual([s.fills[1].kind, s.fills[1].qty, s.tickets[0].rule?.state], ["stop_loss", 9302, "done"]);
  venue.now += 3000;
  venue.set(PHI, [lv(75)], [lv(76)]);
  await lab.pass();
  assert.equal(state().fills.length, 2, "stake back went with it");
});

test("lab: the choice left to the ticket, and the most to lose named in dollars", async () => {
  const { lab, venue } = setUp();
  await buy50(lab);
  const picked = lab.previewRule({ ticket: "T1", choose: true, holdSec: 0 });
  assert.equal(picked.status, 200, JSON.stringify(picked.body));
  const r = picked.body.rule as Record<string, any>;
  assert.deepEqual([r.stakeBack.atCents, r.stopLoss.atCents, r.stopLoss.percent], [69, 28, 50]);
  assert.match(r.picked, /^Stake back and a stop loss at half of what was paid/);
  assert.ok(!/loss limit|customer/i.test(JSON.stringify(picked.body)), "the engine's words are given as the page's");

  // lose no more than $10.00 of the $50.00: the lowest whole-cent price that leaves $40.00 or more is 45 cents
  const most = lab.previewRule({ ticket: "T1", maxLossCents: 1000, holdSec: 15 });
  assert.deepEqual((most.body.rule as Record<string, any>).stopLoss, { percent: 80.5, atCents: 45, keepsCents: 4024, holdSec: 15, maxLossCents: 1000 });
  // the edges of the range are the account's: 10% and 90% of the $50.00 at risk, though the engine, counting the fee a contract at a time, reads $50.01
  // (with the price up at 60 cents, so that losing $5.00 is a level under the price and not the price itself)
  const edges = setUp();
  await buy50(edges.lab);
  edges.venue.now += 3000;
  edges.venue.set(PHI, [lv(60)], [lv(61)]);
  await edges.lab.pass();
  for (const edge of [500, 4500]) {
    const at = edges.lab.previewRule({ ticket: "T1", maxLossCents: edge });
    assert.equal(at.status, 200, `${edge}: ${JSON.stringify(at.body)}`);
    assert.equal((at.body.rule as Record<string, any>).stopLoss.maxLossCents, edge);
  }
  // at the price it was bought at, losing $5.00 is where the ticket already stands once the fee to open and to close is counted: said, not set
  assert.match(String(lab.previewRule({ ticket: "T1", maxLossCents: 500 }).body.error), /The stop loss is not set: the price now, 51¢, is already at or under its level, 51¢/);
  for (const [body, status, says] of [
    [{ ticket: "T1", maxLossCents: 100 }, 409, /from \$5\.00 to \$45\.00: 10% to 90% of the \$50\.00 at risk/],
    [{ ticket: "T1", maxLossCents: 4600 }, 409, /from \$5\.00 to \$45\.00/],
    [{ ticket: "T1", stopLoss: 40 }, 400, /one of 33, 50, 67/],
    [{ ticket: "T1", stopLoss: 50, maxLossCents: 1000 }, 400, /not both/],
    [{ ticket: "T1" }, 400, /Choose stake back, a stop loss, or both/],
    [{ ticket: "T1", stakeBack: true, holdSec: 7 }, 400, /holdSec/],
    [{ ticket: "T1", choose: true, stakeBack: true }, 400, /leave stake back and the level out/],
    [{ ticket: "T7", stakeBack: true }, 404, /No open ticket/],
  ] as Array<[Record<string, unknown>, number, RegExp]>) {
    const p = lab.previewRule(body);
    assert.equal(p.status, status, JSON.stringify(body));
    assert.match(String(p.body.error), says);
    assert.equal((await lab.setRule(body)).status, status, "set refuses what a preview refuses");
  }
  assert.equal(view(lab).tickets[0].rule, null, "a preview and a refusal set nothing");

  // a level the price is already under is not set: it would cash the ticket out at once
  venue.now += 3000;
  venue.set(PHI, [lv(27)], [lv(28)]);
  await lab.pass();
  const met = lab.previewRule({ ticket: "T1", stopLoss: 50 });
  assert.equal(met.status, 409);
  assert.match(String(met.body.error), /The stop loss is not set: the price now, 27¢, is already at or under its level, 28¢/);
  // a ticket bought high cannot have its stake back with a fifth left riding: said, and the stop loss is still set
  const high = setUp();
  high.venue.set(PHI, [lv(84)], [lv(85)]);
  await buy50(high.lab);
  const part = high.lab.previewRule({ ticket: "T1", stakeBack: true, stopLoss: 50 });
  assert.equal(part.status, 200, JSON.stringify(part.body));
  assert.equal((part.body.rule as Record<string, any>).stakeBack, null);
  assert.match((part.body.rule as Record<string, any>).notes[0], /^Stake back is not set/);
});

test("lab: a rule is set on what is still at risk after a lock, changed, cancelled, and ended by a lock by hand", async () => {
  const { lab, venue, state, log } = setUp();
  await buy50(lab);
  await lab.setRule({ ticket: "T1", stakeBack: true, stopLoss: 50, holdSec: 30 });
  // changed: the one being watched is ended and kept
  const changed = await lab.setRule({ ticket: "T1", stopLoss: 67, holdSec: 0 });
  assert.equal(changed.status, 201);
  let s = state();
  assert.deepEqual([s.tickets[0].past.length, s.tickets[0].past[0].state, s.tickets[0].past[0].why, s.tickets[0].rule?.ins.back, s.tickets[0].rule?.ins.limit?.atBid], [1, "ended", "set again", null, 3700]);
  const cancelled = await lab.cancelRule({ ticket: "T1" });
  assert.equal(cancelled.status, 200);
  assert.deepEqual([(cancelled.body.ticket as Record<string, any>).rule.state, (cancelled.body.ticket as Record<string, any>).rule.why], ["ended", "cancelled"]);
  assert.equal((await lab.cancelRule({ ticket: "T1" })).status, 409, "nothing to cancel");
  venue.now += 3000;
  venue.set(PHI, [lv(20)], [lv(21)]);
  await lab.pass();
  assert.equal(state().fills.length, 1, "a cancelled rule does nothing");

  // lock 40% by hand at 51 cents, then ask for stake back on what is left
  venue.set(PHI, [lv(51)], [lv(52)]);
  await lab.setRule({ ticket: "T1", stopLoss: 33, holdSec: 0 });
  const locked = await lab.lock({ ticket: "T1", option: "wide", expectCents: 0 });
  assert.equal(locked.status, 200);
  s = state();
  assert.deepEqual([s.tickets[0].rule?.state, s.tickets[0].rule?.why], ["ended", "locked by hand: set it again on what is left"]);
  const tk = s.tickets[0];
  const risk = tk.cost - tk.back;
  // 37.20 contracts at 51 cents: 18.972 - 0.07 x 37.20 x 0.51 x 0.49 (0.650740) = 18.32126 -> $18.3212
  assert.deepEqual([tk.qty, risk], [9302 - 3720, 49_995_700 - 18_321_200]);
  // told to the engine as the price that makes the contracts held cost what is at risk: 31.6723 / 55.82 with the fee to open
  const paid = effectivePaid(tk);
  const costs = (p: number): number => tk.qty * (p + Math.ceil(0.07 * p * (10_000 - p) / 10_000 - 1e-9));
  assert.ok(costs(paid) >= risk && costs(paid - 1) < risk, `${paid}`);
  const set = await lab.setRule({ ticket: "T1", stakeBack: true, stopLoss: 50, holdSec: 0 });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const rule = (set.body.ticket as Record<string, any>).rule;
  assert.equal(rule.stakeBack.takesCents, Math.ceil(risk / 10_000), "stake back returns what is still at risk, not what the ticket first cost");
  assert.ok(rule.stopLoss.keepsCents <= Math.ceil(risk / 20_000) && rule.stopLoss.keepsCents > Math.ceil(risk / 20_000) - 60, "and the stop loss is at half of it");
  assert.equal(log().filter((l) => l.kind === "rule_set").length, 4);

  // stake back fires on the smaller amount: the fewest contracts that return it at the price there
  venue.now += 3000;
  venue.set(PHI, [lv(rule.stakeBack.atCents + 1)], [lv(rule.stakeBack.atCents + 2)]);
  await lab.pass();
  s = state();
  const f = s.fills[s.fills.length - 1];
  assert.equal(f.kind, "stake_back");
  assert.ok(f.cash >= Math.ceil(risk / 10_000) * 10_000 && f.cash < Math.ceil(risk / 10_000) * 10_000 + 10_000, "what was at risk, to the cent, and not a cent more than one contract's worth");
  assert.equal(atRisk(s.tickets[0]), 0);
  assert.ok(s.tickets[0].qty >= Math.floor((9302 - 3720) / 5), "a fifth or more is left riding");
});

test("lab: a rule set before the game counts prices from the scheduled start", async () => {
  const { lab, venue, state } = setUp();
  venue.startMs = T0 + 3_600_000;
  const tk = await buy50(lab);
  assert.equal(tk.inPlay, false);
  const set = await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 0 });
  assert.equal((set.body.ticket as Record<string, any>).rule.countsFrom, new Date(T0 + 3_600_000).toISOString());
  venue.now += 60_000;
  venue.set(PHI, [lv(20)], [lv(21)]);
  await lab.pass();
  assert.equal(state().fills.length, 1, "before the start a price does not count");
  venue.now = T0 + 3_600_000 + 1000;
  await lab.pass();
  assert.equal(state().fills[1]?.kind, "stop_loss");

  // a game Kalshi lists no start for: said on the ticket, and the rule counts from when it was set
  const none = setUp();
  none.venue.startMs = null;
  const t = await buy50(none.lab);
  assert.deepEqual([t.startsAt, t.inPlay], [null, false]);
  const r = await none.lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 0 });
  assert.equal((r.body.ticket as Record<string, any>).rule.countsFrom, undefined);
  none.venue.now += 3000;
  none.venue.set(PHI, [lv(20)], [lv(21)]);
  await none.lab.pass();
  assert.equal(none.state().fills[1]?.kind, "stop_loss");
});

test("lab: paused, no rule acts; a lock by hand still does", async () => {
  const { lab, venue, state, log } = setUp();
  await buy50(lab);
  await buy50(lab, POR);
  assert.equal((await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 15 })).status, 201);
  venue.now += 3000;
  venue.set(PHI, [lv(28)], [lv(29)]);
  await lab.pass();
  assert.equal(state().tickets[0].rule?.ins.underSinceMs, venue.now);
  assert.equal((await lab.pause({ on: "yes" })).status, 400);
  assert.deepEqual((await lab.pause({ on: true })).body, { ok: true, paused: true });
  venue.now += 60_000;
  venue.set(PHI, [lv(10)], [lv(11)]);
  await lab.pass();
  let s = state();
  assert.deepEqual([s.paused, s.fills.length, s.tickets[0].rule?.state, s.tickets[0].rule?.ins.underSinceMs], [true, 2, "watching", null], "under the level for a minute, and nothing acted");
  const locked = await lab.lock({ ticket: "T2", option: "wide", expectCents: 0 });
  assert.equal(locked.status, 200, "a lock by hand works while the rules are paused");

  assert.deepEqual((await lab.pause({ on: false })).body, { ok: true, paused: false });
  venue.now += 3000;
  await lab.pass();
  s = state();
  assert.equal(s.fills.length, 3, "let run again, the wait starts from the first reading after: what the price did while paused does not count");
  assert.equal(s.tickets[0].rule?.ins.underSinceMs, venue.now);
  venue.now += 15_000;
  await lab.pass();
  assert.equal(state().fills[3]?.kind, "stop_loss");
  assert.deepEqual(log().filter((l) => l.kind === "pause").map((l) => l.on), [true, false]);
});

test("lab: the result settles what is still held, won, lost or level, and the feed going quiet changes nothing", async () => {
  const { lab, venue, state } = setUp();
  await buy50(lab);
  await buy50(lab, POR);
  venue.down = true;
  venue.now += 60_000;
  await lab.pass();
  await lab.pass();
  assert.deepEqual(state().tickets.map((t) => t.state), ["open", "open"]);
  assert.equal((lab.health() as { missedReads: number }).missedReads >= 2, true);
  venue.down = false;

  venue.results.set(PHI, 10_000);
  venue.results.set(POR, 0);
  venue.now += 60_000;
  await lab.pass();
  const s = state();
  const por = s.tickets[1];
  assert.deepEqual(s.tickets.map((t) => [t.state, t.settle, t.payout]), [["settled", 10_000, 9302 * 10_000], ["settled", 0, 0]]);
  assert.equal(s.cash, 1_000_000_000 - 49_995_700 - por.cost + 93_020_000);
  const v = view(lab);
  assert.deepEqual(v.tickets.map((t) => [t.id, t.result, t.endCents, t.aloneCents]).sort(), [["T1", "won", 9302, 9302], ["T2", "lost", 0, 0]]);
  assert.deepEqual([v.summary.settled, v.summary.lost, v.summary.lostWithNothing, v.summary.settledEndCents, v.summary.settledAloneCents], [2, 1, 1, 9302, 9302]);

  const level = setUp();
  await buy50(level.lab);
  level.venue.results.set(PHI, 5_000);
  level.venue.now += 60_000;
  await level.lab.pass();
  assert.deepEqual([view(level.lab).tickets[0].result, view(level.lab).tickets[0].endCents], ["level", 4651]);
});

test("lab: the history says which rule each ticket had, and what taking cash out cost in fees", async () => {
  const { lab, venue, state } = setUp();
  const line = (id: string): string => view(lab).tickets.find((t) => t.id === id)?.ruleHistory as string;
  await buy50(lab); // T1 Philadelphia: no rule
  await buy50(lab, POR); // T2 Portland: stake back the price never reaches
  await lab.setRule({ ticket: "T2", stakeBack: true, holdSec: 0 });
  await buy50(lab); // T3 Philadelphia: a rule replaced before it did anything, then stake back, which fills
  await lab.setRule({ ticket: "T3", stakeBack: true, stopLoss: 50, holdSec: 30 });
  await lab.setRule({ ticket: "T3", stakeBack: true, holdSec: 0 });
  await buy50(lab); // T4 Philadelphia: stake back or a stop loss; the stop loss fills
  await lab.setRule({ ticket: "T4", stakeBack: true, stopLoss: 50, holdSec: 0 });
  await lab.cancelRule({ ticket: "T4" });
  await lab.setRule({ ticket: "T4", stakeBack: true, stopLoss: 50, holdSec: 0 });
  await buy50(lab, POR); // T5 Portland: a stop loss with a wait, cancelled
  await lab.setRule({ ticket: "T5", stopLoss: 50, holdSec: 30 });
  await lab.cancelRule({ ticket: "T5" });
  await buy50(lab, POR); // T6 Portland: a stop loss ended by a lock by hand
  await lab.setRule({ ticket: "T6", stopLoss: 50, holdSec: 0 });
  assert.equal((await lab.lock({ ticket: "T6", option: "wide", expectCents: 0 })).status, 200);
  assert.deepEqual(["T1", "T2", "T3", "T4"].map(line), ["None", "Stake back at 66¢: watching", "Stake back at 69¢: watching", "Stake back at 69¢ or stop loss at 28¢: cancelled; then stake back at 69¢ or stop loss at 28¢: watching"]);

  // Philadelphia goes to 70 cents (T3 and T4's stake back level is 69), then to 28 (T4's stop loss would be there, but its rule is done)
  venue.now += 3000;
  venue.set(PHI, [lv(70)], [lv(71)]);
  await lab.pass();
  assert.deepEqual(["T3", "T4"].map(line), ["Stake back at 69¢: filled", "Stake back at 69¢ or stop loss at 28¢: cancelled; then stake back at 69¢ or stop loss at 28¢: stake back filled"]);
  assert.equal(view(lab).summary.settledOutFeeCents, 0, "nothing is settled yet, so no fee is counted against the difference");

  venue.results.set(PHI, 0);
  venue.results.set(POR, 10_000);
  venue.now += 60_000;
  await lab.pass();
  assert.deepEqual(["T1", "T2", "T3", "T5", "T6"].map(line), ["None", "Stake back at 66¢: not reached", "Stake back at 69¢: filled", "Stop loss at 26¢ for 30 seconds: cancelled", "Stop loss at 26¢: ended by a lock by hand"]);
  // the fees of every fill that took cash out of a settled ticket, the lock by hand with them, and no buy
  const s = state();
  const out = s.fills.filter((f) => f.kind !== "buy");
  assert.deepEqual(out.map((f) => f.kind).sort(), ["lock", "stake_back", "stake_back"]);
  // each stake back: 72.97 contracts at 70 cents, 0.07 x 72.97 x 0.70 x 0.30 = $1.0727
  assert.deepEqual(out.filter((f) => f.kind === "stake_back").map((f) => f.fee), [1_072_700, 1_072_700]);
  const fees = out.reduce((n, f) => n + f.fee, 0);
  const v = view(lab);
  assert.equal(v.summary.settledOutFeeCents, Math.round(fees / 10_000));
  assert.ok(v.summary.settledOutFeeCents > 214 && v.summary.settledOutFeeCents < 300, String(v.summary.settledOutFeeCents));

  // a stop loss the buyers take only part of, and a stake back that fires into a thin book, each then left to the result
  const part = setUp();
  await buy50(part.lab);
  await part.lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 0 });
  await buy50(part.lab, POR);
  await part.lab.setRule({ ticket: "T2", stakeBack: true, holdSec: 0 });
  part.venue.now += 3000;
  part.venue.set(PHI, [lv(28)], [lv(29)]);
  part.venue.fresh.set(PHI, { bids: [lv(27, 50), lv(20)], asks: [lv(29)] });
  part.venue.set(POR, [lv(70)], [lv(71)]);
  part.venue.fresh.set(POR, { bids: [lv(70, 10), lv(60)], asks: [lv(71)] });
  await part.lab.pass();
  const now = (id: string): string => view(part.lab).tickets.find((t) => t.id === id)?.ruleHistory as string;
  assert.deepEqual(["T1", "T2"].map(now), ["Stop loss at 28¢: filled in part", "Stake back at 66¢: watching"]);
  // both prices move away again, so neither rule acts before the result
  part.venue.set(PHI, [lv(40)], [lv(41)]);
  part.venue.set(POR, [lv(50)], [lv(51)]);
  part.venue.results.set(PHI, 10_000);
  part.venue.results.set(POR, 0);
  part.venue.now += 60_000;
  await part.lab.pass();
  assert.deepEqual(["T1", "T2"].map(now), ["Stop loss at 28¢: filled in part", "Stake back at 66¢: fired 1 time, nothing filled"]);

  const page = renderLabHtml();
  assert.ok(page.includes("t.ruleHistory") && page.includes("m.settledOutFeeCents"), "the History tab shows both");
});

test("lab: the account is on disk: a restart reads it back, and starting over keeps the old one", async () => {
  const { lab, venue, cfg, state, log } = setUp();
  await buy50(lab);
  await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 30 });
  venue.now += 3000;
  venue.set(PHI, [lv(28)], [lv(29)]);
  await lab.pass();
  assert.notEqual(state().tickets[0].rule?.ins.underSinceMs, null);
  const prices = readFileSync(join(cfg.dir, `prices-${new Date(venue.now).toISOString().slice(0, 10)}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as number[]);
  assert.deepEqual(prices[prices.length - 1], [venue.now, PHI, 2800, DEEP, 2900, DEEP]);

  // the service restarts
  const again = new Lab(cfg, { venue, now: () => venue.now });
  const v = view(again);
  assert.deepEqual([v.tickets.length, v.tickets[0].id, v.tickets[0].rule.state, v.account.balanceCents], [1, "T1", "watching", 95_000]);
  assert.equal(v.tickets[0].rule.underSince, null, "the wait starts again: what the price did while the service was down was not seen");
  assert.equal(v.tickets[0].rule.waitsAgain, 1, "and that is counted on the rule");
  assert.deepEqual(log().filter((l) => l.kind === "rule_wait_again").map((l) => [l.ticket, l.restart]), [["T1", true]]);
  venue.now += 29_000;
  await again.pass();
  assert.equal(state().fills.length, 1);
  venue.now += 15_000;
  await again.pass();
  assert.equal(state().fills.length, 1, "15 seconds of the 30");
  venue.now += 15_000;
  await again.pass();
  assert.equal(state().fills[1]?.kind, "stop_loss");

  assert.equal((await again.reset({ sure: "yes" })).status, 400);
  assert.equal(state().fills.length, 2);
  const reset = await again.reset({ sure: "start over" });
  assert.equal(reset.status, 200);
  const fresh = state();
  assert.deepEqual([fresh.cash, fresh.tickets.length, fresh.fills.length, fresh.seq], [1_000_000_000, 0, 0, 0]);
  const kept = readdirSync(cfg.dir).filter((n) => /^state-\d{8}T\d{6}Z\.json$/.test(n));
  assert.equal(kept.length, 1);
  assert.equal((JSON.parse(readFileSync(join(cfg.dir, kept[0]), "utf8")) as LabState).fills.length, 2, "the account as it stood is kept");
  assert.equal(log()[log().length - 1].kind, "reset");

  // a state file that does not read is put aside, not written over
  const broken = setUp();
  writeFileSync(join(broken.cfg.dir, "state.json"), "{ not json");
  assert.equal(view(broken.lab).tickets.length, 0);
  assert.match(String((broken.lab.health() as { lastProblem?: string }).lastProblem), /start-up/);
  const odd = setUp();
  writeFileSync(join(odd.cfg.dir, "state.json"), JSON.stringify({ v: 2, tickets: "x" }));
  assert.equal(view(odd.lab).account.balanceCents, 100_000);
  assert.equal(readdirSync(odd.cfg.dir).filter((n) => n.startsWith("state-unread-")).length, 1);
});

test("lab: old price files are let go, by age and by room; the account and the logs are not", async () => {
  const { lab, cfg, venue } = setUp({ keepDays: 30, budgetBytes: 5_000 });
  await buy50(lab);
  const day = (ago: number): string => new Date(venue.now - ago * 86_400_000).toISOString().slice(0, 10);
  for (const ago of [40, 31, 3, 2, 1]) writeFileSync(join(cfg.dir, `prices-${day(ago)}.jsonl`), "x".repeat(2_000));
  writeFileSync(join(cfg.dir, `log-${day(40)}.jsonl`), "{}\n");
  lab.prune();
  const left = readdirSync(cfg.dir).sort();
  assert.ok(!left.includes(`prices-${day(40)}.jsonl`) && !left.includes(`prices-${day(31)}.jsonl`), "past the days kept");
  assert.ok(!left.includes(`prices-${day(3)}.jsonl`), "and the oldest of the rest, to stay within the room given");
  assert.ok(left.includes(`prices-${day(1)}.jsonl`));
  assert.ok(left.includes(`log-${day(40)}.jsonl`) && left.includes("state.json"));
});

// ---------------------------------------------------------------------------
// the addresses and the page
// ---------------------------------------------------------------------------

test("lab routes: the page, the JSON, the files, and what is refused", async () => {
  const { lab, venue, cfg } = setUp();
  const server = createServer((req, res) => {
    void handleLab(lab, req, res, new URL(req.url ?? "/", "http://lab.test"));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }): Promise<Response> => fetch(`${at}${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  try {
    for (const p of ["/lab", "/api/lab/state", "/api/lab/export/fills.csv"]) assert.equal(isLabPath(p), true, p);
    for (const p of ["/", "/laboratory", "/lab/", "/api/labs", "/api/admin/lab"]) assert.equal(isLabPath(p), false, p);

    const page = await fetch(`${at}/lab`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
    const html = await page.text();
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
    assert.match(html, /Private test version/);
    assert.match(html, /paper account: no order is sent/);
    assert.ok(!/https?:\/\//.test(html), "nothing is loaded from elsewhere");

    const games = (await (await fetch(`${at}/api/lab/games`)).json()) as { ok: boolean; games: Array<Record<string, any>> };
    assert.deepEqual(games.games[0], { event: EVENT, kind: "game", league: "NBA", game: "POR Trail Blazers at PHI 76ers", startsAt: new Date(START).toISOString(), sides: [{ contract: PHI, team: "Philadelphia", bidCents: 51, askCents: 52 }, { contract: POR, team: "Portland", bidCents: 48, askCents: 49 }] });

    const quote = (await (await post("/api/lab/buy/quote", { contract: PHI, dollars: 50 })).json()) as { quote: { expect: number } };
    const bought = await post("/api/lab/buy", { contract: PHI, dollars: 50, expect: quote.quote.expect });
    assert.equal(bought.status, 201);
    assert.equal((await post("/api/lab/rule/preview", { ticket: "T1", stakeBack: true })).status, 200);
    assert.equal((await post("/api/lab/rule", { ticket: "T1", stakeBack: true, stopLoss: 50, holdSec: 30 })).status, 201);
    assert.equal((await post("/api/lab/lock", { ticket: "T1", option: "wide", expectCents: 1832 })).status, 200);
    assert.equal((await post("/api/lab/rule/cancel", { ticket: "T1" })).status, 409, "the lock by hand ended it");
    assert.equal((await post("/api/lab/pause", { on: true })).status, 200);
    const state = (await (await fetch(`${at}/api/lab/state`)).json()) as View & { ok: boolean; mode: string; venue: string };
    assert.deepEqual([state.ok, state.mode, state.venue, state.account.paused, state.tickets.length, state.fills.length], [true, "paper", "Kalshi", true, 1, 2]);
    assert.equal(((await (await fetch(`${at}/api/lab/health`)).json()) as { watching: number }).watching, 1);

    const tickets = await fetch(`${at}/api/lab/export/tickets.csv`);
    assert.match(tickets.headers.get("content-disposition") ?? "", /attachment; filename="lab-tickets\.csv"/);
    const rows = (await tickets.text()).trim().split("\n");
    assert.equal(rows.length, 2);
    assert.match(rows[0], /^ticket,kind,league,game,team,contract,bought_at,/);
    assert.match(rows[1], /^T1,game,NBA,POR Trail Blazers at PHI 76ers,Philadelphia,KXNBAGAME-26NOV23PORPHI-PHI,/);
    const fills = (await (await fetch(`${at}/api/lab/export/fills.csv`)).text()).trim().split("\n");
    assert.deepEqual(fills.slice(1).map((r) => r.split(",").slice(0, 2).concat(r.split(",")[3])), [["F1", "T1", "buy"], ["F2", "T1", "lock"]]);
    assert.match(fills[1], /,93\.02,52,52,48\.3704,1\.6253,-49\.9957,/);
    const gaps = await fetch(`${at}/api/lab/export/gaps.csv`);
    assert.match(gaps.headers.get("content-disposition") ?? "", /attachment; filename="lab-gaps\.csv"/);
    assert.equal(await gaps.text(), "at,kind,until,seconds,why,readings_missed,too_many_answers,read_refused,tickets_open,ticket,tag,team,rule,bid_before_c,bid_after_c,level_passed,wait,then_filled_c\n", "no gap yet: the heading alone");
    assert.ok(html.includes("/api/lab/export/gaps.csv") && html.includes("S.gaps"), "the Data tab links the file and shows its count");

    const day = new Date(venue.now).toISOString().slice(0, 10);
    assert.deepEqual((await (await fetch(`${at}/api/lab/export/days`)).json()) as unknown, { ok: true, log: [day], prices: [] });
    const logFile = await fetch(`${at}/api/lab/export/log.jsonl?day=${day}`);
    assert.equal(logFile.status, 200);
    assert.deepEqual((await logFile.text()).trim().split("\n").map((l) => (JSON.parse(l) as { kind: string }).kind), ["buy", "rule_set", "lock", "rule_end", "pause"]);
    writeFileSync(join(cfg.dir, "..", "outside.jsonl"), "secret\n");
    for (const bad of ["", "2026-11-23", "../outside", "..%2Foutside", "2026-11-24/../../x", "state"]) assert.equal((await fetch(`${at}/api/lab/export/log.jsonl?day=${bad}`)).status, 404, bad);
    assert.equal((await fetch(`${at}/api/lab/export/prices.jsonl?day=${day}`)).status, 404, "no ticket's price has been read by the loop yet");

    assert.equal((await post("/api/lab/buy", { contract: PHI, dollars: 50, expect: 1 }, { "content-type": "text/plain" })).status, 415, "a form or plain post from another page is not read");
    assert.equal((await post("/api/lab/buy", { contract: PHI, dollars: 50, expect: 1 }, { "content-type": "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await post("/api/lab/buy", "{ not json")).status, 400);
    assert.equal((await post("/api/lab/buy", "[1]")).status, 400);
    assert.equal((await post("/api/lab/buy", { pad: "x".repeat(5000) })).status, 413);
    assert.equal((await post("/api/lab/nothing", {})).status, 404);
    assert.equal((await fetch(`${at}/api/lab/nothing`)).status, 404);
    assert.equal((await fetch(`${at}/api/lab/buy`)).status, 404, "a read never buys");
    assert.equal((await fetch(`${at}/api/lab/reset`, { method: "DELETE" })).status, 405);
    assert.equal((await post("/api/lab/reset", { sure: "start over" })).status, 200);
    assert.equal(existsSync(join(cfg.dir, "state.json")), true);

    venue.down = true;
    const noGames = await fetch(`${at}/api/lab/games`);
    assert.equal(noGames.status === 200 || noGames.status === 502, true, "the list read a moment ago, or a plain refusal");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("lab page: it carries no figure of its own and no way out", () => {
  const html = renderLabHtml();
  assert.ok(html.length > 5_000);
  assert.ok(!/\$\d/.test(html.replace(/<script>[\s\S]*<\/script>/, "")), "no amount is written into the page: every one comes from the service");
  assert.ok(!/<script[^>]+src=|<link[^>]+href=|@import|url\(/i.test(html), "no script, style or font from elsewhere");
  // the script's strings are single-quoted and the page is one template: a backtick or a dollar-brace would mean a figure built here
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
  assert.ok(script.length > 3_000);
  assert.ok(!script.includes("`") && !script.includes("${"));
  for (const path of script.match(/\/api\/lab\/[a-z/.]+/g) ?? []) assert.equal(isLabPath(path), true, path);
  assert.doesNotThrow(() => new Function(script), "the script parses");
});
