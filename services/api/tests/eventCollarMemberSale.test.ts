/**
 * The member app (memberApp.ts, memberSale.ts) and its routes on the shadow worker: a member of
 * the outcome-market exchange ("STX") connects their account through the venue's OAuth (PKCE), the
 * lock is their own limit sell of part of the position into the venue's bid (route "member_sale"),
 * the record is written from the fills (a partial fill is a smaller sale, no fill writes nothing),
 * the comparison on the hedge routes is written beside it and never sent, Leave early buys the
 * contracts back, the public record carries the figures and never the venue's ids. A fake venue
 * stands in for the exchange: its OAuth token endpoint, positions, markets, orders, fills, and its
 * combo negotiation socket (eventCollarComboStandIn.ts), where a combination ticket is priced.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TAIL_PROBABILITIES, chooseRoute, rulesFor, tableRules, type HedgeRouting } from "../src/eventCollar/crossVenue/hedgeRouting";
import { quoteLadderWrap, type NoAskLevel } from "../src/eventCollar/crossVenue/kalshiLadder";
import {
  MemberClient,
  MemberSessions,
  MemberTokenStore,
  authorizeUrl,
  ComboLegMemory,
  comboLegs,
  comboPickWords,
  comboTickerOf,
  isComboMarket,
  leagueOfCompetition,
  legMarketFor,
  pickClubRank,
  pickNamesClub,
  matchMemberMarket,
  memberAppConfigFromEnv,
  memberHolderPositions,
  pkcePair,
  tokenKeyFrom,
  marketResultWord,
  type RawMemberOrder,
  type RawMemberPosition,
} from "../src/eventCollar/crossVenue/memberApp";
import { memberTailTerms, quoteBuyBack, quoteSaleTiers, saleEvCostBps, venueLevelOf, walkLevels, type VenueLevel } from "../src/eventCollar/crossVenue/memberSale";
import { appendShadowRecord, cashDue, loadShadowPositions, settlePayouts, writerPayouts } from "../src/eventCollar/crossVenue/shadowLedger";
import { DEFAULT_CROSS_CONFIG, type CrossQuoteResult } from "../src/eventCollar/crossVenue/types";
import type { RawOutcomeMarket } from "../src/eventCollar/crossVenue/venueMarkets";
import type { CandidateResult, GameMarketRow, OneQuoteInputs, OneQuoteResult } from "../scripts/eventProtectXDemoService";
import { attachComboStandIn, type ComboStandIn } from "./eventCollarComboStandIn";

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const TICKER = "KXNBAGAME-26OCT14LALBOS-BOS";
const TICKER2 = "KXNBAGAME-26OCT14NYKMIA-MIA";
const TICKER3 = "KXNBAGAME-26OCT14CHIDET-DET";
const SOON = "KXNBAGAME-26OCT14PHXDEN-DEN";
const START = new Date(Date.now() + 3 * 3_600_000).toISOString();
const START_SOON = new Date(Date.now() + 30 * 60_000).toISOString();
const NO_ASKS: NoAskLevel[] = [
  { priceCents: 41, qtyMilli: 300_000 },
  { priceCents: 42, qtyMilli: 400_000 },
];

// ---------------------------------------------------------------------------
// the fake venue
// ---------------------------------------------------------------------------

type FillMode = "full" | "partial" | "none";

interface FakeVenue {
  base: string;
  close(): void;
  fillMode: FillMode;
  /** the venue refuses every cancel and leaves the order open */
  cancelRefused: boolean;
  /** every order the venue received, as sent */
  orders: Array<Record<string, unknown>>;
  /** what the browser would get from the venue's authorize page: a code bound to the challenge */
  issueCode(authorizeUrlStr: string): { code: string; state: string };
  tokensIssued: number;
  refreshes: number;
  revoked: string[];
  positions: RawMemberPosition[];
  markets: Record<string, RawOutcomeMarket>;
  /** the account's balance in dollars, as the venue would say it */
  balance: string;
  balanceReads: number;
  catalogueReads: number;
  /** the venue's combo negotiation socket: the scripted firm, every command received (eventCollarComboStandIn.ts) */
  combo: ComboStandIn;
  /** how much of the order a combo bind places gets filled */
  comboFill: "full" | "none";
  /** combos the venue will not price right now (a leg it has closed): a cash out request on one is refused */
  comboShut: Set<string>;
  /** every order the venue has, by id: the ones the member's REST calls placed and the ones a combo bind placed for them */
  book: Map<string, RawMemberOrder & { fills: Array<{ price: string; filled: string }> }>;
}

function market(id: string, home: string, away: string, start: string, bids: Array<[string, string]>, offers: Array<[string, string]>, maxPrice = "1.00"): RawOutcomeMarket {
  return {
    market_id: id,
    event_id: `ev-${id}`,
    rules: "home_winner",
    status: "open",
    trading: true,
    event_start: start,
    event_title: `${away} at ${home}`,
    competition: "NBA",
    sport: "basketball",
    max_price: maxPrice,
    bids: bids.map(([price, quantity]) => ({ price, quantity })),
    offers: offers.map(([price, quantity]) => ({ price, quantity })),
    participants: [
      { name: home, role: "home" },
      { name: away, role: "away" },
    ],
  };
}

