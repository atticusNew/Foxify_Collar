/**
 * THE PRIVATE TEST VERSION, crypto contracts and combos (src/eventCollar/lab), on a venue this
 * test controls. Every expected figure is worked out here by plain arithmetic from the books
 * given, not by the functions under test.
 *
 * Units as in eventCollarLab.test.ts: a quantity is hundredths of a contract, a price is
 * hundredths of a cent, money is micro-dollars. Kalshi's fee on an order is
 * 0.07 x contracts x price x (1 - price), up to $0.000001, and the balance moves by whole
 * $0.0001 steps, rounded against the member.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { COMBO_MARKUP, Lab, comboPrice, labConfigFromEnv, lastLeg, type LabConfig, type LabLeg } from "../src/eventCollar/lab/lab";
import { flipBook, type Book, type Level } from "../src/eventCollar/lab/labBook";
import { COMBO_SERIES, CRYPTO_PER_EVENT, KalshiLabVenue, NO_SUFFIX, cryptoOf, isCrypto, seriesOf, tickerOf, validKey, type LabGame, type LabMarket, type LabVenue } from "../src/eventCollar/lab/labKalshi";
import { handleLab, isLabPath } from "../src/eventCollar/lab/labRoutes";
import { renderLabHtml } from "../src/eventCollar/lab/labHtml";

const THETA = 0.07;
const T0 = Date.parse("2026-11-24T01:00:00Z");
const HOUR = 3_600_000;
const DEEP = 10_000_000;
const lv = (cents: number, contracts = DEEP / 100): Level => ({ price: Math.round(cents * 100), qty: Math.round(contracts * 100) });

// three games in two leagues
const E1 = "KXNBAGAME-26NOV23PORPHI";
const E2 = "KXNBAGAME-26NOV23BOSNYK";
const E3 = "KXNHLGAME-26NOV23TORMTL";
const PHI = `${E1}-PHI`;
const POR = `${E1}-POR`;
const BOS = `${E2}-BOS`;
const NYK = `${E2}-NYK`;
const TOR = `${E3}-TOR`;
const MTL = `${E3}-MTL`;
const START3 = T0 + 2 * HOUR;

// one Bitcoin contract: at or above $63,000 at 5 PM New York time
const BTC = "KXBTCD-26NOV2417-T62999.99";
const BTC_NO = `${BTC}${NO_SUFFIX}`;
const BTC_CLOSE = Date.parse("2026-11-24T22:00:00Z");

/** the fee on one order at one price, micro-dollars, as Kalshi rounds it */
const feeOf = (cents: number, qty: number): number => Math.ceil(THETA * (qty / 100) * (cents / 100) * (1 - cents / 100) * 1e6 - 1e-6);
/** what a lock of `qty` at `cents` returns: the fills less the fee, in whole $0.0001 steps, down */
const locks = (cents: number, qty: number): number => Math.floor((qty * cents * 100 - feeOf(cents, qty)) / 100) * 100;

// ---------------------------------------------------------------------------
// Kalshi's answers
// ---------------------------------------------------------------------------

test("lab venue: the names it will read are a game's contract, or either side of a listed crypto market", () => {
  for (const ok of [PHI, BTC, BTC_NO, "KXETH15M-26NOV232200-00", "KXETH15M-26NOV232200-00_NO"]) assert.equal(validKey(ok), true, ok);
  // a game has a market for each club: its No side is not a ticket here
  for (const bad of [`${PHI}_NO`, `${BTC_NO}_NO`, "KXSOLD-26NOV2417-T199.99", "KXBTCD-26NOV2417-T62999.99/../x", "KXBTCD-26NOV2417-T1?x=1", "../portfolio/orders", "", "KXMVECROSSCATEGORY-S2026-ABC"]) assert.equal(validKey(bad), false, bad);
  assert.equal(tickerOf(BTC_NO), BTC);
  assert.equal(tickerOf(BTC), BTC);
  assert.equal(seriesOf(BTC_NO), "KXBTCD");
  assert.equal(isCrypto(BTC_NO), true);
  assert.equal(isCrypto(PHI), false);
});

test("lab book: the No side is the same book turned over", () => {
  const yes: Book = { t: 9, bids: [lv(59, 10), lv(58, 5)], asks: [lv(60, 7), lv(62, 3)] };
  // a buyer of Yes at 59 is an offer of No at 41; an offer of Yes at 60 is a buyer of No at 40
  assert.deepEqual(flipBook(yes), { t: 9, bids: [lv(40, 7), lv(38, 3)], asks: [lv(41, 10), lv(42, 5)] });
  assert.deepEqual(flipBook(flipBook(yes)), yes);
});

const coin = (ticker: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  ticker,
  event_ticker: ticker.slice(0, ticker.lastIndexOf("-")),
  status: "active",
  result: "",
  strike_type: "greater",
  floor_strike: Number(ticker.slice(ticker.lastIndexOf("-T") + 2)),
  yes_bid_dollars: "0.5900",
  yes_ask_dollars: "0.6000",
  close_time: "2026-11-24T22:00:00Z",
  ...more,
});

