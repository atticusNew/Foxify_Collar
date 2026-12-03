/**
 * A member's rules (memberRules.ts) and their routes on the shadow worker: stake back and a stop
 * loss, set once on a position in the member's own venue account and run by the service with the
 * page closed. The arithmetic first (levels, the order a book calls for, the identity, the
 * replay), then the whole path against a stand-in venue: set, refused, watched, run as the
 * member's own limit order, written as their lock, ended by everything that should end one.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemberSessions, memberAppConfigFromEnv } from "../src/eventCollar/crossVenue/memberApp";
import {
  MemberRuleStore,
  RULE_MAX_TRIES,
  backOrderOf,
  backPlanOf,
  memberRulesFromEnv,
  parseRuleAsk,
  replayRuleEvents,
  rulePlanView,
  ruleStep,
  ruleTermsFor,
  stopPlansOf,
  type MemberRule,
  type MemberRuleEvent,
} from "../src/eventCollar/crossVenue/memberRules";
import type { VenueLevel } from "../src/eventCollar/crossVenue/memberSale";
import type { GameMarketRow, OneQuoteResult } from "../scripts/eventProtectXDemoService";
import { standInMarket, venueStandIn } from "./eventCollarMemberVenueStandIn";

const DOLLAR = 1_000_000;
const level = (cents: number, contracts: number): VenueLevel => ({ priceMicro: cents * 10_000, quantityMilli: contracts * 1000 });
const POS = { venueContracts: 100, costCents: 5000, maxPriceMicro: DOLLAR };

// ---------------------------------------------------------------------------
// the arithmetic
// ---------------------------------------------------------------------------

test("the switch: on a demo venue unless it says off; with real money off until it says on", () => {
  const says = (v: string | undefined, demo: boolean) => memberRulesFromEnv((v === undefined ? {} : { MEMBER_APP_RULES: v }) as NodeJS.ProcessEnv, demo);
  assert.deepEqual([says(undefined, true).on, says("", true).on, says("0", true).on, says("off", true).on, says("1", true).on], [true, true, false, false, true]);
  assert.deepEqual([says(undefined, false).on, says("0", false).on, says("1", false).on, says("on", false).on], [false, false, true, true]);
  assert.match(says(undefined, false).notes[0], /off on a real-money venue until MEMBER_APP_RULES=1/);
  assert.deepEqual(says("1", false).notes, []);
  const tuned = memberRulesFromEnv({ MEMBER_APP_RULES_TICK_MS: "5000", MEMBER_APP_RULES_HOLD_S: "10" } as NodeJS.ProcessEnv, true);
  assert.deepEqual([tuned.tickMs, tuned.holdMs], [5000, 10_000]);
  // a beat faster than a second, or nonsense, keeps the default
  const bad = memberRulesFromEnv({ MEMBER_APP_RULES_TICK_MS: "50", MEMBER_APP_RULES_HOLD_S: "soon" } as NodeJS.ProcessEnv, true);
  assert.deepEqual([bad.tickMs, bad.holdMs], [3000, 30_000]);
});

test("stake back: the lowest price at which four fifths of the position returns what it cost, rounded up; none when no price to 95c does", () => {
  // 100 at 50c: 80 contracts have to bring $50, so 62.5c, which is 63c
  assert.deepEqual(backPlanOf(POS), { mostContracts: 80, atPriceCents: 63, atCents: 63, backCents: 5000, rideContracts: 20 });
  // 7 contracts: four fifths is 5.6, so 5; $2.10 over 5 is 42c
  assert.deepEqual(backPlanOf({ venueContracts: 7, costCents: 210, maxPriceMicro: DOLLAR }), { mostContracts: 5, atPriceCents: 42, atCents: 42, backCents: 210, rideContracts: 2 });
  // one contract has no four fifths to close
  assert.equal(backPlanOf({ venueContracts: 1, costCents: 50, maxPriceMicro: DOLLAR }), null);
  // bought at 80c: four fifths would need $1 a contract
  assert.equal(backPlanOf({ venueContracts: 100, costCents: 8000, maxPriceMicro: DOLLAR }), null);
  // bought at 76c: exactly 95c, the last price that counts
  assert.equal(backPlanOf({ venueContracts: 100, costCents: 7600, maxPriceMicro: DOLLAR })?.atCents, 95);
  assert.equal(backPlanOf({ venueContracts: 100, costCents: 7601, maxPriceMicro: DOLLAR }), null);
  // a $10 contract: 10 of them cost $50, 8 have to bring $50, so $6.25 each, 63c of $1
  assert.deepEqual(backPlanOf({ venueContracts: 10, costCents: 5000, maxPriceMicro: 10 * DOLLAR }), { mostContracts: 8, atPriceCents: 625, atCents: 63, backCents: 5000, rideContracts: 2 });
  // nothing paid, or nothing held, has no stake to return
  assert.equal(backPlanOf({ venueContracts: 100, costCents: 0, maxPriceMicro: DOLLAR }), null);
  assert.equal(backPlanOf({ venueContracts: 0, costCents: 100, maxPriceMicro: DOLLAR }), null);
});

test("the stop: the price at which the whole position is worth two thirds, half or a third of what it cost, rounded down; a level under 5c is not offered", () => {
  assert.deepEqual(stopPlansOf(POS), [
    { percent: 67, atPriceMicro: 335_000, atCents: 33, aboutCents: 3350 },
    { percent: 50, atPriceMicro: 250_000, atCents: 25, aboutCents: 2500 },
    { percent: 33, atPriceMicro: 165_000, atCents: 16, aboutCents: 1650 },
  ]);
  // bought at 10c: a third would be 3.3c, where the result is all but known
  assert.deepEqual(stopPlansOf({ venueContracts: 100, costCents: 1000, maxPriceMicro: DOLLAR }).map((s) => [s.percent, s.atCents]), [[67, 6], [50, 5]]);
  assert.deepEqual(stopPlansOf({ venueContracts: 100, costCents: 600, maxPriceMicro: DOLLAR }), []);
  // what it keeps is never more than the share named
  for (const s of stopPlansOf({ venueContracts: 37, costCents: 1999, maxPriceMicro: DOLLAR })) assert.ok(s.aboutCents <= Math.floor((1999 * s.percent) / 100), JSON.stringify(s));
});

test("the stake-back order: the fewest contracts whose cash at the order's own limit covers the cost, never more than four fifths, only when the bids hold them", () => {
  // 64c for 50 and 63c for 100: at 64c it takes 79 and only 50 are bid; at 63c it takes 80 and 150 are
  assert.deepEqual(backOrderOf([level(64, 50), level(63, 100)], 5000, 80), { contracts: 80, limitPriceCents: 63, expectCents: 5040 });
  // a better bid closes fewer: 72 at 70c is $50.40
  assert.deepEqual(backOrderOf([level(70, 500)], 5000, 80), { contracts: 72, limitPriceCents: 70, expectCents: 5040 });
  // 62c would take 81: more than four fifths, so nothing
  assert.equal(backOrderOf([level(62, 500)], 5000, 80), null);
  // the price is there and the size is not
  assert.equal(backOrderOf([level(70, 40)], 5000, 80), null);
  assert.equal(backOrderOf([level(70, 40), level(60, 500)], 5000, 80), null, "the depth is at a price that would take more than four fifths");
  assert.equal(backOrderOf([], 5000, 80), null);
  // whatever the book, an order that fills whole at its limit or better returns the cost or more
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 400; i++) {
    const n = 2 + rnd(300);
    const cost = 1 + rnd(n * 90);
    const most = Math.floor((n * 80) / 100);
    const top = 5 + rnd(91);
    const bids = [level(top, 1 + rnd(200)), level(Math.max(1, top - 1 - rnd(3)), 1 + rnd(400)), level(Math.max(1, top - 5 - rnd(5)), 1 + rnd(900))].filter((l, j, a) => j === 0 || l.priceMicro < a[j - 1].priceMicro);
    const o = backOrderOf(bids, cost, most);
    if (!o) continue;
    assert.ok(o.contracts >= 1 && o.contracts <= most, `${i}: ${JSON.stringify(o)} of ${n}`);
    assert.ok(o.contracts * o.limitPriceCents >= cost, `${i}: a whole fill at the limit covers ${cost}`);
    assert.ok((o.contracts - 1) * o.limitPriceCents < cost, `${i}: one fewer would not`);
    const depth = bids.filter((l) => l.priceMicro >= o.limitPriceCents * 10_000).reduce((s, l) => s + l.quantityMilli / 1000, 0);
    assert.ok(depth >= o.contracts, `${i}: the bids at the limit or better hold the order`);
  }
});

test("one read of the book: stake back at once when the bids return the stake; the stop only on a two-sided book, held, then the whole position a little under the bids; nothing outside 5c to 95c", () => {
  const plan = { back: { mostContracts: 80, atPriceCents: 63, atCents: 63 }, stop: stopPlansOf(POS)[1] };
  const rule = { ...POS, ...plan };
  const offers = (cents: number) => [level(cents, 500)];
  // between the two levels: nothing
  assert.deepEqual(ruleStep(rule, { bids: [level(50, 500)], asks: offers(52) }, 1000, null, 30_000), { action: null, underSinceMs: null, bidCents: 50 });
  // the stake is there: no hold on stake back
  assert.deepEqual(ruleStep(rule, { bids: [level(70, 500)], asks: offers(72) }, 1000, null, 30_000).action, { kind: "back", contracts: 72, limitPriceCents: 70, expectCents: 5040, bidCents: 70 });
  // at the stop: the hold starts, and the order goes only once it has stayed there
  const first = ruleStep(rule, { bids: [level(25, 500)], asks: offers(27) }, 1000, null, 30_000);
  assert.deepEqual(first, { action: null, underSinceMs: 1000, bidCents: 25 });
  assert.equal(ruleStep(rule, { bids: [level(24, 500)], asks: offers(26) }, 30_999, 1000, 30_000).action, null);
  assert.deepEqual(ruleStep(rule, { bids: [level(24, 60), level(22, 500)], asks: offers(26) }, 31_000, 1000, 30_000), {
    // all 100: 60 at 24c and 40 at 22c, the limit 2c under the last level taken
    action: { kind: "stop", contracts: 100, limitPriceCents: 20, expectCents: 60 * 24 + 40 * 22, bidCents: 24 },
    underSinceMs: 1000,
    bidCents: 24,
  });
  // back above the level: the hold is over, and starts again from nothing
  assert.deepEqual(ruleStep(rule, { bids: [level(26, 500)], asks: offers(28) }, 20_000, 1000, 30_000), { action: null, underSinceMs: null, bidCents: 26 });
  // a low bid with no offer near it is not a price: nobody is closed out by a thin book
  assert.deepEqual(ruleStep(rule, { bids: [level(20, 500)], asks: [] }, 40_000, 1000, 30_000), { action: null, underSinceMs: null, bidCents: 20 });
  assert.deepEqual(ruleStep(rule, { bids: [level(20, 500)], asks: offers(31) }, 40_000, 1000, 30_000), { action: null, underSinceMs: null, bidCents: 20 });
  assert.equal(ruleStep(rule, { bids: [level(20, 500)], asks: offers(30) }, 40_000, 1000, 30_000).action?.kind, "stop", "ten cents is the widest that counts");
  // a hold of nothing sends on the first read
  assert.equal(ruleStep(rule, { bids: [level(25, 500)], asks: offers(27) }, 1000, null, 0).action?.kind, "stop");
  // the bids hold less than the position: the order still asks for all of it, and what fills is what was bid
  assert.deepEqual(ruleStep(rule, { bids: [level(25, 40)], asks: offers(27) }, 50_000, 1000, 30_000).action, { kind: "stop", contracts: 100, limitPriceCents: 23, expectCents: 1000, bidCents: 25 });
  // the limit never goes under a cent
  const cheap = { venueContracts: 100, costCents: 1000, maxPriceMicro: DOLLAR, back: null, stop: stopPlansOf({ venueContracts: 100, costCents: 1000, maxPriceMicro: DOLLAR })[1] };
  assert.equal(ruleStep(cheap, { bids: [level(5, 500)], asks: offers(6) }, 1000, null, 0).action?.limitPriceCents, 3);
  // outside 5c to 95c the game is all but decided: no rule acts, and no bids at all resets the hold
  assert.deepEqual(ruleStep(rule, { bids: [level(4, 500)], asks: offers(5) }, 60_000, 1000, 0), { action: null, underSinceMs: null, bidCents: 4 });
  assert.deepEqual(ruleStep(rule, { bids: [level(96, 500)], asks: offers(97) }, 60_000, null, 0), { action: null, underSinceMs: null, bidCents: 96 });
  assert.deepEqual(ruleStep(rule, { bids: [], asks: offers(30) }, 60_000, 1000, 0), { action: null, underSinceMs: null, bidCents: null });
  // stake back alone never closes on a fall; a stop alone never closes on a rise
  assert.equal(ruleStep({ ...rule, stop: null }, { bids: [level(10, 500)], asks: offers(11) }, 1000, null, 0).action, null);
  assert.equal(ruleStep({ ...rule, back: null }, { bids: [level(90, 500)], asks: offers(91) }, 1000, null, 0).action, null);
});

test("what a member may ask for: stake back on or off, a stop at 67, 50, 33 or none; a stop the bid has already reached is refused", () => {
  assert.deepEqual(parseRuleAsk({ ticker: "T", stakeBack: true, stop: 50 }), { stakeBack: true, stop: 50 });
  assert.deepEqual(parseRuleAsk({ stakeBack: false, stop: null }), { stakeBack: false, stop: null });
  assert.deepEqual(parseRuleAsk({ stakeBack: false }), { stakeBack: false, stop: null });
  assert.deepEqual([parseRuleAsk({ stakeBack: "yes", stop: 50 }), parseRuleAsk({ stakeBack: true, stop: 40 }), parseRuleAsk({ stop: 50 }), parseRuleAsk(null)], [null, null, null, null]);
  const ok = ruleTermsFor(POS, { stakeBack: true, stop: 50 }, 520_000);
  assert.ok(ok.ok);
  assert.deepEqual([ok.back, ok.stop?.atCents], [{ mostContracts: 80, atPriceCents: 63, atCents: 63 }, 25]);
  // the bid is at 25c already: a stop there would close the position at once
  assert.deepEqual(ruleTermsFor(POS, { stakeBack: false, stop: 50 }, 250_000), { ok: false, code: "stop_met" });
  assert.equal(ruleTermsFor(POS, { stakeBack: false, stop: 50 }, 260_000).ok, true);
  assert.equal(ruleTermsFor(POS, { stakeBack: false, stop: 50 }, null).ok, true, "no bid is no level reached");
  assert.deepEqual(ruleTermsFor({ venueContracts: 100, costCents: 8000, maxPriceMicro: DOLLAR }, { stakeBack: true, stop: null }, 800_000), { ok: false, code: "back_unavailable" });
  assert.deepEqual(ruleTermsFor({ venueContracts: 100, costCents: 1000, maxPriceMicro: DOLLAR }, { stakeBack: false, stop: 33 }, 100_000), { ok: false, code: "stop_unavailable" });
  // what the page draws: the levels in cents of $1, a stop already reached marked
  assert.deepEqual(rulePlanView(POS, 250_000), {
    back: { atCents: 63, backCents: 5000, rideContracts: 20 },
    stops: [
      { percent: 67, atCents: 33, aboutCents: 3350, met: true },
      { percent: 50, atCents: 25, aboutCents: 2500, met: true },
      { percent: 33, atCents: 16, aboutCents: 1650 },
    ],
  });
});

test("the identity: with or without a rule, the member, the bidders and the venue sum to what the contracts pay less what they cost, and ours is nothing", () => {
  const N = 100;
  const S = 5000;
  const PAY = 100; // cents a contract when the side wins
  for (const fee of [0, 37]) {
    // stake back ran: 80 closed for $50.40
    const k = 80;
    const C = 5040;
    assert.ok(C >= S);
    for (const wins of [true, false]) {
      const member = C + (wins ? (N - k) * PAY : 0) - S - fee;
      const bidders = (wins ? k * PAY : 0) - C;
      const noRule = (wins ? N * PAY : 0) - S;
      assert.equal(member + bidders + fee, noRule, `stake back, ${wins ? "wins" : "loses"}, fee ${fee}`);
    }
    // the member is never behind on a loss once the stake is back, before the venue's own fee
    assert.equal(C - S - fee >= -fee, true);
    // the stop ran: all 100 closed for $24.00
    const C2 = 2400;
    for (const wins of [true, false]) {
      const member = C2 - S - fee;
      const bidders = (wins ? N * PAY : 0) - C2;
      const noRule = (wins ? N * PAY : 0) - S;
      assert.equal(member + bidders + fee, noRule, `stop, ${wins ? "wins" : "loses"}, fee ${fee}`);
    }
  }
});

const ruleOf = (id: string, over: Partial<MemberRule> = {}): MemberRule => ({
  id,
  member: "m-aaaaaaaaaaaaaaaa",
  holder: "m-aaaaaaaaaaaaaaaa",
  ticker: "KXNBAGAME-T-BOS",
  marketId: "m-bos",
  sideName: "Boston Celtics",
  eventTitle: "Lakers at Celtics",
  eventTimeIso: "2026-12-04T00:00:00.000Z",
  contracts: 100,
  venueContracts: 100,
  costCents: 5000,
  entryCents: 50,
  maxPriceMicro: DOLLAR,
  back: { mostContracts: 80, atPriceCents: 63, atCents: 63 },
  stop: null,
  state: "watching",
  setAt: "2026-12-03T18:00:00.000Z",
  untilMs: Date.parse("2026-12-05T06:00:00.000Z"),
  tries: 0,
  ...over,
});

test("the record: one line per change, replayed into the rules standing now; an event for a rule that ended changes nothing; the file is read back the same", () => {
  const ran = { kind: "back" as const, at: "2026-12-03T19:00:00.000Z", requestedContracts: 80, filledContracts: 80, cashCents: 5040, orderId: "ord-1" };
  const events: MemberRuleEvent[] = [
    { type: "rule_set", at: "t0", rule: ruleOf("r1") },
    { type: "rule_set", at: "t0", rule: ruleOf("r2", { ticker: "KXNBAGAME-T-MIA" }) },
    { type: "rule_set", at: "t0", rule: ruleOf("r3", { ticker: "KXNBAGAME-T-DET" }) },
    { type: "rule_try", at: "t1", id: "r1", kind: "back", contracts: 80, limitPriceCents: 63, note: "no fill" },
    { type: "rule_ran", at: ran.at, id: "r1", ran },
    { type: "rule_ended", at: "t3", id: "r2", why: "cancelled" },
    // after the end: ignored
    { type: "rule_ran", at: "t4", id: "r2", ran },
    { type: "rule_ended", at: "t4", id: "r1", why: "expired" },
    { type: "rule_try", at: "t4", id: "nobody", kind: "stop", contracts: 1, limitPriceCents: 1, note: "" },
    // the same id set twice is the first one
    { type: "rule_set", at: "t5", rule: ruleOf("r3", { costCents: 1 }) },
  ];
  const rules = replayRuleEvents(events);
  assert.deepEqual(rules.map((r) => [r.id, r.state, r.tries, r.why ?? null, r.ran?.cashCents ?? null, r.costCents]), [["r1", "done", 1, null, 5040, 5000], ["r2", "ended", 0, "cancelled", null, 5000], ["r3", "watching", 0, null, null, 5000]]);

  const dir = mkdtempSync(join(tmpdir(), "member-rules-"));
  const path = join(dir, "sub", "member-rules.jsonl");
  const store = new MemberRuleStore(path);
  store.set(ruleOf("a"));
  store.set(ruleOf("b", { ticker: "KXNBAGAME-T-MIA", setAt: "2026-12-03T18:05:00.000Z" }));
  assert.equal(store.tried("a", "t1", { kind: "back", contracts: 80, limitPriceCents: 63, note: "no fill" })?.tries, 1);
  assert.equal(store.ran("a", ran)?.state, "done");
  assert.equal(store.end("a", "t2", "cancelled"), null, "a rule that ran cannot end again");
  assert.equal(store.tried("a", "t2", { kind: "back", contracts: 1, limitPriceCents: 1, note: "" }), null);
  assert.equal(store.end("b", "t3", "position_changed")?.why, "position_changed");
  store.set(ruleOf("c", { ticker: "KXNBAGAME-T-MIA", setAt: "2026-12-03T18:10:00.000Z" }));
  assert.deepEqual(store.watching().map((r) => r.id), ["c"]);
  assert.equal(store.watchingOn("m-aaaaaaaaaaaaaaaa", "KXNBAGAME-T-MIA")?.id, "c");
  assert.equal(store.watchingOn("m-bbbbbbbbbbbbbbbb", "KXNBAGAME-T-MIA"), null, "another member's rule is not this member's");
  assert.equal(store.latestOn("m-aaaaaaaaaaaaaaaa", "KXNBAGAME-T-BOS")?.state, "done");
  // a restart reads the same rules back; the file is one line per change and unreadable lines are skipped
  const lines = readFileSync(path, "utf8").trim().split("\n");
  assert.deepEqual(lines.map((l) => (JSON.parse(l) as MemberRuleEvent).type), ["rule_set", "rule_set", "rule_try", "rule_ran", "rule_ended", "rule_set"]);
  const again = new MemberRuleStore(path);
  assert.deepEqual(again.all().map((r) => [r.id, r.state, r.tries, r.why ?? null]), store.all().map((r) => [r.id, r.state, r.tries, r.why ?? null]));
  assert.deepEqual(new MemberRuleStore(join(dir, "none.jsonl")).all(), []);
});

// ---------------------------------------------------------------------------
// the routes, against a stand-in venue
// ---------------------------------------------------------------------------

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const START = new Date(Date.now() + 3 * 3_600_000).toISOString();
const DAY = START.slice(2, 10).replace(/-/g, "");
const tickerOf = (code: string) => `KXNBAGAME-${DAY}X${code}-${code}`;
const [BOS, MIA, DET, DEN, SAC, PHX] = ["BOS", "MIA", "DET", "DEN", "SAC", "PHX"].map(tickerOf);

test("shadow worker rule routes: a member sets stake back and a stop on a position, the service watches the book and places their own limit order when the level is met, the fill is their lock on the record, and a lock by hand, a changed position, three empty orders or a disconnect end the rule", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-rules-"));
  process.env.NODE_ENV = "test";
  process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = join(dir, "lock-ledger.jsonl");
  process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
  process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
  process.env.EVENT_X_ADMIN_TOKEN = "op-secret";
  process.env.EVENT_SHADOW_LOCK_KEY = "lock-key-0123456789";
  for (const k of ["MEMBER_APP_HOST", "MEMBER_APP_HOSTNAME", "MEMBER_APP_BUY", "MEMBER_APP_RULES", "MEMBER_APP_RULES_PATH", "MEMBER_APP_ACCESS_CODES", "EVENT_SHADOW_TERMS_VERSION", "EVENT_SHADOW_TERMS_URL"]) delete process.env[k];
  const worker = await import("../scripts/eventShadowWorker");
  const venue = await venueStandIn();
  const book = (id: string, bids: Array<[string, string]>, offers: Array<[string, string]>) => {
    venue.markets[id] = { ...venue.markets[id], bids: bids.map(([price, quantity]) => ({ price, quantity })), offers: offers.map(([price, quantity]) => ({ price, quantity })) };
  };
  venue.markets["m-bos"] = standInMarket("m-bos", "Boston Celtics", "Los Angeles Lakers", START, [["0.52", "200"]], [["0.54", "200"]]);
  venue.markets["m-mia"] = standInMarket("m-mia", "Miami Heat", "New York Knicks", START, [["0.56", "100"]], [["0.58", "100"]]);
  venue.markets["m-det"] = standInMarket("m-det", "Detroit Pistons", "Chicago Bulls", START, [["0.44", "100"]], [["0.46", "100"]]);
  venue.markets["m-den"] = standInMarket("m-den", "Denver Nuggets", "Utah Jazz", START, [["0.64", "100"]], [["0.66", "100"]]);
  venue.markets["m-sac"] = standInMarket("m-sac", "Sacramento Kings", "Golden State Warriors", START, [["0.45", "100"]], [["0.47", "100"]]);
  venue.markets["m-phx"] = standInMarket("m-phx", "Phoenix Suns", "Dallas Mavericks", START, [["0.30", "100"]], [["0.32", "100"]]);
  venue.positions = [
    { market_id: "m-bos", position: "100.00", average_open_premium: "-0.50" },
    { market_id: "m-mia", position: "40.00", average_open_premium: "-0.55" },
    { market_id: "m-det", position: "10.00", average_open_premium: "-0.45" },
    { market_id: "m-den", position: "20.00", average_open_premium: "-0.65" },
    { market_id: "m-sac", position: "30.00", average_open_premium: "-0.40" },
    { market_id: "m-phx", position: "50.00", average_open_premium: "-0.60" },
  ];
  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: venue.base, MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: KEY_HEX, MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json"), REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" },
    { redirectUri: "http://127.0.0.1/cb", storePath: join(dir, "unused.json") },
  );
  assert.ok(config);
  const row = (ticker: string, sideName: string): GameMarketRow => ({ ticker, league: "nba", sideName, title: "Winner?", dateIso: START.slice(0, 10), closeTimeIso: START, markCents: 50, startIso: START, protectable: true, protectableUntilIso: START });
  const rows = [row(BOS, "Boston Celtics"), row(MIA, "Miami Heat"), row(DET, "Detroit Pistons"), row(DEN, "Denver Nuggets"), row(SAC, "Sacramento Kings"), row(PHX, "Phoenix Suns")];
  const engine = { listGameMarkets: async (): Promise<GameMarketRow[]> => rows, quoteOne: async (): Promise<OneQuoteResult> => ({ ok: false, code: "unavailable", detail: "not compared here" }) as unknown as OneQuoteResult };
  const rulesPath = join(dir, "member-rules.jsonl");
  worker.wireLockEngine({ ...engine, venueClient: null, memberSessions: new MemberSessions(config), memberOrder: { waitMs: 60, pollMs: 5 }, memberInPlay: true, memberComboRfq: false, memberRules: { on: false, holdMs: 40, path: rulesPath } });
  await new Promise<void>((r) => worker.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(worker.server.address() as AddressInfo).port}`;
  type Any = Record<string, any>;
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
    assert.match(alias, /^m-[0-9a-f]{16}$/);
    const rowOf = (body: Any, ticker: string): Any => (body.positions as Any[]).find((p) => p.ticker === ticker) ?? {};
    const ownLedger = join(dir, `lock-ledger-${alias}.jsonl`);
    const ledgerLines = (): Any[] => {
      try {
        return readFileSync(ownLedger, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Any);
      } catch {
        return [];
      }
    };
    const ruleLines = (): Any[] => {
      try {
        return readFileSync(rulesPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Any);
      } catch {
        return [];
      }
    };
    const health = async (): Promise<Any> => (await get("/healthz", { "x-admin-token": "op-secret" })).body.lock.member.rules;

    // OFF: the route does not exist, the rows offer nothing, nothing is watched
    assert.deepEqual(await health(), { on: false, tickMs: 3000, holdSec: 0 });
    let set = await post("/api/shadow/member/rule", { ticker: BOS, stakeBack: true, stop: null });
    assert.deepEqual([set.status, set.body.code], [404, "rules_off"]);
    let pos = await get("/api/shadow/positions?fresh=1");
    assert.equal(pos.body.rules, undefined);
    assert.equal(rowOf(pos.body, BOS).rulePlan, undefined);
    let reads = venue.marketReads;
    await worker.memberRulesTick();
    assert.equal(venue.marketReads, reads, "off: nothing read");

    // off, the pages say nothing of a rule: an order is placed only on a tap
    const pageOff = await (await fetch(`${base}/app`, { headers: ck })).text();
    assert.ok(!pageOff.includes("Stake back and stop loss") && pageOff.includes("<p>An order is placed only when you tap, in your own STX account, and shows in your STX orders.</p>"), "off: How it works has no rule");
    assert.ok(!(await (await fetch(`${base}/app/privacy`)).text()).includes("A rule you set"), "off: the privacy page has no rule");

    // ON
    worker.wireLockEngine({ ...engine, memberRules: { on: true } });
    // the page says, before anything is set, that a rule places an order with the page closed, and that a stop can close for less
    const pageOn = await (await fetch(`${base}/app`, { headers: ck })).text();
    assert.ok(
      pageOn.includes("<h3>Stake back and stop loss</h3>") &&
        pageOn.includes("a rule runs on its own, with this page closed") &&
        pageOn.includes("<b>Stop loss</b> closes the whole position at the price you pick, or for less on a fast move.") &&
        pageOn.includes("<p>An order is placed only when you tap, or when a rule you set runs, in your own STX account, and shows in your STX orders.</p>"),
      "on: How it works says what a rule does and that it places an order",
    );
    const privacyOn = await (await fetch(`${base}/app/privacy`)).text();
    assert.ok(privacyOn.includes("A rule you set on a position places <b>one order</b>") && privacyOn.includes("<li>Each rule you set: the position, its prices, when it was set and what it did.</li>"), "on: the privacy page names the order a rule places and what is kept");
    // the controls: one pill beside Lock in, a switch and three prices, saved on the tap; a closed row carries its rule; closing the row closes the section
    assert.ok(
      pageOn.includes(`BIRD + (ruleOn(p) ? "Rule on" : "Set a rule")`) &&
        pageOn.includes(`role="switch" aria-checked="' + backOn + '" aria-label="Stake back" data-rback="1"`) &&
        pageOn.includes(`" with this page closed" + (backOn && picked && !o.withBuy ? " · first to run ends the other" : "") + "</div></div>"`) &&
        pageOn.includes(`api("/api/shadow/member/rule", "POST", { ticker: p.ticker, stakeBack: !!next.stakeBack, stop: next.stop == null ? null : next.stop })`) &&
        pageOn.includes("if (!st.open) st.ruleOpen = false;") &&
        pageOn.includes(`(lock || inPanel ? "" : ruleStrip(p))`),
      "the rule controls",
    );
    // a lock a rule placed carries the rule's name on the row, in Details and on History; what ran while nobody looked is said once
    assert.ok(
      pageOn.includes(`lineHtml("on", lock.memberRule ? ruleTag(lock.memberRule.kind) : "Locked in"`) &&
        pageOn.includes("const mr = src.memberRule || (src.lock && src.lock.memberRule);") &&
        pageOn.includes(`const NEWS_KEY = "ael-rule-news";`) &&
        pageOn.includes("ruleNews(r.json.rules && r.json.rules.news);"),
      "a rule's lock is named for the rule",
    );
    // disconnecting ends every rule, so with one standing the menu says so on the first tap and disconnects on the second
    assert.ok(pageOn.includes(`if (n && !d.hasAttribute("data-sure")) { e.stopPropagation(); d.setAttribute("data-sure", "1"); d.textContent = "Disconnect and end " + (n === 1 ? "your rule" : "your " + n + " rules"); return; }`), "a disconnect with a rule standing is asked twice");
    assert.deepEqual(await health(), { on: true, tickMs: 3000, holdSec: 0, watching: 0 });
    pos = await get("/api/shadow/positions?fresh=1");
    assert.deepEqual(pos.body.rules, { on: true, holdSec: 0, news: [] });
    // 100 at 50c: stake back at 63c with 20 left riding; the stops at two thirds, half, a third
    assert.deepEqual(rowOf(pos.body, BOS).rulePlan, {
      back: { atCents: 63, backCents: 5000, rideContracts: 20 },
      stops: [
        { percent: 67, atCents: 33, aboutCents: 3350 },
        { percent: 50, atCents: 25, aboutCents: 2500 },
        { percent: 33, atCents: 16, aboutCents: 1650 },
      ],
    });
    assert.equal(rowOf(pos.body, BOS).rule, undefined);
    // 20 at 65c: four fifths would need 82c, so stake back is offered there; the bid is at 64c
    assert.equal(rowOf(pos.body, DEN).rulePlan.back.atCents, 82);

    // REFUSED IN WORDS, nothing written
    const noHeader = await post("/api/shadow/member/rule", { ticker: BOS, stakeBack: true, stop: null }, { ...ck, "content-type": "application/json" });
    assert.equal(noHeader.status, 403, "the page's own header is required on a POST");
    assert.equal((await get("/api/shadow/member/rule")).status, 405);
    for (const bad of [{ stakeBack: true }, { ticker: BOS }, { ticker: BOS, stakeBack: true, stop: 40 }, { ticker: BOS, stakeBack: "on", stop: null }]) assert.equal((await post("/api/shadow/member/rule", bad)).status, 400, JSON.stringify(bad));
    set = await post("/api/shadow/member/rule", { ticker: "STXCOMBO-M-COMBO", stakeBack: true, stop: null });
    assert.deepEqual([set.status, set.body.code, set.body.message], [409, "not_held", "Your STX account holds no such combo."], "a combo takes a rule in its own shape (eventCollarMemberComboRules.test.ts); one that is not held takes none");
    set = await post("/api/shadow/member/rule", { ticker: tickerOf("NYK"), stakeBack: true, stop: null });
    assert.deepEqual([set.status, set.body.code], [409, "not_held"]);
    // the Suns are bid at 30c against 60c paid: a stop at half is already reached, one at a third is not
    set = await post("/api/shadow/member/rule", { ticker: PHX, stakeBack: false, stop: 50 });
    assert.deepEqual([set.status, set.body.ok, set.body.code, set.body.message], [200, false, "stop_met", "The price is already at that level."]);
    assert.deepEqual(rowOf(pos.body, PHX).rulePlan.stops.map((s: Any) => [s.percent, s.met ?? false]), [[67, true], [50, true], [33, false]]);
    assert.deepEqual(ruleLines(), []);
    // clearing a rule that is not there is fine and writes nothing
    set = await post("/api/shadow/member/rule", { ticker: BOS, stakeBack: false, stop: null });
    assert.deepEqual([set.status, set.body.ok, set.body.rule], [200, true, null]);
    assert.deepEqual(ruleLines(), []);

    // SET: stake back and a stop at half on the Celtics. Nothing goes to the venue.
    set = await post("/api/shadow/member/rule", { ticker: BOS, stakeBack: true, stop: 50 });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual([set.body.ok, set.body.rule.state, set.body.rule.back, set.body.rule.stop], [true, "watching", { atCents: 63, backCents: 5000 }, { percent: 50, atCents: 25, aboutCents: 2500 }]);
    assert.equal(venue.orders.length, 0);
    pos = await get("/api/shadow/positions");
    assert.deepEqual([rowOf(pos.body, BOS).rule.state, rowOf(pos.body, BOS).rule.back.atCents, rowOf(pos.body, BOS).rule.stop.percent], ["watching", 63, 50]);
    assert.equal((await health()).watching, 1);
    // CHANGED: the stop moved to a third; the first rule is replaced, one stands
    set = await post("/api/shadow/member/rule", { ticker: BOS, stakeBack: true, stop: 33 });
    assert.deepEqual([set.body.rule.stop.atCents, (await health()).watching], [16, 1]);
    assert.deepEqual(ruleLines().map((l) => [l.type, l.why ?? null]), [["rule_set", null], ["rule_ended", "replaced"], ["rule_set", null]]);

    // WATCHED: the bid is at 52c, between the levels; a read finds nothing to do
    reads = venue.marketReads;
    await worker.memberRulesTick();
    assert.equal(venue.marketReads, reads + 1, "one read of the member's watched markets");
    assert.equal(venue.orders.length, 0);

    // STAKE BACK RUNS: 64c for 50 and 63c for 100. 80 at a limit of 63c returns the $50.
    book("m-bos", [["0.64", "50"], ["0.63", "100"]], [["0.66", "200"]]);
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, 1);
    assert.deepEqual([venue.orders[0].action, venue.orders[0].market_id, venue.orders[0].order_type, venue.orders[0].price, venue.orders[0].quantity], ["sell", "m-bos", "limit", "0.63", "80"]);
    assert.match(String(venue.orders[0].client_order_id), /^atticus-rule-/);
    // the lock on the member's own record, written from the fills: 50 at 64c and 30 at 63c is $50.90
    let lines = ledgerLines();
    assert.equal(lines.length, 1);
    const L = lines[0];
    assert.deepEqual([L.type, L.ticker, L.route, L.source, L.holder, L.holderVenue, L.contracts, L.entryCents], ["open", BOS, "member_sale", "lock", alias, "stx", 100, 50]);
    assert.deepEqual([L.creditCents, L.takeCents, L.hedgeCostCents, L.hedgeUnitsMilli, L.tier ?? null], [0, 0, 0, 0, null], "nothing of ours is in it");
    assert.deepEqual([L.memberSale.soldContracts, L.memberSale.keptContracts, L.memberSale.cashNowCents, L.memberSale.floorTotalCents, L.memberSale.capTotalCents], [80, 20, 5090, 5090, 5090 + 2000]);
    assert.ok(L.memberSale.cashNowCents >= 5000, "the stake is back");
    assert.deepEqual(L.memberSale.compared, { at: L.at, ok: false, reason: "rule", sent: false });
    assert.deepEqual([L.memberRule.kind, L.memberRule.atCents, L.memberRule.setAt, typeof L.memberRule.id], ["stake_back", 63, set.body.rule.setAt, "string"]);
    // the row is a lock now, as if tapped; the rule is done and offers nothing more; the news says it once
    pos = await get("/api/shadow/positions?fresh=1");
    const locked = rowOf(pos.body, BOS);
    assert.deepEqual([locked.contracts, locked.lock.status, locked.lock.route, locked.lock.memberRule, locked.rulePlan ?? null, locked.rule ?? null], [20, "open", "member_sale", { kind: "stake_back", atCents: 63 }, null, null]);
    assert.deepEqual(pos.body.rules.news.map((n: Any) => [n.ticker, n.side, n.ran, n.cashCents, n.partial]), [[BOS, "Boston Celtics", "back", 5090, false]]);
    assert.equal((await health()).watching, 0);
    // History carries it with the rule's name
    const hist = await get("/api/shadow/member/history");
    assert.deepEqual(hist.body.records.map((r: Any) => [r.ticker, r.memberRule?.kind]), [[BOS, "stake_back"]]);
    // done is done: the next reads send nothing, and a rule cannot be set on a locked position
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, 1);
    set = await post("/api/shadow/member/rule", { ticker: BOS, stakeBack: false, stop: 50 });
    assert.deepEqual([set.status, set.body.code], [409, "already_on_record"]);

    // THE STOP: 40 Heat at 55c, a stop at half is 27c. A low bid with the offer far away is not a price.
    set = await post("/api/shadow/member/rule", { ticker: MIA, stakeBack: false, stop: 50 });
    assert.deepEqual([set.body.ok, set.body.rule.back, set.body.rule.stop], [true, null, { percent: 50, atCents: 27, aboutCents: 1100 }]);
    book("m-mia", [["0.27", "100"]], [["0.60", "100"]]);
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, 1, "a gapped book closes nobody");
    // two-sided at the level: the hold starts; the order waits for it
    book("m-mia", [["0.27", "100"]], [["0.30", "100"]]);
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, 1, "met, and held first");
    // back above: the hold is over
    book("m-mia", [["0.40", "100"]], [["0.42", "100"]]);
    await new Promise((r) => setTimeout(r, 60));
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, 1);
    // under again: a new hold, from nothing
    book("m-mia", [["0.27", "25"], ["0.26", "100"]], [["0.29", "100"]]);
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, 1, "the earlier seconds under the level do not count");
    await new Promise((r) => setTimeout(r, 60));
    await worker.memberRulesTick();
    // all 40, the limit 2c under the last level the 40 take (26c)
    assert.equal(venue.orders.length, 2);
    assert.deepEqual([venue.orders[1].action, venue.orders[1].market_id, venue.orders[1].price, venue.orders[1].quantity], ["sell", "m-mia", "0.24", "40"]);
    lines = ledgerLines();
    assert.equal(lines.length, 2);
    assert.deepEqual([lines[1].ticker, lines[1].memberRule.kind, lines[1].memberRule.atCents, lines[1].memberSale.soldContracts, lines[1].memberSale.keptContracts, lines[1].memberSale.cashNowCents, lines[1].takeCents], [MIA, "stop_loss", 27, 40, 0, 25 * 27 + 15 * 26, 0]);
    pos = await get("/api/shadow/positions?fresh=1");
    assert.equal(rowOf(pos.body, MIA).ticker, undefined, "nothing is left of the position at the venue");
    assert.deepEqual(pos.body.rules.news.map((n: Any) => [n.ticker, n.ran, n.cashCents]), [[MIA, "stop", 1065], [BOS, "back", 5090]]);

    // NO FILL: the order goes, nothing fills, what is left is cancelled; three of those end the rule
    set = await post("/api/shadow/member/rule", { ticker: DET, stakeBack: true, stop: null });
    assert.equal(set.body.rule.back.atCents, 57);
    book("m-det", [["0.60", "100"]], [["0.62", "100"]]);
    venue.fillMode = "none";
    for (let i = 0; i < RULE_MAX_TRIES; i++) await worker.memberRulesTick();
    assert.equal(venue.orders.length, 2 + RULE_MAX_TRIES);
    assert.deepEqual([venue.orders[2].price, venue.orders[2].quantity], ["0.60", "8"]);
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, 2 + RULE_MAX_TRIES, "ended: no fourth order");
    assert.equal(ledgerLines().length, 2, "no fill writes no lock");
    venue.fillMode = "full";
    pos = await get("/api/shadow/positions?fresh=1");
    assert.deepEqual([rowOf(pos.body, DET).rule.state, rowOf(pos.body, DET).rule.why, rowOf(pos.body, DET).lock], ["ended", "not_filled", null]);
    assert.deepEqual(pos.body.rules.news[0].why, "not_filled");
    // the position is still theirs to lock or to set a new rule on
    set = await post("/api/shadow/member/rule", { ticker: DET, stakeBack: true, stop: null });
    assert.equal(set.body.rule.state, "watching");
    set = await post("/api/shadow/member/rule", { ticker: DET, stakeBack: false, stop: null });
    assert.deepEqual([set.body.ok, set.body.rule], [true, null]);
    assert.equal(rowOf((await get("/api/shadow/positions")).body, DET).rule, undefined, "cleared by the member: nothing to say");

    // A PART FILL is a smaller lock, and ends the rule: one lock per position
    set = await post("/api/shadow/member/rule", { ticker: PHX, stakeBack: false, stop: 33 });
    assert.deepEqual([set.body.rule.stop.atCents, set.body.rule.stop.aboutCents], [19, 990]);
    book("m-phx", [["0.19", "100"]], [["0.21", "100"]]);
    venue.fillMode = "partial";
    await worker.memberRulesTick();
    await new Promise((r) => setTimeout(r, 60));
    await worker.memberRulesTick();
    venue.fillMode = "full";
    lines = ledgerLines();
    assert.deepEqual([lines[2].ticker, lines[2].memberRule.kind, lines[2].memberSale.requestedContracts, lines[2].memberSale.soldContracts, lines[2].memberSale.keptContracts], [PHX, "stop_loss", 50, 25, 25]);
    pos = await get("/api/shadow/positions?fresh=1");
    assert.deepEqual([pos.body.rules.news[0].ticker, pos.body.rules.news[0].ran, pos.body.rules.news[0].partial], [PHX, "stop", true]);
    const ordersSoFar = venue.orders.length;
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, ordersSoFar);

    // A LOCK BY HAND ends the rule on that position
    set = await post("/api/shadow/member/rule", { ticker: DEN, stakeBack: true, stop: 50 });
    assert.equal(set.body.rule.state, "watching");
    const hand = await post("/api/shadow/lock", { ticker: DEN, contracts: 20, venue: "stx" });
    assert.equal(hand.body.ok, true, JSON.stringify(hand.body));
    assert.deepEqual(ruleLines().at(-1)?.why, "locked");
    assert.equal(ledgerLines().at(-1)?.memberRule, undefined, "a lock by hand names no rule");

    // THE POSITION CHANGED at the venue (the member closed some there): the rule was set on what it was
    set = await post("/api/shadow/member/rule", { ticker: SAC, stakeBack: true, stop: 50 });
    assert.equal(set.body.rule.state, "watching");
    venue.positions.find((p) => p.market_id === "m-sac")!.position = "12.00";
    pos = await get("/api/shadow/positions?fresh=1");
    assert.deepEqual([rowOf(pos.body, SAC).rule.state, rowOf(pos.body, SAC).rule.why, rowOf(pos.body, SAC).contracts], ["ended", "position_changed", 12]);
    // and one that changes between the read and the order is caught at the order: nothing is sent
    set = await post("/api/shadow/member/rule", { ticker: SAC, stakeBack: true, stop: null });
    assert.equal(set.body.rule.back.atCents, 54, "12 at 40c: 9 contracts have to bring $4.80");
    venue.positions.find((p) => p.market_id === "m-sac")!.position = "6.00";
    book("m-sac", [["0.70", "100"]], [["0.72", "100"]]);
    const before = venue.orders.length;
    await worker.memberRulesTick();
    assert.equal(venue.orders.length, before);
    assert.deepEqual(ruleLines().at(-1)?.why, "position_changed");

    // DISCONNECT: every rule the member has standing ends with the grant
    set = await post("/api/shadow/member/rule", { ticker: SAC, stakeBack: true, stop: null });
    assert.equal(set.body.rule.state, "watching");
    assert.equal((await health()).watching, 1);
    assert.equal((await post("/api/shadow/member/disconnect", {})).body.disconnected, true);
    assert.equal((await health()).watching, 0);
    assert.deepEqual(ruleLines().at(-1)?.why, "disconnected");
    reads = venue.marketReads;
    await worker.memberRulesTick();
    assert.equal(venue.marketReads, reads, "nothing watched, nothing read");
    set = await post("/api/shadow/member/rule", { ticker: SAC, stakeBack: true, stop: null });
    assert.deepEqual([set.status, set.body.code], [409, "member_not_connected"]);

    // THE RECORD: the rules file replays to what the service holds, and carries no token
    const raw = readFileSync(rulesPath, "utf8");
    assert.ok(!/stxapp_|Bearer|refresh/i.test(raw), "never a token");
    const replayed = new MemberRuleStore(rulesPath).all();
    assert.equal(replayed.filter((r) => r.state === "watching").length, 0);
    assert.deepEqual(replayed.filter((r) => r.state === "done").map((r) => [r.ticker, r.ran?.kind, r.ran?.filledContracts, r.ran?.cashCents]), [[BOS, "back", 80, 5090], [MIA, "stop", 40, 1065], [PHX, "stop", 25, 475]]);
    assert.ok(replayed.every((r) => r.member === alias && r.holder === alias));
  } finally {
    worker.server.close();
    venue.close();
  }
});