async function fakeVenue(): Promise<FakeVenue> {
  const codes = new Map<string, { challenge: string }>();
  const access = new Map<string, number>();
  const refresh = new Set<string>();
  const orders = new Map<string, RawMemberOrder & { fills: Array<{ price: string; filled: string }> }>();
  let seq = 0;
  const V: FakeVenue = {
    base: "",
    close: () => undefined,
    fillMode: "full",
    cancelRefused: false,
    orders: [],
    issueCode: (u) => {
      const url = new URL(u);
      const code = `code-${++seq}`;
      codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "" });
      return { code, state: url.searchParams.get("state") ?? "" };
    },
    tokensIssued: 0,
    refreshes: 0,
    revoked: [],
    positions: [],
    markets: {},
    balance: "250.00",
    balanceReads: 0,
    catalogueReads: 0,
    combo: null as unknown as ComboStandIn,
    comboFill: "full",
    comboShut: new Set(),
    book: orders,
  };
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
  const issue = (res: ServerResponse) => {
    V.tokensIssued += 1;
    const at = `stxapp_at_${V.tokensIssued}_${"x".repeat(20)}`;
    const rt = `stxapp_rt_${V.tokensIssued}_${"y".repeat(20)}`;
    access.set(at, Date.now());
    refresh.add(rt);
    json(res, 200, { access_token: at, refresh_token: rt, token_type: "Bearer", expires_in: 3600, scope: "profile.read balance.read portfolio.read orders.read orders.write" });
  };
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://fake");
      if (url.pathname === "/oauth/token" && req.method === "POST") {
        const basic = Buffer.from(`cid:sec`).toString("base64");
        if (req.headers.authorization !== `Basic ${basic}`) return json(res, 401, { error: "invalid_client" });
        const form = new URLSearchParams(await readBody(req));
        if (form.get("grant_type") === "authorization_code") {
          const c = codes.get(form.get("code") ?? "");
          if (!c) return json(res, 400, { error: "invalid_grant", error_description: "unknown code" });
          codes.delete(form.get("code") ?? "");
          const challenge = createHash("sha256").update(form.get("code_verifier") ?? "", "ascii").digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
          if (challenge !== c.challenge) return json(res, 400, { error: "invalid_grant", error_description: "verifier mismatch" });
          if (form.get("redirect_uri") !== "http://127.0.0.1/cb") return json(res, 400, { error: "invalid_grant", error_description: "redirect mismatch" });
          return issue(res);
        }
        if (form.get("grant_type") === "refresh_token") {
          const rt = form.get("refresh_token") ?? "";
          if (!refresh.has(rt)) return json(res, 400, { error: "invalid_grant", error_description: "refresh token reused or unknown" });
          refresh.delete(rt);
          V.refreshes += 1;
          return issue(res);
        }
        return json(res, 400, { error: "unsupported_grant_type" });
      }
      if (url.pathname === "/oauth/revoke" && req.method === "POST") {
        V.revoked.push(new URLSearchParams(await readBody(req)).get("token") ?? "");
        return json(res, 200, {});
      }
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (!access.has(bearer)) return json(res, 401, { error: "Missing or invalid OAuth access token" });
      if (url.pathname === "/api/v1/me") return json(res, 200, { me: { user_id: "u1", account_id: "a1", handle: "celtics_fan", avatar_url: "/avatars/u1.png" } });
      if (url.pathname === "/api/v1/account/balance") {
        V.balanceReads += 1;
        return json(res, 200, { balance: { account_balance: V.balance, available_balance: V.balance } });
      }
      if (url.pathname === "/api/v1/positions") return json(res, 200, { positions: V.positions });
      if (url.pathname === "/api/v1/markets") {
        const competitions = url.searchParams.get("competitions");
        if (competitions) {
          // the public catalogue, one page: every listed market of the competition
          V.catalogueReads += 1;
          const statuses = (url.searchParams.get("status") ?? "").split(",");
          return json(res, 200, { cursor: null, markets: Object.values(V.markets).filter((m) => m.competition === competitions && statuses.includes(m.status ?? "")) });
        }
        const ids = (url.searchParams.get("market_ids") ?? "").split(",");
        return json(res, 200, { markets: ids.map((id) => V.markets[id]).filter(Boolean) });
      }
      if (url.pathname === "/api/v1/orders" && req.method === "POST") {
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        V.orders.push(body);
        const id = `ord-${++seq}`;
        const want = Number(body.quantity);
        const m = V.markets[String(body.market_id)];
        const levels = (body.action === "sell" ? (m?.bids ?? []) : (m?.offers ?? [])) ?? [];
        const fills: Array<{ price: string; filled: string }> = [];
        let left = V.fillMode === "none" ? 0 : V.fillMode === "partial" ? Math.max(0, want - 2) : want;
        for (const l of levels) {
          if (left <= 0) break;
          const ok = body.action === "sell" ? Number(l.price) >= Number(body.price) : Number(l.price) <= Number(body.price);
          if (!ok) continue;
          const q = Math.min(left, Number(l.quantity));
          fills.push({ price: l.price, filled: String(q) });
          left -= q;
        }
        const filled = fills.reduce((s, f) => s + Number(f.filled), 0);
        const o = { id, status: filled >= want ? "filled" : "open", action: String(body.action), market_id: String(body.market_id), order_type: "limit", price: String(body.price), quantity: String(want), filled: String(filled), avg_price: filled > 0 ? (fills.reduce((s, f) => s + Number(f.filled) * Number(f.price), 0) / filled).toFixed(4) : null, client_order_id: String(body.client_order_id), fills };
        orders.set(id, o);
        // the position shrinks or grows at the venue as the fills land
        const pos = V.positions.find((p) => p.market_id === body.market_id);
        if (pos) pos.position = (Number(pos.position) + (body.action === "sell" ? -filled : filled)).toFixed(2);
        const moved = fills.reduce((s, f) => s + Number(f.filled) * Number(f.price), 0);
        V.balance = (Number(V.balance) + (body.action === "sell" ? moved : -moved)).toFixed(2);
        const { fills: _f, ...pub } = o;
        return json(res, 201, { order: pub });
      }
      const one = /^\/api\/v1\/orders\/([^/]+)$/.exec(url.pathname);
      if (one && req.method === "GET") {
        const o = orders.get(decodeURIComponent(one[1]));
        if (!o) return json(res, 404, { error: "not found" });
        const { fills: _f, ...pub } = o;
        return json(res, 200, { order: pub });
      }
      if (one && req.method === "DELETE") {
        const o = orders.get(decodeURIComponent(one[1]));
        if (!o) return json(res, 404, { error: "not found" });
        if (V.cancelRefused) return json(res, 409, { error: "order cannot be cancelled" });
        o.status = Number(o.filled) > 0 ? "partially_cancelled" : "cancelled";
        return json(res, 200, { order_id: o.id, status: o.status });
      }
      if (url.pathname === "/api/v1/fills") {
        const ids = (url.searchParams.get("order_ids") ?? "").split(",");
        const fills = ids.flatMap((id) => (orders.get(id)?.fills ?? []).map((f, i) => ({ trade_id: `${id}-t${i}`, order_id: id, action: orders.get(id)?.action, price: f.price, filled: f.filled, trade_fee: "0.00", time: new Date().toISOString() })));
        return json(res, 200, { fills });
      }
      if (url.pathname === "/api/v1/portfolio/settlements") return json(res, 200, { settlements: [] });
      return json(res, 404, { error: "not found" });
    })().catch((err: unknown) => json(res, 500, { error: String(err) }));
  });
  // THE COMBO NEGOTIATION, on the venue's socket (memberCombo.ts): a cash out is for everything the member holds of the
  // combo less what their own resting orders offer; a bind places the member's order, which posts like any order, so
  // the ticket shrinks in the positions read and the balance moves; a new combo is a new market the member then holds
  const isCombo = (m: RawOutcomeMarket | undefined) => Boolean(m && /combo/i.test(String(m.rules ?? "")));
  V.combo = attachComboStandIn(server, {
    userId: "u1",
    tokenOk: (t) => access.has(t),
    holding: (id) => {
      const pos = V.positions.find((p) => p.market_id === id);
      if (!isCombo(V.markets[id]) || !pos) return null;
      const resting = [...orders.values()].filter((o) => o.market_id === id && o.action === "sell" && o.status === "open").reduce((n, o) => n + Number(o.quantity) - Number(o.filled ?? 0), 0);
      return Number(pos.position) - resting;
    },
    legOpen: (id) => V.markets[id]?.status === "open" && V.markets[id]?.trading !== false,
    // a leg already decided does not stop a cash out request (the venue's answer of Nov 21 2026); a leg it has paused does
    legShut: (id) => V.comboShut.has(id),
    balanceCents: () => Math.round(Number(V.balance) * 100),
    bind: (o) => {
      const id = `ord-${++seq}`;
      let marketId = o.marketId;
      if (!marketId) {
        // a new combo: the venue makes its market from the legs, as it describes one on the wire
        marketId = `m-built-${seq}`;
        const names = o.legs.map((l) => (V.markets[l.market_id]?.participants ?? []).find((x) => x.role === "home")?.name ?? l.market_id);
        const last = o.legs.map((l) => String(V.markets[l.market_id]?.event_start ?? "")).sort().at(-1) ?? START;
        V.markets[marketId] = { ...market(marketId, "", "", last, [], []), rules: "combo_rule", event_type: "combo", competition: "Combo", sport: "Combo", event_title: `${o.legs.length}-Leg Combo`, symbol: `STXCOMBO-${seq}`, participants: [], legs: o.legs.map((l) => ({ market_id: l.market_id })), description: `A combination settling into its ceiling only if every leg lands: ${names.map((n) => `${n} Won`).join(", ")}.` } as RawOutcomeMarket;
      }
      const filled = V.comboFill === "none" ? 0 : o.quantity;
      const fills = filled > 0 ? [{ price: o.price, filled: String(filled) }] : [];
      orders.set(id, { id, status: filled >= o.quantity ? "filled" : "open", action: o.side, market_id: marketId, order_type: "limit", price: o.price, quantity: String(o.quantity), filled: String(filled), avg_price: filled > 0 ? o.price : null, client_order_id: null, fills });
      const moved = filled * Number(o.price);
      const pos = V.positions.find((x) => x.market_id === marketId);
      if (pos) pos.position = (Number(pos.position) + (o.side === "sell" ? -filled : filled)).toFixed(2);
      else if (o.side === "buy" && filled > 0) V.positions.push({ market_id: marketId, position: filled.toFixed(2), average_open_premium: `-${o.price}` });
      V.balance = (Number(V.balance) + (o.side === "sell" ? moved : -moved)).toFixed(2);
      return { orderId: id, marketId };
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  V.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  V.close = () => {
    V.combo.close();
    server.close();
  };
  return V;
}

// ---------------------------------------------------------------------------
// units
// ---------------------------------------------------------------------------

test("member app: the token key reads hex or base64 and refuses the rest; the config needs host, id, secret and key and never notes a value; the authorize URL carries PKCE S256 and the exact redirect", () => {
  assert.equal(tokenKeyFrom(KEY_HEX)?.length, 32);
  assert.equal(tokenKeyFrom(Buffer.from(KEY_HEX, "hex").toString("base64"))?.length, 32);
  assert.equal(tokenKeyFrom("short"), null);
  assert.equal(tokenKeyFrom(undefined), null);
  const dflt = { redirectUri: "https://svc/api/shadow/member/callback", storePath: "/tmp/x.json" };
  assert.deepEqual(memberAppConfigFromEnv({}, dflt), { config: null, notes: [] }, "nothing set: off, silently");
  const partial = memberAppConfigFromEnv({ MEMBER_APP_HOST: "https://demo.stxapp.io", MEMBER_APP_CLIENT_ID: "cid" }, dflt);
  assert.equal(partial.config, null);
  assert.match(partial.notes[0], /MEMBER_APP_CLIENT_SECRET unset; off/);
  const noKey = memberAppConfigFromEnv({ MEMBER_APP_HOST: "https://demo.stxapp.io", MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec" }, dflt);
  assert.equal(noKey.config, null);
  assert.match(noKey.notes[0], /MEMBER_APP_TOKEN_KEY must be 32 bytes/);
  assert.ok(!noKey.notes.join(" ").includes("sec"), "notes never carry a value");
  const full = memberAppConfigFromEnv({ MEMBER_APP_HOST: "https://demo.stxapp.io/", MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: KEY_HEX, REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" }, dflt);
  assert.ok(full.config);
  assert.deepEqual([full.config.host, full.config.redirectUri, full.config.storePath, full.config.scopes], ["https://demo.stxapp.io", dflt.redirectUri, dflt.storePath, "profile.read balance.read portfolio.read orders.read orders.write"]);
  assert.deepEqual(full.config.competitionCodes, { nba: "NBA" });
  const { verifier, challenge } = pkcePair();
  assert.ok(verifier.length >= 43 && verifier.length <= 128);
  assert.equal(challenge, createHash("sha256").update(verifier, "ascii").digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  const u = new URL(authorizeUrl(full.config, { state: "st-1", challenge }));
  assert.equal(`${u.origin}${u.pathname}`, "https://demo.stxapp.io/oauth/authorize");
  assert.deepEqual(
    ["response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method"].map((k) => u.searchParams.get(k)),
    ["code", "cid", dflt.redirectUri, "profile.read balance.read portfolio.read orders.read orders.write", "st-1", challenge, "S256"],
  );
});

test("member token store: sealed per member under the key, bound to the member, a tampered entry reads as absent, a wrong key reads as absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "member-store-"));
  const path = join(dir, "tokens.json");
  const key = tokenKeyFrom(KEY_HEX) as Buffer;
  const store = new MemberTokenStore(path, key);
  const grant = { accessToken: "stxapp_at_abc", refreshToken: "stxapp_rt_def", expiresAtMs: 1_800_000_000_000, scope: "orders.read", connectedAtIso: "2026-11-03T12:00:00.000Z", userId: "u1", accountId: "a1" };
  store.set("ann", grant);
  assert.deepEqual(new MemberTokenStore(path, key).get("ann"), grant, "a second store on the same file reads the grant back");
  const raw = readFileSync(path, "utf8");
  assert.ok(!raw.includes("stxapp_at_abc") && !raw.includes("stxapp_rt_def"), "the file never carries a token in the clear");
  assert.equal(new MemberTokenStore(path, Buffer.alloc(32, 7)).get("ann"), null, "another key opens nothing");
  // an entry moved under another member does not open: the member is the additional data
  const file = JSON.parse(raw) as { members: Record<string, unknown> };
  file.members.bob = file.members.ann;
  writeFileSync(path, JSON.stringify(file));
  const moved = new MemberTokenStore(path, key);
  assert.equal(moved.get("bob"), null);
  assert.deepEqual(moved.get("ann"), grant);
  assert.deepEqual(moved.members(), ["ann"]);
  assert.equal(moved.delete("ann"), true);
  assert.equal(moved.get("ann"), null);
});

test("member sale arithmetic: the tiers sell 40/60/80% of the position into the bids, cash floored, the cap adds $1 on every riding contract; a thin book is depth-limited; the buy-back rounds up and stays under max_price; the tails say the sold contracts stay sold", () => {
  // levels as the venue writes them (dollar strings), read into micro-dollars and milli-contracts; max_price in micro-dollars
  const ONE = 1_000_000;
  const level = (price: string, quantity: string, side: "bid" | "offer" = "bid", maxPriceMicro = ONE): VenueLevel => {
    const l = venueLevelOf(price, quantity, maxPriceMicro, side);
    assert.ok(l, `${price} x ${quantity}`);
    return l;
  };
  const bids = [level("0.54", "25"), level("0.53", "40")];
  const t = quoteSaleTiers({ positionContracts: 50, maxPriceMicro: ONE, bids });
  assert.deepEqual(
    [t.wide, t.balanced, t.tight].map((q) => q && [q.soldContracts, q.keptContracts, q.limitPriceCents, q.avgPriceCents, q.cashNowCents, q.floorTotalCents, q.capTotalCents, q.depthLimited]),
    [
      [20, 30, 54, 54, 1080, 1080, 4080, false],
      [30, 20, 53, 53, 1615, 1615, 3615, false],
      [40, 10, 53, 53, 2145, 2145, 3145, false],
    ],
  );
  // a book of 25 funds the wide tier whole and the others as far as it goes
  const thin = quoteSaleTiers({ positionContracts: 50, maxPriceMicro: ONE, bids: bids.slice(0, 1) });
  assert.deepEqual([thin.balanced?.soldContracts, thin.balanced?.depthLimited, thin.tight?.soldContracts], [25, true, 25]);
  assert.deepEqual(quoteSaleTiers({ positionContracts: 50, maxPriceMicro: ONE, bids: [] }), { wide: null, balanced: null, tight: null });
  // a $2 contract: the venue's own units in, so 10 venue contracts at $1.08 are $10.80 of cash
  const two = quoteSaleTiers({ positionContracts: 25, maxPriceMicro: 2 * ONE, bids: [level("1.08", "100", "bid", 2 * ONE)] });
  assert.deepEqual([two.wide?.soldContracts, two.wide?.cashNowCents, two.wide?.capTotalCents], [10, 1080, 1080 + 15 * 200]);
  assert.equal(walkLevels([], 5), null);
  const bb = quoteBuyBack([level("0.56", "10", "offer"), level("0.571", "100", "offer")], 30, ONE);
  assert.deepEqual(bb && [bb.wantContracts, bb.contracts, bb.limitPriceCents, bb.avgPriceCents, bb.costCents, bb.depthLimited], [30, 30, 58, 57, 1702, false]);
  assert.equal(quoteBuyBack([level("0.995", "100", "offer")], 5, ONE)?.limitPriceCents, 99, "the limit never reaches max_price");
  // the position is given as what it pays on a win: 50 contracts at $1 are 5000 cents
  assert.equal(saleEvCostBps({ soldContracts: 30, cashNowCents: 1615 }, 50 * 100, ONE, 55), Math.round(((30 * 55 - 1615) * 10_000) / (50 * 55)));
  const tails = memberTailTerms("STX", rulesFor("stx", "nba"), 20);
  assert.deepEqual(
    tails.map((x) => x.branch),
    ["tie", "postponed", "abandoned", "corrected"],
  );
  for (const x of tails) assert.ok(x.text.includes("your 20 riding contracts") && x.text.endsWith("The contracts you locked stay locked."), x.text);
});

test("member positions: longs on full-game winner markets map to our market by league, club and date; shorts and other markets are left out; a $2 contract is two of ours; the entry is the average open premium", async () => {
  const codes = { nba: "NBA" };
  assert.equal(leagueOfCompetition("NBA", codes), "nba");
  assert.equal(leagueOfCompetition("nfl", {}), "nfl", "a code that is a league we know stands on its own");
  assert.equal(leagueOfCompetition("EPL", {}), null);
  const protectable = [
    { ticker: TICKER, league: "nba", sideName: "Boston Celtics", title: "Winner?", dateIso: "2026-10-14" },
    { ticker: "KXNBAGAME-26OCT14LALBOS-LAL", league: "nba", sideName: "Los Angeles Lakers", title: "Winner?", dateIso: "2026-10-14" },
  ];
  const m = market("m-bos", "Boston Celtics", "Los Angeles Lakers", "2026-10-14T23:30:00Z", [["0.54", "25"]], [["0.56", "100"]]);
  assert.deepEqual(matchMemberMarket(m, "nba", protectable), { ticker: TICKER });
  assert.deepEqual(matchMemberMarket({ ...m, rules: "total_over" }, "nba", protectable), { ticker: null, reason: "market_not_covered" });
  assert.deepEqual(matchMemberMarket(m, null, protectable), { ticker: null, reason: "league_not_covered" });
  const away = { ...m, market_id: "m-lal", rules: "away_winner" };
  assert.deepEqual(matchMemberMarket(away, "nba", protectable), { ticker: "KXNBAGAME-26OCT14LALBOS-LAL" });
  const two = market("m-two", "Boston Celtics", "Los Angeles Lakers", "2026-10-14T23:30:00Z", [["1.08", "100"]], [["1.12", "100"]], "2.00");
  const client = new MemberClient({
    host: "http://fake",
    token: async () => "t",
    fetchImpl: (async (input: string | URL | Request) => {
      const u = String(input);
      if (u.endsWith("/api/v1/positions")) return new Response(JSON.stringify({ positions: [{ market_id: "m-bos", position: "50.00", average_open_premium: "0.42" }, { market_id: "m-lal", position: "-5.00", average_open_premium: "0.60" }, { market_id: "m-two", position: "10.00", average_open_premium: "0.90" }] }));
      if (u.includes("/api/v1/markets")) return new Response(JSON.stringify({ markets: [m, away, two] }));
      return new Response("{}", { status: 404 });
    }) as typeof fetch,
  });
  const rows = await memberHolderPositions(client, protectable, codes);
  assert.deepEqual(
    rows.map((r) => [r.marketId, r.ticker, r.contracts, r.entryCents, r.payoutCents, r.costCents, r.league, r.side, r.event, r.maxPrice]),
    [
      ["m-bos", TICKER, 50, 42, 5000, 2100, "nba", "Boston Celtics", "Los Angeles Lakers at Boston Celtics", 1],
      // ten $2 contracts are twenty of ours; 90c of $2 is 45c of $1
      ["m-two", TICKER, 20, 45, 2000, 900, "nba", "Boston Celtics", "Los Angeles Lakers at Boston Celtics", 2],
    ],
  );
  assert.ok(rows[0].market, "the market read with the positions rides along for the sale's book");

  // a combination as the venue sends it (the demo account's 4-leg, trimmed): no legs, the picks in words
  const combo: RawOutcomeMarket = {
    market_id: "f12ab7b4", position: "Won / Won / Won / Won", grouping_name: "Combo", symbol: "STXCOMBO-E09F1490A68-FFBD3361B3B", price: "0.1055", result: "pending", max_price: "1.0000", group_title: "Combo", rules: "combo_rule",
    event_title: "4-Leg Combo", event_start: "2026-11-08T21:05:00.000000Z", question: "Broncos, Hawks, Texans, Falcons", description: "A combination settling into its ceiling only if every leg lands: Broncos Won, Hawks Won, Texans Won, Falcons Won.",
    event_type: "combo", competition: "Combo", event_status: "in_progress", specifier: "WON|WON|WON|WON", status: "open", sport: "Combo", offers: [], bids: [], participants: [],
    recent_trades: [{ timestamp: "2026-11-04T04:19:17.999535Z", quantity: "9.00", price: "0.1055" }],
  };
  assert.equal(isComboMarket(combo), true);
  assert.deepEqual(comboPickWords(combo), ["Broncos", "Hawks", "Texans", "Falcons"]);
  assert.deepEqual(comboPickWords({ ...combo, question: "Will the Broncos win?" }), ["Broncos", "Hawks", "Texans", "Falcons"], "a question that is a question: the description names the legs");
  assert.deepEqual(comboPickWords({ ...combo, question: null, description: null }), ["Leg 1", "Leg 2", "Leg 3", "Leg 4"], "the specifier still counts them");
  const nfl = (id: string, home: string, away: string, start: string, rules: "home_winner" | "away_winner", status = "scheduled"): RawOutcomeMarket => ({
    ...market(id, home, away, start, [], []), rules, competition: "NFL", event_status: status,
    participants: [{ name: home, role: "home", short_name: home.split(" ").pop() }, { name: away, role: "away", short_name: away.split(" ").pop() }],
  });
  const listings = [
    nfl("den-1", "Carolina Panthers", "Denver Broncos", "2026-11-08T18:00:00Z", "away_winner"),
    nfl("den-2", "Denver Broncos", "Las Vegas Raiders", "2026-11-15T21:25:00Z", "home_winner"), // the week after: not the ticket's game
    nfl("den-0", "Denver Broncos", "Houston Texans", "2026-11-01T21:25:00Z", "home_winner"), // before the buy: not the ticket's game
    { ...nfl("atl-1", "Washington Wizards", "Atlanta Hawks", "2026-11-05T00:00:00Z", "away_winner", "in_progress"), competition: "NBA" },
    nfl("hou-1", "Jacksonville Jaguars", "Houston Texans", "2026-11-08T18:00:00Z", "home_winner"), // the Texans are the away side; the home winner is the Jaguars' market
    nfl("hou-2", "Jacksonville Jaguars", "Houston Texans", "2026-11-08T18:00:00Z", "away_winner"),
  ];
  const at = Date.parse("2026-11-05T01:00:00Z");
  assert.equal(legMarketFor("Broncos", combo, listings, at)?.market_id, "den-1", "the club's first game after the buy and before the ticket's last leg");
  assert.equal(legMarketFor("Hawks", combo, listings, at)?.market_id, "atl-1");
  assert.equal(legMarketFor("Texans", combo, listings, at)?.market_id, "hou-2", "the market on the pick's own side");
  assert.equal(legMarketFor("Falcons", combo, listings, at), null, "no game listed: the pick stays a word");
  const legs = await comboLegs(client, combo, new Map(), async () => listings);
  assert.deepEqual(
    legs.map((l) => [l.marketId, l.side, l.event, l.state]),
    [["den-1", "Denver Broncos", "Denver Broncos at Carolina Panthers", "pending"], ["atl-1", "Atlanta Hawks", "Atlanta Hawks at Washington Wizards", "live"], ["hou-2", "Houston Texans", "Houston Texans at Jacksonville Jaguars", "pending"], [null, "Falcons", "", "pending"]],
  );
  assert.deepEqual((await comboLegs(client, combo, new Map())).map((l) => [l.marketId, l.side, l.state]), [[null, "Broncos", "pending"], [null, "Hawks", "pending"], [null, "Texans", "pending"], [null, "Falcons", "pending"]], "no listings: the words alone");
  assert.deepEqual(legs.map((l) => l.priceCents), [null, null, null, null], "the fixture's markets carry no price");

  // the placements are remembered: once a leg's game has been played it leaves the open listing, and the leg is
  // read again by id for its result (the settlement price when the result word is not one we know)
  const memDir = mkdtempSync(join(tmpdir(), "combo-legs-"));
  const memPath = join(memDir, "member-combo-legs.json");
  const priced = listings.map((l) => (l.market_id === "den-1" ? { ...l, last_traded_price: "0.6100" } : l));
  const byId = new Map(priced.map((l) => [l.market_id, l]));
  const idReads: string[][] = [];
  const idClient = { markets: async (ids: string[]) => { idReads.push(ids); return ids.map((id) => byId.get(id)).filter((x): x is RawOutcomeMarket => Boolean(x)); } } as unknown as MemberClient;
  const first = await comboLegs(idClient, combo, new Map(), async () => priced, new ComboLegMemory(memPath));
  assert.deepEqual(first.map((l) => [l.marketId, l.priceCents]), [["den-1", 61], ["atl-1", null], ["hou-2", null], [null, null]], "the leg's price rides along");
  assert.deepEqual(JSON.parse(readFileSync(memPath, "utf8")).combos[combo.market_id], { Broncos: "den-1", Hawks: "atl-1", Texans: "hou-2" }, "placements on disk, by combination then pick");
  // the games are played: the Broncos won (the venue's word), the Hawks lost (settled at zero, no word we know), the Texans are still open
  byId.set("den-1", { ...byId.get("den-1")!, status: "settled", event_status: "completed", result: "won", last_traded_price: "1.0000" });
  byId.set("atl-1", { ...byId.get("atl-1")!, status: "settled", event_status: "completed", result: "resolved", settled_at: "2026-11-05T03:00:00Z", price: "0.0000", last_traded_price: "0.0000" });
  idReads.length = 0;
  const second = await comboLegs(idClient, combo, new Map(), async () => [byId.get("hou-2")!], new ComboLegMemory(memPath));
  assert.deepEqual(idReads, [["den-1", "atl-1", "hou-2"]], "a fresh memory re-reads every placed leg by id");
  assert.deepEqual(second.map((l) => [l.marketId, l.state, l.priceCents]), [["den-1", "won", null], ["atl-1", "lost", null], ["hou-2", "pending", null], [null, "pending", null]]);

  // A NICKNAME OF TWO WORDS, and a listing with no short name on it: the pick is the end of the club's name, whole words
  const nhl = (id: string, home: string, away: string, start: string, more: { short_name?: string; abbreviation?: string } = {}): RawOutcomeMarket => ({
    ...market(id, home, away, start, [], []), rules: "home_winner", competition: "NHL", event_status: "scheduled", participants: [{ name: home, role: "home", ...more }, { name: away, role: "away" }],
  });
  const det = nhl("det-1", "Detroit Red Wings", "Ottawa Senators", "2026-11-06T00:00:00Z");
  const tor = nhl("tor-1", "Toronto Maple Leafs", "Boston Bruins", "2026-11-06T00:00:00Z");
  assert.deepEqual(
    [pickClubRank("Red Wings", det), pickClubRank("Wings", det), pickClubRank("red  wings", det), pickClubRank("Maple Leafs", tor), pickClubRank("Leafs", tor), pickClubRank("Detroit Red Wings", det)],
    [1, 1, 1, 1, 1, 2],
  );
  // never part of a word, never the city, never the other club in the game
  assert.deepEqual([pickClubRank("ings", det), pickClubRank("Red", det), pickClubRank("Detroit", det), pickClubRank("Senators", det), pickClubRank("", det), pickClubRank("Red Wings", tor)], [0, 0, 0, 0, 0, 0]);
  // the venue's own short name or abbreviation is the club outright; accents and full stops do not matter
  assert.deepEqual([pickClubRank("Red Wings", nhl("d", "Detroit Red Wings", "Ottawa Senators", "2026-11-06T00:00:00Z", { short_name: "Red Wings" })), pickClubRank("DET", nhl("d", "Detroit Red Wings", "Ottawa Senators", "2026-11-06T00:00:00Z", { abbreviation: "DET" }))], [2, 2]);
  assert.deepEqual([pickClubRank("Canadiens", nhl("m", "Montréal Canadiens", "Boston Bruins", "2026-11-06T00:00:00Z")), pickClubRank("St Louis Blues", nhl("s", "St. Louis Blues", "Boston Bruins", "2026-11-06T00:00:00Z"))], [1, 2]);
  assert.deepEqual([pickNamesClub("Red Wings", det), pickNamesClub("Bruins", tor)], [true, false]);
  const ice: RawOutcomeMarket = { ...combo, market_id: "ice-1", question: "Red Wings, Maple Leafs", description: "A combination settling into its ceiling only if every leg lands: Red Wings Won, Maple Leafs Won.", specifier: "WON|WON", event_title: "2-Leg Combo", event_start: "2026-11-06T00:00:00.000000Z" };
  assert.deepEqual((await comboLegs(client, ice, new Map(), async () => [det, tor])).map((l) => [l.marketId, l.side, l.opponent]), [["det-1", "Detroit Red Wings", "Ottawa Senators"], ["tor-1", "Toronto Maple Leafs", "Boston Bruins"]]);
  // a club the venue names outright is taken before one whose name only ends in the word, even when that one plays sooner
  const wild = { ...ice, question: "Wild, Maple Leafs" };
  const iowa = nhl("iowa-1", "Iowa Wild", "Texas Stars", "2026-11-05T02:00:00Z");
  const minn = nhl("min-1", "Minnesota Wild", "Dallas Stars", "2026-11-06T00:00:00Z", { short_name: "Wild" });
  assert.equal(legMarketFor("Wild", wild, [iowa, minn], at)?.market_id, "min-1");
  assert.equal(legMarketFor("Wild", wild, [iowa], at)?.market_id, "iowa-1", "the only club of that name");

  // A COMBINATION BOUGHT HERE is not matched at all: the markets under its picks were written down at the buy
  const builtPath = join(memDir, "member-combo-built.json");
  const builtMem = new ComboLegMemory(builtPath);
  assert.deepEqual(builtMem.builtOn("ice-1"), []);
  builtMem.setBuilt("ice-1", ["tor-1"]);
  builtMem.setBuilt("ice-1", ["det-1", ""]);
  assert.deepEqual(builtMem.builtOn("ice-1"), [], "fewer than two markets, or an empty id, is not a ticket");
  // the same words, another game of each club listed sooner: by name the legs would stand on the wrong games
  const detSoon = nhl("det-0", "Detroit Red Wings", "Chicago Blackhawks", "2026-11-05T02:00:00Z");
  builtMem.setBuilt("ice-1", ["det-1", "tor-1"]);
  const iceById = new Map([det, tor, detSoon].map((l) => [l.market_id, l]));
  const iceReads: string[][] = [];
  const iceClient = { markets: async (ids: string[]) => { iceReads.push(ids); return ids.map((id) => iceById.get(id)).filter((x): x is RawOutcomeMarket => Boolean(x)); } } as unknown as MemberClient;
  let listed = 0;
  const builtLegs = await comboLegs(iceClient, ice, new Map(), async () => { listed += 1; return [detSoon, det, tor]; }, builtMem);
  assert.deepEqual(builtLegs.map((l) => [l.marketId, l.side, l.opponent, l.state]), [["det-1", "Detroit Red Wings", "Ottawa Senators", "pending"], ["tor-1", "Toronto Maple Leafs", "Boston Bruins", "pending"]]);
  assert.deepEqual([iceReads, listed], [[["det-1", "tor-1"]], 0], "read by id; the listings are not asked");
  assert.deepEqual((await comboLegs(client, ice, new Map(), async () => [detSoon, det, tor])).map((l) => l.marketId), ["det-0", "tor-1"], "by name alone, the sooner game");
  // a ticket whose words cannot be read at all still lists its games
  assert.deepEqual((await comboLegs(iceClient, { ...ice, question: null, description: null, specifier: null }, new Map(), undefined, builtMem)).map((l) => l.marketId), ["det-1", "tor-1"]);
  // on file beside the placements, and read back by a new process; the placements file of before reads as it did
  assert.deepEqual(JSON.parse(readFileSync(builtPath, "utf8")), { v: 1, combos: {}, built: { "ice-1": ["det-1", "tor-1"] } });
  assert.deepEqual(new ComboLegMemory(builtPath).builtOn("ice-1"), ["det-1", "tor-1"]);
  assert.deepEqual([new ComboLegMemory(memPath).builtOn(combo.market_id), new ComboLegMemory(memPath).get(combo.market_id).Broncos], [[], "den-1"]);
  // a game is played: the leg reads its result by id, as a placed one does
  iceById.set("det-1", { ...det, status: "settled", event_status: "completed", result: "won" });
  assert.deepEqual((await comboLegs(iceClient, ice, new Map(), undefined, new ComboLegMemory(builtPath))).map((l) => [l.marketId, l.state]), [["det-1", "won"], ["tor-1", "pending"]]);
  // the venue cannot be read for them this once: the picks list by their words, and the next read has the games again
  const down = { markets: async () => { throw new Error("venue down"); } } as unknown as MemberClient;
  assert.deepEqual((await comboLegs(down, ice, new Map(), undefined, new ComboLegMemory(builtPath))).map((l) => [l.marketId, l.side]), [[null, "Red Wings"], [null, "Maple Leafs"]]);
});

test("member sale on the ledger: settlement pays the sale's own totals, the writer owes and takes nothing, cashDue is empty, a buy-back close carries its facts", () => {
  const dir = mkdtempSync(join(tmpdir(), "member-ledger-"));
  const path = join(dir, "ledger.jsonl");
  const sale = { marketId: "m-bos", maxPriceCents: 100, soldContracts: 30, keptContracts: 20, limitPriceCents: 53, avgPriceCents: 53, cashNowCents: 1615, floorTotalCents: 1615, capTotalCents: 3615, orderId: "ord-1", clientOrderId: "atticus-lock-x", status: "filled", requestedContracts: 30 };
  const open = { type: "open" as const, at: "2026-11-03T12:00:00.000Z", ticker: TICKER, kind: "sports" as const, league: "nba", sideName: "Boston Celtics", eventTitle: "Lakers at Celtics", eventTimeIso: START, contracts: 50, markCents: 55, floorCents: 32, capCents: 72, creditCents: 0, evCostBps: 0, route: "member_sale" as const, feesCents: 0, takeCents: 0, hedgeCostCents: 0, hedgeUnitsMilli: 0, tier: "balanced" as const, holderVenue: "stx" as const, source: "lock" as const, entryCents: 42, memberSale: sale };
  assert.deepEqual(settlePayouts(open, "yes"), { protectedCents: 3615, nakedCents: 5000, deltaCents: -1385 });
  assert.deepEqual(settlePayouts(open, "no"), { protectedCents: 1615, nakedCents: 0, deltaCents: 1615 });
  assert.deepEqual(writerPayouts(open, "yes"), writerPayouts(open, "no"));
  assert.equal(Object.values(writerPayouts(open, "yes")).every((v) => v === 0), true, "nothing moves on the writer's book");
  appendShadowRecord(path, open);
  appendShadowRecord(path, { type: "settle", at: "2026-11-04T04:00:00.000Z", ticker: TICKER, result: "yes" });
  const [p] = loadShadowPositions(path);
  assert.deepEqual([p.status, p.protectedCents, p.nakedCents, p.route], ["settled", 3615, 5000, "member_sale"]);
  assert.deepEqual(cashDue(p), [], "no leg is owed between the parties: the venue paid the member");
  const path2 = join(dir, "ledger2.jsonl");
  appendShadowRecord(path2, open);
  appendShadowRecord(path2, { type: "close", at: "2026-11-03T13:00:00.000Z", ticker: TICKER, priced: true, source: "unwind", hedgeSent: false, yesMidCents: 55, yesFillCents: 56, positionProceedsCents: 0, hedgeProceedsCents: 0, feesCents: 0, protectedAtCloseCents: -65, protectedAtMidCents: -35, unwindFrictionCents: 30, memberBuyBack: { requestedContracts: 30, boughtContracts: 30, limitPriceCents: 56, avgPriceCents: 56, costCents: 1680, orderId: "ord-2", clientOrderId: "atticus-leave-x", status: "filled" } });
  const [c] = loadShadowPositions(path2);
  assert.deepEqual([c.status, c.protectedCents, c.nakedCents, c.closeMemberBuyBack?.boughtContracts, c.closeMemberBuyBack?.costCents], ["closed", -65, 0, 30, 1680]);
  assert.deepEqual(cashDue(c), []);
});

// ---------------------------------------------------------------------------
// the worker's routes against the fake venue
// ---------------------------------------------------------------------------

function routingFor(quote: Extract<CrossQuoteResult, { ok: true }>): HedgeRouting {
  return chooseRoute({
    holderVenue: "stx",
    league: "nba",
    holderRules: tableRules("stx", "nba"),
    markCents: 60,
    contracts: quote.contracts,
    probabilities: DEFAULT_TAIL_PROBABILITIES.nba,
    routes: [
      {
        route: "kalshi_self",
        ok: true,
        evCostBps: quote.evCostBps,
        hedge: { unitsMilli: quote.hedge.contractsMilli, avgPriceCents: quote.hedge.avgPriceCents, floorCents: quote.floorCents, capCents: quote.capCents },
        gates: { gameMatch: true, venueOpen: true, executable: true },
        rules: tableRules("kalshi", "nba"),
      },
      { route: "polymarket", ok: false, refusalCode: "no_matched_market", refusalDetail: "no Polymarket market for this game", evCostBps: null, gates: { gameMatch: false, venueOpen: false, executable: false }, rules: tableRules("polymarket", "nba") },
    ],
  });
}

function candidate(ticker: string, contracts: number, entryCents: number): CandidateResult {
  const quote: CrossQuoteResult = quoteLadderWrap({ pair: { kalshi: { ticker }, gameStartTime: START }, markCents: 60, entryCents, contracts, now: new Date(), noAsks: NO_ASKS, config: DEFAULT_CROSS_CONFIG });
  assert.ok(quote.ok, JSON.stringify(quote));
  return {
    kind: "sports",
    league: "nba",
    market: { ticker, eventTicker: ticker.slice(0, ticker.lastIndexOf("-")), title: "Winner?", subtitle: "", strike: 0, strikeType: "", status: "active", openTime: "", closeTime: START, yesBidCents: 59, yesAskCents: 61, lastPriceCents: 60, volume: 1000, openInterest: 1000, rulesPrimary: "The market resolves Yes if the home club wins." },
    pair: null,
    sideName: "Boston Celtics",
    eventTitle: "Lakers at Celtics",
    eventTimeIso: START,
    parityNote: "",
    fingerprint: `test:${ticker}`,
    markCents: 60,
    position: { contracts, entryCents, entrySource: "entered_now", entryTime: null },
    quote,
    route: "kalshi_self",
    evBps: quote.evCostBps,
    routesChecked: [],
    books: { noAsks: NO_ASKS },
    routing: routingFor(quote),
  };
}

test("shadow worker member routes: connect through the venue's OAuth, read the member's positions, quote the sale tiers with the comparison beside them, lock as the member's own sell (full, partial, none), receipt and public record, leave early as a buy-back, disconnect", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-member-"));
  const ledger = join(dir, "lock-ledger.jsonl");
  process.env.NODE_ENV = "test";
  process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = ledger;
  process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
  process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
  process.env.EVENT_X_ADMIN_TOKEN = "op-secret";
  process.env.EVENT_SHADOW_LOCK_KEY = "lock-key-0123456789";
  // a combo record settles as soon as its last leg has started, so the combo block below can read the venue's word; every other record here is hours out
  process.env.EVENT_SHADOW_SETTLE_GRACE_MS = "0";
  delete process.env.MEMBER_APP_HOST;
  process.env.MEMBER_APP_VENUE_URL = "https://demo.venue.test/";
  process.env.MEMBER_APP_HOSTNAME = "https://stx.lockin.test/";
  const worker = await import("../scripts/eventShadowWorker");
  const venue = await fakeVenue();
  venue.markets["m-bos"] = market("m-bos", "Boston Celtics", "Los Angeles Lakers", START, [["0.54", "25"], ["0.53", "40"]], [["0.56", "100"]]);
  venue.markets["m-mia"] = market("m-mia", "Miami Heat", "New York Knicks", START, [["0.61", "100"]], [["0.63", "100"]]);
  venue.markets["m-det"] = market("m-det", "Detroit Pistons", "Chicago Bulls", START, [["0.48", "100"]], [["0.50", "100"]]);
  venue.markets["m-den"] = market("m-den", "Denver Nuggets", "Phoenix Suns", START_SOON, [["0.70", "100"]], [["0.72", "100"]]);
  // listed on the venue, protectable here, not held by the member: the Games tab's "Buy on STX" row
  venue.markets["m-sac"] = market("m-sac", "Sacramento Kings", "Golden State Warriors", START, [["0.45", "60"]], [["0.47", "60"]]);
  // the other side of that game, the same event at the venue; not one of ours until the combo block at the end lists it
  venue.markets["m-gsw"] = { ...market("m-gsw", "Sacramento Kings", "Golden State Warriors", START, [["0.51", "60"]], [["0.53", "60"]]), rules: "away_winner", event_id: "ev-m-sac" };
  // a combo (parlay): a multi-leg market the member holds; shown, never protected
  venue.markets["m-combo"] = { ...market("m-combo", "", "", START, [], []), rules: "combo", event_title: "", symbol: "BOS / MIA / DET combo", participants: [], legs: [{ market_id: "m-bos" }, { market_id: "m-mia" }, { market_id: "m-det" }] } as RawOutcomeMarket;
  // a combo as the venue really sends it (read off the demo account): no leg list, the picks as words in the
  // question and description, the specifier counting them, its own start set to the last leg's; one pick
  // (the Suns) is a club the venue does not list a game for in the window, so it stays a word
  venue.markets["m-combo-wire"] = {
    ...market("m-combo-wire", "", "", START_SOON, [], []), rules: "combo_rule", event_type: "combo", competition: "Combo", sport: "Combo", event_title: "3-Leg Combo", group_title: "Combo", symbol: "STXCOMBO-AAA-BBB",
    question: "Celtics, Kings, Suns", description: "A combination settling into its ceiling only if every leg lands: Celtics Won, Kings Won, Suns Won.", specifier: "WON|WON|WON", result: "pending", event_status: "in_progress", participants: [],
    recent_trades: [{ timestamp: new Date(Date.now() - 3_600_000).toISOString(), price: "0.1055", quantity: "9.00" }],
  } as RawOutcomeMarket;
  // the venue writes a long's premium negative (cash out); the size is the entry
  venue.positions = [
    { market_id: "m-bos", position: "50.00", average_open_premium: "-0.42" },
    { market_id: "m-mia", position: "40.00", average_open_premium: "0.55" },
    { market_id: "m-det", position: "10.00", average_open_premium: "-0.45" },
    { market_id: "m-den", position: "10.00", average_open_premium: "0.65" },
    { market_id: "m-combo", position: "5.00", average_open_premium: "0.20" },
    { market_id: "m-combo-wire", position: "9.00", average_open_premium: "-0.1100", premium: "-0.9495", multiplier: 9.47 },
  ];
  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: venue.base, MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: KEY_HEX, MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json"), REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" },
    { redirectUri: "http://127.0.0.1/cb", storePath: join(dir, "unused.json") },
  );
  assert.ok(config);
  const sessions = new MemberSessions(config);
  const row = (ticker: string, sideName: string, startIso: string): GameMarketRow => ({ ticker, league: "nba", sideName, title: "Winner?", dateIso: startIso.slice(0, 10), closeTimeIso: startIso, markCents: 60, startIso, protectable: true, protectableUntilIso: startIso });
  const markets: GameMarketRow[] = [row(TICKER, "Boston Celtics", START), row(TICKER2, "Miami Heat", START), row(TICKER3, "Detroit Pistons", START), row(SOON, "Denver Nuggets", START_SOON), row("KXNBAGAME-26OCT14GSWSAC-SAC", "Sacramento Kings", START)];
  const seen: OneQuoteInputs[] = [];
  worker.wireLockEngine({
    listGameMarkets: async () => markets,
    quoteOne: async (inputs: OneQuoteInputs): Promise<OneQuoteResult> => {
      seen.push(inputs);
      return { ok: true, result: candidate(inputs.ticker, inputs.contracts, inputs.entryCents ?? 60) };
    },
    venueClient: null,
    memberSessions: sessions,
    memberOrder: { waitMs: 60, pollMs: 5 },
    memberInPlay: false, // pre-game only for the first checks; the in-play block turns it on (the service's own default)
    memberComboRfq: false, // combos off for the first checks; the combo block proves the service's own default (auto) and the other modes
  });
  await new Promise<void>((r) => worker.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(worker.server.address() as AddressInfo).port}`;
  const key = { "x-lock-key": "lock-key-0123456789" };
  const get = async <T,>(path: string, headers: Record<string, string> = key) => {
    const r = await fetch(`${base}${path}`, { headers });
    return { status: r.status, body: (await r.json()) as T };
  };
  const post = async <T,>(path: string, body: unknown) => {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { ...key, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as T };
  };
  type Any = Record<string, any>;
  try {
    // not connected yet: the member block says so on the member route and on positions (which has nothing to read)
    let m = await get<Any>("/api/shadow/member");
    assert.deepEqual([m.status, m.body.member.venue, m.body.member.venueName, m.body.member.configured, m.body.member.connected, m.body.member.reason], [200, "stx", "STX", true, false, "not_connected"]);
    let pos = await get<Any>("/api/shadow/positions");
    assert.deepEqual([pos.body.configured, pos.body.positions, pos.body.member.connected], [false, [], false]);
    const acct0 = await get<Any>("/api/shadow/member/account");
    assert.deepEqual([acct0.status, acct0.body.code], [409, "member_not_connected"]);
    const games0 = await get<Any>("/api/shadow/member/games");
    assert.equal(games0.status, 409);
    // a quote before connecting is refused in words
    let q = await get<Any>(`/api/shadow/quote?ticker=${TICKER}&contracts=50&venue=stx`);
    assert.deepEqual([q.status, q.body.code, q.body.message], [409, "member_not_connected", "Connect your STX account first."]);

    // connect: the service builds the authorize URL; the browser comes back to the callback with the code
    const c = await get<Any>("/api/shadow/member/connect");
    assert.equal(c.status, 200);
    const au = new URL(c.body.url);
    assert.equal(`${au.origin}${au.pathname}`, `${venue.base}/oauth/authorize`);
    assert.equal(au.searchParams.get("code_challenge_method"), "S256");
    assert.equal(au.searchParams.get("redirect_uri"), "http://127.0.0.1/cb");
    const bad = await fetch(`${base}/api/shadow/member/callback?code=whatever&state=not-ours`);
    assert.equal(bad.status, 400, "a state the service did not issue connects nothing");
    assert.match(await bad.text(), /Not connected/);
    const { code, state } = venue.issueCode(c.body.url);
    const cb = await fetch(`${base}/api/shadow/member/callback?code=${code}&state=${state}`);
    assert.equal(cb.status, 200, "keyless: the browser arrives from the venue");
    const cbHtml = await cb.text();
    assert.match(cbHtml, /Your STX account is connected/);
    assert.ok(!cbHtml.includes("stxapp_"), "the page carries nothing of the grant");
    const again = await fetch(`${base}/api/shadow/member/callback?code=${code}&state=${state}`);
    assert.equal(again.status, 400, "the state is one-time");
    m = await get<Any>("/api/shadow/member");
    assert.deepEqual([m.body.member.connected, m.body.member.userId, m.body.member.accountId, m.body.member.scope], [true, "u1", "a1", "profile.read balance.read portfolio.read orders.read orders.write"]);
    assert.deepEqual([m.body.member.handle, m.body.member.avatarUrl], ["celtics_fan", `${venue.base}/avatars/u1.png`], "the handle and avatar the venue shows them under; a relative avatar is made absolute on the venue");
    assert.equal(venue.tokensIssued, 1);

    // the account line: the handle and the balance the sale lands in, cents; the balance is kept ten seconds unless asked fresh
    let acct = await get<Any>("/api/shadow/member/account");
    assert.equal(acct.status, 200, JSON.stringify(acct.body));
    assert.deepEqual([acct.body.profile.handle, acct.body.balance.accountCents, acct.body.balance.availableCents, acct.body.balanceScope], ["celtics_fan", 25000, 25000, true]);
    acct = await get<Any>("/api/shadow/member/account");
    assert.equal(venue.balanceReads, 1, "cached");
    acct = await get<Any>("/api/shadow/member/account?fresh=1");
    assert.equal(venue.balanceReads, 2);

    // positions: the member's longs on our markets, each carrying its venue, none locked yet
    pos = await get<Any>("/api/shadow/positions");
    assert.equal(pos.body.configured, true);
    assert.deepEqual(
      pos.body.positions.map((p: Any) => [p.ticker, p.venue, p.contracts, p.entryCents, p.lock]),
      [
        [TICKER, "stx", 50, 42, null],
        [TICKER2, "stx", 40, 55, null],
        [TICKER3, "stx", 10, 45, null],
        [SOON, "stx", 10, 65, null],
        // the parlays are on the list too, so the page mirrors the account; each says why it has no Lock in line
        [null, "stx", 5, 20, null],
        [null, "stx", 9, 11, null],
      ],
      "a negative premium is the entry's size",
    );
    assert.deepEqual(pos.body.positions.map((p: Any) => p.costCents), [2100, 2200, 450, 650, 100, 99], "cost is what was paid, never negative");
    // what the venue pays for each now (the top bid), so the page can say "worth $27.00 · up $6.00" against the cost without a quote
    assert.deepEqual(pos.body.positions.slice(0, 2).map((p: Any) => [p.bidCents, p.lastCents]), [[54, null], [61, null]], "the top bid rides with the row");
    assert.deepEqual([pos.body.positions[4].reason, pos.body.positions[4].event, typeof pos.body.cutoffMinutes], ["parlay", "BOS / MIA / DET combo", "number"]);
    // the combo's legs, as the page lists them: each leg's club (read from the leg's market), its game and where it stands
    assert.deepEqual(
      pos.body.positions[4].legs.map((l: Any) => [l.marketId, l.side, l.event, l.startsIso, l.state]),
      [["m-bos", "Boston Celtics", "Los Angeles Lakers at Boston Celtics", START, "pending"], ["m-mia", "Miami Heat", "New York Knicks at Miami Heat", START, "pending"], ["m-det", "Detroit Pistons", "Chicago Bulls at Detroit Pistons", START, "pending"]],
    );
    // the venue's own combo: the picks come as words and are placed on the venue's listings (the club's next game
    // after the buy); a pick with no listed game stays a word; the row's start is the first leg's, not the ticket's
    const wire = pos.body.positions[5];
    assert.deepEqual([wire.reason, wire.side, wire.multiplier, wire.startsIso], ["parlay", "Combo", 9.47, START]);
    assert.deepEqual(
      wire.legs.map((l: Any) => [l.marketId, l.side, l.event, l.startsIso, l.state]),
      [["m-bos", "Boston Celtics", "Los Angeles Lakers at Boston Celtics", START, "pending"], ["m-sac", "Sacramento Kings", "Golden State Warriors at Sacramento Kings", START, "pending"], [null, "Suns", "", null, "pending"]],
    );
    assert.equal(pos.body.positions[0].legs, undefined, "a single market has no legs");
    assert.equal(pos.body.positions[0].multiplier, undefined);
    assert.equal(pos.body.positions[0].market, undefined, "the venue's market payload stays on the service");

    // the games a member could protect: our protectable markets the venue lists too, each with the venue's event
    // to buy on (we never buy for anyone), its best bid and what a Max floor lock keeps of it; held ones say so
    const games = await get<Any>("/api/shadow/member/games");
    assert.equal(games.status, 200, JSON.stringify(games.body));
    assert.deepEqual([games.body.venueUrl, games.body.leagues, typeof games.body.cutoffMinutes], ["https://demo.venue.test", ["nba"], "number"]);
    assert.deepEqual(
      games.body.games.map((g: Any) => [g.ticker, g.side, g.event, g.held, g.venue.marketId, g.venue.url, g.venue.bestBidCents, g.venue.floorFromCents]),
      // soonest game first, then by event name; the game inside the cutoff (Denver, 30 min out) is not listed
      [
        [TICKER3, "Detroit Pistons", "Chicago Bulls at Detroit Pistons", true, "m-det", "https://demo.venue.test/events/ev-m-det", 48, 38],
        ["KXNBAGAME-26OCT14GSWSAC-SAC", "Sacramento Kings", "Golden State Warriors at Sacramento Kings", false, "m-sac", "https://demo.venue.test/events/ev-m-sac", 45, 36],
        [TICKER, "Boston Celtics", "Los Angeles Lakers at Boston Celtics", true, "m-bos", "https://demo.venue.test/events/ev-m-bos", 54, 43],
        [TICKER2, "Miami Heat", "New York Knicks at Miami Heat", true, "m-mia", "https://demo.venue.test/events/ev-m-mia", 61, 48],
      ],
    );
    assert.equal(venue.catalogueReads, 1);
    await get<Any>("/api/shadow/member/games");
    assert.equal(venue.catalogueReads, 1, "the catalogue is shared and kept");
    // the club as the venue names it, and which side of the game it is, so the row reads as the portfolio does
    assert.deepEqual(games.body.games.map((g: Any) => [g.side, g.opponent, g.home]), [["Detroit Pistons", "Chicago Bulls", true], ["Sacramento Kings", "Golden State Warriors", true], ["Boston Celtics", "Los Angeles Lakers", true], ["Miami Heat", "New York Knicks", true]]);

    // the quote: three tiers from the bids, the comparison priced on the hedge routes beside them, nothing sent
    q = await get<Any>(`/api/shadow/quote?ticker=${TICKER}&contracts=50&venue=stx`);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual([q.body.ok, q.body.route, q.body.onRecord, q.body.contracts, q.body.entryCents, q.body.sideName, q.body.eventTimeIso], [true, "member_sale", false, 50, 42, "Boston Celtics", START]);
    assert.deepEqual(
      ["wide", "balanced", "tight"].map((k) => {
        const t = q.body.quote.tiers[k];
        return [t.soldContracts, t.keptContracts, t.limitPriceCents, t.cashNowCents, t.floorTotalCents, t.capTotalCents, t.creditCents];
      }),
      [
        [20, 30, 54, 1080, 1080, 4080, 0],
        [30, 20, 53, 1615, 1615, 3615, 0],
        [40, 10, 53, 2145, 2145, 3145, 0],
      ],
    );
    assert.deepEqual(["wide", "balanced", "tight"].map((k) => q.body.quote.tiers[k].sharePercent), [40, 60, 80], "each shape says the share of the position it sells: 20, 30 and 40 of 50");
    assert.equal(q.body.quote.tier, "wide", "the engine's default heads the quote");
    assert.deepEqual([q.body.quote.floorCents, q.body.quote.capCents, q.body.quote.creditCents], [Math.round(1080 / 50), Math.round(4080 / 50), 0]);
    assert.deepEqual([q.body.member.connected, q.body.member.held, q.body.member.bestBidCents, q.body.member.bidDepth], [true, 50, 54, 65]);
    assert.equal(q.body.tails.length, 4);
    assert.ok(q.body.tails[0].text.includes("your 30 riding contracts"), q.body.tails[0].text);
    assert.deepEqual(Object.keys(q.body.rules).sort(), ["abandoned", "corrected", "postponed", "tie"]);
    assert.deepEqual([q.body.compared.ok, q.body.compared.sent, q.body.compared.chosen, q.body.compared.chosenName, q.body.compared.priced], [true, false, "kalshi_self", "Kalshi", 1]);
    assert.ok(q.body.compared.creditCents > 0 && q.body.compared.floorTotalCents > 0);
    assert.equal(seen.at(-1)?.holderVenue, "stx", "the comparison is priced against the member's venue's rules");

    // refusals before any book is read: a market the member does not hold, more than they hold, a game inside the cutoff
    q = await get<Any>(`/api/shadow/quote?ticker=KXNBAGAME-26OCT14LALBOS-LAL&contracts=5&venue=stx`);
    assert.deepEqual([q.status, q.body.code, q.body.heldTicker], [409, "wrong_side", TICKER]);
    q = await get<Any>(`/api/shadow/quote?ticker=KXNBAGAME-26OCT14GSWSAC-SAC&contracts=5&venue=stx`);
    assert.deepEqual([q.status, q.body.code], [409, "not_held"]);
    q = await get<Any>(`/api/shadow/quote?ticker=${TICKER}&contracts=60&venue=stx`);
    assert.deepEqual([q.status, q.body.code, q.body.held], [409, "size", 50]);
    q = await get<Any>(`/api/shadow/quote?ticker=${SOON}&contracts=10&venue=stx`);
    assert.deepEqual([q.status, q.body.ok, q.body.code], [200, false, "market_too_close_to_start"]);

    // the lock: the member's own sell, one limit order at the walked price for the tier's share, filled whole
    const lock = await post<Any>("/api/shadow/lock", { ticker: TICKER, contracts: 50, entryCents: 42, tier: "balanced", venue: "stx" });
    assert.equal(lock.status, 200, JSON.stringify(lock.body));
    assert.deepEqual([lock.body.ok, lock.body.route, lock.body.tier, lock.body.contracts, lock.body.creditCents, lock.body.partial], [true, "member_sale", "balanced", 50, 0, false]);
    assert.deepEqual([lock.body.floorTotalCents, lock.body.capTotalCents, lock.body.floorCents, lock.body.capCents], [1615, 3615, 32, 72]);
    const s = lock.body.memberSale;
    assert.deepEqual([s.soldContracts, s.keptContracts, s.requestedContracts, s.limitPriceCents, s.avgPriceCents, s.cashNowCents, s.feeCents, s.status, s.venue, s.venueName], [30, 20, 30, 53, 53, 1615, 0, "filled", "stx", "STX"]);
    assert.ok(typeof s.orderId === "string" && s.orderId.startsWith("ord-"), "the member's own order id is on their receipt");
    assert.equal(s.marketId, undefined, "the venue's market id stays in the ledger");
    assert.equal(s.clientOrderId, undefined);
    assert.deepEqual([lock.body.hedge, lock.body.routing], [null, null]);
    // the balance moved by the sale's cash; the page reads it fresh after a lock
    acct = await get<Any>("/api/shadow/member/account?fresh=1");
    assert.equal(acct.body.balance.accountCents, 25000 + 1615);
    assert.deepEqual([lock.body.compared.ok, lock.body.compared.sent], [true, false]);
    assert.deepEqual([lock.body.rule.venue, lock.body.rule.venueName, lock.body.rule.basis], ["stx", "STX", "rules"]);
    assert.equal(lock.body.tails.length, 4);
    const sent = venue.orders.at(-1) as Any;
    assert.deepEqual([sent.action, sent.market_id, sent.order_type, sent.price, sent.quantity], ["sell", "m-bos", "limit", "0.53", "30"]);
    assert.match(String(sent.client_order_id), /^atticus-lock-/);
    // the ledger: the record as written, with the venue's ids and the comparison
    let recs = loadShadowPositions(ledger);
    assert.equal(recs.length, 1);
    const R = recs[0];
    assert.deepEqual([R.route, R.holderVenue, R.source, R.creditCents, R.takeCents, R.feesCents, R.hedgeCostCents, R.hedgeUnitsMilli, R.tier, R.entryCents, R.contracts, R.floorCents, R.capCents], ["member_sale", "stx", "lock", 0, 0, 0, 0, 0, "balanced", 42, 50, 32, 72]);
    assert.deepEqual([R.memberSale?.marketId, R.memberSale?.maxPriceCents, R.memberSale?.orderId, R.memberSale?.compared?.ok, R.memberSale?.compared?.sent, R.memberSale?.compared?.chosen], ["m-bos", 100, s.orderId, true, false, "kalshi_self"]);
    assert.equal(R.rule?.basis, "rules");
    assert.ok(R.referenceRule, "the Kalshi market the result is read from is pinned too, from the comparison's read");
    assert.equal(R.routing, undefined, "no hedge routing on a member's own sale");

    // positions now show the lock; a second lock on the market is refused
    pos = await get<Any>("/api/shadow/positions");
    const bos = pos.body.positions.find((p: Any) => p.ticker === TICKER);
    assert.deepEqual([bos.contracts, bos.lock.status, bos.lock.route, bos.lock.floorTotalCents, bos.lock.capTotalCents, bos.lock.memberSale.soldContracts], [20, "open", "member_sale", 1615, 3615, 30]);
    const twice = await post<Any>("/api/shadow/lock", { ticker: TICKER, contracts: 20, venue: "stx" });
    assert.deepEqual([twice.status, twice.body.error], [409, "already_on_record"]);

    // the receipt, and the public record: figures yes, the venue's ids no
    const rc = await get<Any>(`/api/shadow/receipt?ticker=${TICKER}`);
    assert.deepEqual([rc.body.route, rc.body.lock.status, rc.body.lock.route, rc.body.memberSale.soldContracts, rc.body.memberSale.orderId, rc.body.compared.ok, rc.body.tails.length, rc.body.venueSettlement, rc.body.hedge, rc.body.cash], ["member_sale", "open", "member_sale", 30, s.orderId, true, 4, null, null, []]);
    const pub = await get<Any>("/api/shadow", {});
    const pubRow = pub.body.open.find((p: Any) => p.ticker === TICKER);
    assert.ok(pubRow, "the lock is on the public record");
    assert.deepEqual([pubRow.route, pubRow.memberSale.soldContracts, pubRow.memberSale.cashNowCents, pubRow.memberSale.orderId, pubRow.memberSale.marketId, pubRow.memberSale.clientOrderId, pubRow.holder, pubRow.cashDue], ["member_sale", 30, 1615, null, "", "", undefined, []]);
    const pubText = JSON.stringify(pub.body);
    assert.ok(!pubText.includes("ord-") && !pubText.includes("atticus-lock-"), "no venue order id or client id on the public record");

    // a partial fill is written as the smaller sale it was; the rest was cancelled
    venue.fillMode = "partial";
    const part = await post<Any>("/api/shadow/lock", { ticker: TICKER2, contracts: 40, tier: "tight", venue: "stx" });
    assert.equal(part.status, 200, JSON.stringify(part.body));
    assert.deepEqual([part.body.ok, part.body.partial, part.body.memberSale.requestedContracts, part.body.memberSale.soldContracts, part.body.memberSale.keptContracts, part.body.memberSale.status, part.body.memberSale.cashNowCents, part.body.floorTotalCents, part.body.capTotalCents], [true, true, 32, 30, 10, "partially_cancelled", 1830, 1830, 2830]);
    assert.ok(part.body.tails[0].text.includes("your 10 riding contracts"));

    // no fill writes nothing
    venue.fillMode = "none";
    const none = await post<Any>("/api/shadow/lock", { ticker: TICKER3, contracts: 10, venue: "stx" });
    assert.deepEqual([none.status, none.body.ok, none.body.code, none.body.order.status], [200, false, "not_filled", "cancelled"]);
    assert.match(none.body.message, /nothing was locked/);
    recs = loadShadowPositions(ledger);
    assert.deepEqual(recs.map((r) => r.ticker).sort(), [TICKER, TICKER2].sort());

    // a cancel the venue refuses: nothing is written, and the answer says the order may still be open instead of "nothing changed"
    venue.cancelRefused = true;
    const stuck = await post<Any>("/api/shadow/lock", { ticker: TICKER3, contracts: 10, venue: "stx" });
    venue.cancelRefused = false;
    const LEFT_OPEN = "STX did not confirm that the unfilled part of the order was cancelled. It may still be open in your STX account: check your open orders there.";
    assert.deepEqual([stuck.status, stuck.body.ok, stuck.body.code, stuck.body.order.status, stuck.body.leftOpen], [200, false, "not_filled", "open", LEFT_OPEN]);
    assert.ok(stuck.body.message.endsWith(`nothing was locked. ${LEFT_OPEN}`), stuck.body.message);
    assert.match(stuck.body.order.note, /; the order could not be cancelled \(http_409\) and may still be open at the venue$/);
    assert.equal(none.body.leftOpen, undefined);
    assert.deepEqual(loadShadowPositions(ledger).map((r) => r.ticker).sort(), [TICKER, TICKER2].sort());
    venue.fillMode = "full";

    // the operator's health: the member app on, who is connected by alias and venue id, never a token
    const health = await get<Any>("/healthz", { "x-admin-token": "op-secret" });
    assert.deepEqual([health.body.lock.member.configured, health.body.lock.member.venue, health.body.lock.member.host, health.body.lock.member.members.length, health.body.lock.member.members[0].member, health.body.lock.member.members[0].userId], [true, "stx", venue.base, 1, "shared", "u1"]);
    assert.ok(!JSON.stringify(health.body).includes("stxapp_"), "no token in the health body");
    // the page's host, and what the listing endpoint's books looked like (the 48c question: do listed winners carry distinct best bids?)
    assert.equal(health.body.lock.member.hostname, "stx.lockin.test");
    const cat = health.body.lock.member.catalogue.NBA;
    assert.deepEqual([cat.markets, cat.winners, cat.winnersWithBids, cat.distinctBestBids, cat.sample.marketId, cat.sample.bids[0]], [7, 6, 6, 6, "m-bos", { price: "0.54", quantity: "25" }]);
    const holders = await get<Any>("/api/shadow/holders", { "x-admin-token": "op-secret" });
    assert.deepEqual(holders.body.holders[0].positions.map((p: Any) => [p.ticker, p.route, p.cash]).sort(), [[TICKER, "member_sale", []], [TICKER2, "member_sale", []]].sort());

    // leave early: the contracts sold are bought back from the offers; the round trip's net is what it left in the balance
    const uq = await get<Any>(`/api/shadow/unwind/quote?ticker=${TICKER}`);
    assert.equal(uq.status, 200, JSON.stringify(uq.body));
    const u = uq.body.unwind;
    assert.deepEqual([u.route, u.venueName, u.contracts, u.soldContracts, u.buyBack.contracts, u.buyBack.limitPriceCents, u.buyBack.costCents, u.cashNowCents, u.protectedAtCloseCents, u.closeNetCents, u.stayFloorCents, u.stayCapCents, u.yesMidCents], ["member_sale", "STX", 50, 30, 30, 56, 1680, 1615, -65, -65, 1615, 3615, 55]);
    const un = await post<Any>("/api/shadow/unwind", { ticker: TICKER });
    assert.equal(un.status, 200, JSON.stringify(un.body));
    assert.deepEqual([un.body.ok, un.body.status, un.body.route, un.body.partial, un.body.memberBuyBack.boughtContracts, un.body.memberBuyBack.costCents, un.body.memberBuyBack.status, un.body.unwind.protectedAtCloseCents, un.body.hedge.sent, un.body.cash], [true, "closed", "member_sale", false, 30, 1680, "filled", -65, false, []]);
    const buy = venue.orders.at(-1) as Any;
    assert.deepEqual([buy.action, buy.market_id, buy.price, buy.quantity], ["buy", "m-bos", "0.56", "30"]);
    assert.match(String(buy.client_order_id), /^atticus-leave-/);
    const closed = loadShadowPositions(ledger).find((r) => r.ticker === TICKER)!;
    assert.deepEqual([closed.status, closed.protectedCents, closed.nakedCents, closed.closeSource, closed.closeHedgeSent, closed.closeMemberBuyBack?.boughtContracts], ["closed", -65, 0, "unwind", false, 30]);
    assert.deepEqual(cashDue(closed), []);
    const rc2 = await get<Any>(`/api/shadow/receipt?ticker=${TICKER}`);
    assert.deepEqual([rc2.body.lock.status, rc2.body.memberBuyBack.boughtContracts, rc2.body.lock.closeNetCents], ["closed", 30, -65]);
    pos = await get<Any>("/api/shadow/positions");
    assert.equal(pos.body.positions.find((p: Any) => p.ticker === TICKER).contracts, 50, "the position is back to its size at the venue");
    const leaveTwice = await post<Any>("/api/shadow/unwind", { ticker: TICKER });
    assert.deepEqual([leaveTwice.status, leaveTwice.body.error], [409, "not_open"]);
    // history: every lock this member made, newest first, with its state
    const hist = await get<Any>("/api/shadow/member/history");
    assert.equal(hist.status, 200);
    assert.deepEqual(hist.body.records.map((r: Any) => [r.ticker, r.side, r.status, r.route, r.tier, r.memberSale?.soldContracts]), [
      [TICKER2, "Miami Heat", "open", "member_sale", "tight", 30],
      [TICKER, "Boston Celtics", "closed", "member_sale", "balanced", 30],
    ]);
    assert.deepEqual([hist.body.records[1].memberSale.marketId, hist.body.records[1].memberSale.clientOrderId, hist.body.records[1].memberBuyBack.boughtContracts, hist.body.records[1].closeNetCents], [undefined, undefined, 30, -65], "the member's own order ids ride along, the venue's market id does not");

    // the bearer is rotated when it runs short, through the refresh, once
    const grant = sessions.store.get("shared")!;
    sessions.store.set("shared", { ...grant, expiresAtMs: Date.now() + 10_000 });
    // how long the token has left is readable on its own (the combo socket checks it before a request); never the token
    const left = sessions.accessTokenLeftMs("shared");
    assert.ok(left !== null && left > 5_000 && left <= 10_000, `about ten seconds left, read ${left}`);
    assert.equal(sessions.accessTokenLeftMs("nobody"), null);
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.equal(pos.body.ok, true);
    assert.equal(venue.refreshes, 1);
    assert.notEqual(sessions.store.get("shared")!.accessToken, grant.accessToken);
    assert.ok((sessions.accessTokenLeftMs("shared") ?? 0) > 3_000_000, "the rotated token has its hour");

    // disconnect: revoked at the venue, dropped here; the routes answer not connected again
    const dc = await post<Any>("/api/shadow/member/disconnect", {});
    assert.deepEqual([dc.status, dc.body.disconnected, dc.body.member.connected], [200, true, false]);
    assert.equal(venue.revoked.length, 2, "the refresh token and the access token");
    pos = await get<Any>("/api/shadow/positions");
    assert.deepEqual([pos.body.configured, pos.body.member.connected], [false, false]);
    q = await get<Any>(`/api/shadow/quote?ticker=${TICKER2}&contracts=10&venue=stx`);
    assert.equal(q.body.code, "member_not_connected");
    assert.equal(readFileSync(join(dir, "member-tokens.json"), "utf8").includes("stxapp_"), false);

    // THE HOSTED PAGE (/app): the service sets a session cookie, once; the cookie is the caller on the
    // member routes, as an alias m-<hex>, and its lane is the member venue's alone
    const page = await fetch(`${base}/app`);
    assert.equal(page.status, 200);
    const setCookie = page.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /^ael_member=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax(; Secure)?$/, "HttpOnly, Lax; Secure only behind https");
    const html = await page.text();
    assert.ok(html.includes("Lock in · STX positions") && html.includes('<div class="ael-disclose">Lock in by Atticus') && html.includes(".ael-disclose { font-size: 11px; color: var(--ael-dim); text-align: center;") && html.includes('"venueName":"STX"'), "the page's words");
    assert.ok(!html.includes("lock-key-") && !html.includes("stxapp_") && !html.includes("op-secret"), "no key of any kind on the page");
    // the row's figures (contracts, sold, average, a parlay's multiplier) and the lock window are the first Details rows, not chips at
    // the top of the open panel pushing the offer down; the header is club, game, pays; a combo's legs sit under the button
    assert.ok(html.includes("const positionRows = (p) =>") && html.includes("let rows = positionRows(p);") && html.includes('<div class="ael-dl">Position</div>') && html.includes('"<h3>When</h3><p>" + windowWords(p) + ".</p>"') && !html.includes('<div class="ael-dl">Window</div>') && !html.includes("chipsHtml") && !html.includes('class="chip until"'), "the figures are Details rows");
    assert.ok(html.includes(`'<div class="ael-panel ael-on">' + (whole ? wholeRows(o, p.contracts, p.costCents) : slipRows(nick, o, p.contracts, false, p.combo))`) && html.includes(`(st.err ? '<div class="ael-fine ael-err">' + esc(st.err) + "</div>" : "") +\n          (st.ruleOpen ? rulesHtml(p, st) : "") +\n          (p.combo ? coverHtml(p, st, false) + legsHtml(p) : "") +`), "the offer first, the rule's section when it is open, then a last pick's own section, a combo's legs under the button");
    // NO FLICKER WHILE AN ORDER IS OUT. The panel fades in when it opens and at no other time: the fade is a class the script adds only
    // to a panel that was not there before, so a row whose words changed is redrawn without it.
    assert.ok(html.includes(".ael-panel.ael-on { display: block; }\n.ael-panel.ael-in { animation: ael-open 0.18s ease-out; }") && !html.includes(".ael-panel.ael-on { display: block; animation"), "the fade is not on every panel that is drawn");
    assert.ok(html.includes('const had = !!el.querySelector(".ael-panel");') && html.includes('if (panel && !had) panel.classList.add("ael-in");') && html.includes('putRow(el.querySelector(".ael-row"), p);'), "a poll and a tap paint a row the same way");
    // the busy button's words (they change about once a second) sit in one span that is filled in place, on the lock and on the leave
    assert.ok(html.includes(`const BUSYW = '<span class="ael-bw"></span>';`) && html.includes('(busy ? BUSYW : SHIELD + "Lock in")') && html.includes('(st.busy === "leave" ? BUSYW : "Buy back " + bb.contracts') && html.includes("if (bw.textContent !== w) bw.textContent = w;") && !html.includes("esc(st.busyWords"), "the stage words do not rebuild the row");
    // and the row holds the figures the tap was made on: a price that lands while the order is out is dropped, and a read of the
    // positions that began before the order came back cannot replace the row
    assert.ok(html.includes("st.quoting = false;\n    if (st.busy) return;") && html.includes("if (prev && (st.busy || began <= (st.doneAt || 0))) return prev;") && html.includes("st.busy = null; st.doneAt = Date.now();") && html.includes("p = currentPos(p);"), "nothing is drawn over an order that is out");
    // the one figure a holder acts on, under what the ticket pays: up or down since they bought, from the venue's bid on every contract; the
    // sums behind it in the Position row; History opens with what the locks have done against riding every ticket out
    assert.ok(html.includes("const worthOf = (p) =>") && html.includes(`'<span class="since ' + (sinceC > 0 ? "up" : "dn") + '">' + sinceWords(sinceC)`) && html.includes(`'<div class="ael-dl">Worth</div><div class="ael-dv"><b>' + usd(w.worth) + "</b> at " + esc(VN) + "'s " + cents(w.px) + (w.bid ? " bid" : " last trade")`), "up or down since bought, on the row and in Details");
    assert.ok(html.includes("const tallyHtml = (past) =>") && html.includes('<span class="tl">Lock in, so far</span><span class="fig"><span class="vs">vs riding it out</span><b>') && html.includes(".tally .vs { display: none; }") && html.includes(".tally .tl { color: var(--ael-soft); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }") && html.includes(".tally { padding: 9px 12px; gap: 8px 10px; flex-wrap: nowrap; align-items: center; margin-bottom: 14px; }") && html.includes('"</b>, not $0");') && html.includes('if (setHtml(document.getElementById("htally"), tallyHtml(past)))'), "History's tally");
    assert.ok(html.includes(`(!S.inPlay && p.startsIso ? '<div class="ael-fine" style="margin-top:8px">Lock in until ' + cutoffClock(p) + "</div>" : "")`), "a hard deadline is the one window worth a line under the button");
    // the order: both groups live first then soonest, a combo by its next open leg (a leg final last night does not make it live or started)
    assert.ok(html.includes("const nextStartOf = (p) =>") && html.includes("return legs.some((l) => l.state === \"live\")") && html.includes("const live = list.filter((p) => p.ticker && p.lock && p.lock.status !== \"closed\").sort(byStart);") && html.includes("(Date.parse(nextStartOf(a) || 0) || 0) - (Date.parse(nextStartOf(b) || 0) || 0)"), "protected and offers both sorted; a combo by its next open leg");
    assert.ok(!html.includes("Elsewhere") && !html.includes("comparedWords") && !html.includes("would have paid") && html.includes("Every lock fills on STX, where you hold the position"), "the other venues' prices stay in the record, not on the page");
    assert.ok(html.includes("const isLive = (p) => { if (!S.inPlay || !p.ticker) return false;") && html.includes('case "market_suspended": return ["Paused"') && html.includes("Live price · never less than shown"), "the page knows the in-play words");
    // the word budget: one line under a parlay's legs with the why under Details; Games is a heading, one line and a ? for bid and floor; the group header is two words
    assert.ok(html.includes("Rides to settlement on ' + esc(VN) + '.</span>") && html.includes('<div class="ael-dl">Why</div>') && !html.includes("Last-leg protection through this service is a separate step"), "a parlay's panel is one line, the why behind Details");
    assert.ok(html.includes("It lands here with its Lock in line.</p>") && html.includes('id="g-help" aria-expanded="false" aria-label="What bid and floor mean">\' + INFO + "</button>') && html.includes('id="g-help-p" hidden><b>Bid</b> is') && html.includes(">Cannot be locked in</h2>"), "Games is one line with an i");
    assert.ok(html.includes('const bar = leagues.length > 1 ? [["all", "All"]].concat(leagues.map((l) => [l, leagueWord(l)])) : [];') && !html.includes('"held", "Portfolio"') && html.includes("data-tab=\"portfolio\">' + TICK + \"Held</a>\"") && html.includes(".side .buy, .side .have { order: 3; flex: none; margin-left: auto; }") && html.includes(".gctl .gbar { flex: 1; min-width: 0; margin: 0; flex-wrap: nowrap; overflow-x: auto;"), "short pills; the tile's action on the first row, the filter bar one row");
    // Single | Combo and the leagues are one bar that stays under the tabs while the list scrolls, and the day headings stick under it
    assert.ok(html.includes('<div class="gctl none" id="gctl"><div class="gmode" id="gmode" role="group" aria-label="One game or a combo"></div><div class="gbar" id="gbar" role="group" aria-label="League"></div></div>') && html.includes(".gctl { position: sticky; top: calc(56px + 45px + env(safe-area-inset-top)); z-index: 3;") && html.includes(".gctl { top: calc(52px + 53px + env(safe-area-inset-top));") && html.includes(".day-h { position: sticky; top: calc(56px + 45px + var(--gctl, 0px) + env(safe-area-inset-top));") && html.includes('gctl.classList.toggle("none", !comboCfg() && !bar.length); document.documentElement.style.setProperty("--gctl", gctl.offsetHeight + "px");'), "the league choice is in reach from anywhere in the list");
    // a combo's panel says what the ticket cost beside what the lock pays, the row says up or down against that cost, and a demo price is called one
    assert.ok(html.includes(`'<div class="ael-lr ael-hero"><span class="ael-l">Win or lose, yours to keep</span><b>' + usd(o.cash) + '</b></div>'`) && html.includes(`(paid != null ? '<div class="ael-lr ael-last"><span class="ael-l">You paid</span><b>' + usd(paid) + "</b></div>" : "")`) && html.includes("sinceC = t && isWhole(p, t) && p.costCents != null ? outcomes(t).cash - p.costCents : 0;") && html.includes(`(CFG.demo ? '<div class="ael-fine">Demo price · may not match a real market</div>' : "")`) && !html.includes('<span class="lp dim">n/a</span>') && !html.includes("the whole ticket · never less than shown"), "what it cost, what the lock pays, and no price where there is none");
    assert.ok(html.includes("if (r.json.comboRfqPending && (S.comboAsks || 0) < 2) { S.comboAsks = (S.comboAsks || 0) + 1; setTimeout(() => void loadPositions(false), 2500); }"), "a first read that came before the venue's answer is read again, twice at most");
    assert.ok(html.includes("On a single game, Leave early buys it back before it settles. A combo lock stays to settlement.") && !html.includes("any time before it settles") && html.includes('isLive(p) ? " · live price, never more than shown"'), "leaving stands during the game");
    assert.ok(html.includes('let pickedTier = "wide";') && html.includes("tier: pickedTier,") && !html.includes("ael_tier"), "every row opens on Max upside; nothing remembered across visits");
    assert.ok(html.includes("the rest rides</div>") && html.includes('"Bought back " + c.contracts + " at " + cents(c.avgPriceCents) + " · net <b>" + signed(c.netCents) + "</b>", false)'), "the helper lines are one line each; the left row is its line, folded");
    assert.ok(html.includes('<span class="ael-l">Net to your \' + esc(VN) + \' balance</span>') && !html.includes("<s>in your balance</s>") && html.includes("st.leave = false; st.open = false; st.details = false; st.quote = null;"), "the leave box has no note column; the row forgets its panel on the leave");
    // how it works: one sheet in the page, opened from the menu, the connect card and the empty portfolio
    assert.ok(html.includes('<div class="sheet" id="how" hidden role="dialog"') && html.includes("How Lock in works") && html.includes("Keep the floor, win or lose") && html.includes('id="about-tg">How it works</button>') && !html.includes('id="about" hidden'), "the sheet replaces the foot's paragraphs");
    assert.ok(html.includes('const TSTEPS = \'<ol class="tsteps">') && html.includes('id="empty-how">how it works</a>') && !html.includes("tourHtml") && !html.includes("ael_tour"), "the empty portfolio carries the steps; no strip on first open");
    // the edge hairline on the controls; the shape control is an equal-cell grid on a phone
    assert.ok(html.includes("--ael-edge: rgba(255, 255, 255, 0.13)") && html.includes(".ael-go.ael-quiet { display: inline-flex; width: auto; height: 40px; margin: 0; padding: 0 14px; border: 1px solid var(--ael-edge)") && html.includes(".gbar .f { font-size: 12.5px; padding: 6px 11px; border-radius: 999px; border: 1px solid var(--ael-edge)") && html.includes(".ael-shape { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); width: 100%;"), "the edge and the shape grid");
    // as little as the page can say: the connect card is a sentence and a button (the steps and the permissions are in How it works);
    // who is connected, the terms, privacy, the way back and disconnect are behind one menu; the third-party line is on the connect
    // card and in the foot, not at the end of every panel; the shape picker is the three choices; nothing asks for the home screen unasked
    assert.ok(html.includes('"<p>Take cash out of a position you hold on " + esc(VN) + ". Keep it, win or lose.</p>"') && html.includes('id="connect-how">How it works</button>') && !html.includes('class="perm"') && !html.includes("Why place orders?") && html.includes("allow five permissions once: read your profile, balance, portfolio and orders, and place orders. You can revoke them on STX at any time.") && html.includes("<p>An order is placed only when you tap, in your own STX account, and shows in your STX orders.</p>"), "the connect card");
    assert.ok(html.includes('<button type="button" class="menu-b" id="menu-b" aria-haspopup="true" aria-expanded="false" aria-controls="menu" aria-label="Menu">') && html.includes('<div class="menu" id="menu" hidden>') && html.includes('<button type="button" class="mi end" id="disconnect" hidden>Disconnect STX</button>') && html.includes('<a class="mi" id="menu-terms" target="_blank" rel="noopener" hidden>Terms</a>') && !html.includes('id="acct"') && !html.includes("disconnect-foot"), "the menu");
    assert.ok(html.includes('<footer class="foot"><span>Lock in by <img class="amark" src="/app/atticus.png" alt="Atticus">, a third party; not a product of STX.</span><a href="/app/privacy">Privacy</a></footer>'), "the foot is one line");
    assert.equal(html.split("DISCLOSE").length - 1, 2, "the third-party line is written once and used once, on the connect card");
    assert.ok(!html.includes("ael_hs_tip") && !html.includes("hsTipHtml") && html.includes('<div id="how-hs" hidden></div>') && html.includes('<button type="button" class="mi" id="menu-hs" hidden>Add to home screen</button>'), "the home screen is in the menu");
    assert.ok(html.includes(`return '<div class="ael-shape-row"><div class="ael-shape" role="group" aria-label="Shape">'`) && html.includes(`(st.details ? detailsHtml(p, st, true, null, meta.join(" · ")) : "")`) && !html.includes('class="chips"'), "the shape is the three choices; when a lock filled is behind Details; History has no chips");
    // Details is the row's own figures, three or four short lines, the label in small capitals over a bright value; how the lock works
    // on this position, the rules and the terms are kept in full one tap further, in a sheet; How it works opens on its three steps
    assert.ok(html.includes(`rows += '<div class="ael-dwide"><button type="button" class="ael-tg ael-full" data-full="' + (locked ? "locked" : "offer") + '">' + (locked ? "The order and " : "How it works and ") + esc(VN) + " rules" + TGC + "</button></div>";`) && html.includes(`if (ms && src0) rows += '<div class="ael-dl">Cash</div>`) && !html.includes('data-tg="how"') && !html.includes('data-tg="rules"') && !html.includes('<div class="ael-dl">Terms</div>') && !html.includes('<div class="ael-dl">Still riding</div>'), "Details is short");
    assert.ok(html.includes(".ael-dl { color: var(--ael-dim); font-size: 10.5px; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; white-space: nowrap; }") && html.includes(".ael-dv { color: var(--ael-fg); min-width: 0; overflow-wrap: anywhere; }") && html.includes(".sheet-c h3 { margin: 14px 0 3px; font-size: 13px; font-weight: 600; color: var(--ael-fg-strong); }"), "a label and its value are told apart");
    assert.ok(html.includes('<div class="sheet" id="full" hidden role="dialog" aria-modal="true" aria-labelledby="full-h">') && html.includes("const fullHtml = (p, st, locked, src0) =>") && html.includes(`let h = '<h2 id="full-h">This lock, in full</h2>';`) && html.includes('if (rules) h += "<h3>" + esc(VN) + " rules</h3>" + rules;') && html.includes('h += "<h3>Terms</h3><p>" + termsWords(src) + "</p>";') && html.includes('openFull(fullHtml(p, st, b.getAttribute("data-full") === "locked"))') && html.includes("openFull(fullHtml({ contracts: r.contracts }, st, true, r))"), "one lock in full, from a row and from History");
    assert.ok(html.includes('<button type="button" class="ael-tg more" id="how-more" aria-expanded="false" aria-controls="how-full">The full details') && html.includes('<div class="full" id="how-full" hidden>') && html.includes("const openHow = (all) => { setHowFull(all === true); openSheet(how); };"), "How it works opens short");
    // not on the venue's demo, the page says nothing about one
    assert.ok(html.includes('"demo":false') && !html.includes('class="demo-t"') && !html.includes('<p class="demo-l"><b>Demo.</b> STX'), "no demo words unless it is one");
    assert.ok(html.includes('rel="manifest" href="/app/manifest.webmanifest"') && html.includes('src="/app/stx.png"') && html.includes('src="/app/bird.png"'), "the marks and the manifest are the page's own files");
    // the page's files: the marks, the icons, the manifest; anything else under /app/ is not found
    const manifest = await fetch(`${base}/app/manifest.webmanifest`);
    assert.equal(manifest.headers.get("content-type"), "application/manifest+json");
    const mj = (await manifest.json()) as Any;
    assert.deepEqual([mj.name, mj.short_name, mj.start_url, mj.scope, mj.display, mj.icons.length], ["Lock in · STX", "Lock in", "/app?source=home", "/app", "standalone", 2]);
    for (const f of ["stx.png", "bird.png", "atticus.png", "icon-180.png", "icon-192.png", "icon-512.png"]) {
      const r = await fetch(`${base}/app/${f}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      assert.deepEqual([f, r.status, r.headers.get("content-type"), bytes.subarray(1, 4).toString("ascii")], [f, 200, "image/png", "PNG"]);
    }
    assert.equal((await fetch(`${base}/app/nope.png`)).status, 404);
    // no access code is set (MEMBER_APP_ACCESS_CODES): the page is open, as above, and the code's own path does not exist
    assert.equal((await fetch(`${base}/app/access`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "code=anything-at-all" })).status, 404);
    const ck = { cookie: setCookie.split(";")[0] };
    // THE PAGE'S OWN HOST (MEMBER_APP_HOSTNAME): the root is the page, the page's files and the API answer
    // as always, and any other path is sent to the record URL, so nothing venue-neutral is served under a venue's name
    // (fetch drops a custom Host header, so the raw client; Render fronts the service, so x-forwarded-host counts too)
    const onHost = (path: string, hostHeader: Record<string, string> = { host: "stx.lockin.test" }) =>
      new Promise<{ status: number; location: string | null; text: string }>((resolve, reject) => {
        const req = httpRequest(`${base}${path}`, { headers: hostHeader, setHost: false }, (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (text += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, location: (res.headers.location as string | undefined) ?? null, text }));
        });
        req.on("error", reject);
        req.end();
      });
    const rootOnHost = await onHost("/");
    assert.equal(rootOnHost.status, 200);
    assert.ok(rootOnHost.text.includes("Lock in · STX positions"), "the root on the page's host is the page");
    assert.equal((await onHost("/app/stx.png")).status, 200);
    assert.equal((await onHost("/api/shadow/member")).status, 403, "the API stays on the host (no cookie here, so refused there, not redirected)");
    const embed = await onHost("/embed/event-lockin.js?x=1");
    assert.deepEqual([embed.status, embed.location], [302, "https://atticus-event-shadow.onrender.com/embed/event-lockin.js?x=1"]);
    const forwarded = await onHost("/", { host: "atticus-event-shadow.onrender.com", "x-forwarded-host": "stx.lockin.test" });
    assert.ok(forwarded.status === 200 && forwarded.text.includes("Lock in · STX positions"), "behind the proxy, the forwarded host names the page");
    const dflt = await onHost("/embed/event-lockin.js", { host: "atticus-event-shadow.onrender.com" });
    assert.notEqual(dflt.status, 302, "the default host is untouched");
    // a connect begun on the page's host comes back to the page's host after the venue's callback (the cookie lives there),
    // even though the callback itself is registered on the record URL
    const hostCookieRaw = await new Promise<string>((resolve, reject) => {
      const req = httpRequest(`${base}/`, { headers: { host: "stx.lockin.test" }, setHost: false }, (res) => { res.resume(); res.on("end", () => resolve(String(res.headers["set-cookie"]?.[0] ?? "").split(";")[0])); });
      req.on("error", reject); req.end();
    });
    const hostConnect = await onHost("/api/shadow/member/connect", { host: "stx.lockin.test", cookie: hostCookieRaw, "x-member-app": "1" });
    assert.equal(hostConnect.status, 200, hostConnect.text);
    const hostCode = venue.issueCode(JSON.parse(hostConnect.text).url);
    const hostBack = await fetch(`${base}/api/shadow/member/callback?code=${hostCode.code}&state=${hostCode.state}`, { redirect: "manual" });
    assert.deepEqual([hostBack.status, hostBack.headers.get("location")], [302, "https://stx.lockin.test/app?connected=1"]);
    // the privacy page: at /privacy on the page's host, /app/privacy everywhere; linked from the page's foot
    const privHost = await onHost("/privacy");
    assert.ok(privHost.status === 200 && privHost.text.includes("<h1>Privacy</h1>") && privHost.text.includes('href="/"'), "privacy on the page's host, back to /");
    const privDflt = await fetch(`${base}/app/privacy`);
    assert.ok(privDflt.status === 200 && (await privDflt.text()).includes("Your funds stay in your STX account"), "privacy on the default host");
    assert.ok(html.includes('href="/app/privacy">Privacy</a>'), "the foot links it");

    // THE OPERATOR'S RAW READ of a member's venue account: operator only; the positions list unfiltered, the
    // markets for their ids and which were missing, the probes, the catalogue sample; no token anywhere
    assert.equal((await get<Any>("/api/shadow/member/raw")).status, 403, "lock key is not enough");
    const rawNo = await get<Any>("/api/shadow/member/raw?holder=m-nobody", { "x-admin-token": "op-secret" });
    assert.deepEqual([rawNo.status, rawNo.body.error, rawNo.body.members.length], [400, "member", 1]);
    const raw = await get<Any>("/api/shadow/member/raw", { "x-admin-token": "op-secret" });
    assert.equal(raw.status, 200, JSON.stringify(raw.body).slice(0, 300));
    assert.deepEqual([raw.body.positions.count, raw.body.positions.dropped.length, raw.body.markets.asked, raw.body.markets.returned, raw.body.markets.missing, Object.keys(raw.body.probes).length, typeof raw.body.catalogue.NBA.distinctBestBids], [6, 0, 6, 6, [], 5, "number"]);
    assert.ok(!JSON.stringify(raw.body).includes("stxapp_"), "no token in the raw read");
    const revisit = await fetch(`${base}/app`, { headers: ck });
    assert.equal(revisit.headers.get("set-cookie"), null, "a returning cookie is kept, not replaced");
    let cm = await get<Any>("/api/shadow/member", ck);
    assert.equal(cm.status, 200);
    assert.match(cm.body.holder, /^m-[0-9a-f]{16}$/, "the cookie's alias is a hash of it");
    assert.equal(cm.body.member.connected, false);
    const alias = cm.body.holder as string;
    // a POST from the cookie alone is refused: the page sends its own header, a cross-site form cannot
    const noHeader = await fetch(`${base}/api/shadow/member/disconnect`, { method: "POST", headers: { ...ck, "content-type": "application/json" }, body: "{}" });
    assert.equal(noHeader.status, 403);
    // beyond the member lane: a quote or a lock the protection would hedge with our capital is refused
    const otherQuote = await get<Any>(`/api/shadow/quote?ticker=${TICKER}&contracts=10&venue=kalshi`, ck);
    assert.deepEqual([otherQuote.status, otherQuote.body.code], [403, "member_only"]);
    const pageHeaders = { ...ck, "x-member-app": "1", "content-type": "application/json" };
    const otherLock = await fetch(`${base}/api/shadow/lock`, { method: "POST", headers: pageHeaders, body: JSON.stringify({ ticker: TICKER, contracts: 10, venue: "kalshi" }) });
    assert.equal(otherLock.status, 403);
    // connect from the page: the venue's redirect sends a page member back to the page, not to the one-line tab
    const cc = await get<Any>("/api/shadow/member/connect", ck);
    assert.equal(cc.status, 200);
    const issued = venue.issueCode(cc.body.url);
    const back = await fetch(`${base}/api/shadow/member/callback?code=${issued.code}&state=${issued.state}`, { redirect: "manual" });
    assert.deepEqual([back.status, back.headers.get("location")], [302, "/app?connected=1"]);
    cm = await get<Any>("/api/shadow/member", ck);
    assert.equal(cm.body.member.connected, true);
    // positions: the member's own venue rows, every one marked with the venue; no holder-key account of ours is read
    const cp = await get<Any>("/api/shadow/positions", ck);
    assert.ok(cp.body.ok && cp.body.positions.length >= 3 && cp.body.positions.every((p: Any) => p.venue === "stx"), JSON.stringify(cp.body));
    // THE USER TERMS on the hosted page: with a version in force the page's member is asked before a quote
    // or a lock, reads where they stand, and accepts with their own tap (the cookie and the page's header)
    const wireTerms = (terms: { required: boolean; terms: { version: string; url: string } | null; notes: string[] }) =>
      worker.wireLockEngine({ listGameMarkets: async () => markets, quoteOne: async (inputs: OneQuoteInputs): Promise<OneQuoteResult> => ({ ok: true, result: candidate(inputs.ticker, inputs.contracts, inputs.entryCents ?? 60) }), terms });
    const TERMS = { version: "2026-11-20", url: "https://atticustrade.example/terms" };
    wireTerms({ required: true, terms: TERMS, notes: [] });
    const tq = await get<Any>(`/api/shadow/quote?ticker=${TICKER}&contracts=50&venue=stx`, ck);
    assert.deepEqual([tq.status, tq.body.ok, tq.body.code, tq.body.message, tq.body.terms], [200, false, "terms_not_accepted", "Read and accept the terms to lock in.", TERMS]);
    const ordersBeforeTerms = venue.orders.length;
    const tl = await fetch(`${base}/api/shadow/lock`, { method: "POST", headers: pageHeaders, body: JSON.stringify({ ticker: TICKER, contracts: 50, venue: "stx" }) });
    assert.deepEqual([tl.status, ((await tl.json()) as Any).code], [200, "terms_not_accepted"]);
    assert.equal(venue.orders.length, ordersBeforeTerms, "no order reached the venue");
    assert.equal(existsSync(join(dir, `lock-ledger-${alias}.jsonl`)), false, "and nothing was written");
    const ts = await get<Any>("/api/shadow/terms", ck);
    assert.deepEqual([ts.body.holder, ts.body.asked, ts.body.accepted, ts.body.version, ts.body.url], [alias, true, false, TERMS.version, TERMS.url]);
    // the cookie alone cannot accept: the page's own header has to be on the POST, as on every POST from the page
    const bare = await fetch(`${base}/api/shadow/terms/accept`, { method: "POST", headers: { ...ck, "content-type": "application/json" }, body: JSON.stringify({ version: TERMS.version }) });
    assert.equal(bare.status, 403);
    const ta = await fetch(`${base}/api/shadow/terms/accept`, { method: "POST", headers: pageHeaders, body: JSON.stringify({ version: TERMS.version }) });
    const tab = (await ta.json()) as Any;
    assert.deepEqual([ta.status, tab.ok, tab.holder, tab.by, tab.already], [200, true, alias, "holder", false]);
    assert.equal((await get<Any>(`/api/shadow/quote?ticker=${TICKER}&contracts=50&venue=stx`, ck)).body.ok, true, "accepted: the quote is the quote again");
    // the key holder on the shared key was never asked
    assert.equal((await get<Any>("/api/shadow/terms")).body.asked, false);
    wireTerms({ required: false, terms: null, notes: [] });
    // a lock from the page: the member's own sale, written to the alias's own ledger; the shared ledger is untouched
    const sharedBefore = loadShadowPositions(ledger).length;
    const cl = await fetch(`${base}/api/shadow/lock`, { method: "POST", headers: pageHeaders, body: JSON.stringify({ ticker: TICKER, contracts: 50, venue: "stx" }) });
    const clb = (await cl.json()) as Any;
    assert.equal(cl.status, 200, JSON.stringify(clb));
    assert.deepEqual([clb.ok, clb.route, clb.holder, clb.memberSale.soldContracts], [true, "member_sale", alias, 20]);
    assert.ok(existsSync(join(dir, `lock-ledger-${alias}.jsonl`)), "the alias's own ledger");
    assert.equal(loadShadowPositions(ledger).length, sharedBefore);
    const cpos = await get<Any>("/api/shadow/positions", ck);
    assert.equal(cpos.body.positions.find((p: Any) => p.ticker === TICKER).lock.status, "open");
    // THE OPERATOR'S USAGE READ (memberUsage.ts): the page's members by alias, what they did, from the records already kept.
    // Operator only: the member's cookie and the lock key are refused, and a browser is sent to the sign-in.
    assert.equal((await get<Any>("/api/shadow/usage", ck)).status, 403);
    assert.equal((await get<Any>("/api/shadow/usage", { "x-lock-key": "lock-key-0123456789" })).status, 403);
    const usagePage = await fetch(`${base}/usage`, { headers: { ...ck, accept: "text/html" }, redirect: "manual" });
    assert.deepEqual([usagePage.status, usagePage.headers.get("location")], [303, "/operator?next=%2Fusage"]);
    const usage = await get<Any>("/api/shadow/usage", { "x-admin-token": "op-secret" });
    assert.equal(usage.status, 200, JSON.stringify(usage.body).slice(0, 300));
    const ub = usage.body;
    // two people are connected (the one who came by the page's own host earlier did nothing). This one accepted the terms and
    // took one lock from the page (Max upside, the default, before the game), still open
    assert.deepEqual([ub.ok, ub.venue, ub.fromDay, ub.excluded], [true, "stx", null, []]);
    assert.deepEqual(ub.people, { known: 2, connectedNow: 2, acceptedTerms: 1, bought: 0, locked: 1, lockedAgain: 0, traded: 1, cameBack: 0 });
    assert.deepEqual([ub.rates.lockedOfKnown, ub.depth], [50, { none: 1, one: 1, twoToFour: 0, fivePlus: 0 }]);
    assert.deepEqual([ub.locks.count, ub.locks.open, ub.locks.byShape, ub.locks.timing, ub.locks.cashOutCents, ub.locks.sharePercent], [1, 1, { wide: 1, balanced: 0, tight: 0, unknown: 0 }, { before: 1, during: 0, unknown: 0 }, clb.memberSale.cashNowCents, 40]);
    assert.deepEqual([ub.volume.orders, ub.volume.totalCents, ub.rates.lockedOfTraded], [1, clb.memberSale.cashNowCents, 100]);
    assert.deepEqual(ub.members.filter((m: Any) => m.member === alias).map((m: Any) => [m.connected, m.terms, m.locks, m.volumeCents]), [[true, true, 1, clb.memberSale.cashNowCents]]);
    assert.ok(ub.members.length === 2 && ub.members.every((m: Any) => /^m-[0-9a-f]{16}$/.test(m.member)), "aliases only");
    // the locks made with the shared key are not the page's: they are in none of the figures
    assert.ok(loadShadowPositions(ledger).length > 0 && ub.locks.count === 1);
    assert.deepEqual(ub.access, { on: false, entered: [], refused: 0, sinceIso: ub.access.sinceIso });
    assert.ok(!JSON.stringify(ub).includes("stxapp_") && !JSON.stringify(ub).includes('"u1"'), "an alias, never a token or a venue id");
    // leaving our own account out, and a day that is not a day
    const usageNone = await get<Any>(`/api/shadow/usage?exclude=${alias}`, { "x-admin-token": "op-secret" });
    assert.deepEqual([usageNone.body.excluded, usageNone.body.people.known, usageNone.body.locks.count, usageNone.body.members.length], [[alias], 1, 0, 1]);
    const usageBad = await get<Any>("/api/shadow/usage?from=yesterday", { "x-admin-token": "op-secret" });
    assert.deepEqual([usageBad.status, usageBad.body.code], [400, "bad_from"]);
    const usageHtml = await fetch(`${base}/usage`, { headers: { "x-admin-token": "op-secret", accept: "text/html" } });
    const usageText = await usageHtml.text();
    assert.equal(usageHtml.status, 200);
    assert.ok(usageText.includes("Who used the STX page, and what they did") && usageText.includes(`<code>${alias}</code>`) && usageText.includes('<div class="l">took a lock</div><small>100% of those who placed an order</small>'), "the page");
    // disconnect from the page, with its header
    const cdc = await fetch(`${base}/api/shadow/member/disconnect`, { method: "POST", headers: pageHeaders, body: "{}" });
    assert.equal(cdc.status, 200);
    cm = await get<Any>("/api/shadow/member", ck);
    assert.equal(cm.body.member.connected, false);

    // IN PLAY (MEMBER_APP_IN_PLAY): a lock while the game is on is the same limit sell into the venue's
    // bids; the cutoff no longer applies; the venue's hold on in-play orders is waited out; a paused or
    // finished market is refused in words. Off (the default), a started game is still pre-game only.
    const LIVE = "KXNBAGAME-26OCT14INDMIL-MIL";
    const START_LIVE = new Date(Date.now() - 20 * 60_000).toISOString();
    venue.markets["m-mil"] = { ...market("m-mil", "Milwaukee Bucks", "Indiana Pacers", START_LIVE, [["0.66", "100"]], [["0.68", "100"]]), event_status: "in_progress", in_play_delay_sec: 5 };
    venue.markets["m-mil-paused"] = { ...market("m-mil-paused", "Orlando Magic", "Atlanta Hawks", START_LIVE, [["0.40", "100"]], [["0.42", "100"]]), event_status: "in_progress", trading: false, in_play_delay_sec: 5 };
    venue.markets["m-mil-over"] = { ...market("m-mil-over", "Utah Jazz", "Portland Trail Blazers", START_LIVE, [], []), status: "closed", event_status: "completed" };
    venue.positions.push({ market_id: "m-mil", position: "20.00", average_open_premium: "-0.60" }, { market_id: "m-mil-paused", position: "10.00", average_open_premium: "-0.35" }, { market_id: "m-mil-over", position: "10.00", average_open_premium: "-0.50" });
    markets.push(row(LIVE, "Milwaukee Bucks", START_LIVE), row("KXNBAGAME-26OCT14ATLORL-ORL", "Orlando Magic", START_LIVE), row("KXNBAGAME-26OCT14PORUTA-UTA", "Utah Jazz", START_LIVE));
    const liveConnect = await get<Any>("/api/shadow/member/connect");
    const rcode = venue.issueCode(liveConnect.body.url);
    assert.equal((await fetch(`${base}/api/shadow/member/callback?code=${rcode.code}&state=${rcode.state}`)).status, 200);
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.equal(pos.body.inPlay, false, "off, as wired for the pre-game checks");
    assert.ok(/let memberInPlay = !\/\^\(0\|false\|no\|off\)\$\/i\.test\(process\.env\.MEMBER_APP_IN_PLAY/.test(readFileSync(new URL("../scripts/eventShadowWorker.ts", import.meta.url), "utf8")), "in play is on unless MEMBER_APP_IN_PLAY=0");
    assert.ok(pos.body.positions.some((p: Any) => p.ticker === LIVE), "a started game the member holds is on the list");
    q = await get<Any>(`/api/shadow/quote?ticker=${LIVE}&contracts=20&venue=stx`);
    assert.deepEqual([q.body.ok, q.body.code, q.body.message], [false, "market_not_active", "This game has started; the lock is pre-game only."]);
    q = await get<Any>(`/api/shadow/quote?ticker=${SOON}&contracts=10&venue=stx`);
    assert.equal(q.body.code, "market_too_close_to_start");
    // on
    worker.wireLockEngine({ listGameMarkets: async () => markets, quoteOne: async (inputs: OneQuoteInputs): Promise<OneQuoteResult> => ({ ok: true, result: candidate(inputs.ticker, inputs.contracts, inputs.entryCents ?? 60) }), memberInPlay: true });
    pos = await get<Any>("/api/shadow/positions");
    assert.equal(pos.body.inPlay, true);
    q = await get<Any>(`/api/shadow/quote?ticker=${SOON}&contracts=10&venue=stx`);
    assert.deepEqual([q.status, q.body.ok, q.body.live], [200, true, false], "inside the old cutoff, pre-game: quoted, not live");
    q = await get<Any>(`/api/shadow/quote?ticker=${LIVE}&contracts=20&venue=stx`);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual([q.body.ok, q.body.live, q.body.inPlayDelaySec, q.body.quote.tiers.balanced.limitPriceCents], [true, true, 5, 66], "the game on: priced from the bids as they stand, the venue's hold named");
    q = await get<Any>(`/api/shadow/quote?ticker=KXNBAGAME-26OCT14ATLORL-ORL&contracts=10&venue=stx`);
    assert.deepEqual([q.body.ok, q.body.code, q.body.message], [false, "market_suspended", "STX has paused this market for the moment; try again in a few seconds."]);
    q = await get<Any>(`/api/shadow/quote?ticker=KXNBAGAME-26OCT14PORUTA-UTA&contracts=10&venue=stx`);
    assert.deepEqual([q.body.ok, q.body.code, q.body.message], [false, "market_not_active", "This game is over; STX is settling it."]);
    const liveLock = await post<Any>("/api/shadow/lock", { ticker: LIVE, contracts: 20, tier: "balanced", venue: "stx" });
    assert.equal(liveLock.status, 200, JSON.stringify(liveLock.body));
    assert.deepEqual([liveLock.body.ok, liveLock.body.route, liveLock.body.live, liveLock.body.inPlayDelaySec, liveLock.body.memberSale.soldContracts, liveLock.body.memberSale.limitPriceCents], [true, "member_sale", true, 5, 12, 66], "the sale is the member's own limit sell, as pre-game");
    const liveOrder = venue.orders.find((o: Any) => o.market_id === "m-mil");
    assert.deepEqual([liveOrder.action, liveOrder.order_type, liveOrder.price, liveOrder.quantity], ["sell", "limit", "0.66", "12"]);
    // leave early during the game: the pre-start margin is the hedged routes' last moment, not a member sale's while in play is on; off, it stands for the sale too
    worker.wireLockEngine({ listGameMarkets: async () => markets, quoteOne: async (inputs: OneQuoteInputs): Promise<OneQuoteResult> => ({ ok: true, result: candidate(inputs.ticker, inputs.contracts, inputs.entryCents ?? 60) }), memberInPlay: false });
    let luq = await get<Any>(`/api/shadow/unwind/quote?ticker=${LIVE}`);
    assert.deepEqual([luq.status, luq.body.error], [409, "too_late"], "in play off: the margin before the start closes the leave");
    worker.wireLockEngine({ listGameMarkets: async () => markets, quoteOne: async (inputs: OneQuoteInputs): Promise<OneQuoteResult> => ({ ok: true, result: candidate(inputs.ticker, inputs.contracts, inputs.entryCents ?? 60) }), memberInPlay: true });
    luq = await get<Any>(`/api/shadow/unwind/quote?ticker=${LIVE}`);
    assert.equal(luq.status, 200, JSON.stringify(luq.body));
    assert.deepEqual([luq.body.ok, luq.body.lastIso, luq.body.unwind.soldContracts, luq.body.unwind.buyBack.contracts, luq.body.unwind.buyBack.limitPriceCents], [true, null, 12, 12, 68], "the buy-back priced from the offers as they stand; no last moment");
    const lun = await post<Any>("/api/shadow/unwind", { ticker: LIVE });
    assert.equal(lun.status, 200, JSON.stringify(lun.body));
    assert.deepEqual([lun.body.ok, lun.body.status, lun.body.route, lun.body.memberBuyBack.boughtContracts], [true, "closed", "member_sale", 12]);
    const liveBuy = venue.orders.at(-1) as Any;
    assert.deepEqual([liveBuy.action, liveBuy.market_id, liveBuy.price, liveBuy.quantity], ["buy", "m-mil", "0.68", "12"], "the buy-back is a limit at the offer, in the member's own account");
    worker.wireLockEngine({ listGameMarkets: async () => markets, quoteOne: async (inputs: OneQuoteInputs): Promise<OneQuoteResult> => ({ ok: true, result: candidate(inputs.ticker, inputs.contracts, inputs.entryCents ?? 60) }), memberInPlay: false });

    // ---- a combination ticket, locked for cash through the venue's combo negotiation (MEMBER_APP_COMBO_RFQ) ----
    const COMBO = comboTickerOf("m-combo");
    assert.equal(COMBO, "STXCOMBO-M-COMBO");
    const comboEngine = { listGameMarkets: async () => markets, quoteOne: async (inputs: OneQuoteInputs): Promise<OneQuoteResult> => ({ ok: true, result: candidate(inputs.ticker, inputs.contracts, inputs.entryCents ?? 60) }) };
    // short waits on the venue's firms, so a request nobody answers is read as such inside the test
    const wireCombo = (on: boolean | "auto") => worker.wireLockEngine({ ...comboEngine, memberInPlay: true, memberComboRfq: on, memberComboWaits: { quoteMs: 250, tapMs: 400 } });
    const comboHealth = async () => (await get<Any>("/healthz", { "x-admin-token": "op-secret" })).body.lock.member.comboRfq as { mode: string; live: boolean; maxLegs: number; path?: string; checkedAt?: string | null; why?: string; desk?: Any };
    const untilCombo = async (ok: (h: Awaited<ReturnType<typeof comboHealth>>) => boolean) => {
      let h = await comboHealth();
      for (let i = 0; i < 200 && !ok(h); i += 1) {
        await new Promise((r) => setTimeout(r, 10));
        h = await comboHealth();
      }
      assert.ok(ok(h), `timed out: ${JSON.stringify(h)}`);
      return h;
    };
    const comboRow = (body: Any) => body.positions.find((p: Any) => p.event === "BOS / MIA / DET combo");
    const comboSent = (event: string) => venue.combo.received.filter(([e]) => e === event);
    const comboQuote = (ticker: string, ask: boolean) => get<Any>(`/api/shadow/quote?ticker=${ticker}&contracts=${ticker === COMBO ? 5 : 9}&venue=stx${ask ? "&ask=1" : ""}`);

    // The default is auto: unset (or anything that is not on or off, the retired "preview" included), the service finds out from the venue.
    assert.deepEqual([undefined, "", "auto", "AUTO", "1", "on", "0", "off", "false", "preview", "nonsense"].map((v) => worker.comboRfqModeOf(v)), ["auto", "auto", "auto", "auto", "on", "on", "off", "off", "off", "auto", "auto"]);
    const workerSrc = readFileSync(new URL("../scripts/eventShadowWorker.ts", import.meta.url), "utf8");
    assert.ok(/let memberComboRfq: ComboRfqMode = comboRfqModeOf\(process\.env\.MEMBER_APP_COMBO_RFQ\)/.test(workerSrc), "the mode is the env's, auto when unset");
    // Auto, and the exchange has no combos (the venue refuses the topic as unmatched): the first read of a member's live
    // combo joins once, in the background; the rows read as they always have, and it is not asked again inside the half hour
    venue.combo.joinRefusal = "unmatched topic";
    wireCombo("auto");
    assert.deepEqual(await comboHealth(), { mode: "auto", live: false, maxLegs: 5, path: "unknown", checkedAt: null });
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.deepEqual([comboRow(pos.body).ticker, comboRow(pos.body).reason, comboRow(pos.body).combo, pos.body.comboRfq, pos.body.comboRfqPending], [null, "parlay", undefined, undefined, true], "not known yet: shown, not offered, and the page is told the answer is on its way");
    let ch = await untilCombo((h) => h.path === "unavailable");
    assert.deepEqual([ch.live, ch.why, typeof ch.checkedAt], [false, "unmatched topic", "string"]);
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.deepEqual([comboRow(pos.body).ticker, pos.body.comboRfq, pos.body.comboRfqPending], [null, undefined, undefined], "the venue has no combos here: the ticket rides to settlement, as before, and the page is not told to read again");
    q = await comboQuote(COMBO, true);
    assert.deepEqual([q.status, q.body.code], [409, "parlay_unsupported"]);
    venue.combo.joinRefusal = null;
    const joinsSoFar = venue.combo.joins;
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([(await comboHealth()).path, venue.combo.joins], ["unavailable", joinsSoFar], "the venue is not asked again inside the half hour");
    // Auto, and the venue runs combos: the same one background join finds out, and from the next read every live combo
    // is offered. Nothing was switched on, and nothing was asked of any firm.
    wireCombo("auto");
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.deepEqual([comboRow(pos.body).ticker, pos.body.comboRfq, pos.body.comboRfqPending], [null, undefined, true], "the read that asks does not wait for the answer; it says one is coming");
    ch = await untilCombo((h) => h.path === "available");
    assert.deepEqual([ch.mode, ch.live, ch.why, ch.desk?.sockets], ["auto", true, undefined, 1]);
    assert.equal(venue.combo.received.length, 0, "the join was the answer: no request reached a firm");
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.deepEqual([comboRow(pos.body).ticker, comboRow(pos.body).combo, comboRow(pos.body).reason, comboRow(pos.body).legs.length, comboRow(pos.body).contracts, pos.body.comboRfq, pos.body.comboPart], [COMBO, true, "parlay", 3, 5, true, undefined], "offered, with no switch touched; still a combo on the page");
    assert.equal(pos.body.comboRfqPending, undefined, "answered: nothing left to wait for");
    // a read that may not ask opens nothing: the row says to tap
    q = await comboQuote(COMBO, false);
    assert.deepEqual([q.status, q.body.ok, q.body.code, q.body.combo, q.body.message, venue.combo.received.length], [200, false, "combo_idle", true, "Tap for STX's price.", 0]);
    // THE PRICE: the page's first look asks. One cash out request, for the whole ticket (the venue fixes the size); the firm
    // answers $1.50 for the 5, which the venue would place at 0.3000 a contract
    venue.combo.cashOutPerContract = "0.30";
    q = await comboQuote(COMBO, true);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual(venue.combo.received, [["cash_out", { market_id: "m-combo" }]], "the request names the ticket and nothing else");
    assert.deepEqual([q.body.ok, q.body.combo, q.body.route, q.body.rfq.amount, q.body.rfq.quantity, q.body.rfq.priceCents, q.body.rfq.legs, typeof q.body.rfq.expiresAtIso, typeof q.body.rfq.untilIso], [true, true, "member_sale", "1.5000", 5, 30, 3, "string", "string"]);
    const firstRfq = q.body.rfq.id as string;
    let T = q.body.quote.tiers;
    assert.deepEqual(Object.keys(T), ["tight"], "the whole ticket is the one shape");
    assert.deepEqual([q.body.quote.tier, T.tight.soldContracts, T.tight.keptContracts, T.tight.cashNowCents, T.tight.floorTotalCents, T.tight.capTotalCents, T.tight.sharePercent, T.tight.depthLimited], ["tight", 5, 0, 150, 150, 150, 100, false], "the whole ticket for $1.50, win or lose: nothing rides");
    assert.deepEqual([q.body.tails, q.body.rules, q.body.compared], [[], {}, null], "no league tails and no Kalshi comparison on a combo");
    assert.match(q.body.comboNote, /^Nothing rides after this lock: the cash is yours whatever the legs do\./);
    assert.deepEqual([q.body.sideName, q.body.eventTitle, q.body.eventTimeIso], ["3-leg combo", "BOS / MIA / DET combo", START], "the record settles after the last leg");
    // the request stays open and is read again: a page that polls costs the venue nothing, and sees the firm's price move
    q = await comboQuote(COMBO, false);
    assert.deepEqual([q.body.ok, q.body.rfq.id, venue.combo.received.length], [true, firstRfq, 1]);
    venue.combo.quote(firstRfq, "1.7500");
    await new Promise((r) => setTimeout(r, 30));
    q = await comboQuote(COMBO, true);
    assert.deepEqual([q.body.rfq.id, q.body.rfq.amount, q.body.quote.tiers.tight.cashNowCents, venue.combo.received.length], [firstRfq, "1.7500", 175, 1], "the better answer shows; asking again while a request is open opens no second one");
    // NO ANSWER YET is not a refusal: the row waits, and shows the price when a firm names one
    const COMBO2 = comboTickerOf("m-combo-wire");
    venue.combo.answers = false;
    q = await comboQuote(COMBO2, true);
    assert.deepEqual([q.status, q.body.ok, q.body.code, q.body.combo, typeof q.body.rfq.id, typeof q.body.rfq.untilIso], [200, false, "combo_waiting", true, "string", "string"], JSON.stringify(q.body));
    assert.match(q.body.message, /^Waiting on a price from STX\./);
    venue.combo.quote(q.body.rfq.id, "0.9495");
    await new Promise((r) => setTimeout(r, 30));
    q = await comboQuote(COMBO2, false);
    // $0.9495 for 9 is 0.1055 a contract: shown a cent down, never up; the cash is the price on the size with the fraction dropped
    assert.deepEqual([q.body.ok, q.body.rfq.priceCents, q.body.rfq.quantity, q.body.markCents, q.body.quote.tiers.tight.cashNowCents, q.body.live], [true, 10, 9, 11, 94, true], JSON.stringify(q.body));
    venue.combo.answers = true;
    // A TICKET WITH A LEG ALREADY WON is still live: the venue takes a cash out request after a leg is decided (its answer of
    // Nov 21 2026), so the row is offered, the firms are asked, and the lock takes their price like any other ticket's
    venue.markets["m-combo-one-in"] = { ...market("m-combo-one-in", "", "", START, [], []), rules: "combo", event_title: "", symbol: "MIA / DET combo", participants: [], legs: [{ market_id: "m-mia", result: "won" }, { market_id: "m-det" }] } as RawOutcomeMarket;
    venue.positions.push({ market_id: "m-combo-one-in", position: "6.00", average_open_premium: "0.30" });
    const ONE_IN = comboTickerOf("m-combo-one-in");
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    const oneIn = pos.body.positions.find((p: Any) => p.event === "MIA / DET combo");
    assert.deepEqual([oneIn.ticker, oneIn.combo, oneIn.legs.map((l: Any) => l.state)], [ONE_IN, true, ["won", "pending"]], "one leg in, one to play: offered");
    const asked = venue.combo.received.length;
    q = await get<Any>(`/api/shadow/quote?ticker=${ONE_IN}&contracts=6&venue=stx&ask=1&fresh=1`);
    assert.deepEqual([q.status, q.body.ok, q.body.combo, q.body.rfq.amount, q.body.rfq.quantity, q.body.quote.tiers.tight.cashNowCents, q.body.live], [200, true, true, "1.8000", 6, 180, false], JSON.stringify(q.body));
    assert.deepEqual(venue.combo.received.slice(asked), [["cash_out", { market_id: "m-combo-one-in" }]], "the firms were asked");
    const oneInLock = await post<Any>("/api/shadow/lock", { ticker: ONE_IN, contracts: 6, tier: "tight", venue: "stx", shown: { rfqId: q.body.rfq.id, amount: "1.8000", cashCents: 180 } });
    assert.deepEqual([oneInLock.status, oneInLock.body.ok, oneInLock.body.whole, oneInLock.body.memberSale.soldContracts, oneInLock.body.memberSale.keptContracts, oneInLock.body.memberSale.cashNowCents, oneInLock.body.memberSale.combo.legs], [200, true, true, 6, 0, 180, 2], JSON.stringify(oneInLock.body));
    venue.positions = venue.positions.filter((p) => p.market_id !== "m-combo-one-in");
    // a leg the venue has closed is another matter: it refuses the request, and the row says it is not pricing the ticket now
    venue.markets["m-combo-shut"] = { ...market("m-combo-shut", "", "", START, [], []), rules: "combo", event_title: "", symbol: "MIA / SAC combo", participants: [], legs: [{ market_id: "m-mia" }, { market_id: "m-det" }] } as RawOutcomeMarket;
    venue.positions.push({ market_id: "m-combo-shut", position: "3.00", average_open_premium: "0.30" });
    venue.comboShut.add("m-combo-shut");
    q = await get<Any>(`/api/shadow/quote?ticker=${comboTickerOf("m-combo-shut")}&contracts=3&venue=stx&ask=1&fresh=1`);
    assert.deepEqual([q.status, q.body.ok, q.body.code, q.body.message], [200, false, "combo_unavailable", "STX is not pricing this ticket right now. Try again in a moment."], JSON.stringify(q.body));
    venue.positions = venue.positions.filter((p) => p.market_id !== "m-combo-shut");

    // Off (MEMBER_APP_COMBO_RFQ=0): a combo row reads as it always has, no ticker, riding to settlement; its synthetic ticker is refused; the venue is never asked.
    wireCombo(false);
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    const comboOff = comboRow(pos.body);
    assert.deepEqual([comboOff.ticker, comboOff.reason, comboOff.combo, pos.body.comboRfq, pos.body.comboRfqPending], [null, "parlay", undefined, undefined, undefined], "off: the combo is shown, not offered");
    q = await comboQuote(COMBO, true);
    assert.deepEqual([q.status, q.body.code, (await comboHealth()).mode], [409, "parlay_unsupported", "off"]);
    // on (MEMBER_APP_COMBO_RFQ=1): offered without asking the venue first; a venue with no combos is said as "not yet" on the row
    wireCombo(true);
    venue.combo.dropSockets();
    await new Promise((r) => setTimeout(r, 30));
    venue.combo.joinRefusal = "unmatched topic";
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.deepEqual([comboRow(pos.body).ticker, pos.body.comboRfq], [COMBO, true]);
    q = await comboQuote(COMBO, true);
    assert.deepEqual([q.status, q.body.ok, q.body.code, q.body.message], [200, false, "combo_quotes_unavailable", "STX isn't running combos here yet."]);
    venue.combo.joinRefusal = null;

    // THE LOCK. What the page showed rides with the tap and is the least the lock takes. The firm's answer has fallen under
    // it: nothing is sent, the member is told, the ticket is untouched.
    venue.combo.received.length = 0;
    q = await comboQuote(COMBO, true);
    assert.deepEqual([q.body.ok, q.body.rfq.amount, q.body.quote.tiers.tight.cashNowCents], [true, "1.5000", 150]);
    const shownRfq = q.body.rfq.id as string;
    venue.combo.quote(shownRfq, "1.4000");
    await new Promise((r) => setTimeout(r, 30));
    const balBefore = Number(venue.balance);
    const ordersBefore = venue.orders.length;
    const movedLock = await post<Any>("/api/shadow/lock", { ticker: COMBO, contracts: 5, tier: "tight", venue: "stx", shown: { rfqId: shownRfq, amount: "1.5000", cashCents: 150 } });
    assert.deepEqual([movedLock.status, movedLock.body.ok, movedLock.body.code, movedLock.body.combo, movedLock.body.cashCents], [200, false, "price_moved", true, 140], JSON.stringify(movedLock.body));
    assert.deepEqual([comboSent("accept").length, venue.balance, venue.positions.find((p) => p.market_id === "m-combo")!.position, loadShadowPositions(ledger).some((p) => p.ticker === COMBO)], [0, balBefore.toFixed(2), "5.00", false], "nothing accepted, nothing moved, nothing written");
    // the firm's answer is back above what was shown: the tap accepts with the shown amount as the floor, and the venue binds
    // at the better answer. $1.60 for 5 is 0.3200 a contract. The venue places the member's order; the fills are the record.
    venue.combo.quote(shownRfq, "1.6000");
    await new Promise((r) => setTimeout(r, 30));
    const clk = await post<Any>("/api/shadow/lock", { ticker: COMBO, contracts: 5, tier: "balanced", venue: "stx", shown: { rfqId: shownRfq, amount: "1.5000", cashCents: 150 } });
    assert.equal(clk.status, 200, JSON.stringify(clk.body));
    assert.deepEqual(
      [clk.body.ok, clk.body.combo, clk.body.whole, clk.body.route, clk.body.tier, clk.body.memberSale.soldContracts, clk.body.memberSale.keptContracts, clk.body.memberSale.cashNowCents, clk.body.floorTotalCents, clk.body.capTotalCents, clk.body.partial, clk.body.memberSale.figuresFrom],
      [true, true, true, "member_sale", "tight", 5, 0, 160, 160, 160, false, "fills"],
      "the whole ticket for $1.60: the same win or lose, written from the venue's fills",
    );
    const acc = comboSent("accept")[0][1] as Any;
    assert.deepEqual([comboSent("accept").length, acc.rfq_id, acc.amount, /^[0-9a-f-]{36}$/.test(acc.quote_id)], [1, shownRfq, "1.5000", true], "one accept, on the request the page read, at the amount the member saw as its floor");
    assert.deepEqual([clk.body.memberSale.combo.rfqId, clk.body.memberSale.combo.quotedPriceCents, clk.body.memberSale.combo.quotedPrice, clk.body.memberSale.combo.amount, clk.body.memberSale.combo.legs], [shownRfq, 32, "0.3200", "1.6000", 3]);
    assert.deepEqual(clk.body.memberSale.venueFills, [{ price: "0.3200", filled: "5", tradeFee: "0.00" }]);
    assert.deepEqual([clk.body.compared.ok, clk.body.compared.reason, clk.body.tails], [false, "combo", []]);
    assert.match(clk.body.comboNote, /^Nothing rides after this lock/);
    assert.equal(venue.orders.length, ordersBefore, "no order was sent by this service: the venue placed the member's order at the bind");
    assert.equal(venue.balance, (balBefore + 1.6).toFixed(2), "the cash landed in the member's balance");
    assert.equal(venue.positions.find((p) => p.market_id === "m-combo")!.position, "0.00", "the ticket is gone from the member's holding");
    assert.deepEqual([clk.body.rule.venue, clk.body.rule.basis, typeof clk.body.rule.sha256], ["stx", "market", "string"], "the ticket's own text pinned, as the venue describes it");
    // the receipt and the history carry it; a second lock on the same ticket is refused; leave early has nothing to buy back from
    const crc = await get<Any>(`/api/shadow/receipt?ticker=${COMBO}`);
    assert.deepEqual([crc.status, crc.body.combo, crc.body.memberSale.soldContracts, crc.body.memberSale.keptContracts, crc.body.tails, typeof crc.body.comboNote, crc.body.memberSale.marketId], [200, true, 5, 0, [], "string", undefined]);
    const chist = await get<Any>("/api/shadow/member/history");
    assert.ok(chist.body.records.some((r: Any) => r.ticker === COMBO && r.status === "open" && r.memberSale?.combo?.legs === 3 && r.memberSale.keptContracts === 0), "the combo lock is on the member's history, marked as one, with nothing riding");
    const again2 = await post<Any>("/api/shadow/lock", { ticker: COMBO, contracts: 5, tier: "tight", venue: "stx" });
    assert.deepEqual([again2.status, again2.body.error], [409, "already_on_record"]);
    const cuq = await get<Any>(`/api/shadow/unwind/quote?ticker=${COMBO}`);
    assert.deepEqual([cuq.status, cuq.body.code], [409, "combo_no_buyback"]);
    const cun = await post<Any>("/api/shadow/unwind", { ticker: COMBO });
    assert.deepEqual([cun.status, cun.body.code], [409, "combo_no_buyback"]);
    // EACH WAY A TAP CAN FAIL AT THE VENUE, in words, the ticket untouched. A page that sent nothing of what it showed
    // (an older page) takes the answer the tap itself read.
    const wireHeld = () => venue.positions.find((p) => p.market_id === "m-combo-wire")!.position;
    venue.combo.acceptAs = "maker_refused";
    let failed = await post<Any>("/api/shadow/lock", { ticker: COMBO2, contracts: 9, tier: "wide", venue: "stx" });
    assert.deepEqual([failed.status, failed.body.ok, failed.body.code, failed.body.message, wireHeld()], [200, false, "combo_maker_refused", "The firm behind the price could not complete; nothing was locked. Ask again.", "9.00"], JSON.stringify(failed.body));
    venue.combo.acceptAs = "player_refused:nothing_to_sell";
    failed = await post<Any>("/api/shadow/lock", { ticker: COMBO2, contracts: 9, venue: "stx" });
    assert.deepEqual([failed.body.ok, failed.body.code, failed.body.message, wireHeld()], [false, "combo_not_booked", "STX shows nothing of this ticket free to lock; nothing was locked.", "9.00"]);
    venue.combo.acceptAs = "expired";
    failed = await post<Any>("/api/shadow/lock", { ticker: COMBO2, contracts: 9, venue: "stx" });
    assert.deepEqual([failed.body.ok, failed.body.code, wireHeld()], [false, "quote_lapsed", "9.00"]);
    // the venue places the order and nothing of it fills: what is left of it is cancelled, nothing is written
    venue.comboFill = "none";
    failed = await post<Any>("/api/shadow/lock", { ticker: COMBO2, contracts: 9, venue: "stx" });
    assert.deepEqual([failed.body.ok, failed.body.code, failed.body.message, wireHeld()], [false, "not_filled", "STX placed the order but nothing filled, and what was left of it was cancelled; nothing was locked.", "9.00"], JSON.stringify(failed.body));
    assert.equal(venue.book.get(failed.body.order.id)?.status, "cancelled", "nothing of the member's is left resting at the venue");
    venue.comboFill = "full";
    assert.equal(loadShadowPositions(ledger).some((p) => p.ticker === COMBO2), false, "none of those wrote a record");
    // the venue refuses the request itself: a leg has closed since the page read it
    venue.combo.refuseNext = "leg_not_quotable";
    failed = await post<Any>("/api/shadow/lock", { ticker: COMBO2, contracts: 9, venue: "stx" });
    assert.deepEqual([failed.body.ok, failed.body.code, failed.body.message], [false, "combo_unavailable", "STX is not pricing this ticket right now. Try again in a moment."], JSON.stringify(failed.body));
    // a ticket with a leg already missed, or every leg in, is not offered
    venue.markets["m-combo-missed"] = { ...market("m-combo-missed", "", "", START, [], []), rules: "combo", event_title: "", symbol: "UTA / POR combo", participants: [], legs: [{ market_id: "m-mil-over", result: "lost" }, { market_id: "m-det" }] } as RawOutcomeMarket;
    venue.positions.push({ market_id: "m-combo-missed", position: "4.00", average_open_premium: "0.25" });
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    const missed = pos.body.positions.find((p: Any) => p.event === "UTA / POR combo");
    assert.deepEqual([missed.ticker, missed.combo, missed.legs.map((l: Any) => l.state)], [null, undefined, ["lost", "pending"]], "a missed leg: shown as it always was, nothing to lock");
    assert.equal(pos.body.positions.some((p: Any) => p.event === "BOS / MIA / DET combo"), false, "the ticket locked whole is no longer a position");
    // IN PLAY, THE VENUE'S HOLD. An order on a combo is held by the in-play rules of its legs (the venue's answer of Nov 21
    // 2026): the quote names the longest hold among the legs that are on, and the order the venue places is left to rest
    // that long past the usual wait before what is left of it is cancelled. Here nothing fills: it is not taken back early.
    venue.markets["m-hold"] = { ...market("m-hold", "Chicago Bulls", "Toronto Raptors", START_LIVE, [["0.50", "100"]], [["0.52", "100"]]), event_status: "in_progress", in_play_delay_sec: 0.4 };
    venue.markets["m-combo-hold"] = { ...market("m-combo-hold", "", "", START_LIVE, [], []), rules: "combo", event_title: "", symbol: "CHI / DET combo", participants: [], legs: [{ market_id: "m-hold" }, { market_id: "m-det" }] } as RawOutcomeMarket;
    venue.positions.push({ market_id: "m-combo-hold", position: "4.00", average_open_premium: "0.20" });
    const HOLD = comboTickerOf("m-combo-hold");
    q = await get<Any>(`/api/shadow/quote?ticker=${HOLD}&contracts=4&venue=stx&ask=1&fresh=1`);
    assert.deepEqual([q.body.ok, q.body.live, q.body.inPlayDelaySec], [true, true, 0.4], JSON.stringify(q.body));
    venue.comboFill = "none";
    const heldAt = Date.now();
    const heldLock = await post<Any>("/api/shadow/lock", { ticker: HOLD, contracts: 4, venue: "stx" });
    const heldMs = Date.now() - heldAt;
    assert.deepEqual([heldLock.body.ok, heldLock.body.code, heldLock.body.message], [false, "not_filled", "STX held the order for its 0.4s in-play delay and nothing filled; what was left of it was cancelled and nothing was locked."], JSON.stringify(heldLock.body));
    assert.ok(heldMs >= 400, `the order rested through the venue's hold before it was cancelled (${heldMs} ms)`);
    assert.equal(venue.book.get(heldLock.body.order.id)?.status, "cancelled");
    venue.comboFill = "full";
    venue.positions = venue.positions.filter((p) => p.market_id !== "m-combo-hold");
    // settlement: the record settles after the last leg on the venue's own word for the ticket, the pinned text checked.
    // A ticket whose legs are on (in play) settles as soon as the venue says; here the venue says the ticket won.
    venue.markets["m-combo-live"] = { ...market("m-combo-live", "", "", START_LIVE, [], []), rules: "combo", event_title: "", symbol: "MIL / ORL combo", participants: [], description: "A combination settling into its ceiling only if every leg lands: Bucks Won, Magic Won.", legs: [{ market_id: "m-mil" }, { market_id: "m-mil-paused" }] } as RawOutcomeMarket;
    venue.positions.push({ market_id: "m-combo-live", position: "10.00", average_open_premium: "0.20" });
    const COMBO3 = comboTickerOf("m-combo-live");
    venue.combo.cashOutPerContract = "0.45";
    const ll = await post<Any>("/api/shadow/lock", { ticker: COMBO3, contracts: 10, venue: "stx" });
    assert.equal(ll.status, 200, JSON.stringify(ll.body));
    assert.deepEqual([ll.body.ok, ll.body.live, ll.body.inPlayDelaySec, ll.body.memberSale.soldContracts, ll.body.memberSale.cashNowCents, ll.body.eventTimeIso], [true, true, 5, 10, 450, START_LIVE], "legs in play: priced and locked, the legs' hold named, the record dated to the last leg's start");
    await worker.settleTick();
    let ledgerNow = loadShadowPositions(ledger);
    assert.equal(ledgerNow.find((p) => p.ticker === COMBO3)?.status, "open", "no word from the venue yet: the record waits");
    venue.markets["m-combo-live"] = { ...venue.markets["m-combo-live"], status: "settled", result: "won", settled_at: new Date().toISOString() };
    assert.equal(marketResultWord(venue.markets["m-combo-live"]), "yes");
    await worker.settleTick();
    ledgerNow = loadShadowPositions(ledger);
    const settledCombo = ledgerNow.find((p) => p.ticker === COMBO3)!;
    assert.deepEqual([settledCombo.status, settledCombo.result, settledCombo.ruleCheck?.unchanged], ["settled", "yes", true], "settled on the venue's word, the ticket's text unchanged since the pin");
    assert.equal(ledgerNow.find((p) => p.ticker === COMBO)?.status, "open", "the other combo's last leg is hours out: untouched");

    // THE WHOLE TICKET IS THE ONLY SHAPE. The venue has said its cash out is for the full amount and that no order may rest
    // on a combo market (Nov 21 2026), so there is no lock on part of a ticket and no setting for one: whatever shape the
    // page names, the quote is the one shape, and this service never sends an order of its own to a combo market.
    venue.markets["m-combo-kept"] = { ...market("m-combo-kept", "", "", START, [], []), rules: "combo", event_title: "", symbol: "BOS / DET combo", participants: [], legs: [{ market_id: "m-bos" }, { market_id: "m-det" }] } as RawOutcomeMarket;
    venue.positions.push({ market_id: "m-combo-kept", position: "10.00", average_open_premium: "0.20" });
    venue.combo.cashOutPerContract = "0.30";
    q = await get<Any>(`/api/shadow/quote?ticker=${comboTickerOf("m-combo-kept")}&contracts=10&venue=stx&ask=1&fresh=1`);
    assert.deepEqual([q.body.ok, q.body.rfq.mode, Object.keys(q.body.quote.tiers), q.body.quote.tiers.tight.soldContracts, q.body.quote.tiers.tight.keptContracts], [true, undefined, ["tight"], 10, 0]);
    assert.ok(!/MEMBER_APP_COMBO_PART|memberComboPart/.test(workerSrc), "no switch for a part of a ticket is left in the service");
    assert.deepEqual(venue.orders.filter((o) => String(o.market_id).startsWith("m-combo")), [], "every order on a combo was the venue's own placement at a bind: none was sent by this service");
    // the venue closes the socket: the request left open on that ticket ends with it
    venue.combo.dropSockets();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(venue.combo.openCount(), 0);
    // off again: the locked combo still reads as locked on the page (the record stands), the unlocked ones as they always have
    wireCombo(false);
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    assert.deepEqual([pos.body.positions.find((p: Any) => p.event === "BOS / DET combo").ticker, pos.body.comboRfq], [null, undefined]);
    // nothing of the member's grant rode anywhere but the handshake
    const healthText = JSON.stringify((await get<Any>("/healthz", { "x-admin-token": "op-secret" })).body);
    assert.ok(venue.combo.tokens.length > 0 && venue.combo.tokens.every((t) => !healthText.includes(t)), "the operator's view carries no token");
    worker.wireLockEngine({ ...comboEngine, memberInPlay: false, memberComboRfq: false });

    // FINER THAN A CENT. The venue's grid has four decimals. A book priced between cents is read digit by digit:
    // the cash shown and written is the exact total with the fraction of a cent dropped, a buy-back's cost the
    // exact total with it rounded up, the limit is the cent that still reaches the level, and the record carries
    // the venue's own fills as it wrote them.
    const FINE = "KXNBAGAME-26OCT14TORCLE-CLE";
    venue.fillMode = "full";
    venue.markets["m-cle"] = market("m-cle", "Cleveland Cavaliers", "Toronto Raptors", START, [["0.5350", "25"], ["0.5275", "40"]], [["0.5425", "100"]]);
    venue.positions.push({ market_id: "m-cle", position: "50.00", average_open_premium: "-0.4725" });
    markets.push(row(FINE, "Cleveland Cavaliers", START));
    pos = await get<Any>("/api/shadow/positions?fresh=1");
    const fineRow = pos.body.positions.find((p: Any) => p.ticker === FINE);
    // 50 x $0.4725 = $23.625 paid: the half cent goes up; the 53.5 cent bid is shown as 53
    assert.deepEqual([fineRow.contracts, fineRow.entryCents, fineRow.costCents, fineRow.payoutCents, fineRow.bidCents, fineRow.maxPrice, fineRow.maxPriceMicro], [50, 47, 2363, 5000, 53, 1, 1_000_000]);
    q = await get<Any>(`/api/shadow/quote?ticker=${FINE}&contracts=50&venue=stx`);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    const F = q.body.quote.tiers;
    assert.deepEqual(
      [F.wide, F.balanced, F.tight].map((x: Any) => [x.soldContracts, x.keptContracts, x.wantContracts, x.limitPriceCents, x.avgPriceCents, x.cashNowCents, x.floorTotalCents, x.capTotalCents]),
      [
        // 20 x 0.5350 = $10.70
        [20, 30, 20, 53, 53, 1070, 1070, 4070],
        // 25 x 0.5350 + 5 x 0.5275 = $16.0125
        [30, 20, 30, 52, 53, 1601, 1601, 3601],
        // 25 x 0.5350 + 15 x 0.5275 = $21.2875
        [40, 10, 40, 52, 53, 2128, 2128, 3128],
      ],
    );
    assert.deepEqual([q.body.member.bestBidCents, q.body.member.bidDepth], [53, 65]);
    const fineLock = await post<Any>("/api/shadow/lock", { ticker: FINE, contracts: 50, tier: "balanced", venue: "stx" });
    assert.equal(fineLock.status, 200, JSON.stringify(fineLock.body));
    const fs = fineLock.body.memberSale;
    assert.deepEqual([fs.soldContracts, fs.keptContracts, fs.requestedContracts, fs.limitPriceCents, fs.avgPriceCents, fs.cashNowCents, fs.floorTotalCents, fs.capTotalCents, fs.status, fs.figuresFrom], [30, 20, 30, 52, 53, 1601, 1601, 3601, "filled", "fills"]);
    assert.deepEqual(fs.venueFills, [{ price: "0.5350", filled: "25", tradeFee: "0.00" }, { price: "0.5275", filled: "5", tradeFee: "0.00" }], "the fills as the venue wrote them");
    assert.equal(fs.floorTotalCents + fs.keptContracts * 100, fs.capTotalCents);
    const fineSent = venue.orders.at(-1) as Any;
    assert.deepEqual([fineSent.action, fineSent.market_id, fineSent.price, fineSent.quantity], ["sell", "m-cle", "0.52", "30"], "the limit is the whole cent under the walked level, so the order still reaches it");
    const fineRec = loadShadowPositions(ledger).find((p) => p.ticker === FINE)!;
    assert.deepEqual([fineRec.memberSale?.cashNowCents, fineRec.memberSale?.capTotalCents, fineRec.memberSale?.figuresFrom, fineRec.memberSale?.venueFills?.length, fineRec.floorCents, fineRec.capCents], [1601, 3601, "fills", 2, 32, 72]);
    const finePub = (await get<Any>("/api/shadow", {})).body.open.find((p: Any) => p.ticker === FINE);
    assert.deepEqual([finePub.memberSale.cashNowCents, finePub.memberSale.figuresFrom, finePub.memberSale.venueFills], [1601, "fills", undefined], "the public record carries the summed figures, not the member's fills one by one");
    // leaving: 30 x 0.5425 = $16.275 to buy back, the half cent against the member; the limit a whole cent above the offer
    const fuq = await get<Any>(`/api/shadow/unwind/quote?ticker=${FINE}`);
    assert.equal(fuq.status, 200, JSON.stringify(fuq.body));
    assert.deepEqual([fuq.body.unwind.buyBack.wantContracts, fuq.body.unwind.buyBack.contracts, fuq.body.unwind.buyBack.limitPriceCents, fuq.body.unwind.buyBack.avgPriceCents, fuq.body.unwind.buyBack.costCents, fuq.body.unwind.protectedAtCloseCents, fuq.body.unwind.yesMidCents], [30, 30, 55, 55, 1628, 1601 - 1628, 54]);
    const fun = await post<Any>("/api/shadow/unwind", { ticker: FINE });
    assert.equal(fun.status, 200, JSON.stringify(fun.body));
    assert.deepEqual([fun.body.memberBuyBack.boughtContracts, fun.body.memberBuyBack.requestedContracts, fun.body.memberBuyBack.limitPriceCents, fun.body.memberBuyBack.avgPriceCents, fun.body.memberBuyBack.costCents, fun.body.memberBuyBack.figuresFrom, fun.body.unwind.protectedAtCloseCents], [30, 30, 55, 55, 1628, "fills", -27]);
    assert.deepEqual(fun.body.memberBuyBack.venueFills, [{ price: "0.5425", filled: "30", tradeFee: "0.00" }]);
    const fineBuy = venue.orders.at(-1) as Any;
    assert.deepEqual([fineBuy.action, fineBuy.price, fineBuy.quantity], ["buy", "0.55", "30"]);

    // A price finer than a cent on a combination. The firm answers $0.9495 for the 9: the venue places the order at
    // 0.1055 a contract, the cash is the fills' own total with the fraction of a cent dropped, and the record keeps the
    // venue's price digit for digit.
    worker.wireLockEngine({ ...comboEngine, memberInPlay: true, memberComboRfq: true, memberComboWaits: { quoteMs: 250, tapMs: 400 } });
    venue.combo.cashOutPerContract = "0.1055";
    q = await get<Any>(`/api/shadow/quote?ticker=${COMBO2}&contracts=9&venue=stx&ask=1&fresh=1`);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual([q.body.ok, q.body.rfq.amount, q.body.rfq.priceCents, q.body.rfq.quantity, q.body.markCents], [true, "0.9495", 10, 9, 11], "the price is shown a cent down, never up");
    // 9 x 0.1055 = $0.9495: 94 cents, the half cent dropped
    assert.deepEqual([q.body.quote.tiers.tight.soldContracts, q.body.quote.tiers.tight.limitPriceCents, q.body.quote.tiers.tight.cashNowCents, q.body.quote.tiers.tight.capTotalCents], [9, 10, 94, 94]);
    const fineCombo = await post<Any>("/api/shadow/lock", { ticker: COMBO2, contracts: 9, venue: "stx", shown: { rfqId: q.body.rfq.id, amount: q.body.rfq.amount, cashCents: 94 } });
    assert.equal(fineCombo.status, 200, JSON.stringify(fineCombo.body));
    const fc = fineCombo.body.memberSale;
    assert.deepEqual([fineCombo.body.ok, fc.soldContracts, fc.keptContracts, fc.limitPriceCents, fc.avgPriceCents, fc.cashNowCents, fc.capTotalCents, fc.combo.quotedPriceCents, fc.combo.quotedPrice, fc.combo.amount, fc.figuresFrom], [true, 9, 0, 10, 10, 94, 94, 10, "0.1055", "0.9495", "fills"]);
    assert.deepEqual(fc.venueFills, [{ price: "0.1055", filled: "9", tradeFee: "0.00" }]);
    assert.equal(venue.positions.find((p) => p.market_id === "m-combo-wire")!.position, "0.00", "the venue bound at the firm's answer and the order filled");
    {
      // ---- BUILDING A COMBINATION on the Games tab: the member picks sides and names a stake, the venue's firms answer
      // with what they put up against it, and the tap takes the price shown or better. Only with the buy ticket on and
      // combos live at the venue.
      const SAC = "KXNBAGAME-26OCT14GSWSAC-SAC";
      const GSW = "KXNBAGAME-26OCT14GSWSAC-GSW";
      for (const id of ["m-mia", "m-det", "m-sac"]) Object.assign(venue.markets[id], { status: "open", trading: true, event_status: "scheduled" });
      // the other side of the Kings' game (the venue has listed it all along; here it joins our list)
      markets.push(row(GSW, "Golden State Warriors", START));
      venue.balance = "250.00";
      venue.comboFill = "full";
      venue.combo.acceptAs = "bind";
      const buysPath = join(dir, "member-buys.jsonl");
      const buyLines = () => (existsSync(buysPath) ? readFileSync(buysPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Any) : []);
      const frames = (event: string) => venue.combo.received.filter(([e]) => e === event).map(([, p]) => p as Any);
      const buildWaits = { quoteMs: 250, tapMs: 400, buyMs: 250 };
      // the buy ticket off: no combo on the Games list and no route, whatever the venue runs
      worker.wireLockEngine({ ...comboEngine, memberInPlay: false, memberComboRfq: true, memberComboWaits: buildWaits });
      let gl = await get<Any>("/api/shadow/member/games");
      assert.deepEqual([gl.status, gl.body.combo], [200, undefined]);
      let cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 500 });
      assert.deepEqual([cq.status, cq.body.code, cq.body.message], [404, "combo_off", "Combos are not switched on here; build one on STX and it lands in your portfolio."]);
      // the buy ticket on, combos off at the venue: the same
      worker.wireLockEngine({ ...comboEngine, memberBuy: { on: true, maxOrderCents: 10_000, notes: [] }, memberComboRfq: false });
      gl = await get<Any>("/api/shadow/member/games");
      assert.deepEqual([gl.body.buy.on, gl.body.combo], [true, undefined]);
      assert.equal((await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 500 })).status, 404);
      // both on: the Games list says a combo can be built, and of how many picks
      worker.wireLockEngine({ ...comboEngine, memberComboRfq: true });
      gl = await get<Any>("/api/shadow/member/games");
      assert.deepEqual(gl.body.combo, { on: true, minLegs: 2, maxLegs: 5 });
      const asked0 = frames("request_quote").length;
      const placed0 = venue.book.size;
      // refused before the venue is asked: one pick, the same pick twice, two sides of one game, a side not on the list, a stake outside the bounds or over the balance
      for (const [legs, stakeCents, status, code, message] of [
        [[SAC], 500, 200, "combo_legs", "A combo takes 2 to 5 picks, each a different game."],
        [[SAC, SAC], 500, 200, "combo_legs", "A combo takes 2 to 5 picks, each a different game."],
        [[SAC, GSW], 500, 200, "combo_legs", "Two of those picks are the same game; one pick per game."],
        [[SAC, "KXNBAGAME-NOPE"], 500, 200, "combo_leg_closed", "One of those picks is no longer on the Games list. Take it out and ask again."],
        [[SAC, SOON], 500, 200, "combo_leg_closed", "One of those picks is no longer on the Games list. Take it out and ask again."],
        [[SAC, TICKER2], 50, 200, "too_small", "The least one order can be here is $1."],
        [[SAC, TICKER2], 20_000, 200, "over_cap", "The most one order can be here is $100."],
        [[SAC, TICKER2], 5.5, 400, "bad_request", "The amount has to be whole cents."],
        ["SAC", 500, 400, "bad_request", "legs is required: the tickers picked"],
      ] as Array<[unknown, number, number, string, string]>) {
        const r = await post<Any>("/api/shadow/member/combo/quote", { legs, stakeCents });
        assert.deepEqual([r.status, r.body.ok, r.body.code, r.body.message], [status, false, code, message], JSON.stringify(legs));
      }
      // HOW MANY PICKS is a setting (MEMBER_APP_COMBO_MAX_LEGS; 5 unless set, never over 20): the venue takes 5 today and has
      // said 20 is coming. Under the setting the Games list and the refusal name it; nothing is asked of the venue.
      worker.wireLockEngine({ ...comboEngine, memberComboMaxLegs: 2 });
      gl = await get<Any>("/api/shadow/member/games");
      assert.deepEqual(gl.body.combo, { on: true, minLegs: 2, maxLegs: 2 });
      let many = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2, TICKER3], stakeCents: 500 });
      assert.deepEqual([many.status, many.body.code, many.body.message, frames("request_quote").length], [200, "combo_legs", "A combo takes 2 picks, each a different game.", asked0]);
      // set above what the venue takes: the venue refuses the request, and the member is told in its terms, not ours
      worker.wireLockEngine({ ...comboEngine, memberComboMaxLegs: 20 });
      assert.equal((await get<Any>("/healthz", { "x-admin-token": "op-secret" })).body.lock.member.comboRfq.maxLegs, 20);
      venue.combo.maxLegs = 2;
      many = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2, TICKER3], stakeCents: 500 });
      assert.deepEqual([many.status, many.body.ok, many.body.code, many.body.message], [200, false, "combo_legs", "STX is not taking a combo of that many picks yet. Take one out and ask again."], JSON.stringify(many.body));
      assert.equal(venue.book.size, placed0, "nothing placed");
      venue.combo.maxLegs = 5;
      venue.combo.received.length = 0;
      // a setting that is not a whole number from 2 to 20 is today's 5
      worker.wireLockEngine({ ...comboEngine, memberComboMaxLegs: 40 });
      assert.deepEqual((await get<Any>("/api/shadow/member/games")).body.combo, { on: true, minLegs: 2, maxLegs: 5 });
      venue.balance = "3.00";
      await get<Any>("/api/shadow/member/account?fresh=1");
      cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 500 });
      assert.deepEqual([cq.body.code, cq.body.message, cq.body.availableCents], ["insufficient_balance", "Your STX balance has $3 available; this combo costs up to $5.", 300]);
      venue.balance = "250.00";
      await get<Any>("/api/shadow/member/account?fresh=1");
      assert.equal(frames("request_quote").length, asked0, "none of those reached a firm");

      // ASKED. $5 on the Kings and the Heat: the firm puts up $10, so the order would be at 5/15 = 0.3334 (up to the
      // venue's tick), 14 contracts, $4.67 at most, and $14 if both win.
      cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 500 });
      assert.equal(cq.status, 200, JSON.stringify(cq.body));
      const first = cq.body.combo;
      assert.deepEqual([cq.body.ok, first.stakeCents, first.availableCents, first.picks.map((x: Any) => [x.ticker, x.side, x.league])], [true, 500, 25_000, [[SAC, "Sacramento Kings", "nba"], [TICKER2, "Miami Heat", "nba"]]]);
      assert.deepEqual([first.best.amount, first.best.price, first.best.contracts, first.best.maxCostCents, first.best.payoutCents], ["10.0000", "0.3334", 14, 467, 1400]);
      assert.ok(Date.parse(first.untilIso) > Date.now() + 240_000 && Date.parse(first.best.expiresAtIso) > Date.now(), "the request lives five minutes; the answer says when it runs out");
      assert.deepEqual(frames("request_quote").at(-1), { legs: [{ market_id: "m-sac", outcome: "won" }, { market_id: "m-mia", outcome: "won" }], amount: "5.00" }, "the venue is asked for each pick to win, at the stake to the cent");
      assert.equal(venue.book.size, placed0, "nothing is placed by asking");
      // read again as it stands; an id that is not this member's request reads as lapsed
      let rq = await get<Any>(`/api/shadow/member/combo/quote?rfq=${first.rfqId}`);
      assert.deepEqual([rq.status, rq.body.ok, rq.body.combo.rfqId, rq.body.combo.best.amount, rq.body.combo.picks.length], [200, true, first.rfqId, "10.0000", 2]);
      rq = await get<Any>("/api/shadow/member/combo/quote?rfq=00000000-0000-4000-8000-000000000000");
      assert.deepEqual([rq.status, rq.body.ok, rq.body.code, rq.body.message], [200, false, "quote_lapsed", "STX's price lapsed. Ask again."]);
      assert.equal((await get<Any>("/api/shadow/member/combo/quote?rfq=nope")).body.code, "quote_lapsed");

      // the slip changes: a third pick. The request before it is let go at the venue, so one build is open per member.
      cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2, TICKER3], stakeCents: 500 });
      assert.equal(cq.status, 200, JSON.stringify(cq.body));
      const second = cq.body.combo;
      assert.deepEqual([second.picks.length, second.best.amount, frames("cancel").at(-1)], [3, "10.0000", { rfq_id: first.rfqId }]);
      assert.equal((await get<Any>(`/api/shadow/member/combo/quote?rfq=${first.rfqId}`)).body.code, "quote_lapsed");
      assert.equal(venue.combo.openCount(), 1);

      // THE TAP. The amount the member saw is the floor: a tap that names more than the firm's best sends nothing and
      // answers with the price now.
      const accepts0 = frames("accept").length;
      const linesBefore = buyLines().length;
      let cb = await post<Any>("/api/shadow/member/combo/buy", { rfqId: second.rfqId, amount: "12.00" });
      assert.deepEqual([cb.status, cb.body.ok, cb.body.code, cb.body.message, cb.body.build.best.amount, frames("accept").length], [200, false, "price_moved", "STX's price moved since it was shown; nothing was sent. Here is the price now.", "10.0000", accepts0]);
      for (const bad of [{ rfqId: "nope", amount: "10.00" }, { rfqId: second.rfqId, amount: 10 }, { rfqId: second.rfqId }]) assert.deepEqual([(await post<Any>("/api/shadow/member/combo/buy", bad)).status], [400], JSON.stringify(bad));
      // the firm improves to $11 while the slip is open: the tap on the $10 the member saw binds at the better answer.
      // 5/16 = 0.3125, 16 contracts, $5.00, and $16 if all three win.
      venue.combo.quote(second.rfqId, "11.0000");
      await new Promise((r) => setTimeout(r, 40));
      cb = await post<Any>("/api/shadow/member/combo/buy", { rfqId: second.rfqId, amount: "10.0000" });
      assert.equal(cb.status, 200, JSON.stringify(cb.body));
      const bought = cb.body.buy;
      assert.deepEqual([cb.body.ok, cb.body.combo, cb.body.recorded, cb.body.partial, bought.side, bought.event, bought.picks, bought.league], [true, true, true, false, "3-leg combo", "Sacramento Kings + Miami Heat + Detroit Pistons", ["Sacramento Kings", "Miami Heat", "Detroit Pistons"], "combo"]);
      assert.deepEqual([bought.boughtContracts, bought.requestedContracts, bought.price, bought.avgPriceCents, bought.costCents, bought.payoutCents, bought.spendCents], [16, 16, "0.3125", 32, 500, 1600, 500]);
      assert.deepEqual([frames("accept").length, frames("accept").at(-1)!.rfq_id, frames("accept").at(-1)!.amount], [accepts0 + 1, second.rfqId, "10.0000"], "one accept, at the floor the member saw");
      assert.match(String(cb.body.ticker), /^STXCOMBO-M-BUILT-\d+$/i);
      // the venue made the combo's market and the member holds it; the balance paid for it
      const builtId = Object.keys(venue.markets).find((id) => id.startsWith("m-built-"))!;
      assert.deepEqual([venue.positions.find((p) => p.market_id === builtId)?.position, venue.balance], ["16.00", "245.00"]);
      // one line, written from the venue's fills: the picks, the request, the firm's amount that bound, the order's own price
      const line = buyLines().at(-1)!;
      assert.equal(buyLines().length, linesBefore + 1);
      assert.deepEqual([line.type, line.ticker, line.league, line.side, line.marketId, line.spendCents, line.boughtContracts, line.costCents, line.payoutCents, line.limitPriceCents, line.figuresFrom, line.clientOrderId], ["member_buy", cb.body.ticker, "combo", "3-leg combo", builtId, 500, 16, 500, 1600, 32, "fills", second.rfqId]);
      assert.deepEqual([line.combo.rfqId, line.combo.amount, line.combo.price, line.combo.picks.map((x: Any) => x.ticker)], [second.rfqId, "11.0000", "0.3125", [SAC, TICKER2, TICKER3]]);
      assert.deepEqual(line.venueFills, [{ price: "0.3125", filled: "16", tradeFee: "0.00" }]);
      // it is on Portfolio as a ticket with its Lock in line, and on History as a combo with its picks
      const after = await get<Any>("/api/shadow/positions?venue=stx&fresh=1");
      const builtRow = after.body.positions.find((p: Any) => p.ticker === cb.body.ticker);
      assert.deepEqual([builtRow?.contracts, builtRow?.combo, builtRow?.reason, builtRow?.legs?.length], [16, true, "parlay", 3], JSON.stringify(after.body.positions.map((p: Any) => p.ticker)));
      const hist = await get<Any>("/api/shadow/member/history");
      assert.deepEqual([hist.body.buys[0].ticker, hist.body.buys[0].picks, hist.body.buys[0].contracts, hist.body.buys[0].costCents, hist.body.buys[0].payoutCents], [cb.body.ticker, ["Sacramento Kings", "Miami Heat", "Detroit Pistons"], 16, 500, 1600]);
      // and it locks like any combo the member holds: the whole ticket at the firms' cash out answer, named on the record by its picks
      venue.combo.cashOutPerContract = "0.3500";
      const bq = await get<Any>(`/api/shadow/quote?ticker=${cb.body.ticker}&contracts=16&venue=stx&ask=1&fresh=1`);
      assert.deepEqual([bq.status, bq.body.ok, bq.body.rfq?.amount, bq.body.quote?.tiers.tight.cashNowCents], [200, true, "5.6000", 560], JSON.stringify(bq.body).slice(0, 300));
      const bl = await post<Any>("/api/shadow/lock", { ticker: cb.body.ticker, contracts: 16, venue: "stx", shown: { rfqId: bq.body.rfq.id, amount: bq.body.rfq.amount, cashCents: 560 } });
      assert.deepEqual([bl.status, bl.body.ok, bl.body.whole, bl.body.memberSale?.cashNowCents, bl.body.memberSale?.keptContracts], [200, true, true, 560, 0], JSON.stringify(bl.body).slice(0, 300));
      const lockedLine = (await get<Any>("/api/shadow/member/history")).body.records.find((r: Any) => r.ticker === cb.body.ticker);
      assert.deepEqual([lockedLine?.event, lockedLine?.side], ["Sacramento Kings + Miami Heat + Detroit Pistons", "3-leg combo"]);
      // a second tap on the same request: it was taken, nothing more is placed
      const accepts1 = frames("accept").length;
      cb = await post<Any>("/api/shadow/member/combo/buy", { rfqId: second.rfqId, amount: "10.0000" });
      assert.deepEqual([cb.body.ok, cb.body.code, cb.body.message, frames("accept").length], [false, "quote_lapsed", "STX's price lapsed; nothing was bought. Ask again.", accepts1]);

      // WHAT CAN GO WRONG AT THE VENUE, each in words and none of them a line: no firm answers; the balance does not
      // cover it at the bind; the firm backs out; the order is placed and nothing fills; a pick closes between the list and the ask.
      venue.combo.answers = false;
      cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 1000 });
      assert.deepEqual([cq.body.ok, cq.body.combo.best, cq.body.combo.picks.length], [true, null, 2], "no answer yet is not a refusal: the slip keeps asking");
      cb = await post<Any>("/api/shadow/member/combo/buy", { rfqId: cq.body.combo.rfqId, amount: "20.00" });
      assert.deepEqual([cb.body.ok, cb.body.code, cb.body.message, cb.body.build.best], [false, "combo_waiting", "The firms on STX have no price standing right now; nothing was bought. A new one shows here when they answer.", null]);
      // the member clears the slip: the request is let go at the venue
      const cx = await post<Any>("/api/shadow/member/combo/cancel", { rfqId: cq.body.combo.rfqId });
      assert.deepEqual([cx.status, cx.body.ok, frames("cancel").at(-1), venue.combo.openCount()], [200, true, { rfq_id: cq.body.combo.rfqId }, 0]);
      venue.combo.answers = true;
      for (const [how, code, message] of [
        ["player_refused:insufficient_assets", "insufficient_balance", "Your STX balance does not cover it; nothing was bought."],
        ["maker_refused", "combo_maker_refused", "The firm behind the price could not complete; nothing was bought. Ask again."],
        ["price_moved", "price_moved", "STX's price moved before the tap reached it; nothing was bought. The new price is on the ticket."],
      ] as Array<[string, string, string]>) {
        cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 1000 });
        assert.equal(cq.body.combo.best.amount, "20.0000", how);
        venue.combo.acceptAs = how;
        cb = await post<Any>("/api/shadow/member/combo/buy", { rfqId: cq.body.combo.rfqId, amount: cq.body.combo.best.amount });
        assert.deepEqual([cb.status, cb.body.ok, cb.body.code, cb.body.message], [200, false, code, message], how);
        // a moved price leaves the request open and the answer carries it; the others ended it
        assert.equal(Boolean(cb.body.build), how === "price_moved", how);
      }
      venue.comboFill = "none";
      cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 1000 });
      cb = await post<Any>("/api/shadow/member/combo/buy", { rfqId: cq.body.combo.rfqId, amount: cq.body.combo.best.amount });
      assert.deepEqual([cb.body.ok, cb.body.code, cb.body.message, cb.body.order.status], [false, "not_filled", "STX placed the order but nothing filled, and what was left of it was cancelled; nothing was bought.", "cancelled"]);
      venue.comboFill = "full";
      venue.markets["m-mia"].trading = false;
      cq = await post<Any>("/api/shadow/member/combo/quote", { legs: [SAC, TICKER2], stakeCents: 1000 });
      assert.deepEqual([cq.body.ok, cq.body.code, cq.body.message], [false, "combo_leg_closed", "STX is not taking one of those picks in a combo right now. Take it out and ask again."]);
      venue.markets["m-mia"].trading = true;
      assert.equal(buyLines().length, linesBefore + 1, "none of those wrote a line");
      // the operator's totals count the combo with the buys, under its own league
      const bh = await get<Any>("/api/shadow/member/buys", { "x-admin-token": "op-secret" });
      assert.deepEqual((bh.body.totals ?? bh.body).byLeague.find((l: Any) => l.league === "combo"), { league: "combo", orders: 1, contracts: 16, costCents: 500 }, JSON.stringify(bh.body).slice(0, 400));
      // the page: the switch, a side's button as a pick, the slip at the foot, and a combo's line on History
      const buildHtml = await (await fetch(`${base}/app`, { headers: ck })).text();
      assert.ok(buildHtml.includes("const comboCfg = () => (buyCfg() && S.games.combo && S.games.combo.on ? S.games.combo : null);") && buildHtml.includes(`'<button type="button" data-m="single" aria-pressed="' + !CM + '">Single</button><button type="button" data-m="combo" aria-pressed="' + CM + '">Combo</button>'`), "the switch shows only where a combo can be built");
      assert.ok(buildHtml.includes(`api("/api/shadow/member/combo/quote", "POST", { legs: CB.picks.map((p) => p.ticker), stakeCents: CB.spend })`) && buildHtml.includes(`api("/api/shadow/member/combo/buy", "POST", Object.assign({ rfqId: q.rfqId, amount: q.best.amount }, rule ? { rule: rule } : {}))`) && buildHtml.includes(`api("/api/shadow/member/combo/cancel", "POST", { rfqId: q.rfqId })`), "the slip asks, takes the amount shown, and lets a changed slip go");
      assert.ok(buildHtml.includes(`'<div class="ael-lr ael-last ael-hero"><span class="ael-l">Pays if all ' + n + " win</span><b>" + usd(b.payoutCents) + "</b></div>"`) && buildHtml.includes(`"Buy combo · " + usd(b.maxCostCents)`) && buildHtml.includes("This price or better, or nothing is bought."), "what it pays and the most it costs, before the tap");
      assert.ok(buildHtml.includes(`esc(b.picks.length + "-leg Combo")`), "History names a combo bought here by its picks");
      // the terms gate is the lock's and the buy's: a member of the hosted page who has not accepted the version in force asks no firm
      const asked1 = frames("request_quote").length;
      worker.wireLockEngine({ ...comboEngine, terms: { required: true, terms: { version: "2026-12-01", url: "https://atticustrade.example/terms" }, notes: [] } });
      const tg = await fetch(`${base}/api/shadow/member/combo/quote`, { method: "POST", headers: pageHeaders, body: JSON.stringify({ legs: [SAC, TICKER2], stakeCents: 500 }) });
      const tgBody = (await tg.json()) as Any;
      assert.deepEqual([tg.status, tgBody.ok, tgBody.code, tgBody.message, frames("request_quote").length], [200, false, "terms_not_accepted", "Read and accept the terms on Portfolio to buy here.", asked1]);
      // and a POST without the page's own header (a form on another site) is not the member's tap
      const xs = await fetch(`${base}/api/shadow/member/combo/buy`, { method: "POST", headers: { ...ck, "content-type": "application/json" }, body: JSON.stringify({ rfqId: second.rfqId, amount: "10.00" }) });
      assert.ok(xs.status === 401 || xs.status === 403, String(xs.status));
      worker.wireLockEngine({ ...comboEngine, terms: { required: false, terms: null, notes: [] }, memberBuy: { on: false, maxOrderCents: 10_000, notes: [] } });
    }
    worker.wireLockEngine({ ...comboEngine, memberInPlay: false, memberComboRfq: false });
  } finally {
    worker.server.close();
    venue.close();
    worker.wireLockEngine({ quoteOne: (async () => ({ ok: false, code: "not_offered", detail: "test" })) as never, listGameMarkets: async () => [], venueClient: null, memberSessions: null });
  }
});