test("lab venue: the crypto contracts listed are the ones that can be bought and ruled on now", () => {
  const up = { ticker: "KXBTC15M-26NOV232015-15", event_ticker: "KXBTC15M-26NOV232015", status: "active", result: "", strike_type: "greater_or_equal", floor_strike: 60247.07, yes_bid_dollars: "0.4400", yes_ask_dollars: "0.4600", close_time: "2026-11-24T01:15:00Z" };
  const list = cryptoOf(
    [
      coin(BTC),
      coin("KXBTCD-26NOV2417-T70749.99", { yes_bid_dollars: "0.0000", yes_ask_dollars: "0.0100" }), // no buyer
      coin("KXBTCD-26NOV2417-T55999.99", { yes_bid_dollars: "0.9600", yes_ask_dollars: "0.9700" }), // over 95 cents
      coin("KXBTCD-26NOV2417-T63999.99", { status: "closed" }),
      coin("KXBTCD-26NOV2417-T64999.99", { floor_strike: null }), // no price to say
      coin("KXBTCD-26NOV2401-T62999.99", { close_time: "2026-11-24T01:00:30Z" }), // in its last minute
      coin("KXBTCD-26NOV2617-T62999.99", { close_time: "2026-11-26T22:00:00Z" }), // further off than a rule lives
      coin("KXSOLD-26NOV2417-T199.99"), // not a series listed
      up,
    ],
    T0,
  );
  assert.deepEqual(list, [
    // soonest to close first
    { event: "KXBTC15M-26NOV232015", series: "KXBTC15M", league: "BTC", label: "Bitcoin, 15 minutes", startMs: null, aboutMs: Date.parse("2026-11-24T01:15:00Z"), closeMs: Date.parse("2026-11-24T01:15:00Z"), sides: [{ contract: "KXBTC15M-26NOV232015-15", team: "Up from $60,247.07", bid: 4400, ask: 4600 }, { contract: "KXBTC15M-26NOV232015-15_NO", team: "Down from $60,247.07", bid: 5400, ask: 5600 }] },
    // "greater than $62,999.99" is said as Kalshi says it; the No side is priced at 100 less the Yes side
    { event: "KXBTCD-26NOV2417", series: "KXBTCD", league: "BTC", label: "Bitcoin price", startMs: null, aboutMs: BTC_CLOSE, closeMs: BTC_CLOSE, sides: [{ contract: BTC, team: "$63,000 or above", bid: 5900, ask: 6000 }, { contract: BTC_NO, team: "Under $63,000", bid: 4000, ask: 4100 }] },
  ]);

  // of a long ladder of prices, the ones nearest to even are kept
  const ladder = Array.from({ length: 30 }, (_, i) => coin(`KXETHD-26NOV2417-T${1000 + i * 10 - 0.01}`, { yes_bid_dollars: (0.92 - i * 0.03).toFixed(4), yes_ask_dollars: (0.94 - i * 0.03).toFixed(4) }));
  const kept = cryptoOf(ladder, T0);
  assert.equal(kept.length, CRYPTO_PER_EVENT);
  // the twelfth step down is 56 to 58 cents and the seventeenth 41 to 43: the six around 50
  for (const g of kept) assert.ok(g.sides[0].bid >= 4100 && g.sides[0].ask <= 5800, `${g.sides[0].team} ${g.sides[0].bid}`);
  assert.deepEqual(kept.map((g) => g.sides[0].team).slice(0, 2), ["$1,120 or above", "$1,130 or above"], "in the order of the ladder");
});

test("lab venue: a No side is read from its market, once, and its result is the other one", async () => {
  const asked: Array<{ url: string; method: string }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), method: init?.method ?? "GET" });
    const u = new URL(String(url));
    const book = { yes_dollars: [["0.5900", "10"]], no_dollars: [["0.4000", "7"]] };
    const body = u.pathname.endsWith("/markets/orderbooks")
      ? { orderbooks: u.searchParams.getAll("tickers").map((ticker) => ({ ticker, orderbook_fp: book })) }
      : u.pathname.endsWith("/orderbook")
        ? { orderbook_fp: book }
        : u.pathname.includes("/series/")
          ? { series: { fee_type: "quadratic_with_combo_maker_fees", fee_multiplier: 1 } }
          : u.searchParams.has("series_ticker")
            ? { markets: u.searchParams.get("series_ticker") === "KXBTCD" ? [coin(BTC)] : [] }
            : { markets: [coin(BTC, { status: "finalized", result: "yes", settlement_value_dollars: "1.0000" })] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const v = new KalshiLabVenue({ fetchImpl, base: "https://kalshi.test/trade-api/v2", now: () => T0 });

  const books = await v.books([BTC, BTC_NO, BTC_NO, "KXSOLD-26NOV2417-T1"]);
  assert.equal(asked[0].url, `https://kalshi.test/trade-api/v2/markets/orderbooks?tickers=${BTC}`, "the market is asked for once, by its own name");
  assert.deepEqual(books.get(BTC), { t: T0, bids: [lv(59, 10)], asks: [lv(60, 7)] });
  assert.deepEqual(books.get(BTC_NO), { t: T0, bids: [lv(40, 7)], asks: [lv(41, 10)] });
  assert.deepEqual((await v.book(BTC_NO))?.asks, [lv(41, 10)]);
  assert.equal(asked[1].url, `https://kalshi.test/trade-api/v2/markets/${BTC}/orderbook`);
  const settled = await v.markets([BTC, BTC_NO]);
  assert.equal(settled.get(BTC)?.settle, 10_000);
  assert.equal(settled.get(BTC_NO)?.settle, 0, "Yes was paid, so No was not");
  assert.equal((await v.crypto(["KXBTCD", "KXETHD", "portfolio/orders"])).length, 1);
  assert.equal(await v.theta(COMBO_SERIES), 0.07, "the combo series' own fee");
  for (const a of asked) {
    assert.equal(a.method, "GET", a.url);
    assert.ok(a.url.startsWith("https://kalshi.test/trade-api/v2/"), a.url);
    assert.ok(!/_NO|portfolio/.test(a.url), `only names Kalshi has are sent: ${a.url}`);
  }
});

// ---------------------------------------------------------------------------
// the account, on a venue the test controls
// ---------------------------------------------------------------------------

const GAMES: LabGame[] = [
  { event: E1, series: "KXNBAGAME", league: "NBA", label: "POR at PHI", startMs: T0 - HOUR, aboutMs: T0 + 2 * HOUR, sides: [{ contract: PHI, team: "Philadelphia", bid: 5100, ask: 5200 }, { contract: POR, team: "Portland", bid: 4800, ask: 4900 }] },
  { event: E2, series: "KXNBAGAME", league: "NBA", label: "BOS at NYK", startMs: T0 - HOUR, aboutMs: T0 + 2 * HOUR, sides: [{ contract: BOS, team: "Boston", bid: 5900, ask: 6000 }, { contract: NYK, team: "New York", bid: 4000, ask: 4100 }] },
  { event: E3, series: "KXNHLGAME", league: "NHL", label: "TOR at MTL", startMs: START3, aboutMs: START3 + 3 * HOUR, sides: [{ contract: TOR, team: "Toronto", bid: 4900, ask: 5000 }, { contract: MTL, team: "Montreal", bid: 5000, ask: 5100 }] },
];
const COINS: LabGame[] = [{ event: "KXBTCD-26NOV2417", series: "KXBTCD", league: "BTC", label: "Bitcoin price", startMs: null, aboutMs: BTC_CLOSE, closeMs: BTC_CLOSE, sides: [{ contract: BTC, team: "$63,000 or above", bid: 5900, ask: 6000 }, { contract: BTC_NO, team: "Under $63,000", bid: 4000, ask: 4100 }] }];

