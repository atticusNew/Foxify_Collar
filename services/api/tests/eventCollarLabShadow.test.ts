/**
 * THE SHADOW RUN (src/eventCollar/lab/labShadow.ts): the plan, what is bought and what is not,
 * and the figures, on a venue this test controls. The expected figures are worked out here by
 * plain arithmetic from the books given.
 *
 * Units, as in sportsVenues/lockMath.ts: a quantity is hundredths of a contract, a price is
 * hundredths of a cent, money is micro-dollars. Kalshi's fee on an order is
 * 0.07 x contracts x price x (1 - price), and the balance moves by whole $0.0001 steps,
 * rounded against the holder.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { labConfigFromEnv } from "../src/eventCollar/lab/lab";
import type { Book, Level } from "../src/eventCollar/lab/labBook";
import type { LabGame, LabMarket, LabVenue } from "../src/eventCollar/lab/labKalshi";
import { handleLabShadow, isLabPath, isLabShadowPath } from "../src/eventCollar/lab/labRoutes";
import { ARMS, BUY_AGAIN_MS, LabShadow, NO_START_GONE_MS, NO_START_SEEN_MS, SHADOW_RUN, pickSide, planWords, shadowConfigFromEnv, shadowTag, type ShadowConfig, type ShadowPlan, type ShadowView } from "../src/eventCollar/lab/labShadow";
import { renderLabShadowHtml } from "../src/eventCollar/lab/labShadowHtml";

const MIN = 60_000;
const T0 = Date.parse("2026-11-26T00:00:00Z");
const START = T0 + 60 * MIN;
const DEEP = 10_000_000;
const lv = (cents: number, contracts = DEEP / 100): Level => ({ price: Math.round(cents * 100), qty: Math.round(contracts * 100) });

interface FakeGame {
  event: string;
  league: string;
  startMs: number | null;
  /** [team code, price to buy in cents] twice */
  sides: [[string, number], [string, number]];
  /** not on the board before this time */
  listedFromMs?: number;
  /** nor from this time on */
  listedUntilMs?: number;
}

const GAMES: FakeGame[] = [
  // both teams in the range: the cheaper one, Portland at 49 cents, is bought
  { event: "KXNBAGAME-26NOV25PORPHI", league: "NBA", startMs: START, sides: [["PHI", 52], ["POR", 49]] },
  // neither team from 35 to 55 cents
  { event: "KXNBAGAME-26NOV25BOSNYK", league: "NBA", startMs: START, sides: [["BOS", 70], ["NYK", 31]] },
  // one team in the range, at 40 cents
  { event: "KXNHLGAME-26NOV25DALCHI", league: "NHL", startMs: START, sides: [["DAL", 61], ["CHI", 40]] },
  // listed only two minutes before its start: its window is missed
  { event: "KXNHLGAME-26NOV25SEAVAN", league: "NHL", startMs: START, sides: [["SEA", 50], ["VAN", 51]], listedFromMs: START - 2 * MIN },
  // two minutes from its start when the run begins: not part of the run
  { event: "KXNBAGAME-26NOV25LALDEN", league: "NBA", startMs: T0 + 2 * MIN, sides: [["LAL", 45], ["DEN", 56]] },
  // no scheduled start: never bought
  { event: "KXNBAGAME-26NOV25MIAATL", league: "NBA", startMs: null, sides: [["MIA", 45], ["ATL", 56]] },
];
const POR = "KXNBAGAME-26NOV25PORPHI-POR";
const CHI = "KXNHLGAME-26NOV25DALCHI-CHI";

class FakeVenue implements LabVenue {
  readonly name = "Kalshi";
  now = T0;
  games0: FakeGame[] = GAMES;
  seen = new Map<string, Omit<Book, "t">>();
  results = new Map<string, number>();
  /** the single-book reads of a contract that do not answer: by how many are still to fail, after `skip` that do */
  failing = new Map<string, { skip: number; fail: number }>();
  /** the list of games does not answer */
  boardDown = "";
  calls = { games: 0, books: 0, book: 0 };

  constructor() {
    for (const g of GAMES) for (const [code, ask] of g.sides) this.set(`${g.event}-${code}`, ask - 1, ask);
  }
  set(contract: string, bid: number, ask: number): void {
    this.seen.set(contract, { bids: [lv(bid)], asks: [lv(ask)] });
  }
  async games(): Promise<LabGame[]> {
    this.calls.games += 1;
    if (this.boardDown) throw new Error(this.boardDown);
    return this.games0
      .filter((g) => (g.listedFromMs ?? 0) <= this.now && this.now < (g.listedUntilMs ?? Infinity))
      .map((g) => ({
        event: g.event,
        series: g.event.slice(0, g.event.indexOf("-")),
        league: g.league,
        label: `${g.sides[0][0]} at ${g.sides[1][0]}`,
        startMs: g.startMs,
        aboutMs: (g.startMs ?? START) + 3 * 3_600_000,
        sides: g.sides.map(([code]) => {
          const b = this.seen.get(`${g.event}-${code}`);
          return { contract: `${g.event}-${code}`, team: code, bid: b?.bids[0]?.price ?? 0, ask: b?.asks[0]?.price ?? 0 };
        }) as LabGame["sides"],
      }));
  }
  async crypto(): Promise<LabGame[]> {
    return [];
  }
  async start(event: string): Promise<{ startMs: number; title: string } | null> {
    const g = this.games0.find((x) => x.event === event);
    return g?.startMs ? { startMs: g.startMs, title: `${g.sides[0][0]} at ${g.sides[1][0]}` } : null;
  }
  async books(contracts: readonly string[]): Promise<Map<string, Book>> {
    this.calls.books += 1;
    const out = new Map<string, Book>();
    for (const c of contracts) {
      const b = this.seen.get(c);
      if (b) out.set(c, { t: this.now, ...b });
    }
    return out;
  }
  async book(contract: string): Promise<Book | null> {
    this.calls.book += 1;
    const f = this.failing.get(contract);
    if (f) {
      if (f.skip > 0) f.skip -= 1;
      else if (f.fail > 0) {
        f.fail -= 1;
        return null;
      }
    }
    const b = this.seen.get(contract);
    return b ? { t: this.now, ...b } : null;
  }
  async markets(contracts: readonly string[]): Promise<Map<string, LabMarket>> {
    return new Map(contracts.map((c) => [c, { contract: c, event: c.slice(0, c.lastIndexOf("-")), team: c.slice(c.lastIndexOf("-") + 1), status: this.results.has(c) ? "finalized" : "active", settle: this.results.get(c) ?? null }]));
  }
  async theta(): Promise<number> {
    return 0.07;
  }
  health(): Record<string, unknown> {
    return { venue: this.name };
  }
}

