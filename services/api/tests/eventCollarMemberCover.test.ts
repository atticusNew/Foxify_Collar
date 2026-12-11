/**
 * The last pick of a combo, with the ticket left open (memberCover.ts) and its routes on the
 * shadow worker. Once one pick is left and every other pick is in, the member may buy the other
 * club in the last game, in their own account, for an amount they name: the ticket is not
 * touched, the buy is the buy ticket's order and the buy ticket's line, and the line carries the
 * ticket it is for. Refused in words when the ticket is not there yet, when the venue lists no
 * other side, when there is nothing to buy at, and when the balance is short. A small fake venue
 * stands in for the exchange: its OAuth token endpoint, balance, positions, markets, orders, fills.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemberSessions, comboTickerOf, memberAppConfigFromEnv, type MemberParlayLeg, type RawMemberPosition } from "../src/eventCollar/crossVenue/memberApp";
import { memberBuysOf, type MemberBuyRecord } from "../src/eventCollar/crossVenue/memberBuy";
import { coverBuysOf, coverCapVenueContracts, gameCanEndLevel, heldCovers, lastLegOf, memberLastLegFromEnv, opponentMarketOf, quoteCover } from "../src/eventCollar/crossVenue/memberCover";
import type { VenueLevel } from "../src/eventCollar/crossVenue/memberSale";
import type { RawOutcomeMarket } from "../src/eventCollar/crossVenue/venueMarkets";
import type { GameMarketRow, OneQuoteResult } from "../scripts/eventProtectXDemoService";

const DOLLAR = 1_000_000;
const level = (price: number, contracts: number): VenueLevel => ({ priceMicro: Math.round(price * DOLLAR), quantityMilli: Math.round(contracts * 1000) });
const START = new Date(Date.now() + 3 * 3_600_000).toISOString();
const NEXT_DAY = new Date(Date.now() + 27 * 3_600_000).toISOString();

function market(id: string, winner: string, other: string, winnerIsHome: boolean, start: string, bids: Array<[string, string]>, offers: Array<[string, string]>): RawOutcomeMarket {
  const home = winnerIsHome ? winner : other;
  const away = winnerIsHome ? other : winner;
  const event = `ev-${home.split(" ").at(-1)?.toLowerCase()}`;
  return {
    market_id: id,
    event_id: event,
    grouping_id: `${event}:moneyline:full`,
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

const combo = (id: string, start: string, legs: Array<{ market_id: string; result?: string }>): RawOutcomeMarket =>
  ({ ...market(id, "", "", true, start, [], []), event_id: `ev-${id}`, grouping_id: null, rules: "combo", competition: "Combo", event_title: "", symbol: `${id} combo`, participants: [], legs }) as RawOutcomeMarket;

// ---------------------------------------------------------------------------
// units
// ---------------------------------------------------------------------------

test("the setting: on unless it says off", () => {
  const says = (v?: string) => memberLastLegFromEnv((v === undefined ? {} : { MEMBER_APP_LAST_LEG: v }) as NodeJS.ProcessEnv);
  assert.deepEqual([undefined, "", "1", "true", "on", "yes"].map(says), [true, true, true, true, true, true]);
  assert.deepEqual(["0", "false", "no", "off", " OFF "].map(says), [false, false, false, false, false]);
});

test("a level game: leagues that cannot end level say nothing; the rest are told neither side pays", () => {
  assert.deepEqual(["nba", "NHL", "mlb"].map(gameCanEndLevel), [false, false, false]);
  assert.deepEqual(["nfl", "epl", "other", null, undefined].map(gameCanEndLevel), [true, true, true, true, true]);
});

test("the last pick: exactly one pick open, every other one won, and the open one placed on a market", () => {
  const leg = (state: MemberParlayLeg["state"], marketId: string | null = "m"): MemberParlayLeg => ({ marketId, side: "Club", event: "", startsIso: null, state, priceCents: null });
  const one = lastLegOf([leg("won"), leg("pending", "m-last"), leg("won")]);
  assert.deepEqual([one.ok, one.ok && one.index, one.ok && one.leg.marketId], [true, 1, "m-last"]);
  assert.equal(lastLegOf([leg("won"), leg("live", "m-on")]).ok, true, "a last pick whose game is on is still the last pick");
  const why = (legs: MemberParlayLeg[] | undefined) => { const c = lastLegOf(legs); return c.ok ? "ok" : c.why; };
  assert.deepEqual(
    [why(undefined), why([]), why([leg("pending")]), why([leg("pending"), leg("pending")]), why([leg("won"), leg("won")]), why([leg("lost"), leg("pending")]), why([leg("void"), leg("pending")]), why([leg("won"), leg("pending", null)])],
    ["not_last_leg", "not_last_leg", "not_last_leg", "not_last_leg", "not_last_leg", "not_last_leg", "leg_void", "leg_unplaced"],
  );
});

test("the other club's market: the same event and grouping, the two clubs in each other's place, the same start, and only when there is exactly one", () => {
  const sac = market("m-sac", "Sacramento Kings", "Golden State Warriors", true, START, [], []);
  const gsw = market("m-gsw", "Golden State Warriors", "Sacramento Kings", false, START, [], []);
  const bos = market("m-bos", "Boston Celtics", "Los Angeles Lakers", true, START, [], []);
  assert.equal(opponentMarketOf(sac, [bos, sac, gsw])?.market_id, "m-gsw");
  assert.equal(opponentMarketOf(gsw, [bos, sac, gsw])?.market_id, "m-sac", "either way round");
  assert.equal(opponentMarketOf(sac, [bos, sac]), null, "not listed");
  // the same two clubs again tomorrow night is another game
  assert.equal(opponentMarketOf(sac, [{ ...gsw, event_start: NEXT_DAY }]), null);
  assert.equal(opponentMarketOf(sac, [{ ...gsw, event_id: "ev-other" }]), null);
  // a winner of the first half shares the event and not the grouping
  assert.equal(opponentMarketOf(sac, [{ ...gsw, grouping_id: "ev-kings:moneyline:1h" }]), null);
  // the same side again is not the other side; nor is a market that names other clubs
  assert.equal(opponentMarketOf(sac, [{ ...sac, market_id: "m-sac-2" }]), null);
  assert.equal(opponentMarketOf(sac, [{ ...gsw, participants: [{ name: "Sacramento Kings", role: "home" }, { name: "Phoenix Suns", role: "away" }] }]), null);
  // two that fit: which of them is the game's own is not guessed
  assert.equal(opponentMarketOf(sac, [gsw, { ...gsw, market_id: "m-gsw-2" }]), null);
  // a combination, or a market with no event, has no other side
  assert.equal(opponentMarketOf(combo("m-c", START, []), [gsw]), null);
  assert.equal(opponentMarketOf({ ...sac, event_id: null, grouping_id: null }, [gsw]), null);
});

test("how much may be bought: one contract for each dollar the ticket pays, less what is already held; the quote stops there", () => {
  // a ticket paying $100 on $1 contracts: 100, less 30.5 held (counted as 31)
  assert.deepEqual([coverCapVenueContracts(10_000, DOLLAR, 0), coverCapVenueContracts(10_000, DOLLAR, 30_500), coverCapVenueContracts(10_000, DOLLAR, 100_000), coverCapVenueContracts(10_000, DOLLAR, 250_000)], [100, 69, 0, 0]);
  // a ticket paying $99.99 covers 99 whole contracts; 50c contracts take two for each dollar
  assert.deepEqual([coverCapVenueContracts(9_999, DOLLAR, 0), coverCapVenueContracts(10_000, DOLLAR / 2, 0)], [99, 200]);
  const asks = [level(0.55, 200), level(0.53, 40)];
  // $25 buys 45 (40 at 53c and 5 at 55c), well inside a cap of 100
  const q = quoteCover(asks, 2500, DOLLAR, 100);
  assert.ok(q.ok);
  assert.deepEqual([q.quote.venueContracts, q.quote.limitPriceCents, q.quote.costCents, q.quote.maxCostCents, q.quote.payoutCents, q.quote.full, q.quote.depthLimited], [45, 55, 2395, 2475, 4500, false, false]);
  // $100 would buy 181; the ticket pays $100, so the buy stops at 100 contracts and costs what those cost
  const full = quoteCover(asks, 10_000, DOLLAR, 100);
  assert.ok(full.ok);
  assert.deepEqual([full.quote.venueContracts, full.quote.costCents, full.quote.payoutCents, full.quote.full, full.quote.depthLimited], [100, 2120 + 60 * 55, 10_000, true, false]);
  // 31 already held: 69 more and no further
  const rest = quoteCover(asks, 10_000, DOLLAR, 69);
  assert.ok(rest.ok);
  assert.deepEqual([rest.quote.venueContracts, rest.quote.full], [69, true]);
  // nothing offered, or an amount that buys less than one contract, is the buy ticket's own refusal
  const none = quoteCover([], 2500, DOLLAR, 100);
  assert.deepEqual([none.ok, !none.ok && none.why], [false, "no_offers"]);
  const small = quoteCover(asks, 40, DOLLAR, 100);
  assert.deepEqual([small.ok, !small.ok && small.why], [false, "too_small"]);
});

test("what is held for a ticket: only buys written for it, only while the contracts and the ticket are both still held, never counted twice", () => {
  const rec = (holder: string, marketId: string, contracts: number, costCents: number, ticket?: string): MemberBuyRecord =>
    ({ type: "member_buy", at: "2026-11-21T18:00:00.000Z", holder, venue: "stx", ticker: marketId, league: marketId === "m-gsw" ? "nba" : "nfl", side: marketId === "m-gsw" ? "Golden State Warriors" : "Phoenix Suns", event: "", eventTimeIso: START, marketId, boughtContracts: contracts, costCents, ...(ticket ? { cover: { comboMarketId: ticket, combo: "Celtics, Kings", leg: "Sacramento Kings" } } : {}) }) as unknown as MemberBuyRecord;
  const A = "m-aaaaaaaaaaaaaaaa";
  const records = [rec(A, "m-gsw", 45, 2395, "t1"), rec(A, "m-gsw", 20, 1100, "t1"), rec(A, "m-phx", 10, 400, "t2"), rec(A, "m-gsw", 30, 1500), rec("m-bbbbbbbbbbbbbbbb", "m-gsw", 99, 5000, "t1")];
  const bought = coverBuysOf(records, A);
  assert.deepEqual([...bought.keys()].sort(), ["t1", "t2"]);
  assert.deepEqual(bought.get("t1")?.get("m-gsw"), { side: "Golden State Warriors", league: "nba", hundredths: 6500, costCents: 3495 }, "two buys for one ticket add up; a plain buy and another member's are left out");
  // both tickets live, everything still held (the 30 bought plainly are in the same position): t1 is covered by 65 of the 95
  let h = heldCovers(bought, ["t1", "t2"], new Map([["m-gsw", 9500], ["m-phx", 1000]]));
  assert.deepEqual(h.byTicket.get("t1"), { side: "Golden State Warriors", contracts: 65, costCents: 3495, payoutCents: 6500, canEndLevel: false });
  assert.deepEqual(h.byTicket.get("t2"), { side: "Phoenix Suns", contracts: 10, costCents: 400, payoutCents: 1000, canEndLevel: true });
  assert.deepEqual([...h.covered], [["m-gsw", 6500], ["m-phx", 1000]]);
  // part since closed on the venue: what is left is what counts, with its share of the cost (rounded up)
  h = heldCovers(bought, ["t1", "t2"], new Map([["m-gsw", 2000]]));
  assert.deepEqual(h.byTicket.get("t1"), { side: "Golden State Warriors", contracts: 20, costCents: 1076, payoutCents: 2000, canEndLevel: false });
  assert.equal(h.byTicket.has("t2"), false, "nothing held, nothing counted");
  // a ticket that has settled is not in the list: its contracts are a position of their own again
  h = heldCovers(bought, ["t2"], new Map([["m-gsw", 9500], ["m-phx", 1000]]));
  assert.deepEqual([[...h.byTicket.keys()], [...h.covered]], [["t2"], [["m-phx", 1000]]]);
  // History says which buys were for a ticket's last leg
  assert.deepEqual(memberBuysOf(records, A).map((b) => b.coverFor ?? null), ["Celtics, Kings", "Celtics, Kings", "Celtics, Kings", null]);
});

// ---------------------------------------------------------------------------
// the fake venue
// ---------------------------------------------------------------------------

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

interface FakeVenue {
  base: string;
  close(): void;
  fillMode: "full" | "none";
  orders: Array<Record<string, unknown>>;
  issueCode(authorizeUrlStr: string): { code: string; state: string };
  positions: RawMemberPosition[];
  markets: Record<string, RawOutcomeMarket>;
  balance: string;
  orderDelayMs: number;
}

async function fakeVenue(): Promise<FakeVenue> {
  const codes = new Map<string, string>();
  const access = new Set<string>();
  const orders = new Map<string, Record<string, unknown> & { fills: Array<{ price: string; filled: string }> }>();
  let seq = 0;
  const V: FakeVenue = { base: "", close: () => undefined, fillMode: "full", orders: [], issueCode: (u) => { const url = new URL(u); const code = `code-${++seq}`; codes.set(code, url.searchParams.get("code_challenge") ?? ""); return { code, state: url.searchParams.get("state") ?? "" }; }, positions: [], markets: {}, balance: "250.00", orderDelayMs: 0 };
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
        const fills: Array<{ price: string; filled: string }> = [];
        let left = V.fillMode === "none" ? 0 : want;
        for (const l of m?.offers ?? []) {
          if (left <= 0) break;
          if (Number(l.price) > Number(body.price)) continue;
          const q = Math.min(left, Number(l.quantity));
          fills.push({ price: String(l.price), filled: String(q) });
          left -= q;
        }
        const filled = fills.reduce((s, f) => s + Number(f.filled), 0);
        const moved = fills.reduce((s, f) => s + Number(f.filled) * Number(f.price), 0);
        const o = { id, status: filled >= want ? "filled" : "open", action: String(body.action), market_id: String(body.market_id), order_type: "limit", price: String(body.price), quantity: String(want), filled: String(filled), avg_price: filled > 0 ? (moved / filled).toFixed(4) : null, client_order_id: String(body.client_order_id ?? ""), fills };
        orders.set(id, o);
        if (filled > 0) {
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

test("shadow worker last-leg routes: with one pick left and the rest in, a member prices the other club in the last game, buys it with one limit order in their own account while the ticket stays open, is refused in words when it cannot be, and the buy is one line that names the ticket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-cover-"));
  process.env.NODE_ENV = "test";
  process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = join(dir, "lock-ledger.jsonl");
  process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
  process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
  process.env.EVENT_X_ADMIN_TOKEN = "op-secret";
  process.env.EVENT_SHADOW_LOCK_KEY = "lock-key-0123456789";
  for (const k of ["MEMBER_APP_HOST", "MEMBER_APP_HOSTNAME", "MEMBER_APP_BUY", "MEMBER_APP_BUY_MAX_USD", "MEMBER_APP_BUYS_PATH", "MEMBER_APP_LAST_LEG", "MEMBER_APP_ACCESS_CODES", "EVENT_SHADOW_TERMS_VERSION", "EVENT_SHADOW_TERMS_URL"]) delete process.env[k];
  const buysPath = join(dir, "member-buys.jsonl");
  const worker = await import("../scripts/eventShadowWorker");
  const venue = await fakeVenue();
  // the Celtics have won; the Kings play the Warriors tonight; the Nuggets and the Heat have not played
  venue.markets["m-bos"] = { ...market("m-bos", "Boston Celtics", "Los Angeles Lakers", true, new Date(Date.now() - 20 * 3_600_000).toISOString(), [], []), status: "settled", result: "won" };
  venue.markets["m-sac"] = market("m-sac", "Sacramento Kings", "Golden State Warriors", true, START, [["0.45", "60"]], [["0.47", "30"], ["0.49", "100"]]);
  venue.markets["m-gsw"] = market("m-gsw", "Golden State Warriors", "Sacramento Kings", false, START, [["0.51", "60"]], [["0.53", "40"], ["0.55", "200"]]);
  venue.markets["m-den"] = market("m-den", "Denver Nuggets", "Phoenix Suns", true, START, [["0.70", "100"]], [["0.72", "100"]]);
  venue.markets["m-mia"] = market("m-mia", "Miami Heat", "New York Knicks", true, START, [["0.61", "100"]], [["0.63", "100"]]);
  venue.markets["m-nyk"] = market("m-nyk", "New York Knicks", "Miami Heat", false, START, [["0.36", "50"]], [["0.40", "100"]]);
  // four tickets: one pick left (pays $100); two picks left; one pick left on a game whose other side the venue does not list; one pick left (pays $30)
  venue.markets["m-combo"] = combo("m-combo", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-sac" }]);
  venue.markets["m-combo-two"] = combo("m-combo-two", START, [{ market_id: "m-den" }, { market_id: "m-mia" }]);
  venue.markets["m-combo-solo"] = combo("m-combo-solo", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-den" }]);
  venue.markets["m-combo-heat"] = combo("m-combo-heat", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-mia" }]);
  venue.positions = [
    { market_id: "m-combo", position: "100.00", average_open_premium: "-0.30" },
    { market_id: "m-combo-two", position: "10.00", average_open_premium: "-0.40" },
    { market_id: "m-combo-solo", position: "20.00", average_open_premium: "-0.50" },
    { market_id: "m-combo-heat", position: "30.00", average_open_premium: "-0.55" },
  ];
  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: venue.base, MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: KEY_HEX, MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json"), REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" },
    { redirectUri: "http://127.0.0.1/cb", storePath: join(dir, "unused.json") },
  );
  assert.ok(config);
  const engine = { listGameMarkets: async (): Promise<GameMarketRow[]> => [], quoteOne: async (): Promise<OneQuoteResult> => ({ ok: false, status: 404, body: { ok: false } }) as unknown as OneQuoteResult };
  worker.wireLockEngine({ ...engine, venueClient: null, memberSessions: new MemberSessions(config), memberOrder: { waitMs: 60, pollMs: 5 }, memberInPlay: false, memberComboRfq: false });
  await new Promise<void>((r) => worker.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(worker.server.address() as AddressInfo).port}`;
  type Any = Record<string, any>;
  const T = comboTickerOf("m-combo");
  const TWO = comboTickerOf("m-combo-two");
  const SOLO = comboTickerOf("m-combo-solo");
  const HEAT = comboTickerOf("m-combo-heat");
  try {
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
    const ticketRow = (body: Any, n: number): Any => (body.positions as Any[]).find((p) => p.reason === "parlay" && p.contracts === n) ?? {};

    // WITH THE BUY TICKET OFF there is nothing to buy with: the routes do not exist, the tickets ride as they did, the page keeps its words
    let health = await get("/healthz", { "x-admin-token": "op-secret" });
    assert.deepEqual(health.body.lock.member.lastLeg, { on: false });
    const offQuote = await get(`/api/shadow/member/cover/quote?ticker=${T}&spend=2500`);
    assert.deepEqual([offQuote.status, offQuote.body.code, offQuote.body.message], [404, "last_leg_off", "Keeping a combo open on its last pick is not switched on here."]);
    assert.equal((await post("/api/shadow/member/cover", { ticker: T, spendCents: 2500, shown: { venueContracts: 45, limitPriceCents: 55 } })).status, 404);
    let pos = await get("/api/shadow/positions");
    assert.equal(pos.body.cover, undefined);
    assert.deepEqual((pos.body.positions as Any[]).map((p) => [p.ticker, p.lastLeg ?? null, p.cover ?? null]), [[null, null, null], [null, null, null], [null, null, null], [null, null, null]]);
    const offHtml = await page.text();
    assert.ok(!offHtml.includes("With one pick left and every other pick in"), "How it works says nothing of it");
    assert.ok(!(await (await fetch(`${base}/app/privacy`)).text()).includes("the other team in a combo's last game"));

    // ON (the buy ticket on; the setting itself is on unless it says off)
    worker.wireLockEngine({ ...engine, memberBuy: { on: true, maxOrderCents: 10_000, notes: [] } });
    health = await get("/healthz", { "x-admin-token": "op-secret" });
    assert.deepEqual(health.body.lock.member.lastLeg, { on: true });
    worker.wireLockEngine({ ...engine, memberLastLeg: false });
    assert.deepEqual((await get("/healthz", { "x-admin-token": "op-secret" })).body.lock.member.lastLeg, { on: false });
    assert.equal((await get(`/api/shadow/member/cover/quote?ticker=${T}&spend=2500`)).status, 404, "switched off by its own setting");
    worker.wireLockEngine({ ...engine, memberLastLeg: true });

    // THE POSITIONS: the ticket with one pick left carries that pick and a ticker, though the venue prices no combos here; the others ride
    pos = await get("/api/shadow/positions?fresh=1");
    assert.deepEqual(pos.body.cover, { on: true, minOrderCents: 100, maxOrderCents: 10_000, picksCents: [1000, 2500, 5000, 10_000] });
    const t1 = ticketRow(pos.body, 100);
    assert.deepEqual([t1.ticker, t1.combo, t1.payoutCents, t1.lastLeg, t1.cover ?? null], [T, true, 10_000, { side: "Sacramento Kings", opponent: "Golden State Warriors", startsIso: START, live: false }, null]);
    assert.deepEqual([ticketRow(pos.body, 10).ticker, ticketRow(pos.body, 10).lastLeg ?? null], [null, null], "two picks left: not yet");
    assert.equal(ticketRow(pos.body, 20).lastLeg.side, "Denver Nuggets");

    // THE QUOTE: $25 of the Warriors at the offers (40 at 53c, then 55c): 45 contracts, never more than $24.75; nothing sent
    const q = await get(`/api/shadow/member/cover/quote?ticker=${T}&spend=2500`);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual(q.body.cover, {
      ticker: T,
      venue: "stx",
      venueName: "STX",
      league: "nba",
      side: "Golden State Warriors",
      legSide: "Sacramento Kings",
      event: "Golden State Warriors at Sacramento Kings",
      eventTimeIso: START,
      spendCents: 2500,
      venueContracts: 45,
      contracts: 45,
      limitPriceCents: 55,
      avgCentsPerDollar: 54,
      costCents: 2395,
      maxCostCents: 2475,
      payoutCents: 4500,
      depthLimited: false,
      full: false,
      ticketPayoutCents: 10_000,
      heldPayoutCents: 0,
      availableCents: 25_000,
      canEndLevel: false,
      live: false,
      inPlayDelaySec: 0,
    });
    assert.equal(q.body.holder, alias);
    // the most it will price is one contract for each dollar the ticket pays: $100 named, 100 contracts, $54.20
    const qFull = (await get(`/api/shadow/member/cover/quote?ticker=${T}&spend=10000`)).body.cover;
    assert.deepEqual([qFull.venueContracts, qFull.costCents, qFull.payoutCents, qFull.full], [100, 5420, 10_000, true]);
    assert.equal(venue.orders.length, 0, "a quote sends nothing");

    // REFUSED IN WORDS, nothing sent
    const refused = async (path: string, status: number, code: string, message: string) => {
      const r = await get(path);
      assert.deepEqual([r.status, r.body.ok, r.body.code, r.body.message], [status, false, code, message], `${path}: ${JSON.stringify(r.body)}`);
    };
    await refused(`/api/shadow/member/cover/quote?ticker=${TWO}&spend=2500`, 200, "not_last_leg", "This is offered once one pick is left and every other pick has won.");
    await refused(`/api/shadow/member/cover/quote?ticker=${SOLO}&spend=2500`, 200, "not_offered", "STX does not list the other side of the last game as its own market; nothing is offered on it.");
    await refused(`/api/shadow/member/cover/quote?ticker=${comboTickerOf("m-nope")}&spend=2500`, 409, "not_held", "Your STX account holds no such combo.");
    await refused(`/api/shadow/member/cover/quote?ticker=KXNBAGAME-26OCT14GSWSAC-SAC&spend=2500`, 400, "bad_request", "ticker is required: the combo's");
    await refused(`/api/shadow/member/cover/quote?ticker=${T}&spend=50`, 200, "too_small", "The least one order can be here is $1.");
    await refused(`/api/shadow/member/cover/quote?ticker=${T}&spend=10001`, 200, "over_cap", "The most one order can be here is $100.");
    const offers = venue.markets["m-gsw"].offers;
    venue.markets["m-gsw"].offers = [];
    await refused(`/api/shadow/member/cover/quote?ticker=${T}&spend=2500`, 200, "no_offers", "STX shows no offers on Golden State Warriors right now; there is nothing to buy at.");
    venue.markets["m-gsw"].offers = offers;
    venue.markets["m-gsw"].trading = false;
    await refused(`/api/shadow/member/cover/quote?ticker=${T}&spend=2500`, 200, "market_suspended", "STX has paused this game for the moment; try again in a few seconds.");
    venue.markets["m-gsw"].trading = true;
    // the game is on and this service does not take locks in play: before the start only
    venue.markets["m-sac"].event_status = "in_progress";
    await refused(`/api/shadow/member/cover/quote?ticker=${T}&spend=2500`, 200, "market_not_active", "The last game has started; this is offered before it starts.");
    venue.markets["m-sac"].event_status = null;
    // the ticket's own start is its last pick's: a pick placed on a game a day away from it is not priced
    venue.markets["m-combo"].event_start = NEXT_DAY;
    await refused(`/api/shadow/member/cover/quote?ticker=${T}&spend=2500`, 200, "leg_unplaced", "STX does not say which game the last pick is on; nothing is offered on it.");
    venue.markets["m-combo"].event_start = START;
    // THE BALANCE DOES NOT COVER IT: refused at the tap, with both figures, and no order
    venue.balance = "20.00";
    const shown = { venueContracts: 45, limitPriceCents: 55 };
    const short = await post("/api/shadow/member/cover", { ticker: T, spendCents: 2500, shown });
    assert.deepEqual([short.status, short.body.ok, short.body.code, short.body.message, short.body.availableCents, short.body.maxCostCents], [200, false, "insufficient_balance", "Your STX balance has $20 available; this order can cost up to $24.75.", 2000, 2475]);
    venue.balance = "250.00";
    // a tap with nothing shown, a GET on the order route, and a tap from another page's origin
    assert.equal((await post("/api/shadow/member/cover", { ticker: T, spendCents: 2500 })).status, 400);
    assert.equal((await get("/api/shadow/member/cover")).status, 405);
    assert.equal(venue.orders.length, 0, "nothing reached the venue");

    // THE OFFERS MOVED since the price was shown: nothing sent, the new price in the answer
    venue.markets["m-gsw"].offers = [{ price: "0.56", quantity: "200" }];
    const moved = await post("/api/shadow/member/cover", { ticker: T, spendCents: 2500, shown });
    assert.deepEqual([moved.status, moved.body.ok, moved.body.code, moved.body.cover.venueContracts, moved.body.cover.limitPriceCents], [200, false, "price_moved", 44, 56]);
    assert.equal(venue.orders.length, 0);
    venue.markets["m-gsw"].offers = offers;

    // THE ORDER: the one shown, a limit buy of the Warriors in the member's own account; the ticket is not touched
    const buy = await post("/api/shadow/member/cover", { ticker: T, spendCents: 2500, shown });
    assert.equal(buy.status, 200, JSON.stringify(buy.body));
    assert.deepEqual([buy.body.ok, buy.body.ticker, buy.body.holder, buy.body.recorded, buy.body.partial], [true, T, alias, true, false]);
    const { orderId, note, ...bought } = buy.body.cover;
    assert.deepEqual(bought, { venue: "stx", venueName: "STX", side: "Golden State Warriors", legSide: "Sacramento Kings", combo: bought.combo, spendCents: 2500, requestedContracts: 45, boughtContracts: 45, limitPriceCents: 55, avgPriceCents: 54, costCents: 2395, feeCents: 0, payoutCents: 4500, heldPayoutCents: 0, ticketPayoutCents: 10_000, canEndLevel: false, status: "filled" });
    assert.equal(note, "45 filled at 0.55 or better");
    assert.equal(venue.orders.length, 1, "one order");
    const sent = venue.orders[0];
    assert.deepEqual([sent.action, sent.market_id, sent.order_type, sent.price, sent.quantity], ["buy", "m-gsw", "limit", "0.55", "45"]);
    assert.match(String(sent.client_order_id), /^atticus-cover-/);
    assert.equal(venue.positions.find((p) => p.market_id === "m-combo")?.position, "100.00", "the ticket is as it was");
    // the line: the buy's own, in the buys file, with the ticket it is for; no token
    const file = readFileSync(buysPath, "utf8");
    assert.ok(!file.includes("stxapp_"));
    const lines = file.trim().split("\n").map((l) => JSON.parse(l) as Any);
    assert.equal(lines.length, 1);
    assert.deepEqual(
      [lines[0].type, lines[0].holder, lines[0].marketId, lines[0].side, lines[0].boughtContracts, lines[0].limitPriceCents, lines[0].costCents, lines[0].payoutCents, lines[0].orderId, lines[0].cover.comboMarketId, lines[0].cover.leg],
      ["member_buy", alias, "m-gsw", "Golden State Warriors", 45, 55, 2395, 4500, orderId, "m-combo", "Sacramento Kings"],
    );
    assert.equal(lines[0].cover.combo, bought.combo);
    assert.equal(bought.combo, "m-combo combo", "the ticket by the venue's own title");
    // History lists it as a buy, and says what it was for
    const hist = (await get("/api/shadow/member/history")).body;
    assert.deepEqual(hist.buys.map((b: Any) => [b.side, b.contracts, b.costCents, b.coverFor]), [["Golden State Warriors", 45, 2395, bought.combo]]);

    // THE POSITIONS AFTER: the Warriors contracts show on the ticket's row, not as a position of their own; the balance is less the cost
    pos = await get("/api/shadow/positions");
    assert.equal((pos.body.positions as Any[]).length, 4, "the four tickets, and no fifth row");
    assert.deepEqual(ticketRow(pos.body, 100).cover, { side: "Golden State Warriors", contracts: 45, costCents: 2395, payoutCents: 4500, canEndLevel: false });
    assert.equal(ticketRow(pos.body, 100).lastLeg.side, "Sacramento Kings", "more can still be added");
    assert.equal((await get("/api/shadow/member/account")).body.balance.availableCents, 25_000 - 2395);
    // the next quote counts what is held: 55 more is the most, and the page is told what the Warriors already pay
    const more = (await get(`/api/shadow/member/cover/quote?ticker=${T}&spend=10000`)).body.cover;
    assert.deepEqual([more.venueContracts, more.full, more.heldPayoutCents], [55, true, 4500]);
    const rest = await post("/api/shadow/member/cover", { ticker: T, spendCents: 10_000, shown: { venueContracts: more.venueContracts, limitPriceCents: more.limitPriceCents } });
    assert.deepEqual([rest.body.ok, rest.body.cover.boughtContracts, rest.body.cover.heldPayoutCents], [true, 55, 4500]);
    // everything the ticket pays is now held on the other side: no more is priced
    await refused(`/api/shadow/member/cover/quote?ticker=${T}&spend=1000`, 200, "cover_full", "You already hold Golden State Warriors for everything this ticket pays.");
    pos = await get("/api/shadow/positions");
    assert.deepEqual([ticketRow(pos.body, 100).cover.contracts, ticketRow(pos.body, 100).cover.payoutCents, (pos.body.positions as Any[]).length], [100, 10_000, 4]);

    // NO FILL writes nothing; TWO TAPS AT ONCE are one order
    const sq = (await get(`/api/shadow/member/cover/quote?ticker=${HEAT}&spend=2000`)).body.cover;
    // the ticket pays $30: 30 contracts at 40c, though $20 would buy 50
    assert.deepEqual([sq.side, sq.legSide, sq.venueContracts, sq.limitPriceCents, sq.costCents, sq.full], ["New York Knicks", "Miami Heat", 30, 40, 1200, true]);
    venue.fillMode = "none";
    const sShown = { venueContracts: sq.venueContracts, limitPriceCents: sq.limitPriceCents };
    const none = await post("/api/shadow/member/cover", { ticker: HEAT, spendCents: 2000, shown: sShown });
    assert.deepEqual([none.status, none.body.ok, none.body.code, none.body.message], [200, false, "not_filled", "STX's offers moved before the order reached them; nothing was bought."]);
    assert.equal(readFileSync(buysPath, "utf8").trim().split("\n").length, 2, "the two fills are lines, the miss is not");
    venue.fillMode = "full";
    venue.orderDelayMs = 120;
    const both = await Promise.all([post("/api/shadow/member/cover", { ticker: HEAT, spendCents: 2000, shown: sShown }), post("/api/shadow/member/cover", { ticker: HEAT, spendCents: 2000, shown: sShown })]);
    assert.deepEqual(both.map((r) => (r.body.ok ? "bought" : r.body.code)).sort(), ["bought", "buy_in_flight"]);
    venue.orderDelayMs = 0;
    assert.equal(venue.orders.filter((o) => o.market_id === "m-nyk").length, 2, "the miss before, and one order now");

    // THE TICKET SETTLES (the Kings lose): it is no longer live, and the Warriors contracts are a position of their own again
    venue.markets["m-sac"] = { ...venue.markets["m-sac"], status: "settled", result: "lost" };
    pos = await get("/api/shadow/positions?fresh=1");
    const after = pos.body.positions as Any[];
    assert.equal(after.some((p) => p.contracts === 100 && p.reason !== "parlay"), true, "the 100 Warriors contracts list by themselves");
    assert.deepEqual([ticketRow(pos.body, 100).lastLeg ?? null, ticketRow(pos.body, 100).cover ?? null], [null, null]);

    // the page carries the section and its words; no key of any kind
    const onHtml = await (await fetch(`${base}/app`, { headers: ck })).text();
    assert.ok(onHtml.includes("With one pick left and every other pick in, you can also keep the ticket open: buy the other team in the last game, here, for an amount you name."), "How it works");
    assert.ok(onHtml.includes('api("/api/shadow/member/cover", "POST", { ticker: p.ticker, spendCents: c.spend, shown: { venueContracts: q.venueContracts, limitPriceCents: q.limitPriceCents } })') && onHtml.includes('api("/api/shadow/member/cover/quote?ticker="'), "the page prices and sends what was shown");
    assert.ok(onHtml.includes("S.cover = r.json.cover && r.json.cover.on ? r.json.cover : null;") && onHtml.includes('"Keep the ticket open"') && onHtml.includes("If the game ends level, neither pays."), "the section");
    assert.ok(!onHtml.includes("stxapp_") && !onHtml.includes("lock-key-") && !onHtml.includes("op-secret"));
    assert.ok((await (await fetch(`${base}/app/privacy`)).text()).includes("<b>one buy</b> of the other team in a combo's last game, when you ask for it; "), "the privacy page names the order");
  } finally {
    await new Promise<void>((r) => worker.server.close(() => r()));
    venue.close();
  }
});