class FakeVenue implements LabVenue {
  readonly name = "Kalshi";
  now = T0;
  seen = new Map<string, Omit<Book, "t">>();
  fresh = new Map<string, Omit<Book, "t"> | null>();
  results = new Map<string, number>();
  cryptoDown = false;
  calls = { books: 0, book: 0, markets: 0 };
  asked: string[] = [];

  set(contract: string, bids: Level[], asks: Level[] = []): void {
    this.seen.set(contract, { bids, asks });
    this.fresh.delete(contract);
  }
  async games(): Promise<LabGame[]> {
    return GAMES;
  }
  async crypto(): Promise<LabGame[]> {
    if (this.cryptoDown) throw new Error("down");
    return COINS;
  }
  async start(event: string): Promise<{ startMs: number; title: string } | null> {
    const g = GAMES.find((x) => x.event === event);
    return g && g.startMs !== null ? { startMs: g.startMs, title: g.label } : null;
  }
  async books(contracts: readonly string[]): Promise<Map<string, Book>> {
    this.calls.books += 1;
    this.asked.push(...contracts);
    const out = new Map<string, Book>();
    for (const c of contracts) {
      const b = this.seen.get(c);
      if (b) out.set(c, { t: this.now, ...b });
    }
    return out;
  }
  async book(contract: string): Promise<Book | null> {
    this.calls.book += 1;
    const b = this.fresh.has(contract) ? this.fresh.get(contract) : this.seen.get(contract);
    return b ? { t: this.now, ...b } : null;
  }
  async markets(contracts: readonly string[]): Promise<Map<string, LabMarket>> {
    this.calls.markets += 1;
    return new Map(contracts.map((c) => [c, { contract: c, event: c.slice(0, c.lastIndexOf("-")), team: c, status: this.results.has(c) ? "finalized" : "active", settle: this.results.get(c) ?? null }]));
  }
  async theta(): Promise<number> {
    return THETA;
  }
  health(): Record<string, unknown> {
    return { venue: this.name };
  }
}

function setUp(over: Partial<LabConfig> = {}): { lab: Lab; venue: FakeVenue; cfg: LabConfig; log: () => Array<Record<string, any>> } {
  const dir = mkdtempSync(join(tmpdir(), "event-lab-combos-"));
  const cfg = { ...labConfigFromEnv({}, dir), ...over };
  const venue = new FakeVenue();
  for (const g of GAMES) for (const s of g.sides) venue.set(s.contract, [lv(s.bid / 100)], [lv(s.ask / 100)]);
  const yes: Book = { t: 0, bids: [lv(59)], asks: [lv(60)] };
  venue.set(BTC, yes.bids, yes.asks);
  const no = flipBook(yes);
  venue.set(BTC_NO, no.bids, no.asks);
  const lab = new Lab(cfg, { venue, now: () => venue.now });
  const log = (): Array<Record<string, any>> =>
    readdirSync(cfg.dir)
      .filter((n) => n.startsWith("log-"))
      .sort()
      .flatMap((n) => readFileSync(join(cfg.dir, n), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>));
  return { lab, venue, cfg, log };
}

type View = { account: { balanceCents: number; heldCents: number }; tickets: Array<Record<string, any>>; fills: Array<Record<string, any>>; summary: Record<string, number> };
const view = (lab: Lab): View => lab.view() as unknown as View;
const ticket = (lab: Lab, id: string): Record<string, any> => view(lab).tickets.find((t) => t.id === id)!;
/** the paper balance to the $0.0001, from the log's last line that carries it */
const cash = (log: () => Array<Record<string, any>>): number => [...log()].reverse().find((l) => typeof l.cashAfter === "number")!.cashAfter as number;

/** a turn of the loop, and the results read with it */
async function turn(lab: Lab, venue: FakeVenue, ms = 31_000): Promise<void> {
  venue.now += ms;
  await lab.pass();
}

// ---------------------------------------------------------------------------
// crypto
// ---------------------------------------------------------------------------

test("lab settings: the crypto series listed", () => {
  assert.deepEqual(labConfigFromEnv({}, "/x").crypto, ["KXBTC15M", "KXBTCD", "KXETH15M", "KXETHD"]);
  assert.deepEqual(labConfigFromEnv({ EVENT_X_LAB_CRYPTO: "kxbtcd, portfolio/orders, KXSOLD, KXBTCD" }, "/x").crypto, ["KXBTCD"]);
  for (const off of ["off", "none", "0", "no", "false"]) assert.deepEqual(labConfigFromEnv({ EVENT_X_LAB_CRYPTO: off }, "/x").crypto, [], off);
  assert.deepEqual(labConfigFromEnv({ EVENT_X_LAB_CRYPTO: "KXSOLD" }, "/x").crypto.length, 4, "nothing that reads: the default");
});