function setUp(env: Record<string, string> = {}, dir = mkdtempSync(join(tmpdir(), "event-lab-shadow-")), venue = new FakeVenue()): { shadow: LabShadow; venue: FakeVenue; cfg: ShadowConfig; dir: string; waits: number[] } {
  const cfg = shadowConfigFromEnv(env, dir, labConfigFromEnv({}, join(dir, "hand")));
  const waits: number[] = [];
  // the pause between two tries at a ticket is noted, not slept
  const wait = async (ms: number): Promise<void> => {
    waits.push(ms);
  };
  return { shadow: new LabShadow(cfg, { venue, now: () => venue.now, wait }), venue, cfg, dir, waits };
}
const arm = (v: ShadowView, name: string) => v.arms.find((a) => a.arm === name)!;
const game = (v: ShadowView, event: string) => v.recent.find((g) => g.event === event);

/** a buy of $25 at one price: the most hundredths of a contract the money covers with the fee, and what they cost */
function bought(cents: number): { qty: number; cost: number; fee: number } {
  const p = cents / 100;
  const costOf = (qty: number): number => Math.ceil((qty * cents * 100 + Math.ceil(0.07 * (qty / 100) * p * (1 - p) * 1e6 - 1e-6)) / 100) * 100;
  let qty = Math.floor(25 / p) * 100;
  while (costOf(qty) > 25_000_000) qty -= 1;
  return { qty, cost: costOf(qty), fee: costOf(qty) - qty * cents * 100 };
}
/** contracts leaving at one price: what reaches the balance, and the fee */
function out(qty: number, cents: number): { cash: number; fee: number } {
  const p = cents / 100;
  const gross = qty * cents * 100;
  const cash = Math.floor((gross - Math.ceil(0.07 * (qty / 100) * p * (1 - p) * 1e6 - 1e-6)) / 100) * 100;
  return { cash, fee: gross - cash };
}
const toCents = (micro: number): number => Math.round(micro / 10_000);

test("shadow settings: the plan, the switch, and an account of its own", () => {
  const lab = labConfigFromEnv({}, "/var/data/lab");
  const d = shadowConfigFromEnv({}, "/var/data/lab-shadow", lab);
  assert.deepEqual(d.plan, { stake: 25, fromCents: 35, toCents: 55, leadFromMin: 30, leadToMin: 5, stopLoss: 50, holdSec: 30 });
  assert.deepEqual([d.on, d.dir, d.everyMs, d.lab.dir, d.lab.startCash, d.lab.maxOpen, d.lab.crypto, d.lab.series], [true, "/var/data/lab-shadow", 60_000, "/var/data/lab-shadow", 100_000_000_000, 400, [], lab.series]);
  for (const off of ["off", "0", "false", "no", " OFF "]) assert.equal(shadowConfigFromEnv({ EVENT_X_LAB_SHADOW: off }, "/x", lab).on, false, off);
  assert.equal(shadowConfigFromEnv({}, "/x", { ...lab, on: false }).on, false, "it is made of the test version: not there without it");
  // the run's number is not part of the plan: another one starts a new run with the same plan
  assert.deepEqual([d.run, SHADOW_RUN], [2, 2]);
  assert.equal(shadowConfigFromEnv({ EVENT_X_LAB_SHADOW_RUN: "7" }, "/x", lab).run, 7);
  for (const bad of ["0", "-1", "1.5", "ten", "10000", ""]) assert.equal(shadowConfigFromEnv({ EVENT_X_LAB_SHADOW_RUN: bad }, "/x", lab).run, SHADOW_RUN, bad);
  const set = shadowConfigFromEnv({ EVENT_X_LAB_SHADOW_DIR: "/data/elsewhere", EVENT_X_LAB_SHADOW_STAKE: "50", EVENT_X_LAB_SHADOW_PRICES: "40-60", EVENT_X_LAB_SHADOW_LEAD: "45-10", EVENT_X_LAB_SHADOW_STOP: "33", EVENT_X_LAB_SHADOW_WAIT: "0" }, "/x", lab);
  assert.deepEqual([set.dir, set.plan], ["/data/elsewhere", { stake: 50, fromCents: 40, toCents: 60, leadFromMin: 45, leadToMin: 10, stopLoss: 33, holdSec: 0 }]);
  // a value that does not read is the default: a range the wrong way round, a level or a wait the engine does not have, money over the cap
  const bad = shadowConfigFromEnv({ EVENT_X_LAB_SHADOW_STAKE: "5000", EVENT_X_LAB_SHADOW_PRICES: "60-40", EVENT_X_LAB_SHADOW_LEAD: "5-30", EVENT_X_LAB_SHADOW_STOP: "45", EVENT_X_LAB_SHADOW_WAIT: "7" }, "/x", lab);
  assert.deepEqual(bad.plan, d.plan);
  assert.equal(shadowConfigFromEnv({ EVENT_X_LAB_SHADOW_PRICES: "1-99" }, "/x", lab).plan.fromCents, 35, "a price range outside 5 to 95 cents");
  const words = planWords(d.plan, ["NBA", "NHL"]).join(" ");
  assert.match(words, /Every NBA, NHL game/);
  assert.match(words, /In practice that is the lower priced team of the game\./);
  assert.ok(!/lower priced/.test(planWords({ ...d.plan, fromCents: 50, toCents: 70 }, ["NBA"]).join(" ")), "said only of a range that makes it so");
  assert.match(words, /Between 30 and 5 minutes before the start, the team whose price to buy is from 35¢ to 55¢ is bought three times, \$25\.00 each/);
  assert.match(words, /stop loss at 50% of what is at risk, after 30 seconds at or under the level/);
});

