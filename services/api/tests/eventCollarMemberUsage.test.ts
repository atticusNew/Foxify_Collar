/**
 * The operator's usage figures for the hosted member page (memberUsage.ts): people, orders and
 * locks, read from the records the service already keeps. Members are the page's aliases; money
 * is whole cents; a day is a US Eastern day. The page that shows them is rendered here too.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { etDayOf, memberUsage, parseUsageDay, parseUsageExclude, type UsageBuy, type UsageLock } from "../src/eventCollar/crossVenue/memberUsage";
import { renderUsageHtml } from "../scripts/eventShadowHtml";

const A = "m-aaaaaaaaaaaaaaaa";
const B = "m-bbbbbbbbbbbbbbbb";
const C = "m-cccccccccccccccc";
const D = "m-dddddddddddddddd";
const START = "2026-11-19T00:30:00Z"; // 7:30pm ET on Nov 18

const lock = (o: Partial<UsageLock> & Pick<UsageLock, "holder" | "at" | "ticker">): UsageLock => ({
  league: "nba",
  eventTimeIso: START,
  status: "open",
  tier: "balanced",
  entryCents: 50,
  lockedContracts: 30,
  ridingContracts: 20,
  requestedContracts: 30,
  cashNowCents: 1650,
  ...o,
});
const buy = (o: Partial<UsageBuy> & Pick<UsageBuy, "holder" | "at" | "ticker">): UsageBuy => ({ league: "nba", boughtContracts: 50, costCents: 2500, ...o });

test("usage days and filters: a day is a US Eastern day; a from day is a real date; only page aliases can be left out", () => {
  // 03:10 UTC on Nov 19 is still the evening of Nov 18 in New York; 05:10 UTC is past midnight there
  assert.equal(etDayOf("2026-11-19T03:10:00Z"), "2026-11-18");
  assert.equal(etDayOf("2026-11-19T05:10:00Z"), "2026-11-19");
  assert.equal(etDayOf("not a time"), null);
  assert.equal(parseUsageDay(" 2026-11-18 "), "2026-11-18");
  for (const bad of ["", "2026-13-01", "2026-02-30", "18/11/2026", "2026-11-18T00:00:00Z", null, undefined]) assert.equal(parseUsageDay(bad), null, String(bad));
  assert.deepEqual(parseUsageExclude(` ${B}, ${A}  ${A},shared, m-123, M-CCCCCCCCCCCCCCCC`), [A, B, C]);
  assert.deepEqual(parseUsageExclude(null), []);
});

test("usage: people by what they did, the orders the page sent, the locks by shape, timing and standing, the outcomes against riding it out, by day and by league", () => {
  const locks: UsageLock[] = [
    // A: bought, locked before the game while ahead, lost: kept the cash where riding it out paid $0
    lock({ holder: A, at: "2026-11-18T22:00:00Z", ticker: "T1", status: "settled", result: "no", protectedCents: 1650, nakedCents: 0, feeCents: 12 }),
    // A again, the next day, during the game, behind what they paid, Max floor, filled in part, won
    lock({ holder: A, at: "2026-11-20T01:00:00Z", ticker: "T2", eventTimeIso: "2026-11-20T00:30:00Z", tier: "tight", entryCents: 60, lockedContracts: 40, ridingContracts: 10, requestedContracts: 45, cashNowCents: 2000, status: "settled", result: "yes", protectedCents: 3000, nakedCents: 5000 }),
    // B: one lock, Max upside, level with what they paid, then left early the day after for a small net cost
    lock({ holder: B, at: "2026-11-18T23:00:00Z", ticker: "T1", tier: "wide", entryCents: 55, lockedContracts: 20, ridingContracts: 30, requestedContracts: 20, cashNowCents: 1100, status: "closed", closedAt: "2026-11-19T20:00:00Z", closeNetCents: -65, backCostCents: 1165, backFeeCents: 3 }),
    // C: a parlay, still open; no single start and no entry to stand against
    lock({ holder: C, at: "2026-11-19T18:00:00Z", ticker: "COMBO", league: "nfl", combo: true, tier: undefined, entryCents: undefined, lockedContracts: 3, ridingContracts: 6, requestedContracts: 3, cashNowCents: 31 }),
    // a lock made with a holder key is not the page's
    lock({ holder: "alice", at: "2026-11-18T22:00:00Z", ticker: "T9" }),
  ];
  const buys: UsageBuy[] = [
    buy({ holder: A, at: "2026-11-18T21:00:00Z", ticker: "T1", feeCents: 5 }), // locked an hour later
    buy({ holder: A, at: "2026-11-20T02:00:00Z", ticker: "T3", costCents: 1000, boughtContracts: 20.5 }), // never locked
    buy({ holder: D, at: "2026-11-19T19:00:00Z", ticker: "T4", league: "nhl", costCents: 901, boughtContracts: 17 }),
    buy({ holder: "shared", at: "2026-11-19T19:00:00Z", ticker: "T4" }),
  ];
  const terms = [A, B, C].map((holder) => ({ holder, at: "2026-11-18T20:00:00Z" }));
  const connected = [
    { member: A, since: "2026-11-18T20:00:00Z" },
    { member: C, since: "2026-11-18T20:00:00Z" },
    { member: "m-eeeeeeeeeeeeeeee", since: "2026-11-20T03:00:00Z" }, // connected, did nothing yet
    { member: "shared", since: "2026-11-01T00:00:00Z" }, // the key's own connection is not a page member
  ];
  const u = memberUsage({ nowIso: "2026-11-20T06:00:00Z", locks, buys, terms, connected, days: 4 });

  assert.deepEqual(u.notThePage, { locks: 1, buys: 1 });
  assert.deepEqual(u.people, { known: 5, connectedNow: 3, acceptedTerms: 3, bought: 2, locked: 3, lockedAgain: 1, traded: 4, cameBack: 2 });
  // 3 of 5 known, 3 of 4 who placed an order, 1 of 3 who locked, 2 of 4 back on a second day, 1 of 3 buys later locked
  assert.deepEqual(u.rates, { lockedOfKnown: 60, lockedOfTraded: 75, lockedAgainOfLocked: 33, cameBackOfTraded: 50, buysLocked: 33 });
  // every buy, every lock's fills and the one buy-back, at what the fills came to
  assert.deepEqual(u.volume, { orders: 3 + 4 + 1, buyCents: 2500 + 1000 + 901, lockCents: 1650 + 2000 + 1100 + 31, backCents: 1165, totalCents: 4401 + 4781 + 1165, feeCents: 12 + 5 + 3 });
  assert.deepEqual(u.buys, { count: 3, contracts: 87.5, costCents: 4401, lockedAfter: 1 });
  assert.deepEqual(
    [u.locks.count, u.locks.open, u.locks.settled, u.locks.left, u.locks.voided, u.locks.combos, u.locks.partial],
    [4, 1, 2, 1, 0, 1, 1],
  );
  assert.deepEqual(u.locks.byShape, { wide: 1, balanced: 1, tight: 1, unknown: 1 });
  assert.deepEqual(u.locks.timing, { before: 2, during: 1, unknown: 1 });
  // A's first: 1650 for 30 that cost 50c each (1500), ahead. A's second: 2000 for 40 at 60c (2400), behind. B: 1100 for 20 at 55c, level.
  assert.deepEqual(u.locks.standing, { ahead: 1, behind: 1, level: 1, unknown: 1 });
  // the middle of 31, 1100, 1650, 2000; 93 contracts locked of 159 held
  assert.deepEqual([u.locks.cashOutCents, u.locks.medianCashCents, u.locks.sharePercent], [4781, 1375, 58]);
  // the member page's own tally, summed over everyone: the loss kept 1650, the win gave up 2000, the leave cost 65
  assert.deepEqual(u.outcomes, { losses: 1, keptCents: 1650, wins: 1, gaveUpCents: 2000, left: 1, leftNetCents: -65, netCents: -415 });
  // A: 2 buys and 2 locks. B: a lock and a leave. C and D: one each. The fifth only connected.
  assert.deepEqual(u.depth, { none: 1, one: 2, twoToFour: 2, fivePlus: 0 });
  // newest first, quiet days included. A's second lock (01:00 UTC on the 20th) is the evening of the 19th in New York.
  assert.deepEqual(u.byDay, [
    { day: "2026-11-20", newPeople: 0, active: 0, buys: 0, buyCents: 0, locks: 0, cashOutCents: 0, left: 0 },
    { day: "2026-11-19", newPeople: 2, active: 4, buys: 2, buyCents: 1901, locks: 2, cashOutCents: 2031, left: 1 },
    { day: "2026-11-18", newPeople: 3, active: 2, buys: 1, buyCents: 2500, locks: 2, cashOutCents: 2750, left: 0 },
    { day: "2026-11-17", newPeople: 0, active: 0, buys: 0, buyCents: 0, locks: 0, cashOutCents: 0, left: 0 },
  ]);
  assert.deepEqual(u.byLeague, [
    { league: "nba", buys: 2, buyCents: 3500, locks: 3, cashOutCents: 4750 },
    { league: "nfl", buys: 0, buyCents: 0, locks: 1, cashOutCents: 31 },
    { league: "nhl", buys: 1, buyCents: 901, locks: 0, cashOutCents: 0 },
  ]);
  // members: aliases only, most recent first; orders are their buys, their locks' fills and their buy-backs
  assert.deepEqual(
    u.members.map((m) => [m.member, m.connected, m.terms, m.buys, m.locks, m.left, m.activeDays, m.volumeCents]),
    [
      ["m-eeeeeeeeeeeeeeee", true, false, 0, 0, 0, 0, 0],
      [A, true, true, 2, 2, 0, 2, 2500 + 1000 + 1650 + 2000],
      [B, false, true, 0, 1, 1, 2, 1100 + 1165],
      [D, false, false, 1, 0, 0, 1, 901],
      [C, true, true, 0, 1, 0, 1, 31],
    ],
  );
  assert.ok(!JSON.stringify(u).includes("alice") && !JSON.stringify(u).includes("shared"), "no holder key's name");

  // LEAVING OUT our own account: every figure is the others'
  const others = memberUsage({ nowIso: "2026-11-20T06:00:00Z", locks, buys, terms, connected, exclude: [A] });
  assert.deepEqual([others.excluded, others.people.known, others.people.locked, others.people.lockedAgain, others.buys.count, others.locks.count, others.volume.totalCents], [[A], 4, 2, 0, 1, 2, 901 + 1100 + 31 + 1165]);
  assert.ok(others.members.every((m) => m.member !== A));

  // FROM A DAY: only what happened on or after it. B's lock is before it and is not counted; B's leave is after it and is.
  const from = memberUsage({ nowIso: "2026-11-20T06:00:00Z", locks, buys, terms, connected, fromDay: "2026-11-19", days: 30 });
  assert.deepEqual([from.fromDay, from.people.known, from.people.acceptedTerms, from.people.locked, from.locks.count, from.buys.count, from.outcomes.left, from.volume.backCents], ["2026-11-19", 5, 0, 2, 2, 2, 1, 1165]);
  assert.deepEqual(from.byDay.map((d) => d.day), ["2026-11-20", "2026-11-19"], "no day before the one asked for");
  // a member is new on the day of their first line ever, not their first line in the period
  assert.deepEqual(from.byDay.map((d) => d.newPeople), [0, 2]);
});

test("usage with nothing on the record: zeros, and no rate is made up", () => {
  const u = memberUsage({ nowIso: "2026-11-20T06:00:00Z", locks: [], buys: [], terms: [], connected: [] });
  assert.deepEqual(u.people, { known: 0, connectedNow: 0, acceptedTerms: 0, bought: 0, locked: 0, lockedAgain: 0, traded: 0, cameBack: 0 });
  assert.deepEqual(u.rates, { lockedOfKnown: null, lockedOfTraded: null, lockedAgainOfLocked: null, cameBackOfTraded: null, buysLocked: null });
  assert.deepEqual([u.volume.totalCents, u.locks.medianCashCents, u.locks.sharePercent, u.byDay.length, u.members.length], [0, null, null, 14, 0]);
  const html = renderUsageHtml({ usage: u, venueName: "STX", demo: true, gate: null, query: { from: "", exclude: "" } });
  assert.ok(html.includes("No lock has ended yet.") && html.includes("No one yet.") && html.includes("n/a of those who placed an order") && html.includes('<td colspan="8">Nothing yet.</td>'));
});

test("usage page: the headline numbers, the filters carried in the links, the gate's count and what the page does not see; aliases only", () => {
  const locks = [lock({ holder: A, at: "2026-11-18T22:00:00Z", ticker: "T1", status: "settled", result: "no", protectedCents: 1650, nakedCents: 0 })];
  const buys = [buy({ holder: A, at: "2026-11-18T21:00:00Z", ticker: "T1" }), buy({ holder: B, at: "2026-11-18T21:30:00Z", ticker: "T2" })];
  const u = memberUsage({ nowIso: "2026-11-20T06:00:00Z", locks, buys, terms: [], connected: [{ member: A, since: "2026-11-18T20:00:00Z" }], fromDay: "2026-11-18", exclude: [C] });
  const gate = { on: true, entered: [{ name: "community", times: 12, lastAt: "2026-11-20T05:00:00Z" }], refused: 2, sinceIso: "2026-11-20T04:00:00Z" };
  const html = renderUsageHtml({ usage: u, venueName: "STX", demo: true, gate, query: { from: "2026-11-18", exclude: C } });
  assert.ok(html.includes("<title>Usage · operator · Earn &amp; Protect</title>") && html.includes("Who used the STX page, and what they did"));
  assert.ok(html.includes("Every dollar here is STX paper money."), "a demo says so");
  assert.ok(html.includes('<div class="n green">1</div><div class="l">took a lock</div><small>50% of those who placed an order</small>'));
  assert.ok(html.includes('<div class="n">$66.50</div><div class="l">orders sent to STX</div><small>3 orders</small>'));
  assert.ok(html.includes("1 loss paid <b>$16.50</b> where riding it out paid $0. Against riding every ticket out, members are <b>$16.50 ahead</b>."));
  assert.ok(html.includes(`From Wed, Nov 18, US Eastern. Left out: <code>${C}</code>. <a href="/usage?from=2026-11-18">Count everyone</a>.`));
  // the form keeps what was asked; "leave out" adds one alias to the ones already left out
  assert.ok(html.includes('name="from" value="2026-11-18"') && html.includes(`name="exclude" value="${C}"`));
  assert.ok(html.includes(`<a href="/usage?from=2026-11-18&amp;exclude=${encodeURIComponent(`${C},${B}`)}">leave out</a>`));
  assert.ok(html.includes(`href="/api/shadow/usage?from=2026-11-18&amp;exclude=${C}"`), "the JSON, same filters");
  assert.ok(html.includes(`<code>${B}</code> <span class="off">not connected</span>`) && html.includes(`<td><code>${A}</code></td>`));
  assert.ok(html.includes("community 12 times") && html.includes("2 wrong tries") && html.includes("starts again at each deploy"));
  assert.ok(html.includes("No visit is counted and no browser is tracked"));
  // by day, newest first, from today back to the first day anything happened: no run of empty days under it
  assert.deepEqual([...html.matchAll(/<tr><td>(\w{3}, Nov \d+)<\/td>/g)].map((m) => m[1]), ["Fri, Nov 20", "Thu, Nov 19", "Wed, Nov 18"]);
  // terms are not asked here, so the step is not shown as a zero
  assert.ok(!html.includes("Accepted the terms"));
  // not a demo, the gate off
  const live = renderUsageHtml({ usage: u, venueName: "STX", demo: false, gate: { ...gate, on: false }, query: { from: "", exclude: "" } });
  assert.ok(!live.includes("paper money") && live.includes("The access code is off"));
});