test("lab crypto: the No side is a ticket of its own: bought, ruled on from the moment it is set, and settled the other way", async () => {
  const { lab, venue, log } = setUp();
  const board = await lab.board();
  assert.deepEqual(board.games.map((g) => g.league), ["NBA", "NBA", "NHL", "BTC"], "the games, then the crypto contracts");

  // $50 of "Under $63,000" at 41 cents: 117.11 x 0.41 = 48.0151, fee 0.07 x 117.11 x 0.41 x 0.59 = 1.983005 -> $49.9982
  const q = await lab.quoteBuy({ contract: BTC_NO, dollars: 50 });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const quote = q.body.quote as Record<string, any>;
  assert.deepEqual({ team: quote.team, game: quote.game, winWords: quote.winWords, expect: quote.expect, avgPriceCents: quote.avgPriceCents, costCents: quote.costCents, paysCents: quote.paysCents }, { team: "Under $63,000", game: "Bitcoin price", winWords: "if it settles under $63,000", expect: 11_711, avgPriceCents: 41, costCents: 5000, paysCents: 11_711 });
  const b = await lab.buy({ contract: BTC_NO, dollars: 50, expect: quote.expect });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(cash(log), 1_000_000_000 - 49_998_200);
  const tk = ticket(lab, "T1");
  assert.deepEqual(
    { kind: tk.kind, title: tk.title, win: tk.win, lose: tk.lose, league: tk.league, closesAt: tk.closesAt, startsAt: tk.startsAt, inPlay: tk.inPlay, contracts: tk.contracts, bidCents: tk.bidCents },
    { kind: "crypto", title: "Bitcoin price: Under $63,000", win: "If it settles under $63,000", lose: "If it does not", league: "BTC", closesAt: new Date(BTC_CLOSE).toISOString(), startsAt: null, inPlay: false, contracts: 117.11, bidCents: 40 },
  );
  assert.ok(tk.locks.length >= 4, "it locks by hand like any ticket");

  // no scheduled start: the rule's prices count from the moment it is set
  const set = await lab.setRule({ ticket: "T1", stakeBack: true, stopLoss: 50, holdSec: 0 });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const rule = ticket(lab, "T1").rule;
  assert.equal(rule.countsFrom, undefined);
  assert.ok(rule.stakeBack.atCents > 41 && rule.stopLoss.atCents < 41);

  // Bitcoin falls: buyers of "Under" pay 70 cents. Stake back fills on the next reading.
  venue.set(BTC_NO, [lv(70)], [lv(71)]);
  await turn(lab, venue, 3000);
  const after = ticket(lab, "T1");
  assert.equal(after.rule.state, "done");
  const f = view(lab).fills[0];
  assert.equal(f.kind, "stake_back");
  // the fewest at 70 cents that return the $49.9982 at risk, up to the cent ($50.00): 72.97 contracts leave $50.0063
  assert.equal(f.contracts, 72.97);
  assert.equal(locks(70, 7297), 50_006_300);
  assert.ok(locks(70, 7296) < 50_000_000);
  assert.equal(cash(log), 1_000_000_000 - 49_998_200 + 50_006_300);
  assert.equal(f.heldCents, undefined, "a single ticket's lock sets nothing aside");

  // it settles under $63,000: the Yes market is paid nothing, so this side is paid $1
  venue.results.set(BTC_NO, 10_000);
  await turn(lab, venue);
  const done = ticket(lab, "T1");
  assert.deepEqual({ state: done.state, result: done.result, payoutCents: done.payoutCents }, { state: "settled", result: "won", payoutCents: 11_711 - 7297 });
  assert.equal(cash(log), 1_000_000_000 - 49_998_200 + 50_006_300 + (11_711 - 7297) * 10_000);
});

test("lab crypto: a rule on a contract that closes ends with it, in its own words; a contract off the board is refused", async () => {
  const { lab, venue } = setUp();
  const q = await lab.quoteBuy({ contract: BTC, dollars: 50 });
  await lab.buy({ contract: BTC, dollars: 50, expect: (q.body.quote as { expect: number }).expect });
  assert.equal((await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 0 })).status, 201);
  venue.results.set(BTC, 0);
  await turn(lab, venue);
  const tk = ticket(lab, "T1");
  assert.equal(tk.result, "lost");
  assert.equal(tk.rule.why, "the contract has closed");

  const gone = await lab.quoteBuy({ contract: "KXBTCD-26NOV2417-T99999.99", dollars: 50 });
  assert.equal(gone.status, 404);
  assert.match(String(gone.body.error), /not on the board now: it may have closed, or its price has moved away from the ones listed/);
  for (const bad of [`${PHI}_NO`, "KXSOLD-26NOV2417-T199.99", "../portfolio/orders"]) assert.equal((await lab.quoteBuy({ contract: bad, dollars: 50 })).status, 400, bad);

  // Kalshi's crypto list not answering takes the crypto off the board and leaves the games
  const down = setUp();
  down.venue.cryptoDown = true;
  const board = await down.lab.board();
  assert.deepEqual({ n: board.games.length, cryptoDown: board.cryptoDown }, { n: 3, cryptoDown: true });
  assert.equal((await down.lab.quoteBuy({ contract: BTC, dollars: 50 })).status, 502);
  // and off by setting
  const off = setUp({ crypto: [] });
  assert.deepEqual((await off.lab.board()).games.length, 3);
});

// ---------------------------------------------------------------------------
// combos
// ---------------------------------------------------------------------------

const PICKS = [PHI, BOS, TOR];

async function buyCombo(lab: Lab, picks: string[] = PICKS, dollars = 50): Promise<Record<string, any>> {
  const q = await lab.quoteCombo({ picks, dollars });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const b = await lab.buyCombo({ picks, dollars, expect: (q.body.quote as { expect: number }).expect });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  return b.body.ticket as Record<string, any>;
}

test("lab combo: the price is the picks' offers multiplied together, times what Kalshi's combos were measured to cost", () => {
  assert.equal(COMBO_MARKUP, 1.01);
  // 52 x 60 x 50 cents = 15.60 cents; x 1.01 = 15.756 -> 15.76, rounded up
  assert.equal(comboPrice([5200, 6000, 5000]), 1576);
  // 52 x 49 = 25.48; x 1.01 = 25.7348 -> 25.74
  assert.equal(comboPrice([5200, 4900]), 2574);
  assert.equal(comboPrice([5000, 5000]), 2525, "a product that lands on a price is not pushed up");

  const leg = (state: LabLeg["state"]): LabLeg => ({ contract: PHI, event: E1, series: "KXNBAGAME", league: "NBA", team: "x", game: "x", startMs: null, theta: THETA, ask: 5000, state });
  const open = leg("open");
  assert.equal(lastLeg({ legs: [leg("won"), open, leg("won")] }), open);
  assert.equal(lastLeg({ legs: [leg("won"), leg("open"), leg("open")] }), null, "two still to play");
  assert.equal(lastLeg({ legs: [leg("lost"), leg("open")] }), null, "a pick lost: nothing left to lock");
  assert.equal(lastLeg({ legs: [leg("part"), leg("open")] }), null, "a pick settled in part: no single game is left");
  assert.equal(lastLeg({ legs: [leg("won"), leg("won")] }), null);
  assert.equal(lastLeg({}), null, "not a combo");
});