test("shadow plan: the team bought is the cheaper one in the range, or none", () => {
  const plan: Pick<ShadowPlan, "fromCents" | "toCents"> = { fromCents: 35, toCents: 55 };
  const g = (a: number, b: number) => ({ sides: [{ contract: "X-A", team: "A", bid: a - 100, ask: a }, { contract: "X-B", team: "B", bid: b - 100, ask: b }] as LabGame["sides"] });
  assert.deepEqual(pickSide(g(5200, 4900), plan), { contract: "X-B", team: "B", ask: 4900 });
  assert.deepEqual(pickSide(g(4000, 6100), plan), { contract: "X-A", team: "A", ask: 4000 });
  assert.deepEqual(pickSide(g(3500, 6600), plan), { contract: "X-A", team: "A", ask: 3500 }, "the ends of the range are in it");
  assert.deepEqual(pickSide(g(5500, 4600), plan), { contract: "X-B", team: "B", ask: 4600 });
  assert.equal(pickSide(g(3499, 6600), plan), null);
  assert.equal(pickSide(g(7000, 3100), plan), null);
  assert.deepEqual(pickSide(g(5000, 5000), plan), { contract: "X-A", team: "A", ask: 5000 }, "level: the first by name, the same every time");
  assert.equal(pickSide(g(0, 4500), plan), "wait", "a side with no offer read: decided on a later look");
});

test("shadow run: each game is decided once, in its window, and three tickets are bought with the plan's rules", async () => {
  const { shadow, venue, dir } = setUp();
  await shadow.turn();
  let v = shadow.view();
  assert.deepEqual(v.games, { decided: 0, bought: 0, open: 0, settled: 0, noTeamInRange: 0, missedWindow: 0, noStart: 0, setAside: 0, aged: 0 }, "an hour before: nothing is in its window, and the game already at its start is not part of the run");
  assert.deepEqual([v.run, v.noStartNow, v.waitsAgain, v.problems], [SHADOW_RUN, { games: 0, leagues: [] }, 0, []], "the game with no start has only just been seen without one");
  assert.equal(shadow.lab.record().tickets.length, 0);

  venue.now = START - 31 * MIN;
  await shadow.turn();
  assert.equal(shadow.view().games.decided, 0, "31 minutes before: not yet");

  venue.now = START - 25 * MIN;
  await shadow.turn();
  v = shadow.view();
  assert.deepEqual(v.games, { decided: 3, bought: 2, open: 2, settled: 0, noTeamInRange: 1, missedWindow: 0, noStart: 0, setAside: 0, aged: 0 });
  assert.deepEqual(v.noStartNow, { games: 1, leagues: [{ league: "NBA", games: 1 }] }, "35 minutes on the board with no start: shown, by league, and not decided while it is there");
  const tickets = shadow.lab.record().tickets;
  assert.deepEqual(tickets.map((t) => [t.id, t.team, t.tag]), [
    ["T1", "POR", shadowTag("KXNBAGAME-26NOV25PORPHI", "none")],
    ["T2", "POR", shadowTag("KXNBAGAME-26NOV25PORPHI", "back")],
    ["T3", "POR", shadowTag("KXNBAGAME-26NOV25PORPHI", "stop")],
    ["T4", "CHI", shadowTag("KXNHLGAME-26NOV25DALCHI", "none")],
    ["T5", "CHI", shadowTag("KXNHLGAME-26NOV25DALCHI", "back")],
    ["T6", "CHI", shadowTag("KXNHLGAME-26NOV25DALCHI", "stop")],
  ]);
  // $25 at 49 cents: 49.26 contracts (0.49 x 49.26 = 24.1374, fee 0.07 x 49.26 x 0.49 x 0.51 = 0.861706, together $24.9992)
  const por = bought(49);
  assert.deepEqual(por, { qty: 4926, cost: 24_999_200, fee: 861_800 });
  // $25 at 40 cents: 59.98 contracts (23.992 + 0.07 x 59.98 x 0.4 x 0.6 = 1.007664, together $24.9997)
  const chi = bought(40);
  assert.deepEqual(chi, { qty: 5998, cost: 24_999_700, fee: 1_007_700 });
  assert.deepEqual(tickets.map((t) => [t.qty0, t.cost]), [...Array(3).fill([por.qty, por.cost]), ...Array(3).fill([chi.qty, chi.cost])]);
  // the rules: none, stake back with no wait, a stop loss at 50% with 30 seconds
  assert.deepEqual(tickets.map((t) => (t.rule ? [!!t.rule.ins.back, !!t.rule.ins.limit, t.rule.ins.holdMs, t.rule.ask.stopLoss] : null)), [null, [true, false, 0, null], [false, true, 30_000, 50], null, [true, false, 0, null], [false, true, 30_000, 50]]);
  // stake back on 49.26 contracts at 49 cents: four fifths (39.40) must return the $25.00 at risk. At 66 cents a contract leaves 0.66 - 0.07 x 0.66 x 0.34 = 0.644292, and 39.40 of them $25.39; at 65 cents 0.634075, $24.98
  assert.equal(tickets[1].rule?.ins.back?.atBid, 6600);
  assert.equal(v.games.decided, 3);
  assert.deepEqual(game(v, "KXNBAGAME-26NOV25BOSNYK"), { event: "KXNBAGAME-26NOV25BOSNYK", league: "NBA", game: "BOS at NYK", startsAt: new Date(START).toISOString(), decidedAt: new Date(venue.now).toISOString(), state: "not bought", why: "no team from 35¢ to 55¢" });
  assert.deepEqual(game(v, "KXNBAGAME-26NOV25PORPHI")?.arms?.map((a) => [a.arm, a.ticket, a.paidCents, a.endCents, a.rule]), [["none", "T1", 2500, null, "None"], ["back", "T2", 2500, null, "Stake back at 66¢: watching"], ["stop", "T3", 2500, null, `Stop loss at ${Math.ceil((tickets[2].rule?.ins.limit?.atBid ?? 0) / 100)}¢ for 30 seconds: watching`]]);

  // a second look, and a third after prices have moved out of the range: nothing is bought twice, nothing is decided again
  venue.now += MIN;
  venue.set(POR, 79, 80);
  await shadow.turn();
  venue.now += MIN;
  await shadow.turn();
  assert.equal(shadow.lab.record().tickets.length, 6);
  assert.equal(shadow.view().games.decided, 3);

  // the game listed two minutes before its start: its window was missed, and that is counted
  venue.now = START - 2 * MIN;
  await shadow.turn();
  v = shadow.view();
  assert.equal(v.games.missedWindow, 1);
  assert.equal(game(v, "KXNHLGAME-26NOV25SEAVAN")?.why, "its window was missed");
  assert.equal(shadow.lab.record().tickets.length, 6);

  // the plan's own file says the same, in the order the board gave the games, and a restart on it carries on without buying again
  const kept = JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")) as { plan: ShadowPlan; games: Array<{ event: string; skip?: string; tickets?: Record<string, string> }> };
  assert.deepEqual(kept.games.map((g) => [g.event, g.skip ?? "", g.tickets ?? null]), [
    ["KXNBAGAME-26NOV25BOSNYK", "price", null],
    ["KXNBAGAME-26NOV25PORPHI", "", { none: "T1", back: "T2", stop: "T3" }],
    ["KXNHLGAME-26NOV25DALCHI", "", { none: "T4", back: "T5", stop: "T6" }],
    ["KXNHLGAME-26NOV25SEAVAN", "late", null],
  ]);
  const again = setUp({}, dir, venue).shadow;
  assert.equal(again.view().games.decided, 4, "read before its first look");
  venue.now += 30_000;
  await again.turn();
  assert.equal(again.lab.record().tickets.length, 6);
  assert.deepEqual(readdirSync(dir).filter((n) => /^(plan|state)-/.test(n)), [], "the same plan: nothing is put aside");
});

