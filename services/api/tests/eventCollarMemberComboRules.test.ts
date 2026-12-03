/**
 * A member's rules on a combination ticket, and a rule asked for with a buy (memberRules.ts and
 * its routes on the shadow worker). A ticket has no book, so its stop is the venue's own cash out
 * for the whole ticket, watched through the picks' prices and decided by the firms' amount; its
 * stake back is a buy of the other club at the last pick, from the member's balance. The
 * arithmetic first (levels, the estimate, the hold, the cover's size, the identity), then the
 * whole path against a stand-in venue with its combo socket.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemberSessions, comboTickerOf, memberAppConfigFromEnv } from "../src/eventCollar/crossVenue/memberApp";
import {
  COMBO_STOP_NEAR_PERCENT,
  MemberRuleStore,
  comboFloorOf,
  comboRulePlanView,
  comboRuleTermsFor,
  comboStopFirstRead,
  comboWorthScaled,
  comboStopNear,
  comboStopPlansOf,
  comboStopStep,
  comboWorthOf,
  coverOrderOf,
  replayRuleEvents,
  ruleView,
  type ComboLegRead,
  type MemberRule,
} from "../src/eventCollar/crossVenue/memberRules";
import type { VenueLevel } from "../src/eventCollar/crossVenue/memberSale";
import type { GameMarketRow, OneQuoteResult } from "../scripts/eventProtectXDemoService";
import { standInCombo, standInMarket, standInNickname, standInOther, standInWordCombo, venueStandIn } from "./eventCollarMemberVenueStandIn";
import { memberAppHtml } from "../scripts/memberAppHtml";

const DOLLAR = 1_000_000;
const level = (cents: number, contracts: number): VenueLevel => ({ priceMicro: cents * 10_000, quantityMilli: contracts * 1000 });
// a ticket of 100 contracts that cost $10 and pays $100
const TICKET = { venueContracts: 100, costCents: 1000, maxPriceMicro: DOLLAR };

// ---------------------------------------------------------------------------
// the arithmetic
// ---------------------------------------------------------------------------

test("a ticket's stop: two thirds, half or a third of what it cost, as cash for the whole ticket, down; a level under a cent a contract is not offered", () => {
  assert.deepEqual(comboStopPlansOf(TICKET), [
    { percent: 67, atCashCents: 670 },
    { percent: 50, atCashCents: 500 },
    { percent: 33, atCashCents: 330 },
  ]);
  // $9.99: the shares round down
  assert.deepEqual(comboStopPlansOf({ ...TICKET, costCents: 999 }).map((s) => s.atCashCents), [669, 499, 329]);
  // a long shot: 500 contracts for $5.00 is a cent each; no share of it is a cent a contract
  assert.deepEqual(comboStopPlansOf({ venueContracts: 500, costCents: 500, maxPriceMicro: DOLLAR }), []);
  // 500 for $12: two thirds ($8.04) and half ($6.00) are; a third ($3.96) is not
  assert.deepEqual(comboStopPlansOf({ venueContracts: 500, costCents: 1200, maxPriceMicro: DOLLAR }).map((s) => s.percent), [67, 50]);
  assert.deepEqual([comboStopPlansOf({ ...TICKET, venueContracts: 0 }), comboStopPlansOf({ ...TICKET, costCents: 0 })], [[], []]);
});

test("roughly what a ticket is worth: what it pays times each open pick's best bid; nothing once a pick has missed; unknown when an open pick has no bid", () => {
  const leg = (state: ComboLegRead["state"], bidCents: number | null): ComboLegRead => ({ state, bidMicro: bidCents === null ? null : bidCents * 10_000, maxPriceMicro: bidCents === null ? null : DOLLAR });
  // $100 x 0.50 x 0.60 x 0.40
  assert.equal(comboWorthOf(10_000, [leg("pending", 50), leg("live", 60), leg("pending", 40)]), 1200);
  // a pick that is in counts as 1, as does one voided
  assert.equal(comboWorthOf(10_000, [leg("won", null), leg("void", null), leg("pending", 40)]), 4000);
  assert.equal(comboWorthOf(10_000, [leg("won", null), leg("lost", null), leg("pending", 40)]), 0);
  assert.equal(comboWorthOf(10_000, [leg("pending", 50), leg("pending", null)]), null);
  assert.equal(comboWorthOf(10_000, []), null);
  // contracts that pay 50c: the bid is against what one pays
  assert.equal(comboWorthOf(10_000, [{ state: "pending", bidMicro: 250_000, maxPriceMicro: 500_000 }]), 5000);
});

test("when the firms are asked: the estimate within half again of the level, or no estimate; the firms' amount decides, held; the accept's floor is a twentieth under", () => {
  const stop = { percent: 50 as const, atCashCents: 500 };
  assert.equal(COMBO_STOP_NEAR_PERCENT, 150);
  assert.deepEqual([comboStopNear(stop, 751), comboStopNear(stop, 750), comboStopNear(stop, 0), comboStopNear(stop, null)], [false, true, true, true]);
  // over the level: nothing, and the hold starts again
  assert.deepEqual(comboStopStep(stop, 501, 1000, 400, 30_000), { fire: false, underSinceMs: null });
  // at the level: the hold starts, and runs
  assert.deepEqual(comboStopStep(stop, 500, 1000, null, 30_000), { fire: false, underSinceMs: 1000 });
  assert.deepEqual(comboStopStep(stop, 420, 30_999, 1000, 30_000), { fire: false, underSinceMs: 1000 });
  assert.deepEqual(comboStopStep(stop, 420, 31_000, 1000, 30_000), { fire: true, underSinceMs: 1000 });
  assert.deepEqual(comboStopStep(stop, 420, 1000, null, 0), { fire: true, underSinceMs: 1000 });
  assert.deepEqual([comboFloorOf(480), comboFloorOf(999), comboFloorOf(1)], [456, 949, 1]);
});

test("stake back at the last pick, the order: the fewest contracts of the other club whose pay less their cost is the stake, on the offers that hold them, never more than the ticket pays dollars", () => {
  // the other club at 40c: each contract nets 60c if the last pick misses, so $10 takes 17
  assert.deepEqual(coverOrderOf([level(40, 100)], 1000, DOLLAR, 100), { contracts: 17, limitPriceCents: 40, maxCostCents: 680, paysCents: 1700 });
  // the first level holds 10: the order reaches the next, and is sized at that price (45c: 19)
  assert.deepEqual(coverOrderOf([level(40, 10), level(45, 100)], 1000, DOLLAR, 100), { contracts: 19, limitPriceCents: 45, maxCostCents: 855, paysCents: 1900 });
  // every whole fill returns the stake: pays less cost is the stake or more, and one contract fewer is not
  for (const [ask, stake] of [[40, 1000], [7, 333], [88, 250], [50, 1]] as const) {
    const o = coverOrderOf([level(ask, 10_000)], stake, DOLLAR, 10_000);
    assert.ok(o);
    assert.ok(o.paysCents - o.maxCostCents >= stake, `${ask}c, $${stake / 100}`);
    assert.ok((o.contracts - 1) * (100 - ask) < stake);
  }
  // the last pick is the long shot: the other club at 90c would take 100 contracts, more than a ticket paying $40 allows
  assert.equal(coverOrderOf([level(90, 500)], 1000, DOLLAR, 40), null);
  assert.deepEqual(coverOrderOf([level(75, 500)], 1000, DOLLAR, 40)?.contracts, 40);
  // offers too thin to hold it, no offers, an offer over 95c, a cap of nothing
  assert.equal(coverOrderOf([level(40, 16)], 1000, DOLLAR, 100), null);
  assert.equal(coverOrderOf([], 1000, DOLLAR, 100), null);
  assert.equal(coverOrderOf([level(96, 10_000)], 100, DOLLAR, 10_000), null);
  assert.equal(coverOrderOf([level(40, 100)], 1000, DOLLAR, 0), null);
  // contracts that pay 50c: 20c each leaves 30c, so $3 takes 10
  assert.deepEqual(coverOrderOf([{ priceMicro: 200_000, quantityMilli: 50_000 }], 300, 500_000, 100), { contracts: 10, limitPriceCents: 20, maxCostCents: 200, paysCents: 500 });
});

test("what a member may ask for on a ticket: the stop where the venue cashes combos out, stake back where the last pick can be covered; a stop the firms' amount has already reached is refused", () => {
  const can = { stops: true, lastPick: true, cashCents: null };
  assert.deepEqual(comboRuleTermsFor(TICKET, { stakeBack: true, stop: 50 }, can), { ok: true, stop: { percent: 50, atCashCents: 500 }, lastPick: true });
  assert.deepEqual(comboRuleTermsFor(TICKET, { stakeBack: false, stop: 33 }, can), { ok: true, stop: { percent: 33, atCashCents: 330 }, lastPick: false });
  assert.deepEqual(comboRuleTermsFor(TICKET, { stakeBack: true, stop: null }, { ...can, stops: false }), { ok: true, stop: null, lastPick: true });
  assert.deepEqual(comboRuleTermsFor(TICKET, { stakeBack: true, stop: null }, { ...can, lastPick: false }), { ok: false, code: "back_unavailable" });
  assert.deepEqual(comboRuleTermsFor(TICKET, { stakeBack: false, stop: 50 }, { ...can, stops: false }), { ok: false, code: "stop_unavailable" });
  assert.deepEqual(comboRuleTermsFor({ venueContracts: 500, costCents: 500, maxPriceMicro: DOLLAR }, { stakeBack: false, stop: 50 }, can), { ok: false, code: "stop_unavailable" });
  // the firms are at $5.00 now: a stop at half would run at once
  assert.deepEqual(comboRuleTermsFor(TICKET, { stakeBack: false, stop: 50 }, { ...can, cashCents: 500 }), { ok: false, code: "stop_met" });
  assert.equal(comboRuleTermsFor(TICKET, { stakeBack: false, stop: 50 }, { ...can, cashCents: 501 }).ok, true);
  // what the page draws: cash levels, and the level already reached marked
  assert.deepEqual(comboRulePlanView(TICKET, { ...can, cashCents: 500 }), {
    combo: true,
    back: { lastPick: true, backCents: 1000 },
    stops: [
      { percent: 67, cashCents: 670, met: true },
      { percent: 50, cashCents: 500, met: true },
      { percent: 33, cashCents: 330 },
    ],
    // and where the ticket stands now, beside them
    nowCents: 500,
  });
  assert.deepEqual(comboRulePlanView(TICKET, { stops: false, lastPick: false, cashCents: null }), { combo: true, back: null, stops: [] });
  assert.equal("nowCents" in comboRulePlanView(TICKET, can), false, "no amount standing: none is shown");
  assert.equal("nowCents" in comboRulePlanView(TICKET, { stops: false, lastPick: true, cashCents: 500 }), false, "no stop here: nothing to read it against");
});

test("a ticket's stop runs only on a fall it saw: the firms' amount over the level arms it, on the record; a first amount already at the level ends it unrun", () => {
  const stop = { percent: 50 as const, atCashCents: 500 };
  assert.deepEqual([comboStopFirstRead(stop, 501), comboStopFirstRead(stop, 500), comboStopFirstRead(stop, 1)], ["armed", "already_met", "already_met"]);
  // the picks' estimate read as the firms last paid against it: $6.00 against $13.31 puts a ticket the picks call $11.52 at $5.19,
  // near a $5.00 stop where $11.52 is not; never scaled up, and left as it is with nothing seen or nothing to scale by
  assert.deepEqual([comboWorthScaled(1152, { cashCents: 600, worthCents: 1331 }), comboStopNear(stop, 1152), comboStopNear(stop, 519)], [519, false, true]);
  assert.deepEqual([comboWorthScaled(1152, { cashCents: 3000, worthCents: 1331 }), comboWorthScaled(1152, null), comboWorthScaled(null, { cashCents: 600, worthCents: 1331 }), comboWorthScaled(1152, { cashCents: 600, worthCents: 0 })], [1152, 1152, null, 1152]);
  const rule: MemberRule = {
    id: "ra1", member: "m-a", holder: "m-a", ticker: "STXCOMBO-M-A1", marketId: "m-a1", sideName: "2-leg combo", eventTitle: "A + B", eventTimeIso: "2026-12-04T03:00:00.000Z",
    contracts: 100, venueContracts: 100, costCents: 1000, entryCents: 10, maxPriceMicro: DOLLAR, back: null, stop: null,
    combo: { stop, lastPick: false, legs: 2, firstStartIso: "2026-12-04T00:00:00.000Z", armed: false },
    state: "watching", setAt: "2026-12-03T18:00:00.000Z", untilMs: Date.parse("2026-12-05T09:00:00.000Z"), tries: 0,
  };
  // the arming replays, and leaves the line the rule was set with as it was written
  const [armed] = replayRuleEvents([{ type: "rule_set", at: rule.setAt, rule }, { type: "rule_armed", at: "t1", id: "ra1", cashCents: 900 }]);
  assert.deepEqual([armed.combo?.armed, armed.state, rule.combo?.armed], [true, "watching", false]);
  // a rule written before arming was kept has no word either way: it is not armed until it sees an amount over its level
  const { armed: _unsaid, ...older } = rule.combo!;
  assert.equal(replayRuleEvents([{ type: "rule_set", at: rule.setAt, rule: { ...rule, combo: older } }])[0].combo?.armed, undefined);
  // an arming after the rule ended, or of a rule with no stop, changes nothing
  assert.equal(replayRuleEvents([{ type: "rule_set", at: rule.setAt, rule }, { type: "rule_ended", at: "t1", id: "ra1", why: "stop_met" }, { type: "rule_armed", at: "t2", id: "ra1", cashCents: 900 }])[0].combo?.armed, false);
  const dir = mkdtempSync(join(tmpdir(), "rule-armed-"));
  const path = join(dir, "rules.jsonl");
  const store = new MemberRuleStore(path);
  store.set(rule);
  assert.equal(store.get("ra1")?.combo?.armed, false);
  assert.equal(store.armed("ra1", "t1", 900)?.combo?.armed, true);
  store.armed("ra1", "t2", 950);
  const written = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; cashCents?: number });
  assert.deepEqual(written.map((l) => [l.type, l.cashCents]), [["rule_set", undefined], ["rule_armed", 900]], "written once");
  assert.equal(new MemberRuleStore(path).get("ra1")?.combo?.armed, true, "kept across a restart");
  store.set({ ...rule, id: "ra2", combo: { stop: null, lastPick: true, legs: 2, firstStartIso: null } });
  assert.equal(store.armed("ra2", "t3", 900), null);
  assert.equal(store.end("ra1", "t4", "stop_met")?.why, "stop_met");
  assert.equal(store.armed("ra1", "t5", 900), null);

  // A STOP WITH STAKE BACK: the stop comes off alone on a first amount already at its level; the stake back stands on
  const both: MemberRule = { ...rule, id: "rb1", combo: { stop, lastPick: true, legs: 2, firstStartIso: null, armed: false } };
  store.set(both);
  store.under.set("rb1", 1);
  const off = store.stopOff("rb1", "t6", 400);
  assert.deepEqual([off?.state, off?.combo, off?.stopOff, store.under.has("rb1")], ["watching", { stop: null, lastPick: true, legs: 2, firstStartIso: null }, { at: "t6", cashCents: 400 }, false]);
  assert.deepEqual([ruleView(off!).back, ruleView(off!).stop, ruleView(off!).stopOff, "stopOff" in ruleView(store.get("ra2")!)], [{ lastPick: true, backCents: 1000 }, null, true, false]);
  assert.equal(store.stopOff("rb1", "t7", 300), null, "once: there is no stop left on it");
  assert.equal(JSON.parse(readFileSync(path, "utf8").trim().split("\n").at(-1) as string).type, "rule_stop_off");
  const again = new MemberRuleStore(path).get("rb1");
  assert.deepEqual([again?.state, again?.combo?.stop, again?.combo?.lastPick, again?.stopOff], ["watching", null, true, { at: "t6", cashCents: 400 }], "kept across a restart");
  // not off a rule that is only a stop (that one ends), nor off a stop that is armed (that one runs)
  store.set({ ...rule, id: "rb2" });
  store.set({ ...both, id: "rb3", combo: { ...both.combo!, armed: true } });
  assert.deepEqual([store.stopOff("rb2", "t8", 400), store.stopOff("rb3", "t8", 400), store.get("rb3")?.combo?.stop], [null, null, stop]);
  assert.equal(replayRuleEvents([{ type: "rule_set", at: rule.setAt, rule }, { type: "rule_stop_off", at: "t1", id: "ra1", cashCents: 400 }])[0].combo?.stop, stop);
});

test("the identity on a ticket: with the stop or with stake back at the last pick, the member, the other side and the venue sum to what the ticket pays less what it cost, and ours is nothing", () => {
  const S = 1000;
  const P = 10_000;
  for (const fee of [0, 23]) {
    // the stop ran: the whole ticket cashed out to a firm for $4.80
    const C = 480;
    for (const allWin of [true, false]) {
      const member = C - S - fee;
      const firm = (allWin ? P : 0) - C;
      assert.equal(member + firm + fee, (allWin ? P : 0) - S, `stop, ${allWin ? "every pick wins" : "a pick misses"}, fee ${fee}`);
    }
    // stake back ran at the last pick: 17 of the other club at 40c
    const o = coverOrderOf([level(40, 100)], S, DOLLAR, P / 100);
    assert.ok(o);
    const B = o.maxCostCents;
    const k = o.paysCents;
    for (const lastWins of [true, false]) {
      const member = (lastWins ? P : k) - S - B - fee;
      const sellers = B - (lastWins ? 0 : k);
      assert.equal(member + sellers + fee, (lastWins ? P : 0) - S, `stake back, last pick ${lastWins ? "wins" : "misses"}, fee ${fee}`);
    }
    // the last pick misses: the member is not behind, before the venue's own fee
    assert.ok(k - S - B >= 0);
    // and it still wins when the last pick does
    assert.ok(P - S - B > 0);
  }
});

test("the record of a ticket's rule: its parts replay, and the page is told cash for the stop and the last pick for stake back", () => {
  const rule: MemberRule = {
    id: "rc1",
    member: "m-aaaaaaaaaaaaaaaa",
    holder: "m-aaaaaaaaaaaaaaaa",
    ticker: "STXCOMBO-M-C1",
    marketId: "m-c1",
    sideName: "3-leg combo",
    eventTitle: "Boston Celtics + Miami Heat + Denver Nuggets",
    eventTimeIso: "2026-12-04T03:00:00.000Z",
    contracts: 100,
    venueContracts: 100,
    costCents: 1000,
    entryCents: 10,
    maxPriceMicro: DOLLAR,
    back: null,
    stop: null,
    combo: { stop: { percent: 50, atCashCents: 500 }, lastPick: true, legs: 3, firstStartIso: "2026-12-04T00:00:00.000Z" },
    state: "watching",
    setAt: "2026-12-03T18:00:00.000Z",
    untilMs: Date.parse("2026-12-05T09:00:00.000Z"),
    tries: 0,
  };
  assert.deepEqual(ruleView(rule), { id: "rc1", state: "watching", setAt: rule.setAt, combo: true, back: { lastPick: true, backCents: 1000 }, stop: { percent: 50, cashCents: 500 } });
  const ran = { kind: "cover" as const, at: "2026-12-04T02:00:00.000Z", requestedContracts: 17, filledContracts: 17, cashCents: 0, orderId: "ord-9", side: "Utah Jazz", spentCents: 680, paysCents: 1700 };
  const [after] = replayRuleEvents([
    { type: "rule_set", at: rule.setAt, rule },
    { type: "rule_try", at: "t1", id: "rc1", kind: "cover", contracts: 17, limitPriceCents: 40, note: "no fill" },
    { type: "rule_ran", at: ran.at, id: "rc1", ran },
    { type: "rule_ended", at: "t3", id: "rc1", why: "balance" },
  ]);
  assert.deepEqual([after.state, after.tries, after.why ?? null, after.combo?.stop?.atCashCents], ["done", 1, null, 500]);
  assert.deepEqual(ruleView(after).ran, { kind: "cover", at: ran.at, cashCents: 0, filledContracts: 17, requestedContracts: 17, side: "Utah Jazz", spentCents: 680, paysCents: 1700 });
  const store = new MemberRuleStore(null);
  store.set(rule);
  store.notBefore.set("rc1", 5);
  assert.equal(store.end("rc1", "t", "over_cap")?.why, "over_cap");
  assert.equal(store.notBefore.has("rc1"), false);
});

// ---------------------------------------------------------------------------
// the routes, against a stand-in venue with its combo socket
// ---------------------------------------------------------------------------

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const START = new Date(Date.now() + 3 * 3_600_000).toISOString();
const DAY = START.slice(2, 10).replace(/-/g, "");
const tickerOf = (code: string) => `KXNBAGAME-${DAY}X${code}-${code}`;
const [SAC, PHX, POR, OKC] = ["SAC", "PHX", "POR", "OKC"].map(tickerOf);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("the member page: a combo's rule is drawn in cash and at the last pick, a rule can be picked on the buy ticket and on the combo slip and goes with the buy, and the script still parses", () => {
  const html = memberAppHtml({ venueName: "STX", configured: true, recordUrl: "https://record.example", buy: true, lastLeg: true, rules: true });
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  // compiled, not run: a slip in the page's one long script is a blank page for every member
  for (const body of scripts) assert.doesNotThrow(() => new Function(body), "the page's script parses");
  const has = (needle: string, times = 1) => assert.equal(html.split(needle).length - 1, times, needle);
  // How it works says what the two rules are on a combo, and that stake back there spends the balance
  has("<p>On a combo, stop loss cashes out the whole ticket once STX's price for it is at the amount you pick or under. Stake back waits for the last pick, then buys the other team in that game from your STX balance, so a miss there still brings back what the ticket cost.</p>");
  has("Set once, on a pick you hold or with the buy; a rule runs on its own, with this page closed.");
  // the section: cash for the whole ticket, the last pick, and the one line that says whose money the buy is
  has(`"At the last pick · <b>" + usd(plan.back.backCents) + "</b> back if it misses"`);
  // the stop's row says where the position stands now beside its levels: a combo's cash out, a single pick's bid
  has(`"Whole ticket out at <b>" + usd(picked.cashCents) + "</b>" + (now ? " · now " + now : " or under")`);
  has(`"At " + cents(picked.atCents) + " · about <b>" + usd(picked.aboutCents) + "</b> back" + (now ? " · now " + now : "")`);
  has(`: now ? (o.stopOff ? "Ended · already at the stop · now " : "Now ") + now : o.stopOff ? "Ended · already at the stop" : "";`);
  // a stop that came off while the stake back stands: on the closed row, in the open one, and said once on a page opened later
  has(`ruleBits(r) + (r.stopOff ? " · Stop ended" : "")`);
  has(`stopOff: !!(r && r.stopOff)`);
  has(`(n.stopOnly ? "Stop ended · " : "Rule ended · ") + who`);
  has(`const met = (s) => !!s.met || (combo && o.now != null && o.now <= s.cashCents);`);
  has(`t && isWhole(p, t) && t.cashNowCents != null ? t.cashNowCents : plan.nowCents != null ? plan.nowCents : null`);
  has(`'<div class="ael-fine">Stake back buys the other team from your ' + esc(VN) + " balance</div>"`);
  has(`(combo ? usd(s.cashCents) : cents(s.atCents))`);
  // a combo with no price standing, and one on its last pick, still reach the rule
  has("ruleFoot(p, st) + legsHtml(p)", 2);
  // a closed row, a rule that ended on its own, and what ran while nobody looked
  has(`const RULE_END = { not_filled: "no fill", balance: "balance short", over_cap: "over the buy limit", stop_met: "already at the stop" };`);
  has(`n.ran === "cover" ? "Stake back ran · bought <b>" + esc(nickOf(n.coverSide)) + "</b> · " + usd(n.spentCents || 0) + (n.partial ? " · part filled" : "")`);
  has(`lineHtml("off", b.byRule ? "Stake back" : "Bought"`);
  has(`(mr.atCashCents != null ? usd(mr.atCashCents) + " for the ticket" : cents(mr.atCents))`);
  // with a buy: closed until asked for, nothing picked for the member, sent only when something is picked; the answer says on, or not on and why
  has(`{ open: false, back: false, stop: null }`, 5);
  has(`(w ? ruleBits(w, true) : "Set a rule")`);
  has(`rule ? { rule: rule } : {}`, 2);
  has(`'<div class="ael-fine ael-warn">Rule not set · ' + esc(d.ruleError) + "</div>"`);
  has(`(o.withBuy ? "Set when the buy fills · runs" : "Runs") + " with this page closed"`);
});

test("shadow worker rules on a combo: a stop is the venue's cash out for the whole ticket, armed by an amount over its level, asked for only near its level and run after the hold with a floor; stake back buys the other club at the last pick from the balance; a ticket listed by its picks' words stands on its games; a rule asked for with a buy is set from the fill", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-combo-rules-"));
  process.env.NODE_ENV = "test";
  process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = join(dir, "lock-ledger.jsonl");
  process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
  process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
  process.env.EVENT_X_ADMIN_TOKEN = "op-secret";
  process.env.EVENT_SHADOW_LOCK_KEY = "lock-key-0123456789";
  for (const k of ["MEMBER_APP_HOST", "MEMBER_APP_HOSTNAME", "MEMBER_APP_BUY", "MEMBER_APP_BUYS_PATH", "MEMBER_APP_RULES", "MEMBER_APP_RULES_PATH", "MEMBER_APP_ACCESS_CODES", "EVENT_SHADOW_TERMS_VERSION", "EVENT_SHADOW_TERMS_URL"]) delete process.env[k];
  const worker = await import("../scripts/eventShadowWorker");
  const venue = await venueStandIn(0, { combos: true });
  const firm = venue.combo!;
  firm.answerAfterMs = 5;
  const book = (id: string, bids: Array<[string, string]>, offers: Array<[string, string]>) => {
    venue.markets[id] = { ...venue.markets[id], bids: bids.map(([price, quantity]) => ({ price, quantity })), offers: offers.map(([price, quantity]) => ({ price, quantity })) };
  };
  const game = (id: string, home: string, away: string, bid: string, ask: string) => {
    venue.markets[id] = standInMarket(id, home, away, START, [[bid, "200"]], [[ask, "200"]]);
  };
  game("m-bos", "Boston Celtics", "Los Angeles Lakers", "0.52", "0.54");
  game("m-mia", "Miami Heat", "New York Knicks", "0.56", "0.58");
  game("m-den", "Denver Nuggets", "Utah Jazz", "0.64", "0.66");
  game("m-sac", "Sacramento Kings", "Golden State Warriors", "0.45", "0.47");
  game("m-phx", "Phoenix Suns", "Dallas Mavericks", "0.10", "0.47");
  game("m-por", "Portland Trail Blazers", "Houston Rockets", "0.48", "0.50");
  game("m-okc", "Oklahoma City Thunder", "Memphis Grizzlies", "0.58", "0.60");
  // the other club in the Nuggets' and the Heat's games, each its own market
  venue.markets["m-uta"] = standInOther(venue.markets["m-den"], "m-uta", [["0.34", "200"]], [["0.40", "200"]]);
  venue.markets["m-nyk"] = standInOther(venue.markets["m-mia"], "m-nyk", [["0.40", "200"]], [["0.90", "500"]]);
  // c1: three picks open, 100 contracts for $10 (pays $100). c2: down to its last pick already, 50 for $15. c3 and c4: two picks open, 40 for $10.
  venue.markets["m-c1"] = standInCombo("m-c1", START, [{ market_id: "m-bos" }, { market_id: "m-mia" }, { market_id: "m-den" }]);
  venue.markets["m-c2"] = standInCombo("m-c2", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-den" }]);
  venue.markets["m-c3"] = standInCombo("m-c3", START, [{ market_id: "m-bos" }, { market_id: "m-den" }]);
  venue.markets["m-c4"] = standInCombo("m-c4", START, [{ market_id: "m-bos" }, { market_id: "m-mia" }]);
  // c5 and c6: two picks open, 40 for $10, for a stop set while the firms say nothing
  venue.markets["m-c5"] = standInCombo("m-c5", START, [{ market_id: "m-mia" }, { market_id: "m-den" }]);
  venue.markets["m-c6"] = standInCombo("m-c6", START, [{ market_id: "m-bos" }, { market_id: "m-den" }]);
  // c7: the same again, for firms that pay well under the picks' prices multiplied
  venue.markets["m-c7"] = standInCombo("m-c7", START, [{ market_id: "m-bos" }, { market_id: "m-den" }]);
  // w1: a ticket built on the venue itself, as the venue lists one: no leg list, the picks as words ("Red Wings, Maple Leafs"),
  // each a nickname of two words, in a league the configured competition map does not name, and no short name on the listing
  const ice = (id: string, home: string, away: string) => {
    venue.markets[id] = standInMarket(id, home, away, START, [["0.50", "200"]], [["0.52", "200"]], { competition: "NHL", sport: "hockey" });
  };
  ice("m-det", "Detroit Red Wings", "Ottawa Senators");
  ice("m-tor", "Toronto Maple Leafs", "Boston Bruins");
  // the Senators play again the night after, at home: a market on the Senators, not on the Red Wings
  venue.markets["m-ott"] = standInMarket("m-ott", "Ottawa Senators", "Detroit Red Wings", new Date(Date.parse(START) + 24 * 3_600_000).toISOString(), [["0.50", "200"]], [["0.52", "200"]], { competition: "NHL", sport: "hockey" });
  // a club in another league whose name ends in the same word as a pick bought later, playing sooner: by name it would be taken for it
  venue.markets["m-thu"] = standInMarket("m-thu", "Tulsa Thunder", "Reno Aces", new Date(Date.now() + 3_600_000).toISOString(), [["0.50", "200"]], [["0.52", "200"]], { competition: "NHL", sport: "hockey" });
  venue.markets["m-w1"] = standInWordCombo("m-w1", START, ["Detroit Red Wings", "Toronto Maple Leafs"], new Date(Date.now() - 3_600_000).toISOString());
  assert.deepEqual([venue.markets["m-w1"].question, (venue.markets["m-w1"] as { legs?: unknown }).legs, standInNickname("Portland Trail Blazers")], ["Red Wings, Maple Leafs", undefined, "Trail Blazers"]);
  venue.positions = [
    { market_id: "m-c1", position: "100.00", average_open_premium: "-0.10" },
    { market_id: "m-c2", position: "50.00", average_open_premium: "-0.30" },
    { market_id: "m-c3", position: "40.00", average_open_premium: "-0.25" },
    { market_id: "m-c4", position: "40.00", average_open_premium: "-0.25" },
    { market_id: "m-c5", position: "40.00", average_open_premium: "-0.25" },
    { market_id: "m-c6", position: "40.00", average_open_premium: "-0.25" },
    { market_id: "m-c7", position: "40.00", average_open_premium: "-0.25" },
    { market_id: "m-w1", position: "40.00", average_open_premium: "-0.25" },
  ];
  const [C1, C2, C3, C4, C5, C6, C7, W1] = ["m-c1", "m-c2", "m-c3", "m-c4", "m-c5", "m-c6", "m-c7", "m-w1"].map(comboTickerOf);
  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: venue.base, MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: KEY_HEX, MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json"), REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" },
    { redirectUri: "http://127.0.0.1/cb", storePath: join(dir, "unused.json") },
  );
  assert.ok(config);
  const row = (ticker: string, sideName: string, league = "nba"): GameMarketRow => ({ ticker, league, sideName, title: "Winner?", dateIso: START.slice(0, 10), closeTimeIso: START, markCents: 50, startIso: START, protectable: true, protectableUntilIso: START });
  // hockey is a league this service lists games for; the competition map below names basketball only
  const rows = [row(SAC, "Sacramento Kings"), row(PHX, "Phoenix Suns"), row(POR, "Portland Trail Blazers"), row(OKC, "Oklahoma City Thunder"), row(`KXNHLGAME-${DAY}XDET-DET`, "Detroit Red Wings", "nhl")];
  const engine = { listGameMarkets: async (): Promise<GameMarketRow[]> => rows, quoteOne: async (): Promise<OneQuoteResult> => ({ ok: false, code: "unavailable", detail: "not compared here" }) as unknown as OneQuoteResult };
  const rulesPath = join(dir, "member-rules.jsonl");
  worker.wireLockEngine({
    ...engine,
    venueClient: null,
    memberSessions: new MemberSessions(config),
    memberOrder: { waitMs: 60, pollMs: 5 },
    memberInPlay: true,
    memberComboRfq: true,
    memberComboWaits: { quoteMs: 200, tapMs: 300, buyMs: 200, ruleMs: 150 },
    memberBuy: { on: true, maxOrderCents: 10_000, notes: [] },
    memberLastLeg: true,
    memberRules: { on: true, holdMs: 40, path: rulesPath },
  });
  await new Promise<void>((r) => worker.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(worker.server.address() as AddressInfo).port}`;
  type Any = Record<string, any>;
  try {
    const page = await fetch(`${base}/app`);
    const ck = { cookie: (page.headers.get("set-cookie") ?? "").split(";")[0] };
    const pageHeaders = { ...ck, "x-member-app": "1", "content-type": "application/json" };
    const get = async (path: string) => {
      const r = await fetch(`${base}${path}`, { headers: ck });
      return { status: r.status, body: (await r.json()) as Any };
    };
    const post = async (path: string, body: unknown) => {
      const r = await fetch(`${base}${path}`, { method: "POST", headers: pageHeaders, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Any };
    };
    const connectUrl = (await get("/api/shadow/member/connect")).body.url as string;
    const { code, state } = venue.issueCode(connectUrl);
    assert.equal((await fetch(`${base}/api/shadow/member/callback?code=${code}&state=${state}`, { redirect: "manual" })).status, 302);
    const alias = (await get("/api/shadow/member")).body.holder as string;
    const rowOf = (body: Any, ticker: string): Any => (body.positions as Any[]).find((p) => p.ticker === ticker) ?? {};
    const lines = (path: string): Any[] => {
      try {
        return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Any);
      } catch {
        return [];
      }
    };
    const ledgerLines = () => lines(join(dir, `lock-ledger-${alias}.jsonl`));
    const ruleLines = () => lines(rulesPath);
    const buyLines = () => lines(join(dir, "member-buys.jsonl"));
    const frames = (event: string) => firm.received.filter(([e]) => e === event).map(([, p]) => p);
    // the positions are read again (the picks and where each stands), then one beat of the watch
    const beat = async () => {
      const pos = await get("/api/shadow/positions?fresh=1");
      await worker.memberRulesTick();
      return pos.body;
    };

    // WHAT A TICKET'S ROW OFFERS: the stop as cash for the whole ticket, stake back at the last pick while more than one pick is open
    let pos = (await get("/api/shadow/positions?fresh=1")).body;
    assert.deepEqual(rowOf(pos, C1).rulePlan, {
      combo: true,
      back: { lastPick: true, backCents: 1000 },
      stops: [
        { percent: 67, cashCents: 670 },
        { percent: 50, cashCents: 500 },
        { percent: 33, cashCents: 330 },
      ],
    });
    // A TICKET LISTED BY ITS PICKS' WORDS STANDS ON ITS GAMES: each word is placed on the club whose name ends in it, in the
    // venue's listing for every league this service lists, so the row has the game under each pick and stake back can be set
    assert.deepEqual((rowOf(pos, W1).legs as Any[]).map((l) => [l.marketId, l.side, l.opponent, l.state]), [["m-det", "Detroit Red Wings", "Ottawa Senators", "pending"], ["m-tor", "Toronto Maple Leafs", "Boston Bruins", "pending"]]);
    assert.deepEqual(rowOf(pos, W1).rulePlan.back, { lastPick: true, backCents: 1000 });
    // c2 is on its last pick already: the row offers the buy by hand there, and the rule is the stop alone
    assert.deepEqual([rowOf(pos, C2).rulePlan.back, rowOf(pos, C2).rulePlan.stops.map((s: Any) => s.cashCents), Boolean(rowOf(pos, C2).lastLeg)], [null, [1005, 750, 495], true]);
    let set = await post("/api/shadow/member/rule", { ticker: C2, stakeBack: true, stop: null });
    assert.deepEqual([set.status, set.body.ok, set.body.code, set.body.message], [200, false, "back_unavailable", "Stake back isn't available on this ticket."]);
    set = await post("/api/shadow/member/rule", { ticker: comboTickerOf("m-none"), stakeBack: false, stop: 50 });
    assert.deepEqual([set.status, set.body.code], [409, "not_held"]);
    assert.deepEqual(ruleLines(), []);

    // SET on c1: stake back at the last pick and a stop at half. No order goes to the venue. No price stands on the ticket, so the
    // firms are asked once: a level the ticket is already at would be refused here. Their $30.00 is far over $5.00.
    set = await post("/api/shadow/member/rule", { ticker: C1, stakeBack: true, stop: 50 });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual([set.body.rule.state, set.body.rule.combo, set.body.rule.back, set.body.rule.stop], ["watching", true, { lastPick: true, backCents: 1000 }, { percent: 50, cashCents: 500 }]);
    assert.deepEqual([venue.orders.length, frames("cash_out")], [0, [{ market_id: "m-c1" }]]);
    assert.deepEqual(rowOf((await get("/api/shadow/positions")).body, C1).rule.stop, { percent: 50, cashCents: 500 });
    const c1Rule = ruleLines().at(-1)?.rule as Any;
    // the firms' $30.00 was read over the level at the set: the stop is armed from the start
    assert.deepEqual([c1Rule.back, c1Rule.stop, c1Rule.combo, c1Rule.costCents, c1Rule.venueContracts], [null, null, { stop: { percent: 50, atCashCents: 500 }, lastPick: true, legs: 3, firstStartIso: START, armed: true }, 1000, 100]);
    // and the row says where the ticket stands now beside the levels
    assert.equal(rowOf((await get("/api/shadow/positions")).body, C1).rulePlan.nowCents, 3000);

    // WATCHED THROUGH THE PICKS: $100 x 0.52 x 0.56 x 0.64 is about $18.60, well over half again of $5.00: the firms are not asked
    let reads = venue.marketReads;
    await beat();
    assert.ok(venue.marketReads > reads, "the picks' markets are read");
    assert.deepEqual([frames("cash_out").length, firm.openCount()], [1, 1], "far from the level: nothing more is asked of the venue");
    // the Celtics fall to 15c: about $5.37, inside half again of the level. Now the firms' amount is read, on the request already open; their $30.00 is over the level
    book("m-bos", [["0.15", "200"]], [["0.17", "200"]]);
    await beat();
    assert.deepEqual(frames("cash_out"), [{ market_id: "m-c1" }]);
    assert.equal(venue.orders.length, 0);
    // the next beats read the same request: the venue is not asked again
    await beat();
    await beat();
    assert.equal(frames("cash_out").length, 1);
    assert.equal(frames("accept").length, 0);

    // THE FIRMS' AMOUNT DECIDES: $4.80 for the ticket is under $5.00; the hold starts, and nothing is accepted inside it
    const c1Rfq = firm.openOn("m-c1") as string;
    assert.match(c1Rfq, /^[0-9a-f-]{36}$/);
    firm.quote(c1Rfq, "4.80");
    await sleep(20);
    await beat();
    assert.equal(frames("accept").length, 0, "held: not yet");
    // an answer back over the level starts the hold again
    firm.quote(c1Rfq, "6.00");
    await sleep(60);
    await beat();
    assert.equal(frames("accept").length, 0);
    firm.quote(c1Rfq, "4.80");
    await sleep(20);
    await beat();
    assert.equal(frames("accept").length, 0);
    await sleep(60);
    await beat();
    // THE STOP RAN: the whole ticket cashed out, the accept's floor a twentieth under the $4.80 read
    assert.deepEqual(frames("accept").map((p) => [p.rfq_id, p.amount]), [[c1Rfq, "4.56"]]);
    const stopLine = ledgerLines().at(-1) as Any;
    assert.deepEqual(
      [stopLine.type, stopLine.ticker, stopLine.route, stopLine.memberRule.kind, stopLine.memberRule.atCashCents, stopLine.memberRule.atCents, stopLine.memberSale.cashNowCents, stopLine.memberSale.keptContracts, stopLine.memberSale.combo.rfqId, stopLine.creditCents, stopLine.takeCents],
      ["open", C1, "member_sale", "stop_loss", 500, 5, 480, 0, c1Rfq, 0, 0],
    );
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.ran.kind, l.ran.requestedContracts, l.ran.filledContracts, l.ran.cashCents]), [["rule_ran", "stop", 100, 100, 480]]);
    assert.equal(venue.positions.some((p) => p.market_id === "m-c1"), false, "the ticket left the account");
    assert.equal(venue.balance, "254.80");
    // a page opened later is told once: the stop ran, and what came back
    pos = (await get("/api/shadow/positions?fresh=1")).body;
    assert.deepEqual(pos.rules.news.map((n: Any) => [n.ticker, n.combo, n.ran, n.cashCents]), [[C1, true, "stop", 480]]);

    // A PRICE THAT MOVES UNDER THE ACCEPT IS NOT A TRY; a refusal by the firm is
    book("m-bos", [["0.52", "200"]], [["0.54", "200"]]);
    set = await post("/api/shadow/member/rule", { ticker: C2, stakeBack: false, stop: 67 });
    assert.deepEqual(set.body.rule.stop, { percent: 67, cashCents: 1005 });
    await beat();
    assert.deepEqual(frames("cash_out").map((f) => f.market_id), ["m-c1", "m-c2"], "asked once when the stop was set (their $15.00 is over $10.05); $50 x 0.64 is $32, far from the level, so not again");
    book("m-den", [["0.25", "200"]], [["0.27", "200"]]);
    await beat();
    assert.deepEqual(frames("cash_out").at(-1), { market_id: "m-c2" });
    const c2Rfq = firm.openOn("m-c2") as string;
    firm.quote(c2Rfq, "9.00");
    await sleep(20);
    await beat();
    await sleep(60);
    firm.acceptAs = "price_moved";
    await beat();
    assert.equal(frames("accept").length, 2);
    assert.deepEqual([ruleLines().at(-1)?.type, new MemberRuleStore(rulesPath).watchingOn(alias, C2)?.tries], ["rule_set", 0], "the price moved: nothing written, the rule stands");
    firm.acceptAs = "maker_refused";
    await beat();
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.kind, l.note]), [["rule_try", "stop", "venue refused: combo_maker_refused"]]);
    assert.equal(venue.positions.find((p) => p.market_id === "m-c2")?.position, "50.00");
    // the last pick misses: the ticket has settled its way, and the rule ends
    venue.markets["m-c2"] = standInCombo("m-c2", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-den", result: "lost" }]);
    await beat();
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.why]), [["rule_ended", "game_over"]]);
    book("m-den", [["0.64", "200"]], [["0.66", "200"]]);

    // STAKE BACK AT THE LAST PICK. Set on c3 while both picks are open: nothing is watched at the venue for it.
    set = await post("/api/shadow/member/rule", { ticker: C3, stakeBack: true, stop: null });
    assert.deepEqual([set.body.rule.back, set.body.rule.stop], [{ lastPick: true, backCents: 1000 }, null]);
    let orders = venue.orders.length;
    await beat();
    assert.equal(venue.orders.length, orders);
    // the Celtics win: one pick left, the Nuggets. The service buys the Jazz, sized to return the $10: 17 at 40c nets $10.20 if the Nuggets lose
    venue.markets["m-c3"] = standInCombo("m-c3", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-den" }]);
    pos = await beat();
    assert.deepEqual([rowOf(pos, C3).rule.back, Boolean(rowOf(pos, C3).lastLeg)], [{ lastPick: true, backCents: 1000 }, true], "the stake back set earlier stays on the row at the last pick");
    assert.deepEqual(venue.orders.slice(orders).map((o) => [o.action, o.market_id, o.quantity, o.price]), [["buy", "m-uta", "17", "0.40"]]);
    const cover = buyLines().at(-1) as Any;
    assert.deepEqual([cover.type, cover.holder, cover.side, cover.boughtContracts, cover.costCents, cover.payoutCents, cover.cover.comboMarketId, cover.cover.leg, typeof cover.cover.rule.id], ["member_buy", alias, "Utah Jazz", 17, 680, 1700, "m-c3", "Denver Nuggets", "string"]);
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.ran.kind, l.ran.side, l.ran.filledContracts, l.ran.spentCents, l.ran.paysCents, l.ran.cashCents]), [["rule_ran", "cover", "Utah Jazz", 17, 680, 1700, 0]]);
    assert.equal(venue.positions.find((p) => p.market_id === "m-c3")?.position, "40.00", "the ticket is not touched");
    assert.equal(ledgerLines().filter((l) => l.ticker === C3).length, 0, "a cover is a buy: no lock is written");
    pos = (await get("/api/shadow/positions?fresh=1")).body;
    assert.deepEqual(pos.rules.news[0], { id: pos.rules.news[0].id, ticker: C3, side: "2-leg combo", at: pos.rules.news[0].at, combo: true, ran: "cover", cashCents: 0, partial: false, coverSide: "Utah Jazz", spentCents: 680, paysCents: 1700 });
    const hist = (await get("/api/shadow/member/history")).body;
    assert.deepEqual((hist.buys as Any[]).filter((b) => b.byRule).map((b) => [b.side, b.contracts, b.costCents]), [["Utah Jazz", 17, 680]]);
    // once it has run, nothing more is bought
    orders = venue.orders.length;
    await beat();
    assert.equal(venue.orders.length, orders);

    // A STOP THE TICKET IS ALREADY AT IS REFUSED WHEN SET, whole: the firms give $1.60 for c4, under two thirds of the $10.00 it cost
    firm.cashOutPerContract = "0.04";
    set = await post("/api/shadow/member/rule", { ticker: C4, stakeBack: true, stop: 67 });
    assert.deepEqual([set.body.ok, set.body.code, set.body.message], [false, "stop_met", "The ticket is already at that level."]);
    assert.equal(new MemberRuleStore(rulesPath).watchingOn(alias, C4), null);
    assert.deepEqual(rowOf((await get("/api/shadow/positions?fresh=1")).body, C4).rulePlan.stops.map((s: Any) => [s.cashCents, s.met]), [[670, true], [500, true], [330, true]], "and the row marks the levels already reached");
    firm.cashOutPerContract = "0.30";

    // THE OTHER CLUB COSTS TOO MUCH (the Knicks at 90c against a ticket paying $40): nothing is bought, the rule waits
    set = await post("/api/shadow/member/rule", { ticker: C4, stakeBack: true, stop: null });
    assert.equal(set.body.rule.state, "watching");
    venue.markets["m-c4"] = standInCombo("m-c4", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-mia" }]);
    await beat();
    assert.equal(venue.orders.length, orders);
    assert.equal(new MemberRuleStore(rulesPath).watchingOn(alias, C4)?.state, "watching");
    // IT NEEDS THE BALANCE: set again with the Knicks at 40c and $3.00 in the account, the rule ends and says why; nothing is sent
    set = await post("/api/shadow/member/rule", { ticker: C4, stakeBack: false, stop: null });
    assert.equal(set.body.rule, null);
    venue.markets["m-c4"] = standInCombo("m-c4", START, [{ market_id: "m-bos" }, { market_id: "m-mia" }]);
    await get("/api/shadow/positions?fresh=1");
    set = await post("/api/shadow/member/rule", { ticker: C4, stakeBack: true, stop: null });
    assert.equal(set.body.rule.state, "watching", JSON.stringify(set.body));
    venue.markets["m-c4"] = standInCombo("m-c4", START, [{ market_id: "m-bos", result: "won" }, { market_id: "m-mia" }]);
    book("m-nyk", [["0.38", "200"]], [["0.40", "200"]]);
    const had = venue.balance;
    venue.balance = "3.00";
    await get("/api/shadow/member/account?fresh=1");
    pos = await beat();
    assert.equal(venue.orders.length, orders);
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.why]), [["rule_ended", "balance"]]);
    pos = (await get("/api/shadow/positions?fresh=1")).body;
    assert.deepEqual([rowOf(pos, C4).rule.state, rowOf(pos, C4).rule.why], ["ended", "balance"]);
    assert.deepEqual([pos.rules.news[0].ticker, pos.rules.news[0].why], [C4, "balance"]);
    venue.balance = had;
    await get("/api/shadow/member/account?fresh=1");

    // A STOP SET WITH NO AMOUNT TO READ IS NOT ARMED. The firms say nothing while c5's stop is set, so it is set unseen.
    firm.answers = false;
    set = await post("/api/shadow/member/rule", { ticker: C5, stakeBack: false, stop: 50 });
    assert.deepEqual([set.body.rule.state, set.body.rule.stop, ruleLines().at(-1)?.rule.combo.armed], ["watching", { percent: 50, cashCents: 500 }, false]);
    const c5Rfq = firm.openOn("m-c5") as string;
    assert.match(c5Rfq, /^[0-9a-f-]{36}$/);
    // its picks put it near $14, far from the level; until it is armed the firms' amount is read all the same. Their first
    // amount is $4.00, already under the $5.00: the stop never saw the ticket above its level, so it ends, and nothing is cashed out
    let accepts = frames("accept").length;
    firm.quote(c5Rfq, "4.00");
    await sleep(20);
    await beat();
    await sleep(60);
    await beat();
    assert.equal(frames("accept").length, accepts, "past the hold, and still nothing accepted");
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.why]), [["rule_ended", "stop_met"]]);
    assert.equal(venue.positions.find((p) => p.market_id === "m-c5")?.position, "40.00", "the ticket stays");
    pos = (await get("/api/shadow/positions?fresh=1")).body;
    assert.deepEqual([rowOf(pos, C5).rule.state, rowOf(pos, C5).rule.why, pos.rules.news[0].ticker, pos.rules.news[0].why], ["ended", "stop_met", C5, "stop_met"], "the row and a page opened later say why it is gone");
    assert.deepEqual([rowOf(pos, C5).rulePlan.nowCents, rowOf(pos, C5).rulePlan.stops.map((s: Any) => Boolean(s.met))], [400, [true, true, false]]);
    // the amount beside the levels is the row's own cash out, to the cent: $4.0119 for 40 is placed at $0.1002 each, $4.00 (not $4.01)
    firm.quote(c5Rfq, "4.0119");
    await sleep(20);
    const c5Quote = (await get(`/api/shadow/quote?ticker=${encodeURIComponent(C5)}&contracts=40&entryCents=25&venue=stx`)).body;
    assert.deepEqual([c5Quote.quote.tiers.tight.cashNowCents, rowOf((await get("/api/shadow/positions")).body, C5).rulePlan.nowCents], [400, 400]);
    firm.quote(c5Rfq, "4.00");

    // WITH STAKE BACK ON THE SAME RULE, ONLY THE STOP COMES OFF. The Red Wings + Maple Leafs ticket takes both, unseen; the firms'
    // first amount for it is $4.00 against a stop at $5.00: nothing is cashed out, the stop is gone, and stake back still stands
    set = await post("/api/shadow/member/rule", { ticker: W1, stakeBack: true, stop: 50 });
    assert.deepEqual([set.body.rule.back, set.body.rule.stop, ruleLines().at(-1)?.rule.combo.armed], [{ lastPick: true, backCents: 1000 }, { percent: 50, cashCents: 500 }, false]);
    const w1Rfq = firm.openOn("m-w1") as string;
    firm.quote(w1Rfq, "4.00");
    await sleep(20);
    await beat();
    await sleep(60);
    await beat();
    assert.equal(frames("accept").length, accepts, "nothing accepted");
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.cashCents]), [["rule_stop_off", 400]], "once, and not an end");
    pos = (await get("/api/shadow/positions?fresh=1")).body;
    const w1Rule = rowOf(pos, W1).rule;
    assert.deepEqual([w1Rule.state, w1Rule.back, w1Rule.stop, w1Rule.stopOff], ["watching", { lastPick: true, backCents: 1000 }, null, true]);
    assert.deepEqual([pos.rules.news[0].id, pos.rules.news[0].ticker, pos.rules.news[0].why, pos.rules.news[0].stopOnly], [`${w1Rule.id}:stop`, W1, "stop_met", true]);
    assert.equal(venue.positions.find((p) => p.market_id === "m-w1")?.position, "40.00");
    // switched off by the member, as any rule: the rest of this run is about the others
    set = await post("/api/shadow/member/rule", { ticker: W1, stakeBack: false, stop: null });
    assert.deepEqual([set.body.ok, set.body.rule], [true, null], JSON.stringify(set.body));

    // ARMED BY THE FIRST AMOUNT OVER THE LEVEL, on the record; from there a fall runs it. c6's stop is set unseen the same way.
    set = await post("/api/shadow/member/rule", { ticker: C6, stakeBack: false, stop: 50 });
    assert.equal(ruleLines().at(-1)?.rule.combo.armed, false);
    const c6Rfq = firm.openOn("m-c6") as string;
    firm.quote(c6Rfq, "9.00");
    await sleep(20);
    await beat();
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.cashCents]), [["rule_armed", 900]]);
    assert.equal(new MemberRuleStore(rulesPath).watchingOn(alias, C6)?.combo?.armed, true, "a restart does not ask it to prove itself again");
    await beat();
    assert.equal(ruleLines().at(-1)?.type, "rule_armed", "armed once");
    // the Celtics fall and the firms' amount with them, to $4.00: held, then the whole ticket is cashed out, a twentieth under as the floor
    book("m-bos", [["0.15", "200"]], [["0.17", "200"]]);
    firm.quote(c6Rfq, "4.00");
    await sleep(20);
    await beat();
    assert.equal(frames("accept").length, accepts, "held: not yet");
    await sleep(60);
    await beat();
    assert.deepEqual(frames("accept").slice(accepts).map((p) => [p.rfq_id, p.amount]), [[c6Rfq, "3.80"]]);
    assert.deepEqual(ruleLines().slice(-1).map((l) => [l.type, l.ran.kind, l.ran.cashCents]), [["rule_ran", "stop", 400]]);
    assert.equal(venue.positions.some((p) => p.market_id === "m-c6"), false);
    book("m-bos", [["0.52", "200"]], [["0.54", "200"]]);
    firm.answers = true;
    accepts = frames("accept").length;

    // THE FIRMS PAY UNDER THE PICKS' PRICES. c7's picks put it near $13.31 ($40 x 0.52 x 0.64); the firms' cash out is $6.00, over
    // the $5.00 stop, which is armed at the set. By the picks alone the ticket is far from the level (over $7.50) and the firms
    // would not be asked again until their own amount was long under it. Read as they last paid, $6.00 against $13.31, it is near
    firm.cashOutFor = (id) => (id === "m-c7" ? "6.00" : null);
    set = await post("/api/shadow/member/rule", { ticker: C7, stakeBack: false, stop: 50 });
    assert.deepEqual([set.body.rule.stop, ruleLines().at(-1)?.rule.combo.armed], [{ percent: 50, cashCents: 500 }, true], JSON.stringify(set.body));
    firm.cashOutFor = null;
    const c7Rfq = firm.openOn("m-c7") as string;
    await beat();
    // no pick moves; the firms' amount falls to $4.00: read, held, and then the whole ticket is cashed out
    firm.quote(c7Rfq, "4.00");
    await sleep(20);
    await beat();
    assert.equal(frames("accept").length, accepts, "held: not yet");
    await sleep(60);
    await beat();
    assert.deepEqual(frames("accept").slice(accepts).map((p) => [p.rfq_id, p.amount]), [[c7Rfq, "3.80"]]);
    assert.equal(venue.positions.some((p) => p.market_id === "m-c7"), false);
    accepts = frames("accept").length;

    // A RULE ASKED FOR WITH A BUY: the ticket shows what can be set; the buy fills; the rule is set from what was paid
    const q = await get(`/api/shadow/member/buy/quote?ticker=${encodeURIComponent(SAC)}&spend=2000`);
    assert.equal(q.body.ok, true, JSON.stringify(q.body));
    // 42 at 47c is $19.74: stake back at 60c (33 contracts), stops at 31c, 23c, 15c
    assert.deepEqual([q.body.buy.venueContracts, q.body.buy.costCents, q.body.buy.rulePlan.back.atCents, q.body.buy.rulePlan.stops.map((s: Any) => s.atCents)], [42, 1974, 60, [31, 23, 15]]);
    let bought = await post("/api/shadow/member/buy", { ticker: SAC, spendCents: 2000, shown: { venueContracts: 42, limitPriceCents: 47 }, rule: { stakeBack: true, stop: 50 } });
    assert.equal(bought.body.ok, true, JSON.stringify(bought.body));
    assert.deepEqual([bought.body.buy.boughtContracts, bought.body.rule.state, bought.body.rule.back, bought.body.rule.stop, bought.body.ruleError], [42, "watching", { atCents: 60, backCents: 1974 }, { percent: 50, atCents: 23, aboutCents: 987 }, undefined]);
    assert.equal(new MemberRuleStore(rulesPath).watchingOn(alias, SAC)?.costCents, 1974);
    // the buy never depends on the rule: the Suns are bid at 10c, so a stop at two thirds is already reached. The buy stands, and the answer says the rule is not on
    const slow = await get(`/api/shadow/member/buy/quote?ticker=${encodeURIComponent(OKC)}&spend=1000`);
    assert.equal(slow.body.ok, true, JSON.stringify(slow.body));
    bought = await post("/api/shadow/member/buy", { ticker: PHX, spendCents: 1000, shown: { venueContracts: 21, limitPriceCents: 47 }, rule: { stakeBack: false, stop: 67 } });
    assert.deepEqual([bought.body.ok, bought.body.buy.boughtContracts, bought.body.rule, bought.body.ruleError], [true, 21, undefined, "The price is already at that level."]);
    assert.equal(new MemberRuleStore(rulesPath).watchingOn(alias, PHX), null);
    // a fill the venue is slow to list: the buy stands, no rule is set on a position that cannot be read, and the answer says where to set it
    venue.slowToShow.add("m-okc");
    bought = await post("/api/shadow/member/buy", { ticker: OKC, spendCents: 1000, shown: { venueContracts: slow.body.buy.venueContracts, limitPriceCents: slow.body.buy.limitPriceCents }, rule: { stakeBack: true, stop: null } });
    assert.deepEqual([bought.body.ok, bought.body.buy.boughtContracts > 0, bought.body.rule, bought.body.ruleError], [true, true, undefined, "STX isn't showing it yet. Set the rule on Portfolio."]);
    assert.equal(new MemberRuleStore(rulesPath).watchingOn(alias, OKC), null);
    venue.slowToShow.clear();
    venue.positions = venue.positions.filter((p) => p.market_id !== "m-okc");
    await get("/api/shadow/positions?fresh=1");
    // a rule with nothing on, or one that does not parse, is no rule: the buy is a buy
    assert.equal(venue.positions.some((p) => p.market_id === "m-phx"), true);

    // AND WITH A COMBO BUILT HERE: the slip shows the plan from the most it can cost; the rule is set on the ticket as bought.
    // The venue lists the new ticket as it lists every combo, by its picks' words alone ("Trail Blazers, Thunder").
    venue.comboWords = true;
    const built = await post("/api/shadow/member/combo/quote", { legs: [POR, OKC], stakeCents: 500 });
    assert.equal(built.body.ok, true, JSON.stringify(built.body));
    assert.deepEqual([built.body.combo.rulePlan.combo, built.body.combo.rulePlan.back, built.body.combo.rulePlan.stops.map((s: Any) => [s.percent, s.cashCents])], [true, { lastPick: true, backCents: built.body.combo.best.maxCostCents }, [67, 50, 33].map((p) => [p, Math.floor((built.body.combo.best.maxCostCents * p) / 100)])]);
    const comboBought = await post("/api/shadow/member/combo/buy", { rfqId: built.body.combo.rfqId, amount: built.body.combo.best.amount, rule: { stakeBack: true, stop: 50 } });
    assert.equal(comboBought.body.ok, true, JSON.stringify(comboBought.body));
    const cost = comboBought.body.buy.costCents as number;
    assert.deepEqual([comboBought.body.rule.state, comboBought.body.rule.combo, comboBought.body.rule.back, comboBought.body.rule.stop], ["watching", true, { lastPick: true, backCents: cost }, { percent: 50, cashCents: Math.floor(cost / 2) }]);
    assert.equal(new MemberRuleStore(rulesPath).watchingOn(alias, comboBought.body.ticker)?.combo?.legs, 2);
    // THE GAMES UNDER ITS PICKS ARE THE ONES BOUGHT, written down at the buy and not matched by name: the row on Portfolio has
    // each pick's game and the other club in it, so the stake back the slip offered is the one the row shows
    const builtId = venue.positions.at(-1)?.market_id as string;
    assert.deepEqual([comboTickerOf(builtId), venue.markets[builtId].question, (venue.markets[builtId] as { legs?: unknown }).legs], [comboBought.body.ticker, "Trail Blazers, Thunder", undefined]);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "member-combo-legs.json"), "utf8")).built[builtId], ["m-por", "m-okc"]);
    pos = (await get("/api/shadow/positions?fresh=1")).body;
    const builtRow = rowOf(pos, comboBought.body.ticker);
    assert.deepEqual((builtRow.legs as Any[]).map((l) => [l.marketId, l.side, l.opponent]), [["m-por", "Portland Trail Blazers", "Houston Rockets"], ["m-okc", "Oklahoma City Thunder", "Memphis Grizzlies"]], "the Thunder bought, not the other club of that name that plays sooner");
    assert.deepEqual([builtRow.rulePlan.back, builtRow.rule.back, builtRow.rule.stop], [{ lastPick: true, backCents: cost }, { lastPick: true, backCents: cost }, { percent: 50, cashCents: Math.floor(cost / 2) }]);

    // THE RECORD carries no token, and replays to what ran
    const raw = readFileSync(rulesPath, "utf8");
    assert.ok(!/stxapp_|Bearer|refresh/i.test(raw), "never a token");
    assert.deepEqual(new MemberRuleStore(rulesPath).all().filter((r) => r.state === "done").map((r) => [r.ticker, r.ran?.kind]), [[C1, "stop"], [C3, "cover"], [C6, "stop"], [C7, "stop"]]);
  } finally {
    worker.server.close();
    venue.close();
  }
});