test("lab combo: bought at the estimated price; what is not a combo here is refused", async () => {
  const { lab, venue, log } = setUp();
  const q = await lab.quoteCombo({ picks: PICKS, dollars: 50 });
  // $50 at 15.76 cents: 299.59 x 0.1576 = 47.215384, fee 0.07 x 299.59 x 0.1576 x 0.8424 = 2.784216 -> $49.9996; one hundredth more is $50.0013
  const quote = q.body.quote as Record<string, any>;
  assert.deepEqual(
    { contracts: quote.contracts, expect: quote.expect, priceCents: quote.priceCents, productCents: quote.productCents, markup: quote.markup, costCents: quote.costCents, feeCents: quote.feeCents, paysCents: quote.paysCents, picks: quote.picks.map((p: { team: string; askCents: number }) => [p.team, p.askCents]) },
    { contracts: 299.59, expect: 29_959, priceCents: 15.76, productCents: 15.6, markup: 1.01, costCents: 5000, feeCents: 278.42, paysCents: 29_959, picks: [["Philadelphia", 52], ["Boston", 60], ["Toronto", 50]] },
  );
  assert.equal(view(lab).tickets.length, 0, "a quote changes nothing");

  const tk = await buyCombo(lab);
  assert.equal(cash(log), 1_000_000_000 - 49_999_600);
  assert.deepEqual(
    { kind: tk.kind, title: tk.title, game: tk.game, win: tk.win, lose: tk.lose, contracts: tk.contracts, priceCents: tk.priceCents, costCents: tk.costCents, ifWinCents: tk.ifWinCents, lastLeg: tk.lastLeg, bidCents: tk.bidCents, locks: tk.locks, lockNote: tk.lockNote },
    { kind: "combo", title: "Combo: 3 picks", game: "Philadelphia + Boston + Toronto", win: "If every pick wins", lose: "If a pick loses", contracts: 299.59, priceCents: 15.76, costCents: 5000, ifWinCents: 29_959, lastLeg: null, bidCents: null, locks: [], lockNote: "Lock in opens on the last leg: when one pick is left and the others have won. 3 of 3 have no result yet." },
  );
  assert.deepEqual(tk.picks.map((p: { team: string; state: string }) => [p.team, p.state]), [["Philadelphia", "open"], ["Boston", "open"], ["Toronto", "open"]]);
  const bought = log().find((l) => l.kind === "buy")!;
  assert.deepEqual({ combo: bought.combo, estimate: bought.estimate, markup: bought.markup }, { combo: true, estimate: true, markup: 1.01 }, "the record says the price was an estimate");

  // with more than one pick to play there is no market for it: no book is read and no lock is taken
  venue.calls.books = 0;
  await turn(lab, venue, 3000);
  assert.equal(venue.calls.books, 0);
  const early = await lab.lock({ ticket: "T1", option: "all", expectCents: 0 });
  assert.equal(early.status, 409);
  assert.match(String(early.body.error), /opens on the last leg/);

  const refused: Array<[unknown, number, RegExp]> = [
    [[PHI], 400, /2 to 5 game winners/],
    [[PHI, BOS, TOR, PHI, BOS, TOR], 400, /2 to 5 game winners/],
    ["PHI", 400, /2 to 5 game winners/],
    [[PHI, POR], 400, /one pick from a game/],
    [[PHI, PHI], 400, /one pick from a game/],
    [[PHI, BTC], 400, /takes no crypto contract/],
    [[PHI, "KXNBAGAME-26NOV23AAABBB-AAA"], 404, /not on the board/],
  ];
  for (const [picks, status, words] of refused) {
    const r = await lab.quoteCombo({ picks, dollars: 50 });
    assert.equal(r.status, status, JSON.stringify(picks));
    assert.match(String(r.body.error), words);
  }
  assert.equal((await lab.quoteCombo({ picks: PICKS, dollars: 0.5 })).status, 400);
  assert.equal((await lab.buyCombo({ picks: PICKS, dollars: 50, expect: 30_000 })).status, 409, "fewer contracts than the quote showed: nothing is bought");
  // an offer gone from one pick: no price to give
  venue.set(TOR, [lv(49)], []);
  assert.match(String((await lab.quoteCombo({ picks: PICKS, dollars: 50 })).body.error), /no offer on Toronto/);
  // picks so short together that a contract is under a cent
  venue.set(TOR, [lv(1)], [lv(2)]);
  venue.set(BOS, [lv(1)], [lv(2)]);
  assert.match(String((await lab.quoteCombo({ picks: PICKS, dollars: 50 })).body.error), /priced from 1¢ to 90¢/);
  assert.equal(view(lab).tickets.length, 1);
});