test("shadow figures: what each kind of ticket returned, what was traded on top of the buy, and how the rules filled", async () => {
  const { shadow, venue } = setUp();
  venue.now = START - 25 * MIN;
  await shadow.turn();
  const por = bought(49);
  const chi = bought(40);
  const stopLevel = shadow.lab.record().tickets[5].rule?.ins.limit?.atBid ?? 0;
  // the stop loss on 59.98 contracts bought for $24.9997: half of the $25.00 at risk is $12.50, 20.84 cents a contract after
  // the fee. At 22 cents a contract leaves 0.22 - 0.07 x 0.22 x 0.78 = 0.207988; at 23 cents 0.217603: the level is one of the two
  assert.ok(stopLevel === 2200 || stopLevel === 2300, String(stopLevel));

  // before the start the rules do not count: Portland at 70 cents and Chicago at 15 change nothing
  venue.set(POR, 70, 71);
  venue.set(CHI, 15, 16);
  for (let i = 0; i < 5; i++) {
    venue.now += 10_000;
    await shadow.lab.pass();
  }
  assert.equal(shadow.lab.record().fills.filter((f) => f.kind !== "buy").length, 0);

  // in play. Portland at 70 cents: stake back fills. Chicago at 15 cents for 30 seconds: the stop loss fills
  venue.now = START + MIN;
  for (let i = 0; i < 5; i++) {
    venue.now += 10_000;
    await shadow.lab.pass();
  }
  const fills = shadow.lab.record().fills.filter((f) => f.kind !== "buy");
  assert.deepEqual(fills.map((f) => [f.ticket, f.kind]), [["T2", "stake_back"], ["T6", "stop_loss"]]);
  // stake back at 70 cents: a contract leaves 0.70 - 0.07 x 0.7 x 0.3 = 0.6853, so 36.49 return $25.0065 (36.48 return $24.9997)
  const back = out(3649, 70);
  assert.deepEqual(back, { cash: 25_006_500, fee: 536_500 });
  assert.deepEqual([fills[0].qty, fills[0].cash, fills[0].fee], [3649, back.cash, back.fee]);
  // the stop loss at 15 cents, all 59.98: 8.997 - 0.07 x 59.98 x 0.15 x 0.85 = 0.535322, leaving $8.4616
  const stop = out(chi.qty, 15);
  assert.deepEqual(stop, { cash: 8_461_600, fee: 535_400 });
  assert.deepEqual([fills[1].qty, fills[1].cash, fills[1].fee, fills[1].level], [chi.qty, stop.cash, stop.fee, stopLevel]);
  let v = shadow.view();
  assert.deepEqual([v.games.open, v.games.settled], [2, 0]);
  assert.deepEqual(v.arms.map((a) => a.tickets), [0, 0, 0], "nothing is in the figures until a game's three tickets are settled");

  // Portland lose, Chicago win
  venue.results.set(POR, 0);
  venue.results.set(CHI, 10_000);
  venue.now += MIN;
  await shadow.lab.pass();
  v = shadow.view();
  assert.deepEqual([v.games.open, v.games.settled], [0, 2]);

  // no rule: Portland returns nothing, Chicago $1 a contract
  const none = arm(v, "none");
  assert.deepEqual(
    { tickets: none.tickets, paid: none.paidCents, end: none.endCents, alone: none.aloneCents, diff: none.differenceCents, bought: none.contractsBought, out: none.contractsOut, buyFee: none.buyFeeCents, outFee: none.outFeeCents, filled: none.ruleFilled, won: none.won, lost: none.lost, lostWithCash: none.lostWithCash },
    { tickets: 2, paid: toCents(por.cost + chi.cost), end: 5998, alone: 5998, diff: 0, bought: (por.qty + chi.qty) / 100, out: 0, buyFee: toCents(por.fee + chi.fee), outFee: 0, filled: 0, won: 1, lost: 1, lostWithCash: 0 },
  );
  assert.deepEqual([none.outPer100Bought, none.differencePer100PaidCents], [0, 0]);
  // every fee for every $100 paid: (0.8618 + 1.0077) / 49.9989 x 100 = $3.74
  assert.equal(none.feesPer100PaidCents, 374);

  // stake back: Portland lost with $25.0065 already out; Chicago never reached its level and won
  const b = arm(v, "back");
  assert.deepEqual(
    { tickets: b.tickets, end: b.endCents, alone: b.aloneCents, diff: b.differenceCents, out: b.contractsOut, outFee: b.outFeeCents, filled: b.ruleFilled, lostWithCash: b.lostWithCash, lostCash: b.lostCashCents, other: b.filledThenOther, under: b.underLevelCents },
    { tickets: 2, end: toCents(back.cash + chi.qty * 10_000), alone: 5998, diff: 2501, out: 36.49, outFee: 54, filled: 1, lostWithCash: 1, lostCash: 2501, other: 1, under: null },
  );
  // 36.49 traded on top of 109.24 bought: 33.4 for every 100
  assert.equal(b.outPer100Bought, 33.4);
  // fees: 1.8695 on buying and 0.5365 taking cash out, on $49.9989 paid: $4.81 for every $100
  assert.equal(b.feesPer100PaidCents, 481);
  assert.equal(b.differencePer100PaidCents, 5001);

  // the stop loss: Portland went up then lost with nothing out; Chicago was cashed out at 15 cents and then won
  const s = arm(v, "stop");
  assert.deepEqual(
    { tickets: s.tickets, end: s.endCents, alone: s.aloneCents, diff: s.differenceCents, out: s.contractsOut, outFee: s.outFeeCents, filled: s.ruleFilled, lostWithCash: s.lostWithCash, other: s.filledThenOther, under: s.underLevelCents, furthest: s.furthestUnderCents },
    { tickets: 2, end: 846, alone: 5998, diff: 846 - 5998, out: 59.98, outFee: 54, filled: 1, lostWithCash: 0, other: 1, under: (stopLevel - 1500) / 100, furthest: (stopLevel - 1500) / 100 },
  );
  assert.equal(v.misses, 0);
  const chiGame = game(v, "KXNHLGAME-26NOV25DALCHI");
  assert.deepEqual([chiGame?.state, chiGame?.result, chiGame?.team, chiGame?.askCents], ["settled", "won", "CHI", 40]);
  assert.deepEqual(chiGame?.arms?.map((a) => [a.arm, a.endCents, a.aloneCents, a.rule]), [["none", 5998, 5998, "None"], ["back", 5998, 5998, `Stake back at ${Math.ceil((shadow.lab.record().tickets[4].rule?.ins.back?.atBid ?? 0) / 100)}¢: not reached`], ["stop", 846, 5998, `Stop loss at ${stopLevel / 100}¢ for 30 seconds: filled`]]);

  // the games file: one row a game, its three tickets side by side
  const rows = shadow.gamesCsv().trim().split("\n");
  assert.equal(rows[0], "event,league,game,starts_at,decided_at,state,why,team,price_to_buy_c,result,none_ticket,none_paid_usd,none_end_usd,none_left_alone_usd,none_rule,back_ticket,back_paid_usd,back_end_usd,back_left_alone_usd,back_rule,stop_ticket,stop_paid_usd,stop_end_usd,stop_left_alone_usd,stop_rule");
  assert.equal(rows.length, 4);
  assert.match(rows[2], /^KXNBAGAME-26NOV25PORPHI,NBA,PHI at POR,[^,]+,[^,]+,settled,,POR,49,lost,T1,25\.00,0\.00,0\.00,None,T2,25\.00,25\.01,0\.00,Stake back at 66¢: filled,T3,25\.00,0\.00,0\.00,/);
  assert.match(rows[1], /^KXNBAGAME-26NOV25BOSNYK,NBA,BOS at NYK,[^,]+,[^,]+,not bought,no team from 35¢ to 55¢,,,,,,,,,,,,,,,,,,$/);
  // the account's own file names each ticket's place in the run
  const csv = shadow.lab.ticketsCsv().trim().split("\n");
  assert.ok(csv[0].endsWith(",tag"));
  assert.ok(csv[2].endsWith(",shadow:KXNBAGAME-26NOV25PORPHI:back"));
});

