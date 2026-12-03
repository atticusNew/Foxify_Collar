/**
 * The buy ticket on the member page (memberBuy.ts) and its routes on the shadow worker. A member
 * names an amount for one side of a game the page can lock; the quote is the most whole contracts
 * the venue's offers give with contracts x limit inside that amount; the tap sends the order shown
 * or, when the book no longer gives it, sends nothing and answers with the new price; the fills
 * are written as one line in the buys file. Off unless switched on. A small fake venue stands in
 * for the exchange: its OAuth token endpoint, balance, positions, markets, orders, fills.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemberSessions, memberAppConfigFromEnv, memberDemoFromEnv, type RawMemberPosition } from "../src/eventCollar/crossVenue/memberApp";
import {
  appendMemberBuy,
  buyRecordOf,
  buyStillGood,
  loadMemberBuys,
  memberBuysOf,
  memberBuyFromEnv,
  memberBuyTotals,
  memberBuyView,
  parseBuyShown,
  parseSpendCents,
  quoteBuy,
  usdWords,
  type BuyQuote,
  type MemberBuyRecord,
} from "../src/eventCollar/crossVenue/memberBuy";
import type { OrderOutcome, VenueLevel } from "../src/eventCollar/crossVenue/memberSale";
import type { RawOutcomeMarket } from "../src/eventCollar/crossVenue/venueMarkets";
import type { GameMarketRow, OneQuoteResult } from "../scripts/eventProtectXDemoService";

const DOLLAR = 1_000_000;
const level = (price: number, contracts: number): VenueLevel => ({ priceMicro: Math.round(price * DOLLAR), quantityMilli: Math.round(contracts * 1000) });
const quoted = (asks: VenueLevel[], spendCents: number, maxPriceMicro = DOLLAR): BuyQuote => {
  const q = quoteBuy(asks, spendCents, maxPriceMicro);
  assert.ok(q.ok, JSON.stringify(q));
  return q.quote;
};

// ---------------------------------------------------------------------------
// units
// ---------------------------------------------------------------------------

test("the page calls itself a demo when told to, or when the venue's own host is its demo", () => {
  const says = (env: Record<string, string>, host: string | null) => memberDemoFromEnv(env as NodeJS.ProcessEnv, host);
  // unset: the venue's API host decides, by a "demo" label in its name
  assert.deepEqual(
    ["https://demo.stxapp.io", "https://api-demo.example.com", "https://api.demo.example.com:8443/v1", "https://DEMO.example.com"].map((h) => says({}, h)),
    [true, true, true, true],
  );
  assert.deepEqual(["https://api.stxapp.io", "https://demonstration.example.com", "https://example.com/demo", "http://127.0.0.1:8080", "not a url", ""].map((h) => says({}, h)), [false, false, false, false, false, false]);
  assert.equal(says({}, null), false);
  // set: the setting decides, either way
  assert.deepEqual(["1", "true", "on", " yes "].map((v) => says({ MEMBER_APP_DEMO: v }, "https://api.stxapp.io")), [true, true, true, true]);
  assert.deepEqual(["0", "false", "off", "no"].map((v) => says({ MEMBER_APP_DEMO: v }, "https://demo.stxapp.io")), [false, false, false, false]);
  // anything else is not a setting: the host decides
  assert.deepEqual([says({ MEMBER_APP_DEMO: "maybe" }, "https://demo.stxapp.io"), says({ MEMBER_APP_DEMO: "maybe" }, "https://api.stxapp.io")], [true, false]);
});

test("buy settings: off unless MEMBER_APP_BUY is on; the cap is whole dollars, $100 unset, and an unreadable cap keeps the ticket off and says why", () => {
  assert.deepEqual(memberBuyFromEnv({}), { on: false, maxOrderCents: 10_000, notes: [] });
  for (const v of ["1", "true", "yes", "on", " ON "]) assert.equal(memberBuyFromEnv({ MEMBER_APP_BUY: v }).on, true, v);
  for (const v of ["0", "false", "no", "off", "", "2", "maybe"]) assert.equal(memberBuyFromEnv({ MEMBER_APP_BUY: v }).on, false, v);
  assert.deepEqual(memberBuyFromEnv({ MEMBER_APP_BUY: "1", MEMBER_APP_BUY_MAX_USD: "250" }), { on: true, maxOrderCents: 25_000, notes: [] });
  // a cap alone switches nothing on
  assert.deepEqual(memberBuyFromEnv({ MEMBER_APP_BUY_MAX_USD: "250" }), { on: false, maxOrderCents: 25_000, notes: [] });
  for (const bad of ["abc", "0", "10001", "25.50", "-5", "1e3"]) {
    const s = memberBuyFromEnv({ MEMBER_APP_BUY: "1", MEMBER_APP_BUY_MAX_USD: bad });
    assert.equal(s.on, false, `${bad}: not guessed at`);
    assert.deepEqual(s.notes, ["MEMBER_APP_BUY_MAX_USD has to be whole dollars from 1 to 10000; the buy ticket stays off until it is corrected"]);
  }
  // what the page is told: the bounds, and the amounts offered at a tap that fit under the cap
  assert.deepEqual(memberBuyView({ on: true, maxOrderCents: 10_000, notes: [] }), { on: true, minOrderCents: 100, maxOrderCents: 10_000, picksCents: [1000, 2500, 5000, 10_000] });
  assert.deepEqual(memberBuyView({ on: true, maxOrderCents: 2500, notes: [] }).picksCents, [1000, 2500]);
  assert.deepEqual(memberBuyView({ on: true, maxOrderCents: 500, notes: [] }).picksCents, [500], "a cap under every pick offers the cap");
});

test("buy amount: whole cents inside the bounds; anything else is refused in words", () => {
  const s = { on: true, maxOrderCents: 10_000, notes: [] };
  assert.deepEqual(parseSpendCents("2500", s), { ok: true, spendCents: 2500 });
  assert.deepEqual(parseSpendCents(2500, s), { ok: true, spendCents: 2500 });
  assert.deepEqual(parseSpendCents(100, s), { ok: true, spendCents: 100 });
  assert.deepEqual(parseSpendCents(10_000, s), { ok: true, spendCents: 10_000 });
  for (const bad of ["25.5", "abc", "", null, undefined, 12.5, -100, 0, "1e3", {}]) assert.deepEqual([bad, parseSpendCents(bad, s).ok, (parseSpendCents(bad, s) as { code: string }).code], [bad, false, "bad_request"]);
  assert.deepEqual(parseSpendCents(99, s), { ok: false, code: "too_small", message: "The least one order can be here is $1." });
  assert.deepEqual(parseSpendCents(10_001, s), { ok: false, code: "over_cap", message: "The most one order can be here is $100." });
  assert.deepEqual([usdWords(2500), usdWords(2550), usdWords(5), usdWords(123_456)], ["$25", "$25.50", "$0.05", "$1,234.56"]);
});

test("buy quote: the most whole contracts the offers give with contracts x limit inside the amount; cost and average up, payout down; never over the amount", () => {
  const book = [level(0.47, 30), level(0.49, 100)];
  // $25: 30 at 47c is all the first level; reaching into the second at 49c the amount covers 51 (51 x 49 = 2499)
  assert.deepEqual(quoted(book, 2500), { spendCents: 2500, venueContracts: 51, contracts: 51, limitPriceCents: 49, avgCentsPerDollar: 48, costCents: 2439, maxCostCents: 2499, payoutCents: 5100, depthLimited: false });
  // $10: 21 at 47c (987) beats 20 at 49c
  assert.deepEqual(quoted(book, 1000), { spendCents: 1000, venueContracts: 21, contracts: 21, limitPriceCents: 47, avgCentsPerDollar: 47, costCents: 987, maxCostCents: 987, payoutCents: 2100, depthLimited: false });
  // exactly the first level, and a little more than it: the second level at 49c would cover fewer, so the limit stays at 47c
  assert.deepEqual([quoted(book, 1410).venueContracts, quoted(book, 1410).limitPriceCents, quoted(book, 1410).costCents], [30, 47, 1410]);
  assert.deepEqual([quoted(book, 1450).venueContracts, quoted(book, 1450).limitPriceCents, quoted(book, 1450).maxCostCents], [30, 47, 1410]);
  // the offers run out before the amount does: all of them, said so
  assert.deepEqual(quoted([level(0.47, 30)], 5000), { spendCents: 5000, venueContracts: 30, contracts: 30, limitPriceCents: 47, avgCentsPerDollar: 47, costCents: 1410, maxCostCents: 1410, payoutCents: 3000, depthLimited: true });
  // a price finer than a cent: the limit and the cost round up, against the member's figure never for it ($10 would cover 20 at 48c; ten are offered)
  assert.deepEqual(quoted([level(0.4733, 10)], 1000), { spendCents: 1000, venueContracts: 10, contracts: 10, limitPriceCents: 48, avgCentsPerDollar: 48, costCents: 474, maxCostCents: 480, payoutCents: 1000, depthLimited: true });
  // a fraction of a contract on a level is not bought
  assert.equal(quoted([level(0.47, 2.5)], 1000).venueContracts, 2);
  // the limit has to stay under max_price at two decimals: 99c is the last price that can be bought; 99.5c is not one
  assert.deepEqual([quoted([level(0.99, 10)], 1000).venueContracts, quoted([level(0.99, 10)], 1000).limitPriceCents], [10, 99]);
  assert.deepEqual(quoteBuy([level(0.995, 10)], 1000, DOLLAR), { ok: false, why: "no_offers" });
  assert.deepEqual(quoteBuy([], 1000, DOLLAR), { ok: false, why: "no_offers" });
  // a $2 contract: eight of the venue's are sixteen of ours; the price per $1 of payout is half the venue's
  assert.deepEqual(quoted([level(1.2, 20)], 1000, 2 * DOLLAR), { spendCents: 1000, venueContracts: 8, contracts: 16, limitPriceCents: 120, avgCentsPerDollar: 60, costCents: 960, maxCostCents: 960, payoutCents: 1600, depthLimited: false });
  // an amount under one contract's price says the least that buys one
  assert.deepEqual(quoteBuy([level(1.5, 10)], 100, 2 * DOLLAR), { ok: false, why: "too_small", leastCents: 150 });
  // every amount: contracts x limit never passes it, and no level taken as the limit would have covered more
  const deep = [level(0.31, 7), level(0.33, 12), level(0.38, 4), level(0.44, 60), level(0.52, 9)];
  for (let spend = 100; spend <= 6000; spend += 13) {
    const q = quoteBuy(deep, spend, DOLLAR);
    assert.ok(q.ok, `spend ${spend}`);
    assert.ok(q.quote.maxCostCents <= spend && q.quote.costCents <= q.quote.maxCostCents, `spend ${spend}: ${JSON.stringify(q.quote)}`);
    let depth = 0;
    for (const l of deep) {
      depth += l.quantityMilli / 1000;
      const cents = Math.ceil(l.priceMicro / 10_000);
      assert.ok(Math.min(depth, Math.floor(spend / cents)) <= q.quote.venueContracts, `spend ${spend}: the ${cents}c level covers more`);
    }
  }
});

test("buy at the tap: what was shown is read back whole; the book still has to give at least as many contracts at a limit no higher", () => {
  assert.deepEqual(parseBuyShown({ venueContracts: 51, limitPriceCents: 49, more: "ignored" }), { venueContracts: 51, limitPriceCents: 49 });
  for (const bad of [null, undefined, {}, { venueContracts: 51 }, { venueContracts: "51", limitPriceCents: 49 }, { venueContracts: 5.5, limitPriceCents: 49 }, { venueContracts: 0, limitPriceCents: 49 }, { venueContracts: 51, limitPriceCents: -1 }]) assert.equal(parseBuyShown(bad), null, JSON.stringify(bad));
  const fresh = quoted([level(0.47, 30), level(0.49, 100)], 2500);
  assert.equal(buyStillGood({ venueContracts: 51, limitPriceCents: 49 }, fresh), true, "the same");
  assert.equal(buyStillGood({ venueContracts: 50, limitPriceCents: 50 }, fresh), true, "better now than shown");
  assert.equal(buyStillGood({ venueContracts: 52, limitPriceCents: 49 }, fresh), false, "fewer contracts now");
  assert.equal(buyStillGood({ venueContracts: 51, limitPriceCents: 48 }, fresh), false, "a higher limit now");
});

test("buy record and totals: one line per filled buy from the venue's fills; a torn line is skipped; the totals count orders, members, contracts and dollars by day and league", () => {
  const outcome: OrderOutcome = {
    order: null,
    orderId: "ord-9",
    status: "filled",
    filled: 51,
    filledMilli: 51_000,
    avgPriceCents: 48,
    grossCents: 2439,
    feeCents: 12,
    fills: [],
    venueFills: [{ price: "0.47", filled: "30" }, { price: "0.49", filled: "21" }],
    figuresFrom: "fills",
    note: "51 filled at 0.49 or better",
  };
  const base = { holder: "m-0123456789abcdef", venue: "stx", league: "nba", side: "Sacramento Kings", event: "Golden State Warriors at Sacramento Kings", eventTimeIso: "2026-11-21T03:00:00.000Z", marketId: "m-sac", maxPriceMicro: DOLLAR, spendCents: 2500, limitPriceCents: 49, clientOrderId: "atticus-buy-x-1", requested: 51 };
  const r = buyRecordOf(outcome, { ...base, at: "2026-11-20T18:00:00.000Z", ticker: "KXNBAGAME-26NOV20GSWSAC-SAC" });
  assert.deepEqual(r, {
    type: "member_buy",
    at: "2026-11-20T18:00:00.000Z",
    holder: "m-0123456789abcdef",
    venue: "stx",
    ticker: "KXNBAGAME-26NOV20GSWSAC-SAC",
    league: "nba",
    side: "Sacramento Kings",
    event: "Golden State Warriors at Sacramento Kings",
    eventTimeIso: "2026-11-21T03:00:00.000Z",
    marketId: "m-sac",
    maxPriceCents: 100,
    spendCents: 2500,
    requestedContracts: 51,
    boughtContracts: 51,
    limitPriceCents: 49,
    avgPriceCents: 48,
    costCents: 2439,
    feeCents: 12,
    payoutCents: 5100,
    orderId: "ord-9",
    clientOrderId: "atticus-buy-x-1",
    status: "filled",
    figuresFrom: "fills",
    venueFills: [{ price: "0.47", filled: "30" }, { price: "0.49", filled: "21" }],
  } satisfies MemberBuyRecord);
  // a partial fill is a smaller buy; a $2 contract counts as two of ours and pays $2
  const part = buyRecordOf({ ...outcome, filled: 20, filledMilli: 20_000, grossCents: 940, feeCents: undefined, status: "partially_cancelled", venueFills: [] }, { ...base, at: "2026-11-20T19:00:00.000Z", ticker: "KXNBAGAME-26NOV20GSWSAC-SAC" });
  assert.deepEqual([part.requestedContracts, part.boughtContracts, part.costCents, part.payoutCents, "feeCents" in part, "venueFills" in part], [51, 20, 940, 2000, false, false]);
  const two = buyRecordOf({ ...outcome, filled: 5, filledMilli: 5000, grossCents: 600 }, { ...base, at: "2026-11-21T01:00:00.000Z", ticker: "KXNHLGAME-X", league: "nhl", holder: "m-fedcba9876543210", maxPriceMicro: 2 * DOLLAR, requested: 5 });
  assert.deepEqual([two.maxPriceCents, two.boughtContracts, two.payoutCents], [200, 10, 1000]);

  const dir = mkdtempSync(join(tmpdir(), "member-buys-"));
  const path = join(dir, "deeper", "member-buys.jsonl");
  assert.deepEqual(loadMemberBuys(path), [], "no file yet");
  appendMemberBuy(path, r);
  appendMemberBuy(path, part);
  writeFileSync(path, `${readFileSync(path, "utf8")}{"type":"member_buy","at":"2026-11-20T2\n{"type":"note"}\n`);
  appendMemberBuy(path, two);
  const all = loadMemberBuys(path);
  assert.equal(all.length, 3, "the torn line and the stray line are skipped");
  assert.deepEqual(memberBuyTotals(all), {
    orders: 3,
    members: 2,
    contracts: 81,
    costCents: 2439 + 940 + 600,
    feeCents: 24,
    firstAt: "2026-11-20T18:00:00.000Z",
    lastAt: "2026-11-21T01:00:00.000Z",
    byDay: [
      { day: "2026-11-20", orders: 2, members: 1, contracts: 71, costCents: 3379 },
      { day: "2026-11-21", orders: 1, members: 1, contracts: 10, costCents: 600 },
    ],
    byLeague: [
      { league: "nba", orders: 2, contracts: 71, costCents: 3379 },
      { league: "nhl", orders: 1, contracts: 10, costCents: 600 },
    ],
  });
  assert.deepEqual(memberBuyTotals([]), { orders: 0, members: 0, contracts: 0, costCents: 0, feeCents: 0, firstAt: null, lastAt: null, byDay: [], byLeague: [] });

  // a member's own History: their lines alone, newest first, what was bought and what it cost; no order id, no fills, no alias
  const mine = memberBuysOf(all, r.holder);
  assert.deepEqual(mine.map((b) => [b.at, b.ticker, b.contracts, b.costCents]), [["2026-11-20T19:00:00.000Z", "KXNBAGAME-26NOV20GSWSAC-SAC", 20, 940], ["2026-11-20T18:00:00.000Z", r.ticker, 51, 2439]]);
  assert.deepEqual(Object.keys(mine[1]).sort(), ["at", "avgPriceCents", "contracts", "costCents", "event", "eventTimeIso", "feeCents", "league", "payoutCents", "side", "ticker"]);
  assert.equal("feeCents" in mine[0], false, "a fee the venue did not report is not written as zero");
  assert.deepEqual(memberBuysOf(all, "m-fedcba9876543210").map((b) => b.ticker), ["KXNHLGAME-X"]);
  assert.deepEqual(memberBuysOf(all, "m-0000000000000000"), []);
});

// ---------------------------------------------------------------------------
// the fake venue
// ---------------------------------------------------------------------------

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const START = new Date(Date.now() + 3 * 3_600_000).toISOString();
const START_SOON = new Date(Date.now() + 30 * 60_000).toISOString();
const SAC = "KXNBAGAME-26OCT14GSWSAC-SAC";
const GSW = "KXNBAGAME-26OCT14GSWSAC-GSW";
const BOS = "KXNBAGAME-26OCT14LALBOS-BOS";
const DEN = "KXNBAGAME-26OCT14PHXDEN-DEN";
const MIA = "KXNBAGAME-26OCT14NYKMIA-MIA";
const DET = "KXNBAGAME-26OCT14CHIDET-DET";

interface FakeVenue {
  base: string;
  close(): void;
  fillMode: "full" | "partial" | "none";
  /** the venue refuses every cancel and leaves the order open */
  cancelRefused: boolean;
  /** every order the venue received, as sent */
  orders: Array<Record<string, unknown>>;
  issueCode(authorizeUrlStr: string): { code: string; state: string };
  positions: RawMemberPosition[];
  markets: Record<string, RawOutcomeMarket>;
  balance: string;
  /** ms the venue takes to answer an order, so two taps can overlap */
  orderDelayMs: number;
}