test("lab combo: on the last leg it locks through the last game: the cash is set aside and comes back at the result", async () => {
  const { lab, venue, log } = setUp();
  await buyCombo(lab);
  const afterBuy = 1_000_000_000 - 49_999_600;

  // one pick in: two still to play, nothing to lock
  venue.results.set(PHI, 10_000);
  await turn(lab, venue);
  let tk = ticket(lab, "T1");
  assert.deepEqual(tk.picks.map((p: { state: string }) => p.state), ["won", "open", "open"]);
  assert.equal(tk.lastLeg, null);
  assert.match(tk.lockNote, /2 of 3 have no result yet/);

  // the second in: Toronto is the last leg, before its game has started
  venue.results.set(BOS, 10_000);
  await turn(lab, venue);
  await turn(lab, venue, 3000);
  tk = ticket(lab, "T1");
  assert.deepEqual({ lastLeg: tk.lastLeg, contract: tk.contract, win: tk.win, lose: tk.lose, bidCents: tk.bidCents, inPlay: tk.inPlay, startsAt: tk.startsAt }, { lastLeg: { team: "Toronto", game: "TOR at MTL" }, contract: TOR, win: "If Toronto win", lose: "If Toronto lose", bidCents: 49, inPlay: false, startsAt: new Date(START3).toISOString() });
  assert.ok(venue.asked.includes(TOR), "from here the last pick's book is read");
  assert.equal(log().filter((l) => l.kind === "last_leg").length, 1);

  // The locks are the single ticket's, at Toronto's buyers (49 cents). Stake back: the fewest
  // contracts that return the $50.00 at risk: 105.82 x 0.49 = 51.8518, fee 1.8512 -> $50.0006.
  // Bought on the other side at 51 cents they cost 105.82 - 50.0006 = $55.8194 until the result.
  assert.equal(locks(49, 10_582), 50_000_600);
  assert.ok(locks(49, 10_581) < 50_000_000);
  const back = tk.locks.find((o: { id: string }) => o.id === "back");
  assert.deepEqual({ contracts: back.contracts, rides: back.rides, takesCents: back.takesCents, asideCents: back.asideCents, ifLoseCents: back.ifLoseCents, ifWinCents: back.ifWinCents }, { contracts: 105.82, rides: 193.77, takesCents: 5000, asideCents: 5582, ifLoseCents: 5000, ifWinCents: 5000 + 19_377 });
  const whole = tk.locks.find((o: { id: string }) => o.id === "all");
  // all 299.59 at 49 cents: 146.7991 - 5.2408 (the fee, with the balance's rounding) = $141.5583, and 299.59 - 141.5583 = $158.0317 set aside
  assert.deepEqual({ takesCents: whole.takesCents, asideCents: whole.asideCents }, { takesCents: 14_155, asideCents: 15_804 });

  const r = await lab.lock({ ticket: "T1", option: "back", expectCents: back.takesCents });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fill = r.body.fill as Record<string, any>;
  assert.deepEqual({ kind: fill.kind, contracts: fill.contracts, priceCents: fill.priceCents, lockedCents: fill.lockedCents, heldCents: fill.heldCents, cashCents: fill.cashCents }, { kind: "lock", contracts: 105.82, priceCents: 49, lockedCents: 5000, heldCents: 10_582, cashCents: -5582 });
  assert.equal(cash(log), afterBuy - (105_820_000 - 50_000_600), "the balance pays for the other side now");
  assert.equal(view(lab).account.heldCents, 10_582);
  tk = ticket(lab, "T1");
  assert.deepEqual({ contracts: tk.contracts, backCents: tk.backCents, atRiskCents: tk.atRiskCents, heldCents: tk.heldCents, ifWinCents: tk.ifWinCents }, { contracts: 193.77, backCents: 5000, atRiskCents: 0, heldCents: 10_582, ifWinCents: 5000 + 19_377 });

  // Toronto win: the 193.77 still riding pay $1 each, and the $105.82 set aside comes back
  venue.results.set(TOR, 10_000);
  await turn(lab, venue);
  tk = ticket(lab, "T1");
  assert.deepEqual({ state: tk.state, result: tk.result, payoutCents: tk.payoutCents, endCents: tk.endCents, aloneCents: tk.aloneCents }, { state: "settled", result: "won", payoutCents: 19_377, endCents: 5000 + 19_377, aloneCents: 29_959 });
  assert.equal(cash(log), afterBuy + 50_000_600 + 193_770_000, "in the end the balance moved by what was locked and what rode, as on a single ticket");
  assert.equal(view(lab).account.heldCents, 0);
  assert.equal(log().find((l) => l.kind === "settle")!.freed, 105_820_000);
});

test("lab combo: the last pick loses after a lock: what was locked is kept", async () => {
  const { lab, venue, log } = setUp();
  await buyCombo(lab);
  venue.results.set(PHI, 10_000);
  venue.results.set(BOS, 10_000);
  await turn(lab, venue);
  await turn(lab, venue, 3000);
  const back = ticket(lab, "T1").locks.find((o: { id: string }) => o.id === "back");
  assert.equal((await lab.lock({ ticket: "T1", option: "back", expectCents: back.takesCents })).status, 200);
  venue.results.set(TOR, 0);
  await turn(lab, venue);
  const tk = ticket(lab, "T1");
  assert.deepEqual({ result: tk.result, payoutCents: tk.payoutCents, endCents: tk.endCents, aloneCents: tk.aloneCents }, { result: "lost", payoutCents: 0, endCents: 5000, aloneCents: 0 });
  // paid 49.9996, locked 50.0006: the account ends $0.0010 up on a combo that lost
  assert.equal(cash(log), 1_000_000_000 - 49_999_600 + 50_000_600);
  const s = view(lab).summary;
  assert.deepEqual({ lost: s.lost, lostWithNothing: s.lostWithNothing, lostEndCents: s.lostEndCents, locksByHand: s.locksByHand }, { lost: 1, lostWithNothing: 0, lostEndCents: 5000, locksByHand: 1 });
});