test("shadow run: a ticket not bought is tried again; a game left with a ticket missing is set aside, and one with nothing bought waits for the next look", async () => {
  // Kalshi's book misses once on the second ticket and once on the third: each is bought on its second try, and the game is whole
  const once = setUp();
  once.venue.now = START - 25 * MIN;
  once.venue.failing.set(POR, { skip: 1, fail: 1 });
  once.venue.failing.set(CHI, { skip: 2, fail: 1 });
  await once.shadow.turn();
  assert.deepEqual([once.shadow.view().games.bought, once.shadow.view().games.setAside, once.shadow.lab.record().tickets.length], [2, 0, 6]);
  assert.deepEqual(once.waits, [BUY_AGAIN_MS[0], BUY_AGAIN_MS[0]]);
  assert.deepEqual(once.shadow.lab.record().tickets.map((t) => !!t.rule), [false, true, true, false, true, true], "and each ticket has its own rule");

  const { shadow, venue, waits } = setUp();
  venue.now = START - 25 * MIN;
  // Portland: Kalshi's book does not answer on any try at the first ticket. Chicago: it answers for the first ticket, then on no try at the second
  venue.failing.set(POR, { skip: 0, fail: 3 });
  venue.failing.set(CHI, { skip: 1, fail: 3 });
  await shadow.turn();
  assert.deepEqual(waits, [...BUY_AGAIN_MS, ...BUY_AGAIN_MS], "three tries at a ticket, then the game ends there: no later ticket is bought for it");
  let v = shadow.view();
  assert.deepEqual([v.games.decided, v.games.bought, v.games.setAside, v.games.noTeamInRange], [2, 0, 1, 1]);
  assert.equal(game(v, "KXNBAGAME-26NOV25PORPHI"), undefined, "nothing bought: not decided, so the next look tries again");
  const aside = game(v, "KXNHLGAME-26NOV25DALCHI");
  assert.equal(aside?.state, "set aside");
  assert.equal(aside?.why, "Stake back: not bought: Kalshi's book did not answer. Try again.");
  assert.deepEqual(aside?.arms?.map((a) => a.arm), ["none"]);
  assert.match(v.problem ?? "", /buying KXNHLGAME-26NOV25DALCHI/);
  assert.equal(v.problemAt, new Date(venue.now).toISOString());
  // both are counted for the run, not only the last one shown
  assert.deepEqual(v.problems.map((p) => [p.kind, p.what, p.times, p.lastAt]), [["buy", "Times a game's tickets could not be bought", 2, new Date(venue.now).toISOString()]]);
  assert.match(v.problems[0].last, /buying KXNHLGAME-26NOV25DALCHI: Stake back: not bought/);

  venue.now += MIN;
  await shadow.turn();
  v = shadow.view();
  assert.deepEqual([v.games.decided, v.games.bought, v.games.setAside], [3, 1, 1]);
  assert.equal(shadow.lab.record().tickets.length, 4, "Portland's three, and the one Chicago ticket: Chicago is not bought again");
  assert.deepEqual(v.problems.map((p) => [p.kind, p.times]), [["buy", 2]], "bought on the next look: nothing more went wrong");

  // a game set aside is never in the figures, whatever its one ticket does
  venue.results.set(POR, 10_000);
  venue.results.set(CHI, 10_000);
  venue.now = START + 3 * 60 * MIN;
  await shadow.lab.pass();
  v = shadow.view();
  assert.deepEqual([v.games.settled, v.games.setAside, v.arms.map((a) => a.tickets)], [1, 1, [1, 1, 1]]);

  // the service stopped between the third ticket and its rule: the game was written down before it was bought, and is not marked whole
  const stopped = setUp();
  stopped.venue.now = START - 25 * MIN;
  await stopped.shadow.turn();
  const path = join(stopped.dir, "plan.json");
  const kept = JSON.parse(readFileSync(path, "utf8")) as { games: Array<{ event: string; whole?: boolean }> };
  assert.deepEqual(kept.games.map((g) => g.whole ?? false), [false, true, true]);
  delete kept.games[2].whole;
  writeFileSync(path, JSON.stringify(kept));
  const after = setUp({}, stopped.dir, stopped.venue).shadow;
  stopped.venue.now += MIN;
  await after.turn();
  const w = after.view();
  assert.deepEqual([w.games.bought, w.games.setAside], [1, 1]);
  assert.deepEqual([game(w, "KXNHLGAME-26NOV25DALCHI")?.state, game(w, "KXNHLGAME-26NOV25DALCHI")?.why], ["set aside", "the service stopped while its tickets were being bought"]);
  assert.equal(after.lab.record().tickets.length, 6, "and it is not bought a second time");
});

