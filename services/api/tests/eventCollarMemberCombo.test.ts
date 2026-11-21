/**
 * The member venue's combo negotiation (memberCombo.ts): the arithmetic of a bind, on the venue's
 * own published examples, and the desk against a stand-in socket that speaks the venue's wire
 * (eventCollarComboStandIn.ts): the handshake on the member's token, the join, a buy request and
 * a cash out, the best amount as it is pushed, the accept and each way it can end, a request that
 * ends when its socket closes, and a token with too little left rotated before a request is opened.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { attachComboStandIn, type ComboStandInHooks } from "./eventCollarComboStandIn";
import { COMBO_TOKEN_MIN_LEFT_MS, ComboDesk, ComboError, comboMaxLegsOf, comboBuyTerms, comboCashOutTerms, comboPriceString, comboSocketUrl, comboTickMicroOf, isMoneyString, isRfqId } from "../src/eventCollar/crossVenue/memberCombo";
import type { MemberSessions } from "../src/eventCollar/crossVenue/memberApp";

test("combo arithmetic: a buy prices up to the tick and sizes down to a whole contract, a cash out prices down to the tick; the venue's own examples; whole integers throughout", () => {
  // the venue's example: $5 against an answer of $10 is 0.3334 for 14 contracts, $4.6676 at risk
  assert.deepEqual(comboBuyTerms(500, 10_000_000), { priceMicro: 333_400, contracts: 14, maxCostCents: 467, payoutCents: 1400 });
  // and a cash out of $4.20 for 14 is 0.3000
  assert.deepEqual(comboCashOutTerms(4_200_000, 14), { priceMicro: 300_000, contracts: 14, cashCents: 420 });
  // an amount that does not divide: the price goes down to the tick, so the cash is never over the answer
  assert.deepEqual(comboCashOutTerms(1_000_000, 3), { priceMicro: 333_300, contracts: 3, cashCents: 99 });
  // the order's cost is never over the stake
  for (const [stake, amount] of [[500, 10_000_000], [1234, 7_654_321], [100, 99_000_000], [10_000, 1]] as const) {
    const t = comboBuyTerms(stake, amount);
    if (t) assert.ok(t.maxCostCents <= stake && t.contracts >= 1 && t.priceMicro % 100 === 0, `${stake}/${amount}`);
  }
  // a coarser tick, and a ceiling other than $1
  assert.deepEqual(comboBuyTerms(500, 10_000_000, 1_000_000, 10_000), { priceMicro: 340_000, contracts: 14, maxCostCents: 476, payoutCents: 1400 });
  assert.equal(comboBuyTerms(500, 10_000_000, 2_000_000)?.priceMicro, 666_700);
  // nothing that cannot be placed: less than one contract, a price at nothing or at the ceiling, a number that is not one
  assert.equal(comboBuyTerms(50, 1), null, "priced at the ceiling");
  assert.equal(comboBuyTerms(0, 10_000_000), null);
  assert.equal(comboBuyTerms(500, -1), null);
  assert.equal(comboBuyTerms(500.5, 10), null);
  assert.equal(comboCashOutTerms(50, 14), null, "under a tick each");
  assert.equal(comboCashOutTerms(14_000_000, 14), null, "at the ceiling");
  assert.equal(comboCashOutTerms(4_200_000, 0), null);
  assert.equal(comboPriceString(333_400), "0.3334");
  assert.equal(comboPriceString(999_900), "0.9999");
  assert.equal(comboPriceString(1_000_000), "1.0000");
  assert.equal(comboTickMicroOf({ tick_size: "0.01" }), 10_000);
  assert.equal(comboTickMicroOf({}), 100);
  assert.equal(comboTickMicroOf({ tick_size: "nope" }), 100);
  assert.equal(comboSocketUrl("https://api.venue.test/"), "wss://api.venue.test/socket/websocket?vsn=2.0.0");
  assert.equal(comboSocketUrl("http://127.0.0.1:9"), "ws://127.0.0.1:9/socket/websocket?vsn=2.0.0");
  assert.deepEqual(["4.2000", "10", "0.5", "", "1e3", "-1", " 1", "1.", "abc"].map(isMoneyString), [true, true, true, false, false, false, false, false, false]);
  assert.deepEqual([isRfqId("0b0f1c1e-7a46-4f43-9a2b-0d6c3a0f2f11"), isRfqId("rfq-1"), isRfqId(null)], [true, false, false]);
});

interface Rig {
  desk: ComboDesk;
  stand: ReturnType<typeof attachComboStandIn>;
  hooks: ComboStandInHooks & { holdings: Record<string, number>; decided: Set<string>; closedLegs: Set<string>; balance: number; binds: Array<Record<string, unknown>>; refuseBind: string | null };
  sessions: { token: string; valid: Set<string>; forced: number; userId: string | null; connected: boolean; profileReads: number; leftMs: number | null; refuseRotation: boolean };
  close(): void;
}

async function rig(opts: ConstructorParameters<typeof ComboDesk>[1] = {}): Promise<Rig> {
  const server = createServer((_req, res) => res.writeHead(404).end());
  const s = { token: "tok-1", valid: new Set(["tok-1"]), forced: 0, userId: "u1" as string | null, connected: true, profileReads: 0, leftMs: 3_600_000 as number | null, refuseRotation: false };
  const hooks: Rig["hooks"] = {
    userId: "u1",
    holdings: { "m-combo": 14 },
    decided: new Set(),
    closedLegs: new Set(),
    balance: 100_000,
    binds: [],
    refuseBind: null,
    tokenOk: (t) => s.valid.has(t),
    holding: (id) => hooks.holdings[id] ?? null,
    legOpen: (id) => !hooks.closedLegs.has(id),
    legDecided: (id) => hooks.decided.has(id),
    balanceCents: () => hooks.balance,
    bind: (o) => {
      if (hooks.refuseBind) return hooks.refuseBind;
      hooks.binds.push(o);
      return { orderId: `ord-${hooks.binds.length}`, marketId: o.marketId ?? "m-new-combo" };
    },
  };
  const stand = attachComboStandIn(server, hooks);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sessions = {
    cfg: { host },
    state: () => (s.connected ? { connected: true, userId: s.userId } : { connected: false, reason: "not_connected" }),
    refreshProfile: async () => {
      s.profileReads += 1;
      s.userId = "u1";
    },
    accessToken: async (_m: string, force = false) => {
      if (force) {
        if (s.refuseRotation) throw new Error("the venue refused the rotation");
        s.forced += 1;
        // a rotation retires the token before it, as the venue does, and the new one has its hour
        s.valid.delete(s.token);
        s.token = `tok-${s.forced + 1}`;
        s.valid.add(s.token);
        s.leftMs = 3_600_000;
      }
      return s.token;
    },
    accessTokenLeftMs: () => s.leftMs,
  } as unknown as MemberSessions;
  const desk = new ComboDesk(sessions, { replyMs: 400, acceptMs: 600, connectMs: 1000, ...opts });
  return {
    desk,
    stand,
    hooks,
    sessions: s,
    close: () => {
      desk.close();
      stand.close();
      server.close();
    },
  };
}

const LEGS = [
  { marketId: "m-bos", outcome: "won" as const },
  { marketId: "m-mia", outcome: "won" as const },
];
const refusal = async (p: Promise<unknown>): Promise<ComboError> => {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof ComboError, `a ComboError, got ${String(err)}`);
    return err;
  }
  throw new Error("expected a refusal");
};

test("combo desk: the socket opens on the member's token, a cash out is asked, answered, accepted at the shown amount as a floor, and the reply is what was placed", async () => {
  const R = await rig();
  try {
    const r = await R.desk.cashOut("m1", "m-combo");
    assert.deepEqual([r.side, r.marketId, r.contracts, r.best, r.ended], ["sell", "m-combo", 14, null, null]);
    assert.ok(isRfqId(r.rfqId));
    assert.deepEqual([R.stand.handshakes, R.stand.joins, R.stand.tokens], [1, 1, ["tok-1"]]);
    assert.deepEqual(R.stand.received, [["cash_out", { market_id: "m-combo" }]]);
    // the firm's answer arrives as a push; the wait returns as soon as it does
    const best = await R.desk.waitBest("m1", r.rfqId, 2000);
    assert.deepEqual([best?.amount, best?.amountMicro], ["4.2000", 4_200_000]);
    assert.equal(R.desk.liveBest(r)?.amount, "4.2000");
    assert.deepEqual(R.desk.openRequests("m1", "sell", "m-combo").map((x) => x.rfqId), [r.rfqId]);
    assert.deepEqual(R.desk.openRequests("m1", "buy"), []);
    // a better answer replaces it; the floor the member accepts at is the one they were shown
    R.stand.quote(r.rfqId, "4.9000");
    await new Promise((x) => setTimeout(x, 30));
    assert.equal(R.desk.liveBest(r)?.amount, "4.9000");
    const placed = await R.desk.accept("m1", r.rfqId, "4.2000");
    assert.deepEqual(placed, { marketId: "m-combo", orderId: "ord-1", contracts: 14, price: "0.3500", priceMicro: 350_000 });
    assert.deepEqual(R.hooks.binds, [{ side: "sell", marketId: "m-combo", legs: [], price: "0.3500", quantity: 14 }]);
    const acc = R.stand.received.at(-1) as [string, Record<string, unknown>];
    assert.deepEqual([acc[0], acc[1].rfq_id, acc[1].amount], ["accept", r.rfqId, "4.2000"]);
    assert.ok(isRfqId(acc[1].quote_id), "the accept carries a well-formed quote id");
    assert.deepEqual([r.ended, r.placed?.orderId, R.desk.open(r)], ["placed", "ord-1", false]);
    // a second accept of a placed request sends nothing and answers the same
    assert.equal((await R.desk.accept("m1", r.rfqId, "4.2000")).orderId, "ord-1");
    assert.equal(R.stand.received.filter(([e]) => e === "accept").length, 1);
    const st = R.desk.stats();
    assert.deepEqual([st.sockets, st.openRequests, st.socketsOpened, st.requests, st.placed], [1, 0, 1, 1, 1]);
    assert.ok(!JSON.stringify(st).includes("tok-1"), "the operator's counts carry no token");
  } finally {
    R.close();
  }
});

test("combo desk: a buy request carries the legs and the stake as the venue reads them; the answer is what the stake wins; the bind buys whole contracts at the price up to the tick", async () => {
  const R = await rig();
  try {
    R.stand.buyMultiple = 2;
    const r = await R.desk.requestQuote("m1", LEGS, 500);
    assert.deepEqual(R.stand.received[0], ["request_quote", { legs: [{ market_id: "m-bos", outcome: "won" }, { market_id: "m-mia", outcome: "won" }], amount: "5.00" }]);
    assert.deepEqual([r.side, r.marketId, r.stakeCents, r.contracts], ["buy", null, 500, null]);
    const best = await R.desk.waitBest("m1", r.rfqId, 2000);
    assert.equal(best?.amountMicro, 10_000_000);
    const terms = comboBuyTerms(500, best!.amountMicro);
    const placed = await R.desk.accept("m1", r.rfqId, best!.amount);
    // what the page was shown from the amount is what the venue placed
    assert.deepEqual([placed.priceMicro, placed.contracts, placed.marketId], [terms?.priceMicro, terms?.contracts, "m-new-combo"]);
    assert.equal(r.marketId, "m-new-combo", "a new combo's market is known once it is placed");
    // the venue's refusals of a request come back as its own words
    assert.equal((await refusal(R.desk.requestQuote("m1", [LEGS[0]], 500))).code, "combo_minimum_two_markets_needed");
    assert.equal((await refusal(R.desk.requestQuote("m1", [LEGS[0], LEGS[0]], 500))).code, "duplicate_legs");
    R.hooks.closedLegs.add("m-mia");
    assert.equal((await refusal(R.desk.requestQuote("m1", LEGS, 500))).code, "leg_not_quotable");
    R.hooks.closedLegs.clear();
    R.hooks.balance = 100;
    assert.equal((await refusal(R.desk.requestQuote("m1", LEGS, 500))).code, "insufficient_assets");
    assert.equal(R.desk.stats().lastError, "insufficient_assets");
  } finally {
    R.close();
  }
});

test("combo desk: no answer is not an error; an answer past its own expiry is not one; a missed push is read from a snapshot; cancel ends the request", async () => {
  const R = await rig();
  try {
    R.stand.answers = false;
    const r = await R.desk.cashOut("m1", "m-combo");
    assert.equal(await R.desk.waitBest("m1", r.rfqId, 60), null, "nobody answered inside the wait");
    assert.equal(R.desk.open(r), true, "the request is still open");
    // an answer that stands 40 ms: live, then not, with nothing pushed when it lapses
    R.stand.quote(r.rfqId, "4.2000", 40);
    assert.equal((await R.desk.waitBest("m1", r.rfqId, 500))?.amount, "4.2000");
    await new Promise((x) => setTimeout(x, 70));
    assert.equal(R.desk.liveBest(r), null);
    assert.equal((await refusal(R.desk.accept("m1", r.rfqId, "4.2000"))).code, "price_moved", "the venue has no live answer at that amount");
    assert.equal(R.desk.open(r), true, "a moved price leaves the request open");
    // the venue's own view of the request, read on demand
    R.stand.quote(r.rfqId, "4.4000");
    r.best = null;
    assert.equal((await R.desk.snapshot("m1", r.rfqId))?.best?.amount, "4.4000");
    await R.desk.cancel("m1", r.rfqId);
    assert.deepEqual([r.ended, R.desk.open(r), R.stand.openCount()], ["cancelled", false, 0]);
    await R.desk.cancel("m1", r.rfqId);
    assert.equal(R.stand.received.filter(([e]) => e === "cancel").length, 1, "a request already over is not cancelled twice");
    assert.equal((await refusal(R.desk.accept("m1", r.rfqId, "4.2000"))).code, "cancelled");
    assert.equal(await R.desk.snapshot("m1", "never-asked"), null);
  } finally {
    R.close();
  }
});

test("combo desk: each way an accept ends: the price moved (still open, the new best beside it), the member's order refused (why, in the venue's word), the firm backed out, a leg closed, and silence (unknown, said so)", async () => {
  const R = await rig();
  try {
    let r = await R.desk.cashOut("m1", "m-combo");
    await R.desk.waitBest("m1", r.rfqId, 1000);
    // the firm's answer fell under what the member was shown
    R.stand.quote(r.rfqId, "3.5000");
    await new Promise((x) => setTimeout(x, 20));
    const moved = await refusal(R.desk.accept("m1", r.rfqId, "4.2000"));
    assert.deepEqual([moved.code, moved.detail.amount, r.best?.amount, R.desk.open(r)], ["price_moved", "3.5000", "3.5000", true]);
    assert.equal(R.hooks.binds.length, 0, "nothing was placed");
    // the member's own order refused by the venue: the request ends, the reason is carried
    R.hooks.refuseBind = "nothing_to_sell";
    const pr = await refusal(R.desk.accept("m1", r.rfqId, "3.5000"));
    assert.deepEqual([pr.code, pr.detail.why, r.ended], ["player_refused", "nothing_to_sell", "player_refused"]);
    R.hooks.refuseBind = null;
    // the firm could not complete
    r = await R.desk.cashOut("m1", "m-combo");
    await R.desk.waitBest("m1", r.rfqId, 1000);
    R.stand.acceptAs = "maker_refused";
    assert.equal((await refusal(R.desk.accept("m1", r.rfqId, "4.2000"))).code, "maker_refused");
    assert.equal(r.ended, "maker_refused");
    // a refusal that leaves the request open: the same request is accepted on the next try
    r = await R.desk.cashOut("m1", "m-combo");
    await R.desk.waitBest("m1", r.rfqId, 1000);
    R.stand.acceptAs = "market_not_trading";
    assert.equal((await refusal(R.desk.accept("m1", r.rfqId, "4.2000"))).code, "market_not_trading");
    assert.equal(R.desk.open(r), true);
    assert.equal((await R.desk.accept("m1", r.rfqId, "4.2000")).orderId, "ord-1");
    // a leg decided since: the venue refuses the request itself
    R.hooks.decided.add("m-combo");
    assert.equal((await refusal(R.desk.cashOut("m1", "m-combo"))).code, "leg_not_quotable");
    R.hooks.decided.clear();
    assert.equal((await refusal(R.desk.cashOut("m1", "m-none"))).code, "unknown_combination");
    R.hooks.holdings["m-combo"] = 0;
    assert.equal((await refusal(R.desk.cashOut("m1", "m-combo"))).code, "nothing_to_sell");
  } finally {
    R.close();
  }
  // the venue never answers the accept and never says how it ended: unknown, and said so (short waits here)
  const Q = await rig({ acceptMs: 80 });
  try {
    const r = await Q.desk.cashOut("m1", "m-combo");
    await Q.desk.waitBest("m1", r.rfqId, 1000);
    Q.stand.acceptAs = "silence";
    const t0 = Date.now();
    setTimeout(() => Q.stand.end(r.rfqId, "expired"), 150);
    const e = await refusal(Q.desk.accept("m1", r.rfqId, "4.2000"));
    assert.equal(e.code, "expired", "the venue's own push said how it ended");
    assert.ok(Date.now() - t0 < 5000);
  } finally {
    Q.close();
  }
});

test("combo desk: a refused handshake is tried once on a rotated token; a venue with no combos says so at the join; a closed socket ends its requests and the next ask opens a new one", async () => {
  const R = await rig();
  try {
    // the token the service holds has been retired at the venue: one rotation, then in
    R.sessions.valid.clear();
    const r = await R.desk.cashOut("m1", "m-combo");
    assert.deepEqual([R.stand.handshakes, R.stand.refusedHandshakes, R.sessions.forced, R.stand.tokens], [2, 1, 1, ["tok-2"]]);
    await R.desk.waitBest("m1", r.rfqId, 1000);
    // the venue closes the socket (a rotated token, a deploy): what it opened is over
    R.stand.dropSockets();
    await new Promise((x) => setTimeout(x, 40));
    assert.deepEqual([r.ended, R.desk.open(r), R.desk.liveBest(r)], ["cancelled", false, null]);
    assert.equal((await refusal(R.desk.accept("m1", r.rfqId, "4.2000"))).code, "cancelled");
    const again = await R.desk.cashOut("m1", "m-combo");
    assert.notEqual(again.rfqId, r.rfqId);
    assert.equal(R.stand.handshakes, 3, "a new socket for the new request");
    // two members, two sockets, two topics; one member's drop leaves the other
    await R.desk.reach("m2");
    assert.equal(R.desk.stats().sockets, 2);
    R.desk.drop("m2");
    assert.equal(R.desk.stats().sockets, 1);
    assert.equal(R.desk.get("m2", again.rfqId), null, "a request is its member's alone");
  } finally {
    R.close();
  }
  const N = await rig();
  try {
    N.stand.joinRefusal = "unmatched topic";
    const e = await refusal(N.desk.reach("m1"));
    assert.equal(e.code, "unmatched topic");
    assert.equal(N.desk.stats().sockets, 0);
    // a token the venue will not take even after a rotation: unauthorized, twice asked and no more
    N.stand.joinRefusal = null;
    N.sessions.valid.clear();
    N.sessions.valid.add = () => N.sessions.valid;
    const before = N.stand.handshakes;
    assert.equal((await refusal(N.desk.reach("m1"))).code, "unauthorized");
    assert.equal(N.stand.handshakes - before, 2);
  } finally {
    N.close();
  }
  // a member whose connect missed the profile read: the topic is their own user id, read once more
  const P = await rig();
  try {
    P.sessions.userId = null;
    await P.desk.reach("m1");
    assert.equal(P.sessions.profileReads, 1);
    P.sessions.connected = false;
    P.desk.drop("m1");
    await assert.rejects(P.desk.reach("m1"), /not connected/);
  } finally {
    P.close();
  }
});

test("combo desk: a request is never opened on a token that could run out under it: with less left than a request lives the token is rotated and the socket opened again first; plenty left rotates nothing; an accept on its way is finished first", async () => {
  const R = await rig();
  try {
    // an hour left: the request opens on the socket as it is
    const first = await R.desk.cashOut("m1", "m-combo");
    await R.desk.waitBest("m1", first.rfqId, 1000);
    assert.deepEqual([R.sessions.forced, R.stand.handshakes, R.stand.tokens, R.desk.stats().tokenRotations], [0, 1, ["tok-1"], 0]);
    // just over the line: still nothing
    R.sessions.leftMs = COMBO_TOKEN_MIN_LEFT_MS;
    await R.desk.cancel("m1", first.rfqId);
    const second = await R.desk.cashOut("m1", "m-combo");
    assert.deepEqual([R.sessions.forced, R.stand.handshakes], [0, 1]);
    // six minutes left, under the line: one rotation, a new socket on the new token, and the request is opened on that
    R.sessions.leftMs = 6 * 60_000;
    const [third, buy] = await Promise.all([R.desk.cashOut("m1", "m-combo"), R.desk.requestQuote("m1", LEGS, 500)]);
    assert.deepEqual([R.sessions.forced, R.stand.handshakes, R.stand.tokens, R.desk.stats().tokenRotations], [1, 2, ["tok-1", "tok-2"], 1], "two asks at once, one rotation");
    // what was open on the old socket ended with it; what was opened after is live
    assert.deepEqual([second.ended, R.desk.open(second)], ["cancelled", false]);
    assert.deepEqual([R.desk.open(third), R.desk.open(buy)], [true, true]);
    assert.equal((await R.desk.waitBest("m1", third.rfqId, 1000))?.amount, "4.2000");
    // the new token has its hour: the next ask rotates nothing
    await R.desk.cancel("m1", third.rfqId);
    await R.desk.cashOut("m1", "m-combo");
    assert.deepEqual([R.sessions.forced, R.stand.handshakes], [1, 2]);
    const st = R.desk.stats();
    assert.ok(!JSON.stringify(st).includes("tok-"), "the operator's counts carry no token");
  } finally {
    R.close();
  }
  // an accept is on its way when the next ask finds the token short: the bind is finished on its own socket, then the rotation
  const A = await rig({ acceptMs: 2000 });
  try {
    const r = await A.desk.cashOut("m1", "m-combo");
    await A.desk.waitBest("m1", r.rfqId, 1000);
    A.sessions.leftMs = 60_000;
    const accepting = A.desk.accept("m1", r.rfqId, "4.2000");
    const next = A.desk.requestQuote("m1", LEGS, 500);
    const placed = await accepting;
    assert.equal(placed.orderId, "ord-1");
    const opened = await next;
    assert.deepEqual([r.ended, A.desk.open(opened), A.sessions.forced, A.stand.tokens], ["placed", true, 1, ["tok-1", "tok-2"]]);
  } finally {
    A.close();
  }
  // a rotation the venue refuses: said to the operator's counts, and the request is opened on what is left of the token
  const F = await rig();
  try {
    F.sessions.leftMs = 6 * 60_000;
    F.sessions.refuseRotation = true;
    const r = await F.desk.cashOut("m1", "m-combo");
    assert.deepEqual([F.desk.open(r), F.sessions.forced, F.stand.handshakes, F.desk.stats().tokenRotations], [true, 0, 1, 0]);
    assert.ok(F.desk.stats().lastError, "the failed rotation is on the counts");
    // a member who is not connected has no token to time
    F.sessions.leftMs = null;
    F.sessions.refuseRotation = false;
    await F.desk.cashOut("m1", "m-combo");
    assert.equal(F.sessions.forced, 0);
  } finally {
    F.close();
  }
});

test("combo legs: the most picks is a setting, today's 5 unless it is a whole number from 2 to 20", () => {
  assert.deepEqual([undefined, "", " ", "5", "20", "8", "2", "1", "21", "7.5", "abc", "-3"].map(comboMaxLegsOf), [5, 5, 5, 5, 20, 8, 2, 5, 5, 5, 5, 5]);
});