test("lab combo: a pick lost ends it there; a rule that waited ends with it", async () => {
  const { lab, venue, log } = setUp();
  await buyCombo(lab);
  const set = await lab.setRule({ ticket: "T1", stakeBack: true, holdSec: 0 });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const rule = ticket(lab, "T1").rule;
  assert.match(rule.words.join(" "), /when the last pick's price reaches \d+¢/);
  assert.match(rule.words.join(" "), /This rule waits: it starts when one pick is left and the others have won/);
  await turn(lab, venue, 3000);
  assert.equal(ticket(lab, "T1").rule.state, "watching", "waiting does nothing");

  venue.results.set(BOS, 0);
  await turn(lab, venue);
  const tk = ticket(lab, "T1");
  assert.deepEqual({ state: tk.state, result: tk.result, endCents: tk.endCents, rule: tk.rule.state, why: tk.rule.why }, { state: "settled", result: "lost", endCents: 0, rule: "ended", why: "the combo is settled" });
  assert.deepEqual(tk.picks.map((p: { state: string }) => p.state), ["open", "lost", "open"], "the other picks are not waited for");
  assert.equal(tk.ruleHistory, "Stake back on the last pick: the last pick was not reached", "the history names no price the rule was never set on");
  assert.equal(cash(log), 1_000_000_000 - 49_999_600);
});

test("lab combo: stake back set ahead acts on the last leg, the moment one pick is left", async () => {
  const { lab, venue, log } = setUp();
  await buyCombo(lab);
  assert.equal((await lab.setRule({ ticket: "T1", stakeBack: true, holdSec: 0 })).status, 201);
  const level = ticket(lab, "T1").rule.stakeBack.atCents as number;
  // bought at 15.76 cents with a fee: the stake is back from four fifths of the ticket once the last pick is a little over 20 cents
  assert.ok(level >= 20 && level <= 24, String(level));

  venue.results.set(PHI, 10_000);
  venue.results.set(BOS, 10_000);
  await turn(lab, venue);
  // the rule is set again on the last pick, with the price it stands at: said before it acts
  const armed = ticket(lab, "T1").rule;
  assert.equal(armed.state, "watching");
  assert.match(armed.notes.join(" "), /The price now, 49¢, is already at the stake back level/);
  assert.equal(armed.countsFrom, undefined, "it does not wait for the last game to start");
  assert.ok(!/This rule waits/.test(armed.words.join(" ")));
  assert.equal(log().filter((l) => l.kind === "rule_set").length, 2);

  await turn(lab, venue, 3000);
  const tk = ticket(lab, "T1");
  assert.equal(tk.rule.state, "done");
  assert.equal(tk.ruleHistory, `Stake back at ${armed.stakeBack.atCents}¢: filled`, "the level is the last pick's, not the one worked out before the last leg");
  const f = view(lab).fills[0];
  // the same 105.82 contracts as the lock by hand, through the last game
  assert.deepEqual({ kind: f.kind, contracts: f.contracts, priceCents: f.priceCents, lockedCents: f.lockedCents, heldCents: f.heldCents, cashCents: f.cashCents, seenCents: f.seenCents }, { kind: "stake_back", contracts: 105.82, priceCents: 49, lockedCents: 5000, heldCents: 10_582, cashCents: -5582, seenCents: 49 });
  assert.equal(cash(log), 1_000_000_000 - 49_999_600 - (105_820_000 - 50_000_600));
  assert.equal(tk.atRiskCents, 0);
});

test("lab combo: a lock the balance cannot carry is refused by hand and missed by a rule, and the rule keeps watching", async () => {
  // $60 to start: $10.0004 is left after the combo, and stake back needs $55.8194 set aside
  const { lab, venue, log } = setUp({ startCash: 60_000_000 });
  await buyCombo(lab);
  assert.equal((await lab.setRule({ ticket: "T1", stakeBack: true, holdSec: 0 })).status, 201);
  venue.results.set(PHI, 10_000);
  venue.results.set(BOS, 10_000);
  await turn(lab, venue);
  await turn(lab, venue, 3000);
  let tk = ticket(lab, "T1");
  assert.equal(tk.rule.state, "watching");
  assert.equal(tk.rule.misses, 1);
  assert.equal(view(lab).fills.filter((f) => f.kind !== "buy").length, 0);
  const miss = log().find((l) => l.kind === "rule_miss")!;
  assert.equal(miss.why, "the balance, $10.00, does not carry the lock: it sets aside $55.82 until the result");

  const back = tk.locks.find((o: { id: string }) => o.id === "back");
  const r = await lab.lock({ ticket: "T1", option: "back", expectCents: back.takesCents });
  assert.equal(r.status, 409);
  assert.match(String(r.body.error), /sets aside \$55\.82 until the result, and the paper balance is \$10\.00\. Nothing was locked/);
  assert.equal(cash(log), 60_000_000 - 49_999_600);

  // a smaller lock the balance does carry: the quarter, 74.90 contracts at 49 cents cost 74.90 - 35.3907 = $39.5093... more than $10 too.
  for (const o of tk.locks) assert.equal(o.asideCents > 1000, true, `${o.id} needs ${o.asideCents}`);
  // the last pick rises to 90 cents: the other side is 10 cents, and stake back fits the balance
  venue.set(TOR, [lv(90)], [lv(91)]);
  await turn(lab, venue, 3000);
  tk = ticket(lab, "T1");
  assert.equal(tk.rule.state, "done");
  const f = view(lab).fills[0];
  // the fewest at 90 cents that return $50.00: 55.95 x 0.90 = 50.355, fee 0.07 x 55.95 x 0.09 = 0.352485 -> $50.0025
  assert.equal(locks(90, 5595), 50_002_500);
  assert.ok(locks(90, 5594) < 50_000_000);
  assert.deepEqual({ contracts: f.contracts, lockedCents: f.lockedCents, heldCents: f.heldCents }, { contracts: 55.95, lockedCents: 5000, heldCents: 5595 });
  assert.equal(cash(log), 60_000_000 - 49_999_600 - (55_950_000 - 50_002_500));
});

test("lab combo: a stop loss on the last leg locks the whole ticket through the last game", async () => {
  const { lab, venue, log } = setUp();
  await buyCombo(lab);
  venue.results.set(PHI, 10_000);
  venue.results.set(BOS, 10_000);
  await turn(lab, venue);
  await turn(lab, venue, 3000);

  // named on the last leg, with the last pick at 49 cents
  const set = await lab.setRule({ ticket: "T1", stopLoss: 50, holdSec: 0 });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const rule = ticket(lab, "T1").rule;
  const level = rule.stopLoss.atCents as number;
  // half of the $49.9996 at risk over 299.59 contracts is 8.34 cents a contract after the fee: a price of 8 or 9 cents
  assert.ok(level >= 8 && level <= 9, String(level));
  assert.match(rule.words.join(" "), /the whole ticket is locked through the last game for about \$\d+\.\d\d, paid at the result\. That sets aside about \$\d+\.\d\d of the balance/);

  venue.set(TOR, [lv(level)], [lv(level + 1)]);
  await turn(lab, venue, 3000);
  const tk = ticket(lab, "T1");
  assert.deepEqual({ state: tk.state, contracts: tk.contracts, rule: tk.rule.state, why: tk.rule.why }, { state: "closed", contracts: 0, rule: "done", why: "cashed out at the stop loss" });
  const locked = locks(level, 29_959);
  const f = view(lab).fills[0];
  assert.deepEqual({ kind: f.kind, contracts: f.contracts, priceCents: f.priceCents, heldCents: f.heldCents }, { kind: "stop_loss", contracts: 299.59, priceCents: level, heldCents: 29_959 });
  // every contract is bought on the other side at 100 less the price: most of $299.59 is set aside to lock what is left
  assert.equal(cash(log), 1_000_000_000 - 49_999_600 - (299_590_000 - locked));
  // at 8 cents: 23.9672 less a fee of 1.5435 is $22.42; at 9: 26.9631 less 1.7177 is $25.24
  assert.ok(locked >= 22_400_000 && locked <= 25_300_000, String(locked));

  // whichever way the game goes the $299.59 comes back, and the ticket ends at what was locked
  venue.results.set(TOR, 10_000);
  await turn(lab, venue);
  const done = ticket(lab, "T1");
  assert.deepEqual({ state: done.state, payoutCents: done.payoutCents, endCents: done.endCents, aloneCents: done.aloneCents }, { state: "settled", payoutCents: 0, endCents: Math.floor(locked / 10_000), aloneCents: 29_959 });
  assert.equal(cash(log), 1_000_000_000 - 49_999_600 + locked);
  assert.equal(view(lab).summary.stopLossThenWon, 1);
});

test("lab combo: a pick settled in part leaves no last leg, and is paid for its share", async () => {
  const { lab, venue, log } = setUp();
  await buyCombo(lab, [PHI, TOR]);
  // 52 x 50 = 26 cents, x 1.01 = 26.26
  assert.equal(ticket(lab, "T1").priceCents, 26.26);
  const held = ticket(lab, "T1").contracts as number;
  venue.results.set(PHI, 5000);
  await turn(lab, venue);
  let tk = ticket(lab, "T1");
  assert.deepEqual(tk.picks.map((p: { state: string }) => p.state), ["part", "open"]);
  assert.equal(tk.lastLeg, null);
  assert.match(tk.lockNote, /settled in part, so this combo has no single game left to lock in/);
  venue.results.set(TOR, 10_000);
  await turn(lab, venue);
  tk = ticket(lab, "T1");
  // half of $1 a contract
  assert.deepEqual({ state: tk.state, result: tk.result, payoutCents: tk.payoutCents }, { state: "settled", result: "paid in part", payoutCents: Math.floor(held * 50) });
  assert.equal(log().filter((l) => l.kind === "pick_result").length, 2);
});

test("lab combo: the account on disk carries a combo through a restart", async () => {
  const { lab, venue, cfg } = setUp();
  await buyCombo(lab);
  venue.results.set(PHI, 10_000);
  venue.results.set(BOS, 10_000);
  await turn(lab, venue);
  await turn(lab, venue, 3000);
  const back = ticket(lab, "T1").locks.find((o: { id: string }) => o.id === "back");
  await lab.lock({ ticket: "T1", option: "back", expectCents: back.takesCents });
  const before = view(lab);

  const again = new Lab(cfg, { venue, now: () => venue.now });
  await again.pass();
  const after = view(again);
  assert.equal(after.account.balanceCents, before.account.balanceCents);
  assert.equal(after.account.heldCents, 10_582);
  assert.deepEqual(after.tickets[0].picks, before.tickets[0].picks);
  assert.deepEqual(after.tickets[0].lastLeg, { team: "Toronto", game: "TOR at MTL" });
  const csv = again.ticketsCsv().split("\n");
  assert.ok(csv[0].startsWith("ticket,kind,league,"));
  assert.ok(csv[1].startsWith("T1,combo,Combo,Philadelphia + Boston + Toronto,3 picks,"));
  const fills = again.fillsCsv().split("\n");
  assert.ok(fills[0].includes("locked_usd,back_at_result_usd"));
  assert.ok(fills[2].includes(",-55.8194,50.0006,105.8200,"), fills[2]);
});

// ---------------------------------------------------------------------------
// the addresses and the page
// ---------------------------------------------------------------------------

test("lab routes: the board carries the crypto contracts, and a combo is quoted and bought over the wire", async () => {
  const { lab } = setUp();
  const server = createServer((req, res) => void handleLab(lab, req, res, new URL(req.url ?? "/", "http://x")));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const games = (await (await fetch(`${at}/api/lab/games`)).json()) as { total: number; games: Array<Record<string, any>> };
    assert.equal(games.total, 4);
    assert.deepEqual(games.games[3], { event: "KXBTCD-26NOV2417", kind: "crypto", league: "BTC", game: "Bitcoin price", startsAt: null, closesAt: new Date(BTC_CLOSE).toISOString(), sides: [{ contract: BTC, team: "$63,000 or above", bidCents: 59, askCents: 60 }, { contract: BTC_NO, team: "Under $63,000", bidCents: 40, askCents: 41 }] });
    assert.equal(games.games[0].kind, "game");

    const post = (path: string, body: unknown): Promise<Response> => fetch(`${at}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const q = await post("/api/lab/combo/quote", { picks: PICKS, dollars: 50 });
    assert.equal(q.status, 200);
    const quote = ((await q.json()) as { quote: { expect: number } }).quote;
    const b = await post("/api/lab/combo", { picks: PICKS, dollars: 50, expect: quote.expect });
    assert.equal(b.status, 201);
    assert.equal(((await b.json()) as { ticket: { kind: string } }).ticket.kind, "combo");
    assert.equal((await post("/api/lab/combo/quote", { picks: [PHI], dollars: 50 })).status, 400);
    const state = (await (await fetch(`${at}/api/lab/state`)).json()) as { limits: Record<string, unknown> };
    assert.deepEqual({ crypto: state.limits.crypto, comboPicks: state.limits.comboPicks, comboMarkup: state.limits.comboMarkup }, { crypto: ["KXBTC15M", "KXBTCD", "KXETH15M", "KXETHD"], comboPicks: { from: 2, to: 5 }, comboMarkup: 1.01 });
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("lab page: the combo and crypto parts read the service and say what is an estimate", () => {
  const html = renderLabHtml();
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
  assert.ok(!script.includes("`") && !script.includes("${"));
  assert.doesNotThrow(() => new Function(script), "the script parses");
  const paths: string[] = [...(script.match(/\/api\/lab\/[a-z/.]+/g) ?? [])];
  for (const path of paths) assert.equal(isLabPath(path), true, path);
  assert.ok(paths.includes("/api/lab/combo/quote") && paths.includes("/api/lab/combo"));
  assert.match(script, /The price is an estimate/);
  assert.match(script, /paid at the result/);
  assert.ok(!/\$\d/.test(html.replace(/<script>[\s\S]*<\/script>/, "")), "no amount is written into the page");
});