test("shadow run: another plan puts the old run aside and starts the count again", async () => {
  const first = setUp();
  first.venue.now = START - 25 * MIN;
  await first.shadow.turn();
  assert.equal(first.shadow.lab.record().tickets.length, 6);

  const second = setUp({ EVENT_X_LAB_SHADOW_PRICES: "45-55" }, first.dir, first.venue);
  assert.equal(second.shadow.view().games.decided, 0, "the page never shows one plan's games under another's");
  first.venue.now += MIN;
  await second.shadow.turn();
  const files = readdirSync(first.dir);
  assert.equal(files.filter((n) => /^plan-\d{8}T\d{6}Z\.json$/.test(n)).length, 1, "the games of the old run are kept in a dated file");
  assert.equal(files.filter((n) => /^state-\d{8}T\d{6}Z\.json$/.test(n)).length, 1, "and so is its account");
  const v = second.shadow.view();
  assert.equal(v.since, new Date(first.venue.now).toISOString());
  // 45 to 55 cents: Portland at 49 still, Chicago at 40 no longer
  assert.deepEqual([v.games.bought, v.games.noTeamInRange], [1, 2]);
  assert.deepEqual(second.shadow.lab.record().tickets.map((t) => [t.id, t.team]), [["T1", "POR"], ["T2", "POR"], ["T3", "POR"]]);

  // a plan file that does not read is put aside too, never followed
  const third = setUp();
  writeFileSync(join(third.dir, "plan.json"), "{not json");
  third.venue.now = START - 25 * MIN;
  await third.shadow.turn();
  assert.equal(readdirSync(third.dir).filter((n) => /^plan-\d{8}T\d{6}Z\.json$/.test(n)).length, 1);
  assert.equal(third.shadow.view().games.bought, 2);
});

test("shadow run: a game with no scheduled start is shown while it stands on the board, and counted when it leaves it that way", async () => {
  const venue = new FakeVenue();
  const slow: FakeGame = { event: "KXNHLGAME-26NOV25MINCHI", league: "NHL", startMs: null, sides: [["MIN", 60], ["CHI", 41]] };
  venue.games0 = [
    // Kalshi never gives its start: on the board until its game is over
    { event: "KXNHLGAME-26NOV25NYRBOS", league: "NHL", startMs: null, sides: [["NYR", 45], ["BOS", 56]], listedUntilMs: START + 180 * MIN },
    { event: "KXNBAGAME-26NOV25MIAATL", league: "NBA", startMs: null, sides: [["MIA", 45], ["ATL", 56]], listedUntilMs: START + 170 * MIN },
    // its start is read a couple of looks after it is listed: it was only waiting its turn
    slow,
    // listed with no start for five minutes, then gone: never stood without one
    { event: "KXNHLGAME-26NOV25SEAVAN", league: "NHL", startMs: null, sides: [["SEA", 50], ["VAN", 51]], listedUntilMs: T0 + 5 * MIN },
  ];
  for (const g of venue.games0) for (const [code, ask] of g.sides) venue.set(`${g.event}-${code}`, ask - 1, ask);
  const first = setUp({}, undefined, venue);
  const dir = first.dir;
  let shadow = first.shadow;
  const look = async (at: number): Promise<ShadowView> => {
    venue.now = at;
    await shadow.turn();
    return shadow.view();
  };
  let v = await look(T0);
  assert.deepEqual([v.games.decided, v.noStartNow.games], [0, 0], "just listed: their starts may still be to read");
  slow.startMs = START;
  for (let m = 1; m < 15; m += 1) v = await look(T0 + m * MIN);
  assert.equal(v.noStartNow.games, 0, "14 minutes without a start: not yet");
  v = await look(T0 + 15 * MIN);
  assert.deepEqual(v.noStartNow, { games: 2, leagues: [{ league: "NBA", games: 1 }, { league: "NHL", games: 1 }] }, "the two that have stood 15 minutes; not the one whose start was read, nor the one that left after five");
  assert.deepEqual([v.games.decided, v.games.noStart], [0, 0], "neither is decided while it is on the board");
  assert.deepEqual([NO_START_SEEN_MS, NO_START_GONE_MS], [15 * MIN, 10 * MIN]);

  // a restart knows since when each has stood there: its first look shows them again, and does not start their 15 minutes over
  shadow = setUp({}, dir, venue).shadow;
  v = await look(T0 + 16 * MIN);
  assert.deepEqual(v.noStartNow, { games: 2, leagues: [{ league: "NBA", games: 1 }, { league: "NHL", games: 1 }] });

  // the game whose start was read goes through its window like any other
  v = await look(START - 25 * MIN);
  assert.deepEqual([v.games.bought, game(v, slow.event)?.team, game(v, slow.event)?.startsAt], [1, "CHI", new Date(START).toISOString()]);

  // the two games are played and leave the board, ten minutes apart, never having had a start
  for (let m = 0; m <= 170; m += 5) v = await look(START + m * MIN);
  assert.deepEqual([v.games.noStart, v.noStartNow.games], [0, 2], "Miami has just left the board: it may only have gone for a look or two, so it is not decided yet");
  v = await look(START + 175 * MIN);
  assert.deepEqual([v.games.noStart, v.noStartNow.games], [1, 1], "ten minutes gone: Miami is decided");
  v = await look(START + 180 * MIN);
  assert.deepEqual([v.games.noStart, v.noStartNow.games], [1, 1], "New York has just left");
  v = await look(START + 190 * MIN);
  assert.deepEqual([v.games.decided, v.games.bought, v.games.noStart, v.noStartNow], [3, 1, 2, { games: 0, leagues: [] }]);
  assert.deepEqual(game(v, "KXNHLGAME-26NOV25NYRBOS"), { event: "KXNHLGAME-26NOV25NYRBOS", league: "NHL", game: "NYR at BOS", startsAt: null, decidedAt: new Date(venue.now).toISOString(), state: "not bought", why: "Kalshi gave no scheduled start for it" });
  assert.equal(game(v, "KXNHLGAME-26NOV25SEAVAN"), undefined, "five minutes on the board: not counted");
  assert.equal(shadow.lab.record().tickets.length, 3, "and nothing was bought on a game with no start");
  // the games file has a row for each, with no start in it
  assert.match(shadow.gamesCsv(), /\nKXNBAGAME-26NOV25MIAATL,NBA,MIA at ATL,,[^,]+,not bought,Kalshi gave no scheduled start for it,/);
  const kept = JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")) as { run: number; noStart: unknown[]; games: Array<{ event: string; skip?: string; startMs: number | null }> };
  assert.deepEqual([kept.run, kept.noStart], [SHADOW_RUN, []]);
  assert.deepEqual(kept.games.filter((g) => g.skip).map((g) => [g.event, g.skip, g.startMs]), [["KXNBAGAME-26NOV25MIAATL", "nostart", null], ["KXNHLGAME-26NOV25NYRBOS", "nostart", null]]);
});