function market(id: string, winner: string, other: string, winnerIsHome: boolean, start: string, bids: Array<[string, string]>, offers: Array<[string, string]>): RawOutcomeMarket {
  const home = winnerIsHome ? winner : other;
  const away = winnerIsHome ? other : winner;
  return {
    market_id: id,
    event_id: `ev-${home.split(" ").at(-1)?.toLowerCase()}`,
    rules: winnerIsHome ? "home_winner" : "away_winner",
    status: "open",
    trading: true,
    event_start: start,
    event_title: `${away} at ${home}`,
    competition: "NBA",
    sport: "basketball",
    max_price: "1.00",
    bids: bids.map(([price, quantity]) => ({ price, quantity })),
    offers: offers.map(([price, quantity]) => ({ price, quantity })),
    participants: [
      { name: home, role: "home" },
      { name: away, role: "away" },
    ],
  };
}

async function fakeVenue(): Promise<FakeVenue> {
  const codes = new Map<string, string>();
  const access = new Set<string>();
  const orders = new Map<string, Record<string, unknown> & { fills: Array<{ price: string; filled: string }> }>();
  let seq = 0;
  const V: FakeVenue = { base: "", close: () => undefined, fillMode: "full", cancelRefused: false, orders: [], issueCode: (u) => { const url = new URL(u); const code = `code-${++seq}`; codes.set(code, url.searchParams.get("code_challenge") ?? ""); return { code, state: url.searchParams.get("state") ?? "" }; }, positions: [], markets: {}, balance: "250.00", orderDelayMs: 0 };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let s = "";
      req.on("data", (c) => (s += c));
      req.on("end", () => resolve(s));
    });
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://fake");
      if (url.pathname === "/oauth/token" && req.method === "POST") {
        const form = new URLSearchParams(await readBody(req));
        const challenge = codes.get(form.get("code") ?? "");
        const made = createHash("sha256").update(form.get("code_verifier") ?? "", "ascii").digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        if (form.get("grant_type") !== "authorization_code" || challenge === undefined || challenge !== made) return json(res, 400, { error: "invalid_grant" });
        codes.delete(form.get("code") ?? "");
        const at = `stxapp_at_${++seq}_${"x".repeat(20)}`;
        access.add(at);
        return json(res, 200, { access_token: at, refresh_token: `stxapp_rt_${seq}_${"y".repeat(20)}`, token_type: "Bearer", expires_in: 3600, scope: "profile.read balance.read portfolio.read orders.read orders.write" });
      }
      if (!access.has((req.headers.authorization ?? "").replace(/^Bearer /, ""))) return json(res, 401, { error: "Missing or invalid OAuth access token" });
      if (url.pathname === "/api/v1/me") return json(res, 200, { me: { user_id: "u1", account_id: "a1", handle: "kings_fan" } });
      if (url.pathname === "/api/v1/account/balance") return json(res, 200, { balance: { account_balance: V.balance, available_balance: V.balance } });
      if (url.pathname === "/api/v1/positions") return json(res, 200, { positions: V.positions });
      if (url.pathname === "/api/v1/markets") {
        const competitions = url.searchParams.get("competitions");
        if (competitions) return json(res, 200, { cursor: null, markets: Object.values(V.markets).filter((m) => m.competition === competitions) });
        const ids = (url.searchParams.get("market_ids") ?? "").split(",");
        return json(res, 200, { markets: ids.map((id) => V.markets[id]).filter(Boolean) });
      }
      if (url.pathname === "/api/v1/orders" && req.method === "POST") {
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        V.orders.push(body);
        if (V.orderDelayMs > 0) await new Promise((r) => setTimeout(r, V.orderDelayMs));
        const id = `ord-${++seq}`;
        const want = Number(body.quantity);
        const m = V.markets[String(body.market_id)];
        const levels = (body.action === "sell" ? m?.bids : m?.offers) ?? [];
        const fills: Array<{ price: string; filled: string }> = [];
        let left = V.fillMode === "none" ? 0 : V.fillMode === "partial" ? Math.max(0, want - 20) : want;
        for (const l of levels) {
          if (left <= 0) break;
          if (!(body.action === "sell" ? Number(l.price) >= Number(body.price) : Number(l.price) <= Number(body.price))) continue;
          const q = Math.min(left, Number(l.quantity));
          fills.push({ price: String(l.price), filled: String(q) });
          left -= q;
        }
        const filled = fills.reduce((s, f) => s + Number(f.filled), 0);
        const moved = fills.reduce((s, f) => s + Number(f.filled) * Number(f.price), 0);
        const o = { id, status: filled >= want ? "filled" : "open", action: String(body.action), market_id: String(body.market_id), order_type: "limit", price: String(body.price), quantity: String(want), filled: String(filled), avg_price: filled > 0 ? (moved / filled).toFixed(4) : null, client_order_id: String(body.client_order_id), fills };
        orders.set(id, o);
        if (filled > 0 && body.action === "buy") {
          // a buy the venue filled is a position in the account, at the average paid (a long's premium is written negative)
          const pos = V.positions.find((p) => p.market_id === body.market_id);
          if (pos) pos.position = (Number(pos.position) + filled).toFixed(2);
          else V.positions.push({ market_id: String(body.market_id), position: filled.toFixed(2), average_open_premium: (-(moved / filled)).toFixed(4) });
          V.balance = (Number(V.balance) - moved).toFixed(2);
        }
        const { fills: _f, ...pub } = o;
        return json(res, 201, { order: pub });
      }
      const one = /^\/api\/v1\/orders\/([^/]+)$/.exec(url.pathname);
      if (one) {
        const o = orders.get(decodeURIComponent(one[1]));
        if (!o) return json(res, 404, { error: "not found" });
        if (req.method === "DELETE" && V.cancelRefused) return json(res, 409, { error: "order cannot be cancelled" });
        if (req.method === "DELETE") o.status = Number(o.filled) > 0 ? "partially_cancelled" : "cancelled";
        const { fills: _f, ...pub } = o;
        return json(res, 200, req.method === "DELETE" ? { order_id: o.id, status: o.status } : { order: pub });
      }
      if (url.pathname === "/api/v1/fills") {
        const ids = (url.searchParams.get("order_ids") ?? "").split(",");
        return json(res, 200, { fills: ids.flatMap((id) => (orders.get(id)?.fills ?? []).map((f, i) => ({ trade_id: `${id}-t${i}`, order_id: id, action: orders.get(id)?.action, price: f.price, filled: f.filled, trade_fee: "0.00", time: new Date().toISOString() }))) });
      }
      return json(res, 404, { error: "not found" });
    })().catch((err: unknown) => json(res, 500, { error: String(err) }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  V.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  V.close = () => server.close();
  return V;
}

// ---------------------------------------------------------------------------
// the routes
// ---------------------------------------------------------------------------

test("shadow worker buy routes: off by default; on, a member prices a side from the venue's offers, buys it with one limit order at the price shown, is refused in words when it cannot be, and each filled buy is one line the operator can sum", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-buy-"));
  process.env.NODE_ENV = "test";
  process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = join(dir, "lock-ledger.jsonl");
  process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
  process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
  process.env.EVENT_X_ADMIN_TOKEN = "op-secret";
  process.env.EVENT_SHADOW_LOCK_KEY = "lock-key-0123456789";
  process.env.MEMBER_APP_VENUE_URL = "https://demo.venue.test/";
  for (const k of ["MEMBER_APP_HOST", "MEMBER_APP_HOSTNAME", "MEMBER_APP_BUY", "MEMBER_APP_BUY_MAX_USD", "MEMBER_APP_BUYS_PATH", "MEMBER_APP_ACCESS_CODES", "EVENT_SHADOW_TERMS_VERSION", "EVENT_SHADOW_TERMS_URL"]) delete process.env[k];
  const buysPath = join(dir, "member-buys.jsonl");
  const worker = await import("../scripts/eventShadowWorker");
  const venue = await fakeVenue();
  venue.markets["m-sac"] = market("m-sac", "Sacramento Kings", "Golden State Warriors", true, START, [["0.45", "60"]], [["0.47", "30"], ["0.49", "100"]]);
  venue.markets["m-gsw"] = market("m-gsw", "Golden State Warriors", "Sacramento Kings", false, START, [["0.51", "60"]], [["0.53", "40"]]);
  venue.markets["m-bos"] = market("m-bos", "Boston Celtics", "Los Angeles Lakers", true, START, [["0.54", "25"]], [["0.56", "100"]]);
  venue.markets["m-den"] = market("m-den", "Denver Nuggets", "Phoenix Suns", true, START_SOON, [["0.70", "100"]], [["0.72", "100"]]);
  venue.markets["m-mia"] = market("m-mia", "Miami Heat", "New York Knicks", true, START, [["0.61", "100"]], []);
  // bought only at the end, where the venue refuses a cancel
  venue.markets["m-det"] = market("m-det", "Detroit Pistons", "Chicago Bulls", true, START, [["0.48", "100"]], [["0.50", "100"]]);
  venue.positions = [{ market_id: "m-bos", position: "50.00", average_open_premium: "-0.42" }];
  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: venue.base, MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: KEY_HEX, MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json"), REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" },
    { redirectUri: "http://127.0.0.1/cb", storePath: join(dir, "unused.json") },
  );
  assert.ok(config);
  const row = (ticker: string, sideName: string, startIso: string): GameMarketRow => ({ ticker, league: "nba", sideName, title: "Winner?", dateIso: startIso.slice(0, 10), closeTimeIso: startIso, markCents: 50, startIso, protectable: true, protectableUntilIso: startIso });
  const markets: GameMarketRow[] = [row(SAC, "Sacramento Kings", START), row(GSW, "Golden State Warriors", START), row(BOS, "Boston Celtics", START), row(DEN, "Denver Nuggets", START_SOON), row(MIA, "Miami Heat", START), row(DET, "Detroit Pistons", START)];
  const engine = { listGameMarkets: async () => markets, quoteOne: async (): Promise<OneQuoteResult> => ({ ok: false, status: 404, body: { ok: false } }) as unknown as OneQuoteResult };
  worker.wireLockEngine({ ...engine, venueClient: null, memberSessions: new MemberSessions(config), memberOrder: { waitMs: 60, pollMs: 5 }, memberInPlay: false, memberComboRfq: false });
  await new Promise<void>((r) => worker.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(worker.server.address() as AddressInfo).port}`;
  type Any = Record<string, any>;
  try {
    // the hosted page's member: the cookie the page sets, connected through the venue's consent
    const page = await fetch(`${base}/app`);
    const ck = { cookie: (page.headers.get("set-cookie") ?? "").split(";")[0] };
    const pageHeaders = { ...ck, "x-member-app": "1", "content-type": "application/json" };
    const get = async (path: string, headers: Record<string, string> = ck) => {
      const r = await fetch(`${base}${path}`, { headers });
      return { status: r.status, body: (await r.json()) as Any };
    };
    const post = async (path: string, body: unknown, headers: Record<string, string> = pageHeaders) => {
      const r = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Any };
    };
    const connectUrl = (await get("/api/shadow/member/connect")).body.url as string;
    const { code, state } = venue.issueCode(connectUrl);
    assert.equal((await fetch(`${base}/api/shadow/member/callback?code=${code}&state=${state}`, { redirect: "manual" })).status, 302);
    const alias = (await get("/api/shadow/member")).body.holder as string;
    assert.match(alias, /^m-[0-9a-f]{16}$/);

    // OFF (the default): the Games list says so, the buy routes do not exist, the page and the privacy page keep their words
    let games = await get("/api/shadow/member/games");
    assert.deepEqual(games.body.buy, { on: false, minOrderCents: 100, maxOrderCents: 10_000, picksCents: [1000, 2500, 5000, 10_000] });
    const offQuote = await get(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=2500`);
    assert.deepEqual([offQuote.status, offQuote.body.code, offQuote.body.message], [404, "member_buy_off", "Buying is not switched on here; buy on STX and it lands in your portfolio."]);
    const offBuy = await post("/api/shadow/member/buy", { ticker: SAC, spendCents: 2500, shown: { venueContracts: 51, limitPriceCents: 49 } });
    assert.deepEqual([offBuy.status, offBuy.body.code], [404, "member_buy_off"]);
    assert.equal(venue.orders.length, 0, "nothing reached the venue");
    const offHtml = await page.text();
    assert.ok(offHtml.includes("<small>A game winner on STX, any size. It shows here.</small>") && offHtml.includes('"buy":false') && offHtml.includes("No past locks yet.<br>Open ones are on Portfolio."), "How it works, as it was");
    const offPrivacy = await (await fetch(`${base}/app/privacy`)).text();
    assert.ok(offPrivacy.includes("<p>Only the orders you tap: <b>one order</b> to lock a position you hold, or part of it, and, if you choose to leave early, <b>one buy</b> of the same contracts. On a combo, STX places the order in your account when you take its firms' price. Nothing else is ever placed.") && !offPrivacy.includes("Games tab") && offPrivacy.includes("<li>A record of each lock: the market, the size, the prices, the times.</li>"), "privacy, as it was");
    let health = await get("/healthz", { "x-admin-token": "op-secret" });
    assert.deepEqual(health.body.lock.member.buy, { on: false, maxOrderUsd: 100 });
    assert.equal(health.body.lock.member.demo, false);
    assert.ok(!offHtml.includes('class="demo-t"') && offHtml.includes('"demo":false'), "not a demo: the page says nothing about one");

    // ON, and on the venue's demo
    worker.wireLockEngine({ ...engine, memberBuy: { on: true, maxOrderCents: 10_000, notes: [] }, memberDemo: true });
    health = await get("/healthz", { "x-admin-token": "op-secret" });
    assert.deepEqual(health.body.lock.member.buy, { on: true, maxOrderUsd: 100 });
    assert.equal(health.body.lock.member.demo, true);
    games = await get("/api/shadow/member/games");
    assert.equal(games.body.buy.on, true);
    // each side carries the venue's best offer (what a buy pays first) beside its best bid; the game inside the cutoff is not listed
    assert.deepEqual(
      games.body.games.map((g: Any) => [g.ticker, g.held, g.venue.bestBidCents, g.venue.bestAskCents]).sort(),
      [[BOS, true, 54, 56], [DET, false, 48, 50], [GSW, false, 51, 53], [MIA, false, 61, null], [SAC, false, 45, 47]].sort(),
    );
    // the page's words now say a side can be bought here, and the page carries the ticket
    const onHtml = await (await fetch(`${base}/app`, { headers: ck })).text();
    assert.ok(onHtml.includes("<small>On the Games tab here, or on STX itself. It shows on Portfolio.</small>"), "How it works");
    // paper money is said where the name is, on the connect card, in How it works and on the balance
    assert.ok(onHtml.includes('<span class="demo-t" title="STX paper money, not real money">Demo</span>') && onHtml.includes('<p class="demo-l"><b>Demo.</b> STX paper money, not real money.</p>') && onHtml.includes(`(CFG.demo ? '<p class="demo-l"><b>Demo.</b> ' + esc(VN) + " paper money, not real money.</p>" : "")`) && onHtml.includes('const BAL = esc(VN) + (CFG.demo ? " demo balance" : " balance");') && onHtml.includes('"demo":true'), "the page says it is a demo");
    assert.ok(onHtml.includes("const buyCfg = () => (S.games && S.games.buy && S.games.buy.on ? S.games.buy : null);") && onHtml.includes('api("/api/shadow/member/buy", "POST", Object.assign({ ticker: s.ticker, spendCents: b.spend, shown: { venueContracts: q.venueContracts, limitPriceCents: q.limitPriceCents } }, rule ? { rule: rule } : {}))') && onHtml.includes("One limit order in your own ' + esc(VN) + \" account, at the price shown or better.") && onHtml.includes('<a class="buy" href="\' + esc(v.url) + \'" target="_blank" rel="noopener">Buy on \' + esc(VN) + OUT + "</a>"'), "the ticket, and the link to the venue where there is no ticket");
    // with the ticket on a Games row is the club and the price to buy at (no bid and floor chips, no line above the list); the ticket is
    // the amount, what it buys, what it pays and the button; the cost to the cent, the order's own words and the lock line are behind Details
    assert.ok(onHtml.includes('"buy":true') && onHtml.includes(`main.innerHTML = (CFG.buy ? '<h1 class="pg">Games</h1>' : `) && onHtml.includes('const px = B ? "" : v.bestBidCents != null ?'), "the Games rows");
    assert.ok(onHtml.includes(`'<div class="tk-more"><button type="button" class="ael-tg" data-btg="' + esc(s.ticker) + '" aria-expanded="' + !!b.details + '">Details' + TGC + "</button></div>"`) && onHtml.includes(`'<div class="ael-dl">Cost</div><div class="ael-dv"><b>' + usd(q.costCents) + "</b>" + (q.maxCostCents > q.costCents ? ", never more than " + usd(q.maxCostCents) : "")`) && onHtml.includes(`'<div class="ael-dl">Lock in</div><div class="ael-dv">A Max floor lock at '`), "the ticket's Details");
    assert.ok(!onHtml.includes("stxapp_") && !onHtml.includes("lock-key-") && !onHtml.includes("op-secret"), "no key of any kind on the page");
    const onPrivacy = await (await fetch(`${base}/app/privacy`)).text();
    assert.ok(onPrivacy.includes("<p>Only the orders you tap: <b>one buy</b> of a side you pick on the Games tab, or of a combo you build there, for the amount you name; <b>one buy</b> of the other team in a combo's last game, when you ask for it; <b>one order</b> to lock a position you hold, or part of it; and, if you choose to leave early, <b>one buy</b> of the same contracts. On a combo, STX places the order in your account when you take its firms' price. Nothing else is ever placed.") && onPrivacy.includes("<li>A record of each lock and of each buy placed from this page: the market, the size, the prices, the times.</li>") && onPrivacy.includes("A buy is not on the public record."), "privacy says what is placed and kept");

    // THE QUOTE: $25 of the Kings at the offers (30 at 47c, then 49c): 51 contracts, never more than $24.99; a Max floor lock on them at the 45c bid would keep 40 x 45c
    const q = await get(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=2500`);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual(q.body.buy, {
      ticker: SAC,
      venue: "stx",
      venueName: "STX",
      league: "nba",
      side: "Sacramento Kings",
      opponent: "Golden State Warriors",
      event: "Golden State Warriors at Sacramento Kings",
      eventTimeIso: START,
      spendCents: 2500,
      venueContracts: 51,
      contracts: 51,
      limitPriceCents: 49,
      avgCentsPerDollar: 48,
      costCents: 2439,
      maxCostCents: 2499,
      payoutCents: 5100,
      depthLimited: false,
      availableCents: 25_000,
      lockFloorCents: 1800,
    });
    assert.equal(q.body.holder, alias);
    assert.equal(venue.orders.length, 0, "a quote sends nothing");

    // REFUSED IN WORDS, nothing sent
    const refused = async (path: string, status: number, code: string, message: string | RegExp) => {
      const r = await get(path);
      assert.deepEqual([r.status, r.body.ok, r.body.code], [status, false, code], `${path}: ${JSON.stringify(r.body)}`);
      if (typeof message === "string") assert.equal(r.body.message, message);
      else assert.match(r.body.message, message);
    };
    await refused(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=50`, 200, "too_small", "The least one order can be here is $1.");
    await refused(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=10001`, 200, "over_cap", "The most one order can be here is $100.");
    await refused(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=25.50`, 400, "bad_request", "The amount has to be whole cents.");
    await refused(`/api/shadow/member/buy/quote?spend=2500`, 400, "bad_request", "ticker is required");
    await refused(`/api/shadow/member/buy/quote?ticker=${BOS}&spend=2500`, 200, "already_held", "You already hold this side; it is on Portfolio with its Lock in line.");
    await refused(`/api/shadow/member/buy/quote?ticker=KXNBAGAME-NOPE&spend=2500`, 200, "not_offered", "This side isn't on the Games list.");
    await refused(`/api/shadow/member/buy/quote?ticker=${DEN}&spend=2500`, 200, "market_too_close_to_start", /^This game starts too soon to buy here \(the list closes \d+ minutes before the start\)\.$/);
    await refused(`/api/shadow/member/buy/quote?ticker=${MIA}&spend=2500`, 200, "no_offers", "STX shows no offers on this side right now; there is nothing to buy at.");
    venue.markets["m-gsw"].trading = false;
    await refused(`/api/shadow/member/buy/quote?ticker=${GSW}&spend=2500`, 200, "market_suspended", "STX has paused this market for the moment; try again in a few seconds.");
    venue.markets["m-gsw"] = { ...venue.markets["m-gsw"], trading: true, event_status: "in_progress" };
    await refused(`/api/shadow/member/buy/quote?ticker=${GSW}&spend=2500`, 200, "market_not_active", "This game has started; buying here is before the game only.");
    venue.markets["m-gsw"] = { ...venue.markets["m-gsw"], event_status: "scheduled" };
    // the balance has to cover the most the order can cost
    venue.balance = "20.00";
    const poor = await get(`/api/shadow/member/account?fresh=1`);
    assert.equal(poor.body.balance.availableCents, 2000);
    await refused(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=2500`, 200, "insufficient_balance", "Your STX balance has $20 available; this order can cost up to $24.99.");
    venue.balance = "250.00";
    await get(`/api/shadow/member/account?fresh=1`);
    // the user terms, when a version is in force: the same gate as the lock, on the quote and on the tap
    const TERMS = { version: "2026-11-20", url: "https://atticustrade.example/terms" };
    worker.wireLockEngine({ ...engine, terms: { required: true, terms: TERMS, notes: [] } });
    const tq = await get(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=2500`);
    assert.deepEqual([tq.status, tq.body.ok, tq.body.code, tq.body.message, tq.body.terms], [200, false, "terms_not_accepted", "Read and accept the terms on Portfolio to buy here.", TERMS]);
    const tb = await post("/api/shadow/member/buy", { ticker: SAC, spendCents: 2500, shown: { venueContracts: 51, limitPriceCents: 49 } });
    assert.deepEqual([tb.status, tb.body.code], [200, "terms_not_accepted"]);
    worker.wireLockEngine({ ...engine, terms: { required: false, terms: null, notes: [] } });
    assert.equal(venue.orders.length, 0, "none of these reached the venue");
    assert.equal(existsSync(buysPath), false, "and nothing was written");

    // THE TAP. The cookie alone is not enough (the page's own header has to be on a POST); what was shown has to come with it.
    const bare = await fetch(`${base}/api/shadow/member/buy`, { method: "POST", headers: { ...ck, "content-type": "application/json" }, body: JSON.stringify({ ticker: SAC, spendCents: 2500, shown: { venueContracts: 51, limitPriceCents: 49 } }) });
    assert.equal(bare.status, 403);
    assert.equal((await get("/api/shadow/member/buy")).status, 405, "a GET buys nothing");
    const noShown = await post("/api/shadow/member/buy", { ticker: SAC, spendCents: 2500 });
    assert.deepEqual([noShown.status, noShown.body.code], [400, "bad_request"]);
    // an order that could cost more than the amount named is not one the quote could have shown
    const over = await post("/api/shadow/member/buy", { ticker: SAC, spendCents: 1000, shown: { venueContracts: 21, limitPriceCents: 49 } });
    assert.deepEqual([over.status, over.body.code], [400, "bad_request"]);
    // the offers moved after the price was shown: nothing is sent, and the answer is the price now
    venue.markets["m-sac"].offers = [{ price: "0.48", quantity: "30" }, { price: "0.50", quantity: "100" }];
    const moved = await post("/api/shadow/member/buy", { ticker: SAC, spendCents: 2500, shown: { venueContracts: 51, limitPriceCents: 49 } });
    assert.deepEqual([moved.status, moved.body.ok, moved.body.code, moved.body.message], [200, false, "price_moved", "STX's offers moved since the price was shown; nothing was sent. Here is the price now."]);
    assert.deepEqual([moved.body.buy.venueContracts, moved.body.buy.limitPriceCents, moved.body.buy.costCents, moved.body.buy.maxCostCents], [50, 50, 2440, 2500]);
    assert.equal(venue.orders.length, 0);
    venue.markets["m-sac"].offers = [{ price: "0.47", quantity: "30" }, { price: "0.49", quantity: "100" }];

    // THE BUY: one limit order, the one shown, in the member's own account; the answer and the line are the venue's fills
    const buy = await post("/api/shadow/member/buy", { ticker: SAC, spendCents: 2500, shown: { venueContracts: 51, limitPriceCents: 49 } });
    assert.equal(buy.status, 200, JSON.stringify(buy.body));
    assert.deepEqual([buy.body.ok, buy.body.ticker, buy.body.holder, buy.body.recorded, buy.body.partial], [true, SAC, alias, true, false]);
    const { orderId, note, ...bought } = buy.body.buy;
    assert.deepEqual(bought, { venue: "stx", venueName: "STX", league: "nba", side: "Sacramento Kings", event: "Golden State Warriors at Sacramento Kings", eventTimeIso: START, spendCents: 2500, requestedContracts: 51, boughtContracts: 51, limitPriceCents: 49, avgPriceCents: 48, costCents: 2439, feeCents: 0, payoutCents: 5100, status: "filled" });
    assert.equal(note, "51 filled at 0.49 or better");
    assert.equal(venue.orders.length, 1, "one order");
    const sent = venue.orders[0];
    assert.deepEqual([sent.action, sent.market_id, sent.order_type, sent.price, sent.quantity], ["buy", "m-sac", "limit", "0.49", "51"]);
    // an id of ours on the order, so a placement whose answer was lost is found and never sent twice (the ticker's last 24 characters)
    assert.ok(String(sent.client_order_id).includes("26oct14gswsac-sac"));
    assert.match(String(sent.client_order_id), /^atticus-buy-[a-z0-9-]{24}-[0-9a-f]{8}$/);
    // the line: who by the page's alias, the market, the size and the money, the venue's own fills; no token
    const file = readFileSync(buysPath, "utf8");
    assert.ok(!file.includes("stxapp_"));
    const lines = file.trim().split("\n").map((l) => JSON.parse(l) as Any);
    assert.equal(lines.length, 1);
    assert.deepEqual(
      [lines[0].type, lines[0].holder, lines[0].venue, lines[0].ticker, lines[0].marketId, lines[0].spendCents, lines[0].requestedContracts, lines[0].boughtContracts, lines[0].limitPriceCents, lines[0].costCents, lines[0].payoutCents, lines[0].orderId, lines[0].figuresFrom, lines[0].venueFills],
      ["member_buy", alias, "stx", SAC, "m-sac", 2500, 51, 51, 49, 2439, 5100, orderId, "fills", [{ price: "0.47", filled: "30", tradeFee: "0.00" }, { price: "0.49", filled: "21", tradeFee: "0.00" }]],
    );
    // a buy is not a lock: no lock ledger was made for the member, and there is no lock on their history; the buy itself is there,
    // as what was bought and what it cost (no order id, no fills)
    assert.equal(existsSync(join(dir, `lock-ledger-${alias}.jsonl`)), false);
    const hist = (await get("/api/shadow/member/history")).body;
    assert.deepEqual(hist.records, []);
    assert.deepEqual(hist.buys.map((b: Any) => [b.ticker, b.side, b.contracts, b.avgPriceCents, b.costCents, b.payoutCents]), [[SAC, "Sacramento Kings", 51, 48, 2439, 5100]]);
    assert.ok(!JSON.stringify(hist.buys).includes(String(orderId)) && !("holder" in hist.buys[0]) && !("venueFills" in hist.buys[0]));
    // another visitor (their own cookie) sees none of it
    const other = { cookie: ((await fetch(`${base}/app`)).headers.get("set-cookie") ?? "").split(";")[0] };
    assert.deepEqual((await get("/api/shadow/member/history", other)).body.buys, []);
    // the page: History lists the buys with the past locks, newest first, and reads them again after a buy
    assert.ok(onHtml.includes('lineHtml("off", b.byRule ? "Stake back" : "Bought", "<b>" + esc(b.contracts) + "</b> at " + cents(b.avgPriceCents) + " · <b>" + usd(b.costCents)') && onHtml.includes("if (r.ok && r.json && r.json.ok) { S.history = r.json.records || []; S.buys = r.json.buys || []; }") && onHtml.includes("setTimeout(() => void loadGames(), 1800);\n      void loadHistory();") && onHtml.includes("No buys or past locks yet.<br>Open locks are on Portfolio."), "History carries the buys");
    // the position is in the account at once (the caches were dropped), with the balance less the cost; the Games row is held, and buying it again is refused
    const pos = await get("/api/shadow/positions");
    assert.deepEqual(pos.body.positions.map((p: Any) => [p.ticker, p.contracts, p.entryCents]).sort(), [[BOS, 50, 42], [SAC, 51, 48]].sort());
    assert.equal((await get("/api/shadow/member/account")).body.balance.availableCents, 25_000 - 2439);
    games = await get("/api/shadow/member/games");
    assert.equal(games.body.games.find((g: Any) => g.ticker === SAC).held, true);
    await refused(`/api/shadow/member/buy/quote?ticker=${SAC}&spend=1000`, 200, "already_held", "You already hold this side; it is on Portfolio with its Lock in line.");

    // A PARTIAL FILL is a smaller buy, said so; NO FILL writes nothing
    venue.fillMode = "partial";
    const pq = (await get(`/api/shadow/member/buy/quote?ticker=${GSW}&spend=2000`)).body.buy;
    assert.deepEqual([pq.venueContracts, pq.limitPriceCents, pq.costCents], [37, 53, 1961]);
    const part = await post("/api/shadow/member/buy", { ticker: GSW, spendCents: 2000, shown: { venueContracts: pq.venueContracts, limitPriceCents: pq.limitPriceCents } });
    assert.deepEqual([part.body.ok, part.body.partial, part.body.buy.requestedContracts, part.body.buy.boughtContracts, part.body.buy.costCents, part.body.buy.payoutCents], [true, true, 37, 17, 901, 1700]);
    assert.match(part.body.buy.note, /^17 of 37 filled at 0\.53 or better; the rest /);
    venue.fillMode = "none";
    venue.markets["m-mia"].offers = [{ price: "0.63", quantity: "100" }];
    const nq = (await get(`/api/shadow/member/buy/quote?ticker=${MIA}&spend=1000`)).body.buy;
    const none = await post("/api/shadow/member/buy", { ticker: MIA, spendCents: 1000, shown: { venueContracts: nq.venueContracts, limitPriceCents: nq.limitPriceCents } });
    assert.deepEqual([none.status, none.body.ok, none.body.code, none.body.message], [200, false, "not_filled", "STX's offers moved before the order reached them; nothing was bought."]);
    assert.equal(readFileSync(buysPath, "utf8").trim().split("\n").length, 2, "the partial is a line, the miss is not");
    venue.fillMode = "full";

    // TWO TAPS AT ONCE on one side are one order
    venue.orderDelayMs = 120;
    const shown = { venueContracts: nq.venueContracts, limitPriceCents: nq.limitPriceCents };
    const both = await Promise.all([post("/api/shadow/member/buy", { ticker: MIA, spendCents: 1000, shown }), post("/api/shadow/member/buy", { ticker: MIA, spendCents: 1000, shown })]);
    assert.deepEqual(both.map((r) => r.body.ok ? "bought" : r.body.code).sort(), ["bought", "buy_in_flight"]);
    assert.equal(both.find((r) => !r.body.ok)?.status, 409);
    assert.equal(venue.orders.filter((o) => o.market_id === "m-mia").length, 2, "the miss before, and one order now");
    venue.orderDelayMs = 0;

    // THE OPERATOR'S COUNT of what the page originated: operator only; the member's cookie and the lock key are not enough
    assert.equal((await get("/api/shadow/member/buys")).status, 403);
    assert.equal((await get("/api/shadow/member/buys", { "x-lock-key": "lock-key-0123456789" })).status, 403);
    const tally = await get("/api/shadow/member/buys", { "x-admin-token": "op-secret" });
    assert.equal(tally.status, 200, JSON.stringify(tally.body).slice(0, 300));
    const miaCost = nq.costCents as number;
    assert.deepEqual([tally.body.on, tally.body.maxOrderUsd, tally.body.totals.orders, tally.body.totals.members, tally.body.totals.contracts, tally.body.totals.costCents, tally.body.totals.byLeague], [true, 100, 3, 1, 51 + 17 + nq.contracts, 2439 + 901 + miaCost, [{ league: "nba", orders: 3, contracts: 51 + 17 + nq.contracts, costCents: 2439 + 901 + miaCost }]]);
    assert.deepEqual([tally.body.records.length, tally.body.records[0].ticker, tally.body.records[2].ticker, tally.body.totals.byDay.length], [3, MIA, SAC, 1], "newest first");
    assert.deepEqual((await get("/api/shadow/member/history")).body.buys.map((b: Any) => b.ticker), [MIA, GSW, SAC], "the member's History, newest first");
    assert.ok(!JSON.stringify(tally.body).includes("stxapp_"), "no token in the operator's read");
    // the usage read counts the same buys under the member's alias: one person who bought and has not locked yet
    const usage = await get("/api/shadow/usage", { "x-admin-token": "op-secret" });
    assert.deepEqual(
      [usage.status, usage.body.demo, usage.body.people.bought, usage.body.people.locked, usage.body.buys.count, usage.body.buys.costCents, usage.body.buys.lockedAfter, usage.body.volume.orders, usage.body.volume.totalCents, usage.body.rates.lockedOfTraded],
      [200, true, 1, 0, 3, 2439 + 901 + miaCost, 0, 3, 2439 + 901 + miaCost, 0],
    );
    assert.deepEqual(usage.body.members.filter((m: Any) => m.buys > 0).map((m: Any) => [m.member, m.buys, m.locks, m.activeDays]), [[alias, 3, 0, 1]]);

    // A CANCEL THE VENUE REFUSES: the answer never says the rest was cancelled; it says the order may still be open, and the operator is told
    const LEFT_OPEN = "STX did not confirm that the unfilled part of the order was cancelled. It may still be open in your STX account: check your open orders there.";
    const alerts: string[] = [];
    const realError = console.error;
    console.error = (...a: unknown[]) => { alerts.push(a.map(String).join(" ")); };
    try {
      venue.cancelRefused = true;
      venue.fillMode = "none";
      const dq = (await get(`/api/shadow/member/buy/quote?ticker=${DET}&spend=2000`)).body.buy;
      assert.deepEqual([dq.venueContracts, dq.limitPriceCents], [40, 50]);
      const shownDet = { venueContracts: dq.venueContracts, limitPriceCents: dq.limitPriceCents };
      const miss = await post("/api/shadow/member/buy", { ticker: DET, spendCents: 2000, shown: shownDet });
      assert.deepEqual([miss.status, miss.body.ok, miss.body.code, miss.body.leftOpen, miss.body.message, miss.body.order.status], [200, false, "not_filled", LEFT_OPEN, `STX's offers moved before the order reached them; nothing was bought. ${LEFT_OPEN}`, "open"]);
      assert.match(miss.body.order.note, /; the order could not be cancelled \(http_409\) and may still be open at the venue$/);
      venue.fillMode = "partial";
      const some = await post("/api/shadow/member/buy", { ticker: DET, spendCents: 2000, shown: shownDet });
      assert.deepEqual([some.body.ok, some.body.partial, some.body.leftOpen, some.body.buy.requestedContracts, some.body.buy.boughtContracts], [true, true, LEFT_OPEN, 40, 20]);
      assert.equal(some.body.buy.note, "20 of 40 filled at 0.50 or better; the rest could not be cancelled (http_409) and may still be open at the venue");
      // a cancel the venue takes carries no such words
      venue.cancelRefused = false;
      assert.equal(part.body.leftOpen, undefined);
      assert.equal(none.body.leftOpen, undefined);
    } finally {
      console.error = realError;
      venue.cancelRefused = false;
      venue.fillMode = "full";
    }
    const told = alerts.filter((l) => l.includes("member_order_unknown"));
    assert.equal(told.length, 2, alerts.join("\n"));
    for (const l of told) assert.match(l, new RegExp(`^\\[event-shadow\\] member_order_unknown: buy ${DET}: STX refused the cancel of what was left of ${alias}'s order ord-\\d+ \\(http_409\\); it may still be open at the venue\\. Cancel it there\\.$`));
    assert.ok(!alerts.join("\n").includes("stxapp_"), "no token in an alert");
  } finally {
    await new Promise<void>((r) => worker.server.close(() => r()));
    venue.close();
  }
});