test("shadow run: another run number puts the old run aside though the plan is the same", async () => {
  const first = setUp();
  first.venue.now = START - 25 * MIN;
  await first.shadow.turn();
  assert.deepEqual([first.shadow.view().run, first.shadow.lab.record().tickets.length], [SHADOW_RUN, 6]);

  const second = setUp({ EVENT_X_LAB_SHADOW_RUN: "3" }, first.dir, first.venue);
  assert.deepEqual([second.shadow.view().run, second.shadow.view().games.decided], [3, 0], "the page never shows one run's games under another's");
  first.venue.now += MIN;
  await second.shadow.turn();
  const files = readdirSync(first.dir);
  assert.equal(files.filter((n) => /^plan-\d{8}T\d{6}Z\.json$/.test(n)).length, 1, "the games of the old run are kept in a dated file");
  assert.equal(files.filter((n) => /^state-\d{8}T\d{6}Z\.json$/.test(n)).length, 1, "and so is its account");
  const v = second.shadow.view();
  assert.deepEqual([v.run, v.since, v.games.bought], [3, new Date(first.venue.now).toISOString(), 2], "the same plan, bought again from the start");
  assert.deepEqual(second.shadow.lab.record().tickets.map((t) => t.id), ["T1", "T2", "T3", "T4", "T5", "T6"]);
  assert.deepEqual(v.plan, first.cfg.plan);

  // a run kept before runs had a number is run 1: this version's own number puts it aside, and the number 1 carries it on
  const old = setUp();
  old.venue.now = START - 25 * MIN;
  await old.shadow.turn();
  const path = join(old.dir, "plan.json");
  const kept = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  for (const added of ["run", "noStart", "fails"]) delete kept[added];
  writeFileSync(path, JSON.stringify(kept));
  const on = setUp({ EVENT_X_LAB_SHADOW_RUN: "1" }, old.dir, old.venue).shadow;
  old.venue.now += MIN;
  await on.turn();
  assert.deepEqual([on.view().run, on.view().games.decided, on.lab.record().tickets.length, readdirSync(old.dir).filter((n) => /^(plan|state)-/.test(n))], [1, 3, 6, []]);
  const next = setUp({}, old.dir, old.venue).shadow;
  assert.equal(next.view().games.decided, 0);
  old.venue.now += MIN;
  await next.turn();
  assert.deepEqual([next.view().run, next.view().games.bought, readdirSync(old.dir).filter((n) => /^(plan|state)-/.test(n)).length], [SHADOW_RUN, 2, 2]);
});

test("shadow run: what went wrong is counted for the whole run, and a stop loss whose wait started again is named", async () => {
  const { shadow, venue, dir } = setUp();
  // Kalshi's list of games does not answer on three looks
  venue.boardDown = "HTTP 429";
  for (let i = 0; i < 3; i += 1) {
    venue.now = START - (29 - i) * MIN;
    await shadow.turn();
  }
  let v = shadow.view();
  assert.deepEqual([v.problem, v.problemAt], ["the board: HTTP 429", new Date(venue.now).toISOString()]);
  assert.deepEqual(v.problems, [{ kind: "board", what: "Looks at the board that failed", times: 3, lastAt: new Date(venue.now).toISOString(), last: "the board: HTTP 429" }]);
  assert.equal(v.games.decided, 0);
  // each look that failed is a row of the account's gaps file, with its time: a game bought a look late can be put beside it
  const failed = shadow.lab.gapsCsv().trim().split("\n").slice(1).map((r) => r.split(",").slice(0, 5));
  assert.deepEqual(failed, [29, 28, 27].map((min) => [new Date(START - min * MIN).toISOString(), "look_failed", "", "", "the board: HTTP 429"]));
  assert.deepEqual([v.gaps.gaps, v.gaps.tooMany], [0, 0], "a look that failed is not a gap in the prices of open tickets");
  // it answers: the games are bought on the next look, inside their window still, and the count stays
  venue.boardDown = "";
  venue.now = START - 25 * MIN;
  await shadow.turn();
  v = shadow.view();
  assert.deepEqual([v.games.bought, v.games.missedWindow, v.problems.map((p) => [p.kind, p.times])], [2, 0, [["board", 3]]]);
  // and it is kept with the run: a restart does not start the count again
  const kept = JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")) as { fails: Record<string, { times: number }> };
  assert.equal(kept.fails.board.times, 3);
  const again = setUp({}, dir, venue).shadow;
  assert.deepEqual(again.view().problems.map((p) => [p.kind, p.times]), [["board", 3]]);
  assert.equal(again.view().problem, undefined, "the last problem in the header is this service's own");

  // in play, Chicago at 15 cents: the stop loss starts its 30 seconds. Then no reading for 40
  venue.set(CHI, 15, 16);
  venue.now = START + MIN;
  await shadow.lab.pass();
  venue.now += 10_000;
  await shadow.lab.pass();
  assert.equal(shadow.view().waitsAgain, 0);
  venue.now += 40_000;
  await shadow.lab.pass();
  v = shadow.view();
  assert.equal(shadow.lab.record().fills.filter((f) => f.kind === "stop_loss").length, 0, "50 seconds at the level, and no cash out: nobody saw it stay there");
  assert.equal(v.waitsAgain, 1);
  // the gap is counted, and names the ticket whose wait it broke
  assert.deepEqual([v.gaps.gaps, v.gaps.longestSec, v.gaps.waitsAgain], [2, 40, 1]);
  const broke = shadow.lab.gapsCsv().trim().split("\n").map((r) => r.split(",")).filter((r) => r[16] === "started again");
  assert.deepEqual(broke.map((r) => [r[1], r[3], r[4], r[10], r[12], r[13], r[14]]), [["gap", "40", "the readings came late", "shadow:KXNHLGAME-26NOV25DALCHI:stop", "stop loss at 22¢ for 30 seconds", "15", "15"]], "Chicago bought at 40 cents: half of what is at risk is 22 cents");
  const line = (): string => game(shadow.view(), "KXNHLGAME-26NOV25DALCHI")?.arms?.find((a) => a.arm === "stop")?.rule ?? "";
  assert.match(line(), /^Stop loss at \d+¢ for 30 seconds: watching \(its wait started again once after a gap in the readings\)$/);
  // 30 seconds of readings that follow one another, and it fills: the ticket's line still says what happened on the way
  for (let i = 0; i < 3; i += 1) {
    venue.now += 10_000;
    await shadow.lab.pass();
  }
  assert.equal(shadow.lab.record().fills.filter((f) => f.kind === "stop_loss").length, 1);
  assert.match(line(), /: filled \(its wait started again once after a gap in the readings\)$/);
  assert.equal(shadow.view().waitsAgain, 1);
});

test("shadow routes: the page, the figures and the files are read, and nothing is taken", async () => {
  assert.deepEqual(["/lab/shadow", "/api/lab/shadow/state", "/api/lab/shadow/export/games.csv"].map(isLabShadowPath), [true, true, true]);
  assert.deepEqual(["/lab", "/api/lab/state", "/lab/shadow/x", "/lab/shadowy", "/api/lab/shadows"].map(isLabShadowPath), [false, false, false, false, false]);
  assert.deepEqual(["/lab/shadow", "/api/lab/shadow/state"].map(isLabPath), [true, true], "behind the same door as the test version");
  assert.equal(isLabPath("/lab/shadow/x"), false);

  const { shadow, venue } = setUp();
  venue.now = START - 25 * MIN;
  await shadow.turn();
  const server = createServer((req, res) => handleLabShadow(shadow, req, res, new URL(req.url ?? "/", "http://x")));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const page = await fetch(`${at}/lab/shadow`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.equal(page.headers.get("cache-control"), "no-store");
    const html = await page.text();
    assert.equal(html, renderLabShadowHtml());
    assert.match(html, /Shadow run/);
    assert.match(html, /no order is sent/);
    assert.match(html, /The fills are paper/);
    assert.match(html, /What went wrong/);
    for (const read of ["g.noStart", "S.noStartNow", "S.waitsAgain", "S.problems", "S.run", "S.gaps", "/api/lab/shadow/export/gaps.csv"]) assert.ok(html.includes(read), `the page shows ${read}`);
    const state = (await (await fetch(`${at}/api/lab/shadow/state`)).json()) as ShadowView;
    assert.deepEqual([state.ok, state.venue, state.games.bought, state.arms.map((a) => a.arm)], [true, "Kalshi", 2, [...ARMS]]);
    assert.deepEqual([state.run, state.games.noStart, state.noStartNow.games, state.waitsAgain, state.problems, state.serviceSince], [SHADOW_RUN, 0, 0, 0, [], new Date(T0).toISOString()]);
    const gamesCsv = await fetch(`${at}/api/lab/shadow/export/games.csv`);
    assert.match(gamesCsv.headers.get("content-disposition") ?? "", /lab-shadow-games\.csv/);
    assert.equal((await gamesCsv.text()).trim().split("\n").length, 4);
    const ticketsCsv = await fetch(`${at}/api/lab/shadow/export/tickets.csv`);
    assert.match(ticketsCsv.headers.get("content-disposition") ?? "", /lab-shadow-tickets\.csv/);
    assert.equal((await ticketsCsv.text()).trim().split("\n").length, 7);
    assert.equal((await (await fetch(`${at}/api/lab/shadow/export/fills.csv`)).text()).trim().split("\n").length, 7);
    const gapsCsv = await fetch(`${at}/api/lab/shadow/export/gaps.csv`);
    assert.match(gapsCsv.headers.get("content-disposition") ?? "", /lab-shadow-gaps\.csv/);
    assert.match(await gapsCsv.text(), /^at,kind,until,seconds,why,/);
    assert.deepEqual(state.gaps, { tooMany: 0, gaps: 0, restarts: 0, longestSec: 0, withRuleActing: 0, levelPassed: 0, waitsAgain: 0, lastAt: null });
    const days = (await (await fetch(`${at}/api/lab/shadow/export/days`)).json()) as { log: string[] };
    assert.deepEqual(days.log, ["2026-11-26"]);
    assert.equal((await fetch(`${at}/api/lab/shadow/export/log.jsonl?day=2026-11-26`)).status, 200);
    assert.equal((await fetch(`${at}/api/lab/shadow/export/log.jsonl?day=../state`)).status, 404);
    assert.equal((await fetch(`${at}/api/lab/shadow/nothing`)).status, 404);
    // it takes no instruction: not a buy, not a rule, not a new account
    for (const path of ["/api/lab/shadow/buy", "/api/lab/shadow/reset", "/api/lab/shadow/state", "/lab/shadow"]) {
      const res = await fetch(`${at}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sure: "start over" }) });
      assert.equal(res.status, 405, path);
    }
    assert.equal(shadow.lab.record().tickets.length, 6);
    assert.ok(existsSync(join(shadow.cfg.dir, "state.json")));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
